/**
 * 领域类型定义（主进程与渲染进程共用）。
 *
 * 设计要点：
 * - 鬼谷八荒的 mod 在游戏目录下表现为 `ModExportData/<文件夹>`，
 *   文件夹名可能是 `Mod_XXXXXX`（本地导入）或纯数字（创意工坊）。
 * - `ModExportData.cache` 是加密二进制，无法解析出 mod 名，
 *   因此显示名由用户提供，或退化为文件夹名。
 */

/** 启用状态 */
export type ModEnabled = boolean;

import type { AgentSettings } from "./agenttypes";

/** 排序模式：决定「顺序」如何落地到游戏目录 */
export type OrderMode = "prefix" | "none";

/** 单个 mod 的持久化元数据 */
export interface ModMeta {
  /** 文件夹名（不含序号前缀），作为唯一标识 */
  folderName: string;
  /** 用户可读名称 */
  displayName: string;
  /** 备注 */
  note: string;
  /** 标签 */
  tags: string[];
  /** 排序权重，越小越靠前（仅在 prefix 模式下生效） */
  order: number;
  /** 加入时间（ISO 字符串） */
  addedAt: string;
  /** 来源：导入时的原始路径，便于追溯 */
  sourcePath: string;
  /** 来源类型：本地导入 / Steam 创意工坊 */
  origin?: "local" | "workshop";
  /** 若来自创意工坊，对应的工坊条目 ID */
  workshopId?: string;
  /**
   * 工坊条目的真实标题（来自 Steam Web API）。
   *
   * 导入时文件夹名就是工坊 ID（形如 `3850546201`），直接拿它当显示名很难看。
   * 有了这个字段就能显示「【梦境】江栖梧 视频立绘+NPC」这样的真实名称。
   */
  workshopTitle?: string;
  /**
   * 工坊条目的封面图 URL（Steam CDN 上的真 PNG）。
   *
   * mod 自带的 `ModProjectPreview.png` 是游戏自定义加密格式（魔数 `1b8bg-/%`），
   * 浏览器无法解码，所以工坊来源的 mod 用这个远程封面。
   */
  workshopThumb?: string;
}

/** 下载 / 导入历史记录 */
export interface HistoryRecord {
  id: string;
  /** 记录类型 */
  kind: "workshop-download" | "workshop-import" | "local-import" | "update";
  /** 标题（mod 显示名或工坊标题） */
  title: string;
  /** 工坊条目 ID（如有） */
  workshopId?: string;
  /** 导入后的 folderName（如有） */
  folderName?: string;
  /** 结果 */
  state: "ok" | "skipped" | "failed";
  /** 说明文字 */
  message: string;
  /** 体积 */
  sizeBytes?: number;
  /** 发生时间（ISO） */
  at: string;
}

/** 冲突检测中的 mod 引用 */
export interface ConflictModRef {
  folderName: string;
  displayName: string;
  enabled: boolean;
}

/** 一组文件冲突（同一相对路径出现在多个 mod 中） */
export interface ConflictGroup {
  /** 冲突文件相对路径（相对于各 mod 根目录） */
  relPath: string;
  /** 分类：表格 / 代码 / 资源 / 素材 / 其他 */
  kind: "excel" | "code" | "res" | "asset" | "other";
  /** 严重度 */
  severity: "high" | "mid" | "low";
  /** 涉及该文件的 mod */
  mods: ConflictModRef[];
}

/** 冲突检测报告 */
export interface ConflictReport {
  /** 参与扫描的已启用 mod 数 */
  scanned: number;
  /** 扫描耗时（毫秒） */
  elapsedMs: number;
  /** 文件级冲突 */
  groups: ConflictGroup[];
  /** 其他风险提示（纯文本） */
  warnings: string[];
  /** 被截断的 mod 数量（文件过多未扫完） */
  truncatedMods: number;
}

/** 文件树节点（Mod 内容浏览） */
export interface TreeNode {
  name: string;
  /** 相对 mod 根目录的路径，使用 / 分隔 */
  relPath: string;
  dir: boolean;
  sizeBytes: number;
  /** 子节点（仅目录有） */
  children: TreeNode[];
  /** 子节点是否被截断 */
  truncated?: boolean;
}

/** 翻译结果 */
export interface TranslateResult {
  /** mod 的唯一标识（folderName） */
  base: string;
  /** 原始名称 */
  original: string;
  /** 翻译后的名称（不含分类前缀） */
  translated: string;
  /** 来源：AI / 内置词典 / 未翻译 */
  source: "ai" | "dict" | "none";
  /** 失败原因（source 为 none 时可能非空） */
  error?: string;
}

/** AI 翻译配置 */
export interface TranslateSettings {
  /** OpenAI 兼容接口的 base URL，如 https://api.deepseek.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** 应用设置 */
export interface AppSettings {
  translate: TranslateSettings;
  /** AI 智能体设置（旧版本存档缺失时由 core 补默认值） */
  agent?: AgentSettings;
}

/** 游戏配置 */
export interface GameConfig {
  /** 游戏根目录（含 ModExportData 的那一层） */
  gamePath: string;
  /** 库目录（存放未启用 mod 的仓库，位于游戏目录外） */
  libraryPath: string;
  /** 排序模式 */
  orderMode: OrderMode;
  /** 序号前缀位数 */
  prefixWidth: number;
}

/** 应用的完整持久化状态 */
export interface AppState {
  schemaVersion: number;
  config: GameConfig;
  mods: Record<string, ModMeta>;
  /** 配置档案：名称 -> 启用的 folderName 列表（按顺序） */
  profiles: Record<string, string[]>;
  /** 当前激活的档案名，空串表示不使用档案 */
  activeProfile: string;
  /** 下载 / 导入历史（新的在前，最多保留 HISTORY_LIMIT 条） */
  history?: HistoryRecord[];
  /** 应用设置 */
  settings?: AppSettings;
  /** 待落盘改动（游戏运行时改的，退出后自动写回存档） */
  pendingEdits?: unknown[];
  /**
   * 目录体积缓存：`绝对路径 -> { sig, fileCount, sizeBytes }`。
   *
   * `sig` 是「根目录 + 顶层条目 + 顶层目录内条目」的 mtime/size 摘要。sig 没变
   * 就说明这个 mod 没被改动过，可以直接复用上次的统计，不必再递归数一遍 39GB。
   * 纯派生数据，丢了只是下次慢一点，不影响正确性。
   */
  sizeCache?: Record<string, { sig: string; fileCount: number; sizeBytes: number }>;
  /**
   * 预览图有效性缓存：`绝对路径 -> { sig, hasPreview }`。
   *
   * 判定「预览图是不是真 PNG」需要打开文件读 8 字节头，259 个 mod 就是 259 次
   * open/read/close。预览图内容不随 mod 其它文件变动，所以单独按同一套 sig 缓存。
   */
  previewCache?: Record<string, { sig: string; hasPreview: boolean }>;
}

/** 扫描到的 mod 实时状态 */
export interface ModStatus {
  folderName: string;
  displayName: string;
  note: string;
  tags: string[];
  order: number;
  /** 是否已启用（在游戏 ModExportData 中存在） */
  enabled: ModEnabled;
  /** 当前在游戏目录中的实际文件夹名（含可能的前缀） */
  deployedName: string;
  /** 文件数量 */
  fileCount: number;
  /** 占用字节数 */
  sizeBytes: number;
  /** 是否有预览图 */
  hasPreview: boolean;
  /** 是否有 ModExportData.cache（判断是否为有效 mod） */
  hasCache: boolean;
  /** 是否为目录联接（junction） */
  isLink: boolean;
  /** 预览图绝对路径 */
  previewPath: string;
  /** mod 实际所在目录（启用时在游戏目录，禁用时在库目录） */
  actualPath: string;
  addedAt: string;
  /** 来源类型：本地导入 / Steam 创意工坊 */
  origin?: "local" | "workshop";
  /** 若来自创意工坊，对应的工坊条目 ID */
  workshopId?: string;
  /** 工坊条目的真实标题（见 ModMeta.workshopTitle） */
  workshopTitle?: string;
  /** 工坊条目的封面 URL（见 ModMeta.workshopThumb） */
  workshopThumb?: string;
}

/** 目录校验结果 */
export interface GameDirCheck {
  ok: boolean;
  /** 找到的可执行文件 */
  executables: string[];
  /** ModExportData 是否存在 */
  hasModExportData: boolean;
  /** 已存在的 mod 数量 */
  modCount: number;
  /** 提示信息 */
  message: string;
  /** 库目录 */
  libraryPath: string;
}

/** 导入候选 */
export interface ImportCandidate {
  /** mod 的实际路径（探测出的最深层目录） */
  path: string;
  /** 识别出的 mod 文件夹名；若为 null 说明未识别 */
  folderName: string | null;
  /** 建议的显示名（来自外层分类目录名，通常是中文可读名） */
  displayName?: string;
  /** 从选中根路径到 mod 的相对层级，用于界面提示嵌套深度 */
  depth?: number;
  /** 文件数量 */
  fileCount: number;
  sizeBytes: number;
  hasPreview: boolean;
  hasCache: boolean;
  /** 冲突：库中或游戏中已存在同名 */
  conflict: "none" | "library" | "game";
  message: string;
}

/** 导入结果 */
export interface ImportResult {
  imported: string[];
  skipped: Array<{ path: string; reason: string }>;
  failed: Array<{ path: string; reason: string }>;
}

/** 导入进度（主进程推送给渲染进程） */
export interface ImportProgress {
  /** 当前阶段 */
  phase: "inspect" | "copy" | "done";
  /** 已完成的条目数 */
  done: number;
  /** 总条目数 */
  total: number;
  /** 当前正在处理的 mod 显示名 */
  current: string;
  /** 累计已复制的字节数 */
  copiedBytes: number;
  /** 预计总字节数 */
  totalBytes: number;
}

/** 备份信息 */
export interface BackupInfo {
  name: string;
  path: string;
  createdAt: string;
  sizeBytes: number;
  modCount: number;
}

/** 统一操作结果 */
export interface OpResult {
  ok: boolean;
  message: string;
}

/* ------------------------------------------------------------------ */
/* 启动与预检                                                          */
/* ------------------------------------------------------------------ */

/** 启动前检查项 */
export interface PreflightIssue {
  level: "block" | "warn";
  kind: "conflict" | "dependency" | "count" | "size" | "config";
  title: string;
  detail: string;
  bases?: string[];
}

/** 启动前检查结果 */
export interface PreflightResult {
  ok: boolean;
  exePath: string;
  issues: PreflightIssue[];
  enabledCount: number;
  summary: string;
}

/* ------------------------------------------------------------------ */
/* 日志诊断                                                            */
/* ------------------------------------------------------------------ */

/** 日志诊断出的单条问题 */
export interface LogIssue {
  level: "error" | "warn" | "info";
  kind: "load-fail" | "missing-dep" | "exception" | "mod-loaded" | "other";
  title: string;
  detail: string;
  line: number;
  folderName?: string;
}

/** 日志诊断报告 */
export interface LogReport {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
  loadedMods: string[];
  issues: LogIssue[];
  lineCount: number;
  elapsedMs: number;
  truncated: boolean;
}

/* ------------------------------------------------------------------ */
/* 存档快照                                                            */
/* ------------------------------------------------------------------ */

/** 单个存档快照 */
export interface SaveSnapshot {
  name: string;
  path: string;
  createdAt: string;
  sizeBytes: number;
  fileCount: number;
  label: string;
}

/* ------------------------------------------------------------------ */
/* 依赖与健康检查                                                      */
/* ------------------------------------------------------------------ */

/** 依赖问题 */
export interface DependencyIssue {
  level: "error" | "warn" | "info";
  dependent: { folderName: string; displayName: string };
  provider?: { folderName: string; displayName: string };
  message: string;
}

/** 依赖检查报告 */
export interface DependencyReport {
  hasFramework: boolean;
  frameworks: Array<{ folderName: string; displayName: string }>;
  issues: DependencyIssue[];
  note: string;
}

/** 健康问题 */
export interface HealthIssue {
  level: "error" | "warn" | "info";
  kind: "no-cache" | "no-preview" | "big" | "empty" | "orphan" | "duplicate" | "many-files";
  title: string;
  detail: string;
  mods: Array<{ folderName: string; displayName: string; enabled: boolean }>;
}

/** 健康检查报告 */
export interface HealthReport {
  total: number;
  issues: HealthIssue[];
  score: number;
  elapsedMs: number;
}

/** 反向文件搜索命中的文件 */
export interface FileSearchHit {
  relPath: string;
  mods: Array<{ folderName: string; displayName: string; enabled: boolean }>;
}

/** 反向文件搜索结果 */
export interface FileSearchReport {
  query: string;
  hits: FileSearchHit[];
  scanned: number;
  elapsedMs: number;
}

/** 标签统计项 */
export interface TagStat {
  name: string;
  count: number;
  enabledCount: number;
}

/** 配置档案导出结果 */
export interface ProfileExport {
  /** 导出文本内容（可直接复制或保存为 .txt / .md） */
  text: string;
  /** 包含的 mod 数 */
  count: number;
  /** 已启用数 */
  enabledCount: number;
}

/* ---------------- 修改器（存档编辑） ---------------- */

/** 存档槽 */
export interface SaveSlot {
  id: string;
  path: string;
  playerName: string;
  gradeId: number;
  worldDay: number;
  gameLevel: number;
  mtime: string;
  sizeBytes: number;
}

/** 属性定义（来自数据字典） */
export interface AttributeSpec {
  key: string;
  name: string;
  cn: string;
  group: string;
  min: number;
  max: number;
}

/** 主角某一项属性的当前值 */
export interface PlayerAttribute {
  /** 存档里的字段名（单/双字符，如 x = 当前体力） */
  key: string;
  /** 语义名（与注入桥、UI 通用，如 hp） */
  name: string;
  cn: string;
  group: string;
  value: number;
  min: number;
  max: number;
}

/** 背包条目 */
export interface InventoryItem {
  index: number;
  soleId: string;
  itemId: number;
  count: number;
  cn: string;
  category: string;
}

/** 气运条目 */
export interface DestinyEntry {
  id: number;
  cn: string;
  level: number;
  duration: number;
  type: number;
}

/** 主角快照 */
export interface PlayerSnapshot {
  slotId: string;
  playerUnitId: string;
  name: string;
  sex: number;
  attributes: PlayerAttribute[];
  inventory: InventoryItem[];
  destinies: DestinyEntry[];
  worldDay: number;
  gameLevel: number;
}

/** 存档修改结果 */
export interface SaveEditResult {
  ok: boolean;
  message: string;
  backup?: string;
  changed?: string[];
}

/** 数据字典 */
export interface SaveCatalog {
  attributes: AttributeSpec[];
  items: Array<{ id: number; cn: string; cat: string; lv: number; worth: number }>;
  destinies: Array<{ id: number; cn: string; lv: number; dur: number; type: number; tips: string }>;
  realms: Array<{ id: number; cn: string; grade: number; phase: number; exp: number }>;
  difficulties: Array<{ id: number; cn: string }>;
  currencies: Array<{ id: number; cn: string; max: number }>;
}
