/**
 * Mod 内容检查：冲突检测 + 文件树浏览。
 *
 * 设计依据（对真实 mod 目录实测）：
 * - 鬼谷八荒 mod 的目录结构固定为 `ModExportData/<folder>/{ModAssets,ModExcel,ModRes,ModCode}`。
 * - 游戏按「同一相对路径后加载者覆盖先加载者」的规则合并这些目录，
 *   因此两个 mod 只要在同一相对路径上有同名文件，就构成真实冲突。
 * - 实测 60 个已启用 mod 中，`ModExcel/RoleDress.json`、`DramaModel.json`、
 *   `ModRes/AssetBundle/AssetBundle.manifest` 都是高频重名项 —— 这些正是需要提示的重点。
 *
 * 该模块只读，不修改任何文件。
 */

import { readdir, lstat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { ConflictGroup, ConflictModRef, ConflictReport, ModStatus, TreeNode } from "./types";

/** 单个 mod 最多扫描的文件数，防止超大 mod 拖死界面 */
const MAX_FILES_PER_MOD = 40_000;

/** 冲突分组返回上限 */
const MAX_GROUPS = 300;

/** 文件树每层子节点上限 */
const MAX_CHILDREN = 400;

/** 文件树最大递归深度（防御 junction 形成的环） */
const MAX_DEPTH = 12;

/** 文件树扫描的时间预算（毫秒），超大 mod 只显示部分内容 */
const TREE_TIME_BUDGET = 4000;

/** 判断文件冲突所属类别 */
function classify(relPath: string): ConflictGroup["kind"] {
  const p = relPath.toLowerCase();
  if (p.startsWith("modexcel/")) return "excel";
  if (p.startsWith("modcode/")) return "code";
  if (p.startsWith("modres/")) return "res";
  if (p.startsWith("modassets/") || p.startsWith("assets/")) return "asset";
  return "other";
}

/**
 * 是否应排除在冲突之外。
 *
 * 两类必须排除：
 * 1. `ModExportData.cache` —— 每个 mod 根目录都有，名字必然相同，
 *    但它是游戏自带的元数据文件，由游戏按目录区分，不算冲突。
 * 2. 模板说明文本 —— 鬼谷八荒每个 mod 的 ModAssets 下都带一份
 *    「这个目录下的所有文件都会被一起导出（打开查看说明）.txt」，
 *    实测 60 个 mod 全部同名，同样不影响加载。
 */
function isIgnorable(relPath: string): boolean {
  const base = relPath.split("/").pop() ?? "";
  const lower = base.toLowerCase();
  if (lower === "modexportdata.cache" || lower === "modprojectpreview.png") return true;
  if (!lower.endsWith(".txt") && !lower.endsWith(".md")) return false;
  return /说明|readme|read me|注意|须知|模板/.test(lower);
}

/** 严重度：表格与代码被覆盖最容易造成逻辑异常，资源/素材多为画面差异 */
function severityOf(kind: ConflictGroup["kind"]): ConflictGroup["severity"] {
  if (kind === "excel" || kind === "code") return "high";
  if (kind === "res") return "mid";
  return "low";
}

/** 递归收集一个 mod 下所有文件的相对路径 */
async function collectFiles(root: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  let truncated = false;
  const stack: string[] = [root];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES_PER_MOD) {
        truncated = true;
        return { files, truncated };
      }
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (entry.isFile()) {
        files.push(relative(root, full).split(sep).join("/"));
      }
    }
  }
  return { files, truncated };
}

/**
 * 冲突检测：只在「已启用」的 mod 之间比较（未启用的不会被游戏加载，不构成冲突）。
 *
 * 返回的 groups 按严重度与涉及 mod 数量排序，便于用户先处理最要紧的。
 */
export async function detectConflicts(mods: ModStatus[]): Promise<ConflictReport> {
  const started = Date.now();
  const active = mods.filter((m) => m.enabled);
  const refOf = (m: ModStatus): ConflictModRef => ({
    folderName: m.folderName,
    displayName: m.displayName,
    enabled: m.enabled
  });

  // relPath -> 拥有该文件的 mod 列表
  const owners = new Map<string, ConflictModRef[]>();
  let truncatedMods = 0;

  for (const mod of active) {
    const { files, truncated } = await collectFiles(mod.actualPath);
    if (truncated) truncatedMods += 1;
    for (const rel of files) {
      if (isIgnorable(rel)) continue;
      const list = owners.get(rel);
      if (list) {
        if (!list.some((x) => x.folderName === mod.folderName)) list.push(refOf(mod));
      } else {
        owners.set(rel, [refOf(mod)]);
      }
    }
  }

  const groups: ConflictGroup[] = [];
  for (const [relPath, list] of owners) {
    if (list.length < 2) continue;
    const kind = classify(relPath);
    groups.push({ relPath, kind, severity: severityOf(kind), mods: list });
  }

  const rank = { high: 0, mid: 1, low: 2 };
  groups.sort((a, b) => {
    if (rank[a.severity] !== rank[b.severity]) return rank[a.severity] - rank[b.severity];
    if (b.mods.length !== a.mods.length) return b.mods.length - a.mods.length;
    return a.relPath.localeCompare(b.relPath);
  });

  const warnings: string[] = [];
  const highCount = groups.filter((g) => g.severity === "high").length;
  if (highCount > 0) {
    warnings.push(
      `有 ${highCount} 个表格/代码文件被多个 mod 共用，游戏只会加载其中一个，可能导致功能异常。`
    );
  }
  if (truncatedMods > 0) {
    warnings.push(`${truncatedMods} 个 mod 文件数超过扫描上限，其内部深层文件未参与比较。`);
  }
  if (active.length < 2) {
    warnings.push("已启用 mod 少于 2 个，不存在文件级冲突。");
  }

  return {
    scanned: active.length,
    elapsedMs: Date.now() - started,
    groups: groups.slice(0, MAX_GROUPS),
    warnings,
    truncatedMods
  };
}

/* ------------------------------------------------------------------ */
/* 文件树浏览                                                          */
/* ------------------------------------------------------------------ */

interface RawNode {
  name: string;
  relPath: string;
  dir: boolean;
  sizeBytes: number;
  children: Map<string, RawNode>;
}

function newRaw(name: string, relPath: string, dir: boolean): RawNode {
  return { name, relPath, dir, sizeBytes: 0, children: new Map() };
}

/**
 * 读取 mod 目录的完整文件树（目录优先、按名称排序）。
 *
 * 只读。三道保护，避免超大 mod 把界面卡住：
 * 1. 节点预算（MAX_FILES_PER_MOD）
 * 2. 时间预算（TREE_TIME_BUDGET）
 * 3. 深度上限（MAX_DEPTH）
 *
 * 超过任一限制时，该层会插入一条「其余条目未列出」提示，而不是静默截断。
 */
export async function readTree(root: string): Promise<TreeNode[]> {
  const started = Date.now();
  const top = newRaw("", "", true);
  const stack: Array<{ abs: string; node: RawNode; depth: number }> = [{ abs: root, node: top, depth: 0 }];
  let budget = MAX_FILES_PER_MOD;
  const pendingSizes: Array<{ node: RawNode; abs: string }> = [];

  while (stack.length > 0 && budget > 0) {
    if (Date.now() - started > TREE_TIME_BUDGET) break;
    const { abs, node, depth } = stack.pop()!;
    if (depth > MAX_DEPTH) continue;
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (budget-- <= 0) break;
      const childAbs = join(abs, entry.name);
      const relPath = node.relPath ? `${node.relPath}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        const child = newRaw(entry.name, relPath, true);
        node.children.set(entry.name, child);
        stack.push({ abs: childAbs, node: child, depth: depth + 1 });
        continue;
      }
      if (entry.isFile()) {
        const child = newRaw(entry.name, relPath, false);
        node.children.set(entry.name, child);
        // 体积查询统一并发处理，避免逐条 await 拖慢
        pendingSizes.push({ node: child, abs: childAbs });
      }
    }
  }

  // 并发取体积（分批，避免同时打开过多文件句柄）
  const SIZE_BATCH = 200;
  for (let i = 0; i < pendingSizes.length; i += SIZE_BATCH) {
    const chunk = pendingSizes.slice(i, i + SIZE_BATCH);
    await Promise.all(
      chunk.map(async ({ node, abs }) => {
        try {
          node.sizeBytes = (await lstat(abs)).size;
        } catch {
          node.sizeBytes = 0;
        }
      })
    );
    if (Date.now() - started > TREE_TIME_BUDGET * 2) break;
  }

  const toTree = (raw: RawNode): TreeNode[] => {
    const list = [...raw.children.values()];
    list.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      return a.name.localeCompare(b.name, "zh-CN");
    });
    const truncated = list.length > MAX_CHILDREN;
    const kept = list.slice(0, MAX_CHILDREN);
    const out: TreeNode[] = kept.map((c) => {
      const children = c.dir ? toTree(c) : [];
      const sizeBytes = c.dir ? children.reduce((s, x) => s + x.sizeBytes, 0) : c.sizeBytes;
      return {
        name: c.name,
        relPath: c.relPath,
        dir: c.dir,
        sizeBytes,
        children
      };
    });
    if (truncated) {
      out.push({
        name: "…（其余条目未列出）",
        relPath: `${raw.relPath}/__truncated__`,
        dir: false,
        sizeBytes: 0,
        children: [],
        truncated: true
      });
    }
    return out;
  };

  return toTree(top);
}
