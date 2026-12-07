/**
 * AI 智能体的公共类型（主进程、preload、渲染进程共用）。
 *
 * 设计参考 N++ MCP 的契约：作用域授权、只读/写分级、短时引用、幂等键。
 * 这里刻意只放「跨进程要一致」的形状，业务实现放在 agent.ts / skills.ts。
 */

/** 工具风险等级 */
export type AgentRisk =
  | "read" // 只读，随时可执行
  | "write" // 会改动本地状态（可回滚或低影响），直接执行
  | "danger"; // 不可逆或影响游戏运行，必须由用户确认

/** 授权作用域（对应 N++ 的 NPP_MCP_SCOPES） */
export type AgentScope =
  | "status"
  | "mods_read"
  | "mods_write"
  | "profiles"
  | "backups"
  | "check"
  | "workshop_read"
  | "workshop_write"
  | "save_read"
  | "save_write"
  | "inject"
  | "launch"
  | "translate";

/** 全部作用域，供设置页与自检使用 */
export const ALL_SCOPES: AgentScope[] = [
  "status",
  "mods_read",
  "mods_write",
  "profiles",
  "backups",
  "check",
  "workshop_read",
  "workshop_write",
  "save_read",
  "save_write",
  "inject",
  "launch",
  "translate"
];

/** 作用域中文名 */
export const SCOPE_LABELS: Record<AgentScope, string> = {
  status: "状态查询",
  mods_read: "Mod 查询",
  mods_write: "Mod 启用 / 禁用 / 排序 / 导入",
  profiles: "配置档案",
  backups: "备份与恢复",
  check: "冲突 / 依赖 / 健康 / 日志检查",
  workshop_read: "创意工坊浏览",
  workshop_write: "工坊下载与导入",
  save_read: "存档读取",
  save_write: "存档修改",
  inject: "内存注入（游戏运行时）",
  launch: "启动游戏",
  translate: "名称翻译"
};

/** 工具定义（发给模型的 JSON Schema 形态） */
export interface AgentToolDef {
  name: string;
  /** 中文说明，界面上展示用 */
  title: string;
  /** 给模型看的说明：做什么、什么时候用、有什么前置 */
  description: string;
  /** OpenAI function calling 的参数 schema */
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  risk: AgentRisk;
  scope: AgentScope;
  /** 是否需要幂等键（写操作） */
  idempotent?: boolean;
}

/** 一次工具调用的记录 */
export interface AgentToolCall {
  id: string;
  name: string;
  /** 入参（已过 schema 校验） */
  args: Record<string, unknown>;
  risk: AgentRisk;
  title: string;
  /** 人类可读的一句话摘要，界面上展示 */
  summary: string;
  status: "pending" | "running" | "ok" | "error" | "rejected" | "awaiting-confirm";
  /** 结果摘要（给界面看） */
  result?: string;
  error?: string;
  /** 耗时（毫秒） */
  ms?: number;
}

/** 聊天消息（发给模型的形态） */
export interface AgentMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** assistant 请求调用的工具 */
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  /** tool 消息对应的调用 ID */
  tool_call_id?: string;
  name?: string;
}

/** 界面上的会话消息 */
export interface AgentChatItem {
  id: string;
  role: "user" | "assistant" | "tool" | "error" | "info";
  content: string;
  at: string;
  /** 关联的工具调用（assistant 发起的一批） */
  calls?: AgentToolCall[];
}

/** 待用户确认的危险操作 */
export interface AgentApproval {
  id: string;
  toolName: string;
  title: string;
  summary: string;
  args: Record<string, unknown>;
  /** 提交给模型的完整 messages（确认后继续） */
  messages: AgentMessage[];
  at: string;
}

/** AI 智能体设置 */
export interface AgentSettings {
  /** 复用 translate 的接口时可留空；留空表示未单独配置 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 为空表示复用「名称翻译」的接口配置 */
  reuseTranslate: boolean;
  /** 已授权的作用域 */
  scopes: AgentScope[];
  /** 是否自动允许「写」级操作（危险级始终需要确认） */
  autoApproveWrite: boolean;
  /** 单轮最多工具调用次数 */
  maxSteps: number;
  /** 温度 */
  temperature: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  baseUrl: "",
  apiKey: "",
  model: "",
  reuseTranslate: true,
  scopes: [
    "status",
    "mods_read",
    "mods_write",
    "profiles",
    "backups",
    "check",
    "workshop_read",
    "save_read",
    "save_write",
    "inject",
    "launch",
    "translate"
  ],
  autoApproveWrite: false,
  maxSteps: 8,
  temperature: 0.2
};

/** 智能体推给界面的事件（主进程 -> 渲染进程） */
export type AgentEvent =
  /** 新增一条会话消息 */
  | { type: "item"; item: AgentChatItem }
  /** 工具调用状态变化 */
  | { type: "call"; call: AgentToolCall }
  /** 出现 / 清除一个待确认的危险操作 */
  | { type: "approval"; approval: AgentApproval | null }
  /** 本轮结束 */
  | { type: "done"; ok: boolean; message?: string };

/** 智能体状态快照（供界面与自检读取） */
export interface AgentStatus {
  /** 接口是否已配置（能拼出 baseUrl/apiKey/model） */
  configured: boolean;
  /** 配置来源：agent 独立配置 / 复用翻译配置 / 未配置 */
  source: "agent" | "translate" | "none";
  baseUrl: string;
  model: string;
  /** 工具总数 */
  toolCount: number;
  /** 当前授权下可用的工具数 */
  enabledToolCount: number;
  scopes: AgentScope[];
  /** 待确认的操作数 */
  pendingApprovals: number;
}
