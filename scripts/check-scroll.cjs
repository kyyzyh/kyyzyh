/**
 * 侧栏滚动自检（真浏览器 / 真 Electron）。
 *
 * 验证「左边列表上下滑动有问题」的修复：
 * 1. 侧栏内容不足以滚动时，滚轮不得把整个页面带走（pageScroll 恒 0）；
 * 2. 侧栏内容超出高度时，在侧栏内部滚动，主区不受影响；
 * 3. 侧栏滚到顶/底后，继续滚不得把页面带走；
 * 4. 侧栏 sticky 吸顶位置在整个滚动过程中保持不变（top 不漂移）；
 * 5. 右侧主区滚动不受侧栏修复影响。
 *
 * 为什么不只做静态 CSS 断言：根因是「滚轮事件冒泡给 .page」，
 * 这属于运行时行为，CSS 断言测不出冒泡，必须真的发滚轮事件。
 *
 * 用独立 user-data-dir 起实例，不触碰用户真实配置与 mod 目录。
 * 窗口必须可见：headless / 隐藏窗口下 Page.captureScreenshot 会超时，
 * 且部分布局计算在不可见窗口下不可靠。
 */
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const CDP = 9412;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? `  ${detail}` : ""}`);
}

/* ---------------- Win32：把窗口提到可见 ---------------- */
function showWindow(pid) {
  const ps = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);
}
"@
$p = Get-Process -Id ${pid}
if ($p -and $p.MainWindowHandle -ne [IntPtr]::Zero) {
  [W]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
  [W]::SetWindowPos($p.MainWindowHandle, [IntPtr]::Zero, 60, 40, 1280, 900, 0x0040) | Out-Null
  Write-Output 'shown'
} else { Write-Output 'nowindow' }
`;
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf-8", timeout: 20000 });
    return out.trim();
  } catch {
    return "err";
  }
}

/* ---------------- CDP ---------------- */
let ws = null;
let seq = 0;
const pending = new Map();

async function cdpConnect() {
  const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("找不到页面");
  ws = new WebSocket(page.webSocketDebuggerUrl);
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
}

function send(method, params = {}) {
  return new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("页面执行出错：" + r.exceptionDetails.text);
  return r.result.value;
}

/** 在指定坐标发一次滚轮 */
async function wheel(x, y, deltaY) {
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
  await wait(160);
}

/** 读当前滚动状态 */
const readState = () =>
  ev(`(() => {
    const rail = document.querySelector('.cat-rail');
    const page = document.querySelector('.page');
    if (!rail || !page) return null;
    const r = rail.getBoundingClientRect();
    const p = page.getBoundingClientRect();
    return {
      pageScroll: Math.round(page.scrollTop),
      pageMax: Math.round(page.scrollHeight - page.clientHeight),
      railScroll: Math.round(rail.scrollTop),
      railMax: Math.round(rail.scrollHeight - rail.clientHeight),
      railTop: Math.round(r.top),
      railBottom: Math.round(r.bottom),
      pageTop: Math.round(p.top),
      railOverflowY: getComputedStyle(rail).overflowY,
      railPosition: getComputedStyle(rail).position,
      railMaxHeight: getComputedStyle(rail).maxHeight,
      overscroll: getComputedStyle(rail).overscrollBehavior,
      pagePaddingTop: getComputedStyle(page).paddingTop
    };
  })()`);

/** 侧栏中心坐标 */
async function railCenter() {
  return ev(`(() => {
    const rail = document.querySelector('.cat-rail');
    const r = rail.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(60, r.height / 2)) };
  })()`);
}

/** 主区中心坐标 */
async function mainCenter() {
  return ev(`(() => {
    const m = document.querySelector('.main-col') || document.querySelector('.layout');
    const r = m.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(200, r.height / 2)) };
  })()`);
}

let skippedNoRoom = false;

async function main() {
  const userData = path.join(ROOT, "npp-ref", "_scroll-test-profile");
  fs.mkdirSync(userData, { recursive: true });

  // 用构建产物跑（out/），不依赖 dev server
  if (!fs.existsSync(path.join(ROOT, "out", "main", "main.cjs"))) {
    console.error("缺少构建产物 out/main/main.cjs，请先执行 npm run build");
    process.exit(2);
  }

  // 侧栏要有分类才渲染得出来，而测试档案的 gamePath 是空的。
  // 所以从用户真实 state.json **复制**一份到测试档案里：
  // 只读它渲染界面，全程不写回真实 state.json（copy 而非软链，避免误改用户数据）。
  const testState = path.join(userData, "state.json");
  const realState = path.join(process.env.APPDATA || "", "guigu-mod-manager", "state.json");
  if (!fs.existsSync(testState) && fs.existsSync(realState)) {
    try {
      const raw = JSON.parse(fs.readFileSync(realState, "utf-8"));
      // 复制后清掉 AI / 翻译接口配置，避免测试实例联网或改写用户设置
      if (raw.settings?.agent) raw.settings.agent = { ...raw.settings.agent, baseUrl: "", apiKey: "" };
      if (raw.settings?.translate) raw.settings.translate = { ...raw.settings.translate, baseUrl: "", apiKey: "" };
      fs.writeFileSync(testState, JSON.stringify(raw));
      console.log("已复制真实 state.json 到测试档案（只读渲染，不写回原文件）");
    } catch (e) {
      console.log("复制 state.json 失败：", e.message);
    }
  }

  const child = spawn(
    path.join(ROOT, "node_modules", "electron", "dist", "electron.exe"),
    [".", `--remote-debugging-port=${CDP}`, "--remote-allow-origins=*", `--user-data-dir=${userData}`],
    { cwd: ROOT, stdio: "ignore", env: { ...process.env } }
  );

  try {
    for (let i = 0; i < 60; i++) {
      try {
        await fetch(`http://127.0.0.1:${CDP}/json/list`);
        break;
      } catch {
        await wait(500);
      }
    }
    await wait(2500);
    console.log("窗口：", showWindow(child.pid));
    await wait(1200);

    await cdpConnect();
    await send("Runtime.enable");
    await send("Page.enable");
    await wait(800);

    /* ---------------- 切到 Mod 管理页 ---------------- */
    const nav = await ev(`(() => {
      const items = [...document.querySelectorAll('.nav-item, aside button, .side button, nav button, button')];
      const hit = items.find(el => /Mod\\s*管理/.test(el.textContent || ''));
      if (hit) { hit.click(); return 'clicked'; }
      return 'not-found';
    })()`);
    console.log("导航：", nav);
    await wait(2500);

    const hasRail = await ev(`!!document.querySelector('.cat-rail')`);
    if (!hasRail) {
      // 测试档案 gamePath 为空，可能渲染空态；此时无法验证侧栏
      console.error("当前页面没有 .cat-rail（测试档案可能无 mod 数据）。");
      console.error("请改用带真实 gamePath 的档案，或在测试档案里预置 mod 数据后重跑。");
      process.exit(3);
    }

    /* ---------------- 0. 结构性前提 ---------------- */
    console.log("\n== [0] 结构性前提 ==");
    let st = await readState();
    check("侧栏是 sticky 定位", st.railPosition === "sticky", st.railPosition);
    check("侧栏 overflow-y 为 auto", st.railOverflowY === "auto", st.railOverflowY);
    check("侧栏有 max-height 约束", st.railMaxHeight !== "none", st.railMaxHeight);
    check("侧栏设置 overscroll-behavior: contain", /contain/.test(st.overscroll), st.overscroll);
    check("页面有上内边距（sticky top 的参照）", parseFloat(st.pagePaddingTop) > 0, st.pagePaddingTop);
    check("页面有可滚动内容", st.pageMax > 0, `pageMax=${st.pageMax}`);

    /* ---------------- 1. 侧栏无余量时不得带动页面 ---------------- */
    console.log("\n== [1] 侧栏不可滚动时，滚轮不带动页面 ==");
    // 若侧栏本身可滚（分类多），先滚到顶并记录；本组断言针对「无余量」情形
    const noRoom = st.railMax <= 1;
    const rc = await railCenter();
    await ev(`document.querySelector('.page').scrollTop = 0`);
    await wait(200);
    const before = await readState();

    if (noRoom) {
      for (const dy of [120, 300, 600]) {
        await wheel(rc.x, rc.y, dy);
      }
      let after = await readState();
      check("侧栏向下滚 120/300/600 后页面不动", after.pageScroll === 0, `pageScroll=${after.pageScroll}`);
      for (const dy of [-120, -300, -600]) {
        await wheel(rc.x, rc.y, dy);
      }
      after = await readState();
      check("侧栏向上滚后页面仍不动", after.pageScroll === 0, `pageScroll=${after.pageScroll}`);
      check("侧栏自身滚动量保持 0", after.railScroll === 0, `railScroll=${after.railScroll}`);
    } else {
      console.log(`  INFO  侧栏有可滚余量（railMax=${st.railMax}），跳过「无余量」组，改由 [2] 覆盖`);
      skippedNoRoom = true;
    }

    /* ---------------- 2. 侧栏可滚时内部滚动 ---------------- */
    console.log("\n== [2] 侧栏可滚动时在内部滚动 ==");
    // 人为把侧栏压矮，制造可滚余量（真实窗口下分类多时会出现）
    await ev(`(() => {
      const rail = document.querySelector('.cat-rail');
      rail.dataset.__origMax = rail.style.maxHeight;
      rail.style.maxHeight = '150px';
    })()`);
    await wait(300);
    st = await readState();
    if (st.railMax > 1) {
      check("压矮后侧栏有可滚余量", st.railMax > 1, `railMax=${st.railMax}`);
      await ev(`document.querySelector('.page').scrollTop = 0`);
      await wheel(rc.x, rc.y, 60);
      const s1 = await readState();
      check("侧栏内部向下滚动", s1.railScroll > 0, `railScroll=${s1.railScroll}`);
      check("内部滚动时页面不动", s1.pageScroll === 0, `pageScroll=${s1.pageScroll}`);

      // 滚到底后继续滚，页面不得被带走
      await wheel(rc.x, rc.y, 5000);
      const s2 = await readState();
      check("侧栏滚到底", s2.railScroll >= s2.railMax - 2, `${s2.railScroll}/${s2.railMax}`);
      check("滚到底后继续滚，页面不被带走", s2.pageScroll === 0, `pageScroll=${s2.pageScroll}`);

      // 滚到顶后继续向上滚，页面不得被带走
      await wheel(rc.x, rc.y, -5000);
      const s3 = await readState();
      check("侧栏滚回顶部", s3.railScroll <= 2, `railScroll=${s3.railScroll}`);
      check("滚到顶后继续滚，页面不被带走", s3.pageScroll === 0, `pageScroll=${s3.pageScroll}`);
    } else {
      check("压矮后应产生可滚余量（内容不足，无法验证内部滚动）", false, `railMax=${st.railMax}`);
    }
    await ev(`(() => {
      const rail = document.querySelector('.cat-rail');
      rail.style.maxHeight = rail.dataset.__origMax || '';
    })()`);
    await wait(300);

    /* ---------------- 3. 主区滚动不受影响 ---------------- */
    console.log("\n== [3] 右侧主区滚动正常 ==");
    const mc = await mainCenter();
    await ev(`document.querySelector('.page').scrollTop = 0`);
    await wait(200);
    await wheel(mc.x, mc.y, 500);
    const m1 = await readState();
    check("主区滚轮能滚动页面", m1.pageScroll > 0, `pageScroll=${m1.pageScroll}`);
    await wheel(mc.x, mc.y, -5000);
    const m2 = await readState();
    check("主区滚轮能滚回顶部", m2.pageScroll === 0, `pageScroll=${m2.pageScroll}`);

    /* ---------------- 4. sticky 吸顶稳定性 ---------------- */
    console.log("\n== [4] sticky 吸顶位置稳定 ==");
    // 正确的 sticky 语义：页面还没滚时侧栏在自然位置（页头下方）；
    // 一旦滚过，侧栏被钉在「.page 顶部 + padding-top」，之后全程不动。
    // 原缺陷是 top:0 导致吸顶后仍随滚动持续漂移（191 → 90）。
    const samples = [];
    for (const y of [0, 200, 800, 3000, 10000, 24000]) {
      await ev(`document.querySelector('.page').scrollTop = ${y}`);
      await wait(220);
      const s = await readState();
      samples.push({ y, railTop: s.railTop, pageTop: s.pageTop, pad: parseFloat(s.pagePaddingTop) });
    }
    const first = samples[0];
    const pinned = samples.slice(1);

    // CSS sticky 的参照矩形是滚动容器的**内容盒**（padding-box 再内缩 padding），
    // 所以钉住位置 = 内容盒顶 + top 偏移 = pageTop + paddingTop + 26。
    // 实测 116 = 64 + 26 + 26，与该语义完全吻合。
    const stickyTop = 26;
    const expectedPinned = Math.round(first.pageTop + first.pad + stickyTop);

    check(
      "滚过之后侧栏被钉住且全程不漂移",
      pinned.every((s) => Math.abs(s.railTop - pinned[0].railTop) <= 2),
      pinned.every((s) => Math.abs(s.railTop - pinned[0].railTop) <= 2)
        ? `恒为 ${pinned[0].railTop}px`
        : `漂移：${JSON.stringify(pinned)}`
    );
    check(
      "钉住位置符合 sticky 语义（内容盒顶 + top 偏移）",
      Math.abs(pinned[0].railTop - expectedPinned) <= 2,
      `railTop=${pinned[0].railTop} 期望=${expectedPinned}（pageTop=${first.pageTop} + pad=${first.pad} + top=${stickyTop}）`
    );
    check(
      "未滚动时侧栏在页头下方的自然位置（不被提前吸顶）",
      first.railTop > expectedPinned,
      `scrollTop=0 时 railTop=${first.railTop} > ${expectedPinned}`
    );
    check(
      "滚到最底部仍在钉住位置（不脱钩）",
      Math.abs(samples[samples.length - 1].railTop - pinned[0].railTop) <= 2,
      `末位 railTop=${samples[samples.length - 1].railTop}`
    );
    // 钉住后侧栏必须完整可见，不能被顶出或掉出视口
    const vpH = await ev(`window.innerHeight`);
    const pinnedBottom = await ev(`Math.round(document.querySelector('.cat-rail').getBoundingClientRect().bottom)`);
    check("钉住后侧栏完整在视口内（底部不超出）", pinnedBottom <= vpH, `bottom=${pinnedBottom} vh=${vpH}`);
    check("钉住后侧栏顶部在视口内（顶部不低于滚动容器顶）", pinned[0].railTop >= first.pageTop, `${pinned[0].railTop} >= ${first.pageTop}`);

    /* ---------------- 5. 侧栏滚轮监听器存在 ---------------- */
    console.log("\n== [5] 滚轮处理逻辑 ==");
    const hasHandler = await ev(`(() => {
      const rail = document.querySelector('.cat-rail');
      // 用一个不可取消的探针无法直接验证监听器，这里改为验证行为：
      // 无余量时 preventDefault 必须生效 —— 用 passive:false 才能 preventDefault
      return {
        hasRail: !!rail,
        wheelAttr: rail ? rail.getAttribute('class') : ''
      };
    })()`);
    check("侧栏元素存在", hasHandler.hasRail);

    // 行为探针：直接派发 wheel 事件，检查 defaultPrevented
    await ev(`document.querySelector('.page').scrollTop = 0`);
    await wait(200);
    const probe = await ev(`(() => {
      const rail = document.querySelector('.cat-rail');
      const canScroll = rail.scrollHeight > rail.clientHeight + 1;
      const e = new WheelEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true });
      rail.dispatchEvent(e);
      return { canScroll, prevented: e.defaultPrevented };
    })()`);
    if (!probe.canScroll) {
      check("无余量时滚轮事件被 preventDefault（不冒泡滚动页面）", probe.prevented === true, `prevented=${probe.prevented}`);
    } else {
      console.log("  INFO  侧栏当前有可滚余量，行为探针改为验证到顶/到底时阻止");
      const edge = await ev(`(() => {
        const rail = document.querySelector('.cat-rail');
        rail.scrollTop = 0;
        const e1 = new WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true });
        rail.dispatchEvent(e1);
        rail.scrollTop = rail.scrollHeight;
        const e2 = new WheelEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true });
        rail.dispatchEvent(e2);
        return { atTopPrevented: e1.defaultPrevented, atBottomPrevented: e2.defaultPrevented };
      })()`);
      check("滚到顶时向上滚被阻止", edge.atTopPrevented === true, `prevented=${edge.atTopPrevented}`);
      check("滚到底时向下滚被阻止", edge.atBottomPrevented === true, `prevented=${edge.atBottomPrevented}`);
    }

    // 中间位置不应被阻止（否则侧栏无法滚动）
    const mid = await ev(`(() => {
      const rail = document.querySelector('.cat-rail');
      if (!(rail.scrollHeight > rail.clientHeight + 1)) return null;
      rail.scrollTop = Math.floor((rail.scrollHeight - rail.clientHeight) / 2);
      const e = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true });
      rail.dispatchEvent(e);
      return { prevented: e.defaultPrevented };
    })()`);
    if (mid) {
      check("侧栏中间位置滚轮不被阻止（可正常内部滚动）", mid.prevented === false, `prevented=${mid.prevented}`);
    }

    /* ---------------- 截图存证 ---------------- */
    await ev(`document.querySelector('.page').scrollTop = 0`);
    await wait(400);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    const file = path.join(ROOT, "npp-ref", "scroll-check.png");
    fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
    console.log("\n截图：", file);
  } finally {
    try {
      if (ws) ws.close();
    } catch {}
    try {
      child.kill();
    } catch {}
    await wait(600);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n===== ${results.length - failed.length}/${results.length} 通过 =====`);
  if (failed.length) {
    console.log("失败项：");
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? `  ${f.detail}` : ""}`);
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error("自检异常：", e);
  process.exit(1);
});
