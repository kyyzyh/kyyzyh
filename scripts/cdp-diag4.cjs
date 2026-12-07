// 诊断4：走 browser 级 CDP（/json/version）拿 windowId 并强制恢复窗口可见
const PORT = process.argv[2] || "9405";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, tag) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT " + tag)), ms))]);

function conn(url) {
  const ws = new WebSocket(url);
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
  const ready = new Promise((r, j) => { ws.addEventListener("open", r); ws.addEventListener("error", j); });
  const send = (method, params = {}, ms = 8000) =>
    withTimeout(
      new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params }));
      }),
      ms,
      method
    );
  return { ws, ready, send };
}

async function main() {
  const ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
  console.log("browser:", ver.Browser);
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");

  const b = conn(ver.webSocketDebuggerUrl);
  await b.ready;
  console.log("[ok] browser ws connected");

  try {
    const w = await b.send("Browser.getWindowForTarget", { targetId: page.id });
    console.log("window:", JSON.stringify(w));
    await b.send("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } });
    console.log("[ok] windowState=normal");
    const w2 = await b.send("Browser.getWindowForTarget", { targetId: page.id });
    console.log("window after:", JSON.stringify(w2));
  } catch (e) { console.log("[fail] bounds:", e.message); }

  try { await b.send("Target.activateTarget", { targetId: page.id }); console.log("[ok] activateTarget (browser)"); }
  catch (e) { console.log("[fail] activate:", e.message); }

  // page 级复查
  const p = conn(page.webSocketDebuggerUrl);
  await p.ready;
  await p.send("Page.enable");
  await p.send("Runtime.enable");
  const ev = async (expr) => {
    const r = await p.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };
  await wait(2000);
  console.log("visibility:", JSON.stringify(await ev(`({hidden:document.hidden,vis:document.visibilityState,w:innerWidth,h:innerHeight})`)));

  // 关掉可能的遮挡：把 busy 遮罩元素直接隐藏（仅验证用，不改源码）
  await ev(`(()=>{const b=document.querySelector('.busy');if(b)b.style.display='none';return !!b})()`);

  const click = await ev(`(()=>{const x=[...document.querySelectorAll('aside button')].find(e=>e.textContent.includes('修改器'));if(!x)return 'nf';x.click();return 'ok'})()`);
  console.log("click:", click);
  await wait(2500);

  console.log("views:", JSON.stringify(await ev(`(()=>{
    const vs=[...document.querySelectorAll('.view')];
    return vs.map(v=>({mode:v.querySelector('.mode-title')?.textContent?.trim(),slots:v.querySelectorAll('.slot').length,cards:[...v.querySelectorAll('.card h3')].map(h=>h.textContent.trim()),attrs:v.querySelectorAll('.attr').length,filled:[...v.querySelectorAll('.attr input')].filter(i=>i.value!=='').length,total:v.querySelectorAll('.attr input').length}));
  })()`), null, 1));

  try {
    const s = await p.send("Page.captureScreenshot", { format: "png" }, 15000);
    require("fs").writeFileSync(require("path").join(__dirname, "..", "npp-ref", "diag4-trainer.png"), Buffer.from(s.data, "base64"));
    console.log("[ok] screenshot -> diag4-trainer.png");
  } catch (e) { console.log("[fail] screenshot:", e.message); }

  p.ws.close();
  b.ws.close();
}
main().catch((e) => { console.error("DIAG ERROR:", e.message); process.exit(1); });
