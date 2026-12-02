using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace CodexConversationManager;

internal static class AntigravityPaths
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetLongPathName(string shortPath, StringBuilder longPath, int capacity);

    // Normalize even a not-yet-created backup/restore destination. Only its
    // existing prefix has a filesystem identity and can contain a short name.
    public static string Resolve(string path)
    {
        string input = TextHelpers.StripExtendedPrefix(path).Replace('/', '\\');
        string root = Path.GetPathRoot(input);
        if (string.IsNullOrEmpty(root) || root.Length < 3 || input.StartsWith(@"\\.\", StringComparison.Ordinal))
            throw new InvalidDataException("An absolute filesystem path is required.");
        string full = Path.GetFullPath(input);
        string volume = Path.GetPathRoot(full);
        if (full.Length > volume.Length) full = full.TrimEnd('\\');
        string existing = null;
        for (string current = full; current != null; current = Path.GetDirectoryName(current))
        {
            FileAttributes attributes;
            try { attributes = File.GetAttributes(current); }
            catch (FileNotFoundException) { continue; }
            catch (DirectoryNotFoundException) { continue; }
            if ((attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("The path traverses a link: " + current);
            if (existing == null) existing = current;
        }
        if (existing == null) throw new DirectoryNotFoundException(full);
        var longName = new StringBuilder(512);
        uint length = GetLongPathName(existing, longName, longName.Capacity);
        if (length >= longName.Capacity)
        {
            longName.Capacity = checked((int)length + 1);
            length = GetLongPathName(existing, longName, longName.Capacity);
        }
        if (length == 0 || length >= longName.Capacity)
            throw new IOException("Could not resolve the Windows path: " + existing, new Win32Exception(Marshal.GetLastWin32Error()));
        string suffix = full.Substring(existing.Length).TrimStart('\\');
        return suffix.Length == 0 ? longName.ToString() : Path.Combine(longName.ToString(), suffix);
    }

    public static bool Overlap(string a, string b)
    {
        a = Resolve(a);
        b = Resolve(b);
        return TextHelpers.IsWithin(a,b) || TextHelpers.IsWithin(b,a);
    }
}
