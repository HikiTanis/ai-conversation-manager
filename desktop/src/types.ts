export const providers = [
  "codex",
  "dsh",
  "antigravity",
  "opencode",
  "claude-code",
  "gemini-cli",
] as const;

export type Provider = (typeof providers)[number];

export const providerNames: Record<Provider, string> = {
  codex: "Codex",
  dsh: "DSH",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  "claude-code": "Claude Code",
  "gemini-cli": "Gemini CLI",
};

export const providerColors: Record<Provider, string> = {
  codex: "#079875",
  dsh: "#4f46e5",
  antigravity: "#6366f1",
  opencode: "#10b981",
  "claude-code": "#d97757",
  "gemini-cli": "#3b82f6",
};

export type Language = "zh" | "en";
export type ArchiveFilter = "all" | "active" | "archived";
export type ThemeMode = "system" | "light" | "dark";
export type GlassMode = "liquid" | "balanced" | "pure";
export type MetricProvenance = "measured" | "estimated" | "unavailable";

export interface HarnessCapabilities {
  liveSpeed: boolean;
  tokenUsage: boolean;
  quota: boolean;
  toolTrace: boolean;
  preview: boolean;
  backupImport: boolean;
  deleteTrash: boolean;
  archive: boolean;
  repairRecover: boolean;
  macWriteGated: boolean;
}

export interface HarnessDescriptor {
  id: Provider;
  displayName: string;
  shortName: string;
  category: string;
  brandColor: string;
  defaultHome: string;
  detected: boolean;
  sourceNote: string;
  capabilities: HarnessCapabilities;
}

export interface LiveSpeedState {
  active: boolean;
  provider: string;
  sessionId?: string | null;
  sessionTitle?: string | null;
  model?: string | null;
  outputTokPerSec?: number | null;
  speedProvenance: MetricProvenance;
  ttftMs?: number | null;
  ttftProvenance: MetricProvenance;
  activeTool?: string | null;
  sseConnected: boolean;
  sseUrl: string;
  updatedAtMs: number;
  note: string;
}

export interface SubscriptionQuota {
  provider: string;
  sourceLabel: string;
  planType?: string | null;
  windowLabel: string;
  usedPercent?: number | null;
  resetsAt?: string | null;
  provenance: MetricProvenance;
  note: string;
}

export interface SessionTelemetrySummary {
  provider: Provider;
  sourceOrigin: string;
  sessionId: string;
  parentId?: string | null;
  title: string;
  projectTitle: string;
  projectPath: string;
  sessionPath: string;
  updatedAt: string;
  updatedMs: number;
  activeRecently: boolean;
  model?: string | null;
  modelCalls: number;
  visibleReplies: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  tokenProvenance: MetricProvenance;
  apiEstimatedUsd?: number | null;
  costProvenance: MetricProvenance;
  avgTokPerSec?: number | null;
  speedProvenance: MetricProvenance;
  ttftMs?: number | null;
  ttftProvenance: MetricProvenance;
  toolCallCount: number;
  toolErrorCount: number;
  notes: string[];
}

export interface ModelCallRecord {
  index: number;
  timestamp: string;
  model?: string | null;
  hasVisibleReply: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  durationMs?: number | null;
  tokPerSec?: number | null;
  speedProvenance: MetricProvenance;
  ttftMs?: number | null;
  ttftProvenance: MetricProvenance;
  apiEstimatedUsd?: number | null;
  toolNames: string[];
}

export interface ToolCallRecord {
  index: number;
  name: string;
  status: string;
  timestamp: string;
  durationMs?: number | null;
  summary: string;
}

export interface SessionTelemetryDetail {
  summary: SessionTelemetrySummary;
  modelCalls: ModelCallRecord[];
  toolCalls: ToolCallRecord[];
}

export interface ProjectCostAttribution {
  projectTitle: string;
  projectPath: string;
  providers: string[];
  providerTokens?: Record<string, number>;
  sessionCount: number;
  modelCalls: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  apiEstimatedUsd?: number | null;
  costProvenance: MetricProvenance;
}

export interface ProviderRollup {
  provider: string;
  sessionCount: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  apiEstimatedUsd?: number | null;
  toolCallCount: number;
}

export interface TelemetrySnapshot {
  generatedAtMs: number;
  telemetryEnabled: boolean;
  harnesses: HarnessDescriptor[];
  live: LiveSpeedState;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalModelCalls: number;
  totalToolCalls: number;
  totalApiEstimatedUsd?: number | null;
  costProvenance: MetricProvenance;
  subscriptionQuotas: SubscriptionQuota[];
  providerRollups: ProviderRollup[];
  projectAttributions: ProjectCostAttribution[];
  sessions: SessionTelemetrySummary[];
  deduplicationNotes: string[];
  scannedSessions?: number;
  scanScopeNote?: string;
}

export interface PrivacyAndSearchSettings {
  telemetryEnabled: boolean;
  contentIndexEnabled: boolean;
  offlineMode: boolean;
  excludedProjects: string[];
  opencodeSseUrl: string;
  opencodeSseEnabled: boolean;
  claudeStatuslinePath: string;
  orbEnabled?: boolean;
  taskbarEnabled?: boolean;
  taskbarOffsetX?: number;
  framelessTitlebar?: boolean;
  popoverPinned?: boolean;
}

export type HistoryRangeKey =
  | "today"
  | "yesterday"
  | "7d"
  | "30d"
  | "90d"
  | "year"
  | "all";

export interface DailyProviderSlice {
  provider: string;
  outputTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  requests: number;
  apiEstimatedUsd: number;
}

export interface DailyModelSlice {
  model: string;
  requests: number;
  outputTokens: number;
  sharePct: number;
  avgTokPerSec?: number | null;
  apiEstimatedUsd?: number | null;
}

export interface DailyHistoryPoint {
  date: string;
  label: string;
  weekday: string;
  outputTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  requests: number;
  unpricedRequests: number;
  apiEstimatedUsd: number;
  avgTokPerSec?: number | null;
  peakTokPerSec?: number | null;
  byProvider: DailyProviderSlice[];
  topModels: DailyModelSlice[];
}

export interface EffortBreakdownRow {
  level: string;
  label: string;
  sharePct: number;
  requests: number;
  outputTokens: number;
  avgTokPerSec?: number | null;
}

export interface ModelBreakdownRow {
  model: string;
  providers: string[];
  requests: number;
  outputTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  avgTokPerSec?: number | null;
  apiEstimatedUsd?: number | null;
}

export interface AgentTreeItem {
  provider: Provider;
  sessionId: string;
  parentId?: string | null;
  title: string;
  projectTitle: string;
  sessionPath: string;
  model?: string | null;
  effort: string;
  isSubagent: boolean;
  active: boolean;
  perfScore?: number | null;
  liveTokPerSec?: number | null;
  outputTokens: number;
  inputTokens: number;
  updatedMs: number;
}

export interface UsageHistoryReport {
  rangeKey: string;
  startDate: string;
  endDate: string;
  dayCount: number;
  providerFilter: string;
  totalOutputTokens: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalRequests: number;
  activeDays: number;
  peakInputDay?: string | null;
  avgTokPerSec?: number | null;
  speedProvenance: MetricProvenance;
  totalApiEstimatedUsd: number;
  dailyAvgUsd: number;
  unpricedRequests: number;
  outputDeltaPct?: number | null;
  speedDeltaPct?: number | null;
  todayOutputTokens: number;
  todayInputTokens: number;
  daily: DailyHistoryPoint[];
  efforts: EffortBreakdownRow[];
  models: ModelBreakdownRow[];
  agents: AgentTreeItem[];
}

export interface LiveTickPoint {
  timestampMs: number;
  label: string;
  tokPerSec: number | null;
  generatingCount: number;
  toolCount: number;
}

export interface SearchHit {
  provider: Provider;
  sessionId: string;
  title: string;
  projectTitle: string;
  projectPath: string;
  sessionPath: string;
  snippet: string;
}

export interface SearchIndexStatus {
  enabled: boolean;
  indexedSessions: number;
  dbBytes: number;
  excludedProjects: string[];
}

export interface Session {
  id: string;
  title: string;
  path: string;
  archived: boolean;
  subagent: boolean;
  parentId?: string;
  parentTitle?: string;
  purpose?: string;
  updated: string;
  bytes: number;
  source: string;
  compressed: boolean;
}

export interface Project {
  id: string;
  title: string;
  path: string;
  sessions: Session[];
  canBackupFiles?: boolean;
}

export interface Catalog {
  provider: Provider;
  home: string;
  projects: Project[];
  warnings: string[];
}

export interface MessageToolCall {
  name: string;
  status?: string;
  durationMs?: number | null;
}

export interface Message {
  role: "user" | "assistant" | "notice";
  time: string;
  text: string;
  truncated: boolean;
  thinking?: string;
  toolCalls?: MessageToolCall[];
  model?: string;
}

export interface Preview {
  revision?: string;
  navigation?: {
    index: number;
    number: number;
    question: string;
    answer: string;
  }[];
  messages: Message[];
  total: number;
  nextOffset: number;
  hasMore: boolean;
}

export interface ReadRequest {
  sessionPath?: string;
  action: "list" | "preview" | "storage";
  provider: Provider;
  home?: string;
  language: Language;
  projectId?: string;
  id?: string;
  offset?: number;
}

export interface Gateway {
  read<T>(request: ReadRequest): Promise<T>;
  operate?<T>(request: OperationRequest): Promise<T>;
  getTelemetry?(forceRefresh?: boolean): Promise<TelemetrySnapshot>;
  getLiveState?(): Promise<LiveSpeedState>;
  getSessionTelemetry?(
    provider: Provider,
    sessionId: string,
    sessionPath?: string,
  ): Promise<SessionTelemetryDetail>;
  getPrivacySettings?(): Promise<PrivacyAndSearchSettings>;
  savePrivacySettings?(
    settings: PrivacyAndSearchSettings,
  ): Promise<SearchIndexStatus>;
  getSearchStatus?(): Promise<SearchIndexStatus>;
  rebuildSearchIndex?(): Promise<SearchIndexStatus>;
  clearSearchIndex?(): Promise<SearchIndexStatus>;
  searchConversations?(query: string, limit?: number): Promise<SearchHit[]>;
  setWindowAppearance?(
    glassMode: GlassMode,
    dark: boolean | null,
  ): Promise<void>;
  setFramelessTitlebar?(enabled: boolean): Promise<boolean>;
  getPopoverPinned?(): Promise<boolean>;
  setPopoverPinned?(pinned: boolean): Promise<boolean>;
  toggleHud?(): Promise<boolean>;
  toggleOrb?(): Promise<boolean>;
  togglePopover?(): Promise<boolean>;
  toggleTaskbar?(): Promise<boolean>;
  openPage?(page: string): Promise<void>;
  getUsageHistory?(
    rangeKey?: HistoryRangeKey,
    providerFilter?: string,
  ): Promise<UsageHistoryReport>;
  getLiveSeries?(): Promise<LiveTickPoint[]>;
  focusSession?(
    provider: Provider,
    sessionId: string,
    sessionPath?: string,
  ): Promise<void>;
}

export type OperationAction =
  | "backup"
  | "packageInfo"
  | "inspect"
  | "import"
  | "trash"
  | "restore"
  | "purge"
  | "trashProject"
  | "planTrashProject"
  | "planDelete"
  | "delete"
  | "archive"
  | "unarchive"
  | "recover"
  | "planRepair"
  | "repair";

export interface OperationRequest {
  action: OperationAction;
  provider: Provider;
  home?: string;
  language: Language;
  id?: string;
  ids?: string[];
  projectIds?: string[];
  output?: string;
  package?: string;
  target?: string;
  mode?: "merge" | "copy";
  conflict?: "empty" | "skip" | "overwrite";
  token?: string;
  projectMode?: "none" | "recycle" | "permanent";
  includeFiles?: boolean;
  map?: boolean;
  restoreFiles?: boolean;
  permanent?: boolean;
  batch?: boolean;
  projectConfirmation?: string;
}

export interface StorageSummary {
  bytes: number;
  files: number;
  directories: number;
  skipped: number;
  error?: string;
}

export interface PackageSummary {
  raw: boolean;
  created: string;
  bytes: number;
  mainCount: number;
  subagentCount: number;
  projects: {
    title: string;
    path: string;
    targetFolder: string;
    hasFiles: boolean;
  }[];
  hasFiles: boolean;
  fileCount: number;
  fileBytes: number;
  suggestedTarget: string;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

export function formatTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatUsd(usd: number | null | undefined) {
  if (usd === null || usd === undefined || Number.isNaN(usd)) return "—";
  if (usd < 0.01 && usd > 0) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function provenanceLabel(p: MetricProvenance, lang: Language) {
  if (p === "measured") return lang === "zh" ? "实测" : "Measured";
  if (p === "estimated") return lang === "zh" ? "估算" : "Estimated";
  return lang === "zh" ? "暂无数据" : "Unavailable";
}

export function filterSessions(
  sessions: Session[],
  kind: "main" | "subagent",
  archive: ArchiveFilter,
  query: string,
) {
  const needle = query.trim().toLocaleLowerCase();
  return sessions.filter(
    (s) =>
      s.subagent === (kind === "subagent") &&
      (archive === "all" || s.archived === (archive === "archived")) &&
      [s.title, s.id, s.path].some((v) =>
        v.toLocaleLowerCase().includes(needle),
      ),
  );
}
