<script setup lang="ts">
import { computed } from "vue";
import { ICONS, type IconName } from "../icons";

const props = withDefaults(defineProps<{ name: IconName; size?: number | string }>(), { size: 18 });

const html = computed(() => ICONS[props.name] ?? "");
const px = computed(() => (typeof props.size === "number" ? `${props.size}px` : props.size));
</script>

<template>
  <span class="icon" :style="{ width: px, height: px }" v-html="html" />
</template>

<style scoped>
.icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  line-height: 0;
}
.icon :deep(svg) {
  width: 100%;
  height: 100%;
  display: block;
}
</style>
