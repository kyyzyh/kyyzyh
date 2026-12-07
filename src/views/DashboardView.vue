<script setup lang="ts">
import { computed } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes, formatRelative } from "../format";

const s = useStore();

const cards = computed(() => [
  {
    label: "Mod 总数",
    value: s.stats.value.total,
    unit: "个",
    icon: "box" as const,
    hint: `共 ${s.stats.value.files.toLocaleString()} 个文件`
  },
  {
    label: "已启用",
    value: s.stats.value.on,
    unit: "个",
    icon: "power" as const,
    hint: `启用率 ${s.enabledRatio.value}%`,
    accent: true
  },
  {
    label: "已禁用",
    value: s.stats.value.off,
    unit: "个",
    icon: "minus" as const,
    hint: "存于 mod 库，游戏不加载"
  },
  {
    label: "占用空间",
    value: formatBytes(s.stats.value.size),
    unit: "",
    icon: "layers" as const,
    hint: "ModExportData + ModLibrary"
  }
]);

const topCategories = computed(() => s.categoryStats.value.slice(0, 7));
const maxCat = computed(() => Math.max(1, ...topCategories.value.map((c) => c.total)));

const recentMods = computed(() =>
  [...s.mods.value]
    .filter((m) => m.addedAt)
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    .slice(0, 6)
);

const health = computed(() => {
  const items: Array<{ ok: boolean; label: string; detail: string }> = [];
  items.push({
    ok: Boolean(s.dirCheck.value?.ok),
    label: "游戏目录",
    detail: s.dirCheck.value?.ok ? "已识别 ModExportData" : "尚未设置或路径无效"
  });
  items.push({
    ok: s.stats.value.total > 0,
    label: "Mod 库",
    detail: s.stats.value.total > 0 ? `已收录 ${s.stats.value.total} 个 mod` : "还没有任何 mod"
  });
  items.push({
    ok: s.stats.value.on > 0,
    label: "游戏加载",
    detail: s.stats.value.on > 0 ? `${s.stats.value.on} 个 mod 将被加载` : "当前没有启用任何 mod"
  });
  const pre = s.categoryStats.value.find((c) => c.name === "前置");
  items.push({
    ok: !pre || pre.on === pre.total,
    label: "前置框架",
    detail: pre ? `${pre.on}/${pre.total} 已启用${pre.on < pre.total ? "（建议全部启用）" : ""}` : "未检测到前置类 mod"
  });
  return items;
});
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Overview"
      title="概览"
      :sub="`当前共 ${s.stats.value.total} 个 mod，其中 ${s.stats.value.on} 个已启用`"
    >
      <template #actions>
        <button class="btn ghost" :disabled="s.busy.value" @click="s.pickImport()">
          <Icon name="upload" :size="15" />导入 Mod
        </button>
        <button class="btn primary" @click="s.navigate('mods')">
          <Icon name="box" :size="15" />进入管理
        </button>
      </template>
    </PageHead>

    <!-- 统计卡片 -->
    <section class="cards">
      <article v-for="c in cards" :key="c.label" class="card" :class="{ accent: c.accent }">
        <div class="card-top">
          <span class="card-ico"><Icon :name="c.icon" :size="17" /></span>
          <span class="card-label">{{ c.label }}</span>
        </div>
        <p class="card-value">
          {{ c.value }}<i v-if="c.unit">{{ c.unit }}</i>
        </p>
        <p class="card-hint">{{ c.hint }}</p>
      </article>
    </section>

    <div class="cols">
      <!-- 左：分类分布 -->
      <section class="panel">
        <div class="panel-head">
          <div class="panel-title">
            <span class="ico"><Icon name="tag" :size="14" /></span>
            分类分布
          </div>
          <button class="btn xs ghost" @click="s.navigate('mods')">查看全部</button>
        </div>

        <div v-if="topCategories.length" class="bars">
          <div v-for="c in topCategories" :key="c.name" class="bar-row">
            <span class="bar-name">{{ c.name }}</span>
            <div class="bar-track">
              <div class="bar-fill" :style="{ width: `${(c.total / maxCat) * 100}%` }">
                <div class="bar-on" :style="{ width: `${c.total ? (c.on / c.total) * 100 : 0}%` }" />
              </div>
            </div>
            <span class="bar-num mono">{{ c.on }}/{{ c.total }}</span>
          </div>
        </div>
        <div v-else class="empty">
          <span class="empty-ico"><Icon name="tag" :size="26" /></span>
          <p class="empty-title">暂无分类数据</p>
          <p class="empty-desc">导入 mod 后，会按名称中的【分类】前缀自动归类。</p>
        </div>
      </section>

      <!-- 右：环境体检 -->
      <section class="panel">
        <div class="panel-head">
          <div class="panel-title">
            <span class="ico"><Icon name="shield" :size="14" /></span>
            环境体检
          </div>
        </div>
        <ul class="checks">
          <li v-for="h in health" :key="h.label" :class="{ bad: !h.ok }">
            <span class="chk"><Icon :name="h.ok ? 'check' : 'alert'" :size="12" /></span>
            <div class="chk-text">
              <b>{{ h.label }}</b>
              <span>{{ h.detail }}</span>
            </div>
          </li>
        </ul>
      </section>
    </div>

    <div class="cols">
      <!-- 体积 Top -->
      <section class="panel">
        <div class="panel-head">
          <div class="panel-title">
            <span class="ico"><Icon name="layers" :size="14" /></span>
            体积最大的 Mod
          </div>
        </div>
        <ul v-if="s.biggestMods.value.length" class="rank">
          <li v-for="(m, i) in s.biggestMods.value" :key="m.folderName" @click="s.openDetail(m)">
            <span class="rank-no mono">{{ i + 1 }}</span>
            <div class="rank-main">
              <p class="rank-name ellipsis">{{ m.displayName }}</p>
              <p class="rank-sub mono">{{ m.fileCount.toLocaleString() }} 个文件</p>
            </div>
            <span class="rank-size mono">{{ formatBytes(m.sizeBytes) }}</span>
          </li>
        </ul>
        <div v-else class="empty">
          <span class="empty-ico"><Icon name="layers" :size="26" /></span>
          <p class="empty-title">暂无数据</p>
        </div>
      </section>

      <!-- 最近加入 -->
      <section class="panel">
        <div class="panel-head">
          <div class="panel-title">
            <span class="ico"><Icon name="clock" :size="14" /></span>
            最近加入
          </div>
        </div>
        <ul v-if="recentMods.length" class="rank">
          <li v-for="m in recentMods" :key="m.folderName" @click="s.openDetail(m)">
            <span class="rank-dot" :class="{ on: m.enabled }" />
            <div class="rank-main">
              <p class="rank-name ellipsis">{{ m.displayName }}</p>
              <p class="rank-sub">{{ formatRelative(m.addedAt) }}</p>
            </div>
            <span class="badge" :class="m.enabled ? 'on' : 'off'">{{ m.enabled ? "启用" : "禁用" }}</span>
          </li>
        </ul>
        <div v-else class="empty">
          <span class="empty-ico"><Icon name="clock" :size="26" /></span>
          <p class="empty-title">暂无记录</p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 16px;
  animation: fadeUp 300ms var(--ease) both;
}

/* 统计卡片 */
.cards {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
}

@media (max-width: 1180px) {
  .cards {
    grid-template-columns: repeat(2, 1fr);
  }
}

.card {
  padding: 17px 18px;
  border-radius: var(--r-lg);
  background: linear-gradient(160deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.018));
  border: 1px solid var(--line);
  transition: all var(--dur) var(--ease);
  position: relative;
  overflow: hidden;
}

.card::after {
  content: "";
  position: absolute;
  top: -40px;
  right: -40px;
  width: 120px;
  height: 120px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 255, 255, 0.05), transparent 68%);
  pointer-events: none;
}

.card:hover {
  border-color: var(--line-2);
  transform: translateY(-2px);
}

.card.accent {
  border-color: var(--accent-line);
  background: linear-gradient(160deg, rgba(69, 214, 160, 0.16), rgba(69, 214, 160, 0.04));
}

.card.accent::after {
  background: radial-gradient(circle, rgba(54, 245, 186, 0.18), transparent 68%);
}

.card-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.card-ico {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--r-xs);
  background: var(--bg-surface-2);
  color: var(--text-2);
  flex: none;
}

.card.accent .card-ico {
  background: var(--accent-soft-2);
  color: var(--accent-bright);
}

.card-label {
  font-size: 12.5px;
  color: var(--text-3);
  font-weight: 500;
}

.card-value {
  font-size: 27px;
  font-weight: 650;
  line-height: 1.1;
  letter-spacing: -0.02em;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.card.accent .card-value {
  color: var(--accent-bright);
}

.card-value i {
  font-size: 12.5px;
  font-style: normal;
  font-weight: 500;
  color: var(--text-4);
  margin-left: 4px;
}

.card-hint {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-4);
}

/* 两列 */
.cols {
  display: grid;
  grid-template-columns: 1.35fr 1fr;
  gap: 14px;
}

@media (max-width: 1080px) {
  .cols {
    grid-template-columns: 1fr;
  }
}

/* 分类条 */
.bars {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.bar-row {
  display: grid;
  grid-template-columns: 52px 1fr 62px;
  align-items: center;
  gap: 11px;
}

.bar-name {
  font-size: 12.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bar-track {
  height: 7px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
  transition: width 420ms var(--ease);
}

.bar-on {
  height: 100%;
  border-radius: var(--r-full);
  background: linear-gradient(90deg, var(--accent-deep), var(--accent-bright));
}

.bar-num {
  font-size: 11.5px;
  color: var(--text-3);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

/* 体检 */
.checks {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.checks li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 11px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
}

.chk {
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--accent-soft-2);
  color: var(--accent-bright);
  flex: none;
  margin-top: 1px;
}

.checks li.bad .chk {
  background: var(--warn-bg);
  color: var(--warn);
}

.chk-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.chk-text b {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-1);
}

.chk-text span {
  font-size: 11.5px;
  color: var(--text-4);
  line-height: 1.5;
}

/* 排行 */
.rank {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rank li {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 8px 10px;
  border-radius: var(--r-md);
  cursor: pointer;
  transition: background var(--dur) var(--ease);
}

.rank li:hover {
  background: var(--bg-hover);
}

.rank-no {
  width: 18px;
  font-size: 11px;
  color: var(--text-4);
  text-align: center;
  flex: none;
}

.rank-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-4);
  flex: none;
}

.rank-dot.on {
  background: var(--accent-bright);
  box-shadow: 0 0 8px var(--accent-glow);
}

.rank-main {
  flex: 1;
  min-width: 0;
}

.rank-name {
  font-size: 12.5px;
  color: var(--text-1);
}

.rank-sub {
  font-size: 10.5px;
  color: var(--text-4);
  margin-top: 1px;
}

.rank-size {
  font-size: 11.5px;
  color: var(--text-3);
  flex: none;
}
</style>
