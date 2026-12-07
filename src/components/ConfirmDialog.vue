<script setup lang="ts">
import { onUnmounted, watch } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";

const s = useStore();

function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape") s.closeConfirm();
}

watch(
  () => s.confirmState.open,
  (open) => {
    if (open) window.addEventListener("keydown", onKey);
    else window.removeEventListener("keydown", onKey);
  }
);

onUnmounted(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <Transition name="modal">
    <div v-if="s.confirmState.open" class="mask" @click.self="s.closeConfirm()">
      <div class="box" role="dialog" aria-modal="true">
        <div class="head">
          <span class="ico" :class="{ danger: s.confirmState.danger }">
            <Icon :name="s.confirmState.danger ? 'alert' : 'info'" :size="17" />
          </span>
          <h3>{{ s.confirmState.title }}</h3>
        </div>
        <p class="body">{{ s.confirmState.body }}</p>
        <div class="foot">
          <button class="btn ghost" @click="s.closeConfirm()">取消</button>
          <button class="btn" :class="s.confirmState.danger ? 'danger' : 'primary'" :disabled="s.busy.value" @click="s.doConfirm()">
            {{ s.confirmState.confirmText }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 8000;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(4, 6, 10, 0.62);
  backdrop-filter: blur(6px);
}

.box {
  width: min(460px, 100%);
  padding: 22px;
  border-radius: var(--r-xl);
  background: linear-gradient(165deg, rgba(30, 36, 44, 0.98), rgba(16, 20, 26, 0.98));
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
  align-items: center;
  gap: 11px;
  margin-bottom: 12px;
}

.ico {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: var(--r-md);
  background: var(--accent-soft);
  color: var(--accent);
  flex: none;
}

.ico.danger {
  background: var(--danger-bg);
  color: var(--danger);
}

h3 {
  font-size: 15.5px;
  font-weight: 600;
  color: var(--text-1);
}

.body {
  font-size: 13px;
  line-height: 1.75;
  color: var(--text-3);
  white-space: pre-line;
  padding-left: 45px;
}

.foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 22px;
}

.modal-enter-active,
.modal-leave-active {
  transition: opacity 200ms var(--ease);
}
.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}
</style>
