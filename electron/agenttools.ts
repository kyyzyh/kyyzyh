/**
 * Agent 工具注册表（薄封装层）。
 *
 * 实际能力全部在 skills.ts；本文件只做三件事：
 * 1. 按作用域过滤出可用工具；
 * 2. 给出「通道 -> 工具」的映射，供自检脚本核对覆盖率；
 * 3. 提供给渲染进程的只读描述（设置页展示用）。
 */

import { enabledTools, findTool, TOOLS, type AgentTool } from "./skills";
import type { AgentRisk, AgentScope } from "./agenttypes";

export type { AgentTool };
export { TOOLS, findTool, enabledTools };

/** 工具的只读描述（设置页 / 权限面板渲染用） */
export interface ToolBrief {
  name: string;
  title: string;
  description: string;
  risk: AgentRisk;
  scope: AgentScope;
  idempotent: boolean;
  params: string[];
}

/** 全部工具的简表 */
export function listTools(): ToolBrief[] {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    risk: t.risk,
    scope: t.scope,
    idempotent: Boolean(t.idempotent),
    params: Object.keys(
      (t.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    )
  }));
}

/** 按作用域分组（设置页按组渲染） */
export function listToolsByScope(scopes: AgentScope[]): Array<{ scope: AgentScope; tools: ToolBrief[] }> {
  const enabled = new Set(scopes);
  const groups = new Map<AgentScope, ToolBrief[]>();
  for (const b of listTools()) {
    const list = groups.get(b.scope) ?? [];
    list.push(b);
    groups.set(b.scope, list);
  }
  return [...groups.entries()].map(([scope, tools]) => ({
    scope,
    tools: tools.map((t) => ({ ...t, enabled: enabled.has(scope) }))
  })) as Array<{ scope: AgentScope; tools: ToolBrief[] }>;
}

/** 工具实际会用到的 IPC 通道（自检覆盖率用） */
export const TOOL_CHANNELS: Record<string, string[]> = {
  get_status: ["config:get", "mods:scan", "config:checkGameDir", "save:gameRunning", "inject:status", "save:slots"],
  list_mods: ["mods:scan"],
  get_mod: ["mods:scan"],
  get_mod_categories: ["mods:scan"],
  list_tags: ["mods:scan"],
  get_mod_tree: ["mod:tree"],
  enable_mod: ["mods:scan", "mods:enable"],
  disable_mod: ["mods:scan", "mods:disable"],
  set_mod_meta: ["mods:scan", "mods:updateMeta"],
  apply_mod_order: ["mods:scan", "config:get", "mods:applyOrder"],
  remove_mod: ["mods:scan", "mods:remove"],
  import_mods: ["import:inspect", "import:run"],
  list_profiles: ["profile:list", "mods:scan"],
  save_profile: ["profile:save"],
  apply_profile: ["profile:apply"],
  delete_profile: ["profile:delete"],
  create_backup: ["backup:create"],
  list_backups: ["backup:list"],
  restore_backup: ["backup:restore"],
  delete_backup: ["backup:delete"],
  detect_conflicts: ["conflict:detect"],
  check_dependencies: ["deps:check"],
  check_health: ["health:check"],
  search_files: ["files:search"],
  diagnose_log: ["log:diagnose"],
  preflight: ["game:preflight"],
  launch_game: ["game:launch"],
  workshop_browse: ["workshop:list"],
  workshop_detail: ["workshop:detail"],
  workshop_library: ["workshop:subscriptions"],
  workshop_download: ["workshop:detail", "queue:enqueue"],
  workshop_import_downloaded: ["workshop:importDownloaded"],
  queue_status: ["queue:state"],
  check_updates: ["update:check"],
  list_saves: ["save:slots"],
  read_save: ["save:player"],
  list_save_attributes: ["save:catalog"],
  search_items: ["save:catalog"],
  list_save_snapshots: ["save:list"],
  set_save_attributes: ["save:applyAttributes"],
  set_save_world: ["save:applyWorld"],
  add_save_item: ["save:addItem"],
  set_save_item_count: ["save:applyItem"],
  set_save_currency: ["save:applyCurrency"],
  create_save_snapshot: ["save:create"],
  restore_save_snapshot: ["save:restore"],
  inject_status: ["inject:status", "inject:state"],
  inject_set_attribute: ["inject:setAttr"],
  inject_add_item: ["inject:addItem"],
  inject_list_items: ["inject:listItems"],
  inject_save_now: ["inject:saveNow"],
  translate_names: ["mods:scan", "translate:preview", "translate:apply"],
  list_history: ["history:list"]
};
