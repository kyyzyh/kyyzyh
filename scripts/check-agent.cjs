/**
 * AI 智能体自检。
 *
 * 这套自检要防的正是「AI 改了东西但界面没有」这类不一致，具体三类：
 *
 * 1. 通道 ↔ 工具一致性：skills.ts 里 invoke 的通道必须真实存在于 main.ts；
 *    main.ts 里注册的业务通道要么被某个工具覆盖，要么明确登记在「不开放」名单里。
 * 2. `_e` 安全：ipcbus 用 null 顶替事件对象传给 handler，
 *    所以任何 handler 都不能真的用到 event（sender / reply 等）——一旦出现就判失败。
 * 3. 风险分级完整性：危险工具必须标记 idempotent 且作用域为写类；
 *    只读工具不允许带幂等键参数。
 */

const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${detail ? `  ${detail}` : ""}`);
}

const mainSrc = readFileSync(join(__dirname, "..", "electron", "main.ts"), "utf-8");
const skillsSrc = readFileSync(join(__dirname, "..", "electron", "skills.ts"), "utf-8");
const agentSrc = readFileSync(join(__dirname, "..", "electron", "agent.ts"), "utf-8");
const agenttoolsSrc = readFileSync(join(__dirname, "..", "electron", "agenttools.ts"), "utf-8");
const agenttypesSrc = readFileSync(join(__dirname, "..", "electron", "agenttypes.ts"), "utf-8");

/* ------------------------------------------------------------------ */
/* [1] 通道 ↔ 工具                                                     */
/* ------------------------------------------------------------------ */
console.log("\n[1] 通道与工具一致性");

// main.ts 里注册的全部通道
const registered = new Set();
for (const m of mainSrc.matchAll(/ipcMain\.handle\(\s*"([^"]+)"/g)) registered.add(m[1]);
// skills.ts 里 invoke 的通道
const used = new Set();
for (const m of skillsSrc.matchAll(/ipcbus\.invoke\(\s*"([^"]+)"/g)) used.add(m[1]);

check("main.ts 注册了通道", registered.size > 60, `${registered.size} 个`);
check("skills.ts 调用了通道", used.size > 30, `${used.size} 个`);

// 工具引用了不存在的通道
const missing = [...used].filter((c) => !registered.has(c));
check("工具引用的通道全部已注册", missing.length === 0, missing.join(","));

// 明确不开放给 AI 的通道（都是界面交互类 / 智能体自身 / 纯系统类）
const NOT_EXPOSED = new Set([
  // 对话框：AI 无法点选目录，必须由用户给路径
  "dialog:openDirectory",
  "dialog:openModSource",
  // 系统 / 窗口
  "shell:openPath",
  "shell:fileUrl",
  "app:openDevTools",
  // 智能体自身
  "agent:status",
  "agent:tools",
  "agent:getSettings",
  "agent:setSettings",
  "agent:test",
  "agent:approvals",
  "agent:reset",
  "agent:send",
  "agent:approve",
  "agent:reject",
  // 翻译设置由设置页管理，工具只调用 preview/apply
  "translate:getSettings",
  "translate:setSettings",
  // 需要用户在场确认的界面动作
  "workshop:openPage",
  "log:reveal",
  "save:revealSlot",
  "save:dir",
  "save:root",
  // 队列细节控制（AI 只需看状态与入队）
  "queue:remove",
  "queue:clearFinished",
  "queue:stop",
  // 注入模块的安装/卸载属于环境变更，由用户在界面上做
  "inject:installMod",
  "inject:uninstallMod",
  "inject:modInstalled",
  "inject:gameRunning",
  // 待落盘队列由注入/改档自动路由，AI 不直接操作
  "pending:list",
  "pending:add",
  "pending:remove",
  "pending:clear",
  "pending:apply",
  "pending:watchExit",
  // 存档快照删除（恢复已覆盖，删除价值低且不可逆）
  "save:delete",
  // 档案导出走对话框
  "profile:export",
  // 以下也已被工具间接覆盖，登记以免误判
  "workshop:steam",
  "workshop:downloaded",
  // 名称/封面回填由启动时自动触发（要联网），AI 不需要主动调
  "workshop:backfillMeta",
  "history:clear",
  "update:apply",
  "config:setGamePath",
  "config:setOrderMode",
  "inject:setWorld"
]);

const uncovered = [...registered].filter((c) => !used.has(c) && !NOT_EXPOSED.has(c));
check("未覆盖的通道都已登记为「不开放」", uncovered.length === 0, uncovered.join(","));

// NOT_EXPOSED 里的通道必须真实存在，避免名单里出现已删除的通道
const ghost = [...NOT_EXPOSED].filter((c) => !registered.has(c));
check("「不开放」名单里没有已删除的通道", ghost.length === 0, ghost.join(","));

/* ------------------------------------------------------------------ */
/* [2] _e 安全性                                                       */
/* ------------------------------------------------------------------ */
console.log("\n[2] 事件对象安全性（ipcbus 传 null）");

// 把 main.ts 按 ipcMain.handle 切开，逐块看是否在参数位置之外用到 _e
const handlerBodies = [];
const re = /ipcMain\.handle\(\s*"([^"]+)"\s*,/g;
let m;
const marks = [];
while ((m = re.exec(mainSrc))) marks.push({ ch: m[1], at: m.index });
for (let i = 0; i < marks.length; i++) {
  const start = marks[i].at;
  const end = i + 1 < marks.length ? marks[i + 1].at : mainSrc.length;
  handlerBodies.push({ ch: marks[i].ch, body: mainSrc.slice(start, end) });
}

// handler 的第一个参数名（通常是 _e，但也要防有人写成 event）
const unsafe = [];
for (const h of handlerBodies) {
  // 取 handle( 之后紧跟的第一个形参名
  const tail = h.body.slice(h.body.indexOf("handle(") + 7);
  const sig = /^\s*"[^"]*"\s*,\s*(?:async\s*)?\(\s*([A-Za-z_$][\w$]*)\s*(?:,|\))/.exec(tail);
  const param = sig ? sig[1] : "";
  if (!param) continue;
  // 该形参被当作对象用（param.xxx）就说明它真的依赖事件对象。
  // 只找形参本身后面带点的用法，局部变量同名不算。
  const usesEvent = new RegExp(`(^|[^\\w$.])${param.replace(/\$/g, "\\$")}\\s*\\.`).test(tail);
  if (usesEvent) unsafe.push(`${h.ch} 用了 ${param}.xxx`);
}
check("没有 handler 读取事件对象的属性", unsafe.length === 0, unsafe.join("; "));

/* ------------------------------------------------------------------ */
/* [3] 风险分级完整性                                                  */
/* ------------------------------------------------------------------ */
console.log("\n[3] 风险分级与幂等");

// 从 skills.ts 解析每个 def 块
const defBlocks = [];
{
  const lines = skillsSrc.split("\n");
  let start = -1;
  let name = "";
  lines.forEach((l, i) => {
    if (/^\s*def\($/.test(l)) {
      start = i;
      name = (lines[i + 1] || "").trim().replace(/[",]/g, "");
    } else if (start >= 0 && /^  \),?\s*$/.test(l)) {
      defBlocks.push({ name, body: lines.slice(start, i + 1).join("\n") });
      start = -1;
    }
  });
}
check("解析出工具定义", defBlocks.length >= 45, `${defBlocks.length} 个`);

const riskOf = (b) => {
  const m = /\n\s*"(read|write|danger)"\s*,/.exec(b);
  return m ? m[1] : "";
};
const scopeOf = (b) => {
  const m = /\n\s*"(status|mods_read|mods_write|profiles|backups|check|workshop_read|workshop_write|save_read|save_write|inject|launch|translate)"\s*,/.exec(b);
  return m ? m[1] : "";
};

const badRisk = defBlocks.filter((b) => !riskOf(b.body));
check("每个工具都标了风险等级", badRisk.length === 0, badRisk.map((b) => b.name).join(","));

const badScope = defBlocks.filter((b) => !scopeOf(b.body));
check("每个工具都标了作用域", badScope.length === 0, badScope.map((b) => b.name).join(","));

// 只读工具不能带幂等键
const readWithKey = defBlocks.filter((b) => riskOf(b.body) === "read" && /idempotency_key/.test(b.body));
check("只读工具不带幂等键", readWithKey.length === 0, readWithKey.map((b) => b.name).join(","));

// 写 / 危险工具必须走 withIdempotency
const writeNoIdem = defBlocks.filter(
  (b) => (riskOf(b.body) === "write" || riskOf(b.body) === "danger") && !/withIdempotency\(/.test(b.body)
);
check("写 / 危险工具都带幂等保护", writeNoIdem.length === 0, writeNoIdem.map((b) => b.name).join(","));

// 危险工具不得落在只读作用域
const READONLY_SCOPES = new Set(["status", "mods_read", "check", "workshop_read", "save_read"]);
const dangerInReadScope = defBlocks.filter((b) => riskOf(b.body) === "danger" && READONLY_SCOPES.has(scopeOf(b.body)));
check("危险工具没有挂在只读作用域上", dangerInReadScope.length === 0, dangerInReadScope.map((b) => b.name).join(","));

// 作用域取值必须都在 ALL_SCOPES 里
const allScopes = new Set([...agenttypesSrc.matchAll(/^\s*"([a-z_]+)"\s*,?$/gm)].map((x) => x[1]));
const unknownScope = defBlocks.filter((b) => !allScopes.has(scopeOf(b.body)));
check("工具作用域都在 ALL_SCOPES 里", unknownScope.length === 0, unknownScope.map((b) => `${b.name}:${scopeOf(b.body)}`).join(","));

/* ------------------------------------------------------------------ */
/* [4] 工具 ↔ TOOL_CHANNELS 映射表                                     */
/* ------------------------------------------------------------------ */
console.log("\n[4] 通道映射表");

const toolNames = new Set(defBlocks.map((b) => b.name));
const mapped = new Set([...agenttoolsSrc.matchAll(/^\s{2}([a-z_]+):\s*\[/gm)].map((x) => x[1]));
const unmapped = [...toolNames].filter((n) => !mapped.has(n));
check("每个工具都在 TOOL_CHANNELS 里有映射", unmapped.length === 0, unmapped.join(","));

const ghostMapped = [...mapped].filter((n) => !toolNames.has(n));
check("TOOL_CHANNELS 里没有已删除的工具", ghostMapped.length === 0, ghostMapped.join(","));

// 映射表里的通道必须真实存在
const mappedChannels = new Set([...agenttoolsSrc.matchAll(/"([a-z]+:[A-Za-z]+)"/g)].map((x) => x[1]));
const badMapped = [...mappedChannels].filter((c) => !registered.has(c));
check("映射表里的通道全部真实存在", badMapped.length === 0, badMapped.join(","));

// 映射表里的通道必须也是 skills 实际用到的（防止映射表写了但代码没调）
const mappedNotUsed = [...mappedChannels].filter((c) => !used.has(c));
check("映射表里的通道都真的被调用", mappedNotUsed.length === 0, mappedNotUsed.join(","));

/* ------------------------------------------------------------------ */
/* [5] 智能体核心约束                                                  */
/* ------------------------------------------------------------------ */
console.log("\n[5] 智能体核心");

check("agent.ts 引入了工具注册表", /from "\.\/skills"/.test(agentSrc));
check("存在作用域二次校验", /scopes\.has\(tool\.scope\)/.test(agentSrc));
check("危险操作走确认闸门", /needsConfirm/.test(agentSrc) && /awaiting-confirm/.test(agentSrc));
check("有单轮步数上限", /maxSteps/.test(agentSrc));
check("有请求超时", /AbortController/.test(agentSrc));
check("有短时引用校验", /resolveRef/.test(agentSrc) && /REF_TTL_MS/.test(agentSrc));
check("有幂等键格式校验", /\{7,127\}/.test(agentSrc));
check("结果做了长度截断", /LIMIT/.test(agentSrc) && /已截断/.test(agentSrc));

// 确认必须把「拒绝」回灌给模型，而不是静默结束
check("拒绝会回灌给模型", /用户拒绝了该操作/.test(agentSrc));

// 关键：ipcbus.install() 必须在 registerIpc() 之前
const installAt = mainSrc.indexOf("ipcbus.install()");
const registerCallAt = mainSrc.lastIndexOf("registerIpc();");
check(
  "ipcbus.install() 早于 registerIpc() 调用",
  installAt > 0 && registerCallAt > installAt,
  `install@${installAt} registerIpc@${registerCallAt}`
);

// agent 通道必须都注册了
const agentChannels = ["agent:status", "agent:tools", "agent:getSettings", "agent:setSettings", "agent:test", "agent:approvals", "agent:reset", "agent:send", "agent:approve", "agent:reject"];
const missingAgent = agentChannels.filter((c) => !registered.has(c));
check("agent:* 通道全部注册", missingAgent.length === 0, missingAgent.join(","));

// preload 必须暴露对应 API
const preloadSrc = readFileSync(join(__dirname, "..", "electron", "preload.ts"), "utf-8");
const preloadFns = ["agentStatus", "agentTools", "agentGetSettings", "agentSetSettings", "agentTest", "agentApprovals", "agentReset", "agentSend", "agentApprove", "agentReject", "onAgentEvent"];
const missingPreload = preloadFns.filter((f) => !new RegExp(`\\b${f}\\b`).test(preloadSrc));
check("preload 暴露了全部 agent API", missingPreload.length === 0, missingPreload.join(","));

// 界面接线
const appSrc = readFileSync(join(__dirname, "..", "src", "App.vue"), "utf-8");
const sidebarSrc = readFileSync(join(__dirname, "..", "src", "components", "Sidebar.vue"), "utf-8");
const storeSrc = readFileSync(join(__dirname, "..", "src", "store.ts"), "utf-8");
check("App.vue 挂载了 AgentView", /AgentView/.test(appSrc));
check("Sidebar 有 AI 助手入口", /key: "agent"/.test(sidebarSrc));
check("TabKey 含 agent", /\| "agent"/.test(storeSrc));

// 存档写入类工具必须是 danger（改档不可逆且有覆盖风险）
const saveWriteTools = defBlocks.filter((b) => scopeOf(b.body) === "save_write");
const saveWriteNotDanger = saveWriteTools.filter((b) => riskOf(b.body) !== "danger" && !/create_save_snapshot/.test(b.name));
check("改档类工具都标为危险（快照创建除外）", saveWriteNotDanger.length === 0, saveWriteNotDanger.map((b) => b.name).join(","));

// 内存注入类工具必须是 danger 或只读
const injectTools = defBlocks.filter((b) => scopeOf(b.body) === "inject");
const injectBad = injectTools.filter((b) => riskOf(b.body) === "write" && !/inject_save_now/.test(b.name));
check("注入写内存工具都标为危险（立即存档除外）", injectBad.length === 0, injectBad.map((b) => b.name).join(","));

/* ------------------------------------------------------------------ */
/* 汇总                                                                */
/* ------------------------------------------------------------------ */
const failed = results.filter((r) => !r.ok);
console.log(`\n===== ${results.length - failed.length}/${results.length} 通过 =====`);
if (failed.length > 0) {
  console.log("\n失败项：");
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? `  ${f.detail}` : ""}`);
}
process.exit(failed.length === 0 ? 0 : 1);
