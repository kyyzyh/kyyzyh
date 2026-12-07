// 把数据字典拷到 out/main/data。
// electron-vite 只打包 JS，不会带上 electron/data 里的 JSON；
// 少了这一步，主进程 loadCatalog 读到的是空目录，属性字典全空。
const fs = require("node:fs");
const path = require("node:path");

const src = path.resolve(__dirname, "..", "electron", "data");
const dest = path.resolve(__dirname, "..", "out", "main", "data");

if (!fs.existsSync(src)) {
  console.error("[copy-data] 源目录不存在:", src);
  process.exit(1);
}

fs.mkdirSync(dest, { recursive: true });
let n = 0;
for (const f of fs.readdirSync(src)) {
  if (!f.endsWith(".json")) continue;
  fs.copyFileSync(path.join(src, f), path.join(dest, f));
  n++;
}

// 拷完自检：属性字典为空说明上游数据坏了，早点报错而不是让界面静默空着
const attrs = JSON.parse(fs.readFileSync(path.join(dest, "attributes.json"), "utf8"));
if (!Array.isArray(attrs) || attrs.length === 0) {
  console.error("[copy-data] attributes.json 为空，修改器会读不到任何属性");
  process.exit(1);
}

console.log(`[copy-data] 已拷贝 ${n} 个 JSON 到 out/main/data（属性 ${attrs.length} 项）`);
