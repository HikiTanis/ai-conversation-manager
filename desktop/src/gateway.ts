import { invoke, isTauri } from "@tauri-apps/api/core";
import type {
  Gateway,
  GlassMode,
  HistoryRangeKey,
  LiveSpeedState,
  LiveTickPoint,
  OperationRequest,
  PrivacyAndSearchSettings,
  Provider,
  ReadRequest,
  SearchHit,
  SearchIndexStatus,
  SessionTelemetryDetail,
  TelemetrySnapshot,
  UsageHistoryReport,
} from "./types";

export const gateway: Gateway = {
  async operate<T>(request: OperationRequest): Promise<T> {
    if (!isTauri())
      throw new Error("Open the desktop app to manage local data.");
    return invoke<T>("run_operation", { request });
  },
  async read<T>(request: ReadRequest): Promise<T> {
    if (!isTauri())
      throw new Error(
        "请用 Tauri 桌面程序打开以读取本地数据。浏览器演示仅使用合成数据。 / Open the desktop app to read local data.",
      );
    return invoke<T>("read_catalog", { request });
  },
  async getTelemetry(forceRefresh = false): Promise<TelemetrySnapshot> {
    if (!isTauri()) throw new Error("Desktop telemetry requires Tauri runtime.");
    return invoke<TelemetrySnapshot>("get_telemetry_snapshot", { forceRefresh });
  },
  async getUsageHistory(
    rangeKey: HistoryRangeKey = "30d",
    providerFilter = "all",
  ): Promise<UsageHistoryReport> {
    if (!isTauri()) throw new Error("Desktop history requires Tauri runtime.");
    return invoke<UsageHistoryReport>("get_usage_history", {
      rangeKey,
      providerFilter,
    });
  },
  async getLiveSeries(): Promise<LiveTickPoint[]> {
    if (!isTauri()) return [];
    return invoke<LiveTickPoint[]>("get_live_series");
  },
  async getLiveState(): Promise<LiveSpeedState> {
    return invoke<LiveSpeedState>("get_live_state");
  },
  async getSessionTelemetry(
    provider: Provider,
    sessionId: string,
    sessionPath?: string,
  ): Promise<SessionTelemetryDetail> {
    if (!isTauri()) throw new Error("Desktop telemetry requires Tauri runtime.");
    return invoke<SessionTelemetryDetail>("get_session_telemetry", {
      provider,
      sessionId,
      sessionPath: sessionPath ?? null,
    });
  },
  async getPrivacySettings(): Promise<PrivacyAndSearchSettings> {
    if (!isTauri()) throw new Error("Desktop settings require Tauri runtime.");
    return invoke<PrivacyAndSearchSettings>("get_privacy_settings");
  },
  async savePrivacySettings(
    settings: PrivacyAndSearchSettings,
  ): Promise<SearchIndexStatus> {
    if (!isTauri()) throw new Error("Desktop settings require Tauri runtime.");
    return invoke<SearchIndexStatus>("save_privacy_settings", { settings });
  },
  async getSearchStatus(): Promise<SearchIndexStatus> {
    if (!isTauri()) throw new Error("Desktop search requires Tauri runtime.");
    return invoke<SearchIndexStatus>("get_search_status");
  },
  async rebuildSearchIndex(): Promise<SearchIndexStatus> {
    if (!isTauri()) throw new Error("Desktop search requires Tauri runtime.");
    return invoke<SearchIndexStatus>("rebuild_search_index");
  },
  async clearSearchIndex(): Promise<SearchIndexStatus> {
    if (!isTauri()) throw new Error("Desktop search requires Tauri runtime.");
    return invoke<SearchIndexStatus>("clear_search_index");
  },
  async searchConversations(
    query: string,
    limit = 30,
  ): Promise<SearchHit[]> {
    if (!isTauri()) return [];
    return invoke<SearchHit[]>("search_conversations", { query, limit });
  },
  async setWindowAppearance(
    glassMode: GlassMode,
    dark: boolean | null,
  ): Promise<void> {
    if (!isTauri()) return;
    await invoke("set_window_appearance", { glassMode, dark });
  },
  async setFramelessTitlebar(enabled: boolean): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("set_frameless_titlebar", { enabled });
  },
  async getPopoverPinned(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("get_popover_pinned");
  },
  async setPopoverPinned(pinned: boolean): Promise<boolean> {
    if (!isTauri()) return pinned;
    return invoke<boolean>("set_popover_pinned", { pinned });
  },
  async toggleHud(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("toggle_orb");
  },
  async toggleOrb(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("toggle_orb");
  },
  async togglePopover(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("toggle_popover");
  },
  async toggleTaskbar(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("toggle_taskbar");
  },
  async openPage(page: string): Promise<void> {
    if (!isTauri()) return;
    await invoke("open_page", { page });
  },
  async focusSession(
    provider: Provider,
    sessionId: string,
    sessionPath?: string,
  ): Promise<void> {
    if (!isTauri()) return;
    await invoke("focus_session", {
      provider,
      sessionId,
      sessionPath: sessionPath ?? null,
    });
  },
};
