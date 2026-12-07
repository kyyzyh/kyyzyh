<script setup lang="ts">
/**
 * 下载队列面板。
 *
 * 鬼谷八荒的工坊条目没有独立 depot，SteamCMD 无法匿名下载，
 * 必须由已登录的 Steam 客户端完成。本面板负责把「排队 → 唤起 Steam →
 * 等待落地 → 自动导入」这条链路可视化。
 */
import { computed } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";
import { formatBytes } from "../format";
import type { QueueItem } from "../types/global";

const s = useStore();

const STATE_LABEL: Record<QueueItem["state"], string> = {
  waiting: "排队中",
  requesting: "唤起 Steam",
  downloading: "下载中",
  ready: "准备导入",
  importing: "导入中",
  done: "已完成",
  failed: "失败",
  skipped: "已存在"
};

const STATE_TONE: Record<QueueItem["state"], string> = {
  waiting: "idle",
  requesting: "run",
  downloading: "run",
  ready: "run",
  importing: "run",
  done: "ok",
  failed: "err",
  skipped: "idle"
};

const items = computed(() => s.queue.value.items);
const hasFinished = computed(() =>
  items.value.some((i) => i.state === "done" || i.state === "failed" || i.state === "skipped")
);

function percentOf(item: QueueItem): number {
  if (item.state === "done" || item.state === "skipped") return 100;
  if (item.state === "failed") return 100;
  if (item.percent >= 0) return item.percent;
  return item.state === "waiting" ? 0 : 8;
}
</script>

<template>
  <Transition name="modal">
    <div v-if="s.queueOpen.value" class="mask" @click.self="s.queueOpen.value = false">
      <div class="box">
        <header class="head">
          <div>
            <p class="eyebrow">Download Queue</p>
            <h3>下载队列</h3>
            <p class="sub">
              共 <b class="mono">{{ items.length }}</b> 项
              <template v-if="s.queueActiveCount.value">
                · <b class="mono accent">{{ s.queueActiveCount.value }}</b> 进行中
              </template>
              <template v-if="s.queueDoneCount.value">
                · <b class="mono">{{ s.queueDoneCount.value }}</b> 已完成
              </template>
            </p>
          </div>
          <button class="x" @click="s.queueOpen.value = false"><Icon name="close" :size="15" /></button>
        </header>

        <div v-if="items.length" class="overall">
          <div class="ov-bar">
            <div class="ov-fill" :style="{ width: `${s.queuePercent.value}%` }" />
          </div>
          <span class="ov-num mono">{{ s.queuePercent.value }}%</span>
        </div>

        <div class="body">
          <div v-if="items.length === 0" class="empty">
            <span class="empty-ico"><Icon name="download" :size="26" /></span>
            <p class="empty-title">队列是空的</p>
            <p class="empty-desc">
              在创意工坊里点「下载」，条目就会排进这里。队列会依次唤起 Steam 订阅，
              等文件落地后自动导入 mod 库，你可以放着不管。
            </p>
          </div>

          <div v-else class="list">
            <div v-for="item in items" :key="item.id" class="item" :class="STATE_TONE[item.state]">
              <div class="it-top">
                <span class="it-name ellipsis">{{ item.title || `ID ${item.id}` }}</span>
                <span class="it-state" :class="STATE_TONE[item.state]">{{ STATE_LABEL[item.state] }}</span>
                <button
                  v-if="item.state === 'done' || item.state === 'failed' || item.state === 'skipped'"
                  class="x-sm"
                  title="从队列移除"
                  @click="s.removeQueueItem(item.id)"
                >
                  <Icon name="close" :size="11" />
                </button>
              </div>

              <div class="it-bar">
                <div
                  class="it-fill"
                  :class="STATE_TONE[item.state]"
                  :style="{ width: `${percentOf(item)}%` }"
                />
              </div>

              <div class="it-meta">
                <span class="mono">{{ item.message || "等待中…" }}</span>
                <span v-if="item.bytes > 0" class="mono dim">
                  {{ formatBytes(item.bytes) }}
                  <template v-if="item.expectBytes > 0"> / {{ formatBytes(item.expectBytes) }}</template>
                </span>
              </div>
            </div>
          </div>
        </div>

        <footer class="foot">
          <span class="tip">
            <Icon name="info" :size="12" />
            该游戏的工坊条目必须由 Steam 客户端下载，请保持 Steam 已登录。
          </span>
          <div class="spacer" />
          <button v-if="hasFinished" class="btn ghost sm" @click="s.clearFinishedQueue()">
            清除已结束
          </button>
          <button
            v-if="s.queue.value.running"
            class="btn ghost sm"
            @click="s.stopQueue()"
          >
            暂停
          </button>
          <button class="btn primary sm" @click="s.queueOpen.value = false">关闭</button>
        </footer>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(4, 6, 9, 0.62);
  backdrop-filter: blur(6px);
}

.box {
  width: min(620px, 100%);
  max-height: min(76vh, 720px);
  display: flex;
  flex-direction: column;
  border-radius: var(--r-xl);
  background: var(--bg-surface);
  border: 1px solid var(--line-2);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
  overflow: hidden;
}

.head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--line);
}

.head h3 {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-1);
  margin-top: 2px;
}

.head .sub {
  font-size: 11.5px;
  color: var(--text-4);
  margin-top: 3px;
}

.head .sub b {
  color: var(--text-2);
  font-weight: 600;
}

.head .sub b.accent {
  color: var(--accent-bright);
}

.eyebrow {
  font-size: 10px;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--accent);
  font-weight: 600;
}

.x {
  margin-left: auto;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  color: var(--text-3);
  flex: none;
}

.x:hover {
  background: rgba(255, 255, 255, 0.07);
  color: var(--text-1);
}

/* 总进度 */
.overall {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 20px;
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.015);
}

.ov-bar {
  flex: 1;
  height: 5px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.ov-fill {
  height: 100%;
  border-radius: var(--r-full);
  background: linear-gradient(90deg, var(--accent-deep), var(--accent-bright));
  transition: width 400ms var(--ease);
}

.ov-num {
  font-size: 11.5px;
  color: var(--text-3);
  flex: none;
  min-width: 34px;
  text-align: right;
}

/* 列表 */
.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 20px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.item {
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.item.run {
  border-color: var(--accent-line);
  background: linear-gradient(150deg, var(--accent-soft), rgba(69, 214, 160, 0.02));
}

.item.ok {
  border-color: rgba(69, 214, 160, 0.24);
}

.item.err {
  border-color: rgba(240, 96, 96, 0.28);
}

.it-top {
  display: flex;
  align-items: center;
  gap: 8px;
}

.it-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-1);
}

.it-state {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: var(--r-full);
  flex: none;
  background: rgba(255, 255, 255, 0.07);
  color: var(--text-3);
}

.it-state.run {
  background: var(--accent-soft-2);
  color: var(--accent-bright);
}

.it-state.ok {
  background: rgba(69, 214, 160, 0.16);
  color: var(--accent);
}

.it-state.err {
  background: rgba(240, 96, 96, 0.16);
  color: #f08a8a;
}

.x-sm {
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: var(--text-4);
  flex: none;
}

.x-sm:hover {
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-1);
}

.it-bar {
  height: 4px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
}

.it-fill {
  height: 100%;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.22);
  transition: width 380ms var(--ease);
}

.it-fill.run {
  background: linear-gradient(90deg, var(--accent-deep), var(--accent-bright));
}

.it-fill.ok {
  background: var(--accent);
}

.it-fill.err {
  background: #f06060;
}

.it-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 10.5px;
  color: var(--text-4);
}

.it-meta .dim {
  margin-left: auto;
  flex: none;
}

/* 空态 */
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 34px 20px;
  text-align: center;
}

.empty-ico {
  width: 48px;
  height: 48px;
  display: grid;
  place-items: center;
  border-radius: var(--r-lg);
  background: var(--bg-surface-2);
  color: var(--text-4);
  margin-bottom: 3px;
}

.empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
}

.empty-desc {
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--text-4);
  max-width: 380px;
}

/* 底部 */
.foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.015);
}

.tip {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-4);
}

.spacer {
  flex: 1;
}
</style>
