using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace CodexConversationManager;

internal static class AntigravityProjectDeletion
{
    sealed class Session { public string id { get; set; } public string title { get; set; } public bool subagent { get; set; } }
    sealed class Project
    {
        public string path { get; set; }
        public string[] workspaceRoots { get; set; }
        public bool canBackupFiles { get; set; }
        public Session[] sessions { get; set; }
    }
    sealed class Catalog { public Project[] projects { get; set; } public string[] warnings { get; set; } }
    sealed class NativePlan { public string token { get; set; } public Session[] sessions { get; set; } public int fileCount { get; set; } }
    sealed class TrashFolder { public string path { get; set; } public string proof { get; set; } }

    static string L(string zh, string en) => UiLanguage.IsEnglish ? en : zh;
    static Catalog ReadCatalog(DesktopReadBridge.Request r)
    {
        var catalog = NodeAdapter.Call<Catalog>(new { action = "list", r.provider, r.home, r.language }, "antigravity/backend.cjs", "Antigravity");
        if (catalog?.projects == null || catalog.warnings == null || catalog.warnings.Length > 0)
            throw new IOException(L("项目索引不完整，无法核实目录归属。", "The project index is incomplete. Folder ownership could not be verified."));
        return catalog;
    }
    static bool Overlap(string a, string b) => TextHelpers.IsWithin(a, b) || TextHelpers.IsWithin(b, a);
    static void RejectLinks(string directory)
    {
        for (var dir = new DirectoryInfo(directory); dir != null; dir = dir.Parent)
            if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException(L("目录经过符号链接或联接点：", "The folder path traverses a link: ") + dir.FullName);
    }

    static string ValidatePath(string path, string home)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path) || path.StartsWith(@"\\"))
            throw new IOException(L("请选择已有的本地项目目录。", "Select an existing local project folder."));
        var folder = ConversationStorage.ValidateProjectPath(path);
        var protectedRoots = new[] { home,
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".gemini"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Antigravity"),
            Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) };
        if (protectedRoots.Any(p => !string.IsNullOrWhiteSpace(p) && Overlap(p, folder)))
            throw new IOException(L("项目目录与受保护目录重叠：", "The project overlaps a protected folder: ") + folder);
        RejectLinks(folder);
        return folder;
    }

    static void CheckOtherRoots(IEnumerable<Project> otherProjects, List<string> paths)
    {
        foreach (var project in otherProjects)
        {
            if (project.workspaceRoots == null) throw new InvalidDataException("Missing workspace roots.");
            foreach (var root in project.workspaceRoots.Where(Path.IsPathRooted))
            {
                RejectLinks(root);
                if (paths.Any(p => Overlap(p, root)))
                    throw new IOException(L("另一个项目仍引用该目录或与之重叠的目录：", "Another project references this folder or an overlapping folder: ") + root);
            }
        }
    }

    static string FolderFingerprint(string path)
    {
        RejectLinks(path);
        var files = new StringBuilder();
        var directories = new Stack<string>();
        directories.Push(path);
        while (directories.Count > 0)
        {
            var dir = new DirectoryInfo(directories.Pop());
            files.AppendLine(dir.FullName).AppendLine(dir.CreationTimeUtc.Ticks.ToString());
            foreach (var entry in dir.EnumerateFileSystemInfos().OrderBy(e => e.Name, StringComparer.Ordinal))
            {
                if ((entry.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException(L("项目内存在链接：", "The project contains a link: ") + entry.FullName);
                if (entry is DirectoryInfo) directories.Push(entry.FullName);
                else files.AppendLine(entry.FullName).AppendLine(ProjectPayloadService.Sha256File(entry.FullName));
            }
        }
        return DesktopOperations.Hash(files.ToString());
    }

    public static object Operate(DesktopReadBridge.Request r)
    {
        if (r.action == "planTrashProject" || r.action == "trashProject") return ProcessTrashFolder(r);
        var mode = r.projectMode switch { "permanent" => ProjectDeleteMode.Permanent, "recycle" => ProjectDeleteMode.RecycleBin,
            _ => throw new InvalidDataException("Unsupported project deletion mode.") };
        NativePlan plan = NodeAdapter.Call<NativePlan>(new {action = "planDelete", r.provider, r.ids, r.home, r.language, r.permanent, r.batch, projectMode = "none"}, "antigravity/operations.cjs", "Antigravity");
        if (string.IsNullOrWhiteSpace(plan?.token) || plan.sessions == null || plan.sessions.Length == 0)
            throw new InvalidDataException("Incomplete conversation deletion plan.");
        var catalog = ReadCatalog(r);
        var selected = new HashSet<string>(r.ids ?? Array.Empty<string>(), StringComparer.OrdinalIgnoreCase);
        var affected = new HashSet<string>(plan.sessions.Select(s => s.id), StringComparer.OrdinalIgnoreCase);
        var groups = catalog.projects.Where(p => p.sessions.Any(s => selected.Contains(s.id))).ToList();
        var paths = new List<string>();
        foreach (var group in groups)
        {
            if (!group.canBackupFiles || !group.sessions.Any(s => !s.subagent) ||
                group.sessions.Any(s => (!s.subagent && !selected.Contains(s.id)) || !affected.Contains(s.id)))
                throw new IOException(L("请选择该本地项目的全部主对话，并核对所有关联会话。", "Select every main conversation in the local project and review all related conversations."));
            string folder = ValidatePath(group.path, r.home);
            if (paths.Any(p => Overlap(folder, p)))
                throw new IOException(L("所选项目目录相同或重叠。", "Selected project folders are identical or overlapping."));
            paths.Add(folder);
        }
        if (paths.Count == 0) throw new InvalidDataException("Project folder not found.");
        paths.Sort(StringComparer.OrdinalIgnoreCase);
        CheckOtherRoots(catalog.projects.Except(groups), paths);
        var fingerprints = paths.ToDictionary(p => p, FolderFingerprint);
        string token = DesktopOperations.Hash(plan.token + "\n" + r.projectMode + "\n" + string.Join("\n",paths.Select(p => p + "\n" + fingerprints[p])));
        if (r.action == "planDelete") return new { token, plan.sessions, paths, remaining = 0, plan.fileCount };
        if (r.action != "delete" || token != r.token)
            throw new IOException(L("项目或会话已变化，请重新核对。", "The project or conversation changed. Review the scope again."));
        if (mode == ProjectDeleteMode.Permanent) DesktopOperations.RequireProjectConfirmation(paths, r.projectConfirmation);
        NodeAdapter.Call<object>(new {action = "delete", r.provider, r.ids, r.home, r.language, r.permanent, r.batch, projectMode = "none", plan.token}, "antigravity/operations.cjs", "Antigravity");
        var done = new List<string>();
        try
        {
            CheckOtherRoots(ReadCatalog(r).projects,paths);
            foreach (var p in paths)
            {
                ValidatePath(p, r.home);
                if (FolderFingerprint(p) != fingerprints[p]) throw new IOException(L("项目内容已变化：", "Project contents changed: ") + p);
                ConversationStorage.DeleteProject(p, mode);
                done.Add(p);
            }
        }
        catch (Exception ex)
        {
            throw new IOException(L("已处理会话。已完成的项目目录：", "Conversations were processed. Completed project folders: ") + string.Join(", ",done) + "\n" + ex.Message, ex);
        }
        return new { message = L("已处理会话和项目目录：", "Processed conversations and project folders: ") + string.Join(", ", done) };
    }

    static object ProcessTrashFolder(DesktopReadBridge.Request r)
    {
        var candidate = NodeAdapter.Call<TrashFolder>(new {action = "trashProjectProof", r.provider, r.id, r.home, r.language}, "antigravity/operations.cjs", "Antigravity");
        if (string.IsNullOrWhiteSpace(candidate?.proof)) throw new IOException("Missing original project folder identity.");
        var path = ValidatePath(candidate.path, r.home);
        CheckOtherRoots(ReadCatalog(r).projects, new List<string> { path });
        var token = DesktopOperations.Hash(r.home + "\n" + r.id + "\n" + path + "\n" + candidate.proof + "\n" + FolderFingerprint(path));
        if (r.action == "planTrashProject") return new { path, token };
        if (r.token != token)
            throw new IOException(L("项目目录已变化，请重新核对。", "The project folder changed. Review its contents again."));
        var mode = r.projectMode switch { "permanent" => ProjectDeleteMode.Permanent, "recycle" => ProjectDeleteMode.RecycleBin,
            _ => throw new InvalidDataException("Unsupported project deletion mode.") };
        if (mode == ProjectDeleteMode.Permanent) DesktopOperations.RequireProjectConfirmation(new[] { path }, r.projectConfirmation);
        ConversationStorage.DeleteProject(path, mode);
        try
        {
            NodeAdapter.Call<object>(new {action = "finishTrashProject", r.provider, r.id, r.home, candidate.proof, r.language}, "antigravity/operations.cjs", "Antigravity");
        }
        catch (Exception error)
        {
            throw new IOException(L("项目目录已处理，写入回收记录时失败：", "The folder was processed, but the trash record could not be updated: ") + path, error);
        }
        return new { message = L("已处理项目目录：", "Processed project folder: ") + path };
    }
}
