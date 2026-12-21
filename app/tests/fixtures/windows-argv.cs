// dsh-superagent test fixture: a real, standalone Windows PE used by the Group 3 tests.
//
// It exists so the tests observe Windows itself rather than a stand-in: it reports the argv array it actually received,
// prints scripted answers from a fixed JSON table, holds a file open the way a running image does, and can stay alive
// until it is terminated. It never executes anything named by its arguments: every mode below is a fixed branch, so an
// argument can never become a command entry point.
//
// Modes, in order of precedence:
//   event consume ...            Feishu event consumer; the behaviour comes from this executable's own file name
//                                (`lark-bot-<mode>.exe`, see below), so no environment variable races between tests
//   --report                     prints {"argv0":...,"argv":[...],"env":{...}} and exits 0
//   --exit <n>                   exits with n
//   --stderr <text>              writes text to stderr
//   --stdout <text>              writes text to stdout
//   --fail <n> <text>            writes text to stderr and exits with n
//   --mark <path>                creates the file, so a caller can tell whether this program was started at all
//   --credential <path>          writes the argv report to path, then answers git's credential protocol with a fixed
//                                synthetic identity, so a test observes the helper git actually ran without a real store
//   --abort                      terminates itself through TerminateProcess, a real process end rather than a signal
//   --hold <path> <ms>           opens path with read sharing only, so a rename over it fails, then stays alive
//   --sleep <ms>                 stays alive for that long
//   <key> found in a table       prints that table's stdout/stderr and exits with its code; the key is the whole argv
//                                joined with U+0001, so a test answers exactly the command it expects. The table is
//                                DSH_TEST_RESPONSES (JSON text) or DSH_TEST_RESPONSES_FILE (a JSON file), and each value
//                                is [stdout, stderr, exitCode].
//
// Feishu consumer modes, from the file name (`lark-bot-never.exe` etc.; no suffix means `ready`):
//   never   stays alive without ever becoming ready
//   warn    ready, then writes "WARN the connection was reset"
//   ready   ready, then stays alive
//   flaky   ready, exits 1 on the first run, stays alive afterwards
//   events  ready, prints the events file's lines, creates printed, stays alive
//   deliver ready, then prints the events file's lines one at a time: line N appears only once the test creates the gate
//           file `go-N` beside the program, after which the fixture records `sent-N` and removes the gate. The test
//           decides when each line is delivered, so "the Source was off before this line was emitted" is a fact the
//           fixture enforces instead of a race against a fixed delay; and because the consumer handles lines in order,
//           a later line's effect proves the earlier line was already handled.
// Every consumer run increments `runs` and writes `pid` in its own directory.
//
// Written in C# 5 syntax because the in-box .NET Framework compiler supports no later version.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Fixture
{
    static StreamWriter Out;
    static StreamWriter Err;

    [DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr process, uint code);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr attributes, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    static int Main(string[] args)
    {
        // UTF-8 without a BOM, so a Unicode argument or a Windows path survives the round trip byte for byte.
        UTF8Encoding utf8 = new UTF8Encoding(false);
        Out = new StreamWriter(Console.OpenStandardOutput(), utf8);
        Err = new StreamWriter(Console.OpenStandardError(), utf8);
        Out.AutoFlush = true;
        Err.AutoFlush = true;

        try
        {
            if (args.Length >= 2 && args[0] == "event" && args[1] == "consume") return Consume();
            string scripted;
            if (Scripted(args, out scripted)) return scripted == null ? 0 : int.Parse(scripted, CultureInfo.InvariantCulture);
            if (args.Length >= 3 && args[0] == "--credential") { Credential(args[1], args); return 0; }
            if (args.Length == 1 && args[0] == "--report") { Report(args); return 0; }
            if (args.Length >= 2 && args[0] == "--exit") return int.Parse(args[1], CultureInfo.InvariantCulture);
            if (args.Length >= 2 && args[0] == "--stderr") Err.WriteLine(args[1]);
            if (args.Length >= 2 && args[0] == "--stdout") Out.WriteLine(args[1]);
            if (args.Length >= 3 && args[0] == "--fail") { Err.WriteLine(args[2]); return int.Parse(args[1], CultureInfo.InvariantCulture); }
            if (args.Length >= 2 && args[0] == "--mark") { Write(args[1], "started"); return 0; }
            if (args.Length >= 1 && args[0] == "--abort") { TerminateProcess(GetCurrentProcess(), 3); return 3; }
            if (args.Length >= 3 && args[0] == "--hold") return Hold(args[1], int.Parse(args[2], CultureInfo.InvariantCulture));
            if (args.Length >= 3 && args[0] == "--hold-write") return HoldForWrite(args[1], int.Parse(args[2], CultureInfo.InvariantCulture));
            if (args.Length >= 2 && args[0] == "--sleep") { Thread.Sleep(int.Parse(args[1], CultureInfo.InvariantCulture)); return 0; }
            // No mode matched: report what arrived, which is the argv-echo contract the tests assert against.
            Report(args);
            return 0;
        }
        catch (Exception error)
        {
            Err.WriteLine("fixture failure: " + error.GetType().Name + ": " + error.Message);
            return 5;
        }
        finally
        {
            Out.Flush();
            Err.Flush();
        }
    }

    // A fixed answer table keyed by the whole argv joined with U+0001.
    static bool Scripted(string[] args, out string exit)
    {
        exit = null;
        string table = Environment.GetEnvironmentVariable("DSH_TEST_RESPONSES");
        string file = Environment.GetEnvironmentVariable("DSH_TEST_RESPONSES_FILE");
        if (String.IsNullOrEmpty(table) && !String.IsNullOrEmpty(file) && File.Exists(file)) table = File.ReadAllText(file, new UTF8Encoding(false));
        if (String.IsNullOrEmpty(table)) return false;
        List<string> keys = new List<string>();
        Dictionary<string, string[]> values = new Dictionary<string, string[]>(StringComparer.Ordinal);
        if (!Json.ParseStringMap(table, keys, values)) return false;
        StringBuilder key = new StringBuilder();
        for (int index = 0; index < args.Length; index++)
        {
            if (index > 0) key.Append('\u0001');
            key.Append(args[index]);
        }
        string[] entry;
        if (!values.TryGetValue(key.ToString(), out entry))
        {
            // A second key names the program first, so two stand-ins that receive the same arguments can answer
            // differently. The plain key stays first, so a shim's forwarded argv is still looked up as it was sent.
            string program = Environment.GetCommandLineArgs()[0];
            if (!values.TryGetValue(program + "\u0001" + key.ToString(), out entry)) return false;
        }
        if (entry[0].Length > 0) Out.Write(entry[0]);
        if (entry[1].Length > 0) Err.Write(entry[1]);
        exit = entry[2];
        return true;
    }

    // A synthetic git credential helper: it records the argv git actually handed it, then answers git's own protocol.
    // Nothing here reads a real credential store: the identity below is fixed text, and `store`/`erase` only acknowledge.
    static void Credential(string reportPath, string[] args)
    {
        StringBuilder json = new StringBuilder();
        json.Append("{\"argv0\":").Append(Quote(Environment.GetCommandLineArgs()[0])).Append(",\"argv\":[");
        for (int index = 0; index < args.Length; index++)
        {
            if (index > 0) json.Append(',');
            json.Append(Quote(args[index]));
        }
        json.Append("]}");
        Write(reportPath, json.ToString());
        string operation = args.Length > 0 ? args[args.Length - 1] : "";
        if (operation == "get")
        {
            Out.WriteLine("username=agent-bot");
            Out.WriteLine("password=synthetic-credential");
        }
    }

    static void Report(string[] args)
    {
        // argv[0] is the program as the OS was given it, which for a shim is the manifest's absolute target. .NET's
        // Main argument list holds only the arguments after it, so both halves are read from one source.
        string[] commandLine = Environment.GetCommandLineArgs();
        StringBuilder json = new StringBuilder();
        json.Append("{\"argv0\":").Append(Quote(commandLine.Length > 0 ? commandLine[0] : "")).Append(",\"argv\":[");
        for (int index = 0; index < args.Length; index++)
        {
            if (index > 0) json.Append(',');
            json.Append(Quote(args[index]));
        }
        json.Append("],\"env\":{");
        string wanted = Environment.GetEnvironmentVariable("DSH_TEST_ENV_KEYS");
        bool first = true;
        if (!String.IsNullOrEmpty(wanted))
        {
            foreach (string name in wanted.Split(','))
            {
                if (name.Length == 0) continue;
                if (!first) json.Append(',');
                first = false;
                string value = Environment.GetEnvironmentVariable(name);
                json.Append(Quote(name)).Append(':').Append(value == null ? "null" : Quote(value));
            }
        }
        json.Append("}}");
        Out.WriteLine(json.ToString());
    }

    static int Consume()
    {
        string directory = Path.GetDirectoryName(Path.GetFullPath(Environment.GetCommandLineArgs()[0]));
        string mode = Mode(Path.GetFileNameWithoutExtension(Environment.GetCommandLineArgs()[0]));
        int runs = Count(directory);
        Write(Path.Combine(directory, "pid"), Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture));
        if (mode == "never") return Stay();
        Err.WriteLine("[event] ready");
        if (mode == "warn") { Err.WriteLine("WARN the connection was reset"); return Stay(); }
        if (mode == "flaky") return runs > 1 ? Stay() : 1;
        if (mode == "events") { PrintEvents(directory); return Stay(); }
        if (mode == "deliver") { if (!DeliverGated(directory)) return 4; return Stay(); }
        return Stay();
    }

    // Prints the events file one line per gate the test creates, so the test owns the moment of every delivery. `go-N`
    // releases line N (1-based); the fixture then records `sent-N` and removes that gate before printing, so a test that
    // sees `sent-N` knows the line left this process. A bounded wait keeps a broken test from hanging silently.
    static bool DeliverGated(string directory)
    {
        string file = Path.Combine(directory, "events");
        if (!File.Exists(file)) return true;
        string[] lines;
        using (StreamReader reader = new StreamReader(file, new UTF8Encoding(false)))
        {
            List<string> read = new List<string>();
            string line;
            while ((line = reader.ReadLine()) != null) read.Add(line);
            lines = read.ToArray();
        }
        for (int index = 0; index < lines.Length; index++)
        {
            string gate = Path.Combine(directory, "go-" + (index + 1).ToString(CultureInfo.InvariantCulture));
            bool opened = false;
            for (int waited = 0; waited < 20000; waited += 25)
            {
                if (File.Exists(gate)) { opened = true; break; }
                Thread.Sleep(25);
            }
            if (!opened) { Err.WriteLine("no " + Path.GetFileName(gate) + " appeared within 20 seconds"); return false; }
            File.Delete(gate);
            Write(Path.Combine(directory, "sent-" + (index + 1).ToString(CultureInfo.InvariantCulture)), "");
            Out.WriteLine(lines[index]);
        }
        Write(Path.Combine(directory, "printed"), "");
        return true;
    }

    // `lark-bot-<mode>` names the mode; any other name means a consumer that becomes ready and stays up.
    static string Mode(string name)
    {
        const string prefix = "lark-bot-";
        if (name.Length > prefix.Length && name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return name.Substring(prefix.Length).ToLowerInvariant();
        return "ready";
    }

    static void PrintEvents(string directory)
    {
        string file = Path.Combine(directory, "events");
        if (File.Exists(file))
        {
            using (StreamReader reader = new StreamReader(file, new UTF8Encoding(false)))
            {
                string line;
                while ((line = reader.ReadLine()) != null) Out.WriteLine(line);
            }
        }
        Write(Path.Combine(directory, "printed"), "");
    }

    // Records one run of the process in the directory the executable lives in, and answers how many runs it has seen.
    static int Count(string directory)
    {
        Directory.CreateDirectory(directory);
        string file = Path.Combine(directory, "runs");
        int runs = 0;
        if (File.Exists(file)) int.TryParse(File.ReadAllText(file).Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out runs);
        runs++;
        Write(file, runs.ToString(CultureInfo.InvariantCulture));
        return runs;
    }

    static void Write(string file, string text)
    {
        string temporary = file + "." + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture) + ".tmp";
        File.WriteAllText(temporary, text, new UTF8Encoding(false));
        File.Delete(file);
        File.Move(temporary, file);
    }

    // Holds a path open with read sharing only, which is what a loaded image does: a rename over the name fails while
    // this process lives, so a test can observe that an update does not replace a running binary.
    static int Hold(string path, int milliseconds)
    {
        const uint GENERIC_READ = 0x80000000;
        const uint FILE_SHARE_READ = 0x1;
        const uint OPEN_EXISTING = 3;
        IntPtr handle = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
        if (handle == new IntPtr(-1)) { Err.WriteLine("hold failed: " + Marshal.GetLastWin32Error()); return 4; }
        try { Out.WriteLine("holding"); Thread.Sleep(milliseconds); }
        finally { CloseHandle(handle); }
        return 0;
    }

    // Holds a path open sharing read and write but not delete, which is what makes a name openable yet unreplaceable:
    // a writer's write-access preflight succeeds and its rename over the name fails. That is the only way a test can land
    // a failure after the preflight without depending on a race, so the ordering between the two can be observed.
    static int HoldForWrite(string path, int milliseconds)
    {
        const uint GENERIC_READ = 0x80000000;
        const uint GENERIC_WRITE = 0x40000000;
        const uint FILE_SHARE_READ = 0x1;
        const uint FILE_SHARE_WRITE = 0x2;
        const uint OPEN_EXISTING = 3;
        IntPtr handle = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero,
            OPEN_EXISTING, 0, IntPtr.Zero);
        if (handle == new IntPtr(-1)) { Err.WriteLine("hold-write failed: " + Marshal.GetLastWin32Error()); return 4; }
        try { Out.WriteLine("holding-write"); Thread.Sleep(milliseconds); }
        finally { CloseHandle(handle); }
        return 0;
    }

    // Stays alive until the test's termination ends the process, which is how the consumer's cancellation is observed.
    static int Stay()
    {
        Thread.Sleep(Timeout.Infinite);
        return 0;
    }

    static string Quote(string value)
    {
        StringBuilder text = new StringBuilder("\"");
        foreach (char character in value)
        {
            switch (character)
            {
                case '"': text.Append("\\\""); break;
                case '\\': text.Append("\\\\"); break;
                case '\n': text.Append("\\n"); break;
                case '\r': text.Append("\\r"); break;
                case '\t': text.Append("\\t"); break;
                default:
                    if (character < 0x20) text.Append("\\u").Append(((int)character).ToString("x4", CultureInfo.InvariantCulture));
                    else text.Append(character);
                    break;
            }
        }
        return text.Append('"').ToString();
    }
}

// The smallest JSON reader the fixture needs: an object whose values are arrays of three strings (stdout, stderr, exit).
static class Json
{
    public static bool ParseStringMap(string text, List<string> keys, Dictionary<string, string[]> values)
    {
        int at = 0;
        Skip(text, ref at);
        if (at >= text.Length || text[at] != '{') return false;
        at++;
        Skip(text, ref at);
        if (at < text.Length && text[at] == '}') return true;
        while (at < text.Length)
        {
            string key;
            if (!ReadString(text, ref at, out key)) return false;
            Skip(text, ref at);
            if (at >= text.Length || text[at] != ':') return false;
            at++;
            Skip(text, ref at);
            if (at >= text.Length || text[at] != '[') return false;
            at++;
            string[] entry = new string[3];
            for (int index = 0; index < 3; index++)
            {
                if (index > 0)
                {
                    Skip(text, ref at);
                    if (at >= text.Length || text[at] != ',') return false;
                    at++;
                }
                Skip(text, ref at);
                if (!ReadString(text, ref at, out entry[index])) return false;
            }
            Skip(text, ref at);
            if (at >= text.Length || text[at] != ']') return false;
            at++;
            keys.Add(key);
            values[key] = entry;
            Skip(text, ref at);
            if (at < text.Length && text[at] == ',') { at++; Skip(text, ref at); continue; }
            return at < text.Length && text[at] == '}';
        }
        return false;
    }

    static void Skip(string text, ref int at)
    {
        while (at < text.Length && (text[at] == ' ' || text[at] == '\t' || text[at] == '\r' || text[at] == '\n')) at++;
    }

    static bool ReadString(string text, ref int at, out string value)
    {
        value = "";
        if (at >= text.Length || text[at] != '"') return false;
        at++;
        StringBuilder result = new StringBuilder();
        while (at < text.Length)
        {
            char character = text[at++];
            if (character == '"') { value = result.ToString(); return true; }
            if (character != '\\') { result.Append(character); continue; }
            if (at >= text.Length) return false;
            char escape = text[at++];
            switch (escape)
            {
                case '"': result.Append('"'); break;
                case '\\': result.Append('\\'); break;
                case '/': result.Append('/'); break;
                case 'b': result.Append('\b'); break;
                case 'f': result.Append('\f'); break;
                case 'n': result.Append('\n'); break;
                case 'r': result.Append('\r'); break;
                case 't': result.Append('\t'); break;
                case 'u':
                    if (at + 4 > text.Length) return false;
                    result.Append((char)int.Parse(text.Substring(at, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                    at += 4;
                    break;
                default: return false;
            }
        }
        return false;
    }
}
