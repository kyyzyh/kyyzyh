<script setup lang="ts">
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatRelative } from "../format";

const s = useStore();

function countOn(name: string): number {
  const list = s.profiles.value[name] ?? [];
  return list.length;
}
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Profiles"
      title="配置档案"
      sub="把当前这套启用方案存成档案。想换玩法时一键切换，不必手动一个个开关。"
    >
      <template #actions>
        <div class="field" style="width: 220px">
          <Icon name="tag" :size="14" />
          <input v-model="s.newProfileName.value" placeholder="档案名称，如：剧情党" spellcheck="false" @keyup.enter="s.saveProfile()" />
        </div>
        <button class="btn primary" :disabled="s.busy.value || !s.newProfileName.value.trim()" @click="s.saveProfile()">
          <Icon name="save" :size="15" />保存当前状态
        </button>
      </template>
    </PageHead>

    <div v-if="s.profileNames.value.length === 0" class="empty glass-panel">
      <span class="empty-ico"><Icon name="layers" :size="30" /></span>
      <p class="empty-title">还没有任何档案</p>
      <p class="empty-desc">
        在上方输入一个名字并点「保存当前状态」，就会把现在的启用组合记录下来。
        之后无论怎么折腾，都能一键回到这个状态。
      </p>
    </div>

    <div v-else class="grid">
      <article
        v-for="name in s.profileNames.value"
        :key="name"
        class="card"
        :class="{ active: s.activeProfile.value === name }"
      >
        <header class="c-head">
          <span class="c-ico"><Icon name="layers" :size="16" /></span>
          <div class="c-title">
            <h3 class="ellipsis">{{ name }}</h3>
            <p class="mono">{{ countOn(name) }} 个 mod 启用</p>
          </div>
          <span v-if="s.activeProfile.value === name" class="badge on">当前</span>
        </header>

        <div class="c-bar">
          <div
            class="c-fill"
            :style="{ width: `${s.stats.value.total ? Math.min(100, (countOn(name) / s.stats.value.total) * 100) : 0}%` }"
          />
        </div>

        <footer class="c-foot">
          <button class="btn xs primary" :disabled="s.busy.value" @click="s.applyProfile(name)">
            <Icon name="check" :size="12" />应用
          </button>
          <button class="btn xs ghost" @click="s.openExport(name)">
            <Icon name="upload" :size="12" />导出
          </button>
          <button class="btn xs ghost" :disabled="s.busy.value" @click="s.removeProfile(name)">
            <Icon name="trash" :size="12" />删除
          </button>
        </footer>
      </article>
    </div>

    <section class="panel tip-panel">
      <div class="panel-title"><span class="ico"><Icon name="info" :size="14" /></span>关于档案</div>
      <ul class="tips">
        <li>档案只记录「哪些 mod 启用」以及它们的顺序，不复制任何文件。</li>
        <li>应用档案时，多出来的 mod 会被禁用，缺少的会被启用，整个过程只是移动文件夹。</li>
        <li>如果两个档案的差异很大，切换会花一些时间，属正常现象。</li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.view {
  display: flex;
  flex-direction: column;
  gap: 15px;
  animation: fadeUp 300ms var(--ease) both;
}

.glass-panel {
  border-radius: var(--r-xl);
  background: var(--bg-surface);
  border: 1px solid var(--line);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(268px, 1fr));
  gap: 13px;
}

.card {
  padding: 16px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 12px;
  transition: all var(--dur) var(--ease);
}

.card:hover {
  border-color: var(--line-2);
  background: var(--bg-surface-2);
}

.card.active {
  border-color: var(--accent-line);
  background: linear-gradient(160deg, var(--accent-soft), rgba(69, 214, 160, 0.03));
}

.c-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.c-ico {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  background: var(--bg-surface-2);
  color: var(--text-2);
  flex: none;
}

.card.active .c-ico {
  background: var(--accent-soft-2);
  color: var(--accent-bright);
}

.c-title {
  flex: 1;
  min-width: 0;
}

.c-title h3 {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-1);
}

.c-title p {
  font-size: 10.5px;
  color: var(--text-4);
  margin-top: 1px;
}

.c-bar {
  height: 5px;
  border-radius: var(--r-full);
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.c-fill {
  height: 100%;
  border-radius: var(--r-full);
  background: linear-gradient(90deg, var(--accent-deep), var(--accent-bright));
  transition: width 380ms var(--ease);
}

.c-foot {
  display: flex;
  gap: 7px;
}

.tip-panel {
  margin-top: 4px;
}

.tips {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-left: 2px;
}

.tips li {
  position: relative;
  padding-left: 15px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-3);
}

.tips li::before {
  content: "";
  position: absolute;
  left: 2px;
  top: 8px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--accent);
}
</style>
