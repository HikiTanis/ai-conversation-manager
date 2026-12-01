using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace CodexConversationManager;

// A history_base.thread_id identifies the physical rollout, which can differ from
// the stable thread ID. Its byte limit is local to the *decoded* parent file,
// while its ordinal limit is global to the selected lineage.
internal sealed class CodexRolloutHistory
{
    const string GuidPart = @"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}";
    static readonly Regex FileName = new Regex(@"^rollout-(?<time>\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)-(?<thread>" + GuidPart + @")(?:_(?<rollout>" + GuidPart + @"))?\.jsonl$", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    readonly List<Segment> segments = new List<Segment>();
    readonly JavaScriptSerializer json = JsonSerialization.NewSerializer();
    public bool IsContinuation => segments[segments.Count - 1].BaseId.HasValue;
    public string Fingerprint => string.Join("\n", segments.Select(s => s.Snapshot));

    // Old heads survive a revert and can be newer on disk after recompression.
    // Without an authoritative index, only a head that contains every other
    // candidate in its lineage can identify a unique surviving branch.
    internal static SessionInfo SelectHead(string home, IEnumerable<SessionInfo> group, string indexedPath)
    {
        var candidates = group.OrderByDescending(s => s.MetadataVerified).ThenByDescending(s => s.UpdatedDate).ToList();
        var indexed = candidates.FirstOrDefault(s => TextHelpers.CanonicalPath(s.SessionPath) == indexedPath);
        if (indexed != null) return indexed;
        candidates = candidates.GroupBy(s => RolloutStorage.PlainPath(s.SessionPath), StringComparer.OrdinalIgnoreCase)
            .Select(g => g.First()).ToList();
        if (candidates.Count == 1) return candidates[0];

        var display = candidates[0];
        try
        {
            var paths = new HashSet<string>(candidates.Select(s => TextHelpers.CanonicalPath(s.SessionPath)));
            foreach (var head in candidates)
            {
                var plan = Resolve(home, head.SessionPath, head.ThreadId);
                var lineage = new HashSet<string>(plan.segments.Select(s => TextHelpers.CanonicalPath(s.Path)));
                if (paths.IsSubsetOf(lineage)) return head;
            }
            display.HistorySelectionError = "索引未指定当前分支，无法确定完整会话 / Cannot identify the active branch: " + display.ThreadId;
        }
        catch (Exception e) when (e is IOException || e is InvalidDataException || e is UnauthorizedAccessException)
        {
            display.HistorySelectionError = e.Message;
        }
        return display;
    }

    sealed class Segment
    {
        public string Path, Snapshot;
        public Guid? BaseId;
        public long Start, BaseBytes;
        public long? End, EndBytes;
        public Dictionary<string, object> Header;
    }

    internal sealed class Record
    {
        public string Path;
        public ConversationReader.Utf8LineRecord Line;
        public int OrdinalOffset, OrdinalLength;
    }

    public static bool TryGetFileIds(string path, out Guid threadId, out Guid rolloutId)
    {
        threadId = rolloutId = Guid.Empty;
        var m = FileName.Match(Path.GetFileName(RolloutStorage.PlainPath(path)));
        if (!m.Success || !DateTime.TryParseExact(m.Groups["time"].Value, "yyyy-MM-dd'T'HH-mm-ss",
            CultureInfo.InvariantCulture, DateTimeStyles.None, out _)) return false;
        threadId = Guid.Parse(m.Groups["thread"].Value);
        rolloutId = m.Groups["rollout"].Success ? Guid.Parse(m.Groups["rollout"].Value) : threadId;
        return true;
    }

    public static CodexRolloutHistory Resolve(string home, string path, string expectedId)
    {
        var plan = new CodexRolloutHistory();
        var leaf = plan.ReadHeader(path, expectedId);
        plan.segments.Add(leaf);
        if (!leaf.BaseId.HasValue) return plan;

        var byRollout = RolloutStorage.EnumerateStrict(home)
            .Select(p => (path: p, id: TryGetFileIds(p, out _, out Guid id) ? id : Guid.Empty))
            .Where(f => f.id != Guid.Empty).ToLookup(f => f.id, f => f.path);
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { Path.GetFullPath(path) };
        var child = leaf;
        while (child.BaseId.HasValue)
        {
            var matches = byRollout[child.BaseId.Value].ToList();
            if (matches.Count != 1)
                throw Invalid(matches.Count == 0 ? "History base is missing" : "History base is ambiguous", child.Path);
            string parentPath = matches[0];
            if (!visited.Add(Path.GetFullPath(parentPath))) throw Invalid("History base contains a cycle", child.Path);
            TryGetFileIds(parentPath, out Guid parentThread, out _);
            var parent = plan.ReadHeader(parentPath, parentThread.ToString());
            if (parent.Header == null || child.Start < parent.Start)
                throw Invalid("History base has an invalid paginated header or boundary", parentPath);
            parent.End = child.Start;
            parent.EndBytes = child.BaseBytes;
            plan.segments.Add(parent);
            child = parent;
        }
        plan.segments.Reverse();
        return plan;
    }

    Segment ReadHeader(string path, string expectedId)
    {
        var segment = new Segment { Path = path, Snapshot = Stamp(path) };
        using Stream input = RolloutStorage.OpenRead(path);
        var line = ConversationReader.ReadUtf8Lines(input).FirstOrDefault();
        if (line == null) return segment;
        Dictionary<string, object> root;
        try { root = json.DeserializeObject(line.Text) as Dictionary<string, object>; }
        catch (Exception e) when (e is ArgumentException || e is InvalidOperationException) { return segment; }
        if (!(Value(root, "payload") is Dictionary<string, object> payload) ||
            !Equals(Value(root, "type"), "session_meta")) return segment;

        var reference = Value(payload, "history_base");
        if (!Equals(Value(payload, "history_mode"), "paginated") && reference == null) return segment;
        if (!Guid.TryParse(Value(payload, "id") as string, out Guid actual) ||
            (!string.IsNullOrWhiteSpace(expectedId) && (!Guid.TryParse(expectedId, out Guid expected) || actual != expected)))
            throw Invalid("History metadata does not match the selected thread", path);
        segment.Header = root;
        segment.Start = Integer(root, "ordinal", path);
        if (reference != null)
        {
            if (!(reference is Dictionary<string, object> position) ||
                !Guid.TryParse(Value(position, "thread_id") as string, out Guid id) ||
                Integer(position, "end_ordinal_exclusive", path) != segment.Start)
                throw Invalid("Invalid history base", path);
            segment.BaseId = id;
            segment.BaseBytes = Integer(position, "end_byte_offset", path);
        }
        else if (segment.Start != 0) throw Invalid("Nonzero starting ordinal without history base", path);
        return segment;
    }

    static object Value(Dictionary<string, object> d, string key) => d != null && d.TryGetValue(key, out object v) ? v : null;
    static InvalidDataException Invalid(string reason, string path) =>
        new InvalidDataException("无法完整读取分页会话 / " + reason + ": " + Path.GetFileName(path));

    static long Integer(Dictionary<string, object> d, string key, string path)
    {
        var value = Value(d, key);
        if (value is int i && i >= 0) return i;
        if (value is long l && l >= 0) return l;
        throw Invalid("Invalid " + key, path);
    }

    static string Stamp(string path)
    {
        var file = new FileInfo(path);
        return string.Join("|", file.FullName.ToUpperInvariant(), file.Length, file.CreationTimeUtc.Ticks, file.LastWriteTimeUtc.Ticks);
    }

    // Locate only the outer ordinal token. Rewriting a whole response item with a
    // serializer would change opaque tool data and the representation of numbers.
    static (int offset, int length) OrdinalToken(string text, long expected, string path)
    {
        int depth = 0, valueOffset = -1, valueLength = 0;
        for (int i = 0; i < text.Length; i++)
        {
            char c = text[i];
            if (c == '{' || c == '[') { depth++; continue; }
            if (c == '}' || c == ']') { depth--; continue; }
            if (c != '"') continue;
            int keyStart = ++i;
            while (i < text.Length && text[i] != '"') { if (text[i] == '\\') i++; i++; }
            if (depth != 1 || i - keyStart != 7 || string.CompareOrdinal(text, keyStart, "ordinal", 0, 7) != 0) continue;
            int pos = i + 1;
            while (pos < text.Length && char.IsWhiteSpace(text[pos])) pos++;
            if (pos >= text.Length || text[pos++] != ':') continue;
            while (pos < text.Length && char.IsWhiteSpace(text[pos])) pos++;
            int start = pos;
            while (pos < text.Length && text[pos] >= '0' && text[pos] <= '9') pos++;
            if (valueOffset != -1 || !long.TryParse(text.Substring(start, pos - start), NumberStyles.None, CultureInfo.InvariantCulture, out long n) ||
                n != expected || (pos < text.Length && !char.IsWhiteSpace(text[pos]) && text[pos] != ',' && text[pos] != '}'))
                throw Invalid("Noncontiguous or invalid record ordinal", path);
            valueOffset = start;
            valueLength = pos - start;
        }
        if (valueOffset < 0 || depth != 0) throw Invalid("Missing ordinal or incomplete record", path);
        return (valueOffset, valueLength);
    }

    internal IEnumerable<Record> ReadLines()
    {
        long prefixBytes = 0;
        foreach (var segment in segments)
        {
            if (Stamp(segment.Path) != segment.Snapshot) throw Invalid("Source changed before reading", segment.Path);
            using Stream input = RolloutStorage.OpenRead(segment.Path);
            long next = segment.Start, offset = 0;
            if (segment.End != next || segment.EndBytes != 0)
            {
                foreach (var line in ConversationReader.ReadUtf8Lines(input, strictUtf8: IsContinuation))
                {
                    if (IsContinuation && line.EndOffset > RolloutStorage.MaximumDecodedBytes - prefixBytes)
                        throw Invalid("Combined history exceeds the decoded size limit", segment.Path);
                    if (segment.EndBytes.HasValue && line.EndOffset > segment.EndBytes.Value)
                        throw Invalid("History byte boundary splits a record", segment.Path);
                    var record = new Record { Path = segment.Path, Line = line };
                    if (IsContinuation)
                        (record.OrdinalOffset, record.OrdinalLength) = OrdinalToken(line.Text, next, segment.Path);
                    next++;
                    offset = line.EndOffset;
                    yield return record;
                    if (segment.EndBytes == offset || segment.End == next) break;
                }
            }
            if (segment.End.HasValue && (next != segment.End || offset != segment.EndBytes))
                throw Invalid("History ordinal and byte boundaries disagree", segment.Path);
            prefixBytes += offset;
        }
        foreach (var segment in segments)
            if (Stamp(segment.Path) != segment.Snapshot) throw Invalid("Source changed while reading", segment.Path);
    }

    public void WriteStandalone(string newPath)
    {
        if (!IsContinuation) throw new InvalidOperationException("Standalone reconstruction requires a history base.");
        // The independent file gets one metadata header belonging to the selected
        // thread. Physical segment headers no longer consume ordinals after flattening.
        var leaf = segments[segments.Count - 1];
        var header = new Dictionary<string, object>(leaf.Header);
        var payload = new Dictionary<string, object>((Dictionary<string, object>)header["payload"]);
        payload.Remove("history_base");
        payload.Remove("rollout_id");
        if (Value(payload, "subagent_history_start_ordinal") != null)
        {
            long start = Integer(payload, "subagent_history_start_ordinal", leaf.Path);
            payload["subagent_history_start_ordinal"] = start - segments.Skip(1).Count(s => s.Start < start);
        }
        header["payload"] = payload;
        header["ordinal"] = 0;
        using var file = new FileStream(newPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        using var writer = new StreamWriter(file, new UTF8Encoding(false), 65536) { NewLine = "\n" };
        writer.WriteLine(json.Serialize(header));
        long ordinal = 1;
        foreach (var record in ReadLines())
        {
            if (record.Line.Offset == 0) continue;
            string text = record.Line.Text;
            writer.Write(text.Substring(0, record.OrdinalOffset));
            writer.Write(ordinal++.ToString(CultureInfo.InvariantCulture));
            writer.WriteLine(text.Substring(record.OrdinalOffset + record.OrdinalLength));
        }
    }
}
