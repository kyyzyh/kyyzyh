import { constants as fsConstants } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type {
  AppState,
  AppSettings,
  BackupInfo,
  GameDirCheck,
  HistoryRecord,
  ImportCandidate,
  ImportProgress,
  ImportResult,
  ModMeta,
  ModStatus,
  OpResult,
  OrderMode
} from "./types";
import { DEFAULT_AGENT_SETTINGS } from "./agenttypes";

/** 历史记录保留条数上限 */
export const HISTORY_LIMIT = 400;

/** 游戏读取 mod 的目录名 */
export const MOD_DIR_NAME = "ModExportData";

/** 库目录默认名（位于游戏根目录下，但不在 ModExportData 内，游戏不会加载） */
export const LIBRARY_DIR_NAME = "ModLibrary";

/** 备份目录名 */
export const BACKUP_DIR_NAME = "ModBackups";

/** 预览图文件名 */
const PREVIEW_FILE = "ModProjectPreview.png";

/** PNG 文件签名 */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * 读取预览图前 8 字节判断是否为真 PNG。
 * 鬼谷八荒的 ModProjectPreview.png 实际是游戏自定义加密格式（魔数 `1b8bg-/%`），
 * 浏览器无法解码 —— 只有真 PNG 才置 hasPreview=true，避免界面出现破图。
 */
async function isRealPng(file: string): Promise<boolean> {
  let fh: import("node:fs/promises").FileHandle | undefined;
  try {
    fh = await open(file, "r");
    const buf = Buffer.alloc(8);
    const { bytesRead } = await fh.read(buf, 0, 8, 0);
    return bytesRead === 8 && PNG_SIGNATURE.every((v, i) => buf[i] === v);
  } catch {
    return false;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/** mod 缓存文件名 */
const CACHE_FILE = "ModExportData.cache";

/** 判定为 mod 的特征子目录 */
const MOD_MARKER_DIRS = ["ModAssets", "ModExcel", "ModRes", "ModCode", "Assets"];

/** 序号前缀正则：`0001_Mod_XXXX` */
const PREFIX_RE = /^(\d{1,6})_(.+)$/;

/** 统计上限，防止超大 mod 卡死界面 */
const MAX_WALK_ENTRIES = 200_000;

/**
 * 目录遍历的并发度。
 *
 * 实测（258 个 mod / 33k 文件 / 39GB，NTFS）：
 *   串行 3485ms → 并发 8 906ms → 并发 32 986ms → 并发 128 1080ms。
 * 8 之后不再变快、反而因线程池争抢略微变慢，所以取 8。
 */
const WALK_CONCURRENCY = 8;

/**
 * 固定并发的任务池：把 items 按 limit 个 worker 分摊执行，保持结果顺序。
 *
 * 用于替代 `for (const x of items) await fn(x)` 这种串行写法 ——
 * 磁盘 IO 是本项目唯一的热点，串行会让 258 个 mod 的统计从 0.9s 拖到 3.5s。
 */
export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** 默认 AI 翻译设置（空 baseUrl/apiKey 表示未配置） */
export function createDefaultSettings(): AppSettings {
  return {
    translate: {
      baseUrl: "",
      apiKey: "",
      model: ""
    },
    agent: { ...DEFAULT_AGENT_SETTINGS, scopes: [...DEFAULT_AGENT_SETTINGS.scopes] }
  };
}

/**
 * 生成一份全新的默认状态。
 * 注意：必须用工厂函数而不是共享常量，否则任何调用方修改返回对象
 * 都会污染后续的「默认值」。
 */
export function createDefaultState(): AppState {
  return {
    schemaVersion: 2,
    config: {
      gamePath: "",
      libraryPath: "",
      orderMode: "none",
      prefixWidth: 4
    },
    mods: {},
    profiles: {},
    activeProfile: "",
    history: [],
    settings: createDefaultSettings()
  };
}

/* ------------------------------------------------------------------ */
/* 路径安全                                                             */
/* ------------------------------------------------------------------ */

/** Windows 下路径不区分大小写，统一小写比较 */
function normForCompare(p: string): string {
  const r = resolve(p);
  return process.platform === "win32" ? r.toLowerCase() : r;
}

/** target 是否位于 root 之内（含 root 本身） */
export function isInside(root: string, target: string): boolean {
  if (!root || !target) return false;
  const r = normForCompare(root);
  const t = normForCompare(target);
  return t === r || t.startsWith(r + sep);
}

/** 校验 mod 文件夹名：禁止路径分隔符与相对路径片段 */
export function isValidFolderName(name: string): boolean {
  if (!name || name === "." || name === "..") return false;
  if (name.length > 200) return false;
  if (/[\\/:*?"<>|]/.test(name)) return false;
  if (name.startsWith(" ") || name.endsWith(" ")) return false;
  return true;
}

/** 拆出序号前缀 */
export function splitDeployedName(name: string): { prefix: string; base: string } {
  const m = PREFIX_RE.exec(name);
  return m ? { prefix: m[1], base: m[2] } : { prefix: "", base: name };
}

/** 生成带前缀的部署名 */
export function buildDeployedName(base: string, index: number, width: number): string {
  return `${String(index).padStart(width, "0")}_${base}`;
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 状态持久化                                                           */
/* ------------------------------------------------------------------ */

export async function loadState(statePath: string): Promise<AppState> {
  const fallback = createDefaultState();
  try {
    const raw = await readFile(statePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<AppState>;
    return {
      schemaVersion: 2,
      config: { ...fallback.config, ...(parsed.config ?? {}) },
      mods: parsed.mods ?? {},
      profiles: parsed.profiles ?? {},
      activeProfile: parsed.activeProfile ?? "",
      history: Array.isArray(parsed.history) ? parsed.history : [],
      sizeCache:
        parsed.sizeCache && typeof parsed.sizeCache === "object" ? parsed.sizeCache : {},
      previewCache:
        parsed.previewCache && typeof parsed.previewCache === "object" ? parsed.previewCache : {},
      settings: {
        translate: {
          ...fallback.settings!.translate,
          ...(parsed.settings?.translate ?? {})
        },
        agent: {
          ...fallback.settings!.agent!,
          ...(parsed.settings?.agent ?? {}),
          scopes: Array.isArray(parsed.settings?.agent?.scopes)
            ? parsed.settings!.agent!.scopes
            : [...fallback.settings!.agent!.scopes]
        }
      }
    };
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* 历史记录                                                            */
/* ------------------------------------------------------------------ */

/** 追加一条历史记录（新的在前），返回实际写入的记录 */
export function pushHistory(
  state: AppState,
  rec: Omit<HistoryRecord, "id" | "at"> & { at?: string }
): HistoryRecord {
  if (!state.history) state.history = [];
  const full: HistoryRecord = {
    ...rec,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    at: rec.at ?? new Date().toISOString()
  };
  state.history.unshift(full);
  if (state.history.length > HISTORY_LIMIT) {
    state.history.length = HISTORY_LIMIT;
  }
  return full;
}

/** 读取历史（可选按类型过滤） */
export function readHistory(state: AppState, kind?: HistoryRecord["kind"]): HistoryRecord[] {
  const list = state.history ?? [];
  return kind ? list.filter((h) => h.kind === kind) : [...list];
}

/** 清空历史 */
export function clearHistory(state: AppState, kind?: HistoryRecord["kind"]): number {
  const before = state.history?.length ?? 0;
  state.history = kind ? (state.history ?? []).filter((h) => h.kind !== kind) : [];
  return before - (state.history.length ?? 0);
}

export async function saveState(statePath: string, state: AppState): Promise<void> {
  await mkdir(dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), "utf-8");
  await rename(tmp, statePath);
}

/* ------------------------------------------------------------------ */
/* 目录推导                                                             */
/* ------------------------------------------------------------------ */

export function modDirOf(gamePath: string): string {
  return join(gamePath, MOD_DIR_NAME);
}

export function libraryDirOf(gamePath: string, configured: string): string {
  return configured && configured.trim() ? configured : join(gamePath, LIBRARY_DIR_NAME);
}

export function backupDirOf(gamePath: string, configured: string): string {
  const lib = libraryDirOf(gamePath, configured);
  return join(dirname(lib), BACKUP_DIR_NAME);
}

/**
 * 按文件夹名（去掉部署序号前缀后的 base）定位 mod 的实际目录。
 *
 * 只做两次 readdir，不统计体积、不遍历内容 ——
 * 比 `scanMods`（全库 39GB 统计，约 4s）快三个数量级，
 * 供文件树这类只读单目录的功能使用。
 *
 * @returns 命中则返回绝对路径，否则 null
 */
export async function resolveModPath(state: AppState, base: string): Promise<string | null> {
  const { gamePath } = state.config;
  if (!gamePath || !base) return null;
  const dirs = [modDirOf(gamePath), libraryDirOf(gamePath, state.config.libraryPath)];
  for (const dir of dirs) {
    const direct = join(dir, base);
    if (await isDirectory(direct)) return direct;
    // 部署态可能带 `0001_` 序号前缀
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (splitDeployedName(entry.name).base === base) return join(dir, entry.name);
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 目录统计                                                             */
/* ------------------------------------------------------------------ */

export interface DirStats {
  fileCount: number;
  sizeBytes: number;
}

/**
 * 计算一个 mod 目录的「改动摘要」。
 *
 * 覆盖根目录 + 顶层条目 + 顶层目录内的条目（深度 2），不继续往下递归 ——
 * 实测 258 个 mod 只要 58ms（并发 8），而完整递归统计要 906ms。
 *
 * 为什么是深度 2 而不是只看顶层：
 * 只看顶层时，改动 `ModAssets/xxx/bundle` 这类深层文件不会让顶层 mtime 变化，
 * 缓存就会返回过期体积（自检脚本 check-perf.cjs 实测复现了这一点）。
 * mod 的实际内容都在 `ModAssets/`、`ModCode/` 等一层的子目录里，
 * 深度 2 已经覆盖了「文件被替换/增删」的全部常见情形。
 *
 * 仍然不是严格检测（更深层的改动可能漏判），但对「体积/文件数」这种
 * 展示用派生数据足够：漏判的代价只是数字显示旧一点，不影响启用状态等实际逻辑。
 */
export async function dirSignature(root: string): Promise<string> {
  let acc = 0;
  let n = 0;

  const add = (s: { mtimeMs: number; size: number }) => {
    acc += s.mtimeMs + s.size;
    n += 1;
  };

  try {
    add(await lstat(root));
  } catch {
    return "";
  }

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return "";
  }

  for (const entry of entries) {
    const full = join(root, entry.name);
    try {
      add(await lstat(full));
    } catch {
      continue;
    }
    if (!entry.isDirectory()) continue;

    let sub;
    try {
      sub = await readdir(full, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of sub) {
      try {
        add(await lstat(join(full, child.name)));
      } catch {
        // 读不到就跳过：sig 少算一项，最坏结果是缓存多失效一次
      }
    }
  }
  return `${n}:${Math.round(acc)}`;
}

/** 递归统计文件数与字节数，带上限保护 */
export async function walkStats(root: string): Promise<DirStats> {
  let fileCount = 0;
  let sizeBytes = 0;
  let budget = MAX_WALK_ENTRIES;
  const stack: string[] = [root];

  while (stack.length > 0 && budget > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (budget-- <= 0) break;
      const full = join(current, entry.name);

      if (entry.isSymbolicLink()) {
        // 联接不计入体积，避免重复统计
        fileCount += 1;
        continue;
      }

      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }

      if (entry.isFile()) {
        fileCount += 1;
        try {
          const s = await lstat(full);
          sizeBytes += s.size;
        } catch {
          // 忽略无法读取的文件
        }
      }
    }
  }

  return { fileCount, sizeBytes };
}

/** 判断目录是否像一个 mod */
export async function looksLikeMod(dir: string): Promise<{ hasCache: boolean; hasPreview: boolean }> {
  const [hasCache, previewFile] = await Promise.all([
    exists(join(dir, CACHE_FILE)),
    exists(join(dir, PREVIEW_FILE))
  ]);
  // 只有真 PNG 才算有预览图（加密图浏览器无法显示）
  const hasPreview = previewFile ? await isRealPng(join(dir, PREVIEW_FILE)) : false;
  if (hasCache) return { hasCache, hasPreview };

  for (const marker of MOD_MARKER_DIRS) {
    if (await isDirectory(join(dir, marker))) {
      return { hasCache: false, hasPreview };
    }
  }
  return { hasCache: false, hasPreview };
}

/* ------------------------------------------------------------------ */
/* 游戏目录校验                                                         */
/* ------------------------------------------------------------------ */

export async function checkGameDir(gamePath: string, libraryConfigured: string): Promise<GameDirCheck> {
  const result: GameDirCheck = {
    ok: false,
    executables: [],
    hasModExportData: false,
    modCount: 0,
    message: "",
    libraryPath: libraryDirOf(gamePath, libraryConfigured)
  };

  if (!gamePath) {
    result.message = "请选择鬼谷八荒的游戏根目录。";
    return result;
  }
  if (!(await isDirectory(gamePath))) {
    result.message = "所选路径不存在或不是文件夹。";
    return result;
  }

  try {
    const entries = await readdir(gamePath, { withFileTypes: true });
    result.executables = entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".exe"))
      .map((e) => e.name);
  } catch {
    result.message = "无法读取该目录，请检查权限。";
    return result;
  }

  const modDir = modDirOf(gamePath);
  result.hasModExportData = await isDirectory(modDir);

  if (result.hasModExportData) {
    try {
      const entries = await readdir(modDir, { withFileTypes: true });
      result.modCount = entries.filter((e) => e.isDirectory() || e.isSymbolicLink()).length;
    } catch {
      result.modCount = 0;
    }
  }

  if (!result.hasModExportData) {
    result.message =
      "该目录下没有 ModExportData 文件夹。请确认选择的是游戏根目录（含游戏 exe 的那一层），而不是上一级或 data 子目录。";
    return result;
  }

  result.ok = true;
  result.message = `已识别游戏目录，当前 ModExportData 中有 ${result.modCount} 个条目。`;
  return result;
}

/* ------------------------------------------------------------------ */
/* 扫描                                                                 */
/* ------------------------------------------------------------------ */

interface RawEntry {
  deployedName: string;
  base: string;
  path: string;
  isLink: boolean;
}

/** 读取一个目录下所有 mod 条目 */
async function readModEntries(dir: string): Promise<RawEntry[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: RawEntry[] = [];
  for (const entry of entries) {
    const isDirLike = entry.isDirectory() || entry.isSymbolicLink();
    if (!isDirLike) continue;

    const full = join(dir, entry.name);
    let isLink = entry.isSymbolicLink();
    if (!isLink) {
      try {
        const s = await lstat(full);
        isLink = s.isSymbolicLink();
      } catch {
        // 忽略
      }
    }

    const { base } = splitDeployedName(entry.name);
    out.push({ deployedName: entry.name, base, path: full, isLink });
  }
  return out;
}

/** 从 Steam 工坊缓存路径中提取工坊条目 ID。
 *
 * 缓存布局为 `<库>/steamapps/workshop/content/<appid>/<id>[/...]`。
 * 导入时深层探测可能把路径定位到 `<id>/ModExportData`，
 * 因此这里按模式匹配 `workshop/content/<appid>/<id>`，而不是只看末段。
 * 本地导入的路径不含该模式，返回空串。
 */
export function extractWorkshopId(p: string): string {
  if (!p) return "";
  const norm = p.replace(/\\/g, "/").toLowerCase();
  const m = norm.match(/\/workshop\/content\/\d+\/(\d{5,})(?:\/|$)/);
  return m ? m[1] : "";
}

/**
 * 决定一个 mod 的显示名。
 *
 * 规则：只有当现有名字「不可读」时才用工坊真实标题覆盖。
 * 不可读 = 名字等于文件夹名，且两者都是纯数字（工坊导入的典型形态：文件夹名就是工坊 ID）。
 *
 * 这样既修好了「3850546201」这种裸 ID，又不会把用户已经起好的中文名
 * （如「【前置】大鬼 ui框架」，它恰好也等于文件夹名）覆盖掉。
 */
export function effectiveDisplayName(base: string, meta: ModMeta): string {
  const name = meta.displayName || base;
  const wsTitle = meta.workshopTitle?.trim();
  if (wsTitle && name === base && /^\d+$/.test(base)) return wsTitle;
  return name;
}

/** 补齐缺失的元数据（纳管已有 mod） */
function ensureMeta(state: AppState, base: string, sourcePath: string, addedAt: string): ModMeta {
  const existing = state.mods[base];
  if (existing) return existing;

  const meta: ModMeta = {
    folderName: base,
    displayName: base,
    note: "",
    tags: [],
    order: Object.keys(state.mods).length,
    addedAt,
    sourcePath
  };
  state.mods[base] = meta;
  return meta;
}

/**
 * 扫描游戏目录与库目录，合并出每个 mod 的实时状态。
 * 启用状态以文件系统为准：存在于 ModExportData 即启用。
 */
export async function scanMods(state: AppState): Promise<ModStatus[]> {
  const { gamePath } = state.config;
  if (!gamePath) return [];

  const modDir = modDirOf(gamePath);
  const libDir = libraryDirOf(gamePath, state.config.libraryPath);

  const [gameEntries, libEntries] = await Promise.all([readModEntries(modDir), readModEntries(libDir)]);

  const byBase = new Map<string, { enabled: boolean; entry: RawEntry }>();

  for (const entry of libEntries) {
    byBase.set(entry.base, { enabled: false, entry });
  }
  for (const entry of gameEntries) {
    // 游戏目录优先：同名同时存在时视为已启用
    byBase.set(entry.base, { enabled: true, entry });
  }

  const now = new Date().toISOString();
  const sizeCache = (state.sizeCache ??= {});
  const previewCache = (state.previewCache ??= {});

  // 先把不依赖 IO 的元数据整理好，再统一并发做磁盘统计 ——
  // 统计是这个函数唯一的热点（串行 3.5s → 并发 0.9s → 命中缓存 32ms）。
  const targets: Array<{ base: string; enabled: boolean; entry: RawEntry; meta: ModMeta }> = [];

  for (const [base, { enabled, entry }] of byBase) {
    if (!isValidFolderName(base)) continue;

    const meta = ensureMeta(state, base, entry.path, now);
    // 兼容历史数据：从创意工坊下载后直接放进来、或文件夹名就是工坊 ID 的 mod，
    // 自动回填来源，避免"工坊页"与"Mod 列表"变成两套数据。
    if (!meta.origin) {
      if (/^\d{9,}$/.test(base)) {
        meta.origin = "workshop";
        meta.workshopId = base;
      } else {
        const wsId = extractWorkshopId(entry.path);
        if (wsId) {
          meta.origin = "workshop";
          meta.workshopId = wsId;
        } else {
          meta.origin = "local";
        }
      }
    }
    targets.push({ base, enabled, entry, meta });
  }

  const statuses = await mapPool(targets, WALK_CONCURRENCY, async ({ base, enabled, entry, meta }) => {
    // sig 只算一次，体积与预览图两份缓存共用
    const sig = await dirSignature(entry.path);
    const sizeHit = sizeCache[entry.path];
    const previewHit = previewCache[entry.path];
    const cached = Boolean(sig && sizeHit?.sig === sig && previewHit?.sig === sig);

    let fileCount: number;
    let sizeBytes: number;
    let hasPreview: boolean;

    if (cached) {
      fileCount = sizeHit!.fileCount;
      sizeBytes = sizeHit!.sizeBytes;
      hasPreview = previewHit!.hasPreview;
    } else {
      const stats = await walkStats(entry.path);
      fileCount = stats.fileCount;
      sizeBytes = stats.sizeBytes;
      hasPreview = (await exists(join(entry.path, PREVIEW_FILE)))
        ? await isRealPng(join(entry.path, PREVIEW_FILE))
        : false;
      if (sig) {
        sizeCache[entry.path] = { sig, fileCount, sizeBytes };
        previewCache[entry.path] = { sig, hasPreview };
      }
    }

    // hasCache 始终实测：它是「是不是有效 mod」的判据，体积缓存不该承担这个语义。
    // 缓存命中时省掉的是递归统计（906ms）与 PNG 头读取，这一步 access 很便宜。
    const hasCacheFile = await exists(join(entry.path, CACHE_FILE));

    return {
      folderName: base,
      displayName: effectiveDisplayName(base, meta),
      note: meta.note ?? "",
      tags: meta.tags ?? [],
      order: meta.order ?? 0,
      enabled,
      deployedName: entry.deployedName,
      fileCount,
      sizeBytes,
      hasPreview,
      hasCache: hasCacheFile,
      isLink: entry.isLink,
      previewPath: join(entry.path, PREVIEW_FILE),
      actualPath: entry.path,
      addedAt: meta.addedAt ?? now,
      origin: meta.origin,
      workshopId: meta.workshopId,
      workshopTitle: meta.workshopTitle,
      workshopThumb: meta.workshopThumb
    } satisfies ModStatus;
  });

  // 清掉已不存在目录的缓存项，避免 state.json 无限膨胀
  const alive = new Set(targets.map((t) => t.entry.path));
  for (const key of Object.keys(sizeCache)) {
    if (!alive.has(key)) delete sizeCache[key];
  }
  for (const key of Object.keys(previewCache)) {
    if (!alive.has(key)) delete previewCache[key];
  }

  statuses.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.folderName.localeCompare(b.folderName, "zh-CN");
  });

  return statuses;
}

/* ------------------------------------------------------------------ */
/* 移动                                                                 */
/* ------------------------------------------------------------------ */

/** 移动目录：同盘用 rename，跨盘用复制后删除 */
async function moveDir(src: string, dest: string): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  try {
    await rename(src, dest);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EXDEV" && code !== "EPERM" && code !== "EACCES") throw err;
  }
  await cp(src, dest, { recursive: true, verbatimSymlinks: true, force: true });
  await rm(src, { recursive: true, force: true });
}

/** 在目标目录中为 base 找一个不冲突的部署名 */
async function resolveFreeName(dir: string, base: string, preferred: string): Promise<string> {
  if (!(await exists(join(dir, preferred)))) return preferred;
  let n = 1;
  while (await exists(join(dir, `${base}.dup${n}`))) n += 1;
  return `${base}.dup${n}`;
}

/* ------------------------------------------------------------------ */
/* 启用 / 禁用                                                          */
/* ------------------------------------------------------------------ */

export interface ToggleContext {
  state: AppState;
  statePath: string;
}

/** 定位某个 base 当前所在位置 */
async function locate(
  state: AppState,
  base: string
): Promise<{ enabled: boolean; deployedName: string; path: string } | null> {
  const { gamePath } = state.config;
  const modDir = modDirOf(gamePath);
  const libDir = libraryDirOf(gamePath, state.config.libraryPath);

  for (const [dir, enabled] of [
    [modDir, true],
    [libDir, false]
  ] as Array<[string, boolean]>) {
    for (const entry of await readModEntries(dir)) {
      if (entry.base === base) {
        return { enabled, deployedName: entry.deployedName, path: entry.path };
      }
    }
  }
  return null;
}

/** 启用：库 -> 游戏目录 */
export async function enableMod(ctx: ToggleContext, base: string): Promise<OpResult> {
  const { state, statePath } = ctx;
  if (!isValidFolderName(base)) return { ok: false, message: "mod 文件夹名不合法。" };

  const found = await locate(state, base);
  if (!found) return { ok: false, message: `未找到 ${base}，可能已被外部删除，请刷新列表。` };
  if (found.enabled) return { ok: true, message: `${base} 已经处于启用状态。` };

  const { gamePath } = state.config;
  const modDir = modDirOf(gamePath);
  await mkdir(modDir, { recursive: true });

  // 去掉旧前缀，按当前顺序重新编号
  const desired = buildDeployedName(base, (state.mods[base]?.order ?? 0) + 1, state.config.prefixWidth);
  const target = await resolveFreeName(modDir, base, state.config.orderMode === "prefix" ? desired : base);

  try {
    await moveDir(found.path, join(modDir, target));
  } catch (err) {
    return { ok: false, message: `启用失败：${(err as Error).message}` };
  }

  await saveState(statePath, state);
  return { ok: true, message: `已启用 ${base}。` };
}

/** 禁用：游戏目录 -> 库 */
export async function disableMod(ctx: ToggleContext, base: string): Promise<OpResult> {
  const { state, statePath } = ctx;
  if (!isValidFolderName(base)) return { ok: false, message: "mod 文件夹名不合法。" };

  const found = await locate(state, base);
  if (!found) return { ok: false, message: `未找到 ${base}，可能已被外部删除，请刷新列表。` };
  if (!found.enabled) return { ok: true, message: `${base} 已经处于禁用状态。` };

  const { gamePath } = state.config;
  const libDir = libraryDirOf(gamePath, state.config.libraryPath);
  await mkdir(libDir, { recursive: true });

  const target = await resolveFreeName(libDir, base, base);

  try {
    await moveDir(found.path, join(libDir, target));
  } catch (err) {
    return { ok: false, message: `禁用失败：${(err as Error).message}` };
  }

  await saveState(statePath, state);
  return { ok: true, message: `已禁用 ${base}。` };
}

/* ------------------------------------------------------------------ */
/* 排序                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 写入新的顺序。
 * - none 模式：只更新元数据，不动游戏目录。
 * - prefix 模式：把已启用 mod 重命名为「序号_原名」，顺序即加载顺序。
 */
export async function applyOrder(
  ctx: ToggleContext,
  orderedBases: string[],
  mode: OrderMode
): Promise<OpResult> {
  const { state, statePath } = ctx;
  state.config.orderMode = mode;

  orderedBases.forEach((base, index) => {
    const meta = state.mods[base];
    if (meta) meta.order = index;
    else {
      state.mods[base] = {
        folderName: base,
        displayName: base,
        note: "",
        tags: [],
        order: index,
        addedAt: new Date().toISOString(),
        sourcePath: ""
      };
    }
  });

  if (mode === "prefix") {
    const { gamePath } = state.config;
    const modDir = modDirOf(gamePath);
    const libDir = libraryDirOf(gamePath, state.config.libraryPath);
    const width = state.config.prefixWidth;

    const enabled = (await readModEntries(modDir)).filter((e) => isValidFolderName(e.base));
    const orderIndex = new Map(orderedBases.map((b, i) => [b, i]));

    // 未在排序列表中的排到最后
    const sorted = [...enabled].sort((a, b) => {
      const ia = orderIndex.get(a.base) ?? Number.MAX_SAFE_INTEGER;
      const ib = orderIndex.get(b.base) ?? Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return a.base.localeCompare(b.base, "zh-CN");
    });

    // 两阶段重命名，避免名称互相占用
    const staged: Array<{ temp: string; final: string }> = [];
    try {
      for (const entry of sorted) {
        const temp = join(modDir, `__tmp_${entry.deployedName}`);
        await rename(entry.path, temp);
        staged.push({ temp, final: join(modDir, buildDeployedName(entry.base, staged.length + 1, width)) });
      }
      for (const item of staged) {
        await rename(item.temp, item.final);
      }
    } catch (err) {
      // 回滚已暂存的条目
      for (const item of staged) {
        try {
          await rename(item.temp, join(modDir, basename(item.temp).replace("__tmp_", "")));
        } catch {
          // 尽力回滚
        }
      }
      await saveState(statePath, state);
      return { ok: false, message: `应用排序失败：${(err as Error).message}` };
    }

    // 库中的 mod 也同步去掉旧前缀，保持干净
    for (const entry of await readModEntries(libDir)) {
      if (entry.deployedName !== entry.base && isValidFolderName(entry.base)) {
        try {
          const target = await resolveFreeName(libDir, entry.base, entry.base);
          await rename(entry.path, join(libDir, target));
        } catch {
          // 忽略单个失败
        }
      }
    }
  } else {
    // none 模式：把之前 prefix 模式加上的序号前缀去掉。
    //
    // 为什么必须做：游戏的加载顺序由文件夹名决定。如果只把 orderMode 改成 none
    // 而文件仍叫 `0001_Mod_XXX`，游戏依然按旧序号加载 —— 界面显示「已保存排序」，
    // 进游戏却是旧顺序，属于静默失效（check-mgmt 实测复现）。
    // 所以「切回 none」的语义是「恢复原始文件夹名」，必须真的重命名。
    const { gamePath } = state.config;
    for (const dir of [modDirOf(gamePath), libraryDirOf(gamePath, state.config.libraryPath)]) {
      for (const entry of await readModEntries(dir)) {
        if (entry.deployedName === entry.base) continue; // 本来就没有前缀
        if (!isValidFolderName(entry.base)) continue;
        try {
          const target = await resolveFreeName(dir, entry.base, entry.base);
          await rename(entry.path, join(dir, target));
        } catch {
          // 单个失败不阻塞其它条目；最坏结果是该 mod 保留前缀
        }
      }
    }
  }

  await saveState(statePath, state);
  return {
    ok: true,
    message:
      mode === "prefix"
        ? `已按新顺序重命名 ${orderedBases.length} 个 mod 的加载序号。`
        : "已保存排序并移除文件夹序号（游戏将按文件夹名原始顺序加载）。"
  };
}

/* ------------------------------------------------------------------ */
/* 导入                                                                 */
/* ------------------------------------------------------------------ */

/** 探测时向下钻取的最大层数（实测这批整理包最深 4 层） */
const MAX_DETECT_DEPTH = 5;

/** 探测结果：mod 路径 + 建议显示名 */
interface DetectedMod {
  path: string;
  /** 外层分类目录名（中文可读名），用作 displayName */
  displayName: string;
  /** 相对选中根路径的层数 */
  depth: number;
}

/**
 * 在给定路径下探测 mod 文件夹。
 *
 * 采用两阶段判定，避免把 mod 内部的子目录误当成独立 mod：
 * 1. 含 `ModExportData.cache` 的目录是**权威 mod**，立刻收下并停止下钻。
 *    实测存在「mod 内嵌 mod」（如外层 `096 女性修士的噩梦 2828905338` 里还嵌了
 *    一个 `014 灵田果子调整 2824877883`），继续下钻会把一个 mod 拆成两个。
 * 2. 只含特征目录（ModAssets/Assets 等）但无 cache 的目录先记为**候选**，
 *    继续下钻；若子树里找到了权威 mod，则该候选只是容器，丢弃。
 *    只有整棵子树都没有权威 mod 时，才把候选当作 mod（例如无 cache 的
 *    ModProject 工程形态：`185 鬼灭之刃_by_源风景`）。
 *
 * 这样可避免 `ModRes/AssetBundle`（自身含 Assets）被误判成 mod。
 *
 * @param root   起始目录
 * @param depth  剩余可钻层数
 * @param label  从根路径到当前层累积的可读名（取第一层分类名）
 * @param level  当前层数
 */
async function detectModFolders(
  root: string,
  depth = MAX_DETECT_DEPTH,
  label = "",
  level = 0
): Promise<{ authoritative: DetectedMod[]; fallback: DetectedMod[] }> {
  const authoritative: DetectedMod[] = [];
  const fallback: DetectedMod[] = [];

  if (!(await isDirectory(root))) return { authoritative, fallback };

  const info = await looksLikeMod(root);

  // 阶段1：权威 mod（含 cache）—— 收下并停止下钻
  if (info.hasCache) {
    authoritative.push({ path: root, displayName: label || basename(root), depth: level });
    return { authoritative, fallback };
  }

  // 只含特征目录：先记为候选，继续往下找权威 mod
  const selfIsCandidate = level > 0 && (await hasMarkerDir(root));
  if (selfIsCandidate) {
    fallback.push({ path: root, displayName: label || basename(root), depth: level });
  }

  if (depth <= 0) return { authoritative, fallback };

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return { authoritative, fallback };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const full = join(root, entry.name);
    // 第一层子目录名作为分类标签（这批数据里就是「【剧情】xxx」这种中文分类）
    const nextLabel = level === 0 ? entry.name : label;
    const sub = await detectModFolders(full, depth - 1, nextLabel, level + 1);
    authoritative.push(...sub.authoritative);
    fallback.push(...sub.fallback);
  }

  // 子树里找到了权威 mod → 当前候选只是容器，丢弃
  if (authoritative.length > 0) fallback.length = 0;

  return { authoritative, fallback };
}

async function hasMarkerDir(dir: string): Promise<boolean> {
  for (const marker of MOD_MARKER_DIRS) {
    if (await isDirectory(join(dir, marker))) return true;
  }
  return false;
}

/** 预检：选中路径能否导入 */
export async function inspectImport(state: AppState, paths: string[]): Promise<ImportCandidate[]> {
  const { gamePath } = state.config;
  const modDir = modDirOf(gamePath);
  const libDir = libraryDirOf(gamePath, state.config.libraryPath);

  const gameBases = new Set((await readModEntries(modDir)).map((e) => e.base));
  const libBases = new Set((await readModEntries(libDir)).map((e) => e.base));

  const out: ImportCandidate[] = [];

  for (const p of paths) {
    const { authoritative, fallback } = await detectModFolders(p);
    // 权威 mod（含 cache）优先；只有整棵子树都没有权威 mod 时才用候选
    const detected = authoritative.length > 0 ? authoritative : fallback;
    if (detected.length === 0) {
      out.push({
        path: p,
        folderName: null,
        displayName: "",
        depth: 0,
        fileCount: 0,
        sizeBytes: 0,
        hasPreview: false,
        hasCache: false,
        conflict: "none",
        message: "未在该路径下找到 mod（缺少 ModExportData.cache 或 ModAssets 等特征目录）。"
      });
      continue;
    }

    for (const item of detected) {
      const name = basename(item.path);
      const [stats, info] = await Promise.all([walkStats(item.path), looksLikeMod(item.path)]);

      if (!isValidFolderName(name)) {
        out.push({
          path: item.path,
          folderName: null,
          displayName: item.displayName,
          depth: item.depth,
          fileCount: stats.fileCount,
          sizeBytes: stats.sizeBytes,
          hasPreview: info.hasPreview,
          hasCache: info.hasCache,
          conflict: "none",
          message: `文件夹名「${name}」含非法字符，无法导入。`
        });
        continue;
      }

      let conflict: ImportCandidate["conflict"] = "none";
      let message = "可以导入。";
      if (gameBases.has(name)) {
        conflict = "game";
        message = "游戏目录中已存在同名 mod，导入后将作为新条目并自动改名。";
      } else if (libBases.has(name)) {
        conflict = "library";
        message = "库中已存在同名 mod，导入后将作为新条目并自动改名。";
      }

      out.push({
        path: item.path,
        folderName: name,
        displayName: item.displayName,
        depth: item.depth,
        fileCount: stats.fileCount,
        sizeBytes: stats.sizeBytes,
        hasPreview: info.hasPreview,
        hasCache: info.hasCache,
        conflict,
        message
      });
    }
  }

  return out;
}

/**
 * 执行导入：复制到库目录（默认禁用状态），不改动游戏目录。
 *
 * @param onProgress 进度回调，用于大批量导入时向界面推送进度
 * @param origin 来源标记；来自创意工坊时会解析出工坊 ID 写入元数据
 */
export async function importMods(
  ctx: ToggleContext,
  paths: string[],
  onProgress?: (p: ImportProgress) => void,
  origin: "local" | "workshop" = "local"
): Promise<ImportResult> {
  const { state, statePath } = ctx;
  const result: ImportResult = { imported: [], skipped: [], failed: [] };

  const { gamePath } = state.config;
  if (!gamePath) {
    result.failed.push({ path: "", reason: "尚未设置游戏目录。" });
    return result;
  }

  const libDir = libraryDirOf(gamePath, state.config.libraryPath);
  await mkdir(libDir, { recursive: true });

  onProgress?.({ phase: "inspect", done: 0, total: 0, current: "正在识别 mod…", copiedBytes: 0, totalBytes: 0 });

  const candidates = await inspectImport(state, paths);
  const valid = candidates.filter((c) => c.folderName);
  const totalBytes = valid.reduce((sum, c) => sum + c.sizeBytes, 0);
  let copiedBytes = 0;
  let done = 0;

  for (const candidate of candidates) {
    if (!candidate.folderName) {
      result.skipped.push({ path: candidate.path, reason: candidate.message });
      continue;
    }

    const label = candidate.displayName || candidate.folderName;

    // 已在游戏目录中的同名 mod 不重复导入
    if (candidate.conflict === "game") {
      result.skipped.push({ path: candidate.path, reason: "游戏目录中已存在同名 mod，已跳过。" });
      continue;
    }

    const target = await resolveFreeName(libDir, candidate.folderName, candidate.folderName);

    onProgress?.({
      phase: "copy",
      done,
      total: valid.length,
      current: label,
      copiedBytes,
      totalBytes
    });

    try {
      await cp(candidate.path, join(libDir, target), {
        recursive: true,
        verbatimSymlinks: true,
        force: true
      });
    } catch (err) {
      result.failed.push({ path: candidate.path, reason: (err as Error).message });
      done += 1;
      continue;
    }

    const base = splitDeployedName(target).base;
    if (!state.mods[base]) {
      // 工坊条目路径形如 .../workshop/content/1468810/<id>，末段即工坊 ID
      const wsId = origin === "workshop" ? extractWorkshopId(candidate.path) : "";
      state.mods[base] = {
        folderName: base,
        // 优先用外层分类目录名（中文可读），否则退回文件夹名
        displayName: label,
        note: "",
        tags: [],
        order: Object.keys(state.mods).length,
        addedAt: new Date().toISOString(),
        sourcePath: candidate.path,
        origin,
        ...(wsId ? { workshopId: wsId } : {})
      };
    }
    result.imported.push(base);
    copiedBytes += candidate.sizeBytes;
    done += 1;
  }

  onProgress?.({
    phase: "done",
    done,
    total: valid.length,
    current: "",
    copiedBytes,
    totalBytes
  });

  await saveState(statePath, state);
  return result;
}

/* ------------------------------------------------------------------ */
/* 卸载 / 删除                                                          */
/* ------------------------------------------------------------------ */

/** 从游戏目录移除（回到库），可选同时从库中彻底删除 */
export async function removeMod(
  ctx: ToggleContext,
  base: string,
  mode: "uninstall" | "delete"
): Promise<OpResult> {
  const { state, statePath } = ctx;
  if (!isValidFolderName(base)) return { ok: false, message: "mod 文件夹名不合法。" };

  const found = await locate(state, base);
  if (!found) return { ok: false, message: `未找到 ${base}。` };

  try {
    if (mode === "uninstall") {
      if (!found.enabled) return { ok: true, message: `${base} 不在游戏目录中，无需卸载。` };
      const libDir = libraryDirOf(state.config.gamePath, state.config.libraryPath);
      await mkdir(libDir, { recursive: true });
      const target = await resolveFreeName(libDir, base, base);
      await moveDir(found.path, join(libDir, target));
      await saveState(statePath, state);
      return { ok: true, message: `已卸载 ${base}（已移入 mod 库）。` };
    }

    // delete：彻底删除文件
    await rm(found.path, { recursive: true, force: true });
    delete state.mods[base];
    for (const [name, list] of Object.entries(state.profiles)) {
      state.profiles[name] = list.filter((b) => b !== base);
    }
    await saveState(statePath, state);
    return { ok: true, message: `已彻底删除 ${base}。` };
  } catch (err) {
    return { ok: false, message: `操作失败：${(err as Error).message}` };
  }
}

/* ------------------------------------------------------------------ */
/* 元数据编辑                                                           */
/* ------------------------------------------------------------------ */

export async function updateMeta(
  ctx: ToggleContext,
  base: string,
  patch: Partial<Pick<ModMeta, "displayName" | "note" | "tags">>
): Promise<OpResult> {
  const { state, statePath } = ctx;
  const meta = state.mods[base];
  if (!meta) return { ok: false, message: `未找到 ${base} 的记录。` };

  if (typeof patch.displayName === "string") meta.displayName = patch.displayName.trim() || base;
  if (typeof patch.note === "string") meta.note = patch.note;
  if (Array.isArray(patch.tags)) meta.tags = patch.tags.map((t) => t.trim()).filter(Boolean);

  await saveState(statePath, state);
  return { ok: true, message: "已保存。" };
}

/* ------------------------------------------------------------------ */
/* 配置档案                                                             */
/* ------------------------------------------------------------------ */

/** 保存当前启用集合与顺序为一个档案 */
export async function saveProfile(ctx: ToggleContext, name: string): Promise<OpResult> {
  const { state, statePath } = ctx;
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, message: "档案名不能为空。" };
  if (trimmed.length > 60) return { ok: false, message: "档案名过长。" };

  const statuses = await scanMods(state);
  const enabled = statuses.filter((s) => s.enabled).sort((a, b) => a.order - b.order);
  state.profiles[trimmed] = enabled.map((s) => s.folderName);
  state.activeProfile = trimmed;

  await saveState(statePath, state);
  return { ok: true, message: `已保存档案「${trimmed}」（${enabled.length} 个 mod）。` };
}

/** 应用档案：把所有 mod 调整为档案记录的启用集合与顺序 */
export async function applyProfile(ctx: ToggleContext, name: string): Promise<OpResult> {
  const { state, statePath } = ctx;
  const list = state.profiles[name];
  if (!list) return { ok: false, message: `档案「${name}」不存在。` };

  const wanted = new Set(list);
  const statuses = await scanMods(state);
  const errors: string[] = [];

  // 先禁用不在档案中的
  for (const s of statuses) {
    if (s.enabled && !wanted.has(s.folderName)) {
      const r = await disableMod(ctx, s.folderName);
      if (!r.ok) errors.push(r.message);
    }
  }

  // 再启用档案中的
  for (const base of list) {
    const s = statuses.find((x) => x.folderName === base);
    if (!s) {
      errors.push(`${base} 已不存在，已跳过。`);
      continue;
    }
    if (!s.enabled) {
      const r = await enableMod(ctx, base);
      if (!r.ok) errors.push(r.message);
    }
  }

  state.activeProfile = name;
  await applyOrder(ctx, list, state.config.orderMode);

  if (errors.length > 0) {
    return { ok: false, message: `档案已应用，但有 ${errors.length} 处异常：${errors.slice(0, 3).join("；")}` };
  }
  return { ok: true, message: `已应用档案「${name}」。` };
}

export async function deleteProfile(ctx: ToggleContext, name: string): Promise<OpResult> {
  const { state, statePath } = ctx;
  if (!(name in state.profiles)) return { ok: false, message: `档案「${name}」不存在。` };
  delete state.profiles[name];
  if (state.activeProfile === name) state.activeProfile = "";
  await saveState(statePath, state);
  return { ok: true, message: `已删除档案「${name}」。` };
}

/* ------------------------------------------------------------------ */
/* 备份 / 恢复                                                          */
/* ------------------------------------------------------------------ */

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(
    d.getSeconds()
  )}`;
}

/** 备份：full 复制整个 ModExportData；state 仅保存启用与顺序清单 */
export async function createBackup(
  ctx: ToggleContext,
  kind: "full" | "state",
  label = ""
): Promise<OpResult & { name?: string }> {
  const { state, statePath } = ctx;
  const { gamePath } = state.config;
  if (!gamePath) return { ok: false, message: "尚未设置游戏目录。" };

  const root = backupDirOf(gamePath, state.config.libraryPath);
  const safeLabel = label.trim().replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
  const name = `${stamp()}${safeLabel ? `_${safeLabel}` : ""}_${kind}`;
  const dest = join(root, name);

  try {
    await mkdir(dest, { recursive: true });
    const statuses = await scanMods(state);

    const manifest = {
      kind,
      createdAt: new Date().toISOString(),
      gamePath,
      orderMode: state.config.orderMode,
      mods: statuses.map((s) => ({
        folderName: s.folderName,
        deployedName: s.deployedName,
        enabled: s.enabled,
        order: s.order
      })),
      meta: state.mods,
      profiles: state.profiles
    };
    await writeFile(join(dest, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");

    if (kind === "full") {
      await cp(modDirOf(gamePath), join(dest, MOD_DIR_NAME), {
        recursive: true,
        verbatimSymlinks: true,
        force: true
      });
    }

    await saveState(statePath, state);
    return { ok: true, message: `已创建备份「${name}」。`, name };
  } catch (err) {
    return { ok: false, message: `备份失败：${(err as Error).message}` };
  }
}

export async function listBackups(state: AppState): Promise<BackupInfo[]> {
  const { gamePath } = state.config;
  if (!gamePath) return [];

  const root = backupDirOf(gamePath, state.config.libraryPath);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: BackupInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    let createdAt = "";
    let modCount = 0;
    try {
      const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf-8")) as {
        createdAt?: string;
        mods?: unknown[];
      };
      createdAt = manifest.createdAt ?? "";
      modCount = manifest.mods?.length ?? 0;
    } catch {
      // 没有 manifest 的目录忽略
      continue;
    }

    const stats = await walkStats(dir);
    out.push({ name: entry.name, path: dir, createdAt, sizeBytes: stats.sizeBytes, modCount });
  }

  out.sort((a, b) => b.name.localeCompare(a.name));
  return out;
}

/**
 * 恢复备份。
 * - full：先把当前 ModExportData 移到临时目录，再把备份内容复制回去。
 * - state：只恢复启用集合与顺序（mod 文件需仍在库或游戏目录中）。
 */
export async function restoreBackup(ctx: ToggleContext, name: string): Promise<OpResult> {
  const { state, statePath } = ctx;
  const { gamePath } = state.config;
  if (!gamePath) return { ok: false, message: "尚未设置游戏目录。" };

  const dir = join(backupDirOf(gamePath, state.config.libraryPath), name);
  if (!isValidFolderName(name) || !(await isDirectory(dir))) {
    return { ok: false, message: `备份「${name}」不存在。` };
  }

  let manifest: {
    kind: string;
    orderMode: OrderMode;
    mods: Array<{ folderName: string; enabled: boolean; order: number }>;
    meta?: Record<string, ModMeta>;
    profiles?: Record<string, string[]>;
  };
  try {
    manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf-8"));
  } catch {
    return { ok: false, message: "备份清单损坏，无法恢复。" };
  }

  try {
    if (manifest.kind === "full") {
      const src = join(dir, MOD_DIR_NAME);
      if (!(await isDirectory(src))) return { ok: false, message: "备份缺少 ModExportData 内容。" };

      const modDir = modDirOf(gamePath);
      const stash = join(dirname(modDir), `${MOD_DIR_NAME}.restore-${stamp()}`);
      await mkdir(dirname(modDir), { recursive: true });
      if (await exists(modDir)) {
        await rename(modDir, stash);
      }
      try {
        await cp(src, modDir, { recursive: true, verbatimSymlinks: true, force: true });
      } catch (err) {
        // 失败则回滚
        if (await exists(stash)) {
          await rm(modDir, { recursive: true, force: true });
          await rename(stash, modDir);
        }
        throw err;
      }
      await rm(stash, { recursive: true, force: true });
    }

    if (manifest.meta) state.mods = manifest.meta;
    if (manifest.profiles) state.profiles = manifest.profiles;

    if (manifest.kind === "state") {
      const wanted = new Set(manifest.mods.filter((m) => m.enabled).map((m) => m.folderName));
      const statuses = await scanMods(state);
      for (const s of statuses) {
        if (s.enabled && !wanted.has(s.folderName)) await disableMod(ctx, s.folderName);
      }
      for (const base of wanted) {
        const s = (await scanMods(state)).find((x) => x.folderName === base);
        if (s && !s.enabled) await enableMod(ctx, base);
      }
    }

    const ordered = [...manifest.mods].sort((a, b) => a.order - b.order).map((m) => m.folderName);
    await applyOrder(ctx, ordered, manifest.orderMode ?? "none");
    await saveState(statePath, state);

    return { ok: true, message: `已恢复备份「${name}」。` };
  } catch (err) {
    return { ok: false, message: `恢复失败：${(err as Error).message}` };
  }
}

export async function deleteBackup(state: AppState, name: string): Promise<OpResult> {
  if (!isValidFolderName(name)) return { ok: false, message: "备份名不合法。" };
  const dir = join(backupDirOf(state.config.gamePath, state.config.libraryPath), name);
  if (!isInside(backupDirOf(state.config.gamePath, state.config.libraryPath), dir)) {
    return { ok: false, message: "路径越界。" };
  }
  try {
    await rm(dir, { recursive: true, force: true });
    return { ok: true, message: `已删除备份「${name}」。` };
  } catch (err) {
    return { ok: false, message: `删除失败：${(err as Error).message}` };
  }
}
