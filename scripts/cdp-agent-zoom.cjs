// AI 助手设置面板局部放大验证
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

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send("Page.reload", { ignoreCache: true });
  await wait(3500);

  // 展开侧栏（若折叠）
  await ev(`(()=>{
    const sb=document.querySelector('.sidebar');
    if(sb && sb.classList.contains('collapsed')){
      const b=document.querySelector('.collapse-btn'); if(b) b.click();
    }
    return 1;
  })()`);
  await wait(600);

  // 进 AI 助手页
  const nav = await ev(`(()=>{
    const all=Array.from(document.querySelectorAll('.sidebar .item')).filter(e=>e.offsetParent!==null);
    const hit=all.find(e=>(e.querySelector('.item-label')?.innerText||'').trim()==='AI 助手');
    if(!hit) return 'miss';
    hit.click(); return 'ok';
  })()`);
  console.log("nav:", nav);
  await wait(1500);

  // 确保设置面板是展开的（幂等：已展开就不要点，免得又关上）
  await ev(`(()=>{
    const has=Array.from(document.querySelectorAll('.card')).some(c=>(c.innerText||'').includes('接口配置'));
    if(has) return 'already-open';
    const b=Array.from(document.querySelectorAll('.page-head .btn')).find(x=>(x.innerText||'').includes('设置'));
    if(b) b.click();
    return b?'clicked':'no-btn';
  })()`);
  await wait(1200);

  // 找到「接口配置」卡片，报告它的几何与内部是否溢出
  const geo = await ev(`(()=>{
    const cards=Array.from(document.querySelectorAll('.card'));
    const card=cards.find(c=>(c.innerText||'').includes('接口配置'));
    if(!card) return null;
    const head=card.querySelector('.card-head');
    const sw=card.querySelector('.card-head .check-line');
    const rows=Array.from(card.querySelectorAll('.row')).map(r=>{
      const kids=Array.from(r.children).map(k=>({
        tag:k.tagName.toLowerCase(),
        cls:k.className,
        text:(k.innerText||'').slice(0,40),
        x:Math.round(k.getBoundingClientRect().x),
        w:Math.round(k.getBoundingClientRect().width)
      }));
      return {rowW:Math.round(r.getBoundingClientRect().width), kids};
    });
    return {
      cardW:Math.round(card.getBoundingClientRect().width),
      cardScrollW:card.scrollWidth,
      headW:head?Math.round(head.getBoundingClientRect().width):null,
      switchText:sw?(sw.innerText||'').trim():null,
      switchRight:sw?Math.round(sw.getBoundingClientRect().right):null,
      rows
    };
  })()`);
  console.log("geo:", JSON.stringify(geo, null, 2));

  // 局部截图：接口配置卡片
  const box = await ev(`(()=>{
    const card=Array.from(document.querySelectorAll('.card')).find(c=>(c.innerText||'').includes('接口配置'));
    if(!card) return null;
    const r=card.getBoundingClientRect();
    return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)};
  })()`);
  if (box) {
    const s = await send("Page.captureScreenshot", {
      format: "png",
      clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 }
    });
    fs.writeFileSync(path.join(OUT, "ag-04-cfg-zoom.png"), Buffer.from(s.data, "base64"));
    console.log("shot: ag-04-cfg-zoom");
  }

  ws.close();
}
main().catch((e) => {
  console.error("FAIL", e.message);
  process.exit(1);
});
