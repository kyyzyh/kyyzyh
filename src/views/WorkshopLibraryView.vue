<script setup lang="ts">
/*
 * 我的工坊库：订阅 / 已下载 / 已导入 三方对照。
 *
 * 玩家最常遇到的困惑是「我明明订阅了，为什么游戏里没有」。
 * 订阅、下载、导入是三个独立环节，任一步没完成都不会生效，
 * 所以这里把三者并排列出，一眼能看出卡在哪一步。
 */
import { computed, onMounted, ref } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes } from "../format";

const s = useStore();

/** 筛选：全部 / 仅订阅 / 待导入 */
const filter = ref<"all" | "pending" | "unimported" | "imported">("all");
const keyword = ref("");

const lib = computed(() => s.workshopLibrary.value);

const shown = computed(() => {
  const items = lib.value?.items ?? [];
  const kw = keyword.value.trim().toLowerCase();
  return items.filter((it) => {
    if (filter.value === "pending" && !(it.subscribed && !it.downloaded)) return false;
    if (filter.value === "unimported" && !(it.downloaded && !it.imported)) return false;
    if (filter.value === "imported" && !it.imported) return false;
    if (!kw) return true;
    return it.id.includes(kw) || (it.displayName ?? "").toLowerCase().includes(kw);
  });
});

const counts = computed(
  () =>
    lib.value?.counts ?? { subscribed: 0, downloaded: 0, imported: 0, pending: 0, unimported: 0 }
);

/** 把「已下载未导入」的条目一次性导入 */
async function importAllUnimported(): Promise<void> {
  const ids = (lib.value?.items ?? []).filter((i) => i.downloaded && !i.imported).map((i) => i.id);
  if (ids.length === 0) {
    s.notify("没有待导入的条目。", "warn");
    return;
  }
  await s.importAllDownloaded();
  await s.loadWorkshopLibrary();
}

onMounted(async () => {
  if (!lib.value) await s.loadWorkshopLibrary();
});
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="My Workshop"
      title="我的工坊库"
      :sub="`订阅 ${counts.subscribed} · 已下载 ${counts.downloaded} · 已导入 ${counts.imported}`"
    >
      <template #actions>
        <button class="btn ghost" :disabled="s.workshopLibraryLoading.value" @click="s.loadWorkshopLibrary()">
          <Icon name="refresh" :size="15" />{{ s.workshopLibraryLoading.value ? "读取中…" : "刷新" }}
        </button>
        <button
          v-if="counts.unimported"
          class="btn primary"
          :disabled="s.busy.value"
          @click="importAllUnimported()"
        >
          <Icon name="download" :size="15" />导入 {{ counts.unimported }} 个已下载
        </button>
      </template>
    </PageHead>

    <!-- Steam 未就绪 -->
    <section v-if="lib && !lib.installed" class="empty glass">
      <span class="empty-ico"><Icon name="alert" :size="28" /></span>
      <h3>没有检测到 Steam</h3>
      <p>工坊库需要读取 Steam 的订阅与下载记录。请确认 Steam 已安装在本机。</p>
    </section>

    <template v-else>
      <!-- 三步流程说明 -->
      <section class="flow glass">
        <div class="step">
          <span class="n mono">1</span>
          <div>
            <b>订阅</b>
            <p>在 Steam 工坊点「订阅」，条目进入你的订阅列表</p>
          </div>
          <span class="v mono">{{ counts.subscribed }}</span>
        </div>
        <span class="arrow"><Icon name="chevronRight" :size="14" /></span>
        <div class="step">
          <span class="n mono">2</span>
          <div>
            <b>下载</b>
            <p>Steam 自动把内容下载到工坊缓存目录</p>
          </div>
          <span class="v mono">{{ counts.downloaded }}</span>
        </div>
        <span class="arrow"><Icon name="chevronRight" :size="14" /></span>
        <div class="step">
          <span class="n mono">3</span>
          <div>
            <b>导入</b>
            <p>导入到 Mod 库后才能启用与管理</p>
          </div>
          <span class="v mono">{{ counts.imported }}</span>
        </div>
      </section>

      <p v-if="lib && !lib.userDataFound" class="note">
        <Icon name="info" :size="12" />
        没有找到 Steam 的订阅记录文件（userdata）。这通常意味着该账号从未订阅过任何工坊条目，
        或者 Steam 未登录过。已下载与已导入的部分仍然准确。
      </p>

      <!-- 筛选 -->
      <div class="toolbar">
        <div class="segmented">
          <button :class="{ on: filter === 'all' }" @click="filter = 'all'">全部</button>
          <button :class="{ on: filter === 'pending' }" @click="filter = 'pending'">
            已订阅未下载 <span v-if="counts.pending" class="n mono">{{ counts.pending }}</span>
          </button>
          <button :class="{ on: filter === 'unimported' }" @click="filter = 'unimported'">
            已下载未导入 <span v-if="counts.unimported" class="n mono">{{ counts.unimported }}</span>
          </button>
          <button :class="{ on: filter === 'imported' }" @click="filter = 'imported'">已导入</button>
        </div>
        <div class="field search">
          <Icon name="search" :size="14" />
          <input v-model="keyword" placeholder="搜索名称或工坊 ID" spellcheck="false" />
        </div>
      </div>

      <!-- 列表 -->
      <section v-if="shown.length === 0" class="empty glass">
        <span class="empty-ico"><Icon name="compass" :size="28" /></span>
        <h3>这里还是空的</h3>
        <p>在「创意工坊」里浏览并订阅 mod 后，条目会出现在这里，方便你追踪每一步进度。</p>
        <button class="btn primary" @click="s.navigate('workshop')">
          <Icon name="compass" :size="15" />去创意工坊
        </button>
      </section>

      <section v-else class="list">
        <div v-for="it in shown" :key="it.id" class="row">
          <div class="flags">
            <span class="flag" :class="{ on: it.subscribed }" title="已订阅">订阅</span>
            <span class="flag" :class="{ on: it.downloaded }" title="已下载">下载</span>
            <span class="flag" :class="{ on: it.imported }" title="已导入">导入</span>
          </div>

          <div class="main">
            <p class="name ellipsis">{{ it.displayName || `工坊条目 ${it.id}` }}</p>
            <p class="meta mono">
              ID {{ it.id }}
              <template v-if="it.sizeBytes"> · {{ formatBytes(it.sizeBytes) }}</template>
              <template v-if="it.folderName"> · {{ it.folderName }}</template>
            </p>
          </div>

          <div class="acts">
            <button
              v-if="it.downloaded && !it.imported"
              class="btn xs primary"
              :disabled="s.busy.value"
              @click="s.importAllDownloaded()"
            >
              导入
            </button>
            <button
              v-if="it.imported && it.folderName"
              class="btn xs ghost"
              @click="s.openDetailById(it.folderName)"
            >
              查看
            </button>
            <button class="btn xs ghost" @click="s.openWorkshopPage(it.id)">
              <Icon name="external" :size="11" />工坊
            </button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 13px;
  animation: fadeUp 300ms var(--ease) both;
  max-width: 1080px;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 46px 24px;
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
  max-width: 420px;
}

/* ---- 三步流程 ---- */
.flow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 13px 15px;
}

.step {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.n {
  width: 22px;
  height: 22px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  font-size: 10.5px;
  color: var(--text-3);
}

.step b {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-1);
  display: block;
}

.step p {
  margin-top: 1px;
  font-size: 10px;
  color: var(--text-4);
  line-height: 1.45;
}

.step .v {
  flex: none;
  font-size: 14px;
  font-weight: 650;
  color: var(--accent-bright);
  margin-left: auto;
}

.arrow {
  flex: none;
  color: var(--text-4);
  opacity: 0.5;
}

@media (max-width: 820px) {
  .flow {
    flex-direction: column;
    align-items: stretch;
  }

  .arrow {
    display: none;
  }
}

.note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-4);
  line-height: 1.65;
  padding: 0 2px;
}

/* ---- 工具栏 ---- */
.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.toolbar .segmented button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.toolbar .n {
  font-size: 9.5px;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(255, 197, 92, 0.16);
  color: var(--warn);
  width: auto;
  height: auto;
  border: none;
}

.toolbar .field {
  flex: 1;
  min-width: 180px;
  max-width: 300px;
}

/* ---- 列表 ---- */
.list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 13px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
}

.flags {
  display: flex;
  gap: 4px;
  flex: none;
}

.flag {
  font-size: 9px;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-4);
  opacity: 0.45;
}

.flag.on {
  background: rgba(69, 214, 160, 0.13);
  color: var(--accent-bright);
  opacity: 1;
}

.main {
  flex: 1;
  min-width: 0;
}

.name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-1);
}

.meta {
  margin-top: 2px;
  font-size: 10px;
  color: var(--text-4);
}

.acts {
  display: flex;
  gap: 6px;
  flex: none;
}
</style>
