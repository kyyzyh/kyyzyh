<script setup lang="ts">
import { useStore } from "../store";
import Icon from "./Icon.vue";
import { formatBytes, formatTime } from "../format";

const s = useStore();
</script>

<template>
  <Transition name="modal">
    <div v-if="s.downloadedOpen.value" class="mask" @click.self="s.downloadedOpen.value = false">
      <div class="box">
        <header class="head">
          <div>
            <p class="eyebrow">Downloaded</p>
            <h3>Steam 工坊缓存</h3>
            <p class="sub">
              检测到 <b class="mono">{{ s.downloaded.value.length }}</b> 个已下载条目
              <template v-if="s.steamEnv.value?.workshopDirs.length">
                · {{ s.steamEnv.value.workshopDirs.length }} 个缓存目录
              </template>
            </p>
          </div>
          <button class="x" @click="s.downloadedOpen.value = false"><Icon name="close" :size="15" /></button>
        </header>

        <div class="body">
          <div v-if="s.downloaded.value.length === 0" class="empty">
            <span class="empty-ico"><Icon name="download" :size="26" /></span>
            <p class="empty-title">还没有下载任何工坊条目</p>
            <p class="empty-desc">
              在创意工坊里点「去 Steam 订阅」，订阅后 Steam 会自动下载。
              下载完成后再回到这里，就能一键导入 mod 库。
            </p>
          </div>

          <div v-else class="list">
            <div v-for="d in s.downloaded.value" :key="d.id" class="item">
              <span class="ico"><Icon name="box" :size="14" /></span>
              <div class="it-main">
                <p class="it-name mono">ID {{ d.id }}</p>
                <p class="it-sub mono">{{ d.fileCount }} 个文件 · {{ formatTime(new Date(d.mtimeMs).toISOString()) }}</p>
              </div>
              <span class="it-size mono">{{ formatBytes(d.sizeBytes) }}</span>
              <button
                class="btn xs"
                :class="s.isImported(d.id) ? 'ghost' : 'primary'"
                :disabled="s.busy.value || s.isImported(d.id)"
                @click="s.importSingle(d.id)"
              >
                <Icon :name="s.isImported(d.id) ? 'check' : 'upload'" :size="12" />
                {{ s.isImported(d.id) ? "已导入" : "导入" }}
              </button>
            </div>
          </div>
        </div>

        <footer class="foot">
          <span class="tip">导入会复制文件到 mod 库，Steam 缓存保持不动。</span>
          <div class="spacer" />
          <button class="btn ghost" @click="s.downloadedOpen.value = false">关闭</button>
          <button
            class="btn primary"
            :disabled="s.busy.value || s.downloaded.value.length === 0"
            @click="s.importAllDownloaded()"
          >
            <Icon name="upload" :size="14" />全部导入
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
  width: min(640px, 100%);
  max-height: min(76vh, 700px);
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
  justify-content: space-between;
  gap: 12px;
  padding: 20px 20px 14px;
  border-bottom: 1px solid var(--line);
  flex: none;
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
  margin-top: 3px;
}

.sub {
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-3);
}

.sub b {
  color: var(--accent-bright);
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
  padding: 14px 20px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.024);
  border: 1px solid var(--line);
}

.ico {
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: var(--r-xs);
  background: var(--accent-soft);
  color: var(--accent);
  flex: none;
}

.it-main {
  flex: 1;
  min-width: 0;
}

.it-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-1);
}

.it-sub {
  font-size: 10px;
  color: var(--text-4);
  margin-top: 1px;
}

.it-size {
  font-size: 11px;
  color: var(--text-3);
  flex: none;
}

.foot {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 14px 20px 18px;
  border-top: 1px solid var(--line);
  flex: none;
}

.tip {
  font-size: 11.5px;
  color: var(--text-4);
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
