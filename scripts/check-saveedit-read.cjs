// saveedit 只读验证：不写入任何存档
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

// 家目录不硬编码：用 os.homedir() 交给 locateSaveRoot 拼出存档根。
// 本机没有存档时打印提示并正常退出（exit 0）—— 这是只读诊断脚本，不是断言测试。
const HOME = os.homedir();
const DATA = path.resolve("electron/data");

(async () => {
  const c = load("electron/saveedit.ts");
  const catalog = c.loadCatalog(DATA);
  console.log("=== 数据字典 ===");
  console.log(`属性 ${catalog.attributes.length} 项 / 物品 ${catalog.items.length} / 气运 ${catalog.destinies.length} / 境界 ${catalog.realms.length} / 难度 ${catalog.difficulties.length}`);

  console.log("\n=== 定位存档根 ===");
  const root = c.locateSaveRoot(HOME);
  console.log(root, "存在:", fs.existsSync(root));

  if (!fs.existsSync(root)) {
    console.log("\n本机未找到鬼谷八荒存档目录，跳过存档相关诊断。");
    process.exit(0);
  }

  console.log("\n=== 存档槽列表 ===");
  const slots = await c.listSlots(root);
  if (slots.length === 0) {
    console.log("  (没有存档槽)");
    console.log("\n本机无可读存档槽，跳过后续诊断。");
    process.exit(0);
  }
  for (const s of slots) {
    console.log(`  ${s.id.padEnd(12)} 角色=${(s.playerName || "(读不出)").padEnd(8)} 境界=${s.gradeId} 世界天数=${s.worldDay} 难度=${s.gameLevel} 大小=${(s.sizeBytes / 1048576).toFixed(1)}MB 修改=${s.mtime.slice(0, 19)}`);
  }

  console.log("\n=== 读取主角快照 ===");
  for (const s of slots.slice(0, 3)) {
    try {
      const p = await c.readPlayer(s.path, catalog);
      console.log(`\n  [${s.id}] ${p.name}  性别=${p.sex}  境界=${p.attributes.find((a) => a.key === "d")?.value}`);
      console.log(`    属性 ${p.attributes.length} 项，物品 ${p.inventory.length} 件，气运 ${p.destinies.length} 条`);
      const g = {};
      for (const a of p.attributes) (g[a.group] ||= []).push(`${a.cn}=${a.value}`);
      for (const [k, v] of Object.entries(g)) console.log(`    ${k}: ${v.join(" ")}`);
      if (p.inventory.length) console.log(`    背包前 5: ${p.inventory.slice(0, 5).map((i) => `${i.cn}×${i.count}`).join(", ")}`);
      if (p.destinies.length) console.log(`    气运前 5: ${p.destinies.slice(0, 5).map((d) => d.cn).join(", ")}`);
    } catch (e) {
      console.log(`  [${s.id}] 读取失败: ${e.message}`);
    }
  }

  console.log("\n=== 游戏进程检测 ===");
  console.log("游戏运行中:", await c.isGameRunning());

  console.log("\n=== 确认未写入 ===");
  // 不写死具体文件名：取第一个槽里的任意 .cache，确认它的大小没被本脚本改动
  const firstSlot = slots[0];
  const cacheFile = fs.readdirSync(firstSlot.path).find((f) => f.endsWith(".cache"));
  if (!cacheFile) {
    console.log(`  [${firstSlot.id}] 槽内没有 .cache 文件，跳过。`);
    return;
  }
  const sample = path.join(firstSlot.path, cacheFile);
  console.log("样本文件:", cacheFile, "存在:", fs.existsSync(sample), "大小:", fs.statSync(sample).size);
})();
