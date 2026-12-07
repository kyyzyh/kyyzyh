/**
 * savecodec 自检：解密 / 往返 / int64 / 原子写入。
 *
 * 两类用例：
 * A. 纯函数（头长度、密钥长度、int64 精度、非法输入拒绝）—— 不依赖任何存档，
 *    任何机器都必须跑过。这几项是编解码正确性的底线。
 * B. 真实存档往返（解密全部 .cache、加解密往返、原子写入、原文件未变）——
 *    需要本机存在鬼谷八荒存档。
 *
 * 存档根不硬编码：用 saveedit.locateSaveRoot(os.homedir()) 动态定位，
 * 找不到时把 B 组标记 SKIP 并正常退出 —— 换机器/没玩过游戏不该让整组崩掉。
 * 这也修正了原脚本写死 "C:/Users/zyh18/..." 的问题。
 */
const esbuild = require("esbuild");
const fs = require("fs");
const os = require("os");
const path = require("path");

function load(file) {
  const r = esbuild.buildSync({
    entryPoints: [file],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    external: ["electron"]
  });
  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", "__filename", "__dirname", r.outputFiles[0].text);
  fn(require, mod, mod.exports, file, path.dirname(path.resolve(file)));
  return mod.exports;
}

let pass = 0;
let fail = 0;
let skip = 0;
function t(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}` + (extra ? ` — ${extra}` : ""));
  } else {
    fail++;
    console.log(`  FAIL  ${name}` + (extra ? ` — ${extra}` : ""));
  }
}
function sk(name, why) {
  skip++;
  console.log(`  SKIP  ${name}${why ? ` — ${why}` : ""}`);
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

(async () => {
  const c = load("electron/savecodec.ts");
  // 存档根定位逻辑在 saveedit.ts（savecodec 只管编解码），单独加载它
  const se = load("electron/saveedit.ts");

  /* ---------------- A. 纯函数（必须始终通过） ---------------- */
  console.log("=== 1. 头与密钥常量 ===");
  t("头部 21 字节", c.SAVE_HEADER.length === 21);
  t("密钥 23 字节", c.SAVE_KEY.length === 23);

  console.log("\n=== 2. int64 精度保护 ===");
  const big = "638877903926832518";
  const p = c.parseJsonSafe(`{"createTicks":${big},"small":42,"str":"x${big}"}`);
  t("大整数未被降精度", String(p.createTicks).includes(big), `读到 ${String(p.createTicks).slice(0, 12)}…`);
  t("小整数正常", p.small === 42);
  t("字符串内数字不受影响", p.str === `x${big}`);
  const back = c.stringifyJsonSafe(p);
  t("序列化还原为裸数字", back.includes(`"createTicks":${big}`), back.slice(0, 60));

  const neg = c.parseJsonSafe(`{"neg":-9223372036854775808,"zero":0}`);
  t("最小 int64 不丢精度", String(neg.neg).includes("9223372036854775808"), String(neg.neg));
  t("零正常", neg.zero === 0);

  console.log("\n=== 3. 非法输入拒绝 ===");
  let rejected = false;
  try {
    c.decryptCache(Buffer.from("hello world this is not a save"));
  } catch {
    rejected = true;
  }
  t("错误文件头被拒绝", rejected);

  let rejectedEmpty = false;
  try {
    c.decryptCache(Buffer.alloc(0));
  } catch {
    rejectedEmpty = true;
  }
  t("空 Buffer 被拒绝", rejectedEmpty);

  let rejectedShort = false;
  try {
    c.decryptCache(c.SAVE_HEADER); // 只有头、没有正文
  } catch {
    rejectedShort = true;
  }
  t("只有头没有正文被拒绝", rejectedShort);

  /* ---------------- B. 真实存档（可能 SKIP） ---------------- */
  console.log("\n=== 4. 定位存档 ===");
  let saveRoot = "";
  try {
    saveRoot = se.locateSaveRoot(os.homedir());
  } catch {
    saveRoot = "";
  }
  const slotDir = findSlotWithCache(saveRoot);
  console.log(`  存档根: ${saveRoot || "(定位失败)"}`);
  console.log(`  槽目录: ${slotDir || "(无含 .cache 的槽)"}`);

  if (!slotDir) {
    sk("解密全部存档文件", "本机无可用存档");
    sk("加解密往返一致", "本机无可用存档");
    sk("worldDay / playerUnitID 保留", "本机无可用存档");
    sk("原子写入往返", "本机无可用存档");
    sk("生成备份 / sha256 / 无残留临时文件", "本机无可用存档");
    sk("真实存档未被改动", "本机无可用存档");
  } else {
    console.log("\n=== 5. 解密全部存档文件 ===");
    const files = fs.readdirSync(slotDir).filter((x) => x.endsWith(".cache"));
    let okCount = 0;
    for (const f of files) {
      try {
        const buf = fs.readFileSync(path.join(slotDir, f));
        const j = c.parseJsonSafe(c.decryptCache(buf));
        if (j && typeof j === "object") okCount++;
      } catch {
        /* 计入失败 */
      }
    }
    t(`解密 ${files.length} 个文件`, files.length > 0 && okCount === files.length, `成功 ${okCount}`);

    console.log("\n=== 6. 加解密往返一致 ===");
    const sample = files[0];
    const orig = fs.readFileSync(path.join(slotDir, sample));
    const j1 = c.parseJsonSafe(c.decryptCache(orig));
    const re = c.encryptCache(c.stringifyJsonSafe(j1));
    const j2 = c.parseJsonSafe(c.decryptCache(re));
    t("往返后数据一致", JSON.stringify(j1) === JSON.stringify(j2));
    t("加密结果带正确头", c.isEncryptedCache(re));
    if ("worldDay" in j1) t("worldDay 保留", j2.worldDay === j1.worldDay, `worldDay=${j2.worldDay}`);
    if ("playerUnitID" in j1) t("playerUnitID 保留", j2.playerUnitID === j1.playerUnitID, `${j2.playerUnitID}`);

    console.log("\n=== 7. 原子写入往返（临时副本） ===");
    const tmpFile = path.join(os.tmpdir(), `toi-test-${Date.now()}.cache`);
    fs.copyFileSync(path.join(slotDir, sample), tmpFile);
    const before = c.parseJsonSafe(c.decryptCache(fs.readFileSync(tmpFile)));
    before.worldDay = 999;
    const w = await c.writeCacheFile(tmpFile, before, { backupDir: os.tmpdir(), backupTag: "toitest" });
    const after = c.parseJsonSafe(c.decryptCache(fs.readFileSync(tmpFile)));
    t("写入后值生效", after.worldDay === 999, `worldDay=${after.worldDay}`);
    t("生成了备份", Boolean(w.backup) && fs.existsSync(w.backup), w.backup ? path.basename(w.backup) : "无");
    t("返回 sha256", typeof w.sha256 === "string" && w.sha256.length === 64);
    t(
      "无残留临时文件",
      !fs.readdirSync(os.tmpdir()).some((f) => f.startsWith(path.basename(tmpFile) + ".tmp-"))
    );

    if (w.backup) fs.unlinkSync(w.backup);
    fs.unlinkSync(tmpFile);

    console.log("\n=== 8. 真实存档未被改动 ===");
    const cur = fs.readFileSync(path.join(slotDir, sample));
    t("原文件字节未变", cur.equals(orig));
  }

  console.log(`\n${pass} passed, ${fail} failed${skip ? `, ${skip} skipped` : ""}`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error("自检异常：", e);
  process.exit(1);
});
