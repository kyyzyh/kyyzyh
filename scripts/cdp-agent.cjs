// AI 助手页实机截图验证（CDP）
// 前提：应用已启动且带 --remote-debugging-port=9405
const fs = require("fs");
const path = require("path");
const PORT = process.argv[2] || "9405";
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
  const snap = async (n) => {
    const s = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, n + ".png"), Buffer.from(s.data, "base64"));
    console.log("shot:", n);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false
  });

  // 重新加载以吃到新构建产物
  await send("Page.reload", { ignoreCache: true });
  await wait(3500);

  const vis = await ev(`document.visibilityState`);
  console.log("visibility:", vis);

  // 展开侧栏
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

  // 点进 AI 助手
  const navOk = await ev(`(()=>{
    const all=Array.from(document.querySelectorAll('.sidebar .item')).filter(e=>e.offsetParent!==null);
    const hit=all.find(e=>(e.querySelector('.item-label')?.innerText||'').trim()==='AI 助手');
    if(!hit) return 'miss:'+all.map(e=>(e.querySelector('.item-label')?.innerText||'?')).join('|');
    hit.click(); return 'ok';
  })()`);
  console.log("nav AI 助手:", navOk);
  await wait(1800);
  await snap("ag-01-chat");

  // 读一下界面上的关键状态
  const info = await ev(`(()=>{
    const head=document.querySelector('.page-head .sub')?.innerText||'';
    const banner=document.querySelector('.banner')?.innerText||'';
    const quick=Array.from(document.querySelectorAll('.quick-btn')).map(b=>b.innerText);
    const hasComposer=!!document.querySelector('.composer textarea');
    return {head, banner, quick, hasComposer};
  })()`);
  console.log("info:", JSON.stringify(info, null, 2));

  // 展开工具清单
  const toolsOk = await ev(`(()=>{
    const b=Array.from(document.querySelectorAll('.page-head .btn')).find(x=>(x.innerText||'').includes('工具清单'));
    if(!b) return 'no-btn';
    b.click(); return 'ok';
  })()`);
  console.log("tools panel:", toolsOk);
  await wait(1200);
  await snap("ag-02-tools");

  const toolStats = await ev(`(()=>{
    const groups=Array.from(document.querySelectorAll('.tool-group')).map(g=>({
      name:g.querySelector('.tool-group-name')?.innerText||'',
      granted:(g.querySelector('.pill')?.innerText||'')==='已授权',
      count:g.querySelectorAll('.tool').length
    }));
    const risks=Array.from(document.querySelectorAll('.tool-risk')).map(e=>e.innerText);
    const tally={};
    risks.forEach(r=>tally[r]=(tally[r]||0)+1);
    return {groups, tally, total:risks.length};
  })()`);
  console.log("toolStats:", JSON.stringify(toolStats, null, 2));

  // 展开设置面板
  const setOk = await ev(`(()=>{
    const b=Array.from(document.querySelectorAll('.page-head .btn')).find(x=>(x.innerText||'').includes('设置'));
    if(!b) return 'no-btn';
    b.click(); return 'ok';
  })()`);
  console.log("settings panel:", setOk);
  await wait(1200);
  await snap("ag-03-settings");

  const scopeInfo = await ev(`(()=>{
    const scopes=Array.from(document.querySelectorAll('.scope')).map(e=>({
      label:e.innerText.trim(),
      on:e.classList.contains('on')
    }));
    return {scopes, onCount:scopes.filter(s=>s.on).length};
  })()`);
  console.log("scopes:", JSON.stringify(scopeInfo, null, 2));

  ws.close();
  console.log("DONE");
}

main().catch((e) => {
  console.error("FAIL", e.message);
  process.exit(1);
});
