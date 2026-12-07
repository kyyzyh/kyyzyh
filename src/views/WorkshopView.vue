<script setup lang="ts">
import { computed } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes, formatCount, formatUnix } from "../format";

const s = useStore();

const pageList = computed(() => {
  const total = s.wsTotalPages.value;
  const cur = s.wsPage.value;
  if (total <= 1) return [1];
  const out: number[] = [];
  const start = Math.max(1, Math.min(cur - 2, total - 4));
  for (let i = start; i <= Math.min(total, start + 4); i++) out.push(i);
  return out;
});

/** 把当前页未下载/未导入的条目一次性加入队列 */
function downloadPage(): void {
  const pending = s.wsItems.value.filter(
    (it) => !s.isDownloaded(it.id) && !s.isImported(it.id)
  );
  if (pending.length === 0) {
    s.notify("本页条目都已下载或已纳入 mod 库。", "warn");
    return;
  }
  void s.enqueueDownloads(
    pending.map((it) => ({ id: it.id, title: it.title, expectBytes: it.sizeBytes }))
  );
}
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Steam Workshop"
      title="创意工坊"
      sub="浏览鬼谷八荒的 Steam 创意工坊。订阅后由 Steam 下载，再一键导入 mod 库统一管理。"
    >
      <template #actions>
        <button class="btn ghost" @click="s.queueOpen.value = true">
          <Icon name="download" :size="15" />下载队列
          <span v-if="s.queueActiveCount.value" class="q-badge mono">{{ s.queueActiveCount.value }}</span>
        </button>
        <button class="btn ghost" :disabled="s.busy.value" @click="s.openDownloadedPanel()">
          <Icon name="box" :size="15" />已下载
        </button>
        <button class="btn primary" :disabled="s.wsLoading.value" @click="s.loadWorkshop(s.wsPage.value)">
          <Icon name="refresh" :size="15" />刷新
        </button>
      </template>
    </PageHead>

    <!-- Steam 环境提示 -->
    <div v-if="s.steamEnv.value && !s.steamEnv.value.installed" class="notice">
      <Icon name="alert" :size="15" />
      <span>未检测到 Steam 客户端，订阅与下载功能不可用（浏览仍可使用）。</span>
    </div>

    <!-- 搜索栏 -->
    <div class="searchbar">
      <div class="field lg">
        <Icon name="search" :size="16" />
        <input
          v-model="s.wsKeyword.value"
          placeholder="搜索创意工坊条目…"
          spellcheck="false"
          @keyup.enter="s.searchWorkshop()"
        />
        <button v-if="s.wsKeyword.value" class="clear" @click="s.resetWorkshopSearch()"><Icon name="close" :size="12" /></button>
      </div>
      <button class="btn primary" @click="s.searchWorkshop()">搜索</button>

      <div class="segmented sorts">
        <button
          v-for="o in s.WS_SORTS"
          :key="o.value"
          :class="{ on: s.wsSort.value === o.value }"
          @click="s.changeWorkshopSort(o.value)"
        >
          {{ o.label }}
        </button>
      </div>

      <span v-if="s.wsTotalCount.value" class="total mono">共 {{ formatCount(s.wsTotalCount.value) }} 条</span>
      <button
        v-if="s.wsItems.value.length"
        class="btn ghost sm"
        @click="downloadPage"
      >
        <Icon name="download" :size="13" />下载本页
      </button>
    </div>

    <!-- 列表 -->
    <div v-if="s.wsLoading.value" class="grid">
      <div v-for="i in 9" :key="i" class="skeleton sk-ws" />
    </div>

    <div v-else-if="s.wsError.value" class="empty">
      <span class="empty-ico"><Icon name="alert" :size="28" /></span>
      <p class="empty-title">加载失败</p>
      <p class="empty-desc">{{ s.wsError.value }}</p>
      <button class="btn primary sm" @click="s.loadWorkshop(1)">重试</button>
    </div>

    <div v-else-if="s.wsItems.value.length === 0" class="empty">
      <span class="empty-ico"><Icon name="compass" :size="28" /></span>
      <p class="empty-title">没有找到条目</p>
      <p class="empty-desc">试试更换关键词或排序方式。</p>
    </div>

    <div v-else class="grid">
      <article v-for="item in s.wsItems.value" :key="item.id" class="ws-card" @click="s.openWorkshopDetail(item)">
        <div class="thumb">
          <img v-if="item.thumb" :src="item.thumb" :alt="item.title" loading="lazy" referrerpolicy="no-referrer" />
          <div v-else class="thumb-fb"><Icon name="image" :size="20" /></div>
          <div class="flags">
            <span v-if="s.isDownloaded(item.id)" class="flag dl" title="已下载到 Steam 工坊缓存">
              <Icon name="download" :size="10" />已下载
            </span>
            <span v-if="s.isImported(item.id)" class="flag ok" title="已纳入本地 mod 库">
              <Icon name="check" :size="10" />已纳入
            </span>
          </div>
        </div>
        <div class="ws-body">
          <p class="ws-title clamp-2">{{ item.title }}</p>
          <p class="ws-sum clamp-2">{{ item.summary || "暂无简介" }}</p>
          <div class="ws-stats">
            <span class="st"><Icon name="star" :size="11" />{{ formatCount(item.subscriptions) }}</span>
            <span class="st"><Icon name="eye" :size="11" />{{ formatCount(item.views) }}</span>
            <span class="st"><Icon name="layers" :size="11" />{{ formatBytes(item.sizeBytes) }}</span>
          </div>
        </div>
      </article>
    </div>

    <!-- 分页 -->
    <div v-if="s.wsTotalPages.value > 1" class="pager">
      <button class="pg" :disabled="s.wsPage.value <= 1" @click="s.gotoWorkshopPage(s.wsPage.value - 1)">
        <Icon name="chevronLeft" :size="14" />
      </button>
      <button
        v-for="p in pageList"
        :key="p"
        class="pg"
        :class="{ on: p === s.wsPage.value }"
        @click="s.gotoWorkshopPage(p)"
      >
        {{ p }}
      </button>
      <button class="pg" :disabled="s.wsPage.value >= s.wsTotalPages.value" @click="s.gotoWorkshopPage(s.wsPage.value + 1)">
        <Icon name="chevronRight" :size="14" />
      </button>
      <span class="pg-info mono">{{ s.wsPage.value }} / {{ s.wsTotalPages.value }}</span>
    </div>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 15px;
  animation: fadeUp 300ms var(--ease) both;
}

.q-badge {
  display: inline-grid;
  place-items: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  margin-left: 5px;
  border-radius: var(--r-full);
  background: var(--accent-soft-2);
  color: var(--accent-bright);
  font-size: 9.5px;
  font-weight: 700;
}

.notice {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 14px;
  border-radius: var(--r-md);
  background: var(--warn-bg);
  border: 1px solid rgba(245, 183, 66, 0.26);
  color: var(--warn);
  font-size: 12.5px;
}

/* 搜索栏 */
.searchbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
}

.searchbar .field {
  flex: 1;
  min-width: 220px;
  max-width: 440px;
}

.clear {
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-3);
  flex: none;
}

.sorts {
  margin-left: auto;
}

.total {
  font-size: 11.5px;
  color: var(--text-4);
  flex: none;
}

/* 网格 */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(238px, 1fr));
  gap: 13px;
}

.ws-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
  overflow: hidden;
  cursor: pointer;
  transition: all var(--dur) var(--ease);
}

.ws-card:hover {
  border-color: var(--accent-line);
  transform: translateY(-2px);
  box-shadow: var(--sh-2);
}

.thumb {
  position: relative;
  aspect-ratio: 16 / 9;
  background: linear-gradient(150deg, #1a1f27, #11141a);
  overflow: hidden;
}

.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 320ms var(--ease);
}

.ws-card:hover .thumb img {
  transform: scale(1.05);
}

.thumb-fb {
  height: 100%;
  display: grid;
  place-items: center;
  color: var(--text-4);
}

.flags {
  position: absolute;
  top: 7px;
  left: 7px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.flag {
  height: 19px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border-radius: var(--r-full);
  font-size: 10px;
  font-weight: 600;
  backdrop-filter: blur(8px);
}

.flag.ok {
  background: rgba(54, 245, 186, 0.9);
  color: #04261a;
}

.flag.dl {
  background: rgba(10, 13, 18, 0.76);
  border: 1px solid var(--accent-line);
  color: var(--accent-bright);
}

.ws-body {
  padding: 11px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex: 1;
}

.ws-title {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-1);
  line-height: 1.45;
  min-height: 2.9em;
}

.ws-sum {
  font-size: 11px;
  color: var(--text-4);
  line-height: 1.5;
  min-height: 2.9em;
}

.ws-stats {
  display: flex;
  align-items: center;
  gap: 11px;
  margin-top: auto;
  padding-top: 4px;
}

.st {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--text-4);
}

.sk-ws {
  height: 216px;
  border-radius: var(--r-lg);
}

/* 分页 */
.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 8px 0 4px;
}

.pg {
  min-width: 30px;
  height: 30px;
  padding: 0 8px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  font-size: 12px;
  color: var(--text-3);
  background: var(--bg-surface);
  border: 1px solid var(--line);
  transition: all var(--dur) var(--ease);
}

.pg:hover:not(:disabled) {
  background: var(--bg-surface-2);
  color: var(--text-1);
}

.pg.on {
  background: var(--accent);
  border-color: transparent;
  color: var(--on-accent);
  font-weight: 600;
}

.pg:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.pg-info {
  margin-left: 8px;
  font-size: 11.5px;
  color: var(--text-4);
}
</style>
