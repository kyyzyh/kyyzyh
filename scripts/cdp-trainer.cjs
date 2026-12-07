// 修改器（TrainerView）实机验证：切到 trainer 页，检查渲染 + 双模式徽章 + 队列区
const fs = require("fs");
const path = require("path");
const PORT = process.argv[2] || "9405";
const OUT = path.join(__dirname, "..", "npp-ref");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no page target");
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
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };
  const snap = async (n) => {
    const s = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, n + ".png"), Buffer.from(s.data, "base64"));
    console.log("shot:", n);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 950, deviceScaleFactor: 1, mobile: false });

  console.log("reload...");
  await send("Page.reload", { ignoreCache: true });
  console.log("reloaded");
  // 等首屏扫描完成（mod 有 258 个，扫描要几秒）
  for (let i = 0; i < 40; i++) {
    await wait(1000);
    const busy = await ev(`(() => {
      const t = document.body.innerText || '';
      return t.includes('处理中') || t.includes('加载中');
    })()`);
    if (!busy) { console.log("ready after", i + 1, "s"); break; }
  }
  await wait(1200);

  // 侧边栏里点「修改器」
  const clicked = await ev(`(() => {
    const btns = [...document.querySelectorAll('aside button')];
    const hit = btns.find(b => b.textContent.trim().includes('修改器'));
    if (!hit) return 'not-found';
    hit.click();
    return 'ok';
  })()`);
  console.log("click sidebar:", clicked);
  await wait(1800);
  await snap("t1-trainer-file-mode");

  // 读页面结构
  const info = await ev(`(() => {
    const v = document.querySelector('.view');
    if (!v) return { err: 'no .view' };
    return {
      mode: v.querySelector('.mode-title')?.textContent.trim(),
      sub: v.querySelector('.mode-sub')?.textContent.trim(),
      slots: v.querySelectorAll('.slot').length,
      cards: v.querySelectorAll('.card').length,
      attrs: v.querySelectorAll('.attr').length,
      pendingHint: v.querySelector('.pending-card .hint')?.textContent.trim().slice(0, 40)
    };
  })()`);
  console.log("page info:", JSON.stringify(info, null, 2));

  // 直接调 preload API 验证桥状态（不走 UI）
  const bridge = await ev(`(async () => {
    try {
      const st = await window.guigu.injectStatus();
      const run = await window.guigu.injectGameRunning();
      const inst = await window.guigu.injectModInstalled();
      return { st, run, inst };
    } catch (e) { return { err: String(e) }; }
  })()`);
  console.log("bridge:", JSON.stringify(bridge));

  // 验证队列：加一条 → 读 → 删
  const queue = await ev(`(async () => {
    try {
      const slots = await window.guigu.saveSlots();
      if (!slots.length) return { skip: 'no slots' };
      const dir = slots[0].path;
      const e = await window.guigu.pendingAdd(dir, 'attr', { key: 'hp', value: 12345 });
      const list = await window.guigu.pendingList();
      await window.guigu.pendingRemove(e.id);
      const after = await window.guigu.pendingList();
      return { added: e.label, listCount: list.reduce((n,g)=>n+g.items.length,0), afterCount: after.reduce((n,g)=>n+g.items.length,0) };
    } catch (err) { return { err: String(err) }; }
  })()`);
  console.log("queue:", JSON.stringify(queue));

  await wait(600);
  await snap("t2-trainer-verified");
  ws.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
