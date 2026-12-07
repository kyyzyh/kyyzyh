import * as saveedit from "./saveedit";

/* ------------------------------------------------------------------ */
/* 待落盘队列                                                          */
/*                                                                     */
/* 游戏运行时不能改盘（游戏退出会用内存状态整份覆盖存档），所以运行中  */
/* 的改动先记进队列，等检测到游戏进程消失后自动写回存档。              */
/* ------------------------------------------------------------------ */

export type PendingKind = "attr" | "world" | "item" | "addItem" | "currency";

export interface PendingEdit {
  id: string;
  kind: PendingKind;
  /** 目标存档槽目录 */
  slotDir: string;
  /** 参数：attr 用 {key,value}；world 用 {worldDay,gameLevel}；item 用 {soleId,count}；addItem 用 {itemId,count}；currency 用 {currencyId,value} */
  payload: Record<string, unknown>;
  at: string;
  /** 备注（UI 展示用） */
  label: string;
}

export interface ApplyReport {
  applied: number;
  failed: Array<{ id: string; label: string; reason: string }>;
  backups: string[];
}

export function makeId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function describe(kind: PendingKind, payload: Record<string, unknown>): string {
  switch (kind) {
    case "attr":
      return `${String(payload.key)} → ${String(payload.value)}`;
    case "world":
      return Object.entries(payload)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join("，");
    case "item":
      return `物品数量 ${String(payload.soleId)} → ${String(payload.count)}`;
    case "addItem":
      return `新增物品 #${String(payload.itemId)} ×${String(payload.count)}`;
    case "currency":
      return `货币 #${String(payload.currencyId)} → ${String(payload.value)}`;
    default:
      return kind;
  }
}

/**
 * 把队列里的改动全部写回存档。
 * 每条独立执行，失败不影响其它条目；失败的条目原样返回，让调用方决定是否重试。
 */
export async function applyAll(
  edits: PendingEdit[],
  catalog: saveedit.Catalog,
  backupDir: string
): Promise<{ report: ApplyReport; remain: PendingEdit[] }> {
  const report: ApplyReport = { applied: 0, failed: [], backups: [] };
  const remain: PendingEdit[] = [];

  for (const e of edits) {
    try {
      switch (e.kind) {
        case "attr": {
          const res = await saveedit.applyAttributes(
            e.slotDir,
            [{ key: String(e.payload.key), value: Number(e.payload.value) }],
            catalog,
            backupDir
          );
          if (res.backup) report.backups.push(res.backup);
          break;
        }
        case "world": {
          const res = await saveedit.applyWorld(
            e.slotDir,
            {
              worldDay: e.payload.worldDay === undefined ? undefined : Number(e.payload.worldDay),
              gameLevel: e.payload.gameLevel === undefined ? undefined : Number(e.payload.gameLevel)
            },
            backupDir
          );
          if (res.backup) report.backups.push(res.backup);
          break;
        }
        case "item": {
          const res = await saveedit.applyItemCount(
            e.slotDir,
            String(e.payload.soleId),
            Number(e.payload.count),
            backupDir
          );
          if (res.backup) report.backups.push(res.backup);
          break;
        }
        case "addItem": {
          const res = await saveedit.addItem(
            e.slotDir,
            Number(e.payload.itemId),
            Number(e.payload.count),
            catalog,
            backupDir
          );
          if (res.backup) report.backups.push(res.backup);
          break;
        }
        case "currency": {
          const res = await saveedit.applyCurrency(
            e.slotDir,
            Number(e.payload.currencyId),
            Number(e.payload.value),
            backupDir
          );
          if (res.backup) report.backups.push(res.backup);
          break;
        }
        default:
          throw new Error("未知改动类型");
      }
      report.applied++;
    } catch (err) {
      report.failed.push({ id: e.id, label: e.label, reason: String(err instanceof Error ? err.message : err) });
      remain.push(e);
    }
  }

  return { report, remain };
}

/** 按存档槽聚合，便于 UI 展示 */
export function groupBySlot(edits: PendingEdit[]): Array<{ slotDir: string; slotName: string; items: PendingEdit[] }> {
  const map = new Map<string, PendingEdit[]>();
  for (const e of edits) {
    const list = map.get(e.slotDir) ?? [];
    list.push(e);
    map.set(e.slotDir, list);
  }
  return Array.from(map.entries()).map(([slotDir, items]) => ({
    slotDir,
    slotName: slotDir.split(/[\\/]/).pop() ?? slotDir,
    items
  }));
}
