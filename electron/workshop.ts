/**
 * Steam 创意工坊对接（鬼谷八荒 Tale of Immortal，AppID 1468810）
 *
 * 数据来源：工坊浏览页内嵌的 SSR JSON（无需 API key）
 *   https://steamcommunity.com/workshop/browse/?appid=1468810&p=N
 * 该页面内嵌 `{"eresult":1,"current_page":N,"total_pages":..,"total_count":..,"results":[..]}`
 * 每个 result 已含标题、缩略图、大小、订阅数、收藏数、标签、简介，比解析 HTML 可靠得多。
 *
 * 注意：本机 steamcommunity.com 的 IPv4 被阻断，IPv6 通路正常。
 * Node 的 fetch 默认走 happy-eyeballs，实测可直连，无需代理。
 */

/** 鬼谷八荒 AppID */
export const GAME_APP_ID = "1468810";

/** 工坊浏览页基址 */
const BROWSE_URL = "https://steamcommunity.com/workshop/browse/";

/** 请求 UA（工坊页面会按 UA 返回不同结构，必须伪装成浏览器） */
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 单页条数（Steam 固定 30，无法改） */
export const PAGE_SIZE = 30;

/** 排序方式。
 * 注意：Steam 工坊浏览页当前只支持 trend / mostrecent / toprated 三种服务端排序，
 * 「订阅最多」没有对应的服务端参数（totaluniquesubs 已被新版页面忽略）。
 * 因此 mostsubscribed 由客户端聚合热门多页后按订阅数排序实现，见 fetchMostSubscribed。
 */
export type WorkshopSort = "trend" | "mostrecent" | "toprated" | "mostsubscribed";

/** 排序参数映射到 Steam 的 browsesort / actualsort */
const SORT_PARAMS: Record<Exclude<WorkshopSort, "mostsubscribed">, { browsesort: string; actualsort: string }> = {
  trend: { browsesort: "trend", actualsort: "trend" },
  mostrecent: { browsesort: "mostrecent", actualsort: "mostrecent" },
  toprated: { browsesort: "toprated", actualsort: "toprated" }
};

/** 列表项 */
export interface WorkshopItem {
  id: string;
  title: string;
  /** 已清洗的纯文本简介（截断） */
  summary: string;
  /** 缩略图 URL */
  thumb: string;
  /** 文件大小（字节，可能为 0 表示未知） */
  sizeBytes: number;
  /** 当前订阅数 */
  subscriptions: number;
  /** 收藏数 */
  favorited: number;
  /** 浏览量 */
  views: number;
  /** 标签（已转中文） */
  tags: string[];
  /** 创建时间（Unix 秒） */
  createdAt: number;
  /** 更新时间（Unix 秒） */
  updatedAt: number;
  /** 工坊页面地址 */
  url: string;
}

/** 列表结果 */
export interface WorkshopList {
  items: WorkshopItem[];
  page: number;
  totalPages: number;
  totalCount: number;
}

/** 标签英文 → 中文（鬼谷八荒工坊常用标签） */
const TAG_ZH: Record<string, string> = {
  Drama: "剧情",
  NPC: "角色",
  Beautify: "美化",
  Function: "功能",
  Item: "物品",
  Luck: "奇遇",
  Framework: "前置框架",
  Framework_: "前置框架",
  Translation: "翻译",
  OpenSource: "开源",
  Gameplay: "玩法",
  Balance: "平衡",
  Bugfix: "修复",
  Audio: "音频",
  UI: "界面",
  Map: "地图",
  Quest: "任务",
  Challenge: "挑战",
  Cheat: "修改",
  Adult: "成人",
  Language: "语言",
  Utilities: "工具",
  Miscellaneous: "其他",
  Mod: "模组",
  Difficulty: "难度",
  Economy: "经济",
  Combat: "战斗",
  Character: "角色",
  Skin: "皮肤",
  Weapon: "武器",
  Armor: "护甲",
  Magic: "法术"
};

/** 标签中文化 */
export function translateTag(tag: string): string {
  return TAG_ZH[tag] ?? TAG_ZH[tag.replace(/_+$/, "")] ?? tag;
}

/** 清洗 Steam BBCode / HTML 标签，得到纯文本简介 */
export function cleanText(raw: string): string {
  if (!raw) return "";
  let s = raw;
  // 去 HTML 标签
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");
  // 去 BBCode 标签（[b] [color=red] [size=22] [url=..] 等）
  s = s.replace(/\[[^\]]{1,80}\]/g, "");
  // HTML 实体
  s = s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ");
  // 折叠空白
  s = s.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

/** 原始 result 记录（只声明用到的字段） */
export interface RawResult {
  publishedfileid?: string;
  title?: string;
  short_description?: string;
  preview_url?: string;
  file_size?: string | number;
  subscriptions?: number;
  favorited?: number;
  views?: number;
  time_created?: number;
  time_updated?: number;
  tags?: Array<{ tag?: string; display_name?: string }>;
}

/** 对页面里的 JSON 做「一层」反转义。
 *
 * 页面把 JSON 再转义了一层：`\"` 表示引号，`\\` 表示反斜杠。
 * 必须逐字符处理 —— 直接用 replace(/\\"/g,'"') 会破坏 JSON 自身的合法转义
 * （例如字符串里的 `\\"` 会变成 `\"`，导致 JSON.parse 失败）。
 */
export function unescapeJsonLayer(s: string): string {
  const BS = String.fromCharCode(92);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === BS && i + 1 < s.length) {
      const n = s[i + 1];
      if (n === BS) {
        out += BS;
        i++;
        continue;
      }
      if (n === '"') {
        out += '"';
        i++;
        continue;
      }
      out += c;
      continue;
    }
    out += c;
  }
  return out;
}

/** 从页面 HTML 中提取工坊列表数据。
 *
 * 页面里的 SSR JSON 被转义了一层（`\"` 代表 `"`），且同一页面可能存在多个
 * `eresult` 字段（其他接口的响应）。因此不整体解析对象，而是：
 *   1. 精确锚定 `"results":[` 数组，做括号配对取出数组体；
 *   2. 统计字段（current_page / total_pages / total_count）用正则就近取。
 * 这样对页面结构变化更鲁棒。
 */
export function extractBrowseJson(html: string): {
  current_page?: number;
  total_pages?: number;
  total_count?: number;
  results?: RawResult[];
} | null {
  const BS = String.fromCharCode(92);
  // 逐字符反转义一层（不能整体 replace，会破坏 JSON 自身的合法转义）
  const s = unescapeJsonLayer(html);

  const anchor = s.indexOf('"results":[');
  if (anchor < 0) return null;

  const arrStart = s.indexOf("[", anchor);
  if (arrStart < 0) return null;

  // 方括号配对（跳过字符串内的括号）
  let depth = 0;
  let inStr = false;
  let esc = false;
  let arrEnd = -1;
  for (let k = arrStart; k < s.length; k++) {
    const c = s[k];
    if (esc) {
      esc = false;
      continue;
    }
    if (c === BS) {
      esc = true;
      continue;
    }
    if (c === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) {
        arrEnd = k + 1;
        break;
      }
    }
  }
  if (arrEnd < 0) return null;

  let results: RawResult[];
  try {
    results = JSON.parse(s.slice(arrStart, arrEnd));
  } catch {
    return null;
  }
  if (!Array.isArray(results)) return null;

  // 统计字段：在锚点前后 600 字符内查找
  const around = s.slice(Math.max(0, anchor - 600), anchor + 200);
  const num = (key: string): number => {
    const m = new RegExp(`"${key}":(\\d+)`).exec(around);
    return m ? Number(m[1]) : 0;
  };

  return {
    current_page: num("current_page"),
    total_pages: num("total_pages"),
    total_count: num("total_count"),
    results
  };
}

/** 把原始记录规整成列表项 */
export function normalizeItem(raw: RawResult): WorkshopItem | null {
  const id = String(raw.publishedfileid ?? "");
  if (!/^\d+$/.test(id)) return null;
  const size = Number(raw.file_size ?? 0);
  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .map((t) => translateTag(String(t.tag ?? t.display_name ?? "")))
        .filter(Boolean)
    : [];
  // 去重保序
  const uniqTags = [...new Set(tags)];
  const summary = cleanText(String(raw.short_description ?? ""));
  return {
    id,
    title: cleanText(String(raw.title ?? "")) || `工坊条目 ${id}`,
    summary: summary.length > 240 ? summary.slice(0, 240) + "…" : summary,
    thumb: String(raw.preview_url ?? ""),
    sizeBytes: Number.isFinite(size) && size > 0 ? size : 0,
    subscriptions: Number(raw.subscriptions ?? 0) || 0,
    favorited: Number(raw.favorited ?? 0) || 0,
    views: Number(raw.views ?? 0) || 0,
    tags: uniqTags,
    createdAt: Number(raw.time_created ?? 0) || 0,
    updatedAt: Number(raw.time_updated ?? 0) || 0,
    url: `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`
  };
}

/** 解析一页 HTML，得到列表结果 */
export function parseBrowsePage(html: string): WorkshopList {
  const json = extractBrowseJson(html);

  if (!json) return { items: [], page: 1, totalPages: 0, totalCount: 0 };

  const items = (json.results ?? [])
    .map(normalizeItem)
    .filter((x): x is WorkshopItem => x !== null);

  return {
    items,
    page: Number(json.current_page ?? 1) || 1,
    totalPages: Number(json.total_pages ?? 0) || 0,
    totalCount: Number(json.total_count ?? 0) || 0
  };
}

/** 构造浏览页 URL */
export function buildBrowseUrl(page: number, sort: WorkshopSort, search = ""): string {
  const p = Math.max(1, Math.floor(page) || 1);
  // mostsubscribed 没有服务端参数，退化为按热门抓取（客户端再排序）
  const mapped = SORT_PARAMS[sort as Exclude<WorkshopSort, "mostsubscribed">] ?? SORT_PARAMS.trend;
  const params = new URLSearchParams({
    appid: GAME_APP_ID,
    browsesort: mapped.browsesort,
    section: "readytouseitems",
    actualsort: mapped.actualsort,
    p: String(p)
  });
  const q = search.trim();
  if (q) params.set("searchtext", q);
  return `${BROWSE_URL}?${params.toString()}`;
}

/* ------------------------------------------------------------------ */
/* 网络                                                                */
/* ------------------------------------------------------------------ */

/** 带超时的抓取 */
async function fetchText(url: string, timeoutMs = 20000): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: {
        "user-agent": UA,
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        accept: "text/html,application/xhtml+xml"
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

/** 拉取工坊列表（一页） */
export async function fetchWorkshopPage(
  page: number,
  sort: WorkshopSort = "trend",
  search = ""
): Promise<WorkshopList> {
  const url = buildBrowseUrl(page, sort, search);
  const html = await fetchText(url);
  const list = parseBrowsePage(html);
  if (list.items.length === 0 && list.totalCount === 0) {
    throw new Error("未能解析工坊页面（可能被限流或页面结构变化），请稍后重试");
  }
  return list;
}

/** 聚合页数：订阅排序需要抓多页后本地排序 */
const AGGREGATE_PAGES = 5;

/**
 * 拉取「订阅最多」列表。
 *
 * Steam 新版工坊浏览页已不提供服务端订阅数排序（totaluniquesubs 参数被忽略），
 * 因此抓取热门排序的前若干页（AGGREGATE_PAGES × 30 ≈ 150 条），
 * 在本地按订阅数降序排列后按 30 条分页返回。
 * 这保证了排序语义真实可信，代价是首次加载稍慢。
 */
export async function fetchMostSubscribed(
  page: number,
  search = ""
): Promise<WorkshopList> {
  const pages: WorkshopList[] = [];
  for (let i = 1; i <= AGGREGATE_PAGES; i++) {
    try {
      pages.push(await fetchWorkshopPage(i, "trend", search));
    } catch {
      break; // 中途失败就用手上已有数据
    }
  }
  if (pages.length === 0) {
    throw new Error("未能加载工坊数据，请检查网络后重试");
  }

  const seen = new Set<string>();
  const all: WorkshopItem[] = [];
  for (const p of pages) {
    for (const it of p.items) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      all.push(it);
    }
  }
  all.sort((a, b) => b.subscriptions - a.subscriptions);

  const p = Math.max(1, Math.floor(page) || 1);
  const start = (p - 1) * PAGE_SIZE;
  const totalPages = Math.ceil(all.length / PAGE_SIZE);
  return {
    items: all.slice(start, start + PAGE_SIZE),
    page: p,
    totalPages,
    totalCount: all.length
  };
}

/** 详情页附加信息 */
export interface WorkshopDetail {
  id: string;
  description: string;
  /** 详情页里的大图（第一张） */
  image: string;
  /** 文件大小（字节） */
  sizeBytes: number;
  createdAt: number;
  updatedAt: number;
}

/** 抓取工坊详情页 */
export async function fetchWorkshopDetail(id: string): Promise<WorkshopDetail> {
  if (!/^\d+$/.test(id)) throw new Error("非法的工坊 ID");
  const html = await fetchText(`https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`);

  const descMatch = /<div class="workshopItemDescription"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  const imageMatch = /<img[^>]+src="(https:\/\/images\.steamusercontent\.com\/ugc\/[^"]+)"/.exec(html);
  const sizeMatch = /([\d.]+)\s*(Bytes|KB|MB|GB)/i.exec(
    (/<div class="detailsStatsContainerRight">([\s\S]{0,800})/.exec(html)?.[1] ?? "").replace(/<[^>]+>/g, " ")
  );

  let sizeBytes = 0;
  if (sizeMatch) {
    const n = Number(sizeMatch[1]);
    const unit = sizeMatch[2].toUpperCase();
    const mul = unit === "GB" ? 1024 ** 3 : unit === "MB" ? 1024 ** 2 : unit === "KB" ? 1024 : 1;
    sizeBytes = Math.round(n * mul);
  }

  return {
    id,
    description: cleanText(descMatch?.[1] ?? ""),
    image: imageMatch?.[1] ?? "",
    sizeBytes,
    createdAt: 0,
    updatedAt: 0
  };
}

/* ------------------------------------------------------------------ */
/* 本地已下载检测                                                       */
/* ------------------------------------------------------------------ */

/**
 * 计算工坊内容目录。
 * Steam 会把订阅的工坊条目下载到 `<库>/steamapps/workshop/content/1468810/<id>`。
 * 有多个 Steam 库，需要逐个检查。
 */
export function workshopContentDirs(steamRoots: string[], joinFn: (a: string, ...b: string[]) => string): string[] {
  return steamRoots.map((root) =>
    joinFn(root, "steamapps", "workshop", "content", GAME_APP_ID)
  );
}

/* ------------------------------------------------------------------ */
/* 订阅列表与本地对照                                                  */
/* ------------------------------------------------------------------ */

/**
 * 单个订阅项在本地库中的三种状态。
 *
 * 这三个状态是独立的事实，可以同时成立：
 * - subscribed：Steam 账号订阅了（可被 Steam 自动下载）
 * - downloaded：工坊内容目录里已经有实体文件
 * - imported：已导入到 ModLibrary，受管理器管理
 */
export interface WorkshopLibraryItem {
  id: string;
  /** 订阅时间（Unix 秒，0 表示未知） */
  subscribedAt: number;
  subscribed: boolean;
  downloaded: boolean;
  imported: boolean;
  /** 已导入时对应的 folderName */
  folderName?: string;
  /** 已导入时的显示名 */
  displayName?: string;
  /** 已下载时的体积 */
  sizeBytes: number;
}

/** 工坊库整体快照 */
export interface WorkshopLibrary {
  /** Steam 是否可用 */
  installed: boolean;
  /** 用户数据目录是否找到 */
  userDataFound: boolean;
  items: WorkshopLibraryItem[];
  /** 统计 */
  counts: {
    subscribed: number;
    downloaded: number;
    imported: number;
    /** 已订阅但没下载 */
    pending: number;
    /** 已下载但没导入 */
    unimported: number;
  };
}

/** 解析 <appid>_subscriptions.vdf */
export function parseSubscriptions(vdf: string): Array<{ id: string; subscribedAt: number }> {
  const out: Array<{ id: string; subscribedAt: number }> = [];
  // 结构形如：
  //   "subscribedfiles"
  //   {
  //     "2814686803" { "time" "1794922829" }
  //   }
  const re = /"(\d{5,})"\s*\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(vdf))) {
    const id = m[1];
    const time = /"time"\s+"(\d+)"/.exec(m[2])?.[1];
    out.push({ id, subscribedAt: time ? Number(time) : 0 });
  }
  return out;
}

/**
 * 定位订阅文件。
 *
 * Steam 把订阅信息放在 <steam>/userdata/<accountId>/ugc/<appid>_subscriptions.vdf。
 * accountId 是 32 位账号 ID，与 SteamID64 不同，因此直接遍历 userdata 目录。
 */
export async function findSubscriptionFile(
  steamPath: string,
  readdirFn: (p: string) => Promise<string[]>,
  existsFn: (p: string) => boolean,
  joinFn: (a: string, ...b: string[]) => string
): Promise<string> {
  if (!steamPath) return "";
  const userdata = joinFn(steamPath, "userdata");
  if (!existsFn(userdata)) return "";
  let dirs: string[];
  try {
    dirs = await readdirFn(userdata);
  } catch {
    return "";
  }
  for (const d of dirs) {
    const p = joinFn(userdata, d, "ugc", `${GAME_APP_ID}_subscriptions.vdf`);
    if (existsFn(p)) return p;
  }
  return "";
}
