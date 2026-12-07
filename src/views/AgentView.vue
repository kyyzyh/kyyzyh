<script setup lang="ts">
/*
 * AI 助手：把管理器的全部能力交给模型来操作。
 *
 * 三条硬约束在界面上的体现：
 * 1. 作用域授权 —— 没勾选的能力不会出现在模型可见的工具列表里（设置面板里可勾）。
 * 2. 风险分级 —— 每个工具调用都带 只读 / 写入 / 危险 徽标；危险操作一律挂起等确认。
 * 3. 写操作不静默 —— 除非用户在设置里主动打开「自动允许写入」。
 *
 * 工具调用的真实执行在主进程（electron/agent.ts），这里只负责展示与确认。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import type {
  AgentApproval,
  AgentChatItem,
  AgentEvent,
  AgentMessage,
  AgentSettings,
  AgentStatus,
  AgentToolCall
} from "../types/global";
import { ALL_SCOPES, SCOPE_LABELS, type AgentScope } from "../../electron/agenttypes";

const s = useStore();

/* ---------------- 状态 ---------------- */

const items = ref<AgentChatItem[]>([]);
const draft = ref("");
const busy = ref(false);
const status = ref<AgentStatus | null>(null);
const settings = ref<AgentSettings | null>(null);
const tools = ref<Array<{ name: string; title: string; description: string; risk: string; scope: AgentScope; params: string[] }>>([]);
const approval = ref<AgentApproval | null>(null);
const showSettings = ref(false);
const showTools = ref(false);
const testing = ref(false);
const testResult = ref<{ ok: boolean; message: string } | null>(null);
const saving = ref(false);

const scroller = ref<HTMLElement | null>(null);
let offEvent: (() => void) | null = null;

/* ---------------- 派生 ---------------- */

const configured = computed(() => Boolean(status.value?.configured));

const sourceLabel = computed(() => {
  const src = status.value?.source;
  if (src === "agent") return "独立接口";
  if (src === "translate") return "复用「名称翻译」接口";
  return "未配置";
});

/** 按作用域分组展示工具 */
const toolGroups = computed(() => {
  const map = new Map<AgentScope, typeof tools.value>();
  for (const t of tools.value) {
    const list = map.get(t.scope) ?? [];
    list.push(t);
    map.set(t.scope, list);
  }
  const granted = new Set(settings.value?.scopes ?? []);
  return ALL_SCOPES.filter((sc) => map.has(sc)).map((sc) => ({
    scope: sc,
    label: SCOPE_LABELS[sc],
    granted: granted.has(sc),
    tools: map.get(sc) ?? []
  }));
});

const RISK_LABEL: Record<string, string> = { read: "只读", write: "写入", danger: "危险" };

const QUICK_PROMPTS = [
  "看看现在的整体状态",
  "统计各分类下有多少 mod",
  "列出已启用但没开前置框架的 mod",
  "检查有没有文件冲突",
  "看看我的存档里主角是什么情况"
];

/* ---------------- 事件接入 ---------------- */

function onEvent(ev: AgentEvent): void {
  if (ev.type === "item") {
    items.value = [...items.value, ev.item];
    scrollToEnd();
    return;
  }
  if (ev.type === "call") {
    // 把调用记录挂到最近一条 assistant 消息上；找不到就补一条
    const call = ev.call;
    const last = [...items.value].reverse().find((i) => i.role === "assistant");
    if (last) {
      const list = last.calls ? [...last.calls] : [];
      const idx = list.findIndex((c) => c.id === call.id);
      if (idx >= 0) list[idx] = call;
      else list.push(call);
      last.calls = list;
      items.value = [...items.value];
    } else {
      items.value = [
        ...items.value,
        { id: call.id, role: "assistant", content: "", at: new Date().toISOString(), calls: [call] }
      ];
    }
    scrollToEnd();
    return;
  }
  if (ev.type === "approval") {
    approval.value = ev.approval;
    return;
  }
  if (ev.type === "done") {
    busy.value = false;
  }
}

function scrollToEnd(): void {
  void nextTick(() => {
    const el = scroller.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

/* ---------------- 数据加载 ---------------- */

async function refresh(): Promise<void> {
  try {
    status.value = await window.guigu.agentStatus();
  } catch (err) {
    status.value = null;
    console.error("agentStatus 失败", err);
  }
  try {
    settings.value = await window.guigu.agentGetSettings();
  } catch (err) {
    console.error("agentGetSettings 失败", err);
  }
  try {
    tools.value = await window.guigu.agentTools();
  } catch (err) {
    console.error("agentTools 失败", err);
  }
  try {
    approval.value = (await window.guigu.agentApprovals())[0] ?? null;
  } catch {
    approval.value = null;
  }
}

/* ---------------- 对话 ---------------- */

/** 把界面消息转成模型历史（只带文本，不带工具调用细节，避免上下文膨胀） */
function buildHistory(): AgentMessage[] {
  const out: AgentMessage[] = [];
  for (const it of items.value) {
    if (it.role === "user") out.push({ role: "user", content: it.content });
    else if (it.role === "assistant" && it.content.trim()) out.push({ role: "assistant", content: it.content });
  }
  // 只保留最近 10 条，够用又不至于把上下文撑爆
  return out.slice(-10);
}

async function send(text?: string): Promise<void> {
  const prompt = (text ?? draft.value).trim();
  if (!prompt || busy.value) return;
  if (!configured.value) {
    showSettings.value = true;
    return;
  }
  draft.value = "";
  items.value = [
    ...items.value,
    { id: `u_${Date.now()}`, role: "user", content: prompt, at: new Date().toISOString() }
  ];
  busy.value = true;
  scrollToEnd();
  try {
    const history = buildHistory().slice(0, -1);
    const res = await window.guigu.agentSend(prompt, history);
    if (res.pending) approval.value = res.pending;
  } catch (err) {
    items.value = [
      ...items.value,
      {
        id: `e_${Date.now()}`,
        role: "error",
        content: `发送失败：${String(err instanceof Error ? err.message : err)}`,
        at: new Date().toISOString()
      }
    ];
  } finally {
    busy.value = false;
  }
}

async function confirmApproval(): Promise<void> {
  const a = approval.value;
  if (!a || busy.value) return;
  busy.value = true;
  approval.value = null;
  try {
    await window.guigu.agentApprove(a.id);
  } catch (err) {
    items.value = [
      ...items.value,
      {
        id: `e_${Date.now()}`,
        role: "error",
        content: `执行失败：${String(err instanceof Error ? err.message : err)}`,
        at: new Date().toISOString()
      }
    ];
  } finally {
    busy.value = false;
  }
}

async function rejectApproval(): Promise<void> {
  const a = approval.value;
  if (!a || busy.value) return;
  busy.value = true;
  approval.value = null;
  try {
    await window.guigu.agentReject(a.id);
  } catch (err) {
    console.error(err);
  } finally {
    busy.value = false;
  }
}

async function clearChat(): Promise<void> {
  items.value = [];
  approval.value = null;
  try {
    await window.guigu.agentReset();
  } catch (err) {
    console.error(err);
  }
}

/* ---------------- 设置 ---------------- */

async function saveSettings(patch: Partial<AgentSettings>): Promise<void> {
  saving.value = true;
  try {
    settings.value = await window.guigu.agentSetSettings(patch);
    await refresh();
  } catch (err) {
    console.error(err);
  } finally {
    saving.value = false;
  }
}

function toggleScope(scope: AgentScope): void {
  if (!settings.value) return;
  const cur = new Set(settings.value.scopes);
  if (cur.has(scope)) cur.delete(scope);
  else cur.add(scope);
  // 至少保留一个，否则模型无事可做
  if (cur.size === 0) return;
  void saveSettings({ scopes: ALL_SCOPES.filter((sc) => cur.has(sc)) });
}

async function testConn(): Promise<void> {
  testing.value = true;
  testResult.value = null;
  try {
    testResult.value = await window.guigu.agentTest();
  } catch (err) {
    testResult.value = { ok: false, message: String(err instanceof Error ? err.message : err) };
  } finally {
    testing.value = false;
  }
}

/* ---------------- 生命周期 ---------------- */

onMounted(async () => {
  offEvent = window.guigu.onAgentEvent(onEvent);
  await refresh();
});

onUnmounted(() => {
  offEvent?.();
  offEvent = null;
});

watch(showSettings, (v) => {
  if (v) void refresh();
});

function onKeydown(e: KeyboardEvent): void {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void send();
  }
}
</script>

<template>
  <div class="view agent-view">
    <PageHead eyebrow="Agent" title="AI 助手" :sub="`当前可用 ${status?.enabledToolCount ?? 0} / ${status?.toolCount ?? 0} 个工具 · 接口：${sourceLabel}`">
      <template #actions>
        <button class="btn ghost" @click="showTools = !showTools">
          <Icon name="list" :size="15" />{{ showTools ? "收起工具" : "工具清单" }}
        </button>
        <button class="btn ghost" @click="showSettings = !showSettings">
          <Icon name="cog" :size="15" />{{ showSettings ? "收起设置" : "设置" }}
        </button>
        <button class="btn ghost" :disabled="items.length === 0" @click="clearChat">
          <Icon name="trash" :size="15" />清空
        </button>
      </template>
    </PageHead>

    <!-- 未配置提示 -->
    <div v-if="!configured" class="banner warn">
      <Icon name="alert" :size="16" />
      <div class="banner-text">
        <b>还没配置 AI 接口</b>
        <span>在下方填写接口地址、密钥与模型，或者到「设置 → 名称翻译」填好同一套配置后复用。</span>
      </div>
      <button class="btn sm primary" @click="showSettings = true">去配置</button>
    </div>

    <!-- 设置面板 -->
    <section v-if="showSettings" class="card settings-card">
      <div class="card-head">
        <h3>接口配置</h3>
        <label class="check-line">
          <input
            type="checkbox"
            :checked="settings?.reuseTranslate ?? true"
            @change="saveSettings({ reuseTranslate: ($event.target as HTMLInputElement).checked })"
          />
          <span>复用「名称翻译」的接口</span>
        </label>
      </div>

      <div v-if="!settings?.reuseTranslate" class="form-grid">
        <label>
          <span>接口地址（OpenAI 兼容）</span>
          <input
            type="text"
            placeholder="https://api.deepseek.com/v1"
            :value="settings?.baseUrl ?? ''"
            @change="saveSettings({ baseUrl: ($event.target as HTMLInputElement).value.trim() })"
          />
        </label>
        <label>
          <span>密钥</span>
          <input
            type="password"
            placeholder="sk-..."
            :value="settings?.apiKey ?? ''"
            @change="saveSettings({ apiKey: ($event.target as HTMLInputElement).value.trim() })"
          />
        </label>
        <label>
          <span>模型</span>
          <input
            type="text"
            placeholder="deepseek-chat"
            :value="settings?.model ?? ''"
            @change="saveSettings({ model: ($event.target as HTMLInputElement).value.trim() })"
          />
        </label>
      </div>
      <div v-else class="hint">
        正在复用「名称翻译」里填的接口配置（{{ status?.model || "未填写模型" }}）。取消勾选即可为 AI 助手单独配置一套。
      </div>

      <div class="row">
        <button class="btn sm ghost" :disabled="testing" @click="testConn">
          <Icon name="link" :size="13" />{{ testing ? "测试中…" : "测试连接" }}
        </button>
        <label class="check-line">
          <input
            type="checkbox"
            :checked="settings?.autoApproveWrite ?? false"
            @change="saveSettings({ autoApproveWrite: ($event.target as HTMLInputElement).checked })"
          />
          <span>自动允许「写入」级操作</span>
        </label>
        <span class="dim">删除 / 改存档 / 内存注入始终需要你点确认</span>
      </div>
      <div v-if="testResult" class="test-result" :class="{ ok: testResult.ok, bad: !testResult.ok }">
        {{ testResult.message }}
      </div>

      <div class="card-head scope-head">
        <h3>授权范围</h3>
        <span class="dim">没勾选的能力不会出现在模型可见的工具列表里</span>
      </div>
      <div class="scope-grid">
        <button
          v-for="sc in ALL_SCOPES"
          :key="sc"
          class="scope"
          :class="{ on: settings?.scopes?.includes(sc) }"
          @click="toggleScope(sc)"
        >
          <Icon :name="settings?.scopes?.includes(sc) ? 'check' : 'close'" :size="12" />
          <span>{{ SCOPE_LABELS[sc] }}</span>
        </button>
      </div>
    </section>

    <!-- 工具清单 -->
    <section v-if="showTools" class="card tools-card">
      <div class="card-head">
        <h3>工具清单</h3>
        <span class="dim">共 {{ tools.length }} 个 · 只读 {{ tools.filter((t) => t.risk === 'read').length }} / 写入 {{ tools.filter((t) => t.risk === 'write').length }} / 危险 {{ tools.filter((t) => t.risk === 'danger').length }}</span>
      </div>
      <div v-for="g in toolGroups" :key="g.scope" class="tool-group" :class="{ off: !g.granted }">
        <div class="tool-group-head">
          <span class="tool-group-name">{{ g.label }}</span>
          <span class="pill" :class="g.granted ? 'ok' : 'muted'">{{ g.granted ? "已授权" : "未授权" }}</span>
          <span class="dim">{{ g.tools.length }} 个</span>
        </div>
        <div class="tool-list">
          <div v-for="t in g.tools" :key="t.name" class="tool">
            <span class="tool-risk" :class="t.risk">{{ RISK_LABEL[t.risk] }}</span>
            <span class="tool-title">{{ t.title }}</span>
            <span class="tool-name mono">{{ t.name }}</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 对话区 -->
    <section class="card chat-card">
      <div ref="scroller" class="chat-scroll">
        <div v-if="items.length === 0" class="empty">
          <div class="empty-icon"><Icon name="spark" :size="22" /></div>
          <p class="empty-title">想让助手做什么？</p>
          <p class="empty-sub">它能查看和操作 mod 库、存档、创意工坊。危险操作会先问你。</p>
          <div class="quick">
            <button v-for="q in QUICK_PROMPTS" :key="q" class="quick-btn" :disabled="busy" @click="send(q)">
              {{ q }}
            </button>
          </div>
        </div>

        <template v-for="it in items" :key="it.id">
          <div class="msg" :class="it.role">
            <div v-if="it.role === 'user'" class="bubble">{{ it.content }}</div>
            <template v-else>
              <div v-if="it.content" class="bubble">{{ it.content }}</div>
              <div v-if="it.calls?.length" class="calls">
                <div v-for="c in it.calls" :key="c.id" class="call" :class="c.status">
                  <span class="call-risk" :class="c.risk">{{ RISK_LABEL[c.risk] }}</span>
                  <span class="call-title">{{ c.title }}</span>
                  <span v-if="c.summary" class="call-summary">{{ c.summary }}</span>
                  <span class="call-state">
                    <template v-if="c.status === 'running'">执行中…</template>
                    <template v-else-if="c.status === 'ok'">完成{{ c.ms ? ` ${c.ms}ms` : "" }}</template>
                    <template v-else-if="c.status === 'error'">失败</template>
                    <template v-else-if="c.status === 'awaiting-confirm'">待确认</template>
                    <template v-else>排队中</template>
                  </span>
                  <div v-if="c.error" class="call-error">{{ c.error }}</div>
                </div>
              </div>
            </template>
          </div>
        </template>

        <div v-if="busy" class="msg assistant">
          <div class="bubble thinking">
            <span class="dot" /><span class="dot" /><span class="dot" />
          </div>
        </div>
      </div>

      <!-- 待确认的危险操作 -->
      <div v-if="approval" class="approval">
        <div class="approval-head">
          <Icon name="alert" :size="16" />
          <b>需要你确认</b>
          <span class="approval-tool mono">{{ approval.toolName }}</span>
        </div>
        <div class="approval-body">
          <div class="approval-title">{{ approval.title }}</div>
          <div class="approval-summary">{{ approval.summary }}</div>
        </div>
        <div class="approval-actions">
          <button class="btn sm ghost" :disabled="busy" @click="rejectApproval">拒绝</button>
          <button class="btn sm primary" :disabled="busy" @click="confirmApproval">
            <Icon name="check" :size="13" />确认执行
          </button>
        </div>
      </div>

      <!-- 输入 -->
      <div class="composer">
        <textarea
          v-model="draft"
          rows="2"
          :placeholder="configured ? '说点什么，回车发送，Shift+回车换行' : '先配置 AI 接口'"
          @keydown="onKeydown"
        />
        <button class="btn primary send" :disabled="busy || !draft.trim()" @click="send()">
          <Icon name="arrowUp" :size="15" />发送
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.agent-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
}

.banner {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-surface);
}

.banner.warn {
  border-color: rgba(245, 183, 66, 0.28);
  background: var(--warn-bg);
  color: var(--warn);
}

.banner-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.banner-text b {
  font-size: 13px;
  font-weight: 600;
}

.banner-text span {
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.5;
}

.card {
  background: var(--bg-surface);
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  padding: 16px 18px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.card-head h3 {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
}

.scope-head {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.scope-head .dim {
  white-space: nowrap;
}

.dim {
  font-size: 12px;
  color: var(--text-4);
}

.hint {
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.6;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--bg-surface-2);
}

/* 注意：不要叫 .switch —— 全局 ui.css 里 .switch 是 42px 的胶囊开关，
   同名会互相覆盖，把这里的文字挤成竖排并撑出横向滚动。 */
.check-line {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-2);
  cursor: pointer;
  white-space: nowrap;
  flex: none;
}

.check-line input {
  accent-color: var(--accent);
  flex: none;
  margin: 0;
  cursor: pointer;
}

.check-line span {
  white-space: nowrap;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.form-grid label {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-grid label span {
  font-size: 11.5px;
  color: var(--text-3);
}

.form-grid input {
  padding: 8px 11px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-surface-2);
  color: var(--text-1);
  font-size: 12.5px;
  outline: none;
  transition: border-color 160ms var(--ease);
}

.form-grid input:focus {
  border-color: var(--accent-line);
}

.row {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-top: 14px;
  flex-wrap: wrap;
}

.test-result {
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: var(--r-sm);
  font-size: 12.5px;
  line-height: 1.5;
}

.test-result.ok {
  background: var(--accent-soft);
  color: var(--accent);
}

.test-result.bad {
  background: var(--danger-bg);
  color: var(--danger);
}

.scope-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 8px;
}

.scope {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-surface-2);
  color: var(--text-4);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: all 160ms var(--ease);
}

.scope:hover {
  border-color: var(--line-2);
  color: var(--text-2);
}

.scope.on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
}

/* ---- 工具清单 ---- */
.tool-group {
  padding: 10px 0;
  border-top: 1px solid var(--line);
}

.tool-group:first-of-type {
  border-top: none;
}

.tool-group.off {
  opacity: 0.45;
}

.tool-group-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.tool-group-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
}

.tool-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 6px;
}

.tool {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: var(--r-xs);
  background: var(--bg-surface-2);
  font-size: 12px;
  min-width: 0;
}

.tool-title {
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tool-name {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-4);
  flex: none;
}

.tool-risk,
.call-risk {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--r-full);
  font-size: 10.5px;
  font-weight: 600;
}

.tool-risk.read,
.call-risk.read {
  background: rgba(126, 200, 255, 0.14);
  color: var(--info);
}

.tool-risk.write,
.call-risk.write {
  background: var(--warn-bg);
  color: var(--warn);
}

.tool-risk.danger,
.call-risk.danger {
  background: var(--danger-bg);
  color: var(--danger);
}

.pill {
  padding: 1px 8px;
  border-radius: var(--r-full);
  font-size: 10.5px;
  font-weight: 600;
}

.pill.ok {
  background: var(--accent-soft);
  color: var(--accent);
}

.pill.muted {
  background: var(--bg-surface-3);
  color: var(--text-4);
}

/* ---- 对话 ---- */
.chat-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  flex: 1;
}

.chat-scroll {
  flex: 1;
  min-height: 240px;
  max-height: 52vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-right: 4px;
}

.empty {
  margin: auto;
  text-align: center;
  padding: 28px 12px;
  max-width: 520px;
}

.empty-icon {
  width: 46px;
  height: 46px;
  margin: 0 auto 12px;
  display: grid;
  place-items: center;
  border-radius: var(--r-md);
  background: var(--accent-soft);
  color: var(--accent);
}

.empty-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}

.empty-sub {
  margin-top: 6px;
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.6;
}

.quick {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 18px;
}

.quick-btn {
  padding: 7px 13px;
  border-radius: var(--r-full);
  border: 1px solid var(--line);
  background: var(--bg-surface-2);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  transition: all 160ms var(--ease);
}

.quick-btn:hover:not(:disabled) {
  border-color: var(--accent-line);
  color: var(--accent);
  background: var(--accent-soft);
}

.quick-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.msg {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-width: 88%;
}

.msg.user {
  align-self: flex-end;
  align-items: flex-end;
}

.msg.assistant {
  align-self: flex-start;
}

.msg.error .bubble {
  background: var(--danger-bg);
  color: var(--danger);
  border-color: rgba(247, 160, 160, 0.22);
}

.msg.info .bubble {
  background: var(--bg-surface-2);
  color: var(--text-3);
  font-size: 12.5px;
}

.bubble {
  padding: 10px 14px;
  border-radius: var(--r-md);
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  color: var(--text-1);
  font-size: 13.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

.msg.user .bubble {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--text-on-accent);
}

.bubble.thinking {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 14px 16px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  animation: blink 1.2s infinite;
}

.dot:nth-child(2) {
  animation-delay: 0.2s;
}

.dot:nth-child(3) {
  animation-delay: 0.4s;
}

@keyframes blink {
  0%, 80%, 100% {
    opacity: 0.25;
  }
  40% {
    opacity: 1;
  }
}

.calls {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.call {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  padding: 8px 11px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--bg-surface-2);
  font-size: 12.5px;
}

.call.ok {
  border-color: rgba(69, 214, 160, 0.26);
}

.call.error {
  border-color: rgba(247, 160, 160, 0.26);
}

.call.awaiting-confirm {
  border-color: rgba(245, 183, 66, 0.34);
  background: var(--warn-bg);
}

.call-title {
  font-weight: 600;
  color: var(--text-2);
}

.call-summary {
  color: var(--text-3);
  font-size: 12px;
  min-width: 0;
  word-break: break-all;
}

.call-state {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-4);
  flex: none;
}

.call.ok .call-state {
  color: var(--accent);
}

.call.error .call-state {
  color: var(--danger);
}

.call-error {
  flex-basis: 100%;
  font-size: 11.5px;
  color: var(--danger);
  line-height: 1.5;
}

/* ---- 确认条 ---- */
.approval {
  padding: 13px 15px;
  border-radius: var(--r-md);
  border: 1px solid rgba(245, 183, 66, 0.38);
  background: var(--warn-bg);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.approval-head {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--warn);
  font-size: 13px;
}

.approval-tool {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-4);
}

.approval-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
}

.approval-summary {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--text-2);
  line-height: 1.6;
  word-break: break-all;
}

.approval-actions {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
}

/* ---- 输入 ---- */
.composer {
  display: flex;
  align-items: flex-end;
  gap: 10px;
}

.composer textarea {
  flex: 1;
  min-width: 0;
  resize: none;
  padding: 10px 13px;
  border-radius: var(--r-md);
  border: 1px solid var(--line);
  background: var(--bg-surface-2);
  color: var(--text-1);
  font-family: var(--font);
  font-size: 13.5px;
  line-height: 1.6;
  outline: none;
  transition: border-color 160ms var(--ease);
}

.composer textarea:focus {
  border-color: var(--accent-line);
}

.composer textarea::placeholder {
  color: var(--text-4);
}

.send {
  flex: none;
  height: 42px;
}

.mono {
  font-family: var(--font-mono);
}
</style>
