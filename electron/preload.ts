import * as electron from "electron";
import type {
  BackupInfo,
  ConflictReport,
  DependencyReport,
  FileSearchReport,
  GameConfig,
  GameDirCheck,
  HealthReport,
  HistoryRecord,
  ImportCandidate,
  ImportProgress,
  ImportResult,
  LogReport,
  ModMeta,
  ModStatus,
  OpResult,
  OrderMode,
  PreflightResult,
  ProfileExport,
  SaveCatalog,
  SaveEditResult,
  SaveSlot,
  PlayerSnapshot,
  SaveSnapshot,
  TranslateResult,
  TranslateSettings,
  TreeNode
} from "./types";
import type { DownloadedItem, SteamEnv } from "./steam";
import type { WorkshopDetail, WorkshopLibrary, WorkshopList } from "./workshop";
import type { QueueSnapshot, UpdateInfo } from "./queue";
import type { InjectState, InjectStatus, InjectOpResult } from "./inject";
import type { ApplyReport, PendingEdit, PendingKind } from "./injectqueue";
import type {
  AgentApproval,
  AgentEvent,
  AgentMessage,
  AgentSettings,
  AgentStatus
} from "./agenttypes";
import type { ToolBrief } from "./agenttools";

const { contextBridge, ipcRenderer } = electron;

const api = {
  // 配置
  getConfig: () => ipcRenderer.invoke("config:get") as Promise<GameConfig>,
  openDirectory: () => ipcRenderer.invoke("dialog:openDirectory") as Promise<string>,
  checkGameDir: (gamePath: string) => ipcRenderer.invoke("config:checkGameDir", gamePath) as Promise<GameDirCheck>,
  setGamePath: (gamePath: string) => ipcRenderer.invoke("config:setGamePath", gamePath) as Promise<GameDirCheck>,
  setOrderMode: (mode: OrderMode, width: number) =>
    ipcRenderer.invoke("config:setOrderMode", mode, width) as Promise<GameConfig>,

  // 列表
  scanMods: () => ipcRenderer.invoke("mods:scan") as Promise<ModStatus[]>,
  enableMod: (base: string) => ipcRenderer.invoke("mods:enable", base) as Promise<OpResult>,
  disableMod: (base: string) => ipcRenderer.invoke("mods:disable", base) as Promise<OpResult>,
  removeMod: (base: string, mode: "uninstall" | "delete") =>
    ipcRenderer.invoke("mods:remove", base, mode) as Promise<OpResult>,
  updateMeta: (base: string, patch: Partial<Pick<ModMeta, "displayName" | "note" | "tags">>) =>
    ipcRenderer.invoke("mods:updateMeta", base, patch) as Promise<OpResult>,
  applyOrder: (ordered: string[], mode: OrderMode) =>
    ipcRenderer.invoke("mods:applyOrder", ordered, mode) as Promise<OpResult>,

  // 导入
  openModSource: () => ipcRenderer.invoke("dialog:openModSource") as Promise<string[]>,
  inspectImport: (paths: string[]) => ipcRenderer.invoke("import:inspect", paths) as Promise<ImportCandidate[]>,
  importMods: (paths: string[]) => ipcRenderer.invoke("import:run", paths) as Promise<ImportResult>,
  /** 订阅导入进度；返回取消订阅函数 */
  onImportProgress: (handler: (p: ImportProgress) => void) => {
    const listener = (_e: unknown, payload: ImportProgress) => handler(payload);
    ipcRenderer.on("import:progress", listener);
    return () => ipcRenderer.removeListener("import:progress", listener);
  },

  // 档案
  listProfiles: () =>
    ipcRenderer.invoke("profile:list") as Promise<{ profiles: Record<string, string[]>; active: string }>,
  saveProfile: (name: string) => ipcRenderer.invoke("profile:save", name) as Promise<OpResult>,
  applyProfile: (name: string) => ipcRenderer.invoke("profile:apply", name) as Promise<OpResult>,
  deleteProfile: (name: string) => ipcRenderer.invoke("profile:delete", name) as Promise<OpResult>,

  // 备份
  createBackup: (kind: "full" | "state", label: string) =>
    ipcRenderer.invoke("backup:create", kind, label) as Promise<OpResult & { name?: string }>,
  listBackups: () => ipcRenderer.invoke("backup:list") as Promise<BackupInfo[]>,
  restoreBackup: (name: string) => ipcRenderer.invoke("backup:restore", name) as Promise<OpResult>,
  deleteBackup: (name: string) => ipcRenderer.invoke("backup:delete", name) as Promise<OpResult>,

  // 创意工坊
  workshopSteam: () => ipcRenderer.invoke("workshop:steam") as Promise<SteamEnv>,
  workshopList: (page: number, sort: string, search: string) =>
    ipcRenderer.invoke("workshop:list", page, sort, search) as Promise<WorkshopList>,
  workshopDetail: (id: string) => ipcRenderer.invoke("workshop:detail", id) as Promise<WorkshopDetail>,
  workshopOpenPage: (id: string) =>
    ipcRenderer.invoke("workshop:openPage", id) as Promise<{ ok: boolean; message: string }>,
  workshopDownloaded: () =>
    ipcRenderer.invoke("workshop:downloaded") as Promise<{ env: SteamEnv; items: DownloadedItem[] }>,
  workshopImportDownloaded: (ids: string[]) =>
    ipcRenderer.invoke("workshop:importDownloaded", ids) as Promise<ImportResult>,
  workshopBackfillMeta: () =>
    ipcRenderer.invoke("workshop:backfillMeta") as Promise<{ scanned: number; filled: number }>,

  // 下载队列
  queueState: () => ipcRenderer.invoke("queue:state") as Promise<QueueSnapshot>,
  queueEnqueue: (entries: Array<{ id: string; title: string; expectBytes?: number }>) =>
    ipcRenderer.invoke("queue:enqueue", entries) as Promise<{ added: number; skipped: number }>,
  queueRemove: (id: string) => ipcRenderer.invoke("queue:remove", id) as Promise<QueueSnapshot>,
  queueClearFinished: () => ipcRenderer.invoke("queue:clearFinished") as Promise<QueueSnapshot>,
  queueStop: () => ipcRenderer.invoke("queue:stop") as Promise<QueueSnapshot>,
  /** 订阅队列变化；返回取消订阅函数 */
  onQueueUpdate: (handler: (s: QueueSnapshot) => void) => {
    const listener = (_e: unknown, payload: QueueSnapshot) => handler(payload);
    ipcRenderer.on("queue:update", listener);
    return () => ipcRenderer.removeListener("queue:update", listener);
  },

  // 更新检查
  checkUpdates: () => ipcRenderer.invoke("update:check") as Promise<UpdateInfo[]>,
  applyUpdates: (ids: string[]) =>
    ipcRenderer.invoke("update:apply", ids) as Promise<{ queued: number }>,

  // 历史记录
  listHistory: (kind?: HistoryRecord["kind"]) =>
    ipcRenderer.invoke("history:list", kind) as Promise<HistoryRecord[]>,
  clearHistory: (kind?: HistoryRecord["kind"]) =>
    ipcRenderer.invoke("history:clear", kind) as Promise<{ removed: number; list: HistoryRecord[] }>,

  // 冲突检测
  detectConflicts: () => ipcRenderer.invoke("conflict:detect") as Promise<ConflictReport>,

  // Mod 内容浏览
  modTree: (base: string) => ipcRenderer.invoke("mod:tree", base) as Promise<TreeNode[]>,

  // 翻译
  getTranslateSettings: () =>
    ipcRenderer.invoke("translate:getSettings") as Promise<TranslateSettings>,
  setTranslateSettings: (patch: Partial<TranslateSettings>) =>
    ipcRenderer.invoke("translate:setSettings", patch) as Promise<TranslateSettings>,
  previewTranslate: (bases: string[] | null, force: boolean) =>
    ipcRenderer.invoke("translate:preview", bases, force) as Promise<TranslateResult[]>,
  applyTranslate: (bases: string[] | null, force: boolean) =>
    ipcRenderer.invoke("translate:apply", bases, force) as Promise<{
      changed: number;
      results: TranslateResult[];
    }>,

  // 启动游戏
  gamePreflight: () => ipcRenderer.invoke("game:preflight") as Promise<PreflightResult>,
  gameLaunch: () => ipcRenderer.invoke("game:launch") as Promise<{ ok: boolean; message: string }>,

  // 日志诊断
  diagnoseLog: () => ipcRenderer.invoke("log:diagnose") as Promise<LogReport>,
  revealLog: () => ipcRenderer.invoke("log:reveal") as Promise<{ ok: boolean; message: string }>,

  // 存档快照
  saveDir: () =>
    ipcRenderer.invoke("save:dir") as Promise<{ saveDir: string; snapshotRoot: string }>,
  createSaveSnapshot: (label: string) =>
    ipcRenderer.invoke("save:create", label) as Promise<{
      ok: boolean;
      message: string;
      snapshot?: SaveSnapshot;
    }>,
  listSaveSnapshots: () => ipcRenderer.invoke("save:list") as Promise<SaveSnapshot[]>,
  restoreSaveSnapshot: (name: string) =>
    ipcRenderer.invoke("save:restore", name) as Promise<{ ok: boolean; message: string }>,
  deleteSaveSnapshot: (name: string) =>
    ipcRenderer.invoke("save:delete", name) as Promise<{ ok: boolean; message: string }>,

  // 依赖与健康检查
  checkDependencies: () => ipcRenderer.invoke("deps:check") as Promise<DependencyReport>,
  checkHealth: () => ipcRenderer.invoke("health:check") as Promise<HealthReport>,
  searchFiles: (query: string, onlyEnabled: boolean) =>
    ipcRenderer.invoke("files:search", query, onlyEnabled) as Promise<FileSearchReport>,

  // 配置档案导出
  exportProfile: (name: string) =>
    ipcRenderer.invoke("profile:export", name) as Promise<ProfileExport>,

  // 工坊订阅与本地对照
  workshopSubscriptions: () =>
    ipcRenderer.invoke("workshop:subscriptions") as Promise<WorkshopLibrary>,

  /* ---------------- 修改器（存档编辑） ---------------- */
  saveRoot: () => ipcRenderer.invoke("save:root") as Promise<string>,
  saveSlots: () => ipcRenderer.invoke("save:slots") as Promise<SaveSlot[]>,
  savePlayer: (slotDir: string) => ipcRenderer.invoke("save:player", slotDir) as Promise<PlayerSnapshot>,
  saveCatalog: () => ipcRenderer.invoke("save:catalog") as Promise<SaveCatalog>,
  saveGameRunning: () => ipcRenderer.invoke("save:gameRunning") as Promise<boolean>,
  saveApplyAttributes: (slotDir: string, patches: Array<{ key: string; value: number }>) =>
    ipcRenderer.invoke("save:applyAttributes", slotDir, patches) as Promise<SaveEditResult>,
  saveApplyWorld: (slotDir: string, patch: { worldDay?: number; gameLevel?: number }) =>
    ipcRenderer.invoke("save:applyWorld", slotDir, patch) as Promise<SaveEditResult>,
  saveApplyItem: (slotDir: string, soleId: string, count: number) =>
    ipcRenderer.invoke("save:applyItem", slotDir, soleId, count) as Promise<SaveEditResult>,
  saveAddItem: (slotDir: string, itemId: number, count: number) =>
    ipcRenderer.invoke("save:addItem", slotDir, itemId, count) as Promise<SaveEditResult>,
  saveApplyCurrency: (slotDir: string, currencyId: number, value: number) =>
    ipcRenderer.invoke("save:applyCurrency", slotDir, currencyId, value) as Promise<SaveEditResult>,
  saveRevealSlot: (slotDir: string) => ipcRenderer.invoke("save:revealSlot", slotDir) as Promise<void>,

  /* ---------------- 修改器：双模式 ---------------- */
  injectStatus: () => ipcRenderer.invoke("inject:status") as Promise<InjectStatus>,
  injectGameRunning: () => ipcRenderer.invoke("inject:gameRunning") as Promise<boolean>,
  injectModInstalled: () => ipcRenderer.invoke("inject:modInstalled") as Promise<boolean>,
  injectInstallMod: () => ipcRenderer.invoke("inject:installMod") as Promise<InjectOpResult>,
  injectUninstallMod: () => ipcRenderer.invoke("inject:uninstallMod") as Promise<InjectOpResult>,
  injectState: () => ipcRenderer.invoke("inject:state") as Promise<InjectState>,
  injectSetAttr: (slotDir: string, name: string, value: number) =>
    ipcRenderer.invoke("inject:setAttr", slotDir, name, value) as Promise<InjectOpResult>,
  injectSetWorld: (slotDir: string, patch: { worldDay?: number; gameLevel?: number }) =>
    ipcRenderer.invoke("inject:setWorld", slotDir, patch) as Promise<InjectOpResult>,
  injectAddItem: (slotDir: string, itemId: number, count: number) =>
    ipcRenderer.invoke("inject:addItem", slotDir, itemId, count) as Promise<InjectOpResult>,
  injectSaveNow: () => ipcRenderer.invoke("inject:saveNow") as Promise<InjectOpResult>,
  injectListItems: () =>
    ipcRenderer.invoke("inject:listItems") as Promise<Array<{ soleID: string; propsID: number; count: number; type: number }>>,

  pendingList: () =>
    ipcRenderer.invoke("pending:list") as Promise<
      Array<{ slotDir: string; slotName: string; items: PendingEdit[] }>
    >,
  pendingAdd: (slotDir: string, kind: PendingKind, payload: Record<string, unknown>) =>
    ipcRenderer.invoke("pending:add", slotDir, kind, payload) as Promise<PendingEdit>,
  pendingRemove: (id: string) => ipcRenderer.invoke("pending:remove", id) as Promise<void>,
  pendingClear: () => ipcRenderer.invoke("pending:clear") as Promise<void>,
  pendingApply: () => ipcRenderer.invoke("pending:apply") as Promise<{ report: ApplyReport; remain: PendingEdit[] }>,
  pendingWatchExit: (enable: boolean) =>
    ipcRenderer.invoke("pending:watchExit", enable) as Promise<{ watching: boolean }>,
  onPendingApplied: (cb: (report: ApplyReport) => void) => {
    const handler = (_e: unknown, report: ApplyReport): void => cb(report);
    ipcRenderer.on("pending:applied", handler);
    return () => ipcRenderer.removeListener("pending:applied", handler);
  },


  // AI 智能体
  agentStatus: () => ipcRenderer.invoke("agent:status") as Promise<AgentStatus>,
  agentTools: () => ipcRenderer.invoke("agent:tools") as Promise<ToolBrief[]>,
  agentGetSettings: () => ipcRenderer.invoke("agent:getSettings") as Promise<AgentSettings>,
  agentSetSettings: (patch: Partial<AgentSettings>) =>
    ipcRenderer.invoke("agent:setSettings", patch) as Promise<AgentSettings>,
  agentTest: () =>
    ipcRenderer.invoke("agent:test") as Promise<{ ok: boolean; message: string; model?: string }>,
  agentApprovals: () => ipcRenderer.invoke("agent:approvals") as Promise<AgentApproval[]>,
  agentReset: () => ipcRenderer.invoke("agent:reset") as Promise<{ ok: boolean }>,
  agentSend: (prompt: string, history: AgentMessage[]) =>
    ipcRenderer.invoke("agent:send", prompt, history) as Promise<{
      ok: boolean;
      message: string;
      pending: AgentApproval | null;
    }>,
  agentApprove: (id: string) =>
    ipcRenderer.invoke("agent:approve", id) as Promise<{ ok: boolean; message: string }>,
  agentReject: (id: string) =>
    ipcRenderer.invoke("agent:reject", id) as Promise<{ ok: boolean; message: string }>,
  onAgentEvent: (cb: (event: AgentEvent) => void) => {
    const handler = (_e: unknown, event: AgentEvent): void => cb(event);
    ipcRenderer.on("agent:event", handler);
    return () => ipcRenderer.removeListener("agent:event", handler);
  },

  // 杂项
  openPath: (target: string) => ipcRenderer.invoke("shell:openPath", target) as Promise<string>,
  fileUrl: (target: string) => ipcRenderer.invoke("shell:fileUrl", target) as Promise<string>,
  openDevTools: () => ipcRenderer.invoke("app:openDevTools") as Promise<void>
};

contextBridge.exposeInMainWorld("guigu", api);

export type GuiguApi = typeof api;
