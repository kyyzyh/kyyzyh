/**
 * 启动游戏 + 启动前自检。
 *
 * 设计目标：把「选完 mod → 打开游戏」这一步收进管理器，并在启动前把
 * 真正会导致游戏出问题的隐患拦下来（高危冲突、前置缺失、mod 过多）。
 *
 * 只读 + 一次 spawn，不改动任何 mod 文件。
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ModStatus } from "./types";
import type { ConflictReport } from "./types";

/** 已知的鬼谷八荒可执行文件名（按优先级） */
const EXE_CANDIDATES = ["guigubahuang.exe", "Tale of Immortal.exe", "鬼谷八荒.exe"];

/** 已启用 mod 数量的经验上限：超过这个数游戏加载明显变慢 */
const MOD_COUNT_WARN = 80;

/** 单个 mod 体积上限（10GB），超过通常是资源包，容易拖慢加载 */
const BIG_MOD_BYTES = 10 * 1024 ** 3;

/** 启动前检查的单个问题 */
export interface PreflightIssue {
  /** 级别：block 会阻止启动，warn 只提示 */
  level: "block" | "warn";
  /** 所属类别，便于界面分组 */
  kind: "conflict" | "dependency" | "count" | "size" | "config";
  /** 标题 */
  title: string;
  /** 说明 */
  detail: string;
  /** 相关 mod 的 folderName，便于点击跳转 */
  bases?: string[];
}

/** 启动前检查结果 */
export interface PreflightResult {
  /** 是否可以启动 */
  ok: boolean;
  /** 游戏可执行文件绝对路径（找不到时为空） */
  exePath: string;
  /** 检查项 */
  issues: PreflightIssue[];
  /** 已启用 mod 数 */
  enabledCount: number;
  /** 摘要文字 */
  summary: string;
}

/**
 * 在游戏目录里找可执行文件。
 *
 * 优先用已知文件名，找不到就退化为「目录里第一个 exe」——
 * 玩家的目录名可能被汉化或改过，但 exe 名基本固定。
 */
export async function findGameExe(gamePath: string): Promise<string> {
  if (!gamePath || !existsSync(gamePath)) return "";
  for (const name of EXE_CANDIDATES) {
    const p = join(gamePath, name);
    if (existsSync(p)) return p;
  }
  try {
    const entries = await readdir(gamePath, { withFileTypes: true });
    const exe = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith(".exe"));
    return exe ? join(gamePath, exe.name) : "";
  } catch {
    return "";
  }
}

/**
 * 启动前自检。
 *
 * 判定原则：只有「确实会让游戏报错或白屏」的才 block，
 * 其余一律 warn —— 玩家应当有权在知情后强行启动。
 */
export function preflight(
  mods: ModStatus[],
  conflict: ConflictReport | null,
  exePath: string
): PreflightResult {
  const issues: PreflightIssue[] = [];
  const enabled = mods.filter((m) => m.enabled);

  if (!exePath) {
    issues.push({
      level: "block",
      kind: "config",
      title: "找不到游戏可执行文件",
      detail: "游戏目录里没有 guigubahuang.exe。请到「设置」重新选择游戏根目录。"
    });
  }

  // 1. 高危冲突：同一路径的表格/代码被多个 mod 覆盖，游戏行为不可预测
  if (conflict) {
    const high = conflict.groups.filter((g) => g.severity === "high");
    if (high.length > 0) {
      const sample = high
        .slice(0, 3)
        .map((g) => `${g.relPath}（${g.mods.length} 个）`)
        .join("、");
      issues.push({
        level: "warn",
        kind: "conflict",
        title: `${high.length} 个高危冲突`,
        detail: `同一文件被多个 mod 覆盖，后加载的会盖掉前面的：${sample}。功能可能失效或表现异常。`,
        bases: [...new Set(high.flatMap((g) => g.mods.map((m) => m.folderName)))]
      });
    }
  }

  // 2. 前置缺失：启用集合里一个【前置】都没有，但存在其它 mod
  const frameworks = enabled.filter((m) => m.displayName.includes("前置") || /框架|framework/i.test(m.displayName));
  if (enabled.length > 3 && frameworks.length === 0) {
    issues.push({
      level: "warn",
      kind: "dependency",
      title: "没有启用任何前置框架",
      detail: "当前启用的 mod 里没有【前置】类框架 mod。多数鬼谷 mod 依赖框架才能生效，请确认是否需要启用。"
    });
  }

  // 3. mod 数量：过多会显著拉长加载时间，也可能撞上引擎上限
  if (enabled.length > MOD_COUNT_WARN) {
    issues.push({
      level: "warn",
      kind: "count",
      title: `启用了 ${enabled.length} 个 mod`,
      detail: `超过 ${MOD_COUNT_WARN} 个后加载时间明显变长，且更容易出现互相覆盖。建议只启用这次要用的。`
    });
  }

  // 4. 超大 mod
  const big = enabled.filter((m) => m.sizeBytes > BIG_MOD_BYTES);
  if (big.length > 0) {
    issues.push({
      level: "warn",
      kind: "size",
      title: `${big.length} 个超大 mod`,
      detail: `${big.map((m) => m.displayName).slice(0, 3).join("、")} 单个超过 10GB，首次加载会比较慢。`,
      bases: big.map((m) => m.folderName)
    });
  }

  const blocked = issues.some((i) => i.level === "block");
  const warnCount = issues.filter((i) => i.level === "warn").length;

  return {
    ok: !blocked,
    exePath,
    issues,
    enabledCount: enabled.length,
    summary: blocked
      ? "存在阻断性问题，无法启动"
      : warnCount > 0
        ? `有 ${warnCount} 项提示，可以继续启动`
        : `检查通过，共 ${enabled.length} 个 mod 已启用`
  };
}

/**
 * 启动游戏。
 *
 * 用 detached + unref 让游戏脱离管理器进程独立运行：
 * 否则关闭管理器会连带杀掉游戏，这不是玩家期望的行为。
 */
export function launchGame(exePath: string): Promise<{ ok: boolean; message: string }> {
  return new Promise((resolve) => {
    if (!exePath || !existsSync(exePath)) {
      resolve({ ok: false, message: "找不到游戏可执行文件，请重新选择游戏目录。" });
      return;
    }
    try {
      // 用 spawn 而非 execFile：detached 模式下 execFile 会缓冲输出，
      // 而游戏进程不会退出，导致回调永不触发。
      const child = spawn(exePath, [], {
        cwd: dirname(exePath),
        detached: true,
        stdio: "ignore",
        windowsHide: false
      });
      child.unref();
      child.on("error", (err) => {
        resolve({ ok: false, message: `启动失败：${err.message}` });
      });
      // 给一个极短的窗口让明显错误冒出来，正常情况直接返回成功
      setTimeout(() => resolve({ ok: true, message: "已启动游戏，请稍候…" }), 600);
    } catch (err) {
      resolve({ ok: false, message: `启动失败：${(err as Error).message}` });
    }
  });
}
