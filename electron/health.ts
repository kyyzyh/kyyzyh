/**
 * Mod 依赖检查 + 健康检查。
 *
 * 依赖检查的现实约束：鬼谷八荒的 mod 不声明机器可读的依赖关系，
 * `ModExportData.cache` 是加密二进制，读不出 requires。
 * 因此这里采用**可解释的启发式**，并在界面上如实标注「推断」而非「确定」：
 *
 * 1. 分类前缀：【前置】类 mod 是框架，其它 mod 大概率依赖它。
 * 2. 名称特征：显示名含「框架 / framework / 前置 / core / api」的视为框架。
 * 3. 覆盖关系：如果 A 和 B 都改了同一个 ModExcel 文件，说明它们在
 *    同一子系统上工作，其中一个可能是另一个的前置 —— 这个只能作为提示。
 *
 * 健康检查则完全基于可验证的客观事实（体积、文件数、缺 cache、缺预览等）。
 */

import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ModStatus } from "./types";
import { extractCategory } from "../src/category";

/* ------------------------------------------------------------------ */
/* 前置依赖检查                                                        */
/* ------------------------------------------------------------------ */

/** 单个依赖问题 */
export interface DependencyIssue {
  /** 严重度：error = 依赖的框架没启用，warn = 建议确认 */
  level: "error" | "warn" | "info";
  /** 依赖方 mod */
  dependent: { folderName: string; displayName: string };
  /** 被依赖的框架（可能为空，表示「缺任意框架」） */
  provider?: { folderName: string; displayName: string };
  /** 说明 */
  message: string;
}

/** 依赖检查结果 */
export interface DependencyReport {
  /** 是否启用了框架 */
  hasFramework: boolean;
  /** 已启用的框架列表 */
  frameworks: Array<{ folderName: string; displayName: string }>;
  /** 已启用但没框架时，受影响的 mod 数 */
  issues: DependencyIssue[];
  /** 说明这是启发式推断 */
  note: string;
}

/** 判断一个 mod 是不是框架/前置 */
export function isFramework(mod: { displayName: string }): boolean {
  const name = mod.displayName ?? "";
  if (extractCategory(name) === "前置") return true;
  return /框架|framework|前置|\bcore\b|\bapi\b/i.test(name);
}

/**
 * 检查已启用 mod 的前置情况。
 *
 * 只对「已启用」的 mod 做检查 —— 禁用的 mod 不会被游戏加载，
 * 它缺不缺前置没有意义。
 */
export function checkDependencies(mods: ModStatus[]): DependencyReport {
  const enabled = mods.filter((m) => m.enabled);
  const frameworks = enabled.filter(isFramework).map((m) => ({
    folderName: m.folderName,
    displayName: m.displayName
  }));

  const hasFramework = frameworks.length > 0;
  const issues: DependencyIssue[] = [];

  if (!hasFramework && enabled.length > 0) {
    // 没有框架时，把所有「看起来需要框架」的 mod 都列出来
    const likely = enabled.filter((m) => !isFramework(m));
    for (const m of likely) {
      issues.push({
        level: "error",
        dependent: { folderName: m.folderName, displayName: m.displayName },
        message: "当前没有启用任何前置框架，该 mod 可能无法生效"
      });
    }
  }

  return {
    hasFramework,
    frameworks,
    issues,
    note: "依赖关系由分类前缀与名称特征推断得出（鬼谷 mod 不声明机器可读依赖），请结合 mod 说明确认。"
  };
}

/* ------------------------------------------------------------------ */
/* Mod 健康检查                                                        */
/* ------------------------------------------------------------------ */

/** 单条健康问题 */
export interface HealthIssue {
  /** 严重度 */
  level: "error" | "warn" | "info";
  /** 类别 */
  kind: "no-cache" | "no-preview" | "big" | "empty" | "orphan" | "duplicate" | "many-files";
  /** 标题 */
  title: string;
  /** 详情 */
  detail: string;
  /** 涉及的 mod */
  mods: Array<{ folderName: string; displayName: string; enabled: boolean }>;
}

/** 健康检查结果 */
export interface HealthReport {
  /** 参与检查的 mod 总数 */
  total: number;
  /** 问题列表（按严重度排序） */
  issues: HealthIssue[];
  /** 健康分（0-100），便于一眼看出整体状况 */
  score: number;
  /** 耗时 */
  elapsedMs: number;
}

/** 阈值 */
const BIG_MOD = 5 * 1024 ** 3; // 5GB
const MANY_FILES = 8000;
const EMPTY_BYTES = 1024 * 20; // 20KB 以下视为空 mod

/**
 * 检查 mod 健康状况。
 *
 * 全部判定基于可验证事实，不做主观推断。
 */
export function checkHealth(mods: ModStatus[]): HealthReport {
  const started = Date.now();
  const issues: HealthIssue[] = [];

  const ref = (m: ModStatus) => ({
    folderName: m.folderName,
    displayName: m.displayName,
    enabled: m.enabled
  });

  // 1. 缺 ModExportData.cache：游戏不会识别这个 mod
  const noCache = mods.filter((m) => !m.hasCache);
  if (noCache.length) {
    issues.push({
      level: "error",
      kind: "no-cache",
      title: `${noCache.length} 个 mod 缺少 ModExportData.cache`,
      detail: "游戏靠这个文件识别 mod。缺失时该 mod 不会被加载，通常是拷贝不完整或来源本身有问题。",
      mods: noCache.map(ref)
    });
  }

  // 2. 空 mod：体积异常小
  const empty = mods.filter((m) => m.sizeBytes > 0 && m.sizeBytes < EMPTY_BYTES);
  if (empty.length) {
    issues.push({
      level: "warn",
      kind: "empty",
      title: `${empty.length} 个 mod 几乎没有内容`,
      detail: `体积小于 20KB，可能只是占位目录或下载不完整。`,
      mods: empty.map(ref)
    });
  }

  // 3. 超大 mod
  const big = mods.filter((m) => m.sizeBytes >= BIG_MOD);
  if (big.length) {
    issues.push({
      level: "info",
      kind: "big",
      title: `${big.length} 个 mod 超过 5GB`,
      detail: "多为高清素材包。启用它们会明显拉长加载时间，建议按需启用。",
      mods: big.map(ref)
    });
  }

  // 4. 文件数过多
  const many = mods.filter((m) => m.fileCount >= MANY_FILES);
  if (many.length) {
    issues.push({
      level: "info",
      kind: "many-files",
      title: `${many.length} 个 mod 文件数超过 ${MANY_FILES}`,
      detail: "大量小文件会拖慢游戏读取，尤其放在机械硬盘时。",
      mods: many.map(ref)
    });
  }

  // 5. 缺预览图
  const noPreview = mods.filter((m) => !m.hasPreview);
  if (noPreview.length) {
    issues.push({
      level: "info",
      kind: "no-preview",
      title: `${noPreview.length} 个 mod 没有可用预览图`,
      detail: "不影响功能，只是列表里显示为占位图。",
      mods: noPreview.map(ref)
    });
  }

  // 6. 疑似重复：显示名去掉分类前缀后完全相同
  const byName = new Map<string, ModStatus[]>();
  for (const m of mods) {
    const key = m.displayName.replace(/^【[^】]*】\s*/, "").trim().toLowerCase();
    if (!key) continue;
    const list = byName.get(key);
    if (list) list.push(m);
    else byName.set(key, [m]);
  }
  const dups = [...byName.values()].filter((l) => l.length > 1);
  if (dups.length) {
    issues.push({
      level: "warn",
      kind: "duplicate",
      title: `${dups.length} 组同名 mod`,
      detail: "显示名相同，可能是同一 mod 的不同版本或重复导入。同时启用会互相覆盖。",
      mods: dups.flat().map(ref)
    });
  }

  const rank = { error: 0, warn: 1, info: 2 };
  issues.sort((a, b) => rank[a.level] - rank[b.level] || b.mods.length - a.mods.length);

  // 健康分：从 100 开始按问题扣分，error 重、warn 中、info 轻
  let score = 100;
  for (const i of issues) {
    const weight = i.level === "error" ? 3 : i.level === "warn" ? 1.5 : 0.4;
    const scaled = Math.min(1, i.mods.length / Math.max(1, mods.length));
    score -= weight * (0.4 + scaled);
  }
  score = Math.max(0, Math.round(score));

  return {
    total: mods.length,
    issues,
    score,
    elapsedMs: Date.now() - started
  };
}

/* ------------------------------------------------------------------ */
/* 反向文件搜索                                                        */
/* ------------------------------------------------------------------ */

/** 反向搜索结果 */
export interface FileSearchHit {
  /** 匹配的文件相对路径 */
  relPath: string;
  /** 包含该文件的 mod */
  mods: Array<{ folderName: string; displayName: string; enabled: boolean }>;
}

/** 反向搜索结果集 */
export interface FileSearchReport {
  /** 搜索关键词 */
  query: string;
  /** 命中的文件（按 mod 数降序） */
  hits: FileSearchHit[];
  /** 扫描的 mod 数 */
  scanned: number;
  /** 耗时 */
  elapsedMs: number;
}

/** 单个 mod 最多收集的文件路径数 */
const MAX_FILES_PER_MOD_SEARCH = 30_000;

/**
 * 收集一个 mod 目录下的所有文件相对路径。
 * 与冲突检测的收集逻辑一致，但只保留路径不保留大小。
 */
async function collectFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const stack = [""];
  let budget = MAX_FILES_PER_MOD_SEARCH;
  while (stack.length && budget > 0) {
    const rel = stack.pop()!;
    const abs = rel ? join(root, rel) : root;
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (budget-- <= 0) break;
      if (e.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) stack.push(childRel);
      else if (e.isFile()) out.push(childRel);
    }
  }
  return out;
}

/**
 * 反向文件搜索：输入文件名（子串，不区分大小写），
 * 找出哪些 mod 包含它。
 *
 * 与冲突检测互补：冲突检测是「同一路径被多个 mod 占用」，
 * 这里是「我关心的文件在哪些 mod 里」。
 */
export async function searchFiles(
  mods: ModStatus[],
  query: string,
  onlyEnabled = true
): Promise<FileSearchReport> {
  const started = Date.now();
  const q = query.trim().toLowerCase();
  const targets = mods.filter((m) => (onlyEnabled ? m.enabled : true));

  if (!q) {
    return { query, hits: [], scanned: targets.length, elapsedMs: Date.now() - started };
  }

  const owners = new Map<string, Array<{ folderName: string; displayName: string; enabled: boolean }>>();

  for (const mod of targets) {
    if (!existsSync(mod.actualPath)) continue;
    const files = await collectFiles(mod.actualPath);
    for (const rel of files) {
      if (!rel.toLowerCase().includes(q)) continue;
      const list = owners.get(rel);
      const ref = { folderName: mod.folderName, displayName: mod.displayName, enabled: mod.enabled };
      if (list) {
        if (!list.some((x) => x.folderName === mod.folderName)) list.push(ref);
      } else {
        owners.set(rel, [ref]);
      }
    }
  }

  const hits: FileSearchHit[] = [...owners.entries()]
    .map(([relPath, list]) => ({ relPath, mods: list }))
    .sort((a, b) => b.mods.length - a.mods.length || a.relPath.localeCompare(b.relPath));

  return {
    query,
    hits: hits.slice(0, 400),
    scanned: targets.length,
    elapsedMs: Date.now() - started
  };
}
