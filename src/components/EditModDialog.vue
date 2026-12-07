<script setup lang="ts">
import { useStore } from "../store";
import Icon from "./Icon.vue";

const s = useStore();
</script>

<template>
  <Transition name="modal">
    <div v-if="s.editing.value" class="mask" @click.self="s.closeEdit()">
      <div class="box">
        <header class="head">
          <div>
            <p class="eyebrow">Edit Metadata</p>
            <h3>编辑 Mod 信息</h3>
          </div>
          <button class="x" @click="s.closeEdit()"><Icon name="close" :size="15" /></button>
        </header>

        <div class="body">
          <label class="fld">
            <span class="lb">显示名称</span>
            <div class="field">
              <input v-model="s.editForm.displayName" placeholder="用于界面展示的名称" spellcheck="false" />
            </div>
            <span class="hint">建议保留【分类】前缀，分类筛选依赖它。</span>
          </label>

          <label class="fld">
            <span class="lb">标签</span>
            <div class="field">
              <input v-model="s.editForm.tags" placeholder="用逗号分隔，如：框架, 必装" spellcheck="false" />
            </div>
          </label>

          <label class="fld">
            <span class="lb">备注</span>
            <textarea v-model="s.editForm.note" class="field-input" placeholder="记录注意事项、依赖关系等…" />
          </label>
        </div>

        <footer class="foot">
          <button class="btn ghost" @click="s.closeEdit()">取消</button>
          <button class="btn primary" :disabled="s.busy.value" @click="s.saveEdit()">保存</button>
        </footer>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 7600;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(4, 6, 10, 0.62);
  backdrop-filter: blur(6px);
}

.box {
  width: min(500px, 100%);
  border-radius: var(--r-xl);
  background: linear-gradient(165deg, rgba(30, 36, 44, 0.99), rgba(16, 20, 26, 0.99));
  border: 1px solid var(--line-2);
  box-shadow: var(--sh-3);
  animation: pop 220ms var(--ease) both;
}

@keyframes pop {
  from {
    opacity: 0;
    transform: scale(0.96) translateY(8px);
  }
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 20px 20px 14px;
  border-bottom: 1px solid var(--line);
}

.eyebrow {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent);
}

h3 {
  font-size: 16px;
  font-weight: 650;
  color: var(--text-1);
  margin-top: 3px;
}

.x {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--r-xs);
  color: var(--text-3);
  flex: none;
}

.x:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.body {
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.fld {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.lb {
  font-size: 12px;
  font-weight: 550;
  color: var(--text-2);
}

.hint {
  font-size: 11px;
  color: var(--text-4);
}

.foot {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
  padding: 14px 20px 18px;
}

.modal-enter-active,
.modal-leave-active {
  transition: opacity 190ms var(--ease);
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}
</style>
