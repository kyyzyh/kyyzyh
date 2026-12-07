import * as electron from "electron";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import * as core from "./core";
import * as steam from "./steam";
import * as workshop from "./workshop";
import * as queue from "./queue";
import * as inspect from "./inspect";
import * as translate from "./translate";
import * as launch from "./launch";
import * as logdiag from "./logdiag";
import * as savesnap from "./savesnap";
import * as health from "./health";
import * as saveedit from "./saveedit";
import * as inject from "./inject";
import * as injectqueue from "./injectqueue";
import * as ipcbus from "./ipcbus";
import * as agent from "./agent";
import * as agenttools from "./agenttools";
import { extractCategory } from "../src/category";
import type { AppSettings, AppState, ConflictReport, HistoryRecord, OrderMode, TranslateSettings } from "./types";
import type { AgentMessage, AgentSettings } from "./agenttypes";

const { app, BrowserWindow, ipcMain, dialog, shell, protocol } = electron;

/**
 * IPC 总线必须在这里安装：它包裹 ipcMain.handle，
 * 之后 registerIpc() 里注册的每个通道都会自动登记，智能体才能复用。
 * 若晚于 registerIpc()，智能体将看不到任何通道。
 */
ipcbus.install();

/** 把智能体事件转发给渲染进程 */
agent.setHost({
  getSettings: async () => (await getState()).settings ?? core.createDefaultSettings(),
  saveSettings: async (settings) => {
    const state = await getState();
    state.settings = settings;
    await persist();
  },
  emit: (event) => {
    mainWindow?.webContents.send("agent:event", event);
  }
});

/** 封面图专用协议：file:// 页面直接用 <img src="file://..."> 会被 Electron 拦截 */
const THUMB_SCHEME = "ggimg";
const THUMB_HOST = "local";
const THUMB_FILE = "ModProjectPreview.png";

// 必须在 app ready 之前声明
protocol.registerSchemesAsPrivileged([
  {
    scheme: THUMB_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true }
  }
]);

const isDev = !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL);
let mainWindow: electron.BrowserWindow | null = null;

/** 状态文件路径（延迟到 app ready 后确定） */
let statePath = "";

/** 内存中的状态；每次 IPC 先从磁盘加载，避免多窗口不一致 */
let cachedState: AppState | null = null;

/** 下载队列（懒创建，因为需要 mainWindow 推送进度） */
let downloadQueue: queue.DownloadQueue | null = null;

function getQueue(): queue.DownloadQueue {
  if (!downloadQueue) {
    downloadQueue = new queue.DownloadQueue((snapshot) => {
      mainWindow?.webContents.send("queue:update", snapshot);
    });
    // 导入器：把已下载条目搬进 ModLibrary，并广播导入进度
    downloadQueue.setImporter(async (ids) => {
      const env = await steam.detectSteam();
      if (!env.installed) return { imported: [], skipped: [], failed: [] };
      const wanted = new Set(ids.map(String));
      const all = await steam.listDownloaded(env.workshopDirs);
      const picked = all.filter((x) => wanted.has(x.id));
      if (picked.length === 0) return { imported: [], skipped: [], failed: [] };
      const res = await core.importMods(
        ctx(),
        picked.map((x) => x.path),
        (progress) => mainWindow?.webContents.send("import:progress", progress),
        "workshop"
      );

      const state = await getState();

      await fillWorkshopMeta(state, res.imported);

      // 队列自动导入同样记入历史，让用户事后能追溯
      const now = new Date().toISOString();
      const byId = new Map(picked.map((p) => [p.id, p]));
      for (const base of res.imported) {
        const meta = state.mods[base];
        const item = meta?.workshopId ? byId.get(meta.workshopId) : undefined;
        core.pushHistory(state, {
          kind: "workshop-download",
          title: meta?.displayName ?? base,
          workshopId: meta?.workshopId ?? item?.id,
          folderName: base,
          state: "ok",
          message: "下载完成并自动导入",
          sizeBytes: item?.sizeBytes,
          at: now
        });
      }
      for (const s of res.skipped) {
        core.pushHistory(state, {
          kind: "workshop-download",
          title: s.path.split(/[\\/]/).pop() ?? s.path,
          state: "skipped",
          message: s.reason,
          at: now
        });
      }
      for (const f of res.failed) {
        core.pushHistory(state, {
          kind: "workshop-download",
          title: f.path.split(/[\\/]/).pop() ?? f.path,
          state: "failed",
          message: f.reason,
          at: now
        });
      }
      if (res.imported.length + res.skipped.length + res.failed.length > 0) await persist();
      return res;
    });
  }
  return downloadQueue;
}

async function getState(): Promise<AppState> {
  if (!cachedState) {
    cachedState = await core.loadState(statePath);
  }
  return cachedState;
}

async function persist(): Promise<void> {
  if (cachedState) {
    await core.saveState(statePath, cachedState);
  }
}

function ctx(): core.ToggleContext {
  return { state: cachedState!, statePath };
}

/**
 * 给刚导入的工坊 mod 补齐真实名称与封面。
 *
 * 为什么需要：工坊条目的文件夹名就是工坊 ID（形如 `3850546201`），不可读；
 * 而 mod 自带的 `ModProjectPreview.png` 是游戏自定义加密格式（魔数 `1b8bg-/%`），
 * 浏览器解码不了。两者都只能问 Steam Web API。
 *
 * 失败不抛错：网络不通时只是继续显示 ID，不影响导入本身。
 */
async function fillWorkshopMeta(state: AppState, bases: string[]): Promise<void> {
  const ids = bases
    .map((base) => state.mods[base]?.workshopId)
    .filter((id): id is string => Boolean(id));
  if (ids.length === 0) return;

  const metaMap = await queue.fetchWorkshopMeta(ids);
  for (const base of bases) {
    const m = state.mods[base];
    const info = m?.workshopId ? metaMap.get(m.workshopId) : undefined;
    if (!m || !info) continue;
    if (info.title) m.workshopTitle = info.title;
    if (info.thumb) m.workshopThumb = info.thumb;
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: "鬼谷八荒 Mod 管理器",
    backgroundColor: "#14161a",
    autoHideMenuBar: true,
    // 开发态用工程内图标；打包后 exe 自带图标，无需再指定
    ...(isDev ? { icon: join(__dirname, "../../build/icon.png") } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (isDev) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL!);
  } else {
    void win.loadFile(join(__dirname, "../renderer/index.html"));
  }

  mainWindow = win;
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  // 拦截外部链接，交由系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

function registerIpc(): void {
  // ---- 配置 ----
  ipcMain.handle("config:get", async () => {
    const state = await getState();
    return state.config;
  });

  ipcMain.handle("dialog:openDirectory", async () => {
    const res = await dialog.showOpenDialog({
      title: "选择鬼谷八荒游戏根目录",
      properties: ["openDirectory"]
    });
    return res.canceled ? "" : (res.filePaths[0] ?? "");
  });

  ipcMain.handle("config:checkGameDir", async (_e, gamePath: string) => {
    const state = await getState();
    return core.checkGameDir(gamePath, state.config.libraryPath);
  });

  ipcMain.handle("config:setGamePath", async (_e, gamePath: string) => {
    const state = await getState();
    const check = await core.checkGameDir(gamePath, state.config.libraryPath);
    if (!check.ok) return check;

    state.config.gamePath = gamePath;
    // 库目录跟随游戏目录，除非用户显式指定过
    if (!state.config.libraryPath) {
      state.config.libraryPath = join(gamePath, core.LIBRARY_DIR_NAME);
    }
    await mkdir(state.config.libraryPath, { recursive: true });
    await persist();
    return { ...check, libraryPath: state.config.libraryPath };
  });

  ipcMain.handle("config:setOrderMode", async (_e, mode: OrderMode, width: number) => {
    const state = await getState();
    state.config.orderMode = mode === "prefix" ? "prefix" : "none";
    if (Number.isInteger(width) && width >= 2 && width <= 6) {
      state.config.prefixWidth = width;
    }
    await persist();
    return state.config;
  });

  // ---- 列表 ----
  ipcMain.handle("mods:scan", async () => {
    const state = await getState();
    const list = await core.scanMods(state);
    await persist(); // 扫描会纳管新 mod，写回元数据
    return list;
  });

  ipcMain.handle("mods:enable", async (_e, base: string) => core.enableMod(ctx(), base));
  ipcMain.handle("mods:disable", async (_e, base: string) => core.disableMod(ctx(), base));
  ipcMain.handle("mods:remove", async (_e, base: string, mode: "uninstall" | "delete") =>
    core.removeMod(ctx(), base, mode)
  );
  ipcMain.handle("mods:updateMeta", async (_e, base: string, patch: unknown) =>
    core.updateMeta(ctx(), base, patch as Record<string, unknown>)
  );
  ipcMain.handle("mods:applyOrder", async (_e, ordered: string[], mode: OrderMode) =>
    core.applyOrder(ctx(), ordered, mode)
  );

  // ---- 导入 ----
  ipcMain.handle("dialog:openModSource", async () => {
    const res = await dialog.showOpenDialog({
      title: "选择 mod 文件夹（可多选）",
      properties: ["openDirectory", "multiSelections"]
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle("import:inspect", async (_e, paths: string[]) => {
    const state = await getState();
    return core.inspectImport(state, paths);
  });

  ipcMain.handle("import:run", async (_e, paths: string[]) => {
    const state = await getState();
    const before = new Set(Object.keys(state.mods));
    const res = await core.importMods(ctx(), paths, (progress) => {
      // 导入可能持续十几分钟，必须推送进度，否则界面看起来像卡死
      mainWindow?.webContents.send("import:progress", progress);
    });
    // 记录导入历史
    const now = new Date().toISOString();
    for (const base of res.imported) {
      const meta = state.mods[base];
      core.pushHistory(state, {
        kind: "local-import",
        title: meta?.displayName ?? base,
        folderName: base,
        workshopId: meta?.workshopId,
        state: "ok",
        message: "从本地文件夹导入",
        at: now
      });
    }
    for (const s of res.skipped) {
      core.pushHistory(state, {
        kind: "local-import",
        title: s.path.split(/[\\/]/).pop() ?? s.path,
        state: "skipped",
        message: s.reason,
        at: now
      });
    }
    for (const f of res.failed) {
      core.pushHistory(state, {
        kind: "local-import",
        title: f.path.split(/[\\/]/).pop() ?? f.path,
        state: "failed",
        message: f.reason,
        at: now
      });
    }
    if (res.imported.length + res.skipped.length + res.failed.length > 0) await persist();
    void before;
    return res;
  });

  // ---- 档案 ----
  ipcMain.handle("profile:list", async () => {
    const state = await getState();
    return { profiles: state.profiles, active: state.activeProfile };
  });
  ipcMain.handle("profile:save", async (_e, name: string) => core.saveProfile(ctx(), name));
  ipcMain.handle("profile:apply", async (_e, name: string) => core.applyProfile(ctx(), name));
  ipcMain.handle("profile:delete", async (_e, name: string) => core.deleteProfile(ctx(), name));

  /**
   * 导出配置档案为可读文本。
   *
   * 用途：分享给朋友、贴到群里、留档。用纯文本而非 JSON ——
   * 接收方是人不是程序，可读性优先。
   */
  ipcMain.handle("profile:export", async (_e, name: string) => {
    const state = await getState();
    const list = await core.scanMods(state);
    const bases = name ? (state.profiles[name] ?? []) : list.filter((m) => m.enabled).map((m) => m.folderName);

    const byBase = new Map(list.map((m) => [m.folderName, m]));
    const lines: string[] = [];
    lines.push(`# 鬼谷八荒 Mod 配置${name ? `：${name}` : "（当前启用）"}`);
    lines.push(`导出时间：${new Date().toLocaleString("zh-CN")}`);
    lines.push(`Mod 数量：${bases.length}`);
    lines.push("");

    // 按分类分组输出，与游戏内加载顺序一致
    const groups = new Map<string, Array<{ order: number; name: string; folder: string; on: boolean }>>();
    for (const base of bases) {
      const m = byBase.get(base);
      if (!m) continue;
      const cat = extractCategory(m.displayName);
      const arr = groups.get(cat) ?? [];
      arr.push({ order: m.order, name: m.displayName, folder: m.folderName, on: m.enabled });
      groups.set(cat, arr);
    }

    for (const [cat, items] of groups) {
      items.sort((a, b) => a.order - b.order);
      lines.push(`## ${cat}（${items.length}）`);
      for (const it of items) {
        lines.push(`- ${it.name}  [${it.folder}]${it.on ? "" : "  （未启用）"}`);
      }
      lines.push("");
    }

    return {
      text: lines.join("\n"),
      count: bases.length,
      enabledCount: bases.filter((b) => byBase.get(b)?.enabled).length
    };
  });

  // ---- 备份 ----
  ipcMain.handle("backup:create", async (_e, kind: "full" | "state", label: string) =>
    core.createBackup(ctx(), kind, label)
  );
  ipcMain.handle("backup:list", async () => {
    const state = await getState();
    return core.listBackups(state);
  });
  ipcMain.handle("backup:restore", async (_e, name: string) => core.restoreBackup(ctx(), name));
  ipcMain.handle("backup:delete", async (_e, name: string) => {
    const state = await getState();
    return core.deleteBackup(state, name);
  });

  /* ---------------- 修改器（存档编辑） ---------------- */

  // 数据字典目录。打包后 electron-builder 会把 electron/data 放到 resources/data；
  // 开发态由 scripts/copy-data.cjs 拷到 out/main/data。
  const saveDataDir = saveedit.resolveDataDir(app.isPackaged, process.resourcesPath, __dirname);
  const catalog = saveedit.loadCatalog(saveDataDir);

  // 存档快照备份目录：<游戏>/ModBackups/saveedits/<时间戳>/
  const saveBackupDir = async (): Promise<string> => {
    const state = await getState();
    const base = core.backupDirOf(state.config.gamePath, state.config.libraryPath);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dir = join(base, "saveedits", stamp);
    await mkdir(dir, { recursive: true });
    return dir;
  };

  /** 统一的写入守卫：游戏运行中直接拒绝 */
  const assertGameClosed = async (): Promise<void> => {
    if (await saveedit.isGameRunning()) {
      throw new Error("游戏正在运行，请先退出游戏再修改存档，否则修改会被覆盖或导致存档损坏");
    }
  };

  ipcMain.handle("save:root", async () => saveedit.locateSaveRoot(app.getPath("home")));

  ipcMain.handle("save:slots", async () => saveedit.listSlots(saveedit.locateSaveRoot(app.getPath("home"))));

  ipcMain.handle("save:player", async (_e, slotDir: string) => saveedit.readPlayer(slotDir, catalog));

  ipcMain.handle("save:catalog", async () => catalog);

  ipcMain.handle("save:gameRunning", async () => saveedit.isGameRunning());

  ipcMain.handle("save:applyAttributes", async (_e, slotDir: string, patches: saveedit.AttributePatch[]) => {
    await assertGameClosed();
    return saveedit.applyAttributes(slotDir, patches, catalog, await saveBackupDir());
  });

  ipcMain.handle("save:applyWorld", async (_e, slotDir: string, patch: { worldDay?: number; gameLevel?: number }) => {
    await assertGameClosed();
    return saveedit.applyWorld(slotDir, patch, await saveBackupDir());
  });

  ipcMain.handle("save:applyItem", async (_e, slotDir: string, soleId: string, count: number) => {
    await assertGameClosed();
    return saveedit.applyItemCount(slotDir, soleId, count, await saveBackupDir());
  });

  ipcMain.handle("save:addItem", async (_e, slotDir: string, itemId: number, count: number) => {
    await assertGameClosed();
    return saveedit.addItem(slotDir, itemId, count, catalog, await saveBackupDir());
  });

  ipcMain.handle("save:applyCurrency", async (_e, slotDir: string, currencyId: number, value: number) => {
    await assertGameClosed();
    return saveedit.applyCurrency(slotDir, currencyId, value, await saveBackupDir());
  });

  ipcMain.handle("save:revealSlot", async (_e, slotDir: string) => {
    shell.showItemInFolder(join(slotDir, "CacheData"));
  });

  /* ---------------- 修改器：注入通道 ---------------- */

  /** 待落盘队列（内存 + state.json 持久化） */
  const getPending = async (): Promise<injectqueue.PendingEdit[]> => {
    const state = await getState();
    return (state.pendingEdits ?? []) as injectqueue.PendingEdit[];
  };
  const setPending = async (list: injectqueue.PendingEdit[]): Promise<void> => {
    const state = await getState();
    state.pendingEdits = list;
    await persist();
  };

  ipcMain.handle("inject:status", async () => inject.status());

  ipcMain.handle("inject:gameRunning", async () => inject.isGameRunning());

  ipcMain.handle("inject:modInstalled", async () => {
    const state = await getState();
    return inject.isModInstalled(state.config.gamePath);
  });

  ipcMain.handle("inject:installMod", async () => {
    const state = await getState();
    const src = app.isPackaged
      ? join(process.resourcesPath, "trainer", "GuiGuTrainer.dll")
      : join(__dirname, "..", "..", "guigu-trainer-mod", "out", "GuiGuTrainer.dll");
    return inject.installMod(state.config.gamePath, src);
  });

  ipcMain.handle("inject:uninstallMod", async () => {
    const state = await getState();
    return inject.uninstallMod(state.config.gamePath);
  });

  ipcMain.handle("inject:state", async () => inject.readState());

  /** 写属性：游戏在跑就走注入，否则走改档 */
  ipcMain.handle("inject:setAttr", async (_e, slotDir: string, name: string, value: number) => {
    if (await inject.isGameRunning()) {
      return inject.setAttr(name, value);
    }
    return applyOrQueue(slotDir, "attr", { key: name, value });
  });

  ipcMain.handle("inject:setWorld", async (_e, slotDir: string, patch: { worldDay?: number; gameLevel?: number }) => {
    if (await inject.isGameRunning()) {
      return inject.setWorld(patch);
    }
    return applyOrQueue(slotDir, "world", patch as Record<string, unknown>);
  });

  ipcMain.handle("inject:addItem", async (_e, slotDir: string, itemId: number, count: number) => {
    if (await inject.isGameRunning()) {
      return inject.addItem(itemId, count);
    }
    return applyOrQueue(slotDir, "addItem", { itemId, count });
  });

  ipcMain.handle("inject:saveNow", async () => inject.saveNow());

  ipcMain.handle("inject:listItems", async () => inject.listItems());

  /** 直接写盘（游戏必须已退出） */
  const applyOrQueue = async (
    slotDir: string,
    kind: injectqueue.PendingKind,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; message?: string; error?: string; queued?: boolean }> => {
    try {
      const state = await getState();
      const catalog = saveedit.loadCatalog(saveDataDir);
      const dir = await saveBackupDir();
      const edit: injectqueue.PendingEdit = {
        id: injectqueue.makeId(),
        kind,
        slotDir,
        payload,
        at: new Date().toISOString(),
        label: injectqueue.describe(kind, payload)
      };
      const { report, remain } = await injectqueue.applyAll([edit], catalog, dir);
      if (remain.length > 0) {
        return { ok: false, error: remain[0] ? report.failed[0]?.reason : "写入失败" };
      }
      void state;
      return { ok: true, message: edit.label };
    } catch (err) {
      return { ok: false, error: String(err instanceof Error ? err.message : err) };
    }
  };

  /* ---- 待落盘队列 ---- */

  ipcMain.handle("pending:list", async () => {
    const list = await getPending();
    return injectqueue.groupBySlot(list);
  });

  ipcMain.handle("pending:add", async (_e, slotDir: string, kind: injectqueue.PendingKind, payload: Record<string, unknown>) => {
    const list = await getPending();
    const edit: injectqueue.PendingEdit = {
      id: injectqueue.makeId(),
      kind,
      slotDir,
      payload,
      at: new Date().toISOString(),
      label: injectqueue.describe(kind, payload)
    };
    list.push(edit);
    await setPending(list);
    return edit;
  });

  ipcMain.handle("pending:remove", async (_e, id: string) => {
    const list = await getPending();
    await setPending(list.filter((x) => x.id !== id));
  });

  ipcMain.handle("pending:clear", async () => {
    await setPending([]);
  });

  /** 把队列写回存档（游戏必须已退出） */
  ipcMain.handle("pending:apply", async () => {
    if (await inject.isGameRunning()) {
      throw new Error("游戏正在运行，退出后再落盘");
    }
    const list = await getPending();
    if (list.length === 0) return { report: { applied: 0, failed: [], backups: [] }, remain: [] };
    const catalog = saveedit.loadCatalog(saveDataDir);
    const dir = await saveBackupDir();
    const res = await injectqueue.applyAll(list, catalog, dir);
    await setPending(res.remain);
    return res;
  });

  /** 轮询：游戏退出后自动落盘（由渲染进程或定时器触发） */
  let watchingExit = false;
  ipcMain.handle("pending:watchExit", async (_e, enable: boolean) => {
    watchingExit = enable;
    if (!enable) return { watching: false };
    // 后台轮询：进程消失 → 落盘一次
    void (async () => {
      while (watchingExit) {
        await new Promise((r) => setTimeout(r, 5000));
        if (!watchingExit) break;
        const running = await inject.isGameRunning();
        if (running) continue;
        const list = await getPending();
        if (list.length === 0) continue;
        try {
          const catalog = saveedit.loadCatalog(saveDataDir);
          const dir = await saveBackupDir();
          const res = await injectqueue.applyAll(list, catalog, dir);
          await setPending(res.remain);
          mainWindow?.webContents.send("pending:applied", res.report);
        } catch (err) {
          mainWindow?.webContents.send("pending:error", String(err));
        }
      }
    })();
    return { watching: true };
  });

  // ---- 创意工坊 ----
  ipcMain.handle("workshop:steam", async () => steam.detectSteam());

  ipcMain.handle("workshop:list", async (_e, page: number, sort: string, search: string) =>
    sort === "mostsubscribed"
      ? workshop.fetchMostSubscribed(page, search)
      : workshop.fetchWorkshopPage(page, sort as workshop.WorkshopSort, search)
  );

  ipcMain.handle("workshop:detail", async (_e, id: string) => workshop.fetchWorkshopDetail(id));

  ipcMain.handle("workshop:openPage", async (_e, id: string) => steam.openWorkshopPage(id));

  ipcMain.handle("workshop:downloaded", async () => {
    const env = await steam.detectSteam();
    if (!env.installed) return { env, items: [] };
    const items = await steam.listDownloaded(env.workshopDirs);
    return { env, items };
  });

  /** 把已下载的工坊条目导入 ModLibrary（复用 importMods，并标记来源） */
  ipcMain.handle("workshop:importDownloaded", async (_e, ids: string[]) => {
    const env = await steam.detectSteam();
    if (!env.installed) return { imported: [], skipped: [], failed: [] };
    const wanted = new Set(ids.map(String));
    const all = await steam.listDownloaded(env.workshopDirs);
    const picked = all.filter((x) => wanted.has(x.id));
    if (picked.length === 0) return { imported: [], skipped: [], failed: [] };
    const paths = picked.map((x) => x.path);
    const res = await core.importMods(
      ctx(),
      paths,
      (progress) => {
        mainWindow?.webContents.send("import:progress", progress);
      },
      "workshop"
    );

    // 历史记录：按条目逐个写入，带上工坊 ID 与体积
    const state = await getState();
    await fillWorkshopMeta(state, res.imported);
    const now = new Date().toISOString();
    const byId = new Map(picked.map((p) => [p.id, p]));
    for (const base of res.imported) {
      const meta = state.mods[base];
      const item = meta?.workshopId ? byId.get(meta.workshopId) : undefined;
      core.pushHistory(state, {
        kind: "workshop-import",
        title: meta?.displayName ?? base,
        workshopId: meta?.workshopId,
        folderName: base,
        state: "ok",
        message: "从 Steam 工坊缓存导入",
        sizeBytes: item?.sizeBytes,
        at: now
      });
    }
    for (const s of res.skipped) {
      core.pushHistory(state, {
        kind: "workshop-import",
        title: s.path.split(/[\\/]/).pop() ?? s.path,
        state: "skipped",
        message: s.reason,
        at: now
      });
    }
    for (const f of res.failed) {
      core.pushHistory(state, {
        kind: "workshop-import",
        title: f.path.split(/[\\/]/).pop() ?? f.path,
        state: "failed",
        message: f.reason,
        at: now
      });
    }
    if (res.imported.length + res.skipped.length + res.failed.length > 0) await persist();
    return res;
  });

  /**
   * 给已入库的工坊 mod 补齐名称与封面（一次性回填）。
   *
   * 存量数据里有一批 mod 是在这个功能之前导入的，只有工坊 ID、没有真名与封面。
   * 这里扫出所有「有 workshopId 但缺 workshopTitle / workshopThumb」的条目，
   * 批量问 Steam 后写回。分批请求，不会一次打太多。
   */
  ipcMain.handle("workshop:backfillMeta", async () => {
    const state = await getState();
    const pending = Object.values(state.mods).filter(
      (m) => m.workshopId && /^\d+$/.test(m.workshopId) && (!m.workshopTitle || !m.workshopThumb)
    );
    if (pending.length === 0) return { scanned: 0, filled: 0 };

    let filled = 0;
    // 批量太大会被 Steam 限流（实测 50 条偶发整批失败），20 条一批并在批间留出间隔
    const BATCH = 20;
    for (let i = 0; i < pending.length; i += BATCH) {
      const chunk = pending.slice(i, i + BATCH);
      const metaMap = await queue.fetchWorkshopMeta(chunk.map((m) => m.workshopId!));
      for (const m of chunk) {
        const info = metaMap.get(m.workshopId!);
        if (!info) continue;
        if (info.title && !m.workshopTitle) m.workshopTitle = info.title;
        if (info.thumb && !m.workshopThumb) m.workshopThumb = info.thumb;
        filled++;
      }
      // 每批都落盘，避免中途失败丢掉已拿到的结果
      if (filled > 0) await persist();
      if (i + BATCH < pending.length) await new Promise((r) => setTimeout(r, 500));
    }
    return { scanned: pending.length, filled };
  });

  /**
   * 工坊三方对照：订阅 / 已下载 / 已导入。
   *
   * 这三个状态互不包含，玩家最常问的正是「我订阅了但为什么游戏里没有」，
   * 把三者并排显示能直接定位卡在哪一步。
   */
  ipcMain.handle("workshop:subscriptions", async () => {
    const env = await steam.detectSteam();
    const state = await getState();

    const downloaded = env.installed ? await steam.listDownloaded(env.workshopDirs) : [];
    const dlMap = new Map(downloaded.map((d) => [d.id, d]));

    // 已导入：以 state.mods 里的 workshopId 为准
    const importedMap = new Map<string, { folderName: string; displayName: string }>();
    for (const m of Object.values(state.mods)) {
      if (m.workshopId) {
        importedMap.set(m.workshopId, { folderName: m.folderName, displayName: m.displayName });
      }
    }

    // 订阅：读 Steam userdata 下的 subscriptions.vdf
    const subFile = await workshop.findSubscriptionFile(
      env.steamPath,
      (p) => readdir(p),
      (p) => existsSync(p),
      join
    );
    let subs: Array<{ id: string; subscribedAt: number }> = [];
    if (subFile) {
      try {
        subs = workshop.parseSubscriptions(await readFile(subFile, "utf8"));
      } catch {
        subs = [];
      }
    }
    const subMap = new Map(subs.map((s) => [s.id, s.subscribedAt]));

    // 合并三个来源的全部 ID
    const ids = new Set<string>([...subMap.keys(), ...dlMap.keys(), ...importedMap.keys()]);
    const items: workshop.WorkshopLibraryItem[] = [];
    for (const id of ids) {
      const dl = dlMap.get(id);
      const im = importedMap.get(id);
      items.push({
        id,
        subscribedAt: subMap.get(id) ?? 0,
        subscribed: subMap.has(id),
        downloaded: Boolean(dl),
        imported: Boolean(im),
        folderName: im?.folderName,
        displayName: im?.displayName,
        sizeBytes: dl?.sizeBytes ?? 0
      });
    }

    // 排序：已导入 > 已下载 > 仅订阅，同级按 ID 降序（新条目 ID 更大）
    const rank = (i: workshop.WorkshopLibraryItem): number =>
      i.imported ? 0 : i.downloaded ? 1 : 2;
    items.sort((a, b) => rank(a) - rank(b) || b.id.localeCompare(a.id));

    return {
      installed: env.installed,
      userDataFound: Boolean(subFile),
      items,
      counts: {
        subscribed: items.filter((i) => i.subscribed).length,
        downloaded: items.filter((i) => i.downloaded).length,
        imported: items.filter((i) => i.imported).length,
        pending: items.filter((i) => i.subscribed && !i.downloaded).length,
        unimported: items.filter((i) => i.downloaded && !i.imported).length
      }
    } satisfies workshop.WorkshopLibrary;
  });

  // ---- 下载队列 ----
  ipcMain.handle("queue:state", () => getQueue().snapshot());

  ipcMain.handle(
    "queue:enqueue",
    async (_e, entries: Array<{ id: string; title: string; expectBytes?: number }>) => {
      // 已下载的条目直接跳过，避免无意义地唤起 Steam
      const env = await steam.detectSteam();
      const local = env.installed ? await steam.listDownloaded(env.workshopDirs) : [];
      const localIds = new Set(local.map((d) => d.id));
      const filtered = entries.filter((e) => !localIds.has(e.id));
      const added = getQueue().enqueue(filtered);
      return { added, skipped: entries.length - filtered.length };
    }
  );

  ipcMain.handle("queue:remove", (_e, id: string) => {
    getQueue().remove(id);
    return getQueue().snapshot();
  });

  ipcMain.handle("queue:clearFinished", () => {
    getQueue().clearFinished();
    return getQueue().snapshot();
  });

  ipcMain.handle("queue:stop", () => {
    getQueue().stop();
    return getQueue().snapshot();
  });

  // ---- 更新检查 ----
  ipcMain.handle("update:check", async () => {
    const state = await getState();
    const list = Object.values(state.mods).map((m) => ({
      folderName: m.folderName,
      displayName: m.displayName,
      workshopId: m.workshopId,
      addedAt: m.addedAt
    }));
    return queue.checkUpdates(list);
  });

  /** 更新：先删掉本地旧副本，再走下载队列（重新下载后自动导入） */
  ipcMain.handle("update:apply", async (_e, ids: string[]) => {
    const state = await getState();
    const wanted = new Set(ids.map(String));
    const targets = Object.values(state.mods).filter(
      (m) => m.workshopId && wanted.has(m.workshopId)
    );
    const titles = new Map(targets.map((m) => [m.workshopId!, m.displayName]));

    // 彻底删除本地旧副本（含状态记录），随后由队列重新下载并导入，
    // 这样 addedAt 会刷新为「本次拿到新版的时间」，后续更新检查才准确。
    for (const m of targets) {
      await core.removeMod(ctx(), m.folderName, "delete");
      core.pushHistory(state, {
        kind: "update",
        title: m.displayName,
        workshopId: m.workshopId,
        folderName: m.folderName,
        state: "ok",
        message: "已加入更新队列，等待重新下载"
      });
    }
    await persist();

    const added = getQueue().enqueue(
      [...wanted].map((id) => ({ id, title: titles.get(id) ?? id }))
    );
    return { queued: added };
  });

  // ---- 历史记录 ----
  ipcMain.handle("history:list", async (_e, kind?: HistoryRecord["kind"]) => {
    const state = await getState();
    return core.readHistory(state, kind);
  });

  ipcMain.handle("history:clear", async (_e, kind?: HistoryRecord["kind"]) => {
    const state = await getState();
    const removed = core.clearHistory(state, kind);
    await persist();
    return { removed, list: core.readHistory(state, kind) };
  });

  // ---- 冲突检测 ----
  ipcMain.handle("conflict:detect", async () => {
    const state = await getState();
    const list = await core.scanMods(state);
    return inspect.detectConflicts(list);
  });

  // ---- 启动游戏 ----
  /** 启动前自检：汇总冲突、依赖、数量、体积四类风险 */
  ipcMain.handle("game:preflight", async () => {
    const state = await getState();
    const list = await core.scanMods(state);
    const exePath = await launch.findGameExe(state.config.gamePath);
    // 冲突检测较重，只有存在启用 mod 时才跑
    let conflict: ConflictReport | null = null;
    if (list.some((m) => m.enabled)) {
      try {
        conflict = await inspect.detectConflicts(list);
      } catch {
        conflict = null;
      }
    }
    return launch.preflight(list, conflict, exePath);
  });

  ipcMain.handle("game:launch", async () => {
    const state = await getState();
    const exePath = await launch.findGameExe(state.config.gamePath);
    return launch.launchGame(exePath);
  });

  // ---- 日志诊断 ----
  ipcMain.handle("log:diagnose", async () => {
    return logdiag.diagnoseLog(app.getPath("home"));
  });

  ipcMain.handle("log:reveal", async () => {
    const p = logdiag.locateLog(app.getPath("home"));
    if (!p) return { ok: false, message: "未找到游戏日志，请先启动一次游戏。" };
    shell.showItemInFolder(p);
    return { ok: true, message: "已在资源管理器中定位日志文件。" };
  });

  // ---- 存档快照 ----
  ipcMain.handle("save:dir", async () => {
    const state = await getState();
    return {
      saveDir: savesnap.locateSaveDir(app.getPath("home")),
      snapshotRoot: savesnap.snapshotRoot(core.backupDirOf(state.config.gamePath, state.config.libraryPath))
    };
  });

  ipcMain.handle("save:create", async (_e, label: string) => {
    const state = await getState();
    const saveDir = savesnap.locateSaveDir(app.getPath("home"));
    const backupDir = core.backupDirOf(state.config.gamePath, state.config.libraryPath);
    const res = await savesnap.createSnapshot(backupDir, saveDir, label);
    if (res.ok) {
      core.pushHistory(state, {
        kind: "local-import",
        title: label?.trim() || "存档快照",
        state: "ok",
        message: res.message
      });
      await persist();
    }
    return res;
  });

  ipcMain.handle("save:list", async () => {
    const state = await getState();
    const backupDir = core.backupDirOf(state.config.gamePath, state.config.libraryPath);
    return savesnap.listSnapshots(backupDir);
  });

  ipcMain.handle("save:restore", async (_e, name: string) => {
    const state = await getState();
    const saveDir = savesnap.locateSaveDir(app.getPath("home"));
    const backupDir = core.backupDirOf(state.config.gamePath, state.config.libraryPath);
    return savesnap.restoreSnapshot(backupDir, saveDir, name);
  });

  ipcMain.handle("save:delete", async (_e, name: string) => {
    const state = await getState();
    const backupDir = core.backupDirOf(state.config.gamePath, state.config.libraryPath);
    return savesnap.deleteSnapshot(backupDir, name);
  });

  // ---- 依赖检查 ----
  ipcMain.handle("deps:check", async () => {
    const state = await getState();
    const list = await core.scanMods(state);
    return health.checkDependencies(list);
  });

  // ---- 健康检查 ----
  ipcMain.handle("health:check", async () => {
    const state = await getState();
    const list = await core.scanMods(state);
    return health.checkHealth(list);
  });

  // ---- 反向文件搜索 ----
  ipcMain.handle("files:search", async (_e, query: string, onlyEnabled: boolean) => {
    const state = await getState();
    const list = await core.scanMods(state);
    return health.searchFiles(list, query, onlyEnabled);
  });

  // ---- Mod 内容浏览 ----
  // 直接用目录名定位，避免为了拿一个路径而全量 scanMods（39GB 统计约 4s）
  ipcMain.handle("mod:tree", async (_e, base: string) => {
    const state = await getState();
    const target = await core.resolveModPath(state, base);
    if (!target) throw new Error(`未找到 mod：${base}`);
    return inspect.readTree(target);
  });

  // ---- 翻译 ----
  ipcMain.handle("translate:getSettings", async () => {
    const state = await getState();
    return state.settings?.translate ?? core.createDefaultSettings().translate;
  });

  ipcMain.handle("translate:setSettings", async (_e, patch: Partial<TranslateSettings>) => {
    const state = await getState();
    const current = state.settings ?? core.createDefaultSettings();
    state.settings = {
      ...current,
      translate: { ...current.translate, ...patch }
    } satisfies AppSettings;
    await persist();
    return state.settings.translate;
  });

  /** 翻译预览：只返回结果，不写回名称 */
  ipcMain.handle("translate:preview", async (_e, bases: string[] | null, force: boolean) => {
    const state = await getState();
    const list = await core.scanMods(state);
    const wanted = bases && bases.length ? new Set(bases) : null;
    const targets = list.filter(
      (m) => (!wanted || wanted.has(m.folderName)) && translate.translatable(m.displayName)
    );
    const cfg = state.settings?.translate ?? core.createDefaultSettings().translate;
    return translate.translateMods(targets, cfg, { force });
  });

  /** 翻译并写回 displayName（保留原分类前缀） */
  ipcMain.handle("translate:apply", async (_e, bases: string[] | null, force: boolean) => {
    const state = await getState();
    const list = await core.scanMods(state);
    const wanted = bases && bases.length ? new Set(bases) : null;
    const targets = list.filter(
      (m) => (!wanted || wanted.has(m.folderName)) && translate.translatable(m.displayName)
    );
    const cfg = state.settings?.translate ?? core.createDefaultSettings().translate;
    const results = await translate.translateMods(targets, cfg, { force });

    let changed = 0;
    for (const r of results) {
      if (r.source === "none" || !r.translated || r.translated === r.original) continue;
      const meta = state.mods[r.base];
      if (!meta) continue;
      meta.displayName = translate.withCategory(meta.displayName, r.translated);
      changed += 1;
    }
    if (changed > 0) {
      core.pushHistory(state, {
        kind: "local-import",
        title: `翻译了 ${changed} 个 mod 名称`,
        state: "ok",
        message: `来源：${
          results.some((r) => r.source === "ai") ? "AI + 内置词典" : "内置词典"
        }`
      });
    }
    await persist();
    return { changed, results };
  });

  // ---- 杂项 ----
  ipcMain.handle("shell:openPath", async (_e, target: string) => shell.openPath(target));
  ipcMain.handle("shell:fileUrl", async (_e, target: string) => {
    // 只允许本地绝对路径
    if (!/^[a-zA-Z]:[\\/]/.test(target) && !target.startsWith("\\\\")) return "";
    // 固定 host（local），避免 standard scheme 把盘符 D: 解析成 host；
    // 路径逐段编码，避免中文/空格/# 等字符破坏 URL。
    const segments = target.replace(/\\/g, "/").split("/").map(encodeURIComponent);
    return `${THUMB_SCHEME}://${THUMB_HOST}/${segments.join("/")}`;
  });
  ipcMain.handle("app:openDevTools", () => mainWindow?.webContents.openDevTools());

  // ---- AI 智能体 ----
  ipcMain.handle("agent:status", async () => agent.status());
  ipcMain.handle("agent:tools", async () => agenttools.listTools());
  ipcMain.handle("agent:getSettings", async () => agent.getSettings());
  ipcMain.handle("agent:setSettings", async (_e, patch: Partial<AgentSettings>) =>
    agent.saveSettings(patch)
  );
  ipcMain.handle("agent:test", async () => agent.testConnection());
  ipcMain.handle("agent:approvals", async () => agent.listApprovals());
  ipcMain.handle("agent:reset", async () => {
    agent.reset();
    return { ok: true };
  });

  /** 发一句话给智能体；危险操作不会执行，而是登记成待确认项 */
  ipcMain.handle("agent:send", async (_e, prompt: string, history: AgentMessage[]) => {
    const text = String(prompt ?? "").trim();
    if (!text) return { ok: false, message: "消息不能为空" };
    const list = Array.isArray(history) ? history : [];
    const res = await agent.run({ prompt: text, history: list });
    return { ok: res.ok, message: res.message, pending: res.pending ?? null };
  });

  ipcMain.handle("agent:approve", async (_e, id: string) => agent.approve(String(id ?? "")));
  ipcMain.handle("agent:reject", async (_e, id: string) => agent.reject(String(id ?? "")));
}

/* ------------------------------------------------------------------ */
/* 启动                                                                 */
/* ------------------------------------------------------------------ */

void app.whenReady().then(async () => {
  // 封面图协议处理器：只放行 ModProjectPreview.png，且必须位于库目录或游戏目录内
  protocol.handle(THUMB_SCHEME, async (request) => {
    try {
      const u = new URL(request.url);
      // ggimg://local/D:/x/y  →  pathname = /D:/x/y
      if (u.hostname !== THUMB_HOST) {
        return new Response("forbidden", { status: 403 });
      }
      let raw = decodeURIComponent(u.pathname);
      if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1);
      if (!isAbsolute(raw) || basename(raw) !== THUMB_FILE) {
        return new Response("forbidden", { status: 403 });
      }
      const data = await readFile(raw);
      // 鬼谷八荒的 ModProjectPreview.png 实际是游戏自定义加密格式（魔数 1b8bg-/%），
      // 浏览器无法解码。校验 PNG 签名，非真 PNG 一律 404，让前端回退到占位图。
      const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (data.length < 8 || !PNG_SIG.every((v, i) => data[i] === v)) {
        return new Response("not a png", { status: 404 });
      }
      return new Response(data, {
        status: 200,
        headers: { "content-type": "image/png", "cache-control": "no-cache" }
      });
    } catch {
      return new Response("not found", { status: 404 });
    }
  });

  statePath = join(app.getPath("userData"), "state.json");
  cachedState = await core.loadState(statePath);
  // Windows 任务栏/开始菜单需要 AppUserModelId 才能正确显示自定义图标
  if (process.platform === "win32") app.setAppUserModelId("com.zyh18.guigu.modmanager");
  registerIpc();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
