/*
 * 鬼谷八荒存档业务层：定位存档槽、解析主角、读写属性 / 物品 / 气运 / 世界设置。
 *
 * 设计原则：
 * 1. 所有写入前强制备份（调用 savecodec.writeCacheFile 的 backupDir）。
 * 2. 游戏运行中一律拒绝写入（存档正在被占用，写进去会被覆盖或损坏）。
 * 3. 只改用户明确指定的字段，其余原样保留；不重新序列化未改动的文件。
 * 4. 数值一律 clamp 到合理区间，防止写出游戏读不了的值。
 */

import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { readCacheFile, writeCacheFile, CACHE_ROLES } from "./savecodec";

/* ------------------------------------------------------------------ */
/* 类型                                                                */
/* ------------------------------------------------------------------ */

export interface SaveSlot {
  /** 目录名，如 1_wL8QJE */
  id: string;
  /** 完整路径 */
  path: string;
  /** 角色名（读 CacheData 头得到，失败则为空） */
  playerName: string;
  /** 境界 id */
  gradeId: number;
  /** 世界天数 */
  worldDay: number;
  /** 难度 id */
  gameLevel: number;
  /** 最后修改时间 */
  mtime: string;
  /** 总字节 */
  sizeBytes: number;
}

export interface AttributeSpec {
  key: string;
  name: string;
  cn: string;
  group: string;
  min: number;
  max: number;
}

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

export interface InventoryItem {
  index: number;
  soleId: string;
  itemId: number;
  count: number;
  cn: string;
  category: string;
}

export interface DestinyEntry {
  id: number;
  cn: string;
  level: number;
  duration: number;
  type: number;
}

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

export interface SaveEditResult {
  ok: boolean;
  message: string;
  backup?: string;
  changed?: string[];
}

/* ------------------------------------------------------------------ */
/* 数据字典                                                            */
/* ------------------------------------------------------------------ */

export interface Catalog {
  attributes: AttributeSpec[];
  items: Array<{ id: number; cn: string; cat: string; lv: number; worth: number }>;
  destinies: Array<{ id: number; cn: string; lv: number; dur: number; type: number; tips: string }>;
  realms: Array<{ id: number; cn: string; grade: number; phase: number; exp: number }>;
  difficulties: Array<{ id: number; cn: string }>;
  currencies: Array<{ id: number; cn: string; max: number }>;
}

let catalogCache: Catalog | null = null;

/**
 * 定位数据字典目录。
 *
 * 候选顺序按「谁最可能是真数据」排：打包后的 resources/data → 构建产物 out/main/data
 * → 源码 electron/data（electron-vite dev 模式下 __dirname 可能指向源码树）。
 * 找不到就抛错——静默返回空字典会让修改器界面上一个属性都没有，比报错更难查。
 */
export function resolveDataDir(isPackaged: boolean, resourcesPath: string, mainDirname: string): string {
  const candidates = isPackaged
    ? [join(resourcesPath, "data"), join(mainDirname, "data")]
    : [join(mainDirname, "data"), join(mainDirname, "..", "..", "electron", "data")];
  for (const dir of candidates) {
    if (existsSync(join(dir, "attributes.json"))) return dir;
  }
  throw new Error(
    `找不到数据字典（attributes.json）。已尝试：${candidates.join("、")}。请重新执行 npm run build。`
  );
}

/** 数据字典通过 dataDir 注入（打包后是 out/main/data 或 resources/data） */
export function loadCatalog(dataDir: string): Catalog {
  if (catalogCache) return catalogCache;
  const read = (f: string): unknown => {
    const p = join(dataDir, f);
    if (!existsSync(p)) return [];
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return JSON.parse(require("node:fs").readFileSync(p, "utf8"));
  };
  const attributes = read("attributes.json") as AttributeSpec[];
  if (attributes.length === 0) {
    throw new Error(`属性字典为空或缺失：${join(dataDir, "attributes.json")}`);
  }
  catalogCache = {
    attributes,
    items: read("items.json") as Catalog["items"],
    destinies: read("destinies.json") as Catalog["destinies"],
    realms: read("realms.json") as Catalog["realms"],
    difficulties: read("difficulties.json") as Catalog["difficulties"],
    currencies: read("currencies.json") as Catalog["currencies"]
  };
  return catalogCache;
}

/* ------------------------------------------------------------------ */
/* 存档定位                                                            */
/* ------------------------------------------------------------------ */

/** 定位存档根目录（CacheData） */
export function locateSaveRoot(homeDir: string): string {
  return join(homeDir, "AppData", "LocalLow", "guigugame", "guigubahuang", "Steam", "CacheData");
}

/** 列出所有存档槽 */
export async function listSlots(saveRoot: string): Promise<SaveSlot[]> {
  if (!existsSync(saveRoot)) return [];
  const entries = await readdir(saveRoot, { withFileTypes: true });
  const slots: SaveSlot[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    // 槽目录形如 1_xxxxxx
    if (!/^\d+_[A-Za-z0-9]+$/.test(e.name)) continue;
    const dir = join(saveRoot, e.name);
    const headerPath = join(dir, CACHE_ROLES.header);
    const worldPath = join(dir, CACHE_ROLES.world);
    if (!existsSync(headerPath)) continue;

    let playerName = "";
    let gradeId = 0;
    let worldDay = 0;
    let gameLevel = 0;
    let sizeBytes = 0;
    let mtime = "";

    try {
      const header = (await readCacheFile(headerPath)) as Record<string, unknown>;
      playerName = String(header.name ?? "");
      gradeId = Number(header.gradeID ?? 0);
      worldDay = Number(header.worldDay ?? 0);
      gameLevel = Number(header.gameLevel ?? 0);
      const st = await stat(headerPath);
      mtime = st.mtime.toISOString();
    } catch {
      /* 头文件读不出就留空，不影响列表 */
    }

    try {
      const files = await readdir(dir);
      for (const f of files) {
        const st = await stat(join(dir, f));
        sizeBytes += st.size;
      }
      const wst = await stat(worldPath).catch(() => null);
      if (wst && !mtime) mtime = wst.mtime.toISOString();
    } catch {
      /* 忽略 */
    }

    slots.push({ id: e.name, path: dir, playerName, gradeId, worldDay, gameLevel, mtime, sizeBytes });
  }
  // 最近改的排前面
  slots.sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
  return slots;
}

/* ------------------------------------------------------------------ */
/* 主角解析                                                            */
/* ------------------------------------------------------------------ */

interface UnitNode {
  q?: Record<string, unknown> & { q?: unknown[] };
  z?: { allProps?: Array<{ q: string; w: unknown[]; e?: string }> };
  [k: string]: unknown;
}

/** 从存档槽读出主角完整快照 */
export async function readPlayer(slotDir: string, catalog: Catalog): Promise<PlayerSnapshot> {
  const worldPath = join(slotDir, CACHE_ROLES.world);
  const unitPath = join(slotDir, CACHE_ROLES.unit);
  if (!existsSync(worldPath) || !existsSync(unitPath)) {
    throw new Error("该存档缺少关键文件（DataWorld / DataUnit），无法读取");
  }

  const world = (await readCacheFile(worldPath)) as Record<string, unknown>;
  const unit = (await readCacheFile(unitPath)) as { allUnit?: Record<string, UnitNode> };
  const allUnit = unit.allUnit ?? {};
  const pid = String(world.playerUnitID ?? "");
  const node = allUnit[pid];
  if (!node || !node.q) {
    throw new Error("未能在存档中定位到主角数据");
  }
  const pq = node.q as Record<string, unknown>;

  // 属性
  const attributes: PlayerAttribute[] = [];
  for (const spec of catalog.attributes) {
    const v = pq[spec.key];
    if (typeof v === "number") {
      attributes.push({
        key: spec.key,
        name: spec.name,
        cn: spec.cn,
        group: spec.group,
        value: v,
        min: spec.min,
        max: spec.max
      });
    }
  }

  // 姓名与性别
  const nameArr = Array.isArray(pq.q) ? (pq.q as string[]) : [];
  const name = nameArr.join("");
  const sex = Number(pq.r ?? 0);

  // 物品
  const inventory: InventoryItem[] = [];
  const props = node.z?.allProps;
  if (Array.isArray(props)) {
    const itemById = new Map(catalog.items.map((i) => [i.id, i]));
    props.forEach((p, index) => {
      if (!p || !Array.isArray(p.w) || p.w.length < 3) return;
      const itemId = Number(p.w[1]) || 0;
      const meta = itemById.get(itemId);
      inventory.push({
        index,
        soleId: String(p.q ?? ""),
        itemId,
        count: Number(p.w[2]) || 0,
        cn: meta?.cn ?? `物品 #${itemId}`,
        category: meta?.cat ?? ""
      });
    });
  }

  // 气运：pq.qb（先天）/ pq.qn（后天），结构是 id 数组或对象数组
  const destinies: DestinyEntry[] = [];
  const destById = new Map(catalog.destinies.map((d) => [d.id, d]));
  const collectDestiny = (arr: unknown): void => {
    if (!Array.isArray(arr)) return;
    for (const raw of arr) {
      const id = Number(typeof raw === "object" && raw !== null ? (raw as { q?: unknown }).q : raw);
      if (!id) continue;
      const meta = destById.get(id);
      destinies.push({
        id,
        cn: meta?.cn ?? `气运 #${id}`,
        level: meta?.lv ?? 0,
        duration: meta?.dur ?? 0,
        type: meta?.type ?? 0
      });
    }
  };
  collectDestiny(pq.qb);
  collectDestiny(pq.qn);

  return {
    slotId: slotDir.split(/[\\/]/).pop() ?? "",
    playerUnitId: pid,
    name,
    sex,
    attributes,
    inventory,
    destinies,
    worldDay: Number(world.worldDay ?? 0),
    gameLevel: Number(world.gameLevel ?? 0)
  };
}

/* ------------------------------------------------------------------ */
/* 写入                                                                */
/* ------------------------------------------------------------------ */

function clamp(v: number, min: number, max: number): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export interface AttributePatch {
  /** 语义名（hp / attack / ...）或存档字段名（x / 1 / ...），两者都接受 */
  key: string;
  value: number;
}

/**
 * 解析属性名 → 字典条目。
 *
 * 字典里 `key` 是存档字段名（x = 当前体力、1 = 攻击），`name` 是语义名（hp、attack）。
 * 注入桥与 UI 统一用语义名，所以这里两种写法都要能命中，否则补丁会被静默丢弃。
 */
function resolveSpec(
  catalog: Catalog,
  name: string
): { spec: AttributeSpec; field: string } | null {
  const byName = catalog.attributes.find((a) => a.name === name);
  if (byName) return { spec: byName, field: byName.key };
  const byKey = catalog.attributes.find((a) => a.key === name);
  if (byKey) return { spec: byKey, field: byKey.key };
  return null;
}

/**
 * 修改主角属性。
 *
 * 只写 DataUnit 一个文件；DataWorld 的 gradeID 需要同步（境界影响世界数据）。
 */
export async function applyAttributes(
  slotDir: string,
  patches: AttributePatch[],
  catalog: Catalog,
  backupDir: string
): Promise<SaveEditResult> {
  const unitPath = join(slotDir, CACHE_ROLES.unit);
  const worldPath = join(slotDir, CACHE_ROLES.world);

  const world = (await readCacheFile(worldPath)) as Record<string, unknown>;
  const unit = (await readCacheFile(unitPath)) as { allUnit?: Record<string, UnitNode> };
  const pid = String(world.playerUnitID ?? "");
  const node = unit.allUnit?.[pid];
  if (!node || !node.q) throw new Error("未找到主角数据，无法修改");
  const pq = node.q as Record<string, unknown>;

  const changed: string[] = [];
  const unknown: string[] = [];
  for (const patch of patches) {
    const resolved = resolveSpec(catalog, patch.key);
    if (!resolved) {
      unknown.push(patch.key);
      continue;
    }
    const { spec, field } = resolved;
    const before = Number(pq[field] ?? 0);
    const after = clamp(patch.value, spec.min, spec.max);
    if (before === after) continue;
    pq[field] = after;
    changed.push(`${spec.cn}: ${before} → ${after}`);
  }
  if (unknown.length > 0) {
    throw new Error(`未知的属性名：${unknown.join("、")}`);
  }
  if (changed.length === 0) {
    return { ok: true, message: "没有需要修改的属性", changed: [] };
  }

  const res = await writeCacheFile(unitPath, unit, {
    backupDir,
    backupTag: `unit-${slotDir.split(/[\\/]/).pop()}`
  });
  return { ok: true, message: `已修改 ${changed.length} 项属性`, backup: res.backup, changed };
}

/** 修改世界设置（天数 / 难度） */
export async function applyWorld(
  slotDir: string,
  patch: { worldDay?: number; gameLevel?: number },
  backupDir: string
): Promise<SaveEditResult> {
  const worldPath = join(slotDir, CACHE_ROLES.world);
  const world = (await readCacheFile(worldPath)) as Record<string, unknown>;
  const changed: string[] = [];

  if (typeof patch.worldDay === "number") {
    const before = Number(world.worldDay ?? 0);
    const after = clamp(patch.worldDay, 0, 999999);
    if (before !== after) {
      world.worldDay = after;
      changed.push(`世界天数: ${before} → ${after}`);
    }
  }
  if (typeof patch.gameLevel === "number") {
    const before = Number(world.gameLevel ?? 0);
    const after = clamp(patch.gameLevel, 1, 5);
    if (before !== after) {
      world.gameLevel = after;
      changed.push(`难度: ${before} → ${after}`);
    }
  }
  if (changed.length === 0) return { ok: true, message: "没有需要修改的设置", changed: [] };

  const res = await writeCacheFile(worldPath, world, {
    backupDir,
    backupTag: `world-${slotDir.split(/[\\/]/).pop()}`
  });
  return { ok: true, message: `已修改 ${changed.length} 项`, backup: res.backup, changed };
}

/** 设置物品数量；count 为 0 则移除该条目 */
export async function applyItemCount(
  slotDir: string,
  soleId: string,
  count: number,
  backupDir: string
): Promise<SaveEditResult> {
  const unitPath = join(slotDir, CACHE_ROLES.unit);
  const worldPath = join(slotDir, CACHE_ROLES.world);
  const world = (await readCacheFile(worldPath)) as Record<string, unknown>;
  const unit = (await readCacheFile(unitPath)) as { allUnit?: Record<string, UnitNode> };
  const pid = String(world.playerUnitID ?? "");
  const node = unit.allUnit?.[pid];
  const props = node?.z?.allProps;
  if (!Array.isArray(props)) throw new Error("未找到背包数据");

  const idx = props.findIndex((p) => p && String(p.q) === soleId);
  if (idx < 0) throw new Error("未找到该物品");

  const target = clamp(count, 0, 999999999);
  const before = Number(props[idx].w[2] ?? 0);
  let msg: string;
  if (target === 0) {
    props.splice(idx, 1);
    msg = `已移除物品（原数量 ${before}）`;
  } else {
    props[idx].w[2] = target;
    msg = `数量 ${before} → ${target}`;
  }

  const res = await writeCacheFile(unitPath, unit, {
    backupDir,
    backupTag: `item-${slotDir.split(/[\\/]/).pop()}`
  });
  return { ok: true, message: msg, backup: res.backup, changed: [msg] };
}

/** 添加物品（按 itemId，指定数量） */
export async function addItem(
  slotDir: string,
  itemId: number,
  count: number,
  catalog: Catalog,
  backupDir: string
): Promise<SaveEditResult> {
  const unitPath = join(slotDir, CACHE_ROLES.unit);
  const worldPath = join(slotDir, CACHE_ROLES.world);
  const world = (await readCacheFile(worldPath)) as Record<string, unknown>;
  const unit = (await readCacheFile(unitPath)) as { allUnit?: Record<string, UnitNode> };
  const pid = String(world.playerUnitID ?? "");
  const node = unit.allUnit?.[pid];
  if (!node) throw new Error("未找到主角数据");
  if (!node.z) node.z = {};
  if (!Array.isArray(node.z.allProps)) node.z.allProps = [];

  const meta = catalog.items.find((i) => i.id === itemId);
  if (!meta) throw new Error(`未知物品 ID：${itemId}`);
  const add = clamp(count, 1, 999999999);
  const props = node.z.allProps;

  // 已有同 ID 且未满就叠加
  const hit = props.find((p) => p && Array.isArray(p.w) && Number(p.w[1]) === itemId && p.w.length === 3);
  let msg: string;
  if (hit) {
    const before = Number(hit.w[2] ?? 0);
    hit.w[2] = clamp(before + add, 1, 999999999);
    msg = `${meta.cn}：${before} → ${hit.w[2]}`;
  } else {
    // 生成 6 位随机 soleId
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const used = new Set(props.map((p) => String(p.q)));
    let sole = "";
    for (let i = 0; i < 100; i++) {
      let s = "";
      for (let j = 0; j < 6; j++) s += chars[Math.floor(Math.random() * chars.length)];
      if (!used.has(s)) {
        sole = s;
        break;
      }
    }
    if (!sole) sole = `X${Date.now().toString(36).slice(-5)}`;
    props.push({ q: sole, w: [1, itemId, add], e: "" });
    msg = `新增 ${meta.cn} ×${add}`;
  }

  const res = await writeCacheFile(unitPath, unit, {
    backupDir,
    backupTag: `additem-${slotDir.split(/[\\/]/).pop()}`
  });
  return { ok: true, message: msg, backup: res.backup, changed: [msg] };
}

/** 批量设置货币（灵石 / 宗门贡献 / 城主令） */
export async function applyCurrency(
  slotDir: string,
  currencyId: number,
  value: number,
  backupDir: string
): Promise<SaveEditResult> {
  const unitPath = join(slotDir, CACHE_ROLES.unit);
  const worldPath = join(slotDir, CACHE_ROLES.world);
  const world = (await readCacheFile(worldPath)) as Record<string, unknown>;
  const unit = (await readCacheFile(unitPath)) as { allUnit?: Record<string, UnitNode> };
  const pid = String(world.playerUnitID ?? "");
  const node = unit.allUnit?.[pid];
  const props = node?.z?.allProps;
  if (!Array.isArray(props)) throw new Error("未找到背包数据");

  const target = clamp(value, 0, 999999999);
  const hit = props.find((p) => p && Array.isArray(p.w) && Number(p.w[1]) === currencyId);
  let msg: string;
  if (hit) {
    const before = Number(hit.w[2] ?? 0);
    hit.w[2] = target;
    msg = `数量 ${before} → ${target}`;
  } else {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let sole = "";
    for (let i = 0; i < 6; i++) sole += chars[Math.floor(Math.random() * chars.length)];
    props.push({ q: sole, w: [1, currencyId, target], e: "" });
    msg = `新增并设为 ${target}`;
  }

  const res = await writeCacheFile(unitPath, unit, {
    backupDir,
    backupTag: `currency-${slotDir.split(/[\\/]/).pop()}`
  });
  return { ok: true, message: msg, backup: res.backup, changed: [msg] };
}

/** 检测游戏是否正在运行（Windows 用 tasklist） */
export async function isGameRunning(exeName = "guigubahuang.exe"): Promise<boolean> {
  const { exec } = await import("node:child_process");
  return new Promise((resolve) => {
    exec(`tasklist /FI "IMAGENAME eq ${exeName}" /NH`, { windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve(false);
        return;
      }
      resolve(String(stdout).toLowerCase().includes(exeName.toLowerCase()));
    });
  });
}
