<script setup lang="ts">
import { computed } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes } from "../format";
import type { OrderMode } from "../types/global";

const s = useStore();

const orderModes: Array<{ value: OrderMode; label: string; desc: string }> = [
  {
    value: "none",
    label: "仅记录顺序",
    desc: "顺序只保存在管理器里，不改动游戏目录中的文件夹名。最安全，但游戏内加载顺序不会变。"
  },
  {
    value: "prefix",
    label: "重命名加序号",
    desc: "给已启用的 mod 文件夹加上 NNNN_ 前缀，游戏按序号从小到大加载。会真实改动文件夹名。"
  }
];
</script>

<template>
  <div class="view">
    <PageHead eyebrow="Settings" title="设置" sub="游戏目录、加载顺序与工具信息" />

    <!-- 游戏目录 -->
    <section class="panel">
      <div class="panel-head">
        <div class="panel-title"><span class="ico"><Icon name="gamepad" :size="14" /></span>游戏目录</div>
        <span class="badge" :class="s.dirCheck.value?.ok ? 'on' : 'off'">
          {{ s.dirCheck.value?.ok ? "已连接" : "未连接" }}
        </span>
      </div>

      <div class="path-box">
        <p class="path mono selectable">{{ s.config.value.gamePath || "尚未设置" }}</p>
        <button class="btn sm ghost" :disabled="s.busy.value" @click="s.chooseGameDir()">
          <Icon name="folder" :size="13" />更改
        </button>
      </div>

      <div v-if="s.dirCheck.value" class="check-grid">
        <div class="chk" :class="{ ok: s.dirCheck.value.hasModExportData }">
          <Icon :name="s.dirCheck.value.hasModExportData ? 'check' : 'close'" :size="12" />
          <span>ModExportData 目录</span>
        </div>
        <div class="chk" :class="{ ok: s.dirCheck.value.executables.length > 0 }">
          <Icon :name="s.dirCheck.value.executables.length > 0 ? 'check' : 'close'" :size="12" />
          <span>游戏可执行文件</span>
        </div>
        <div class="chk ok">
          <Icon name="check" :size="12" />
          <span>{{ s.dirCheck.value.modCount }} 个 mod 在游戏目录</span>
        </div>
      </div>

      <div class="sub-row">
        <div class="sub-item">
          <span class="lb">Mod 库位置</span>
          <p class="val mono selectable">{{ s.config.value.libraryPath || "—" }}</p>
        </div>
        <button class="btn xs ghost" :disabled="!s.config.value.libraryPath" @click="s.openFolder(s.config.value.libraryPath)">
          <Icon name="folder" :size="12" />打开
        </button>
      </div>

      <div v-if="s.config.value.gamePath && /[\u4e00-\u9fa5]/.test(s.config.value.gamePath)" class="warn-box">
        <Icon name="alert" :size="14" />
        <span>游戏路径包含中文。部分 mod 对中文路径敏感，若出现加载异常，可尝试把游戏移到纯英文路径。</span>
      </div>
    </section>

    <!-- 加载顺序 -->
    <section class="panel">
      <div class="panel-head">
        <div class="panel-title"><span class="ico"><Icon name="hash" :size="14" /></span>加载顺序</div>
      </div>

      <div class="modes">
        <button
          v-for="m in orderModes"
          :key="m.value"
          class="mode"
          :class="{ on: s.config.value.orderMode === m.value }"
          :disabled="s.busy.value"
          @click="s.changeOrderMode(m.value)"
        >
          <span class="mode-radio"><i /></span>
          <div class="mode-text">
            <b>{{ m.label }}</b>
            <p>{{ m.desc }}</p>
          </div>
        </button>
      </div>

      <p class="hint">{{ s.orderModeHint.value }}</p>
    </section>

    <!-- 存储概览 -->
    <section class="panel">
      <div class="panel-head">
        <div class="panel-title"><span class="ico"><Icon name="layers" :size="14" /></span>存储概览</div>
      </div>
      <div class="stat-grid">
        <div class="stat">
          <p class="s-label">Mod 总数</p>
          <p class="s-value mono">{{ s.stats.value.total }}</p>
        </div>
        <div class="stat">
          <p class="s-label">启用 / 禁用</p>
          <p class="s-value mono">{{ s.stats.value.on }} / {{ s.stats.value.off }}</p>
        </div>
        <div class="stat">
          <p class="s-label">占用空间</p>
          <p class="s-value mono">{{ formatBytes(s.stats.value.size) }}</p>
        </div>
        <div class="stat">
          <p class="s-label">文件总数</p>
          <p class="s-value mono">{{ s.stats.value.files.toLocaleString() }}</p>
        </div>
      </div>
    </section>

    <!-- 关于 -->
    <section class="panel">
      <div class="panel-head">
        <div class="panel-title"><span class="ico"><Icon name="info" :size="14" /></span>关于</div>
      </div>
      <div class="about">
        <div class="logo-mark"><Icon name="gamepad" :size="22" /></div>
        <div class="about-text">
          <h3>鬼谷八荒 Mod 管理器</h3>
          <p>版本 2.0.0 · 本地管理 + Steam 创意工坊</p>
          <p class="dim">
            启用 / 禁用通过移动文件夹实现（ModExportData ↔ ModLibrary），不修改 mod 内容。
            所有操作都可在「备份恢复」中回滚。
          </p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: fadeUp 300ms var(--ease) both;
  max-width: 940px;
}

.path-box {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 14px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid var(--line);
}

.path {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-2);
  word-break: break-all;
  line-height: 1.5;
}

.check-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.chk {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--r-full);
  font-size: 11.5px;
  background: var(--danger-bg);
  color: var(--danger);
  border: 1px solid rgba(247, 160, 160, 0.22);
}

.chk.ok {
  background: var(--accent-soft);
  color: var(--accent-bright);
  border-color: var(--accent-line);
}

.sub-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.sub-item {
  flex: 1;
  min-width: 0;
}

.lb {
  font-size: 11.5px;
  color: var(--text-4);
}

.val {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-3);
  word-break: break-all;
}

.warn-box {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 13px;
  padding: 10px 13px;
  border-radius: var(--r-md);
  background: var(--warn-bg);
  border: 1px solid rgba(245, 183, 66, 0.24);
  color: var(--warn);
  font-size: 11.5px;
  line-height: 1.65;
}

/* 模式 */
.modes {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.mode {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 13px 15px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
  text-align: left;
  transition: all var(--dur) var(--ease);
}

.mode:hover:not(:disabled) {
  border-color: var(--line-2);
  background: rgba(0, 0, 0, 0.26);
}

.mode.on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.mode-radio {
  width: 17px;
  height: 17px;
  margin-top: 2px;
  border-radius: 50%;
  border: 1.5px solid var(--line-3);
  display: grid;
  place-items: center;
  flex: none;
  transition: all var(--dur) var(--ease);
}

.mode.on .mode-radio {
  border-color: var(--accent);
}

.mode.on .mode-radio i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent);
}

.mode-text b {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.mode-text p {
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-4);
}

.hint {
  margin-top: 11px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-4);
  padding-left: 2px;
}

/* 统计 */
.stat-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}

@media (max-width: 760px) {
  .stat-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

.stat {
  padding: 13px 15px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--line);
}

.s-label {
  font-size: 11px;
  color: var(--text-4);
}

.s-value {
  margin-top: 5px;
  font-size: 17px;
  font-weight: 600;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

/* 关于 */
.about {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.logo-mark {
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border-radius: 14px;
  background: linear-gradient(140deg, var(--accent-bright), var(--accent-deep));
  color: var(--on-accent);
  flex: none;
}

.about-text h3 {
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text-1);
}

.about-text p {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-3);
}

.about-text .dim {
  margin-top: 8px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text-4);
}
</style>
