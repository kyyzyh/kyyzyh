// 诊断：哪个文件失败、JSON.parse 为何失败
//
// 存档路径不硬编码：用 saveedit.locateSaveRoot(os.homedir()) 动态定位，
// 再找第一个含 .cache 的槽目录；本机没有存档时打印提示并正常退出（exit 0）。
// 允许用第一个参数指定槽目录（相对存档根，或绝对路径）。
const esbuild = require("esbuild");
const fs = require("fs");
const os = require("os");
const path = require("path");

function load(file) {
  const r = esbuild.buildSync({
    entryPoints: [file], bundle: true, platform: "node", format: "cjs", write: false, external: ["electron"]
  });
  const mod = { exports: {} };
  new Function("require", "module", "exports", r.outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports;
}

/** 找到第一个含 .cache 文件的存档槽目录；找不到返回 "" */
function findSlotWithCache(saveRoot) {
  if (!saveRoot || !fs.existsSync(saveRoot)) return "";
  let entries;
  try {
    entries = fs.readdirSync(saveRoot, { withFileTypes: true });
  } catch {
    return "";
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (!/^\d+_[A-Za-z0-9]+$/.test(e.name)) continue;
    const dir = path.join(saveRoot, e.name);
    try {
      if (fs.readdirSync(dir).some((f) => f.endsWith(".cache"))) return dir;
    } catch {
      continue;
    }
  }
  return "";
}

const c = load("electron/savecodec.ts");
// 存档根定位逻辑在 saveedit.ts（savecodec 只管编解码），单独加载它
const se = load("electron/saveedit.ts");

let saveRoot = "";
try {
  saveRoot = se.locateSaveRoot(os.homedir());
} catch {
  saveRoot = "";
}

// 参数优先：绝对路径直接用，否则当作存档根下的槽名
const arg = process.argv[2];
const DIR = arg ? (path.isAbsolute(arg) ? arg : path.join(saveRoot, arg)) : findSlotWithCache(saveRoot);

if (!DIR || !fs.existsSync(DIR)) {
  console.log("本机未找到含 .cache 的存档槽，跳过诊断。");
  console.log(`  存档根: ${saveRoot || "(定位失败)"}`);
  console.log("  可显式指定: node scripts/diag-savecodec.cjs <槽目录>");
  process.exit(0);
}

console.log(`诊断目录: ${DIR}`);

console.log("=== 逐文件诊断 ===");
const cacheFiles = fs.readdirSync(DIR).filter((x) => x.endsWith(".cache"));
for (const f of cacheFiles) {
  const buf = fs.readFileSync(path.join(DIR, f));
  let step = "read";
  try {
    step = "header";
    const enc = c.isEncryptedCache(buf);
    step = "decrypt";
    const txt = c.decryptCache(buf);
    step = "parse";
    const j = c.parseJsonSafe(txt);
    step = "stringify";
    const s = c.stringifyJsonSafe(j);
    step = "reparse";
    JSON.parse(s);
    console.log(`OK   ${f.padEnd(42)} ${String(buf.length).padStart(8)}B`);
  } catch (e) {
    console.log(`FAIL ${f.padEnd(42)} 在 ${step} 失败: ${e.message.slice(0, 120)}`);
  }
}

// 找带 worldDay 的世界文件作为单点排查样本；找不到就退到第一个 .cache
function pickWorldFile(files) {
  for (const f of files) {
    try {
      const j = c.parseJsonSafe(c.decryptCache(fs.readFileSync(path.join(DIR, f))));
      if (j && typeof j === "object" && "worldDay" in j) return f;
    } catch {
      continue;
    }
  }
  return files[0];
}

console.log("\n=== parseJsonSafe 单点排查（world 文件） ===");
if (cacheFiles.length === 0) {
  console.log("该槽目录下没有 .cache 文件，跳过。");
  process.exit(0);
}

const wf = path.join(DIR, pickWorldFile(cacheFiles));
console.log("样本文件:", path.basename(wf));
const txt = c.decryptCache(fs.readFileSync(wf));
console.log("原文长度:", txt.length);
console.log(
  "原文是否可被原生 JSON.parse 解析:",
  (() => {
    try {
      JSON.parse(txt);
      return true;
    } catch (e) {
      return "否: " + e.message.slice(0, 80);
    }
  })()
);
const parsed = c.parseJsonSafe(txt);
console.log("parseJsonSafe 是否成功:", Boolean(parsed));
const str = c.stringifyJsonSafe(parsed);
console.log("序列化长度:", str.length);
console.log(
  "序列化是否可被原生解析:",
  (() => {
    try {
      JSON.parse(str);
      return true;
    } catch (e) {
      return "否: " + e.message.slice(0, 200);
    }
  })()
);
