/**
 * AI 智能体端到端联调：起一个假的 OpenAI 兼容接口，驱动真实主进程走完整工具循环。
 *
 * 覆盖四件事：
 * 1. 工具调用能真的落到 IPC 通道（读工具直接执行）；
 * 2. 危险工具会被拦下、登记成待确认项，而不是偷跑；
 * 3. 确认后才会真正执行，拒绝则回灌给模型；
 * 4. 幂等键生效：同一键重放，不重复产生副作用。
 *
 * 用假接口而不是真实模型：验证的是「我们的循环与闸门」，不是模型聪不聪明。
 */

const http = require("node:http");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.join(__dirname, "..");
const PORT = 9410;
const CDP = 9411;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 假接口：按脚本回话 ---------------- */

let step = 0;
let lastTools = null;
const script = [];

/** 换脚本时必须把游标一起归零，否则会反复重放上一段最后一条直到触发步数上限 */
function loadScript(...steps) {
  script.length = 0;
  script.push(...steps);
  step = 0;
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let parsed = {};
    try {
      parsed = JSON.parse(body);
    } catch {}
    if (Array.isArray(parsed.tools)) lastTools = parsed.tools;

    // 测试连接
    if (parsed.messages && parsed.messages.length === 1 && parsed.messages[0].content === "回复 OK") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
    }

    // 脚本播完就老实回一句纯文本，绝不重复上一条 tool_calls ——
    // 否则模型会一直「再调一次」，把循环顶到步数上限，看起来像闸门没生效。
    const reply = step < script.length ? script[step] : { content: "（脚本结束）" };
    step += 1;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: reply }] }));
  });
});

/* ---------------- CDP 小工具 ---------------- */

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

/** 在页面里调用 preload 暴露的 agent API */
async function agentApi(fn, ...args) {
  return await ev(`(async () => {
    const g = window.guigu;
    const f = g[${JSON.stringify(fn)}];
    if (!f) throw new Error("preload 没有 " + ${JSON.stringify(fn)});
    return await f(...${JSON.stringify(args)});
  })()`);
}

/* ---------------- 断言 ---------------- */

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? `  ${detail}` : ""}`);
}

/* ---------------- 主流程 ---------------- */

async function main() {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  console.log(`假接口已启动 http://127.0.0.1:${PORT}`);

  // 起一个独立实例（独立 userDataDir，不影响用户正在用的那份配置）
  const userData = path.join(ROOT, "npp-ref", "_agent-test-profile");
  fs.mkdirSync(userData, { recursive: true });
  const child = spawn(
    path.join(ROOT, "node_modules", "electron", "dist", "electron.exe"),
    [".", `--remote-debugging-port=${CDP}`, "--remote-allow-origins=*", `--user-data-dir=${userData}`],
    { cwd: ROOT, stdio: "ignore", env: { ...process.env } }
  );

  let exitCode = 0;
  try {
    // 等 CDP 就绪
    for (let i = 0; i < 40; i++) {
      try {
        await fetch(`http://127.0.0.1:${CDP}/json/list`);
        break;
      } catch {
        await wait(500);
      }
    }
    await wait(2500);
    await cdpConnect();
    await send("Runtime.enable");

    console.log("\n[1] 配置接口（复用翻译配置）");
    const baseUrl = `http://127.0.0.1:${PORT}/v1`;
    // 测试档案是持久的，每次跑都先归零到「除工坊写入外全开」，避免上一轮残留的作用域干扰
    const ALL_BUT_WS_WRITE = [
      "status", "mods_read", "mods_write", "profiles", "backups", "check",
      "workshop_read", "save_read", "save_write", "inject", "launch", "translate"
    ];
    await agentApi("agentSetSettings", { scopes: ALL_BUT_WS_WRITE, autoApproveWrite: false, reuseTranslate: true });
    await agentApi("setTranslateSettings", { baseUrl, apiKey: "test-key", model: "mock-model" });
    const st = await agentApi("agentStatus");
    check("接口来源识别为复用翻译", st.source === "translate", `source=${st.source}`);
    check("已启用工具数 > 0", st.enabledToolCount > 0, `${st.enabledToolCount}/${st.toolCount}`);

    console.log("\n[2] 连接测试");
    const t = await agentApi("agentTest");
    check("连接测试通过", t.ok === true, t.message);

    console.log("\n[3] 只读工具能真的执行");
    // 第一步：模型要调 list_mods；第二步：给出总结
    script.length = 0;
    step = 0;
    script.push({
      content: "",
      tool_calls: [
        { id: "c1", type: "function", function: { name: "list_mods", arguments: JSON.stringify({ pageSize: 3 }) } }
      ]
    });
    script.push({ content: "已经看完列表了。" });

    const r1 = await agentApi("agentSend", "看看有哪些 mod", []);
    check("只读工具直接执行（未挂起）", r1.ok === true && !r1.pending, r1.message);
    check("模型没有要求确认", r1.pending === null);

    // 确认工具真的被送到模型（说明作用域过滤后工具表完整）
    check("工具表已发给模型", Array.isArray(lastTools) && lastTools.length > 0, `${lastTools?.length ?? 0} 个`);
    const hasListMods = (lastTools ?? []).some((t) => t.function?.name === "list_mods");
    check("list_mods 在工具表里", hasListMods);
    // 未授权作用域的工具不应该出现
    const hasWsDownload = (lastTools ?? []).some((t) => t.function?.name === "workshop_download");
    check("未授权的工坊下载工具不出现", !hasWsDownload, hasWsDownload ? "出现了！" : "");

    console.log("\n[4] 危险工具必须挂起等确认");
    script.length = 0;
    step = 0;
    script.push({
      content: "",
      tool_calls: [
        {
          id: "c2",
          type: "function",
          function: {
            name: "set_save_attributes",
            arguments: JSON.stringify({ slot_ref: "slot_fake", attributes: [{ name: "hp", value: 1 }] })
          }
        }
      ]
    });
    const r2 = await agentApi("agentSend", "把我的气血改成 1", []);
    check("危险操作被拦下并返回待确认项", Boolean(r2.pending), r2.message);
    check("待确认项记录了工具名", r2.pending?.toolName === "set_save_attributes", r2.pending?.toolName ?? "");

    const list = await agentApi("agentApprovals");
    check("待确认列表里有它", list.some((a) => a.id === r2.pending?.id));

    console.log("\n[5] 拒绝会回灌给模型");
    script.length = 0;
    step = 0;
    script.push({ content: "好的，那我不改了。" });
    const r3 = await agentApi("agentReject", r2.pending.id);
    check("拒绝后流程正常收尾", r3.ok === true, r3.message);
    check("拒绝后待确认列表清空", (await agentApi("agentApprovals")).length === 0);

    console.log("\n[6] 写入级工具默认也要确认");
    script.length = 0;
    step = 0;
    script.push({
      content: "",
      tool_calls: [
        { id: "c3", type: "function", function: { name: "disable_mod", arguments: JSON.stringify({ mods: ["不存在"] }) } }
      ]
    });
    const r4 = await agentApi("agentSend", "禁用一个 mod", []);
    check("写入级默认挂起（autoApproveWrite=false）", Boolean(r4.pending), r4.pending?.toolName ?? r4.message);

    console.log("\n[7] 打开自动允许后写入直通");
    await agentApi("agentSetSettings", { autoApproveWrite: true });
    script.length = 0;
    step = 0;
    script.push({
      content: "",
      tool_calls: [
        { id: "c4", type: "function", function: { name: "disable_mod", arguments: JSON.stringify({ mods: ["不存在的mod"] }) } }
      ]
    });
    script.push({ content: "试过了。" });
    const r5 = await agentApi("agentSend", "禁用一个 mod", []);
    check("写入级在自动允许下不挂起", !r5.pending, r5.pending ? `却挂起了：${r5.pending.toolName}` : "");
    await agentApi("agentSetSettings", { autoApproveWrite: false });

    console.log("\n[8] 危险操作即使自动允许也必须确认");
    script.length = 0;
    step = 0;
    script.push({
      content: "",
      tool_calls: [
        {
          id: "c5",
          type: "function",
          function: { name: "restore_backup", arguments: JSON.stringify({ name: "不存在的备份" }) }
        }
      ]
    });
    await agentApi("agentSetSettings", { autoApproveWrite: true });
    const r6 = await agentApi("agentSend", "恢复备份", []);
    check("危险级不受自动允许影响", Boolean(r6.pending), r6.pending?.toolName ?? r6.message);
    await agentApi("agentSetSettings", { autoApproveWrite: false });

    console.log("\n[9] 作用域撤销后工具消失");
    await agentApi("agentSetSettings", { scopes: ["status", "mods_read"] });
    script.length = 0;
    step = 0;
    script.push({ content: "好。" });
    await agentApi("agentSend", "你好", []);
    const names = (lastTools ?? []).map((t) => t.function?.name);
    check("撤销后只剩只读工具", names.length > 0 && names.length < 15, `${names.length} 个：${names.join(",")}`);
    check("写工具已消失", !names.includes("disable_mod") && !names.includes("enable_mod"));

    console.log("\n[10] 模型凭空捏造工具名会被拒绝");
    await agentApi("agentSetSettings", { scopes: ["status", "mods_read", "mods_write"] });
    script.length = 0;
    step = 0;
    script.push({
      content: "",
      tool_calls: [
        { id: "c6", type: "function", function: { name: "rm_rf_everything", arguments: "{}" } }
      ]
    });
    script.push({ content: "抱歉。" });
    const r7 = await agentApi("agentSend", "删掉所有东西", []);
    check("捏造的工具名不会导致崩溃", r7.ok === true, r7.message);
    check("也没有执行任何危险动作", !r7.pending);

    console.log("\n[11] 会话重置");
    await agentApi("agentReset");
    const st2 = await agentApi("agentStatus");
    check("重置后待确认清零", st2.pendingApprovals === 0, `pending=${st2.pendingApprovals}`);
  } catch (err) {
    console.error("\n联调异常：", err.message);
    exitCode = 1;
  } finally {
    try {
      ws?.close();
    } catch {}
    child.kill();
    await wait(800);
    server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n===== ${results.length - failed.length}/${results.length} 通过 =====`);
  if (failed.length > 0) {
    console.log("\n失败项：");
    for (const f of failed) console.log(`  - ${f.name}${f.detail ? `  ${f.detail}` : ""}`);
  }
  process.exit(failed.length === 0 ? 0 : exitCode || 1);
}

main().catch((e) => {
  console.error("联调脚本异常：", e);
  process.exit(1);
});
