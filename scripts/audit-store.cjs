// 审计模板中 s.xxx 是否漏写 .value
const fs = require("fs");
const path = require("path");

const storeSrc = fs.readFileSync(path.join(__dirname, "..", "src", "store.ts"), "utf8");

// 收集所有 ref/computed 名称
const names = new Set();
for (const m of storeSrc.matchAll(/const\s+([A-Za-z0-9_]+)\s*=\s*(ref|computed|reactive)\(/g)) {
  names.add(m[1]);
}
// 排除 reactive 的（confirmState/editForm 等不需要 .value）
const reactiveNames = new Set();
for (const m of storeSrc.matchAll(/const\s+([A-Za-z0-9_]+)\s*=\s*reactive\(/g)) {
  reactiveNames.add(m[1]);
}
// 常量数组不需要
names.delete("WS_SORTS");

const files = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".vue")) files.push(p);
  }
}
walk(path.join(__dirname, "..", "src"));

let issues = 0;
for (const f of files) {
  const src = fs.readFileSync(f, "utf8");
  const tplStart = src.indexOf("<template>");
  const tplEnd = src.lastIndexOf("</template>");
  if (tplStart < 0 || tplEnd < 0) continue;
  const tpl = src.slice(tplStart, tplEnd);

  for (const name of names) {
    // 匹配 s.name 后面不是 .value 也不是字母数字
    const re = new RegExp(`\\bs\\.${name}(?![A-Za-z0-9_])(?!\\.value)`, "g");
    const hits = [...tpl.matchAll(re)];
    if (hits.length) {
      for (const h of hits) {
        // 计算行号
        const idx = h.index;
        const line = tpl.slice(0, idx).split("\n").length;
        const snippet = tpl.slice(Math.max(0, idx - 40), idx + 40).replace(/\n/g, " ");
        console.log(`${path.relative(process.cwd(), f)}:${line}  s.${name}  ...${snippet}...`);
        issues++;
      }
    }
  }
}
console.log(`\n共 ${issues} 处疑似漏写 .value`);
