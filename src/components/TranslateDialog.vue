<script setup lang="ts">
/*
 * 名称翻译对话框。
 *
 * 两段式交互：先「预览」（只生成译名，不写回），用户确认后再「应用」。
 * 这样不会出现「点一下就把 200 多个 mod 名字全改了」的失控感。
 * 未配置 AI 接口时仅使用内置词典，页面会明确提示哪些名称没被翻译。
 */
import { computed, reactive, ref } from "vue";
import { useStore } from "../store";
import Icon from "./Icon.vue";

const s = useStore();

const tab = ref<"preview" | "settings">("preview");
const form = reactive({
  baseUrl: s.translateSettings.value.baseUrl,
  apiKey: s.translateSettings.value.apiKey,
  model: s.translateSettings.value.model
});

const preview = computed(() => s.translatePreview.value);
const ready = computed(() => s.translatePreviewReady.value);
const missed = computed(() => preview.value.filter((r) => r.source === "none"));

const sourceLabel: Record<string, string> = {
  ai: "AI",
  dict: "词典",
  none: "未翻译"
};

function syncForm(): void {
  form.baseUrl = s.translateSettings.value.baseUrl;
  form.apiKey = s.translateSettings.value.apiKey;
  form.model = s.translateSettings.value.model;
}

async function saveSettings(): Promise<void> {
  await s.saveTranslateSettings({
    baseUrl: form.baseUrl.trim(),
    apiKey: form.apiKey.trim(),
    model: form.model.trim()
  });
}

async function doPreview(): Promise<void> {
  await s.previewTranslate(null, false);
}

async function doApply(): Promise<void> {
  await s.applyTranslate(null, false);
}
</script>

<template>
  <Transition name="fade">
    <div v-if="s.translateOpen.value" class="wrap">
      <div class="mask" @click="s.closeTranslate()" />
      <div class="dialog">
        <header class="head">
          <div class="head-left">
            <span class="eyebrow">Translate</span>
            <h2>翻译 Mod 名称</h2>
            <p class="sub">
              把英文 / 拼音名称翻译成中文。只改显示名，不动文件夹名，因此不影响游戏加载。
            </p>
          </div>
          <button class="x" @click="s.closeTranslate()"><Icon name="close" :size="16" /></button>
        </header>

        <div class="tabs">
          <button :class="{ on: tab === 'preview' }" @click="tab = 'preview'">翻译预览</button>
          <button :class="{ on: tab === 'settings' }" @click="tab = 'settings'; syncForm()">
            AI 接口设置
          </button>
        </div>

        <!-- 预览 -->
        <div v-if="tab === 'preview'" class="body">
          <div class="status-row">
            <span class="badge" :class="s.translateConfigured.value ? 'on' : 'off'">
              {{ s.translateConfigured.value ? "AI 接口已配置" : "仅使用内置词典" }}
            </span>
            <span v-if="preview.length" class="badge">
              共 {{ preview.length }} 个 · 可翻译 {{ ready.length }}
            </span>
            <div class="spacer" />
            <button class="btn ghost sm" :disabled="s.translating.value" @click="doPreview">
              <Icon name="refresh" :size="13" />
              {{ s.translating.value ? "翻译中…" : preview.length ? "重新预览" : "生成预览" }}
            </button>
          </div>

          <div v-if="preview.length === 0" class="hint-box">
            <Icon name="info" :size="14" />
            <span>
              点击「生成预览」后，会把所有含英文的名称交给内置词典（或已配置的 AI 接口）翻译，
              先在这里给你看结果，确认后才写回。
            </span>
          </div>

          <div v-else class="rows">
            <div v-for="r in preview" :key="r.base" class="row" :class="r.source">
              <div class="r-main">
                <p class="orig ellipsis">{{ r.original }}</p>
                <p class="arrow"><Icon name="arrowDown" :size="11" /></p>
                <p class="trans ellipsis">{{ r.translated }}</p>
              </div>
              <span class="src" :class="r.source">{{ sourceLabel[r.source] }}</span>
            </div>
          </div>

          <p v-if="missed.length" class="missed">
            有 {{ missed.length }} 个名称未能翻译（内置词典未命中，或未配置 AI 接口）。
            配置 AI 接口后可以覆盖更多英文名称。
          </p>
        </div>

        <!-- 设置 -->
        <div v-else class="body">
          <div class="hint-box">
            <Icon name="info" :size="14" />
            <span>
              支持任何 OpenAI 兼容接口（DeepSeek、通义、OpenAI、本地 Ollama 等）。
              填写后会把这些名称批量发给模型翻译；不填则只用内置词典，不会发起任何网络请求。
            </span>
          </div>

          <label class="field-row">
            <span class="lb">接口地址</span>
            <input v-model="form.baseUrl" class="ipt mono" placeholder="https://api.deepseek.com/v1" />
          </label>
          <label class="field-row">
            <span class="lb">API Key</span>
            <input v-model="form.apiKey" class="ipt mono" type="password" placeholder="sk-..." />
          </label>
          <label class="field-row">
            <span class="lb">模型名</span>
            <input v-model="form.model" class="ipt mono" placeholder="deepseek-chat" />
          </label>

          <p class="note">
            密钥仅保存在本机 <code class="mono">state.json</code>，不会上传到任何第三方服务。
          </p>

          <button class="btn primary" :disabled="s.busy.value" @click="saveSettings">
            <Icon name="save" :size="14" />保存设置
          </button>
        </div>

        <footer class="foot">
          <button class="btn ghost" @click="s.closeTranslate()">取消</button>
          <div class="spacer" />
          <button
            class="btn primary"
            :disabled="s.translating.value || ready.length === 0"
            @click="doApply"
          >
            <Icon name="check" :size="14" />应用 {{ ready.length }} 条译名
          </button>
        </footer>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.wrap {
  position: fixed;
  inset: 0;
  z-index: 7600;
  display: grid;
  place-items: center;
  padding: 24px;
}

.mask {
  position: absolute;
  inset: 0;
  background: rgba(4, 6, 10, 0.62);
  backdrop-filter: blur(4px);
}

.dialog {
  position: relative;
  width: min(720px, 100%);
  max-height: min(84vh, 780px);
  display: flex;
  flex-direction: column;
  border-radius: var(--r-xl);
  background: linear-gradient(180deg, #161b22, #0e1117);
  border: 1px solid var(--line-2);
  box-shadow: var(--sh-3);
  overflow: hidden;
}

.head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--line);
  flex: none;
}

.head-left {
  flex: 1;
  min-width: 0;
}

.eyebrow {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--accent);
}

h2 {
  margin-top: 4px;
  font-size: 17px;
  font-weight: 650;
  color: var(--text-1);
}

.sub {
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.65;
  color: var(--text-4);
}

.x {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  color: var(--text-3);
  flex: none;
}

.x:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.tabs {
  display: flex;
  gap: 4px;
  padding: 10px 20px 0;
  flex: none;
}

.tabs button {
  height: 30px;
  padding: 0 13px;
  border-radius: var(--r-sm) var(--r-sm) 0 0;
  font-size: 12px;
  color: var(--text-4);
  border-bottom: 2px solid transparent;
}

.tabs button.on {
  color: var(--accent-bright);
  border-bottom-color: var(--accent);
}

.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  border-top: 1px solid var(--line);
}

.status-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.spacer {
  flex: 1;
}

.hint-box {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 13px;
  border-radius: var(--r-md);
  background: rgba(126, 200, 255, 0.08);
  border: 1px solid rgba(126, 200, 255, 0.2);
  color: var(--text-3);
  font-size: 11.5px;
  line-height: 1.7;
}

.rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 11px;
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, 0.022);
  border: 1px solid transparent;
}

.row:hover {
  border-color: var(--line);
  background: var(--bg-surface-2);
}

.row.none {
  opacity: 0.6;
}

.r-main {
  flex: 1;
  min-width: 0;
}

.orig {
  font-size: 11.5px;
  color: var(--text-4);
}

.arrow {
  color: var(--text-4);
  margin: 1px 0;
}

.trans {
  font-size: 12.5px;
  color: var(--text-1);
  font-weight: 550;
}

.row.none .trans {
  color: var(--text-3);
  font-weight: 400;
}

.src {
  flex: none;
  height: 20px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-full);
  font-size: 10px;
  background: var(--bg-surface-2);
  color: var(--text-4);
  border: 1px solid var(--line);
}

.src.ai {
  background: var(--accent-soft);
  color: var(--accent-bright);
  border-color: var(--accent-line);
}

.src.dict {
  background: rgba(126, 200, 255, 0.1);
  color: var(--info);
  border-color: rgba(126, 200, 255, 0.24);
}

.missed {
  font-size: 11px;
  color: var(--warn);
  line-height: 1.7;
}

.field-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lb {
  font-size: 11.5px;
  color: var(--text-3);
}

.ipt {
  height: 34px;
  padding: 0 12px;
  border-radius: var(--r-md);
  background: rgba(0, 0, 0, 0.28);
  border: 1px solid var(--line);
  color: var(--text-1);
  font-size: 12px;
  outline: none;
  transition: all var(--dur) var(--ease);
}

.ipt:focus {
  border-color: var(--accent-line);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.note {
  font-size: 11px;
  color: var(--text-4);
  line-height: 1.7;
}

.body > .btn.primary {
  align-self: flex-start;
}

.foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 13px 20px;
  border-top: 1px solid var(--line);
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 200ms var(--ease);
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
