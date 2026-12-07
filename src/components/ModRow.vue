<script setup lang="ts">
import Icon from "./Icon.vue";
import type { ModStatus } from "../types/global";
import { formatBytes } from "../format";

defineProps<{
  mod: ModStatus;
  name: string;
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
  <div
    class="row"
    :class="{ off: !mod.enabled, sel: selected, hl: highlight, dropping: dropTarget }"
    :data-base="mod.folderName"
    draggable="true"
    @dragstart.stop="$emit('drag-start')"
    @dragover.prevent.stop="$emit('drag-over')"
    @drop.stop="$emit('drop')"
    @dragend="$emit('drag-end')"
  >
    <button class="check" :class="{ on: selected }" @click.stop="$emit('toggle-select')">
      <Icon v-if="selected" name="check" :size="10" />
    </button>

    <span class="dot" :class="{ on: mod.enabled }" />

    <div class="main" @click="$emit('detail')">
      <p class="name ellipsis">{{ name }}</p>
      <p class="sub mono">{{ mod.folderName }}</p>
    </div>

    <div class="origins">
      <span v-if="mod.origin === 'workshop'" class="badge ws">工坊</span>
      <span class="badge local">本地</span>
    </div>
    <span v-if="mod.note" class="note ellipsis" :title="mod.note">{{ mod.note }}</span>

    <span class="size mono">{{ formatBytes(mod.sizeBytes) }}</span>
    <span class="files mono">{{ mod.fileCount.toLocaleString() }}</span>

    <button class="switch" :class="{ on: mod.enabled }" @click.stop="$emit('toggle')" />

    <div class="acts">
      <button class="ico-btn" title="详情" @click.stop="$emit('detail')"><Icon name="eye" :size="13" /></button>
      <button class="ico-btn" title="编辑" @click.stop="$emit('edit')"><Icon name="edit" :size="13" /></button>
    </div>
  </div>
</template>

<style scoped>
.row.dropping {
  outline: 2px dashed var(--accent-bright);
  outline-offset: -2px;
}

.row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 46px;
  padding: 0 10px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.022);
  border: 1px solid transparent;
  transition: all var(--dur) var(--ease);
}

.row:hover {
  background: var(--bg-surface-2);
  border-color: var(--line);
}

.row.sel {
  background: var(--accent-soft);
  border-color: var(--accent-line);
}

.row.hl {
  animation: hl 1.8s var(--ease);
}

@keyframes hl {
  0%, 40% {
    background: var(--accent-soft-2);
    border-color: var(--accent-bright);
  }
}

.row.off .name {
  color: var(--text-3);
}

.origins {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
}

.check {
  width: 15px;
  height: 15px;
  display: grid;
  place-items: center;
  border-radius: 4px;
  border: 1.5px solid var(--line-3);
  color: var(--on-accent);
  flex: none;
  transition: all var(--dur) var(--ease);
}

.check.on {
  background: var(--accent);
  border-color: var(--accent);
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-4);
  flex: none;
}

.dot.on {
  background: var(--accent-bright);
  box-shadow: 0 0 7px var(--accent-glow);
}

.main {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}

.name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-1);
  line-height: 1.35;
}

.sub {
  font-size: 10px;
  color: var(--text-4);
  line-height: 1.35;
}

.note {
  max-width: 160px;
  font-size: 11px;
  color: var(--text-4);
  flex: none;
}

.size,
.files {
  width: 66px;
  font-size: 11px;
  color: var(--text-3);
  text-align: right;
  flex: none;
}

.files {
  width: 52px;
  color: var(--text-4);
}

.row :deep(.switch) {
  width: 36px;
  height: 20px;
}

.row :deep(.switch::after) {
  width: 14px;
  height: 14px;
}

.row :deep(.switch.on::after) {
  transform: translateX(16px);
}

.acts {
  display: flex;
  gap: 2px;
  flex: none;
}

.ico-btn {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  color: var(--text-4);
  transition: all var(--dur) var(--ease);
}

.ico-btn:hover {
  background: var(--bg-surface-3);
  color: var(--text-1);
}
</style>
