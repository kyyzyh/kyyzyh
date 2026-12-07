<script setup lang="ts">
/*
 * 检查中心：依赖检查 / 健康检查 / 反向文件搜索。
 *
 * 这三件事的共同点是「回答一个具体问题」：
 * - 依赖：我启用的 mod 缺不缺前置？
 * - 健康：我的 mod 库里有没有明显坏掉的东西？
 * - 文件：改了某个文件的都有谁？
 *
 * 因此做成同一页的三个页签，而不是三个独立页面 —— 它们都是「排查」动作。
 */
import { computed, onMounted, ref } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes } from "../format";

const s = useStore();

const tab = ref<"deps" | "health" | "files">("deps");

const dep = computed(() => s.depReport.value);
const hp = computed(() => s.healthReport.value);
const fsr = computed(() => s.fileSearchReport.value);

const depErrors = computed(() => (dep.value?.issues ?? []).filter((i) => i.level === "error"));

const scoreClass = computed(() => {
  const v = hp.value?.score ?? 100;
  if (v >= 85) return "good";
  if (v >= 60) return "mid";
  return "bad";
});

const LEVEL_LABEL: Record<string, string> = { error: "错误", warn: "警告", info: "提示" };

const HEALTH_KIND_LABEL: Record<string, string> = {
  "no-cache": "缺 cache",
  "no-preview": "缺预览",
  big: "体积大",
  empty: "几乎为空",
  orphan: "孤立残留",
  duplicate: "同名重复",
  "many-files": "文件过多"
};

async function switchTab(k: "deps" | "health" | "files"): Promise<void> {
  tab.value = k;
  if (k === "deps" && !dep.value) await s.checkDependencies();
  if (k === "health" && !hp.value) await s.checkHealth();
}

onMounted(async () => {
  await s.checkDependencies();
});
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Inspect"
      title="检查中心"
      sub="依赖、健康、文件占用三类排查，都在这里。"
    >
      <template #actions>
        <button
          v-if="tab === 'deps'"
          class="btn ghost"
          :disabled="s.depLoading.value"
          @click="s.checkDependencies()"
        >
          <Icon name="refresh" :size="15" />{{ s.depLoading.value ? "检查中…" : "重新检查" }}
        </button>
        <button
          v-else-if="tab === 'health'"
          class="btn ghost"
          :disabled="s.healthLoading.value"
          @click="s.checkHealth()"
        >
          <Icon name="refresh" :size="15" />{{ s.healthLoading.value ? "检查中…" : "重新检查" }}
        </button>
      </template>
    </PageHead>

    <div class="segmented tabs">
      <button :class="{ on: tab === 'deps' }" @click="switchTab('deps')">
        <Icon name="link" :size="13" />前置依赖
        <span v-if="depErrors.length" class="cnt bad mono">{{ depErrors.length }}</span>
      </button>
      <button :class="{ on: tab === 'health' }" @click="switchTab('health')">
        <Icon name="shield" :size="13" />Mod 健康
        <span v-if="hp" class="cnt mono">{{ hp.score }}</span>
      </button>
      <button :class="{ on: tab === 'files' }" @click="switchTab('files')">
        <Icon name="search" :size="13" />文件反查
      </button>
    </div>

    <!-- ===== 依赖检查 ===== -->
    <template v-if="tab === 'deps'">
      <section v-if="s.depLoading.value" class="loading glass">
        <span class="spin" /><span>正在分析依赖关系…</span>
      </section>

      <template v-else-if="dep">
        <section class="sum-card glass" :class="{ bad: !dep.hasFramework && dep.issues.length > 0 }">
          <div class="sc-head">
            <span class="sc-ico" :class="dep.hasFramework ? 'good' : 'bad'">
              <Icon :name="dep.hasFramework ? 'check' : 'alert'" :size="18" />
            </span>
            <div class="sc-text">
              <h3>
                {{ dep.hasFramework ? `已启用 ${dep.frameworks.length} 个前置框架` : "没有启用任何前置框架" }}
              </h3>
              <p>{{ dep.hasFramework ? "多数 mod 依赖框架才能生效，当前配置正常。" : "启用中的 mod 可能全部无法生效。" }}</p>
            </div>
          </div>

          <div v-if="dep.frameworks.length" class="fw-list">
            <span v-for="f in dep.frameworks" :key="f.folderName" class="fw-chip">
              <Icon name="box" :size="11" />{{ f.displayName }}
            </span>
          </div>

          <p class="note">
            <Icon name="info" :size="12" />{{ dep.note }}
          </p>
        </section>

        <section v-if="dep.issues.length" class="issues">
          <h4 class="sec-title">受影响（{{ dep.issues.length }}）</h4>
          <div v-for="(it, i) in dep.issues" :key="i" class="issue-row" :class="it.level">
            <span class="lv">{{ LEVEL_LABEL[it.level] }}</span>
            <div class="ir-body">
              <p class="ir-title">{{ it.dependent.displayName }}</p>
              <p class="ir-detail">{{ it.message }}</p>
            </div>
            <button class="btn xs ghost" @click="s.openDetailById(it.dependent.folderName)">查看</button>
          </div>
        </section>

        <section v-else class="clean glass">
          <Icon name="check" :size="15" />
          <span>没有发现依赖问题。</span>
        </section>
      </template>
    </template>

    <!-- ===== 健康检查 ===== -->
    <template v-else-if="tab === 'health'">
      <section v-if="s.healthLoading.value" class="loading glass">
        <span class="spin" /><span>正在检查 mod 健康状况…</span>
      </section>

      <template v-else-if="hp">
        <section class="score-card glass">
          <div class="score-ring" :class="scoreClass">
            <span class="sv mono">{{ hp.score }}</span>
            <span class="sl">健康分</span>
          </div>
          <div class="score-text">
            <h3>
              {{
                hp.score >= 85
                  ? "整体状况良好"
                  : hp.score >= 60
                    ? "有一些需要留意的项"
                    : "存在较多问题"
              }}
            </h3>
            <p>
              共检查 <b class="mono">{{ hp.total }}</b> 个 mod，发现
              <b class="mono">{{ hp.issues.length }}</b> 类问题 · 耗时 {{ hp.elapsedMs }}ms
            </p>
          </div>
        </section>

        <section v-if="hp.issues.length" class="issues">
          <div v-for="(it, i) in hp.issues" :key="i" class="health-block glass">
            <div class="hb-head">
              <span class="lv" :class="it.level">{{ LEVEL_LABEL[it.level] }}</span>
              <span class="hb-kind">{{ HEALTH_KIND_LABEL[it.kind] ?? it.kind }}</span>
              <p class="hb-title">{{ it.title }}</p>
            </div>
            <p class="hb-detail">{{ it.detail }}</p>
            <div class="hb-chips">
              <button
                v-for="m in it.mods.slice(0, 24)"
                :key="m.folderName"
                class="chip-btn"
                :class="{ off: !m.enabled }"
                @click="s.openDetailById(m.folderName)"
              >
                {{ m.displayName }}
              </button>
              <span v-if="it.mods.length > 24" class="more mono">+{{ it.mods.length - 24 }}</span>
            </div>
          </div>
        </section>

        <section v-else class="clean glass">
          <Icon name="check" :size="15" />
          <span>所有 mod 都健康，没有发现异常。</span>
        </section>
      </template>
    </template>

    <!-- ===== 文件反查 ===== -->
    <template v-else>
      <section class="search-card glass">
        <div class="field search">
          <Icon name="search" :size="15" />
          <input
            v-model="s.fileSearchQuery.value"
            placeholder="输入文件名或路径片段，如 RoleDress.json、AssetBundle"
            spellcheck="false"
            @keyup.enter="s.searchFiles()"
          />
          <button v-if="s.fileSearchQuery.value" class="clear" @click="s.fileSearchQuery.value = ''">
            <Icon name="close" :size="12" />
          </button>
        </div>
        <button class="btn primary" :disabled="s.fileSearchLoading.value" @click="s.searchFiles()">
          <Icon name="search" :size="15" />{{ s.fileSearchLoading.value ? "搜索中…" : "搜索" }}
        </button>
      </section>

      <p class="hint">
        在已启用的 mod 里反查包含该文件的 mod。用来确认「我改的这个文件到底被谁覆盖了」。
      </p>

      <template v-if="fsr">
        <div class="fs-sum">
          命中 <b class="mono">{{ fsr.hits.length }}</b> 个文件 · 扫描
          <b class="mono">{{ fsr.scanned }}</b> 个 mod · 耗时 {{ fsr.elapsedMs }}ms
        </div>

        <section v-if="fsr.hits.length === 0" class="clean glass">
          <Icon name="info" :size="15" />
          <span>没有找到匹配的文件。换个关键词试试，或确认相关 mod 已启用。</span>
        </section>

        <section v-else class="hits">
          <div v-for="h in fsr.hits" :key="h.relPath" class="hit">
            <div class="h-head">
              <p class="h-path mono ellipsis" :title="h.relPath">{{ h.relPath }}</p>
              <span class="h-count mono" :class="{ multi: h.mods.length > 1 }">
                {{ h.mods.length }} 个 mod
              </span>
            </div>
            <div class="h-chips">
              <button
                v-for="m in h.mods"
                :key="m.folderName"
                class="chip-btn"
                @click="s.openDetailById(m.folderName)"
              >
                {{ m.displayName }}
              </button>
            </div>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 13px;
  animation: fadeUp 300ms var(--ease) both;
  max-width: 1080px;
}

.tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tabs .cnt {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-4);
}

.tabs .cnt.bad {
  background: rgba(255, 107, 107, 0.16);
  color: var(--danger);
}

.loading {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 26px;
  font-size: 12px;
  color: var(--text-3);
}

.spin {
  width: 13px;
  height: 13px;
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

/* ---- 依赖 ---- */
.sum-card {
  padding: 15px 17px;
}

.sum-card.bad {
  border-color: rgba(255, 107, 107, 0.3);
}

.sc-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.sc-ico {
  width: 38px;
  height: 38px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 11px;
}

.sc-ico.good {
  background: rgba(69, 214, 160, 0.12);
  color: var(--accent-bright);
}

.sc-ico.bad {
  background: rgba(255, 107, 107, 0.12);
  color: var(--danger);
}

.sc-text h3 {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-1);
}

.sc-text p {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.6;
}

.fw-list {
  margin-top: 12px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.fw-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  padding: 3px 8px;
  border-radius: 6px;
  background: rgba(69, 214, 160, 0.09);
  border: 1px solid rgba(69, 214, 160, 0.22);
  color: var(--accent-bright);
}

.note {
  margin-top: 12px;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-4);
  line-height: 1.65;
}

.sec-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-3);
  margin-bottom: 7px;
}

.issues {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.issue-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--line);
  border-left: 2px solid var(--line);
}

.issue-row.error {
  border-left-color: var(--danger);
}

.issue-row.warn {
  border-left-color: var(--warn);
}

.lv {
  flex: none;
  font-size: 9.5px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-3);
}

.lv.error {
  background: rgba(255, 107, 107, 0.14);
  color: var(--danger);
}

.lv.warn {
  background: rgba(255, 197, 92, 0.14);
  color: var(--warn);
}

.lv.info {
  background: var(--bg-surface-2);
  color: var(--text-3);
}

.ir-body {
  flex: 1;
  min-width: 0;
}

.ir-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
}

.ir-detail {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.55;
}

.clean {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 18px;
  font-size: 12px;
  color: var(--accent-bright);
}

/* ---- 健康 ---- */
.score-card {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 18px 20px;
}

.score-ring {
  width: 74px;
  height: 74px;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  border: 3px solid var(--line);
}

.score-ring.good {
  border-color: var(--accent);
}

.score-ring.mid {
  border-color: var(--warn);
}

.score-ring.bad {
  border-color: var(--danger);
}

.sv {
  font-size: 21px;
  font-weight: 700;
  color: var(--text-1);
  line-height: 1;
}

.sl {
  margin-top: 2px;
  font-size: 9.5px;
  color: var(--text-4);
}

.score-text h3 {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
}

.score-text p {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-3);
}

.score-text b {
  color: var(--text-1);
}

.health-block {
  padding: 12px 14px;
}

.hb-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.hb-kind {
  font-size: 9.5px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-4);
}

.hb-title {
  flex: 1;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
}

.hb-detail {
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.6;
}

.hb-chips {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.chip-btn {
  font-size: 10.5px;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--bg-surface-2);
  border: 1px solid var(--line);
  color: var(--text-2);
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chip-btn:hover {
  border-color: var(--accent-dim);
  color: var(--text-1);
}

.chip-btn.off {
  opacity: 0.55;
}

.more {
  font-size: 10px;
  color: var(--text-4);
  align-self: center;
}

/* ---- 文件反查 ---- */
.search-card {
  display: flex;
  gap: 10px;
  padding: 13px 15px;
}

.search-card .field {
  flex: 1;
}

.hint {
  font-size: 10.5px;
  color: var(--text-4);
  line-height: 1.6;
}

.fs-sum {
  font-size: 11px;
  color: var(--text-3);
}

.fs-sum b {
  color: var(--text-1);
}

.hits {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.hit {
  padding: 9px 12px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
}

.h-head {
  display: flex;
  align-items: center;
  gap: 9px;
}

.h-path {
  flex: 1;
  font-size: 11px;
  color: var(--text-1);
}

.h-count {
  flex: none;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-4);
}

.h-count.multi {
  background: rgba(255, 197, 92, 0.14);
  color: var(--warn);
}

.h-chips {
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
</style>
