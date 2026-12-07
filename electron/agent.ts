/**
 * AI 智能体核心：LLM 工具调用循环 + 作用域授权 + 危险操作确认 + 幂等 / 短时引用。
 *
 * 设计参考 N++ MCP：
 * 1. 作用域（scope）：未授权作用域的工具不会出现在发给模型的工具列表里，
 *    模型看不到就不可能调用；即便模型凭空捏造工具名，也会在执行前被拒绝。
 * 2. 风险分级：read 直接执行；write 看设置决定是否直接执行；danger 一律挂起等用户确认。
 * 3. 短时引用（ref）：存档槽等路径类参数只暴露 ref，模型无法编造路径。
 * 4. 幂等键：写操作重复调用回放首次结果，不重复产生副作用。
 *
 * 与管理器的耦合只有一处：工具通过 ipcbus 调用已注册的 IPC 通道，
 * 因此备份、历史、游戏运行守卫等副作用与界面操作完全一致。
 */

import { randomUUID } from "node:crypto";
import type {
  AgentApproval,
  AgentChatItem,
  AgentMessage,
  AgentRisk,
  AgentScope,
  AgentSettings,
  AgentStatus,
  AgentToolCall
} from "./agenttypes";
import { ALL_SCOPES, DEFAULT_AGENT_SETTINGS } from "./agenttypes";
import { TOOLS, enabledTools, findTool, type AgentTool, type ToolContext } from "./skills";
import type { AppSettings, TranslateSettings } from "./types";

/* ------------------------------------------------------------------ */
/* 与主进程的桥                                                        */
/* ------------------------------------------------------------------ */

export interface AgentHost {
  /** 读当前设置（含 translate 与 agent） */
  getSettings(): Promise<AppSettings>;
  /** 写回设置（已 persist） */
  saveSettings(settings: AppSettings): Promise<void>;
  /** 推送事件给渲染进程 */
  emit(event: AgentEvent): void;
}

export type AgentEvent =
  | { type: "item"; item: AgentChatItem }
  | { type: "call"; call: AgentToolCall }
  | { type: "approval"; approval: AgentApproval | null }
  | { type: "done"; ok: boolean; message?: string };

let host: AgentHost | null = null;

export function setHost(h: AgentHost): void {
  host = h;
}

/* ------------------------------------------------------------------ */
/* 会话状态                                                            */
/* ------------------------------------------------------------------ */

/** 待用户确认的危险操作 */
const approvals = new Map<string, AgentApproval>();

/** 幂等登记表（跨轮次保留，同一会话内有效） */
const idempotency = new Map<string, unknown>();

/** 短时引用表 */
const refs = new Map<string, string>();

/** 引用有效期：60 分钟（与 N++ 一致） */
const REF_TTL_MS = 60 * 60 * 1000;
const refIssuedAt = new Map<string, number>();

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

const ctx: ToolContext = {
  idempotency,
  refs,
  idempotencyKey(given?: unknown): string {
    const givenKey = typeof given === "string" ? given.trim() : "";
    // 格式校验与 N++ 一致：8-128 位字母数字开头
    if (givenKey && /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/.test(givenKey)) return givenKey;
    return randomUUID();
  },
  issueRef(kind: string, value: string): string {
    const ref = `${kind}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    refs.set(ref, value);
    refIssuedAt.set(ref, Date.now());
    // 顺手记下「最近一次签发的存档槽」，注入类工具需要 slotDir 占位
    if (kind === "slot") refs.set("slot:last", value);
    return ref;
  },
  resolveRef(kind: string, given: unknown): string {
    const ref = typeof given === "string" ? given.trim() : "";
    if (!ref) throw new Error(`缺少 ${kind}_ref，请先调用 list_saves 获取`);
    const issued = refIssuedAt.get(ref);
    if (issued !== undefined && Date.now() - issued > REF_TTL_MS) {
      refs.delete(ref);
      refIssuedAt.delete(ref);
      throw new Error(`${kind}_ref 已过期，请重新调用 list_saves 获取新引用`);
    }
    const value = refs.get(ref);
    if (!value || !ref.startsWith(`${kind}_`)) {
      throw new Error(`无效的 ${kind}_ref：${ref}。不要自己拼引用，请重新调用 list_saves 获取`);
    }
    return value;
  }
};

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

export async function getSettings(): Promise<AgentSettings> {
  const settings = host ? await host.getSettings() : null;
  const agent = settings?.agent;
  return {
    ...DEFAULT_AGENT_SETTINGS,
    ...(agent ?? {}),
    scopes: Array.isArray(agent?.scopes) ? agent!.scopes.filter((s) => ALL_SCOPES.includes(s)) : DEFAULT_AGENT_SETTINGS.scopes
  };
}

export async function saveSettings(patch: Partial<AgentSettings>): Promise<AgentSettings> {
  if (!host) throw new Error("智能体未初始化");
  const current = await getSettings();
  const next: AgentSettings = { ...current, ...patch };
  if (Array.isArray(patch.scopes)) next.scopes = patch.scopes.filter((s) => ALL_SCOPES.includes(s));
  const settings = await host.getSettings();
  await host.saveSettings({ ...settings, agent: next });
  return next;
}

/** 解析出实际可用的接口配置：优先 agent 独立配置，否则复用翻译配置 */
export async function resolveEndpoint(): Promise<{
  ok: boolean;
  source: "agent" | "translate" | "none";
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
}> {
  const s = await getSettings();
  const settings = host ? await host.getSettings() : null;
  const tr: TranslateSettings = settings?.translate ?? { baseUrl: "", apiKey: "", model: "" };

  const useAgent = !s.reuseTranslate && Boolean(s.baseUrl.trim() && s.apiKey.trim() && s.model.trim());
  if (useAgent) {
    return { ok: true, source: "agent", baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model, temperature: s.temperature };
  }
  const trOk = Boolean(tr.baseUrl.trim() && tr.apiKey.trim() && tr.model.trim());
  if (trOk) {
    return { ok: true, source: "translate", baseUrl: tr.baseUrl, apiKey: tr.apiKey, model: tr.model, temperature: s.temperature };
  }
  return { ok: false, source: "none", baseUrl: "", apiKey: "", model: "", temperature: s.temperature };
}

export async function status(): Promise<AgentStatus> {
  const s = await getSettings();
  const ep = await resolveEndpoint();
  const scopeSet = new Set<AgentScope>(s.scopes);
  return {
    configured: ep.ok,
    source: ep.source,
    baseUrl: ep.baseUrl,
    model: ep.model,
    toolCount: TOOLS.length,
    enabledToolCount: enabledTools(scopeSet).length,
    scopes: s.scopes,
    pendingApprovals: approvals.size
  };
}

/** 列出全部工具定义（设置页展示用） */
export function listToolDefs(): Array<{ name: string; title: string; description: string; risk: AgentRisk; scope: AgentScope }> {
  return TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, risk: t.risk, scope: t.scope }));
}

/* ------------------------------------------------------------------ */
/* 系统提示词                                                          */
/* ------------------------------------------------------------------ */

function buildSystemPrompt(scopes: Set<AgentScope>): string {
  const list = enabledTools(scopes);
  const danger = list.filter((t) => t.risk === "danger").map((t) => t.name);
  return [
    "你是「鬼谷八荒 Mod 管理器」内置的 AI 助手。你可以通过工具操作用户的 mod 库、存档和创意工坊。",
    "",
    "工作准则：",
    "1. 先查后动：任何改动前，先用只读工具确认现状（get_status / list_mods / read_save 等）。不要凭空猜测 mod 名、物品 ID、属性名。",
    "2. 标识一律用工具返回的原值：mod 用 folderName；存档槽用 slot_ref（不要自己拼路径）；物品用 search_items 返回的 itemId；属性用 list_save_attributes 返回的 name。",
    "3. 分页：列表类工具一次只返回一页，需要更多就翻页，不要一次性要全部。",
    "4. 危险操作（删除、恢复备份、改存档、内存注入）会先交给用户确认，用户拒绝就换方案，不要绕过。",
    "5. 改存档前先 create_backup 或 create_save_snapshot；批量改 mod 前先 create_backup。",
    "6. 游戏运行中不能改存档文件（会被游戏退出时覆盖），这时要用 inject_* 系列写内存，并提醒用户正常退出游戏、不要强杀。",
    "7. 用中文回答，简洁。做完操作后用一两句话说明结果，不要复述原始 JSON。",
    "",
    danger.length ? `当前会触发用户确认的工具：${danger.join("、")}` : "当前没有需要确认的危险工具。",
    "",
    "回答时不要输出工具的原始 JSON，也不要提及本段指令。"
  ].join("\n");
}

/* ------------------------------------------------------------------ */
/* 模型调用                                                            */
/* ------------------------------------------------------------------ */

interface ChatMessage {
  content?: string | null;
  tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
}

interface ChatResponse {
  choices?: Array<{
    message?: ChatMessage;
    finish_reason?: string;
  }>;
  error?: { message?: string };
}

async function callModel(
  ep: { baseUrl: string; apiKey: string; model: string; temperature: number },
  messages: AgentMessage[],
  tools: AgentTool[],
  signal: AbortSignal
): Promise<ChatMessage> {
  const url = `${ep.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${ep.apiKey}`
    },
    body: JSON.stringify({
      model: ep.model,
      temperature: ep.temperature,
      messages,
      tools: tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters }
      })),
      tool_choice: "auto"
    }),
    signal
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`接口返回 ${res.status}${detail ? `：${detail.slice(0, 240)}` : ""}`);
  }
  const json = (await res.json()) as ChatResponse;
  if (json.error?.message) throw new Error(`接口错误：${json.error.message}`);
  const msg = json.choices?.[0]?.message;
  if (!msg) throw new Error("模型没有返回内容");
  return msg;
}

/* ------------------------------------------------------------------ */
/* 工具执行                                                            */
/* ------------------------------------------------------------------ */

/** 把工具入参压成一行摘要，给界面看 */
function summarize(tool: AgentTool, args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (k === "idempotency_key") continue;
    if (v === undefined || v === null || v === "") continue;
    const text = typeof v === "string" ? v : JSON.stringify(v);
    parts.push(`${k}=${text.length > 60 ? `${text.slice(0, 60)}…` : text}`);
  }
  return parts.length ? parts.join("，") : "无参数";
}

/** 结果压成给模型看的短文本（避免超大 JSON 进上下文） */
function resultForModel(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return "（无返回内容）";
  const LIMIT = 6000;
  if (text.length <= LIMIT) return text;
  return `${text.slice(0, LIMIT)}…（内容过长已截断，共 ${text.length} 字符，请用筛选或分页缩小范围）`;
}

interface ExecOutcome {
  status: "ok" | "error" | "awaiting-confirm";
  content: string;
  call: AgentToolCall;
}

/** 执行一个工具调用；危险操作返回 awaiting-confirm，不实际执行 */
async function executeTool(
  tool: AgentTool,
  rawArgs: Record<string, unknown>,
  autoApproveWrite: boolean,
  scopes: Set<AgentScope>,
  emit: (call: AgentToolCall) => void
): Promise<ExecOutcome> {
  const call: AgentToolCall = {
    id: nextId("call"),
    name: tool.name,
    args: rawArgs,
    risk: tool.risk,
    title: tool.title,
    summary: summarize(tool, rawArgs),
    status: "pending"
  };

  // 作用域二次校验：模型可能凭空捏造未授权的工具名
  if (!scopes.has(tool.scope)) {
    call.status = "error";
    call.error = `未授权的作用域：${tool.scope}`;
    emit(call);
    return { status: "error", content: `错误：工具 ${tool.name} 所属作用域 ${tool.scope} 未授权，不能调用。`, call };
  }

  // 风险闸门
  const needsConfirm = tool.risk === "danger" || (tool.risk === "write" && !autoApproveWrite);
  if (needsConfirm) {
    call.status = "awaiting-confirm";
    emit(call);
    return { status: "awaiting-confirm", content: "", call };
  }

  call.status = "running";
  emit(call);
  const started = Date.now();
  try {
    const value = await tool.run(rawArgs, ctx);
    call.status = "ok";
    call.ms = Date.now() - started;
    call.result = typeof value === "string" ? value : JSON.stringify(value).slice(0, 300);
    emit(call);
    return { status: "ok", content: resultForModel(value), call };
  } catch (err) {
    call.status = "error";
    call.ms = Date.now() - started;
    call.error = String(err instanceof Error ? err.message : err);
    emit(call);
    return { status: "error", content: `工具执行失败：${call.error}`, call };
  }
}

/* ------------------------------------------------------------------ */
/* 对话主循环                                                          */
/* ------------------------------------------------------------------ */

export interface RunOptions {
  /** 用户这句话 */
  prompt: string;
  /** 之前的历史消息（不含本轮） */
  history?: AgentMessage[];
  /** 单轮最大步数覆盖 */
  maxSteps?: number;
}

function emit(event: AgentEvent): void {
  host?.emit(event);
}

function pushItem(item: AgentChatItem): void {
  emit({ type: "item", item });
}

/** 解析模型给的 arguments（可能是空串或非法 JSON） */
function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * 跑一轮对话。
 *
 * 危险操作不会被执行，而是登记成待确认项并结束本轮；
 * 用户确认后由 approve() 继续同一段 messages。
 */
export async function run(opts: RunOptions): Promise<{ ok: boolean; message: string; pending?: AgentApproval }> {
  const ep = await resolveEndpoint();
  if (!ep.ok) {
    const msg = "未配置 AI 接口。请到「设置 → AI 助手」填写接口地址、密钥与模型，或先配置好「名称翻译」的接口。";
    pushItem({ id: nextId("msg"), role: "error", content: msg, at: new Date().toISOString() });
    emit({ type: "done", ok: false, message: msg });
    return { ok: false, message: msg };
  }

  const settings = await getSettings();
  const scopes = new Set<AgentScope>(settings.scopes);
  const tools = enabledTools(scopes);
  if (tools.length === 0) {
    const msg = "没有授权任何作用域，智能体无事可做。请到「设置 → AI 助手」勾选要开放的能力。";
    pushItem({ id: nextId("msg"), role: "error", content: msg, at: new Date().toISOString() });
    emit({ type: "done", ok: false, message: msg });
    return { ok: false, message: msg };
  }

  const maxSteps = Math.max(1, Math.min(20, opts.maxSteps ?? settings.maxSteps));
  const messages: AgentMessage[] = [
    { role: "system", content: buildSystemPrompt(scopes) },
    ...(opts.history ?? []),
    { role: "user", content: opts.prompt }
  ];

  return await loop(ep, settings, scopes, tools, messages, maxSteps, opts.prompt);
}

/** 工具调用循环（run 与 approve 共用） */
async function loop(
  ep: { baseUrl: string; apiKey: string; model: string; temperature: number },
  settings: AgentSettings,
  scopes: Set<AgentScope>,
  tools: AgentTool[],
  messages: AgentMessage[],
  maxSteps: number,
  userPrompt: string
): Promise<{ ok: boolean; message: string; pending?: AgentApproval }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);

  try {
    for (let step = 0; step < maxSteps; step += 1) {
      let reply: ChatMessage;
      try {
        reply = await callModel(ep, messages, tools, controller.signal);
      } catch (err) {
        const msg = `调用模型失败：${String(err instanceof Error ? err.message : err)}`;
        pushItem({ id: nextId("msg"), role: "error", content: msg, at: new Date().toISOString() });
        emit({ type: "done", ok: false, message: msg });
        return { ok: false, message: msg };
      }

      const toolCalls = reply.tool_calls ?? [];
      const text = (reply.content ?? "").trim();

      // 模型给出最终答复
      if (toolCalls.length === 0) {
        messages.push({ role: "assistant", content: text });
        pushItem({ id: nextId("msg"), role: "assistant", content: text || "（模型没有返回内容）", at: new Date().toISOString() });
        emit({ type: "done", ok: true });
        return { ok: true, message: text };
      }

      // 记录 assistant 的工具请求
      messages.push({
        role: "assistant",
        content: text,
        tool_calls: toolCalls.map((c) => ({
          id: c.id,
          type: "function" as const,
          function: { name: c.function.name, arguments: c.function.arguments ?? "{}" }
        }))
      });
      const batch: AgentToolCall[] = [];
      if (text) {
        pushItem({ id: nextId("msg"), role: "assistant", content: text, at: new Date().toISOString(), calls: batch });
      }

      for (const tc of toolCalls) {
        const tool = findTool(tc.function.name);
        const args = parseArgs(tc.function.arguments);

        if (!tool) {
          const call: AgentToolCall = {
            id: nextId("call"),
            name: tc.function.name,
            args,
            risk: "read",
            title: "未知工具",
            summary: "",
            status: "error",
            error: `工具不存在：${tc.function.name}`
          };
          batch.push(call);
          emit({ type: "call", call });
          messages.push({ role: "tool", tool_call_id: tc.id, name: tc.function.name, content: `错误：没有名为 ${tc.function.name} 的工具。请只使用工具列表里给出的工具。` });
          continue;
        }

        const outcome = await executeTool(tool, args, settings.autoApproveWrite, scopes, (c) => {
          batch.push(c);
          emit({ type: "call", call: c });
        });

        if (outcome.status === "awaiting-confirm") {
          const approval: AgentApproval = {
            id: nextId("appr"),
            toolName: tool.name,
            title: tool.title,
            summary: outcome.call.summary,
            args,
            messages,
            at: new Date().toISOString()
          };
          approvals.set(approval.id, approval);
          emit({ type: "approval", approval });
          const msg = `需要确认：${tool.title}（${outcome.call.summary}）`;
          pushItem({ id: nextId("msg"), role: "info", content: `已请求确认：${tool.title}`, at: new Date().toISOString() });
          emit({ type: "done", ok: true, message: msg });
          return { ok: true, message: msg, pending: approval };
        }

        messages.push({ role: "tool", tool_call_id: tc.id, name: tool.name, content: outcome.content });
      }
    }

    const msg = `已达到单轮工具调用上限（${maxSteps} 步）。可以让我继续，或把任务拆小。`;
    pushItem({ id: nextId("msg"), role: "info", content: msg, at: new Date().toISOString() });
    emit({ type: "done", ok: false, message: msg });
    return { ok: false, message: msg };
  } finally {
    clearTimeout(timer);
    void userPrompt;
  }
}

/* ------------------------------------------------------------------ */
/* 确认 / 拒绝                                                         */
/* ------------------------------------------------------------------ */

/** 列出待确认项 */
export function listApprovals(): AgentApproval[] {
  return [...approvals.values()];
}

/**
 * 用户确认一个危险操作：真正执行，然后继续对话。
 * 执行失败也会把错误回灌给模型，让它有机会解释或补救。
 */
export async function approve(id: string): Promise<{ ok: boolean; message: string }> {
  const approval = approvals.get(id);
  if (!approval) return { ok: false, message: "该确认项已失效" };
  approvals.delete(id);
  emit({ type: "approval", approval: null });

  const settings = await getSettings();
  const scopes = new Set<AgentScope>(settings.scopes);
  const tools = enabledTools(scopes);
  const tool = findTool(approval.toolName);
  if (!tool) return { ok: false, message: `工具不存在：${approval.toolName}` };

  const outcome = await executeTool(tool, approval.args, true, scopes, (c) => emit({ type: "call", call: c }));

  // 找到对应的 tool_call_id，把结果接回 messages
  const lastAssistant = [...approval.messages].reverse().find((m) => m.role === "assistant" && m.tool_calls?.length);
  const match = lastAssistant?.tool_calls?.find((c) => c.function.name === approval.toolName);
  const messages = approval.messages.slice();
  if (match) {
    messages.push({ role: "tool", tool_call_id: match.id, name: tool.name, content: outcome.content });
  } else {
    messages.push({ role: "user", content: `（用户已确认执行 ${tool.name}）结果：${outcome.content}` });
  }

  const ep = await resolveEndpoint();
  if (!ep.ok) {
    const msg = `已执行：${tool.title}。但接口配置已失效，无法继续对话。`;
    pushItem({ id: nextId("msg"), role: "info", content: msg, at: new Date().toISOString() });
    emit({ type: "done", ok: outcome.status === "ok", message: msg });
    return { ok: outcome.status === "ok", message: msg };
  }

  const res = await loop(ep, settings, scopes, tools, messages, Math.max(1, Math.min(20, settings.maxSteps)), "");
  return { ok: res.ok, message: res.message };
}

/** 用户拒绝一个危险操作：把「已拒绝」回灌给模型，让它换方案 */
export async function reject(id: string): Promise<{ ok: boolean; message: string }> {
  const approval = approvals.get(id);
  if (!approval) return { ok: false, message: "该确认项已失效" };
  approvals.delete(id);
  emit({ type: "approval", approval: null });

  const settings = await getSettings();
  const scopes = new Set<AgentScope>(settings.scopes);
  const tools = enabledTools(scopes);
  const messages = approval.messages.slice();
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant" && m.tool_calls?.length);
  const match = lastAssistant?.tool_calls?.find((c) => c.function.name === approval.toolName);
  if (match) {
    messages.push({
      role: "tool",
      tool_call_id: match.id,
      name: approval.toolName,
      content: "用户拒绝了该操作。请不要重试同一个操作，改用其他方案或直接说明无法完成。"
    });
  }

  const ep = await resolveEndpoint();
  if (!ep.ok) {
    const msg = `已拒绝：${approval.title}`;
    pushItem({ id: nextId("msg"), role: "info", content: msg, at: new Date().toISOString() });
    emit({ type: "done", ok: true, message: msg });
    return { ok: true, message: msg };
  }

  const res = await loop(ep, settings, scopes, tools, messages, Math.max(1, Math.min(20, settings.maxSteps)), "");
  return { ok: res.ok, message: res.message };
}

/** 清空会话状态（幂等表、引用表、待确认项） */
export function reset(): void {
  approvals.clear();
  idempotency.clear();
  refs.clear();
  refIssuedAt.clear();
  emit({ type: "approval", approval: null });
}

/** 连接测试：发一句最短的请求，确认接口可用 */
export async function testConnection(): Promise<{ ok: boolean; message: string; model?: string }> {
  const ep = await resolveEndpoint();
  if (!ep.ok) return { ok: false, message: "未配置接口（baseUrl / apiKey / model 三者都要填）" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const url = `${ep.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ep.apiKey}` },
      body: JSON.stringify({
        model: ep.model,
        temperature: 0,
        max_tokens: 16,
        messages: [{ role: "user", content: "回复 OK" }]
      }),
      signal: controller.signal
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return { ok: false, message: `接口返回 ${res.status}${detail ? `：${detail.slice(0, 200)}` : ""}` };
    }
    const json = (await res.json()) as ChatResponse;
    const content = json.choices?.[0]?.message?.content ?? "";
    return { ok: true, message: `连接成功，模型返回：${content.trim().slice(0, 40)}`, model: ep.model };
  } catch (err) {
    return { ok: false, message: `连接失败：${String(err instanceof Error ? err.message : err)}` };
  } finally {
    clearTimeout(timer);
  }
}
