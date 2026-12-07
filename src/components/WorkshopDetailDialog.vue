<script setup lang="ts">
import { useStore } from "../store";
import Icon from "./Icon.vue";
import { formatBytes, formatCount, formatUnix } from "../format";

const s = useStore();
</script>

<template>
  <Transition name="modal">
    <div v-if="s.wsDetail.value" class="mask" @click.self="s.closeWorkshopDetail()">
      <div class="box">
        <header class="head">
          <div class="h-text">
            <p class="eyebrow">Workshop Item</p>
            <h3 class="clamp-2">{{ s.wsDetail.value.item.title }}</h3>
          </div>
          <button class="x" @click="s.closeWorkshopDetail()"><Icon name="close" :size="15" /></button>
        </header>

        <div class="body">
          <div class="thumb">
            <img
              v-if="s.wsDetail.value.item.thumb"
              :src="s.wsDetail.value.item.thumb"
              :alt="s.wsDetail.value.item.title"
              referrerpolicy="no-referrer"
            />
            <div v-else class="thumb-fb"><Icon name="image" :size="24" /></div>
          </div>

          <div class="stats">
            <div class="st"><span class="st-l">订阅</span><b class="mono">{{ formatCount(s.wsDetail.value.item.subscriptions) }}</b></div>
            <div class="st"><span class="st-l">收藏</span><b class="mono">{{ formatCount(s.wsDetail.value.item.favorited) }}</b></div>
            <div class="st"><span class="st-l">浏览</span><b class="mono">{{ formatCount(s.wsDetail.value.item.views) }}</b></div>
            <div class="st"><span class="st-l">体积</span><b class="mono">{{ formatBytes(s.wsDetail.value.item.sizeBytes) }}</b></div>
            <div class="st"><span class="st-l">更新</span><b class="mono">{{ formatUnix(s.wsDetail.value.item.updatedAt) }}</b></div>
          </div>

          <div v-if="s.wsDetail.value.item.tags.length" class="tags">
            <span v-for="t in s.wsDetail.value.item.tags" :key="t" class="chip">{{ t }}</span>
          </div>

          <div class="desc">
            <p v-if="s.wsDetailLoading.value" class="dim">正在加载完整说明…</p>
            <p v-else class="selectable">{{ s.wsDetail.value.desc || "该条目没有提供文字说明。" }}</p>
          </div>

          <div
            v-if="s.isImported(s.wsDetail.value.item.id) || s.isDownloaded(s.wsDetail.value.item.id)"
            class="states"
          >
            <div v-if="s.isImported(s.wsDetail.value.item.id)" class="state ok">
              <Icon name="check" :size="14" />已在你的 mod 列表中
            </div>
            <div v-if="s.isDownloaded(s.wsDetail.value.item.id)" class="state dl">
              <Icon name="download" :size="14" />已下载到本地工坊缓存
            </div>
          </div>
        </div>

        <footer class="foot">
          <button class="btn ghost sm" @click="s.openWorkshopPage(s.wsDetail.value!.item.id)">
            <Icon name="external" :size="13" />Steam 页面
          </button>
          <div class="spacer" />
          <button
            v-if="s.isImported(s.wsDetail.value.item.id)"
            class="btn sm"
            @click="s.gotoManagedMod(s.wsDetail.value!.item.id); s.closeWorkshopDetail()"
          >
            <Icon name="box" :size="13" />去管理
          </button>
          <button
            v-else-if="s.isDownloaded(s.wsDetail.value.item.id)"
            class="btn primary sm"
            :disabled="s.busy.value"
            @click="s.importSingle(s.wsDetail.value!.item.id); s.closeWorkshopDetail()"
          >
            <Icon name="upload" :size="13" />导入到库
          </button>
          <button
            v-else
            class="btn primary sm"
            @click="s.downloadItem(s.wsDetail.value!.item); s.closeWorkshopDetail()"
          >
            <Icon name="download" :size="13" />加入下载队列
          </button>
        </footer>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 7600;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(4, 6, 10, 0.62);
  backdrop-filter: blur(6px);
}

.box {
  width: min(680px, 100%);
  max-height: min(82vh, 800px);
  display: flex;
  flex-direction: column;
  border-radius: var(--r-xl);
  background: linear-gradient(165deg, rgba(30, 36, 44, 0.99), rgba(16, 20, 26, 0.99));
  border: 1px solid var(--line-2);
  box-shadow: var(--sh-3);
  animation: pop 220ms var(--ease) both;
}

@keyframes pop {
  from {
    opacity: 0;
    transform: scale(0.96) translateY(8px);
  }
}

.head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 20px 20px 14px;
  border-bottom: 1px solid var(--line);
  flex: none;
}

.h-text {
  flex: 1;
  min-width: 0;
}

.eyebrow {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent);
}

h3 {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-1);
  margin-top: 4px;
  line-height: 1.4;
}

.x {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--r-xs);
  color: var(--text-3);
  flex: none;
}

.x:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.thumb {
  aspect-ratio: 16 / 9;
  border-radius: var(--r-lg);
  overflow: hidden;
  background: linear-gradient(150deg, #1a1f27, #11141a);
  border: 1px solid var(--line);
}

.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.thumb-fb {
  height: 100%;
  display: grid;
  place-items: center;
  color: var(--text-4);
}

.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.st {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 8px 12px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.22);
  border: 1px solid var(--line);
  min-width: 74px;
}

.st-l {
  font-size: 10px;
  color: var(--text-4);
}

.st b {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.chip {
  height: 22px;
  padding: 0 9px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-full);
  font-size: 11px;
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  color: var(--text-2);
}

.desc {
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--text-2);
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--line);
  white-space: pre-wrap;
  max-height: 220px;
  overflow-y: auto;
}

.dim {
  color: var(--text-4);
}

.states {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.state {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 13px;
  border-radius: var(--r-md);
  font-size: 12px;
}

.state.ok {
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent-bright);
}

.state.dl {
  background: rgba(126, 200, 255, 0.1);
  border: 1px solid rgba(126, 200, 255, 0.26);
  color: var(--info);
}

.foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 20px 18px;
  border-top: 1px solid var(--line);
  flex: none;
}

.spacer {
  flex: 1;
}

.modal-enter-active,
.modal-leave-active {
  transition: opacity 190ms var(--ease);
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}
</style>
