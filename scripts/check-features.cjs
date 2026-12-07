/**
 * 新功能自检：启动预检 / 日志解析 / 依赖检查 / 健康检查 / 订阅解析 / 反向搜索。
 *
 * 全部针对纯函数，不触碰真实游戏目录，可在 CI 或任意机器上跑。
 */
const path = require("node:path");
const os = require("node:os");
const { tmpdir } = os;

/** 用 esbuild 把 TS 源码即时编译成 CJS 再 require，与 check-inspect.cjs 一致 */
function loadModule(entry) {
  const { buildSync } = require("esbuild");
  const outFile = path.join(tmpdir(), `guigu-${entry}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.cjs`);
  buildSync({
    entryPoints: [path.join(__dirname, "..", "electron", `${entry}.ts`)],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outFile,
    logLevel: "silent",
    external: ["electron"]
  });
  return require(outFile);
}

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, extra) {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(`${name}${extra ? ` → ${extra}` : ""}`);
  }
}

function eq(name, actual, expected) {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

async function main() {
  const launch = loadModule("launch");
  const logdiag = loadModule("logdiag");
  const health = loadModule("health");
  const workshop = loadModule("workshop");

  /* ---------------- 启动预检 ---------------- */
  const mod = (o) => ({
    folderName: "x",
    displayName: "x",
    note: "",
    tags: [],
    order: 0,
    enabled: true,
    deployedName: "x",
    fileCount: 10,
    sizeBytes: 1024,
    hasPreview: true,
    hasCache: true,
    isLink: false,
    previewPath: "",
    actualPath: "",
    addedAt: "",
    ...o
  });

  // 找不到 exe → block
  {
    const r = launch.preflight([], null, "");
    ok("preflight: 无 exe 时阻断", r.ok === false);
    ok("preflight: 有 config 类问题", r.issues.some((i) => i.kind === "config"));
  }

  // 正常情况
  {
    const r = launch.preflight([mod({ folderName: "a", displayName: "【功能】A" })], null, "C:/g/g.exe");
    ok("preflight: 正常可启动", r.ok === true);
    eq("preflight: enabledCount", r.enabledCount, 1);
  }

  // 高危冲突
  {
    const conflict = {
      scanned: 2,
      elapsedMs: 1,
      groups: [
        { relPath: "ModExcel/A.json", kind: "excel", severity: "high", mods: [{ folderName: "a", displayName: "A", enabled: true }, { folderName: "b", displayName: "B", enabled: true }] }
      ],
      warnings: [],
      truncatedMods: 0
    };
    const r = launch.preflight([mod({ folderName: "a" }), mod({ folderName: "b" })], conflict, "C:/g/g.exe");
    ok("preflight: 高危冲突产生 warn", r.issues.some((i) => i.kind === "conflict" && i.level === "warn"));
    ok("preflight: 冲突仍可启动", r.ok === true);
  }

  // 缺前置
  {
    const list = [mod({ folderName: "a", displayName: "【功能】A" }), mod({ folderName: "b", displayName: "【剧情】B" }), mod({ folderName: "c", displayName: "【美化】C" }), mod({ folderName: "d", displayName: "【功能】D" })];
    const r = launch.preflight(list, null, "C:/g/g.exe");
    ok("preflight: 无前置时告警", r.issues.some((i) => i.kind === "dependency"));
  }

  // 数量过多
  {
    const list = Array.from({ length: 90 }, (_, i) => mod({ folderName: `m${i}`, displayName: `【前置】F${i}` }));
    const r = launch.preflight(list, null, "C:/g/g.exe");
    ok("preflight: 数量超限告警", r.issues.some((i) => i.kind === "count"));
  }

  /* ---------------- 日志解析 ---------------- */
  {
    const text = [
      "Initialize engine version: 2020.3.9f1c1",
      "~   This Game has been MODIFIED using MelonLoader. DO NOT report any issues to the Developers!   ~",
      "加载模组：D:\\Game\\ModExportData\\3696301173/ModExportData.cache",
      "UnityEngine.Logger:Log(LogType, Object)",
      "加载模组：D:\\Game\\ModExportData\\147 人物美化 2874128983/ModExportData.cache",
      "NullReferenceException: Object reference not set to an instance of an object",
      "缺少前置模组：大鬼UI框架",
      "加载失败：xxx"
    ].join("\n");

    const r = logdiag.parseLog(text);
    eq("logdiag: 识别 2 个已加载 mod", r.loadedMods, ["3696301173", "147 人物美化 2874128983"]);
    ok("logdiag: 识别空引用异常", r.issues.some((i) => i.title === "空引用异常"));
    ok("logdiag: 识别缺前置", r.issues.some((i) => i.kind === "missing-dep"));
    ok("logdiag: 识别加载失败", r.issues.some((i) => i.kind === "load-fail"));
    ok("logdiag: 过滤 Unity 堆栈噪声", !r.issues.some((i) => i.detail.startsWith("UnityEngine.Logger")));
    eq("logdiag: 行号从 1 开始且指向异常行", r.issues.find((i) => i.title === "空引用异常").line, 6);
  }

  // 空日志
  {
    const r = logdiag.parseLog("");
    eq("logdiag: 空日志无 mod", r.loadedMods, []);
    eq("logdiag: 空日志无问题", r.issues.length, 0);
  }

  // 行号偏移（模拟截断）
  {
    const r = logdiag.parseLog("NullReferenceException", 101);
    eq("logdiag: 截断后行号对齐", r.issues[0].line, 101);
  }

  /* ---------------- 依赖检查 ---------------- */
  {
    const r = health.checkDependencies([
      mod({ folderName: "f", displayName: "【前置】大鬼UI框架" }),
      mod({ folderName: "a", displayName: "【功能】A" })
    ]);
    ok("deps: 识别到框架", r.hasFramework === true);
    eq("deps: 框架列表长度", r.frameworks.length, 1);
    eq("deps: 有框架时无 error", r.issues.filter((i) => i.level === "error").length, 0);
  }

  {
    const r = health.checkDependencies([
      mod({ folderName: "a", displayName: "【功能】A" }),
      mod({ folderName: "b", displayName: "【剧情】B" })
    ]);
    ok("deps: 无框架时告警", r.hasFramework === false && r.issues.length === 2);
    ok("deps: 问题级别为 error", r.issues.every((i) => i.level === "error"));
  }

  {
    const r = health.checkDependencies([
      mod({ folderName: "a", displayName: "【功能】A", enabled: false }),
      mod({ folderName: "f", displayName: "【前置】F", enabled: false })
    ]);
    ok("deps: 禁用的 mod 不参与检查", r.issues.length === 0);
  }

  // 名称含 framework 也算框架
  ok("deps: framework 关键字识别", health.isFramework({ displayName: "Some Framework Core" }));
  ok("deps: 普通 mod 不是框架", !health.isFramework({ displayName: "【剧情】镜花王" }));

  /* ---------------- 健康检查 ---------------- */
  {
    const list = [
      mod({ folderName: "a", displayName: "【功能】A", hasCache: false }),
      mod({ folderName: "b", displayName: "【功能】B", sizeBytes: 1000 }),
      mod({ folderName: "c", displayName: "【功能】C", sizeBytes: 6 * 1024 ** 3 }),
      mod({ folderName: "d", displayName: "【功能】D", fileCount: 9000 }),
      mod({ folderName: "e", displayName: "【功能】E", hasPreview: false })
    ];
    const r = health.checkHealth(list);
    eq("health: 总数", r.total, 5);
    ok("health: 检出缺 cache", r.issues.some((i) => i.kind === "no-cache" && i.level === "error"));
    ok("health: 检出几乎为空", r.issues.some((i) => i.kind === "empty"));
    ok("health: 检出超大", r.issues.some((i) => i.kind === "big"));
    ok("health: 检出文件过多", r.issues.some((i) => i.kind === "many-files"));
    ok("health: 检出缺预览", r.issues.some((i) => i.kind === "no-preview"));
    ok("health: 分数被扣减", r.score < 100, `score=${r.score}`);
    ok("health: 分数在 0-100", r.score >= 0 && r.score <= 100);
    ok("health: error 排在最前", r.issues[0].level === "error");
  }

  // 全健康
  {
    const r = health.checkHealth([
      mod({ folderName: "a", displayName: "【功能】A", sizeBytes: 5 * 1024 * 1024 })
    ]);
    eq("health: 全健康无问题", r.issues.length, 0);
    eq("health: 全健康满分", r.score, 100);
  }

  // 同名重复
  {
    const r = health.checkHealth([
      mod({ folderName: "a", displayName: "【功能】宗门管家" }),
      mod({ folderName: "b", displayName: "【剧情】宗门管家" })
    ]);
    ok("health: 检出同名重复", r.issues.some((i) => i.kind === "duplicate"));
  }

  /* ---------------- 订阅解析 ---------------- */
  {
    const vdf = `"subscribedfiles"
{
	"appid"		"1468810"
	"2814686803"
	{
		"time"		"1794922829"
	}
	"3721521621"
	{
		"time"		"1796602726"
	}
}`;
    const r = workshop.parseSubscriptions(vdf);
    eq("subs: 解析出 2 条", r.length, 2);
    eq("subs: 第一条 ID", r[0].id, "2814686803");
    eq("subs: 第一条时间", r[0].subscribedAt, 1794922829);
    eq("subs: 第二条 ID", r[1].id, "3721521621");
  }

  // 空订阅文件（只有 appid 与时间戳，没有条目）
  {
    const vdf = `"subscribedfiles"
{
	"appid"		"1468810"
	"time_last_updated"		"1794922829"
}`;
    const r = workshop.parseSubscriptions(vdf);
    eq("subs: 空订阅返回 0 条", r.length, 0);
  }

  /* ---------------- 反向文件搜索 ---------------- */
  {
    const r = await health.searchFiles([], "anything");
    eq("files: 空查询无命中", r.hits.length, 0);
  }

  {
    const r = await health.searchFiles([], "");
    eq("files: 空关键词直接返回", r.hits.length, 0);
    eq("files: 空关键词 query 回显", r.query, "");
  }

  /* ---------------- 存档快照路径 ---------------- */
  {
    const savesnap = loadModule("savesnap");
    eq("savesnap: 快照根目录", savesnap.snapshotRoot("D:/Game/ModBackups"), path.join("D:/Game/ModBackups", "saves"));
    eq("savesnap: 用户目录不存在时返回空", savesnap.locateSaveDir(path.join(os.tmpdir(), "__no_such_home__")), "");
  }

  /* ---------------- 汇总 ---------------- */
  console.log(`\n${pass} passed, ${fail} failed`);
  if (failures.length) {
    console.log("\n失败项：");
    for (const f of failures) console.log(" - " + f);
  }
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
