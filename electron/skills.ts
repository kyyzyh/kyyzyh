/**
 * Skill 工具集：把管理器的 IPC 能力包装成带 JSON Schema 的 LLM 工具。
 *
 * 设计参考 N++ MCP：
 * - 每个工具标注只读 / 写 / 危险，以及所属作用域；
 * - 写操作带幂等键，同一会话内重复调用返回 replayed，不重复执行；
 * - 结果做裁剪与分页，避免 258 个 mod、3222 个物品把上下文撑爆；
 * - 危险操作只登记为「待确认」，由 agent.ts 走用户确认。
 *
 * 关键约束：所有工具都通过 ipcbus 调用已注册的 IPC 通道，
 * 因此备份、历史记录、游戏运行守卫、进度广播等副作用与界面操作完全一致。
 */

import * as ipcbus from "./ipcbus";
import type { AgentRisk, AgentScope, AgentToolDef } from "./agenttypes";
import type { ModStatus, SaveSlot } from "./types";

/* ------------------------------------------------------------------ */
/* 工具执行上下文                                                      */
/* ------------------------------------------------------------------ */

export interface ToolContext {
  /** 幂等键登记表：键 -> 首次结果。重复调用直接回放。 */
  idempotency: Map<string, unknown>;
  /** 短时引用登记表：ref -> 真实值（存档槽目录等）。 */
  refs: Map<string, string>;
  /** 取一个幂等键（模型传了就用模型的，没传就现生成） */
  idempotencyKey: (given?: unknown) => string;
  /** 签发短时引用 */
  issueRef: (kind: string, value: string) => string;
  /** 解析短时引用；失败则抛错 */
  resolveRef: (kind: string, ref: unknown) => string;
}

/** 已实现的工具：定义 + 执行体 */
export interface AgentTool extends AgentToolDef {
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asBool(v: unknown, fallback = false): boolean {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return fallback;
}

/** 分页：page 从 1 开始 */
function paginate<T>(list: T[], page: unknown, size: unknown, maxSize = 100): {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
} {
  const pageSize = Math.max(1, Math.min(maxSize, Math.floor(asNumber(size, 20)) || 20));
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const p = Math.max(1, Math.min(totalPages, Math.floor(asNumber(page, 1)) || 1));
  return {
    items: list.slice((p - 1) * pageSize, p * pageSize),
    page: p,
    pageSize,
    total,
    totalPages
  };
}

/** mod 精简视图：去掉模型用不到的大字段（绝对路径等） */
function slimMod(m: ModStatus): Record<string, unknown> {
  return {
    folderName: m.folderName,
    displayName: m.displayName,
    enabled: m.enabled,
    order: m.order,
    tags: m.tags,
    note: m.note,
    sizeBytes: m.sizeBytes,
    fileCount: m.fileCount,
    origin: m.origin ?? "local",
    workshopId: m.workshopId,
    hasPreview: m.hasPreview,
    hasCache: m.hasCache
  };
}

/** 存档槽精简视图 + 签发 slot_ref（防模型编造路径） */
function slimSlot(slot: SaveSlot, ctx: ToolContext): Record<string, unknown> {
  return {
    slot_ref: ctx.issueRef("slot", slot.path),
    id: slot.id,
    playerName: slot.playerName,
    gradeId: slot.gradeId,
    worldDay: slot.worldDay,
    gameLevel: slot.gameLevel,
    mtime: slot.mtime,
    sizeBytes: slot.sizeBytes
  };
}

/** 统一的 mod 标识解析：接受 folderName 或显示名（模糊匹配唯一项） */
async function resolveModKey(ctx: ToolContext, given: unknown): Promise<string> {
  const key = asString(given).trim();
  if (!key) throw new Error("缺少 mod 标识");
  const list = (await ipcbus.invoke("mods:scan")) as ModStatus[];
  const exact = list.find((m) => m.folderName === key);
  if (exact) return exact.folderName;
  // 显示名精确匹配
  const byName = list.filter((m) => m.displayName === key);
  if (byName.length === 1) return byName[0].folderName;
  if (byName.length > 1) {
    throw new Error(
      `「${key}」对应 ${byName.length} 个 mod，请改用 folderName：${byName.map((m) => m.folderName).join("、")}`
    );
  }
  // 模糊匹配
  const fuzzy = list.filter(
    (m) => m.displayName.toLowerCase().includes(key.toLowerCase()) || m.folderName.toLowerCase().includes(key.toLowerCase())
  );
  if (fuzzy.length === 1) return fuzzy[0].folderName;
  if (fuzzy.length > 1) {
    throw new Error(
      `「${key}」匹配到 ${fuzzy.length} 个 mod，请更具体：${fuzzy
        .slice(0, 8)
        .map((m) => `${m.displayName}(${m.folderName})`)
        .join("、")}`
    );
  }
  throw new Error(`未找到 mod：「${key}」`);
}

/* ------------------------------------------------------------------ */
/* JSON Schema 片段                                                    */
/* ------------------------------------------------------------------ */

const S = {
  string: (desc: string): Record<string, unknown> => ({ type: "string", description: desc }),
  number: (desc: string): Record<string, unknown> => ({ type: "number", description: desc }),
  integer: (desc: string): Record<string, unknown> => ({ type: "integer", description: desc }),
  bool: (desc: string): Record<string, unknown> => ({ type: "boolean", description: desc }),
  enum: (desc: string, values: string[]): Record<string, unknown> => ({
    type: "string",
    enum: values,
    description: desc
  }),
  array: (desc: string, items: Record<string, unknown>): Record<string, unknown> => ({
    type: "array",
    description: desc,
    items
  }),
  object: (desc: string, properties: Record<string, unknown>, required?: string[]): Record<string, unknown> => ({
    type: "object",
    description: desc,
    properties,
    ...(required ? { required } : {})
  })
};

/** 写操作统一带的幂等键参数 */
const IDEMPOTENCY_PROP = S.string(
  "幂等键（8-128 位字母数字）。同一操作重试时必须传同一个键，已执行过会直接返回上次结果；新操作请用新键。不传则自动生成。"
);

/* ------------------------------------------------------------------ */
/* 工具定义                                                            */
/* ------------------------------------------------------------------ */

function def(
  name: string,
  title: string,
  description: string,
  risk: AgentRisk,
  scope: AgentScope,
  properties: Record<string, unknown>,
  required: string[] | undefined,
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>,
  idempotent = false
): AgentTool {
  return {
    name,
    title,
    description,
    parameters: { type: "object", properties, ...(required?.length ? { required } : {}) },
    risk,
    scope,
    idempotent,
    run
  };
}

/** 幂等包装：同一键 + 同一工具 + 同一参数 → 回放 */
async function withIdempotency(
  ctx: ToolContext,
  toolName: string,
  args: Record<string, unknown>,
  fn: () => Promise<unknown>
): Promise<unknown> {
  const key = ctx.idempotencyKey(args.idempotency_key);
  const signature = `${toolName}::${key}`;
  if (ctx.idempotency.has(signature)) {
    return { replayed: true, result: ctx.idempotency.get(signature) };
  }
  const result = await fn();
  ctx.idempotency.set(signature, result);
  return result;
}

export const TOOLS: AgentTool[] = [
  /* ============================ 状态 ============================ */
  def(
    "get_status",
    "查看整体状态",
    "查看管理器整体状态：游戏目录是否连接、mod 总数与启用数、是否有冲突、游戏是否在运行、注入桥是否在线、存档槽数量。" +
      "任何任务开始前先调用它，了解当前环境。",
    "read",
    "status",
    {},
    undefined,
    async () => {
      const config = (await ipcbus.invoke("config:get")) as {
        gamePath: string;
        libraryPath: string;
        orderMode: string;
      };
      const [mods, dirCheck, gameRunning, injectStatus, slots] = (await Promise.all([
        ipcbus.invoke("mods:scan"),
        ipcbus.invoke("config:checkGameDir", config.gamePath),
        ipcbus.invoke("save:gameRunning"),
        ipcbus.invoke("inject:status"),
        ipcbus.invoke("save:slots")
      ])) as [
        ModStatus[],
        { ok: boolean; modCount: number; message: string },
        boolean,
        { online: boolean; ready: boolean; port: number; reason?: string },
        SaveSlot[]
      ];
      const enabled = mods.filter((m) => m.enabled);
      const totalBytes = mods.reduce((s, m) => s + m.sizeBytes, 0);
      return {
        config: {
          gamePath: config.gamePath,
          libraryPath: config.libraryPath,
          orderMode: config.orderMode,
          connected: dirCheck.ok,
          message: dirCheck.message
        },
        mods: {
          total: mods.length,
          enabled: enabled.length,
          disabled: mods.length - enabled.length,
          totalBytes,
          workshop: mods.filter((m) => m.origin === "workshop").length,
          withoutCategory: mods.filter((m) => !/^【[^】]+】/.test(m.displayName)).length
        },
        game: { running: gameRunning },
        inject: {
          online: injectStatus.online,
          ready: injectStatus.ready,
          port: injectStatus.port,
          reason: injectStatus.reason
        },
        saves: { slots: slots.length }
      };
    }
  ),

  /* ============================ Mod 查询 ============================ */
  def(
    "list_mods",
    "列出 Mod",
    "分页列出 mod，支持按关键词、启用状态、分类、来源、标签筛选。返回精简字段。" +
      "258 个 mod 一次全量返回会超出上下文，务必用筛选条件 + 分页。",
    "read",
    "mods_read",
    {
      keyword: S.string("按显示名 / 文件夹名 / 备注 / 标签模糊匹配"),
      enabled: S.enum("启用状态筛选", ["all", "on", "off"]),
      category: S.string("分类名（不含【】），如 前置 / 功能 / 美化 / 未分类"),
      origin: S.enum("来源筛选", ["all", "local", "workshop"]),
      tag: S.string("按标签精确筛选"),
      page: S.integer("页码，从 1 开始"),
      pageSize: S.integer("每页数量，最大 100，默认 20"),
      sortBy: S.enum("排序", ["order", "name", "size", "recent"])
    },
    undefined,
    async (args) => {
      const list = (await ipcbus.invoke("mods:scan")) as ModStatus[];
      const kw = asString(args.keyword).trim().toLowerCase();
      const enabled = asString(args.enabled, "all");
      const category = asString(args.category).trim();
      const origin = asString(args.origin, "all");
      const tag = asString(args.tag).trim();

      let filtered = list.filter((m) => {
        if (enabled === "on" && !m.enabled) return false;
        if (enabled === "off" && m.enabled) return false;
        if (origin !== "all" && (m.origin ?? "local") !== origin) return false;
        if (category) {
          const mm = /^【([^】]+)】/.exec(m.displayName);
          const cat = mm?.[1]?.trim() || "未分类";
          if (cat !== category) return false;
        }
        if (tag && !m.tags.some((t) => t.trim() === tag)) return false;
        if (!kw) return true;
        return (
          m.displayName.toLowerCase().includes(kw) ||
          m.folderName.toLowerCase().includes(kw) ||
          m.note.toLowerCase().includes(kw) ||
          m.tags.some((t) => t.toLowerCase().includes(kw))
        );
      });

      const sortBy = asString(args.sortBy, "order");
      if (sortBy === "name") filtered = [...filtered].sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN"));
      else if (sortBy === "size") filtered = [...filtered].sort((a, b) => b.sizeBytes - a.sizeBytes);
      else if (sortBy === "recent") filtered = [...filtered].sort((a, b) => (b.addedAt ?? "").localeCompare(a.addedAt ?? ""));
      else filtered = [...filtered].sort((a, b) => a.order - b.order);

      const page = paginate(filtered, args.page, args.pageSize);
      return {
        ...page,
        items: page.items.map(slimMod),
        note: page.total > page.items.length ? `共 ${page.total} 个，本页只返回 ${page.items.length} 个，翻页请调大 page` : undefined
      };
    }
  ),

  def(
    "get_mod",
    "查看单个 Mod 详情",
    "按 folderName 或显示名查单个 mod 的完整信息。名称不唯一时会报错并列出候选。",
    "read",
    "mods_read",
    { mod: S.string("mod 的 folderName（唯一标识）或完整显示名") },
    ["mod"],
    async (args, ctx) => {
      const key = await resolveModKey(ctx, args.mod);
      const list = (await ipcbus.invoke("mods:scan")) as ModStatus[];
      const found = list.find((m) => m.folderName === key);
      if (!found) throw new Error(`未找到 mod：${key}`);
      return slimMod(found);
    }
  ),

  def(
    "get_mod_categories",
    "统计分类",
    "统计各分类下的 mod 数量与启用数量。用于回答「哪个分类最多」「前置框架有几个」这类问题。",
    "read",
    "mods_read",
    {},
    undefined,
    async () => {
      const list = (await ipcbus.invoke("mods:scan")) as ModStatus[];
      const map = new Map<string, { total: number; enabled: number; bytes: number }>();
      for (const m of list) {
        const mm = /^【([^】]+)】/.exec(m.displayName);
        const cat = mm?.[1]?.trim() || "未分类";
        const cur = map.get(cat) ?? { total: 0, enabled: 0, bytes: 0 };
        cur.total += 1;
        if (m.enabled) cur.enabled += 1;
        cur.bytes += m.sizeBytes;
        map.set(cat, cur);
      }
      const items = [...map.entries()]
        .map(([name, v]) => ({ name, ...v }))
        .sort((a, b) => b.total - a.total);
      return { items, total: list.length };
    }
  ),

  def(
    "list_tags",
    "列出全部标签",
    "列出所有已使用的标签及其 mod 数量，按数量降序。",
    "read",
    "mods_read",
    {},
    undefined,
    async () => {
      const list = (await ipcbus.invoke("mods:scan")) as ModStatus[];
      const map = new Map<string, number>();
      for (const m of list) for (const t of m.tags) {
        const k = t.trim();
        if (k) map.set(k, (map.get(k) ?? 0) + 1);
      }
      return { items: [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count) };
    }
  ),

  def(
    "get_mod_tree",
    "浏览 Mod 内部结构",
    "查看某个 mod 的目录树（内容结构），用于判断它改了什么、属于哪类内容。",
    "read",
    "mods_read",
    {
      mod: S.string("mod 的 folderName 或显示名"),
      maxNodes: S.integer("最多返回的节点数，默认 80，最大 300")
    },
    ["mod"],
    async (args, ctx) => {
      const key = await resolveModKey(ctx, args.mod);
      const tree = (await ipcbus.invoke("mod:tree", key)) as Array<{
        name: string;
        relPath: string;
        dir: boolean;
        sizeBytes: number;
        children: unknown[];
      }>;
      const limit = Math.max(10, Math.min(300, asNumber(args.maxNodes, 80)));
      const out: Array<{ relPath: string; name: string; dir: boolean; depth: number }> = [];
      let truncated = false;
      type Node = { name: string; relPath: string; dir: boolean; children?: Node[] };
      const walk = (nodes: Node[], depth: number): void => {
        for (const n of nodes) {
          if (out.length >= limit) {
            truncated = true;
            return;
          }
          out.push({ relPath: n.relPath, name: n.name, dir: n.dir, depth });
          if (n.dir && Array.isArray(n.children) && n.children.length) walk(n.children, depth + 1);
          if (truncated) return;
        }
      };
      walk(tree as Node[], 0);
      return { mod: key, nodes: out, totalNodes: out.length, truncated };
    }
  ),

  /* ============================ Mod 写入 ============================ */
  def(
    "enable_mod",
    "启用 Mod",
    "把一个或多个 mod 从库目录移入游戏目录（启用）。可批量。",
    "write",
    "mods_write",
    {
      mods: S.array("要启用的 mod（folderName 或显示名）", S.string("mod 标识")),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["mods"],
    async (args, ctx) =>
      withIdempotency(ctx, "enable_mod", args, async () => {
        const given = Array.isArray(args.mods) ? args.mods : [args.mods];
        const keys: string[] = [];
        for (const g of given) keys.push(await resolveModKey(ctx, g));
        const results: Array<{ mod: string; ok: boolean; message: string }> = [];
        for (const key of keys) {
          const r = (await ipcbus.invoke("mods:enable", key)) as { ok: boolean; message: string };
          results.push({ mod: key, ok: r.ok, message: r.message });
        }
        return { results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
      }),
    true
  ),

  def(
    "disable_mod",
    "禁用 Mod",
    "把一个或多个 mod 从游戏目录移回库目录（禁用）。可批量。",
    "write",
    "mods_write",
    {
      mods: S.array("要禁用的 mod（folderName 或显示名）", S.string("mod 标识")),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["mods"],
    async (args, ctx) =>
      withIdempotency(ctx, "disable_mod", args, async () => {
        const given = Array.isArray(args.mods) ? args.mods : [args.mods];
        const keys: string[] = [];
        for (const g of given) keys.push(await resolveModKey(ctx, g));
        const results: Array<{ mod: string; ok: boolean; message: string }> = [];
        for (const key of keys) {
          const r = (await ipcbus.invoke("mods:disable", key)) as { ok: boolean; message: string };
          results.push({ mod: key, ok: r.ok, message: r.message });
        }
        return { results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
      }),
    true
  ),

  def(
    "set_mod_meta",
    "修改 Mod 备注 / 标签 / 显示名",
    "修改 mod 的显示名、备注或标签。tags 传数组会整体覆盖现有标签。",
    "write",
    "mods_write",
    {
      mod: S.string("mod 的 folderName 或显示名"),
      displayName: S.string("新的显示名（含【分类】前缀）"),
      note: S.string("新的备注"),
      tags: S.array("新的标签数组（整体覆盖）", S.string("标签")),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["mod"],
    async (args, ctx) =>
      withIdempotency(ctx, "set_mod_meta", args, async () => {
        const key = await resolveModKey(ctx, args.mod);
        const patch: Record<string, unknown> = {};
        if (typeof args.displayName === "string") patch.displayName = args.displayName;
        if (typeof args.note === "string") patch.note = args.note;
        if (Array.isArray(args.tags)) patch.tags = args.tags.map((t) => asString(t));
        if (Object.keys(patch).length === 0) throw new Error("至少要给出 displayName / note / tags 之一");
        return await ipcbus.invoke("mods:updateMeta", key, patch);
      }),
    true
  ),

  def(
    "apply_mod_order",
    "调整加载顺序",
    "按给定顺序重排 mod。未列出的 mod 会保持在已列出项之后（按原顺序）。" +
      "注意：当前排序模式为 prefix 时会真实重命名游戏目录里的文件夹。",
    "write",
    "mods_write",
    {
      order: S.array("期望的 mod 顺序（folderName 或显示名）", S.string("mod 标识")),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["order"],
    async (args, ctx) =>
      withIdempotency(ctx, "apply_mod_order", args, async () => {
        const given = Array.isArray(args.order) ? args.order : [];
        if (given.length === 0) throw new Error("order 不能为空");
        const keys: string[] = [];
        for (const g of given) keys.push(await resolveModKey(ctx, g));
        const config = (await ipcbus.invoke("config:get")) as { orderMode: string };
        return await ipcbus.invoke("mods:applyOrder", keys, config.orderMode);
      }),
    true
  ),

  def(
    "remove_mod",
    "卸载或删除 Mod",
    "uninstall = 移出游戏目录并从列表移除（文件留在库目录，可重新导入）；delete = 彻底删除文件，不可恢复。",
    "danger",
    "mods_write",
    {
      mod: S.string("mod 的 folderName 或显示名"),
      mode: S.enum("uninstall 只移除记录 / delete 彻底删除文件", ["uninstall", "delete"]),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["mod", "mode"],
    async (args, ctx) =>
      withIdempotency(ctx, "remove_mod", args, async () => {
        const key = await resolveModKey(ctx, args.mod);
        const mode = asString(args.mode) === "delete" ? "delete" : "uninstall";
        return await ipcbus.invoke("mods:remove", key, mode);
      }),
    true
  ),

  def(
    "import_mods",
    "从本地路径导入 Mod",
    "从本机文件夹导入 mod（支持深层嵌套的整理包，会自动探测 mod 实体）。导入后默认处于禁用状态。" +
      "路径必须是真实存在的本机绝对路径。",
    "write",
    "mods_write",
    {
      paths: S.array("本机绝对路径数组（文件夹）", S.string("绝对路径")),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["paths"],
    async (args, ctx) =>
      withIdempotency(ctx, "import_mods", args, async () => {
        const paths = (Array.isArray(args.paths) ? args.paths : [args.paths]).map((p) => asString(p)).filter(Boolean);
        if (paths.length === 0) throw new Error("paths 不能为空");
        for (const p of paths) {
          if (!/^[a-zA-Z]:[\\/]/.test(p)) throw new Error(`只接受本机绝对路径：${p}`);
        }
        const candidates = (await ipcbus.invoke("import:inspect", paths)) as Array<{ folderName: string | null; path: string; conflict: string; message: string }>;
        const ok = candidates.filter((c) => c.folderName);
        if (ok.length === 0) {
          return { imported: [], skipped: candidates.map((c) => ({ path: c.path, reason: c.message })), failed: [], note: "没有探测到可导入的 mod" };
        }
        const res = (await ipcbus.invoke("import:run", ok.map((c) => c.path))) as {
          imported: string[];
          skipped: Array<{ path: string; reason: string }>;
          failed: Array<{ path: string; reason: string }>;
        };
        return { ...res, inspected: candidates.length };
      }),
    true
  ),

  /* ============================ 档案 ============================ */
  def(
    "list_profiles",
    "列出配置档案",
    "列出所有配置档案（名称 -> 启用的 mod 列表）及当前激活的档案。",
    "read",
    "profiles",
    {},
    undefined,
    async () => {
      const r = (await ipcbus.invoke("profile:list")) as { profiles: Record<string, string[]>; active: string };
      const mods = (await ipcbus.invoke("mods:scan")) as ModStatus[];
      const byBase = new Map(mods.map((m) => [m.folderName, m.displayName]));
      return {
        active: r.active,
        items: Object.entries(r.profiles).map(([name, bases]) => ({
          name,
          count: bases.length,
          missing: bases.filter((b) => !byBase.has(b)),
          mods: bases.slice(0, 40).map((b) => ({ folderName: b, displayName: byBase.get(b) ?? b }))
        }))
      };
    }
  ),

  def(
    "save_profile",
    "保存当前配置为档案",
    "把当前启用的 mod 组合保存成一个新的配置档案。",
    "write",
    "profiles",
    { name: S.string("档案名"), idempotency_key: IDEMPOTENCY_PROP },
    ["name"],
    async (args, ctx) =>
      withIdempotency(ctx, "save_profile", args, async () => ipcbus.invoke("profile:save", asString(args.name))),
    true
  ),

  def(
    "apply_profile",
    "应用配置档案",
    "应用一个已保存的配置档案：把不在档案里的 mod 全部禁用，在档案里的全部启用。" +
      "这是一次性改动大量 mod 的操作，建议先调用 create_backup 备份。",
    "write",
    "profiles",
    { name: S.string("档案名"), idempotency_key: IDEMPOTENCY_PROP },
    ["name"],
    async (args, ctx) =>
      withIdempotency(ctx, "apply_profile", args, async () => ipcbus.invoke("profile:apply", asString(args.name))),
    true
  ),

  def(
    "delete_profile",
    "删除配置档案",
    "删除一个配置档案（只删记录，不影响 mod 文件）。",
    "write",
    "profiles",
    { name: S.string("档案名"), idempotency_key: IDEMPOTENCY_PROP },
    ["name"],
    async (args, ctx) =>
      withIdempotency(ctx, "delete_profile", args, async () => ipcbus.invoke("profile:delete", asString(args.name))),
    true
  ),

  /* ============================ 备份 ============================ */
  def(
    "create_backup",
    "创建备份",
    "创建备份。state = 只备份管理器状态（快）；full = 备份全部 mod 文件（慢，占空间）。" +
      "在做任何批量改动之前都应该先建一个备份。",
    "write",
    "backups",
    {
      kind: S.enum("备份类型", ["state", "full"]),
      label: S.string("备注（便于日后辨认）"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["kind"],
    async (args, ctx) =>
      withIdempotency(ctx, "create_backup", args, async () =>
        ipcbus.invoke("backup:create", asString(args.kind) === "full" ? "full" : "state", asString(args.label))
      ),
    true
  ),

  def(
    "list_backups",
    "列出备份",
    "列出全部备份及其类型、大小、时间。",
    "read",
    "backups",
    {},
    undefined,
    async () => {
      const list = (await ipcbus.invoke("backup:list")) as Array<{
        name: string;
        createdAt: string;
        sizeBytes: number;
        modCount: number;
      }>;
      return {
        total: list.length,
        items: list.map((b) => ({
          name: b.name,
          createdAt: b.createdAt,
          sizeBytes: b.sizeBytes,
          modCount: b.modCount
        }))
      };
    }
  ),

  def(
    "restore_backup",
    "恢复备份",
    "把 mod 状态恢复到某个备份。full 备份会覆盖游戏目录与库目录中的 mod 文件，不可逆。",
    "danger",
    "backups",
    { name: S.string("备份名（从 list_backups 获取）"), idempotency_key: IDEMPOTENCY_PROP },
    ["name"],
    async (args, ctx) =>
      withIdempotency(ctx, "restore_backup", args, async () => ipcbus.invoke("backup:restore", asString(args.name))),
    true
  ),

  def(
    "delete_backup",
    "删除备份",
    "删除一个备份目录，不可恢复。",
    "danger",
    "backups",
    { name: S.string("备份名"), idempotency_key: IDEMPOTENCY_PROP },
    ["name"],
    async (args, ctx) =>
      withIdempotency(ctx, "delete_backup", args, async () => ipcbus.invoke("backup:delete", asString(args.name))),
    true
  ),

  /* ============================ 检查 ============================ */
  def(
    "detect_conflicts",
    "检测文件冲突",
    "扫描已启用的 mod，找出被多个 mod 同时提供的同名文件（冲突）。结果可能很多，已做裁剪。",
    "read",
    "check",
    { maxGroups: S.integer("最多返回的冲突组数，默认 20，最大 100") },
    undefined,
    async (args) => {
      const rep = (await ipcbus.invoke("conflict:detect")) as {
        scanned: number;
        elapsedMs: number;
        groups: Array<{
          relPath: string;
          kind: string;
          severity: string;
          mods: Array<{ folderName: string; displayName: string; enabled: boolean }>;
        }>;
        warnings: string[];
        truncatedMods: number;
      };
      const limit = Math.max(1, Math.min(100, asNumber(args.maxGroups, 20)));
      const bySeverity: Record<string, number> = {};
      for (const g of rep.groups) bySeverity[g.severity] = (bySeverity[g.severity] ?? 0) + 1;
      return {
        scanned: rep.scanned,
        elapsedMs: rep.elapsedMs,
        totalGroups: rep.groups.length,
        bySeverity,
        warnings: rep.warnings,
        truncatedMods: rep.truncatedMods,
        groups: rep.groups.slice(0, limit).map((g) => ({
          relPath: g.relPath,
          kind: g.kind,
          severity: g.severity,
          mods: g.mods.map((m) => ({ folderName: m.folderName, displayName: m.displayName }))
        })),
        truncated: rep.groups.length > limit
      };
    }
  ),

  def(
    "check_dependencies",
    "检查前置依赖",
    "检查依赖的框架类 mod（【前置】分类）是否已启用。error 级表示有 mod 依赖的框架没开。",
    "read",
    "check",
    {},
    undefined,
    async () => ipcbus.invoke("deps:check")
  ),

  def(
    "check_health",
    "健康检查",
    "检查 mod 的健康问题：缺 cache、缺预览图、体积过大、空目录、孤立文件、重复 mod 等。",
    "read",
    "check",
    { maxIssues: S.integer("最多返回的问题数，默认 30，最大 200") },
    undefined,
    async (args) => {
      const rep = (await ipcbus.invoke("health:check")) as {
        total: number;
        score: number;
        elapsedMs: number;
        issues: Array<{
          level: string;
          kind: string;
          title: string;
          detail: string;
          mods: Array<{ folderName: string; displayName: string; enabled: boolean }>;
        }>;
      };
      const limit = Math.max(1, Math.min(200, asNumber(args.maxIssues, 30)));
      const byLevel: Record<string, number> = {};
      for (const i of rep.issues) byLevel[i.level] = (byLevel[i.level] ?? 0) + 1;
      return {
        total: rep.total,
        score: rep.score,
        elapsedMs: rep.elapsedMs,
        issueCount: rep.issues.length,
        byLevel,
        issues: rep.issues.slice(0, limit).map((i) => ({
          level: i.level,
          kind: i.kind,
          title: i.title,
          detail: i.detail,
          mods: i.mods.slice(0, 6).map((m) => ({ folderName: m.folderName, displayName: m.displayName }))
        })),
        truncated: rep.issues.length > limit
      };
    }
  ),

  def(
    "search_files",
    "反向搜索文件",
    "按文件名反向搜索：哪些 mod 提供了包含该关键词的文件。用于定位「某个功能是哪个 mod 改的」。",
    "read",
    "check",
    {
      query: S.string("文件名关键词"),
      onlyEnabled: S.bool("是否只看已启用的 mod，默认 true"),
      maxHits: S.integer("最多返回的命中数，默认 30，最大 200")
    },
    ["query"],
    async (args) => {
      const rep = (await ipcbus.invoke("files:search", asString(args.query), asBool(args.onlyEnabled, true))) as {
        query: string;
        scanned: number;
        elapsedMs: number;
        hits: Array<{ relPath: string; mods: Array<{ folderName: string; displayName: string; enabled: boolean }> }>;
      };
      const limit = Math.max(1, Math.min(200, asNumber(args.maxHits, 30)));
      return {
        query: rep.query,
        scanned: rep.scanned,
        elapsedMs: rep.elapsedMs,
        totalHits: rep.hits.length,
        hits: rep.hits.slice(0, limit).map((h) => ({
          relPath: h.relPath,
          mods: h.mods.map((m) => ({ folderName: m.folderName, displayName: m.displayName, enabled: m.enabled }))
        })),
        truncated: rep.hits.length > limit
      };
    }
  ),

  def(
    "diagnose_log",
    "诊断游戏日志",
    "解析游戏日志，列出加载失败的 mod、缺失依赖、异常信息。",
    "read",
    "check",
    {},
    undefined,
    async () => ipcbus.invoke("log:diagnose")
  ),

  def(
    "preflight",
    "启动前自检",
    "启动游戏前的自检：汇总冲突、依赖、数量、体积四类风险。ok=false 表示有阻断项，不该启动。",
    "read",
    "check",
    {},
    undefined,
    async () => ipcbus.invoke("game:preflight")
  ),

  /* ============================ 启动 ============================ */
  def(
    "launch_game",
    "启动游戏",
    "启动游戏。启动前应先调用 preflight 确认没有阻断项。",
    "write",
    "launch",
    { idempotency_key: IDEMPOTENCY_PROP },
    undefined,
    async (args, ctx) => withIdempotency(ctx, "launch_game", args, async () => ipcbus.invoke("game:launch")),
    true
  ),

  /* ============================ 创意工坊 ============================ */
  def(
    "workshop_browse",
    "浏览创意工坊",
    "浏览 Steam 创意工坊的 mod 列表（需要联网）。sort 可选 trend / mostrecent / toprated / mostsubscribed。",
    "read",
    "workshop_read",
    {
      page: S.integer("页码，从 1 开始"),
      sort: S.enum("排序方式", ["trend", "mostrecent", "toprated", "mostsubscribed"]),
      search: S.string("搜索关键词"),
      pageSize: S.integer("最多返回条数，默认 15，最大 30")
    },
    undefined,
    async (args) => {
      const sort = asString(args.sort, "trend");
      const list = (await ipcbus.invoke(
        "workshop:list",
        Math.max(1, asNumber(args.page, 1)),
        sort,
        asString(args.search)
      )) as {
        items: Array<{
          id: string;
          title: string;
          summary: string;
          sizeBytes: number;
          subscriptions: number;
          favorited: number;
          views: number;
          tags: string[];
          updatedAt: number;
        }>;
        page: number;
        totalPages: number;
        totalCount: number;
      };
      const limit = Math.max(1, Math.min(30, asNumber(args.pageSize, 15)));
      return {
        page: list.page,
        totalPages: list.totalPages,
        totalCount: list.totalCount,
        items: list.items.slice(0, limit).map((i) => ({
          id: i.id,
          title: i.title,
          summary: asString(i.summary).slice(0, 160),
          tags: i.tags,
          subscriptions: i.subscriptions,
          favorited: i.favorited,
          views: i.views,
          sizeBytes: i.sizeBytes,
          updatedAt: i.updatedAt
        })),
        truncated: list.items.length > limit
      };
    }
  ),

  def(
    "workshop_detail",
    "查看工坊条目详情",
    "查看某个工坊条目的描述、预览图与体积。",
    "read",
    "workshop_read",
    { id: S.string("工坊条目 ID（纯数字）") },
    ["id"],
    async (args) => {
      const id = asString(args.id).trim();
      if (!/^\d+$/.test(id)) throw new Error("工坊 ID 必须是纯数字");
      const d = (await ipcbus.invoke("workshop:detail", id)) as Record<string, unknown>;
      return { ...d, description: asString(d.description).slice(0, 1200) };
    }
  ),

  def(
    "workshop_library",
    "查看我的工坊库",
    "三方对照：订阅 / 已下载 / 已导入。用于回答「我订阅了但游戏里为什么没有」——" +
      "如果某条目 subscribed=true、downloaded=false，说明 Steam 还没下完。",
    "read",
    "workshop_read",
    {
      only: S.enum("筛选", ["all", "unimported", "pending"]),
      page: S.integer("页码"),
      pageSize: S.integer("每页数量，最大 100，默认 20")
    },
    undefined,
    async (args) => {
      const lib = (await ipcbus.invoke("workshop:subscriptions")) as {
        installed: boolean;
        userDataFound: boolean;
        items: Array<Record<string, unknown>>;
        counts: Record<string, number>;
      };
      const only = asString(args.only, "all");
      let items = lib.items;
      if (only === "unimported") items = items.filter((i) => i.downloaded && !i.imported);
      else if (only === "pending") items = items.filter((i) => i.subscribed && !i.downloaded);
      const page = paginate(items, args.page, args.pageSize);
      return { installed: lib.installed, userDataFound: lib.userDataFound, counts: lib.counts, ...page };
    }
  ),

  def(
    "workshop_download",
    "加入工坊下载队列",
    "把工坊条目加入下载队列（唤起 Steam 下载）。下载完成后会自动导入到 mod 库。" +
      "只能加入未下载的条目；已下载的会被跳过。",
    "write",
    "workshop_write",
    {
      ids: S.array("工坊条目 ID 数组", S.string("纯数字 ID")),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["ids"],
    async (args, ctx) =>
      withIdempotency(ctx, "workshop_download", args, async () => {
        const ids = (Array.isArray(args.ids) ? args.ids : [args.ids]).map((i) => asString(i).trim()).filter(Boolean);
        if (ids.length === 0) throw new Error("ids 不能为空");
        for (const id of ids) if (!/^\d+$/.test(id)) throw new Error(`非法工坊 ID：${id}`);
        // 标题只用于队列显示，失败不影响入队
        const titles = new Map<string, string>();
        for (const id of ids) {
          try {
            const d = (await ipcbus.invoke("workshop:detail", id)) as { id: string };
            titles.set(id, String((d as Record<string, unknown>).title ?? id));
          } catch {
            titles.set(id, id);
          }
        }
        const res = (await ipcbus.invoke(
          "queue:enqueue",
          ids.map((id) => ({ id, title: titles.get(id) ?? id }))
        )) as { added: number; skipped: number };
        return {
          queued: res.added,
          skippedAlreadyDownloaded: res.skipped,
          note: res.added > 0 ? "已加入下载队列，下载完成后会自动导入 mod 库。可用 queue_status 查看进度。" : "全部条目已在本地，无需下载。"
        };
      }),
    true
  ),

  def(
    "workshop_import_downloaded",
    "导入已下载的工坊条目",
    "把 Steam 已下载但还没导入的工坊条目导入到 mod 库。",
    "write",
    "workshop_write",
    {
      ids: S.array("工坊条目 ID 数组", S.string("纯数字 ID")),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["ids"],
    async (args, ctx) =>
      withIdempotency(ctx, "workshop_import_downloaded", args, async () => {
        const ids = (Array.isArray(args.ids) ? args.ids : [args.ids]).map((i) => asString(i).trim()).filter(Boolean);
        if (ids.length === 0) throw new Error("ids 不能为空");
        return await ipcbus.invoke("workshop:importDownloaded", ids);
      }),
    true
  ),

  def(
    "queue_status",
    "查看下载队列",
    "查看当前下载队列的状态与进度。",
    "read",
    "workshop_read",
    {},
    undefined,
    async () => {
      const snap = (await ipcbus.invoke("queue:state")) as {
        running: boolean;
        items: Array<{
          id: string;
          title: string;
          state: string;
          message: string;
          percent: number;
          bytes: number;
          expectBytes: number;
        }>;
      };
      return {
        running: snap.running,
        total: snap.items.length,
        items: snap.items.slice(0, 30).map((i) => ({
          id: i.id,
          title: i.title,
          state: i.state,
          message: i.message,
          percent: i.percent,
          bytes: i.bytes,
          expectBytes: i.expectBytes
        })),
        truncated: snap.items.length > 30
      };
    }
  ),

  def(
    "check_updates",
    "检查 Mod 更新",
    "检查来自创意工坊的 mod 是否有新版本（需要联网）。只会检查有工坊 ID 的 mod。",
    "read",
    "workshop_read",
    {},
    undefined,
    async () => {
      const list = (await ipcbus.invoke("update:check")) as Array<{
        id: string;
        folderName: string;
        displayName: string;
        remoteUpdatedAt: number;
        localAddedAt: number;
        hasUpdate: boolean;
        gone: boolean;
      }>;
      const withUpdate = list.filter((u) => u.hasUpdate);
      const gone = list.filter((u) => u.gone);
      return {
        checked: list.length,
        updatable: withUpdate.length,
        gone: gone.length,
        items: withUpdate.slice(0, 40).map((u) => ({
          workshopId: u.id,
          folderName: u.folderName,
          displayName: u.displayName,
          remoteUpdatedAt: u.remoteUpdatedAt,
          localAddedAt: u.localAddedAt
        })),
        truncated: withUpdate.length > 40
      };
    }
  ),

  /* ============================ 存档读取 ============================ */
  def(
    "list_saves",
    "列出存档槽",
    "列出全部存档槽，返回 slot_ref（后续存档操作必须用这个引用，不要自己拼路径）。",
    "read",
    "save_read",
    {},
    undefined,
    async (_args, ctx) => {
      const slots = (await ipcbus.invoke("save:slots")) as SaveSlot[];
      return { items: slots.map((s) => slimSlot(s, ctx)), total: slots.length };
    }
  ),

  def(
    "read_save",
    "读取存档主角数据",
    "读取某个存档槽里的主角完整数据：属性、背包物品、气运、世界天数与难度。" +
      "属性返回 semantic name（hp/attack）与中文名；物品较多时只返回前 maxItems 个。",
    "read",
    "save_read",
    {
      slot_ref: S.string("存档槽引用（从 list_saves 获得）"),
      maxItems: S.integer("最多返回的背包物品数，默认 60，最大 300")
    },
    ["slot_ref"],
    async (args, ctx) => {
      const slotDir = ctx.resolveRef("slot", args.slot_ref);
      const snap = (await ipcbus.invoke("save:player", slotDir)) as {
        slotId: string;
        name: string;
        sex: number;
        attributes: Array<{ name: string; key: string; cn: string; group: string; value: number; min: number; max: number }>;
        inventory: Array<{ soleId: string; itemId: number; count: number; cn: string; category: string }>;
        destinies: Array<{ id: number; cn: string; level: number }>;
        worldDay: number;
        gameLevel: number;
      };
      const maxItems = Math.max(1, Math.min(300, asNumber(args.maxItems, 60)));
      return {
        slotId: snap.slotId,
        name: snap.name,
        sex: snap.sex,
        worldDay: snap.worldDay,
        gameLevel: snap.gameLevel,
        attributes: snap.attributes.map((a) => ({
          name: a.name,
          key: a.key,
          cn: a.cn,
          group: a.group,
          value: a.value,
          min: a.min,
          max: a.max
        })),
        inventory: snap.inventory.slice(0, maxItems).map((i) => ({
          soleId: i.soleId,
          itemId: i.itemId,
          cn: i.cn,
          category: i.category,
          count: i.count
        })),
        inventoryTotal: snap.inventory.length,
        inventoryTruncated: snap.inventory.length > maxItems,
        destinies: snap.destinies.map((d) => ({ id: d.id, cn: d.cn, level: d.level }))
      };
    }
  ),

  def(
    "list_save_attributes",
    "列出可修改的属性",
    "列出全部 51 个可修改属性的语义名、中文名、分组与取值范围。写属性前先查这个，确认 name 与范围。",
    "read",
    "save_read",
    {},
    undefined,
    async () => {
      const cat = (await ipcbus.invoke("save:catalog")) as {
        attributes: Array<{ key: string; name: string; cn: string; group: string; min: number; max: number }>;
      };
      return {
        items: cat.attributes.map((a) => ({
          name: a.name,
          cn: a.cn,
          group: a.group,
          min: a.min,
          max: a.max
        })),
        total: cat.attributes.length
      };
    }
  ),

  def(
    "search_items",
    "搜索物品字典",
    "在物品字典（3222 个物品）里搜索，返回物品 ID 与中文名。加物品前必须先查这个拿到准确的 itemId。",
    "read",
    "save_read",
    {
      keyword: S.string("中文名关键词，如 灵石 / 筑基丹"),
      pageSize: S.integer("最多返回条数，默认 20，最大 100")
    },
    ["keyword"],
    async (args) => {
      const cat = (await ipcbus.invoke("save:catalog")) as {
        items: Array<{ id: number; cn: string; cat: string; lv: number; worth: number }>;
        currencies: Array<{ id: number; cn: string; max: number }>;
      };
      const kw = asString(args.keyword).trim().toLowerCase();
      if (!kw) throw new Error("keyword 不能为空");
      const limit = Math.max(1, Math.min(100, asNumber(args.pageSize, 20)));
      const hits = cat.items.filter((i) => i.cn.toLowerCase().includes(kw));
      return {
        keyword: kw,
        total: hits.length,
        items: hits.slice(0, limit).map((i) => ({ itemId: i.id, cn: i.cn, cat: i.cat, lv: i.lv, worth: i.worth })),
        currencies: cat.currencies.map((c) => ({ currencyId: c.id, cn: c.cn, max: c.max })),
        truncated: hits.length > limit
      };
    }
  ),

  def(
    "list_save_snapshots",
    "列出存档快照",
    "列出已创建的存档快照（改档前的自动备份）。",
    "read",
    "save_read",
    {},
    undefined,
    async () => {
      const list = (await ipcbus.invoke("save:list")) as Array<{
        name: string;
        createdAt: string;
        sizeBytes: number;
        fileCount: number;
        label: string;
      }>;
      return {
        total: list.length,
        items: list.slice(0, 40).map((s) => ({
          name: s.name,
          createdAt: s.createdAt,
          sizeBytes: s.sizeBytes,
          fileCount: s.fileCount,
          label: s.label
        })),
        truncated: list.length > 40
      };
    }
  ),

  /* ============================ 存档写入 ============================ */
  def(
    "set_save_attributes",
    "修改存档属性",
    "修改存档里主角的属性。attributes 是 {name, value} 数组，name 用语义名（hp / attack / luck 等，" +
      "从 list_save_attributes 获取）。数值会被夹到合法范围。" +
      "游戏运行中改盘会被游戏退出时覆盖，因此运行中改档会直接失败——请改用 inject_set_attribute。" +
      "执行前会自动备份存档。",
    "danger",
    "save_write",
    {
      slot_ref: S.string("存档槽引用（从 list_saves 获得）"),
      attributes: S.array(
        "要修改的属性列表",
        S.object("单个属性", { name: S.string("属性语义名，如 hp"), value: S.number("目标值") }, ["name", "value"])
      ),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["slot_ref", "attributes"],
    async (args, ctx) =>
      withIdempotency(ctx, "set_save_attributes", args, async () => {
        const slotDir = ctx.resolveRef("slot", args.slot_ref);
        const list = Array.isArray(args.attributes) ? args.attributes : [];
        if (list.length === 0) throw new Error("attributes 不能为空");
        const patches = list.map((a) => ({
          key: asString((a as Record<string, unknown>).name),
          value: asNumber((a as Record<string, unknown>).value)
        }));
        return await ipcbus.invoke("save:applyAttributes", slotDir, patches);
      }),
    true
  ),

  def(
    "set_save_world",
    "修改世界天数 / 难度",
    "修改存档的世界天数（worldDay）与难度（gameLevel，1=普通 2=困难 3=极难 4=地狱 5=洪荒）。" +
      "游戏必须已退出。执行前会自动备份。",
    "danger",
    "save_write",
    {
      slot_ref: S.string("存档槽引用"),
      worldDay: S.integer("世界天数"),
      gameLevel: S.integer("难度 1-5"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["slot_ref"],
    async (args, ctx) =>
      withIdempotency(ctx, "set_save_world", args, async () => {
        const slotDir = ctx.resolveRef("slot", args.slot_ref);
        const patch: Record<string, unknown> = {};
        if (args.worldDay !== undefined) patch.worldDay = asNumber(args.worldDay);
        if (args.gameLevel !== undefined) patch.gameLevel = asNumber(args.gameLevel);
        if (Object.keys(patch).length === 0) throw new Error("至少给出 worldDay 或 gameLevel");
        return await ipcbus.invoke("save:applyWorld", slotDir, patch);
      }),
    true
  ),

  def(
    "add_save_item",
    "给存档添加物品",
    "给存档背包添加物品。itemId 必须来自 search_items 的结果。游戏必须已退出。执行前会自动备份。",
    "danger",
    "save_write",
    {
      slot_ref: S.string("存档槽引用"),
      itemId: S.integer("物品 ID（从 search_items 获取）"),
      count: S.integer("数量，默认 1"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["slot_ref", "itemId"],
    async (args, ctx) =>
      withIdempotency(ctx, "add_save_item", args, async () => {
        const slotDir = ctx.resolveRef("slot", args.slot_ref);
        return await ipcbus.invoke("save:addItem", slotDir, asNumber(args.itemId), Math.max(1, asNumber(args.count, 1)));
      }),
    true
  ),

  def(
    "set_save_item_count",
    "修改存档物品数量",
    "把背包里某个物品的数量改成指定值；count 传 0 表示移除该物品。游戏必须已退出。执行前会自动备份。",
    "danger",
    "save_write",
    {
      slot_ref: S.string("存档槽引用"),
      soleId: S.string("物品唯一 ID（从 read_save 的 inventory 里取）"),
      count: S.integer("目标数量，0 表示移除"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["slot_ref", "soleId", "count"],
    async (args, ctx) =>
      withIdempotency(ctx, "set_save_item_count", args, async () => {
        const slotDir = ctx.resolveRef("slot", args.slot_ref);
        return await ipcbus.invoke("save:applyItem", slotDir, asString(args.soleId), asNumber(args.count));
      }),
    true
  ),

  def(
    "set_save_currency",
    "修改存档货币",
    "设置存档里的货币数量（灵石 / 宗门贡献 / 城主令）。currencyId 从 search_items 的 currencies 里取。" +
      "游戏必须已退出。执行前会自动备份。",
    "danger",
    "save_write",
    {
      slot_ref: S.string("存档槽引用"),
      currencyId: S.integer("货币 ID（如 10001 = 灵石）"),
      value: S.integer("目标数量"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["slot_ref", "currencyId", "value"],
    async (args, ctx) =>
      withIdempotency(ctx, "set_save_currency", args, async () => {
        const slotDir = ctx.resolveRef("slot", args.slot_ref);
        return await ipcbus.invoke("save:applyCurrency", slotDir, asNumber(args.currencyId), asNumber(args.value));
      }),
    true
  ),

  def(
    "create_save_snapshot",
    "创建存档快照",
    "给整个存档目录打一个快照备份。改档前建议先做一次。",
    "write",
    "save_write",
    { label: S.string("备注"), idempotency_key: IDEMPOTENCY_PROP },
    undefined,
    async (args, ctx) =>
      withIdempotency(ctx, "create_save_snapshot", args, async () =>
        ipcbus.invoke("save:create", asString(args.label) || "AI 助手创建")
      ),
    true
  ),

  def(
    "restore_save_snapshot",
    "恢复存档快照",
    "把存档目录恢复成某个快照的内容。覆盖当前存档，不可逆。",
    "danger",
    "save_write",
    { name: S.string("快照名（从 list_save_snapshots 获取）"), idempotency_key: IDEMPOTENCY_PROP },
    ["name"],
    async (args, ctx) =>
      withIdempotency(ctx, "restore_save_snapshot", args, async () =>
        ipcbus.invoke("save:restore", asString(args.name))
      ),
    true
  ),

  /* ============================ 内存注入 ============================ */
  def(
    "inject_status",
    "查看注入桥状态",
    "查看内存注入桥的状态：online=桥是否可达；ready=游戏是否已进入存档（只有进档后主角数据才存在）。" +
      "任何注入写入之前先确认 ready=true。",
    "read",
    "inject",
    {},
    undefined,
    async () => {
      const st = (await ipcbus.invoke("inject:status")) as Record<string, unknown>;
      const state = st.online ? ((await ipcbus.invoke("inject:state").catch(() => null)) as Record<string, unknown> | null) : null;
      return { ...st, player: state };
    }
  ),

  def(
    "inject_set_attribute",
    "注入修改属性（游戏运行时）",
    "游戏运行中修改主角属性——直接写游戏内存，不改存档文件。name 用语义名（hp / attack 等）。" +
      "必须先确认 inject_status 的 ready=true。" +
      "重要：改完后必须让用户正常退出游戏（不要强杀），否则内存改动会丢失。",
    "danger",
    "inject",
    {
      name: S.string("属性语义名，如 hp / attack / luck"),
      value: S.number("目标值"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["name", "value"],
    async (args, ctx) =>
      withIdempotency(ctx, "inject_set_attribute", args, async () => {
        const slotDir = ctx.refs.get("slot:last") ?? "";
        return await ipcbus.invoke("inject:setAttr", slotDir, asString(args.name), asNumber(args.value));
      }),
    true
  ),

  def(
    "inject_add_item",
    "注入添加物品（游戏运行时）",
    "游戏运行中给背包添加物品，直接写内存。itemId 来自 search_items。",
    "danger",
    "inject",
    {
      itemId: S.integer("物品 ID"),
      count: S.integer("数量，默认 1"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    ["itemId"],
    async (args, ctx) =>
      withIdempotency(ctx, "inject_add_item", args, async () => {
        const slotDir = ctx.refs.get("slot:last") ?? "";
        return await ipcbus.invoke("inject:addItem", slotDir, asNumber(args.itemId), Math.max(1, asNumber(args.count, 1)));
      }),
    true
  ),

  def(
    "inject_list_items",
    "查看游戏内背包",
    "读取游戏运行时的背包物品（走内存注入桥）。未进存档时不可用。",
    "read",
    "inject",
    { maxItems: S.integer("最多返回条数，默认 60，最大 300") },
    undefined,
    async (args) => {
      const items = (await ipcbus.invoke("inject:listItems")) as Array<{
        soleID: string;
        propsID: number;
        count: number;
        type: number;
      }>;
      const limit = Math.max(1, Math.min(300, asNumber(args.maxItems, 60)));
      return {
        total: items.length,
        items: items.slice(0, limit).map((i) => ({
          soleId: i.soleID,
          itemId: i.propsID,
          count: i.count,
          type: i.type
        })),
        truncated: items.length > limit,
        note: "itemId 对应物品字典的 id，可用 search_items 查中文名"
      };
    }
  ),

  def(
    "inject_save_now",
    "让游戏立即存档",
    "让游戏立刻把内存状态写到存档文件。注入修改后调用它可以确保改动落盘。" +
      "但仍需提醒用户正常退出游戏，不要强杀进程。",
    "write",
    "inject",
    { idempotency_key: IDEMPOTENCY_PROP },
    undefined,
    async (args, ctx) => withIdempotency(ctx, "inject_save_now", args, async () => ipcbus.invoke("inject:saveNow")),
    true
  ),

  /* ============================ 翻译 ============================ */
  def(
    "translate_names",
    "翻译 Mod 名称",
    "把英文 / 拼音的 mod 名称翻译成中文（只改显示名，不动文件夹名）。" +
      "preview=true 只预览不写回；preview=false 会写回显示名。",
    "write",
    "translate",
    {
      mods: S.array("要翻译的 mod（folderName 或显示名）；不传表示全部可翻译的 mod", S.string("mod 标识")),
      preview: S.bool("true = 只预览不写回（默认），false = 写回显示名"),
      force: S.bool("已翻译过的是否重新翻译，默认 false"),
      idempotency_key: IDEMPOTENCY_PROP
    },
    undefined,
    async (args, ctx) =>
      withIdempotency(ctx, "translate_names", args, async () => {
        let bases: string[] | null = null;
        if (Array.isArray(args.mods) && args.mods.length > 0) {
          bases = [];
          for (const m of args.mods) bases.push(await resolveModKey(ctx, m));
        }
        const preview = asBool(args.preview, true);
        const force = asBool(args.force, false);
        if (preview) {
          const results = (await ipcbus.invoke("translate:preview", bases, force)) as Array<Record<string, unknown>>;
          return { preview: true, total: results.length, results: results.slice(0, 60) };
        }
        const res = (await ipcbus.invoke("translate:apply", bases, force)) as {
          changed: number;
          results: Array<Record<string, unknown>>;
        };
        return { preview: false, changed: res.changed, total: res.results.length };
      }),
    true
  ),

  /* ============================ 历史 ============================ */
  def(
    "list_history",
    "查看操作历史",
    "查看下载 / 导入 / 更新等操作历史记录。",
    "read",
    "status",
    {
      kind: S.string("按类型筛选（local-import / workshop-download / workshop-import / update），不传表示全部"),
      pageSize: S.integer("最多返回条数，默认 30，最大 100")
    },
    undefined,
    async (args) => {
      const kind = asString(args.kind).trim();
      const list = (await ipcbus.invoke("history:list", kind || undefined)) as Array<{
        id: string;
        kind: string;
        title: string;
        state: string;
        message: string;
        at: string;
      }>;
      const limit = Math.max(1, Math.min(100, asNumber(args.pageSize, 30)));
      return {
        total: list.length,
        items: list.slice(0, limit).map((h) => ({
          kind: h.kind,
          title: h.title,
          state: h.state,
          message: h.message,
          at: h.at
        })),
        truncated: list.length > limit
      };
    }
  )
];

/** 按名字取工具 */
export function findTool(name: string): AgentTool | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** 给模型看的工具列表（只含已授权作用域） */
export function enabledTools(scopes: Set<AgentScope>): AgentTool[] {
  return TOOLS.filter((t) => scopes.has(t.scope));
}
