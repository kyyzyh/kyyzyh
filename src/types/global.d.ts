export {};

declare global {
  interface Window {
    guigu: import("../../electron/preload").GuiguApi;
  }
}

export type {
  AppSettings,
  AppState,
  BackupInfo,
  ConflictGroup,
  ConflictModRef,
  ConflictReport,
  DependencyIssue,
  DependencyReport,
  FileSearchHit,
  FileSearchReport,
  GameConfig,
  GameDirCheck,
  HealthIssue,
  HealthReport,
  HistoryRecord,
  ImportCandidate,
  ImportProgress,
  ImportResult,
  LogIssue,
  LogReport,
  ModMeta,
  ModStatus,
  OpResult,
  OrderMode,
  PreflightIssue,
  PreflightResult,
  ProfileExport,
  SaveCatalog,
  SaveEditResult,
  SaveSlot,
  PlayerSnapshot,
  PlayerAttribute,
  InventoryItem,
  DestinyEntry,
  AttributeSpec,
  SaveSnapshot,
  TagStat,
  TranslateResult,
  TranslateSettings,
  TreeNode
} from "../../electron/types";

export type { DownloadedItem, SteamEnv } from "../../electron/steam";
export type { ToolBrief } from "../../electron/agenttools";
export type {
  AgentApproval,
  AgentChatItem,
  AgentEvent,
  AgentMessage,
  AgentRisk,
  AgentScope,
  AgentSettings,
  AgentStatus,
  AgentToolCall,
  AgentToolDef
} from "../../electron/agenttypes";
export type { QueueItem, QueueSnapshot, QueueState, UpdateInfo } from "../../electron/queue";
export type {
  WorkshopDetail,
  WorkshopItem,
  WorkshopLibrary,
  WorkshopLibraryItem,
  WorkshopList,
  WorkshopSort
} from "../../electron/workshop";
