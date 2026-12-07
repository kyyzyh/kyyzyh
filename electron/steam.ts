/**
 * Steam 客户端集成：定位 Steam 库、检测工坊已下载内容、唤起订阅。
 *
 * 下载策略说明：
 * Steam 工坊文件必须由 Steam 客户端凭账号鉴权下载，第三方无法直链获取。
 * 因此这里的「下载」= 唤起 Steam 订阅页（steam://url/CommunityFilePage/<id>），
 * 用户在 Steam 里点订阅后，客户端自动下载到
 *   <库>/steamapps/workshop/content/1468810/<id>
 * 管理器再扫描该目录，把已下载的条目一键导入 ModLibrary。
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** 鬼谷八荒 AppID */
export const GAME_APP_ID = "1468810";

/** Steam 注册表键路径（用于定位安装目录） */
const STEAM_REG_KEY = "HKCU\\Software\\Valve\\Steam";

/** 常见 Steam 安装位置（注册表读不到时的兜底） */
const STEAM_FALLBACKS = [
  "C:\\Program Files (x86)\\Steam",
  "C:\\Program Files\\Steam",
  "D:\\Program\\Steam",
  "D:\\Steam",
  "E:\\Steam",
  "E:\\SteamLibrary",
  "F:\\Steam"
];

/** 执行命令并返回 stdout（失败返回空串，不抛异常） */
function run(cmd: string, args: string[], timeoutMs = 8000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      resolve(err ? "" : String(stdout ?? ""));
    });
  });
}

/** 从注册表读取 Steam 安装路径 */
async function steamPathFromRegistry(): Promise<string> {
  const out = await run("reg", ["query", STEAM_REG_KEY, "/v", "SteamPath"]);
  const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(out);
  return m ? m[1].trim().replace(/\//g, "\\") : "";
}

/** 解析 libraryfolders.vdf，拿到所有 Steam 库根目录 */
export function parseLibraryFolders(vdf: string): string[] {
  const paths: string[] = [];
  const re = /"path"\s+"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(vdf))) {
    const p = m[1].replace(/\\\\/g, "\\");
    if (p) paths.push(p);
  }
  return paths;
}

/** Steam 环境信息 */
export interface SteamEnv {
  /** Steam 是否已安装 */
  installed: boolean;
  /** Steam 根目录 */
  steamPath: string;
  /** 所有库根目录（含主库） */
  libraries: string[];
  /** 工坊内容目录（每个库一个，实际存在的） */
  workshopDirs: string[];
}

/** 探测 Steam 环境 */
export async function detectSteam(): Promise<SteamEnv> {
  let steamPath = await steamPathFromRegistry();

  if (!steamPath || !existsSync(join(steamPath, "steamapps"))) {
    steamPath = STEAM_FALLBACKS.find((p) => existsSync(join(p, "steamapps"))) ?? "";
  }

  if (!steamPath) {
    return { installed: false, steamPath: "", libraries: [], workshopDirs: [] };
  }

  const libraries = new Set<string>([steamPath]);
  const vdfPath = join(steamPath, "steamapps", "libraryfolders.vdf");
  try {
    const vdf = await readFile(vdfPath, "utf8");
    for (const p of parseLibraryFolders(vdf)) {
      if (existsSync(join(p, "steamapps"))) libraries.add(p);
    }
  } catch {
    /* 没有 vdf 就只用主库 */
  }

  // Windows 路径大小写不敏感：注册表返回小写、vdf 返回原始大小写，会导致重复条目。
  // 这里按小写归一化去重，保留首次出现的写法（注册表路径优先）。
  const seen = new Set<string>();
  const uniqueLibraries: string[] = [];
  for (const lib of libraries) {
    const key = lib.toLowerCase().replace(/[\\/]+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueLibraries.push(lib);
  }

  const workshopDirs: string[] = [];
  for (const lib of uniqueLibraries) {
    const dir = join(lib, "steamapps", "workshop", "content", GAME_APP_ID);
    if (existsSync(dir)) workshopDirs.push(dir);
  }

  return { installed: true, steamPath, libraries: uniqueLibraries, workshopDirs };
}

/** 已下载的工坊条目 */
export interface DownloadedItem {
  id: string;
  /** 内容目录绝对路径 */
  path: string;
  /** 文件数 */
  fileCount: number;
  /** 总字节 */
  sizeBytes: number;
  /** 修改时间（ms） */
  mtimeMs: number;
}

/** 统计目录大小与文件数 */
async function dirStats(dir: string): Promise<{ fileCount: number; sizeBytes: number }> {
  let fileCount = 0;
  let sizeBytes = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(p);
      } else {
        try {
          const st = await stat(p);
          fileCount++;
          sizeBytes += st.size;
        } catch {
          /* 忽略读不到的文件 */
        }
      }
    }
  }
  return { fileCount, sizeBytes };
}

/** 扫描所有工坊目录，列出已下载条目 */
export async function listDownloaded(workshopDirs: string[]): Promise<DownloadedItem[]> {
  const out: DownloadedItem[] = [];
  for (const dir of workshopDirs) {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || !/^\d+$/.test(e.name)) continue;
      const p = join(dir, e.name);
      const { fileCount, sizeBytes } = await dirStats(p);
      let mtimeMs = 0;
      try {
        mtimeMs = (await stat(p)).mtimeMs;
      } catch {
        /* 忽略 */
      }
      out.push({ id: e.name, path: p, fileCount, sizeBytes, mtimeMs });
    }
  }
  return out;
}

/** 唤起 Steam 工坊订阅页 */
export async function openWorkshopPage(id: string): Promise<{ ok: boolean; message: string }> {
  if (!/^\d+$/.test(id)) return { ok: false, message: "非法的工坊 ID" };
  const url = `steam://url/CommunityFilePage/${id}`;
  try {
    // 用 cmd /c start 打开自定义协议，比 execFile 直接跑 url 更可靠
    await new Promise<void>((resolve, reject) => {
      execFile("cmd", ["/c", "start", "", url], { windowsHide: true, timeout: 8000 }, (err) => {
        err ? reject(err) : resolve();
      });
    });
    return { ok: true, message: "已唤起 Steam 工坊页面，请在 Steam 中点击「订阅」" };
  } catch {
    return { ok: false, message: "无法唤起 Steam，请确认 Steam 已安装并运行" };
  }
}
