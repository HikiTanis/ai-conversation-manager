using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;

namespace CodexConversationManager;

internal static class NodeAdapter
{
    private static string node;
    private static Process Start(string scriptName)
    {
        node ??= FindNode();
        ProcessStartInfo info = new ProcessStartInfo(node, "\"" + Path.Combine(AppDomain.CurrentDomain.BaseDirectory, scriptName) + "\"")
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory
        };
        return Process.Start(info);
    }
    private static void Send(Process p, object request)
    {
        string body = JsonSerialization.NewSerializer().Serialize(request);
        StringBuilder ascii = new StringBuilder();
        foreach (char c in body) { if (c > 127) ascii.Append("\\u" + ((int)c).ToString("x4")); else ascii.Append(c); }
        p.StandardInput.Write(ascii.ToString()); p.StandardInput.Close();
    }
    internal static T Call<T>(object request, string scriptName, string providerName)
    {
        using Process p = Start(scriptName);
        Task<string> stdout = p.StandardOutput.ReadToEndAsync(), stderr = p.StandardError.ReadToEndAsync();
        Send(p,request);
        p.WaitForExit();
        var serializer = JsonSerialization.NewSerializer();
        Dictionary<string, object> response;
        try { response = serializer.Deserialize<Dictionary<string, object>>(stdout.Result); }
        catch { throw new InvalidOperationException(providerName + " backend returned an invalid response: " + stderr.Result); }
        if (response == null || !response.ContainsKey("ok")) throw new InvalidOperationException(providerName + " backend returned an invalid response: " + stderr.Result);
        if (!(bool)response["ok"]) throw new InvalidOperationException(Convert.ToString(response["error"]));
        return serializer.Deserialize<T>(serializer.Serialize(response["result"]));
    }
    private sealed class Record<T> where T : class
    {
        public bool ok { get; set; }
        public T result { get; set; }
        public string error { get; set; }
    }
    internal static void Stream<T>(object request, string scriptName, Action<T> accept) where T : class
    {
        using Process p = Start(scriptName);
        Task<string> stderr = p.StandardError.ReadToEndAsync();
        try
        {
            Send(p,request);
            var serializer = JsonSerialization.NewSerializer();
            bool complete = false;
            string line;
            while ((line = p.StandardOutput.ReadLine()) != null)
            {
                var row = serializer.Deserialize<Record<T>>(line);
                if (complete || row == null || !row.ok) throw new IOException(row?.error ?? "Invalid preview stream.");
                if (row.result == null) complete = true;
                else accept(row.result);
            }
            p.WaitForExit();
            if (!complete || p.ExitCode != 0) throw new IOException("Incomplete preview: " + stderr.Result);
        }
        finally { if (!p.HasExited) p.Kill(); }
    }
    private static string FindNode()
    {
        var paths = new List<string> { Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "runtime/node.exe"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.exe") };
        paths.AddRange((Environment.GetEnvironmentVariable("PATH") ?? "").Split(';').Where(s => !string.IsNullOrWhiteSpace(s)).Select(s => Path.Combine(s.Trim('"'), "node.exe")));
        foreach (string p in paths.Where(File.Exists).Distinct()) {
            try {
                using Process process = Process.Start(new ProcessStartInfo(p, "-e \"process.exit(typeof require('node:zlib').zstdDecompressSync==='function'?0:1)\"") { UseShellExecute = false, CreateNoWindow = true });
                if (process.WaitForExit(5000) && process.ExitCode == 0) return p;
            } catch { }
        }
        throw new InvalidOperationException("未找到兼容的 Node.js。请使用完整安装包或安装 Node.js 22.15+ / 24+。");
    }
}
