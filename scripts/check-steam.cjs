// Steam 模块自检：库解析、环境探测、已下载扫描、工坊目录结构
const { buildSync } = require("esbuild");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const fs = require("node:fs");

let pass = 0;
let fail = 0;
const check = (n, c, d) => {
  c ? pass++ : fail++;
  console.log(`${c ? "  PASS" : "  FAIL"}  ${n}${d ? ` — ${d}` : ""}`);
};

(async () => {
  const out = join(tmpdir(), `gg-steam-${Date.now()}.cjs`);
  buildSync({
    entryPoints: [join(__dirname, "..", "electron", "steam.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: out,
    logLevel: "silent"
  });
  const steam = require(out);

  console.log("\n[1] libraryfolders.vdf 解析");
  // 真实 vdf 里路径是 D:\\Program\\Steam（JSON 字符串里写两个反斜杠表示一个）
  const vdf = [
    '"libraryfolders"',
    "{",
    '\t"0"',
    "\t{",
    '\t\t"path"\t\t"D:\\\\Program\\\\Steam"',
    "\t}",
    '\t"1"',
    "\t{",
    '\t\t"path"\t\t"E:\\\\SteamLibrary"',
    "\t}",
    "}"
  ].join("\n");
  const libs = steam.parseLibraryFolders(vdf);
  check("解析出 2 个库", libs.length === 2, libs.join(" | "));
  check("反斜杠还原为单个", libs[0] === "D:\\Program\\Steam", libs[0]);
  check("第二库正确", libs[1] === "E:\\SteamLibrary", libs[1]);
  check("空串不产生条目", steam.parseLibraryFolders('"path" ""').length === 0);

  console.log("\n[2] 真实环境探测");
  const env = await steam.detectSteam();
  check("检测到 Steam", env.installed, env.steamPath);
  check("AppID 正确", steam.GAME_APP_ID === "1468810");
  check("库列表非空", env.libraries.length > 0, env.libraries.join(" | "));
  const lower = env.libraries.map((l) => l.toLowerCase());
  check("库列表无大小写重复", new Set(lower).size === lower.length, lower.join(" | "));

  console.log("\n[3] 已下载扫描（真实目录）");
  const items = await steam.listDownloaded(env.workshopDirs);
  check("扫描不抛异常", Array.isArray(items), `${items.length} 条`);
  check("条目 ID 均为数字", items.every((i) => /^\d+$/.test(i.id)));

  console.log("\n[4] 已下载扫描（临时目录模拟）");
  const root = join(tmpdir(), `gg-ws-mock-${Date.now()}`);
  const dir = join(root, "1468810");
  const modA = join(dir, "2814703549", "ModExportData");
  fs.mkdirSync(join(modA, "ModAssets"), { recursive: true });
  fs.writeFileSync(join(modA, "ModExportData.cache"), "x");
  fs.writeFileSync(join(modA, "ModAssets", "a.bin"), Buffer.alloc(1024));
  fs.mkdirSync(join(dir, "999"), { recursive: true });
  fs.writeFileSync(join(dir, "999", "b.txt"), Buffer.alloc(512));
  fs.mkdirSync(join(dir, "notanumber"), { recursive: true });

  const mock = await steam.listDownloaded([dir]);
  check("扫到 2 个条目（忽略非数字目录）", mock.length === 2, mock.map((m) => m.id).join(","));
  const a = mock.find((m) => m.id === "2814703549");
  check("统计文件数正确", !!a && a.fileCount === 2, a && String(a.fileCount));
  check("统计字节正确", !!a && a.sizeBytes === 1025, a && String(a.sizeBytes));
  check("记录路径", !!a && a.path.includes("2814703549"));
  fs.rmSync(root, { recursive: true, force: true });

  console.log("\n[5] 非法输入");
  const bad = await steam.openWorkshopPage("abc");
  check("非法 ID 被拒绝", bad.ok === false, bad.message);

  console.log(`\n===== ${pass}/${pass + fail} 通过 =====`);
  if (fail) process.exit(1);
})().catch((e) => {
  console.error("异常：", e.message);
  process.exit(1);
});
