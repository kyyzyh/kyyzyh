// 验证缓存路径与全量重算的结果完全一致（真实库，259 个 mod）
const PORT = process.argv[2] || "9405";
const fsp = require("node:fs/promises");
const path = require("node:path");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function walkStats(root) {
  let fileCount = 0;
  let sizeBytes = 0;
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isSymbolicLink()) {
        fileCount += 1;
        continue;
      }
      if (e.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (e.isFile()) {
        fileCount += 1;
        try {
          const s = await fsp.lstat(full);
          sizeBytes += s.size;
        } catch {}
      }
    }
  }
  return { fileCount, sizeBytes };
}

(async () => {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    }
  });
  await new Promise((r, j) => {
    ws.addEventListener("open", r);
    ws.addEventListener("error", j);
  });
  const send = (m, p = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { resolve: res, reject: rej });
      ws.send(JSON.stringify({ id, method: m, params: p }));
    });
  const ev = async (e) => {
    const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };
  await send("Runtime.enable");
  await wait(500);

  const mods = await ev(`(async () => (await window.guigu.scanMods()))()`);
  console.log(`应用返回 ${mods.length} 个 mod，逐个与全量重算比对…`);

  let bad = 0;
  for (const m of mods) {
    const truth = await walkStats(m.actualPath);
    if (truth.fileCount !== m.fileCount || truth.sizeBytes !== m.sizeBytes) {
      bad++;
      if (bad <= 5) {
        console.log(`  ✗ ${m.folderName}: 应用 ${m.fileCount}/${m.sizeBytes} vs 实际 ${truth.fileCount}/${truth.sizeBytes}`);
      }
    }
  }
  console.log(bad === 0 ? `\n✓ 全部 ${mods.length} 个 mod 的体积/文件数与全量重算一致` : `\n✗ ${bad} 个不一致`);

  // hasPreview / hasCache 与磁盘核对
  let badPreview = 0;
  let badCache = 0;
  for (const m of mods) {
    const hasCacheFile = await fsp
      .access(path.join(m.actualPath, "ModExportData.cache"))
      .then(() => true)
      .catch(() => false);
    if (hasCacheFile !== m.hasCache) badCache++;
    if (m.hasPreview) {
      // 应用说有预览，那文件必须存在
      const p = path.join(m.actualPath, "ModProjectPreview.png");
      const ok = await fsp.access(p).then(() => true).catch(() => false);
      if (!ok) badPreview++;
    }
  }
  console.log(`hasCache 不一致: ${badCache}`);
  console.log(`hasPreview 声称有但文件不存在: ${badPreview}`);

  ws.close();
  process.exit(bad === 0 && badCache === 0 && badPreview === 0 ? 0 : 1);
})().catch((e) => {
  console.error("FAIL", e.message);
  process.exit(1);
});
