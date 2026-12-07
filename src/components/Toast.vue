<script setup lang="ts">
import { onUnmounted, ref, watch } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";

const s = useStore();
const visible = ref(false);
let timer = 0;

watch(
  () => s.toast.text,
  (text) => {
    window.clearTimeout(timer);
    if (text) {
      visible.value = true;
      timer = window.setTimeout(() => {
        visible.value = false;
      }, 4000);
    } else {
      visible.value = false;
    }
  }
);

onUnmounted(() => window.clearTimeout(timer));

function close(): void {
  visible.value = false;
  s.toast.text = "";
}
</script>

<template>
  <Transition name="toast">
    <div v-if="visible" class="toast" :class="s.toast.kind" role="status">
      <span class="dot">
        <Icon :name="s.toast.kind === 'ok' ? 'check' : s.toast.kind === 'warn' ? 'alert' : 'alert'" :size="14" />
      </span>
      <span class="txt">{{ s.toast.text }}</span>
      <button class="x" @click="close"><Icon name="close" :size="13" /></button>
    </div>
  </Transition>
</template>

<style scoped>
.toast {
  position: fixed;
  left: 50%;
  bottom: 30px;
  transform: translateX(-50%);
  z-index: 9000;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(680px, calc(100vw - 80px));
  padding: 11px 12px 11px 14px;
  border-radius: 14px;
  background: rgba(18, 22, 28, 0.94);
  border: 1px solid var(--line-2);
  box-shadow: var(--sh-3);
  backdrop-filter: blur(20px);
  font-size: 13px;
  color: var(--text-1);
}

.dot {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  flex: none;
}

.toast.ok .dot {
  background: var(--accent-soft-2);
  color: var(--accent-bright);
}
.toast.warn .dot {
  background: var(--warn-bg);
  color: var(--warn);
}
.toast.err .dot {
  background: var(--danger-bg);
  color: var(--danger);
}

.toast.ok {
  border-color: var(--accent-line);
}
.toast.err {
  border-color: rgba(247, 160, 160, 0.34);
}

.txt {
  flex: 1;
  line-height: 1.5;
  word-break: break-word;
}

.x {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 6px;
  color: var(--text-4);
  flex: none;
}
.x:hover {
  background: var(--bg-hover);
  color: var(--text-2);
}

.toast-enter-active,
.toast-leave-active {
  transition: all 240ms var(--ease);
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(10px);
}
</style>
