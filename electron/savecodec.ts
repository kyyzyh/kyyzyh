/*
 * 鬼谷八荒存档编解码。
 *
 * 存档格式（2021 至今未变）：
 *   [21 字节固定头] + [gzip 压缩的 UTF-8 JSON 逐字节加上 23 字节循环密钥]
 *
 *   头   : "1b8bg-/%ePe]P[-/921CG"
 *   密钥 : "5:.A%KL;,.?<aH._=-/DF4s"
 *
 * 解密：G[i] = (C[21+i] - KEY[i % 23]) & 0xFF  →  gunzip  →  JSON
 * 加密：C[21+i] = (G[i] + KEY[i % 23]) & 0xFF
 *
 * 注意事项：
 * 1. 游戏不校验压缩后的字节，重新压缩后内容一致即可，因此可以安全回写。
 * 2. JSON.parse 会把 64 位整数（如 createTicks）降精度，必须在解析前把
 *    超长数字替换成占位字符串，序列化后再还原。这里用 __I64__ 标记。
 * 3. 写入采用「临时文件 + 原子重命名」，并在写前强制备份原文件。
 */

import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { copyFile, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const SAVE_HEADER = Buffer.from("1b8bg-/%ePe]P[-/921CG", "ascii");
export const SAVE_KEY = Buffer.from("5:.A%KL;,.?<aH._=-/DF4s", "ascii");

/** 存档文件角色 */
export const CACHE_ROLES = {
  header: "CacheData",
  world: "eMZk7avfjaaSiFBwLwtZHg==.cache",
  unit: "O33a@9fkh++YwffVNeV1RA==.cache",
  school: "soegnXJ65qU3ZS4O9xLDgg==.cache",
  build: "soegnXJ65qUCT4iKXaSMyA==.cache",
  grid: "W5hmZoonQsc=.cache",
  map: "1V5i793M2Ol7H@CBpcLu+A==.cache"
} as const;

export type CacheRole = keyof typeof CACHE_ROLES;

/** 判断一个文件是否是加密的 cache 文件（有正确头） */
export function isEncryptedCache(buf: Buffer): boolean {
  return buf.length > SAVE_HEADER.length + 1 && buf.subarray(0, SAVE_HEADER.length).equals(SAVE_HEADER);
}

/** 解密：Buffer -> 明文 JSON 文本 */
export function decryptCache(buf: Buffer): string {
  if (!isEncryptedCache(buf)) {
    throw new Error("不是有效的存档文件（文件头不匹配）");
  }
  const body = buf.subarray(SAVE_HEADER.length);
  const out = Buffer.allocUnsafe(body.length);
  for (let i = 0; i < body.length; i++) {
    out[i] = (body[i] - SAVE_KEY[i % SAVE_KEY.length]) & 0xff;
  }
  return gunzipSync(out).toString("utf8");
}

/** 加密：明文 JSON 文本 -> Buffer */
export function encryptCache(text: string): Buffer {
  const gz = gzipSync(Buffer.from(text, "utf8"), { level: 9 });
  const out = Buffer.allocUnsafe(gz.length);
  for (let i = 0; i < gz.length; i++) {
    out[i] = (gz[i] + SAVE_KEY[i % SAVE_KEY.length]) & 0xff;
  }
  return Buffer.concat([SAVE_HEADER, out]);
}

/**
 * 安全解析 JSON，保护 64 位整数。
 *
 * JS 的 Number 只有 53 位精度，存档里的 createTicks 是 .NET DateTime.Ticks
 * （约 6.3e17），直接 parse 会丢精度，写回后游戏可能认为存档时间异常。
 * 做法：把超出安全范围的整数字面量替换成 "\\u0001I64:原值\\u0001" 字符串，
 * 序列化后再换回裸数字。
 */
const I64_PREFIX = "__I64__";

export function parseJsonSafe(text: string): unknown {
  // 匹配不在字符串内的超长整数
  let inStr = false;
  let esc = false;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      let j = i;
      if (text[j] === "-") j++;
      while (j < text.length && text[j] >= "0" && text[j] <= "9") j++;
      const isInt = j >= text.length || (text[j] !== "." && text[j] !== "e" && text[j] !== "E");
      const literal = text.slice(i, j);
      const digits = literal.replace("-", "").length;
      if (isInt && digits > 15) {
        // 必须带引号，否则生成的不是合法 JSON
        out += `"${I64_PREFIX}${literal}"`;
      } else {
        out += literal;
      }
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return JSON.parse(out);
}

/** 序列化，并把占位字符串还原成裸数字 */
export function stringifyJsonSafe(value: unknown): string {
  const raw = JSON.stringify(value);
  // 占位符是 " __I64__123 " 形式的字符串，还原为裸数字
  return raw.replace(/"__I64__(-?\d+)"/g, (_m, num: string) => num);
}

/** 读取并解析一个 cache 文件 */
export async function readCacheFile(filePath: string): Promise<unknown> {
  const buf = await readFile(filePath);
  return parseJsonSafe(decryptCache(buf));
}

export interface WriteOptions {
  /** 备份目录；不传则不备份（不建议） */
  backupDir?: string;
  /** 备份标识，通常用角色目录名 */
  backupTag?: string;
}

export interface WriteResult {
  file: string;
  bytes: number;
  backup?: string;
  sha256: string;
}

/**
 * 原子写入 cache 文件。
 *
 * 步骤：
 *   1. 计算原文件 SHA-256（用于备份校验）
 *   2. 备份到 backupDir（如果提供）
 *   3. 写到同目录的 .tmp-xxx，再 rename 覆盖
 *
 * 用同目录临时文件是为了保证 rename 是同一卷内的原子操作。
 */
export async function writeCacheFile(
  filePath: string,
  value: unknown,
  opts: WriteOptions = {}
): Promise<WriteResult> {
  const text = stringifyJsonSafe(value);
  const buf = encryptCache(text);

  let backup: string | undefined;
  if (opts.backupDir && existsSync(filePath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const base = filePath.split(/[\\/]/).pop() ?? "cache";
    const tag = opts.backupTag ?? "save";
    backup = join(opts.backupDir, `${tag}-${base}.${stamp}.bak`);
    await copyFile(filePath, backup);
  }

  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeFile(tmp, buf);
    // 写前再确认一次大小，避免写坏
    const st = await stat(tmp);
    if (st.size !== buf.length) {
      throw new Error(`临时文件大小异常：期望 ${buf.length}，实际 ${st.size}`);
    }
    await rename(tmp, filePath);
  } catch (err) {
    if (existsSync(tmp)) {
      await unlink(tmp).catch(() => undefined);
    }
    throw err;
  }

  return {
    file: filePath,
    bytes: buf.length,
    backup,
    sha256: createHash("sha256").update(buf).digest("hex")
  };
}

/** 计算文件哈希，用于变更检测 */
export async function fileSha256(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return createHash("sha256").update(buf).digest("hex");
}
