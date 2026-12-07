<script setup lang="ts">
import { computed } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";

const s = useStore();

const PAGE_META: Record<string, { title: string; sub: string }> = {
  dashboard: { title: "概览", sub: "一眼看清当前 mod 库的规模与启用状态" },
  mods: { title: "Mod 管理", sub: "启用、禁用、排序与整理游戏内的全部 mod" },
  workshop: { title: "创意工坊", sub: "浏览 Steam 创意工坊，订阅后一键纳入管理" },
  profiles: { title: "配置档案", sub: "把一套启用方案存成档案，随时一键切换" },
  backups: { title: "备份恢复", sub: "改动前先留一份快照，出问题随时回滚" },
  settings: { title: "设置", sub: "游戏目录、加载顺序与工具信息" }
};

const meta = computed(() => PAGE_META[s.tab.value] ?? PAGE_META.dashboard);

const crumbs = computed(() => {
  const list = [{ label: "鬼谷八荒", key: "" }];
  list.push({ label: meta.value.title, key: s.tab.value });
  return list;
});

const enabledCount = computed(() => s.stats.value.on);
</script>

<template>
  <header class="topbar">
    <div class="left">
      <div class="crumbs">
        <template v-for="(c, i) in crumbs" :key="c.key + i">
          <span class="crumb" :class="{ active: i === crumbs.length - 1 }">{{ c.label }}</span>
          <span v-if="i < crumbs.length - 1" class="sep">/</span>
        </template>
      </div>
    </div>

    <div class="right">
      <div class="chip" :class="{ ok: s.dirCheck.value?.ok }">
        <span class="dot" />
        <span>{{ s.dirCheck.value?.ok ? "游戏已连接" : "未连接游戏" }}</span>
      </div>

      <div class="chip">
        <Icon name="power" :size="13" />
        <span class="mono">{{ enabledCount }}</span>
        <span class="muted">启用中</span>
      </div>

      <button class="btn sm ghost" :disabled="s.busy.value" @click="s.refresh()">
        <Icon name="refresh" :size="14" />
        刷新
      </button>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  height: var(--topbar-h);
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 26px;
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.014);
  backdrop-filter: blur(14px);
}

.left {
  min-width: 0;
}

.crumbs {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text-4);
}

.crumb.active {
  color: var(--text-1);
  font-weight: 550;
}

.sep {
  color: var(--line-3);
  font-size: 11px;
}

.right {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: none;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: var(--r-full);
  background: var(--bg-surface);
  border: 1px solid var(--line);
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
}

.chip .mono {
  color: var(--text-1);
  font-weight: 600;
}

.chip .muted {
  color: var(--text-4);
  font-size: 11px;
}

.chip .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-4);
  flex: none;
}

.chip.ok {
  border-color: var(--accent-line);
  color: var(--accent-bright);
  background: var(--accent-soft);
}

.chip.ok .dot {
  background: var(--accent-bright);
  box-shadow: 0 0 8px var(--accent-glow);
}
</style>
