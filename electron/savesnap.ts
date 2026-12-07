/**
 * 游戏存档快照与回滚。
 *
 * 与「备份恢复」的区别（两者互补，不重叠）：
 * - 备份恢复（backup:*）：备份 **mod 目录**，用于换一套 mod 配置。
 * - 存档快照（save:*）：备份 **游戏存档**，用于装了新 mod 把档玩坏了回滚。
 *
 * 存档位置（实测）：
 *   %USERPROFILE%\AppData\LocalLow\guigugame\guigubahuang\Steam\CacheData
 * 里面是若干 `1_xxxxxx` 存档槽 + DataGloble.cache + steam_autocloud.vdf。
 * 该目录约 12MB，体积小，适合频繁快照。
 *
 * 快照存放位置：<游戏目录>/ModBackups/saves/<时间戳>/
 * 与 mod 备份放一起，但用独立子目录，互不干扰。
 */

import { copyFile, mkdir, readdir, rm, stat, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** 存档目录（相对用户目录） */
const SAVE_DIR = ["AppData", "LocalLow", "guigugame", "guigubahuang", "Steam", "CacheData"];

/** 快照元信息文件名 */
const META_FILE = "snapshot.json";

/** 快照上限：超出后自动删最旧的 */
const MAX_SNAPSHOTS = 20;

/** 单个存档快照 */
export interface SaveSnapshot {
  /** 快照名（时间戳，同时是目录名） */
  name: string;
  /** 目录绝对路径 */
  path: string;
  /** 创建时间（ISO） */
  createdAt: string;
  /** 总字节 */
  sizeBytes: number;
  /** 文件数 */
  fileCount: number;
  /** 用户备注 */
  label: string;
}

/** 定位存档目录 */
export function locateSaveDir(homeDir: string): string {
  const dir = join(homeDir, ...SAVE_DIR);
  return existsSync(dir) ? dir : "";
}

/** 快照根目录 */
export function snapshotRoot(backupDir: string): string {
  return join(backupDir, "saves");
}

/** 递归统计目录（存档目录很浅，直接同步遍历即可） */
async function dirStats(dir: string): Promise<{ fileCount: number; sizeBytes: number }> {
  let fileCount = 0;
  let sizeBytes = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop()!;
    let entries;
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else {
        try {
          const st = await stat(p);
          fileCount++;
          sizeBytes += st.size;
        } catch {
          /* 忽略 */
        }
      }
    }
  }
  return { fileCount, sizeBytes };
}

/** 递归复制目录 */
async function copyDir(src: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  const entries = await readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const from = join(src, e.name);
    const to = join(dest, e.name);
    if (e.isDirectory()) {
      await copyDir(from, to);
    } else if (e.isFile()) {
      await copyFile(from, to);
    }
    // 符号链接跳过：存档目录里不应有，出现也多半是异常状态
  }
}

/** 时间戳目录名：2026-12-07_15-30-12 */
function stampName(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/**
 * 创建存档快照。
 *
 * @param backupDir 备份根目录（通常是 <游戏目录>/ModBackups）
 * @param saveDir   存档目录
 * @param label     用户备注
 */
export async function createSnapshot(
  backupDir: string,
  saveDir: string,
  label = ""
): Promise<{ ok: boolean; message: string; snapshot?: SaveSnapshot }> {
  if (!saveDir || !existsSync(saveDir)) {
    return { ok: false, message: "未找到游戏存档目录，请先启动一次游戏生成存档。" };
  }

  const root = snapshotRoot(backupDir);
  await mkdir(root, { recursive: true });

  const name = stampName();
  const dest = join(root, name);
  try {
    await copyDir(saveDir, dest);
  } catch (err) {
    return { ok: false, message: `复制存档失败：${(err as Error).message}` };
  }

  const stats = await dirStats(dest);
  const snapshot: SaveSnapshot = {
    name,
    path: dest,
    createdAt: new Date().toISOString(),
    sizeBytes: stats.sizeBytes,
    fileCount: stats.fileCount,
    label: label.trim()
  };
  await writeFile(join(dest, META_FILE), JSON.stringify(snapshot, null, 2), "utf8");

  // 超出上限时删最旧的
  const all = await listSnapshots(backupDir);
  if (all.length > MAX_SNAPSHOTS) {
    for (const old of all.slice(MAX_SNAPSHOTS)) {
      await rm(old.path, { recursive: true, force: true });
    }
  }

  return {
    ok: true,
    message: `已创建存档快照（${stats.fileCount} 个文件，${(stats.sizeBytes / 1024 / 1024).toFixed(1)} MB）`,
    snapshot
  };
}

/** 列出所有存档快照（新的在前） */
export async function listSnapshots(backupDir: string): Promise<SaveSnapshot[]> {
  const root = snapshotRoot(backupDir);
  if (!existsSync(root)) return [];

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: SaveSnapshot[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = join(root, e.name);
    // 优先读元信息，缺失则现场统计（兼容手动拷贝进来的快照）
    try {
      const raw = await readFile(join(dir, META_FILE), "utf8");
      const meta = JSON.parse(raw) as SaveSnapshot;
      out.push({ ...meta, name: e.name, path: dir });
      continue;
    } catch {
      /* 没有元信息 */
    }
    const stats = await dirStats(dir);
    let createdAt = new Date().toISOString();
    try {
      createdAt = (await stat(dir)).mtime.toISOString();
    } catch {
      /* 忽略 */
    }
    out.push({
      name: e.name,
      path: dir,
      createdAt,
      sizeBytes: stats.sizeBytes,
      fileCount: stats.fileCount,
      label: ""
    });
  }

  out.sort((a, b) => b.name.localeCompare(a.name));
  return out;
}

/**
 * 恢复快照。
 *
 * 安全设计：恢复前先把**当前存档**自动快照一份，
 * 避免「恢复错了快照把好档覆盖掉」这种不可逆事故。
 */
export async function restoreSnapshot(
  backupDir: string,
  saveDir: string,
  name: string
): Promise<{ ok: boolean; message: string }> {
  if (!saveDir || !existsSync(saveDir)) {
    return { ok: false, message: "未找到游戏存档目录。" };
  }
  const src = join(snapshotRoot(backupDir), name);
  if (!existsSync(src)) {
    return { ok: false, message: `快照不存在：${name}` };
  }

  // 先给当前存档留一份「恢复前」快照
  const safety = await createSnapshot(backupDir, saveDir, `恢复 ${name} 前的自动快照`);
  if (!safety.ok) {
    return { ok: false, message: `恢复前自动备份失败，已中止：${safety.message}` };
  }

  try {
    // 清空存档目录后写回（保留目录本身）
    const entries = await readdir(saveDir, { withFileTypes: true });
    for (const e of entries) {
      await rm(join(saveDir, e.name), { recursive: true, force: true });
    }
    const srcEntries = await readdir(src, { withFileTypes: true });
    for (const e of srcEntries) {
      if (e.name === META_FILE) continue;
      const from = join(src, e.name);
      const to = join(saveDir, e.name);
      if (e.isDirectory()) await copyDir(from, to);
      else if (e.isFile()) await copyFile(from, to);
    }
  } catch (err) {
    return {
      ok: false,
      message: `恢复失败：${(err as Error).message}。恢复前的存档已备份为 ${safety.snapshot?.name}`
    };
  }

  return { ok: true, message: `已恢复存档快照 ${name}，恢复前的存档已自动备份。` };
}

/** 删除快照 */
export async function deleteSnapshot(
  backupDir: string,
  name: string
): Promise<{ ok: boolean; message: string }> {
  const dir = join(snapshotRoot(backupDir), name);
  if (!existsSync(dir)) return { ok: false, message: "快照不存在。" };
  try {
    await rm(dir, { recursive: true, force: true });
    return { ok: true, message: "已删除快照。" };
  } catch (err) {
    return { ok: false, message: `删除失败：${(err as Error).message}` };
  }
}
