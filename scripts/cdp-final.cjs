// 最终验证：reload 后走真实 UI 路径
const fs = require("fs");
const path = require("path");
const PORT = process.argv[2] || "9405";
const OUT = path.join(__dirname, "..", "npp-ref");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
  const send = (m, p = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method: m, params: p })); });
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

  // 强制刷新，让 store 重新从磁盘读
  console.log("reload...");
  await send("Page.reload", { ignoreCache: true });
  await wait(6000);

  const nav = async (label) => {
    const r = await ev(`(()=>{
      const target=${JSON.stringify(label)};
      const all=Array.from(document.querySelectorAll('.sidebar .item')).filter(e=>e.offsetParent!==null);
      const hit=all.find(e=>(e.querySelector('.item-label')?.innerText||'').trim()===target);
      if(!hit) return 'miss';
      hit.click(); return 'ok';
    })()`);
    await wait(2000);
    return r;
  };

  // ---- 标签栏 ----
  console.log("\n=== 标签栏 ===");
  console.log("nav:", await nav("Mod 管理"));
  await wait(1500);
  await snap("n10-24-tagbar-final");
  console.log("tag bar:", await ev(`(()=>{
    const bar=document.querySelector('.tag-bar');
    if(!bar) return 'no-bar';
    const chips=Array.from(bar.querySelectorAll('.tag-chip')).map(e=>e.innerText.replace(/\\n/g,' '));
    return JSON.stringify({chips, count:chips.length});
  })()`));
  console.log("click 必装:", await ev(`(()=>{
    const hit=Array.from(document.querySelectorAll('.tag-chip')).find(e=>/必装/.test(e.innerText));
    if(!hit) return 'miss';
    hit.click(); return 'ok';
  })()`));
  await wait(1800);
  await snap("n10-25-tag-filtered-final");
  console.log("filtered:", await ev(`(()=>{
    const n=document.querySelectorAll('.card,.row').length;
    const on=document.querySelector('.tag-chip.on');
    return JSON.stringify({cards:n, activeTag:on?on.innerText.trim():null});
  })()`));
  await ev(`(()=>{const c=document.querySelector('.tag-chip.on');if(c)c.click();return 1})()`);
  await wait(1200);

  // ---- 拖拽 ----
  console.log("\n=== 拖拽 ===");
  const before = await ev(`JSON.stringify(Array.from(document.querySelectorAll('.card')).slice(0,3).map(c=>(c.querySelector('.name')?.innerText||'').trim().slice(0,14)))`);
  console.log("before:", before);
  console.log("drag:", await ev(`(()=>{
    const cs=Array.from(document.querySelectorAll('.card'));
    const a=cs[0], b=cs[1];
    const dt=new DataTransfer();
    a.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
    b.dispatchEvent(new DragEvent('dragover',{bubbles:true,dataTransfer:dt,cancelable:true}));
    const hover=b.className;
    b.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt,cancelable:true}));
    a.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:dt}));
    return JSON.stringify({hover});
  })()`));
  await wait(5000);
  await snap("n10-26-drag-final");
  const after = await ev(`JSON.stringify(Array.from(document.querySelectorAll('.card')).slice(0,3).map(c=>(c.querySelector('.name')?.innerText||'').trim().slice(0,14)))`);
  console.log("after:", after);
  console.log("changed:", before !== after);

  // ---- 档案导出 ----
  console.log("\n=== 档案导出 ===");
  console.log("nav:", await nav("配置档案"));
  await wait(2500);
  await snap("n10-27-profile-final");
  console.log("click export:", await ev(`(()=>{
    const b=Array.from(document.querySelectorAll('.view .card button')).find(e=>/导出/.test(e.innerText));
    if(!b) return 'miss';
    b.click(); return 'ok';
  })()`));
  await wait(3000);
  await snap("n10-28-export-final");
  console.log("export dialog:", await ev(`(()=>{
    const d=document.querySelector('.dialog');
    if(!d) return 'no-dialog';
    const pre=d.querySelector('pre');
    const txt=pre?pre.innerText:'';
    return JSON.stringify({len:txt.length, head:txt.slice(0,300)});
  })()`));

  ws.close();
  console.log("\nDONE");
}
main().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
