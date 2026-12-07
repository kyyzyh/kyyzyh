<script setup lang="ts">
import { onMounted, onUnmounted } from "vue";
import { useStore } from "./store";
import Sidebar from "./components/Sidebar.vue";
import TopBar from "./components/TopBar.vue";
import Toast from "./components/Toast.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import DashboardView from "./views/DashboardView.vue";
import ModsView from "./views/ModsView.vue";
import WorkshopView from "./views/WorkshopView.vue";
import ProfilesView from "./views/ProfilesView.vue";
import BackupsView from "./views/BackupsView.vue";
import HistoryView from "./views/HistoryView.vue";
import ConflictsView from "./views/ConflictsView.vue";
import LaunchView from "./views/LaunchView.vue";
import InspectView from "./views/InspectView.vue";
import WorkshopLibraryView from "./views/WorkshopLibraryView.vue";
import SettingsView from "./views/SettingsView.vue";
import TrainerView from "./views/TrainerView.vue";
import AgentView from "./views/AgentView.vue";
import ModDetailDrawer from "./components/ModDetailDrawer.vue";
import EditModDialog from "./components/EditModDialog.vue";
import ImportDialog from "./components/ImportDialog.vue";
import WorkshopDetailDialog from "./components/WorkshopDetailDialog.vue";
import DownloadedDialog from "./components/DownloadedDialog.vue";
import QueuePanel from "./components/QueuePanel.vue";
import TranslateDialog from "./components/TranslateDialog.vue";
import ExportProfileDialog from "./components/ExportProfileDialog.vue";

const s = useStore();

onMounted(() => {
  void s.init();
});

onUnmounted(() => {
  /* store 单例无副作用需清理 */
});
</script>

<template>
  <div class="app">
    <!-- 背景光晕 -->
    <div class="bg">
      <div class="glow g1" />
      <div class="glow g2" />
      <div class="grid-lines" />
    </div>

    <Sidebar />

    <div class="main">
      <TopBar />

      <main class="page" :class="{ ready: s.ready.value }">
        <Transition name="fade" mode="out-in">
          <DashboardView v-if="s.tab.value === 'dashboard'" key="dashboard" />
          <LaunchView v-else-if="s.tab.value === 'launch'" key="launch" />
          <ModsView v-else-if="s.tab.value === 'mods'" key="mods" />
          <WorkshopView v-else-if="s.tab.value === 'workshop'" key="workshop" />
          <WorkshopLibraryView v-else-if="s.tab.value === 'workshop-lib'" key="workshop-lib" />
          <ProfilesView v-else-if="s.tab.value === 'profiles'" key="profiles" />
          <BackupsView v-else-if="s.tab.value === 'backups'" key="backups" />
          <HistoryView v-else-if="s.tab.value === 'history'" key="history" />
          <ConflictsView v-else-if="s.tab.value === 'conflicts'" key="conflicts" />
          <InspectView v-else-if="s.tab.value === 'inspect'" key="inspect" />
          <TrainerView v-else-if="s.tab.value === 'trainer'" key="trainer" />
          <AgentView v-else-if="s.tab.value === 'agent'" key="agent" />
          <SettingsView v-else key="settings" />
        </Transition>
      </main>
    </div>

    <!-- 全局浮层 -->
    <ModDetailDrawer />
    <EditModDialog />
    <ImportDialog />
    <WorkshopDetailDialog />
    <DownloadedDialog />
    <QueuePanel />
    <TranslateDialog />
    <ExportProfileDialog />
    <ConfirmDialog />
    <Toast />

    <!-- 忙碌遮罩 -->
    <Transition name="fade">
      <div v-if="s.busy.value" class="busy">
        <div class="busy-box">
          <span class="spinner" />
          <span>处理中…</span>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.app {
  position: relative;
  display: flex;
  height: 100%;
  overflow: hidden;
}

/* 背景 */
.bg {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background: radial-gradient(ellipse 80% 55% at 50% -10%, rgba(54, 245, 186, 0.09), transparent 60%),
    radial-gradient(ellipse 60% 50% at 92% 100%, rgba(69, 214, 160, 0.06), transparent 62%), var(--bg-root);
}

.glow {
  position: absolute;
  border-radius: 50%;
  filter: blur(110px);
  opacity: 0.5;
}

.g1 {
  width: 520px;
  height: 520px;
  top: -220px;
  left: 8%;
  background: rgba(54, 245, 186, 0.14);
}

.g2 {
  width: 440px;
  height: 440px;
  bottom: -200px;
  right: 4%;
  background: rgba(57, 201, 128, 0.11);
}

.grid-lines {
  position: absolute;
  inset: 0;
  background-image: linear-gradient(rgba(255, 255, 255, 0.018) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.018) 1px, transparent 1px);
  background-size: 56px 56px;
  mask-image: radial-gradient(ellipse 90% 70% at 50% 0%, #000 20%, transparent 78%);
}

/* 主体 */
.main {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
}

.page {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 26px 26px 40px;
  opacity: 0;
  transition: opacity 260ms var(--ease);
}

.page.ready {
  opacity: 1;
}

/* 页签切换过渡 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 170ms var(--ease);
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* 忙碌 */
.busy {
  position: fixed;
  inset: 0;
  z-index: 8500;
  display: grid;
  place-items: center;
  background: rgba(4, 6, 10, 0.4);
  backdrop-filter: blur(2px);
}

.busy-box {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 13px 22px;
  border-radius: var(--r-lg);
  background: rgba(20, 25, 32, 0.96);
  border: 1px solid var(--line-2);
  box-shadow: var(--sh-3);
  font-size: 13px;
  color: var(--text-2);
}

.spinner {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.14);
  border-top-color: var(--accent-bright);
  animation: spin 720ms linear infinite;
  flex: none;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
