/**
 * 分类工具（纯函数，无 IO，渲染进程与自检脚本共用）。
 *
 * 分类来源：从 mod 的显示名里提取 `【分类】` 前缀。
 * 例如「【前置】Fatury框架」→「前置」，「【美化】韩立」→「美化」。
 * 没有该前缀的归入「未分类」。
 */

/** 未识别出前缀时使用的分类名 */
export const UNCATEGORIZED = "未分类";

/**
 * 分类的固定展示顺序。
 * 「前置」必须排最前 —— 鬼谷的框架类 mod 需要先于其他 mod 加载，
 * 按分类排序天然满足「前置框架放最上」的加载顺序要求。
 */
export const CATEGORY_ORDER = ["前置", "功能", "剧情", "剧本", "女档", "美化", "视频"];

/** 匹配 `【分类】剩余名称` */
const CATEGORY_RE = /^【([^】]+)】\s*(.*)$/;

/**
 * 从显示名提取分类。
 * @returns 分类名；无 `【】` 前缀时返回 `UNCATEGORIZED`
 */
export function extractCategory(displayName: string): string {
  const m = CATEGORY_RE.exec((displayName ?? "").trim());
  const name = m?.[1]?.trim();
  return name || UNCATEGORIZED;
}

/**
 * 去掉显示名里的 `【分类】` 前缀，用于在已按分类分组时避免重复显示。
 * @returns 去掉前缀后的名称；无前缀时原样返回
 */
export function stripCategoryPrefix(displayName: string): string {
  const m = CATEGORY_RE.exec((displayName ?? "").trim());
  const rest = m?.[2]?.trim();
  return rest || (displayName ?? "").trim();
}

/**
 * 分类排序权重：先按 `CATEGORY_ORDER` 的已知顺序，
 * 未知分类按名称排在已知分类之后，`未分类` 永远排最后。
 */
export function categoryRank(name: string): number {
  if (name === UNCATEGORIZED) return Number.MAX_SAFE_INTEGER;
  const i = CATEGORY_ORDER.indexOf(name);
  return i >= 0 ? i : CATEGORY_ORDER.length;
}

/** 分类比较器：已知顺序 → 名称字母序 → 未分类最后 */
export function compareCategories(a: string, b: string): number {
  const ra = categoryRank(a);
  const rb = categoryRank(b);
  if (ra !== rb) return ra - rb;
  if (a === UNCATEGORIZED || b === UNCATEGORIZED) return 0;
  return a.localeCompare(b, "zh-CN");
}

export interface CategoryGroup<T> {
  name: string;
  items: T[];
  /** 已启用数量 */
  enabledCount: number;
}

/**
 * 按分类分组并排序。
 *
 * 组内保持传入顺序（调用方已按 order 排序），组间按 `compareCategories`。
 *
 * @param items      任意带 `displayName` / `enabled` 的对象数组
 * @param getName    取显示名
 * @param getEnabled 取启用状态
 */
export function groupByCategory<T>(
  items: T[],
  getName: (item: T) => string,
  getEnabled: (item: T) => boolean
): CategoryGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const cat = extractCategory(getName(item));
    const list = map.get(cat);
    if (list) list.push(item);
    else map.set(cat, [item]);
  }

  const groups: CategoryGroup<T>[] = [];
  for (const [name, list] of map) {
    groups.push({
      name,
      items: list,
      enabledCount: list.filter((i) => getEnabled(i)).length
    });
  }

  groups.sort((a, b) => compareCategories(a.name, b.name));
  return groups;
}
