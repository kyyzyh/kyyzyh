/**
 * 核心逻辑自检：在临时目录里搭一个仿真的游戏目录，
 * 用真实的 mod 素材验证启用/禁用、排序、导入、备份恢复、路径安全。
 *
 * 用法：node scripts/check-core.cjs [可选：真实 mod 素材目录]
 */
const { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, rmSync, cpSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const results = [];
let failed = 0;

function check(name, cond, detail = "") {
  results.push({ name, ok: Boolean(cond), detail });
  if (!cond) failed += 1;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/** 造一个假的 mod 目录 */
function makeMod(root, name, opts = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  if (opts.cache !== false) writeFileSync(join(dir, "ModExportData.cache"), "fake-cache-" + name);
  // 预览图必须是真 PNG 签名才会被识别（加密图不算）
  if (opts.preview) {
    writeFileSync(join(dir, "ModProjectPreview.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (opts.encryptedPreview) {
    // 模拟鬼谷八荒的加密预览图（魔数 1b8bg-/%），应被判定为无预览
    writeFileSync(join(dir, "ModProjectPreview.png"), "1b8bg-/%ePe]P[-/921CG");
  }
  mkdirSync(join(dir, "ModExcel"), { recursive: true });
  writeFileSync(join(dir, "ModExcel", "ItemProps.json"), "{}");
  return dir;
}

async function main() {
  // 编译产物在 out/main/main.cjs，core 被内联进去了；这里直接用 tsx 不可用，
  // 所以改用「通过 electron-vite 构建出的 main」不可行 —— 改为动态 import 源码的编译副本。
  // 为简化，这里直接 require 由 esbuild 预编译的 core。
  const { buildSync } = require("esbuild");
  const outFile = join(tmpdir(), `guigu-core-${Date.now()}.cjs`);
  buildSync({
    entryPoints: [join(__dirname, "..", "electron", "core.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outFile,
    logLevel: "silent"
  });
  const core = require(outFile);

  const sandbox = mkdtempSync(join(tmpdir(), "guigu-test-"));
  const gamePath = join(sandbox, "game");
  const modDir = join(gamePath, "ModExportData");
  const statePath = join(sandbox, "state.json");
  mkdirSync(modDir, { recursive: true });
  writeFileSync(join(gamePath, "guigubahuang.exe"), "x");

  console.log("\n[0] 工坊来源识别");
  {
    const win = "D:\\Program\\Steam\\steamapps\\workshop\\content\\1468810\\2814703549";
    check("从工坊缓存路径提取 ID", core.extractWorkshopId(win) === "2814703549", core.extractWorkshopId(win));
    check(
      "正斜杠路径也能识别",
      core.extractWorkshopId("E:/SteamLibrary/steamapps/workshop/content/1468810/3850963197") === "3850963197"
    );
    check("本地纯数字目录不误判", core.extractWorkshopId("D:\\Mods\\2814703549") === "");
    check("非数字末段不识别", core.extractWorkshopId("D:\\Mods\\MyMod") === "");
    check("空串不崩", core.extractWorkshopId("") === "");
  }

  console.log("\n[1] 目录校验");
  {
    const ok = await core.checkGameDir(gamePath, "");
    check("识别合法游戏目录", ok.ok, ok.message);
    check("找到 exe", ok.executables.length === 1);

    const bad = await core.checkGameDir(join(sandbox, "nope"), "");
    check("拒绝不存在的目录", !bad.ok);

    const noMod = join(sandbox, "plain");
    mkdirSync(noMod, { recursive: true });
    const r = await core.checkGameDir(noMod, "");
    check("拒绝缺少 ModExportData 的目录", !r.ok, r.message);
  }

  console.log("\n[2] 纳管已有 mod + 启用状态");
  const state = core.createDefaultState();
  state.config.gamePath = gamePath;
  state.config.libraryPath = join(gamePath, "ModLibrary");
  let ctx = { state, statePath };

  makeMod(modDir, "Mod_AAAA");
  makeMod(modDir, "Mod_BBBB");
  makeMod(modDir, "Mod_CCCC", { preview: true });
  makeMod(modDir, "Mod_DDDD", { encryptedPreview: true });
  {
    let list = await core.scanMods(state);
    check("扫描到 4 个 mod", list.length === 4, `实际 ${list.length}`);
    check("全部识别为已启用", list.every((m) => m.enabled));
    check("识别真 PNG 预览图", list.find((m) => m.folderName === "Mod_CCCC")?.hasPreview === true);
    check("加密预览图不算预览图", list.find((m) => m.folderName === "Mod_DDDD")?.hasPreview === false);
    check("统计文件数", list.every((m) => m.fileCount >= 2));
  }

  console.log("\n[3] 禁用 / 启用");
  {
    let r = await core.disableMod(ctx, "Mod_AAAA");
    check("禁用成功", r.ok, r.message);
    check("mod 已移出游戏目录", !existsSync(join(modDir, "Mod_AAAA")));
    check("mod 已进入库目录", existsSync(join(gamePath, "ModLibrary", "Mod_AAAA")));

    let list = await core.scanMods(state);
    check("扫描仍能看到 4 个", list.length === 4);
    check("AAAA 状态为禁用", list.find((m) => m.folderName === "Mod_AAAA")?.enabled === false);

    r = await core.enableMod(ctx, "Mod_AAAA");
    check("重新启用成功", r.ok, r.message);
    check("mod 回到游戏目录", existsSync(join(modDir, "Mod_AAAA")));

    r = await core.enableMod(ctx, "Mod_AAAA");
    check("重复启用是幂等的", r.ok, r.message);
  }

  console.log("\n[4] 排序：none 模式（无前缀时不动文件）");
  {
    const before = readdirSync(modDir).sort().join(",");
    const order = ["Mod_CCCC", "Mod_AAAA", "Mod_BBBB"];
    const r = await core.applyOrder(ctx, order, "none");
    check("none 排序成功", r.ok, r.message);
    const after = readdirSync(modDir).sort().join(",");
    // 注意：none 的完整语义是「移除已有序号前缀」。
    // 此时还没有前缀（前面没跑过 prefix），所以文件系统不应有任何改动。
    // 「从 prefix 切回 none 会去掉前缀」由 check-mgmt 覆盖。
    check("无前缀时 none 不改动游戏目录", before === after, `${before} vs ${after}`);

    const list = await core.scanMods(state);
    check("元数据顺序已更新", list[0].folderName === "Mod_CCCC", `首项 ${list[0].folderName}`);
  }

  console.log("\n[5] 排序：prefix 模式重命名");
  {
    const order = ["Mod_BBBB", "Mod_CCCC", "Mod_AAAA"];
    const r = await core.applyOrder(ctx, order, "prefix");
    check("prefix 排序成功", r.ok, r.message);

    const names = readdirSync(modDir).sort();
    check("已加上序号前缀", names.every((n) => /^\d{4}_Mod_/.test(n)), names.join(","));
    check("顺序正确（BBBB 最前）", names[0] === "0001_Mod_BBBB", names.join(","));

    const list = await core.scanMods(state);
    check("扫描能还原 base 名", list.length === 4 && list.every((m) => m.folderName.startsWith("Mod_")));

    // 切回 none，应去掉前缀
    const r2 = await core.applyOrder(ctx, order, "none");
    check("切回 none 成功", r2.ok, r2.message);
  }

  console.log("\n[6] 导入");
  {
    const src = join(sandbox, "downloads");
    mkdirSync(src, { recursive: true });
    makeMod(src, "Mod_NEWD");
    // 嵌套一层，验证递归探测
    const nested = join(src, "pack", "inner");
    mkdirSync(nested, { recursive: true });
    makeMod(nested, "Mod_NEST");

    const cands = await core.inspectImport(state, [src]);
    check("探测到 2 个可导入 mod", cands.filter((c) => c.folderName).length === 2, JSON.stringify(cands.map((c) => c.folderName)));

    const res = await core.importMods(ctx, [src]);
    check("导入成功 2 个", res.imported.length === 2, JSON.stringify(res));
    check("导入后位于库目录", existsSync(join(gamePath, "ModLibrary", "Mod_NEWD")));

    let list = await core.scanMods(state);
    check("导入的 mod 默认为禁用", list.find((m) => m.folderName === "Mod_NEWD")?.enabled === false);

    // 同名冲突
    const dupSrc = join(sandbox, "dup");
    mkdirSync(dupSrc, { recursive: true });
    makeMod(dupSrc, "Mod_NEWD");
    const res2 = await core.importMods(ctx, [dupSrc]);
    check("重复导入被改名为 .dup1", res2.imported.length === 1 && existsSync(join(gamePath, "ModLibrary", "Mod_NEWD.dup1")), JSON.stringify(res2));

    // 无效路径
    const empty = join(sandbox, "empty");
    mkdirSync(empty, { recursive: true });
    const res3 = await core.importMods(ctx, [empty]);
    check("空目录导入被跳过", res3.imported.length === 0 && res3.skipped.length === 1, JSON.stringify(res3));
  }

  console.log("\n[6b] 深层嵌套整理包（真实数据结构仿真）");
  {
    // 仿真真实整理包：分类层 / 可选中间层 / mod 实体，深度 2~4 层
    const pack = join(sandbox, "pack-deep");
    // 形态1：分类/纯数字ID（创意工坊）
    makeMod(join(pack, "【前置】Fatury框架"), "2814703549", { preview: true });
    // 形态2：分类/序号 中文名 ID
    makeMod(join(pack, "【剧情】 一品丹仙"), "071 一品丹仙 剧情MOD 2831810940");
    // 形态3：分类/中文名/Mod_XXXX（4 层）
    makeMod(join(pack, "【功能】过月防骚扰", "054【功能性模组】过月防骚扰_by_软甜废"), "Mod_mpYfQW");
    // 形态4：分类/ID/debug/Mod_XXXX（4 层）
    makeMod(join(pack, "【剧本】伪诛仙世界", "2842790681", "debug"), "Mod_lXObXb");

    const cands = await core.inspectImport(state, [pack]);
    const ok = cands.filter((c) => c.folderName);
    check("深层探测到 4 个 mod", ok.length === 4, `实际 ${ok.length}: ${JSON.stringify(ok.map((c) => c.folderName))}`);
    check(
      "分类名被用作显示名",
      ok.find((c) => c.folderName === "2814703549")?.displayName === "【前置】Fatury框架",
      JSON.stringify(ok.map((c) => [c.folderName, c.displayName]))
    );
    check(
      "4 层嵌套也能识别",
      ok.some((c) => c.folderName === "Mod_lXObXb"),
      JSON.stringify(ok.map((c) => c.folderName))
    );

    // 关键：mod 内嵌 mod 时，外层是完整 mod，必须停止下钻，不能拆成两个
    const embedded = join(sandbox, "pack-embedded");
    const outer = makeMod(join(embedded, "【女档】女性修士的噩梦"), "096 女性修士的噩梦 2828905338");
    makeMod(outer, "014 灵田果子调整 2824877883"); // 嵌在外层 mod 里

    const ec = (await core.inspectImport(state, [embedded])).filter((c) => c.folderName);
    check("mod 内嵌 mod 只识别外层", ec.length === 1, `实际 ${ec.length}: ${JSON.stringify(ec.map((c) => c.folderName))}`);
    check("识别的是外层 mod", ec[0]?.folderName === "096 女性修士的噩梦 2828905338", ec[0]?.folderName);

    // 关键：mod 内部的 ModRes/AssetBundle（含 Assets）不能被误判成独立 mod
    const trap = join(sandbox, "pack-trap");
    const real = makeMod(join(trap, "【美化】一线天 第九期"), "3725998373");
    mkdirSync(join(real, "ModRes", "AssetBundle", "assets"), { recursive: true });
    writeFileSync(join(real, "ModRes", "AssetBundle", "x.ab"), "x");

    const tc = (await core.inspectImport(state, [trap])).filter((c) => c.folderName);
    check("内部 AssetBundle 不被误判", tc.length === 1, `实际 ${tc.length}: ${JSON.stringify(tc.map((c) => c.folderName))}`);
    check("误判场景识别的是真 mod", tc[0]?.folderName === "3725998373", tc[0]?.folderName);

    // 无 cache 的纯资源/源码目录：整棵子树没有权威 mod 时才作为候选收下
    const srcOnly = join(sandbox, "pack-source");
    const proj = join(srcOnly, "【功能】鬼灭之刃", "185 鬼灭之刃_by_源风景");
    mkdirSync(join(proj, "ModExcel"), { recursive: true });
    mkdirSync(join(proj, "ModRes"), { recursive: true });
    mkdirSync(join(proj, "ModCode"), { recursive: true });
    writeFileSync(join(proj, "ModCode", "ModMain.csproj"), "x");

    const sc = (await core.inspectImport(state, [srcOnly])).filter((c) => c.folderName);
    check("无 cache 工程形态被收为候选", sc.length === 1, `实际 ${sc.length}: ${JSON.stringify(sc.map((c) => c.folderName))}`);

    // 导入深层包并验证进度回调
    const progress = [];
    const res = await core.importMods(ctx, [pack], (p) => progress.push(p));
    check("深层包导入成功 4 个", res.imported.length === 4, JSON.stringify(res));
    check("进度回调有收到 copy 阶段", progress.some((p) => p.phase === "copy"), JSON.stringify(progress.map((p) => p.phase)));
    check("进度回调以 done 收尾", progress[progress.length - 1]?.phase === "done");
    check(
      "带空格中文名的 mod 落地正确",
      existsSync(join(gamePath, "ModLibrary", "071 一品丹仙 剧情MOD 2831810940")),
      readdirSync(join(gamePath, "ModLibrary")).join(" | ")
    );

    // 显示名应写入元数据
    const st = await core.scanMods(state);
    check(
      "显示名写入元数据",
      st.find((m) => m.folderName === "2814703549")?.displayName === "【前置】Fatury框架",
      st.find((m) => m.folderName === "2814703549")?.displayName
    );
  }

  console.log("\n[7] 卸载 / 删除");
  {
    let r = await core.removeMod(ctx, "Mod_BBBB", "uninstall");
    check("卸载成功", r.ok, r.message);
    check("卸载后进入库", existsSync(join(gamePath, "ModLibrary", "Mod_BBBB")));

    r = await core.removeMod(ctx, "Mod_NEWD.dup1", "delete");
    check("彻底删除成功", r.ok, r.message);
    check("文件已消失", !existsSync(join(gamePath, "ModLibrary", "Mod_NEWD.dup1")));
    check("元数据已清理", state.mods["Mod_NEWD.dup1"] === undefined);
  }

  console.log("\n[8] 路径安全");
  {
    check("拒绝 ..", !core.isValidFolderName(".."));
    check("拒绝 /", !core.isValidFolderName("a/b"));
    check("拒绝 \\", !core.isValidFolderName("a\\b"));
    check("拒绝盘符", !core.isValidFolderName("C:evil"));
    check("拒绝空串", !core.isValidFolderName(""));
    check("接受正常名", core.isValidFolderName("Mod_ABC123"));
    check("isInside 判定正确", core.isInside(gamePath, join(gamePath, "ModExportData")));
    check("isInside 拒绝越界", !core.isInside(gamePath, join(sandbox, "other")));

    const r = await core.enableMod(ctx, "../escape");
    check("越界名称被拒绝", !r.ok, r.message);
    const r2 = await core.removeMod(ctx, "..", "delete");
    check("删除 .. 被拒绝", !r2.ok, r2.message);
  }

  console.log("\n[9] 档案");
  {
    const r = await core.saveProfile(ctx, "剧情档");
    check("保存档案成功", r.ok, r.message);
    check("档案已记录", Array.isArray(state.profiles["剧情档"]) && state.profiles["剧情档"].length > 0);

    await core.disableMod(ctx, "Mod_AAAA");
    const r2 = await core.applyProfile(ctx, "剧情档");
    check("应用档案成功", r2.ok, r2.message);
    const list = await core.scanMods(state);
    check("AAAA 被重新启用", list.find((m) => m.folderName === "Mod_AAAA")?.enabled === true);

    const r3 = await core.saveProfile(ctx, "  ");
    check("拒绝空档案名", !r3.ok);
    const r4 = await core.deleteProfile(ctx, "剧情档");
    check("删除档案成功", r4.ok, r4.message);
  }

  console.log("\n[10] 备份 / 恢复");
  {
    const r = await core.createBackup(ctx, "state", "测试");
    check("状态备份成功", r.ok, r.message);
    check("备份名含备注", (r.name || "").includes("测试"));

    const list = await core.listBackups(state);
    check("能列出备份", list.length === 1, JSON.stringify(list.map((b) => b.name)));

    // 破坏现状后恢复
    await core.disableMod(ctx, "Mod_AAAA");
    const r2 = await core.restoreBackup(ctx, r.name);
    check("恢复成功", r2.ok, r2.message);
    const after = await core.scanMods(state);
    check("AAAA 恢复为启用", after.find((m) => m.folderName === "Mod_AAAA")?.enabled === true);

    const full = await core.createBackup(ctx, "full", "");
    check("完整备份成功", full.ok, full.message);
    const fullList = await core.listBackups(state);
    check("列出 2 个备份", fullList.length === 2);

    const r3 = await core.restoreBackup(ctx, full.name);
    check("完整恢复成功", r3.ok, r3.message);

    const r4 = await core.deleteBackup(state, full.name);
    check("删除备份成功", r4.ok, r4.message);
    const r5 = await core.restoreBackup(ctx, "不存在的备份");
    check("恢复不存在的备份被拒绝", !r5.ok);
  }

  console.log("\n[11] 持久化");
  {
    await core.saveState(statePath, state);
    const loaded = await core.loadState(statePath);
    check("状态可写回并读出", loaded.config.gamePath === gamePath);
    check("mods 记录保留", Object.keys(loaded.mods).length > 0);

    const missing = await core.loadState(join(sandbox, "nope.json"));
    check("缺失状态文件回退默认值", missing.config.gamePath === "");
  }

  console.log("\n[12] 分类提取与分组");
  {
    // 单独编译 category.ts（纯函数，不依赖 electron）
    const catOut = join(tmpdir(), `guigu-cat-${Date.now()}.cjs`);
    buildSync({
      entryPoints: [join(__dirname, "..", "src", "category.ts")],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: catOut,
      logLevel: "silent"
    });
    const cat = require(catOut);

    check("提取【前置】", cat.extractCategory("【前置】Fatury框架") === "前置");
    check("提取【功能】", cat.extractCategory("【功能】 大鬼工具盒") === "功能");
    check("提取带空格的分类名", cat.extractCategory("【美化】 鬼谷画风水墨立绘") === "美化");
    check("无前缀归为未分类", cat.extractCategory("Mod_ABC123") === cat.UNCATEGORIZED);
    check("空串归为未分类", cat.extractCategory("") === cat.UNCATEGORIZED);
    check("不误判非前缀的方括号", cat.extractCategory("[普通]名称") === cat.UNCATEGORIZED);

    check("去前缀保留正文", cat.stripCategoryPrefix("【前置】Fatury框架") === "Fatury框架");
    check("去前缀处理前导空格", cat.stripCategoryPrefix("【功能】 大鬼工具盒") === "大鬼工具盒");
    check("无前缀原样返回", cat.stripCategoryPrefix("Mod_ABC") === "Mod_ABC");

    // 排序：前置必须最前，未分类必须最后
    check("前置权重最小", cat.categoryRank("前置") < cat.categoryRank("功能"));
    check("未分类权重最大", cat.categoryRank(cat.UNCATEGORIZED) > cat.categoryRank("美化"));
    check("未知分类排在已知之后", cat.categoryRank("自定义") > cat.categoryRank("美化"));

    // 分组
    const items = [
      { displayName: "【美化】韩立", enabled: true },
      { displayName: "【功能】自动战斗", enabled: false },
      { displayName: "【前置】Fatury框架", enabled: true },
      { displayName: "【功能】灵田一键收获", enabled: true },
      { displayName: "Mod_无前缀", enabled: false }
    ];
    const groups = cat.groupByCategory(
      items,
      (i) => i.displayName,
      (i) => i.enabled
    );
    check("分出 4 个分类", groups.length === 4, JSON.stringify(groups.map((g) => g.name)));
    check("前置排第一", groups[0].name === "前置", groups.map((g) => g.name).join(","));
    check("未分类排最后", groups[groups.length - 1].name === cat.UNCATEGORIZED, groups.map((g) => g.name).join(","));
    check(
      "功能类有 2 项",
      groups.find((g) => g.name === "功能")?.items.length === 2,
      JSON.stringify(groups.find((g) => g.name === "功能")?.items.length)
    );
    check(
      "启用计数正确",
      groups.find((g) => g.name === "功能")?.enabledCount === 1,
      String(groups.find((g) => g.name === "功能")?.enabledCount)
    );
    check("组内保持传入顺序", groups.find((g) => g.name === "功能")?.items[0].displayName === "【功能】自动战斗");

    // 用真实 state.json 验证（若存在）
    const realState = join(process.env.APPDATA || "", "guigu-mod-manager", "state.json");
    if (existsSync(realState)) {
      const st = JSON.parse(readFileSync(realState, "utf-8"));
      const metas = Object.values(st.mods || {});
      if (metas.length > 0) {
        // 必须走 effectiveDisplayName 而不是裸 displayName：
        // 工坊导入的 mod 裸名字就是工坊 ID（纯数字、无分类前缀），
        // 界面上显示的是 effectiveDisplayName() 解析出的工坊真实标题。
        // 直接拿裸 displayName 分组会把这类 mod 误判成「未分类」。
        const g = cat.groupByCategory(
          metas,
          (m) => core.effectiveDisplayName(m.folderName, m),
          () => false
        );
        const uncategorized = g.find((x) => x.name === cat.UNCATEGORIZED);
        check(
          "真实数据分类提取正常（按界面实际显示名）",
          g.length > 0 && !uncategorized,
          uncategorized
            ? `未分类 ${uncategorized.items.length} 个：${uncategorized.items
                .slice(0, 3)
                .map((m) => m.folderName)
                .join(",")}`
            : `${metas.length} 个 mod → ${g.map((x) => `${x.name}:${x.items.length}`).join(" ")}`
        );
        check("真实数据前置排第一", g[0]?.name === "前置", g.map((x) => x.name).join(","));

        // 反向钉住：裸 displayName 里确实存在无前缀的工坊 ID，
        // 说明上面这条断言不是靠「数据恰好都有前缀」蒙对的。
        const bareIds = metas.filter(
          (m) => /^\d+$/.test(m.displayName || "") && /^\d+$/.test(m.folderName || "")
        );
        if (bareIds.length > 0) {
          const resolved = core.effectiveDisplayName(bareIds[0].folderName, bareIds[0]);
          check(
            "裸工坊 ID 经 effectiveDisplayName 解析后带分类前缀",
            cat.extractCategory(resolved) !== cat.UNCATEGORIZED,
            `${bareIds[0].folderName} → ${resolved}`
          );
        }
      }
    }

    try {
      rmSync(catOut, { force: true });
    } catch {}
  }

  console.log("\n[13] 真实素材验证");
  const realSrc = process.argv[2];
  if (realSrc && existsSync(realSrc)) {
    const cands = await core.inspectImport(state, [realSrc]);
    const ok = cands.filter((c) => c.folderName);
    check(`真实素材识别到 mod`, ok.length > 0, `${ok.length} 个`);
    for (const c of ok.slice(0, 3)) {
      check(`  ${c.folderName} 含 cache`, c.hasCache);
    }
  } else {
    console.log("  SKIP  未提供真实素材目录");
  }

  // 清理
  try {
    rmSync(sandbox, { recursive: true, force: true });
    rmSync(outFile, { force: true });
  } catch {}

  console.log(`\n===== ${results.length - failed}/${results.length} 通过 =====`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("自检异常：", err);
  process.exit(1);
});
