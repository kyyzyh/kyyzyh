# 鬼谷八荒 Mod 管理器 2.0

Electron + Vue 3 + TypeScript 桌面应用，用于管理《鬼谷八荒》的本地 Mod 与 Steam 创意工坊订阅。

> 私有项目，仅供个人使用。

## 功能

界面共 13 个入口（侧栏分「主要功能 / 排查 / 工具」三组）：

**主要功能**
- **概览** — Mod 统计、分类分布、快捷入口
- **启动游戏** — 启动前预检（游戏目录、依赖、Mod 状态），一键启动
- **Mod 管理** — 扫描、搜索、分类/标签筛选、网格与列表两种视图、启用/禁用、拖拽排序、多选批量操作、备注与标签编辑、文件树查看
- **创意工坊** — Steam 创意工坊浏览、搜索、详情、订阅与下载
- **我的工坊库** — 已下载工坊 Mod 管理、导入到游戏

**排查**
- **冲突检测** — 多个 Mod 写入同一目标路径的覆盖冲突
- **检查中心** — 依赖检查、健康检查、日志诊断、文件反向搜索

**工具**
- **修改器** — 存档编辑（属性/物品/气运/境界/世界参数）与游戏内内存读写（需注入桥）
- **AI 助手** — 自然语言操作 Mod，工具调用带权限范围与写操作审批
- **下载历史** — 下载队列与历史记录
- **配置档案** — 保存/切换整套 Mod 启用状态与排序，支持导出
- **备份恢复** — 游戏目录与存档的备份、恢复、删除
- **设置** — 游戏路径、排序模式、翻译与 AI 接口配置

### 排序模式

`OrderMode` 有两种模式，会真实重命名游戏目录下的 Mod 文件夹：

| 模式 | 行为 |
|---|---|
| `prefix` | 给文件夹加 `0001_` 这类序号前缀，游戏按文件夹名决定加载顺序 |
| `none` | 不加前缀；切换到此模式时会**移除已有序号前缀** |

启用/禁用同样是移动目录：启用 = 移入游戏目录（`ModExportData`），禁用 = 移回库目录（`ModLibrary`）。

## 运行

```bash
npm install
npm run dev        # 开发模式
npm run build      # 类型检查 + 构建 + 复制数据文件
npm run dist       # 构建并打包 Windows 安装包（nsis + portable）
```

技术栈：Electron 33 / electron-vite / Vue 3.5 / TypeScript（strict）。渲染层状态集中在 `src/store.ts`，主进程逻辑在 `electron/`，前后端通过 `electron/preload.ts` 暴露的 99 个 IPC 通道通信。

## 测试

```bash
npm run typecheck    # vue-tsc --noEmit
npm run check:all    # 11 组自检脚本
npm run check:e2e    # check-scroll + e2e-agent（需要构建产物与可见窗口）
```

`check:all` 依次执行：

| 脚本 | 覆盖内容 |
|---|---|
| `check-core` | 在临时目录搭仿真游戏目录，验证启用/禁用、排序、导入、备份恢复 |
| `check-steam` | 库解析、环境探测、已下载扫描、工坊目录结构 |
| `check-workshop` | 工坊模块：真实联网验证 + 纯函数单测 |
| `check-queue` | 下载队列与更新检查：纯逻辑单测 + 真实联网校验 |
| `check-inspect` | 冲突检测 / 文件树 / 名称翻译 / 历史记录 |
| `check-features` | 启动预检 / 日志解析 / 依赖检查 / 健康检查 / 订阅解析 / 反向搜索 |
| `check-agent` | AI 智能体：通道 ↔ 工具一致性等 |
| `check-perf` | 加载性能：并发池 / 目录签名 / 缓存语义 / `scanMods` 集成 |
| `check-workshop-meta` | 工坊名称与封面同步 |
| `check-savecodec` | 存档编解码：头与密钥常量、int64 精度、非法输入拒绝、真实存档往返与原子写入 |
| `check-mgmt` | 顺序模式 / 配置档案 / 备份恢复 / 卸载 / 元数据编辑 |

测试约定：

- 脚本不硬编码用户路径，存档根通过 `saveedit.locateSaveRoot(os.homedir())` 动态定位
- 依赖本机环境（网络可达、存在游戏存档）的用例标记 `SKIP` 而非 `FAIL`
- 用 esbuild 把 `electron/*.ts` 即时编译成 CJS 再 require，测的是真实实现而非测试内副本
- 不触碰真实游戏目录与真实 `state.json`，一律使用临时目录或独立测试档案

## 目录结构

```
electron/          主进程
  main.ts          入口与 IPC 注册
  core.ts          Mod 扫描、启用/禁用、排序、备份等核心逻辑
  workshop.ts      Steam 创意工坊
  queue.ts         下载队列
  saveedit.ts      存档读写与槽位管理
  savecodec.ts     存档加解密（21 字节头 / 23 字节密钥 / int64 精度保护）
  inject.ts        游戏内注入桥通信（内存读写）
  agent*.ts        AI 助手
  data/            游戏数据字典（属性/物品/气运/境界/难度/货币）
src/
  views/           13 个页面
  components/      18 个组件
  store.ts         全局状态
scripts/           自检脚本与构建辅助脚本
build/             应用图标
```

## 说明

- 存档加解密密钥、内存注入实现包含在源码中，请勿公开分发。
- `npp-ref/`（验收截图与 Chromium 测试档案）、`release/`、`out/`、`node_modules/` 均不入库。
