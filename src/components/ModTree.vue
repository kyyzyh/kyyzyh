<script setup lang="ts">
/*
 * Mod 文件树（只读）。
 *
 * 展示 mod 目录内的文件与体积，用于回答「这个 mod 到底带了什么文件」。
 * 目录结构固定为 ModExportData/<folder>/{ModAssets,ModExcel,ModRes,ModCode}，
 * 递归组件会标出顶层目录的用途。
 */
import { computed, ref, watch } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";
import ModTreeNode from "./ModTreeNode.vue";
import type { TreeNode } from "../types/global";

const props = defineProps<{ base: string }>();
const s = useStore();

const open = ref<Set<string>>(new Set());

const tree = computed(() => s.modTree.value);
const loading = computed(() => s.modTreeLoading.value && s.modTreeBase.value === props.base);
const error = computed(() => (s.modTreeBase.value === props.base ? s.modTreeError.value : ""));

watch(
  () => props.base,
  (b) => {
    if (!b) return;
    open.value = new Set();
    void s.loadModTree(b);
  },
  { immediate: true }
);

function toggle(rel: string): void {
  const next = new Set(open.value);
  if (next.has(rel)) next.delete(rel);
  else next.add(rel);
  open.value = next;
}

function expandAll(): void {
  const all = new Set<string>();
  const walk = (nodes: TreeNode[]): void => {
    for (const n of nodes) {
      if (n.dir) {
        all.add(n.relPath);
        walk(n.children);
      }
    }
  };
  walk(tree.value);
  open.value = all;
}

function collapseAll(): void {
  open.value = new Set();
}

const totalFiles = computed(() => {
  let n = 0;
  const walk = (nodes: TreeNode[]): void => {
    for (const x of nodes) {
      if (x.dir) walk(x.children);
      else if (!x.truncated) n += 1;
    }
  };
  walk(tree.value);
  return n;
});
</script>

<template>
  <section class="tree-box">
    <div class="tb-head">
      <h3><Icon name="folder" :size="13" />文件内容</h3>
      <div class="tb-acts">
        <span v-if="!loading" class="tb-count mono">{{ totalFiles.toLocaleString() }} 个文件</span>
        <button class="mini" title="展开全部" @click="expandAll"><Icon name="expand" :size="12" /></button>
        <button class="mini" title="收起全部" @click="collapseAll"><Icon name="collapse" :size="12" /></button>
      </div>
    </div>

    <div v-if="loading" class="tb-state">
      <span class="spin" />
      <span>正在读取目录…</span>
    </div>

    <div v-else-if="error" class="tb-state err">
      <Icon name="alert" :size="14" />
      <span>{{ error }}</span>
    </div>

    <div v-else-if="tree.length === 0" class="tb-state">该目录为空。</div>

    <ul v-else class="tree">
      <ModTreeNode
        v-for="node in tree"
        :key="node.relPath"
        :node="node"
        :depth="0"
        :open-set="open"
        @toggle="toggle"
      />
    </ul>
  </section>
</template>

<style scoped>
.tree-box {
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--line);
  overflow: hidden;
}

.tb-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: rgba(0, 0, 0, 0.2);
  border-bottom: 1px solid var(--line);
}

.tb-head h3 {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-3);
}

.tb-acts {
  display: flex;
  align-items: center;
  gap: 5px;
}

.tb-count {
  font-size: 10.5px;
  color: var(--text-4);
}

.mini {
  width: 21px;
  height: 21px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  color: var(--text-4);
}

.mini:hover {
  background: var(--bg-hover);
  color: var(--text-2);
}

.tb-state {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 13px;
  font-size: 11.5px;
  color: var(--text-4);
}

.tb-state.err {
  color: var(--danger);
}

.spin {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 1.6px solid rgba(255, 255, 255, 0.14);
  border-top-color: var(--accent-bright);
  animation: spin 700ms linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.tree {
  padding: 4px 0;
  max-height: 320px;
  overflow-y: auto;
  list-style: none;
}
</style>
