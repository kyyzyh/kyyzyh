<script setup lang="ts">
import { computed, onUnmounted, watch } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";
import ModTree from "./ModTree.vue";
import { formatBytes, formatTime } from "../format";
import { extractCategory, stripCategoryPrefix } from "../category";

const s = useStore();

const mod = computed(() => s.detailMod.value);
const category = computed(() => (mod.value ? extractCategory(mod.value.displayName) : ""));
const cleanName = computed(() => (mod.value ? stripCategoryPrefix(mod.value.displayName) : ""));
const thumb = computed(() => (mod.value ? s.thumbSrc(mod.value) : ""));

function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape") s.closeDetail();
}

watch(
  () => s.detailMod.value,
  (v) => {
    if (v) window.addEventListener("keydown", onKey);
    else window.removeEventListener("keydown", onKey);
  }
);

onUnmounted(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <Transition name="drawer">
    <div v-if="mod" class="wrap">
      <div class="mask" @click="s.closeDetail()" />
      <aside class="drawer">
        <header class="head">
          <div class="head-left">
            <span class="eyebrow">Mod Detail</span>
            <h2 class="ellipsis">{{ cleanName }}</h2>
            <div class="tags">
              <span class="badge on">{{ category }}</span>
              <span class="badge" :class="mod.enabled ? 'on' : 'off'">{{ mod.enabled ? "已启用" : "已禁用" }}</span>
              <span v-if="mod.origin === 'workshop'" class="badge ws">创意工坊</span>
              <span class="badge local">本地</span>
            </div>
          </div>
          <button class="x" @click="s.closeDetail()"><Icon name="close" :size="16" /></button>
        </header>

        <div class="scroll">
          <!-- 封面 -->
          <div class="cover">
            <img v-if="thumb" :src="thumb" :alt="mod.displayName" />
            <div v-else class="cover-fb">
              <Icon name="image" :size="26" />
              <span>{{ mod.hasPreview ? "封面为游戏加密格式，无法预览" : "此 mod 没有封面图" }}</span>
            </div>
          </div>

          <!-- 启用状态 -->
          <div class="toggle-box">
            <div class="tb-text">
              <b>在游戏中启用</b>
              <span>{{ mod.enabled ? "该 mod 位于 ModExportData，会被游戏加载" : "该 mod 存于 mod 库，游戏不会加载" }}</span>
            </div>
            <button class="switch" :class="{ on: mod.enabled }" @click="s.toggleMod(mod)" />
          </div>

          <!-- 信息表 -->
          <section class="info">
            <h3><Icon name="info" :size="13" />基本信息</h3>
            <dl>
              <div><dt>文件夹名</dt><dd class="mono selectable">{{ mod.folderName }}</dd></div>
              <div><dt>游戏内名称</dt><dd class="mono selectable">{{ mod.deployedName || "—" }}</dd></div>
              <div><dt>体积</dt><dd class="mono">{{ formatBytes(mod.sizeBytes) }}</dd></div>
              <div><dt>文件数</dt><dd class="mono">{{ mod.fileCount.toLocaleString() }}</dd></div>
              <div><dt>加入时间</dt><dd class="mono">{{ formatTime(mod.addedAt) }}</dd></div>
              <div v-if="mod.workshopId"><dt>工坊 ID</dt><dd class="mono selectable">{{ mod.workshopId }}</dd></div>
              <div v-if="mod.isLink"><dt>类型</dt><dd>目录联接</dd></div>
            </dl>
          </section>

          <!-- 备注 -->
          <section v-if="mod.note" class="info">
            <h3><Icon name="edit" :size="13" />备注</h3>
            <p class="note selectable">{{ mod.note }}</p>
          </section>

          <!-- 标签 -->
          <section v-if="mod.tags.length" class="info">
            <h3><Icon name="tag" :size="13" />标签</h3>
            <div class="chip-list">
              <span v-for="t in mod.tags" :key="t" class="chip">{{ t }}</span>
            </div>
          </section>

          <!-- 路径 -->
          <section class="info">
            <h3><Icon name="folder" :size="13" />所在位置</h3>
            <p class="path mono selectable">{{ mod.actualPath }}</p>
          </section>

          <!-- 文件内容 -->
          <section class="info">
            <ModTree :key="mod.folderName" :base="mod.folderName" />
          </section>
        </div>

        <footer class="foot">
          <button class="btn ghost sm" @click="s.openFolder(mod.actualPath)">
            <Icon name="folder" :size="13" />打开目录
          </button>
          <button class="btn ghost sm" @click="s.openEdit(mod); s.closeDetail()">
            <Icon name="edit" :size="13" />编辑
          </button>
          <button
            class="btn ghost sm"
            :disabled="s.translating.value"
            @click="s.previewTranslate([mod.folderName], true)"
          >
            <Icon name="spark" :size="13" />翻译名称
          </button>
          <button
            v-if="mod.origin === 'workshop' && mod.workshopId"
            class="btn ghost sm"
            @click="s.openWorkshopDetail({ id: mod.workshopId, title: mod.displayName, summary: '', thumb: '', sizeBytes: 0, subscriptions: 0, favorited: 0, views: 0, tags: [], createdAt: 0, updatedAt: 0, url: '' })"
          >
            <Icon name="link" :size="13" />工坊页
          </button>
          <div class="spacer" />
          <button class="btn ghost sm" @click="s.askRemove(mod, 'uninstall')">
            <Icon name="minus" :size="13" />移入库
          </button>
          <button class="btn danger sm" @click="s.askRemove(mod, 'delete')">
            <Icon name="trash" :size="13" />删除
          </button>
        </footer>
      </aside>
    </div>
  </Transition>
</template>

<style scoped>
.wrap {
  position: fixed;
  inset: 0;
  z-index: 7000;
}

.mask {
  position: absolute;
  inset: 0;
  background: rgba(4, 6, 10, 0.56);
  backdrop-filter: blur(4px);
}

.drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(460px, 100%);
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #14181f, #0d1015);
  border-left: 1px solid var(--line-2);
  box-shadow: -24px 0 60px rgba(0, 0, 0, 0.5);
}

.head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 20px 20px 14px;
  border-bottom: 1px solid var(--line);
  flex: none;
}

.head-left {
  flex: 1;
  min-width: 0;
}

.eyebrow {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent);
}

h2 {
  font-size: 17px;
  font-weight: 650;
  color: var(--text-1);
  margin-top: 4px;
  line-height: 1.35;
}

.tags {
  display: flex;
  gap: 5px;
  margin-top: 9px;
  flex-wrap: wrap;
}

.x {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  color: var(--text-3);
  flex: none;
}

.x:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.cover {
  aspect-ratio: 16 / 10;
  border-radius: var(--r-lg);
  overflow: hidden;
  background: linear-gradient(150deg, #1a1f27, #11141a);
  border: 1px solid var(--line);
}

.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cover-fb {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--text-4);
  font-size: 11.5px;
  padding: 16px;
  text-align: center;
}

.toggle-box {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 15px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
}

.tb-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tb-text b {
  font-size: 13px;
  font-weight: 550;
  color: var(--text-1);
}

.tb-text span {
  font-size: 11.5px;
  color: var(--text-4);
  line-height: 1.5;
}

.info h3 {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-3);
  margin-bottom: 9px;
  letter-spacing: 0.02em;
}

dl {
  display: flex;
  flex-direction: column;
  gap: 1px;
  border-radius: var(--r-md);
  overflow: hidden;
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--line);
}

dl > div {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 8px 12px;
}

dl > div:nth-child(even) {
  background: rgba(255, 255, 255, 0.018);
}

dt {
  width: 82px;
  flex: none;
  font-size: 11.5px;
  color: var(--text-4);
}

dd {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-1);
  word-break: break-all;
  line-height: 1.5;
}

.note {
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--text-2);
  padding: 11px 13px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--line);
  white-space: pre-wrap;
}

.chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.chip {
  height: 23px;
  padding: 0 9px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-full);
  font-size: 11.5px;
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  color: var(--text-2);
}

.path {
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-3);
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid var(--line);
  word-break: break-all;
}

.foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 13px 20px;
  border-top: 1px solid var(--line);
  flex-wrap: wrap;
}

.spacer {
  flex: 1;
}

.drawer-enter-active,
.drawer-leave-active {
  transition: opacity 240ms var(--ease);
}

.drawer-enter-active .drawer,
.drawer-leave-active .drawer {
  transition: transform 280ms var(--ease);
}

.drawer-enter-from,
.drawer-leave-to {
  opacity: 0;
}

.drawer-enter-from .drawer,
.drawer-leave-to .drawer {
  transform: translateX(100%);
}
</style>
