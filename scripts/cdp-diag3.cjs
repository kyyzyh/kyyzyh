// CDP 诊断3：强制恢复窗口（Browser.setWindowBounds）+ 查 busy 卡住原因 + 切 trainer 页再截图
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

  // 1) 窗口状态
  try {
    const w = await send("Browser.getWindowForTarget", { targetId: page.id }, 5000, "getWindow");
    console.log("window:", JSON.stringify(w));
    await send("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } }, 5000, "setBounds");
    console.log("[ok] setWindowBounds normal");
  } catch (e) { console.log("[fail] window bounds:", e.message); }

  try { await send("Target.activateTarget", { targetId: page.id }, 5000, "activate"); console.log("[ok] activateTarget"); }
  catch (e) { console.log("[fail] activate:", e.message); }
  try { await send("Page.bringToFront", {}, 5000, "front"); console.log("[ok] bringToFront"); }
  catch (e) { console.log("[fail] front:", e.message); }

  await wait(1500);
  console.log("visibility now:", JSON.stringify(await ev(`({hidden:document.hidden,vis:document.visibilityState,w:innerWidth,h:innerHeight})`)));

  // 2) busy 遮罩状态 + 是否挡住
  const busy = await ev(`(() => {
    const b = document.querySelector('.busy');
    if (!b) return { present: false };
    const cs = getComputedStyle(b);
    return { present: true, opacity: cs.opacity, display: cs.display, pos: cs.position, z: cs.zIndex, cls: b.className };
  })()`);
  console.log("busy overlay:", JSON.stringify(busy));

  // 3) 切到 trainer（等 out-in 过渡完成）
  const click = await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.includes('修改器'));if(!b)return 'nf';b.click();return 'ok'})()`);
  console.log("click:", click);
  await wait(2500);

  const struct = await ev(`(() => {
    const vs = [...document.querySelectorAll('.view')];
    return {
      viewCount: vs.length,
      views: vs.map(v => ({
        head: v.querySelector('h1,h2,.page-title,.ph-title')?.textContent?.trim(),
        mode: v.querySelector('.mode-title')?.textContent?.trim(),
        slots: v.querySelectorAll('.slot').length,
        cards: [...v.querySelectorAll('.card h3')].map(h=>h.textContent.trim()),
        attrs: v.querySelectorAll('.attr').length,
        filled: [...v.querySelectorAll('.attr input')].filter(i=>i.value!=='').length,
        total: v.querySelectorAll('.attr input').length
      }))
    };
  })()`);
  console.log("struct:", JSON.stringify(struct, null, 1));

  // 4) 截图
  try {
    const s = await send("Page.captureScreenshot", { format: "png" }, 15000, "shot");
    fs.writeFileSync(path.join(OUT, "diag3-trainer.png"), Buffer.from(s.data, "base64"));
    console.log("[ok] screenshot -> diag3-trainer.png");
  } catch (e) { console.log("[fail] screenshot:", e.message); }

  ws.close();
}
main().catch((e) => { console.error("DIAG ERROR:", e.message); process.exit(1); });
