<script setup lang="ts">
/*
 * 配置档案导出弹窗。
 *
 * 输出纯文本而非 JSON：接收方是人，可直接贴到群里或存成 txt。
 * 提供复制与另存为两个动作，避免用户还要手动全选。
 */
import { computed } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";

const s = useStore();

const text = computed(() => s.exportText.value);
const lineCount = computed(() => (text.value ? text.value.split("\n").length : 0));

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(text.value);
    s.notify("已复制到剪贴板", "ok");
  } catch {
    s.notify("复制失败，请手动全选复制", "warn");
  }
}

/** 另存为 .md 文件：用 a[download] 走浏览器下载，不需要额外 IPC */
function save(): void {
  const blob = new Blob([text.value], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `鬼谷配置-${s.exportName.value || "当前启用"}.md`;
  a.click();
  URL.revokeObjectURL(url);
  s.notify("已保存导出文件", "ok");
}
</script>

<template>
  <Transition name="fade">
    <div v-if="s.exportOpen.value" class="mask" @click.self="s.closeExport()">
      <div class="dialog glass">
        <header class="d-head">
          <span class="d-ico"><Icon name="upload" :size="16" /></span>
          <div class="d-text">
            <h3>导出配置档案</h3>
            <p>{{ s.exportName.value || "当前启用" }} · {{ lineCount }} 行</p>
          </div>
          <button class="x" @click="s.closeExport()"><Icon name="close" :size="14" /></button>
        </header>

        <pre class="d-body mono">{{ text }}</pre>

        <footer class="d-foot">
          <button class="btn ghost" @click="s.closeExport()">关闭</button>
          <button class="btn ghost" @click="copy">
            <Icon name="layers" :size="13" />复制
          </button>
          <button class="btn primary" @click="save">
            <Icon name="download" :size="13" />另存为文件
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
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 32px;
  background: rgba(0, 0, 0, 0.58);
  backdrop-filter: blur(4px);
}

.dialog {
  width: min(680px, 100%);
  max-height: 78vh;
  display: flex;
  flex-direction: column;
  border-radius: var(--r-xl);
  overflow: hidden;
}

.d-head {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
}

.d-ico {
  width: 32px;
  height: 32px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: var(--bg-surface-2);
  color: var(--accent-bright);
}

.d-text {
  flex: 1;
  min-width: 0;
}

.d-text h3 {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-1);
}

.d-text p {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-4);
}

.x {
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  color: var(--text-4);
}

.x:hover {
  background: var(--bg-surface-2);
  color: var(--text-1);
}

.d-body {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 14px 16px;
  overflow: auto;
  font-size: 11px;
  line-height: 1.75;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-all;
  background: rgba(0, 0, 0, 0.24);
}

.d-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
}
</style>
