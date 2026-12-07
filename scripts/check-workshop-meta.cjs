/**
 * 工坊名称与封面同步自检。
 *
 * 覆盖「下载好的名称和封面要同步加载」这条需求的三层实现：
 * 1. effectiveDisplayName() 的覆盖规则 —— 只有裸数字 ID 才用工坊标题，
 *    用户自己起的中文名绝不能被覆盖（这是最容易改坏、也最容易被忽略的语义）；
 * 2. scanMods() 是否把 workshopTitle / workshopThumb 透传到 ModStatus；
 * 3. fetchWorkshopMeta() 的过滤规则 —— result=9（作者已删除）必须被排除，
 *    非数字 ID 必须被拒绝，网络失败必须返回空 Map 而不是抛错。
 *
 * 第 1、2 层是纯逻辑，不联网，可在任意机器跑；第 3 层的联网部分仅在
 * Steam API 可达时执行，否则标记 SKIP 而不是 FAIL（网络问题不是代码缺陷）。
 */
const path = require("node:path");
const fsp = require("node:fs/promises");
const os = require("node:os");
const { buildSync } = require("esbuild");

const results = [];
let skipped = 0;
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? `  ${detail}` : ""}`);
}
function skip(name, why) {
  skipped += 1;
  console.log(`  SKIP  ${name} — ${why}`);
}

function loadModule(entry, external = []) {
  const outFile = path.join(os.tmpdir(), `guigu-wsmeta-${entry}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.cjs`);
  buildSync({
    entryPoints: [path.join(__dirname, "..", "electron", `${entry}.ts`)],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outFile,
    logLevel: "silent",
    external
  });
  return { mod: require(outFile), outFile };
}

/** 最小可用的 ModMeta，测试里只关心 displayName / workshopTitle */
const meta = (o) => ({ folderName: "x", displayName: "", note: "", tags: [], order: 0, addedAt: "", sourcePath: "", ...o });

(async () => {
  const { mod: core, outFile: coreOut } = loadModule("core");

  /* ---------------- 1. effectiveDisplayName 覆盖规则 ---------------- */
  console.log("== [1] effectiveDisplayName 覆盖规则 ==");
  const E = core.effectiveDisplayName;

  check("函数已导出", typeof E === "function");
  check(
    "裸数字 ID + 工坊标题 → 用工坊标题",
    E("3850546201", meta({ displayName: "3850546201", workshopTitle: "【梦境】江栖梧 视频立绘+NPC" })) ===
      "【梦境】江栖梧 视频立绘+NPC"
  );
  check(
    "裸数字 ID + 标题带首尾空格 → trim 后使用",
    E("3850546201", meta({ displayName: "3850546201", workshopTitle: "  江栖梧  " })) === "江栖梧"
  );
  check(
    "用户已起中文名（即使等于文件夹名）→ 不被覆盖",
    E("【前置】大鬼 ui框架", meta({ displayName: "【前置】大鬼 ui框架", workshopTitle: "工坊上的另一个名字" })) ===
      "【前置】大鬼 ui框架"
  );
  check(
    "名字与文件夹名不同 → 保持用户名字",
    E("Mod_AAAA", meta({ displayName: "我的自定义名", workshopTitle: "工坊标题" })) === "我的自定义名"
  );
  check("无工坊标题 → 原样返回裸 ID", E("3850546201", meta({ displayName: "3850546201" })) === "3850546201");
  check("工坊标题为空白串 → 不覆盖", E("3850546201", meta({ displayName: "3850546201", workshopTitle: "   " })) === "3850546201");
  check("工坊标题为空串 → 不覆盖", E("3850546201", meta({ displayName: "3850546201", workshopTitle: "" })) === "3850546201");
  check("displayName 缺失 → 回退文件夹名", E("Mod_AAAA", meta({ displayName: "" })) === "Mod_AAAA");
  check(
    "displayName 缺失 + 裸数字 + 有标题 → 用标题",
    E("3850546201", meta({ displayName: "", workshopTitle: "真名" })) === "真名"
  );
  check(
    "纯数字但非工坊 ID 的短目录名 → 也按规则覆盖（规则只看纯数字）",
    E("12345", meta({ displayName: "12345", workshopTitle: "标题" })) === "标题"
  );
  check(
    "名字是数字但与文件夹名不同 → 不覆盖",
    E("3850546201", meta({ displayName: "999", workshopTitle: "标题" })) === "999"
  );
  check(
    "文件夹名含数字但非纯数字 → 不覆盖",
    E("Mod_3850546201", meta({ displayName: "Mod_3850546201", workshopTitle: "标题" })) === "Mod_3850546201"
  );
  check(
    "文件夹名带小数点 → 不覆盖",
    E("123.45", meta({ displayName: "123.45", workshopTitle: "标题" })) === "123.45"
  );
  check("undefined 的 workshopTitle 不炸", E("3850546201", meta({ displayName: "3850546201", workshopTitle: undefined })) === "3850546201");

  /* ---------------- 2. scanMods 透传 + 来源回填 ---------------- */
  console.log("\n== [2] scanMods 透传与来源回填 ==");
  const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), "wsmeta-"));
  const gamePath = path.join(sandbox, "game");
  const modDir = path.join(gamePath, "ModExportData");
  await fsp.mkdir(modDir, { recursive: true });
  await fsp.writeFile(path.join(gamePath, "guigubahuang.exe"), "x");

  const mk = async (name, body) => {
    const dir = path.join(modDir, name);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, "ModExportData.cache"), "c");
    if (body) await fsp.writeFile(path.join(dir, "extra.txt"), body);
    return dir;
  };

  await mk("3850546201"); // 裸工坊 ID（应被识别为 workshop 并可用标题覆盖）
  await mk("Mod_Local"); // 本地 mod
  await mk("【功能】手写名"); // 用户已起中文名

  const state = core.createDefaultState();
  state.config.gamePath = gamePath;
  state.config.libraryPath = path.join(gamePath, "ModLibrary");

  const list1 = await core.scanMods(state);
  const bare = list1.find((m) => m.folderName === "3850546201");
  check("裸数字目录被回填为 workshop 来源", bare?.origin === "workshop", String(bare?.origin));
  check("裸数字目录的 workshopId = 文件夹名", bare?.workshopId === "3850546201", String(bare?.workshopId));
  check("本地 mod 标记为 local", list1.find((m) => m.folderName === "Mod_Local")?.origin === "local");
  check("中文名目录不被误判为工坊", list1.find((m) => m.folderName === "【功能】手写名")?.origin === "local");

  // 写入工坊标题/封面后重新扫描
  state.mods["3850546201"].workshopTitle = "【梦境】江栖梧 视频立绘+NPC";
  state.mods["3850546201"].workshopThumb = "https://cdn.steamusercontent.com/ugc/1/2.jpg";
  state.mods["【功能】手写名"].workshopTitle = "不应生效的标题";

  const list2 = await core.scanMods(state);
  const bare2 = list2.find((m) => m.folderName === "3850546201");
  check("scanMods 透传 workshopTitle 到 ModStatus", bare2?.workshopTitle === "【梦境】江栖梧 视频立绘+NPC");
  check("scanMods 透传 workshopThumb 到 ModStatus", bare2?.workshopThumb === "https://cdn.steamusercontent.com/ugc/1/2.jpg");
  check("displayName 被工坊标题覆盖", bare2?.displayName === "【梦境】江栖梧 视频立绘+NPC", String(bare2?.displayName));
  check(
    "已起中文名的 mod 不被工坊标题覆盖",
    list2.find((m) => m.folderName === "【功能】手写名")?.displayName === "【功能】手写名"
  );
  check("未设标题的 mod 的 workshopTitle 为 undefined", list1.find((m) => m.folderName === "Mod_Local")?.workshopTitle === undefined);

  // origin 已存在时不再重算（尊重历史数据）
  state.mods["Mod_Local"].origin = "workshop";
  state.mods["Mod_Local"].workshopId = "123456789";
  await core.scanMods(state);
  check("已有 origin 的 mod 不会被改写来源", state.mods["Mod_Local"].origin === "workshop");
  check("已有 workshopId 不会被清空", state.mods["Mod_Local"].workshopId === "123456789");

  // 换封面后 sig 变化但封面来自 Steam，不影响 hasPreview 语义
  check("加密预览图不算预览图（工坊封面走 workshopThumb）", bare2?.hasPreview === false);

  await fsp.rm(sandbox, { recursive: true, force: true });
  try {
    await fsp.rm(coreOut, { force: true });
  } catch {}

  /* ---------------- 3. fetchWorkshopMeta 过滤规则 ---------------- */
  console.log("\n== [3] fetchWorkshopMeta 过滤规则 ==");
  const { mod: queue, outFile: queueOut } = loadModule("queue", ["electron"]);
  check("fetchWorkshopMeta 已导出", typeof queue.fetchWorkshopMeta === "function");
  check("fetchFileDetails 已导出", typeof queue.fetchFileDetails === "function");

  // 非数字 ID 必须在发请求前被过滤（不发请求 = 不依赖网络也能验证）
  const nonNumeric = await queue.fetchWorkshopMeta(["abc", "", "12x", null, undefined]);
  check("非数字 ID 不发请求并返回空 Map", nonNumeric instanceof Map && nonNumeric.size === 0, `size=${nonNumeric?.size}`);

  const emptyIds = await queue.fetchWorkshopMeta([]);
  check("空数组返回空 Map", emptyIds instanceof Map && emptyIds.size === 0);

  // 联网部分：先探测可达性。
  // 实测本机 api.steampowered.com 会间歇性超时（同一分钟内有时成功有时 http=000），
  // 所以探测要重试；确实不可达时标记 SKIP —— 网络抖动不是代码缺陷，
  // 但「模块在不可达时返回空 Map 而不抛错」这条契约仍由上面的离线断言覆盖。
  let online = false;
  for (let attempt = 0; attempt < 4 && !online; attempt++) {
    try {
      const res = await fetch("https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "itemcount=1&publishedfileids[0]=3850546201",
        signal: AbortSignal.timeout(20000)
      });
      online = res.ok;
    } catch {
      online = false;
    }
    if (!online && attempt < 3) await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }

  if (!online) {
    skip("真实条目能取到标题与封面", "Steam API 不可达（间歇性超时，环境问题，非代码缺陷）");
    skip("封面 URL 是 http(s)", "Steam API 不可达");
    skip("标题已 trim", "Steam API 不可达");
    skip("已删除条目 result=9 被排除", "Steam API 不可达");
    skip("混合查询只返回有效条目", "Steam API 不可达");
    skip("重复 ID 不会产生两条记录", "Steam API 不可达");

    // 不可达时仍然可以验证「不抛错」这条契约
    let threw = false;
    let m = null;
    try {
      m = await queue.fetchWorkshopMeta(["3850546201"]);
    } catch {
      threw = true;
    }
    check("网络不可达时返回空 Map 且不抛错", !threw && m instanceof Map && m.size === 0, `threw=${threw}`);
  } else {
    const got = await queue.fetchWorkshopMeta(["3850546201"]);
    check("真实条目能取到标题与封面", got.size === 1 && !!got.get("3850546201")?.title, JSON.stringify([...got]));
    const m = got.get("3850546201");
    check("封面 URL 是 http(s)", !!m?.thumb && /^https?:\/\//.test(m.thumb), String(m?.thumb).slice(0, 60));
    check("标题已 trim", !!m?.title && m.title === m.title.trim());

    // 已知被作者删除的条目必须被排除（result=9）
    const gone = await queue.fetchWorkshopMeta(["3703607921"]);
    check("已删除条目 result=9 被排除（返回空 Map）", gone.size === 0, `size=${gone.size}`);

    // 混合：有效 + 已删 + 非法
    const mixed = await queue.fetchWorkshopMeta(["3850546201", "3703607921", "notanid"]);
    check("混合查询只返回有效条目", mixed.size === 1 && mixed.has("3850546201"), `[${[...mixed.keys()].join(",")}]`);

    // 重复 ID 去重后仍只一条
    const dup = await queue.fetchWorkshopMeta(["3850546201", "3850546201"]);
    check("重复 ID 不会产生两条记录", dup.size === 1, `size=${dup.size}`);
  }

  try {
    await fsp.rm(queueOut, { force: true });
  } catch {}

  const failed = results.filter((r) => !r.ok);
  const total = results.length + skipped;
  console.log(`\n===== ${results.length - failed.length}/${results.length} 通过${skipped ? `（另有 ${skipped} 项 SKIP）` : ""} =====`);
  if (failed.length) {
    console.log("失败项：");
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? `  ${f.detail}` : ""}`);
  }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("自检异常：", e);
  process.exit(1);
});
