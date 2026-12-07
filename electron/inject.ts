import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { request } from "node:http";

/* ------------------------------------------------------------------ */
/* 类型                                                                */
/* ------------------------------------------------------------------ */

export interface InjectStatus {
  /** 桥是否可达（HTTP 通） */
  online: boolean;
  /** 游戏是否已进入世界（只有进档后 playerUnit 才存在） */
  ready: boolean;
  port: number;
  playerName?: string;
  worldDay?: number;
  /** 探不到时的原因 */
  reason?: string;
}

export interface InjectState {
  ok: boolean;
  ready: boolean;
  playerName?: string;
  gradeID?: number;
  sex?: number;
  age?: number;
  life?: number;
  exp?: number;
  reputation?: number;
  hp?: number;
  hpMax?: number;
  mp?: number;
  mpMax?: number;
  attack?: number;
  defense?: number;
  luck?: number;
  energy?: number;
  energyMax?: number;
  mood?: number;
  moodMax?: number;
  talent?: number;
  abilityPoint?: number;
  worldDay?: number;
  gameLevel?: number;
  itemCount?: number;
  error?: string;
}

export interface InjectOpResult {
  ok: boolean;
  message?: string;
  error?: string;
  warn?: string;
}

/* ------------------------------------------------------------------ */
/* 与桥通信                                                            */
/* ------------------------------------------------------------------ */

const BASE_PORT = 39001;
const PORT_COUNT = 10;
const TIMEOUT_MS = 4000;

/** 已探明的端口，避免每次都扫 10 个 */
let cachedPort = 0;

/** 游戏可执行文件名（进程检测用） */
const EXE = "guigubahuang.exe";

function postJson(port: number, path: string, payload: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload ?? {}), "utf8");
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": body.length
        },
        timeout: TIMEOUT_MS
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

/** 试一个端口：只发 ping，1.5 秒内要回 */
function probe(port: number): Promise<InjectState | null> {
  return new Promise((resolve) => {
    const body = Buffer.from("{}", "utf8");
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/ping",
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": body.length },
        timeout: 1500
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString("utf8")) as InjectState;
            if (json && json.ok) resolve(json);
            else resolve(null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    req.write(body);
    req.end();
  });
}

/** 找到正在监听的桥端口；找不到返回 0 */
export async function findPort(): Promise<number> {
  if (cachedPort) {
    const hit = await probe(cachedPort);
    if (hit) return cachedPort;
    cachedPort = 0;
  }
  for (let i = 0; i < PORT_COUNT; i++) {
    const port = BASE_PORT + i;
    const hit = await probe(port);
    if (hit) {
      cachedPort = port;
      return port;
    }
  }
  return 0;
}

/** 桥是否在线（不区分是否进档） */
export async function status(): Promise<InjectStatus> {
  const port = await findPort();
  if (!port) return { online: false, ready: false, port: 0, reason: "注入桥未监听（游戏未启动或未装 Mod）" };
  const state = await probe(port);
  if (!state) return { online: false, ready: false, port: 0, reason: "端口有响应但不是本桥" };
  return {
    online: true,
    ready: !!state.ready,
    port,
    playerName: state.playerName,
    worldDay: state.worldDay,
    reason: state.ready ? undefined : "游戏已启动但尚未进入存档"
  };
}

/** 调一个动作；桥不在线直接报错 */
export async function call(action: string, payload: Record<string, unknown> = {}): Promise<string> {
  const port = await findPort();
  if (!port) throw new Error("注入桥未连接：请先启动游戏并进入存档");
  return postJson(port, "/" + action, { action, ...payload });
}

/** 读完整状态 */
export async function readState(): Promise<InjectState> {
  const raw = await call("state");
  const json = JSON.parse(raw) as InjectState;
  if (!json.ok) throw new Error(json.error ?? "读取失败");
  return json;
}

/** 写一个属性（同时改 propertyData 与 dynUnitData） */
export async function setAttr(name: string, value: number): Promise<InjectOpResult> {
  const raw = await call("setAttr", { name, value });
  const json = JSON.parse(raw) as InjectOpResult & { ok: boolean; error?: string };
  if (!json.ok) return { ok: false, error: json.error };
  return { ok: true, message: `${name} → ${value}`, warn: json.warn };
}

/** 写世界参数 */
export async function setWorld(patch: { worldDay?: number; gameLevel?: number; resurgeCount?: number }): Promise<InjectOpResult> {
  const raw = await call("setWorld", patch as Record<string, unknown>);
  const json = JSON.parse(raw) as { ok: boolean; error?: string; changed?: string[] };
  if (!json.ok) return { ok: false, error: json.error };
  return { ok: true, message: (json.changed ?? []).join("，") };
}

/** 加物品 */
export async function addItem(propsID: number, count: number): Promise<InjectOpResult> {
  const raw = await call("addItem", { propsID, count });
  const json = JSON.parse(raw) as { ok: boolean; error?: string; itemCount?: number };
  if (!json.ok) return { ok: false, error: json.error };
  return { ok: true, message: `已添加 ${propsID} ×${count}（背包 ${json.itemCount} 件）` };
}

/** 删物品 */
export async function delItem(soleID: string, count: number): Promise<InjectOpResult> {
  const raw = await call("delItem", { soleID, count });
  const json = JSON.parse(raw) as { ok: boolean; error?: string; itemCount?: number };
  if (!json.ok) return { ok: false, error: json.error };
  return { ok: true, message: `已删除 ${count} 件（背包 ${json.itemCount} 件）` };
}

/** 列背包 */
export async function listItems(): Promise<Array<{ soleID: string; propsID: number; count: number; type: number }>> {
  const raw = await call("listItems");
  const json = JSON.parse(raw) as { ok: boolean; error?: string; items?: Array<{ soleID: string; propsID: number; count: number; type: number }> };
  if (!json.ok) throw new Error(json.error ?? "读取背包失败");
  return json.items ?? [];
}

/** 让游戏立刻存档（内存写回磁盘） */
export async function saveNow(): Promise<InjectOpResult> {
  const raw = await call("save");
  const json = JSON.parse(raw) as { ok: boolean; error?: string; message?: string };
  if (!json.ok) return { ok: false, error: json.error };
  return { ok: true, message: json.message ?? "已请求存档" };
}

/* ------------------------------------------------------------------ */
/* 进程与 Mod 安装                                                     */
/* ------------------------------------------------------------------ */

/** 游戏是否在运行（tasklist） */
export function isGameRunning(): Promise<boolean> {
  return new Promise((resolve) => {
    const p = spawn("tasklist", ["/FI", `IMAGENAME eq ${EXE}`, "/NH"], { windowsHide: true });
    let out = "";
    p.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    p.on("error", () => resolve(false));
    p.on("close", () => resolve(out.toLowerCase().includes(EXE.toLowerCase())));
  });
}

/** 注入 Mod 是否已安装到游戏目录 */
export function isModInstalled(gamePath: string): boolean {
  return existsSync(join(gamePath, "Mods", "GuiGuTrainer.dll"));
}

/** 安装注入 Mod（从随包资源复制） */
export async function installMod(gamePath: string, sourceDll: string): Promise<InjectOpResult> {
  try {
    const { copyFile, mkdir } = await import("node:fs/promises");
    const modsDir = join(gamePath, "Mods");
    await mkdir(modsDir, { recursive: true });
    await copyFile(sourceDll, join(modsDir, "GuiGuTrainer.dll"));
    return { ok: true, message: "注入 Mod 已安装，重启游戏生效" };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** 卸载注入 Mod */
export async function uninstallMod(gamePath: string): Promise<InjectOpResult> {
  try {
    const { rm } = await import("node:fs/promises");
    await rm(join(gamePath, "Mods", "GuiGuTrainer.dll"), { force: true });
    return { ok: true, message: "注入 Mod 已移除" };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** 等待桥上线（启动游戏后轮询） */
export async function waitOnline(timeoutMs = 90000): Promise<InjectStatus> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await status();
    if (st.online) return st;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { online: false, ready: false, port: 0, reason: "等待超时" };
}
