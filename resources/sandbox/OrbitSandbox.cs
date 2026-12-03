// Orbit command sandbox launcher for Windows.
//
// The launcher creates (or reuses) a per-installation AppContainer profile,
// starts the requested process inside that AppContainer with an optional
// internetClient capability, assigns it to a job object with kill-on-close and
// resource limits, and waits for it. Node owns policy and approvals; this
// helper only enforces the kernel boundary. It is intentionally small and has
// no network or file access of its own beyond loading the target executable.
//
// Build: tools/build-sandbox-win.cjs (csc.exe from the .NET Framework).

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

internal static class OrbitSandbox
{
    const int ERR_ALREADY_EXISTS = unchecked((int)0x800700B7);
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;
    const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
    const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const uint SE_GROUP_ENABLED = 0x00000004;
    const int JobObjectExtendedLimitInformation = 9;
    const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
    const int PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002;
    const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES
    {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public uint CapabilityCount;
        public uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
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
    struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern int CreateAppContainerProfile(string name, string displayName, string description, SID_AND_ATTRIBUTES[] capabilities, uint count, out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr str);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertStringSidToSid(string str, out IntPtr sid);

    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr mem);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int which);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, out IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);

    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string app, StringBuilder commandLine, IntPtr procAttrs, IntPtr threadAttrs,
        bool inheritHandles, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX startup, out PROCESS_INFORMATION info);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attrs, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint ms);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"', '\n', '\v' }) < 0) return arg;
        var sb = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"') { sb.Append('\\', backslashes * 2 + 1); sb.Append('"'); backslashes = 0; continue; }
            sb.Append('\\', backslashes);
            backslashes = 0;
            sb.Append(c);
        }
        sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static void Fail(string message)
    {
        Console.Error.WriteLine("orbit-sandbox: " + message);
        Environment.Exit(125);
    }

    static IntPtr EnsureProfile(string profile)
    {
        IntPtr sid;
        int hr = CreateAppContainerProfile(profile, profile, "Orbit agent command sandbox", null, 0, out sid);
        if (hr == ERR_ALREADY_EXISTS)
        {
            hr = DeriveAppContainerSidFromAppContainerName(profile, out sid);
        }
        if (hr < 0) Fail("CreateAppContainerProfile failed: 0x" + hr.ToString("X8"));
        return sid;
    }

    static void FailCleanup(string message, PROCESS_INFORMATION pi, IntPtr job)
    {
        try { TerminateProcess(pi.hProcess, 125); } catch { }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        if (job != IntPtr.Zero) CloseHandle(job);
        Fail(message);
    }

    static int Main(string[] args)
    {
        string profile = null, cwd = null, network = "deny";
        long memoryBytes = 0;
        int processLimit = 0;
        bool printSid = false;
        var command = new List<string>();

        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--")
            {
                for (int j = i + 1; j < args.Length; j++) command.Add(args[j]);
                break;
            }
            switch (args[i])
            {
                case "--profile": profile = args[++i]; break;
                case "--cwd": cwd = args[++i]; break;
                case "--network": network = args[++i]; break;
                case "--memory-mb": memoryBytes = long.Parse(args[++i]) * 1024 * 1024; break;
                case "--process-limit": processLimit = int.Parse(args[++i]); break;
                case "--print-sid": printSid = true; break;
                default: Fail("unknown option: " + args[i]); break;
            }
        }
        if (string.IsNullOrEmpty(profile)) Fail("--profile required");

        IntPtr sid = EnsureProfile(profile);
        if (printSid)
        {
            IntPtr sidStringPtr;
            if (!ConvertSidToStringSid(sid, out sidStringPtr)) Fail("ConvertSidToStringSid failed");
            string sidString = Marshal.PtrToStringUni(sidStringPtr);
            LocalFree(sidStringPtr);
            Console.Out.WriteLine(sidString);
            return 0;
        }

        if (command.Count == 0) Fail("no command");
        if (string.IsNullOrEmpty(cwd)) Fail("--cwd required");

        IntPtr capArray = IntPtr.Zero;
        IntPtr capSid = IntPtr.Zero;
        int capCount = 0;
        if (network == "allow")
        {
            // internetClient capability. AppContainer has no network access
            // without it; a per-launch capability keeps the profile reusable.
            if (!ConvertStringSidToSid("S-1-15-3-1", out capSid)) Fail("ConvertStringSidToSid failed");
            var cap = new SID_AND_ATTRIBUTES { Sid = capSid, Attributes = SE_GROUP_ENABLED };
            capArray = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)));
            Marshal.StructureToPtr(cap, capArray, false);
            capCount = 1;
        }

        IntPtr attrList = IntPtr.Zero;
        IntPtr attrSize = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, out attrSize);
        attrList = Marshal.AllocHGlobal(attrSize);
        if (!InitializeProcThreadAttributeList(attrList, 2, 0, out attrSize)) Fail("InitializeProcThreadAttributeList failed");

        var caps = new SECURITY_CAPABILITIES
        {
            AppContainerSid = sid,
            Capabilities = capArray,
            CapabilityCount = (uint)capCount,
            Reserved = 0
        };
        IntPtr capsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
        Marshal.StructureToPtr(caps, capsPtr, false);
        if (!UpdateProcThreadAttribute(attrList, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
            capsPtr, (IntPtr)Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)), IntPtr.Zero, IntPtr.Zero))
            Fail("UpdateProcThreadAttribute(security capabilities) failed: " + Marshal.GetLastWin32Error());

        IntPtr stdIn = GetStdHandle(-10);
        IntPtr stdOut = GetStdHandle(-11);
        IntPtr stdErr = GetStdHandle(-12);
        IntPtr[] handles = new[] { stdIn, stdOut, stdErr };
        IntPtr handlesPtr = Marshal.AllocHGlobal(IntPtr.Size * handles.Length);
        Marshal.Copy(handles, 0, handlesPtr, handles.Length);
        if (!UpdateProcThreadAttribute(attrList, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            handlesPtr, (IntPtr)(IntPtr.Size * handles.Length), IntPtr.Zero, IntPtr.Zero))
            Fail("UpdateProcThreadAttribute(handle list) failed: " + Marshal.GetLastWin32Error());

        var si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        si.StartupInfo.dwFlags = (int)STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = stdIn;
        si.StartupInfo.hStdOutput = stdOut;
        si.StartupInfo.hStdError = stdErr;
        si.lpAttributeList = attrList;

        var cmd = new StringBuilder();
        for (int i = 0; i < command.Count; i++)
        {
            if (i > 0) cmd.Append(' ');
            cmd.Append(Quote(command[i]));
        }

        PROCESS_INFORMATION pi;
        if (!CreateProcessW(null, cmd, IntPtr.Zero, IntPtr.Zero, true,
            CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW,
            IntPtr.Zero, cwd, ref si, out pi))
            Fail("CreateProcess failed: " + Marshal.GetLastWin32Error());

        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) FailCleanup("CreateJobObject failed: " + Marshal.GetLastWin32Error(), pi, IntPtr.Zero);
        var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (processLimit > 0)
        {
            limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            limits.BasicLimitInformation.ActiveProcessLimit = (uint)processLimit;
        }
        if (memoryBytes > 0)
        {
            limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_JOB_MEMORY;
            limits.ProcessMemoryLimit = (UIntPtr)(ulong)memoryBytes;
            limits.JobMemoryLimit = (UIntPtr)(ulong)memoryBytes;
        }
        IntPtr limitsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
        Marshal.StructureToPtr(limits, limitsPtr, false);
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, limitsPtr,
            (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
            FailCleanup("SetInformationJobObject failed: " + Marshal.GetLastWin32Error(), pi, job);
        if (!AssignProcessToJobObject(job, pi.hProcess))
            FailCleanup("AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error(), pi, job);

        if (ResumeThread(pi.hThread) == 0xFFFFFFFF) FailCleanup("ResumeThread failed: " + Marshal.GetLastWin32Error(), pi, job);
        CloseHandle(pi.hThread);

        WaitForSingleObject(pi.hProcess, INFINITE);
        uint exitCode;
        GetExitCodeProcess(pi.hProcess, out exitCode);
        CloseHandle(pi.hProcess);
        // Closing the last job handle terminates any surviving descendants.
        CloseHandle(job);
        return unchecked((int)exitCode);
    }
}

