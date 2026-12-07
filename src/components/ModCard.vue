<script setup lang="ts">
import Icon from "./Icon.vue";
import type { ModStatus } from "../types/global";
import { formatBytes } from "../format";

defineProps<{
  mod: ModStatus;
  name: string;
  thumb: string;
  selected: boolean;
  highlight: boolean;
  dropTarget?: boolean;
}>();

defineEmits<{
  (e: "toggle-select"): void;
  (e: "toggle"): void;
  (e: "detail"): void;
  (e: "edit"): void;
  (e: "drag-start"): void;
  (e: "drag-over"): void;
  (e: "drop"): void;
  (e: "drag-end"): void;
}>();
</script>

<template>
  <article
    class="card"
    :class="{ off: !mod.enabled, sel: selected, hl: highlight, dropping: dropTarget }"
    :data-base="mod.folderName"
    draggable="true"
    @dblclick="$emit('detail')"
    @dragstart.stop="$emit('drag-start')"
    @dragover.prevent.stop="$emit('drag-over')"
    @drop.stop="$emit('drop')"
    @dragend="$emit('drag-end')"
  >
    <!-- 封面 -->
    <div class="cover" @click="$emit('detail')">
      <img v-if="thumb" :src="thumb" :alt="name" loading="lazy" />
      <div v-else class="cover-fallback">
        <Icon name="image" :size="22" />
        <span>{{ mod.hasPreview ? "加密封面" : "无封面" }}</span>
      </div>

      <span class="state" :class="mod.enabled ? 'on' : 'off'">
        {{ mod.enabled ? "已启用" : "已禁用" }}
      </span>

      <div class="origins">
        <span v-if="mod.origin === 'workshop'" class="origin ws" title="来自 Steam 创意工坊">
          <Icon name="link" :size="10" />工坊
        </span>
        <span class="origin local" title="已在本地 mod 库中">
          <Icon name="folder" :size="10" />本地
        </span>
      </div>

      <button
        class="pick"
        :class="{ on: selected }"
        :title="selected ? '取消选择' : '选择'"
        @click.stop="$emit('toggle-select')"
      >
        <Icon v-if="selected" name="check" :size="11" />
      </button>
    </div>

    <!-- 信息 -->
    <div class="body">
      <p class="name ellipsis" :title="mod.displayName">{{ name }}</p>
      <p class="meta mono">
        {{ formatBytes(mod.sizeBytes) }}
        <span class="dot-sep">·</span>
        {{ mod.fileCount.toLocaleString() }} 文件
      </p>

      <div class="foot">
        <button class="switch" :class="{ on: mod.enabled }" :disabled="false" @click.stop="$emit('toggle')" />
        <div class="foot-actions">
          <button class="ico-btn" title="详情" @click.stop="$emit('detail')"><Icon name="eye" :size="14" /></button>
          <button class="ico-btn" title="编辑" @click.stop="$emit('edit')"><Icon name="edit" :size="14" /></button>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
.card.dropping {
  outline: 2px dashed var(--accent-bright);
  outline-offset: -2px;
}

.card {
  display: flex;
  flex-direction: column;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
  overflow: hidden;
  transition: all var(--dur) var(--ease);
  position: relative;
}

.card:hover {
  border-color: var(--line-2);
  background: var(--bg-surface-2);
  transform: translateY(-2px);
  box-shadow: var(--sh-2);
}

.card.sel {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 1px var(--accent-line);
}

.card.hl {
  animation: hl 1.8s var(--ease);
}

@keyframes hl {
  0%, 40% {
    box-shadow: 0 0 0 2px var(--accent-bright), 0 0 24px rgba(54, 245, 186, 0.4);
  }
}

.card.off .cover {
  filter: grayscale(0.72) brightness(0.66);
}

/* 封面 */
.cover {
  position: relative;
  aspect-ratio: 4 / 3;
  background: linear-gradient(150deg, #1a1f27, #11141a);
  overflow: hidden;
  cursor: pointer;
}

.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 320ms var(--ease);
}

.card:hover .cover img {
  transform: scale(1.05);
}

.cover-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  color: var(--text-4);
  font-size: 10.5px;
}

.state {
  position: absolute;
  left: 7px;
  bottom: 7px;
  height: 19px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-full);
  font-size: 10px;
  font-weight: 600;
  backdrop-filter: blur(8px);
}

.state.on {
  background: rgba(54, 245, 186, 0.9);
  color: #04261a;
}

.state.off {
  background: rgba(10, 13, 18, 0.72);
  color: var(--text-3);
  border: 1px solid var(--line-2);
}

.origins {
  position: absolute;
  right: 7px;
  bottom: 7px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}

.origin {
  height: 19px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border-radius: var(--r-full);
  font-size: 10px;
  font-weight: 500;
  background: rgba(10, 13, 18, 0.72);
  border: 1px solid var(--line-2);
  color: var(--info);
  backdrop-filter: blur(8px);
}

.origin.local {
  color: var(--text-3);
}

.pick {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  background: rgba(10, 13, 18, 0.6);
  border: 1.5px solid rgba(255, 255, 255, 0.32);
  color: var(--on-accent);
  opacity: 0;
  transition: all var(--dur) var(--ease);
  backdrop-filter: blur(8px);
}

.card:hover .pick,
.pick.on {
  opacity: 1;
}

.pick.on {
  background: var(--accent);
  border-color: var(--accent);
}

/* 信息 */
.body {
  padding: 10px 11px 11px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
}

.name {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-1);
  line-height: 1.4;
}

.meta {
  font-size: 10.5px;
  color: var(--text-4);
}

.dot-sep {
  opacity: 0.5;
  margin: 0 2px;
}

.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 7px;
}

.foot :deep(.switch) {
  width: 36px;
  height: 20px;
}

.foot :deep(.switch::after) {
  width: 14px;
  height: 14px;
}

.foot :deep(.switch.on::after) {
  transform: translateX(16px);
}

.foot-actions {
  display: flex;
  gap: 2px;
}

.ico-btn {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  color: var(--text-4);
  transition: all var(--dur) var(--ease);
}

.ico-btn:hover {
  background: var(--bg-surface-3);
  color: var(--text-1);
}
</style>
