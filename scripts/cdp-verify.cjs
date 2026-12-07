// 实机验证：重启后窗口可见 → 切修改器 → 检查输入框回填 → 截图
const fs = require("fs");
const path = require("path");
const PORT = process.argv[2] || "9405";
const OUT = path.join(__dirname, "..", "npp-ref");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, tag) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT " + tag)), ms))]);

async function main() {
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
  await new Promise((r, j) => { ws.addEventListener("open", r); ws.addEventListener("error", j); });
  const send = (m, p = {}, ms = 10000) =>
    withTimeout(
      new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method: m, params: p }));
      }),
      ms,
      m
    );
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.reload", { ignoreCache: true });

  // 等首屏扫描结束
  for (let i = 0; i < 60; i++) {
    await wait(1000);
    const busy = await ev(`!!document.querySelector('.busy') && getComputedStyle(document.querySelector('.busy')).opacity !== '0'`);
    if (!busy) { console.log("ready after", i + 1, "s"); break; }
  }

  console.log("visibility:", JSON.stringify(await ev(`({vis:document.visibilityState,w:innerWidth,h:innerHeight})`)));

  const click = await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.includes('修改器'));if(!b)return 'nf';b.click();return 'ok'})()`);
  console.log("click:", click);
  await wait(3000);

  const info = await ev(`(() => {
    const v = document.querySelector('.view');
    if (!v) return { err: 'no .view' };
    const rows = [...v.querySelectorAll('.attr')].map(a => ({
      label: a.querySelector('label')?.textContent.trim(),
      value: a.querySelector('input')?.value ?? ''
    }));
    return {
      mode: v.querySelector('.mode-title')?.textContent.trim(),
      slots: v.querySelectorAll('.slot').length,
      cards: [...v.querySelectorAll('.card h3')].map(h => h.textContent.trim()),
      filled: rows.filter(r => r.value !== '').length,
      total: rows.length,
      rows
    };
  })()`);
  console.log("mode:", info.mode, "| slots:", info.slots, "| cards:", JSON.stringify(info.cards));
  console.log("filled:", info.filled, "/", info.total);
  console.log("rows:", JSON.stringify(info.rows, null, 1));

  try {
    const s = await send("Page.captureScreenshot", { format: "png" }, 20000);
    fs.writeFileSync(path.join(OUT, "v2-trainer-filled.png"), Buffer.from(s.data, "base64"));
    console.log("[ok] screenshot -> v2-trainer-filled.png");
  } catch (e) { console.log("[fail] screenshot:", e.message); }

  ws.close();
}
main().catch((e) => { console.error("ERROR:", e.message); process.exit(1); });
