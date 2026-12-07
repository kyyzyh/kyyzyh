/**
 * 创意工坊下载队列。
 *
 * 关键事实（已实测确认）：
 * - 鬼谷八荒（AppID 1468810）的工坊条目**没有独立 depot**，
 *   SteamCMD 匿名下载会直接报 `No workshop depot defined` 失败；
 *   因此真正的下载必须由**已登录的 Steam 客户端**完成。
 * - 所以本模块的定位是「编排器」：
 *   1) 排队；2) 逐个唤起 Steam 下载页并订阅；3) 轮询 workshop/content 目录；
 *   4) 文件落地且稳定后自动导入 ModLibrary。
 *
 * 这样用户点一次「全部下载」就能去干别的，回来时 mod 已经进库。
 */

import * as steam from "./steam";

/** 队列条目状态 */
export type QueueState =
  | "waiting" // 排队中
  | "requesting" // 正在唤起 Steam
  | "downloading" // Steam 正在下载（目录已出现但还不稳定）
  | "ready" // 已下载完成，等待导入
  | "importing" // 正在导入
  | "done" // 完成
  | "failed" // 失败
  | "skipped"; // 跳过（已存在）

export interface QueueItem {
  id: string;
  title: string;
  state: QueueState;
  /** 0-100；未知时为 -1（Steam 不提供进度百分比） */
  percent: number;
  /** 已下载字节（探测到目录大小时） */
  bytes: number;
  /** 期望字节（来自 Web API 的 file_size） */
  expectBytes: number;
  message: string;
  /** 入队时间 */
  addedAt: number;
  /** 完成时间 */
  finishedAt?: number;
}

export interface QueueSnapshot {
  running: boolean;
  items: QueueItem[];
}

/** 轮询间隔（毫秒） */
const POLL_INTERVAL = 2000;
/** 目录连续多少次大小不变视为下载完成 */
const STABLE_TICKS = 2;
/** 单个条目最长等待时间 */
const ITEM_TIMEOUT = 15 * 60 * 1000;
/** 唤起下一个条目的间隔，避免 Steam 同时弹太多窗口 */
const REQUEST_GAP = 2500;

type Emit = (snapshot: QueueSnapshot) => void;

export class DownloadQueue {
  private items: QueueItem[] = [];
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private lastSize = new Map<string, number>();
  private stableCount = new Map<string, number>();
  private startedAt = new Map<string, number>();
  private emit: Emit;
  /** 导入回调，由 main 注入以避免循环依赖 */
  private importer: ((ids: string[]) => Promise<{ imported: string[]; skipped: unknown[]; failed: unknown[] }>) | null = null;

  constructor(emit: Emit) {
    this.emit = emit;
  }

  setImporter(fn: (ids: string[]) => Promise<{ imported: string[]; skipped: unknown[]; failed: unknown[] }>): void {
    this.importer = fn;
  }

  snapshot(): QueueSnapshot {
    return { running: this.running, items: this.items.map((i) => ({ ...i })) };
  }

  private push(): void {
    this.emit(this.snapshot());
  }

  /** 入队；已存在的条目会重置为等待态 */
  enqueue(entries: Array<{ id: string; title: string; expectBytes?: number }>): number {
    let added = 0;
    for (const e of entries) {
      const exist = this.items.find((i) => i.id === e.id);
      if (exist) {
        if (exist.state === "failed" || exist.state === "skipped") {
          exist.state = "waiting";
          exist.message = "";
          exist.percent = -1;
          exist.bytes = 0;
          exist.finishedAt = undefined;
          added++;
        }
        continue;
      }
      this.items.push({
        id: e.id,
        title: e.title,
        state: "waiting",
        percent: -1,
        bytes: 0,
        expectBytes: e.expectBytes ?? 0,
        message: "",
        addedAt: Date.now()
      });
      added++;
    }
    this.push();
    void this.pump();
    return added;
  }

  /** 移除一个条目 */
  remove(id: string): void {
    this.items = this.items.filter((i) => i.id !== id);
    this.lastSize.delete(id);
    this.stableCount.delete(id);
    this.startedAt.delete(id);
    this.push();
  }

  /** 清空已完成 / 失败 / 跳过的条目 */
  clearFinished(): void {
    this.items = this.items.filter(
      (i) => i.state !== "done" && i.state !== "failed" && i.state !== "skipped"
    );
    this.push();
  }

  /** 停止队列（不会中断 Steam 已开始的下载） */
  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const i of this.items) {
      if (i.state === "requesting" || i.state === "downloading" || i.state === "waiting") {
        i.state = "waiting";
        i.message = "已暂停";
      }
    }
    this.push();
  }

  /** 启动队列处理 */
  async pump(): Promise<void> {
    if (this.running) return;
    const pending = this.items.some((i) => i.state === "waiting");
    if (!pending) return;

    this.running = true;
    this.push();

    // 先处理等待中的：逐个唤起 Steam
    void this.requestLoop();

    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.tick();
      }, POLL_INTERVAL);
    }
  }

  /** 逐个把 waiting 变成 requesting，并唤起 Steam */
  private async requestLoop(): Promise<void> {
    for (;;) {
      if (!this.running) return;
      const next = this.items.find((i) => i.state === "waiting");
      if (!next) {
        // 没有等待项了：如果也没有进行中的，就停下
        const active = this.items.some(
          (i) => i.state === "requesting" || i.state === "downloading" || i.state === "importing"
        );
        if (!active) this.finishAll();
        return;
      }

      next.state = "requesting";
      next.message = "正在唤起 Steam…";
      this.push();

      const res = await steam.openWorkshopPage(next.id);
      if (!res.ok) {
        next.state = "failed";
        next.message = res.message;
        next.finishedAt = Date.now();
        this.push();
        continue;
      }

      next.state = "downloading";
      next.message = "等待 Steam 下载（请在 Steam 中确认订阅）";
      this.startedAt.set(next.id, Date.now());
      this.push();

      // 给 Steam 一点时间，避免连续弹窗
      await new Promise((r) => setTimeout(r, REQUEST_GAP));
    }
  }

  /** 轮询：检查下载进度、触发导入 */
  private async tick(): Promise<void> {
    const env = await steam.detectSteam();
    const active = this.items.filter((i) => i.state === "downloading");
    if (active.length === 0) {
      if (!this.items.some((i) => i.state === "waiting" || i.state === "importing")) this.finishAll();
      return;
    }

    const downloaded = env.installed ? await steam.listDownloaded(env.workshopDirs) : [];
    const byId = new Map(downloaded.map((d) => [d.id, d]));

    for (const item of active) {
      const hit = byId.get(item.id);

      // 超时保护
      const started = this.startedAt.get(item.id) ?? Date.now();
      if (Date.now() - started > ITEM_TIMEOUT) {
        item.state = "failed";
        item.message = "等待超时，请检查 Steam 是否已登录并完成订阅";
        item.finishedAt = Date.now();
        this.push();
        continue;
      }

      if (!hit || hit.fileCount === 0) {
        item.message = "等待 Steam 开始下载…";
        continue;
      }

      item.bytes = hit.sizeBytes;
      if (item.expectBytes > 0) {
        item.percent = Math.min(99, Math.round((hit.sizeBytes / item.expectBytes) * 100));
      }

      // 大小连续若干次不变 → 认为下载完成
      const prev = this.lastSize.get(item.id) ?? -1;
      if (prev === hit.sizeBytes) {
        const c = (this.stableCount.get(item.id) ?? 0) + 1;
        this.stableCount.set(item.id, c);
        if (c >= STABLE_TICKS) {
          item.state = "ready";
          item.percent = 100;
          item.message = "下载完成，正在导入…";
          this.push();
          await this.doImport(item);
          continue;
        }
      } else {
        this.lastSize.set(item.id, hit.sizeBytes);
        this.stableCount.set(item.id, 0);
      }

      item.message = `下载中 ${formatBytes(hit.sizeBytes)}${
        item.expectBytes > 0 ? ` / ${formatBytes(item.expectBytes)}` : ""
      }`;
      this.push();
    }
  }

  /** 导入单个条目 */
  private async doImport(item: QueueItem): Promise<void> {
    item.state = "importing";
    this.push();
    try {
      if (!this.importer) throw new Error("导入器未就绪");
      const res = await this.importer([item.id]);
      if (res.imported.length > 0) {
        item.state = "done";
        item.message = "已导入 mod 库";
      } else if (res.skipped.length > 0) {
        item.state = "skipped";
        item.message = "已存在于 mod 库，跳过";
      } else {
        item.state = "failed";
        item.message = "导入失败";
      }
    } catch (err) {
      item.state = "failed";
      item.message = `导入失败：${(err as Error).message}`;
    }
    item.finishedAt = Date.now();
    this.push();
  }

  /** 收尾：停掉定时器 */
  private finishAll(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.push();
  }
}

/* ------------------------------------------------------------------ */
/* 更新检查                                                             */
/* ------------------------------------------------------------------ */

export interface UpdateInfo {
  id: string;
  /** 本地 mod 的 folderName */
  folderName: string;
  displayName: string;
  /** 工坊端最后更新时间（ms） */
  remoteUpdatedAt: number;
  /** 本地记录的导入时间（ms） */
  localAddedAt: number;
  /** 工坊端当前内容哈希 */
  hcontent: string;
  /** 工坊端文件大小 */
  remoteSize: number;
  /** 是否有更新 */
  hasUpdate: boolean;
  /** 是否已被作者删除或隐藏 */
  gone: boolean;
}

interface RawDetails {
  publishedfileid: string;
  result: number;
  title?: string;
  time_updated?: number;
  time_created?: number;
  hcontent_file?: string;
  file_size?: string;
  preview_url?: string;
}

/** 工坊条目的展示信息（名称 + 封面） */
export interface WorkshopMeta {
  title: string;
  thumb: string;
}

/**
 * 取工坊条目的真实名称与封面。
 *
 * mod 自带的 `ModProjectPreview.png` 是游戏自定义加密格式（魔数 `1b8bg-/%`），
 * 浏览器解码不了；名称则因为文件夹名就是工坊 ID 而不可读。两者都只能问 Steam。
 *
 * @returns 只包含查到的条目；网络失败时返回空 Map，不抛错
 */
export async function fetchWorkshopMeta(ids: string[]): Promise<Map<string, WorkshopMeta>> {
  const out = new Map<string, WorkshopMeta>();
  const wanted = ids.filter((id) => /^\d+$/.test(id));
  if (wanted.length === 0) return out;

  const details = await fetchFileDetails(wanted);
  for (const [id, d] of details) {
    if (d.result !== 1) continue;
    const title = (d.title ?? "").trim();
    const thumb = (d.preview_url ?? "").trim();
    if (title || thumb) out.set(id, { title, thumb });
  }
  return out;
}

/** 单批请求失败后的重试次数（Steam 偶发限流 / 网络抖动） */
const DETAIL_RETRIES = 3;
/** 重试的基础退避（毫秒），按次数线性放大 */
const DETAIL_RETRY_DELAY = 800;

/** 批量查询工坊条目详情（Steam Web API 单次最多 100 条，这里自动分批） */
export async function fetchFileDetails(ids: string[]): Promise<Map<string, RawDetails>> {
  const out = new Map<string, RawDetails>();
  const BATCH = 100;
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const body =
      `itemcount=${chunk.length}&` +
      chunk.map((id, idx) => `publishedfileids[${idx}]=${encodeURIComponent(id)}`).join("&");

    // 单批失败不影响其它批次，但要先重试：实测 50 条的大批量请求偶尔会被限流，
    // 一次失败就让整批 mod 拿不到名称与封面。
    for (let attempt = 0; attempt < DETAIL_RETRIES; attempt++) {
      try {
        const res = await fetch(
          "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/",
          {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body,
            signal: AbortSignal.timeout(30000)
          }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { response?: { publishedfiledetails?: RawDetails[] } };
        for (const d of json.response?.publishedfiledetails ?? []) {
          out.set(String(d.publishedfileid), d);
        }
        break;
      } catch {
        if (attempt === DETAIL_RETRIES - 1) break;
        await new Promise((r) => setTimeout(r, DETAIL_RETRY_DELAY * (attempt + 1)));
      }
    }
  }
  return out;
}

/**
 * 检查更新：对比工坊端 time_updated 与本地导入时间。
 *
 * 判定规则：
 * - result !== 1 → 条目已下架/删除
 * - time_updated > 本地 addedAt（留 60s 容差）→ 有新版本
 *
 * 注意：这里用「导入时间」而不是文件 mtime，因为 Steam 更新缓存目录
 * 不会同步我们库里的副本，导入时间才是我们真正拿到的那一版的时间点。
 */
export async function checkUpdates(
  mods: Array<{ folderName: string; displayName: string; workshopId?: string; addedAt: string }>
): Promise<UpdateInfo[]> {
  const targets = mods.filter((m) => m.workshopId && /^\d+$/.test(m.workshopId));
  if (targets.length === 0) return [];

  const details = await fetchFileDetails(targets.map((m) => m.workshopId!));

  const out: UpdateInfo[] = [];
  for (const m of targets) {
    const d = details.get(m.workshopId!);
    const localAddedAt = Date.parse(m.addedAt) || 0;
    if (!d || d.result !== 1) {
      out.push({
        id: m.workshopId!,
        folderName: m.folderName,
        displayName: m.displayName,
        remoteUpdatedAt: 0,
        localAddedAt,
        hcontent: "",
        remoteSize: 0,
        hasUpdate: false,
        gone: true
      });
      continue;
    }
    const remoteUpdatedAt = (d.time_updated ?? 0) * 1000;
    out.push({
      id: m.workshopId!,
      folderName: m.folderName,
      displayName: m.displayName,
      remoteUpdatedAt,
      localAddedAt,
      hcontent: d.hcontent_file ?? "",
      remoteSize: Number(d.file_size ?? 0),
      // 60 秒容差：避免发布后立刻导入时的边界误判
      hasUpdate: remoteUpdatedAt > localAddedAt + 60_000,
      gone: false
    });
  }
  return out;
}

function formatBytes(n: number): string {
  if (n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : v >= 100 ? 0 : 1)} ${units[i]}`;
}
