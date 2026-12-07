<script setup lang="ts">
import { computed, ref } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import ModCard from "../components/ModCard.vue";
import ModRow from "../components/ModRow.vue";
import { formatBytes } from "../format";
import { stripCategoryPrefix } from "../category";

const s = useStore();

const hasFilter = computed(
  () =>
    Boolean(s.keyword.value.trim()) ||
    s.filterEnabled.value !== "all" ||
    s.filterOrigin.value !== "all" ||
    Boolean(s.activeCategory.value) ||
    Boolean(s.activeTag.value)
);

const selectedCount = computed(() => s.selected.value.size);

function displayName(mod: { displayName: string }): string {
  return s.activeCategory.value ? stripCategoryPrefix(mod.displayName) : mod.displayName;
}

/** 当前拖拽悬停的目标，用于高亮插入位置 */
const dragOverBase = ref("");

function onDragOver(base: string): void {
  dragOverBase.value = base;
}

function onDragEnd(): void {
  dragOverBase.value = "";
}

/**
 * 侧栏滚轮处理：侧栏内容通常比可视区短，没有可滚余量，
 * 浏览器会把滚轮事件冒泡给外层 .page，导致整个页面跟着滑。
 * 这里在侧栏滚到头时吞掉事件，让左侧列表保持不动。
 */
function onRailWheel(e: WheelEvent): void {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  const canScroll = el.scrollHeight > el.clientHeight + 1;
  if (!canScroll) {
    e.preventDefault();
    return;
  }
  const atTop = el.scrollTop <= 0 && e.deltaY < 0;
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && e.deltaY > 0;
  if (atTop || atBottom) e.preventDefault();
}
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Library"
      title="Mod 管理"
      :sub="`共 ${s.stats.value.total} 个 mod · 已启用 ${s.stats.value.on} 个 · 占用 ${formatBytes(s.stats.value.size)}`"
    >
      <template #actions>
        <button
          class="btn ghost"
          :disabled="s.updatesChecking.value"
          @click="s.checkUpdates()"
        >
          <Icon name="refresh" :size="15" />
          {{ s.updatesChecking.value ? "检查中…" : "检查更新" }}
          <span v-if="s.updatable.value.length" class="up-badge mono">{{ s.updatable.value.length }}</span>
        </button>
        <button class="btn ghost" :disabled="s.busy.value" @click="s.pickImport()">
          <Icon name="upload" :size="15" />导入
        </button>
        <button
          class="btn ghost"
          :disabled="s.translating.value"
          @click="s.previewTranslate(null, false)"
        >
          <Icon name="spark" :size="15" />翻译名称
        </button>
        <button class="btn ghost" :disabled="s.busy.value" @click="s.openFolder(s.config.value.gamePath)">
          <Icon name="folder" :size="15" />游戏目录
        </button>
        <button class="btn primary" :disabled="s.busy.value || s.loadingMods.value" @click="s.refresh()">
          <Icon name="refresh" :size="15" />刷新
        </button>
      </template>
    </PageHead>

    <!-- 更新检查结果 -->
    <section v-if="s.updatesChecked.value && (s.updatable.value.length || s.goneItems.value.length)" class="up-panel">
      <div class="up-head">
        <span class="up-ico"><Icon name="spark" :size="15" /></span>
        <div class="up-title">
          <h3>工坊更新</h3>
          <p>
            <template v-if="s.updatable.value.length">
              <b class="mono">{{ s.updatable.value.length }}</b> 个 mod 有新版本
            </template>
            <template v-if="s.goneItems.value.length">
              <template v-if="s.updatable.value.length"> · </template>
              <b class="mono">{{ s.goneItems.value.length }}</b> 个已从工坊下架
            </template>
          </p>
        </div>
        <button
          v-if="s.updatable.value.length"
          class="btn primary sm"
          :disabled="s.busy.value"
          @click="s.applyAllUpdates()"
        >
          <Icon name="download" :size="13" />全部更新
        </button>
        <button class="x-up" title="关闭" @click="s.updatesChecked.value = false">
          <Icon name="close" :size="13" />
        </button>
      </div>

      <div class="up-list">
        <div v-for="u in s.updatable.value" :key="u.id" class="up-row">
          <span class="up-dot" />
          <div class="up-main">
            <p class="up-name ellipsis">{{ u.displayName }}</p>
            <p class="up-meta mono">
              工坊更新于 {{ new Date(u.remoteUpdatedAt).toLocaleDateString("zh-CN") }}
              · 本地为 {{ new Date(u.localAddedAt).toLocaleDateString("zh-CN") }}
            </p>
          </div>
          <button class="btn xs primary" :disabled="s.busy.value" @click="s.applyUpdates([u.id])">
            更新
          </button>
        </div>

        <div v-for="u in s.goneItems.value" :key="'g-' + u.id" class="up-row gone">
          <span class="up-dot" />
          <div class="up-main">
            <p class="up-name ellipsis">{{ u.displayName }}</p>
            <p class="up-meta">该条目已从创意工坊移除或隐藏，本地副本仍可正常使用。</p>
          </div>
        </div>
      </div>
    </section>

    <!-- 未设置游戏目录 -->
    <section v-if="!s.config.value.gamePath" class="setup glass">
      <div class="setup-ico"><Icon name="gamepad" :size="30" /></div>
      <h2>先告诉我在哪里</h2>
      <p>
        选择鬼谷八荒的游戏根目录（含 <code class="mono">ModExportData</code> 的那一层）。
        通常位于 Steam 库的 <code class="mono">steamapps\common\Tale of Immortal</code>。
      </p>
      <div class="setup-actions">
        <button class="btn primary" :disabled="s.busy.value" @click="s.chooseGameDir()">
          <Icon name="folder" :size="15" />选择游戏目录
        </button>
      </div>
    </section>

    <template v-else>
      <div class="layout">
        <!-- 分类侧栏 -->
        <aside class="cat-rail" @wheel="onRailWheel">
          <div class="rail-head">
            <span>分类</span>
            <button class="mini" title="展开全部" @click="s.expandAll()"><Icon name="expand" :size="13" /></button>
          </div>

          <button class="cat-item all" :class="{ on: !s.activeCategory.value }" @click="s.activeCategory.value = ''">
            <span class="cat-name">全部</span>
            <span class="cat-num mono">{{ s.stats.value.total }}</span>
          </button>

          <button
            v-for="c in s.categories.value"
            :key="c.name"
            class="cat-item"
            :class="{ on: s.activeCategory.value === c.name }"
            @click="s.selectCategory(c.name)"
          >
            <span class="cat-name">{{ c.name }}</span>
            <span class="cat-num mono">{{ c.items.length }}</span>
            <span class="cat-on mono" :title="`已启用 ${c.enabledCount}`">{{ c.enabledCount }}</span>
          </button>
        </aside>

        <!-- 主区 -->
        <div class="main-col">
          <!-- 工具栏 -->
          <div class="toolbar">
            <div class="field search">
              <Icon name="search" :size="15" />
              <input v-model="s.keyword.value" placeholder="搜索名称、文件夹、备注或标签…" spellcheck="false" />
              <button v-if="s.keyword.value" class="clear" @click="s.keyword.value = ''"><Icon name="close" :size="12" /></button>
            </div>

            <div class="segmented">
              <button :class="{ on: s.filterEnabled.value === 'all' }" @click="s.filterEnabled.value = 'all'">全部</button>
              <button :class="{ on: s.filterEnabled.value === 'on' }" @click="s.filterEnabled.value = 'on'">已启用</button>
              <button :class="{ on: s.filterEnabled.value === 'off' }" @click="s.filterEnabled.value = 'off'">已禁用</button>
            </div>

            <div class="segmented">
              <button :class="{ on: s.filterOrigin.value === 'all' }" @click="s.filterOrigin.value = 'all'">全部来源</button>
              <button
                :class="{ on: s.filterOrigin.value === 'workshop' }"
                title="来源是 Steam 创意工坊的 mod（这些 mod 同时也在本地库中）"
                @click="s.filterOrigin.value = 'workshop'"
              >
                工坊 {{ s.originStats.value.workshop }}
              </button>
              <button
                :class="{ on: s.filterOrigin.value === 'local' }"
                title="已在本地 mod 库中的 mod（包含工坊导入的）"
                @click="s.filterOrigin.value = 'local'"
              >
                本地 {{ s.originStats.value.local }}
              </button>
            </div>

            <select v-model="s.sortBy.value" class="mini-select" title="排序方式">
              <option value="custom">自定义顺序</option>
              <option value="name">按名称</option>
              <option value="size">按体积</option>
              <option value="recent">按加入时间</option>
            </select>

            <div class="view-toggle">
              <button :class="{ on: s.viewMode.value === 'grid' }" title="卡片视图" @click="s.viewMode.value = 'grid'">
                <Icon name="grid" :size="15" />
              </button>
              <button :class="{ on: s.viewMode.value === 'list' }" title="列表视图" @click="s.viewMode.value = 'list'">
                <Icon name="list" :size="15" />
              </button>
            </div>

            <button v-if="hasFilter" class="btn xs ghost" @click="s.resetFilters()">
              <Icon name="close" :size="12" />清除筛选
            </button>
          </div>

          <!-- 标签筛选：只在确实存在标签时显示，避免占位 -->
          <div v-if="s.tagStats.value.length" class="tag-bar">
            <span class="tag-label"><Icon name="tag" :size="12" />标签</span>
            <div class="tag-list">
              <button
                v-for="t in s.tagStats.value"
                :key="t.name"
                class="tag-chip"
                :class="{ on: s.activeTag.value === t.name }"
                :title="`${t.count} 个 mod 使用，其中 ${t.enabledCount} 个已启用`"
                @click="s.selectTag(t.name)"
              >
                {{ t.name }}
                <span class="tag-n mono">{{ t.count }}</span>
              </button>
            </div>
            <button v-if="s.activeTag.value" class="btn xs ghost" @click="s.activeTag.value = ''">
              <Icon name="close" :size="11" />取消
            </button>
          </div>

          <!-- 批量操作条 -->
          <Transition name="slide">
            <div v-if="selectedCount" class="bulk">
              <span class="bulk-count">已选 <b class="mono">{{ selectedCount }}</b> 项</span>
              <div class="bulk-actions">
                <button class="btn xs" :disabled="s.busy.value" @click="s.batchToggle(true)">
                  <Icon name="power" :size="12" />启用
                </button>
                <button class="btn xs" :disabled="s.busy.value" @click="s.batchToggle(false)">
                  <Icon name="minus" :size="12" />禁用
                </button>
                <button class="btn xs" :disabled="s.busy.value" @click="s.moveSelected(-1)">
                  <Icon name="arrowUp" :size="12" />上移
                </button>
                <button class="btn xs" :disabled="s.busy.value" @click="s.moveSelected(1)">
                  <Icon name="arrowDown" :size="12" />下移
                </button>
                <button class="btn xs danger" :disabled="s.busy.value" @click="s.askBatchDelete()">
                  <Icon name="trash" :size="12" />删除
                </button>
                <button class="btn xs ghost" @click="s.clearSelection()">取消选择</button>
              </div>
            </div>
          </Transition>

          <!-- 全选行 -->
          <div class="selectbar">
            <button class="check" :class="{ on: s.allShownSelected.value }" @click="s.toggleSelectAll()">
              <Icon v-if="s.allShownSelected.value" name="check" :size="11" />
            </button>
            <span class="sel-text">
              显示 {{ s.stats.value.shown }} 个
              <template v-if="s.activeCategory.value">（分类：{{ s.activeCategory.value }}）</template>
            </span>
            <div class="spacer" />
            <button class="mini" title="全部展开" @click="s.expandAll()"><Icon name="expand" :size="13" /></button>
            <button class="mini" title="全部折叠" @click="s.collapseAll()"><Icon name="collapse" :size="13" /></button>
          </div>

          <!-- 内容 -->
          <div v-if="s.loadingMods.value" class="skeleton-wrap">
            <div v-for="i in 8" :key="i" class="skeleton sk-card" />
          </div>

          <div v-else-if="s.filteredMods.value.length === 0" class="empty">
            <span class="empty-ico"><Icon name="box" :size="28" /></span>
            <p class="empty-title">{{ s.stats.value.total === 0 ? "还没有任何 mod" : "没有匹配的 mod" }}</p>
            <p class="empty-desc">
              {{ s.stats.value.total === 0 ? "点右上角「导入」，从本地文件夹把 mod 收进库中。" : "试试换个关键词，或清除筛选条件。" }}
            </p>
            <button v-if="s.stats.value.total === 0" class="btn primary sm" @click="s.pickImport()">
              <Icon name="upload" :size="14" />导入 Mod
            </button>
            <button v-else-if="hasFilter" class="btn ghost sm" @click="s.resetFilters()">清除筛选</button>
          </div>

          <!-- 分组列表 -->
          <div v-else class="groups">
            <section v-for="g in s.groupedMods.value" :key="g.name" class="group">
              <header class="group-head" @click="s.toggleCollapse(g.name)">
                <button class="chev" :class="{ closed: s.collapsed.value.has(g.name) }">
                  <Icon name="chevronDown" :size="14" />
                </button>
                <h3>{{ g.name }}</h3>
                <span class="group-count mono">{{ g.enabledCount }}/{{ g.items.length }}</span>
                <div class="spacer" />
                <div class="group-actions" @click.stop>
                  <button class="btn xs ghost" :disabled="s.busy.value" @click="s.askCategoryToggle(g.name, true)">整类启用</button>
                  <button class="btn xs ghost" :disabled="s.busy.value" @click="s.askCategoryToggle(g.name, false)">整类禁用</button>
                </div>
              </header>

              <div v-show="!s.collapsed.value.has(g.name)" class="group-body">
                <!-- 卡片视图 -->
                <div v-if="s.viewMode.value === 'grid'" class="grid">
                  <ModCard
                    v-for="m in g.items"
                    :key="m.folderName"
                    :mod="m"
                    :name="displayName(m)"
                    :thumb="s.thumbSrc(m)"
                    :selected="s.selected.value.has(m.folderName)"
                    :highlight="s.highlightBase.value === m.folderName"
                    :drop-target="dragOverBase === m.folderName"
                    @toggle-select="s.toggleSelect(m.folderName)"
                    @toggle="s.toggleMod(m)"
                    @detail="s.openDetail(m)"
                    @edit="s.openEdit(m)"
                    @drag-start="s.onDragStart(m.folderName)"
                    @drag-over="onDragOver(m.folderName)"
                    @drop="s.onDrop(m.folderName)"
                    @drag-end="onDragEnd()"
                  />
                </div>

                <!-- 列表视图 -->
                <div v-else class="rows">
                  <ModRow
                    v-for="m in g.items"
                    :key="m.folderName"
                    :mod="m"
                    :name="displayName(m)"
                    :selected="s.selected.value.has(m.folderName)"
                    :highlight="s.highlightBase.value === m.folderName"
                    :drop-target="dragOverBase === m.folderName"
                    @toggle-select="s.toggleSelect(m.folderName)"
                    @toggle="s.toggleMod(m)"
                    @detail="s.openDetail(m)"
                    @edit="s.openEdit(m)"
                    @drag-start="s.onDragStart(m.folderName)"
                    @drag-over="onDragOver(m.folderName)"
                    @drop="s.onDrop(m.folderName)"
                    @drag-end="onDragEnd()"
                  />
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.view {
  animation: fadeUp 300ms var(--ease) both;
}

/* 更新检查 */
.up-badge {
  display: inline-grid;
  place-items: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  margin-left: 5px;
  border-radius: var(--r-full);
  background: var(--warn-bg);
  color: var(--warn);
  font-size: 9.5px;
  font-weight: 700;
}

.up-panel {
  margin-bottom: 15px;
  border-radius: var(--r-lg);
  background: linear-gradient(150deg, var(--accent-soft), rgba(69, 214, 160, 0.02));
  border: 1px solid var(--accent-line);
  overflow: hidden;
}

.up-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 15px;
  border-bottom: 1px solid rgba(69, 214, 160, 0.14);
}

.up-ico {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  background: var(--accent-soft-2);
  color: var(--accent-bright);
  flex: none;
}

.up-title {
  flex: 1;
  min-width: 0;
}

.up-title h3 {
  font-size: 13px;
  font-weight: 620;
  color: var(--text-1);
}

.up-title p {
  font-size: 11px;
  color: var(--text-3);
  margin-top: 1px;
}

.up-title b {
  color: var(--accent-bright);
  font-weight: 650;
}

.x-up {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  color: var(--text-4);
  flex: none;
}

.x-up:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text-1);
}

.up-list {
  display: flex;
  flex-direction: column;
  max-height: 200px;
  overflow-y: auto;
}

.up-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 15px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.035);
}

.up-row:last-child {
  border-bottom: none;
}

.up-row.gone {
  opacity: 0.62;
}

.up-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent-bright);
  flex: none;
}

.up-row.gone .up-dot {
  background: var(--text-4);
}

.up-main {
  flex: 1;
  min-width: 0;
}

.up-name {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-1);
}

.up-meta {
  font-size: 10.5px;
  color: var(--text-4);
  margin-top: 1px;
}

/* 首次设置 */
.setup {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 56px 32px;
  text-align: center;
  max-width: 620px;
  margin: 40px auto;
}

.setup-ico {
  width: 68px;
  height: 68px;
  display: grid;
  place-items: center;
  border-radius: var(--r-xl);
  background: var(--accent-soft);
  color: var(--accent);
}

.setup h2 {
  font-size: 19px;
  font-weight: 650;
  color: var(--text-1);
}

.setup p {
  font-size: 13px;
  line-height: 1.8;
  color: var(--text-3);
  max-width: 460px;
}

.setup code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: var(--accent);
  font-size: 12px;
}

.setup-actions {
  margin-top: 6px;
}

/* 布局 */
.layout {
  display: grid;
  grid-template-columns: 172px 1fr;
  gap: 16px;
  align-items: start;
}

@media (max-width: 1000px) {
  .layout {
    grid-template-columns: 1fr;
  }
}

/* 分类侧栏 */
.cat-rail {
  position: sticky;
  /* .page 有 26px 上内边距，sticky 的 top 相对其内边距盒计算；
     设为 26px 才能让侧栏顶部与内容区对齐，而不是滑上去后卡在半空 */
  top: 26px;
  /* 侧栏自身可滚动：分类多到超出高度时在侧栏内滚，不会把整页带着滚 */
  max-height: calc(100vh - 66px);
  overflow-y: auto;
  /* 侧栏滚到头时不要把滚动传给外层页面 */
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 10px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
}

.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6px 8px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-4);
}

.cat-item {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 9px;
  border-radius: var(--r-sm);
  font-size: 12.5px;
  color: var(--text-2);
  transition: all var(--dur) var(--ease);
  text-align: left;
  width: 100%;
}

.cat-item:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.cat-item.on {
  background: var(--accent-soft);
  color: var(--accent-bright);
  font-weight: 550;
}

.cat-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cat-num {
  font-size: 10.5px;
  color: var(--text-4);
}

.cat-item.on .cat-num {
  color: var(--accent);
}

.cat-on {
  font-size: 9.5px;
  padding: 0 5px;
  height: 15px;
  line-height: 15px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.08);
  color: var(--text-4);
}

/* 主列 */
.main-col {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 工具栏 */
.toolbar {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  padding: 11px 13px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
}

.search {
  flex: 1;
  min-width: 180px;
  max-width: 340px;
  height: 34px;
}

.clear {
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-3);
  flex: none;
}

.clear:hover {
  background: rgba(255, 255, 255, 0.2);
  color: var(--text-1);
}

.mini-select {
  height: 30px;
  padding: 0 8px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid var(--line);
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
  outline: none;
}

.mini-select option {
  background: #161a21;
  color: #e8eaed;
}

.view-toggle {
  display: inline-flex;
  padding: 2px;
  gap: 1px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid var(--line);
  margin-left: auto;
}

.view-toggle button {
  width: 28px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  color: var(--text-4);
  transition: all var(--dur) var(--ease);
}

.view-toggle button:hover {
  color: var(--text-2);
}

.view-toggle button.on {
  background: var(--accent-soft-2);
  color: var(--accent-bright);
}

/* 批量条 */
.bulk {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 9px 14px;
  border-radius: var(--r-md);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
}

.bulk-count {
  font-size: 12.5px;
  color: var(--text-2);
}

.bulk-count b {
  color: var(--accent-bright);
}

.bulk-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* 选择栏 */
.selectbar {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 0 4px;
}

.check {
  width: 17px;
  height: 17px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  border: 1.5px solid var(--line-3);
  color: var(--on-accent);
  flex: none;
  transition: all var(--dur) var(--ease);
}

.check.on {
  background: var(--accent);
  border-color: var(--accent);
}

.sel-text {
  font-size: 12px;
  color: var(--text-4);
}

.spacer {
  flex: 1;
}

.mini {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  color: var(--text-4);
}

.mini:hover {
  background: var(--bg-hover);
  color: var(--text-2);
}

/* 分组 */
.groups {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.group-head {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 6px;
  cursor: pointer;
  border-radius: var(--r-sm);
  transition: background var(--dur) var(--ease);
}

.group-head:hover {
  background: var(--bg-hover);
}

.chev {
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  color: var(--text-3);
  transition: transform var(--dur) var(--ease);
  flex: none;
}

.chev.closed {
  transform: rotate(-90deg);
}

.group-head h3 {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-1);
}

.group-count {
  font-size: 11px;
  color: var(--text-4);
  padding: 1px 7px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.06);
}

.group-actions {
  display: flex;
  gap: 5px;
}

.group-body {
  padding-top: 10px;
}

/* 网格 */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  gap: 12px;
}

.rows {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

/* 骨架 */
.skeleton-wrap {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  gap: 12px;
}

.sk-card {
  height: 214px;
  border-radius: var(--r-lg);
}

/* 过渡 */
.slide-enter-active,
.slide-leave-active {
  transition: all 200ms var(--ease);
}
.slide-enter-from,
.slide-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>

<style scoped>
.tag-bar {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 11px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.16);
  border: 1px solid var(--line);
  margin-bottom: 10px;
  flex-wrap: wrap;
}

.tag-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-4);
  flex: none;
}

.tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  flex: 1;
  min-width: 0;
}

.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  color: var(--text-2);
  transition: all 140ms var(--ease);
}

.tag-chip:hover {
  border-color: var(--accent-dim);
  color: var(--text-1);
}

.tag-chip.on {
  background: rgba(69, 214, 160, 0.13);
  border-color: rgba(69, 214, 160, 0.42);
  color: var(--accent-bright);
}

.tag-n {
  font-size: 9.5px;
  opacity: 0.7;
}
</style>
