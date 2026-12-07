<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useStore } from "../store";
import PageHead from "../components/PageHead.vue";
import Icon from "../components/Icon.vue";
import { formatBytes, formatTime } from "../format";

const s = useStore();

/** 备份对象：mod 目录 / 游戏存档 */
const kind = ref<"mod" | "save">("mod");
const saveLabel = ref("");

function switchKind(k: "mod" | "save"): void {
  kind.value = k;
  if (k === "save") void s.loadSaveSnapshots();
}

async function doCreateSnapshot(): Promise<void> {
  await s.createSaveSnapshot(saveLabel.value);
  saveLabel.value = "";
}

const snapshots = computed(() => s.saveSnapshots.value);

onMounted(() => {
  if (kind.value === "save") void s.loadSaveSnapshots();
});
</script>

<template>
  <div class="view">
    <PageHead
      eyebrow="Backup"
      title="备份恢复"
      :sub="
        kind === 'mod'
          ? '改动前留一份快照。出问题时回滚到任意一个时间点，比重新装一遍省事得多。'
          : '游戏存档快照。装了新 mod 把档玩坏了，可以回到之前的状态。'
      "
    >
      <template #actions>
        <template v-if="kind === 'mod'">
          <div class="field" style="width: 200px">
            <Icon name="tag" :size="14" />
            <input v-model="s.backupLabel.value" placeholder="备注（可选）" spellcheck="false" />
          </div>
          <button class="btn ghost" :disabled="s.busy.value" @click="s.createBackup('state')">
            <Icon name="save" :size="15" />仅状态
          </button>
          <button class="btn primary" :disabled="s.busy.value" @click="s.createBackup('full')">
            <Icon name="shield" :size="15" />完整备份
          </button>
        </template>
        <template v-else>
          <div class="field" style="width: 200px">
            <Icon name="tag" :size="14" />
            <input v-model="saveLabel" placeholder="备注（可选）" spellcheck="false" />
          </div>
          <button class="btn ghost" :disabled="!s.saveDir.value" @click="s.openFolder(s.saveDir.value)">
            <Icon name="folder" :size="15" />存档目录
          </button>
          <button class="btn primary" :disabled="s.saveBusy.value" @click="doCreateSnapshot()">
            <Icon name="save" :size="15" />{{ s.saveBusy.value ? "处理中…" : "创建存档快照" }}
          </button>
        </template>
      </template>
    </PageHead>

    <!-- 切换 -->
    <div class="segmented kind-switch">
      <button :class="{ on: kind === 'mod' }" @click="switchKind('mod')">
        <Icon name="box" :size="13" />Mod 备份
        <span class="cnt mono">{{ s.backups.value.length }}</span>
      </button>
      <button :class="{ on: kind === 'save' }" @click="switchKind('save')">
        <Icon name="layers" :size="13" />存档快照
        <span class="cnt mono">{{ snapshots.length }}</span>
      </button>
    </div>

    <!-- ===== Mod 备份 ===== -->
    <template v-if="kind === 'mod'">
      <div class="kind-row">
        <div class="kind">
          <span class="k-ico"><Icon name="save" :size="15" /></span>
          <div>
            <b>仅状态备份</b>
            <p>只记录启用列表与顺序，几十 KB，秒完成。</p>
          </div>
        </div>
        <div class="kind">
          <span class="k-ico"><Icon name="shield" :size="15" /></span>
          <div>
            <b>完整备份</b>
            <p>连同 ModExportData 里的 mod 文件一起打包，体积大、耗时长，但能救回误删。</p>
          </div>
        </div>
      </div>

      <div v-if="s.backups.value.length === 0" class="empty glass-panel">
        <span class="empty-ico"><Icon name="shield" :size="30" /></span>
        <p class="empty-title">还没有备份</p>
        <p class="empty-desc">建议在批量启用 / 禁用或导入大量 mod 之前，先创建一个「仅状态」备份。</p>
      </div>

      <div v-else class="list">
        <div v-for="b in s.backups.value" :key="b.name" class="row">
          <span class="r-ico"><Icon :name="b.modCount > 0 ? 'shield' : 'save'" :size="15" /></span>
          <div class="r-main">
            <p class="r-name ellipsis">{{ b.name }}</p>
            <p class="r-sub mono">{{ formatTime(b.createdAt) }} · {{ b.modCount }} 个 mod</p>
          </div>
          <span class="r-size mono">{{ formatBytes(b.sizeBytes) }}</span>
          <div class="r-acts">
            <button class="btn xs ghost" :disabled="s.busy.value" @click="s.restoreBackup(b.name)">
              <Icon name="refresh" :size="12" />恢复
            </button>
            <button class="btn xs danger" :disabled="s.busy.value" @click="s.removeBackup(b.name)">
              <Icon name="trash" :size="12" />删除
            </button>
          </div>
        </div>
      </div>
    </template>

    <!-- ===== 存档快照 ===== -->
    <template v-else>
      <div class="kind-row">
        <div class="kind">
          <span class="k-ico"><Icon name="layers" :size="15" /></span>
          <div>
            <b>存档快照</b>
            <p>
              复制游戏的 <code class="mono">CacheData</code> 目录（约十几 MB）。
              恢复时会先把当前存档自动备份一份，不会丢档。
            </p>
          </div>
        </div>
        <div class="kind">
          <span class="k-ico"><Icon name="info" :size="15" /></span>
          <div>
            <b>存档位置</b>
            <p class="mono path-line ellipsis" :title="s.saveDir.value">
              {{ s.saveDir.value || "未找到存档目录，请先启动一次游戏" }}
            </p>
          </div>
        </div>
      </div>

      <div v-if="snapshots.length === 0" class="empty glass-panel">
        <span class="empty-ico"><Icon name="layers" :size="30" /></span>
        <p class="empty-title">还没有存档快照</p>
        <p class="empty-desc">
          在装新 mod 之前点一次「创建存档快照」。如果新 mod 把存档搞坏了，回来恢复即可。
        </p>
      </div>

      <div v-else class="list">
        <div v-for="snap in snapshots" :key="snap.name" class="row">
          <span class="r-ico"><Icon name="layers" :size="15" /></span>
          <div class="r-main">
            <p class="r-name ellipsis">
              {{ snap.label || snap.name }}
              <span v-if="snap.label" class="snap-id mono">{{ snap.name }}</span>
            </p>
            <p class="r-sub mono">
              {{ formatTime(snap.createdAt) }} · {{ snap.fileCount }} 个文件
            </p>
          </div>
          <span class="r-size mono">{{ formatBytes(snap.sizeBytes) }}</span>
          <div class="r-acts">
            <button
              class="btn xs ghost"
              :disabled="s.saveBusy.value"
              @click="s.restoreSaveSnapshot(snap.name)"
            >
              <Icon name="refresh" :size="12" />恢复
            </button>
            <button
              class="btn xs danger"
              :disabled="s.saveBusy.value"
              @click="s.deleteSaveSnapshot(snap.name)"
            >
              <Icon name="trash" :size="12" />删除
            </button>
          </div>
        </div>
      </div>
    </template>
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

.kind-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 13px;
}

@media (max-width: 900px) {
  .kind-row {
    grid-template-columns: 1fr;
  }
}

.kind {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 14px 16px;
  border-radius: var(--r-lg);
  background: var(--bg-surface);
  border: 1px solid var(--line);
}

.k-ico {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  background: var(--accent-soft);
  color: var(--accent);
  flex: none;
}

.kind b {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.kind p {
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-4);
}

.list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 11px 14px;
  border-radius: var(--r-md);
  background: var(--bg-surface);
  border: 1px solid var(--line);
  transition: all var(--dur) var(--ease);
}

.row:hover {
  background: var(--bg-surface-2);
  border-color: var(--line-2);
}

.r-ico {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  background: var(--bg-surface-2);
  color: var(--text-2);
  flex: none;
}

.r-main {
  flex: 1;
  min-width: 0;
}

.r-name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-1);
}

.r-sub {
  font-size: 10.5px;
  color: var(--text-4);
  margin-top: 1px;
}

.r-size {
  font-size: 11.5px;
  color: var(--text-3);
  flex: none;
}

.r-acts {
  display: flex;
  gap: 6px;
  flex: none;
}
</style>

<style scoped>
.kind-switch {
  align-self: flex-start;
}

.kind-switch button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.kind-switch .cnt {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  color: var(--text-4);
}

.path-line {
  font-size: 10.5px;
  color: var(--text-4);
  line-height: 1.6;
}

.snap-id {
  font-size: 10px;
  color: var(--text-4);
  margin-left: 6px;
}
</style>
