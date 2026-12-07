// 我方管理器截图脚本：逐页截图 + 关键交互
const fs = require("fs");
const path = require("path");
const PORT = process.argv[2] || "9351";
const PREFIX = process.argv[3] || "g2";
const OUT = path.join(__dirname, "..", "npp-ref");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no page");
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
  const ev = async (e) => {
    const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true });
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
  await wait(1200);

  const expanded = await ev(`(()=>{
    const sb=document.querySelector('.sidebar');
    if(sb && sb.classList.contains('collapsed')){
      const b=document.querySelector('.collapse-btn'); if(b){b.click(); return 'expanded';}
      return 'no-btn';
    }
    return 'already';
  })()`);
  console.log("sidebar:", expanded);
  await wait(700);

  const nav = async (label) => {
    const r = await ev(`(()=>{
      const target=${JSON.stringify(label)};
      const all=Array.from(document.querySelectorAll('.sidebar .item')).filter(e=>e.offsetParent!==null);
      const hit=all.find(e=>(e.querySelector('.item-label')?.innerText||'').trim()===target);
      if(!hit) return 'miss:'+all.map(e=>(e.querySelector('.item-label')?.innerText||'?')).join('|');
      hit.click(); return 'ok';
    })()`);
    await wait(1500);
    return r;
  };

  await nav("概览");
  await snap(PREFIX + "-01-dashboard");

  for (const [label, name] of [
    ["Mod 管理", "02-mods"],
    ["创意工坊", "03-workshop"],
    ["配置档案", "04-profiles"],
    ["备份恢复", "05-backups"],
    ["设置", "06-settings"]
  ]) {
    console.log(name, "->", await nav(label));
    await snap(`${PREFIX}-${name}`);
  }

  await nav("Mod 管理");
  await wait(600);

  const listOk = await ev(`(()=>{const b=document.querySelector('.view-toggle button[title="列表视图"]');if(b){b.click();return 'ok'}return 'miss'})()`);
  console.log("list view:", listOk);
  await wait(900);
  await snap(PREFIX + "-07-list");

  await ev(`(()=>{const b=document.querySelector('.view-toggle button[title="卡片视图"]');if(b)b.click();return 1})()`);
  await wait(800);
  await snap(PREFIX + "-08-grid");

  const drawerOk = await ev(`(()=>{
    const card=document.querySelector('.card[data-base]');
    if(!card) return 'no-card';
    const btn=card.querySelector('.ico-btn[title="详情"]');
    if(btn){btn.click();return 'ok'}
    return 'no-btn';
  })()`);
  console.log("drawer:", drawerOk);
  await wait(1100);
  await snap(PREFIX + "-09-drawer");

  await ev(`(()=>{const x=document.querySelector('.drawer .x');if(x)x.click();return 1})()`);
  await wait(700);

  const catOk = await ev(`(()=>{
    const items=Array.from(document.querySelectorAll('.cat-item')).filter(e=>!e.classList.contains('all'));
    if(!items.length) return 'miss';
    const hit=items.find(e=>(e.querySelector('.cat-name')?.innerText||'')==='前置') || items[0];
    hit.click(); return 'ok:'+(hit.querySelector('.cat-name')?.innerText||'');
  })()`);
  console.log("category:", catOk);
  await wait(1000);
  await snap(PREFIX + "-10-category");
  await ev(`(()=>{const b=document.querySelector('.cat-item.all');if(b)b.click();return 1})()`);
  await wait(700);

  await ev(`(()=>{const b=document.querySelector('.collapse-btn');if(b)b.click();return 1})()`);
  await wait(800);
  await snap(PREFIX + "-11-collapsed");
  await ev(`(()=>{const b=document.querySelector('.collapse-btn');if(b)b.click();return 1})()`);
  await wait(600);

  ws.close();
  console.log("DONE");
}
main().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
