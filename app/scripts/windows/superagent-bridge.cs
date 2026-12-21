using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

// dsh-superagent Windows bridge: fixed file-identity and state-directory ACL operations, plus the fixed native launcher
// the worker shims consist of.
//
// This program exposes five commands over stdout as one JSON object each:
//   sid                      the current user's SID
//   identify <path>          existence, attributes, reparse flag, hard-link count and file identity
//   acl <path>               owner SID, whether the DACL is protected, and every access rule
//   protect <path>           restrict a directory or file to the current user and SYSTEM, then read it back
//   inspect <path>...        the identity and ACL of each named path in one answer, so one start costs one process
//
// `inspect` exists only to read several entries together: a caller that checks a directory and the files it keeps
// would otherwise start this process once per name on every start. It answers with `aclError` for a name it may not
// read, which the caller turns into the same refusal `acl` gives.
//
// Under any other program name the same image is the launcher: a copy named `gh.exe` (or `lark-cli.exe`, a blocked
// command, `gh-credential.exe`) reads `<own name>.shim.json` beside itself and starts the target that private manifest
// names. No argument can name a program, so a shim is not a general command entry point. The manifest carries a format
// version, the owner SID, a generation, the target kind, the absolute target, a fixed argument prefix and the
// directories to drop from PATH; the launcher recomputes this image's SHA-256 and refuses a manifest naming a different
// one, so a manifest cannot be paired with another binary. Its own arguments are re-encoded with the Windows quoting
// rules and passed to CreateProcessW, never through cmd, sh or PowerShell, and a NUL or a command line over the Windows
// limit is refused instead of truncated.
//
// It follows no reparse point and takes no ownership. A path owned by another principal, or a reparse point,
// is refused. Written in C# 5 syntax because the in-box .NET Framework compiler supports no later version.
static class Bridge
{
    const uint GENERIC_READ = 0x80000000;
    const uint FILE_SHARE_ALL = 0x7;
    const uint OPEN_EXISTING = 3;
    const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
    const uint FILE_ATTRIBUTE_DIRECTORY = 0x10;
    const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
    const uint INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint INFINITE = 0xFFFFFFFF;
    const uint STILL_ACTIVE = 259;
    const string SYSTEM = "S-1-5-18";
    /** The longest command line CreateProcessW accepts: characters, including the terminating NUL. */
    const int ERROR_FILE_NOT_FOUND = 2;
    const int ERROR_PATH_NOT_FOUND = 3;
    const int COMMAND_LINE_LIMIT = 32767;
    /** The name this image carries when the TypeScript side asks it a bridge operation. */
    const string BRIDGE_NAME = "superagent-bridge";
    /** The manifest format this launcher understands; any other number is refused rather than guessed at. */
    const int MANIFEST_FORMAT = 1;
    /** A manifest is a fixed, small object; a file larger than this is not one, and is not read into memory. */
    const int MANIFEST_LIMIT = 65536;
    /**
     * The product marker this image carries. It is a fixed string the built bytes hold (a `static readonly` field, so the
     * compiler keeps it in the string heap rather than inlining it away), so the plugin can recognize an image it built —
     * an older generation too — without trusting a file name. It is not a security boundary: another process of this
     * account can copy this image and its marker, which is why the state directory's owner and DACL still carry the
     * actual boundary.
     */
    static readonly string PRODUCT = "dsh-superagent/worker-shim";

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct FILE_INFO
    {
        public uint FileAttributes;
        public long CreationTime;
        public long LastAccessTime;
        public long LastWriteTime;
        public uint VolumeSerialNumber;
        public uint FileSizeHigh;
        public uint FileSizeLow;
        public uint NumberOfLinks;
        public uint FileIndexHigh;
        public uint FileIndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint GetFileAttributesW(string name);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr attributes, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(IntPtr handle, out FILE_INFO info);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern uint GetSecurityInfo(IntPtr handle, int objectType, uint securityInfo, out IntPtr owner,
        out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertSidToStringSidW(IntPtr sid, out IntPtr text);

    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadFile(IntPtr handle, byte[] buffer, uint count, out uint read, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes,
        bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory, ref STARTUPINFO startup, out PROCESS_INFORMATION process);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr handle, out uint exitCode);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetStdHandle(int which);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandleW(IntPtr handle, StringBuilder path, uint length, uint flags);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint GetLongPathNameW(string shortPath, StringBuilder longPath, uint length);

    static int Main(string[] args)
    {
        // A copy of this image under another name is a worker shim, and its private manifest decides what it starts.
        string program = Path.GetFileNameWithoutExtension(Process.GetCurrentProcess().MainModule.FileName);
        if (!string.Equals(program, BRIDGE_NAME, StringComparison.OrdinalIgnoreCase)) return Launch(args);
        try
        {
            if (args.Length == 1 && args[0] == "sid") return WriteSid();
            if (args.Length == 2 && args[0] == "identify") return WriteIdentity(args[1]);
            if (args.Length == 2 && args[0] == "acl") return WriteAcl(args[1]);
            if (args.Length == 2 && args[0] == "protect") return Protect(args[1]);
            if (args.Length >= 2 && args[0] == "inspect") return WriteInspected(args);
            // The two state batches answer a structured request error for a wrong arity, like every other refusal they
            // can carry: exit 2 and one bounded JSON line, never the free-text usage line (which the old commands keep).
            if (args.Length >= 1 && args[0] == "state-pre" && args.Length != 2)
                return Fail(2, "usage", "state-pre needs exactly one absolute local state directory");
            if (args.Length == 2 && args[0] == "state-pre") return WriteStatePre(args[1]);
            if (args.Length >= 1 && args[0] == "state-post") return WriteStatePost(Slice(args, 1));
            // The service operations a POSIX host gets from flock, ps and a console signal. They are one subcommand
            // family so that the Windows entry point never has to reimplement an OS primitive in JavaScript.
            if (args.Length >= 2 && args[0] == "service") return Service(args);            Console.Error.WriteLine("usage: superagent-bridge.exe sid | identify <path> | acl <path> | protect <path> | inspect <path>...");
            return 2;
        }
        catch (Exception error)
        {
            return Fail(4, "failure", error.Message);
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // The launcher: what a copy of this image does when its own name is a worker shim.
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Starts the target the private manifest beside this image names, forwarding this process's own arguments after the
     * manifest's fixed prefix. Nothing about the target comes from an argument: a missing, foreign, stale or malformed
     * manifest refuses the run, and so does a command line Windows could not represent exactly.
     */
    static int Launch(string[] args)
    {
        // A launcher is a program other processes run, so every failure is a diagnostic and an exit code, never a
        // stack trace: the same `{"error":...,"detail":...}` shape the bridge's own refusals use.
        try
        {
            string self = Process.GetCurrentProcess().MainModule.FileName;
            ShimManifest manifest;
            string problem = ReadManifest(self, out manifest);
            if (problem != null) return LaunchFail("manifest", problem);
            // A refusal shim is a fixed message on stderr and exit 1: `lark-cli` without a bot and a blocked command keep
            // the diagnostics they always printed, and no program is started for them.
            if (manifest.kind == "refuse") return Refuse(manifest.prefix);
            // Nothing this process is about to start may be an alias of itself, a second name, a link, or a shape other
            // than the one the manifest's kind calls for. This is checked against the files the OS will open now, not
            // against what the writer saw when it wrote the manifest.
            problem = CheckTarget(self, manifest);
            if (problem != null) return LaunchFail("target", problem);
            // The manifest's PATH rule is applied by the same identity the OS uses, so a junction alias of the shim
            // directory cannot survive a textual comparison and let a child resolve back into the shims.
            List<string> removed;
            problem = ResolveRemoved(self, manifest, out removed);
            if (problem != null) return LaunchFail("path", problem);
            // The manifest names one target kind, and each is started the same fixed way: by its absolute path.
            List<string> argv = new List<string>();
            argv.Add(manifest.target);
            foreach (string prefix in manifest.prefix) argv.Add(prefix);
            foreach (string argument in args) argv.Add(argument);
            string commandLine;
            problem = CommandLine(argv, out commandLine);
            if (problem != null) return LaunchFail("arguments", problem);
            return Spawn(manifest, argv[0], commandLine, removed);
        }
        catch (Exception error)
        {
            return LaunchFail("failure", error.GetType().Name + ": " + error.Message);
        }
    }

    /** The private manifest beside a shim, and what the launcher checked before it will use it. */
    sealed class ShimManifest
    {
        public int format;
        public string owner;
        public string generation;
        public string kind;
        public string target;
        public string[] prefix;
        public string[] removeFromPath;
        public string digest;
    }

    /**
     * Reads and checks `<self>.shim.json`: it must be a plain single-link file this account owns, its real DACL must
     * hold only this account and SYSTEM, its format must be the one this launcher speaks, its owner must be the account
     * running it, its target kind must be one of the two the plugin supports, and its digest must be this image's own.
     * The digest check is what makes the pair (binary, manifest) one generation; the generation check binds that digest
     * to the whole target configuration as well, so a manifest edited to another target cannot keep an old name.
     */
    static string ReadManifest(string self, out ShimManifest manifest)
    {
        manifest = null;
        string path = self + ".shim.json";
        uint attributes = GetFileAttributesW(path);
        if (attributes == INVALID_FILE_ATTRIBUTES) return "the shim manifest " + path + " is missing";
        if ((attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) return "the shim manifest " + path + " is a directory";
        if ((attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) return "the shim manifest " + path + " is a reparse point";
        IntPtr handle = CreateFileW(path, GENERIC_READ, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (handle == new IntPtr(-1)) return "the shim manifest " + path + " cannot be opened: " + Marshal.GetLastWin32Error();
        string text;
        string identity;
        string owner;
        try
        {
            FILE_INFO info;
            bool read = GetFileInformationByHandle(handle, out info);
            if (!read) return "the shim manifest " + path + " has no readable identity";
            if (info.NumberOfLinks != 1) return "the shim manifest " + path + " has " + info.NumberOfLinks + " links";
            long size = ((long)info.FileSizeHigh << 32) | (long)info.FileSizeLow;
            if (size > MANIFEST_LIMIT) return "the shim manifest " + path + " is " + size + " bytes, larger than a manifest can be";
            identity = IdentityFrom(info);
            bool directory;
            FileSystemSecurity security;
            try { security = ReadSecurity(path, out directory); }
            catch (Exception error) { return "the shim manifest " + path + " cannot be read: " + error.Message; }
            if (directory) return "the shim manifest " + path + " is a directory";
            string current = CurrentSid();
            owner = security.GetOwner(typeof(SecurityIdentifier)).Value;
            if (!string.Equals(owner, current, StringComparison.OrdinalIgnoreCase))
                return "the shim manifest " + path + " is owned by " + owner + ", not by " + current;
            // The DACL is read here, at start: the writer's check happened before, and an entry widened after it would
            // otherwise be trusted forever. A deny rule, a foreign principal or an unreadable DACL is a refusal.
            string boundary = CheckBoundary(security, current, false);
            if (boundary != null) return "the shim manifest " + path + " is outside the private boundary: " + boundary;

            // The bytes are read through the same handle whose size, link count and identity were just checked, and the
            // whole file must arrive in that one read loop: a short read is a refusal, not a prefix to parse.
            byte[] bytes = new byte[size];
            byte[] chunk = new byte[8192];
            int total = 0;
            while (total < bytes.Length)
            {
                uint received;
                int want = Math.Min(chunk.Length, bytes.Length - total);
                if (!ReadFile(handle, chunk, (uint)want, out received, IntPtr.Zero))
                    return "the shim manifest " + path + " cannot be read: " + Marshal.GetLastWin32Error();
                if (received == 0) break;
                Array.Copy(chunk, 0, bytes, total, (int)received);
                total += (int)received;
            }
            if (total != bytes.Length) return "the shim manifest " + path + " read " + total + " of " + bytes.Length + " bytes";
            try { text = new UTF8Encoding(false, true).GetString(bytes); }
            catch (Exception error) { return "the shim manifest " + path + " is not UTF-8: " + error.Message; }
        }
        finally { CloseHandle(handle); }
        // The name must still reach the entry whose bytes were read; a replacement between the two opens is a mixed read.
        string after = IdentityOf(path);
        if (after == null || !string.Equals(after, identity, StringComparison.OrdinalIgnoreCase))
            return "the shim manifest " + path + " changed while it was being read";
        ShimManifest parsed;
        string problem = ParseManifest(text, out parsed);
        if (problem != null) return problem;
        if (parsed.format != MANIFEST_FORMAT) return "the shim manifest " + path + " has format " + parsed.format + ", not " + MANIFEST_FORMAT;
        if (!string.Equals(parsed.owner, owner, StringComparison.OrdinalIgnoreCase)) return "the shim manifest " + path + " names owner " + parsed.owner + ", but the file is owned by " + owner;
        if (parsed.kind != "pe" && parsed.kind != "node" && parsed.kind != "refuse") return "the shim manifest " + path + " names target kind " + parsed.kind;
        if (!AcceptedAbsolute(parsed.target)) return "the shim manifest " + path + " names a target that is not absolute: " + parsed.target;
        // Every value a path or a command line will carry is bounded here: a NUL cannot be represented at all, and a
        // length no Windows path or argument can hold is a refusal rather than something to truncate.
        problem = Bounded(parsed, path);
        if (problem != null) return problem;
        if (parsed.kind == "node" && !string.Equals(Path.GetFileName(parsed.target), "node.exe", StringComparison.OrdinalIgnoreCase))
            return "the shim manifest " + path + " names a node target that is not node.exe: " + parsed.target;
        // A node target is only the explicit pair the plugin resolves: node.exe and the one audited script it runs. A
        // manifest naming node.exe with no script, or with something that is not a Node script first, would start an
        // interpreter without the program the operator configured, so it is refused rather than run.
        if (parsed.kind == "node")
        {
            if (parsed.prefix == null || parsed.prefix.Length == 0) return "the shim manifest " + path + " names a node target with no script";
            if (!AcceptedAbsolute(parsed.prefix[0])) return "the shim manifest " + path + " names a node script that is not absolute: " + parsed.prefix[0];
            string script = Path.GetExtension(parsed.prefix[0]);
            if (!string.Equals(script, ".js", StringComparison.OrdinalIgnoreCase) && !string.Equals(script, ".mjs", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(script, ".cjs", StringComparison.OrdinalIgnoreCase))
                return "the shim manifest " + path + " names a node target whose first argument is not a Node script: " + parsed.prefix[0];
        }
        if (parsed.kind == "refuse" && (parsed.prefix == null || parsed.prefix.Length == 0))
            return "the shim manifest " + path + " is a refusal shim with no message";
        string digest = Digest(self);
        if (!string.Equals(parsed.digest, digest, StringComparison.OrdinalIgnoreCase))
            return "the shim manifest " + path + " names digest " + parsed.digest + ", but this image is " + digest;
        // The generation binds this image's digest to the whole target configuration. A manifest naming another target
        // while keeping the old generation, or a binary replaced under a manifest that still names the old digest, is a
        // mixed pair rather than one complete generation, and no check below has to guess which half is right.
        string generation = Generation(parsed.digest, parsed.kind, parsed.target, parsed.prefix);
        if (!string.Equals(parsed.generation, generation, StringComparison.OrdinalIgnoreCase))
            return "the shim manifest " + path + " names generation " + parsed.generation + ", but this image and target are " + generation;
        manifest = parsed;
        return null;
    }

    /** The fixed generation name of one complete (image digest, target kind, target, prefix) tuple, in lower-case hex. */
    static string Generation(string digest, string kind, string target, string[] prefix)
    {
        StringBuilder text = new StringBuilder(digest);
        text.Append('\0').Append(kind).Append('\0').Append(target);
        for (int index = 0; prefix != null && index < prefix.Length; index++) text.Append('\0').Append(prefix[index]);
        using (SHA256 hash = SHA256.Create())
        {
            byte[] value = hash.ComputeHash(Encoding.UTF8.GetBytes(text.ToString()));
            StringBuilder hex = new StringBuilder(32);
            for (int index = 0; index < 16; index++) hex.Append(value[index].ToString("x2", CultureInfo.InvariantCulture));
            return hex.ToString();
        }
    }

    /** The bound every manifest value must hold before a path or a command line carries it. */
    static string Bounded(ShimManifest parsed, string path)
    {
        if (parsed.digest == null || !IsHex(parsed.digest, 64)) return "the shim manifest " + path + " names a digest that is not 64 hex characters";
        if (parsed.generation == null || !IsHex(parsed.generation, 32)) return "the shim manifest " + path + " names a generation that is not 32 hex characters";
        if (parsed.owner == null || parsed.owner.Length == 0) return "the shim manifest " + path + " names no owner";
        if (parsed.target.Length > 32767) return "the shim manifest " + path + " names a target longer than a Windows path can hold";
        if (parsed.prefix == null || parsed.prefix.Length > 64) return "the shim manifest " + path + " names more than 64 fixed arguments";
        foreach (string argument in parsed.prefix)
            if (argument == null || argument.Length > 4096 || argument.IndexOf('\0') >= 0) return "the shim manifest " + path + " names a fixed argument that is not representable";
        if (parsed.removeFromPath == null || parsed.removeFromPath.Length > 16) return "the shim manifest " + path + " names more than 16 PATH directories";
        foreach (string item in parsed.removeFromPath)
        {
            if (item == null || item.Length > 32767 || item.IndexOf('\0') >= 0) return "the shim manifest " + path + " names a PATH directory that is not representable";
            if (!AcceptedAbsolute(item)) return "the shim manifest " + path + " names a PATH directory that is not absolute: " + item;
        }
        return null;
    }

    static bool IsHex(string text, int length)
    {
        if (text == null || text.Length != length) return false;
        foreach (char character in text)
            if (!((character >= '0' && character <= '9') || (character >= 'a' && character <= 'f') || (character >= 'A' && character <= 'F'))) return false;
        return true;
    }

    /**
     * The same accepted-absolute rule the TypeScript side applies (`nativeAbsolute` in `src/infra/platform.ts`): this
     * launcher must not trust that the writer resolved a path to a shape it would start, because the manifest it reads
     * is a file another process could have written. A drive-absolute path (`D:\dir`), or the POSIX absolute form this
     * deployment already uses (`/srv/state`), is accepted. A drive-relative path (`D:dir`), a root-relative one
     * (`\dir`, which depends on whatever drive the process is on) and a UNC or `\\?\` share are refused, before any
     * OS call could turn one of them into something that looks absolute.
     */
    static bool AcceptedAbsolute(string value)
    {
        if (String.IsNullOrEmpty(value)) return false;
        // Two leading separators name another machine's share; a single leading backslash is drive-relative.
        if (value.Length >= 2 && (value[0] == '\\' || value[0] == '/') && (value[1] == '\\' || value[1] == '/')) return false;
        if (value[0] == '\\') return false;
        // What remains is a POSIX absolute path, or a drive-absolute one with a separator right after the colon.
        if (value[0] == '/') return true;
        return value.Length >= 3 && ((value[0] >= 'A' && value[0] <= 'Z') || (value[0] >= 'a' && value[0] <= 'z'))
            && value[1] == ':' && (value[2] == '\\' || value[2] == '/');
    }

    /** The SHA-256 of this image, in lower-case hex, computed from the file whose bytes Windows is running. */
    static string Digest(string self)
    {
        using (FileStream stream = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        using (SHA256 hash = SHA256.Create())
        {
            byte[] value = hash.ComputeHash(stream);
            StringBuilder text = new StringBuilder(value.Length * 2);
            foreach (byte part in value) text.Append(part.ToString("x2", CultureInfo.InvariantCulture));
            return text.ToString();
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // What the launcher checks about the target itself, at start.
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * The target is judged by the OS at the moment it would be started: a plain file, not a reparse point, with one
     * name, whose identity and name are not this shim's own. A native target must be a real PE image; a node target's
     * program must be `node.exe` and its one script a plain single-link `.js`/`.mjs`/`.cjs` file. A self-reference is
     * refused here, before CreateProcessW, so a shim can never recurse into itself.
     */
    static string CheckTarget(string self, ShimManifest manifest)
    {
        string problem = PlainFile(manifest.target, "target");
        if (problem != null) return problem;
        // Every executable target is a native image, whatever its kind: a node target starts `node.exe`, which is a PE
        // the OS loads just as a `pe` target is. Checking the PE shape only in the `pe` branch let a copy of this
        // launcher run as `node.exe`, so the guard below must not depend on the kind either.
        problem = NativeImage(manifest.target);
        if (problem != null) return problem;
        // Another copy of this launcher is a shim too, and a shim that starts another shim can form a cycle (A starts
        // B, B starts A) that no argument would notice. A copy is this plugin's shim when it carries the product marker
        // in its bytes or when the fixed manifest name sits beside it; either way it is refused, not followed. This is
        // checked for both kinds: naming the copy `node.exe` does not make it the interpreter the operator configured.
        if (StartsAnotherShim(manifest.target))
            return "the target " + manifest.target + " is one of this plugin's own shims; a shim may not start another";
        if (manifest.kind == "node")
        {
            if (!string.Equals(Path.GetFileName(manifest.target), "node.exe", StringComparison.OrdinalIgnoreCase))
                return "a node target must be node.exe: " + manifest.target;
            // The one script a node target runs is judged like any other file this launcher hands to a program: a plain
            // single-link file, never a reparse point or a second name for something else.
            problem = PlainFile(manifest.prefix[0], "script");
            if (problem != null) return problem;
        }
        // The same file under another name is this shim: a target that resolves to the running image would spawn
        // itself forever, and the manifest is not proof that the writer meant that.
        string selfIdentity = IdentityOf(self);
        string targetIdentity = IdentityOf(manifest.target);
        if (selfIdentity != null && string.Equals(selfIdentity, targetIdentity, StringComparison.OrdinalIgnoreCase))
            return "the target " + manifest.target + " is this shim's own image";
        string selfName = Canonical(self), targetName = Canonical(manifest.target);
        if (selfName != null && string.Equals(selfName, targetName, StringComparison.OrdinalIgnoreCase))
            return "the target " + manifest.target + " is this shim's own file";
        return null;
    }

    /** The plain-single-link-file rule for a path the launcher is about to start. */
    static string PlainFile(string path, string what)
    {
        uint attributes = GetFileAttributesW(path);
        if (attributes == INVALID_FILE_ATTRIBUTES) return "the " + what + " " + path + " does not exist";
        if ((attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) return "the " + what + " " + path + " is a directory";
        if ((attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) return "the " + what + " " + path + " is a reparse point";
        IntPtr handle = CreateFileW(path, GENERIC_READ, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (handle == new IntPtr(-1)) return "the " + what + " " + path + " cannot be opened: " + Marshal.GetLastWin32Error();
        FILE_INFO info;
        bool read = GetFileInformationByHandle(handle, out info);
        int error = Marshal.GetLastWin32Error();
        CloseHandle(handle);
        if (!read) return "the " + what + " " + path + " has no readable identity: " + error;
        if (info.NumberOfLinks != 1) return "the " + what + " " + path + " has " + info.NumberOfLinks + " links";
        return null;
    }

    /** A native target must be a real PE image: the `MZ` header and a PE signature at the offset DOS names. */
    static string NativeImage(string path)
    {
        string extension = Path.GetExtension(path).ToLowerInvariant();
        if (extension != ".exe" && extension != ".com") return "the target " + path + " is not a native Windows executable (" + (extension.Length == 0 ? "no extension" : extension) + ")";
        try
        {
            using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                if (stream.Length < 64) return "the target " + path + " is too short to be a PE image";
                byte[] header = new byte[64];
                if (stream.Read(header, 0, 64) != 64) return "the target " + path + " does not read as a PE image";
                if (header[0] != 'M' || header[1] != 'Z') return "the target " + path + " is not a PE image";
                int at = header[0x3c] | (header[0x3d] << 8) | (header[0x3e] << 16) | (header[0x3f] << 24);
                if (at <= 0 || at > stream.Length - 4) return "the target " + path + " has no PE header where its DOS header names one";
                stream.Seek(at, SeekOrigin.Begin);
                byte[] signature = new byte[4];
                if (stream.Read(signature, 0, 4) != 4) return "the target " + path + " has a truncated PE header";
                if (signature[0] != 'P' || signature[1] != 'E' || signature[2] != 0 || signature[3] != 0) return "the target " + path + " is not a PE image";
            }
        }
        catch (Exception error) { return "the target " + path + " cannot be read: " + error.Message; }
        return null;
    }

    /**
     * True when a native target is another copy of this launcher rather than the program the operator configured: its
     * bytes carry this product's marker, or the fixed manifest name sits beside it. Either answer refuses the start, so a
     * shim cannot be made to start another shim (and a direct cycle cannot be built at all). This is recognition of this
     * plugin's own image, not an OS identity; a same-account process can copy the marker, which the state boundary — not
     * this check — is what keeps out.
     */
    static bool StartsAnotherShim(string path)
    {
        if (File.Exists(path + ".shim.json")) return true;
        try
        {
            using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                // The marker is stored in the image as UTF-16LE; a UTF-8 form is accepted too so a rebuilt bridge under
                // either encoding is still recognized as this plugin's own. The file is scanned in overlapping windows, so
                // a marker that straddles a window edge is still found.
                byte[] utf16 = Encoding.Unicode.GetBytes(PRODUCT);
                byte[] utf8 = Encoding.UTF8.GetBytes(PRODUCT);
                int overlap = Math.Max(utf16.Length, utf8.Length) - 1;
                byte[] window = new byte[81920 + overlap];
                int carried = 0;
                while (true)
                {
                    int read = stream.Read(window, carried, window.Length - carried);
                    if (read <= 0) break;
                    int filled = carried + read;
                    if (Contains(window, filled, utf16) || Contains(window, filled, utf8)) return true;
                    if (overlap > 0)
                    {
                        Array.Copy(window, filled - overlap, window, 0, overlap);
                        carried = overlap;
                    }
                    else carried = 0;
                }
            }
        }
        catch (Exception) { return false; }
        return false;
    }

    /** True when `needle` occurs inside the first `length` bytes of `haystack`. */
    static bool Contains(byte[] haystack, int length, byte[] needle)
    {
        if (needle.Length == 0 || length < needle.Length) return false;
        for (int start = 0; start + needle.Length <= length; start++)
        {
            int index = 0;
            while (index < needle.Length && haystack[start + index] == needle[index]) index++;
            if (index == needle.Length) return true;
        }
        return false;
    }

    /** Volume and file index of one open handle's file, as the launcher's identity string. */
    static string IdentityFrom(FILE_INFO info)
    {
        return info.VolumeSerialNumber.ToString("x8", CultureInfo.InvariantCulture) + ":" + info.FileIndexHigh.ToString("x8", CultureInfo.InvariantCulture) + info.FileIndexLow.ToString("x8", CultureInfo.InvariantCulture);
    }

    /** Volume and file index of a path, opened without following a reparse point; null when the OS will not answer. */
    static string IdentityOf(string path)
    {
        IntPtr handle = CreateFileW(path, 0, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (handle == new IntPtr(-1)) return null;
        try
        {
            FILE_INFO info;
            if (!GetFileInformationByHandle(handle, out info)) return null;
            return IdentityFrom(info);
        }
        finally { CloseHandle(handle); }
    }

    /**
     * The final path the OS reports for a path, with the `\\?\` prefix removed; null when it will not answer. The handle
     * deliberately does not carry `FILE_FLAG_OPEN_REPARSE_POINT`: resolving a junction alias to the directory it names is
     * the whole point, and only a resolved name compares equal to the real directory's. A caller that needs the entry
     * itself uses `IdentityOf`, which does open the reparse point.
     */
    static string Canonical(string path)
    {
        IntPtr handle = CreateFileW(path, 0, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, IntPtr.Zero);
        if (handle == new IntPtr(-1)) return null;
        try
        {
            StringBuilder buffer = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 0);
            if (length == 0 || length >= buffer.Capacity) return null;
            string name = buffer.ToString();
            if (name.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + name.Substring(8);
            if (name.StartsWith(@"\\?\", StringComparison.Ordinal)) return name.Substring(4);
            return name;
        }
        finally { CloseHandle(handle); }
    }

    /**
     * Parses the manifest's fixed shape. It is a JSON object with exactly the eight documented members and no others, so
     * a newer key is a refusal rather than something silently ignored.
     */
    static string ParseManifest(string text, out ShimManifest manifest)
    {
        manifest = null;
        JsonValue root;
        string problem = JsonValue.Parse(text, out root);
        if (problem != null) return "the shim manifest is not JSON: " + problem;
        if (root.kind != JsonKind.Object) return "the shim manifest is not a JSON object";
        ShimManifest read = new ShimManifest();
        HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (KeyValuePair<string, JsonValue> member in root.members)
        {
            if (!seen.Add(member.Key)) return "the shim manifest repeats " + member.Key;
            JsonValue value = member.Value;
            switch (member.Key)
            {
                case "format": if (!value.Integer(out read.format)) return "the shim manifest's format is not an integer"; break;
                case "owner": if (!value.AsString(out read.owner)) return "the shim manifest's owner is not a string"; break;
                case "generation": if (!value.AsString(out read.generation)) return "the shim manifest's generation is not a string"; break;
                case "kind": if (!value.AsString(out read.kind)) return "the shim manifest's kind is not a string"; break;
                case "target": if (!value.AsString(out read.target)) return "the shim manifest's target is not a string"; break;
                case "digest": if (!value.AsString(out read.digest)) return "the shim manifest's digest is not a string"; break;
                case "prefix": if (!value.Strings(out read.prefix)) return "the shim manifest's prefix is not a list of strings"; break;
                case "removeFromPath": if (!value.Strings(out read.removeFromPath)) return "the shim manifest's removeFromPath is not a list of strings"; break;
                default: return "the shim manifest has a member this launcher does not know: " + member.Key;
            }
        }
        foreach (string required in new string[] { "format", "owner", "generation", "kind", "target", "prefix", "removeFromPath", "digest" })
            if (!seen.Contains(required)) return "the shim manifest has no " + required;
        manifest = read;
        return null;
    }

    /**
     * Re-encodes an argument vector as the single command line CreateProcessW takes, using the quoting rules Windows
     * itself parses back (`CommandLineToArgvW`): surrounding quotes when the argument is empty or contains a space or tab,
     * backslashes doubled only before a quote or the closing quote, and embedded quotes escaped. NUL cannot appear in a
     * command line at all, and a line at or over the Windows limit cannot be represented, so both are refused here
     * rather than truncated to something else.
     */
    static string CommandLine(IList<string> argv, out string commandLine)
    {
        commandLine = null;
        StringBuilder line = new StringBuilder();
        for (int index = 0; index < argv.Count; index++)
        {
            string argument = argv[index];
            if (argument.IndexOf('\0') >= 0) return "an argument contains a NUL character";
            if (index > 0) line.Append(' ');
            Quote(argument, line);
        }
        // Value of the terminating NUL counts toward the limit, so a line of 32767 characters is already too long.
        if (line.Length >= COMMAND_LINE_LIMIT) return "the command line is " + line.Length + " characters, at or over the Windows limit of " + COMMAND_LINE_LIMIT;
        commandLine = line.ToString();
        return null;
    }

    /** Appends one argument in the form CommandLineToArgvW parses back to the same string. */
    static void Quote(string argument, StringBuilder line)
    {
        bool quote = argument.Length == 0 || argument.IndexOf(' ') >= 0 || argument.IndexOf('\t') >= 0;
        if (quote) line.Append('"');
        int backslashes = 0;
        foreach (char character in argument)
        {
            if (character == '\\') { backslashes++; continue; }
            if (character == '"')
            {
                line.Append('\\', backslashes * 2 + 1);
                line.Append('"');
            }
            else
            {
                line.Append('\\', backslashes);
                line.Append(character);
            }
            backslashes = 0;
        }
        // Trailing backslashes are doubled only when a closing quote follows them, or they would escape it. An
        // unquoted argument has no closing quote, so its backslashes are literal: doubling them would hand the target
        // twice as many as the caller sent, which is what an unquoted `C:\path\` used to become.
        line.Append('\\', quote ? backslashes * 2 : backslashes);
        if (quote) line.Append('"');
    }

    /**
     * Creates the target process with CreateProcessW, hands it this process's standard handles, waits for it, and exits
     * with its exit code. The child's environment is this process's own, with the manifest's directories removed from
     * PATH, which is how a child that resolves `git` or `lark-cli` by name cannot reach the shim directory again.
     */
    static int Spawn(ShimManifest manifest, string application, string commandLine, List<string> removed)
    {
        STARTUPINFO startup = new STARTUPINFO();
        startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        startup.dwFlags = (int)STARTF_USESTDHANDLES;
        startup.hStdInput = GetStdHandle(-10);
        startup.hStdOutput = GetStdHandle(-11);
        startup.hStdError = GetStdHandle(-12);
        IntPtr environment = EnvironmentBlock(removed);
        PROCESS_INFORMATION process;
        StringBuilder line = new StringBuilder(commandLine);
        if (!CreateProcessW(application, line, IntPtr.Zero, IntPtr.Zero, true, CREATE_UNICODE_ENVIRONMENT, environment,
            Path.GetDirectoryName(application), ref startup, out process))
        {
            int error = Marshal.GetLastWin32Error();
            if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
            return LaunchFail("spawn", "CreateProcessW failed for " + application + ": " + new Win32Exception(error).Message);
        }
        try
        {
            uint waited = WaitForSingleObject(process.hProcess, INFINITE);
            uint code;
            if (waited != 0 || !GetExitCodeProcess(process.hProcess, out code))
            {
                int error = Marshal.GetLastWin32Error();
                return LaunchFail("wait", "the target process could not be awaited: " + new Win32Exception(error).Message);
            }
            return unchecked((int)code);
        }
        finally
        {
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
            if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
        }
    }

    /** This process's environment as CreateProcessW wants it, with the manifest's directories taken out of PATH. */
    static IntPtr EnvironmentBlock(List<string> removed)
    {
        List<string> entries = new List<string>();
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            string name = (string)entry.Key;
            string value = (string)entry.Value;
            if (String.Equals(name, "PATH", StringComparison.OrdinalIgnoreCase) && removed != null && removed.Count > 0)
                value = WithoutDirectories(value, removed);
            entries.Add(name + "=" + value);
        }
        // The block is sorted by name without regard to case, as Windows documents, and ends in a second NUL.
        entries.Sort(StringComparer.OrdinalIgnoreCase);
        StringBuilder block = new StringBuilder();
        foreach (string entry in entries) { block.Append(entry).Append('\0'); }
        block.Append('\0');
        byte[] bytes = Encoding.Unicode.GetBytes(block.ToString());
        IntPtr memory = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, memory, bytes.Length);
        return memory;
    }

    /**
     * The manifest's PATH directories, resolved by the OS once before any entry is judged, so `WithoutDirectories` can
     * compare identities instead of spellings. A directory that cannot be resolved is refused here rather than silently
     * kept or dropped: an entry the launcher cannot verify means it cannot promise the shim directory is gone from the
     * child's PATH, and that promise is the whole reason the manifest names it.
     */
    static string ResolveRemoved(string self, ShimManifest manifest, out List<string> removed)
    {
        removed = new List<string>();
        // The shim directory itself is always removed: it is where `self` lives, and dropping it is what stops a child
        // resolving `gh` or `lark-cli` by name from reaching a shim again.
        List<string> named = new List<string>();
        string own = Path.GetDirectoryName(self);
        if (own == null) return "this shim's own directory cannot be named";
        named.Add(own);
        foreach (string item in manifest.removeFromPath) named.Add(item);
        foreach (string item in named)
        {
            string canonical = ResolvePath(item);
            if (canonical == null) return "the PATH directory " + item + " cannot be resolved to one directory";
            if (!removed.Contains(canonical)) removed.Add(canonical);
        }
        return null;
    }

    /**
     * PATH without the named directories, judged by the directory's own OS identity rather than by its spelling. A
     * junction alias, a different case, a trailing separator and the long form of the same path all name one directory
     * to Windows, so a textual comparison would leave the alias in place and a child resolving `gh` by name would reach
     * the shim again. A directory whose identity cannot be read is dropped as well: keeping an entry this process could
     * not check would be the same hole with a different cause.
     */
    static string WithoutDirectories(string path, List<string> remove)
    {
        List<string> kept = new List<string>();
        foreach (string entry in path.Split(';'))
        {
            if (entry.Length == 0) continue;
            bool drop = false;
            foreach (string directory in remove)
            {
                if (SameDirectory(entry, directory)) { drop = true; break; }
            }
            if (!drop) kept.Add(entry);
        }
        return String.Join(";", kept.ToArray());
    }

    /**
     * True when two names reach the same directory as Windows sees it. The final path of each is asked from the OS, which
     * resolves junctions, short (8.3) names and the long form of the same name; a name that does not exist yet is
     * compared by walking up to its nearest existing ancestor, so a PATH entry below a junction still compares. When
     * neither name can be resolved the answer is `true` (drop it): an entry this process cannot verify is not kept.
     */
    static bool SameDirectory(string left, string right)
    {
        string a = ResolvePath(left), b = ResolvePath(right);
        if (a == null || b == null) return true;
        return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    /** The OS's own final path for a name, resolving a missing leaf through its nearest existing ancestor. */
    static string ResolvePath(string path)
    {
        string prefix;
        try { prefix = Path.GetFullPath(path); } catch { return null; }
        List<string> rest = new List<string>();
        while (true)
        {
            string canonical = CanonicalExisting(prefix);
            if (canonical != null)
            {
                rest.Reverse();
                for (int index = 0; index < rest.Count; index++) canonical = Path.Combine(canonical, rest[index]);
                return canonical.TrimEnd('\\', '/');
            }
            string parent = Path.GetDirectoryName(prefix);
            if (parent == null || string.Equals(parent, prefix, StringComparison.Ordinal)) return null;
            rest.Add(Path.GetFileName(prefix));
            prefix = parent;
        }
    }

    /** The OS's final path for a name that exists, or null when it does not or will not be read. */
    static string CanonicalExisting(string path)
    {
        uint attributes = GetFileAttributesW(path);
        if (attributes == INVALID_FILE_ATTRIBUTES) return null;
        return Canonical(path);
    }

    /**
     * A refusal shim's whole behaviour: the fixed message the plugin always printed, on stderr, and exit 1. The message
     * comes from the manifest, which is this plugin's own file; no argument and no ambient setting can change it.
     */
    static int Refuse(string[] message)
    {
        for (int index = 0; index < message.Length; index++) Console.Error.WriteLine(message[index]);
        return 1;
    }

    static int LaunchFail(string error, string detail)
    {
        Console.Error.WriteLine("{\"error\":" + Json(error) + ",\"detail\":" + Json(detail) + "}");
        return 3;
    }

    static string CurrentSid()
    {
        WindowsIdentity identity = WindowsIdentity.GetCurrent();
        if (identity.User == null) throw new InvalidOperationException("the current process has no user SID");
        return identity.User.Value;
    }

    /**
     * The owner SID of the file one open handle names, read from that handle rather than from a path: no second open is
     * involved, so no share mode can change the file between the exclusive open and this judgment. `SE_FILE_OBJECT` is 1
     * and `OWNER_SECURITY_INFORMATION` is 1; the descriptor GetSecurityInfo returns is freed here.
     */
    static string OwnerOfHandle(IntPtr handle)
    {
        IntPtr owner, group, dacl, sacl, descriptor;
        uint status = GetSecurityInfo(handle, 1, 1, out owner, out group, out dacl, out sacl, out descriptor);
        if (status != 0 || descriptor == IntPtr.Zero || owner == IntPtr.Zero) return null;
        try
        {
            IntPtr text;
            if (!ConvertSidToStringSidW(owner, out text)) return null;
            try { return Marshal.PtrToStringUni(text); }
            finally { LocalFree(text); }
        }
        finally { LocalFree(descriptor); }
    }

    static int WriteSid()
    {
        Console.WriteLine("{\"sid\":" + Json(CurrentSid()) + "}");
        return 0;
    }

    static int WriteIdentity(string path)
    {
        string code;
        string detail;
        string json = IdentityJson(path, out code, out detail);
        if (json == null) return Fail(4, code, detail);
        Console.WriteLine(json);
        return 0;
    }

    // The identity of one path, or null with `code` and `detail` naming why the OS would not answer. A missing path is
    // not a failure: it answers `exists: false`, since callers ask about names that may not be there yet.
    static string IdentityJson(string path, out string code, out string detail)
    {
        return IdentityJson(path, out code, out detail, false);
    }

    /**
     * The identity of one path. `strictAbsence` separates the two rules the old actions and the new batch need: old
     * `identify`/`inspect` keep answering `exists:false` for any path whose attributes could not be read, exactly as they
     * always have; the state batch passes true, so only the OS's own "no such file" counts as absent and every other
     * failure is a refusal it can report.
     */
    static string IdentityJson(string path, out string code, out string detail, bool strictAbsence)
    {
        code = null;
        detail = null;
        uint attributes = GetFileAttributesW(path);
        if (attributes == INVALID_FILE_ATTRIBUTES)
        {
            // The old actions keep their historical answer for every unreadable path. The batch asks for the strict rule:
            // only the OS's own "no such file" is an absence, and any other reason the attributes could not be read — a
            // denied path, a bad name, a device that will not answer — is something it cannot judge, so it must not be
            // reported as a legally absent optional child.
            int attributeError = Marshal.GetLastWin32Error();
            if (!strictAbsence || attributeError == ERROR_FILE_NOT_FOUND || attributeError == ERROR_PATH_NOT_FOUND)
                return "{\"exists\":false}";
            code = "identity-failed";
            detail = path + ": " + attributeError;
            return null;
        }

        bool directory = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
        bool reparse = (attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
        IntPtr handle = CreateFileW(path, GENERIC_READ, FILE_SHARE_ALL, IntPtr.Zero, OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (handle == new IntPtr(-1))
        {
            code = "open-failed";
            detail = path + ": " + Marshal.GetLastWin32Error();
            return null;
        }
        FILE_INFO info;
        bool read = GetFileInformationByHandle(handle, out info);
        int error = Marshal.GetLastWin32Error();
        CloseHandle(handle);
        if (!read)
        {
            code = "identity-failed";
            detail = path + ": " + error;
            return null;
        }

        StringBuilder json = new StringBuilder();
        json.Append("{\"exists\":true");
        json.Append(",\"directory\":" + (directory ? "true" : "false"));
        json.Append(",\"reparse\":" + (reparse ? "true" : "false"));
        json.Append(",\"attributes\":" + attributes.ToString(System.Globalization.CultureInfo.InvariantCulture));
        json.Append(",\"nlink\":" + info.NumberOfLinks.ToString(System.Globalization.CultureInfo.InvariantCulture));
        json.Append(",\"volume\":" + info.VolumeSerialNumber.ToString(System.Globalization.CultureInfo.InvariantCulture));
        json.Append(",\"index\":" + Json(info.FileIndexHigh.ToString("x8") + info.FileIndexLow.ToString("x8")));
        json.Append("}");
        return json.ToString();
    }

    static FileSystemSecurity ReadSecurity(string path, out bool directory)
    {
        uint attributes = GetFileAttributesW(path);
        if (attributes == INVALID_FILE_ATTRIBUTES) throw new FileNotFoundException("the path does not exist", path);
        if ((attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) throw new IOException("the path is a reparse point");
        directory = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
        return directory
            ? (FileSystemSecurity)Directory.GetAccessControl(path, AccessControlSections.Owner | AccessControlSections.Access)
            : (FileSystemSecurity)File.GetAccessControl(path, AccessControlSections.Owner | AccessControlSections.Access);
    }

    static List<FileSystemAccessRule> Rules(FileSystemSecurity security)
    {
        List<FileSystemAccessRule> rules = new List<FileSystemAccessRule>();
        foreach (AuthorizationRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            FileSystemAccessRule access = rule as FileSystemAccessRule;
            if (access != null) rules.Add(access);
        }
        return rules;
    }

    static string AclJson(FileSystemSecurity security, bool directory)
    {
        StringBuilder json = new StringBuilder();
        json.Append("{\"owner\":" + Json(security.GetOwner(typeof(SecurityIdentifier)).Value));
        json.Append(",\"protected\":" + (security.AreAccessRulesProtected ? "true" : "false"));
        json.Append(",\"directory\":" + (directory ? "true" : "false"));
        json.Append(",\"aces\":[");
        List<FileSystemAccessRule> rules = Rules(security);
        for (int index = 0; index < rules.Count; index++)
        {
            FileSystemAccessRule rule = rules[index];
            if (index > 0) json.Append(",");
            json.Append("{\"sid\":" + Json(rule.IdentityReference.Value));
            json.Append(",\"type\":" + Json(rule.AccessControlType == AccessControlType.Allow ? "allow" : "deny"));
            json.Append(",\"rights\":" + Json(rule.FileSystemRights.ToString()));
            json.Append(",\"inherited\":" + (rule.IsInherited ? "true" : "false"));
            json.Append("}");
        }
        json.Append("]}");
        return json.ToString();
    }

    static int WriteAcl(string path)
    {
        bool directory;
        FileSystemSecurity security;
        try { security = ReadSecurity(path, out directory); }
        catch (FileNotFoundException error) { return Fail(3, "missing", error.FileName ?? path); }
        catch (IOException error) { return Fail(3, "reparse", path + ": " + error.Message); }
        Console.WriteLine(AclJson(security, directory));
        return 0;
    }

    // One answer for several entries: `entries` in the order the paths were given, each with its identity and, when it
    // exists, its ACL. A name the OS will not let this process read carries `aclError` and no ACL, so the caller can
    // refuse that one entry with its reason instead of mistaking it for a clean read. The caller's own SID is answered
    // once alongside them: judging ownership needs it for every entry, and asking for it separately cost one more
    // process start than the judgement itself.
    static int WriteInspected(string[] args)
    {
        StringBuilder json = new StringBuilder("{\"sid\":" + Json(CurrentSid()) + ",\"entries\":[");
        for (int index = 1; index < args.Length; index++)
        {
            if (index > 1) json.Append(",");
            string code;
            string detail;
            string identity = IdentityJson(args[index], out code, out detail);
            if (identity == null) return Fail(4, code, detail);
            json.Append("{\"path\":" + Json(args[index]) + ",\"identity\":" + identity);
            if (identity != "{\"exists\":false}")
            {
                bool directory;
                try { json.Append(",\"acl\":" + AclJson(ReadSecurity(args[index], out directory), directory)); }
                catch (FileNotFoundException error) { json.Append(",\"aclError\":" + Json("missing: " + (error.FileName ?? args[index]))); }
                catch (IOException error) { json.Append(",\"aclError\":" + Json("reparse: " + args[index] + ": " + error.Message)); }
                catch (UnauthorizedAccessException error) { json.Append(",\"aclError\":" + Json("unreadable: " + args[index] + ": " + error.Message)); }
                catch (System.Security.SecurityException error) { json.Append(",\"aclError\":" + Json("unreadable: " + args[index] + ": " + error.Message)); }
            }
            json.Append("}");
        }
        json.Append("]}");
        Console.WriteLine(json.ToString());
        return 0;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // One fixed batch per Store construction: `state-pre` before SQLite opens anything, `state-post` after the first
    // write created the WAL and SHM. Each answers one bounded line with a fixed entry table from one process start, so a
    // caller never asks again to learn what this batch saw and never infers a missing read from a gap in the answer.
    // ---------------------------------------------------------------------------------------------------------------

    static int WriteStatePre(string stateDir)
    {
        if (!AcceptedAbsolute(stateDir)) return Fail(2, "usage", "state-pre needs one absolute local state directory");
        string current = CurrentSid();
        // The fixed order the contract names: the root, the lock, the database and its two sidecars.
        string[] names = new string[] { stateDir, Path.Combine(stateDir, "runtime.lock"), Path.Combine(stateDir, "orchestrator.sqlite"),
            Path.Combine(stateDir, "orchestrator.sqlite-wal"), Path.Combine(stateDir, "orchestrator.sqlite-shm") };
        StateEntry[] entries = new StateEntry[names.Length];
        StateEntry root = ObserveEntry(names[0], current, true, false, true, false);
        entries[0] = root;
        if (root.refused)
        {
            // A root this bridge will not vouch for stops the batch before any child is looked at: the four children are
            // `not-applied` with no observation, no write and no error, which is exactly "never looked".
            for (int index = 1; index < names.Length; index++) entries[index] = NotApplied(index, names[index]);
            return WriteBatch("state-pre", current, entries, ExitForCode(root));
        }
        // Every child is observed and its refusal remembered before any DACL in this batch may change an inheritance.
        bool childRefused = false;
        for (int index = 1; index < names.Length; index++)
        {
            // Only `runtime.lock` is a directory. A child is optional: an OS-confirmed absence is `missing-allowed`.
            StateEntry child = ObserveEntry(names[index], current, index == 1, true, false, false);
            entries[index] = child;
            if (child.refused) childRefused = true;
        }
        // The root is the first entry this batch may widen, and only when no child already refused. When a child did refuse,
        // the root keeps the observation this batch really made but is reported `not-applied`: it still needs its own
        // protection, and this batch never performed it, so `verified` would claim a finished state that does not exist.
        if (!childRefused) ProtectRoot(root, current);
        else if (!root.refused && BoundaryProblem(root.observedAcl, current, true) != null) RootNotApplied(root);
        // A refusal anywhere in the batch stops every write, so every entry this batch would have narrowed is reported
        // `not-applied` with the facts it really read — not just the root. A child that already sits inside the boundary
        // needs no write and stays `verified`; one that would have been narrowed must not claim a finished state it never
        // reached. The refused entry keeps its own refusal and is skipped here.
        if (childRefused)
            for (int index = 1; index < names.Length; index++)
            {
                StateEntry blocked = entries[index];
                if (blocked.refused || blocked.missingAllowed) continue;
                if (BoundaryProblem(blocked.observedAcl, current, false) != null) RootNotApplied(blocked);
            }
        // A root write can change what every child inherits, so after it every child still in play is judged again on a
        // fresh identity-and-ACL observation, before any decision to write or accept it. That includes a child that was
        // absent before the write: the write can bring inheritance where there was none, and deciding on the pre-write
        // sample would be deciding on something that no longer holds. A child already refused keeps its refusal.
        if (root.protectionApplied)
            for (int index = 1; index < names.Length; index++)
                if (!entries[index].refused) Reobserve(entries[index], current, index == 1);
        // Only now, on the fresh observation, may a child be narrowed: the production boundary requires every managed
        // entry to hold only this account and SYSTEM, so an explicit widening is rewritten with its own two readbacks. An
        // inherited widening is a legal child state and needs no write of its own.
        if (!childRefused)
            for (int index = 1; index < names.Length; index++)
                if (!entries[index].refused && !entries[index].missingAllowed) ProtectChild(entries[index], current);
        int exit = 0;
        for (int index = 0; index < entries.Length; index++)
            if (exit == 0 && entries[index].refused) exit = ExitForCode(entries[index]);
        return WriteBatch("state-pre", current, entries, exit);
    }

    /** The arguments after a subcommand name, as its own array. */
    static string[] Slice(string[] args, int start)
    {
        string[] rest = new string[args.Length - start];
        Array.Copy(args, start, rest, 0, rest.Length);
        return rest;
    }

    static int WriteStatePost(string[] paths)
    {
        if (paths.Length < 1 || paths.Length > 3) return Fail(2, "usage", "state-post takes one to three absolute local paths");
        for (int index = 0; index < paths.Length; index++)
            if (!AcceptedAbsolute(paths[index])) return Fail(2, "usage", "state-post needs absolute local paths");
        string current = CurrentSid();
        StateEntry[] entries = new StateEntry[paths.Length];
        // The post batch only reads, and each name is judged on its own: the observations run concurrently, each result
        // stays at the caller's own index, and the refusal verdict is recovered in original index order afterwards.
        Exception[] errors = new Exception[paths.Length];
        ParallelOptions options = new ParallelOptions();
        options.MaxDegreeOfParallelism = Math.Min(4, paths.Length);
        Parallel.For(0, paths.Length, options, index =>
        {
            try
            {
                // Post is read-only: every name must be there, and no DACL is written by this stage.
                StateEntry entry = ObserveEntry(paths[index], current, false, false, false, true);
                // The finished boundary, judged in full on the observation itself: a single Allow for a principal outside this
                // account and SYSTEM leaves the entry outside it even with no deny at all. There is no readback here because
                // post writes nothing, so this observation is the whole evidence and an entry outside the boundary is refused.
                if (!entry.refused)
                {
                    // The finished boundary is judged in full here: only this account and SYSTEM may hold Allow rules, no deny
                    // may remain, and this account must have access. A file created inside a protected directory legitimately
                    // inherits that DACL, so it is not required to be protected from its own parent — what matters is that the
                    // rules it does carry stay inside the boundary. That is exactly what the no-`requireProtected` form tests.
                    string boundary = BoundaryProblem(entry.observedAcl, current, false);
                    if (boundary != null) Refuse(entry, "acl", "foreign-access", paths[index] + " is outside the access boundary: " + boundary);
                }
                entries[index] = entry;
            }
            catch (Exception error)
            {
                // Keep an unexpected fault at its own index so it cannot cut the other independent checks short; refusals
                // are returned by ObserveEntry/Refuse above and never reach this catch.
                errors[index] = error;
            }
        });
        // The first fault in original index order is rethrown as itself once the parallel batch has returned.
        for (int index = 0; index < paths.Length; index++)
            if (errors[index] != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(errors[index]).Throw();
        int exit = 0;
        for (int index = 0; index < paths.Length; index++)
            if (exit == 0 && entries[index].refused) exit = ExitForCode(entries[index]);
        return WriteBatch("state-post", current, entries, exit);
    }

    /**
     * The one bounded answer shape: `schemaVersion`, the operation, this batch's SID, `ok`, and every requested entry.
     * `ok` is true only when nothing refused, so a caller reading the table and a caller reading the exit code see one
     * verdict. The line goes to stdout; a refusal the table can carry writes nothing to stderr.
     */
    static int WriteBatch(string operation, string current, StateEntry[] entries, int exit)
    {
        StringBuilder json = new StringBuilder();
        json.Append("{\"schemaVersion\":1,\"operation\":" + Json(operation) + ",\"sid\":" + Json(current));
        json.Append(",\"ok\":" + (exit == 0 ? "true" : "false") + ",\"entries\":[");
        for (int index = 0; index < entries.Length; index++)
        {
            if (index > 0) json.Append(",");
            json.Append(entries[index].ToJson(index));
        }
        json.Append("]}");
        // The batch contract is one line of UTF-8 JSON, and a state path may hold a name outside the console code page (a
        // Chinese directory, an astral character). `Console.WriteLine` would encode through that code page and turn the
        // name into `?`, so the batch writes its own bytes. The old single actions keep `Console.WriteLine` unchanged.
        byte[] line = Encoding.UTF8.GetBytes(json.ToString() + "\n");
        using (Stream output = Console.OpenStandardOutput())
        {
            output.Write(line, 0, line.Length);
            output.Flush();
        }
        return exit;
    }

    /**
     * One entry of a batch answer. A field the batch really observed is written; one it did not is `null`, so a caller can
     * tell "not there" from "not looked at". `firstReadbackAcl` is the first real post-write sample and `readbackAcl` the
     * second; both stay null when this batch wrote nothing to that entry.
     */
    class StateEntry
    {
        public string path;
        public string status = "verified";
        public string observedIdentity;
        public string observedAcl;
        public bool protectionApplied;
        public string firstReadbackAcl;
        public string readbackAcl;
        public string errorStep;
        public string errorCode;
        public string errorDetail;

        public bool refused { get { return errorCode != null; } }
        public bool missingAllowed { get { return status == "missing-allowed"; } }

        public string ToJson(int position)
        {
            StringBuilder json = new StringBuilder();
            json.Append("{\"index\":" + position.ToString(System.Globalization.CultureInfo.InvariantCulture));
            json.Append(",\"path\":" + Json(path ?? ""));
            json.Append(",\"status\":" + Json(status));
            json.Append(",\"observedIdentity\":" + (observedIdentity ?? "null"));
            json.Append(",\"observedAcl\":" + (observedAcl ?? "null"));
            json.Append(",\"protectionApplied\":" + (protectionApplied ? "true" : "false"));
            json.Append(",\"firstReadbackAcl\":" + (firstReadbackAcl ?? "null"));
            json.Append(",\"readbackAcl\":" + (readbackAcl ?? "null"));
            if (errorCode == null) json.Append(",\"error\":null");
            else json.Append(",\"error\":{\"step\":" + Json(errorStep) + ",\"code\":" + Json(errorCode) + ",\"detail\":" + Json(errorDetail ?? "") + "}");
            json.Append("}");
            return json.ToString();
        }
    }

    static StateEntry NotApplied(int index, string path)
    {
        StateEntry entry = new StateEntry();
        entry.path = path;
        entry.status = "not-applied";
        return entry;
    }

    /**
     * Reads one path's identity and ACL and decides what it is. `wantDirectory` asks for a real, non-reparse directory;
     * `optional` lets only an OS-confirmed absence pass as `missing-allowed`. Anything else not judgeable is a refusal
     * carrying its step and code, and the entry keeps whatever observation really succeeded before that point.
     */
    static StateEntry ObserveEntry(string path, string current, bool wantDirectory, bool optional, bool requireProtected, bool ownerIsBoundary)
    {
        StateEntry entry = new StateEntry();
        entry.path = path;
        string code;
        string detail;
        string identity = IdentityJson(path, out code, out detail, true);
        if (identity == null)
        {
            // Before reporting "could not judge", ask whether this process can still read the entry's DACL. A file with a
            // deny rule for this account is exactly the case where the attributes cannot be read but the rule is visible,
            // and the contract names that a `foreign-access` refusal rather than an unreadable identity. Reporting `failed`
            // here would hide the deny the batch actually saw.
            string readableAcl;
            string deniedSid = DenySidIfReadable(path, out readableAcl);
            if (deniedSid != null)
            {
                entry.observedAcl = readableAcl;
                return Refuse(entry, "acl", "foreign-access", path + " is denied access: " + deniedSid);
            }
            if (readableAcl != null) entry.observedAcl = readableAcl;
            // An identity the OS would not answer and a DACL it would not name is not a missing file: `observedIdentity`
            // stays null and the entry is a refusal, so no caller can read it as an absence.
            return Refuse(entry, "identity", "failed", code + ": " + detail);
        }
        entry.observedIdentity = identity;
        if (identity == "{\"exists\":false}")
        {
            if (optional) { entry.status = "missing-allowed"; return entry; }
            return Refuse(entry, "identity", "missing", path + " does not exist");
        }
        bool directory = identity.IndexOf("\"directory\":true", StringComparison.Ordinal) >= 0;
        bool reparse = identity.IndexOf("\"reparse\":true", StringComparison.Ordinal) >= 0;
        int nlink = LinkCount(identity);
        // The messages stay the ones the callers and their existing assertions already match: the root has its own
        // wording, and a managed file keeps the shape rule's "is not a plain file: <why>".
        if (reparse)
            return Refuse(entry, "shape", "reparse", wantDirectory
                ? path + " is a reparse point; the state directory must be a real directory"
                : path + " is not a plain file: it is a symbolic link or junction");
        if (wantDirectory && !directory) return Refuse(entry, "shape", "reparse", path + " is not a directory");
        if (!wantDirectory && directory) return Refuse(entry, "shape", "reparse", path + " is not a plain file: it is not a regular file");
        if (!wantDirectory && nlink != 1) return Refuse(entry, "shape", "reparse", path + " is not a plain file: it has " + nlink + " links");
        FileSystemSecurity security;
        bool readDirectory;
        try { security = ReadSecurity(path, out readDirectory); }
        catch (UnauthorizedAccessException error) { return Refuse(entry, "acl", "unreadable", path + ": could not read the ACL: " + error.Message); }
        catch (System.Security.SecurityException error) { return Refuse(entry, "acl", "unreadable", path + ": could not read the ACL: " + error.Message); }
        catch (FileNotFoundException error) { return Refuse(entry, "acl", "missing", error.FileName ?? path); }
        catch (IOException error) { return Refuse(entry, "acl", "reparse", path + ": " + error.Message); }
        entry.observedAcl = AclJson(security, readDirectory);
        string owner = security.GetOwner(typeof(SecurityIdentifier)).Value;
        // A foreign owner is refused before anything else: this batch never takes ownership.
        // `state-post` never writes and judges the finished boundary: an owner outside this account is then a boundary
        // violation (`foreign-access`), not a "someone else owns it" note. The pre batch keeps `foreign-owner`, because
        // there the owner is the precondition for the write it would otherwise perform.
        if (!string.Equals(owner, current, StringComparison.OrdinalIgnoreCase))
            return Refuse(entry, "owner", ownerIsBoundary ? "foreign-access" : "foreign-owner",
                path + " is owned by " + owner + ", not by the current user " + current);
        // A deny rule is a refusal for every entry, explicit or inherited: this batch never narrows one away.
        string deny = DenySid(security);
        if (deny != null) return Refuse(entry, "acl", "foreign-access", path + " is denied access: " + deny);
        // A pre entry that is narrowable is not refused here: the batch may narrow it, and the two readbacks after that
        // write are what prove the boundary. `requireProtected` therefore only asks that the entry is owned by this
        // account with no deny, which is the write precondition. `state-post` enforces the finished boundary separately,
        // because post never writes and so has no readback to fall back on.
        string boundary = requireProtected ? (entry.observedAcl.IndexOf("\"protected\":true", StringComparison.Ordinal) < 0
            ? "its DACL still inherits from the parent directory" : null) : null;
        if (boundary != null && !wantDirectory) return Refuse(entry, "acl", "foreign-access", path + " is outside the access boundary: " + boundary);
        entry.status = "verified";
        return entry;
    }

    /**
     * The SID of a deny rule this process can still read, or null when it cannot read the DACL at all. It answers the one
     * question an identity failure raises: whether the entry is nevertheless visibly closed to this account. The ACL is
     * handed back as JSON so the entry can report what it really read.
     */
    static string DenySidIfReadable(string path, out string aclJson)
    {
        aclJson = null;
        FileSystemSecurity security;
        bool directory;
        try { security = ReadSecurity(path, out directory); }
        catch { return null; }
        aclJson = AclJson(security, directory);
        return DenySid(security);
    }

    static StateEntry Refuse(StateEntry entry, string step, string code, string detail)
    {
        entry.status = "rejected";
        entry.errorStep = step;
        entry.errorCode = code;
        entry.errorDetail = detail;
        return entry;
    }

    /** How many links an identity answer reports, so a second name at the same file is refused without another call. */
    static int LinkCount(string identity)
    {
        int at = identity.IndexOf("\"nlink\":", StringComparison.Ordinal);
        if (at < 0) return 0;
        int start = at + "\"nlink\":".Length;
        int end = start;
        while (end < identity.Length && identity[end] >= '0' && identity[end] <= '9') end++;
        int value;
        return int.TryParse(identity.Substring(start, end - start), out value) ? value : 0;
    }

    /** The SID of any deny rule on the entry, or null when there is none. */
    static string DenySid(FileSystemSecurity security)
    {
        foreach (FileSystemAccessRule rule in Rules(security))
            if (rule.AccessControlType != AccessControlType.Allow) return rule.IdentityReference.Value;
        return null;
    }

    /**
     * Marks a root this batch observed but could not finish: its real identity and ACL stay in the table, it has no error,
     * no write and no readback, and it is `not-applied` so no caller can read it as a verified boundary. This is the state
     * a root is in when a child refused first — the pre-write observation is real, the protection is not done.
     */
    static void RootNotApplied(StateEntry entry)
    {
        entry.status = "not-applied";
        entry.protectionApplied = false;
        entry.firstReadbackAcl = null;
        entry.readbackAcl = null;
        entry.errorStep = null;
        entry.errorCode = null;
        entry.errorDetail = null;
    }

    /**
     * Narrows the root and takes the two real post-write samples the contract requires. A write the OS does not confirm,
     * or a readback that fails, leaves `protectionApplied` at what really happened and names the step, so "never written"
     * and "written but not verifiable" are never confused, and a clean second sample cannot cover a failed first one.
     */
    static void ProtectRoot(StateEntry root, string current)
    {
        if (root.refused || BoundaryProblem(root.observedAcl, current, true) == null) return;
        try
        {
            Directory.SetAccessControl(root.path, (DirectorySecurity)RestrictedSecurity(current, true));
            root.protectionApplied = true;
        }
        catch (UnauthorizedAccessException error) { Refuse(root, "protect", "failed", root.path + ": could not protect: " + error.Message); return; }
        catch (System.Security.SecurityException error) { Refuse(root, "protect", "failed", root.path + ": could not protect: " + error.Message); return; }
        string first = null;
        string second = null;
        string firstProblem = null;
        string secondProblem = null;
        bool directory;
        // Two independent OS reads. Each read keeps its own outcome: a failure of the second read must not erase what the
        // first one actually said.
        try { first = AclJson(ReadSecurity(root.path, out directory), true); }
        catch (Exception error) { firstProblem = root.path + ": could not read the ACL: " + error.Message; }
        try { second = AclJson(ReadSecurity(root.path, out directory), true); }
        catch (Exception error) { secondProblem = root.path + ": could not read the ACL: " + error.Message; }
        root.firstReadbackAcl = first;
        root.readbackAcl = second;
        // The first sample decides whenever it was read: not obtained is `unreadable`, obtained but outside the boundary is
        // `unprotected`. Only when the first read itself failed does the first failure become the primary diagnosis.
        if (first == null) { Refuse(root, "readback", "unreadable", firstProblem); return; }
        string leftFirst = BoundaryProblem(first, current, true);
        if (leftFirst != null)
        {
            Refuse(root, "readback", "unprotected", root.path + ": the first readback is outside the access boundary: " + leftFirst);
            return;
        }
        if (second == null) { Refuse(root, "readback", "unreadable", secondProblem); return; }
        string leftSecond = BoundaryProblem(second, current, true);
        if (leftSecond != null)
            Refuse(root, "readback", "unprotected", root.path + ": the second readback is outside the access boundary: " + leftSecond);
    }

    /**
     * The boundary rule on an ACL this batch itself read, applied to the reported JSON so the observation and both
     * readbacks go through one code path. It mirrors `boundaryProblem` in `src/infra/windows.ts`.
     */
    static string BoundaryProblem(string aclJson, string current, bool requireProtected)
    {
        if (aclJson == null) return "it was not read";
        string owner = JsonField(aclJson, "\"owner\":");
        if (owner == null || !string.Equals(owner, current, StringComparison.OrdinalIgnoreCase)) return "it is owned by " + (owner ?? "an unknown owner");
        if (requireProtected && aclJson.IndexOf("\"protected\":true", StringComparison.Ordinal) < 0) return "its DACL still inherits from the parent directory";
        int acesAt = aclJson.IndexOf("\"aces\":[", StringComparison.Ordinal);
        if (acesAt < 0) return "it has no access rules";
        bool sawUser = false;
        string tail = aclJson.Substring(acesAt + "\"aces\":[".Length);
        string[] pieces = tail.Split(new char[] { '{' });
        for (int index = 0; index < pieces.Length; index++)
        {
            int end = pieces[index].IndexOf('}');
            if (end < 0) continue;
            string rule = pieces[index].Substring(0, end);
            string sid = JsonField(rule, "\"sid\":");
            if (sid == null) continue;
            if (rule.IndexOf("\"type\":\"allow\"", StringComparison.Ordinal) < 0) return sid + " is denied access";
            if (!string.Equals(sid, current, StringComparison.OrdinalIgnoreCase) && sid != SYSTEM) return sid + " has access";
            if (string.Equals(sid, current, StringComparison.OrdinalIgnoreCase)) sawUser = true;
        }
        return sawUser ? null : "the current account has no access rule";
    }

    /** The string value of a `"name":"..."` field in an answer this file itself wrote. */
    static string JsonField(string json, string prefix)
    {
        int at = json.IndexOf(prefix, StringComparison.Ordinal);
        if (at < 0) return null;
        int start = at + prefix.Length;
        if (start >= json.Length || json[start] != '"') return null;
        StringBuilder value = new StringBuilder();
        for (int index = start + 1; index < json.Length; index++)
        {
            char character = json[index];
            if (character == '\\' && index + 1 < json.Length) { value.Append(json[index + 1]); index++; continue; }
            if (character == '"') return value.ToString();
            value.Append(character);
        }
        return null;
    }

    /** The protected DACL template, so the single `protect` action and this batch cannot diverge. */
    static FileSystemSecurity RestrictedSecurity(string current, bool directory)
    {
        SecurityIdentifier user = new SecurityIdentifier(current);
        SecurityIdentifier system = new SecurityIdentifier(SYSTEM);
        FileSystemSecurity restricted = directory ? (FileSystemSecurity)new DirectorySecurity() : (FileSystemSecurity)new FileSecurity();
        restricted.SetAccessRuleProtection(true, false);
        if (directory)
        {
            InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
            restricted.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            restricted.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        }
        else
        {
            restricted.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, AccessControlType.Allow));
            restricted.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, AccessControlType.Allow));
        }
        return restricted;
    }

    /**
     * Narrows one managed child this account owns whose DACL still leaves the boundary through an explicit rule, and takes
     * the same two real readbacks the root gets. A child whose widening is only inherited is left alone: the root's
     * protected DACL is what governs what it inherits, and writing a child that is merely inheriting would be a change
     * the boundary never asked for. Both "never written" and "written but not verifiable" stay distinguishable.
     */
    static void ProtectChild(StateEntry child, string current)
    {
        if (child.refused || BoundaryProblem(child.observedAcl, current, false) == null) return;
        bool explicitWidening = false;
        string tail = child.observedAcl == null ? "" : child.observedAcl;
        int acesAt = tail.IndexOf("\"aces\":[", StringComparison.Ordinal);
        if (acesAt >= 0)
        {
            string[] pieces = tail.Substring(acesAt + "\"aces\":[".Length).Split(new char[] { '{' });
            for (int index = 0; index < pieces.Length; index++)
            {
                int end = pieces[index].IndexOf('}');
                if (end < 0) continue;
                string rule = pieces[index].Substring(0, end);
                string sid = JsonField(rule, "\"sid\":");
                if (sid == null || string.Equals(sid, current, StringComparison.OrdinalIgnoreCase) || sid == SYSTEM) continue;
                if (rule.IndexOf("\"inherited\":true", StringComparison.Ordinal) < 0) explicitWidening = true;
            }
        }
        if (!explicitWidening)
        {
            // The entry is still outside the boundary but this batch cannot narrow it: it carries no explicit rule of its
            // own, so what leaves the boundary arrived by inheritance from something this batch did not write. Silently
            // returning would report nothing while the entry stays outside, which is exactly the "not disposed of yet
            // reported verified" failure. It is refused instead, with the boundary reason, by the final judgement below.
            Refuse(child, "reobserve", "foreign-access", child.path + " is outside the access boundary: "
                + BoundaryProblem(child.observedAcl, current, false));
            return;
        }
        // An explicit deny was already refused before this point; only allow rules reach a rewrite.
        // The template follows the target's real type. `runtime.lock` is a directory; a file template applied to it (or
        // the reverse) would either fail or write inheritance flags that do not describe the object it was given.
        bool childIsDirectory = child.observedIdentity != null
            && child.observedIdentity.IndexOf("\"directory\":true", StringComparison.Ordinal) >= 0;
        try
        {
            FileSystemSecurity restricted = RestrictedSecurity(current, childIsDirectory);
            if (childIsDirectory) Directory.SetAccessControl(child.path, (DirectorySecurity)restricted);
            else File.SetAccessControl(child.path, (FileSecurity)restricted);
            child.protectionApplied = true;
        }
        catch (UnauthorizedAccessException error) { Refuse(child, "protect", "failed", child.path + ": could not protect: " + error.Message); return; }
        catch (System.Security.SecurityException error) { Refuse(child, "protect", "failed", child.path + ": could not protect: " + error.Message); return; }
        string first = null;
        string second = null;
        string firstProblem = null;
        string secondProblem = null;
        bool directory;
        // As on the root: each read keeps its own outcome, and the first sample's actual state outranks a later read failure.
        try { first = AclJson(ReadSecurity(child.path, out directory), directory); }
        catch (Exception error) { firstProblem = child.path + ": could not read the ACL: " + error.Message; }
        try { second = AclJson(ReadSecurity(child.path, out directory), directory); }
        catch (Exception error) { secondProblem = child.path + ": could not read the ACL: " + error.Message; }
        child.firstReadbackAcl = first;
        child.readbackAcl = second;
        if (first == null) { Refuse(child, "readback", "unreadable", firstProblem); return; }
        string leftFirst = BoundaryProblem(first, current, true);
        if (leftFirst != null) { Refuse(child, "readback", "unprotected", child.path + ": the first readback is outside the access boundary: " + leftFirst); return; }
        if (second == null) { Refuse(child, "readback", "unreadable", secondProblem); return; }
        string leftSecond = BoundaryProblem(second, current, true);
        if (leftSecond != null) Refuse(child, "readback", "unprotected", child.path + ": the second readback is outside the access boundary: " + leftSecond);
    }

    /**
     * After a root write, a child is judged again from a fresh observation of its identity and its ACL — not from the
     * pre-write sample, and not from an ACL read alone. A child that was absent before the write is observed here too, so
     * a name the write's new inheritance now covers is judged on what it is rather than on a stale absence. A child this
     * batch already refused is never passed to this method: its refusal stands.
     */
    static void Reobserve(StateEntry child, string current, bool wantDirectory)
    {
        // A child this batch already saw as present may not silently become absent. A fresh observation that now reports
        // an absence is refused: the entry existed moments ago inside a directory this batch just wrote, and "it is gone"
        // is not something this batch can account for, so it must not be accepted as `missing-allowed`.
        bool seenPresent = child.observedIdentity != null && child.observedIdentity.IndexOf("\"exists\":true", StringComparison.Ordinal) >= 0;
        StateEntry fresh = ObserveEntry(child.path, current, wantDirectory, true, false, false);
        if (seenPresent && fresh.missingAllowed)
        {
            Refuse(child, "reobserve", "missing", child.path + " was present before the root write and cannot be found after it");
            return;
        }
        if (seenPresent && fresh.refused && fresh.errorCode == "missing")
        {
            Refuse(child, "reobserve", "missing", child.path + " was present before the root write and cannot be found after it");
            return;
        }
        // Everything the fresh observation found replaces the stale one, including a refusal it discovers now.
        child.status = fresh.status;
        child.observedIdentity = fresh.observedIdentity;
        child.observedAcl = fresh.observedAcl;
        child.errorStep = fresh.errorStep;
        child.errorCode = fresh.errorCode;
        child.errorDetail = fresh.errorDetail;
        // A write this batch made to the child stays a fact about it; `ObserveEntry` never sets this field.
    }

    /**
     * The contract's exit mapping, from the refusing entry: a readback after a real write is 5, an entry this process
     * could not judge is 4, and a refusal the OS evidence supports is 3.
     */
    static int ExitForCode(StateEntry entry)
    {
        if (entry.errorStep == "readback") return 5;
        if (entry.errorCode == "failed" || entry.errorCode == "unreadable") return 4;
        return 3;
    }

    static int Protect(string path)
    {
        bool directory;
        FileSystemSecurity security;
        try { security = ReadSecurity(path, out directory); }
        catch (FileNotFoundException error) { return Fail(3, "missing", error.FileName ?? path); }
        catch (IOException error) { return Fail(3, "reparse", path + ": " + error.Message); }

        string current = CurrentSid();
        string owner = security.GetOwner(typeof(SecurityIdentifier)).Value;
        if (!string.Equals(owner, current, StringComparison.OrdinalIgnoreCase))
            return Fail(3, "foreign-owner", path + " is owned by " + owner + ", not by the current user " + current);

        SecurityIdentifier user = new SecurityIdentifier(current);
        SecurityIdentifier system = new SecurityIdentifier(SYSTEM);
        FileSystemSecurity restricted = directory ? (FileSystemSecurity)new DirectorySecurity() : (FileSystemSecurity)new FileSecurity();
        restricted.SetAccessRuleProtection(true, false);
        if (directory)
        {
            InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
            restricted.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            restricted.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(path, (DirectorySecurity)restricted);
        }
        else
        {
            restricted.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, AccessControlType.Allow));
            restricted.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, AccessControlType.Allow));
            File.SetAccessControl(path, (FileSecurity)restricted);
        }

        bool readDirectory;
        FileSystemSecurity readBack = ReadSecurity(path, out readDirectory);
        string problem = Check(readBack, readDirectory, current);
        if (problem != null) return Fail(5, "verify-failed", path + ": " + problem);
        Console.WriteLine(AclJson(readBack, readDirectory));
        return 0;
    }

    // The boundary the bridge writes must read back as exactly one owner and only allow rules for it and SYSTEM.
    static string Check(FileSystemSecurity security, bool directory, string current)
    {
        string owner = security.GetOwner(typeof(SecurityIdentifier)).Value;
        if (!string.Equals(owner, current, StringComparison.OrdinalIgnoreCase)) return "owner is " + owner;
        if (!security.AreAccessRulesProtected) return "the DACL is not protected";
        return CheckAccess(security, current);
    }

    /**
     * The access half of the boundary: only allow rules for the current account and SYSTEM, at least one for this
     * account. A deny rule is a refusal rather than a narrowing to undo, and so is any other principal's rule, inherited
     * or explicit: the launcher reads the DACL at start because a widening after the writer's check is invisible to it.
     */
    static string CheckBoundary(FileSystemSecurity security, string current, bool requireProtected)
    {
        if (requireProtected && !security.AreAccessRulesProtected) return "the DACL is not protected";
        return CheckAccess(security, current);
    }

    static string CheckAccess(FileSystemSecurity security, string current)
    {
        bool sawUser = false;
        foreach (FileSystemAccessRule rule in Rules(security))
        {
            if (rule.AccessControlType != AccessControlType.Allow) return "a deny rule remains for " + rule.IdentityReference.Value;
            string sid = rule.IdentityReference.Value;
            if (!string.Equals(sid, current, StringComparison.OrdinalIgnoreCase) && sid != SYSTEM) return "access remains for " + sid;
            if (string.Equals(sid, current, StringComparison.OrdinalIgnoreCase)) sawUser = true;
        }
        if (!sawUser) return "the current user has no access rule";
        return null;
    }

    static string Json(string value)
    {
        StringBuilder json = new StringBuilder("\"");
        foreach (char character in value)
        {
            switch (character)
            {
                case '"': json.Append("\\\""); break;
                case '\\': json.Append("\\\\"); break;
                case '\b': json.Append("\\b"); break;
                case '\f': json.Append("\\f"); break;
                case '\n': json.Append("\\n"); break;
                case '\r': json.Append("\\r"); break;
                case '\t': json.Append("\\t"); break;
                default:
                    if (character < ' ') json.Append("\\u" + ((int)character).ToString("x4"));
                    else json.Append(character);
                    break;
            }
        }
        json.Append("\"");
        return json.ToString();
    }

    static int Fail(int code, string error, string detail)
    {
        Console.Error.WriteLine("{\"error\":" + Json(error) + ",\"detail\":" + Json(detail) + "}");
        return code;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // The service operations: the operating-system primitives a local service manager needs and JavaScript cannot hold.
    // One subcommand family, one bridge, so the entry point composes facts instead of owning process control.
    // ---------------------------------------------------------------------------------------------------------------

    const uint FILE_SHARE_NONE = 0;
    const uint FILE_SHARE_READ_SERVICE = 0x1;
    const uint GENERIC_WRITE_SERVICE = 0x40000000;
    const uint GENERIC_READ_WRITE = 0xC0000000;
    const uint OPEN_ALWAYS = 4;
    const uint FILE_ATTRIBUTE_NORMAL_ENTRY = 0x80;
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint CREATE_NEW_PROCESS_GROUP = 0x00000200;
    const uint DETACHED_PROCESS = 0x00000008;
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const int JobObjectExtendedLimitInformation = 9;
    const int SW_HIDE = 0;
    const uint WAIT_TIMEOUT_CODE = 258;
    const uint PROCESS_QUERY_LIMITED_INFORMATION_SERVICE = 0x1000;
    const uint PROCESS_SYNCHRONIZE_SERVICE = 0x00100000;
    const uint PROCESS_TERMINATE_SERVICE = 0x0001;
    const uint ERROR_SHARING_VIOLATION = 32;
    const uint ERROR_LOCK_VIOLATION = 33;
    const uint ERROR_MORE_DATA = 234;

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_ATTRIBUTES_SERVICE
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public bool bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX_SERVICE
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS_SERVICE
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BASIC_LIMIT_SERVICE
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct EXTENDED_LIMIT_SERVICE
    {
        public BASIC_LIMIT_SERVICE BasicLimitInformation;
        public IO_COUNTERS_SERVICE IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_BASIC_INFORMATION_SERVICE
    {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2_0;
        public IntPtr Reserved2_1;
        public IntPtr UniqueProcessId;
        public IntPtr InheritedFromUniqueProcessId;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length, out uint returned);

    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr readPipe, out IntPtr writePipe, IntPtr attributes, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AllocConsole();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AttachConsole(uint processId);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll", SetLastError = true)] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint GetConsoleProcessList(uint[] list, uint count);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GenerateConsoleCtrlEvent(uint eventId, uint group);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleCtrlHandler(ConsoleEventRoutine handler, bool add);
    delegate bool ConsoleEventRoutine(uint type);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, byte[] name, ref uint size);
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, out PROCESS_BASIC_INFORMATION_SERVICE info, int length, out int returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "CreateProcessW", CharSet = CharSet.Unicode)]
    static extern bool CreateProcessWEx(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes,
        bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory, ref STARTUPINFOEX_SERVICE startup, out PROCESS_INFORMATION process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern int GetLastError();

    /** The attribute number that limits inherited handles to an explicit list. */
    static readonly IntPtr HANDLE_LIST_SERVICE = new IntPtr(0x00020002);

    /** A segment is rotated before it would pass this many bytes; the bound is the one the entry point documents. */
    const long LOG_SEGMENT_LIMIT = 10 * 1024 * 1024;
    const uint HANDLE_FLAG_INHERIT = 0x00000001;
    const uint ERROR_INVALID_HANDLE = 6;

    /**
     * The service subcommand family. Each answer is one JSON object on stdout; a refusal is `{"error":…,"detail":…}` on
     * stderr with a non-zero code, so the caller never has to interpret prose.
     */
    static int Service(string[] args)
    {
        if (args.Length == 3 && args[1] == "lock") return ServiceLock(args);
        if (args.Length == 4 && args[1] == "hold") return ServiceHold(args);
        if (args.Length >= 3 && args[1] == "describe") return ServiceDescribe(args);
        if (args.Length >= 3 && args[1] == "describe-many") return ServiceDescribeMany(args);
        if (args.Length >= 3 && args[1] == "instances") return ServiceInstances(args);
        if (args.Length >= 3 && args[1] == "supervise") return ServiceSupervise(args);
        if (args.Length == 3 && args[1] == "spawn") return ServiceSpawn(args);
        if (args.Length == 4 && args[1] == "signal") return ServiceSignal(args);
        if (args.Length == 3 && args[1] == "alive") return ServiceAlive(args);
        Console.Error.WriteLine("usage: superagent-bridge.exe service lock <file> | hold <file> <seconds> |"
            + " describe <pid> | describe-many <pid>... | instances <controlDir> <profile> | supervise <spec.json> |"
            + " spawn <spec.json> | signal <pid> <group> | alive <pid>");
        return 2;
    }

    /**
     * Starts one supervisor as a genuinely detached image and answers as soon as the OS has its pid. A caller cannot get
     * this with its own spawn: started from a console, the supervisor would inherit that console and `AllocConsole` would
     * fail, which is exactly the shape the stop path must refuse. The handle list keeps this process's stdout open only
     * for the brief before the supervisor detaches; the supervisor's own report is the channel that matters after that.
     */
    static int ServiceSpawn(string[] args)
    {
        // The image is this executable: one reviewed bridge, never a second one.
        string self = System.Reflection.Assembly.GetExecutingAssembly().Location;
        string commandLine;
        string problem = CommandLine(new[] { self, "service", "supervise", args[2] }, out commandLine);
        if (problem != null) return Fail(2, "argument", problem);
        PROCESS_INFORMATION process;
        try
        {
            // DETACHED_PROCESS gives the child no console at all, so its own AllocConsole succeeds and the console it
            // then owns contains no process but itself until the target joins it.
            process = CreateDetached(self, commandLine, DETACHED_PROCESS);
        }
        catch (Exception error) { return Fail(4, "start", error.Message); }
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
        Console.WriteLine("{\"supervisor\":" + process.dwProcessId + "}");
        return 0;
    }

    /** Creates one detached image with no inherited standard handles, so a caller's console cannot reach it. */
    static PROCESS_INFORMATION CreateDetached(string application, string commandLine, uint flags)
    {
        STARTUPINFOEX_SERVICE startup = new STARTUPINFOEX_SERVICE();
        startup.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX_SERVICE));
        startup.StartupInfo.dwFlags = (int)STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = new IntPtr(-1);
        startup.StartupInfo.hStdOutput = new IntPtr(-1);
        startup.StartupInfo.hStdError = new IntPtr(-1);
        PROCESS_INFORMATION process;
        if (!CreateProcessWEx(application, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, false,
            flags | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, null, ref startup, out process))
            throw new IOException("CreateProcessW failed for " + application + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
        return process;
    }

    /**
     * Takes the profile's operation lock for the lifetime of this process and reports whether it was taken. The handle is
     * exclusive (`FileShare.None`), so a second control process is refused by the OS immediately instead of queueing, and
     * the OS releases it when this process exits for any reason. An existing file is not a lock: the handle is what counts,
     * so a leftover file after a crash is neither deleted nor treated as held.
     *
     * The handle is then judged as the entry itself, not just as a name: a reparse point or a second link would make this
     * lock a lock on a file somewhere else, and a directory or a file owned by another principal is not this profile's
     * lock. Such an entry is closed and refused before the holder reports `held`, so a caller never believes it owns a
     * boundary it does not.
     */
    static int ServiceLock(string[] args)
    {
        IntPtr handle;
        int error;
        string problem = OpenOperationLock(args[2], out handle, out error);
        if (problem != null)
        {
            if (error == (int)ERROR_SHARING_VIOLATION || error == (int)ERROR_LOCK_VIOLATION)
                return Fail(1, "busy", "another control operation holds " + args[2]);
            return Fail(error == 0 ? 3 : 4, error == 0 ? "lock-entry" : "open-failed", problem);
        }
        Console.WriteLine("{\"held\":true,\"pid\":" + Process.GetCurrentProcess().Id + "}");
        // Hold until the caller closes stdin: the pipe's end of file is the operation's lifetime, and the OS closes the
        // handle with this process either way.
        using (Stream input = Console.OpenStandardInput()) { byte[] buffer = new byte[256]; while (input.Read(buffer, 0, buffer.Length) > 0) { } }
        CloseHandle(handle);
        return 0;
    }

    /** Holds a lock for a fixed number of seconds; a test fixture's stand-in for a long control operation. */
    static int ServiceHold(string[] args)
    {
        IntPtr handle;
        int error;
        string problem = OpenOperationLock(args[2], out handle, out error);
        if (problem != null)
        {
            if (error == (int)ERROR_SHARING_VIOLATION || error == (int)ERROR_LOCK_VIOLATION)
                return Fail(1, "busy", "another control operation holds " + args[2]);
            return Fail(error == 0 ? 3 : 4, error == 0 ? "lock-entry" : "open-failed", problem);
        }
        Console.WriteLine("{\"held\":true,\"pid\":" + Process.GetCurrentProcess().Id + "}");
        Console.Out.Flush();
        double seconds = double.Parse(args[3], CultureInfo.InvariantCulture);
        Thread.Sleep((int)(seconds * 1000));
        CloseHandle(handle);
        return 0;
    }

    /**
     * Opens the operation lock exclusively and proves the entry is a lock this profile may hold: a plain file this account
     * owns, with one link and no reparse point, and not a directory. An entry that does not exist is created by the open
     * itself, which is the one case where there is nothing yet to judge.
     *
     * The exclusive handle is opened *on the entry*, with `FILE_FLAG_OPEN_REPARSE_POINT`: a link is then held and judged as
     * the link, never as its target, so no lock can be taken on a file somewhere else and no reparse point can hide behind
     * the handle's own attributes. `FILE_FLAG_BACKUP_SEMANTICS` lets a directory be opened so it can be refused by name
     * rather than by an access error. A foreign entry is closed rather than used, and the reason is returned with `error == 0`.
     */
    static string OpenOperationLock(string path, out IntPtr handle, out int error)
    {
        handle = IntPtr.Zero;
        error = 0;
        // A name that already exists as a directory or a link is refused before it is opened: an exclusive open of a
        // directory is an access error, and a link must be named as the link rather than discovered later from a handle
        // whose attributes may already describe its target.
        uint attributes = GetFileAttributesW(path);
        if (attributes != INVALID_FILE_ATTRIBUTES)
        {
            // Reparse first: a directory junction carries both attributes, and it is the link that makes it unusable,
            // not the fact that its target happens to be a directory.
            if ((attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
                return "the operation lock " + path + " is a reparse point";
            if ((attributes & FILE_ATTRIBUTE_DIRECTORY) != 0)
                return "the operation lock " + path + " is a directory";
        }
        handle = CreateFileW(path, GENERIC_READ_WRITE, FILE_SHARE_NONE, IntPtr.Zero, OPEN_ALWAYS,
            FILE_ATTRIBUTE_NORMAL_ENTRY | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, IntPtr.Zero);
        error = 0;
        if (handle == new IntPtr(-1))
        {
            // A failed open is a failure with its reason; it is never reported as a taken lock.
            error = Marshal.GetLastWin32Error();
            return "cannot open " + path + ": " + new Win32Exception(error).Message;
        }
        try
        {
            FILE_INFO info;
            if (!GetFileInformationByHandle(handle, out info))
            {
                error = Marshal.GetLastWin32Error();
                CloseHandle(handle); handle = IntPtr.Zero;
                return "the operation lock " + path + " has no readable identity: " + new Win32Exception(error).Message;
            }
            if ((info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0)
            {
                CloseHandle(handle); handle = IntPtr.Zero;
                return "the operation lock " + path + " is a directory";
            }
            if ((info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
            {
                CloseHandle(handle); handle = IntPtr.Zero;
                return "the operation lock " + path + " is a reparse point";
            }
            if (info.NumberOfLinks != 1)
            {
                CloseHandle(handle); handle = IntPtr.Zero;
                return "the operation lock " + path + " has " + info.NumberOfLinks + " links";
            }
            // The owner is read from the exclusive handle itself, not from the path: a second open of the path would have
            // to share this handle, and the handle's security descriptor is the one this process actually holds.
            string owner = OwnerOfHandle(handle);
            string current = CurrentSid();
            if (owner == null)
            {
                CloseHandle(handle); handle = IntPtr.Zero;
                return "the operation lock " + path + " has no readable owner";
            }
            if (!string.Equals(owner, current, StringComparison.OrdinalIgnoreCase))
            {
                CloseHandle(handle); handle = IntPtr.Zero;
                return "the operation lock " + path + " is owned by " + owner + ", not by the current user " + current;
            }
            return null;
        }
        catch (Exception failure)
        {
            CloseHandle(handle); handle = IntPtr.Zero;
            return "the operation lock " + path + " cannot be judged: " + failure.Message;
        }
    }

    /**
     * One process's identity as the OS reports it: pid, creation time, executable path, the file identity of that image,
     * the parent pid, and whether the process can be queried at all. A pid reused by another program differs in creation
     * time or executable, which is exactly what a caller compares before signalling. Nothing here is inferred from a name.
     */
    static int ServiceDescribe(string[] args)
    {
        uint pid;
        if (!uint.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid == 0)
            return Fail(2, "argument", "describe needs a positive process id");
        string answer, error, detail;
        if (!DescribeJson(pid, out answer, out error, out detail)) return Fail(1, error, detail);
        Console.WriteLine(answer);
        return 0;
    }

    /**
     * The same identity answer for several pids in one process, so a caller that verifies a set of processes at one
     * moment does not pay one process start per pid. The answer is positional: `entries` holds one object per requested
     * pid, in the order asked. A pid the OS might still have but this account cannot query is `unqueryable` inside its
     * own entry with the reason; it is never reported as `exists:false`, because that would let a caller read a refusal
     * as "gone" — the one mistake this whole family exists to prevent.
     */
    static int ServiceDescribeMany(string[] args)
    {
        StringBuilder json = new StringBuilder("{\"entries\":[");
        for (int index = 2; index < args.Length; index++)
        {
            uint pid;
            if (!uint.TryParse(args[index], NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid == 0)
                return Fail(2, "argument", "describe-many needs positive process ids");
            if (index > 2) json.Append(',');
            string answer, error, detail;
            if (DescribeJson(pid, out answer, out error, out detail)) json.Append(answer);
            else json.Append("{\"exists\":false,\"pid\":").Append(pid)
                .Append(",\"unqueryable\":true,\"detail\":").Append(Json(detail ?? error ?? "unqueryable")).Append('}');
        }
        json.Append("]}");
        Console.WriteLine(json.ToString());
        return 0;
    }

    /**
     * One process's answer as a caller sees it, or false with the reason it could not be read. A pid that no longer
     * exists is a fact, not a refusal; a pid that does exist but cannot be inspected is a refusal the caller must not
     * mistake for an ending.
     */
    static bool DescribeJson(uint pid, out string answer, out string error, out string detail)
    {
        answer = null; error = null; detail = null;
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE | PROCESS_SYNCHRONIZE_SERVICE, false, pid);
        if (process == IntPtr.Zero)
        {
            int openError = Marshal.GetLastWin32Error();
            if (openError == 87 || openError == 1168)
            {
                answer = "{\"exists\":false,\"pid\":" + pid + "}";
                return true;
            }
            error = "unqueryable";
            detail = "cannot query process " + pid + ": " + new Win32Exception(openError).Message;
            return false;
        }
        try
        {
            uint exit;
            if (!GetExitCodeProcess(process, out exit))
            {
                error = "unqueryable"; detail = "cannot read the exit code of " + pid; return false;
            }
            if (exit != STILL_ACTIVE)
            {
                answer = "{\"exists\":false,\"pid\":" + pid + ",\"exit\":" + exit + "}";
                return true;
            }

            long creation, exited, kernel, user;
            if (!GetProcessTimes(process, out creation, out exited, out kernel, out user))
            {
                error = "unqueryable"; detail = "cannot read the creation time of " + pid; return false;
            }
            // The buffer is a byte array: QueryFullProcessImageNameW writes UTF-16 into it, and a StringBuilder argument
            // is marshalled with char semantics that the byte size does not match.
            byte[] image = new byte[32768];
            uint size = (uint)image.Length / 2;
            if (!QueryFullProcessImageNameW(process, 0, image, ref size))
            {
                error = "unqueryable";
                detail = "cannot read the image path of " + pid + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message;
                return false;
            }
            string path = Encoding.Unicode.GetString(image, 0, (int)size * 2);

            PROCESS_BASIC_INFORMATION_SERVICE basic;
            int returned;
            uint parent = 0;
            if (NtQueryInformationProcess(process, 0, out basic, Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION_SERVICE)), out returned) == 0)
                parent = (uint)basic.InheritedFromUniqueProcessId.ToInt64();

            string identity = IdentityOf(path);
            // The creation time is a FILETIME tick count of about 1.3e17, which a JavaScript number cannot hold exactly;
            // it is written as a string so a caller compares the same digits the OS reported instead of a rounded value.
            answer = "{\"exists\":true,\"pid\":" + pid + ",\"creation\":" + Json(creation.ToString(CultureInfo.InvariantCulture)) + ",\"exe\":" + Json(path)
                + ",\"identity\":" + (identity == null ? "null" : Json(identity)) + ",\"parent\":" + parent + "}";
            return true;
        }
        finally { CloseHandle(process); }
    }

    /**
     * The live service instances for one profile, as recorded plus as found. The record is not trusted on its own: the
     * pid is described now, and it counts as an instance only when the OS still has that process. A record naming a
     * process this account may not query is reported as `unverifiable` rather than silently dropped or counted.
     *
     * `found` comes from this profile's own control directory: every supervisor it started left a specification and a
     * report naming the target it created. A target counts only while its supervisor runs and its parent is that
     * supervisor, so a pid reused after the pair ended is never listed. Nothing is scanned by image or command name.
     */
    static int ServiceInstances(string[] args)
    {
        string controlDir = args[2];
        string profile = args[3];
        string recorded = null;
        string recordPath = Path.Combine(controlDir, "service.pid");
        try
        {
            if (File.Exists(recordPath))
            {
                // The record is a JSON object written by the entry point; an older plain number is still accepted, so a
                // state directory from an earlier build does not have to be deleted to be read.
                string text = File.ReadAllText(recordPath).Trim();
                if (text.StartsWith("{", StringComparison.Ordinal))
                {
                    JsonValue record;
                    if (JsonValue.Parse(text, out record) == null && record.kind == JsonKind.Object)
                        foreach (KeyValuePair<string, JsonValue> member in record.members)
                            if (member.Key == "pid" && member.Value.kind == JsonKind.Number)
                                recorded = ((long)member.Value.number).ToString(CultureInfo.InvariantCulture);
                }
                else recorded = text;
            }
        }
        catch (IOException) { recorded = null; }
        StringBuilder json = new StringBuilder("{\"profile\":" + Json(profile) + ",\"recorded\":");
        uint pid = 0;
        bool parses = recorded != null && uint.TryParse(recorded, NumberStyles.None, CultureInfo.InvariantCulture, out pid) && pid != 0;
        if (!parses) { json.Append("null,\"recordedPid\":null"); }
        else
        {
            // Read the record through the same description a caller would use, so an unqueryable pid is visible.
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE, false, pid);
            if (process == IntPtr.Zero)
            {
                int error = Marshal.GetLastWin32Error();
                json.Append(Json(recorded)).Append(",\"recordedPid\":").Append(pid)
                    .Append(",\"recordedExists\":false,\"recordedUnverifiable\":")
                    .Append(error != 87 && error != 1168 ? "true" : "false");
            }
            else
            {
                uint exit;
                GetExitCodeProcess(process, out exit);
                CloseHandle(process);
                json.Append(Json(recorded)).Append(",\"recordedPid\":").Append(pid)
                    .Append(",\"recordedExists\":").Append(exit == STILL_ACTIVE ? "true" : "false")
                    .Append(",\"recordedUnverifiable\":false");
            }
        }
        json.Append(",\"found\":").Append(FoundTests(controlDir)).Append('}');
        Console.WriteLine(json.ToString());
        return 0;
    }

    /** Live targets named by this profile's supervisor reports, each verified against the supervisor that still runs. */
    static string FoundTests(string controlDir)
    {
        StringBuilder list = new StringBuilder("[");
        string[] reports;
        try { reports = Directory.GetFiles(controlDir, "supervisor-*.jsonl"); }
        catch (IOException) { return "[]"; }
        catch (UnauthorizedAccessException) { return "[]"; }
        bool first = true;
        foreach (string report in reports)
        {
            uint supervisor, target;
            string supervisorCreation;
            // One unreadable or half-written report must not hide the other live instances: the scan is about what the
            // OS still has, so a report this call cannot parse is skipped instead of failing the whole listing.
            try
            {
                if (!SupervisedTarget(report, out supervisor, out target, out supervisorCreation)) continue;
                if (!StillRunning(supervisor) || !StillRunning(target)) continue;
                if (ParentOf(target) != supervisor) continue;
                // The report names the creation time its own writer had. A pid the OS has since reused has another one,
                // so a report left behind by a finished supervisor cannot resurrect an unrelated process as its target.
                if (supervisorCreation != null && CreationOf(supervisor) != supervisorCreation) continue;
            }
            catch (Exception) { continue; }
            if (!first) list.Append(',');
            first = false;
            list.Append("{\"supervisor\":").Append(supervisor).Append(",\"pid\":").Append(target).Append('}');
        }
        return list.Append(']').ToString();
    }

    /**
     * The last supervisor pid and target pid a report names, with the supervisor's own creation time when the report
     * carries one, or false when it never got that far. The creation time is a string in the report because a FILETIME
     * tick count does not fit a JavaScript number; a report from an older build has none and answers `null` here.
     */
    static bool SupervisedTarget(string report, out uint supervisor, out uint target, out string supervisorCreation)
    {
        supervisor = 0; target = 0; supervisorCreation = null;
        string text = ReadShared(report);
        if (text == null) return false;
        foreach (string line in text.Split('\n'))
        {
            if (line.Length == 0) continue;
            JsonValue value;
            if (JsonValue.Parse(line.Trim(), out value) != null || value.kind != JsonKind.Object) continue;
            // A report line carries nested values (`membersBefore` is an array); only the numbers and the creation string
            // this scan needs are read, and every other member is skipped regardless of its kind.
            foreach (KeyValuePair<string, JsonValue> member in value.members)
            {
                if (member.Key == "creation" && member.Value.kind == JsonKind.String) { supervisorCreation = member.Value.text; continue; }
                if (member.Value.kind != JsonKind.Number) continue;
                if (member.Key == "pid") supervisor = (uint)(long)member.Value.number;
                if (member.Key == "target") target = (uint)(long)member.Value.number;
            }
        }
        return supervisor != 0 && target != 0;
    }

    /** A live process's creation time in the same string form a report carries, or null when it cannot be read. */
    static string CreationOf(uint pid)
    {
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE, false, pid);
        if (process == IntPtr.Zero) return null;
        try
        {
            long creation, exited, kernel, user;
            if (!GetProcessTimes(process, out creation, out exited, out kernel, out user)) return null;
            return creation.ToString(CultureInfo.InvariantCulture);
        }
        finally { CloseHandle(process); }
    }

    /**
     * A supervisor report while its supervisor still writes it. The supervisor keeps the file open for writing, so a
     * reader that shares only `Read` is refused by the OS; this one shares read and write, which is what a live report
     * needs. A report that cannot be read is `null`, never an exception into the caller's listing.
     */
    static string ReadShared(string path)
    {
        try
        {
            using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (StreamReader text = new StreamReader(stream)) return text.ReadToEnd();
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    /** Whether the OS still has the process, measured by its exit code rather than by a name. */
    static bool StillRunning(uint pid)
    {
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE, false, pid);
        if (process == IntPtr.Zero) return false;
        try
        {
            uint exit;
            return GetExitCodeProcess(process, out exit) && exit == STILL_ACTIVE;
        }
        finally { CloseHandle(process); }
    }

    /** The parent pid the OS reports, or 0 when it cannot be read. */
    static uint ParentOf(uint pid)
    {
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE, false, pid);
        if (process == IntPtr.Zero) return 0;
        try
        {
            PROCESS_BASIC_INFORMATION_SERVICE basic;
            int returned;
            if (NtQueryInformationProcess(process, 0, out basic, Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION_SERVICE)), out returned) != 0)
                return 0;
            return (uint)basic.InheritedFromUniqueProcessId.ToInt64();
        }
        finally { CloseHandle(process); }
    }

    /**
     * The target's output, segmented as it arrives. The target writes into a pipe this supervisor owns; a reader thread
     * appends whole lines to the active segment and rotates at the size bound. Two consequences matter and are the reason
     * for a pipe rather than a file handle: a segment is never rewritten, and no line is cut by a rotation, because a
     * rotation happens between lines. Bytes are copied as they are — no decoding changes the target's output.
     *
     * A single line longer than the whole bound cannot satisfy both rules, so it is cut at the bound inside a fresh
     * segment and the loss is recorded with a marker line instead of hidden. Retention is per profile: this run's base
     * name and its `.N` continuations, newest twenty kept together. A segment this run wrote is deleted only while its
     * identity is still the one it had at creation; an earlier run's segment is deleted as a whole file only when its
     * identity is readable and its name is this profile's own — never followed through a reparse point or a second link.
     */
    sealed class LogSink
    {
        public const long Limit = LOG_SEGMENT_LIMIT;
        /** How much recent text the readiness check may search: the ready pattern is one short line at the start. */
        const int RecentChars = 65536;
        /** The newest segments one profile keeps, across runs: the same window the entry point prunes to. */
        const int KeepSegments = 20;

        readonly string basePath;
        readonly object gate = new object();
        readonly StringBuilder recent = new StringBuilder();
        readonly Dictionary<string, string> identities = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        // Readiness is a fact that happened, not a property of the latest bytes: a target may write the ready line and
        // then flood megabytes before the first poll, and the window above would no longer contain it.
        string readyPattern;
        bool sawReady;
        FileStream active;
        // Rotate increments before choosing a name, so the first rotation opens the base `.log`; later ones open `.N`.
        int index = -1;
        long size;

        LogSink(string basePath) { this.basePath = basePath; }

        /** Creates the pipe, starts the reader, and hands back the write end for the target's stdout and stderr. */
        public static LogSink Start(string basePath, out IntPtr write)
        {
            SECURITY_ATTRIBUTES_SERVICE attributes = new SECURITY_ATTRIBUTES_SERVICE();
            attributes.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES_SERVICE));
            attributes.bInheritHandle = true;
            IntPtr memory = Marshal.AllocHGlobal(attributes.nLength);
            IntPtr read;
            try
            {
                Marshal.StructureToPtr(attributes, memory, false);
                if (!CreatePipe(out read, out write, memory, 0))
                    throw new IOException("CreatePipe failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
            }
            finally { Marshal.FreeHGlobal(memory); }
            // The read end must not leak into the target: only the write end is in its explicit handle list.
            SetHandleInformation(read, HANDLE_FLAG_INHERIT, 0);
            LogSink sink = new LogSink(basePath);
            Thread pump = new Thread(() => sink.Pump(read));
            pump.IsBackground = true;
            pump.Name = "dsh-superagent-log";
            pump.Start();
            return sink;
        }

        /** Reads the pipe until every writer closed it, appending whole lines; the reader ends at end of stream. */
        void Pump(IntPtr read)
        {
            byte[] buffer = new byte[65536];
            List<byte> line = new List<byte>(4096);
            try
            {
                while (true)
                {
                    uint got;
                    if (!ReadFile(read, buffer, (uint)buffer.Length, out got, IntPtr.Zero) || got == 0) break;
                    for (uint at = 0; at < got; at++)
                    {
                        byte value = buffer[at];
                        line.Add(value);
                        // A rotation happens only here, between lines: the newline stays with the line it ends.
                        if (value == (byte)'\n') { Write(line); line.Clear(); }
                    }
                }
                // End of stream is not a rotation: the last bytes the target wrote are one complete final line.
                if (line.Count > 0) Write(line);
            }
            catch (Exception error) { Report(IntPtr.Zero, "{\"log\":\"reader-failed\",\"detail\":" + Json(error.Message) + "}"); }
            finally { CloseHandle(read); }
        }

        /** Appends one whole line to the active segment, rotating first when it would pass the bound. */
        void Write(List<byte> line)
        {
            byte[] bytes = line.ToArray();
            lock (gate)
            {
                try
                {
                    if (active == null || (size > 0 && size + bytes.Length > Limit)) Rotate();
                    if (bytes.Length > Limit)
                    {
                        // A line that alone exceeds a whole segment: cut it at the bound and say so in a marker line, so
                        // the segment bound and the whole-line rule both hold and the dropped bytes are not silent.
                        string marker = "[dsh-superagent: one log line exceeded " + Limit + " bytes; "
                            + (bytes.Length - (Limit - 128)) + " bytes dropped]\n";
                        byte[] markerBytes = Encoding.UTF8.GetBytes(marker);
                        int keep = (int)Math.Max(0, Limit - markerBytes.Length);
                        active.Write(bytes, 0, keep);
                        active.Write(markerBytes, 0, markerBytes.Length);
                        size += keep + markerBytes.Length;
                        Remember(Encoding.UTF8.GetString(bytes, 0, Math.Min(keep, bytes.Length)));
                        Remember(marker);
                        return;
                    }
                    active.Write(bytes, 0, bytes.Length);
                    // Flush per whole line, not per segment: a reader (a test, an operator, a monitor) must see what the
                    // target already printed while it still runs, exactly as the POSIX entry's appended file does. The
                    // cost is one buffer hand-off, not an fsync.
                    active.Flush();
                    size += bytes.Length;
                    Remember(Encoding.UTF8.GetString(bytes));
                }
                catch (IOException error)
                {
                    // The segment could not be written. The fact is reported once per failure rather than swallowed: the
                    // target keeps running, and a report that says nothing would read as a healthy log.
                    Report(IntPtr.Zero, "{\"log\":\"write-failed\",\"detail\":" + Json(error.Message) + "}");
                }
            }
        }

        /** Keeps the last RecentChars of text, which is all the readiness check needs and all it may hold. */
        void Remember(string text)
        {
            recent.Append(text);
            if (recent.Length > RecentChars) recent.Remove(0, recent.Length - RecentChars);
            if (!sawReady && readyPattern != null && recent.ToString().IndexOf(readyPattern, StringComparison.Ordinal) >= 0)
                sawReady = true;
        }

        /** The pattern that marks readiness; it is watched from now on, including bytes already written. */
        public void Watch(string pattern)
        {
            lock (gate)
            {
                readyPattern = pattern;
                if (pattern != null && recent.ToString().IndexOf(pattern, StringComparison.Ordinal) >= 0) sawReady = true;
            }
        }

        /** Opens the next segment, never reusing or overwriting a name someone else already made. */
        void Rotate()
        {
            if (active != null) { try { active.Flush(); active.Dispose(); } catch (IOException) { } active = null; }
            for (int attempt = 0; attempt < 100; attempt++)
            {
                index++;
                string path = index == 0 ? basePath : basePath + "." + index.ToString(CultureInfo.InvariantCulture);
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    // The entry point may have created the first segment empty, exactly as the POSIX entry touches its log
                    // before appending to it. That one empty file is adopted: adopting a zero-length file the same
                    // operation just made loses nothing. A name that already holds bytes is another writer's file, so it
                    // is skipped rather than appended to or overwritten.
                    if (index == 0 && File.Exists(path) && new FileInfo(path).Length == 0)
                        active = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.Read);
                    else
                        active = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read);
                    size = 0;
                    string identity = IdentityOf(path);
                    if (identity != null) identities[path] = identity;
                    Retain();
                    return;
                }
                catch (IOException) { active = null; }
            }
            // Every candidate name was taken: the bound cannot be honoured without overwriting someone else's file, so the
            // failure is reported and the caller's write is dropped rather than written into a foreign name.
            throw new IOException("no free log segment name at " + basePath);
        }

        /** Drops this run's oldest segments beyond KeepSegments, and only files still identical to what this run wrote. */
        void Retain()
        {
            // The window is per profile, not per run: a second start in the same directory must not see 40 segments just
            // because each run kept its own twenty. The candidates are this profile's own names only (a `.log` and its
            // `.N` continuations beside this run's base name), and each is deleted only after its identity is re-read and
            // still equals what this run wrote — the active segment and any file another writer replaced stay.
            string directory = Path.GetDirectoryName(basePath);
            string stem = Path.GetFileName(basePath);
            if (directory == null || stem == null) return;
            string pattern = stem + "*";
            List<KeyValuePair<string, DateTime>> candidates = new List<KeyValuePair<string, DateTime>>();
            try
            {
                foreach (string path in Directory.GetFiles(directory, pattern))
                {
                    if (!IsOwnSegmentName(path)) continue;
                    if (active != null && string.Equals(Path.GetFullPath(path), Path.GetFullPath(active.Name), StringComparison.OrdinalIgnoreCase)) continue;
                    try { candidates.Add(new KeyValuePair<string, DateTime>(path, File.GetLastWriteTimeUtc(path))); }
                    catch (IOException) { }
                }
            }
            catch (IOException) { }
            // Newest twenty survive, this run's own included; the older ones go only when their identity is known.
            candidates.Sort((left, right) => left.Value.CompareTo(right.Value));
            int surplus = candidates.Count - (KeepSegments - 1);
            for (int at = 0; at < surplus; at++)
            {
                string path = candidates[at].Key;
                string recorded;
                if (identities.TryGetValue(path, out recorded))
                {
                    // This run wrote it: delete only while the bytes on disk are still that same file.
                    if (string.Equals(IdentityOf(path), recorded, StringComparison.OrdinalIgnoreCase)) { try { File.Delete(path); } catch (IOException) { } }
                    identities.Remove(path);
                    continue;
                }
                // An earlier run's segment: it must be a plain single-link file of this profile's own naming, and it is
                // deleted as a whole file. A reparse point or a multiply-linked name is never followed or rewritten.
                string identity = IdentityOf(path);
                if (identity == null) continue;
                try { File.Delete(path); } catch (IOException) { }
            }
        }

        /** Whether a path is one of this run's segment names: the base `.log`, or that base plus `.N`. */
        bool IsOwnSegmentName(string path)
        {
            string name = Path.GetFileName(path);
            string own = Path.GetFileName(basePath);
            if (string.Equals(name, own, StringComparison.OrdinalIgnoreCase)) return true;
            if (!name.StartsWith(own + ".", StringComparison.OrdinalIgnoreCase)) return false;
            string suffix = name.Substring(own.Length + 1);
            int number;
            return int.TryParse(suffix, NumberStyles.None, CultureInfo.InvariantCulture, out number) && number > 0;
        }

        /** Whether the text written so far contains the readiness pattern. */
        public bool Ready(string pattern)
        {
            lock (gate) return sawReady || recent.ToString().IndexOf(pattern, StringComparison.Ordinal) >= 0;
        }

        /** Closes the active segment after the last byte the target wrote was appended. */
        public void Dispose()
        {
            lock (gate)
            {
                if (active == null) return;
                try { active.Flush(); active.Dispose(); } catch (IOException) { }
                active = null;
            }
        }
    }

    /**
     * The supervisor: owns a private console and its own job, starts the target suspended, joins it to the job, and only
     * then resumes it, so a target that could not be joined is never allowed to run unmanaged. It reports each step on
     * stdout as one JSON line, and on a stop request it verifies that every console member is its own, then broadcasts
     * CTRL_C_EVENT to that private console and waits for every Job member to end.
     *
     * Two measured facts shape this method. First, a process inherits an "ignore CTRL+C" attribute from its creator, and
     * that attribute suppresses CTRL_C_EVENT while leaving CTRL_BREAK_EVENT alone; left in place it makes a whole-console
     * Ctrl+C look undeliverable. It is cleared before the supervisor protects itself. Second, a custom handler is
     * per-process and not inherited, unlike SetConsoleCtrlHandler(NULL, TRUE), so the supervisor records-and-survives
     * without teaching the target to ignore the request this supervisor is responsible for delivering.
     *
     * The specification file is written by the entry point and read once: it names the fixed program, its argument array,
     * the log, the ready pattern, and the directories. No argument of this call chooses a program directly.
     */
    static int ServiceSupervise(string[] args)
    {
        ServiceSpec spec;
        string problem = ReadServiceSpec(args[2], out spec);
        if (problem != null) return Fail(2, "spec", problem);

        bool allocated = AllocConsole();
        // Clear the inherited ignore attribute before anything else: it is the only reason measured here that makes a
        // whole-console CTRL_C_EVENT succeed at the API and never arrive at a member.
        bool cleared = SetConsoleCtrlHandler(IntPtr.Zero, false);
        IntPtr window = GetConsoleWindow();
        if (window != IntPtr.Zero) ShowWindow(window, SW_HIDE);
        uint self = (uint)Process.GetCurrentProcess().Id;
        // Keep a handle of our own: AllocConsole may replace the inherited standard handles, so the report cannot assume
        // that stdout still points where the caller put it.
        IntPtr report = CreateFileW(spec.report, GENERIC_WRITE_SERVICE, FILE_SHARE_ALL, IntPtr.Zero, OPEN_ALWAYS,
            FILE_ATTRIBUTE_NORMAL_ENTRY, IntPtr.Zero);
        Report(report, "{\"allocated\":" + (allocated ? "true" : "false") + ",\"console\":"
            + (window != IntPtr.Zero ? "true" : "false") + ",\"inheritedIgnoreCleared\":" + (cleared ? "true" : "false")
            + ",\"pid\":" + self + ",\"creation\":" + Json(SelfCreation()) + ",\"membersBefore\":" + Pids(Members()) + "}");

        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return Fail(4, "job", "CreateJobObject failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
        EXTENDED_LIMIT_SERVICE limit = new EXTENDED_LIMIT_SERVICE();
        limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int limitSize = Marshal.SizeOf(typeof(EXTENDED_LIMIT_SERVICE));
        IntPtr buffer = Marshal.AllocHGlobal(limitSize);
        try
        {
            Marshal.StructureToPtr(limit, buffer, false);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, buffer, (uint)limitSize))
                return Fail(4, "job", "SetInformationJobObject failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
        }
        finally { Marshal.FreeHGlobal(buffer); }

        // The target writes into a pipe this supervisor reads, so the log is segmented as it grows: a segment is never
        // rewritten, a rotation happens between whole lines, and no reader ever loads a whole file to cut it.
        IntPtr logWrite;
        LogSink sink;
        try
        {
            sink = LogSink.Start(spec.log, out logWrite);
            // Watch from before the target exists: the ready line is written in the target's first milliseconds, and a
            // later start of the watch could miss it behind a large body of output.
            sink.Watch(spec.ready);
        }
        catch (Exception error)
        {
            Report(report, "{\"failed\":\"log\",\"detail\":" + Json(error.Message) + "}");
            CloseHandle(job); CloseHandle(report);
            Console.Error.WriteLine("{\"error\":\"log\",\"detail\":" + Json(error.Message) + "}");
            return 4;
        }
        PROCESS_INFORMATION process;
        try
        {
            process = CreateTarget(spec, logWrite);
        }
        catch (Exception error)
        {
            // A start that failed is reported in the same channel every other step uses, then exits non-zero: a silent
            // stop would look like a supervisor that is merely slow, which is exactly what the caller must not see.
            Report(report, "{\"failed\":\"start\",\"detail\":" + Json(error.Message) + "}");
            CloseHandle(logWrite); CloseHandle(job); CloseHandle(report);
            Console.Error.WriteLine("{\"error\":\"start\",\"detail\":" + Json(error.Message) + "}");
            return 4;
        }
        finally { CloseHandle(logWrite); }

        // Membership before the first instruction. A job join that failed leaves the target suspended and never running.
        if (!AssignProcessToJobObject(job, process.hProcess))
        {
            uint targetPid = process.dwProcessId;
            CloseHandle(process.hThread); CloseHandle(process.hProcess);
            return Fail(4, "job", "AssignProcessToJobObject failed for " + targetPid + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
        }
        if (ResumeThread(process.hThread) == 0xFFFFFFFF)
            return Fail(4, "resume", "ResumeThread failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
        CloseHandle(process.hThread);
        // Only now may this process opt out of Ctrl+C, and only with its own handler: SetConsoleCtrlHandler(NULL, TRUE)
        // would set an inheritable flag, and a target created later would then ignore the request this supervisor sends.
        // A custom routine returns TRUE for this process alone, so the supervisor survives a broadcast it originated.
        SetConsoleCtrlHandler(SupervisorConsoleRoutine, true);
        Report(report, "{\"target\":" + process.dwProcessId + ",\"group\":0,\"job\":true"
            + ",\"membersAfter\":" + Pids(Members()) + "}");

        bool ready = WaitForSink(sink, spec.ready, spec.readyTimeout);
        Report(report, "{\"ready\":" + (ready ? "true" : "false") + "}");

        // One loop serves both endings. A stop request is a file the entry point creates; the main target ending on its
        // own is the other. Neither the Job handle nor a live member is released until the Job is observed empty: the
        // only close below follows a drain this process measured, so an incomplete stop can never turn into the Job's
        // kill-on-close. A timed-out request leaves everything running and the loop able to serve a later one.
        bool mainEnded = false;
        uint mainCode = 0;
        bool unverifiableReported = false;
        while (true)
        {
            if (spec.stopRequest != null && File.Exists(spec.stopRequest))
            {
                try { File.Delete(spec.stopRequest); } catch (IOException) { }
                if (RequestStop(process, job, report, DateTime.UtcNow.AddSeconds(spec.stopTimeout), self, mainEnded))
                {
                    if (!mainEnded)
                    {
                        // The drain proves every Job member ended, which includes the main target; read its code now.
                        GetExitCodeProcess(process.hProcess, out mainCode);
                    }
                    Report(report, "{\"exit\":" + mainCode + ",\"stopped\":true}");
                    sink.Dispose();
                    CloseHandle(process.hProcess);
                    CloseHandle(job);
                    CloseHandle(report);
                    return 0;
                }
                // Not drained: the Job, every member and this supervisor stay exactly as they are. A second request is
                // served by the same loop instead of finding no supervisor, which is why the loop continues here.
                continue;
            }
            if (!mainEnded && WaitForSingleObject(process.hProcess, 100) == 0)
            {
                mainEnded = true;
                GetExitCodeProcess(process.hProcess, out mainCode);
                // The main pid is gone but its subtree may not be: the Job is still open, and this record is what makes
                // "the supervisor kept waiting after the main pid ended" visible instead of inferred.
                Report(report, "{\"mainExited\":" + mainCode + "}");
                continue;
            }
            if (mainEnded)
            {
                uint[] remaining;
                string drainProblemNow;
                if (JobEmpty(job, out remaining, out drainProblemNow))
                {
                    Report(report, "{\"exit\":" + mainCode + ",\"stopped\":false,\"natural\":true}");
                    sink.Dispose();
                    CloseHandle(process.hProcess);
                    CloseHandle(job);
                    CloseHandle(report);
                    return 0;
                }
                if (drainProblemNow != null && !unverifiableReported)
                {
                    // Unverifiable is not empty: the supervisor keeps the Job rather than releasing a subtree it cannot
                    // account for through an implicit kill. Repeated identical failures are not spammed into the report.
                    Report(report, "{\"drain\":\"unverifiable\",\"detail\":" + Json(drainProblemNow) + "}");
                    unverifiableReported = true;
                }
                if (drainProblemNow == null) unverifiableReported = false;
                Thread.Sleep(100);
            }
        }
    }

    /** Records one console control event seen by the supervisor, and keeps the supervisor alive through it. */
    static bool SupervisorConsoleEvent(uint type)
    {
        lastConsoleEvent = type;
        return true;
    }

    static uint lastConsoleEvent = 0xFFFFFFFF;

    /**
     * The handler delegate is held here for the life of the process. Passing a method group to the P/Invoke creates a
     * delegate that only the call itself references; once that call returns nothing roots it, the GC may collect the
     * thunk, and the console then calls freed code when the event arrives. That failure is intermittent and fatal: the
     * supervisor dies on the very event it sent, and its Job closes with live members still in it.
     */
    static readonly ConsoleEventRoutine SupervisorConsoleRoutine = SupervisorConsoleEvent;

    /** The fixed, reviewed shape of a supervisor specification. Every member is read once, none is optional. */
    sealed class ServiceSpec
    {
        public string program;
        public List<string> argv = new List<string>();
        public string log;
        public string report;
        public string ready;
        public string workingDirectory;
        public string stopRequest;
        public double readyTimeout = 60;
        public double stopTimeout = 300;
    }

    static string ReadServiceSpec(string path, out ServiceSpec spec)
    {
        spec = null;
        string text;
        try { text = File.ReadAllText(path); }
        catch (IOException error) { return "cannot read " + path + ": " + error.Message; }
        JsonValue root;
        string problem = JsonValue.Parse(text, out root);
        if (problem != null) return "the supervisor specification is not JSON: " + problem;
        if (root.kind != JsonKind.Object) return "the supervisor specification is not a JSON object";
        ServiceSpec read = new ServiceSpec();
        HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (KeyValuePair<string, JsonValue> member in root.members)
        {
            if (!seen.Add(member.Key)) return "the supervisor specification repeats " + member.Key;
            JsonValue value = member.Value;
            switch (member.Key)
            {
                case "program": if (!value.AsString(out read.program)) return "program is not a string"; break;
                case "log": if (!value.AsString(out read.log)) return "log is not a string"; break;
                case "report": if (!value.AsString(out read.report)) return "report is not a string"; break;
                case "ready": if (!value.AsString(out read.ready)) return "ready is not a string"; break;
                case "workingDirectory": if (!value.AsString(out read.workingDirectory)) return "workingDirectory is not a string"; break;
                case "stopRequest": if (!value.AsString(out read.stopRequest)) return "stopRequest is not a string"; break;
                case "argv":
                    if (value.kind != JsonKind.Array) return "argv is not an array";
                    foreach (JsonValue item in value.items)
                    {
                        string word;
                        if (!item.AsString(out word)) return "argv holds a non-string";
                        read.argv.Add(word);
                    }
                    break;
                case "readyTimeout": if (!value.Number(out read.readyTimeout)) return "readyTimeout is not a number"; break;
                case "stopTimeout": if (!value.Number(out read.stopTimeout)) return "stopTimeout is not a number"; break;
                default: return "the supervisor specification has an unknown member " + member.Key;
            }
        }
        if (read.program == null || read.log == null || read.report == null || read.ready == null) return "the supervisor specification is incomplete";
        spec = read;
        return null;
    }

    static IntPtr InheritableAttributes()
    {
        // A raw SECURITY_ATTRIBUTES with bInheritHandle: the log handle is the only one the target inherits.
        SECURITY_ATTRIBUTES_SERVICE attributes = new SECURITY_ATTRIBUTES_SERVICE();
        attributes.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES_SERVICE));
        attributes.bInheritHandle = true;
        IntPtr memory = Marshal.AllocHGlobal(attributes.nLength);
        Marshal.StructureToPtr(attributes, memory, false);
        return memory;
    }

    /**
     * Creates the target suspended with exactly one inherited handle. The explicit handle list matters: with
     * bInheritHandles alone the target would also inherit this process's pipes, and a detached supervisor would then be
     * held open by its own child. The argument vector is encoded by the same quoting rules the launcher uses.
     */
    static PROCESS_INFORMATION CreateTarget(ServiceSpec spec, IntPtr logHandle)
    {
        string commandLine;
        string problem = CommandLine(spec.argv, out commandLine);
        if (problem != null) throw new InvalidOperationException(problem);
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        IntPtr list = Marshal.AllocHGlobal(size);
        IntPtr handles = Marshal.AllocHGlobal(IntPtr.Size);
        try
        {
            if (!InitializeProcThreadAttributeList(list, 1, 0, ref size))
                throw new IOException("InitializeProcThreadAttributeList failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
            Marshal.WriteIntPtr(handles, 0, logHandle);
            if (!UpdateProcThreadAttribute(list, 0, HANDLE_LIST_SERVICE, handles, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
                throw new IOException("UpdateProcThreadAttribute failed: " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
            STARTUPINFOEX_SERVICE startup = new STARTUPINFOEX_SERVICE();
            startup.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX_SERVICE));
            startup.lpAttributeList = list;
            startup.StartupInfo.dwFlags = (int)STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = new IntPtr(-1);
            startup.StartupInfo.hStdOutput = logHandle;
            startup.StartupInfo.hStdError = logHandle;
            PROCESS_INFORMATION process;
            // No CREATE_NEW_PROCESS_GROUP: that flag disables CTRL+C for the new group, and the contract's request is a
            // whole-console CTRL_C_EVENT. The target stays in the supervisor's group and is reached by the broadcast.
            if (!CreateProcessWEx(spec.program, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true,
                CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                IntPtr.Zero, spec.workingDirectory, ref startup, out process))
                throw new IOException("CreateProcessW failed for " + spec.program + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
            return process;
        }
        finally
        {
            DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(list);
            Marshal.FreeHGlobal(handles);
        }
    }

    /** Whether the target's recent output holds its ready line, within the caller's bound. */
    static bool WaitForSink(LogSink sink, string pattern, double seconds)
    {
        DateTime deadline = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < deadline)
        {
            Thread.Sleep(50);
            if (sink.Ready(pattern)) return true;
        }
        return false;
    }

    /**
     * Broadcasts CTRL_C_EVENT to this supervisor's private console, but only when every console member is one this
     * supervisor owns: the supervisor itself, or a process inside its Job. A target that started children puts those
     * children on the same console, and the Job is what makes them this supervisor's own subtree — membership of the Job
     * is the contract, not equality with the target's pid. A console member outside that set makes this fail closed
     * without sending anything.
     *
     * The answer is whether the Job was observed empty before the deadline, which is the only evidence this method
     * reports as `drained`. A request that returned true but never arrived, an unverifiable Job, and a timeout all answer
     * false, and none of them closes the Job or ends a member: the caller keeps both alive.
     */
    static bool RequestStop(PROCESS_INFORMATION process, IntPtr job, IntPtr report, DateTime deadline, uint self, bool mainEnded)
    {
        uint[] members = Members();
        uint[] inside;
        string queryProblem;
        if (!JobMembers(job, out inside, out queryProblem))
        {
            // An unverifiable Job is not an empty one: without the membership list this request cannot prove that every
            // console member is its own, so it refuses instead of broadcasting into a console it cannot account for.
            Report(report, "{\"refused\":\"job-unverifiable\",\"detail\":" + Json(queryProblem) + ",\"members\":" + Pids(members) + "}");
            return false;
        }
        // A Job with no members left is already drained: there is nothing to signal, and a broadcast would be a request
        // against a console this supervisor no longer shares with anyone.
        if (inside.Length == 0)
        {
            Report(report, "{\"drained\":true,\"polls\":0,\"jobBefore\":[]}");
            return true;
        }
        List<uint> foreign = new List<uint>();
        foreach (uint member in members)
            if (member != self && Array.IndexOf(inside, member) < 0) foreign.Add(member);
        if (foreign.Count > 0)
        {
            Report(report, "{\"refused\":\"console-member-outside-job\",\"members\":" + Pids(members)
                + ",\"job\":" + Pids(inside) + ",\"foreign\":" + Pids(foreign.ToArray()) + "}");
            return false;
        }
        // CTRL_C_EVENT to the whole private console. Group 0 is the console this supervisor owns, whose members were just
        // proven to be the supervisor and its own Job; a non-zero group would be meaningful only for CREATE_NEW_PROCESS_GROUP,
        // which this design does not set because it would disable Ctrl+C for the group.
        bool sent = GenerateConsoleCtrlEvent(0, 0);
        Report(report, "{\"requested\":\"ctrl-c\",\"event\":0,\"group\":0,\"sent\":" + (sent ? "true" : "false")
            + ",\"error\":" + (sent ? 0 : Marshal.GetLastWin32Error()) + ",\"jobBefore\":" + Pids(inside)
            + ",\"supervisorEvent\":"
            + (lastConsoleEvent == 0xFFFFFFFF ? "null" : lastConsoleEvent.ToString(CultureInfo.InvariantCulture)) + "}");
        uint[] remaining;
        string drainProblem;
        int polls = 0;
        while (DateTime.UtcNow < deadline)
        {
            polls++;
            if (JobEmpty(job, out remaining, out drainProblem))
            {
                // The witness is written with the decision: a member that is alive and still in the Job next to
                // `drained:true` would be a contradiction, and the record must show it rather than hide it.
                Report(report, "{\"drained\":true,\"polls\":" + polls + ",\"jobBefore\":" + Pids(inside)
                    + ",\"witness\":" + Witness(job, inside) + "}");
                return true;
            }
            Thread.Sleep(100);
        }
        if (JobEmpty(job, out remaining, out drainProblem))
        {
            Report(report, "{\"drained\":true,\"polls\":" + polls + ",\"jobBefore\":" + Pids(inside)
                + ",\"witness\":" + Witness(job, inside) + "}");
            return true;
        }
        Report(report, "{\"drained\":false,\"polls\":" + polls
            + (mainEnded ? ",\"mainExited\":true" : "") + ",\"remaining\":" + Pids(remaining ?? new uint[0])
            + (drainProblem == null ? "" : ",\"detail\":" + Json(drainProblem)) + "}");
        return false;
    }

    /** Whether the Job has no members, with the reason when that cannot be established. */
    static bool JobEmpty(IntPtr job, out uint[] remaining, out string problem)
    {
        remaining = new uint[0];
        if (!JobMembers(job, out remaining, out problem)) return false;
        return remaining.Length == 0;
    }

    /**
     * A cross-check of one drain decision, written into the same report: for each pid that was a Job member when the
     * request was sent, whether the OS still has it and whether it still answers IsProcessInJob for this Job. This is
     * evidence for a reviewer, not a decision: a member that is alive and still in the Job next to `drained:true` is a
     * contradiction the record must show rather than hide.
     */
    static string Witness(IntPtr job, uint[] members)
    {
        StringBuilder json = new StringBuilder("[");
        for (int index = 0; index < members.Length; index++)
        {
            if (index > 0) json.Append(',');
            uint pid = members[index];
            IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE | PROCESS_SYNCHRONIZE_SERVICE, false, pid);
            bool alive = false;
            bool inJob = false;
            if (process != IntPtr.Zero)
            {
                uint code;
                alive = GetExitCodeProcess(process, out code) && code == STILL_ACTIVE;
                bool inside;
                if (IsProcessInJob(process, job, out inside)) inJob = inside;
                CloseHandle(process);
            }
            json.Append("{\"pid\":").Append(pid).Append(",\"alive\":").Append(alive ? "true" : "false")
                .Append(",\"inJob\":").Append(inJob ? "true" : "false").Append('}');
        }
        return json.Append(']').ToString();
    }

    /**
     * The Job's current member pids, read from the OS. A failed or truncated query is never an empty list: "the query did
     * not answer" and "the Job holds nothing" are different facts, and only the second one may let this supervisor close
     * the Job.
     *
     * A Job larger than the first buffer is a large Job, not an unverifiable one: the OS answers `ERROR_MORE_DATA` with
     * the count it holds, so the buffer grows to that count and the query runs again. Measured with an independent probe
     * (`probe-job-query.cs`): a 64-slot buffer against a larger Job answered `ok:false, error:234, assigned:140`, and the
     * grown buffer named every pid; this design's own fixture test then drained a 71-member Job the same way. Only a
     * failure that is not that, or a list that still does not fit a bounded buffer, is unverifiable.
     */
    static bool JobMembers(IntPtr job, out uint[] pids, out string problem)
    {
        pids = new uint[0];
        problem = null;
        // The structure is two counters followed by a variable-length pid array. The first buffer covers this design's own
        // fan-out; `limit` keeps a bogus count from becoming an unbounded allocation.
        const int capacity = 64;
        const int limit = 4096;
        int size = 8 + capacity * IntPtr.Size;
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            for (int attempt = 0; attempt < 4; attempt++)
            {
                // Zero the counters so a partial write cannot be read as a count.
                for (int at = 0; at < size; at++) Marshal.WriteByte(buffer, at, 0);
                uint returned;
                if (!QueryInformationJobObject(job, 3, buffer, (uint)size, out returned))
                {
                    int error = Marshal.GetLastWin32Error();
                    int assigned = Marshal.ReadInt32(buffer, 0);
                    if (error == ERROR_MORE_DATA && assigned * IntPtr.Size + 8 > size && assigned <= limit)
                    {
                        int next = 8 + assigned * IntPtr.Size;
                        IntPtr grown = Marshal.AllocHGlobal(next);
                        Marshal.FreeHGlobal(buffer);
                        buffer = grown;
                        size = next;
                        continue;
                    }
                    problem = "QueryInformationJobObject failed: " + new Win32Exception(error).Message;
                    return false;
                }
                int assignedNow = Marshal.ReadInt32(buffer, 0);
                int count = Marshal.ReadInt32(buffer, 4);
                // The list must fit the buffer it was read into and agree with the assigned count; the capacity constant
                // above is only the first buffer's size, so it is not the bound a grown buffer is judged by.
                if (count < 0 || count < assignedNow || count * IntPtr.Size + 8 > size)
                {
                    // A list that does not match its own counters is not a whole Job, so it is not read as one.
                    problem = "the Job member list was truncated: " + count + " of " + assignedNow;
                    return false;
                }
                uint[] read = new uint[count];
                for (int index = 0; index < count; index++) read[index] = (uint)Marshal.ReadInt32(buffer, 8 + index * IntPtr.Size);
                pids = read;
                return true;
            }
            problem = "the Job member list did not fit after repeated queries";
            return false;
        }
        catch (Exception error)
        {
            problem = error.Message;
            return false;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    /** Whether the target still runs, asked of the OS: a pid alone is not evidence. */
    static int ServiceAlive(string[] args)
    {
        uint pid;
        if (!uint.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out pid) || pid == 0)
            return Fail(2, "argument", "alive needs a positive process id");
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE, false, pid);
        if (process == IntPtr.Zero) { Console.WriteLine("{\"pid\":" + pid + ",\"alive\":false}"); return 1; }
        try
        {
            uint code;
            bool read = GetExitCodeProcess(process, out code);
            bool alive = read && code == STILL_ACTIVE;
            Console.WriteLine("{\"pid\":" + pid + ",\"alive\":" + (alive ? "true" : "false") + "}");
            return alive ? 0 : 1;
        }
        finally { CloseHandle(process); }
    }

    /** A console signal to one process group, from this process's own console only. */
    static int ServiceSignal(string[] args)
    {
        uint group;
        if (!uint.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out group))
            return Fail(2, "argument", "signal needs a process group");
        uint kind = string.Equals(args[3], "break", StringComparison.OrdinalIgnoreCase) ? 1u : 0u;
        bool sent = GenerateConsoleCtrlEvent(kind, group);
        Console.WriteLine("{\"sent\":" + (sent ? "true" : "false") + ",\"error\":" + (sent ? 0 : Marshal.GetLastWin32Error()) + "}");
        return sent ? 0 : 1;
    }

    static uint[] Members()
    {
        uint[] buffer = new uint[16];
        uint count = GetConsoleProcessList(buffer, (uint)buffer.Length);
        if (count == 0) return new uint[0];
        if (count > buffer.Length) { buffer = new uint[count]; count = GetConsoleProcessList(buffer, (uint)buffer.Length); }
        uint[] list = new uint[count];
        Array.Copy(buffer, list, count);
        return list;
    }

    static string Pids(uint[] list)
    {
        StringBuilder text = new StringBuilder("[");
        for (int index = 0; index < list.Length; index++) { if (index > 0) text.Append(','); text.Append(list[index]); }
        return text.Append(']').ToString();
    }

    /** Appends one report line to the supervisor's own handle, and to stdout when it still points somewhere useful. */
    static void Report(IntPtr report, string line)
    {
        try { Console.WriteLine(line); } catch (IOException) { }
        if (report == IntPtr.Zero || report == new IntPtr(-1)) return;
        byte[] bytes = Encoding.UTF8.GetBytes(line + "\n");
        uint written;
        WriteFile(report, bytes, (uint)bytes.Length, out written, IntPtr.Zero);
    }

    /**
     * This process's own creation time, as the same FILETIME string a `describe` answer carries. A caller that reads it
     * from the report can require the pid in that report to name the process that actually wrote it: a pid reused after
     * the supervisor ended has another creation time, so a stale report cannot become a live instance again.
     */
    static string SelfCreation()
    {
        IntPtr self = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION_SERVICE, false, (uint)Process.GetCurrentProcess().Id);
        if (self == IntPtr.Zero) return null;
        try
        {
            long creation, exited, kernel, user;
            if (!GetProcessTimes(self, out creation, out exited, out kernel, out user)) return null;
            return creation.ToString(CultureInfo.InvariantCulture);
        }
        finally { CloseHandle(self); }
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool WriteFile(IntPtr handle, byte[] buffer, uint count, out uint written, IntPtr overlapped);

    // ---------------------------------------------------------------------------------------------------------------
    // The smallest JSON reader the manifest check needs. It keeps object members in order, so a repeated member is
    // visible to the caller rather than silently resolved, and it accepts only the value kinds a manifest may hold.
    // ---------------------------------------------------------------------------------------------------------------

    enum JsonKind { Object, Array, String, Number, Boolean, Null }

    sealed class JsonValue
    {
        public JsonKind kind;
        public string text;
        public double number;
        public bool boolean;
        public readonly List<KeyValuePair<string, JsonValue>> members = new List<KeyValuePair<string, JsonValue>>();
        public readonly List<JsonValue> items = new List<JsonValue>();

        public static string Parse(string text, out JsonValue value)
        {
            int at = 0;
            value = null;
            string problem = Read(text, ref at, out value, 0);
            if (problem != null) return problem;
            Skip(text, ref at);
            return at == text.Length ? null : "trailing text at offset " + at;
        }

        static string Read(string text, ref int at, out JsonValue value, int depth)
        {
            value = null;
            if (depth > 16) return "nesting is too deep";
            Skip(text, ref at);
            if (at >= text.Length) return "unexpected end";
            char character = text[at];
            if (character == '{') return ReadObject(text, ref at, out value, depth);
            if (character == '[') return ReadArray(text, ref at, out value, depth);
            if (character == '"')
            {
                string read;
                string problem = ReadString(text, ref at, out read);
                if (problem != null) return problem;
                value = new JsonValue { kind = JsonKind.String, text = read };
                return null;
            }
            if (character == 't' || character == 'f' || character == 'n') return ReadWord(text, ref at, out value);
            return ReadNumber(text, ref at, out value);
        }

        static string ReadObject(string text, ref int at, out JsonValue value, int depth)
        {
            value = new JsonValue { kind = JsonKind.Object };
            at++;
            Skip(text, ref at);
            if (at < text.Length && text[at] == '}') { at++; return null; }
            while (at < text.Length)
            {
                Skip(text, ref at);
                string name;
                string problem = ReadString(text, ref at, out name);
                if (problem != null) return "a member name: " + problem;
                Skip(text, ref at);
                if (at >= text.Length || text[at] != ':') return "a member name without :";
                at++;
                JsonValue member;
                problem = Read(text, ref at, out member, depth + 1);
                if (problem != null) return "member " + name + ": " + problem;
                value.members.Add(new KeyValuePair<string, JsonValue>(name, member));
                Skip(text, ref at);
                if (at < text.Length && text[at] == ',') { at++; continue; }
                if (at < text.Length && text[at] == '}') { at++; return null; }
                return "an object member without , or }";
            }
            return "unexpected end in an object";
        }

        static string ReadArray(string text, ref int at, out JsonValue value, int depth)
        {
            value = new JsonValue { kind = JsonKind.Array };
            at++;
            Skip(text, ref at);
            if (at < text.Length && text[at] == ']') { at++; return null; }
            while (at < text.Length)
            {
                JsonValue item;
                string problem = Read(text, ref at, out item, depth + 1);
                if (problem != null) return "an array item: " + problem;
                value.items.Add(item);
                Skip(text, ref at);
                if (at < text.Length && text[at] == ',') { at++; continue; }
                if (at < text.Length && text[at] == ']') { at++; return null; }
                return "an array item without , or ]";
            }
            return "unexpected end in an array";
        }

        static string ReadWord(string text, ref int at, out JsonValue value)
        {
            value = null;
            string[] words = { "true", "false", "null" };
            foreach (string word in words)
            {
                if (string.CompareOrdinal(text, at, word, 0, word.Length) != 0) continue;
                at += word.Length;
                value = word == "null" ? new JsonValue { kind = JsonKind.Null } : new JsonValue { kind = JsonKind.Boolean, boolean = word == "true" };
                return null;
            }
            return "an unknown value at offset " + at;
        }

        static string ReadNumber(string text, ref int at, out JsonValue value)
        {
            value = null;
            int start = at;
            while (at < text.Length && "-+.eE0123456789".IndexOf(text[at]) >= 0) at++;
            double number;
            if (!double.TryParse(text.Substring(start, at - start), NumberStyles.Float, CultureInfo.InvariantCulture, out number))
                return "an unknown value at offset " + start;
            value = new JsonValue { kind = JsonKind.Number, number = number };
            return null;
        }

        static void Skip(string text, ref int at)
        {
            while (at < text.Length && (text[at] == ' ' || text[at] == '\t' || text[at] == '\r' || text[at] == '\n')) at++;
        }

        static string ReadString(string text, ref int at, out string value)
        {
            value = "";
            if (at >= text.Length || text[at] != '"') return "a string was expected";
            at++;
            StringBuilder result = new StringBuilder();
            while (at < text.Length)
            {
                char character = text[at++];
                if (character == '"') { value = result.ToString(); return null; }
                if (character != '\\') { result.Append(character); continue; }
                if (at >= text.Length) return "an escape at the end";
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
                        if (at + 4 > text.Length) return "a short \\u escape";
                        int code;
                        if (!int.TryParse(text.Substring(at, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code)) return "a bad \\u escape";
                        result.Append((char)code);
                        at += 4;
                        break;
                    default: return "an unknown escape \\" + escape;
                }
            }
            return "a string that does not end";
        }

        public bool AsString(out string value)
        {
            value = kind == JsonKind.String ? text : null;
            return value != null;
        }

        public bool Integer(out int value)
        {
            value = 0;
            if (kind != JsonKind.Number || number != Math.Floor(number)) return false;
            value = (int)number;
            return true;
        }

        /** A finite number of any width, used by the supervisor's timeout members. */
        public bool Number(out double value)
        {
            value = kind == JsonKind.Number ? number : 0;
            return kind == JsonKind.Number && !double.IsNaN(value) && !double.IsInfinity(value);
        }

        public bool Strings(out string[] values)
        {
            values = null;
            if (kind != JsonKind.Array) return false;
            List<string> list = new List<string>();
            foreach (JsonValue item in items)
            {
                string one;
                if (!item.AsString(out one)) return false;
                list.Add(one);
            }
            values = list.ToArray();
            return true;
        }
    }
}
