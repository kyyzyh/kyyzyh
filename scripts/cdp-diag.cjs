// CDP 诊断：逐步打点 + 每步超时，定位脚本挂起位置
const PORT = process.argv[2] || "9405";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, tag) =>
  Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT " + tag)), ms)),
  ]);

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  console.log("target:", page.id, page.url);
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
  const send = (m, p = {}, ms = 15000, tag = m) =>
    withTimeout(
      new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method: m, params: p }));
      }),
      ms,
      tag
    );
  const ev = async (expr, ms = 15000) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, ms, "eval");
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };

  const step = async (name, fn) => {
    const t = Date.now();
    try {
      const r = await fn();
      console.log(`[ok] ${name} (${Date.now() - t}ms)`);
      return r;
    } catch (e) {
      console.log(`[FAIL] ${name} (${Date.now() - t}ms): ${e.message}`);
      throw e;
    }
  };

  await step("Page.enable", () => send("Page.enable"));
  await step("Runtime.enable", () => send("Runtime.enable"));
  await step("metrics", () =>
    send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 950, deviceScaleFactor: 1, mobile: false })
  );
  await step("body text head", async () => {
    const t = await ev(`document.body.innerText.slice(0,300)`);
    console.log("  body:", JSON.stringify(t));
    return t;
  });
  await step("busy?", async () => {
    const t = await ev(`document.body.innerText.includes('处理中')||document.body.innerText.includes('加载中')`);
    console.log("  busy:", t);
    return t;
  });
  await step("sidebar buttons", async () => {
    const t = await ev(`[...document.querySelectorAll('aside button')].map(b=>b.textContent.trim()).join('|')`);
    console.log("  sidebar:", t);
    return t;
  });
  await step("click 修改器", async () => {
    const t = await ev(`(()=>{const b=[...document.querySelectorAll('aside button')].find(x=>x.textContent.includes('修改器'));if(!b)return 'nf';b.click();return 'ok'})()`);
    console.log("  click:", t);
    return t;
  });
  await wait(1500);
  await step("view exists", async () => {
    const t = await ev(`(()=>{const v=document.querySelector('.view');if(!v)return 'no .view';return {title:v.querySelector('.mode-title')?.textContent.trim(),slots:v.querySelectorAll('.slot').length,cards:v.querySelectorAll('.card').length,attrs:v.querySelectorAll('.attr').length,inputs:[...v.querySelectorAll('.attr input')].slice(0,4).map(i=>i.value)}})()`);
    console.log("  view:", JSON.stringify(t));
    return t;
  });
  await step("screenshot", () => send("Page.captureScreenshot", { format: "png" }, 20000, "shot"));
  console.log("ALL DONE");
  ws.close();
}

main().catch((e) => {
  console.error("DIAG ERROR:", e.message);
  process.exit(1);
});
