<script setup lang="ts">
import { computed } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";
import { formatBytes } from "../format";

const s = useStore();

const conflicts = computed(() => s.importCandidates.value.filter((c) => c.conflict !== "none").length);
</script>

<template>
  <Transition name="modal">
    <div v-if="s.importOpen.value" class="mask" @click.self="s.closeImport()">
      <div class="box">
        <header class="head">
          <div>
            <p class="eyebrow">Import</p>
            <h3>导入 Mod</h3>
            <p class="sub">
              识别到 <b class="mono">{{ s.importable.value.length }}</b> 个可导入的 mod，
              共 {{ formatBytes(s.importTotalBytes.value) }}
              <template v-if="conflicts">· <span class="warn">{{ conflicts }} 个存在冲突</span></template>
            </p>
          </div>
          <button class="x" @click="s.closeImport()"><Icon name="close" :size="15" /></button>
        </header>

        <div class="body">
          <div v-if="s.importProgress.value" class="prog">
            <div class="prog-top">
              <span class="ellipsis">{{ s.importProgress.value.current }}</span>
              <span class="mono">{{ s.importPercent.value }}%</span>
            </div>
            <div class="progress"><i :style="{ width: `${s.importPercent.value}%` }" /></div>
            <p class="prog-sub mono">
              {{ s.importProgress.value.done }} / {{ s.importProgress.value.total }} 项
              · {{ formatBytes(s.importProgress.value.copiedBytes) }} / {{ formatBytes(s.importProgress.value.totalBytes) }}
            </p>
          </div>

          <div v-else class="list">
            <div v-for="(c, i) in s.importCandidates.value" :key="i" class="item" :class="c.conflict">
              <span class="ico" :class="{ bad: !c.folderName }">
                <Icon :name="c.folderName ? (c.conflict !== 'none' ? 'alert' : 'box') : 'close'" :size="14" />
              </span>
              <div class="it-main">
                <p class="it-name ellipsis">{{ c.displayName || c.folderName || "未识别" }}</p>
                <p class="it-sub mono ellipsis" :title="c.path">{{ c.folderName || c.message }}</p>
              </div>
              <span class="it-size mono">{{ formatBytes(c.sizeBytes) }}</span>
              <span v-if="c.conflict !== 'none'" class="badge warn">
                {{ c.conflict === "game" ? "游戏内已存在" : "库中已存在" }}
              </span>
            </div>

            <div v-if="s.importCandidates.value.length === 0" class="empty">
              <span class="empty-ico"><Icon name="box" :size="26" /></span>
              <p class="empty-title">没有可导入的 mod</p>
              <p class="empty-desc">所选文件夹里没有找到有效的 mod（需包含 ModExportData.cache 或 ModProjectPreview.png）。</p>
            </div>
          </div>
        </div>

        <footer class="foot">
          <span class="tip">导入会复制文件到 mod 库，原文件保持不变。</span>
          <div class="spacer" />
          <button class="btn ghost" @click="s.closeImport()">取消</button>
          <button
            class="btn primary"
            :disabled="s.busy.value || s.importable.value.length === 0 || Boolean(s.importProgress.value)"
            @click="s.confirmImport()"
          >
            <Icon name="upload" :size="14" />导入 {{ s.importable.value.length }} 个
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
  width: min(660px, 100%);
  max-height: min(76vh, 720px);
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

.warn {
  color: var(--warn);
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
  padding: 8px 11px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.024);
  border: 1px solid var(--line);
}

.item.library,
.item.game {
  border-color: rgba(245, 183, 66, 0.24);
  background: rgba(245, 183, 66, 0.06);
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

.ico.bad {
  background: var(--danger-bg);
  color: var(--danger);
}

.item.library .ico,
.item.game .ico {
  background: var(--warn-bg);
  color: var(--warn);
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

/* 进度 */
.prog {
  padding: 14px 16px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
}

.prog-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
  color: var(--text-2);
  margin-bottom: 9px;
}

.prog-top .mono {
  color: var(--accent-bright);
  font-weight: 600;
  flex: none;
}

.prog-sub {
  margin-top: 8px;
  font-size: 10.5px;
  color: var(--text-4);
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
