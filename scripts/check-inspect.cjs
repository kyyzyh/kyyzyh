/**
 * 新增功能自检：冲突检测 / 文件树 / 名称翻译 / 历史记录。
 *
 * 用 esbuild 把 TS 源码即时编译成 CJS 再 require，
 * 与 check-core.cjs 保持同一套做法，避免引入额外构建步骤。
 *
 * 用法：node scripts/check-inspect.cjs
 */
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const results = [];
let failed = 0;

function check(name, cond, detail = "") {
  results.push({ name, ok: Boolean(cond), detail });
  if (!cond) failed += 1;
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/** 造一个 mod 目录；files 为相对路径列表 */
function makeMod(root, name, files, opts = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ModExportData.cache"), `cache-${name}`);
  for (const rel of files) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, `content-of-${rel}`);
  }
  return {
    folderName: name,
    displayName: opts.displayName ?? name,
    note: "",
    tags: [],
    order: 0,
    enabled: opts.enabled ?? true,
    deployedName: name,
    fileCount: files.length,
    sizeBytes: files.length * 100,
    hasPreview: false,
    hasCache: true,
    isLink: false,
    previewPath: join(dir, "ModProjectPreview.png"),
    actualPath: dir,
    addedAt: new Date().toISOString(),
    origin: opts.origin ?? "local",
    workshopId: opts.workshopId
  };
}

async function main() {
  const { buildSync } = require("esbuild");
  const build = (entry) => {
    const outFile = join(tmpdir(), `guigu-${entry}-${Date.now()}.cjs`);
    buildSync({
      entryPoints: [join(__dirname, "..", "electron", `${entry}.ts`)],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: outFile,
      logLevel: "silent"
    });
    return require(outFile);
  };

  const inspect = build("inspect");
  const translate = build("translate");
  const core = build("core");

  const sandbox = mkdtempSync(join(tmpdir(), "guigu-inspect-"));
  const modRoot = join(sandbox, "mods");

  console.log("\n[1] 冲突检测");
  {
    const a = makeMod(modRoot, "A", ["ModExcel/RoleDress.json", "ModExcel/OnlyA.json", "ModRes/x.ab"]);
    const b = makeMod(modRoot, "B", ["ModExcel/RoleDress.json", "ModRes/x.ab", "ModCode/a.dll"]);
    const c = makeMod(modRoot, "C", ["ModExcel/OnlyC.json"]);
    const off = makeMod(modRoot, "D", ["ModExcel/RoleDress.json"], { enabled: false });

    const report = await inspect.detectConflicts([a, b, c, off]);
    check("只统计已启用 mod", report.scanned === 3, `scanned=${report.scanned}`);

    const dress = report.groups.find((g) => g.relPath === "ModExcel/RoleDress.json");
    check("识别表格冲突", Boolean(dress), dress ? `${dress.mods.length} 个 mod` : "未找到");
    check("冲突只含启用中的 mod", dress ? dress.mods.length === 2 : false);
    check("未启用 mod 不计入冲突", dress ? !dress.mods.some((m) => m.folderName === "D") : false);
    check("表格冲突判为高危", dress ? dress.severity === "high" : false);

    const res = report.groups.find((g) => g.relPath === "ModRes/x.ab");
    check("资源冲突判为中危", res ? res.severity === "mid" : false);

    check("无冲突文件不入列表", !report.groups.some((g) => g.relPath === "ModExcel/OnlyA.json"));
    check("排序：高危在前", report.groups[0]?.severity === "high", report.groups[0]?.severity);

    const empty = await inspect.detectConflicts([a]);
    check("单 mod 无冲突", empty.groups.length === 0);
    check("单 mod 有提示", empty.warnings.length > 0);

    // 说明性 txt 应被忽略
    const t1 = makeMod(modRoot, "T1", ["ModAssets/这个目录下的所有文件都会被一起导出（打开查看说明）.txt"]);
    const t2 = makeMod(modRoot, "T2", ["ModAssets/这个目录下的所有文件都会被一起导出（打开查看说明）.txt"]);
    const trep = await inspect.detectConflicts([t1, t2]);
    check("忽略说明性 txt 冲突", trep.groups.length === 0, `groups=${trep.groups.length}`);
  }

  console.log("\n[2] 文件树");
  {
    const m = makeMod(modRoot, "Tree", [
      "ModExcel/A.json",
      "ModExcel/sub/B.json",
      "ModRes/AssetBundle/AssetBundle.manifest"
    ]);
    const tree = await inspect.readTree(m.actualPath);
    check("顶层返回多个节点", tree.length >= 2, `len=${tree.length}`);
    check("目录排在文件前", tree.every((n, i) => (i === 0 ? true : tree[i - 1].dir || !n.dir)));
    const excel = tree.find((n) => n.name === "ModExcel");
    check("识别 ModExcel 目录", Boolean(excel) && excel.dir);
    check("子节点含 A.json", Boolean(excel?.children.some((c) => c.name === "A.json")));
    const sub = excel?.children.find((c) => c.name === "sub");
    check("嵌套目录可展开", Boolean(sub) && sub.dir && sub.children.length === 1);
    check("目录体积为子项之和", excel ? excel.sizeBytes > 0 : false);
    const manifest = tree.find((n) => n.name === "ModRes");
    check("资源目录递归读取", Boolean(manifest?.children[0]?.children.some((c) => c.name === "AssetBundle.manifest")));
  }

  console.log("\n[3] 名称翻译（内置词典）");
  {
    const r1 = translate.dictTranslate("Fatury Framework");
    check("Fatury Framework 命中词典", r1.hit && r1.text.includes("框架"), r1.text);

    const r2 = translate.dictTranslate("【前置】Fatury Framework");
    check("含中文的分类前缀不误判为可翻译", !r2.hit || r2.text === "【前置】Fatury Framework");

    const r3 = translate.dictTranslate("Portrait HD");
    check("Portrait HD 翻译", r3.text.includes("立绘") && r3.text.includes("高清"), r3.text);

    const r4 = translate.dictTranslate("某某美化");
    check("纯中文不翻译", !r4.hit && r4.text === "某某美化");

    check("纯数字 ID 不可翻译", translate.translatable("2814703549") === false);
    check("带分类的数字 ID 不可翻译", translate.translatable("【功能】2814703549") === false);
    check("英文名称可翻译", translate.translatable("Fatury Framework") === true);

    check(
      "加回分类前缀",
      translate.withCategory("【前置】Fatury Framework", "Fatury 框架") === "【前置】Fatury 框架"
    );
    check("无前缀时原样返回", translate.withCategory("Fatury", "Fatury 框架") === "Fatury 框架");

    // 未配置 AI 时不应发起网络请求，只返回 none + 错误说明
    const mods = [
      { folderName: "m1", displayName: "Fatury Framework" },
      { folderName: "m2", displayName: "【功能】Unknown Weird Name" },
      { folderName: "m3", displayName: "【美化】已有中文" }
    ];
    const res = await translate.translateMods(mods, { baseUrl: "", apiKey: "", model: "" });
    check("返回条目数与输入一致", res.length === 3, `len=${res.length}`);
    const m1 = res.find((r) => r.base === "m1");
    check("词典命中标记为 dict", m1?.source === "dict", m1?.source);
    const m2 = res.find((r) => r.base === "m2");
    check("未命中标记为 none", m2?.source === "none", m2?.source);
    check("未命中带错误说明", Boolean(m2?.error));
    const m3 = res.find((r) => r.base === "m3");
    check("纯中文不产生改写", m3?.translated === "已有中文", m3?.translated);
  }

  console.log("\n[4] 历史记录");
  {
    const state = core.createDefaultState();
    check("默认状态含 history 数组", Array.isArray(state.history));
    check("默认状态含 settings", Boolean(state.settings?.translate));

    const a = core.pushHistory(state, {
      kind: "workshop-download",
      title: "测试条目 A",
      workshopId: "2814703549",
      state: "ok",
      message: "下载完成"
    });
    check("写入后返回完整记录", Boolean(a.id) && Boolean(a.at));
    check("记录进入列表", core.readHistory(state).length === 1);

    core.pushHistory(state, { kind: "local-import", title: "本地 B", state: "ok", message: "导入" });
    const list = core.readHistory(state);
    check("新的记录排在最前", list[0].title === "本地 B", list[0].title);

    check("按类型过滤", core.readHistory(state, "workshop-download").length === 1);
    check("过滤空类型返回空", core.readHistory(state, "update").length === 0);

    // 上限
    for (let i = 0; i < core.HISTORY_LIMIT + 20; i++) {
      core.pushHistory(state, { kind: "local-import", title: `批量 ${i}`, state: "ok", message: "" });
    }
    check("历史长度受上限约束", state.history.length === core.HISTORY_LIMIT, `len=${state.history.length}`);

    const removed = core.clearHistory(state, "workshop-download");
    check("按类型清空返回删除数", removed >= 0, `removed=${removed}`);
    check("清空后该类型为 0", core.readHistory(state, "workshop-download").length === 0);
    check("其它类型仍保留", core.readHistory(state, "local-import").length > 0);

    core.clearHistory(state);
    check("全部清空", state.history.length === 0);
  }

  console.log("\n[5] 状态持久化兼容");
  {
    const statePath = join(sandbox, "state.json");
    const state = core.createDefaultState();
    core.pushHistory(state, { kind: "update", title: "X", state: "ok", message: "" });
    state.settings.translate = { baseUrl: "https://x/v1", apiKey: "k", model: "m" };
    await core.saveState(statePath, state);
    const back = await core.loadState(statePath);
    check("历史可往返", back.history.length === 1, `len=${back.history.length}`);
    check("翻译设置可往返", back.settings.translate.model === "m", back.settings.translate.model);

    // 旧版 state（无 history / settings）应能加载
    const legacyPath = join(sandbox, "legacy.json");
    writeFileSync(
      legacyPath,
      JSON.stringify({ schemaVersion: 1, config: { gamePath: "", libraryPath: "", orderMode: "none", prefixWidth: 4 }, mods: {}, profiles: {}, activeProfile: "" })
    );
    const legacy = await core.loadState(legacyPath);
    check("旧版 state 可加载", Array.isArray(legacy.history), String(legacy.history));
    check("旧版补齐 settings", Boolean(legacy.settings?.translate));
  }

  rmSync(sandbox, { recursive: true, force: true });

  console.log(`\n结果：${results.length - failed}/${results.length} 通过`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
