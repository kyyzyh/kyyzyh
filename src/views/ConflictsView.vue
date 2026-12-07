<script setup lang="ts">
/*
 * Mod 冲突检测。
 *
 * 鬼谷八荒会按相对路径合并所有已启用 mod 的 ModExcel / ModRes / ModAssets / ModCode，
 * 同名文件只会加载其中一个 —— 这就是真实冲突。页面把冲突按「表格/代码/资源/素材」
 * 分类，并按严重度排序，让用户优先处理会影响游戏逻辑的那些。
 */
import { computed } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";

const s = useStore();

const report = computed(() => s.conflictReport.value);
const stats = computed(() => s.conflictStats.value);

const KIND_LABEL: Record<string, string> = {
  excel: "表格",
  code: "代码",
  res: "资源",
  asset: "素材",
  other: "其他"
};

const SEV_LABEL: Record<string, string> = {
  high: "高",
  mid: "中",
  low: "低"
};

const FILTERS = [
  { value: "all", label: "全部" },
  { value: "high", label: "高危" },
  { value: "mid", label: "中危" },
  { value: "low", label: "低危" }
] as const;

/** 打开某个冲突 mod 的详情，方便用户直接决定禁用谁 */
function gotoMod(folderName: string): void {
  const mod = s.mods.value.find((m) => m.folderName === folderName);
  if (!mod) return;
  s.openDetail(mod);
}
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Conflicts"
      title="冲突检测"
      :sub="
        report
          ? `扫描了 ${report.scanned} 个已启用 mod，发现 ${stats.total} 组文件冲突，涉及 ${stats.mods} 个 mod`
          : '比较所有已启用 mod 的文件路径，找出会被互相覆盖的文件'
      "
    >
      <template #actions>
        <button class="btn primary" :disabled="s.conflictScanning.value" @click="s.scanConflicts()">
          <Icon name="shield" :size="15" />
          {{ s.conflictScanning.value ? "扫描中…" : "开始检测" }}
        </button>
      </template>
    </PageHead>

    <!-- 未扫描 -->
    <section v-if="!report" class="intro glass">
      <span class="intro-ico"><Icon name="shield" :size="30" /></span>
      <h3>还没有检测过</h3>
      <p>
        游戏会按相对路径合并所有已启用 mod 的 <code class="mono">ModExcel</code> /
        <code class="mono">ModRes</code> / <code class="mono">ModAssets</code> /
        <code class="mono">ModCode</code> 目录，同名文件只会加载其中一个。
      </p>
      <p class="dim">
        常见冲突：多个 mod 都改了 <code class="mono">ModExcel/RoleDress.json</code>，
        或都带了 <code class="mono">ModRes/AssetBundle/AssetBundle.manifest</code>。
        检测只读文件，不会修改任何内容。
      </p>
      <button class="btn primary" :disabled="s.conflictScanning.value" @click="s.scanConflicts()">
        <Icon name="shield" :size="15" />开始检测
      </button>
    </section>

    <template v-else>
      <!-- 严重度统计 -->
      <section class="sev-row">
        <button
          v-for="f in FILTERS"
          :key="f.value"
          class="sev-card"
          :class="[f.value, { on: s.conflictFilter.value === f.value }]"
          @click="s.conflictFilter.value = f.value"
        >
          <p class="sev-label">{{ f.label }}</p>
          <p class="sev-value mono">
            {{ f.value === "all" ? stats.total : f.value === "high" ? stats.high : f.value === "mid" ? stats.mid : stats.low }}
          </p>
        </button>
        <div class="sev-card plain">
          <p class="sev-label">扫描耗时</p>
          <p class="sev-value mono">{{ (report.elapsedMs / 1000).toFixed(2) }}s</p>
        </div>
      </section>

      <!-- 提示 -->
      <div v-if="report.warnings.length" class="warn-list">
        <div v-for="(w, i) in report.warnings" :key="i" class="warn-item">
          <Icon name="alert" :size="14" />
          <span>{{ w }}</span>
        </div>
      </div>

      <!-- 无冲突 -->
      <section v-if="report.groups.length === 0" class="ok-box">
        <Icon name="check" :size="18" />
        <div>
          <b>没有发现文件级冲突</b>
          <p>当前已启用的 {{ report.scanned }} 个 mod 之间没有同名文件互相覆盖。</p>
        </div>
      </section>

      <!-- 冲突列表 -->
      <section v-else class="groups">
        <div v-for="g in s.conflictGroups.value" :key="g.relPath" class="group" :class="g.severity">
          <header class="g-head">
            <span class="sev-tag" :class="g.severity">{{ SEV_LABEL[g.severity] }}</span>
            <span class="kind-tag">{{ KIND_LABEL[g.kind] }}</span>
            <p class="path mono ellipsis" :title="g.relPath">{{ g.relPath }}</p>
            <span class="count mono">{{ g.mods.length }} 个 mod</span>
          </header>
          <div class="g-mods">
            <button
              v-for="m in g.mods"
              :key="m.folderName"
              class="mod-chip"
              :title="`查看 ${m.displayName}`"
              @click="gotoMod(m.folderName)"
            >
              <span class="dot" :class="{ on: m.enabled }" />
              <span class="ellipsis">{{ m.displayName }}</span>
              <span class="mono fid">{{ m.folderName }}</span>
            </button>
          </div>
        </div>

        <p v-if="report.groups.length >= 300" class="trunc">
          冲突组过多，仅显示前 300 组。建议先处理高危项。
        </p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: fadeUp 300ms var(--ease) both;
  max-width: 1080px;
}

.intro {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 46px 26px;
  text-align: center;
}

.intro-ico {
  width: 56px;
  height: 56px;
  display: grid;
  place-items: center;
  border-radius: var(--r-lg);
  background: var(--accent-soft);
  color: var(--accent);
}

.intro h3 {
  font-size: 15px;
  font-weight: 620;
  color: var(--text-1);
}

.intro p {
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--text-3);
  max-width: 560px;
}

.intro p.dim {
  color: var(--text-4);
  font-size: 12px;
}

.intro .btn {
  margin-top: 8px;
}

.sev-row {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 9px;
}

@media (max-width: 820px) {
  .sev-row {
    grid-template-columns: repeat(3, 1fr);
  }
}

.sev-card {
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
  text-align: left;
  transition: all var(--dur) var(--ease);
}

.sev-card:hover {
  border-color: var(--line-2);
}

.sev-card.on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.sev-card.plain {
  cursor: default;
}

.sev-label {
  font-size: 11px;
  color: var(--text-4);
}

.sev-value {
  margin-top: 5px;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.sev-card.high .sev-value {
  color: var(--danger);
}

.sev-card.mid .sev-value {
  color: var(--warn);
}

.sev-card.low .sev-value {
  color: var(--text-2);
}

.warn-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.warn-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 13px;
  border-radius: var(--r-md);
  background: var(--warn-bg);
  border: 1px solid rgba(245, 183, 66, 0.24);
  color: var(--warn);
  font-size: 11.5px;
  line-height: 1.65;
}

.ok-box {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 16px 18px;
  border-radius: var(--r-lg);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent-bright);
}

.ok-box b {
  font-size: 13.5px;
  font-weight: 620;
}

.ok-box p {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-3);
}

.groups {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.group {
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.022);
  border: 1px solid var(--line);
  overflow: hidden;
}

.group.high {
  border-color: rgba(247, 160, 160, 0.22);
}

.g-head {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 12px;
  background: rgba(0, 0, 0, 0.16);
}

.sev-tag {
  flex: none;
  height: 19px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-xs);
  font-size: 10.5px;
  font-weight: 600;
  background: var(--bg-surface-2);
  color: var(--text-3);
}

.sev-tag.high {
  background: var(--danger-bg);
  color: var(--danger);
}

.sev-tag.mid {
  background: var(--warn-bg);
  color: var(--warn);
}

.kind-tag {
  flex: none;
  height: 19px;
  padding: 0 7px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-xs);
  font-size: 10.5px;
  background: var(--bg-surface-2);
  color: var(--text-3);
}

.path {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-1);
}

.count {
  flex: none;
  font-size: 11px;
  color: var(--text-4);
}

.g-mods {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 9px 12px 11px;
}

.mod-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 320px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--r-full);
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  font-size: 11.5px;
  color: var(--text-2);
  transition: all var(--dur) var(--ease);
}

.mod-chip:hover {
  border-color: var(--accent-line);
  color: var(--text-1);
}

.mod-chip .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-4);
  flex: none;
}

.mod-chip .dot.on {
  background: var(--accent);
}

.mod-chip .fid {
  font-size: 10px;
  color: var(--text-4);
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trunc {
  font-size: 11.5px;
  color: var(--text-4);
  padding: 8px 2px;
}
</style>
