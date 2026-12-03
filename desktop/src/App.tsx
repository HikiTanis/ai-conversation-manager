import { ConversationView } from "./ConversationView";
import { CockpitView } from "./CockpitView";
import { UsageHistoryView } from "./UsageHistoryView";
import { SearchView, SettingsAndPrivacyView } from "./SearchAndPrivacyView";
import { Icon } from "./components/Icon";
import { Operations, type Command } from "./Operations";
import { Updates } from "./Updates";
import { version as appVersion } from "../package.json";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  CurrentLive,
  LiveProvider,
  applyGlassSliders,
  formatLiveRate,
  onNativeEvent,
  readGlassSliders,
  whileVisible,
} from "./liveTelemetry";
import { PerfOverlay, usePerfProfiler } from "./components/PerfOverlay";
import { open } from "@tauri-apps/plugin-dialog";
import { Button, Input, Card, Dialog, Menu } from "./components/ui";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { gateway as nativeGateway } from "./gateway";
import { demoGateway } from "./demo";
import {
  UNLINKED_PROJECT_KEY,
  buildUnifiedVault,
  filterUnifiedSessions,
  isWritableProvider,
  normalizeWorkspacePath,
  summarizeSelection,
  type UnifiedSession,
} from "./unifiedVault";
import {
  formatBytes,
  formatTokens,
  providers,
  providerColors,
  providerNames,
  type StorageSummary,
  type ArchiveFilter,
  type Catalog,
  type Gateway,
  type GlassMode,
  type Language,
  type Preview,
  type PrivacyAndSearchSettings,
  type Provider,
  type SearchHit,
  type SearchIndexStatus,
  type Session,
  type SessionTelemetryDetail,
  type SessionTelemetrySummary,
  type TelemetrySnapshot,
  type ThemeMode,
} from "./types";

type Page = "cockpit" | "history" | "manage" | "import" | "search" | "settings";
type VaultViewMode = "project" | "timeline";

export interface VaultTarget {
  projectPath?: string;
  projectTitle?: string;
  provider?: Provider;
  sessionId?: string;
  sessionPath?: string;
  openTranscript?: boolean;
}

function preference(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Browsing remains available without persistence. */
  }
}

const defaultPrivacySettings: PrivacyAndSearchSettings = {
  telemetryEnabled: true,
  contentIndexEnabled: false,
  offlineMode: false,
  excludedProjects: [],
  opencodeSseUrl: "http://127.0.0.1:4096",
  opencodeSseEnabled: false,
  claudeStatuslinePath: "",
  orbEnabled: true,
  taskbarEnabled: true,
  taskbarOffsetX: 0,
  framelessTitlebar: false,
  popoverPinned: false,
};

const defaultSearchStatus: SearchIndexStatus = {
  enabled: false,
  indexedSessions: 0,
  dbBytes: 0,
  excludedProjects: [],
};

function LiveStatusButton({
  snapshot,
  onClick,
}: {
  snapshot: TelemetrySnapshot | null;
  onClick: () => void;
}) {
  const live = useContext(CurrentLive) ?? snapshot?.live;
  if (!live || snapshot?.telemetryEnabled === false || (!snapshot && !live.active))
    return null;
  const speed = formatLiveRate(live);
  return (
    <button
      type="button"
      className="live-mini-pill num"
      onClick={onClick}
      title={live.note}
    >
      <span className={"live-dot" + (live.active ? " pulsing" : "")} />
      <span>
        {speed != null
          ? speed + " tok/s"
          : live.active || !snapshot
            ? "— tok/s"
            : formatTokens(
                snapshot.totalInputTokens + snapshot.totalOutputTokens,
              )}
      </span>
    </button>
  );
}

export default function App({
  gateway = nativeGateway,
  initialPage,
}: {
  gateway?: Gateway;
  initialPage?: Page;
}) {
  // Active writable harness used for Import / Trash / Repair / Recover modal defaults
  const [opsProvider, setOpsProvider] = useState<Provider>(() => {
    const saved = preference("preview.provider", "codex");
    return providers.find((p) => p === saved && isWritableProvider(p)) ?? "codex";
  });
  const [sourceFilter, setSourceFilter] = useState<"all" | Provider>(() => {
    const saved = preference("prism.vaultSource", "");
    if (saved === "all") return "all";
    const found = providers.find((p) => p === saved);
    if (found) return found;
    // Preserve explicit legacy preference if set before unified vault existed
    const legacy = preference("preview.provider", "");
    if (legacy && providers.includes(legacy as Provider) && gateway !== nativeGateway) {
      return legacy as Provider;
    }
    return "all";
  });
  const [vaultView, setVaultView] = useState<VaultViewMode>(() =>
    preference("prism.vaultView", "project") === "timeline"
      ? "timeline"
      : "project",
  );
  const [lang, setLang] = useState<Language>(() =>
    preference("preview.language", "zh") === "en" ? "en" : "zh",
  );
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = preference("prism.theme", "system");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [glassMode, setGlassMode] = useState<GlassMode>(() => {
    const saved = preference("prism.glass", "liquid");
    return saved === "balanced" || saved === "pure" ? saved : "liquid";
  });
  const [demo, setDemo] = useState(gateway === nativeGateway && !isTauri());
  const [customHomes, setCustomHomes] = useState<Partial<Record<Provider, string>>>({});
  const [homeTargetProvider, setHomeTargetProvider] = useState<Provider>(opsProvider);
  const [homeDraft, setHomeDraft] = useState("");
  const [homeOpen, setHomeOpen] = useState(false);

  // Unified multi-harness catalog state
  const [catalogs, setCatalogs] = useState<Partial<Record<Provider, Catalog>>>({});
  const [selectedProjectKey, setSelectedProjectKey] = useState("");
  const [query, setQuery] = useState("");
  const [projectQuery, setProjectQuery] = useState("");
  const [kind, setKind] = useState<"main" | "subagent">("main");
  const [archive, setArchive] = useState<ArchiveFilter>("active");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusedKey, setFocusedKey] = useState<string>("");
  const [pendingTarget, setPendingTarget] = useState<VaultTarget | null>(null);

  const [page, setPage] = useState<Page>(() => {
    if (initialPage) return initialPage;
    return gateway === nativeGateway ? "cockpit" : "manage";
  });
  const [catalogBusy, setBusy] = useState(false);
  const [operationBusy, setOperationBusy] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const busy = catalogBusy || operationBusy || updateBusy;
  const [command, setCommand] = useState<Command | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [previewSession, setPreviewSession] = useState<Session | null>(null);
  const [previewProvider, setPreviewProvider] = useState<Provider>("codex");
  const [previewProjectId, setPreviewProjectId] = useState<string>("");
  const [previewHome, setPreviewHome] = useState<string>("");
  const [previewTelemetry, setPreviewTelemetry] =
    useState<SessionTelemetrySummary | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [notice, setNotice] = useState("");
  const [homeError, setHomeError] = useState("");
  const [storage, setStorage] = useState<StorageSummary | null>(null);

  // PrismDeck Telemetry, Search & Privacy states
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [telemetryBusy, setTelemetryBusy] = useState(false);
  const [telemetryError, setTelemetryError] = useState("");
  const [detail, setDetail] = useState<SessionTelemetryDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [privacy, setPrivacy] = useState<PrivacyAndSearchSettings>(
    defaultPrivacySettings,
  );
  const [privacySource, setPrivacySource] = useState<Gateway | null>(null);
  const [searchStatus, setSearchStatus] =
    useState<SearchIndexStatus>(defaultSearchStatus);
  const [orbActive, setOrbActive] = useState(true);
  const [popoverActive, setPopoverActive] = useState(false);
  const [taskbarActive, setTaskbarActive] = useState(true);
  const {
    perf,
    toggle: togglePerf,
    reset: resetPerf,
    stop: stopPerf,
  } = usePerfProfiler();

  useEffect(() => {
    const { alpha, rim } = readGlassSliders();
    applyGlassSliders(alpha, rim, false);
  }, []);

  useEffect(() => {
    setOrbActive(privacy.orbEnabled ?? true);
    setTaskbarActive(privacy.taskbarEnabled ?? true);
  }, [privacy.orbEnabled, privacy.taskbarEnabled]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const generation = useRef(0),
    previewGeneration = useRef(0);
  const previewDialog = useRef<HTMLDialogElement>(null),
    homeDialog = useRef<HTMLDialogElement>(null);
  const t = (zh: string, en: string) => (lang === "zh" ? zh : en);
  const api = demo ? demoGateway : gateway;
  const privacyWrites = useMemo(
    () => ({
      saved: null as PrivacyAndSearchSettings | null,
      pending: Promise.resolve(),
      active: true,
    }),
    [api],
  );

  // Apply theme & Liquid Glass mode to DOM and OS vibrancy
  useEffect(() => {
    const resolveDark = () => {
      if (theme === "dark") return true;
      if (theme === "light") return false;
      return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    };
    const apply = () => {
      const dark = resolveDark();
      document.documentElement.classList.toggle("native-glass", isTauri());
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      document.documentElement.dataset.glass = glassMode;
      void api.setWindowAppearance?.(
        glassMode,
        theme === "system" ? null : dark,
      );
    };
    apply();
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener?.("change", apply);
    return () => mq?.removeEventListener?.("change", apply);
  }, [theme, glassMode, api]);

  const pendingTelemetry = useRef<Promise<unknown> | null>(null);
  const loadTelemetry = useCallback(
    (forceRefresh = false) => {
      if (!api.getTelemetry || (pendingTelemetry.current && !forceRefresh))
        return;
      setTelemetryBusy(true);
      setTelemetryError("");
      const request = api.getTelemetry(forceRefresh);
      pendingTelemetry.current = request;
      void request
        .then((snap) => {
          if (pendingTelemetry.current === request) setTelemetry(snap);
        })
        .catch((e) => {
          if (pendingTelemetry.current === request)
            setTelemetryError(String(e));
        })
        .finally(() => {
          if (pendingTelemetry.current === request) {
            pendingTelemetry.current = null;
            setTelemetryBusy(false);
          }
        });
    },
    [api],
  );

  useEffect(() => {
    let active = true;
    setTelemetry(null);
    privacyWrites.active = true;
    privacyWrites.pending =
      api
        .getPrivacySettings?.()
        .then((v) => {
          if (active) {
            privacyWrites.saved = v;
            setPrivacy(v);
            setPrivacySource(api);
          }
        })
        .catch(() => {}) ?? Promise.resolve();
    void api
      .getSearchStatus?.()
      .then((v) => {
        if (active) setSearchStatus(v);
      })
      .catch(() => {});
    return () => {
      active = false;
      privacyWrites.active = false;
      pendingTelemetry.current = null;
    };
  }, [api, privacyWrites]);

  const cockpitOpen = page === "cockpit";
  useEffect(
    () =>
      whileVisible(() => {
        loadTelemetry();
        const timer = cockpitOpen
          ? setInterval(loadTelemetry, 30_000)
          : undefined;
        return () => clearInterval(timer);
      }),
    [cockpitOpen, loadTelemetry, refresh],
  );

  // Window navigation is needed even when the main window is hidden.
  useEffect(() => {
    if (!isTauri() || demo) return;
    let alive = true;
    const offFocus = onNativeEvent<{
      provider: Provider;
      sessionId: string;
      sessionPath?: string;
    }>("prism://focus-session", (payload) => {
      setPage("cockpit");
      setDetailBusy(true);
      void api
        .getSessionTelemetry?.(
          payload.provider,
          payload.sessionId,
          payload.sessionPath,
        )
        .then((d) => {
          if (alive) setDetail(d);
        })
        .catch((e) => {
          if (alive) setNotice(String(e));
        })
        .finally(() => {
          if (alive) setDetailBusy(false);
        });
    });
    const offLatest = onNativeEvent("prism://open-latest-session", () => {
      setPage("cockpit");
      loadTelemetry();
    });
    const offNavigate = onNativeEvent<string>(
      "prism://navigate-page",
      (target) => {
        if (
          ["cockpit", "history", "manage", "import", "search", "settings"].includes(
            target,
          )
        ) {
          setPage(target as Page);
        }
      },
    );
    return () => {
      alive = false;
      offFocus();
      offLatest();
      offNavigate();
    };
  }, [api, demo, loadTelemetry]);

  // Keyboard shortcut Ctrl/Cmd + K -> Search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPage("search");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Defer loading the unified catalog until Conversations, Import, Home dialog, or Operations needs it.
  const [catalogRequested, setCatalogRequested] = useState(false);
  const needsCatalog =
    catalogRequested ||
    page === "manage" ||
    page === "import" ||
    homeOpen ||
    !!command ||
    !!pendingTarget;
  useEffect(() => {
    if (needsCatalog) setCatalogRequested(true);
  }, [needsCatalog]);

  // Load ALL 6 Harnesses concurrently into the Unified Vault!
  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    if (!needsCatalog) return;
    const token = ++generation.current;
    ++previewGeneration.current;
    setBusy(true);
    setError("");
    setPreviewSession(null);
    setPreview(null);
    setPreviewBusy(false);

    const targetProviders: readonly Provider[] = providers;
    Promise.allSettled(
      targetProviders.map((p) =>
        api
          .read<Catalog>({
            action: "list",
            provider: p,
            home: customHomes[p] || "",
            language: lang,
          })
          .then((cat) => [p, cat] as const),
      ),
    )
      .then((results) => {
        if (token !== generation.current) return;
        const nextCatalogs: Partial<Record<Provider, Catalog>> = {};
        const failures: string[] = [];
        for (const r of results) {
          if (r.status === "fulfilled") {
            const [p, cat] = r.value;
            nextCatalogs[p] = cat;
          } else {
            failures.push(String(r.reason));
          }
        }
        if (Object.keys(nextCatalogs).length === 0 && failures.length > 0) {
          setCatalogs({});
          setError(failures[0]);
        } else {
          setCatalogs(nextCatalogs);
        }
      })
      .finally(() => {
        if (token === generation.current) setBusy(false);
      });

    return () => {
      ++generation.current;
      ++previewGeneration.current;
    };
  }, [needsCatalog, customHomes, lang, api, refresh]);

  const vault = useMemo(
    () => buildUnifiedVault(catalogs, lang),
    [catalogs, lang],
  );

  // Filter projects by active source pill & project search query
  const filteredProjects = useMemo(() => {
    const pq = projectQuery.trim().toLocaleLowerCase();
    return vault.projects.filter((p) => {
      if (sourceFilter !== "all" && !p.providers.includes(sourceFilter))
        return false;
      if (!pq) return true;
      return (p.title + " " + p.path + " " + p.disambiguator)
        .toLocaleLowerCase()
        .includes(pq);
    });
  }, [vault.projects, sourceFilter, projectQuery]);

  // Keep a valid project selected in "project" view mode without clobbering user's choice when still valid
  useEffect(() => {
    if (!vault.projects.length) return;
    if (
      selectedProjectKey &&
      filteredProjects.some((p) => p.key === selectedProjectKey)
    )
      return;
    if (filteredProjects.length > 0 && !projectQuery.trim()) {
      setSelectedProjectKey(filteredProjects[0].key);
    }
  }, [vault.projects, filteredProjects, selectedProjectKey, projectQuery]);

  const activeProject = useMemo(
    () =>
      vault.projects.find((p) => p.key === selectedProjectKey) ??
      filteredProjects[0] ??
      null,
    [vault.projects, filteredProjects, selectedProjectKey],
  );

  // Sessions in current scope: selected unified project (project mode) OR all sessions across 6 harnesses (timeline mode)
  const scopeSessions = useMemo(() => {
    if (vaultView === "timeline") return vault.allSessions;
    return activeProject?.sessions ?? [];
  }, [vaultView, vault.allSessions, activeProject]);

  const sourceScopedSessions = useMemo(
    () =>
      sourceFilter === "all"
        ? scopeSessions
        : scopeSessions.filter((s) => s.provider === sourceFilter),
    [scopeSessions, sourceFilter],
  );

  const typed = useMemo(
    () =>
      sourceScopedSessions.filter(
        (s) => s.session.subagent === (kind === "subagent"),
      ),
    [sourceScopedSessions, kind],
  );

  const visible = useMemo(
    () =>
      filterUnifiedSessions(
        scopeSessions,
        sourceFilter,
        kind,
        archive,
        query,
      ),
    [scopeSessions, sourceFilter, kind, archive, query],
  );

  const selection = useMemo(
    () => summarizeSelection(selected, visible, vault.byKey),
    [selected, visible, vault.byKey],
  );

  const allVisibleSelected =
    visible.length > 0 && visible.every((s) => selected.has(s.key));

  // Primary writable source ref for current unified project (for storage size & "备份整个项目及文件")
  const activeWritableProjectRef = useMemo(() => {
    if (!activeProject) return null;
    if (sourceFilter !== "all" && isWritableProvider(sourceFilter)) {
      const exact = activeProject.sourceProjects.find(
        (sp) => sp.provider === sourceFilter && sp.writable,
      );
      if (exact) return exact;
    }
    return (
      activeProject.sourceProjects.find(
        (sp) => sp.writable && sp.canBackupFiles,
      ) ??
      activeProject.sourceProjects.find((sp) => sp.writable) ??
      null
    );
  }, [activeProject, sourceFilter]);

  useEffect(() => {
    setStorage(null);
    if (vaultView !== "project" || !activeWritableProjectRef) return;
    let current = true;
    const timer = setTimeout(() => {
      api
        .read<StorageSummary>({
          action: "storage",
          provider: activeWritableProjectRef.provider,
          home: activeWritableProjectRef.home,
          projectId: activeWritableProjectRef.projectId,
          language: lang,
        })
        .then((summary) => {
          if (current) setStorage(summary);
        })
        .catch((e) => {
          if (current)
            setStorage({
              bytes: 0,
              files: 0,
              directories: 0,
              skipped: 0,
              error: String(e),
            });
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [vaultView, activeWritableProjectRef, api, lang]);

  useEffect(() => {
    if (previewSession) previewDialog.current?.showModal();
    else previewDialog.current?.close();
  }, [previewSession]);

  useEffect(() => {
    if (homeOpen) homeDialog.current?.showModal();
    else homeDialog.current?.close();
  }, [homeOpen]);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(t("已复制到剪贴板", "Copied to clipboard"));
    } catch (e) {
      setNotice(t("复制失败：", "Could not copy: ") + String(e));
    }
  }

  const closePreview = () => {
    ++previewGeneration.current;
    setPreviewSession(null);
    setPreview(null);
    setPreviewTelemetry(null);
    setPreviewBusy(false);
  };

  const loadPreview = useCallback(
    async (
      session: Session,
      offset = 0,
      override?: {
        provider: Provider;
        projectId: string;
        telemetry?: SessionTelemetrySummary | null;
        home?: string;
      },
    ) => {
      const token = ++previewGeneration.current;
      const targetProvider = override?.provider ?? opsProvider;
      const targetProjectId = override?.projectId ?? "default";
      const targetHome =
        override !== undefined
          ? (override.home ?? "")
          : catalogs[targetProvider]?.home || customHomes[targetProvider] || "";
      setPreviewProvider(targetProvider);
      setPreviewProjectId(targetProjectId);
      setPreviewHome(targetHome);
      setPreviewSession(session);
      setPreviewTelemetry(override?.telemetry ?? null);
      setPreviewBusy(true);
      setPreviewError("");
      if (!offset) setPreview(null);
      try {
        const result = await api.read<Preview>({
          action: "preview",
          provider: targetProvider,
          home: targetHome,
          projectId: targetProjectId || "default",
          id: session.id,
          sessionPath: session.path,
          offset,
          language: lang,
        });
        if (token === previewGeneration.current)
          setPreview((old) => ({
            ...result,
            messages:
              offset && old
                ? [...old.messages, ...result.messages]
                : result.messages,
          }));
      } catch (e) {
        if (token === previewGeneration.current) setPreviewError(String(e));
      } finally {
        if (token === previewGeneration.current) setPreviewBusy(false);
      }
    },
    [api, catalogs, customHomes, lang, opsProvider],
  );

  // Resolve exact direct-navigation targets from Cockpit (Project Bar / Active Session / Session Row)
  useEffect(() => {
    if (!pendingTarget || catalogBusy) return;
    if (!vault.projects.length && !vault.allSessions.length) return;

    const target = pendingTarget;
    setPendingTarget(null);

    let matchedSession: UnifiedSession | undefined;
    if (target.sessionId) {
      matchedSession = vault.allSessions.find(
        (s) =>
          s.session.id === target.sessionId &&
          (!target.provider || s.provider === target.provider),
      );
    }

    let matchedProjectKey = "";
    if (matchedSession) {
      matchedProjectKey = matchedSession.unifiedProjectKey;
    } else if (target.projectPath) {
      const norm = normalizeWorkspacePath(target.projectPath);
      const exact = vault.projects.find((p) => p.key === norm);
      if (exact) matchedProjectKey = exact.key;
    }
    if (!matchedProjectKey && target.projectTitle) {
      const lower = target.projectTitle.trim().toLocaleLowerCase();
      const byTitle = vault.projects.find(
        (p) => p.title.toLocaleLowerCase() === lower,
      );
      if (byTitle) matchedProjectKey = byTitle.key;
    }
    if (!matchedProjectKey && target.projectPath === "") {
      const unlinked = vault.projects.find(
        (p) => p.key === UNLINKED_PROJECT_KEY,
      );
      if (unlinked) matchedProjectKey = unlinked.key;
    }

    // Ensure the target is visible without clobbering other unrelated filters unnecessarily
    if (
      matchedSession &&
      sourceFilter !== "all" &&
      sourceFilter !== matchedSession.provider
    ) {
      setSourceFilter("all");
      remember("prism.vaultSource", "all");
    } else if (
      matchedProjectKey &&
      sourceFilter !== "all" &&
      !vault.projects
        .find((p) => p.key === matchedProjectKey)
        ?.providers.includes(sourceFilter)
    ) {
      setSourceFilter("all");
      remember("prism.vaultSource", "all");
    }

    if (matchedProjectKey) {
      setVaultView("project");
      remember("prism.vaultView", "project");
      setProjectQuery("");
      setSelectedProjectKey(matchedProjectKey);
    }
    if (matchedSession) {
      setKind(matchedSession.session.subagent ? "subagent" : "main");
      setArchive("all");
      setQuery("");
      setFocusedKey(matchedSession.key);
      if (target.openTranscript) {
        void loadPreview(matchedSession.session, 0, {
          provider: matchedSession.provider,
          projectId: matchedSession.originalProjectId,
          home: matchedSession.home,
        });
      }
    }
  }, [pendingTarget, catalogBusy, vault, sourceFilter, loadPreview]);

  function openVaultTarget(target: VaultTarget) {
    setPage("manage");
    setPendingTarget(target);
  }

  function changeSourceFilter(next: "all" | Provider) {
    if (busy || previewBusy) return;
    setSourceFilter(next);
    remember("prism.vaultSource", next);
    if (next !== "all" && isWritableProvider(next)) {
      setOpsProvider(next);
      remember("preview.provider", next);
    }
  }

  function changeVaultView(next: VaultViewMode) {
    setVaultView(next);
    remember("prism.vaultView", next);
  }

  function toggleSelectionKey(key: string) {
    setSelected((old) => {
      const next = new Set(old);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  async function inspectTelemetrySession(s: SessionTelemetrySummary) {
    setDetailBusy(true);
    try {
      const d = await api.getSessionTelemetry?.(
        s.provider,
        s.sessionId,
        s.sessionPath,
      );
      if (d) setDetail(d);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setDetailBusy(false);
    }
  }

  function openTranscriptFromTelemetry(s: SessionTelemetrySummary) {
    const synthSession: Session = {
      id: s.sessionId,
      title: s.title,
      path: s.sessionPath,
      archived: false,
      subagent: false,
      updated: s.updatedAt,
      bytes: 0,
      source: providerNames[s.provider],
      compressed: false,
    };
    void loadPreview(synthSession, 0, {
      provider: s.provider,
      projectId: s.projectPath || s.projectTitle || "default",
      telemetry: s,
      home: catalogs[s.provider]?.home || "",
    });
  }

  function openTranscriptFromSearch(hit: SearchHit) {
    const synthSession: Session = {
      id: hit.sessionId,
      title: hit.title,
      path: hit.sessionPath,
      archived: false,
      subagent: false,
      updated: "",
      bytes: 0,
      source: providerNames[hit.provider],
      compressed: false,
    };
    void loadPreview(synthSession, 0, {
      provider: hit.provider,
      projectId: hit.projectPath || hit.projectTitle || "default",
      home: catalogs[hit.provider]?.home || "",
    });
  }

  async function updatePrivacy(next: PrivacyAndSearchSettings) {
    const keys = Object.keys(next) as (keyof PrivacyAndSearchSettings)[];
    const changes = Object.fromEntries(
      keys
        .filter((key) => next[key] !== privacy[key])
        .map((key) => [key, next[key]]),
    );
    const save = privacyWrites.pending.then(async () => {
      if (!privacyWrites.active) return;
      if (!api.savePrivacySettings)
        throw new Error(t("无法保存本机设置", "Settings are unavailable"));
      const previous =
        privacyWrites.saved ?? (await api.getPrivacySettings?.()) ?? privacy;
      const merged = { ...previous, ...changes };
      const status = await api.savePrivacySettings(merged);
      if (!privacyWrites.active) return;
      privacyWrites.saved = merged;
      setSearchStatus(status);
      setPrivacy(merged);
      setPrivacySource(api);
      if (
        merged.telemetryEnabled !== previous.telemetryEnabled ||
        merged.claudeStatuslinePath !== previous.claudeStatuslinePath
      ) {
        if (!merged.telemetryEnabled) setTelemetry(null);
        pendingTelemetry.current = null;
        loadTelemetry();
      }
    });
    privacyWrites.pending = save.catch(() => {});
    try {
      await save;
    } catch (e) {
      setNotice(String(e));
      throw e;
    }
  }

  const frameless = Boolean(privacy.framelessTitlebar);
  const pageTitleMap: Record<Page, [string, string]> = {
    cockpit: ["实时驾驶舱", "Cockpit"],
    history: ["用量历史", "History"],
    manage: ["全部对话", "Conversations"],
    import: ["导入与恢复", "Import"],
    search: ["全文检索", "Search"],
    settings: ["隐私与外观", "Settings"],
  };
  const perfSceneLabel = previewSession
    ? t("长对话预览", "Transcript")
    : t(pageTitleMap[page][0], pageTitleMap[page][1]);

  const activeOpsCatalog = catalogs[opsProvider] ?? null;
  const activeOpsHome =
    activeOpsCatalog?.home || customHomes[opsProvider] || "";

  const totalVaultSessions = vault.allSessions.length;

  return (
    <LiveProvider api={api}>
      <div className={`app prism-app ${frameless ? "frameless-win" : ""}`}>
        {/* Slim Liquid Glass Top Bar (3 Clean Focal Groups + Optional Frameless Caption Controls) */}
        <header
          className="titlebar glass-chrome"
          data-tauri-drag-region={frameless ? "" : undefined}
          onDoubleClick={(e) => {
            if (!frameless || !isTauri()) return;
            if ((e.target as HTMLElement).closest("button, input, a, kbd")) return;
            void getCurrentWindow().toggleMaximize();
          }}
        >
          <div
            className="brand-cluster"
            data-tauri-drag-region={frameless ? "" : undefined}
          >
            <span className="prism-mark">
              <Icon name="prism" />
            </span>
            <div className="brand-copy">
              <strong>PrismDeck</strong>
              <small>{t("AI Agent 控制中心", "AI Agent Cockpit")}</small>
            </div>
          </div>

          <button
            type="button"
            className="global-search-trigger"
            onClick={() => setPage("search")}
          >
            <Icon name="search" />
            <span>
              {privacy.contentIndexEnabled
                ? t("跨 Harness 全文搜索…", "Search across harnesses…")
                : t(
                    "全文检索（隐私默认关闭，点击配置）",
                    "Full-text search (opt-in)",
                  )}
            </span>
            <kbd>Ctrl+K</kbd>
          </button>

          <div
            className="spacer"
            data-tauri-drag-region={frameless ? "" : undefined}
          />

          <LiveStatusButton
            snapshot={telemetry}
            onClick={() => setPage("cockpit")}
          />

          <Updates
            lang={lang}
            enabled={
              api === nativeGateway &&
              privacySource === api &&
              isTauri() &&
              !privacy.offlineMode
            }
            busy={catalogBusy || operationBusy}
            onBusy={setUpdateBusy}
          />

          <Button
            variant="text"
            className="icon-only-btn"
            aria-label={
              theme === "dark"
                ? t("切换冰透浅色", "Switch to Light Glass")
                : t("切换曜石深色", "Switch to Dark Glass")
            }
            title={
              theme === "dark"
                ? t("切换冰透浅色", "Switch to Light Glass")
                : t("切换曜石深色", "Switch to Dark Glass")
            }
            onClick={() => {
              const next: ThemeMode = theme === "dark" ? "light" : "dark";
              setTheme(next);
              remember("prism.theme", next);
            }}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} />
          </Button>

          <Menu
            label={t("设置与维护", "Settings and maintenance")}
            icon={<Icon name="settings" />}
          >
            <span className="menu-caption">
              {t("设置与维护", "Settings and maintenance")}
            </span>
            <Button
              variant="text"
              disabled={busy || demo}
              onClick={() => {
                const targetProv =
                  sourceFilter !== "all" ? sourceFilter : opsProvider;
                setHomeTargetProvider(targetProv);
                setHomeDraft(
                  customHomes[targetProv] || catalogs[targetProv]?.home || "",
                );
                setHomeError("");
                setHomeOpen(true);
              }}
            >
              {t("数据目录", "Data folder")}
            </Button>
            <Button
              variant="text"
              disabled={busy || demo}
              onClick={() =>
                setCommand({
                  action: "repair",
                  ids: [],
                  provider:
                    opsProvider === "dsh" ? "codex" : opsProvider,
                })
              }
            >
              {t("检查修复", "Repair")}
            </Button>
            <Button
              variant="text"
              disabled={busy || demo}
              onClick={() =>
                setCommand({
                  action: "recover",
                  ids: [],
                  provider:
                    opsProvider === "codex" ? "antigravity" : opsProvider,
                })
              }
            >
              {t("中断恢复", "Recover")}
            </Button>
            <Button
              variant="text"
              onClick={() => {
                const next: ThemeMode = theme === "dark" ? "light" : "dark";
                setTheme(next);
                remember("prism.theme", next);
              }}
            >
              {theme === "dark"
                ? t("切换冰透浅色", "Switch to Light Glass")
                : t("切换曜石深色", "Switch to Dark Glass")}
            </Button>
            <Button
              variant="text"
              disabled={busy || previewBusy}
              onClick={() => {
                const next = lang === "zh" ? "en" : "zh";
                setLang(next);
                remember("preview.language", next);
              }}
            >
              {lang === "zh" ? "English" : "简体中文"}
            </Button>
            <Button
              variant="text"
              disabled={busy || previewBusy}
              onClick={() => {
                setDemo(!demo);
                setCustomHomes({});
                setSelected(new Set());
              }}
            >
              {demo
                ? t("读取本机数据", "Use local data")
                : t("查看演示", "View demo")}
            </Button>
            <span className="menu-caption">
              {t(
                `PrismDeck · v${appVersion} 本地运行`,
                `PrismDeck · v${appVersion} Local`,
              )}
            </span>
          </Menu>

          {frameless && (
            <div
              className="win-caption-controls"
              aria-label={t("窗口控制", "Window controls")}
            >
              <button
                type="button"
                className="win-cap-btn"
                aria-label={t("最小化", "Minimize")}
                onClick={() => isTauri() && void getCurrentWindow().minimize()}
              >
                <Icon name="minimize" />
              </button>
              <button
                type="button"
                className="win-cap-btn"
                aria-label={t("最大化", "Maximize")}
                onClick={() =>
                  isTauri() && void getCurrentWindow().toggleMaximize()
                }
              >
                <Icon name="maximize" />
              </button>
              <button
                type="button"
                className="win-cap-btn win-cap-close"
                aria-label={t("关闭窗口", "Close window")}
                onClick={() => isTauri() && void getCurrentWindow().close()}
              >
                <Icon name="close" />
              </button>
            </div>
          )}
        </header>

        {demo && (
          <div className="demo-banner">
            {t("演示模式 · 以下为合成数据", "Demo mode · synthetic data")}
            <Button
              variant="text"
              onClick={() => {
                setDemo(false);
                setCustomHomes({});
              }}
            >
              {t("读取本机数据", "Use local data")}
              <Icon name="chevron" />
            </Button>
          </div>
        )}

        {/* Main Shell: Clean Floating Liquid Glass Left Rail (ZERO Harness Switcher!) + Active Workspace */}
        <div className="prism-shell">
          <aside
            className="rail-sidebar glass-chrome"
            aria-label={t("主导航", "Main navigation")}
          >
            <nav className="rail-nav" aria-label={t("工作区", "Workspace")}>
              <Button
                className={page === "cockpit" ? "rail-item active" : "rail-item"}
                onClick={() => setPage("cockpit")}
              >
                <Icon name="gauge" />
                <span>{t("实时驾驶舱", "Cockpit")}</span>
              </Button>
              <Button
                className={page === "history" ? "rail-item active" : "rail-item"}
                onClick={() => setPage("history")}
              >
                <Icon name="activity" />
                <span>{t("用量历史", "Usage History")}</span>
              </Button>
              <Button
                className={page === "manage" ? "rail-item active" : "rail-item"}
                onClick={() => setPage("manage")}
              >
                <Icon name="layers" />
                <span>{t("全部对话", "Conversations")}</span>
              </Button>
              <Button
                className={page === "import" ? "rail-item active" : "rail-item"}
                onClick={() => setPage("import")}
              >
                <Icon name="download" />
                <span>{t("导入与恢复", "Import and Restore")}</span>
              </Button>
              <Button
                className={page === "search" ? "rail-item active" : "rail-item"}
                onClick={() => setPage("search")}
              >
                <Icon name="search" />
                <span>{t("全文检索", "Search")}</span>
              </Button>
              <Button
                className={
                  page === "settings" ? "rail-item active" : "rail-item"
                }
                onClick={() => setPage("settings")}
              >
                <Icon name="shield" />
                <span>{t("隐私与外观", "Privacy & Glass")}</span>
              </Button>
            </nav>

            <div className="rail-bottom-dock">
              <div className="rail-section-label">
                <span>{t("桌面组件", "WIDGETS")}</span>
              </div>
              <div className="rail-widget-pills">
                <button
                  type="button"
                  className={`rail-widget-pill ${orbActive ? "active" : ""}`}
                  title={t(
                    "显示 / 隐藏圆形液态玻璃悬浮球",
                    "Toggle Circular Glass Orb",
                  )}
                  onClick={() => {
                    void api.toggleOrb?.().then((shown) => {
                      setOrbActive(shown);
                      if (!isTauri()) {
                        setNotice(
                          t(
                            "悬浮球需在桌面程序中启动（浏览器模式可访问 #orb 预览）",
                            "Floating Orb requires the desktop app (preview at #orb in browser)",
                          ),
                        );
                      } else {
                        setNotice(
                          shown
                            ? t("已打开圆形悬浮球", "Circular Glass Orb shown")
                            : t(
                                "已隐藏圆形悬浮球",
                                "Circular Glass Orb hidden",
                              ),
                        );
                      }
                    });
                  }}
                >
                  <i className={`widget-dot ${orbActive ? "on" : ""}`} />
                  <span>{t("悬浮球", "Orb")}</span>
                </button>
                <button
                  type="button"
                  className={`rail-widget-pill ${popoverActive ? "active" : ""}`}
                  title={t("显示 / 隐藏实时状态浮窗", "Toggle Live Popover")}
                  onClick={() => {
                    void api.togglePopover?.().then((shown) => {
                      setPopoverActive(Boolean(shown));
                    });
                  }}
                >
                  <i className={`widget-dot ${popoverActive ? "on" : ""}`} />
                  <span>{t("浮窗", "Live")}</span>
                </button>
                <button
                  type="button"
                  className={`rail-widget-pill ${taskbarActive ? "active" : ""}`}
                  title={t(
                    "显示 / 隐藏嵌入任务栏贴片",
                    "Toggle Taskbar Widget",
                  )}
                  onClick={() => {
                    void api.toggleTaskbar?.().then((shown) => {
                      setTaskbarActive(Boolean(shown));
                      if (isTauri()) {
                        setNotice(
                          shown
                            ? t(
                                "已嵌入 Windows 任务栏",
                                "Docked to Windows Taskbar",
                              )
                            : t("已隐藏任务栏贴片", "Taskbar widget hidden"),
                        );
                      }
                    });
                  }}
                >
                  <i className={`widget-dot ${taskbarActive ? "on" : ""}`} />
                  <span>{t("任务栏", "Bar")}</span>
                </button>
              </div>
              <Button
                variant="text"
                className="rail-item rail-trash-btn"
                disabled={busy || demo}
                onClick={() =>
                  setCommand({ action: "trash", ids: [], provider: opsProvider })
                }
              >
                <Icon name="archive" />
                <span>{t("回收站", "Trash")}</span>
              </Button>
            </div>
          </aside>

          <div className="prism-content">
            <Operations
              key={demo ? "demo" : "local"}
              gateway={api}
              provider={opsProvider}
              home={activeOpsHome}
              lang={lang}
              demo={demo}
              page={page}
              catalog={activeOpsCatalog}
              catalogs={catalogs}
              onProviderChange={(p) => {
                setOpsProvider(p);
                remember("preview.provider", p);
              }}
              command={command}
              clearCommand={() => setCommand(null)}
              onBusy={setOperationBusy}
              onRefresh={() => setRefresh((v) => v + 1)}
              onFocusSession={(id, targetProv) => {
                const match = vault.allSessions.find(
                  (item) =>
                    item.session.id === id &&
                    (!targetProv || item.provider === targetProv),
                );
                if (!match) {
                  setNotice(
                    t(
                      "未在目录中找到子代理，请刷新后按编号搜索。",
                      "Subagent not found in the catalog. Refresh and search by ID.",
                    ),
                  );
                  return;
                }
                setPage("manage");
                setVaultView("project");
                setSourceFilter("all");
                setProjectQuery("");
                setSelectedProjectKey(match.unifiedProjectKey);
                setKind(match.session.subagent ? "subagent" : "main");
                setArchive("all");
                setQuery(id);
                setSelected(new Set([match.key]));
                setFocusedKey(match.key);
              }}
            />

            {page === "cockpit" && (
              <CockpitView
                lang={lang}
                api={api}
                snapshot={telemetry}
                loading={telemetryBusy}
                error={telemetryError}
                detail={detail}
                detailLoading={detailBusy}
                onRefresh={() => loadTelemetry(true)}
                onSelectSession={(s) => void inspectTelemetrySession(s)}
                onCloseDetail={() => setDetail(null)}
                onOpenTranscript={openTranscriptFromTelemetry}
                onNavigateToVault={openVaultTarget}
                onToggleHud={() => void api.toggleHud?.()}
                onOpenSettings={() => setPage("settings")}
              />
            )}

            {page === "history" && (
              <UsageHistoryView lang={lang} gateway={api} />
            )}

            {page === "search" && (
              <SearchView
                lang={lang}
                gateway={api}
                settings={privacy}
                indexStatus={searchStatus}
                onSettingsChange={updatePrivacy}
                onIndexStatusChange={setSearchStatus}
                onOpenHit={openTranscriptFromSearch}
              />
            )}

            {page === "settings" && (
              <SettingsAndPrivacyView
                lang={lang}
                theme={theme}
                glassMode={glassMode}
                harnesses={telemetry?.harnesses || []}
                settings={privacy}
                appVersion={appVersion}
                perf={perf}
                onTogglePerf={togglePerf}
                onThemeChange={(m) => {
                  setTheme(m);
                  remember("prism.theme", m);
                }}
                onGlassChange={(g) => {
                  setGlassMode(g);
                  remember("prism.glass", g);
                }}
                onSettingsChange={updatePrivacy}
                onToggleHud={() => void api.toggleHud?.()}
              />
            )}

            {page === "manage" && (
              <div className="vault-shell">
                {/* Inline Multi-Harness Source Filter + Project/Timeline View Toggle (Zero Sidebar Switching!) */}
                <div className="vault-topbar glass-card">
                  <div
                    className="vault-source-pills"
                    role="group"
                    aria-label={t("按软件筛选", "Filter by harness")}
                  >
                    <button
                      type="button"
                      className={`pill ${sourceFilter === "all" ? "active" : ""}`}
                      aria-pressed={sourceFilter === "all"}
                      disabled={busy || previewBusy}
                      onClick={() => changeSourceFilter("all")}
                    >
                      <span>{t("全部来源", "All")}</span>
                      <em className="pill-count num" aria-hidden="true">
                        {totalVaultSessions}
                      </em>
                    </button>
                    {providers.map((p) => {
                      const cnt = vault.countsByProvider[p];
                      return (
                        <button
                          key={p}
                          type="button"
                          className={`pill ${sourceFilter === p ? "active" : ""} ${cnt === 0 ? "pill-empty" : ""}`}
                          aria-pressed={sourceFilter === p}
                          aria-label={providerNames[p]}
                          disabled={busy || previewBusy}
                          onClick={() => changeSourceFilter(p)}
                        >
                          <i
                            className="dot"
                            style={{ backgroundColor: providerColors[p] }}
                          />
                          <span>{providerNames[p]}</span>
                          <em className="pill-count num" aria-hidden="true">
                            {cnt}
                          </em>
                        </button>
                      );
                    })}
                  </div>

                  <div className="segmented vault-view-toggle">
                    <Button
                      aria-pressed={vaultView === "project"}
                      onClick={() => changeVaultView("project")}
                    >
                      {t("按项目聚合", "By Project")}
                    </Button>
                    <Button
                      aria-pressed={vaultView === "timeline"}
                      onClick={() => changeVaultView("timeline")}
                    >
                      {t("按时间线", "Timeline")}
                    </Button>
                  </div>
                </div>

                <main
                  className={`workspace ${vaultView === "timeline" ? "timeline-mode" : ""}`}
                >
                  {vaultView === "project" && (
                    <Card as="aside" className="projects">
                      <div className="sidebar-heading">
                        <h2>{t("统一项目", "Projects")}</h2>
                        <span className="count num">
                          {filteredProjects.length}
                        </span>
                      </div>
                      <label className="search-field project-search">
                        <Icon name="search" />
                        <Input
                          aria-label={t("搜索项目", "Search projects")}
                          placeholder={t("搜索项目…", "Search projects…")}
                          value={projectQuery}
                          onChange={(e) => setProjectQuery(e.target.value)}
                        />
                      </label>
                      <div className="project-list">
                        {filteredProjects.map((p) => {
                          const pSessions =
                            sourceFilter === "all"
                              ? p.sessions
                              : p.sessions.filter(
                                  (s) => s.provider === sourceFilter,
                                );
                          const mainCnt = pSessions.filter(
                            (s) => !s.session.subagent,
                          ).length;
                          const subCnt = pSessions.filter(
                            (s) => s.session.subagent,
                          ).length;
                          const isSelected = activeProject?.key === p.key;
                          return (
                            <Button
                              key={p.key}
                              aria-pressed={isSelected}
                              className={`project ${isSelected ? "selected" : ""}`}
                              onClick={() => {
                                setSelectedProjectKey(p.key);
                                setQuery("");
                              }}
                            >
                              <Icon name="folder" />
                              <span className="project-label">
                                <strong title={p.path || p.title}>
                                  {p.title}
                                </strong>
                                {p.disambiguator && (
                                  <small className="project-disambig">
                                    {p.disambiguator}
                                  </small>
                                )}
                                <small className="project-meta-row">
                                  <span className="project-dots" aria-hidden="true">
                                    {p.providers.map((prov) => (
                                      <i
                                        key={prov}
                                        className="dot"
                                        style={{
                                          backgroundColor: providerColors[prov],
                                        }}
                                        title={providerNames[prov]}
                                      />
                                    ))}
                                  </span>
                                  <span className="num">
                                    {mainCnt} {t("主", "main")}
                                    {subCnt > 0
                                      ? ` · ${subCnt} ${t("子", "sub")}`
                                      : ""}
                                  </span>
                                </small>
                              </span>
                            </Button>
                          );
                        })}
                        {!catalogBusy && !filteredProjects.length && (
                          <p className="sidebar-empty">
                            {projectQuery
                              ? t("没有匹配的项目", "No matching projects")
                              : t("暂无项目", "No projects yet")}
                          </p>
                        )}
                      </div>
                    </Card>
                  )}

                  <Card className="conversations" aria-busy={busy}>
                    <div className="project-heading">
                      <div className="row">
                        <h2>
                          {vaultView === "timeline"
                            ? t("跨软件最近时间线", "Cross-Harness Timeline")
                            : activeProject?.title ||
                              t("全部对话", "Conversations")}
                        </h2>
                        {vaultView === "project" && activeProject && (
                          <div className="project-heading-badges">
                            {activeProject.providers.map((p) => (
                              <span key={p} className="source-badge">
                                <i
                                  className="dot"
                                  style={{ backgroundColor: providerColors[p] }}
                                />
                                {providerNames[p]}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="spacer" />
                        <Button
                          variant="text"
                          aria-label={t("刷新", "Refresh")}
                          title={t("刷新", "Refresh")}
                          disabled={busy}
                          onClick={() => setRefresh((v) => v + 1)}
                        >
                          <Icon name="refresh" />
                        </Button>
                        {vaultView === "project" && (
                          <Button
                            variant="text"
                            disabled={!activeProject?.path}
                            onClick={() =>
                              activeProject?.path &&
                              void copy(activeProject.path)
                            }
                          >
                            {t("复制路径", "Copy path")}
                          </Button>
                        )}
                      </div>
                      <p className="path" title={activeProject?.path}>
                        {vaultView === "timeline"
                          ? t(
                              `已聚合 ${providers.filter((p) => vault.countsByProvider[p] > 0).length} 个本机软件，共 ${totalVaultSessions} 条对话`,
                              `Unified across ${providers.filter((p) => vault.countsByProvider[p] > 0).length} local harnesses (${totalVaultSessions} sessions)`,
                            )
                          : activeProject?.path ||
                            t(
                              "未关联具体本地工作区路径的会话",
                              "Sessions without a linked local workspace path",
                            )}
                      </p>
                      <small className="num">
                        {
                          sourceScopedSessions.filter((s) => !s.session.subagent)
                            .length
                        }{" "}
                        {t("个主对话", "main conversations")} ·{" "}
                        {
                          sourceScopedSessions.filter((s) => s.session.subagent)
                            .length
                        }{" "}
                        {t("个子代理对话", "subagent conversations")}
                      </small>
                    </div>
                    {vaultView === "project" && activeWritableProjectRef && (
                      <small className="storage-summary">
                        {storage
                          ? storage.error ||
                            t(
                              `项目文件：${formatBytes(storage.bytes)} · ${storage.files} 个文件${storage.skipped ? ` · 跳过 ${storage.skipped} 项` : ""}`,
                              `Project files: ${formatBytes(storage.bytes)} · ${storage.files} files${storage.skipped ? ` · ${storage.skipped} skipped` : ""}`,
                            )
                          : t("项目文件：正在统计…", "Measuring project files…")}
                      </small>
                    )}

                    <div className="toolbar">
                      <div className="row">
                        <label className="search-field conversation-search">
                          <Icon name="search" />
                          <Input
                            aria-label={t("筛选对话", "Search conversations")}
                            placeholder={t(
                              "搜索标题、路径或 ID…",
                              "Search conversations…",
                            )}
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                          />
                        </label>
                        <div className="segmented">
                          {(["main", "subagent"] as const).map((k) => (
                            <Button
                              key={k}
                              aria-pressed={kind === k}
                              onClick={() => setKind(k)}
                            >
                              {k === "main"
                                ? t("主对话", "Main")
                                : t("子代理", "Subagents")}{" "}
                              {
                                sourceScopedSessions.filter(
                                  (s) => s.session.subagent === (k === "subagent"),
                                ).length
                              }
                            </Button>
                          ))}
                        </div>
                        <Button
                          disabled={!visible.length}
                          onClick={() =>
                            setSelected((old) => {
                              const next = new Set(old);
                              visible.forEach((s) =>
                                allVisibleSelected
                                  ? next.delete(s.key)
                                  : next.add(s.key),
                              );
                              return next;
                            })
                          }
                        >
                          {allVisibleSelected
                            ? t("全不选", "Clear")
                            : t("全选", "Select all")}
                        </Button>
                        <Button
                          disabled={
                            busy ||
                            demo ||
                            selection.visibleDeleteGroups.length === 0
                          }
                          onClick={() =>
                            setCommand({
                              action: "delete",
                              ids: selection.visibleDeleteGroups[0]?.ids ?? [],
                              batch: true,
                              provider:
                                selection.visibleDeleteGroups[0]?.provider,
                              home: selection.visibleDeleteGroups[0]?.home,
                              groups: selection.visibleDeleteGroups,
                            })
                          }
                          className="danger"
                        >
                          {t("删除所选", "Delete selected")}
                        </Button>
                      </div>
                      <div className="row filters">
                        {(["all", "active", "archived"] as ArchiveFilter[]).map(
                          (a) => (
                            <Button
                              key={a}
                              aria-pressed={archive === a}
                              onClick={() => setArchive(a)}
                            >
                              {a === "all"
                                ? t("全部", "All")
                                : a === "active"
                                  ? t("未归档", "Active")
                                  : t("已归档", "Archived")}{" "}
                              (
                              {
                                typed.filter(
                                  (s) =>
                                    a === "all" ||
                                    s.session.archived === (a === "archived"),
                                ).length
                              }
                              )
                            </Button>
                          ),
                        )}
                        <div className="spacer" />
                        {selection.visibleArchiveGroups.length > 0 && (
                          <>
                            <Button
                              disabled={busy || demo}
                              onClick={() =>
                                setCommand({
                                  action: "archive",
                                  ids:
                                    selection.visibleArchiveGroups[0]?.ids ?? [],
                                  provider:
                                    selection.visibleArchiveGroups[0]?.provider,
                                  home: selection.visibleArchiveGroups[0]?.home,
                                  groups: selection.visibleArchiveGroups,
                                })
                              }
                            >
                              {t("归档所选", "Archive")}
                            </Button>
                            <Button
                              disabled={busy || demo}
                              onClick={() =>
                                setCommand({
                                  action: "unarchive",
                                  ids:
                                    selection.visibleArchiveGroups[0]?.ids ?? [],
                                  provider:
                                    selection.visibleArchiveGroups[0]?.provider,
                                  home: selection.visibleArchiveGroups[0]?.home,
                                  groups: selection.visibleArchiveGroups,
                                })
                              }
                            >
                              {t("取消归档", "Unarchive")}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="session-list">
                      {busy ? (
                        <p className="empty" role="status">
                          {t(
                            "正在并行读取 6 大 Harness 本地对话…",
                            "Loading local conversations across harnesses…",
                          )}
                        </p>
                      ) : error ? (
                        <div className="empty error" role="alert">
                          <strong>
                            {t("读取失败", "Could not read conversations")}
                          </strong>
                          <p>{error}</p>
                          <Button onClick={() => setRefresh((v) => v + 1)}>
                            {t("重试", "Retry")}
                          </Button>
                        </div>
                      ) : !visible.length ? (
                        <p className="empty">
                          {t("没有符合条件的对话", "No matching conversations")}
                        </p>
                      ) : (
                        visible.map((item) => {
                          const s = item.session;
                          const isChecked = selected.has(item.key);
                          return (
                            <article
                              className={`session ${isChecked ? "selected" : ""} ${focusedKey === item.key ? "focused-target" : ""}`}
                              key={item.key}
                            >
                              <Input
                                type="checkbox"
                                aria-label={`${t("选择", "Select")} ${s.title}`}
                                checked={isChecked}
                                onChange={() => toggleSelectionKey(item.key)}
                              />
                              <div className="session-detail">
                                <div className="session-title-line">
                                  <span className="source-badge">
                                    <i
                                      className="dot"
                                      style={{
                                        backgroundColor:
                                          providerColors[item.provider],
                                      }}
                                    />
                                    {providerNames[item.provider]}
                                  </span>
                                  {!item.writable && (
                                    <span className="chip chip-subtle">
                                      {t("只读", "Read-only")}
                                    </span>
                                  )}
                                  <Button
                                    variant="text"
                                    className="session-title"
                                    onClick={() =>
                                      void loadPreview(s, 0, {
                                        provider: item.provider,
                                        projectId: item.originalProjectId,
                                        home: item.home,
                                      })
                                    }
                                  >
                                    {s.title}
                                  </Button>
                                </div>
                                <small className="num">
                                  {s.archived
                                    ? t("已归档", "Archived")
                                    : t("未归档", "Active")}{" "}
                                  · {s.updated} · {formatBytes(s.bytes)}
                                  {vaultView === "timeline"
                                    ? ` · ${item.projectTitle}`
                                    : ""}
                                </small>
                                {s.subagent && (
                                  <small>
                                    {t("所属主对话：", "Parent: ")}
                                    {s.parentTitle ||
                                      s.parentId ||
                                      t("未找到", "Not found")}
                                  </small>
                                )}
                              </div>
                              <Button
                                className="text-button row-preview"
                                onClick={() =>
                                  void loadPreview(s, 0, {
                                    provider: item.provider,
                                    projectId: item.originalProjectId,
                                    home: item.home,
                                  })
                                }
                              >
                                {t("查看", "View")}
                              </Button>
                              <Menu
                                label={t("对话操作", "Conversation actions")}
                                icon={<Icon name="more" />}
                              >
                                <Button
                                  variant="text"
                                  onClick={() => void copy(s.id)}
                                >
                                  {t("复制 Thread ID", "Copy Thread ID")}
                                </Button>
                                <Button
                                  variant="text"
                                  onClick={() => void copy(s.path)}
                                >
                                  {t("复制文件路径", "Copy file path")}
                                </Button>
                                {item.writable && (
                                  <Button
                                    variant="text"
                                    className="danger"
                                    disabled={busy || demo}
                                    onClick={() =>
                                      setCommand({
                                        action: "delete",
                                        provider: item.provider,
                                        home: item.home,
                                        ids: [s.id],
                                      })
                                    }
                                  >
                                    {t("删除…", "Delete…")}
                                  </Button>
                                )}
                              </Menu>
                            </article>
                          );
                        })
                      )}
                    </div>

                    {/* Smart Multi-Source Action Footer: Clear Distinction Between Selected Dialogs vs Whole Project + Files */}
                    <div className="selection-footer">
                      <div>
                        <strong>
                          {selection.totalSelected > 0
                            ? t(
                                `已选 ${selection.totalSelected} 条，可备份 ${selection.backupGroups.reduce((sum, g) => sum + g.ids.length, 0)} 条${selection.backupGroups.length > 0 ? `，将生成 ${selection.backupGroups.length} 个包` : ""}`,
                                `Selected ${selection.totalSelected} · ${selection.backupGroups.reduce((sum, g) => sum + g.ids.length, 0)} exportable (${selection.backupGroups.length} pkg)`,
                              )
                            : t("已选 0 个对话", "Selected 0 conversations")}
                        </strong>
                        <small>
                          {selection.totalSelected > 0
                            ? [
                                selection.selectedByProvider
                                  .map(
                                    (g) =>
                                      `${providerNames[g.provider]} ${g.count}${g.writable ? "" : t("（只读）", " (read-only)")}`,
                                  )
                                  .join(" · "),
                                selection.hiddenSelected > 0
                                  ? t(
                                      `含 ${selection.hiddenSelected} 条在当前筛选之外`,
                                      `${selection.hiddenSelected} outside current filter`,
                                    )
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" · ")
                            : t(
                                "支持跨软件自由勾选并按来源分别打包，或点击右侧独立备份整个项目及文件",
                                "Select conversations across harnesses for grouped backup, or back up a full project + files",
                              )}
                        </small>
                      </div>
                      <Button
                        className={selection.totalSelected ? "" : "quiet-clear"}
                        variant="text"
                        disabled={!selection.totalSelected || busy}
                        onClick={() => setSelected(new Set())}
                      >
                        {t("清空全部选择", "Clear all selections")}
                      </Button>
                      <Button
                        disabled={busy || !activeWritableProjectRef}
                        onClick={() => {
                          if (!activeWritableProjectRef) return;
                          setCommand({
                            action: "backup",
                            ids: [],
                            provider: activeWritableProjectRef.provider,
                            home: activeWritableProjectRef.home,
                            initialFiles: true,
                            initialProjectIds: [
                              activeWritableProjectRef.projectId,
                            ],
                          });
                        }}
                      >
                        <Icon name="folder" />
                        {t("备份整个项目及文件…", "Back up project & files…")}
                      </Button>
                      <Button
                        className="primary"
                        disabled={busy || selection.backupGroups.length === 0}
                        onClick={() =>
                          setCommand({
                            action: "backup",
                            ids: selection.backupGroups[0]?.ids ?? [],
                            provider: selection.backupGroups[0]?.provider,
                            home: selection.backupGroups[0]?.home,
                            initialFiles: false,
                            initialProjectIds: [],
                            groups: selection.backupGroups,
                          })
                        }
                      >
                        <Icon name="upload" />
                        {t("备份所选对话…", "Back up selected…")}
                      </Button>
                    </div>
                  </Card>
                </main>
              </div>
            )}
          </div>
        </div>

        <PerfOverlay
          report={perf}
          pageLabel={perfSceneLabel}
          lang={lang}
          onReset={resetPerf}
          onStop={stopPerf}
        />

        <footer
          className="status glass-chrome"
          title={vault.warnings.join("\n")}
        >
          <span className="status-dot">●</span>
          {notice && <span role="status">{notice}</span>}
          {busy
            ? t("正在加载…", "Loading…")
            : vault.projects.length > 0 &&
              t(
                `已统一载入 ${vault.projects.length} 个项目 · ${totalVaultSessions} 条对话`,
                `Loaded ${vault.projects.length} unified projects · ${totalVaultSessions} conversations`,
              )}
          {(busy || vault.projects.length > 0) && (
            <span className="status-sep">·</span>
          )}
          <span>
            {glassMode === "liquid"
              ? t("液态玻璃", "Liquid Glass")
              : glassMode === "balanced"
                ? t("轻量磨砂", "Balanced")
                : t("纯净省电", "Pure")}
          </span>
          {privacy.offlineMode && (
            <span className="chip chip-amber">{t("离线模式", "Offline")}</span>
          )}
          {vault.warnings.length ? (
            <details>
              <summary>
                {t("读取提示", "Read diagnostics")} ({vault.warnings.length})
              </summary>
              <div>
                {vault.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            </details>
          ) : null}
        </footer>

        <Dialog
          ref={previewDialog}
          className="preview-dialog"
          aria-labelledby="preview-title"
          onCancel={closePreview}
        >
          <div className="dialog-heading">
            <div>
              <h2 id="preview-title">{previewSession?.title}</h2>
              <small>
                {providerNames[previewProvider]} ·{" "}
                {t("对话预览", "Conversation preview")} · {preview?.total || 0}{" "}
                {t("条消息", "messages")}
              </small>
            </div>
            <Button
              aria-label={t("关闭预览", "Close preview")}
              onClick={closePreview}
            >
              ✕
            </Button>
          </div>
          <details className="preview-metadata">
            <summary>{t("对话信息", "Conversation details")}</summary>
            <span>Thread ID: {previewSession?.id}</span>
            <span>{previewSession?.path}</span>
          </details>
          {preview && previewSession && (
            <ConversationView
              key={previewSession.id + (preview.revision ?? "")}
              initial={preview}
              lang={lang}
              provider={previewProvider}
              telemetry={previewTelemetry}
              sessionTitle={previewSession.title}
              loadPage={(offset) =>
                api.read<Preview>({
                  action: "preview",
                  provider: previewProvider,
                  home: previewHome,
                  projectId: previewProjectId || "default",
                  id: previewSession.id,
                  sessionPath: previewSession.path,
                  offset,
                  language: lang,
                })
              }
            />
          )}
          {previewError && <p role="alert">{previewError}</p>}
          {previewBusy && (
            <p role="status">{t("正在读取消息…", "Reading messages…")}</p>
          )}
          <div className="preview-footer">
            <Button
              disabled={!previewSession}
              onClick={() => previewSession && void copy(previewSession.id)}
            >
              {t("复制 Thread ID", "Copy Thread ID")}
            </Button>
            {notice && <small role="status">{notice}</small>}
          </div>
        </Dialog>

        <Dialog
          ref={homeDialog}
          className="home-dialog"
          aria-label={t("选择数据目录", "Choose a data folder")}
          onCancel={() => setHomeOpen(false)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setCustomHomes((old) => ({
                ...old,
                [homeTargetProvider]: homeDraft.trim(),
              }));
              setHomeOpen(false);
              setRefresh((v) => v + 1);
            }}
          >
            <h2>
              {t("选择数据目录", "Choose a data folder")} ·{" "}
              {providerNames[homeTargetProvider]}
            </h2>
            <div className="segmented" style={{ marginBottom: 14, flexWrap: "wrap" }}>
              {providers.map((p) => (
                <Button
                  key={p}
                  type="button"
                  aria-pressed={homeTargetProvider === p}
                  onClick={() => {
                    setHomeTargetProvider(p);
                    setHomeDraft(customHomes[p] || catalogs[p]?.home || "");
                  }}
                >
                  {providerNames[p]}
                </Button>
              ))}
            </div>
            <label>
              {t(
                "数据目录绝对路径（留空使用默认值）",
                "Absolute data folder path (empty uses default)",
              )}
              <Input
                autoFocus
                value={homeDraft}
                onChange={(e) => setHomeDraft(e.target.value)}
                placeholder={
                  homeTargetProvider === "antigravity"
                    ? "C:\\Users\\you\\.gemini\\antigravity"
                    : `C:\\Users\\you\\.${homeTargetProvider}`
                }
              />
            </label>
            <Button
              type="button"
              onClick={async () => {
                try {
                  const path = await open({
                    directory: true,
                    multiple: false,
                    defaultPath: homeDraft || undefined,
                  });
                  if (typeof path === "string") setHomeDraft(path);
                } catch (e) {
                  setHomeError(String(e));
                }
              }}
            >
              {t("浏览目录…", "Browse folder…")}
            </Button>
            {homeError && (
              <p className="error" role="alert">
                {homeError}
              </p>
            )}
            <p className="muted">
              {t(
                "仅用于所选数据源，本窗口关闭后不保存路径。",
                "Applies only to the selected provider. Paths are not saved between launches.",
              )}
            </p>
            <div className="row">
              <Button type="button" onClick={() => setHomeOpen(false)}>
                {t("取消", "Cancel")}
              </Button>
              <Button className="primary" type="submit">
                {t("读取目录", "Read folder")}
              </Button>
            </div>
          </form>
        </Dialog>
      </div>
    </LiveProvider>
  );
}
