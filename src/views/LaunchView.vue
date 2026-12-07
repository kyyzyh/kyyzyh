<script setup lang="ts">
/*
 * 启动页：启动前自检 + 启动游戏 + 日志诊断。
 *
 * 这是「装好 mod 之后」的最后一环，也是出问题时的第一现场：
 * - 上半部分是启动入口，点之前先跑自检，把高危冲突、缺前置、mod 过多拦下来；
 * - 下半部分是日志诊断，游戏崩了或 mod 不生效时直接看这里。
 */
import { computed, onMounted } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes } from "../format";

const s = useStore();

const check = computed(() => s.preflight.value);
const log = computed(() => s.logReport.value);

const logErrors = computed(() => (log.value?.issues ?? []).filter((i) => i.level === "error"));
const logWarns = computed(() => (log.value?.issues ?? []).filter((i) => i.level === "warn"));

/** 日志里加载了但本地库没有的 mod（可能已被删除或改名） */
const missingMods = computed(() => {
  const loaded = new Set(log.value?.loadedMods ?? []);
  const local = new Set(s.mods.value.map((m) => m.folderName));
  return [...loaded].filter((x) => !local.has(x));
});

/** 本地启用了但日志里没加载的 mod（说明游戏没读到） */
const notLoaded = computed(() => {
  const loaded = new Set(log.value?.loadedMods ?? []);
  return s.mods.value.filter((m) => m.enabled && !loaded.has(m.folderName));
});

function fmtTime(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

const LEVEL_LABEL: Record<string, string> = { error: "错误", warn: "警告", info: "提示" };

onMounted(async () => {
  await s.runPreflight();
  if (!s.logReport.value) await s.diagnoseLog();
});
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Play"
      title="启动游戏"
      :sub="`当前启用 ${s.stats.value.on} 个 mod · 占用 ${formatBytes(s.stats.value.size)}`"
    >
      <template #actions>
        <button class="btn ghost" :disabled="s.preflightLoading.value" @click="s.runPreflight()">
          <Icon name="refresh" :size="15" />重新检查
        </button>
        <button class="btn primary" :disabled="s.launching.value" @click="s.launchGame()">
          <Icon name="gamepad" :size="15" />
          {{ s.launching.value ? "启动中…" : "启动游戏" }}
        </button>
      </template>
    </PageHead>

    <!-- 未配置游戏目录 -->
    <section v-if="!s.config.value.gamePath" class="empty glass">
      <span class="empty-ico"><Icon name="gamepad" :size="28" /></span>
      <h3>还没有设置游戏目录</h3>
      <p>到「设置」里选择鬼谷八荒的游戏根目录后，这里就能启动游戏并做启动前检查。</p>
      <button class="btn primary" @click="s.navigate('settings')">
        <Icon name="folder" :size="15" />去设置
      </button>
    </section>

    <template v-else>
      <!-- 预检结果 -->
      <section class="pre-card glass" :class="{ bad: check && !check.ok }">
        <div class="pre-head">
          <span class="pre-ico" :class="check && !check.ok ? 'bad' : 'good'">
            <Icon :name="check && !check.ok ? 'alert' : 'check'" :size="18" />
          </span>
          <div class="pre-text">
            <h3>{{ s.preflightLoading.value ? "正在检查…" : (check?.summary ?? "尚未检查") }}</h3>
            <p class="mono ellipsis">{{ check?.exePath || "未找到游戏可执行文件" }}</p>
          </div>
          <div class="pre-stats">
            <div class="ps">
              <p class="ps-v mono">{{ check?.enabledCount ?? 0 }}</p>
              <p class="ps-l">已启用</p>
            </div>
          </div>
        </div>

        <ul v-if="check?.issues.length" class="issue-list">
          <li v-for="(it, i) in check.issues" :key="i" class="issue" :class="it.level">
            <span class="i-tag">{{ it.level === "block" ? "阻断" : "提示" }}</span>
            <div class="i-body">
              <p class="i-title">{{ it.title }}</p>
              <p class="i-detail">{{ it.detail }}</p>
            </div>
          </li>
        </ul>

        <div v-else-if="!s.preflightLoading.value" class="pre-clean">
          <Icon name="check" :size="14" />
          <span>没有发现问题，可以放心启动。</span>
        </div>
      </section>

      <!-- 日志诊断 -->
      <section class="log-card glass">
        <div class="log-head">
          <span class="log-ico"><Icon name="list" :size="16" /></span>
          <div class="log-text">
            <h3>游戏日志诊断</h3>
            <p v-if="log?.path" class="mono ellipsis">
              {{ log.path }} · {{ formatBytes(log.sizeBytes) }} · {{ fmtTime(log.mtimeMs) }}
            </p>
            <p v-else class="muted">还没有找到游戏日志，先启动一次游戏就会生成。</p>
          </div>
          <div class="log-acts">
            <button class="btn xs ghost" :disabled="s.logLoading.value" @click="s.diagnoseLog()">
              <Icon name="refresh" :size="12" />{{ s.logLoading.value ? "解析中…" : "重新解析" }}
            </button>
            <button class="btn xs ghost" :disabled="!log?.path" @click="s.revealLog()">
              <Icon name="folder" :size="12" />定位文件
            </button>
          </div>
        </div>

        <div v-if="log?.path" class="log-body">
          <!-- 概要 -->
          <div class="log-stats">
            <div class="ls">
              <p class="ls-v mono">{{ log.loadedMods.length }}</p>
              <p class="ls-l">游戏已加载</p>
            </div>
            <div class="ls">
              <p class="ls-v mono err">{{ logErrors.length }}</p>
              <p class="ls-l">错误</p>
            </div>
            <div class="ls">
              <p class="ls-v mono warn">{{ logWarns.length }}</p>
              <p class="ls-l">警告</p>
            </div>
            <div class="ls">
              <p class="ls-v mono">{{ log.lineCount.toLocaleString() }}</p>
              <p class="ls-l">日志行数</p>
            </div>
          </div>

          <p v-if="log.truncated" class="trunc-note">
            日志较大，只解析了最后 {{ formatBytes(log.sizeBytes) }} 中的 8 MB 内容（崩溃信息总在末尾，不影响判断）。
          </p>

          <!-- 问题列表 -->
          <div v-if="log.issues.length" class="issues">
            <div v-for="(it, i) in log.issues" :key="i" class="issue-row" :class="it.level">
              <span class="lv">{{ LEVEL_LABEL[it.level] }}</span>
              <div class="ir-body">
                <p class="ir-title">
                  {{ it.title }}
                  <span v-if="it.folderName" class="ir-mod mono">{{ it.folderName }}</span>
                </p>
                <p class="ir-detail mono">{{ it.detail }}</p>
              </div>
              <span class="ir-line mono">L{{ it.line }}</span>
            </div>
          </div>
          <div v-else class="log-clean">
            <Icon name="check" :size="14" />
            <span>日志里没有发现异常。mod 加载正常。</span>
          </div>

          <!-- 对照：日志 vs 本地 -->
          <div v-if="notLoaded.length" class="diff-block">
            <h4><Icon name="alert" :size="13" />已启用但日志中没有加载记录（{{ notLoaded.length }}）</h4>
            <p class="diff-note">
              这些 mod 在管理器里是启用状态，但游戏日志里没有它们的加载记录。可能是游戏启动后你才启用的，
              或者游戏没识别到它们。
            </p>
            <div class="diff-chips">
              <button
                v-for="m in notLoaded.slice(0, 30)"
                :key="m.folderName"
                class="chip-btn"
                @click="s.openDetail(m)"
              >
                {{ m.displayName }}
              </button>
            </div>
          </div>

          <div v-if="missingMods.length" class="diff-block">
            <h4><Icon name="alert" :size="13" />日志加载了但本地已不存在（{{ missingMods.length }}）</h4>
            <p class="diff-note">游戏启动时这些 mod 还在，现在已被删除或改名。</p>
            <div class="diff-chips">
              <span v-for="b in missingMods.slice(0, 30)" :key="b" class="chip-btn muted mono">{{ b }}</span>
            </div>
          </div>
        </div>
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

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 48px 24px;
  text-align: center;
}

.empty-ico {
  width: 54px;
  height: 54px;
  display: grid;
  place-items: center;
  border-radius: var(--r-lg);
  background: var(--bg-surface-2);
  color: var(--text-4);
}

.empty h3 {
  font-size: 14.5px;
  font-weight: 600;
  color: var(--text-2);
}

.empty p {
  font-size: 12px;
  color: var(--text-4);
  line-height: 1.7;
  max-width: 420px;
}

/* ---- 预检 ---- */
.pre-card {
  padding: 15px 17px;
}

.pre-card.bad {
  border-color: rgba(255, 107, 107, 0.35);
}

.pre-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.pre-ico {
  width: 38px;
  height: 38px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 11px;
}

.pre-ico.good {
  background: rgba(69, 214, 160, 0.12);
  color: var(--accent-bright);
}

.pre-ico.bad {
  background: rgba(255, 107, 107, 0.12);
  color: var(--danger);
}

.pre-text {
  flex: 1;
  min-width: 0;
}

.pre-text h3 {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-1);
}

.pre-text p {
  margin-top: 3px;
  font-size: 10.5px;
  color: var(--text-4);
}

.pre-stats {
  display: flex;
  gap: 16px;
}

.ps-v {
  font-size: 18px;
  font-weight: 650;
  color: var(--text-1);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ps-l {
  font-size: 10px;
  color: var(--text-4);
  text-align: right;
}

.issue-list {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  list-style: none;
}

.issue {
  display: flex;
  gap: 9px;
  padding: 9px 11px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.2);
  border-left: 2px solid var(--line);
}

.issue.warn {
  border-left-color: var(--warn);
}

.issue.block {
  border-left-color: var(--danger);
}

.i-tag {
  flex: none;
  font-size: 9.5px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-3);
  align-self: flex-start;
  margin-top: 1px;
}

.issue.block .i-tag {
  background: rgba(255, 107, 107, 0.14);
  color: var(--danger);
}

.issue.warn .i-tag {
  background: rgba(255, 197, 92, 0.14);
  color: var(--warn);
}

.i-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
}

.i-detail {
  margin-top: 3px;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.6;
}

.pre-clean,
.log-clean {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: rgba(69, 214, 160, 0.07);
  color: var(--accent-bright);
  font-size: 11.5px;
}

/* ---- 日志 ---- */
.log-card {
  padding: 15px 17px;
}

.log-head {
  display: flex;
  align-items: center;
  gap: 11px;
}

.log-ico {
  width: 34px;
  height: 34px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: var(--bg-surface-2);
  color: var(--text-3);
}

.log-text {
  flex: 1;
  min-width: 0;
}

.log-text h3 {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.log-text p {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-4);
}

.log-text p.muted {
  color: var(--text-4);
}

.log-acts {
  display: flex;
  gap: 6px;
  flex: none;
}

.log-body {
  margin-top: 13px;
}

.log-stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.ls {
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
}

.ls-v {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.ls-v.err {
  color: var(--danger);
}

.ls-v.warn {
  color: var(--warn);
}

.ls-l {
  margin-top: 2px;
  font-size: 10px;
  color: var(--text-4);
}

.trunc-note {
  margin-top: 9px;
  font-size: 10.5px;
  color: var(--text-4);
  line-height: 1.6;
}

.issues {
  margin-top: 11px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.issue-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px 11px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.2);
  border-left: 2px solid var(--line);
}

.issue-row.error {
  border-left-color: var(--danger);
}

.issue-row.warn {
  border-left-color: var(--warn);
}

.issue-row.info {
  border-left-color: var(--text-4);
}

.lv {
  flex: none;
  font-size: 9.5px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-3);
  margin-top: 1px;
}

.issue-row.error .lv {
  background: rgba(255, 107, 107, 0.14);
  color: var(--danger);
}

.issue-row.warn .lv {
  background: rgba(255, 197, 92, 0.14);
  color: var(--warn);
}

.ir-body {
  flex: 1;
  min-width: 0;
}

.ir-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-1);
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.ir-mod {
  font-size: 10px;
  font-weight: 500;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-3);
}

.ir-detail {
  margin-top: 3px;
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.55;
  word-break: break-all;
}

.ir-line {
  flex: none;
  font-size: 10px;
  color: var(--text-4);
  margin-top: 2px;
}

.diff-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.diff-block h4 {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--warn);
}

.diff-note {
  margin-top: 4px;
  font-size: 10.5px;
  color: var(--text-4);
  line-height: 1.6;
}

.diff-chips {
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
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chip-btn:hover {
  border-color: var(--accent-dim);
  color: var(--text-1);
}

.chip-btn.muted {
  color: var(--text-4);
  cursor: default;
}

@media (max-width: 760px) {
  .log-stats {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
