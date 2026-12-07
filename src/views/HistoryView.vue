<script setup lang="ts">
/*
 * 下载 / 导入历史。
 *
 * 记录来源：主进程在工坊下载完成、工坊导入、本地导入、更新入队时写入 state.history。
 * 这个页面的价值是「可追溯」——用户能确认某个 mod 是什么时候、从哪来的，
 * 也能看出哪些条目当时失败或跳过。
 */
import { computed } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes } from "../format";
import type { HistoryRecord } from "../types/global";

const s = useStore();

const KINDS: Array<{ value: "all" | HistoryRecord["kind"]; label: string }> = [
  { value: "all", label: "全部" },
  { value: "workshop-download", label: "工坊下载" },
  { value: "workshop-import", label: "工坊导入" },
  { value: "local-import", label: "本地导入" },
  { value: "update", label: "更新" }
];

const kindLabel: Record<HistoryRecord["kind"], string> = {
  "workshop-download": "工坊下载",
  "workshop-import": "工坊导入",
  "local-import": "本地导入",
  update: "更新"
};

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

function relative(iso: string): string {
  const t = new Date(iso).getTime();
  if (!t) return "";
  const diff = Date.now() - t;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return "";
}

const shown = computed(() => s.filteredHistory.value);
const stats = computed(() => s.historyStats.value);
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="History"
      title="下载历史"
      :sub="`共 ${stats.total} 条记录 · 成功 ${stats.ok} · 跳过 ${stats.skipped} · 失败 ${stats.failed}`"
    >
      <template #actions>
        <button class="btn ghost" :disabled="s.busy.value" @click="s.loadHistory()">
          <Icon name="refresh" :size="15" />刷新
        </button>
        <button
          class="btn danger"
          :disabled="s.busy.value || s.history.value.length === 0"
          @click="s.clearHistory()"
        >
          <Icon name="trash" :size="15" />清空历史
        </button>
      </template>
    </PageHead>

    <!-- 统计 -->
    <section class="stat-row">
      <div class="stat">
        <p class="s-label">累计下载体积</p>
        <p class="s-value mono">{{ formatBytes(stats.bytes) }}</p>
      </div>
      <div class="stat">
        <p class="s-label">成功</p>
        <p class="s-value mono ok">{{ stats.ok }}</p>
      </div>
      <div class="stat">
        <p class="s-label">跳过</p>
        <p class="s-value mono skip">{{ stats.skipped }}</p>
      </div>
      <div class="stat">
        <p class="s-label">失败</p>
        <p class="s-value mono fail">{{ stats.failed }}</p>
      </div>
    </section>

    <!-- 筛选 -->
    <div class="toolbar">
      <div class="segmented">
        <button
          v-for="k in KINDS"
          :key="k.value"
          :class="{ on: s.historyKind.value === k.value }"
          @click="s.historyKind.value = k.value"
        >
          {{ k.label }}
        </button>
      </div>
      <div class="field">
        <span class="ico"><Icon name="search" :size="14" /></span>
        <input v-model="s.historyKeyword.value" placeholder="搜索名称 / 工坊 ID" />
      </div>
    </div>

    <!-- 列表 -->
    <section v-if="shown.length === 0" class="empty glass">
      <span class="empty-ico"><Icon name="clock" :size="28" /></span>
      <h3>还没有历史记录</h3>
      <p>
        在「创意工坊」下载并导入 mod、或从本地导入 mod 之后，这里会记录每一条的来源与结果。
      </p>
    </section>

    <section v-else class="list">
      <div v-for="h in shown" :key="h.id" class="row" :class="h.state">
        <span class="dot" />
        <div class="main">
          <p class="title ellipsis">{{ h.title }}</p>
          <p class="meta">
            <span class="kind">{{ kindLabel[h.kind] }}</span>
            <span class="sep">·</span>
            <span>{{ h.message }}</span>
            <template v-if="h.workshopId">
              <span class="sep">·</span>
              <span class="mono">ID {{ h.workshopId }}</span>
            </template>
          </p>
        </div>
        <span v-if="h.sizeBytes" class="size mono">{{ formatBytes(h.sizeBytes) }}</span>
        <div class="time">
          <p class="mono">{{ fmtTime(h.at) }}</p>
          <p class="rel">{{ relative(h.at) }}</p>
        </div>
        <span class="state-badge" :class="h.state">
          {{ h.state === "ok" ? "成功" : h.state === "skipped" ? "跳过" : "失败" }}
        </span>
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
  max-width: 1080px;
}

.stat-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}

@media (max-width: 760px) {
  .stat-row {
    grid-template-columns: repeat(2, 1fr);
  }
}

.stat {
  padding: 13px 15px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
}

.s-label {
  font-size: 11px;
  color: var(--text-4);
}

.s-value {
  margin-top: 5px;
  font-size: 17px;
  font-weight: 600;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.s-value.ok {
  color: var(--accent-bright);
}

.s-value.skip {
  color: var(--text-2);
}

.s-value.fail {
  color: var(--danger);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.toolbar .field {
  flex: 1;
  min-width: 200px;
  max-width: 340px;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 48px 24px;
  text-align: center;
}

.empty-ico {
  width: 54px;
  height: 54px;
  display: grid;
  place-items: center;
  border-radius: var(--r-lg);
  background: var(--bg-surface-2);
  color: var(--text-4);
}

.empty h3 {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-2);
}

.empty p {
  font-size: 12px;
  color: var(--text-4);
  line-height: 1.7;
  max-width: 440px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 10px 13px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.022);
  border: 1px solid transparent;
  transition: all var(--dur) var(--ease);
}

.row:hover {
  background: var(--bg-surface-2);
  border-color: var(--line);
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--accent);
}

.row.skipped .dot {
  background: var(--text-4);
}

.row.failed .dot {
  background: var(--danger);
}

.main {
  flex: 1;
  min-width: 0;
}

.title {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-1);
}

.meta {
  margin-top: 3px;
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-4);
}

.kind {
  color: var(--accent);
  font-weight: 550;
}

.sep {
  opacity: 0.4;
}

.size {
  flex: none;
  font-size: 11.5px;
  color: var(--text-3);
}

.time {
  flex: none;
  width: 112px;
  text-align: right;
}

.time .mono {
  font-size: 11px;
  color: var(--text-3);
}

.time .rel {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-4);
}

.state-badge {
  flex: none;
  height: 21px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-full);
  font-size: 10.5px;
  background: var(--bg-surface-2);
  color: var(--text-3);
  border: 1px solid var(--line);
}

.state-badge.ok {
  background: var(--accent-soft);
  color: var(--accent-bright);
  border-color: var(--accent-line);
}

.state-badge.failed {
  background: var(--danger-bg);
  color: var(--danger);
  border-color: rgba(247, 160, 160, 0.24);
}
</style>
