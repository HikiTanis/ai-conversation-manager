import {
  providers,
  type ArchiveFilter,
  type Catalog,
  type Language,
  type Provider,
  type Session,
} from "./types";

export const UNLINKED_PROJECT_KEY = "__unlinked__";

export const writableProviders: readonly Provider[] = [
  "codex",
  "dsh",
  "antigravity",
];

export function isWritableProvider(provider: Provider): boolean {
  return (
    provider === "codex" || provider === "dsh" || provider === "antigravity"
  );
}

export function canArchiveProvider(provider: Provider): boolean {
  return provider === "dsh" || provider === "antigravity";
}

/** Composite session identity preserving source provider, data home, and native session ID. */
export function sessionCompositeKey(
  provider: Provider,
  home: string,
  id: string,
): string {
  return `${provider}::${home}::${id}`;
}

/**
 * Platform-aware workspace path normalization:
 * - Windows drive / UNC paths (e.g. `E:\Proj\App\`) normalize slashes and lowercase.
 * - POSIX paths (e.g. `/Users/me/App`) normalize trailing slashes while preserving case sensitivity.
 * - Missing / empty paths map to `UNLINKED_PROJECT_KEY`.
 */
export function normalizeWorkspacePath(rawPath: string | null | undefined): string {
  const trimmed = (rawPath || "").trim();
  if (!trimmed) return UNLINKED_PROJECT_KEY;
  const unified = trimmed.replace(/\\/g, "/");
  const stripped =
    unified === "/" || /^[a-zA-Z]:\/$/.test(unified)
      ? unified
      : unified.replace(/\/+$/, "");
  if (!stripped) return UNLINKED_PROJECT_KEY;
  const isWindowsPath =
    /^[a-zA-Z]:\//.test(stripped) || stripped.startsWith("//");
  return isWindowsPath ? stripped.toLocaleLowerCase() : stripped;
}

export function basenameFromPath(path: string): string {
  const cleaned = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

export function pathTail(path: string, segments = 2): string {
  const cleaned = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length <= 1) return cleaned;
  return parts.slice(-segments).join("/");
}

export interface UnifiedSession {
  key: string;
  provider: Provider;
  home: string;
  originalProjectId: string;
  unifiedProjectKey: string;
  projectTitle: string;
  projectPath: string;
  canBackupFiles: boolean;
  writable: boolean;
  session: Session;
}

export interface SourceProjectRef {
  provider: Provider;
  home: string;
  projectId: string;
  title: string;
  path: string;
  canBackupFiles: boolean;
  writable: boolean;
}

export interface UnifiedProject {
  key: string;
  title: string;
  path: string;
  disambiguator: string;
  unlinked: boolean;
  providers: Provider[];
  sourceProjects: SourceProjectRef[];
  sessions: UnifiedSession[];
  latestUpdated: string;
}

export interface UnifiedVault {
  projects: UnifiedProject[];
  allSessions: UnifiedSession[];
  byKey: Map<string, UnifiedSession>;
  countsByProvider: Record<Provider, number>;
  warnings: string[];
}

export interface OperationGroup {
  provider: Provider;
  home: string;
  ids: string[];
  projectIds?: string[];
  sessions: UnifiedSession[];
}

export interface SelectionSummary {
  totalSelected: number;
  hiddenSelected: number;
  writableSelected: number;
  readonlySelected: number;
  backupGroups: OperationGroup[];
  visibleDeleteGroups: OperationGroup[];
  visibleArchiveGroups: OperationGroup[];
  selectedByProvider: { provider: Provider; count: number; writable: boolean }[];
}

export function buildUnifiedVault(
  catalogs: Partial<Record<Provider, Catalog>>,
  lang: Language,
): UnifiedVault {
  const projectMap = new Map<string, UnifiedProject>();
  const allSessions: UnifiedSession[] = [];
  const byKey = new Map<string, UnifiedSession>();
  const warnings: string[] = [];
  const countsByProvider: Record<Provider, number> = {
    codex: 0,
    dsh: 0,
    antigravity: 0,
    opencode: 0,
    "claude-code": 0,
    "gemini-cli": 0,
  };

  const unlinkedLabel = lang === "zh" ? "未关联项目" : "Unlinked sessions";

  for (const prov of providers) {
    const cat = catalogs[prov];
    if (!cat) continue;
    for (const w of cat.warnings || []) {
      warnings.push(`[${prov}] ${w}`);
    }
    const writable = isWritableProvider(prov);
    for (const proj of cat.projects) {
      const hasPath = Boolean((proj.path || "").trim());
      const normKey = normalizeWorkspacePath(proj.path);
      const unlinked = normKey === UNLINKED_PROJECT_KEY;
      let group = projectMap.get(normKey);
      if (!group) {
        group = {
          key: normKey,
          title: unlinked
            ? unlinkedLabel
            : proj.title.trim() || basenameFromPath(proj.path),
          path: hasPath ? proj.path : "",
          disambiguator: "",
          unlinked,
          providers: [],
          sourceProjects: [],
          sessions: [],
          latestUpdated: "",
        };
        projectMap.set(normKey, group);
      } else if (!group.path && hasPath) {
        group.path = proj.path;
      }

      if (!group.providers.includes(prov)) {
        group.providers.push(prov);
      }
      group.sourceProjects.push({
        provider: prov,
        home: cat.home,
        projectId: proj.id,
        title: proj.title,
        path: proj.path,
        canBackupFiles: proj.canBackupFiles !== false,
        writable,
      });

      for (const s of proj.sessions) {
        const key = sessionCompositeKey(prov, cat.home, s.id);
        const item: UnifiedSession = {
          key,
          provider: prov,
          home: cat.home,
          originalProjectId: proj.id,
          unifiedProjectKey: normKey,
          projectTitle: group.title,
          projectPath: group.path,
          canBackupFiles: proj.canBackupFiles !== false,
          writable,
          session: s,
        };
        group.sessions.push(item);
        allSessions.push(item);
        byKey.set(key, item);
        countsByProvider[prov] += 1;
        if (s.updated && s.updated > group.latestUpdated) {
          group.latestUpdated = s.updated;
        }
      }
    }
  }

  // Sort sessions inside each project by latest update descending
  const projects = [...projectMap.values()];
  for (const p of projects) {
    p.sessions.sort((a, b) => b.session.updated.localeCompare(a.session.updated));
  }

  // Sort projects by most recent activity descending (active projects first, unlinked/empty after)
  projects.sort((a, b) => {
    if (a.sessions.length > 0 !== b.sessions.length > 0) {
      return a.sessions.length > 0 ? -1 : 1;
    }
    if (a.latestUpdated !== b.latestUpdated) {
      return b.latestUpdated.localeCompare(a.latestUpdated);
    }
    if (a.unlinked !== b.unlinked) return a.unlinked ? 1 : -1;
    return a.title.localeCompare(b.title);
  });

  // Disambiguate projects that share the exact same title by displaying their path tail
  const titleCounts = new Map<string, number>();
  for (const p of projects) {
    if (!p.unlinked) {
      const k = p.title.toLocaleLowerCase();
      titleCounts.set(k, (titleCounts.get(k) || 0) + 1);
    }
  }
  for (const p of projects) {
    if (!p.unlinked && (titleCounts.get(p.title.toLocaleLowerCase()) || 0) > 1 && p.path) {
      p.disambiguator = pathTail(p.path, 2);
    }
  }

  allSessions.sort((a, b) => b.session.updated.localeCompare(a.session.updated));

  return {
    projects,
    allSessions,
    byKey,
    countsByProvider,
    warnings,
  };
}

export function filterUnifiedSessions(
  items: UnifiedSession[],
  sourceFilter: "all" | Provider,
  kind: "main" | "subagent",
  archive: ArchiveFilter,
  query: string,
): UnifiedSession[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter((item) => {
    if (sourceFilter !== "all" && item.provider !== sourceFilter) return false;
    if (item.session.subagent !== (kind === "subagent")) return false;
    if (archive !== "all" && item.session.archived !== (archive === "archived"))
      return false;
    if (!needle) return true;
    return [
      item.session.title,
      item.session.id,
      item.session.path,
      item.projectTitle,
      item.projectPath,
    ].some((v) => v.toLocaleLowerCase().includes(needle));
  });
}

function groupByProviderHome(items: UnifiedSession[]): OperationGroup[] {
  const map = new Map<string, OperationGroup>();
  for (const item of items) {
    const k = `${item.provider}::${item.home}`;
    let grp = map.get(k);
    if (!grp) {
      grp = {
        provider: item.provider,
        home: item.home,
        ids: [],
        sessions: [],
      };
      map.set(k, grp);
    }
    if (!grp.ids.includes(item.session.id)) {
      grp.ids.push(item.session.id);
      grp.sessions.push(item);
    }
  }
  return [...map.values()];
}

export function summarizeSelection(
  selectedKeys: Set<string>,
  visibleSessions: UnifiedSession[],
  byKey: Map<string, UnifiedSession>,
): SelectionSummary {
  const visibleSet = new Set(visibleSessions.map((s) => s.key));
  const selectedAll: UnifiedSession[] = [];
  for (const key of selectedKeys) {
    const item = byKey.get(key);
    if (item) selectedAll.push(item);
  }

  const hiddenSelected = selectedAll.filter((s) => !visibleSet.has(s.key)).length;
  const writableAll = selectedAll.filter((s) => s.writable);
  const readonlySelected = selectedAll.length - writableAll.length;
  const writableMain = writableAll.filter((s) => !s.session.subagent);
  const visibleWritable = visibleSessions.filter(
    (s) => selectedKeys.has(s.key) && s.writable,
  );
  const visibleArchivable = visibleWritable.filter((s) =>
    canArchiveProvider(s.provider),
  );

  const countMap = new Map<Provider, { count: number; writable: boolean }>();
  for (const s of selectedAll) {
    const prev = countMap.get(s.provider) ?? { count: 0, writable: s.writable };
    prev.count += 1;
    countMap.set(s.provider, prev);
  }
  const selectedByProvider = [...countMap.entries()].map(
    ([provider, info]) => ({ provider, ...info }),
  );

  return {
    totalSelected: selectedAll.length,
    hiddenSelected,
    writableSelected: writableAll.length,
    readonlySelected,
    backupGroups: groupByProviderHome(writableMain),
    visibleDeleteGroups: groupByProviderHome(visibleWritable),
    visibleArchiveGroups: groupByProviderHome(visibleArchivable),
    selectedByProvider,
  };
}
