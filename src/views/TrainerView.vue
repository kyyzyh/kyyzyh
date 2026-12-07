<script setup lang="ts">
/*
 * 修改器：双模式。
 *
 * 关键约束是「同一时刻只能有一条写入通路」：
 * - 游戏在跑  → 走注入（改内存，退出时游戏自己写回存档）
 * - 游戏没跑  → 走改档（直接改 .cache，写前强制备份）
 *
 * 运行中想改的属性会先落进「待落盘队列」，等游戏退出后自动写盘。
 * 这条队列同时解决另一个坑：运行中改盘会被游戏退出时的整份覆盖冲掉。
 */
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";

const s = useStore();

/* ---------------- 注入侧状态 ---------------- */

interface InjectStatus {
  online: boolean;
  ready: boolean;
  port: number;
  playerName?: string;
  worldDay?: number;
  reason?: string;
}

interface InjectState {
  ok: boolean;
  ready: boolean;
  playerName?: string;
  gradeID?: number;
  hp?: number;
  hpMax?: number;
  mp?: number;
  mpMax?: number;
  attack?: number;
  defense?: number;
  luck?: number;
  energy?: number;
  energyMax?: number;
  exp?: number;
  reputation?: number;
  talent?: number;
  abilityPoint?: number;
  worldDay?: number;
  gameLevel?: number;
  itemCount?: number;
  error?: string;
}

const status = ref<InjectStatus>({ online: false, ready: false, port: 0 });
const live = ref<InjectState | null>(null);
const running = ref(false);
const modInstalled = ref(false);
const statusLoading = ref(false);
const liveLoading = ref(false);

/* ---------------- 改档侧状态 ---------------- */

interface SaveSlot {
  id: string;
  path: string;
  playerName: string;
  gradeId: number;
  worldDay: number;
  gameLevel: number;
  mtime: string;
  sizeBytes: number;
}

const slots = ref<SaveSlot[]>([]);
const slotDir = ref("");
const slotLoading = ref(false);

/** 改档模式下从存档读出的快照（用于回填输入框） */
interface Snapshot {
  name: string;
  attributes: Array<{ key: string; name: string; cn: string; value: number }>;
  worldDay: number;
  gameLevel: number;
}
const snapshot = ref<Snapshot | null>(null);
const snapLoading = ref(false);

interface PendingEdit {
  id: string;
  kind: string;
  slotDir: string;
  payload: Record<string, unknown>;
  at: string;
  label: string;
}

const pending = ref<Array<{ slotDir: string; slotName: string; items: PendingEdit[] }>>([]);
const watching = ref(false);

/* ---------------- 属性编辑 ---------------- */

const ATTR_GROUPS: Array<{ title: string; keys: Array<{ key: string; cn: string }> }> = [
  {
    title: "生存",
    keys: [
      { key: "hp", cn: "当前气血" },
      { key: "hpMax", cn: "气血上限" },
      { key: "mp", cn: "当前灵力" },
      { key: "mpMax", cn: "灵力上限" },
      { key: "energy", cn: "精力" },
      { key: "energyMax", cn: "精力上限" }
    ]
  },
  {
    title: "战斗",
    keys: [
      { key: "attack", cn: "攻击" },
      { key: "defense", cn: "防御" },
      { key: "luck", cn: "幸运" },
      { key: "talent", cn: "资质" }
    ]
  },
  {
    title: "成长",
    keys: [
      { key: "exp", cn: "修为" },
      { key: "reputation", cn: "声望" },
      { key: "abilityPoint", cn: "功法点" }
    ]
  }
];

/** 编辑草稿：key -> 输入框里的字符串 */
const draft = ref<Record<string, string>>({});
const applying = ref(false);

const worldDraft = ref<{ worldDay: string; gameLevel: string }>({ worldDay: "", gameLevel: "" });

/* ---------------- 计算 ---------------- */

/** 模式：注入 / 改档 */
const mode = computed<"inject" | "file">(() => (running.value ? "inject" : "file"));

const modeLabel = computed(() => (mode.value === "inject" ? "注入模式" : "改档模式"));

const modeHint = computed(() =>
  mode.value === "inject"
    ? status.value.ready
      ? "游戏运行中，改动直接写入内存，退出游戏时自动存盘"
      : "游戏已启动但还没进存档，进档后即可修改"
    : "游戏未运行，改动直接写入存档文件（写前自动备份）"
);

const pendingCount = computed(() => pending.value.reduce((n, g) => n + g.items.length, 0));

const currentSlot = computed(() => slots.value.find((x) => x.path === slotDir.value));

/* ---------------- 数据加载 ---------------- */

async function refreshStatus(): Promise<void> {
  statusLoading.value = true;
  try {
    const [st, run, inst] = await Promise.all([
      window.guigu.injectStatus(),
      window.guigu.injectGameRunning(),
      window.guigu.injectModInstalled()
    ]);
    status.value = st;
    running.value = run;
    modInstalled.value = inst;
    if (st.ready) await refreshLive();
    else live.value = null;
  } catch {
    /* 桥不通不是错误，只是没装或没开 */
  } finally {
    statusLoading.value = false;
  }
}

async function refreshLive(): Promise<void> {
  liveLoading.value = true;
  try {
    live.value = await window.guigu.injectState();
  } catch {
    live.value = null;
  } finally {
    liveLoading.value = false;
  }
}

async function refreshSlots(): Promise<void> {
  slotLoading.value = true;
  try {
    slots.value = await window.guigu.saveSlots();
    if (!slotDir.value && slots.value.length > 0) slotDir.value = slots.value[0].path;
  } catch (err) {
    s.notify(`读取存档列表失败：${(err as Error).message}`, "err");
  } finally {
    slotLoading.value = false;
  }
}

async function refreshPending(): Promise<void> {
  pending.value = (await window.guigu.pendingList()) as typeof pending.value;
}

/** 把当前值填进草稿框：注入模式取内存值，改档模式取存档快照 */
function seedDraft(): void {
  const next: Record<string, string> = {};
  if (live.value) {
    for (const g of ATTR_GROUPS) {
      for (const k of g.keys) {
        const v = (live.value as unknown as Record<string, unknown>)[k.key];
        next[k.key] = v === undefined || v === null ? "" : String(v);
      }
    }
    worldDraft.value = {
      worldDay: live.value.worldDay === undefined ? "" : String(live.value.worldDay),
      gameLevel: live.value.gameLevel === undefined ? "" : String(live.value.gameLevel)
    };
  } else if (snapshot.value) {
    // 存档字段名（x / 1）与语义名（hp / attack）不同，UI 用语义名，所以按 name 建索引
    const byName = new Map(snapshot.value.attributes.map((a) => [a.name, a.value]));
    for (const g of ATTR_GROUPS) {
      for (const k of g.keys) {
        const v = byName.get(k.key);
        next[k.key] = v === undefined ? "" : String(v);
      }
    }
    worldDraft.value = {
      worldDay: String(snapshot.value.worldDay ?? ""),
      gameLevel: String(snapshot.value.gameLevel ?? "")
    };
  }
  draft.value = next;
}

watch(live, seedDraft);

/** 读存档快照（改档模式用） */
async function loadSnapshot(): Promise<void> {
  if (!slotDir.value) {
    snapshot.value = null;
    return;
  }
  snapLoading.value = true;
  try {
    const snap = await window.guigu.savePlayer(slotDir.value);
    snapshot.value = {
      name: snap.name,
      attributes: snap.attributes.map((a) => ({ key: a.key, name: a.name, cn: a.cn, value: a.value })),
      worldDay: snap.worldDay,
      gameLevel: snap.gameLevel
    };
    seedDraft();
  } catch (err) {
    snapshot.value = null;
    s.notify(`读取存档失败：${(err as Error).message}`, "err");
  } finally {
    snapLoading.value = false;
  }
}

watch(slotDir, () => {
  if (mode.value === "file") void loadSnapshot();
});

watch(mode, (m) => {
  if (m === "file") void loadSnapshot();
  else void refreshLive();
});

/* ---------------- 操作 ---------------- */

async function applyAttr(key: string, cn: string): Promise<void> {
  const raw = draft.value[key];
  const value = Number(raw);
  if (!raw || !Number.isFinite(value)) {
    s.notify(`${cn} 需要一个数字`, "warn");
    return;
  }
  applying.value = true;
  try {
    if (mode.value === "inject") {
      const res = await window.guigu.injectSetAttr(slotDir.value, key, value);
      if (res.ok) {
        s.notify(res.message ?? `${cn} 已改为 ${value}`, "ok");
        if (res.warn) s.notify(res.warn, "warn");
        await refreshLive();
      } else {
        s.notify(res.error ?? "注入失败", "err");
      }
    } else {
      if (!slotDir.value) {
        s.notify("先选一个存档", "warn");
        return;
      }
      const res = await window.guigu.injectSetAttr(slotDir.value, key, value);
      if (res.ok) s.notify(res.message ?? `${cn} 已写入存档`, "ok");
      else s.notify(res.error ?? "写入失败", "err");
    }
  } catch (err) {
    s.notify(`失败：${(err as Error).message}`, "err");
  } finally {
    applying.value = false;
  }
}

/** 运行中改的属性先入队，退出后自动落盘 */
async function queueAttr(key: string, cn: string): Promise<void> {
  if (!slotDir.value) {
    s.notify("先选一个存档", "warn");
    return;
  }
  const value = Number(draft.value[key]);
  if (!Number.isFinite(value)) {
    s.notify(`${cn} 需要一个数字`, "warn");
    return;
  }
  await window.guigu.pendingAdd(slotDir.value, "attr", { key, value });
  await refreshPending();
  s.notify(`${cn} 已加入待落盘队列`, "ok");
}

async function applyWorld(): Promise<void> {
  const patch: { worldDay?: number; gameLevel?: number } = {};
  if (worldDraft.value.worldDay) patch.worldDay = Number(worldDraft.value.worldDay);
  if (worldDraft.value.gameLevel) patch.gameLevel = Number(worldDraft.value.gameLevel);
  if (patch.worldDay === undefined && patch.gameLevel === undefined) {
    s.notify("没有要改的世界参数", "warn");
    return;
  }
  applying.value = true;
  try {
    const res = await window.guigu.injectSetWorld(slotDir.value, patch);
    if (res.ok) {
      s.notify(res.message ?? "世界参数已更新", "ok");
      await refreshLive();
    } else s.notify(res.error ?? "修改失败", "err");
  } finally {
    applying.value = false;
  }
}

async function saveNow(): Promise<void> {
  const res = await window.guigu.injectSaveNow();
  if (res.ok) s.notify(res.message ?? "已请求存档", "ok");
  else s.notify(res.error ?? "存档失败", "err");
}

async function installMod(): Promise<void> {
  const res = await window.guigu.injectInstallMod();
  if (res.ok) {
    s.notify(res.message ?? "已安装", "ok");
    await refreshStatus();
  } else s.notify(res.error ?? "安装失败", "err");
}

async function applyPending(): Promise<void> {
  if (running.value) {
    s.notify("游戏正在运行，退出后再落盘", "warn");
    return;
  }
  applying.value = true;
  try {
    const res = await window.guigu.pendingApply();
    await refreshPending();
    if (res.report.failed.length > 0) {
      s.notify(`落盘完成，${res.report.failed.length} 项失败`, "warn");
    } else {
      s.notify(`已写入 ${res.report.applied} 项改动`, "ok");
    }
  } catch (err) {
    s.notify(`落盘失败：${(err as Error).message}`, "err");
  } finally {
    applying.value = false;
  }
}

async function removePending(id: string): Promise<void> {
  await window.guigu.pendingRemove(id);
  await refreshPending();
}

async function toggleWatch(): Promise<void> {
  watching.value = !watching.value;
  await window.guigu.pendingWatchExit(watching.value);
  s.notify(watching.value ? "已开启退出后自动落盘" : "已关闭自动落盘", "ok");
}

/* ---------------- 生命周期 ---------------- */

let timer = 0;

onMounted(async () => {
  await Promise.all([refreshStatus(), refreshSlots(), refreshPending()]);
  if (!running.value) await loadSnapshot();
  // 每 3 秒刷新一次：游戏可能随时启停
  timer = window.setInterval(() => {
    void refreshStatus();
  }, 3000);
});

onUnmounted(() => {
  window.clearInterval(timer);
});
</script>

<template>
  <div class="view">
    <PageHead eyebrow="Trainer" title="修改器" :sub="modeHint">
      <template #actions>
        <button class="btn ghost" :disabled="statusLoading" @click="refreshStatus">
          <Icon name="refresh" :size="15" />刷新
        </button>
        <button v-if="!modInstalled" class="btn ghost" @click="installMod">
          <Icon name="download" :size="15" />安装注入模块
        </button>
        <button v-if="mode === 'inject'" class="btn primary" :disabled="applying" @click="saveNow">
          <Icon name="save" :size="15" />立即存档
        </button>
      </template>
    </PageHead>

    <!-- 模式横幅 -->
    <div class="mode-bar" :class="mode">
      <div class="mode-dot" />
      <div class="mode-main">
        <div class="mode-title">
          {{ modeLabel }}
          <span v-if="mode === 'inject' && status.online" class="pill live">桥 :{{ status.port }}</span>
          <span v-if="mode === 'inject' && !status.online" class="pill warn">桥未响应</span>
        </div>
        <div class="mode-sub">{{ modeHint }}</div>
      </div>
      <div v-if="live?.playerName" class="mode-player">
        <Icon name="gamepad" :size="14" />{{ live.playerName }}
      </div>
    </div>

    <!-- 存档选择（改档模式必选） -->
    <section class="card slot-card">
      <div class="card-head">
        <h3>目标存档</h3>
        <button class="btn tiny ghost" :disabled="slotLoading" @click="refreshSlots">
          <Icon name="refresh" :size="13" />
        </button>
      </div>
      <div v-if="slots.length === 0" class="hint">没有找到存档。先玩一局，游戏会生成存档槽。</div>
      <div v-else class="slot-list">
        <button
          v-for="slot in slots"
          :key="slot.path"
          class="slot"
          :class="{ on: slot.path === slotDir }"
          @click="slotDir = slot.path"
        >
          <span class="slot-name">{{ slot.playerName || slot.id }}</span>
          <span class="slot-meta mono">境界 {{ slot.gradeId }} · 第 {{ slot.worldDay }} 天</span>
        </button>
      </div>
    </section>

    <!-- 属性 -->
    <section v-for="group in ATTR_GROUPS" :key="group.title" class="card">
      <div class="card-head">
        <h3>{{ group.title }}</h3>
        <span class="mono dim">{{ group.keys.length }} 项</span>
      </div>
      <div class="attr-grid">
        <div v-for="item in group.keys" :key="item.key" class="attr">
          <label>{{ item.cn }}</label>
          <div class="attr-row">
            <input v-model="draft[item.key]" class="mono" spellcheck="false" />
            <button class="btn tiny" :disabled="applying" @click="applyAttr(item.key, item.cn)">
              写入
            </button>
            <button
              v-if="mode === 'inject'"
              class="btn tiny ghost"
              title="加入待落盘队列，游戏退出后自动写入存档"
              @click="queueAttr(item.key, item.cn)"
            >
              <Icon name="clock" :size="13" />
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 世界 -->
    <section class="card">
      <div class="card-head">
        <h3>世界参数</h3>
      </div>
      <div class="attr-grid">
        <div class="attr">
          <label>世界天数</label>
          <div class="attr-row">
            <input v-model="worldDraft.worldDay" class="mono" spellcheck="false" />
          </div>
        </div>
        <div class="attr">
          <label>难度（1-5）</label>
          <div class="attr-row">
            <input v-model="worldDraft.gameLevel" class="mono" spellcheck="false" />
          </div>
        </div>
      </div>
      <div class="card-foot">
        <button class="btn primary" :disabled="applying" @click="applyWorld">
          <Icon name="check" :size="14" />应用世界参数
        </button>
      </div>
    </section>

    <!-- 待落盘队列 -->
    <section class="card pending-card">
      <div class="card-head">
        <h3>待落盘队列<span v-if="pendingCount" class="cnt mono">{{ pendingCount }}</span></h3>
        <div class="head-actions">
          <button class="btn tiny ghost" @click="toggleWatch">
            <Icon :name="watching ? 'check' : 'clock'" :size="13" />{{ watching ? "自动落盘开" : "自动落盘关" }}
          </button>
          <button class="btn tiny primary" :disabled="applying || pendingCount === 0 || running" @click="applyPending">
            立即落盘
          </button>
        </div>
      </div>

      <div v-if="pendingCount === 0" class="hint">
        队列为空。游戏运行时点属性右侧的 <Icon name="clock" :size="12" /> 可以把改动排进队列，退出游戏后自动写入存档。
      </div>

      <div v-for="g in pending" :key="g.slotDir" class="pending-group">
        <div class="pending-slot">{{ g.slotName }}</div>
        <div v-for="item in g.items" :key="item.id" class="pending-row">
          <span class="pending-label">{{ item.label }}</span>
          <span class="pending-time mono">{{ new Date(item.at).toLocaleTimeString() }}</span>
          <button class="btn tiny ghost" @click="removePending(item.id)">
            <Icon name="close" :size="12" />
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: fadeUp 300ms var(--ease) both;
  max-width: 980px;
}

/* ---- 模式横幅 ---- */
.mode-bar {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 14px 17px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background: var(--bg-surface);
}

.mode-bar.inject {
  border-color: rgba(69, 214, 160, 0.4);
  background: linear-gradient(135deg, rgba(69, 214, 160, 0.09), transparent 70%);
}

.mode-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
  background: var(--text-4);
}

.mode-bar.inject .mode-dot {
  background: #45d6a0;
  box-shadow: 0 0 0 4px rgba(69, 214, 160, 0.16);
}

.mode-main {
  flex: 1;
  min-width: 0;
}

.mode-title {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-1);
}

.mode-sub {
  font-size: 11.5px;
  color: var(--text-4);
  margin-top: 3px;
}

.mode-player {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-3);
  padding: 5px 11px;
  border-radius: 999px;
  background: var(--bg-surface-2);
}

.pill {
  font-size: 10.5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 500;
}

.pill.live {
  background: rgba(69, 214, 160, 0.16);
  color: #45d6a0;
}

.pill.warn {
  background: rgba(255, 190, 92, 0.16);
  color: #ffbe5c;
}

/* ---- 卡片 ---- */
.card {
  padding: 15px 17px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background: var(--bg-surface);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.card-head h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-1);
}

.cnt {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-surface-2);
  color: var(--text-3);
}

.head-actions {
  display: flex;
  gap: 7px;
}

.card-foot {
  margin-top: 12px;
  display: flex;
  justify-content: flex-end;
}

.dim {
  color: var(--text-4);
  font-size: 11px;
}

.hint {
  font-size: 11.5px;
  color: var(--text-4);
  line-height: 1.75;
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

/* ---- 存档槽 ---- */
.slot-list {
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
}

.slot {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: flex-start;
  padding: 10px 14px;
  border-radius: var(--r-md);
  border: 1px solid var(--border);
  background: var(--bg-surface-2);
  cursor: pointer;
  transition: all 160ms var(--ease);
}

.slot:hover {
  border-color: var(--border-strong);
}

.slot.on {
  border-color: rgba(69, 214, 160, 0.55);
  background: rgba(69, 214, 160, 0.08);
}

.slot-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.slot-meta {
  font-size: 10.5px;
  color: var(--text-4);
}

/* ---- 属性网格 ---- */
.attr-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(228px, 1fr));
  gap: 11px;
}

.attr {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.attr label {
  font-size: 11.5px;
  color: var(--text-3);
}

.attr-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.attr-row input {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface-2);
  color: var(--text-1);
  font-size: 12.5px;
  outline: none;
  transition: border-color 160ms var(--ease);
}

.attr-row input:focus {
  border-color: rgba(69, 214, 160, 0.55);
}

/* ---- 队列 ---- */
.pending-card {
  border-color: rgba(255, 190, 92, 0.28);
}

.pending-group {
  margin-top: 10px;
}

.pending-slot {
  font-size: 11px;
  color: var(--text-4);
  margin-bottom: 6px;
  font-family: var(--mono);
}

.pending-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 11px;
  border-radius: var(--r-sm);
  background: var(--bg-surface-2);
  margin-bottom: 5px;
}

.pending-label {
  flex: 1;
  font-size: 12px;
  color: var(--text-2);
}

.pending-time {
  font-size: 10.5px;
  color: var(--text-4);
}
</style>
