/**
 * Mod 名称翻译。
 *
 * 为什么需要：鬼谷八荒的工坊 mod 名称大量混杂英文、拼音、缩写
 * （如 `Fatury Framework`、`[Sorry] Fatury`），本地 mod 也常直接用工坊 ID 命名。
 * 名称翻译的目标是「让列表可读」，因此分两级：
 *
 * 1) 内置词典：覆盖工坊里最常见的框架/通用词，零配置、零网络、可离线。
 * 2) AI 接口：用户自行填写 OpenAI 兼容的 baseUrl / apiKey / model，
 *    批量把剩余名称交给模型翻译。未配置时不做任何网络请求。
 *
 * 重要约束：翻译结果只用于显示（写回 displayName），绝不改动文件夹名，
 * 因为文件夹名是游戏的加载路径与我们的唯一标识。
 */

import type { ModStatus, TranslateResult, TranslateSettings } from "./types";

/** 匹配 `【分类】剩余名称`（与 src/category.ts 保持同一规则） */
const CATEGORY_RE = /^【([^】]+)】\s*(.*)$/;

function extractCategory(name: string): string {
  const m = CATEGORY_RE.exec((name ?? "").trim());
  return m?.[1]?.trim() ?? "";
}

function stripCategoryPrefix(name: string): string {
  const m = CATEGORY_RE.exec((name ?? "").trim());
  return m?.[2]?.trim() || (name ?? "").trim();
}

/** 内置词典：按「长词优先」替换，避免 Fatury 被 Framework 抢先匹配 */
const DICT: Array<[RegExp, string]> = [
  [/\bfatury\s*framework\b/gi, "Fatury 框架"],
  [/\bfatury\b/gi, "Fatury"],
  [/\bframework\b/gi, "框架"],
  [/\bmod\b/gi, "模组"],
  [/\bloader\b/gi, "加载器"],
  [/\bpatch\b/gi, "补丁"],
  [/\bfix\b/gi, "修复"],
  [/\bbalance\b/gi, "平衡"],
  [/\bexpansion\b/gi, "扩展"],
  [/\baddon\b/gi, "附加"],
  [/\bui\b/gi, "界面"],
  [/\bbgm\b/gi, "背景音乐"],
  [/\bmusic\b/gi, "音乐"],
  [/\bportrait\b/gi, "立绘"],
  [/\bcheat\b/gi, "修改器"],
  [/\btrainer\b/gi, "修改器"],
  [/\bmenu\b/gi, "菜单"],
  [/\bskill\b/gi, "技能"],
  [/\bquest\b/gi, "任务"],
  [/\bnpc\b/gi, "NPC"],
  [/\bnew\b/gi, "新"],
  [/\bplus\b/gi, "增强"],
  [/\bremake\b/gi, "重制"],
  [/\breloaded\b/gi, "重制版"],
  [/\blite\b/gi, "轻量版"],
  [/\bbeta\b/gi, "测试版"],
  [/\bhd\b/gi, "高清"]
];

/** 纯数字/工坊 ID 形态：无法从名称推断内容 */
const ID_LIKE = /^\d{6,}$/;

/** 判断名称是否值得翻译（纯工坊 ID 无法翻译） */
export function translatable(name: string): boolean {
  const clean = stripCategoryPrefix(name).trim();
  if (!clean) return false;
  if (ID_LIKE.test(clean)) return false;
  return true;
}

/** 是否已含中文（含中文就不必翻译） */
function hasCJK(s: string): boolean {
  return /[\u4e00-\u9fa5]/.test(s);
}

/** 用内置词典做一次尽力而为的翻译 */
export function dictTranslate(name: string): { text: string; hit: boolean } {
  if (hasCJK(name)) return { text: name, hit: false };
  let out = name;
  let hit = false;
  for (const [re, zh] of DICT) {
    if (re.test(out)) {
      out = out.replace(re, zh);
      hit = true;
    }
  }
  // 压缩多余空格
  out = out.replace(/\s{2,}/g, " ").trim();
  return { text: out, hit };
}

/** 调用 OpenAI 兼容接口翻译一批名称 */
async function aiTranslateBatch(
  names: string[],
  cfg: TranslateSettings,
  signal: AbortSignal
): Promise<Map<string, string>> {
  const sys =
    "你是游戏模组名称翻译器。用户会给出一批《鬼谷八荒》模组的英文/拼音名称，" +
    "请翻译成简洁通顺的中文名称（保留专有名词与作者名原样，如 Fatury、Sorry）。" +
    "只输出 JSON 对象，键为原名称，值为中文译名，不要任何解释、不要代码块。";
  const user = JSON.stringify(names, null, 0);

  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.2,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: user }
      ]
    }),
    signal
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`接口返回 ${res.status}${detail ? `：${detail.slice(0, 160)}` : ""}`);
  }
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content ?? "";
  // 容忍模型把 JSON 包在代码块里
  const cleaned = content.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("模型未返回可解析的 JSON");
  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;

  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === "string" && v.trim()) out.set(k, v.trim());
  }
  return out;
}

/**
 * 翻译一批 mod 名称。
 *
 * @param mods 待翻译的 mod
 * @param cfg  AI 配置；baseUrl 或 apiKey 为空时只用内置词典
 * @param opts.force 即使已含中文也强制走 AI（用户主动点「全部重新翻译」时用）
 */
export async function translateMods(
  mods: ModStatus[],
  cfg: TranslateSettings,
  opts: { force?: boolean; batchSize?: number } = {}
): Promise<TranslateResult[]> {
  const useAI = Boolean(cfg.baseUrl.trim() && cfg.apiKey.trim() && cfg.model.trim());
  const results = new Map<string, TranslateResult>();

  // 第一级：词典
  const needAI: Array<{ mod: ModStatus; clean: string }> = [];
  for (const mod of mods) {
    const clean = stripCategoryPrefix(mod.displayName);
    if (!opts.force && hasCJK(clean)) {
      results.set(mod.folderName, {
        base: mod.folderName,
        original: clean,
        translated: clean,
        source: "none"
      });
      continue;
    }
    const { text, hit } = dictTranslate(clean);
    if (hit && !opts.force) {
      results.set(mod.folderName, {
        base: mod.folderName,
        original: clean,
        translated: text,
        source: "dict"
      });
      continue;
    }
    needAI.push({ mod, clean });
  }

  if (!useAI || needAI.length === 0) {
    for (const { mod, clean } of needAI) {
      results.set(mod.folderName, {
        base: mod.folderName,
        original: clean,
        translated: clean,
        source: "none",
        error: useAI ? undefined : "未配置 AI 接口，且内置词典未命中"
      });
    }
    return mods.map(
      (m) =>
        results.get(m.folderName) ?? {
          base: m.folderName,
          original: m.displayName,
          translated: m.displayName,
          source: "none" as const
        }
    );
  }

  // 第二级：AI 分批翻译（单批 40 个，避免超长请求）
  const batchSize = Math.max(1, Math.min(80, opts.batchSize ?? 40));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);

  try {
    for (let i = 0; i < needAI.length; i += batchSize) {
      const chunk = needAI.slice(i, i + batchSize);
      try {
        const map = await aiTranslateBatch(
          chunk.map((c) => c.clean),
          cfg,
          controller.signal
        );
        for (const { mod, clean } of chunk) {
          const zh = map.get(clean);
          results.set(mod.folderName, {
            base: mod.folderName,
            original: clean,
            translated: zh ?? clean,
            source: zh ? "ai" : "none",
            error: zh ? undefined : "模型未返回该名称"
          });
        }
      } catch (err) {
        for (const { mod, clean } of chunk) {
          results.set(mod.folderName, {
            base: mod.folderName,
            original: clean,
            translated: clean,
            source: "none",
            error: (err as Error).message
          });
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }

  return mods.map((m) => results.get(m.folderName)!);
}

/** 给一个名称加回分类前缀（保持列表分组不变） */
export function withCategory(originalDisplayName: string, translated: string): string {
  const cat = extractCategory(originalDisplayName);
  if (!cat) return translated;
  return `【${cat}】${translated}`;
}
