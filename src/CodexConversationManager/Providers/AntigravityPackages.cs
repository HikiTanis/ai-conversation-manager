using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace CodexConversationManager;

internal static class AntigravityPackages
{
    sealed class ImportPlan
    {
        public string token { get; set; }
        public int count { get; set; }
        public int skipped { get; set; }
        public int updated { get; set; }
    }
    static string L(string zh, string en) => UiLanguage.IsEnglish ? en : zh;
    static T Package<T>(object args) => NodeAdapter.Call<T>(args, "antigravity/packages.cjs", "Antigravity");
    public static object Operate(DesktopReadBridge.Request r)
    {
        if (r.action == "planTrashProject" || r.action == "trashProject" || ((r.action == "planDelete" || r.action == "delete") && !string.IsNullOrEmpty(r.projectMode) && r.projectMode != "none"))
            return AntigravityProjectDeletion.Operate(r);
        if (r.action != "backup" && r.action != "packageInfo" && r.action != "inspect" && r.action != "import")
            return NodeAdapter.Call<object>(r, "antigravity/operations.cjs", "Antigravity");
        string package = r.action == "backup" ? r.output : r.package;
        string ext = Path.GetExtension(package)?.ToLowerInvariant();
        if (!Path.IsPathRooted(package) || (ext != ".agchat" && ext != ".agproject"))
            throw new InvalidDataException(L("请选择 Antigravity 备份包（.agchat 或 .agproject）。", "Select an Antigravity .agchat or .agproject package."));
        package = AntigravityPaths.Resolve(package);
        if (r.action == "backup" && (File.Exists(package) || TextHelpers.IsWithin(package, r.home)))
            throw new IOException(L("请在数据目录外选择一个新的备份文件。", "Choose a new backup file outside the data folder."));
        if (r.action == "packageInfo") return Describe(ReadManifest(package), package);
        string stage = AntigravityPaths.Resolve(Path.Combine(Path.GetTempPath(), "ccm-antigravity-" + Guid.NewGuid().ToString("N")));
        if (AntigravityPaths.Overlap(stage,r.home)) throw new IOException("Package staging overlaps the Antigravity data folder.");
        Directory.CreateDirectory(stage);
        try
        {
            if (r.action == "backup")
            {
                var manifest = Package<PackManifest>(new { action = "export", r.home, staging = stage, r.ids, r.projectIds, r.includeFiles, r.language });
                var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 0; i < manifest.projects.Count; i++)
                    manifest.projects[i].target_folder = MainWindowController.UniqueProjectFolder(manifest.projects[i].source_project_name, i + 1, folders);
                if (r.includeFiles) for (int i = 0; i < manifest.projects.Count; i++)
                {
                    var project = manifest.projects[i];
                    project.source_project = AntigravityPaths.Resolve(project.source_project);
                    if (AntigravityPaths.Overlap(project.source_project,r.home))
                        throw new IOException("The project overlaps the Antigravity data folder.");
                    string relative = "project-files/project-" + i + ".zip";
                    project.project_payload = ProjectPayloadService.CreateArchive(project.source_project, Path.Combine(stage, relative), package, null);
                    project.project_payload.archive_file = relative;
                }
                File.WriteAllText(Path.Combine(stage, "manifest.json"), JsonSerialization.NewSerializer().Serialize(manifest), new UTF8Encoding(false));
                OuterPackageArchive.CreateFromDirectoryAtomic(stage, package);
                return new { message = L("备份已保存：", "Backup saved: ") + package };
            }
            OuterPackageArchive.ExtractSafely(package, stage);
            var m = ValidateManifest(JsonSerialization.NewSerializer().Deserialize<PackManifest>(File.ReadAllText(Path.Combine(stage, "manifest.json"))));
            if (r.mode == "copy" || (r.map && !r.restoreFiles))
                throw new InvalidDataException(L("此原生格式导入时保留会话标识与项目归属。", "This native format preserves conversation IDs and project assignments on import."));
            ProjectFileConflictMode conflict = r.conflict switch {
                "skip" => ProjectFileConflictMode.SkipExisting, "overwrite" => ProjectFileConflictMode.OverwriteWithBackup,
                "empty" or null => ProjectFileConflictMode.RequireEmpty, _ => throw new InvalidDataException("Invalid conflict policy.")
            };
            var targets = r.restoreFiles ? MainWindowController.BuildProjectTargetPaths(m.projects, AntigravityPaths.Resolve(r.target)).Select(AntigravityPaths.Resolve).ToList() : new List<string>();
            if (targets.Distinct(StringComparer.OrdinalIgnoreCase).Count() != targets.Count)
                throw new InvalidDataException("Multiple projects resolve to the same destination folder.");
            for (int i = 0; r.restoreFiles && i < m.projects.Count; i++)
            {
                var payload = m.projects[i].project_payload;
                if (payload == null) continue;
                if (AntigravityPaths.Overlap(targets[i], r.home))
                    throw new InvalidDataException("Project files would overlap the Antigravity data folder.");
                ProjectPayloadService.InspectArchive(ProjectPayloadService.ResolvePayloadArchivePath(stage, payload), payload, targets[i], conflict);
            }
            var plan = Package<ImportPlan>(new { action = "inspect", r.home, staging = stage });
            string report = L("新增 ", "New: ") + (plan.count - plan.updated) + L("，补全现有会话 ", ", existing conversations to extend: ") + plan.updated +
                L("，目标已包含历史，跳过 ", ", covered histories skipped: ") + plan.skipped;
            if (r.action == "inspect") return new { message = report };
            var restored = new List<string>();
            try
            {
                Package<object>(new { action = "offline", r.home });
                for (int i = 0; r.restoreFiles && i < m.projects.Count; i++)
                {
                    var payload = m.projects[i].project_payload;
                    if (payload == null) continue;
                    if (AntigravityPaths.Overlap(targets[i], r.home))
                        throw new InvalidDataException("Project files would overlap the Antigravity data folder.");
                    var result = ProjectPayloadService.RestoreArchive(ProjectPayloadService.ResolvePayloadArchivePath(stage, payload), payload, targets[i], conflict);
                    restored.Add(result.TargetPath + (string.IsNullOrEmpty(result.BackupPath) ? "" : " (" + result.BackupPath + ")"));
                }
                Package<object>(new { action = "apply", r.home, staging = stage, plan.token });
            }
            catch (Exception e) when (restored.Count > 0)
            {
                throw new IOException(e.Message + L("\n已还原的项目文件：", "\nProject files already restored: ") + string.Join("\n", restored), e);
            }
            return new { message = L("导入完成。", "Import complete. ") + report + "\n" + string.Join("\n", restored) };
        }
        finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
    }
    static PackManifest ReadManifest(string path) => ValidateManifest(OuterPackageArchive.ReadManifest(path));
    static PackManifest ValidateManifest(PackManifest m)
    {
        if (m?.engine != "antigravity" || m.schema != 1 || m.projects == null || m.projects.Count == 0 ||
            m.projects.Any(p => p == null || string.IsNullOrWhiteSpace(p.project_key)) ||
            m.projects.Select(p => p.project_key).Distinct().Count() != m.projects.Count ||
            m.sessions == null || m.sessions.Count == 0 || m.sessions.Any(s => s == null || !Guid.TryParse(s.thread_id, out _) || !m.projects.Any(p => p.project_key == s.project_key)))
            throw new InvalidDataException(L("Antigravity 备份清单无效。", "Invalid Antigravity backup manifest."));
        return m;
    }
    static object Describe(PackManifest m, string package)
    {
        var payloads = m.projects.Select(p => p.project_payload).Where(p => p != null).ToList();
        return new { raw = false, created = m.created_at, bytes = new FileInfo(package).Length,
            mainCount = m.sessions.Count(s => !s.is_subagent), subagentCount = m.sessions.Count(s => s.is_subagent),
            projects = m.projects.Select(p => new { title = p.source_project_name, path = p.source_project, targetFolder = p.target_folder, hasFiles = p.project_payload != null }),
            hasFiles = payloads.Count != 0, fileCount = payloads.Sum(p => (long)p.file_count), fileBytes = payloads.Sum(p => p.uncompressed_bytes),
            suggestedTarget = payloads.Count == 0 ? "" : MainWindowController.SuggestProjectTarget(m) };
    }
}
