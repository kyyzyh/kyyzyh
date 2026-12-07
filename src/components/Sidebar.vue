<script setup lang="ts">
import { computed } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";
import type { IconName } from "../icons";
import type { TabKey } from "../store";

const s = useStore();

interface NavItem {
  key: TabKey;
  label: string;
  icon: IconName;
  badge?: number;
}

const groups = computed<Array<{ title: string; items: NavItem[] }>>(() => [
  {
    title: "主要功能",
    items: [
      { key: "dashboard", label: "概览", icon: "home" },
      { key: "launch", label: "启动游戏", icon: "gamepad" },
      { key: "mods", label: "Mod 管理", icon: "box", badge: s.stats.value.total || undefined },
      { key: "workshop", label: "创意工坊", icon: "compass" },
      { key: "workshop-lib", label: "我的工坊库", icon: "layers" }
    ]
  },
  {
    title: "排查",
    items: [
      { key: "conflicts", label: "冲突检测", icon: "alert", badge: s.conflictStats.value.total || undefined },
      { key: "inspect", label: "检查中心", icon: "shield" }
    ]
  },
  {
    title: "工具",
    items: [
      { key: "trainer", label: "修改器", icon: "spark" },
      { key: "agent", label: "AI 助手", icon: "spark" },
      { key: "history", label: "下载历史", icon: "clock", badge: s.history.value.length || undefined },
      { key: "profiles", label: "配置档案", icon: "layers", badge: s.profileNames.value.length || undefined },
      { key: "backups", label: "备份恢复", icon: "shield", badge: s.backups.value.length || undefined },
      { key: "settings", label: "设置", icon: "cog" }
    ]
  }
]);

const version = "2.0.0";
</script>

<template>
  <aside class="sidebar" :class="{ collapsed: s.sidebarCollapsed.value }">
    <!-- 品牌 -->
    <div class="brand">
      <div class="logo">
        <span class="logo-mark">
          <Icon name="gamepad" :size="19" />
        </span>
        <span v-if="!s.sidebarCollapsed.value" class="logo-text">
          <b>鬼谷八荒</b>
          <i>Mod Manager</i>
        </span>
      </div>
    </div>

    <!-- 导航 -->
    <nav class="nav">
      <div v-for="g in groups" :key="g.title" class="group">
        <p v-if="!s.sidebarCollapsed.value" class="group-title">{{ g.title }}</p>
        <button
          v-for="item in g.items"
          :key="item.key"
          class="item"
          :class="{ on: s.tab.value === item.key }"
          :title="s.sidebarCollapsed.value ? item.label : undefined"
          @click="s.navigate(item.key)"
        >
          <span class="item-ico"><Icon :name="item.icon" :size="18" /></span>
          <template v-if="!s.sidebarCollapsed.value">
            <span class="item-label">{{ item.label }}</span>
            <span v-if="item.badge" class="item-badge">{{ item.badge }}</span>
          </template>
        </button>
      </div>
    </nav>

    <!-- 底部状态 -->
    <div class="foot">
      <div v-if="!s.sidebarCollapsed.value" class="status">
        <div class="status-row">
          <span class="dot" :class="s.dirCheck.value?.ok ? 'ok' : 'off'" />
          <span class="status-text">{{ s.dirCheck.value?.ok ? "游戏已连接" : "未设置游戏目录" }}</span>
        </div>
        <p class="status-sub mono">{{ s.config.value.gamePath ? s.config.value.gamePath.slice(-26) : "—" }}</p>
      </div>
      <div class="foot-row">
        <span v-if="!s.sidebarCollapsed.value" class="ver mono">v{{ version }}</span>
        <button class="collapse-btn" :title="s.sidebarCollapsed.value ? '展开侧栏' : '收起侧栏'" @click="s.sidebarCollapsed.value = !s.sidebarCollapsed.value">
          <Icon :name="s.sidebarCollapsed.value ? 'expand' : 'collapse'" :size="16" />
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: var(--sidebar-w);
  flex: none;
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 0 10px 10px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.035), rgba(255, 255, 255, 0.012));
  border-right: 1px solid var(--line);
  transition: width var(--dur) var(--ease);
  overflow: hidden;
}

.sidebar.collapsed {
  width: var(--sidebar-w-collapsed);
  padding: 0 8px 10px;
}

/* 品牌 */
.brand {
  padding: 18px 8px 14px;
  flex: none;
}

.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.collapsed .logo {
  justify-content: center;
}

.logo-mark {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 11px;
  background: linear-gradient(140deg, var(--accent-bright), var(--accent-deep));
  color: var(--on-accent);
  flex: none;
  box-shadow: 0 4px 14px rgba(54, 245, 186, 0.28);
}

.logo-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.25;
}

.logo-text b {
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text-1);
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.logo-text i {
  font-size: 10.5px;
  font-style: normal;
  color: var(--text-4);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

/* 导航 */
.nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 8px;
}

.group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.group-title {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-4);
  padding: 0 12px 6px;
}

.item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: var(--menu-item-h);
  padding: 0 10px;
  border-radius: var(--r-md);
  color: var(--text-2);
  font-size: 13.5px;
  font-weight: 500;
  border: 1px solid transparent;
  transition: all var(--dur) var(--ease);
  position: relative;
  text-align: left;
  width: 100%;
}

.collapsed .item {
  justify-content: center;
  padding: 0;
  gap: 0;
}

.item:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.item.on {
  background: linear-gradient(100deg, var(--accent-soft-2), var(--accent-soft));
  color: var(--accent-bright);
  border-color: var(--accent-line);
}

.item.on::before {
  content: "";
  position: absolute;
  left: -10px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 18px;
  border-radius: 0 3px 3px 0;
  background: var(--accent-bright);
  box-shadow: 0 0 10px var(--accent-glow);
}

.collapsed .item.on::before {
  left: -8px;
}

.item-ico {
  display: grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
}

.item-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-badge {
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  display: grid;
  place-items: center;
  border-radius: var(--r-full);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-3);
  background: rgba(255, 255, 255, 0.08);
  flex: none;
}

.item.on .item-badge {
  background: var(--accent-soft-2);
  color: var(--accent-bright);
}

/* 底部 */
.foot {
  flex: none;
  border-top: 1px solid var(--line);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.status {
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.22);
  border: 1px solid var(--line);
}

.status-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}

.dot.ok {
  background: var(--accent-bright);
  box-shadow: 0 0 8px var(--accent-glow);
}

.dot.off {
  background: var(--text-4);
}

.status-text {
  font-size: 11.5px;
  color: var(--text-2);
  font-weight: 500;
}

.status-sub {
  margin-top: 3px;
  font-size: 10px;
  color: var(--text-4);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.foot-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 4px;
}

.collapsed .foot-row {
  justify-content: center;
}

.ver {
  font-size: 10.5px;
  color: var(--text-4);
}

.collapse-btn {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: var(--r-xs);
  color: var(--text-3);
  flex: none;
  transition: all var(--dur) var(--ease);
}

.collapse-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}
</style>
