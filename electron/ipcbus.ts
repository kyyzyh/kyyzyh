/**
 * IPC 总线：把 `ipcMain.handle` 注册过的通道登记成表，供 AI 智能体复用。
 *
 * 为什么需要：管理器的全部能力（87 个通道）都挂在 ipcMain.handle 上，
 * 如果智能体另写一套「直接调 core 函数」的代码，就会出现两份实现：
 * 一份走 IPC（含备份、历史记录、游戏运行守卫、进度广播），一份不走。
 * 迟早出现「界面能用，AI 改了没备份」这类不一致。
 *
 * 这里让智能体调用**同一批** handler，因此所有副作用与界面操作完全一致。
 *
 * 用法：app ready 之前调用 install()，之后 registerIpc() 里所有 ipcMain.handle
 * 都会被自动登记；智能体通过 invoke(channel, ...args) 调用。
 */

import * as electron from "electron";

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const handlers = new Map<string, Handler>();

/** 是否已安装（避免重复包裹） */
let installed = false;

/**
 * 包裹 ipcMain.handle，把每个通道的 handler 存进表。
 * 只包 handle，不动 on/once —— 智能体只该调用「有返回值」的通道。
 */
export function install(): void {
  if (installed) return;
  installed = true;

  const ipcMain = electron.ipcMain as unknown as {
    handle: (channel: string, handler: Handler) => void;
  };
  const original = ipcMain.handle.bind(ipcMain);

  ipcMain.handle = (channel: string, handler: Handler): void => {
    handlers.set(channel, handler);
    original(channel, handler);
  };
}

/** 通道是否已注册 */
export function has(channel: string): boolean {
  return handlers.has(channel);
}

/** 全部已注册通道名（自检用） */
export function channels(): string[] {
  return [...handlers.keys()].sort();
}

/**
 * 调用一个已注册通道。
 *
 * 事件对象传 null：现有的 handler 全部把第一个参数写成 `_e` 且从不使用，
 * 这一点由 check-agent.cjs 静态校验保证。万一将来有 handler 真的用到 event
 * （比如 event.sender），自检会失败，提示改为显式实现。
 */
export async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`未注册的通道：${channel}`);
  return await handler(null, ...args);
}
