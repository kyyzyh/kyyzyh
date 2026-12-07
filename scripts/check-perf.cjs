/**
 * 加载性能自检：并发池 / 目录签名 / 缓存语义 / scanMods 集成。
 *
 * 关键点：这里测的是 electron/core.ts 里**真实导出**的 mapPool / dirSignature /
 * walkStats / scanMods，而不是脚本里手抄的副本 —— 抄一份副本会让测试在实现
 * 被改坏时照样通过，等于假覆盖。
 *
 * scanMods 的集成测试用临时仿真目录，不触碰真实游戏目录。
 */
const path = require("node:path");
const fsp = require("node:fs/promises");
const os = require("node:os");
const { buildSync } = require("esbuild");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? `  ${detail}` : ""}`);
}

function loadCore() {
  const outFile = path.join(os.tmpdir(), `guigu-perf-core-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.cjs`);
  buildSync({
    entryPoints: [path.join(__dirname, "..", "electron", "core.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outFile,
    logLevel: "silent"
  });
  const mod = require(outFile);
  return { mod, outFile };
}

/** 造一个带 cache / 可选预览图的 mod 目录 */
async function makeMod(root, name, opts = {}) {
  const dir = path.join(root, name);
  await fsp.mkdir(dir, { recursive: true });
  if (opts.cache !== false) await fsp.writeFile(path.join(dir, "ModExportData.cache"), "fake-cache-" + name);
  if (opts.preview) {
    await fsp.writeFile(
      path.join(dir, "ModProjectPreview.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
  }
  if (opts.encryptedPreview) {
    await fsp.writeFile(path.join(dir, "ModProjectPreview.png"), "1b8bg-/%ePe]P[-/921CG");
  }
  await fsp.mkdir(path.join(dir, "ModExcel"), { recursive: true });
  await fsp.writeFile(path.join(dir, "ModExcel", "ItemProps.json"), "{}");
  return dir;
}

(async () => {
  const { mod: core, outFile } = loadCore();

  /* ---------------- 0. 被测函数确实来自 core.ts ---------------- */
  console.log("== [0] 被测对象是真实实现 ==");
  check("core 导出了 mapPool", typeof core.mapPool === "function");
  check("core 导出了 dirSignature", typeof core.dirSignature === "function");
  check("core 导出了 walkStats", typeof core.walkStats === "function");
  check("core 导出了 scanMods", typeof core.scanMods === "function");
  {
    const src = await fsp.readFile(path.join(__dirname, "..", "electron", "core.ts"), "utf-8");
    check("dirSignature 在源码里是 export", /export async function dirSignature/.test(src));
    check("effectiveDisplayName 在源码里是 export", /export function effectiveDisplayName/.test(src));
  }

  /* ---------------- 1. mapPool ---------------- */
  console.log("\n== [1] mapPool 并发池 ==");
  const items = Array.from({ length: 50 }, (_, i) => i);
  const r = await core.mapPool(items, 8, async (x) => {
    await new Promise((res) => setTimeout(res, (x % 7) + 1));
    return x * 2;
  });
  check("结果顺序与输入一致", r.every((v, i) => v === i * 2));
  check("不丢项", r.length === 50 && r.every((v) => v !== undefined));

  let active = 0;
  let peak = 0;
  await core.mapPool(items, 8, async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((res) => setTimeout(res, 5));
    active--;
  });
  check("并发峰值不超过 limit", peak <= 8, `peak=${peak}`);
  check("并发确实生效（峰值 > 1）", peak > 1, `peak=${peak}`);

  const empty = await core.mapPool([], 8, async (x) => x);
  check("空数组不炸", Array.isArray(empty) && empty.length === 0);

  const one = await core.mapPool([7], 8, async (x) => x + 1);
  check("单项正确", one.length === 1 && one[0] === 8);

  let threw = false;
  try {
    await core.mapPool([1, 2, 3], 2, async (x) => {
      if (x === 2) throw new Error("boom");
      return x;
    });
  } catch {
    threw = true;
  }
  check("任务抛错会向上传播", threw);

  const idx = await core.mapPool(["a", "b", "c"], 2, async (x, i) => `${x}${i}`);
  check("fn 收到正确的 index", idx.join(",") === "a0,b1,c2", idx.join(","));

  const big = await core.mapPool(Array.from({ length: 200 }, (_, i) => i), 8, async (x) => x);
  check("200 项也不丢不乱", big.length === 200 && big.every((v, i) => v === i));

  /* ---------------- 2. dirSignature ---------------- */
  console.log("\n== [2] dirSignature 目录签名 ==");
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "sigtest-"));
  await fsp.writeFile(path.join(tmp, "a.txt"), "hello");
  await fsp.mkdir(path.join(tmp, "sub"));
  await fsp.writeFile(path.join(tmp, "sub", "b.txt"), "world!!");

  const s1 = await core.walkStats(tmp);
  const sig1 = await core.dirSignature(tmp);
  check("冷启动统计正确", s1.fileCount === 2, `files=${s1.fileCount}`);

  const sig2 = await core.dirSignature(tmp);
  check("未改动时 sig 稳定（缓存可命中）", sig1 === sig2, `${sig1} vs ${sig2}`);

  // 改深层文件内容（顶层 mtime 不变的最坏情况）—— 深度 1 签名会漏判
  await new Promise((res) => setTimeout(res, 1100));
  await fsp.writeFile(path.join(tmp, "sub", "b.txt"), "CHANGED CONTENT");
  const sig3 = await core.dirSignature(tmp);
  const statsAfter = await core.walkStats(tmp);
  console.log(`  深层改动后 sig: ${sig2} -> ${sig3}（${sig2 === sig3 ? "未变" : "已变"}）`);
  console.log(`  实际大小: ${s1.sizeBytes} -> ${statsAfter.sizeBytes}`);
  check("深层改动：sig 变了则缓存正确失效", sig2 !== sig3, sig2 === sig3 ? "sig 未变（漏判！）" : "sig 已变");

  await new Promise((res) => setTimeout(res, 1100));
  await fsp.writeFile(path.join(tmp, "a.txt"), "hello world");
  const sig4 = await core.dirSignature(tmp);
  check("顶层改动 sig 必变", sig3 !== sig4, `${sig3} -> ${sig4}`);

  await new Promise((res) => setTimeout(res, 1100));
  await fsp.writeFile(path.join(tmp, "c.txt"), "new");
  const sig5 = await core.dirSignature(tmp);
  check("新增顶层条目 sig 必变", sig4 !== sig5, `${sig4} -> ${sig5}`);

  await new Promise((res) => setTimeout(res, 1100));
  await fsp.rm(path.join(tmp, "c.txt"));
  const sig6 = await core.dirSignature(tmp);
  check("删除顶层条目 sig 必变", sig5 !== sig6, `${sig5} -> ${sig6}`);

  await new Promise((res) => setTimeout(res, 1100));
  await fsp.mkdir(path.join(tmp, "sub2"));
  await fsp.writeFile(path.join(tmp, "sub2", "x.txt"), "x");
  const sig7 = await core.dirSignature(tmp);
  check("新增顶层子目录 sig 必变", sig6 !== sig7, `${sig6} -> ${sig7}`);

  // 顶层目录内新增条目（深度 2 覆盖范围）
  await new Promise((res) => setTimeout(res, 1100));
  await fsp.writeFile(path.join(tmp, "sub", "new-in-sub.txt"), "y");
  const sig8 = await core.dirSignature(tmp);
  check("顶层子目录内新增条目 sig 必变（深度 2 覆盖）", sig7 !== sig8, `${sig7} -> ${sig8}`);

  const sigNone = await core.dirSignature(path.join(tmp, "nope"));
  check("不存在的目录返回空串（不写缓存）", sigNone === "", JSON.stringify(sigNone));

  // 传入文件路径：readdir 会失败 → 返回空串。
  // 这是**正确**的保守行为：非空签名会让 scanMods 把「0 文件 / 0 字节」当成有效结果
  // 永久缓存下来。所以这里钉住「必须是空串」，而不是「非空」。
  const sigFile = await core.dirSignature(path.join(tmp, "a.txt"));
  check("传入文件路径返回空串（不可缓存，避免缓存脏统计）", sigFile === "", JSON.stringify(sigFile));

  await fsp.rm(tmp, { recursive: true, force: true });

  /* ---------------- 3. walkStats ---------------- */
  console.log("\n== [3] walkStats 统计 ==");
  const wtmp = await fsp.mkdtemp(path.join(os.tmpdir(), "walktest-"));
  await fsp.writeFile(path.join(wtmp, "f1"), "12345");
  await fsp.mkdir(path.join(wtmp, "d1", "d2"), { recursive: true });
  await fsp.writeFile(path.join(wtmp, "d1", "d2", "f2"), "1234567890");
  const w1 = await core.walkStats(wtmp);
  check("文件数正确", w1.fileCount === 2, `files=${w1.fileCount}`);
  check("字节数正确", w1.sizeBytes === 15, `bytes=${w1.sizeBytes}`);
  const wNone = await core.walkStats(path.join(wtmp, "nope"));
  check("不存在目录返回 0", wNone.fileCount === 0 && wNone.sizeBytes === 0);
  await fsp.rm(wtmp, { recursive: true, force: true });

  /* ---------------- 4. scanMods 集成：缓存语义 ---------------- */
  console.log("\n== [4] scanMods 缓存语义（真实实现 + 临时目录） ==");
  const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), "scanmod-"));
  const gamePath = path.join(sandbox, "game");
  const modDir = path.join(gamePath, "ModExportData");
  await fsp.mkdir(modDir, { recursive: true });
  await fsp.writeFile(path.join(gamePath, "guigubahuang.exe"), "x");

  await makeMod(modDir, "Mod_AAAA");
  await makeMod(modDir, "Mod_BBBB", { preview: true });
  await makeMod(modDir, "Mod_CCCC", { encryptedPreview: true });

  const state = core.createDefaultState();
  state.config.gamePath = gamePath;
  state.config.libraryPath = path.join(gamePath, "ModLibrary");

  const first = await core.scanMods(state);
  check("扫描到 3 个 mod", first.length === 3, `实际 ${first.length}`);
  check("全部已启用", first.every((m) => m.enabled));
  check("体积统计非零", first.every((m) => m.sizeBytes > 0));
  check("真 PNG 被识别", first.find((m) => m.folderName === "Mod_BBBB")?.hasPreview === true);
  check("加密图不算预览图", first.find((m) => m.folderName === "Mod_CCCC")?.hasPreview === false);
  check("全部有 cache 文件", first.every((m) => m.hasCache === true));

  // 首次扫描后缓存应已写入
  check("sizeCache 已写入 3 条", Object.keys(state.sizeCache || {}).length === 3, `${Object.keys(state.sizeCache || {}).length} 条`);
  check("previewCache 已写入 3 条", Object.keys(state.previewCache || {}).length === 3, `${Object.keys(state.previewCache || {}).length} 条`);

  // 第二次扫描：未改动 → 结果必须完全一致
  const second = await core.scanMods(state);
  const norm = (list) => list.map((m) => ({ f: m.folderName, n: m.fileCount, b: m.sizeBytes, p: m.hasPreview, c: m.hasCache }));
  check(
    "二次扫描结果与首次一致（缓存命中不改变语义）",
    JSON.stringify(norm(first)) === JSON.stringify(norm(second)),
    JSON.stringify(norm(second))
  );

  // 缓存被篡改 → 结果必须回到真实值（缓存只是加速，不能决定语义）
  for (const key of Object.keys(state.sizeCache)) {
    state.sizeCache[key] = { sig: state.sizeCache[key].sig, fileCount: 99999, sizeBytes: 123456789 };
  }
  for (const key of Object.keys(state.previewCache)) {
    state.previewCache[key] = { sig: state.previewCache[key].sig, hasPreview: true };
  }
  const third = await core.scanMods(state);
  check(
    "sig 命中时信任缓存（加速语义成立）",
    third.some((m) => m.fileCount === 99999),
    "若为 false 说明 sig 未命中，缓存被重算"
  );

  // sig 改坏 → 缓存失效，回到真实统计
  for (const key of Object.keys(state.sizeCache)) {
    state.sizeCache[key].sig = "broken-sig";
  }
  for (const key of Object.keys(state.previewCache)) {
    state.previewCache[key].sig = "broken-sig";
  }
  const fourth = await core.scanMods(state);
  check("sig 失效后重新统计（不返回脏数据）", fourth.every((m) => m.fileCount !== 99999), JSON.stringify(norm(fourth)));
  check(
    "重新统计后与首次一致",
    JSON.stringify(norm(first)) === JSON.stringify(norm(fourth)),
    JSON.stringify(norm(fourth))
  );
  check("加密图仍未被误判为预览图", fourth.find((m) => m.folderName === "Mod_CCCC")?.hasPreview === false);

  // hasCache 必须始终实测，不走缓存
  await fsp.rm(path.join(modDir, "Mod_AAAA", "ModExportData.cache"));
  const fifth = await core.scanMods(state);
  check("删除 cache 文件后 hasCache 立即反映（不缓存）", fifth.find((m) => m.folderName === "Mod_AAAA")?.hasCache === false);

  // 目录消失 → 缓存项被清理
  await fsp.rm(path.join(modDir, "Mod_BBBB"), { recursive: true, force: true });
  const sixth = await core.scanMods(state);
  check("目录删除后不再出现在列表", sixth.length === 2, `实际 ${sixth.length}`);
  check("sizeCache 清理了失效项", Object.keys(state.sizeCache || {}).length === 2, `${Object.keys(state.sizeCache || {}).length} 条`);
  check("previewCache 清理了失效项", Object.keys(state.previewCache || {}).length === 2, `${Object.keys(state.previewCache || {}).length} 条`);

  // 真实改动后 sig 变化 → 体积更新
  await new Promise((res) => setTimeout(res, 1100));
  await fsp.writeFile(path.join(modDir, "Mod_AAAA", "big.bin"), Buffer.alloc(4096, 1));
  const seventh = await core.scanMods(state);
  const aaaa = seventh.find((m) => m.folderName === "Mod_AAAA");
  check("新增文件后体积正确增加", aaaa && aaaa.sizeBytes >= 4096, `${aaaa?.sizeBytes}`);
  check("新增文件后文件数 +1", aaaa && aaaa.fileCount === fifth.find((m) => m.folderName === "Mod_AAAA").fileCount + 1);

  // gamePath 为空
  const blank = core.createDefaultState();
  const none = await core.scanMods(blank);
  check("gamePath 为空返回空数组", Array.isArray(none) && none.length === 0);

  // 并发下的顺序稳定性
  const manyDir = path.join(sandbox, "game2", "ModExportData");
  await fsp.mkdir(manyDir, { recursive: true });
  for (let i = 0; i < 40; i++) {
    await makeMod(manyDir, `Mod_${String(i).padStart(3, "0")}`);
  }
  const state2 = core.createDefaultState();
  state2.config.gamePath = path.join(sandbox, "game2");
  state2.config.libraryPath = path.join(sandbox, "game2", "ModLibrary");
  const many1 = await core.scanMods(state2);
  const many2 = await core.scanMods(state2);
  check("40 个 mod 全部扫到", many1.length === 40, `实际 ${many1.length}`);
  check("两次扫描顺序稳定", JSON.stringify(many1.map((m) => m.folderName)) === JSON.stringify(many2.map((m) => m.folderName)));
  check("统计结果一致", JSON.stringify(norm(many1)) === JSON.stringify(norm(many2)));

  await fsp.rm(sandbox, { recursive: true, force: true });
  try {
    await fsp.rm(outFile, { force: true });
  } catch {}

  const failed = results.filter((r) => !r.ok);
  console.log(`\n===== ${results.length - failed.length}/${results.length} 通过 =====`);
  if (failed.length) {
    console.log("失败项：");
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? `  ${f.detail}` : ""}`);
  }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("自检异常：", e);
  process.exit(1);
});
