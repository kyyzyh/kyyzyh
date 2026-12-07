<script setup lang="ts">
defineProps<{ title: string; sub?: string; eyebrow?: string }>();
</script>

<template>
  <div class="page-head">
    <div class="text">
      <p v-if="eyebrow" class="eyebrow">{{ eyebrow }}</p>
      <h1>{{ title }}</h1>
      <p v-if="sub" class="sub">{{ sub }}</p>
    </div>
    <div class="actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<style scoped>
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 22px;
  flex-wrap: wrap;
}

.text {
  min-width: 0;
}

.eyebrow {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 6px;
}

h1 {
  font-size: 24px;
  font-weight: 650;
  letter-spacing: -0.015em;
  color: var(--text-1);
  line-height: 1.25;
}

.sub {
  margin-top: 6px;
  font-size: 13px;
  color: var(--text-3);
  line-height: 1.6;
}

.actions {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
</style>
