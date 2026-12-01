using System;
using System.Collections.Generic;

namespace CodexConversationManager;

internal sealed class DesktopCatalogRemovalResult
{
	public string DatabasePath { get; set; }

	public string BackupPath { get; set; }

	public int RequestedCount { get; set; }

	public int RemovedCatalogEntryCount { get; set; }

	public int RemovedTimelineEntryCount { get; set; }

	// Legacy JSON preferences are keyed only by thread ID. Preserve them when
	// the same ID also belongs to another host.
	public HashSet<string> OtherHostThreadIds { get; } = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
}
