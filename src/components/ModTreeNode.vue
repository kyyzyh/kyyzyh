<script setup lang="ts">
/*
 * 文件树节点（递归组件）。
 *
 * 鬼谷八荒 mod 的目录可以嵌套很深（如 ModRes/AssetBundle/assets/ab/...），
 * 因此用递归渲染而不是写死层级。
 */
import Icon from "./Icon.vue";
import { formatBytes } from "../format";
import type { TreeNode } from "../types/global";

defineProps<{
  node: TreeNode;
  depth: number;
  openSet: Set<string>;
}>();

const emit = defineEmits<{ (e: "toggle", rel: string): void }>();

/** 顶层目录的用途说明 */
const DIR_HINT: Record<string, string> = {
  ModExcel: "表格数据",
  ModRes: "资源包",
  ModAssets: "素材",
  ModCode: "代码"
};

function hintOf(name: string, depth: number): string {
  return depth === 0 ? (DIR_HINT[name] ?? "") : "";
}
</script>

<template>
  <li class="node" :class="{ dir: node.dir, file: !node.dir }">
    <button
      v-if="node.dir"
      class="line"
      :class="{ open: openSet.has(node.relPath) }"
      :style="{ paddingLeft: `${10 + depth * 13}px` }"
      @click="emit('toggle', node.relPath)"
    >
      <span class="chev"><Icon name="chevronRight" :size="11" /></span>
      <Icon name="folder" :size="12" class="ico" />
      <span class="nm">{{ node.name }}</span>
      <span v-if="hintOf(node.name, depth)" class="hint">{{ hintOf(node.name, depth) }}</span>
      <span class="sz mono">{{ formatBytes(node.sizeBytes) }}</span>
    </button>

    <span v-else class="line static" :style="{ paddingLeft: `${10 + depth * 13}px` }">
      <span class="chev" />
      <Icon :name="node.truncated ? 'alert' : 'hash'" :size="11" class="ico" />
      <span class="nm" :class="{ trunc: node.truncated }">{{ node.name }}</span>
      <span v-if="!node.truncated" class="sz mono">{{ formatBytes(node.sizeBytes) }}</span>
    </span>

    <ul v-if="node.dir && openSet.has(node.relPath) && node.children.length" class="children">
      <ModTreeNode
        v-for="child in node.children"
        :key="child.relPath"
        :node="child"
        :depth="depth + 1"
        :open-set="openSet"
        @toggle="(rel: string) => emit('toggle', rel)"
      />
    </ul>
  </li>
</template>

<style scoped>
.line {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding-right: 10px;
  font-size: 11.5px;
  color: var(--text-2);
  text-align: left;
}

.line.static {
  cursor: default;
}

.line:not(.static):hover {
  background: var(--bg-hover);
}

.chev {
  width: 11px;
  flex: none;
  display: grid;
  place-items: center;
  color: var(--text-4);
  transition: transform var(--dur) var(--ease);
}

.line.open .chev {
  transform: rotate(90deg);
}

.ico {
  flex: none;
  color: var(--text-4);
}

.nm {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file .nm {
  color: var(--text-3);
}

.nm.trunc {
  color: var(--warn);
}

.hint {
  flex: none;
  font-size: 10px;
  color: var(--text-4);
  opacity: 0.7;
}

.sz {
  flex: none;
  font-size: 10.5px;
  color: var(--text-4);
}

.children {
  list-style: none;
}
</style>
