/**
 * 全局状态与操作（Composition API 单例 store）。
 *
 * 拆成独立文件的原因：App.vue 只负责布局，各视图组件通过 useStore() 读写同一份状态，
 * 避免把 2000 行逻辑塞进单个组件。
 */
import { computed, reactive, ref } from "vue";
import type {
  BackupInfo,
  ConflictReport,
  DependencyReport,
  DownloadedItem,
  FileSearchReport,
  GameConfig,
  GameDirCheck,
  HealthReport,
  HistoryRecord,
  ImportCandidate,
  ImportProgress,
  LogReport,
  ModStatus,
  OrderMode,
  PreflightResult,
  SaveSnapshot,
  SaveSlot,
  PlayerSnapshot,
  SaveCatalog,
  SaveEditResult,
  SteamEnv,
  QueueItem,
  QueueSnapshot,
  TagStat,
  TranslateResult,
  TranslateSettings,
  TreeNode,
  UpdateInfo,
  WorkshopItem,
  WorkshopLibrary,
  WorkshopSort
} from "./types/global";
import { extractCategory, groupByCategory } from "./category";
import { formatBytes } from "./format";

/* ------------------------------------------------------------------ */
/* 基础状态                                                            */
/* ------------------------------------------------------------------ */

export type TabKey =
  | "dashboard"
  | "launch"
  | "mods"
  | "workshop"
  | "workshop-lib"
  | "profiles"
  | "backups"
  | "history"
  | "conflicts"
  | "inspect"
  | "trainer"
  | "agent"
  | "settings";

const ready = ref(false);
const busy = ref(false);
const loadingMods = ref(false);

const toast = reactive<{ text: string; kind: "ok" | "warn" | "err" }>({ text: "", kind: "ok" });
let toastTimer = 0;

const config = ref<GameConfig>({
  gamePath: "",
  libraryPath: "",
  orderMode: "none",
  prefixWidth: 4
});

const dirCheck = ref<GameDirCheck | null>(null);
const mods = ref<ModStatus[]>([]);
const backups = ref<BackupInfo[]>([]);
const profiles = ref<Record<string, string[]>>({});
const activeProfile = ref("");

/** 当前页签 */
const tab = ref<TabKey>("dashboard");
/** 侧边栏折叠 */
const sidebarCollapsed = ref(false);

/* ------------------------------------------------------------------ */
/* 筛选与视图                                                          */
/* ------------------------------------------------------------------ */

const keyword = ref("");
const filterEnabled = ref<"all" | "on" | "off">("all");
const filterOrigin = ref<"all" | "workshop" | "local">("all");
const activeCategory = ref("");
const viewMode = ref<"grid" | "list">("grid");
const sortBy = ref<"custom" | "name" | "size" | "recent">("custom");
const selected = ref<Set<string>>(new Set());
const collapsed = ref<Set<string>>(new Set());
const highlightBase = ref("");
const detailMod = ref<ModStatus | null>(null);
const dragBase = ref("");

/* ------------------------------------------------------------------ */
/* 提示                                                                */
/* ------------------------------------------------------------------ */

export function notify(text: string, kind: "ok" | "warn" | "err" = "ok"): void {
  toast.text = text;
  toast.kind = kind;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.text = "";
  }, 4200);
}

/* ------------------------------------------------------------------ */
/* 确认弹窗                                                            */
/* ------------------------------------------------------------------ */

interface ConfirmState {
  open: boolean;
  title: string;
  body: string;
  confirmText: string;
  danger: boolean;
  action: (() => Promise<void>) | null;
}

const confirmState = reactive<ConfirmState>({
  open: false,
  title: "",
  body: "",
  confirmText: "确定",
  danger: false,
  action: null
});

function askConfirm(
  title: string,
  body: string,
  action: () => Promise<void>,
  opts: { danger?: boolean; confirmText?: string } = {}
): void {
  confirmState.title = title;
  confirmState.body = body;
  confirmState.danger = opts.danger ?? false;
  confirmState.confirmText = opts.confirmText ?? "确定";
  confirmState.action = action;
  confirmState.open = true;
}

function closeConfirm(): void {
  confirmState.open = false;
  confirmState.action = null;
}

async function doConfirm(): Promise<void> {
  const action = confirmState.action;
  closeConfirm();
  if (action) await run(action);
}

/* ------------------------------------------------------------------ */
/* 通用执行包装                                                        */
/* ------------------------------------------------------------------ */

async function run(task: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await task();
  } catch (err) {
    notify(`操作失败：${(err as Error).message}`, "err");
  } finally {
    busy.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* 数据加载                                                            */
/* ------------------------------------------------------------------ */

async function refresh(): Promise<void> {
  loadingMods.value = true;
  try {
    // 这 5 个通道互不依赖，一起发比排队等省掉 4 次往返（scanMods 是唯一的大头）
    const [cfg, list, p, b, h] = await Promise.all([
      window.guigu.getConfig(),
      window.guigu.scanMods(),
      window.guigu.listProfiles(),
      window.guigu.listBackups(),
      window.guigu.listHistory()
    ]);
    config.value = cfg;
    mods.value = list;
    profiles.value = p.profiles;
    activeProfile.value = p.active;
    backups.value = b;
    history.value = h;
    const alive = new Set(mods.value.map((m) => m.folderName));
    selected.value = new Set([...selected.value].filter((b) => alive.has(b)));
  } finally {
    loadingMods.value = false;
  }
}

async function init(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    config.value = await window.guigu.getConfig();
    if (config.value.gamePath) {
      dirCheck.value = await window.guigu.checkGameDir(config.value.gamePath);
      await refresh();
    }
    // 订阅队列变化（主进程推送），并拉一次当前快照
    window.guigu.onQueueUpdate((snapshot) => {
      queue.value = snapshot;
      // 有条目导入完成时刷新 mod 列表
      if (snapshot.items.some((i) => i.state === "done")) {
        void refresh();
      }
    });
    await loadQueue();
    await loadTranslateSettings();

    // 后台补齐工坊 mod 的名称与封面：存量数据里有一批只有工坊 ID、没有真名与封面的条目。
    // 不阻塞首屏 —— 补完再静默刷新一次列表。
    // Steam 偶发限流会漏掉一部分，所以失败后隔几秒再试一轮。
    void (async () => {
      for (let round = 0; round < 3; round++) {
        try {
          const res = await window.guigu.workshopBackfillMeta();
          if (res.scanned === 0) break;
          if (res.filled > 0) await refresh();
          // 全部补齐就收工；否则稍后重试
          if (res.filled >= res.scanned) break;
          await new Promise((r) => setTimeout(r, 4000 * (round + 1)));
        } catch {
          // 网络不通时静默跳过，下次启动再试
          break;
        }
      }
    })();
  } catch (err) {
    notify(`初始化失败：${(err as Error).message}`, "err");
  } finally {
    ready.value = true;
    busy.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* 计算属性                                                            */
/* ------------------------------------------------------------------ */

const modCategory = computed(() => {
  const map = new Map<string, string>();
  for (const m of mods.value) map.set(m.folderName, extractCategory(m.displayName));
  return map;
});

const categories = computed(() => groupByCategory(mods.value, (m) => m.displayName, (m) => m.enabled));

const filteredMods = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const cat = activeCategory.value;
  const list = mods.value.filter((m) => {
    if (filterEnabled.value === "on" && !m.enabled) return false;
    if (filterEnabled.value === "off" && m.enabled) return false;
    // 工坊来源的 mod 也同时存在于本地库，所以「本地」筛选应包含它们
    if (filterOrigin.value === "workshop" && m.origin !== "workshop") return false;
    if (cat && modCategory.value.get(m.folderName) !== cat) return false;
    // 标签筛选：选中某个标签后只显示带该标签的 mod
    if (activeTag.value && !m.tags.some((t) => t.trim() === activeTag.value)) return false;
    if (!kw) return true;
    return (
      m.displayName.toLowerCase().includes(kw) ||
      m.folderName.toLowerCase().includes(kw) ||
      m.note.toLowerCase().includes(kw) ||
      m.tags.some((t) => t.toLowerCase().includes(kw))
    );
  });

  if (sortBy.value === "name") {
    return [...list].sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN"));
  }
  if (sortBy.value === "size") return [...list].sort((a, b) => b.sizeBytes - a.sizeBytes);
  if (sortBy.value === "recent") {
    return [...list].sort((a, b) => (b.addedAt || "").localeCompare(a.addedAt || ""));
  }
  return list;
});

const groupedMods = computed(() => groupByCategory(filteredMods.value, (m) => m.displayName, (m) => m.enabled));

const stats = computed(() => {
  const on = mods.value.filter((m) => m.enabled);
  return {
    total: mods.value.length,
    on: on.length,
    off: mods.value.length - on.length,
    size: mods.value.reduce((s, m) => s + m.sizeBytes, 0),
    shown: filteredMods.value.length,
    files: mods.value.reduce((s, m) => s + m.fileCount, 0)
  };
});

const enabledRatio = computed(() =>
  stats.value.total === 0 ? 0 : Math.round((stats.value.on / stats.value.total) * 100)
);

const originStats = computed(() => {
  // 工坊来源的 mod 同时也是「本地」的（已经落在 mod 库里），
  // 所以两边都计数，而不是二选一。
  const ws = mods.value.filter((m) => m.origin === "workshop").length;
  return { workshop: ws, local: mods.value.length };
});

const categoryStats = computed(() =>
  categories.value
    .map((g) => ({
      name: g.name,
      total: g.items.length,
      on: g.enabledCount,
      size: g.items.reduce((s, m) => s + m.sizeBytes, 0)
    }))
    .sort((a, b) => {
      if (a.name === "前置") return -1;
      if (b.name === "前置") return 1;
      return b.total - a.total;
    })
);

const biggestMods = computed(() => [...mods.value].sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, 5));

const allShownSelected = computed(
  () => filteredMods.value.length > 0 && filteredMods.value.every((m) => selected.value.has(m.folderName))
);

const profileNames = computed(() => Object.keys(profiles.value));

const orderModeHint = computed(() =>
  config.value.orderMode === "prefix"
    ? `已启用 mod 会重命名为「${"0".repeat(Math.max(0, config.value.prefixWidth - 1))}1_原名」，游戏按序号从小到大加载。`
    : "顺序只在管理器内保存，不改动游戏目录。若游戏内已有排序，请在游戏内同步调整。"
);

/* ------------------------------------------------------------------ */
/* 选择                                                                */
/* ------------------------------------------------------------------ */

function toggleSelect(base: string): void {
  const next = new Set(selected.value);
  if (next.has(base)) next.delete(base);
  else next.add(base);
  selected.value = next;
}

function clearSelection(): void {
  selected.value = new Set();
}

function toggleSelectAll(): void {
  const next = new Set(selected.value);
  if (allShownSelected.value) {
    for (const m of filteredMods.value) next.delete(m.folderName);
  } else {
    for (const m of filteredMods.value) next.add(m.folderName);
  }
  selected.value = next;
}

/* ------------------------------------------------------------------ */
/* 筛选                                                                */
/* ------------------------------------------------------------------ */

function selectCategory(name: string): void {
  activeCategory.value = activeCategory.value === name ? "" : name;
}

function resetFilters(): void {
  keyword.value = "";
  filterEnabled.value = "all";
  filterOrigin.value = "all";
  activeCategory.value = "";
  activeTag.value = "";
}

function toggleCollapse(name: string): void {
  const next = new Set(collapsed.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  collapsed.value = next;
}

function expandAll(): void {
  collapsed.value = new Set();
}

function collapseAll(): void {
  collapsed.value = new Set(groupedMods.value.map((g) => g.name));
}

/* ------------------------------------------------------------------ */
/* 启用 / 禁用                                                          */
/* ------------------------------------------------------------------ */

async function toggleMod(mod: ModStatus): Promise<void> {
  await run(async () => {
    const res = mod.enabled
      ? await window.guigu.disableMod(mod.folderName)
      : await window.guigu.enableMod(mod.folderName);
    notify(res.message, res.ok ? "ok" : "err");
    await refresh();
  });
}

async function batchToggle(enable: boolean): Promise<void> {
  const targets = mods.value.filter((m) => selected.value.has(m.folderName) && m.enabled !== enable);
  if (targets.length === 0) {
    notify(enable ? "所选 mod 都已启用。" : "所选 mod 都已禁用。", "warn");
    return;
  }
  await run(async () => {
    let failed = 0;
    for (const m of targets) {
      const res = enable
        ? await window.guigu.enableMod(m.folderName)
        : await window.guigu.disableMod(m.folderName);
      if (!res.ok) failed += 1;
    }
    notify(
      failed === 0
        ? `已${enable ? "启用" : "禁用"} ${targets.length} 个 mod。`
        : `${targets.length} 个中有 ${failed} 个操作失败。`,
      failed === 0 ? "ok" : "warn"
    );
    await refresh();
  });
}

function askCategoryToggle(name: string, enable: boolean): void {
  const targets = mods.value.filter(
    (m) => modCategory.value.get(m.folderName) === name && m.enabled !== enable
  );
  if (targets.length === 0) {
    notify(`「${name}」分类下的 mod 都已${enable ? "启用" : "禁用"}。`, "warn");
    return;
  }
  const size = targets.reduce((s, m) => s + m.sizeBytes, 0);
  askConfirm(
    `${enable ? "启用" : "禁用"}整个分类`,
    `将${enable ? "启用" : "禁用"}「${name}」分类下的 ${targets.length} 个 mod（约 ${formatBytes(size)}）。` +
      (enable ? "\n这些文件会被移入游戏 ModExportData 目录。" : "\n这些文件会移回 mod 库，游戏将不再加载。"),
    async () => {
      const started = Date.now();
      let failed = 0;
      for (const m of targets) {
        const res = enable
          ? await window.guigu.enableMod(m.folderName)
          : await window.guigu.disableMod(m.folderName);
        if (!res.ok) failed += 1;
      }
      const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
      notify(
        failed === 0
          ? `已${enable ? "启用" : "禁用"}「${name}」的 ${targets.length} 个 mod（耗时 ${secs} 秒）。`
          : `${targets.length} 个中有 ${failed} 个操作失败。`,
        failed === 0 ? "ok" : "warn"
      );
      await refresh();
    },
    { danger: !enable, confirmText: enable ? "启用" : "禁用" }
  );
}

/* ------------------------------------------------------------------ */
/* 游戏目录                                                            */
/* ------------------------------------------------------------------ */

async function chooseGameDir(): Promise<void> {
  await run(async () => {
    const picked = await window.guigu.openDirectory();
    if (!picked) return;
    const check = await window.guigu.setGamePath(picked);
    dirCheck.value = check;
    if (!check.ok) {
      notify(check.message, "err");
      return;
    }
    notify(check.message, "ok");
    await refresh();
  });
}

/* ------------------------------------------------------------------ */
/* 排序                                                                */
/* ------------------------------------------------------------------ */

function onDragStart(base: string): void {
  dragBase.value = base;
}

async function onDrop(targetBase: string): Promise<void> {
  const from = dragBase.value;
  dragBase.value = "";
  if (!from || from === targetBase) return;
  const visible = filteredMods.value.map((m) => m.folderName);
  const fromIdx = visible.indexOf(from);
  const toIdx = visible.indexOf(targetBase);
  if (fromIdx < 0 || toIdx < 0) return;
  const next = [...visible];
  next.splice(fromIdx, 1);
  next.splice(toIdx, 0, from);
  await commitOrder(next);
}

async function moveSelected(delta: number): Promise<void> {
  const visible = filteredMods.value.map((m) => m.folderName);
  const picked = visible.filter((b) => selected.value.has(b));
  if (picked.length === 0) {
    notify("请先选中要移动的 mod。", "warn");
    return;
  }
  const next = [...visible];
  if (delta < 0) {
    for (const base of picked) {
      const i = next.indexOf(base);
      if (i > 0) {
        next.splice(i, 1);
        next.splice(i - 1, 0, base);
      }
    }
  } else {
    for (const base of [...picked].reverse()) {
      const i = next.indexOf(base);
      if (i >= 0 && i < next.length - 1) {
        next.splice(i, 1);
        next.splice(i + 1, 0, base);
      }
    }
  }
  await commitOrder(next);
}

async function commitOrder(visibleOrder: string[]): Promise<void> {
  await run(async () => {
    const visibleSet = new Set(visibleOrder);
    const rest = mods.value.map((m) => m.folderName).filter((b) => !visibleSet.has(b));
    const res = await window.guigu.applyOrder([...visibleOrder, ...rest], config.value.orderMode);
    notify(res.message, res.ok ? "ok" : "err");
    await refresh();
  });
}

async function changeOrderMode(mode: OrderMode): Promise<void> {
  await run(async () => {
    const ordered = mods.value.map((m) => m.folderName);
    config.value = await window.guigu.setOrderMode(mode, config.value.prefixWidth);
    const res = await window.guigu.applyOrder(ordered, mode);
    notify(res.message, res.ok ? "ok" : "err");
    await refresh();
  });
}

/* ------------------------------------------------------------------ */
/* 导入                                                                */
/* ------------------------------------------------------------------ */

const importOpen = ref(false);
const importCandidates = ref<ImportCandidate[]>([]);
const importProgress = ref<ImportProgress | null>(null);
let stopProgress: (() => void) | null = null;

const importable = computed(() => importCandidates.value.filter((c) => c.folderName));
const importTotalBytes = computed(() => importable.value.reduce((s, c) => s + c.sizeBytes, 0));
const importPercent = computed(() => {
  const p = importProgress.value;
  if (!p) return 0;
  if (p.phase === "done") return 100;
  if (p.totalBytes > 0) return Math.min(99, Math.round((p.copiedBytes / p.totalBytes) * 100));
  if (p.total > 0) return Math.min(99, Math.round((p.done / p.total) * 100));
  return 0;
});

async function pickImport(): Promise<void> {
  await run(async () => {
    const paths = await window.guigu.openModSource();
    if (paths.length === 0) return;
    importCandidates.value = await window.guigu.inspectImport(paths);
    importOpen.value = true;
  });
}

function closeImport(): void {
  importOpen.value = false;
  importCandidates.value = [];
}

async function confirmImport(): Promise<void> {
  const paths = importable.value.map((c) => c.path);
  if (paths.length === 0) {
    closeImport();
    return;
  }
  await run(async () => {
    stopProgress?.();
    stopProgress = window.guigu.onImportProgress((p) => {
      importProgress.value = p;
    });
    importProgress.value = {
      phase: "inspect",
      done: 0,
      total: paths.length,
      current: "正在识别 mod…",
      copiedBytes: 0,
      totalBytes: importTotalBytes.value
    };
    try {
      const res = await window.guigu.importMods(paths);
      closeImport();
      const parts: string[] = [];
      if (res.imported.length) parts.push(`成功导入 ${res.imported.length} 个`);
      if (res.skipped.length) parts.push(`跳过 ${res.skipped.length} 个`);
      if (res.failed.length) parts.push(`失败 ${res.failed.length} 个`);
      notify(parts.join("，") || "没有可导入的 mod。", res.failed.length ? "warn" : "ok");
    } finally {
      stopProgress?.();
      stopProgress = null;
      importProgress.value = null;
    }
    await refresh();
  });
}

/* ------------------------------------------------------------------ */
/* 卸载 / 删除                                                          */
/* ------------------------------------------------------------------ */

function askRemove(mod: ModStatus, mode: "uninstall" | "delete"): void {
  if (mode === "uninstall") {
    askConfirm(
      "卸载 mod",
      `将「${mod.displayName}」从游戏目录移入 mod 库（不会删除文件，可随时重新启用）。`,
      async () => {
        const res = await window.guigu.removeMod(mod.folderName, "uninstall");
        notify(res.message, res.ok ? "ok" : "err");
        await refresh();
      },
      { confirmText: "卸载" }
    );
    return;
  }
  askConfirm(
    "彻底删除 mod",
    `将永久删除「${mod.displayName}」的全部文件（含 ${mod.fileCount} 个文件，${formatBytes(
      mod.sizeBytes
    )}）。此操作不可撤销，建议先创建备份。`,
    async () => {
      const res = await window.guigu.removeMod(mod.folderName, "delete");
      notify(res.message, res.ok ? "ok" : "err");
      await refresh();
    },
    { danger: true, confirmText: "永久删除" }
  );
}

function askBatchDelete(): void {
  const targets = mods.value.filter((m) => selected.value.has(m.folderName));
  if (targets.length === 0) return;
  const totalSize = targets.reduce((s, m) => s + m.sizeBytes, 0);
  askConfirm(
    "批量彻底删除",
    `将永久删除所选 ${targets.length} 个 mod，共 ${formatBytes(totalSize)}。此操作不可撤销。`,
    async () => {
      let failed = 0;
      for (const m of targets) {
        const res = await window.guigu.removeMod(m.folderName, "delete");
        if (!res.ok) failed += 1;
      }
      notify(
        failed === 0 ? `已删除 ${targets.length} 个 mod。` : `${targets.length} 个中有 ${failed} 个删除失败。`,
        failed === 0 ? "ok" : "warn"
      );
      clearSelection();
      await refresh();
    },
    { danger: true, confirmText: "永久删除" }
  );
}

/* ------------------------------------------------------------------ */
/* 编辑元数据                                                           */
/* ------------------------------------------------------------------ */

const editing = ref<ModStatus | null>(null);
const editForm = reactive({ displayName: "", note: "", tags: "" });

function openEdit(mod: ModStatus): void {
  editing.value = mod;
  editForm.displayName = mod.displayName;
  editForm.note = mod.note;
  editForm.tags = mod.tags.join(", ");
}

function closeEdit(): void {
  editing.value = null;
}

async function saveEdit(): Promise<void> {
  const target = editing.value;
  if (!target) return;
  await run(async () => {
    const res = await window.guigu.updateMeta(target.folderName, {
      displayName: editForm.displayName,
      note: editForm.note,
      tags: editForm.tags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
    });
    notify(res.message, res.ok ? "ok" : "err");
    editing.value = null;
    await refresh();
  });
}

/* ------------------------------------------------------------------ */
/* 档案                                                                */
/* ------------------------------------------------------------------ */

const newProfileName = ref("");

async function saveProfile(): Promise<void> {
  const name = newProfileName.value.trim();
  if (!name) {
    notify("请输入档案名。", "warn");
    return;
  }
  await run(async () => {
    const res = await window.guigu.saveProfile(name);
    notify(res.message, res.ok ? "ok" : "err");
    if (res.ok) newProfileName.value = "";
    await refresh();
  });
}

function applyProfile(name: string): void {
  askConfirm(
    "应用档案",
    `将按档案「${name}」重新设置所有 mod 的启用状态与顺序（不会删除任何 mod 文件）。`,
    async () => {
      const res = await window.guigu.applyProfile(name);
      notify(res.message, res.ok ? "ok" : "warn");
      await refresh();
    },
    { confirmText: "应用" }
  );
}

function removeProfile(name: string): void {
  askConfirm(
    "删除档案",
    `将删除档案「${name}」（不影响任何 mod 文件）。`,
    async () => {
      const res = await window.guigu.deleteProfile(name);
      notify(res.message, res.ok ? "ok" : "err");
      await refresh();
    },
    { danger: true, confirmText: "删除" }
  );
}

/* ------------------------------------------------------------------ */
/* 备份                                                                */
/* ------------------------------------------------------------------ */

const backupLabel = ref("");

async function createBackup(kind: "full" | "state"): Promise<void> {
  await run(async () => {
    const res = await window.guigu.createBackup(kind, backupLabel.value);
    notify(res.message, res.ok ? "ok" : "err");
    if (res.ok) backupLabel.value = "";
    await refresh();
  });
}

function restoreBackup(name: string): void {
  askConfirm(
    "恢复备份",
    `将用备份「${name}」覆盖当前的 mod 启用状态与顺序。完整备份还会替换 ModExportData 目录内容。建议先创建一个当前状态的备份。`,
    async () => {
      const res = await window.guigu.restoreBackup(name);
      notify(res.message, res.ok ? "ok" : "err");
      await refresh();
    },
    { danger: true, confirmText: "恢复" }
  );
}

function removeBackup(name: string): void {
  askConfirm(
    "删除备份",
    `将删除备份「${name}」。`,
    async () => {
      const res = await window.guigu.deleteBackup(name);
      notify(res.message, res.ok ? "ok" : "err");
      await refresh();
    },
    { danger: true, confirmText: "删除" }
  );
}

/* ------------------------------------------------------------------ */
/* 创意工坊                                                            */
/* ------------------------------------------------------------------ */

const WS_SORTS: Array<{ value: WorkshopSort; label: string }> = [
  { value: "trend", label: "热门" },
  { value: "mostrecent", label: "最新" },
  { value: "mostsubscribed", label: "订阅最多" },
  { value: "toprated", label: "评分最高" }
];

const wsKeyword = ref("");
const wsQuery = ref("");
const wsSort = ref<WorkshopSort>("trend");
const wsPage = ref(1);
const wsTotalPages = ref(0);
const wsTotalCount = ref(0);
const wsItems = ref<WorkshopItem[]>([]);
const wsLoading = ref(false);
const wsError = ref("");
const wsBusyId = ref("");
const wsLoaded = ref(false);
const steamEnv = ref<SteamEnv | null>(null);
const downloaded = ref<DownloadedItem[]>([]);
const downloadedOpen = ref(false);
const importedIds = ref<Set<string>>(new Set());
const wsDetail = ref<{ item: WorkshopItem; desc: string } | null>(null);
const wsDetailLoading = ref(false);

/* ---- 下载队列 ---- */
const queue = ref<QueueSnapshot>({ running: false, items: [] });
const queueOpen = ref(false);

const queueActiveCount = computed(
  () =>
    queue.value.items.filter(
      (i) => i.state === "waiting" || i.state === "requesting" || i.state === "downloading" || i.state === "importing"
    ).length
);

const queueDoneCount = computed(
  () => queue.value.items.filter((i) => i.state === "done" || i.state === "skipped").length
);

/** 队列整体进度（0-100）；没有进行中条目时按完成比例算 */
const queuePercent = computed(() => {
  const items = queue.value.items;
  if (items.length === 0) return 0;
  const finished = items.filter((i) => i.state === "done" || i.state === "skipped" || i.state === "failed").length;
  return Math.round((finished / items.length) * 100);
});

/* ---- 更新检查 ---- */
const updates = ref<UpdateInfo[]>([]);
const updatesChecking = ref(false);
const updatesChecked = ref(false);

const updatable = computed(() => updates.value.filter((u) => u.hasUpdate));
const goneItems = computed(() => updates.value.filter((u) => u.gone));

async function loadQueue(): Promise<void> {
  try {
    queue.value = await window.guigu.queueState();
  } catch {
    /* 忽略 */
  }
}

/** 把条目加入下载队列 */
async function enqueueDownloads(entries: Array<{ id: string; title: string; expectBytes?: number }>): Promise<void> {
  if (entries.length === 0) return;
  try {
    const res = await window.guigu.queueEnqueue(entries);
    await loadQueue();
    queueOpen.value = true;
    if (res.added === 0 && res.skipped > 0) {
      notify("这些条目已在本地工坊缓存中，无需重新下载。", "warn");
    } else {
      const skipNote = res.skipped > 0 ? `，${res.skipped} 个已在本地跳过` : "";
      notify(`已加入下载队列 ${res.added} 个${skipNote}。请在 Steam 中确认订阅。`, "ok");
    }
  } catch (err) {
    notify(`加入队列失败：${(err as Error).message}`, "err");
  }
}

async function removeQueueItem(id: string): Promise<void> {
  queue.value = await window.guigu.queueRemove(id);
}

async function clearFinishedQueue(): Promise<void> {
  queue.value = await window.guigu.queueClearFinished();
}

async function stopQueue(): Promise<void> {
  queue.value = await window.guigu.queueStop();
  notify("已暂停队列（Steam 已开始的下载不受影响）。", "warn");
}

/** 检查全部工坊来源 mod 的更新 */
async function checkUpdates(): Promise<void> {
  if (updatesChecking.value) return;
  updatesChecking.value = true;
  try {
    updates.value = await window.guigu.checkUpdates();
    updatesChecked.value = true;
    const n = updates.value.filter((u) => u.hasUpdate).length;
    const g = updates.value.filter((u) => u.gone).length;
    if (n === 0 && g === 0) notify("所有工坊 mod 都是最新版本。", "ok");
    else notify(`检查完成：${n} 个可更新${g ? `，${g} 个已下架` : ""}。`, n ? "warn" : "ok");
  } catch (err) {
    notify(`检查更新失败：${(err as Error).message}`, "err");
  } finally {
    updatesChecking.value = false;
  }
}

/** 应用更新：删旧副本 + 入队重新下载 */
async function applyUpdates(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  askConfirm(
    "更新 mod",
    `将删除这 ${ids.length} 个 mod 的本地旧副本，然后重新下载并导入新版本。mod 的启用状态会重置为禁用。确定继续？`,
    async () => {
      await run(async () => {
        const res = await window.guigu.applyUpdates(ids);
        await loadQueue();
        queueOpen.value = true;
        updates.value = updates.value.map((u) =>
          ids.includes(u.id) ? { ...u, hasUpdate: false } : u
        );
        notify(`已加入队列 ${res.queued} 个，请在 Steam 中确认订阅。`, "ok");
        await refresh();
      });
    }
  );
}

/** 一键更新全部 */
function applyAllUpdates(): void {
  void applyUpdates(updatable.value.map((u) => u.id));
}

async function loadWorkshop(page = wsPage.value): Promise<void> {
  wsLoading.value = true;
  wsError.value = "";
  try {
    const res = await window.guigu.workshopList(page, wsSort.value, wsQuery.value);
    wsItems.value = res.items;
    wsPage.value = res.page;
    wsTotalPages.value = res.totalPages;
    wsTotalCount.value = res.totalCount;
  } catch (err) {
    wsError.value = `加载失败：${(err as Error).message}`;
    wsItems.value = [];
  } finally {
    wsLoading.value = false;
  }
}

async function openWorkshop(): Promise<void> {
  tab.value = "workshop";
  if (wsLoaded.value) return;
  await run(async () => {
    steamEnv.value = await window.guigu.workshopSteam();
    await loadDownloaded();
    await loadWorkshop(1);
    wsLoaded.value = true;
  });
}

async function loadDownloaded(): Promise<void> {
  const res = await window.guigu.workshopDownloaded();
  steamEnv.value = res.env;
  downloaded.value = res.items;
}

function searchWorkshop(): void {
  wsQuery.value = wsKeyword.value.trim();
  void loadWorkshop(1);
}

function resetWorkshopSearch(): void {
  wsKeyword.value = "";
  wsQuery.value = "";
  void loadWorkshop(1);
}

function changeWorkshopSort(sort: WorkshopSort): void {
  if (wsSort.value === sort) return;
  wsSort.value = sort;
  void loadWorkshop(1);
}

function gotoWorkshopPage(page: number): void {
  if (page < 1 || (wsTotalPages.value && page > wsTotalPages.value)) return;
  void loadWorkshop(page);
}

async function openDownloadedPanel(): Promise<void> {
  try {
    await loadDownloaded();
  } catch (err) {
    notify(`读取 Steam 工坊缓存失败：${(err as Error).message}`, "err");
    return;
  }
  downloadedOpen.value = true;
}

function isDownloaded(id: string): boolean {
  return downloaded.value.some((d) => d.id === id);
}

function isImported(id: string): boolean {
  if (importedIds.value.has(id)) return true;
  return mods.value.some((m) => m.workshopId === id);
}

function gotoManagedMod(workshopId: string): void {
  const target = mods.value.find((m) => m.workshopId === workshopId);
  if (!target) {
    notify("未在已管理列表中找到该 mod，请刷新后重试。", "warn");
    return;
  }
  tab.value = "mods";
  resetFilters();
  highlightBase.value = target.folderName;
  window.setTimeout(() => {
    document.querySelector(`[data-base="${target.folderName}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, 120);
}

async function openWorkshopDetail(item: WorkshopItem): Promise<void> {
  wsDetail.value = { item, desc: item.summary };
  wsDetailLoading.value = true;
  try {
    const d = await window.guigu.workshopDetail(item.id);
    if (wsDetail.value && wsDetail.value.item.id === item.id) {
      wsDetail.value = { item, desc: d.description || item.summary };
    }
  } catch {
    /* 详情失败不阻塞 */
  } finally {
    wsDetailLoading.value = false;
  }
}

function closeWorkshopDetail(): void {
  wsDetail.value = null;
}

async function openWorkshopPage(id: string): Promise<void> {
  const res = await window.guigu.workshopOpenPage(id);
  notify(res.message, res.ok ? "ok" : "err");
}

async function downloadItem(item: WorkshopItem): Promise<void> {
  if (isDownloaded(item.id)) {
    notify("该条目已在本地工坊缓存中，可直接导入 mod 库。", "warn");
    return;
  }
  await enqueueDownloads([{ id: item.id, title: item.title, expectBytes: item.sizeBytes }]);
}

async function importSingle(id: string): Promise<void> {
  await run(async () => {
    const res = await window.guigu.workshopImportDownloaded([id]);
    importedIds.value = new Set([...importedIds.value, ...res.imported]);
    notify(
      res.imported.length
        ? `已导入 ${res.imported.length} 个工坊 mod 到 mod 库。`
        : `未导入：${res.skipped[0]?.reason ?? res.failed[0]?.reason ?? "未找到该条目"}`,
      res.imported.length ? "ok" : "warn"
    );
    await loadDownloaded();
    await refresh();
  });
}

async function importAllDownloaded(): Promise<void> {
  const ids = downloaded.value.map((d) => d.id);
  if (ids.length === 0) return;
  await run(async () => {
    const res = await window.guigu.workshopImportDownloaded(ids);
    importedIds.value = new Set([...importedIds.value, ...res.imported]);
    notify(
      `导入完成：成功 ${res.imported.length}，跳过 ${res.skipped.length}，失败 ${res.failed.length}。`,
      res.failed.length ? "warn" : "ok"
    );
    await loadDownloaded();
    await refresh();
    downloadedOpen.value = false;
  });
}

/* ------------------------------------------------------------------ */
/* 其他                                                                */
/* ------------------------------------------------------------------ */

/* ---- 历史记录 ---- */
const history = ref<HistoryRecord[]>([]);
const historyKind = ref<"all" | HistoryRecord["kind"]>("all");
const historyKeyword = ref("");

const filteredHistory = computed(() => {
  const kw = historyKeyword.value.trim().toLowerCase();
  return history.value.filter((h) => {
    if (historyKind.value !== "all" && h.kind !== historyKind.value) return false;
    if (!kw) return true;
    return (
      h.title.toLowerCase().includes(kw) ||
      (h.workshopId ?? "").includes(kw) ||
      (h.folderName ?? "").toLowerCase().includes(kw)
    );
  });
});

const historyStats = computed(() => {
  const list = history.value;
  return {
    total: list.length,
    ok: list.filter((h) => h.state === "ok").length,
    skipped: list.filter((h) => h.state === "skipped").length,
    failed: list.filter((h) => h.state === "failed").length,
    bytes: list.reduce((s, h) => s + (h.sizeBytes ?? 0), 0)
  };
});

async function loadHistory(): Promise<void> {
  history.value = await window.guigu.listHistory();
}

function clearHistory(kind?: HistoryRecord["kind"]): void {
  const label = kind ? "该类型" : "全部";
  askConfirm(
    "清空历史记录",
    `将删除${label}下载 / 导入历史。这不会影响任何 mod 文件。`,
    async () => {
      const res = await window.guigu.clearHistory(kind);
      history.value = res.list;
      notify(`已清空 ${res.removed} 条历史记录。`, "ok");
    },
    { danger: true, confirmText: "清空" }
  );
}

/* ---- 冲突检测 ---- */
const conflictReport = ref<ConflictReport | null>(null);
const conflictScanning = ref(false);
const conflictFilter = ref<"all" | "high" | "mid" | "low">("all");

const conflictGroups = computed(() => {
  const r = conflictReport.value;
  if (!r) return [];
  if (conflictFilter.value === "all") return r.groups;
  return r.groups.filter((g) => g.severity === conflictFilter.value);
});

const conflictStats = computed(() => {
  const r = conflictReport.value;
  if (!r) return { high: 0, mid: 0, low: 0, total: 0, mods: 0 };
  const set = new Set<string>();
  for (const g of r.groups) for (const m of g.mods) set.add(m.folderName);
  return {
    high: r.groups.filter((g) => g.severity === "high").length,
    mid: r.groups.filter((g) => g.severity === "mid").length,
    low: r.groups.filter((g) => g.severity === "low").length,
    total: r.groups.length,
    mods: set.size
  };
});

async function scanConflicts(): Promise<void> {
  if (conflictScanning.value) return;
  conflictScanning.value = true;
  try {
    conflictReport.value = await window.guigu.detectConflicts();
    const r = conflictReport.value;
    notify(
      r.groups.length === 0
        ? `已检查 ${r.scanned} 个已启用 mod，没有发现文件级冲突。`
        : `发现 ${r.groups.length} 组文件冲突，涉及 ${conflictStats.value.mods} 个 mod。`,
      r.groups.length === 0 ? "ok" : "warn"
    );
  } catch (err) {
    notify(`冲突检测失败：${(err as Error).message}`, "err");
  } finally {
    conflictScanning.value = false;
  }
}

/* ---- Mod 内容浏览 ---- */
const modTree = ref<TreeNode[]>([]);
const modTreeLoading = ref(false);
const modTreeBase = ref("");
const modTreeError = ref("");

async function loadModTree(base: string): Promise<void> {
  modTreeLoading.value = true;
  modTreeError.value = "";
  modTreeBase.value = base;
  modTree.value = [];
  try {
    modTree.value = await window.guigu.modTree(base);
  } catch (err) {
    modTreeError.value = (err as Error).message;
  } finally {
    modTreeLoading.value = false;
  }
}

/* ---- 翻译 ---- */
const translateSettings = ref<TranslateSettings>({ baseUrl: "", apiKey: "", model: "" });
const translatePreview = ref<TranslateResult[]>([]);
const translating = ref(false);
const translateOpen = ref(false);

const translateConfigured = computed(
  () =>
    Boolean(translateSettings.value.baseUrl.trim()) &&
    Boolean(translateSettings.value.apiKey.trim()) &&
    Boolean(translateSettings.value.model.trim())
);

const translatePreviewReady = computed(() => translatePreview.value.filter((r) => r.source !== "none"));

async function loadTranslateSettings(): Promise<void> {
  translateSettings.value = await window.guigu.getTranslateSettings();
}

async function saveTranslateSettings(patch: Partial<TranslateSettings>): Promise<void> {
  translateSettings.value = await window.guigu.setTranslateSettings(patch);
  notify("翻译设置已保存。", "ok");
}

/** 预览翻译（不写回） */
async function previewTranslate(bases: string[] | null = null, force = false): Promise<void> {
  if (translating.value) return;
  translating.value = true;
  translateOpen.value = true;
  try {
    translatePreview.value = await window.guigu.previewTranslate(bases, force);
    const hit = translatePreview.value.filter((r) => r.source !== "none").length;
    notify(
      hit === 0
        ? "没有可翻译的名称（可能已全部为中文）。"
        : `已生成 ${hit} 条译名预览，确认后可写回。`,
      hit === 0 ? "warn" : "ok"
    );
  } catch (err) {
    notify(`翻译失败：${(err as Error).message}`, "err");
  } finally {
    translating.value = false;
  }
}

/** 应用翻译并写回显示名 */
async function applyTranslate(bases: string[] | null = null, force = false): Promise<void> {
  if (translating.value) return;
  translating.value = true;
  try {
    const res = await window.guigu.applyTranslate(bases, force);
    notify(
      res.changed === 0 ? "没有名称被改写。" : `已更新 ${res.changed} 个 mod 的名称。`,
      res.changed === 0 ? "warn" : "ok"
    );
    translateOpen.value = false;
    translatePreview.value = [];
    await refresh();
  } catch (err) {
    notify(`翻译失败：${(err as Error).message}`, "err");
  } finally {
    translating.value = false;
  }
}

function closeTranslate(): void {
  translateOpen.value = false;
  translatePreview.value = [];
}

/* ------------------------------------------------------------------ */
/* 启动游戏 + 预检                                                     */
/* ------------------------------------------------------------------ */

const preflight = ref<PreflightResult | null>(null);
const preflightLoading = ref(false);
const launching = ref(false);

async function runPreflight(): Promise<PreflightResult | null> {
  preflightLoading.value = true;
  try {
    preflight.value = await window.guigu.gamePreflight();
    return preflight.value;
  } catch (err) {
    notify(`启动前检查失败：${(err as Error).message}`, "err");
    return null;
  } finally {
    preflightLoading.value = false;
  }
}

/** 启动游戏：先预检，有阻断项就停在预检结果上让用户处理 */
async function launchGame(): Promise<void> {
  launching.value = true;
  try {
    const check = await runPreflight();
    if (check && !check.ok) {
      notify("存在阻断性问题，请先处理后再启动。", "err");
      return;
    }
    const res = await window.guigu.gameLaunch();
    notify(res.message, res.ok ? "ok" : "err");
    if (res.ok) preflight.value = null;
  } finally {
    launching.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* 日志诊断                                                            */
/* ------------------------------------------------------------------ */

const logReport = ref<LogReport | null>(null);
const logLoading = ref(false);

async function diagnoseLog(): Promise<void> {
  logLoading.value = true;
  try {
    logReport.value = await window.guigu.diagnoseLog();
  } catch (err) {
    notify(`日志诊断失败：${(err as Error).message}`, "err");
  } finally {
    logLoading.value = false;
  }
}

async function revealLog(): Promise<void> {
  const res = await window.guigu.revealLog();
  notify(res.message, res.ok ? "ok" : "warn");
}

/* ------------------------------------------------------------------ */
/* 存档快照                                                            */
/* ------------------------------------------------------------------ */

const saveSnapshots = ref<SaveSnapshot[]>([]);
const saveDir = ref("");
const saveSnapshotRoot = ref("");
const saveBusy = ref(false);

async function loadSaveSnapshots(): Promise<void> {
  try {
    const info = await window.guigu.saveDir();
    saveDir.value = info.saveDir;
    saveSnapshotRoot.value = info.snapshotRoot;
    saveSnapshots.value = await window.guigu.listSaveSnapshots();
  } catch (err) {
    notify(`读取存档快照失败：${(err as Error).message}`, "err");
  }
}

async function createSaveSnapshot(label: string): Promise<void> {
  saveBusy.value = true;
  try {
    const res = await window.guigu.createSaveSnapshot(label);
    notify(res.message, res.ok ? "ok" : "err");
    if (res.ok) await loadSaveSnapshots();
  } finally {
    saveBusy.value = false;
  }
}

async function restoreSaveSnapshot(name: string): Promise<void> {
  saveBusy.value = true;
  try {
    const res = await window.guigu.restoreSaveSnapshot(name);
    notify(res.message, res.ok ? "ok" : "err");
    if (res.ok) await loadSaveSnapshots();
  } finally {
    saveBusy.value = false;
  }
}

async function deleteSaveSnapshot(name: string): Promise<void> {
  saveBusy.value = true;
  try {
    const res = await window.guigu.deleteSaveSnapshot(name);
    notify(res.message, res.ok ? "ok" : "warn");
    if (res.ok) await loadSaveSnapshots();
  } finally {
    saveBusy.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* 依赖 / 健康 / 文件搜索                                              */
/* ------------------------------------------------------------------ */

const depReport = ref<DependencyReport | null>(null);
const depLoading = ref(false);
const healthReport = ref<HealthReport | null>(null);
const healthLoading = ref(false);
const fileSearchQuery = ref("");
const fileSearchReport = ref<FileSearchReport | null>(null);
const fileSearchLoading = ref(false);

async function checkDependencies(): Promise<void> {
  depLoading.value = true;
  try {
    depReport.value = await window.guigu.checkDependencies();
  } catch (err) {
    notify(`依赖检查失败：${(err as Error).message}`, "err");
  } finally {
    depLoading.value = false;
  }
}

async function checkHealth(): Promise<void> {
  healthLoading.value = true;
  try {
    healthReport.value = await window.guigu.checkHealth();
  } catch (err) {
    notify(`健康检查失败：${(err as Error).message}`, "err");
  } finally {
    healthLoading.value = false;
  }
}

async function searchFiles(onlyEnabled = true): Promise<void> {
  const q = fileSearchQuery.value.trim();
  if (!q) {
    fileSearchReport.value = null;
    return;
  }
  fileSearchLoading.value = true;
  try {
    fileSearchReport.value = await window.guigu.searchFiles(q, onlyEnabled);
  } catch (err) {
    notify(`文件搜索失败：${(err as Error).message}`, "err");
  } finally {
    fileSearchLoading.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* 标签筛选                                                            */
/* ------------------------------------------------------------------ */

const activeTag = ref("");

/** 所有标签及其使用次数（按次数降序） */
const tagStats = computed<TagStat[]>(() => {
  const map = new Map<string, { count: number; enabledCount: number }>();
  for (const m of mods.value) {
    for (const t of m.tags) {
      const name = t.trim();
      if (!name) continue;
      const cur = map.get(name) ?? { count: 0, enabledCount: 0 };
      cur.count += 1;
      if (m.enabled) cur.enabledCount += 1;
      map.set(name, cur);
    }
  }
  return [...map.entries()]
    .map(([name, v]) => ({ name, ...v }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
});

function selectTag(name: string): void {
  activeTag.value = activeTag.value === name ? "" : name;
}

/* ------------------------------------------------------------------ */
/* 配置档案导出                                                        */
/* ------------------------------------------------------------------ */

const exportOpen = ref(false);
const exportText = ref("");
const exportName = ref("");

async function openExport(name: string): Promise<void> {
  exportName.value = name;
  const res = await window.guigu.exportProfile(name);
  exportText.value = res.text;
  exportOpen.value = true;
}

function closeExport(): void {
  exportOpen.value = false;
  exportText.value = "";
}

/* ------------------------------------------------------------------ */
/* 工坊库对照                                                          */
/* ------------------------------------------------------------------ */

const workshopLibrary = ref<WorkshopLibrary | null>(null);
const workshopLibraryLoading = ref(false);

async function loadWorkshopLibrary(): Promise<void> {
  workshopLibraryLoading.value = true;
  try {
    workshopLibrary.value = await window.guigu.workshopSubscriptions();
  } catch (err) {
    notify(`读取工坊订阅失败：${(err as Error).message}`, "err");
  } finally {
    workshopLibraryLoading.value = false;
  }
}

/* ------------------------------------------------------------------ */
/* 其他                                                                */
/* ------------------------------------------------------------------ */

async function openFolder(target: string): Promise<void> {
  if (!target) return;
  await run(async () => {
    const err = await window.guigu.openPath(target);
    if (err) notify(`无法打开：${err}`, "err");
  });
}

const thumbCache = reactive(new Map<string, string>());

async function ensureThumb(mod: ModStatus): Promise<void> {
  if (!mod.hasPreview || thumbCache.has(mod.previewPath)) return;
  const url = await window.guigu.fileUrl(mod.previewPath);
  if (url) thumbCache.set(mod.previewPath, url);
}

/**
 * 封面来源优先级：
 * 1. 工坊封面（Steam CDN 真 PNG）—— mod 自带的预览图是游戏加密格式，解码不了；
 * 2. mod 自带的预览图（仅当它真的是 PNG 时才有值）；
 * 3. 空串，由组件回退到占位图。
 */
function thumbSrc(mod: ModStatus): string {
  if (mod.workshopThumb) return mod.workshopThumb;
  const hit = thumbCache.get(mod.previewPath);
  if (hit) return hit;
  void ensureThumb(mod);
  return "";
}

function openDetail(mod: ModStatus): void {
  detailMod.value = mod;
}

/** 按 folderName 打开详情；用于检查中心等处只有 ID 的场景 */
function openDetailById(folderName: string): void {
  const hit = mods.value.find((m) => m.folderName === folderName);
  if (hit) detailMod.value = hit;
}

function closeDetail(): void {
  detailMod.value = null;
}

function navigate(key: TabKey): void {
  if (key === "workshop") {
    void openWorkshop();
    return;
  }
  if (key === "history") {
    tab.value = "history";
    void loadHistory();
    return;
  }
  if (key === "workshop-lib") {
    tab.value = "workshop-lib";
    void loadWorkshopLibrary();
    return;
  }
  tab.value = key;
}

/* ------------------------------------------------------------------ */
/* 导出                                                                */
/* ------------------------------------------------------------------ */

export function useStore() {
  return {
    /* 状态 */
    ready,
    busy,
    loadingMods,
    toast,
    config,
    dirCheck,
    mods,
    backups,
    profiles,
    activeProfile,
    tab,
    sidebarCollapsed,
    keyword,
    filterEnabled,
    filterOrigin,
    activeCategory,
    viewMode,
    sortBy,
    selected,
    collapsed,
    highlightBase,
    detailMod,
    dragBase,
    confirmState,
    editing,
    editForm,
    importOpen,
    importCandidates,
    importProgress,
    newProfileName,
    backupLabel,
    wsKeyword,
    wsQuery,
    wsSort,
    wsPage,
    wsTotalPages,
    wsTotalCount,
    wsItems,
    wsLoading,
    wsError,
    wsBusyId,
    wsLoaded,
    steamEnv,
    downloaded,
    downloadedOpen,
    wsDetail,
    wsDetailLoading,
    queue,
    queueOpen,
    queueActiveCount,
    queueDoneCount,
    queuePercent,
    updates,
    updatesChecking,
    updatesChecked,
    updatable,
    goneItems,
    WS_SORTS,
    history,
    historyKind,
    historyKeyword,
    filteredHistory,
    historyStats,
    conflictReport,
    conflictScanning,
    conflictFilter,
    conflictGroups,
    conflictStats,
    modTree,
    modTreeLoading,
    modTreeBase,
    modTreeError,
    translateSettings,
    translatePreview,
    translating,
    translateOpen,
    translateConfigured,
    translatePreviewReady,

    /* 新功能状态 */
    preflight,
    preflightLoading,
    launching,
    logReport,
    logLoading,
    saveSnapshots,
    saveDir,
    saveSnapshotRoot,
    saveBusy,
    depReport,
    depLoading,
    healthReport,
    healthLoading,
    fileSearchQuery,
    fileSearchReport,
    fileSearchLoading,
    activeTag,
    tagStats,
    exportOpen,
    exportText,
    exportName,
    workshopLibrary,
    workshopLibraryLoading,

    /* 计算 */
    modCategory,
    categories,
    filteredMods,
    groupedMods,
    stats,
    enabledRatio,
    originStats,
    categoryStats,
    biggestMods,
    allShownSelected,
    profileNames,
    orderModeHint,
    importable,
    importTotalBytes,
    importPercent,

    /* 方法 */
    notify,
    askConfirm,
    closeConfirm,
    doConfirm,
    run,
    refresh,
    init,
    toggleSelect,
    clearSelection,
    toggleSelectAll,
    selectCategory,
    resetFilters,
    toggleCollapse,
    expandAll,
    collapseAll,
    toggleMod,
    batchToggle,
    askCategoryToggle,
    chooseGameDir,
    onDragStart,
    onDrop,
    moveSelected,
    changeOrderMode,
    pickImport,
    closeImport,
    confirmImport,
    askRemove,
    askBatchDelete,
    openEdit,
    closeEdit,
    saveEdit,
    saveProfile,
    applyProfile,
    removeProfile,
    createBackup,
    restoreBackup,
    removeBackup,
    loadWorkshop,
    openWorkshop,
    searchWorkshop,
    resetWorkshopSearch,
    changeWorkshopSort,
    gotoWorkshopPage,
    openDownloadedPanel,
    isDownloaded,
    isImported,
    gotoManagedMod,
    openWorkshopDetail,
    closeWorkshopDetail,
    openWorkshopPage,
    downloadItem,
    importSingle,
    importAllDownloaded,
    loadQueue,
    enqueueDownloads,
    removeQueueItem,
    clearFinishedQueue,
    stopQueue,
    checkUpdates,
    applyUpdates,
    applyAllUpdates,
    openFolder,
    thumbSrc,
    openDetail,
    openDetailById,
    closeDetail,
    navigate,
    loadHistory,
    clearHistory,
    scanConflicts,
    loadModTree,
    loadTranslateSettings,
    saveTranslateSettings,
    previewTranslate,
    applyTranslate,
    closeTranslate,
    runPreflight,
    launchGame,
    diagnoseLog,
    revealLog,
    loadSaveSnapshots,
    createSaveSnapshot,
    restoreSaveSnapshot,
    deleteSaveSnapshot,
    checkDependencies,
    checkHealth,
    searchFiles,
    selectTag,
    openExport,
    closeExport,
    loadWorkshopLibrary
  };
}

export type Store = ReturnType<typeof useStore>;
