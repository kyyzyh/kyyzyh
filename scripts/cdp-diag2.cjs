// CDP 诊断2：查 busy 误报原因 + attrs 为 0 + 截图超时（窗口是否被遮挡/最小化）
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
  await new Promise((r, j) => {
    ws.addEventListener("open", r);
    ws.addEventListener("error", j);
  });
  const send = (m, p = {}, ms = 8000, tag = m) =>
    withTimeout(
      new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method: m, params: p }));
      }),
      ms,
      tag
    );
  const ev = async (expr, ms = 8000) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, ms, "eval");
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };

  await send("Page.enable");
  await send("Runtime.enable");

  // 1) busy 误报：谁含「处理中/加载中」
  const busySrc = await ev(`(() => {
    const out = [];
    const walk = (el) => {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) {
          const t = n.textContent;
          if (t && (t.includes('处理中') || t.includes('加载中'))) {
            out.push({ tag: el.tagName, cls: el.className, text: t.trim().slice(0, 40),
                       visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) });
          }
        } else if (n.nodeType === 1) walk(n);
      }
    };
    walk(document.body);
    return out;
  })()`);
  console.log("busy sources:", JSON.stringify(busySrc, null, 1));

  // 2) trainer 视图结构
  const struct = await ev(`(() => {
    const v = document.querySelector('.view');
    if (!v) return 'no .view';
    return {
      head: v.querySelector('h1,h2,.page-title')?.textContent?.trim(),
      modeTitle: v.querySelector('.mode-title')?.textContent?.trim(),
      modeSub: v.querySelector('.mode-sub')?.textContent?.trim(),
      slots: v.querySelectorAll('.slot').length,
      slotTexts: [...v.querySelectorAll('.slot')].map(s => s.textContent.trim().slice(0, 30)),
      cards: [...v.querySelectorAll('.card h3')].map(h => h.textContent.trim()),
      attrs: v.querySelectorAll('.attr').length,
      labels: [...v.querySelectorAll('.attr label')].slice(0, 5).map(l => l.textContent.trim()),
      hint: v.querySelector('.slot-card .hint')?.textContent?.trim()?.slice(0, 60),
      bodyLen: v.innerText.length
    };
  })()`);
  console.log("struct:", JSON.stringify(struct, null, 1));

  // 3) 窗口可见性
  const vis = await ev(`({ hidden: document.hidden, vis: document.visibilityState, w: innerWidth, h: innerHeight })`);
  console.log("visibility:", JSON.stringify(vis));

  // 4) bringToFront 后再截图
  try {
    await send("Page.bringToFront", {}, 5000, "bringToFront");
    console.log("[ok] bringToFront");
  } catch (e) { console.log("[fail] bringToFront", e.message); }

  try {
    const s = await send("Page.captureScreenshot", { format: "png" }, 12000, "shot");
    fs.writeFileSync(path.join(OUT, "diag-shot.png"), Buffer.from(s.data, "base64"));
    console.log("[ok] screenshot after bringToFront");
  } catch (e) { console.log("[fail] screenshot:", e.message); }

  ws.close();
}
main().catch((e) => { console.error("DIAG ERROR:", e.message); process.exit(1); });
