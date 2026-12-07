// 新增四功能截图验证：历史 / 冲突 / 内容树 / 翻译
const fs = require("fs");
const path = require("path");
const PORT = process.argv[2] || "9401";
const PREFIX = process.argv[3] || "f";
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
  const ev = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __err: r.exceptionDetails.text };
    return r.result.value;
  };
  const snap = async (n, clip) => {
    const p = { format: "png" };
    if (clip) p.clip = { ...clip, scale: 1 };
    const s = await send("Page.captureScreenshot", p);
    fs.writeFileSync(path.join(OUT, n + ".png"), Buffer.from(s.data, "base64"));
    console.log("shot:", n);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 950, deviceScaleFactor: 1, mobile: false });
  await wait(1500);

  const nav = async (label) => {
    const r = await ev(`(()=>{
      const target=${JSON.stringify(label)};
      const all=Array.from(document.querySelectorAll('.sidebar .item')).filter(e=>e.offsetParent!==null);
      const hit=all.find(e=>(e.querySelector('.item-label')?.innerText||'').trim()===target);
      if(!hit) return 'miss:'+all.map(e=>(e.querySelector('.item-label')?.innerText||'?')).join('|');
      hit.click(); return 'ok';
    })()`);
    await wait(1600);
    return r;
  };

  console.log("sidebar items:", await ev(`Array.from(document.querySelectorAll('.sidebar .item-label')).map(e=>e.innerText).join('|')`));

  // ---- 冲突检测 ----
  console.log("nav conflicts:", await nav("冲突检测"));
  await snap(`${PREFIX}-01-conflicts-intro`);
  console.log(
    "scan:",
    await ev(`(()=>{const b=Array.from(document.querySelectorAll('.view .btn.primary')).find(e=>/开始检测/.test(e.innerText));if(!b)return 'miss';b.click();return 'ok'})()`)
  );
  await wait(9000);
  const conflictSummary = await ev(`(()=>{
    const cards=Array.from(document.querySelectorAll('.sev-card'));
    return cards.map(c=>c.innerText.replace(/\\n/g,' ')).join(' | ');
  })()`);
  console.log("conflict stats:", conflictSummary);
  await snap(`${PREFIX}-02-conflicts-result`);

  const groupsInfo = await ev(`(()=>{
    const gs=Array.from(document.querySelectorAll('.groups .group'));
    return JSON.stringify({count:gs.length, first3: gs.slice(0,3).map(g=>g.querySelector('.path')?.innerText)});
  })()`);
  console.log("groups:", groupsInfo);

  // 点第一个冲突 mod 打开详情（顺便验证内容树）
  console.log(
    "open mod from conflict:",
    await ev(`(()=>{const c=document.querySelector('.group .mod-chip');if(!c)return 'miss';c.click();return 'ok'})()`)
  );
  await wait(2600);
  await snap(`${PREFIX}-03-drawer-tree`);
  const treeInfo = await ev(`(()=>{
    const box=document.querySelector('.tree-box');
    if(!box) return 'no-tree-box';
    return JSON.stringify({
      count: box.querySelector('.tb-count')?.innerText,
      topDirs: Array.from(box.querySelectorAll(':scope > ul > li > .line .nm')).map(e=>e.innerText)
    });
  })()`);
  console.log("tree:", treeInfo);

  // 展开第一个目录看子节点
  await ev(`(()=>{const b=document.querySelector('.tree-box ul > li.dir > .line');if(b)b.click();return 1})()`);
  await wait(600);
  await snap(`${PREFIX}-04-tree-expanded`);
  console.log(
    "tree children:",
    await ev(`document.querySelectorAll('.tree-box .children .line').length`)
  );

  await ev(`(()=>{const x=document.querySelector('.drawer .x');if(x)x.click();return 1})()`);
  await wait(700);

  // ---- 下载历史 ----
  console.log("nav history:", await nav("下载历史"));
  await snap(`${PREFIX}-05-history`);
  console.log(
    "history rows:",
    await ev(`JSON.stringify({rows:document.querySelectorAll('.list .row').length, empty: Boolean(document.querySelector('.empty'))})`)
  );

  // ---- 翻译 ----
  console.log("nav mods:", await nav("Mod 管理"));
  await wait(800);
  console.log(
    "open translate:",
    await ev(`(()=>{const b=Array.from(document.querySelectorAll('.view .btn')).find(e=>/翻译名称/.test(e.innerText));if(!b)return 'miss';b.click();return 'ok'})()`)
  );
  await wait(1200);
  await snap(`${PREFIX}-06-translate-dialog`);
  console.log(
    "translate preview:",
    await ev(`(()=>{const b=Array.from(document.querySelectorAll('.dialog .btn')).find(e=>/生成预览/.test(e.innerText));if(!b)return 'miss';b.click();return 'ok'})()`)
  );
  await wait(6000);
  const tr = await ev(`(()=>{
    const rows=Array.from(document.querySelectorAll('.dialog .rows .row'));
    return JSON.stringify({rows:rows.length, sample: rows.slice(0,6).map(r=>r.innerText.replace(/\\n/g,' → '))});
  })()`);
  console.log("translate result:", tr);
  await snap(`${PREFIX}-07-translate-preview`);

  // 设置页签
  await ev(`(()=>{const b=Array.from(document.querySelectorAll('.dialog .tabs button')).find(e=>/AI 接口/.test(e.innerText));if(b)b.click();return 1})()`);
  await wait(700);
  await snap(`${PREFIX}-08-translate-settings`);

  await ev(`(()=>{const b=Array.from(document.querySelectorAll('.dialog .btn')).find(e=>e.innerText.trim()==='取消');if(b)b.click();return 1})()`);
  await wait(600);

  // 设置页里的翻译配置入口
  console.log("nav settings:", await nav("设置"));
  await snap(`${PREFIX}-09-settings`);

  ws.close();
  console.log("DONE");
}
main().catch((e) => {
  console.error("FAIL", e.message);
  process.exit(1);
});
