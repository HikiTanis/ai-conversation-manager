using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;

namespace CodexConversationManager;

internal static class ConversationStorage
{
	private const string TrashDirectoryName = "conversation-migrator-trash";

	public static string TrashRoot => Path.GetFullPath(Path.Combine(CodexCatalog.ResolveCodexHome(), TrashDirectoryName));

	public static DeletedSessionResult MoveToTrash(SessionInfo session)
	{
		return MoveToTrash(session, ResolveProjectPath(session, null), new SessionInfo[1] { session });
	}

	public static DeletedSessionResult MoveToTrash(SessionInfo session, string projectPath)
	{
		return MoveToTrash(session, projectPath, new SessionInfo[1] { session });
	}

	public static DeletedSessionResult MoveToTrash(SessionInfo session, string projectPath, IEnumerable<SessionInfo> affectedSessions)
	{
		string codexHome = CodexCatalog.ResolveCodexHome();
		List<DeletionTarget> targets = PrepareDeletionTargets(session, projectPath, affectedSessions);
		CodexDesktopProjectRegistry.EnsureImportCanWrite(codexHome);
		string trashRoot = TrashRoot;
		string datedDirectory = Path.Combine(trashRoot, DateTime.Now.ToString("yyyy-MM-dd"));
		Directory.CreateDirectory(datedDirectory);
		List<StagedTrashCopy> stagedCopies = new List<StagedTrashCopy>();
		try
		{
			foreach (DeletionTarget target in targets)
			{
				string fileName = Guid.NewGuid().ToString("N") + (RolloutStorage.IsCompressed(target.SourcePath) ? ".jsonl.zst" : ".jsonl");
				string backupPath = UniqueFilePath(datedDirectory, fileName);
				if (!TextHelpers.IsWithin(backupPath, trashRoot))
				{
					throw new InvalidOperationException("安全校验失败：备份目录越界。");
				}
				StagedTrashCopy staged = new StagedTrashCopy
				{
					Target = target,
					BackupPath = backupPath,
					SidecarPath = backupPath + ".delete-info.json"
				};
				staged.Metadata = CreateTrashMetadata(target, staged.BackupPath);
				File.Copy(target.SourcePath, staged.BackupPath);
				if (ProjectPayloadService.Sha256File(target.SourcePath) != ProjectPayloadService.Sha256File(staged.BackupPath))
					throw new IOException("会话在备份过程中发生变化，未执行删除。");
				stagedCopies.Add(staged);
				WriteMetadata(staged.SidecarPath, staged.Metadata);
			}
            LinkFragmentBackups(stagedCopies);
			OfficialThreadDeletionResult officialDeletion = CodexAppServerThreadDeletion.DeleteThread(codexHome, session.ThreadId);
			foreach (StagedTrashCopy staged in stagedCopies)
			{
				staged.Metadata["official_delete"] = true;
				staged.Metadata["official_delete_protocol"] = "thread/delete";
				WriteMetadata(staged.SidecarPath, staged.Metadata);
			}
			ThreadIndexRemovalResult indexRemoval;
			DesktopCatalogRemovalResult catalogRemoval;
			DesktopThreadRemovalResult desktopRemoval;
			RemoveThreadVisibility(codexHome, targets.Select((DeletionTarget target) => target.Session.ThreadId), out indexRemoval, out catalogRemoval, out desktopRemoval);
			foreach (DeletionTarget target in targets)
			{
				if (File.Exists(target.SourcePath))
				{
					File.Delete(target.SourcePath);
				}
				if (File.Exists(target.SourcePath))
				{
					throw new IOException("Codex 官方删除已返回成功，但原会话文件仍存在：\n" + target.SourcePath);
				}
			}
			foreach (StagedTrashCopy staged in stagedCopies)
			{
				staged.Metadata["index_backup_path"] = indexRemoval.BackupPath ?? string.Empty;
				staged.Metadata["desktop_catalog_backup_path"] = catalogRemoval.BackupPath ?? string.Empty;
				staged.Metadata["desktop_state_backup_path"] = desktopRemoval.BackupPath ?? string.Empty;
				WriteMetadata(staged.SidecarPath, staged.Metadata);
			}
		}
		catch (Exception operationError)
		{
			// Failure/timeout does not prove thread/delete had no side effects.
			// Never discard recovery copies, including when staging itself failed.
			throw new InvalidOperationException("删除未完成或结果不明确。所有已创建的回收站副本均已保留，请刷新并核对后恢复。备份目录：\n" + datedDirectory, operationError);
		}

		StagedTrashCopy rootCopy = stagedCopies.First((StagedTrashCopy staged) => string.Equals(staged.Target.Session.ThreadId, session.ThreadId, StringComparison.OrdinalIgnoreCase));
		return new DeletedSessionResult
		{
			OriginalPath = rootCopy.Target.SourcePath,
			BackupPath = rootCopy.BackupPath,
			BackupPaths = stagedCopies.Select((StagedTrashCopy staged) => staged.BackupPath).ToList(),
			PermanentlyDeleted = false,
			AffectedConversationCount = targets.Select(t => t.Session.ThreadId).Distinct(StringComparer.OrdinalIgnoreCase).Count()
		};
	}

	public static DeletedSessionResult DeletePermanently(SessionInfo session)
	{
		return DeletePermanently(session, new SessionInfo[1] { session });
	}

	public static DeletedSessionResult DeletePermanently(SessionInfo session, IEnumerable<SessionInfo> affectedSessions)
	{
		string codexHome = CodexCatalog.ResolveCodexHome();
		List<DeletionTarget> targets = PrepareDeletionTargets(session, ResolveProjectPath(session, null), affectedSessions);
		CodexDesktopProjectRegistry.EnsureImportCanWrite(codexHome);
		CodexAppServerThreadDeletion.DeleteThread(codexHome, session.ThreadId);
		RemoveThreadVisibility(codexHome, targets.Select((DeletionTarget target) => target.Session.ThreadId), out _, out _, out _);
		foreach (DeletionTarget target in targets)
		{
			if (File.Exists(target.SourcePath))
			{
				File.Delete(target.SourcePath);
			}
			if (File.Exists(target.SourcePath))
			{
				throw new IOException("Codex 官方删除已返回成功，但原会话文件仍存在：\n" + target.SourcePath);
			}
		}
		return new DeletedSessionResult
		{
			OriginalPath = targets[0].SourcePath,
			BackupPath = string.Empty,
			PermanentlyDeleted = true,
			AffectedConversationCount = targets.Select(t => t.Session.ThreadId).Distinct(StringComparer.OrdinalIgnoreCase).Count()
		};
	}

	public static List<TrashSessionInfo> ReadTrash()
	{
		string trashRoot = TrashRoot;
		List<TrashSessionInfo> items = new List<TrashSessionInfo>();
		if (!Directory.Exists(trashRoot))
		{
			return items;
		}
		foreach (string sidecarPath in Directory.GetFiles(trashRoot, "*.delete-info.json", SearchOption.AllDirectories))
		{
			try
			{
				if (!TextHelpers.IsWithin(sidecarPath, trashRoot))
				{
					continue;
				}
				Dictionary<string, object> metadata = ReadMetadata(sidecarPath);
                string primaryBackup = Value(metadata, "fragment_primary_backup");
                if (!string.IsNullOrWhiteSpace(primaryBackup) && File.Exists(ValidateTrashPath(primaryBackup)) && File.Exists(ValidateTrashPath(primaryBackup + ".delete-info.json"))) continue;
				string backupPath = Value(metadata, "backup_path");
				if (string.IsNullOrWhiteSpace(backupPath))
				{
					backupPath = sidecarPath.Substring(0, sidecarPath.Length - ".delete-info.json".Length);
				}
				backupPath = ValidateTrashPath(backupPath);
				if (!File.Exists(backupPath))
				{
					continue;
				}
				string projectPath = NormalizeOptionalPath(Value(metadata, "project_path"));
				if (string.IsNullOrWhiteSpace(projectPath))
				{
					projectPath = ReadProjectPathFromSession(backupPath);
				}
				DateTimeOffset deletedAt;
				if (!DateTimeOffset.TryParse(Value(metadata, "deleted_at"), CultureInfo.InvariantCulture, DateTimeStyles.AllowWhiteSpaces, out deletedAt))
				{
					deletedAt = new DateTimeOffset(File.GetLastWriteTime(backupPath));
				}
				long sizeBytes;
				if (!long.TryParse(Value(metadata, "size_bytes"), NumberStyles.Integer, CultureInfo.InvariantCulture, out sizeBytes) || sizeBytes < 0L)
				{
					sizeBytes = new FileInfo(backupPath).Length;
				}
				items.Add(new TrashSessionInfo
				{
					ThreadId = Value(metadata, "thread_id"),
					Title = Value(metadata, "title"),
					OriginalPath = Value(metadata, "original_path"),
					BackupPath = backupPath,
					SidecarPath = sidecarPath,
					ProjectPath = projectPath,
					ProjectDeleteMode = Value(metadata, "project_delete_mode"),
					DeletedAt = deletedAt,
					SizeBytes = sizeBytes,
					Preview = Value(metadata, "preview"),
					Source = Value(metadata, "source"),
					ModelProvider = Value(metadata, "model_provider"),
					CliVersion = Value(metadata, "cli_version"),
					CreatedAt = Value(metadata, "created_at"),
					UpdatedAt = Value(metadata, "updated_at"),
					Archived = BoolValue(metadata, "archived"),
					Compressed = BoolValue(metadata, "compressed"),
					IsSubagent = BoolValue(metadata, "is_subagent"),
					ParentThreadId = Value(metadata, "parent_thread_id")
				});
			}
			catch
			{
			}
		}
		return items.OrderByDescending((TrashSessionInfo item) => item.DeletedAt).ToList();
	}

	public static void Restore(TrashSessionInfo item)
	{
		if (item == null)
		{
			throw new ArgumentNullException("item");
		}
		string backupPath = ValidateTrashPath(item.BackupPath);
		string sidecarPath = ValidateTrashPath(item.SidecarPath);
		if (!File.Exists(backupPath))
		{
			throw new FileNotFoundException("回收站中的会话备份已不存在。", backupPath);
		}
		string codexHome = CodexCatalog.ResolveCodexHome();
		CodexDesktopProjectRegistry.EnsureImportCanWrite(codexHome);
        var fragmentBackups = ReadFragmentBackups(sidecarPath);
        if (fragmentBackups != null) { RestoreFragments(item, fragmentBackups); return; }
		string originalPath = ValidateSessionTargetPath(item.OriginalPath);
		if (RolloutStorage.ExistsInEitherEncoding(originalPath))
		{
			throw new IOException("原位置已存在同名会话，已拒绝覆盖：\n" + originalPath);
		}
		EnsureRestoreIdentityAvailable(codexHome, item.ThreadId);
		string parent = Path.GetDirectoryName(originalPath);
		if (string.IsNullOrWhiteSpace(parent))
		{
			throw new InvalidOperationException("原会话路径无效。");
		}
		var restoredMetadata = TargetedThreadIndexer.ReadMetadataForIndexing(backupPath, item.Title, item.Preview);
		if (!string.Equals(restoredMetadata.Id, item.ThreadId, StringComparison.OrdinalIgnoreCase))
			throw new InvalidDataException("回收站备份的会话 ID 与记录不一致，未恢复。");
		Directory.CreateDirectory(parent);
		File.Move(backupPath, originalPath);
		try
		{
			SessionInfo session = SessionFromTrash(item, originalPath);
			ThreadIndexMetadata metadata = restoredMetadata;
			RestoreThreadVisibility(codexHome, metadata, originalPath);
			if (File.Exists(sidecarPath))
			{
				File.Delete(sidecarPath);
			}
		}
		catch (Exception restoreError)
		{
			try
			{
				RemoveThreadVisibility(codexHome, item.ThreadId, out _, out _, out _);
				if (File.Exists(originalPath) && !File.Exists(backupPath))
				{
					File.Move(originalPath, backupPath);
				}
			}
			catch (Exception rollbackError)
			{
				throw new AggregateException("会话索引恢复失败，且文件自动回滚失败。", restoreError, rollbackError);
			}
			throw;
		}
		TryDeleteEmptyDirectory(Path.GetDirectoryName(backupPath));
	}

	public static void DeleteFromTrash(TrashSessionInfo item)
	{
		if (item == null)
		{
			throw new ArgumentNullException("item");
		}
		string codexHome = CodexCatalog.ResolveCodexHome();
		CodexDesktopProjectRegistry.EnsureImportCanWrite(codexHome);
		string backupPath = ValidateTrashPath(item.BackupPath);
		string sidecarPath = ValidateTrashPath(item.SidecarPath);
        var fragments = ReadFragmentBackups(sidecarPath);
        if (fragments != null) {
            foreach (var fragment in fragments) {
                string file = ValidateTrashPath(Value(fragment, "backup_path"));
                if (File.Exists(file)) File.Delete(file);
                if (File.Exists(file + ".delete-info.json")) File.Delete(file + ".delete-info.json");
            }
        }
		if (File.Exists(backupPath))
		{
			File.Delete(backupPath);
		}
		if (File.Exists(sidecarPath))
		{
			File.Delete(sidecarPath);
		}
		TryDeleteEmptyDirectory(Path.GetDirectoryName(backupPath));
	}

	public static string ResolveProjectPath(SessionInfo session, ProjectGroup project)
	{
		string cwd = session == null ? string.Empty : session.Cwd;
		string projectPath = project == null ? string.Empty : project.ProjectPath;
		try
		{
			if (!string.IsNullOrWhiteSpace(projectPath))
			{
				string fullProjectPath = Path.GetFullPath(TextHelpers.StripExtendedPrefix(projectPath));
				if (string.IsNullOrWhiteSpace(cwd) || TextHelpers.IsWithin(cwd, fullProjectPath))
				{
					return fullProjectPath;
				}
			}
			if (!string.IsNullOrWhiteSpace(cwd))
			{
				return Path.GetFullPath(TextHelpers.StripExtendedPrefix(cwd));
			}
		}
		catch
		{
		}
		return string.Empty;
	}

	public static string ValidateProjectPath(string projectPath)
	{
		if (string.IsNullOrWhiteSpace(projectPath))
		{
			throw new InvalidOperationException("该会话没有可用的项目路径。");
		}
		string fullPath = Path.GetFullPath(TextHelpers.StripExtendedPrefix(projectPath));
		if (!Directory.Exists(fullPath))
		{
			throw new DirectoryNotFoundException("项目目录不存在：\n" + fullPath);
		}
		string root = Path.GetPathRoot(fullPath);
		if (string.Equals(TextHelpers.CanonicalPath(fullPath), TextHelpers.CanonicalPath(root), StringComparison.OrdinalIgnoreCase))
		{
			throw new InvalidOperationException("安全校验失败：不能删除磁盘根目录。");
		}
		foreach (Environment.SpecialFolder folder in ProtectedSpecialFolders())
		{
			string protectedPath = Environment.GetFolderPath(folder);
			if (!string.IsNullOrWhiteSpace(protectedPath) && TextHelpers.IsWithin(protectedPath, fullPath))
			{
				throw new InvalidOperationException("安全校验失败：不能删除系统、用户目录或包含这些目录的上级目录：\n" + fullPath);
			}
		}
		string codexHome = Path.GetFullPath(BackendContext.Home);
		if (TextHelpers.IsWithin(fullPath, codexHome) || TextHelpers.IsWithin(codexHome, fullPath))
		{
			throw new InvalidOperationException("安全校验失败：项目路径与 Codex 配置目录重叠。");
		}
		string applicationDirectory = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
		string otherHome = Path.GetFullPath(BackendContext.IsDsh ? CodexCatalog.ResolveCodexHome() : DshService.Home);
		if (TextHelpers.IsWithin(fullPath, otherHome) || TextHelpers.IsWithin(otherHome, fullPath))
			throw new InvalidOperationException("安全校验失败：项目路径与另一数据源的配置目录重叠。");
		if (TextHelpers.IsWithin(applicationDirectory, fullPath) || TextHelpers.IsWithin(fullPath, applicationDirectory))
		{
			throw new InvalidOperationException("安全校验失败：项目路径与当前工具目录重叠。请把工具移到其他位置后再处理该项目。");
		}
		return fullPath;
	}

	public static void DeleteProject(string projectPath, ProjectDeleteMode mode)
	{
		if (mode == ProjectDeleteMode.None)
		{
			return;
		}
		string fullPath = ValidateProjectPath(projectPath);
		if (mode == ProjectDeleteMode.RecycleBin)
		{
			Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory(fullPath, Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
			return;
		}
		Directory.Delete(fullPath, recursive: true);
	}

	public static void MarkProjectHandled(TrashSessionInfo item, ProjectDeleteMode mode)
	{
		if (item == null || string.IsNullOrWhiteSpace(item.SidecarPath))
		{
			return;
		}
		string sidecarPath = ValidateTrashPath(item.SidecarPath);
		Dictionary<string, object> metadata = ReadMetadata(sidecarPath);
		metadata["project_path"] = NormalizeOptionalPath(item.ProjectPath);
		metadata["project_delete_mode"] = mode == ProjectDeleteMode.RecycleBin ? "windows_recycle_bin" : "permanent";
		metadata["project_deleted_at"] = DateTimeOffset.Now.ToString("o");
		WriteMetadata(sidecarPath, metadata);
	}

	public static void MarkProjectHandled(string backupPath, string projectPath, ProjectDeleteMode mode)
	{
		if (string.IsNullOrWhiteSpace(backupPath))
		{
			return;
		}
		string validatedBackup = ValidateTrashPath(backupPath);
		string sidecarPath = validatedBackup + ".delete-info.json";
		if (!File.Exists(sidecarPath))
		{
			return;
		}
		Dictionary<string, object> metadata = ReadMetadata(sidecarPath);
		metadata["project_path"] = NormalizeOptionalPath(projectPath);
		metadata["project_delete_mode"] = mode == ProjectDeleteMode.RecycleBin ? "windows_recycle_bin" : "permanent";
		metadata["project_deleted_at"] = DateTimeOffset.Now.ToString("o");
		WriteMetadata(sidecarPath, metadata);
	}

	private static string ResolveValidatedSessionPath(SessionInfo session)
	{
		if (session == null)
		{
			throw new ArgumentNullException("session");
		}
		string path = CodexCatalog.ResolveSessionPath(session);
		if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
		{
			throw new FileNotFoundException("找不到该对话对应的本地会话文件。", path);
		}
		path = ValidateSessionTargetPath(path);
		return path;
	}

	private static List<DeletionTarget> PrepareDeletionTargets(SessionInfo root, string rootProjectPath, IEnumerable<SessionInfo> affectedSessions)
	{
		if (root == null)
		{
			throw new ArgumentNullException("root");
		}
		if (string.IsNullOrWhiteSpace(root.ThreadId))
		{
			throw new InvalidOperationException("该会话缺少 Thread ID，无法通过 Codex 官方接口删除。");
		}
		Dictionary<string, SessionInfo> sessions = new Dictionary<string, SessionInfo>(StringComparer.OrdinalIgnoreCase)
		{
			[root.ThreadId] = root
		};
		foreach (SessionInfo item in affectedSessions ?? Enumerable.Empty<SessionInfo>())
		{
			if (item != null && !string.IsNullOrWhiteSpace(item.ThreadId))
			{
				sessions[item.ThreadId] = item;
			}
		}
		foreach (SessionInfo item in sessions.Values)
		{
			if (string.Equals(item.ThreadId, root.ThreadId, StringComparison.OrdinalIgnoreCase))
			{
				continue;
			}
			HashSet<string> visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
			string parentId = item.ParentThreadId;
			bool reachesRoot = false;
			while (!string.IsNullOrWhiteSpace(parentId) && visited.Add(parentId))
			{
				if (string.Equals(parentId, root.ThreadId, StringComparison.OrdinalIgnoreCase))
				{
					reachesRoot = true;
					break;
				}
				if (!sessions.TryGetValue(parentId, out SessionInfo parent))
				{
					break;
				}
				parentId = parent.ParentThreadId;
			}
			if (!reachesRoot)
			{
				throw new InvalidOperationException("安全校验失败：受影响会话不是所选主会话的子代理：\n" + item.ThreadId);
			}
		}
		// thread/delete cascades through the native graph. Verify the complete graph
		// against both disk and the index before allowing that call.
		string home = CodexCatalog.ResolveCodexHome();
		var parents = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
		var paths = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
		var removedRollouts = new HashSet<Guid>();
		var retainedBases = new HashSet<Guid>();
        var historyModes = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
		Action<string, string> addParent = (id, parentId) => {
			if (string.IsNullOrWhiteSpace(parentId)) return;
			if (!parents.TryGetValue(id, out var set)) parents[id] = set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
			set.Add(parentId);
		};
		foreach (string file in RolloutStorage.EnumerateStrict(home))
		{
			var metadata = TargetedThreadIndexer.ReadIdentityMetadata(file);
			if (sessions.ContainsKey(metadata.Id))
			{
				if (CodexRolloutHistory.TryGetFileIds(file, out _, out var rolloutId))
					removedRollouts.Add(rolloutId);
			}
			else if (Guid.TryParse(metadata.HistoryBaseRolloutId, out var baseId))
			{
				retainedBases.Add(baseId);
			}
			if (!paths.TryGetValue(metadata.Id, out var fragments)) {
                paths[metadata.Id] = fragments = new List<string>();
                historyModes[metadata.Id] = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            }
            fragments.Add(file);
            historyModes[metadata.Id].Add(metadata.HistoryMode ?? "");
			addParent(metadata.Id, metadata.ParentThreadId);
		}
		string database = WinSqliteMaintenance.FindActiveDatabase(home);
		if (!string.IsNullOrWhiteSpace(database))
			foreach (var thread in WinSqliteReader.ReadThreads(database)) addParent(thread.Id, thread.ParentThreadId);
		var closure = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { root.ThreadId };
		bool changed;
		do { changed = false; foreach (var pair in parents) if (pair.Value.Any(closure.Contains)) changed |= closure.Add(pair.Key); } while (changed);
		if (!closure.SetEquals(sessions.Keys)) throw new IOException("原生会话关联范围与预览不一致，未执行删除；请刷新并保留未识别记录。");
		if (removedRollouts.Overlaps(retainedBases))
			throw new IOException(UiLanguage.IsEnglish
				? "Another conversation still uses part of the selected history. Deletion would make that conversation incomplete."
				: "其他对话仍在使用这段历史。删除会导致它们的内容不完整，已停止。");
		foreach (var item in sessions.Values)
		{
			if (!paths.TryGetValue(item.ThreadId, out var actual) ||
                !actual.Any(path => string.Equals(TextHelpers.CanonicalPath(path), TextHelpers.CanonicalPath(ResolveValidatedSessionPath(item)), StringComparison.OrdinalIgnoreCase)))
                throw new IOException("会话身份或路径发生变化，未执行删除：" + item.ThreadId);
            var contentPaths = actual.Where(path => !IsRepairPlaceholder(path)).ToList();
            bool repairPair = actual.Count == 2 && contentPaths.Count == 1 &&
                actual.Select(path => TextHelpers.CanonicalPath(RolloutStorage.PlainPath(path))).Distinct(StringComparer.OrdinalIgnoreCase).Count() == 1;
            if (actual.Count > 1 && !repairPair && (!historyModes[item.ThreadId].SetEquals(new[] { CodexHistoryMode.Paginated }) ||
                actual.Select(path => TextHelpers.CanonicalPath(RolloutStorage.PlainPath(path))).Distinct(StringComparer.OrdinalIgnoreCase).Count() != actual.Count))
                throw new IOException("选中会话存在无法确认的重复副本，未执行删除：" + item.ThreadId);
		}
		List<SessionInfo> ordered = new List<SessionInfo> { root };
		ordered.AddRange(sessions.Values.Where((SessionInfo item) => !string.Equals(item.ThreadId, root.ThreadId, StringComparison.OrdinalIgnoreCase)).OrderBy((SessionInfo item) => item.UpdatedDate));
		return ordered.SelectMany(item => paths[item.ThreadId]
            .OrderBy(path => IsRepairPlaceholder(path))
            .ThenByDescending(path => string.Equals(TextHelpers.CanonicalPath(path), TextHelpers.CanonicalPath(ResolveValidatedSessionPath(item)), StringComparison.OrdinalIgnoreCase))
            .ThenBy(path => path, StringComparer.OrdinalIgnoreCase)
            .Select(path => new DeletionTarget {
                Session = item, SourcePath = path,
                ProjectPath = string.Equals(item.ThreadId, root.ThreadId, StringComparison.OrdinalIgnoreCase) ? NormalizeOptionalPath(rootProjectPath) : NormalizeOptionalPath(ResolveProjectPath(item, null))
            })).ToList();
	}

    private static bool IsRepairPlaceholder(string path)
    {
        if (RolloutStorage.IsCompressed(path) || new FileInfo(path).Length > 16384) return false;
        using var reader = new StreamReader(path, Encoding.UTF8);
        string line = reader.ReadLine();
        if (string.IsNullOrWhiteSpace(line)) return false;
        var record = JsonSerialization.NewSerializer().DeserializeObject(line) as Dictionary<string, object>;
        if (record == null || Value(record, "type") != "session_meta" ||
            !record.TryGetValue("payload", out var raw) || !(raw is Dictionary<string, object> payload) ||
            Value(payload, "cli_version") != "sidebar-remnant-repair") return false;
        while ((line = reader.ReadLine()) != null) if (!string.IsNullOrWhiteSpace(line)) return false;
        return true;
    }

    internal static List<string> PreviewDeletionFiles(SessionInfo root, IEnumerable<SessionInfo> affected)
    {
        return PrepareDeletionTargets(root, ResolveProjectPath(root, null), affected).Select(t => t.SourcePath).ToList();
    }

    private static void LinkFragmentBackups(List<StagedTrashCopy> copies)
    {
        foreach (var group in copies.GroupBy(c => c.Target.Session.ThreadId, StringComparer.OrdinalIgnoreCase).Where(g => g.Count() > 1))
        {
            var primary = group.First();
            var files = group.Select(c => new Dictionary<string, object> {
                { "backup_path", c.BackupPath }, { "original_path", c.Target.SourcePath },
                { "sha256", ProjectPayloadService.Sha256File(c.BackupPath) }
            }).ToArray();
            primary.Metadata["rollout_files"] = files;
            primary.Metadata["size_bytes"] = group.Sum(c => new FileInfo(c.BackupPath).Length);
            WriteMetadata(primary.SidecarPath, primary.Metadata);
            foreach (var other in group.Skip(1)) {
                other.Metadata["fragment_primary_backup"] = primary.BackupPath;
                WriteMetadata(other.SidecarPath, other.Metadata);
            }
        }
    }

    private static List<Dictionary<string, object>> ReadFragmentBackups(string sidecar)
    {
        if (!File.Exists(sidecar)) return null;
        var metadata = ReadMetadata(sidecar);
        if (!metadata.TryGetValue("rollout_files", out object value)) return null;
        var records = value as object[];
        if (records == null || records.Length < 2 || records.Length > 50000) throw new InvalidDataException("分页备份清单无效。");
        var files = new List<Dictionary<string, object>>();
        var backups = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var originals = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (object record in records) {
            var entry = record as Dictionary<string, object>;
            if (entry == null) throw new InvalidDataException("分页备份条目无效。");
            string backup = ValidateTrashPath(Value(entry, "backup_path"));
            string original = ValidateSessionTargetPath(Value(entry, "original_path"));
            if (!string.Equals(Path.GetDirectoryName(backup), Path.GetDirectoryName(sidecar), StringComparison.OrdinalIgnoreCase) ||
                !backups.Add(backup) || !originals.Add(TextHelpers.CanonicalPath(original)) || Value(entry, "sha256").Length != 64)
                throw new InvalidDataException("分页备份路径或校验值无效。");
            files.Add(entry);
        }
        string primary = ValidateTrashPath(Value(metadata, "backup_path"));
        if (!backups.Contains(primary)) throw new InvalidDataException("分页备份缺少当前入口。");
        return files;
    }

    private static void RestoreFragments(TrashSessionInfo item, List<Dictionary<string, object>> files)
    {
        string home = CodexCatalog.ResolveCodexHome();
        ThreadIndexMetadata active = null;
        foreach (var entry in files) {
            string backup = ValidateTrashPath(Value(entry, "backup_path"));
            string original = ValidateSessionTargetPath(Value(entry, "original_path"));
            if (RolloutStorage.ExistsInEitherEncoding(original)) throw new IOException("分页文件原位置已存在，拒绝覆盖：" + original);
            for (var directory = new DirectoryInfo(Path.GetDirectoryName(original)); directory != null; directory = directory.Parent)
                if (directory.Exists && (directory.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("恢复路径包含链接：" + directory.FullName);
            if (!File.Exists(backup) || ProjectPayloadService.Sha256File(backup) != Value(entry, "sha256")) throw new InvalidDataException("分页备份缺失或内容变化：" + backup);
            var metadata = TargetedThreadIndexer.ReadIdentityMetadata(backup);
            if (!string.Equals(metadata.Id, item.ThreadId, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("分页备份身份不匹配：" + backup);
            if (string.Equals(backup, item.BackupPath, StringComparison.OrdinalIgnoreCase)) active = metadata;
        }
        if (active == null) throw new InvalidDataException("分页备份缺少当前入口元数据。");
        EnsureRestoreIdentityAvailable(home, item.ThreadId);
        active.Title = item.DisplayTitle; active.Preview = item.Preview; active.FirstUserMessage = item.Preview;
        active.HasUserEvent = !string.IsNullOrWhiteSpace(item.Preview);
        var installed = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try {
            foreach (var entry in files) {
                string original = ValidateSessionTargetPath(Value(entry, "original_path"));
                Directory.CreateDirectory(Path.GetDirectoryName(original));
                string temporary = Path.Combine(Path.GetDirectoryName(original), Guid.NewGuid().ToString("N") + ".tmp");
                try {
                    File.Copy(ValidateTrashPath(Value(entry, "backup_path")), temporary, false);
                    if (ProjectPayloadService.Sha256File(temporary) != Value(entry, "sha256")) throw new IOException("分页备份在恢复期间发生变化。");
                    File.Move(temporary, original);
                    installed.Add(original, Value(entry, "sha256"));
                } finally { if (File.Exists(temporary)) File.Delete(temporary); }
            }
            RestoreThreadVisibility(home, active, ValidateSessionTargetPath(item.OriginalPath));
        } catch (Exception error) {
            // Retain every backup. Remove only files still identical to our writes.
            var failures = new List<Exception> { error };
            try { RemoveThreadVisibility(home, item.ThreadId, out _, out _, out _); } catch (Exception ex) { failures.Add(ex); }
            foreach (var file in installed) {
                try {
                    if (File.Exists(file.Key)) {
                        if (ProjectPayloadService.Sha256File(file.Key) != file.Value) throw new IOException("恢复文件已有后续修改，已保留：" + file.Key);
                        File.Delete(file.Key);
                    }
                } catch (Exception ex) { failures.Add(ex); }
            }
            if (failures.Count > 1) throw new AggregateException("分页恢复未完成，所有备份均已保留。", failures);
            throw;
        }
        // Registration succeeded; cleanup must not roll a complete restore back.
        foreach (var entry in files) {
            string backup = ValidateTrashPath(Value(entry, "backup_path"));
            try { File.Delete(backup); File.Delete(backup + ".delete-info.json"); } catch { }
        }
    }

	private static Dictionary<string, object> CreateTrashMetadata(DeletionTarget target, string backupPath)
	{
		SessionInfo session = target.Session;
		return new Dictionary<string, object>
		{
			{ "schema", 3 },
			{ "thread_id", session.ThreadId ?? string.Empty },
			{ "title", session.DisplayTitle },
			{ "original_path", target.SourcePath },
			{ "backup_path", backupPath },
			{ "project_path", target.ProjectPath },
			{ "size_bytes", new FileInfo(target.SourcePath).Length },
			{ "deleted_at", DateTimeOffset.Now.ToString("o") },
			{ "preview", session.Preview ?? string.Empty },
			{ "source", session.Source ?? string.Empty },
			{ "model_provider", session.ModelProvider ?? string.Empty },
			{ "cli_version", session.CliVersion ?? string.Empty },
			{ "created_at", session.CreatedAt ?? string.Empty },
			{ "updated_at", session.UpdatedAt ?? string.Empty },
			{ "archived", session.Archived },
			{ "compressed", RolloutStorage.IsCompressed(target.SourcePath) },
			{ "is_subagent", session.IsSubagent },
			{ "parent_thread_id", session.ParentThreadId ?? string.Empty },
			{ "official_delete", false }
		};
	}

	private static void EnsureRestoreIdentityAvailable(string home, string id)
	{
		if (string.IsNullOrWhiteSpace(id)) throw new InvalidDataException("恢复记录缺少会话 ID。");
		string database = WinSqliteMaintenance.FindActiveDatabase(home);
		if (string.IsNullOrWhiteSpace(database)) throw new InvalidDataException("缺少 Codex 索引，请先初始化目标目录。");
		if (WinSqliteReader.ReadThreads(database).Any(t => string.Equals(t.Id, id, StringComparison.OrdinalIgnoreCase)))
			throw new IOException("同 ID 会话已存在于索引中，拒绝覆盖：" + id);
		// Strict enumeration and parsing: an unreadable directory or rollout cannot
		// establish that an identity is absent. Do not use the best-effort UI scan.
		foreach (string file in RolloutStorage.EnumerateStrict(home))
		{
			var metadata = TargetedThreadIndexer.ReadIdentityMetadata(file);
			if (string.Equals(metadata.Id, id, StringComparison.OrdinalIgnoreCase))
				throw new IOException("同 ID 会话文件已存在，拒绝覆盖：" + file);
		}
	}

	private static string ValidateSessionTargetPath(string path)
	{
		if (string.IsNullOrWhiteSpace(path))
		{
			throw new InvalidOperationException("会话路径为空。");
		}
		string fullPath = Path.GetFullPath(TextHelpers.StripExtendedPrefix(path));
		string codexHome = Path.GetFullPath(CodexCatalog.ResolveCodexHome());
		string sessionsRoot = Path.Combine(codexHome, "sessions");
		string archivedRoot = Path.Combine(codexHome, "archived_sessions");
		if (!TextHelpers.IsWithin(fullPath, sessionsRoot) && !TextHelpers.IsWithin(fullPath, archivedRoot))
		{
			throw new InvalidOperationException("安全校验失败：会话文件不在 Codex 会话目录内，已拒绝删除或恢复。");
		}
		return fullPath;
	}

	private static string ValidateTrashPath(string path)
	{
		if (string.IsNullOrWhiteSpace(path))
		{
			throw new InvalidOperationException("回收站路径为空。");
		}
		string fullPath = Path.GetFullPath(TextHelpers.StripExtendedPrefix(path));
		if (!TextHelpers.IsWithin(fullPath, TrashRoot) || string.Equals(TextHelpers.CanonicalPath(fullPath), TextHelpers.CanonicalPath(TrashRoot), StringComparison.OrdinalIgnoreCase))
		{
			throw new InvalidOperationException("安全校验失败：目标不在软件回收站内。");
		}
		return fullPath;
	}

	private static string UniqueFilePath(string directory, string fileName)
	{
		string path = Path.GetFullPath(Path.Combine(directory, fileName));
		int suffix = 1;
		while (File.Exists(path) || File.Exists(path + ".delete-info.json"))
		{
			path = Path.Combine(directory, Path.GetFileNameWithoutExtension(fileName) + "-" + suffix + Path.GetExtension(fileName));
			suffix++;
		}
		return path;
	}

	private static string ReadProjectPathFromSession(string sessionPath)
	{
		if (!sessionPath.EndsWith(".jsonl", StringComparison.OrdinalIgnoreCase))
		{
			return string.Empty;
		}
		try
		{
			using (StreamReader reader = new StreamReader(sessionPath, Encoding.UTF8, detectEncodingFromByteOrderMarks: true))
			{
				string firstLine = reader.ReadLine();
				if (string.IsNullOrWhiteSpace(firstLine))
				{
					return string.Empty;
				}
				Dictionary<string, object> root = JsonSerialization.NewSerializer().DeserializeObject(firstLine) as Dictionary<string, object>;
				Dictionary<string, object> payload = root != null && root.ContainsKey("payload") ? root["payload"] as Dictionary<string, object> : null;
				return NormalizeOptionalPath(Value(payload, "cwd"));
			}
		}
		catch
		{
			return string.Empty;
		}
	}

	private static Dictionary<string, object> ReadMetadata(string path)
	{
		Dictionary<string, object> metadata = JsonSerialization.NewSerializer().DeserializeObject(File.ReadAllText(path, Encoding.UTF8)) as Dictionary<string, object>;
		if (metadata == null)
		{
			throw new InvalidDataException("删除信息文件格式无效。");
		}
		return metadata;
	}

	private static void WriteMetadata(string path, Dictionary<string, object> metadata)
	{
		File.WriteAllText(path, JsonSerialization.NewSerializer().Serialize(metadata), new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
	}

	private static string Value(Dictionary<string, object> source, string key)
	{
		if (source == null || !source.TryGetValue(key, out var value) || value == null)
		{
			return string.Empty;
		}
		return Convert.ToString(value, CultureInfo.InvariantCulture) ?? string.Empty;
	}

	private static bool BoolValue(Dictionary<string, object> source, string key)
	{
		if (source == null || !source.TryGetValue(key, out object value) || value == null)
		{
			return false;
		}
		if (value is bool boolean)
		{
			return boolean;
		}
		return bool.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), out bool parsed) && parsed;
	}

	private static void RemoveThreadVisibility(string codexHome, string threadId, out ThreadIndexRemovalResult indexRemoval, out DesktopCatalogRemovalResult catalogRemoval, out DesktopThreadRemovalResult desktopRemoval)
	{
		RemoveThreadVisibility(codexHome, new string[1] { threadId }, out indexRemoval, out catalogRemoval, out desktopRemoval);
	}

	private static void RemoveThreadVisibility(string codexHome, IEnumerable<string> threadIds, out ThreadIndexRemovalResult indexRemoval, out DesktopCatalogRemovalResult catalogRemoval, out DesktopThreadRemovalResult desktopRemoval)
	{
		indexRemoval = new ThreadIndexRemovalResult();
		catalogRemoval = new DesktopCatalogRemovalResult();
		desktopRemoval = new DesktopThreadRemovalResult();
		string[] ids = (threadIds ?? Enumerable.Empty<string>()).Where((string id) => !string.IsNullOrWhiteSpace(id)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
		if (ids.Length == 0)
		{
			return;
		}
		CodexDesktopProjectRegistry.EnsureImportCanWrite(codexHome);
		indexRemoval = WinSqliteMaintenance.RemoveThreads(codexHome, ids);
		catalogRemoval = WinSqliteMaintenance.RemoveDesktopCatalogThreads(codexHome, ids);
		var sharedIds = catalogRemoval.OtherHostThreadIds;
		desktopRemoval = CodexDesktopProjectRegistry.RemoveThreads(codexHome, ids.Where(id => !sharedIds.Contains(id)));
		if (sharedIds.Count == 0)
			CodexDesktopTaskCache.InvalidateThreads(codexHome, ids);
	}

	private sealed class DeletionTarget
	{
		public SessionInfo Session { get; set; }

		public string SourcePath { get; set; }

		public string ProjectPath { get; set; }
	}

	private sealed class StagedTrashCopy
	{
		public DeletionTarget Target { get; set; }

		public string BackupPath { get; set; }

		public string SidecarPath { get; set; }

		public Dictionary<string, object> Metadata { get; set; }
	}

	private static void RestoreThreadVisibility(string codexHome, ThreadIndexMetadata metadata, string path)
	{
		if (metadata == null || string.IsNullOrWhiteSpace(metadata.Id) || string.IsNullOrWhiteSpace(WinSqliteMaintenance.FindActiveDatabase(codexHome)))
		{
			return;
		}
		metadata.RolloutPath = TextHelpers.ToCodexIndexPath(Path.GetFullPath(path));
		metadata.Archived = TextHelpers.IsWithin(path, Path.Combine(codexHome, "archived_sessions"));
		TargetedThreadIndexer.IndexMetadata(codexHome, metadata);
	}

	private static ThreadIndexMetadata CreateIndexMetadata(SessionInfo session, string path)
	{
		try
		{
			if (path.EndsWith(".jsonl", StringComparison.OrdinalIgnoreCase))
			{
				return TargetedThreadIndexer.ReadMetadataForIndexing(path, session.DisplayTitle, session.Preview);
			}
		}
		catch
		{
		}
		DateTime created = ParseUtc(session.CreatedAt, File.GetCreationTimeUtc(path));
		DateTime updated = session.UpdatedDate != DateTime.MinValue ? session.UpdatedDate.ToUniversalTime() : ParseUtc(session.UpdatedAt, File.GetLastWriteTimeUtc(path));
		if (updated < created)
		{
			updated = created;
		}
		long createdMilliseconds = new DateTimeOffset(DateTime.SpecifyKind(created, DateTimeKind.Utc)).ToUnixTimeMilliseconds();
		long updatedMilliseconds = new DateTimeOffset(DateTime.SpecifyKind(updated, DateTimeKind.Utc)).ToUnixTimeMilliseconds();
		return new ThreadIndexMetadata
		{
			Id = session.ThreadId,
			RolloutPath = TextHelpers.ToCodexIndexPath(Path.GetFullPath(path)),
			CreatedAtSeconds = createdMilliseconds / 1000,
			UpdatedAtSeconds = updatedMilliseconds / 1000,
			CreatedAtMilliseconds = createdMilliseconds,
			UpdatedAtMilliseconds = updatedMilliseconds,
			Source = string.IsNullOrWhiteSpace(session.Source) ? "unknown" : session.Source,
			ThreadSource = session.IsSubagent ? "subagent" : null,
			ParentThreadId = session.ParentThreadId,
			ModelProvider = string.IsNullOrWhiteSpace(session.ModelProvider) ? "openai" : session.ModelProvider,
			Cwd = TextHelpers.ToCodexIndexPath(session.Cwd ?? string.Empty),
			CliVersion = session.CliVersion ?? string.Empty,
			Title = session.DisplayTitle,
			Preview = string.IsNullOrWhiteSpace(session.Preview) ? session.DisplayTitle : session.Preview,
			FirstUserMessage = string.IsNullOrWhiteSpace(session.Preview) ? session.DisplayTitle : session.Preview,
			HasUserEvent = !string.IsNullOrWhiteSpace(session.Preview) || !string.IsNullOrWhiteSpace(session.Title),
			Archived = session.Archived,
			GitSha = null,
			GitBranch = null,
			GitOriginUrl = null
		};
	}

	private static SessionInfo SessionFromTrash(TrashSessionInfo item, string originalPath)
	{
		return new SessionInfo
		{
			ThreadId = item.ThreadId,
			SessionPath = originalPath,
			Cwd = item.ProjectPath,
			Title = item.Title,
			Preview = item.Preview,
			Source = item.Source,
			ModelProvider = item.ModelProvider,
			CliVersion = item.CliVersion,
			CreatedAt = item.CreatedAt,
			UpdatedAt = item.UpdatedAt,
			Archived = item.Archived,
			Compressed = item.Compressed,
			IsSubagent = item.IsSubagent,
			ParentThreadId = item.ParentThreadId
		};
	}

	private static DateTime ParseUtc(string value, DateTime fallback)
	{
		if (DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AllowWhiteSpaces | DateTimeStyles.AssumeUniversal, out DateTimeOffset parsed))
		{
			return parsed.UtcDateTime;
		}
		DateTime result = fallback;
		if (result.Kind == DateTimeKind.Local)
		{
			result = result.ToUniversalTime();
		}
		else if (result.Kind == DateTimeKind.Unspecified)
		{
			result = DateTime.SpecifyKind(result, DateTimeKind.Utc);
		}
		return result.Year < 2000 ? DateTime.UtcNow : result;
	}

	private static string NormalizeOptionalPath(string path)
	{
		if (string.IsNullOrWhiteSpace(path))
		{
			return string.Empty;
		}
		try
		{
			return Path.GetFullPath(TextHelpers.StripExtendedPrefix(path));
		}
		catch
		{
			return path.Trim();
		}
	}

	private static Environment.SpecialFolder[] ProtectedSpecialFolders()
	{
		return new Environment.SpecialFolder[12]
		{
			Environment.SpecialFolder.UserProfile,
			Environment.SpecialFolder.Desktop,
			Environment.SpecialFolder.MyDocuments,
			Environment.SpecialFolder.ApplicationData,
			Environment.SpecialFolder.LocalApplicationData,
			Environment.SpecialFolder.CommonApplicationData,
			Environment.SpecialFolder.Windows,
			Environment.SpecialFolder.System,
			Environment.SpecialFolder.ProgramFiles,
			Environment.SpecialFolder.ProgramFilesX86,
			Environment.SpecialFolder.CommonProgramFiles,
			Environment.SpecialFolder.CommonProgramFilesX86
		};
	}

	private static void TryDeleteEmptyDirectory(string directory)
	{
		try
		{
			if (!string.IsNullOrWhiteSpace(directory) && TextHelpers.IsWithin(directory, TrashRoot) && !Directory.EnumerateFileSystemEntries(directory).Any())
			{
				Directory.Delete(directory);
			}
		}
		catch
		{
		}
	}
}
