using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace CodexConversationManager;

internal static partial class WinSqliteMaintenance
{
    // Run inside the same transaction as the restored/imported thread rows.
    // A native project ID is independent of the IDs in the legacy desktop JSON.
    private static Dictionary<string, string> RegisterNativeProjects(IntPtr db, string home,
        ISet<string> threadColumns, IEnumerable<ThreadIndexMetadata> threads)
    {
        var assignedProjects = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var rootsToAssign = threads.Where(CodexDesktopProjectRegistry.IsDesktopMainThread)
            .GroupBy(thread => TextHelpers.CanonicalPath(thread.Cwd), StringComparer.OrdinalIgnoreCase).ToList();
        if (rootsToAssign.Count == 0) return assignedProjects;

        bool projects = TableExists(db, "projects"), roots = TableExists(db, "project_roots");
        if (!projects && !roots) return assignedProjects;
        if (!projects || !roots || !threadColumns.Contains("project_id"))
            throw new InvalidDataException("Codex 原生项目索引结构不完整，已停止登记。");

        // CLI-only homes without desktop projects do not need project registration.
        if (!File.Exists(Path.Combine(home, ".codex-global-state.json")) && ScalarInt(db, "select count(*) from projects") == 0)
            return assignedProjects;

        var projectsByRoot = ReadNativeProjectRoots(db);
        foreach (var group in rootsToAssign)
        {
            string target = CodexDesktopProjectRegistry.DisplayPath(group.First().Cwd);
            string projectId;
            if (projectsByRoot.TryGetValue(group.Key, out var matches))
            {
                if (matches.Count != 1)
                    throw new InvalidDataException("多个 Codex 原生项目使用相同目录，无法确定目标项目：" + target);
                projectId = matches.Single();
            }
            else
            {
                projectId = Guid.NewGuid().ToString();
                string name = Path.GetFileName(target.TrimEnd('\\', '/'));
                long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                Execute(db, "insert into projects(id,name,position,created_at_ms,updated_at_ms) values("
                    + SqlText(projectId) + "," + SqlText(string.IsNullOrEmpty(name) ? target : name)
                    + ",(select coalesce(max(position),-1)+1 from projects)," + SqlNumber(now) + "," + SqlNumber(now) + ")");
                Execute(db, "insert into project_roots(project_id,position,path) values(" + SqlText(projectId) + ",0," + SqlText(target) + ")");
            }

            foreach (var thread in group)
            {
                string row = "id=" + SqlText(thread.Id);
                string quotedProject = SqlText(projectId);
                // An existing membership can reflect an explicit user choice independent of cwd.
                // Leave conflicting memberships intact and roll back the import.
                Execute(db, "update threads set project_id=" + quotedProject
                    + " where " + row + " and project_id is null");
                if (!string.Equals(Scalar(db, "select project_id from threads where " + row), projectId, StringComparison.Ordinal))
                    throw new InvalidDataException("会话的原生项目归属与目标目录冲突，已停止登记：" + thread.Id);
            }
            assignedProjects.Add(group.Key, projectId);
        }
        var verifiedRoots = ReadNativeProjectRoots(db);
        foreach (var assignment in assignedProjects)
        {
            if (!verifiedRoots.TryGetValue(assignment.Key, out var owners) || owners.Count != 1 || !owners.Contains(assignment.Value))
                throw new InvalidDataException("Codex 原生项目目录验证失败，已停止登记：" + assignment.Key);
        }
        return assignedProjects;
    }

    private static Dictionary<string, HashSet<string>> ReadNativeProjectRoots(IntPtr db)
    {
        var result = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
        const string sql = "select r.path,p.id from project_roots r join projects p on p.id=r.project_id";
        IntPtr statement = IntPtr.Zero;
        try
        {
            if (sqlite3_prepare_v2(db, Utf8(sql), -1, out statement, IntPtr.Zero) != SQLITE_OK)
                throw new InvalidDataException(Error(db));
            int status;
            while ((status = sqlite3_step(statement)) == SQLITE_ROW)
            {
                string root = TextHelpers.CanonicalPath(ColumnText(statement, 0));
                if (!result.TryGetValue(root, out var ids)) result[root] = ids = new HashSet<string>(StringComparer.Ordinal);
                ids.Add(ColumnText(statement, 1));
            }
            if (status != SQLITE_DONE) throw new InvalidDataException(Error(db));
        }
        finally
        {
            if (statement != IntPtr.Zero) sqlite3_finalize(statement);
        }
        return result;
    }
}
