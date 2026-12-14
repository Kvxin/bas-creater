<#
.SYNOPSIS
  在提权（Administrator / High Integrity）的 Windows CI 环境中，通过 Win32 SAFER API
  创建标准用户（Medium Integrity）受限令牌并启动子进程，转发标准输出/错误流与精确退出码。
.DESCRIPTION
  Microsoft Edge WebView2 Runtime 150+ 对提权宿主进程启用了安全加固，会忽略
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS（含 msedgedriver 注入的 --remote-debugging-port），
  导致 GitHub Actions Windows runner 上的 tauri-driver 会话创建超时。
  在本地非管理员 Windows 环境下无需此脚本，直接运行 `pnpm test:e2e:tauri` 即可。
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$CommandLine,
  [string]$WorkingDirectory = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'

Add-Type -Language CSharp -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class MediumIntegrityRunner {
    private const uint TOKEN_ALL_ACCESS = 0xF01FF;
    private const uint SAFER_SCOPEID_USER = 2;
    private const uint SAFER_LEVELID_NORMALUSER = 0x20000;
    private const uint SAFER_LEVEL_OPEN = 1;
    private const int TokenIntegrityLevel = 25;
    private const uint SE_GROUP_INTEGRITY = 0x00000020;
    private const int STARTF_USESTDHANDLES = 0x00000100;
    private const int STD_INPUT_HANDLE = -10;
    private const int STD_OUTPUT_HANDLE = -11;
    private const int STD_ERROR_HANDLE = -12;
    private const uint HANDLE_FLAG_INHERIT = 0x00000001;
    private const uint INFINITE = 0xFFFFFFFF;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO {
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
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SID_AND_ATTRIBUTES {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TOKEN_MANDATORY_LABEL {
        public SID_AND_ATTRIBUTES Label;
    }

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SaferCreateLevel(uint dwScopeId, uint dwLevelId, uint OpenFlags, out IntPtr pLevelHandle, IntPtr lpReserved);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SaferComputeTokenFromLevel(IntPtr LevelHandle, IntPtr InAccessToken, out IntPtr OutAccessToken, uint dwFlags, IntPtr lpReserved);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SaferCloseLevel(IntPtr hLevelHandle);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ConvertStringSidToSid(string StringSid, out IntPtr ptrSid);

    [DllImport("advapi32.dll")]
    private static extern int GetLengthSid(IntPtr pSid);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, int TokenInformationLength);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessAsUserW(
        IntPtr hToken,
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation
    );

    private static bool IsValidHandle(IntPtr handle) {
        return handle != IntPtr.Zero && handle != new IntPtr(-1);
    }

    public static int Run(string commandLine, string workingDirectory) {
        IntPtr hToken = IntPtr.Zero;
        IntPtr hLevel = IntPtr.Zero;
        IntPtr hRestricted = IntPtr.Zero;
        IntPtr pSid = IntPtr.Zero;
        IntPtr pTml = IntPtr.Zero;
        PROCESS_INFORMATION pi = new PROCESS_INFORMATION();

        try {
            if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, out hToken)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcessToken failed");
            }
            if (!SaferCreateLevel(SAFER_SCOPEID_USER, SAFER_LEVELID_NORMALUSER, SAFER_LEVEL_OPEN, out hLevel, IntPtr.Zero)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "SaferCreateLevel failed");
            }
            if (!SaferComputeTokenFromLevel(hLevel, hToken, out hRestricted, 0, IntPtr.Zero)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "SaferComputeTokenFromLevel failed");
            }
            if (!ConvertStringSidToSid("S-1-16-8192", out pSid)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "ConvertStringSidToSid(Medium) failed");
            }

            TOKEN_MANDATORY_LABEL tml = new TOKEN_MANDATORY_LABEL {
                Label = new SID_AND_ATTRIBUTES {
                    Sid = pSid,
                    Attributes = SE_GROUP_INTEGRITY
                }
            };
            int structSize = Marshal.SizeOf(typeof(TOKEN_MANDATORY_LABEL));
            pTml = Marshal.AllocHGlobal(structSize);
            Marshal.StructureToPtr(tml, pTml, false);
            int totalSize = structSize + GetLengthSid(pSid);
            if (!SetTokenInformation(hRestricted, TokenIntegrityLevel, pTml, totalSize)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "SetTokenInformation(Medium) failed");
            }

            IntPtr hIn = GetStdHandle(STD_INPUT_HANDLE);
            IntPtr hOut = GetStdHandle(STD_OUTPUT_HANDLE);
            IntPtr hErr = GetStdHandle(STD_ERROR_HANDLE);
            if (IsValidHandle(hIn)) SetHandleInformation(hIn, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
            if (IsValidHandle(hOut)) SetHandleInformation(hOut, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
            if (IsValidHandle(hErr)) SetHandleInformation(hErr, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);

            STARTUPINFO si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            if (IsValidHandle(hOut) && IsValidHandle(hErr)) {
                si.dwFlags = STARTF_USESTDHANDLES;
                si.hStdInput = IsValidHandle(hIn) ? hIn : IntPtr.Zero;
                si.hStdOutput = hOut;
                si.hStdError = hErr;
            }

            StringBuilder cmd = new StringBuilder(commandLine);
            if (!CreateProcessAsUserW(
                hRestricted,
                null,
                cmd,
                IntPtr.Zero,
                IntPtr.Zero,
                true,
                0,
                IntPtr.Zero,
                workingDirectory,
                ref si,
                out pi
            )) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessAsUserW failed");
            }

            WaitForSingleObject(pi.hProcess, INFINITE);
            uint exitCode = 1;
            if (!GetExitCodeProcess(pi.hProcess, out exitCode)) {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "GetExitCodeProcess failed");
            }
            return unchecked((int)exitCode);
        } finally {
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (pTml != IntPtr.Zero) Marshal.FreeHGlobal(pTml);
            if (pSid != IntPtr.Zero) LocalFree(pSid);
            if (hRestricted != IntPtr.Zero) CloseHandle(hRestricted);
            if (hLevel != IntPtr.Zero) SaferCloseLevel(hLevel);
            if (hToken != IntPtr.Zero) CloseHandle(hToken);
        }
    }
}
"@

$exitCode = [MediumIntegrityRunner]::Run($CommandLine, $WorkingDirectory)
exit $exitCode
