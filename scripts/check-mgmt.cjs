/**
 * Mod 管理核心能力验证：顺序模式 / 配置档案 / 备份恢复。
 *
 * 这三块是用户最容易踩坑的地方，也最容易在重构中被改坏：
 * 1. OrderMode 的两种模式语义完全不同 ——
 *    prefix 会真的重命名文件夹（游戏按文件夹名排序加载），none 只改元数据。
 *    如果哪天实现被改成「两种都只改元数据」，加载顺序就会静默失效，
 *    界面上看起来一切正常，进游戏才发现 mod 顺序不对。
 * 2. 配置档案 = 启用状态的快照。保存/应用/删除必须真的搬运目录，
 *    而不只是改 state 里的一个布尔值。
 * 3. 备份恢复必须能把被破坏的状态还原回去。
 *
 * 全部在临时目录里跑，不触碰真实游戏目录。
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
  const outFile = path.join(os.tmpdir(), `guigu-mgmt-core-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.cjs`);
  buildSync({
    entryPoints: [path.join(__dirname, "..", "electron", "core.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outFile,
    logLevel: "silent"
  });
  return { core: require(outFile), outFile };
}

async function makeMod(root, name, opts = {}) {
  const dir = path.join(root, name);
  await fsp.mkdir(dir, { recursive: true });
  if (opts.cache !== false) await fsp.writeFile(path.join(dir, "ModExportData.cache"), "cache-" + name);
  if (opts.preview) {
    await fsp.writeFile(
      path.join(dir, "ModProjectPreview.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
  }
  await fsp.mkdir(path.join(dir, "ModExcel"), { recursive: true });
  await fsp.writeFile(path.join(dir, "ModExcel", "ItemProps.json"), "{}");
  return dir;
}

const listDir = async (p) => {
  try {
    return (await fsp.readdir(p)).sort();
  } catch {
    return [];
  }
};

(async () => {
  const { core, outFile } = loadCore();

  const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), "mgmt-"));
  const gamePath = path.join(sandbox, "game");
  const modDir = path.join(gamePath, "ModExportData");
  const libDir = path.join(gamePath, "ModLibrary");
  const statePath = path.join(sandbox, "state.json");
  await fsp.mkdir(modDir, { recursive: true });
  await fsp.writeFile(path.join(gamePath, "guigubahuang.exe"), "x");

  const state = core.createDefaultState();
  state.config.gamePath = gamePath;
  state.config.libraryPath = libDir;
  const ctx = { state, statePath };

  await makeMod(modDir, "Mod_AAAA");
  await makeMod(modDir, "Mod_BBBB", { preview: true });
  await makeMod(modDir, "Mod_CCCC");

  /* ================= 1. OrderMode: none 只改元数据 ================= */
  console.log("== [1] OrderMode = none（只改元数据，不动文件） ==");
  {
    const before = await listDir(modDir);
    const r = await core.applyOrder(ctx, ["Mod_CCCC", "Mod_AAAA", "Mod_BBBB"], "none");
    check("none 排序成功", r.ok, r.message);

    const after = await listDir(modDir);
    check("游戏目录文件名未变（不重命名）", JSON.stringify(before) === JSON.stringify(after), after.join(","));
    check("没有产生序号前缀", after.every((n) => !/^\d+_/.test(n)), after.join(","));

    const list = await core.scanMods(state);
    check("元数据顺序已更新（CCCC 在最前）", list[0].folderName === "Mod_CCCC", list.map((m) => m.folderName).join(","));
  }

  /* ================= 2. OrderMode: prefix 真的重命名 ================= */
  console.log("\n== [2] OrderMode = prefix（真的重命名文件夹） ==");
  {
    const order = ["Mod_BBBB", "Mod_CCCC", "Mod_AAAA"];
    const r = await core.applyOrder(ctx, order, "prefix");
    check("prefix 排序成功", r.ok, r.message);

    const names = await listDir(modDir);
    check("全部加上 4 位序号前缀", names.length === 3 && names.every((n) => /^\d{4}_Mod_/.test(n)), names.join(","));
    check("顺序正确（BBBB 为 0001）", names[0] === "0001_Mod_BBBB", names[0]);
    check("CCCC 为 0002", names[1] === "0002_Mod_CCCC", names[1]);
    check("AAAA 为 0003", names[2] === "0003_Mod_AAAA", names[2]);

    const list = await core.scanMods(state);
    check("扫描能还原 base 名（去掉前缀）", list.every((m) => m.folderName.startsWith("Mod_")), list.map((m) => m.folderName).join(","));
    check("扫描顺序与 prefix 一致", list[0].folderName === "Mod_BBBB", list.map((m) => m.folderName).join(","));
    check("deployedName 记录了真实文件夹名", list[0].deployedName === "0001_Mod_BBBB", String(list[0].deployedName));

    // 切回 none 必须去掉前缀
    const r2 = await core.applyOrder(ctx, order, "none");
    check("切回 none 成功", r2.ok, r2.message);
    const back = await listDir(modDir);
    check("序号前缀被移除", back.every((n) => !/^\d+_/.test(n)), back.join(","));
    check("文件名回到原始形态", JSON.stringify(back) === JSON.stringify(["Mod_AAAA", "Mod_BBBB", "Mod_CCCC"]), back.join(","));
  }

  /* ================= 3. OrderMode: 边界 ================= */
  console.log("\n== [3] OrderMode 边界 ==");
  {
    const r = await core.applyOrder(ctx, [], "prefix");
    check("空顺序不炸", typeof r === "object" && typeof r.ok === "boolean", JSON.stringify(r));

    const r2 = await core.applyOrder(ctx, ["Mod_AAAA", "不存在的Mod"], "prefix");
    check("含不存在项时不崩溃", typeof r2 === "object", JSON.stringify(r2));
    // 恢复现场
    await core.applyOrder(ctx, ["Mod_AAAA", "Mod_BBBB", "Mod_CCCC"], "none");
  }

  /* ================= 4. 启用 / 禁用 = 真的移动目录 ================= */
  console.log("\n== [4] 启用/禁用是移动目录 ==");
  {
    const r = await core.disableMod(ctx, "Mod_AAAA");
    check("禁用成功", r.ok, r.message);
    check("已移出游戏目录", !(await listDir(modDir)).includes("Mod_AAAA"));
    check("已进入库目录", (await listDir(libDir)).includes("Mod_AAAA"));

    const r2 = await core.enableMod(ctx, "Mod_AAAA");
    check("启用成功", r2.ok, r2.message);
    check("已回到游戏目录", (await listDir(modDir)).includes("Mod_AAAA"));
    check("已移出库目录", !(await listDir(libDir)).includes("Mod_AAAA"));

    const r3 = await core.enableMod(ctx, "Mod_AAAA");
    check("重复启用幂等", r3.ok, r3.message);
    const r4 = await core.disableMod(ctx, "Mod_AAAA");
    const r5 = await core.disableMod(ctx, "Mod_AAAA");
    check("重复禁用幂等", r4.ok && r5.ok, `${r4.message} / ${r5.message}`);
    await core.enableMod(ctx, "Mod_AAAA");
  }

  /* ================= 5. 配置档案 ================= */
  console.log("\n== [5] 配置档案 ==");
  {
    // 当前：全部启用
    let list = await core.scanMods(state);
    check("保存前 3 个都启用", list.filter((m) => m.enabled).length === 3, `${list.filter((m) => m.enabled).length}`);

    const r = await core.saveProfile(ctx, "全开档");
    check("保存档案成功", r.ok, r.message);
    check("档案记录了 3 项", state.profiles["全开档"]?.length === 3, JSON.stringify(state.profiles["全开档"]));

    // 改动现状：禁用两个
    await core.disableMod(ctx, "Mod_BBBB");
    await core.disableMod(ctx, "Mod_CCCC");
    list = await core.scanMods(state);
    check("改动后只剩 1 个启用", list.filter((m) => m.enabled).length === 1, `${list.filter((m) => m.enabled).length}`);

    // 应用档案 → 应恢复 3 个启用（真的搬运目录）
    const r2 = await core.applyProfile(ctx, "全开档");
    check("应用档案成功", r2.ok, r2.message);
    list = await core.scanMods(state);
    check("应用后恢复 3 个启用", list.filter((m) => m.enabled).length === 3, `${list.filter((m) => m.enabled).length}`);
    check("BBBB 真的回到游戏目录", (await listDir(modDir)).includes("Mod_BBBB"));
    check("CCCC 真的回到游戏目录", (await listDir(modDir)).includes("Mod_CCCC"));

    // 空名 / 不存在的档案
    const r3 = await core.saveProfile(ctx, "  ");
    check("拒绝空档案名", !r3.ok, r3.message);
    const r4 = await core.applyProfile(ctx, "不存在的档案");
    check("应用不存在的档案被拒绝", !r4.ok, r4.message);

    // 删除
    const r5 = await core.deleteProfile(ctx, "全开档");
    check("删除档案成功", r5.ok, r5.message);
    check("档案已移除", state.profiles["全开档"] === undefined);
  }

  /* ================= 6. 备份 / 恢复 ================= */
  console.log("\n== [6] 备份 / 恢复 ==");
  {
    const r = await core.createBackup(ctx, "state", "测试备份");
    check("状态备份成功", r.ok, r.message);
    check("备份名含备注", (r.name || "").includes("测试备份"), r.name);

    const list = await core.listBackups(state);
    check("能列出备份", list.length >= 1, JSON.stringify(list.map((b) => b.name)));

    // 破坏现状
    await core.disableMod(ctx, "Mod_AAAA");
    let cur = await core.scanMods(state);
    check("破坏后 AAAA 为禁用", cur.find((m) => m.folderName === "Mod_AAAA")?.enabled === false);

    // 恢复
    const r2 = await core.restoreBackup(ctx, r.name);
    check("恢复成功", r2.ok, r2.message);
    cur = await core.scanMods(state);
    check("AAAA 恢复为启用", cur.find((m) => m.folderName === "Mod_AAAA")?.enabled === true);

    // full 备份
    const full = await core.createBackup(ctx, "full", "");
    check("完整备份成功", full.ok, full.message);
    check("完整备份后共 2 个", (await core.listBackups(state)).length === 2);

    const r3 = await core.restoreBackup(ctx, full.name);
    check("完整恢复成功", r3.ok, r3.message);

    const r4 = await core.deleteBackup(state, full.name);
    check("删除备份成功", r4.ok, r4.message);
    check("删除后只剩 1 个", (await core.listBackups(state)).length === 1);

    const r5 = await core.restoreBackup(ctx, "不存在的备份");
    check("恢复不存在的备份被拒绝", !r5.ok, r5.message);
  }

  /* ================= 7. 元数据编辑 ================= */
  console.log("\n== [7] 元数据编辑 ==");
  {
    const r = await core.updateMeta(ctx, "Mod_AAAA", {
      displayName: "我的自定义名",
      note: "依赖 Fatury",
      tags: ["框架", "必装"]
    });
    check("更新元数据成功", r.ok, r.message);

    const list = await core.scanMods(state);
    const m = list.find((x) => x.folderName === "Mod_AAAA");
    check("显示名已保存", m?.displayName === "我的自定义名", String(m?.displayName));
    check("备注已保存", m?.note === "依赖 Fatury", String(m?.note));
    check("标签已保存", JSON.stringify(m?.tags) === JSON.stringify(["框架", "必装"]), JSON.stringify(m?.tags));

    // 显示名不改文件夹名
    check("文件夹名未被改动", (await listDir(modDir)).includes("Mod_AAAA"));
  }

  /* ================= 8. 卸载 vs 彻底删除 ================= */
  console.log("\n== [8] 卸载 vs 彻底删除 ==");
  {
    // 卸载 = 移入库（文件还在）
    const r = await core.removeMod(ctx, "Mod_CCCC", "uninstall");
    check("卸载成功", r.ok, r.message);
    check("卸载后仍在库目录", (await listDir(libDir)).includes("Mod_CCCC"));
    check("卸载后不在游戏目录", !(await listDir(modDir)).includes("Mod_CCCC"));

    // 彻底删除 = 文件消失
    const r2 = await core.removeMod(ctx, "Mod_CCCC", "delete");
    check("彻底删除成功", r2.ok, r2.message);
    check("文件已消失", !(await listDir(libDir)).includes("Mod_CCCC"));
    check("元数据已清理", state.mods["Mod_CCCC"] === undefined);

    // 档案里也要清理引用
    const hadProfile = Object.values(state.profiles).some((arr) => arr.includes("Mod_CCCC"));
    check("档案里不再引用已删除的 mod", !hadProfile);
  }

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
