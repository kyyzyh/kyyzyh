/**
 * 游戏日志诊断。
 *
 * 数据来源：Unity 把 Player.log 写在
 *   %USERPROFILE%\AppData\LocalLow\guigugame\guigubahuang\Player.log
 * 每次启动覆盖上一份为 Player-prev.log。
 *
 * 实测日志格式（真实样本）：
 *   加载模组：D:\...\ModExportData\3696301173/ModExportData.cache
 * 这一行是判断「游戏实际加载了哪些 mod」的唯一可靠依据 ——
 * 比读目录更可信，因为它反映的是游戏进程真正看到的东西。
 *
 * 其余可诊断项：
 * - 加载失败的 mod（有「加载模组」但后面紧跟异常栈）
 * - 缺失前置（mod 自己打印的前置检查失败提示）
 * - 脚本异常（MelonLoader / C# 异常栈）
 *
 * 本模块只读，不写任何文件。
 */

import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, normalize, sep } from "node:path";

/** 日志所在目录（相对用户目录） */
const LOG_DIR = ["AppData", "LocalLow", "guigugame", "guigubahuang"];

/** 单个日志最多读取的字节数（尾部），避免超大日志吃内存 */
const MAX_READ_BYTES = 8 * 1024 * 1024;

/** 诊断出的单条问题 */
export interface LogIssue {
  /** 严重度 */
  level: "error" | "warn" | "info";
  /** 类别 */
  kind: "load-fail" | "missing-dep" | "exception" | "mod-loaded" | "other";
  /** 一句话标题 */
  title: string;
  /** 详情 */
  detail: string;
  /** 日志中的行号（1 起） */
  line: number;
  /** 关联的 mod 文件夹名（能识别时） */
  folderName?: string;
}

/** 日志诊断结果 */
export interface LogReport {
  /** 日志文件路径（空表示没找到） */
  path: string;
  /** 日志大小（字节） */
  sizeBytes: number;
  /** 修改时间（ms） */
  mtimeMs: number;
  /** 游戏实际加载的 mod 文件夹名（按加载顺序） */
  loadedMods: string[];
  /** 诊断出的问题 */
  issues: LogIssue[];
  /** 扫描的行数 */
  lineCount: number;
  /** 耗时（ms） */
  elapsedMs: number;
  /** 是否因为日志过大只读了尾部 */
  truncated: boolean;
}

/** 定位日志文件；优先 Player.log，其次 Player-prev.log */
export function locateLog(homeDir: string): string {
  const dir = join(homeDir, ...LOG_DIR);
  for (const name of ["Player.log", "Player-prev.log"]) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  return "";
}

/** 从「加载模组：」行里提取文件夹名 */
const LOAD_RE = /加载模组[：:]\s*(.+?)[\\/]([^\\/]+)[\\/]ModExportData\.cache/i;

/** 各种异常的识别规则 */
const PATTERNS: Array<{
  re: RegExp;
  level: LogIssue["level"];
  kind: LogIssue["kind"];
  title: string;
}> = [
  {
    re: /MissingMethodException|TypeLoadException|MissingFieldException/i,
    level: "error",
    kind: "exception",
    title: "类型/方法缺失异常"
  },
  {
    re: /NullReferenceException/i,
    level: "error",
    kind: "exception",
    title: "空引用异常"
  },
  {
    re: /IndexOutOfRangeException|ArgumentOutOfRangeException/i,
    level: "error",
    kind: "exception",
    title: "数组/参数越界"
  },
  {
    re: /FileNotFoundException|DirectoryNotFoundException/i,
    level: "error",
    kind: "exception",
    title: "文件或目录缺失"
  },
  {
    re: /JsonException|JsonReaderException|解析失败|反序列化失败/i,
    level: "error",
    kind: "exception",
    title: "配置解析失败"
  },
  {
    re: /缺少前置|前置.*未|未找到前置|前置模组|requires?\s+(?:mod|framework)|missing\s+dependenc/i,
    level: "error",
    kind: "missing-dep",
    title: "疑似缺少前置"
  },
  {
    re: /加载失败|载入失败|Load\s*Fail|Failed to load/i,
    level: "error",
    kind: "load-fail",
    title: "加载失败"
  },
  {
    re: /MelonLoader.*(?:error|fail)|Il2Cpp.*(?:error|fail)/i,
    level: "warn",
    kind: "other",
    title: "Mod 加载器警告"
  }
];

/**
 * 从文本里切出有意义的行。
 *
 * Unity 日志里每条 Debug.Log 后面都跟一串 `UnityEngine.Logger:Log(...)`
 * 堆栈行，这些行没有诊断价值，直接跳过可以让结果干净很多。
 */
function isNoise(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^UnityEngine\./.test(t)) return true;
  if (/^System\./.test(t) && /:Invoke\(/.test(t)) return true;
  if (/^\(Filename:/.test(t)) return true;
  return false;
}

/**
 * 解析日志文本。
 *
 * @param text  日志全文
 * @param startLine 该文本第一行在整个文件中的行号（1 起），用于截断时对齐行号
 */
export function parseLog(text: string, startLine = 1): {
  loadedMods: string[];
  issues: LogIssue[];
  lineCount: number;
} {
  const lines = text.split(/\r?\n/);
  const loadedMods: string[] = [];
  const issues: LogIssue[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = startLine + i;

    // 1. 记录已加载 mod
    const load = LOAD_RE.exec(line);
    if (load) {
      const folder = load[2].trim();
      if (folder && !loadedMods.includes(folder)) loadedMods.push(folder);
      continue;
    }

    if (isNoise(line)) continue;

    // 2. 匹配异常/失败模式
    for (const p of PATTERNS) {
      if (!p.re.test(line)) continue;
      // 同一类别同一行内容去重，避免一次崩溃刷出上百条
      const key = `${p.kind}:${line.trim().slice(0, 120)}`;
      if (seen.has(key)) break;
      seen.add(key);
      issues.push({
        level: p.level,
        kind: p.kind,
        title: p.title,
        detail: line.trim().slice(0, 300),
        line: lineNo
      });
      break;
    }
  }

  return { loadedMods, issues, lineCount: lines.length };
}

/** 从路径里推断 mod 文件夹名（用于给问题挂上归属） */
function folderFromPath(p: string): string {
  const parts = normalize(p).split(sep);
  const idx = parts.findIndex((x) => x === "ModExportData" || x === "ModLibrary");
  return idx >= 0 && idx + 1 < parts.length ? parts[idx + 1] : "";
}

/**
 * 读日志并诊断。
 *
 * 超过 MAX_READ_BYTES 时只读尾部 —— 崩溃信息总是在最后。
 */
export async function diagnoseLog(homeDir: string): Promise<LogReport> {
  const started = Date.now();
  const path = locateLog(homeDir);
  const empty: LogReport = {
    path: "",
    sizeBytes: 0,
    mtimeMs: 0,
    loadedMods: [],
    issues: [],
    lineCount: 0,
    elapsedMs: Date.now() - started,
    truncated: false
  };
  if (!path) return empty;

  let sizeBytes = 0;
  let mtimeMs = 0;
  try {
    const st = await stat(path);
    sizeBytes = st.size;
    mtimeMs = st.mtimeMs;
  } catch {
    return empty;
  }

  let text: string;
  let truncated = false;
  let startLine = 1;
  try {
    if (sizeBytes > MAX_READ_BYTES) {
      truncated = true;
      const fh = await readFile(path);
      const buf = fh.subarray(fh.length - MAX_READ_BYTES);
      text = buf.toString("utf8");
      // 丢弃第一行（可能被截断成半个字符）
      const nl = text.indexOf("\n");
      if (nl >= 0) text = text.slice(nl + 1);
      // 估算起始行号：用全文换行数减去尾部换行数
      const totalLines = countLines(fh.toString("utf8"));
      startLine = Math.max(1, totalLines - countLines(text));
    } else {
      text = await readFile(path, "utf8");
    }
  } catch {
    return { ...empty, path, sizeBytes, mtimeMs };
  }

  const parsed = parseLog(text, startLine);

  // 给每个问题尽量挂上 mod 归属：向前找最近的「加载模组」行
  const lines = text.split(/\r?\n/);
  for (const issue of parsed.issues) {
    const localIdx = issue.line - startLine;
    for (let i = localIdx; i >= 0 && i > localIdx - 200; i--) {
      const m = LOAD_RE.exec(lines[i] ?? "");
      if (m) {
        issue.folderName = m[2].trim();
        break;
      }
    }
  }

  // 去重：同一 mod 同一标题只留一条
  const dedup = new Map<string, LogIssue>();
  for (const issue of parsed.issues) {
    const key = `${issue.kind}|${issue.title}|${issue.folderName ?? ""}`;
    if (!dedup.has(key)) dedup.set(key, issue);
  }

  const rank = { error: 0, warn: 1, info: 2 };
  const issues = [...dedup.values()].sort((a, b) => rank[a.level] - rank[b.level] || a.line - b.line);

  return {
    path,
    sizeBytes,
    mtimeMs,
    loadedMods: parsed.loadedMods,
    issues,
    lineCount: parsed.lineCount,
    elapsedMs: Date.now() - started,
    truncated
  };
}

function countLines(s: string): number {
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
}

/** 暴露给外部：从任意路径推断 mod 文件夹名 */
export { folderFromPath };
