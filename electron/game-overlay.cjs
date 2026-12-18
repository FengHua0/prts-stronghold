// 青逝痕 Tenkinoko 制作
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const electron = require('electron');
const { BrowserWindow, screen } = electron && typeof electron === 'object' ? electron : {};
const { isNoSandboxMode, isSafeGpuMode } = require('./startup-guard.cjs');

const DEFAULT_GAME_OVERLAY_SHORTCUT = 'Alt+S';
const MAX_WATCHER_STDOUT_BUF = 64 * 1024;
const MAX_WATCHER_STDERR_CHARS = 1024;
const WATCHER_SCRIPT_FILENAME = 'game-viewport-watcher-v2.ps1';
const GAME_OVERLAY_PARTITION = 'prts-game-overlay';
const DEFAULT_DPI_SETTLE_MS = 60;
const DEFAULT_PREFS_PERSIST_DEBOUNCE_MS = 250;
const DEFAULT_SHOP_PROTOCOL_FALLBACK_MS = 1200;

const DEFAULT_GAME_OVERLAY_PREFS = Object.freeze({
  enabled: true,
  shortcut: DEFAULT_GAME_OVERLAY_SHORTCUT,
  uiScale: 100,
  autoTriple: true,
  autoTrackBoardNonGold: true,
  stopOnGold: true,
  showSubtag: true,
  suggestUpgrade: true,
  slotOrderMode: 'auto',
  companionPositionLocked: false,
  shopPositionLocked: false,
  shopProtocolPriority: true,
  keepVisibleWhenUnfocused: true,
});

const ALLOWED_SLOT_ORDER_MODES = new Set([
  'auto',
  'ltr',
  'rtl',
  'left-to-right',
  'right-to-left',
  'normal',
  'reverse',
  'reversed',
  'asc',
  'desc',
  'packet',
  'fixed',
]);

// Shared with Android. Only bounded integers and canonical grayscale bytes enter C#.
function textureConfig(root) {
  try {
    const file = path.join(root, 'catalog', 'overlay-textures.json');
    if (fs.statSync(file).size > 32768) return '';
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const bound = (v, lo, hi) => Number.isInteger(v) && lo <= v && v <= hi;
    if (cfg.schema !== 1 || cfg.enabled !== true || !Array.isArray(cfg.templates)
      || !bound(cfg.templates.length, 1, 8) || !bound(cfg.fastMs, 80, 200)
      || !bound(cfg.steadyMs, 200, 500) || !bound(cfg.burstMs, 200, 1200)) return '';
    const rows = [];
    for (const row of cfg.templates) {
      const [mode,x,y,w,h,step,rx,ry,score,bytes] = row;
      if (!Array.isArray(row) || row.length !== 10 || !bound(mode,0,1) || !bound(x,0,1200)
        || !bound(y,-330,330) || !bound(w,4,48) || !bound(h,4,16) || !bound(step,1,4)
        || !bound(rx,0,8) || !bound(ry,0,12) || !bound(score,35,99) || typeof bytes !== 'string'
        || Buffer.from(bytes,'base64').length !== w*h || Buffer.from(bytes,'base64').toString('base64') !== bytes) return '';
      rows.push(`new Texture(${row.slice(0,9).join(',')},"${bytes}")`);
    }
    return `FastMs=${cfg.fastMs}; SteadyMs=${cfg.steadyMs}; BurstMs=${cfg.burstMs}; Textures=new Texture[]{${rows.join(',')}};`;
  } catch { return ''; }
}

// Only bounded numeric data crosses into the watcher; never evaluate a downloaded script.
function withSceneRules(script, root) {
  if (!root) return script;
  const textures = textureConfig(root);
  if (textures) script = script.replace('/*scene-config*/', `/*scene-config*/ ${textures}`);
  try {
    const file = path.join(root, 'catalog', 'pc-overlay-rules.json');
    if (fs.statSync(file).size > 8192) return script;
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (cfg.schema !== 1 || typeof cfg.enabled !== 'boolean') return script;
    const keys = ['exitRed', 'exitGlyph', 'clock', 'portraits', 'boardWest', 'boardEast', 'centerDark', 'centerPaper', 'railEdges', 'exitEdges', 'reserveEdges', 'exchangeEdges'];
    const rows = keys.map(key => cfg.regions[key]);
    // Existing signed slots predate the ready-state anchors.
    rows.push(cfg.regions.readyButton ?? [325,27,379,42,145,18],
      cfg.regions.readyBanner ?? [125,194,260,210,125,12],
      cfg.regions.readySeats ?? [338,42,370,56,125,3],
      cfg.regions.emoteDark ?? [7,150,87,185,50,25],
      cfg.regions.emoteCyan ?? [7,150,87,185,145,7],
      cfg.regions.spectatorBar ?? [147,181,237,189,80,55],
      cfg.regions.spectatorText ?? [165,181,218,189,195,6],
      cfg.regions.settlementBanner ?? [201,92,260,126,140,55],
      cfg.regions.spectatorCyan ?? [147,181,237,189,100,65],
      cfg.regions.broadcastTop ?? [130,74,265,96,105,45],
      cfg.regions.broadcastBottom ?? [130,123,265,139,105,30]);
    if (!Number.isInteger(cfg.confirmFrames) || cfg.confirmFrames < 1 || cfg.confirmFrames > 5
      || !rows.every(row => Array.isArray(row) && row.length === 6 && row.every(Number.isSafeInteger)
        && row[0] >= 0 && row[0] < row[2] && row[2] <= 384 && row[1] >= 0 && row[1] < row[3] && row[3] <= 216
        && row[4] > 0 && row[4] <= 255 && row[5] > 0 && row[5] <= 100)) return script;
    return script.replace('/*scene-config*/',
      `SceneConfirm = ${cfg.enabled ? cfg.confirmFrames : 0}; SceneRules = new int[] { ${rows.flat().join(',')} };` +
      (Number.isInteger(cfg.priceOffsetV31) && cfg.priceOffsetV31 >= 140 && cfg.priceOffsetV31 <= 160
        ? ` PriceOffsetV31 = ${cfg.priceOffsetV31};` : '') +
      (Number.isInteger(cfg.detailProbeX) && cfg.detailProbeX >= 455 && cfg.detailProbeX <= 470
        ? ` DetailProbeX = ${cfg.detailProbeX};` : ''));
  } catch { return script; }
}

const PS_VIEWPORT_WATCHER_SCRIPT = String.raw`
param([int]$PrtsPid = 0)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$cs = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PrtsGameViewportWatcher {
  const uint TH32CS_SNAPPROCESS = 0x00000002;
  const uint GW_HWNDPREV = 3;
  const uint GA_ROOT = 2;
  const int GWL_EXSTYLE = -20;
  const long WS_EX_TRANSPARENT = 0x00000020L;
  const long WS_EX_TOOLWINDOW = 0x00000080L;
  const long WS_EX_LAYERED = 0x00080000L;
  const uint LWA_ALPHA = 0x00000002;
  const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
  const int DWMWA_CLOAKED = 14;
  const int VK_LBUTTON = 0x01;
  const uint SRCCOPY = 0x00CC0020;
  const uint DIB_RGB_COLORS = 0;
  const uint BI_RGB = 0;
  const int ACTIVE_POLL_MS = 100;
  const int IDLE_POLL_MS = 1000;
  const int REDISCOVERY_MS = 2500;
  const int SHOP_CHECK_INTERVAL_MS = 220;
  const int SHOP_STEADY_INTERVAL_MS = 450;
  const int COMPANION_CHECK_INTERVAL_MS = 160;
  const int COMPANION_STEADY_INTERVAL_MS = 240;
  const int FOCUS_SETTLE_GRACE_MS = 450;
  const int BLACK_BAR_CHECK_INTERVAL_MS = 3500;
  const double BLACK_BAR_WIDE_ASPECT_MIN = 1.98;
  const double BLACK_BAR_TALL_ASPECT_MAX = 1.74;
  const int MAX_CAPTURE_W = 8192;
  const int MAX_CAPTURE_H = 2600;

  static volatile bool _checkShopUi = false;
  static volatile bool _allowUnfocused;
  static volatile bool _checkCompanionUi = false;
  static volatile int _uiScale = 100;
  static volatile int _totalSlots = 5;
  static volatile string _preferredClient = "none";
  static volatile int _minAnchorsRequired = 3;
  static volatile int _hideConfirmTicks = 2;
  static volatile int _cfgSeq = 0;
  static volatile bool _shopResetPending = false;
  static readonly ManualResetEventSlim _wakeEvent = new ManualResetEventSlim(false);

  static readonly HashSet<string> PcExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "arknights.exe"
  };
  static readonly HashSet<string> MumuExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "mumunxdevice.exe",
    "mumuplayer.exe",
    "nemuplayer.exe"
  };
  static readonly HashSet<string> LdExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "dnplayer.exe"
  };
  static readonly HashSet<string> OtherEmulatorExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "hd-player.exe",
    "nox.exe",
    "memu.exe"
  };
  static readonly HashSet<string> TitleGatedEmulatorExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "crosvm.exe"
  };
  static readonly string[] ExcludedHubKeywords = new string[] {
    "\u591A\u5F00\u5668",
    "\u6E38\u620F\u4E2D\u5FC3",
    "\u5E94\u7528\u4E2D\u5FC3",
    "\u6A21\u62DF\u5668\u4E2D\u5FC3",
    "\u96F7\u7535\u5708",
    "multi-instance",
    "multi instance",
    "app center",
    "ldmultiplayer",
    "ldstore"
  };
  static readonly HashSet<string> IgnoredShellClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Progman",
    "WorkerW",
    "NotifyIconOverflowWindow",
    "CiceroUIWndFrame",
    "MSCTFIME UI",
    "IME",
    "TaskListThumbnailWnd",
    "Shell_InputSwitchTopLevelWindow",
    "MultitaskingViewFrame",
    "TaskSwitcherWnd",
    "XamlExplorerHostIslandWindow",
    "ForegroundStaging"
  };

  [StructLayout(LayoutKind.Sequential)]
  struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BITMAPINFOHEADER {
    public uint biSize;
    public int biWidth;
    public int biHeight;
    public ushort biPlanes;
    public ushort biBitCount;
    public uint biCompression;
    public uint biSizeImage;
    public int biXPelsPerMeter;
    public int biYPelsPerMeter;
    public uint biClrUsed;
    public uint biClrImportant;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BITMAPINFO {
    public BITMAPINFOHEADER bmiHeader;
    public uint bmiColors0;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32W {
    public uint dwSize;
    public uint cntUsage;
    public uint th32ProcessID;
    public IntPtr th32DefaultHeapID;
    public uint th32ModuleID;
    public uint cntThreads;
    public uint th32ParentProcessID;
    public int pcPriClassBase;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
    public string szExeFile;
  }

  class TargetInfo {
    public string Client;
    public IntPtr TopHwnd;
    public IntPtr RenderHwnd;
    public uint GamePid;
    public uint RenderPid;
    public RECT Rect;
  }

  struct RoiStats {
    public int Count;
    public double MeanLum;
    public double StdLum;
    public double MinLum;
    public double MaxLum;
    public double MeanSat;
    public double GreyPct;
    public double DarkPct;
    public double GoldPct;
    public double AchromBrightPct;
    public double DarkNavyPct;
  }

  sealed class ShopStripCapture : IDisposable {
    IntPtr _memDc = IntPtr.Zero;
    IntPtr _hBitmap = IntPtr.Zero;
    IntPtr _oldObj = IntPtr.Zero;
    IntPtr _bitsPtr = IntPtr.Zero;
    int _width = 0;
    int _height = 0;
    byte[] _buffer = null;

    bool EnsureBuffer(int w, int h) {
      if (w <= 0 || h <= 0 || w > MAX_CAPTURE_W || h > MAX_CAPTURE_H) return false;
      if (_memDc != IntPtr.Zero && _hBitmap != IntPtr.Zero && _width == w && _height == h) return true;
      ReleaseResources();
      _memDc = CreateCompatibleDC(IntPtr.Zero);
      if (_memDc == IntPtr.Zero) return false;
      BITMAPINFO bmi = new BITMAPINFO();
      bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
      bmi.bmiHeader.biWidth = w;
      bmi.bmiHeader.biHeight = -h;
      bmi.bmiHeader.biPlanes = 1;
      bmi.bmiHeader.biBitCount = 32;
      bmi.bmiHeader.biCompression = BI_RGB;
      IntPtr bits;
      _hBitmap = CreateDIBSection(_memDc, ref bmi, DIB_RGB_COLORS, out bits, IntPtr.Zero, 0);
      if (_hBitmap == IntPtr.Zero || bits == IntPtr.Zero) {
        ReleaseResources();
        return false;
      }
      _bitsPtr = bits;
      _oldObj = SelectObject(_memDc, _hBitmap);
      _width = w;
      _height = h;
      _buffer = new byte[w * h * 4];
      return true;
    }

    public bool Thumbnail(int x, int y, int w, int h, out byte[] pixels) {
      pixels = null;
      if (w < 160 || h < 90 || !EnsureBuffer(384, 216)) return false;
      IntPtr dc = GetDC(IntPtr.Zero);
      if (dc == IntPtr.Zero) return false;
      try {
        // COLORONCOLOR drops source rows instead of combining glyphs with their dark background.
        if (SetStretchBltMode(_memDc, 3) == 0) return false;
        if (!StretchBlt(_memDc, 0, 0, 384, 216, dc, x, y, w, h, SRCCOPY)) return false;
        if (!GdiFlush()) return false;
        Marshal.Copy(_bitsPtr, _buffer, 0, 384 * 216 * 4);
        pixels = _buffer;
        return true;
      } finally { ReleaseDC(IntPtr.Zero, dc); }
    }

    public bool Capture(int srcX, int srcY, int w, int h, out byte[] bgra) {
      bgra = null;
      if (!EnsureBuffer(w, h)) return false;
      IntPtr screenDc = GetDC(IntPtr.Zero);
      if (screenDc == IntPtr.Zero) return false;
      try {
        if (!BitBlt(_memDc, 0, 0, w, h, screenDc, srcX, srcY, SRCCOPY)) return false;
        if (!GdiFlush()) return false;
        Marshal.Copy(_bitsPtr, _buffer, 0, w * h * 4);
        bgra = _buffer;
        return true;
      } finally {
        ReleaseDC(IntPtr.Zero, screenDc);
      }
    }

    void ReleaseResources() {
      if (_memDc != IntPtr.Zero && _oldObj != IntPtr.Zero) {
        try { SelectObject(_memDc, _oldObj); } catch {}
        _oldObj = IntPtr.Zero;
      }
      if (_hBitmap != IntPtr.Zero) {
        try { DeleteObject(_hBitmap); } catch {}
        _hBitmap = IntPtr.Zero;
      }
      if (_memDc != IntPtr.Zero) {
        try { DeleteDC(_memDc); } catch {}
        _memDc = IntPtr.Zero;
      }
      _bitsPtr = IntPtr.Zero;
      _width = 0;
      _height = 0;
    }

    public void Dispose() {
      ReleaseResources();
      _buffer = null;
    }
  }

  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);

  [DllImport("shcore.dll")]
  static extern int SetProcessDpiAwareness(int value);

  [DllImport("user32.dll")]
  static extern bool SetProcessDPIAware();

  [DllImport("user32.dll")]
  static extern uint GetDpiForWindow(IntPtr hwnd);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr hObject);

  [DllImport("user32.dll")]
  static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  static extern bool IsWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetWindowTextLengthW(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll")]
  static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

  [DllImport("user32.dll")]
  static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

  [DllImport("user32.dll")]
  static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
  static extern int GetWindowLong32(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
  static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll")]
  static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint crKey, out byte bAlpha, out uint dwFlags);

  [DllImport("user32.dll")]
  static extern short GetAsyncKeyState(int vKey);

  [DllImport("user32.dll")]
  static extern IntPtr GetDC(IntPtr hWnd);

  [DllImport("user32.dll")]
  static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

  [DllImport("gdi32.dll")]
  static extern IntPtr CreateCompatibleDC(IntPtr hdc);

  [DllImport("gdi32.dll")]
  static extern bool DeleteDC(IntPtr hdc);

  [DllImport("gdi32.dll")]
  static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint iUsage, out IntPtr ppvBits, IntPtr hSection, uint dwOffset);

  [DllImport("gdi32.dll")]
  static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

  [DllImport("gdi32.dll")]
  static extern bool DeleteObject(IntPtr hObject);

  [DllImport("gdi32.dll")]
  static extern int SetStretchBltMode(IntPtr dc, int mode);
  [DllImport("gdi32.dll")]
  static extern bool StretchBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, int sw, int sh, uint op);
  [DllImport("gdi32.dll")]
  static extern bool GdiFlush();
  [DllImport("gdi32.dll")]
  static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, uint dwRop);

  [DllImport("dwmapi.dll")]
  static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

  [DllImport("dwmapi.dll")]
  static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

  static void EnablePerMonitorDpiAwareness() {
    try {
      IntPtr prev = SetProcessDpiAwarenessContext(new IntPtr(-4));
      if (prev != IntPtr.Zero) return;
    } catch {}
    try {
      int hr = SetProcessDpiAwareness(2);
      if (hr == 0 || hr == unchecked((int)0x80070005)) return;
    } catch {}
    try {
      SetProcessDPIAware();
    } catch {}
  }

  static double GetWindowDpiScale(IntPtr hwnd) {
    try {
      uint dpi = GetDpiForWindow(hwnd);
      if (dpi >= 48 && dpi <= 480) return dpi / 96.0;
    } catch {}
    return 1.0;
  }

  static int FindJsonValueStart(string json, string key) {
    if (string.IsNullOrEmpty(json)) return -1;
    string needle = "\"" + key + "\"";
    int idx = json.IndexOf(needle, StringComparison.Ordinal);
    if (idx < 0) return -1;
    int i = idx + needle.Length;
    while (i < json.Length && (json[i] == ' ' || json[i] == '\t')) i++;
    if (i >= json.Length || json[i] != ':') return -1;
    i++;
    while (i < json.Length && (json[i] == ' ' || json[i] == '\t')) i++;
    return i < json.Length ? i : -1;
  }

  static bool TryParseJsonBool(string json, string key, out bool value) {
    value = false;
    int i = FindJsonValueStart(json, key);
    if (i < 0) return false;
    if (i + 4 <= json.Length && string.Compare(json, i, "true", 0, 4, StringComparison.Ordinal) == 0) {
      value = true;
      return true;
    }
    if (i + 5 <= json.Length && string.Compare(json, i, "false", 0, 5, StringComparison.Ordinal) == 0) {
      value = false;
      return true;
    }
    return false;
  }

  static bool TryParseJsonInt(string json, string key, out int value) {
    value = 0;
    int i = FindJsonValueStart(json, key);
    if (i < 0) return false;
    int start = i;
    if (json[i] == '-') i++;
    while (i < json.Length && json[i] >= '0' && json[i] <= '9') i++;
    if (i <= start || (i == start + 1 && json[start] == '-')) return false;
    return int.TryParse(json.Substring(start, i - start), NumberStyles.Integer, CultureInfo.InvariantCulture, out value);
  }

  static bool TryParseJsonString(string json, string key, out string value) {
    value = null;
    int i = FindJsonValueStart(json, key);
    if (i < 0 || json[i] != '"') return false;
    i++;
    int start = i;
    while (i < json.Length && json[i] != '"') {
      if (json[i] == '\\' && i + 1 < json.Length) i += 2;
      else i++;
    }
    if (i >= json.Length) return false;
    value = json.Substring(start, i - start);
    return true;
  }

  static void StartStdinReaderThread() {
    Thread t = new Thread(delegate() {
      try {
        while (true) {
          string line = Console.In.ReadLine();
          if (line == null) break;
          line = line.Trim();
          if (line.Length == 0) continue;

          bool nextCheck = _checkShopUi;
          bool parsedCheck;
          if (TryParseJsonBool(line, "checkShopUi", out parsedCheck)) {
            nextCheck = parsedCheck;
          }

          bool parsedCompanionCheck;
          bool unfocused;
          if (TryParseJsonBool(line, "allowUnfocused", out unfocused)) _allowUnfocused = unfocused;
          if (TryParseJsonBool(line, "checkCompanionUi", out parsedCompanionCheck)) {
            _checkCompanionUi = parsedCompanionCheck;
          }

          int parsedScale;
          if (TryParseJsonInt(line, "uiScale", out parsedScale)) {
            if (parsedScale < 90) parsedScale = 90;
            if (parsedScale > 100) parsedScale = 100;
            _uiScale = parsedScale;
          }

          int parsedSlots;
          if (TryParseJsonInt(line, "totalSlots", out parsedSlots)) {
            if (parsedSlots < 1) parsedSlots = 1;
            if (parsedSlots > 6) parsedSlots = 6;
            _totalSlots = parsedSlots;
          }

          string parsedPref;
          if (TryParseJsonString(line, "preferredClient", out parsedPref)) {
            if (string.Equals(parsedPref, "pc", StringComparison.OrdinalIgnoreCase)) _preferredClient = "pc";
            else if (string.Equals(parsedPref, "mumu", StringComparison.OrdinalIgnoreCase)) _preferredClient = "mumu";
            else if (string.Equals(parsedPref, "ldplayer", StringComparison.OrdinalIgnoreCase)) _preferredClient = "ldplayer";
            else _preferredClient = "none";
          }

          int parsedMinAnchors;
          if (TryParseJsonInt(line, "minAnchorsRequired", out parsedMinAnchors)) {
            if (parsedMinAnchors < 3) parsedMinAnchors = 3;
            if (parsedMinAnchors > 4) parsedMinAnchors = 4;
            _minAnchorsRequired = parsedMinAnchors;
          }

          int parsedHideTicks;
          if (TryParseJsonInt(line, "hideConfirmTicks", out parsedHideTicks)) {
            if (parsedHideTicks < 1) parsedHideTicks = 1;
            if (parsedHideTicks > 5) parsedHideTicks = 5;
            _hideConfirmTicks = parsedHideTicks;
          }

          bool resetExplicit = false;
          bool parsedReset;
          if (TryParseJsonBool(line, "resetShopUi", out parsedReset)) {
            resetExplicit = parsedReset;
          }

          if (!nextCheck || nextCheck != _checkShopUi || resetExplicit) {
            _shopResetPending = true;
          }
          _checkShopUi = nextCheck;

          int parsedSeq;
          if (TryParseJsonInt(line, "seq", out parsedSeq)) {
            _cfgSeq = parsedSeq;
          } else {
            _cfgSeq = _cfgSeq + 1;
          }
          _wakeEvent.Set();
        }
      } catch {}
    });
    t.IsBackground = true;
    t.Start();
  }

  static long GetExStyle(IntPtr hwnd) {
    if (IntPtr.Size == 8) return GetWindowLongPtr64(hwnd, GWL_EXSTYLE).ToInt64();
    return (long)GetWindowLong32(hwnd, GWL_EXSTYLE);
  }

  static bool IsCloaked(IntPtr hwnd) {
    try {
      int cloaked = 0;
      if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) {
        return true;
      }
    } catch {}
    return false;
  }

  static string GetWindowTitle(IntPtr hwnd) {
    int len = GetWindowTextLengthW(hwnd);
    if (len <= 0) return string.Empty;
    if (len > 512) len = 512;
    StringBuilder sb = new StringBuilder(len + 1);
    GetWindowTextW(hwnd, sb, sb.Capacity);
    return sb.ToString().Trim();
  }

  static string GetWindowClass(IntPtr hwnd) {
    StringBuilder sb = new StringBuilder(256);
    int n = GetClassNameW(hwnd, sb, sb.Capacity);
    return n > 0 ? sb.ToString() : string.Empty;
  }

  static bool RectEquals(RECT a, RECT b) {
    return a.Left == b.Left && a.Top == b.Top && a.Right == b.Right && a.Bottom == b.Bottom;
  }

  static bool GetClientRectScreen(IntPtr hwnd, out RECT rect) {
    rect = new RECT();
    RECT cr;
    if (!GetClientRect(hwnd, out cr)) return false;
    if (cr.Right <= cr.Left || cr.Bottom <= cr.Top) return false;
    POINT tl = new POINT();
    tl.X = cr.Left;
    tl.Y = cr.Top;
    POINT br = new POINT();
    br.X = cr.Right;
    br.Y = cr.Bottom;
    if (!ClientToScreen(hwnd, ref tl)) return false;
    if (!ClientToScreen(hwnd, ref br)) return false;
    if (br.X <= tl.X || br.Y <= tl.Y) return false;
    rect.Left = tl.X;
    rect.Top = tl.Y;
    rect.Right = br.X;
    rect.Bottom = br.Y;
    return true;
  }

  static bool GetVisibleFrameRect(IntPtr hwnd, out RECT rect) {
    rect = new RECT();
    try {
      RECT dwmRect;
      if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out dwmRect, Marshal.SizeOf(typeof(RECT))) == 0) {
        if (dwmRect.Right > dwmRect.Left && dwmRect.Bottom > dwmRect.Top) {
          rect = dwmRect;
          return true;
        }
      }
    } catch {}
    if (!GetWindowRect(hwnd, out rect)) return false;
    return rect.Right > rect.Left && rect.Bottom > rect.Top;
  }

  static bool IsArknightsTitle(string title) {
    if (string.IsNullOrEmpty(title)) return false;
    return title.IndexOf("\u660E\u65E5\u65B9\u821F", StringComparison.Ordinal) >= 0
      || title.IndexOf("arknights", StringComparison.OrdinalIgnoreCase) >= 0;
  }

  static bool IsExcludedHubTitle(string title) {
    if (string.IsNullOrEmpty(title)) return false;
    for (int i = 0; i < ExcludedHubKeywords.Length; i++) {
      if (title.IndexOf(ExcludedHubKeywords[i], StringComparison.OrdinalIgnoreCase) >= 0) {
        return true;
      }
    }
    return false;
  }

  static Dictionary<uint, string> SnapshotProcesses(uint prtsPid, out bool prtsAlive) {
    Dictionary<uint, string> map = new Dictionary<uint, string>();
    prtsAlive = (prtsPid == 0);
    IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return map;
    try {
      PROCESSENTRY32W entry = new PROCESSENTRY32W();
      entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
      if (Process32FirstW(snap, ref entry)) {
        do {
          if (prtsPid != 0 && entry.th32ProcessID == prtsPid) {
            prtsAlive = true;
          }
          string exe = entry.szExeFile;
          if (!string.IsNullOrEmpty(exe)) {
            if (PcExes.Contains(exe) || MumuExes.Contains(exe) || LdExes.Contains(exe)) {
              map[entry.th32ProcessID] = exe;
            }
          }
        } while (Process32NextW(snap, ref entry));
      }
    } finally {
      CloseHandle(snap);
    }
    return map;
  }

  static bool HasLargeVisibleChild(IntPtr parentHwnd, long parentArea) {
    bool found = false;
    EnumWindowsProc subCb = delegate(IntPtr sub, IntPtr lp) {
      if (!IsWindowVisible(sub)) return true;
      RECT scr;
      if (!GetClientRectScreen(sub, out scr)) return true;
      long sw = scr.Right - scr.Left;
      long sh = scr.Bottom - scr.Top;
      if (sw > 0 && sh > 0 && (sw * sh) * 100L >= parentArea * 55L) {
        found = true;
        return false;
      }
      return true;
    };
    EnumChildWindows(parentHwnd, subCb, IntPtr.Zero);
    return found;
  }

  static void FindRenderChild(IntPtr topHwnd, RECT outer, bool isMumu, out IntPtr renderHwnd, out RECT renderRect) {
    renderHwnd = topHwnd;
    renderRect = outer;
    int outerW = outer.Right - outer.Left;
    int outerH = outer.Bottom - outer.Top;
    long outerArea = (long)outerW * (long)outerH;
    if (outerArea <= 0) return;

    IntPtr bestHwnd = IntPtr.Zero;
    RECT bestRect = outer;
    int bestTier = 0;
    int bestSubRank = 0;
    long bestArea = 0;

    EnumWindowsProc cb = delegate(IntPtr child, IntPtr lp) {
      if (!IsWindowVisible(child)) return true;
      RECT cr;
      if (!GetClientRectScreen(child, out cr)) return true;
      int cw = cr.Right - cr.Left;
      int ch = cr.Bottom - cr.Top;
      if (cw < 320 || ch < 180) return true;
      if (cr.Left < outer.Left - 8 || cr.Top < outer.Top - 8 || cr.Right > outer.Right + 8 || cr.Bottom > outer.Bottom + 8) {
        return true;
      }
      long area = (long)cw * (long)ch;
      bool isInset = (cw < outerW || ch < outerH);
      string title = GetWindowTitle(child);
      string cls = GetWindowClass(child);
      int tier = 0;
      if (isMumu) {
        if (title.IndexOf("nemudisplay", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("nemudisplay", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("QWindowOwnDC", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("RenderWindow", StringComparison.OrdinalIgnoreCase) >= 0
          || title.IndexOf("RenderWindow", StringComparison.OrdinalIgnoreCase) >= 0) {
          if (area * 100L >= outerArea * 30L) tier = 4;
        } else if (isInset && (title.IndexOf("MuMuNxDevice", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("MuMuNxDevice", StringComparison.OrdinalIgnoreCase) >= 0
          || title.IndexOf("display", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("display", StringComparison.OrdinalIgnoreCase) >= 0)) {
          if (area * 100L >= outerArea * 30L) tier = 3;
        } else if (title.IndexOf("nemuwin", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("nemuwin", StringComparison.OrdinalIgnoreCase) >= 0) {
          if (area * 100L >= outerArea * 30L) tier = 2;
        } else if (area * 100L >= outerArea * 55L) {
          tier = 1;
        }
      } else {
        if (cls.IndexOf("RenderWindow", StringComparison.OrdinalIgnoreCase) >= 0
          || title.IndexOf("RenderWindow", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("TheRender", StringComparison.OrdinalIgnoreCase) >= 0
          || title.IndexOf("TheRender", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("BlueStacksApp", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("ScreenBoardClassWindow", StringComparison.OrdinalIgnoreCase) >= 0
          || title.IndexOf("ScreenBoardClassWindow", StringComparison.OrdinalIgnoreCase) >= 0) {
          if (area * 100L >= outerArea * 30L) tier = 4;
        } else if (cls.IndexOf("subWin", StringComparison.OrdinalIgnoreCase) >= 0
          || title.IndexOf("subWin", StringComparison.OrdinalIgnoreCase) >= 0
          || cls.IndexOf("MainWindowWindow", StringComparison.OrdinalIgnoreCase) >= 0) {
          if (area * 100L >= outerArea * 30L) tier = 2;
        } else if (area * 100L >= outerArea * 55L) {
          tier = 1;
        }
      }
      if (tier <= 0) return true;

      bool isLeaf = !HasLargeVisibleChild(child, area);
      int subRank = 0;
      if (tier == 1) {
        if (isInset && isLeaf) subRank = 3;
        else if (isLeaf) subRank = 2;
        else if (isInset) subRank = 1;
      } else {
        subRank = (isLeaf ? 2 : 0) + (isInset ? 1 : 0);
      }

      bool better = false;
      if (tier > bestTier) {
        better = true;
      } else if (tier == bestTier) {
        if (subRank > bestSubRank) {
          better = true;
        } else if (subRank == bestSubRank) {
          if (tier == 1) {
            better = (bestArea == 0 || area < bestArea);
          } else {
            better = (area > bestArea);
          }
        }
      }

      if (better) {
        bestTier = tier;
        bestSubRank = subRank;
        bestArea = area;
        bestHwnd = child;
        bestRect = cr;
      }
      return true;
    };

    EnumChildWindows(topHwnd, cb, IntPtr.Zero);
    if (bestHwnd != IntPtr.Zero) {
      renderHwnd = bestHwnd;
      renderRect = bestRect;
    }
  }

  static TargetInfo BuildTargetInfo(string client, IntPtr topHwnd, uint topPid, RECT outer, bool isEmulator, bool isMumu) {
    if (!isEmulator) {
      TargetInfo pc = new TargetInfo();
      pc.Client = client;
      pc.TopHwnd = topHwnd;
      pc.RenderHwnd = topHwnd;
      pc.GamePid = topPid;
      pc.RenderPid = topPid;
      pc.Rect = outer;
      return pc;
    }
    IntPtr renderHwnd;
    RECT renderRect;
    FindRenderChild(topHwnd, outer, isMumu, out renderHwnd, out renderRect);
    uint renderPid;
    GetWindowThreadProcessId(renderHwnd, out renderPid);
    TargetInfo t = new TargetInfo();
    t.Client = client;
    t.TopHwnd = topHwnd;
    t.RenderHwnd = renderHwnd;
    t.GamePid = topPid;
    t.RenderPid = renderPid;
    t.Rect = renderRect;
    return t;
  }

  static TargetInfo DiscoverTarget(Dictionary<uint, string> procMap, string preferredClient, out bool minimizedFound, out IntPtr minimizedHwnd) {
    minimizedFound = false;
    minimizedHwnd = IntPtr.Zero;
    if (procMap.Count == 0) return null;

    IntPtr pcHwnd = IntPtr.Zero;
    uint pcPid = 0;
    RECT pcRect = new RECT();
    int pcTier = -1;
    long pcArea = 0;

    IntPtr mumuHwnd = IntPtr.Zero;
    uint mumuPid = 0;
    RECT mumuOuter = new RECT();
    int mumuTier = -1;
    long mumuArea = 0;

    IntPtr ldHwnd = IntPtr.Zero;
    uint ldPid = 0;
    RECT ldOuter = new RECT();
    int ldTier = -1;
    long ldArea = 0;

    IntPtr emuHwnd = IntPtr.Zero;
    uint emuPid = 0;
    RECT emuOuter = new RECT();
    int emuTier = -1;
    long emuArea = 0;

    bool foundMinimized = false;
    IntPtr firstMinimizedHwnd = IntPtr.Zero;

    EnumWindowsProc cb = delegate(IntPtr hwnd, IntPtr lp) {
      if (!IsWindowVisible(hwnd) || IsCloaked(hwnd)) return true;
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      string exe;
      if (!procMap.TryGetValue(pid, out exe)) return true;

      long exStyle = GetExStyle(hwnd);
      if ((exStyle & (WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT)) != 0) return true;

      string title = GetWindowTitle(hwnd);
      if (IsExcludedHubTitle(title)) return true;

      if (IsIconic(hwnd)) {
        if (!foundMinimized && (PcExes.Contains(exe) || !string.IsNullOrEmpty(title))) {
          foundMinimized = true;
          firstMinimizedHwnd = hwnd;
        }
        return true;
      }

      RECT cr;
      if (!GetClientRectScreen(hwnd, out cr)) return true;
      int w = cr.Right - cr.Left;
      int h = cr.Bottom - cr.Top;
      if (w < 480 || h < 270) return true;

      long area = (long)w * (long)h;

      if (PcExes.Contains(exe)) {
        int tier = IsArknightsTitle(title) ? 2 : (string.IsNullOrEmpty(title) ? 0 : 1);
        if (tier > pcTier || (tier == pcTier && area > pcArea)) {
          pcTier = tier;
          pcArea = area;
          pcHwnd = hwnd;
          pcPid = pid;
          pcRect = cr;
        }
      } else if (MumuExes.Contains(exe)) {
        if (string.IsNullOrEmpty(title)) return true;
        int tier = IsArknightsTitle(title) ? 2 : 1;
        if (tier > mumuTier || (tier == mumuTier && area > mumuArea)) {
          mumuTier = tier;
          mumuArea = area;
          mumuHwnd = hwnd;
          mumuPid = pid;
          mumuOuter = cr;
        }
      } else if (LdExes.Contains(exe)) {
        if (string.IsNullOrEmpty(title)) return true;
        int tier = IsArknightsTitle(title) ? 2 : 1;
        if (tier > ldTier || (tier == ldTier && area > ldArea)) {
          ldTier = tier;
          ldArea = area;
          ldHwnd = hwnd;
          ldPid = pid;
          ldOuter = cr;
        }
      } else if (OtherEmulatorExes.Contains(exe) || (TitleGatedEmulatorExes.Contains(exe) && IsArknightsTitle(title))) {
        if (string.IsNullOrEmpty(title)) return true;
        int tier = IsArknightsTitle(title) ? 2 : 1;
        if (tier > emuTier || (tier == emuTier && area > emuArea)) {
          emuTier = tier;
          emuArea = area;
          emuHwnd = hwnd;
          emuPid = pid;
          emuOuter = cr;
        }
      }
      return true;
    };

    EnumWindows(cb, IntPtr.Zero);
    minimizedFound = foundMinimized;
    minimizedHwnd = firstMinimizedHwnd;

    if (string.Equals(preferredClient, "mumu", StringComparison.Ordinal) && mumuHwnd != IntPtr.Zero) {
      return BuildTargetInfo("mumu", mumuHwnd, mumuPid, mumuOuter, true, true);
    }
    if (string.Equals(preferredClient, "ldplayer", StringComparison.Ordinal) && ldHwnd != IntPtr.Zero) {
      return BuildTargetInfo("ldplayer", ldHwnd, ldPid, ldOuter, true, false);
    }
    if (string.Equals(preferredClient, "emulator", StringComparison.Ordinal) && emuHwnd != IntPtr.Zero) {
      return BuildTargetInfo("emulator", emuHwnd, emuPid, emuOuter, true, false);
    }
    if (string.Equals(preferredClient, "pc", StringComparison.Ordinal) && pcHwnd != IntPtr.Zero) {
      return BuildTargetInfo("pc", pcHwnd, pcPid, pcRect, false, false);
    }

    if (pcHwnd != IntPtr.Zero) {
      return BuildTargetInfo("pc", pcHwnd, pcPid, pcRect, false, false);
    }
    if (mumuHwnd != IntPtr.Zero) {
      return BuildTargetInfo("mumu", mumuHwnd, mumuPid, mumuOuter, true, true);
    }
    if (ldHwnd != IntPtr.Zero) {
      return BuildTargetInfo("ldplayer", ldHwnd, ldPid, ldOuter, true, false);
    }
    if (emuHwnd != IntPtr.Zero) {
      return BuildTargetInfo("emulator", emuHwnd, emuPid, emuOuter, true, false);
    }

    return null;
  }

  static bool IsOccluded(IntPtr topGameHwnd, uint gamePid, uint renderPid, uint prtsPid, RECT clientRect, out bool prtsOccluded) {
    prtsOccluded = false;
    int cw = clientRect.Right - clientRect.Left;
    int ch = clientRect.Bottom - clientRect.Top;
    if (cw <= 0 || ch <= 0) return false;
    long clientArea = (long)cw * (long)ch;
    int bottomTop = clientRect.Top + (int)(ch * 0.65);
    long bottomZoneArea = (long)cw * (long)Math.Max(1, clientRect.Bottom - bottomTop);

    IntPtr cur = GetWindow(topGameHwnd, GW_HWNDPREV);
    int guard = 0;
    while (cur != IntPtr.Zero && guard < 512) {
      guard++;
      if (IsWindowVisible(cur) && !IsIconic(cur)) {
        long exStyle = GetExStyle(cur);
        bool skipByStyle = (exStyle & (WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW)) != 0;
        if (!skipByStyle && (exStyle & WS_EX_LAYERED) != 0) {
          uint crKey;
          byte alpha;
          uint lwaFlags;
          if (GetLayeredWindowAttributes(cur, out crKey, out alpha, out lwaFlags)) {
            if ((lwaFlags & LWA_ALPHA) != 0 && alpha == 0) skipByStyle = true;
          }
        }
        if (!skipByStyle) {
          uint pid;
          GetWindowThreadProcessId(cur, out pid);
          bool ownProcess = (pid == gamePid) || (renderPid != 0 && pid == renderPid);
          if (!ownProcess) {
            string cls = GetWindowClass(cur);
            if (!IgnoredShellClasses.Contains(cls) && !IsCloaked(cur)) {
              RECT wr;
              if (GetVisibleFrameRect(cur, out wr)) {
                int ww = wr.Right - wr.Left;
                int wh = wr.Bottom - wr.Top;
                if (prtsPid != 0 && pid == prtsPid) {
                  double dpiScale = GetWindowDpiScale(cur);
                  if (ww <= (int)(780 * dpiScale) || wh <= (int)(540 * dpiScale)
                      || IsOwnGameOverlayWindow(cur, exStyle, wr, clientRect)) {
                    cur = GetWindow(cur, GW_HWNDPREV);
                    continue;
                  }
                  int pix1 = Math.Max(wr.Left, clientRect.Left);
                  int piy1 = Math.Max(wr.Top, clientRect.Top);
                  int pix2 = Math.Min(wr.Right, clientRect.Right);
                  int piy2 = Math.Min(wr.Bottom, clientRect.Bottom);
                  if (pix2 > pix1 && piy2 > piy1) {
                    long pInterArea = (long)(pix2 - pix1) * (long)(piy2 - piy1);
                    if (pInterArea * 100L >= clientArea * 45L) {
                      prtsOccluded = true;
                    }
                  }
                  cur = GetWindow(cur, GW_HWNDPREV);
                  continue;
                }
                if (ww >= 32 && wh >= 32) {
                  int ix1 = Math.Max(wr.Left, clientRect.Left);
                  int iy1 = Math.Max(wr.Top, clientRect.Top);
                  int ix2 = Math.Min(wr.Right, clientRect.Right);
                  int iy2 = Math.Min(wr.Bottom, clientRect.Bottom);
                  if (ix2 > ix1 && iy2 > iy1) {
                    long interArea = (long)(ix2 - ix1) * (long)(iy2 - iy1);
                    if (interArea * 100L >= clientArea * 15L) return true;
                    int biy1 = Math.Max(wr.Top, bottomTop);
                    int biy2 = Math.Min(wr.Bottom, clientRect.Bottom);
                    if (biy2 > biy1) {
                      long bottomInterArea = (long)(ix2 - ix1) * (long)(biy2 - biy1);
                      if (bottomInterArea * 100L >= bottomZoneArea * 12L || ((ix2 - ix1) >= 260 && (biy2 - biy1) >= 130)) {
                        return true;
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
      cur = GetWindow(cur, GW_HWNDPREV);
    }
    return false;
  }

  static bool IsOwnGameOverlayWindow(IntPtr hwnd, long exStyle, RECT wr, RECT gameClientRect) {
    string title = GetWindowTitle(hwnd);
    if (!string.IsNullOrEmpty(title) && title.IndexOf("\u6E38\u620F\u8986\u5C42", StringComparison.Ordinal) >= 0) {
      return true;
    }
    if ((exStyle & WS_EX_TRANSPARENT) == 0) return false;
    int gw = gameClientRect.Right - gameClientRect.Left;
    int gh = gameClientRect.Bottom - gameClientRect.Top;
    if (gw > 0 && gh > 0) {
      int ix1 = Math.Max(wr.Left, gameClientRect.Left);
      int iy1 = Math.Max(wr.Top, gameClientRect.Top);
      int ix2 = Math.Min(wr.Right, gameClientRect.Right);
      int iy2 = Math.Min(wr.Bottom, gameClientRect.Bottom);
      if (ix2 > ix1 && iy2 > iy1) {
        long interArea = (long)(ix2 - ix1) * (long)(iy2 - iy1);
        long gameArea = (long)gw * (long)gh;
        if (interArea * 100L >= gameArea * 90L) return true;
      }
    }
    return false;
  }

  static bool IsRoiCoveredByOwnPrtsWindow(IntPtr topGameHwnd, uint prtsPid, RECT gameClientRect, RECT roi) {
    if (prtsPid == 0 || roi.Right <= roi.Left || roi.Bottom <= roi.Top) return false;
    IntPtr cur = GetWindow(topGameHwnd, GW_HWNDPREV);
    int guard = 0;
    while (cur != IntPtr.Zero && guard < 512) {
      guard++;
      if (IsWindowVisible(cur) && !IsIconic(cur)) {
        long exStyle = GetExStyle(cur);
        if (!IsCloaked(cur)) {
          uint pid;
          GetWindowThreadProcessId(cur, out pid);
          if (pid == prtsPid) {
            RECT wr;
            if (GetVisibleFrameRect(cur, out wr)) {
              if (IsOwnGameOverlayWindow(cur, exStyle, wr, gameClientRect)) {
                cur = GetWindow(cur, GW_HWNDPREV);
                continue;
              }
              int ix1 = Math.Max(wr.Left, roi.Left);
              int iy1 = Math.Max(wr.Top, roi.Top);
              int ix2 = Math.Min(wr.Right, roi.Right);
              int iy2 = Math.Min(wr.Bottom, roi.Bottom);
              if (ix2 > ix1 && iy2 > iy1) {
                long roiArea = (long)(roi.Right - roi.Left) * (long)(roi.Bottom - roi.Top);
                long interArea = (long)(ix2 - ix1) * (long)(iy2 - iy1);
                if (roiArea > 0 && interArea * 100L >= roiArea * 20L) {
                  return true;
                }
              }
            }
          }
        }
      }
      cur = GetWindow(cur, GW_HWNDPREV);
    }
    return false;
  }

  public static int ResolveUltraWideHorizontalInset(int fullW, int fullH) {
    if (fullW <= 0 || fullH <= 0) return 0;
    double aspect = fullW / (double)fullH;
    if (aspect <= 2.10) return 0;
    int maxInset = (int)Math.Round(fullW * 0.12);
    int raw = (int)Math.Round((fullW - fullH * 2.01) * 0.5);
    if (raw < 0) raw = 0;
    return raw > maxInset ? maxInset : raw;
  }

  public static bool IsCrimsonExitPixel(int r, int g, int b) {
    return r >= 48 && (r - g) >= 25 && (r - b) >= 25 && (10 * r) >= (18 * g) && (10 * r) >= (18 * b);
  }

  public static bool DetectPcHorizontalAnchor(
    byte[] bgra,
    int capW,
    int capH,
    int fullW,
    int fullH,
    out int detectedLeftInset,
    out int detectedRightInset
  ) {
    detectedLeftInset = 0;
    detectedRightInset = 0;
    if (bgra == null || capW < 64 || capH < 48 || fullW < 320 || fullH < 180) return false;
    if (bgra.Length < capW * capH * 4) return false;
    int maxInset = (int)Math.Round(fullW * 0.14);
    int scanBlackLimit = Math.Min(capW - 1, maxInset);

    int blackLeft = 0;
    for (int x = 0; x < scanBlackLimit; x++) {
      int blk = 0;
      int tot = 0;
      for (int iy = 0; iy < 10; iy++) {
        int py = (int)Math.Round(capH * (0.15 + 0.70 * iy / 9.0));
        if (py < 0 || py >= capH) continue;
        int off = (py * capW + x) * 4;
        if (bgra[off] <= 8 && bgra[off + 1] <= 8 && bgra[off + 2] <= 8) blk++;
        tot++;
      }
      if (tot >= 8 && blk * 10 >= tot * 9) blackLeft = x + 1;
      else break;
    }

    double baseScale = Math.Min(Math.Max(1, fullW - blackLeft * 2) / 1920.0, fullH / 1080.0);
    if (baseScale <= 0.0) return false;
    int scanEnd = Math.Min(capW - 1, blackLeft + maxInset + (int)Math.Round(185.0 * baseScale));
    int stepX = Math.Max(1, (int)Math.Floor(baseScale));
    int minDoorW = Math.Max(12, (int)Math.Round(56.0 * baseScale));
    int maxDoorW = Math.Max(minDoorW + 8, (int)Math.Round(118.0 * baseScale));
    int maxGap = Math.Max(3, (int)Math.Round(6.0 * baseScale));

    int runStart = -1, runEnd = -1, bestStart = -1, bestEnd = -1, gap = 0;
    for (int x = blackLeft; x <= scanEnd; x += stepX) {
      int crim = 0;
      for (int iy = 0; iy < 12; iy++) {
        int py = (int)Math.Round((36.0 + 82.0 * (iy + 0.5) / 12.0) * baseScale);
        if (py < 0 || py >= capH) continue;
        int off = (py * capW + x) * 4;
        if (IsCrimsonExitPixel(bgra[off + 2], bgra[off + 1], bgra[off])) crim++;
      }
      if (crim >= 5) {
        if (runStart < 0) runStart = x;
        runEnd = x;
        gap = 0;
      } else if (runStart >= 0) {
        gap += stepX;
        if (gap > maxGap) {
          int rw = runEnd - runStart + 1;
          if (rw >= minDoorW && rw <= maxDoorW) {
            bestStart = runStart;
            bestEnd = runEnd;
            break;
          }
          runStart = -1;
          runEnd = -1;
          gap = 0;
        }
      }
    }
    if (bestStart < 0 && runStart >= 0) {
      int rw = runEnd - runStart + 1;
      if (rw >= minDoorW && rw <= maxDoorW) {
        bestStart = runStart;
        bestEnd = runEnd;
      }
    }
    if (bestStart < 0) return false;

    double doorCenter = (bestStart + bestEnd) * 0.5;
    int rawLeft = (int)Math.Round(doorCenter - 105.6 * baseScale);
    int internalMargin = Math.Max(0, Math.Min(maxInset, rawLeft - blackLeft));
    if (internalMargin <= 6) internalMargin = 0;
    detectedLeftInset = Math.Min(maxInset, blackLeft + internalMargin);
    // A left exit icon alone is not evidence of a right margin. Only use the
    // independent ultrawide estimate; native letterboxing is already trimmed.
    detectedRightInset = ResolveUltraWideHorizontalInset(fullW, fullH);
    return true;
  }

  static bool IsDetailBlueBarPixel(byte[] bgra, int off) {
    int b = bgra[off];
    int g = bgra[off + 1];
    int r = bgra[off + 2];
    return g >= 85 && g <= 230 && r <= 95 &&
      ((b >= 165 && b-r >= 90) || (b >= 128 && b-r >= 78 && g-r >= 38 && b-g >= 28));
  }

  // The HP track ends at x=552 before the numeric label. Ignore the middle
  // covered by our own rail and require both ends across two thick rows.
  static int DetailProbeX = 470;
  // A damaged HP bar ends before DetailProbeX. Its numeric tab follows the
  // moving endpoint, while our own goal strip never starts at the screen edge.
  static bool HasShortDetailBar(byte[] pixels, int w, int h, int left, int row, double sx, double sy) {
    int bottom = row + (int)Math.Round(6*sy);
    if (row + Math.Round(122*sy) >= h || left < 0 || left + Math.Round(610*sx) >= w) return false;
    int x = left + (int)Math.Round(3*sx);
    int limit = left + (int)Math.Round(DetailProbeX*sx);
    int hole = 0;
    for (; x < limit; x++) {
      if (IsDetailBlueBarPixel(pixels,(row*w+x)*4) && IsDetailBlueBarPixel(pixels,(bottom*w+x)*4)) hole = 0;
      else if (++hole > Math.Max(1,(int)Math.Round(2*sx))) break;
    }
    if (x == limit || x-left < 60*sx) return false;
    int label = 0, dark = 0;
    for (int dy=12; dy<=24; dy+=4) {
      int y = row + (int)Math.Round(dy*sy);
      for (int dx=0; dx<90; dx+=4) {
        int px = x + (int)Math.Round(dx*sx);
        if (px < w && IsDetailBlueBarPixel(pixels, (y*w+px)*4)) label++;
      }
    }
    if (label < 32) return false;
    for (int dy=90; dy<=122; dy+=16) for (int dx=470; dx<530; dx+=6) {
      int p = ((row+(int)Math.Round(dy*sy))*w+left+(int)Math.Round(dx*sx))*4;
      if (pixels[p]+2*pixels[p+1]+pixels[p+2] <= 460) dark++;
    }
    return dark >= 21;
  }
  static bool HasDualSideDetailBlueRow(byte[] bgra, int stripW, int stripH, int py, int offsetX, double xScale) {
    if (py < 0 || py >= stripH) return false;
    int rowOff = py * stripW * 4;
    int edgeHit = 0, edgeTot = 0;
    for (int e = 0; e < 3; e++) {
      int px = (int)Math.Round(offsetX + (6.0 + e * 9.0) * xScale);
      if (px < 0 || px >= stripW) continue;
      if (IsDetailBlueBarPixel(bgra, rowOff + px * 4)) edgeHit++;
      edgeTot++;
    }
    if (edgeTot < 2 || edgeHit < 2) return false;
    int lHit = 0, lTot = 0, rHit = 0, rTot = 0;
    for (int i = 0; i < 6; i++) {
      int px = (int)Math.Round(offsetX + (20.0 + 680.0 * (i + 0.5) / 24.0) * xScale);
      if (px < 0 || px >= stripW) continue;
      if (IsDetailBlueBarPixel(bgra, rowOff + px * 4)) lHit++;
      lTot++;
    }
    for (int i = 0; i < 6; i++) {
      int px = (int)Math.Round(offsetX + (DetailProbeX + 2.5 * i) * xScale);
      if (px < 0 || px >= stripW) continue;
      if (IsDetailBlueBarPixel(bgra, rowOff + px * 4)) rHit++;
      rTot++;
    }
    return lTot >= 4 && lHit >= 4 && rTot >= 5 && rHit >= 4;
  }

  public static bool EvaluateOperatorDetailBlueBar(byte[] bgra, int stripW, int stripH, int fullW, int fullH, int stripTopOffset, int offsetX) {
    if (bgra == null || stripW <= 0 || stripH <= 0 || fullW < 320 || fullH < 180) return false;
    if (bgra.Length < stripW * stripH * 4) return false;
    int gameW = Math.Max(1, fullW - Math.Max(0, offsetX) * 2);
    double xScale = Math.Min(gameW / 1920.0, fullH / 1080.0);
    double yScale = fullH / 1080.0;
    if (xScale <= 0.0 || yScale <= 0.0) return false;

    for (int yRef = 430; yRef <= 735; yRef += 3) {
      int py = (int)Math.Round(yRef * yScale) - stripTopOffset;
      if (py < 0 || py >= stripH) continue;
      int rowOff = py * stripW * 4;

      // Both the blue segment and the dark panel must be outside the rail.
      int bottom = (int)Math.Round((yRef + 3) * yScale) - stripTopOffset;
      int from = (int)Math.Round(offsetX + DetailProbeX * xScale);
      int to = (int)Math.Round(offsetX + (DetailProbeX + 13) * xScale);
      if (from < 0 || to >= stripW || bottom >= stripH) continue;
      bool solid = true;
      for (int px = from; px <= to; px++) {
        if (!IsDetailBlueBarPixel(bgra, rowOff + px * 4)
          || !IsDetailBlueBarPixel(bgra, (bottom * stripW + px) * 4)) { solid = false; break; }
      }
      if (!solid) {
        if (HasShortDetailBar(bgra,stripW,stripH,offsetX,py,xScale,yScale)) return true;
        continue;
      }

      // The last portrait rim and the blue goal can share a scanline. Counting
      // thin disconnected pixels made the overlay trigger its own hide/show loop.
      // Match either an unobstructed connected bar OR a thick (>=6 ref-px) bar
      // anchored at the left screen edge when PRTS's 3rd companion bar covers the middle.
      int py2 = (int)Math.Round((yRef + 6) * yScale) - stripTopOffset;
      bool thick = HasDualSideDetailBlueRow(bgra, stripW, stripH, py, offsetX, xScale)
        && HasDualSideDetailBlueRow(bgra, stripW, stripH, py2, offsetX, xScale);
      // 装备详情左端可能被头像覆盖，另验屏边短条和下方生命数值蓝底。
      if (!thick && py2 < stripH) {
        int label = 0, edge = 0;
        for (int i = 0; i < 8; i++) {
          int x = (int)Math.Round(offsetX + (2 + i * 2) * xScale);
          if (IsDetailBlueBarPixel(bgra, rowOff + x*4) && IsDetailBlueBarPixel(bgra, (py2*stripW+x)*4)) edge++;
          x = (int)Math.Round(offsetX + (498 + i * 15) * xScale);
          int y = (int)Math.Round((yRef + 12) * yScale) - stripTopOffset;
          if (x < stripW && y < stripH && IsDetailBlueBarPixel(bgra, (y*stripW+x)*4)) label++;
        }
        if (edge >= 4 && label < 5) {
          // A portrait can hide the middle of a full bar. Verify the numeric
          // tab to the right of the track, not the portrait's coloured rim.
          int tab = 0;
          for (int dy=12; dy<=24; dy+=4) for (int dx=550; dx<640; dx+=4) {
            int x = offsetX + (int)Math.Round(dx*xScale), y = py + (int)Math.Round(dy*yScale);
            if (x < stripW && y < stripH && IsDetailBlueBarPixel(bgra,(y*stripW+x)*4)) tab++;
          }
          thick = tab >= 36;
        } else thick = edge >= 4 && label >= 5;
      }
      if (!thick) {
        int end = (int)Math.Round(offsetX + 610 * xScale);
        if (end >= stripW) continue;
        for (int px = to + 1; px <= end; px++) {
          if (!IsDetailBlueBarPixel(bgra, rowOff + px * 4)
            || !IsDetailBlueBarPixel(bgra, (bottom * stripW + px) * 4)) { solid = false; break; }
        }
        if (!solid) continue;
        int run = 0;
        for (int i = 15; i >= 0; i--) {
          int px = (int)Math.Round(offsetX + (20.0 + 680.0 * (i + 0.5) / 24.0) * xScale);
          if (px < 0 || px >= stripW || !IsDetailBlueBarPixel(bgra, rowOff + px * 4)) break;
          run++;
        }
        if (run < 8) continue;
      }

      int darkCnt = 0;
      int darkTot = 0;
      // Device drawers have a transparent skill heading above the dark body.
      int panelTop = thick ? 90 : 26;
      for (int dy = panelTop; dy <= panelTop + 32; dy += 16) {
        int pyD = (int)Math.Round((yRef + dy) * yScale) - stripTopOffset;
        if (pyD < 0 || pyD >= stripH) continue;
        int dRowOff = pyD * stripW * 4;
        for (int ix = 0; ix < 10; ix++) {
          int pxD = (int)Math.Round(offsetX + (470.0 + 64.0 * (ix + 0.5) / 10.0) * xScale);
          if (pxD < 0 || pxD >= stripW) continue;
          int off = dRowOff + pxD * 4;
          int b = bgra[off];
          int g = bgra[off + 1];
          int r = bgra[off + 2];
          double lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum <= 115.0) darkCnt++;
          darkTot++;
        }
      }
      if (darkTot >= 20 && (darkCnt / (double)darkTot) >= 0.7) {
        return true;
      }
    }
    return false;
  }

  // Coordinates refer to a 384x216 thumbnail of the actual game surface, not the desktop.
  // Zero-mean normalized correlation: sample each small ROI once, then slide
  // over cached luma. Detail labels are left/midline relative; banners use the thumbnail.
  static int FastMs = 100, SteadyMs = COMPANION_STEADY_INTERVAL_MS, BurstMs = 700;
  static Texture[] Textures = new Texture[0];
  sealed class Texture {
    public readonly int mode;
    readonly int x,y,w,h,step,rx,ry,pitch;
    readonly double threshold;
    readonly byte[] reference, gray;
    readonly long sum, variance;
    public Texture(int mode,int x,int y,int w,int h,int step,int rx,int ry,int score,string data) {
      this.mode=mode; this.x=x; this.y=y; this.w=w; this.h=h; this.step=step; this.rx=rx; this.ry=ry;
      reference=Convert.FromBase64String(data); threshold=score*score/10000.0;
      pitch=w*step+2*rx; gray=new byte[pitch*(h*step+2*ry)];
      long sq=0;
      foreach(byte v in reference){sum+=v; sq+=v*v;}
      variance=reference.Length*sq-sum*sum;
    }
    public bool Match(byte[] pixels,int width,int height,double ox,double oy,double sx,double sy) {
      if (variance<=0 || pixels==null || pixels.Length < (long)width*height*4) return false;
      double left=ox+(x-rx)*sx, top=oy+(y-ry)*sy;
      if(left<0 || top<0 || left+(pitch-1)*sx+0.5>=width || top+(gray.Length/pitch-1)*sy+0.5>=height) return false;
      for(int k=0;k<gray.Length;k++) {
        int off=4*((int)(top+(k/pitch)*sy+0.5)*width+(int)(left+(k%pitch)*sx+0.5));
        gray[k]=(byte)((pixels[off]+2*pixels[off+1]+pixels[off+2])/4);
      }
      int n=reference.Length;
      for(int j=0;j<=2*ry;j++) for(int i=0;i<=2*rx;i++) {
        int total=0,sq=0,dot=0,t=0;
        for(int a=0;a<h;a++) {
          int start=(j+a*step)*pitch+i;
          for(int b=0;b<w;b++) {
            int v=gray[start+b*step]; total+=v; sq+=v*v; dot+=v*reference[t++];
          }
        }
        long vv=(long)n*sq-(long)total*total, cross=(long)n*dot-total*sum;
        if(vv>16L*n*n && cross>0 && (double)cross*cross>=threshold*vv*variance) return true;
      }
      return false;
    }
  }
  public enum Cover { Clear, Detail, Popup, Broadcast }
  public static Cover TextureCover(byte[] strip,int w,int h,int fullW,int fullH,int top,int inset,byte[] thumb) {
    double scale=Math.Min((fullW-2*inset)/1200.0,fullH/675.0);
    if(scale<=0) return Cover.Clear;
    bool primary=false, first=true, detail=false;
    foreach(Texture t in Textures) {
      if(t.mode==1) { if(t.Match(thumb,384,216,0,0,1,1)) return Cover.Popup; }
      else if(first) { first=false; primary=t.Match(strip,w,h,inset,fullH*0.5-top,scale,scale); }
      else if(primary && !detail) detail=t.Match(strip,w,h,inset,fullH*0.5-top,scale,scale);
    }
    return detail ? Cover.Detail : Cover.Clear;
  }

  static int SceneConfirm = 2;
  static int[] SceneRules = {
    6,5,28,24,48,30, 6,5,28,24,91,3, 340,2,384,32,130,4, 6,41,27,140,145,4,
    70,50,106,138,68,36, 290,50,346,138,68,36, 115,94,269,132,50,58, 201,94,260,130,210,55,
    6,41,27,140,55,6, 6,5,28,24,55,3, 327,162,383,198,55,10, 2,178,55,215,55,4,
    325,27,379,42,145,18, 125,194,260,210,125,12, 338,42,370,56,125,3,
    7,150,87,185,50,25, 7,150,87,185,145,7, 147,181,237,189,80,55, 165,181,218,189,195,6,
    201,92,260,126,140,55, 147,181,237,189,100,65,
    130,74,265,96,105,45, 130,123,265,139,105,30
  };
  static PrtsGameViewportWatcher() { /*scene-config*/ }

  static bool Region(byte[] pixels, int id, int exclude = -1) {
    int k = id * 6, threshold = SceneRules[k+4], matches = 0, count = 0;
    int skip = exclude * 6;
    for (int y = SceneRules[k+1]; y < SceneRules[k+3]; y++) {
      for (int x = SceneRules[k]; x < SceneRules[k+2]; x++) {
        if (skip >= 0 && x >= SceneRules[skip] && x < SceneRules[skip+2]
          && y >= SceneRules[skip+1] && y < SceneRules[skip+3]) continue;
        int i = (384*y+x)*4, b = pixels[i], g = pixels[i+1], r = pixels[i+2];
        int light = (r+g+b)/3;
        bool hit = id == 0 ? r >= threshold && IsCrimsonExitPixel(r,g,b)
          : id == 2 ? light >= threshold || (r >= 115 && r-g >= 45 && g-b >= 8)
          : id == 12 || id == 18 ? light >= threshold
          : id == 15 ? light < threshold
          : id == 16 ? b >= threshold && b-r > 80 && g-r > 40
          : id == 17 ? r >= threshold && r <= 160 && g-r > 5 && g-r < 25 && Math.Abs(b-g) < 14
          : id == 19 ? light >= threshold && Math.Max(r,Math.Max(g,b))-Math.Min(r,Math.Min(g,b)) < 48
          : id == 20 ? b >= threshold && g-r > 45 && b-r > 55 && Math.Abs(b-g) < 50
          : id == 13 || id == 14 ? g >= threshold && b >= threshold && g-r > 60
          : id >= 8 ? x > 0 && Math.Abs(light - (pixels[i-4]+pixels[i-3]+pixels[i-2])/3) >= threshold
          : id == 6 ? light < threshold
          : light >= threshold && (id != 7 || Math.Max(r,Math.Max(g,b))-Math.Min(r,Math.Min(g,b)) < 24);
        if (hit) matches++;
        count++;
      }
    }
    return count > 0 && matches*100 >= count*SceneRules[k+5];
  }

  static bool ThinCyanText(byte[] pixels) {
    if (!Region(pixels,15) || !Region(pixels,16)) return false;
    // Two 3x3 erosions leave a 5x5 solid core on blue ice, not on text.
    int k = 16*6, cores = 0, cyan = 0;
    for (int y=SceneRules[k+1]; y<SceneRules[k+3]; y++) {
      int run = 0;
      for (int x=SceneRules[k]; x<SceneRules[k+2]; x++) {
        int p = (y*384+x)*4, n = 0;
        for (; n<5 && y-n>=SceneRules[k+1]; n++, p-=384*4)
          if (pixels[p]<SceneRules[k+4] || pixels[p]-pixels[p+2]<=80 || pixels[p+1]-pixels[p+2]<=40) break;
        if (n>0) cyan++;
        run = n==5 ? run+1 : 0;
        if (run>=5) cores++;
      }
    }
    return cores*8 < cyan;
  }

  public static bool Spectating(byte[] thumb) {
    return thumb != null && thumb.Length >= 384*216*4 && (Region(thumb,17) || Region(thumb,20)) && Region(thumb,18);
  }

  // The disabled ready banner has white type and a dark lower edge.
  static bool ReadyBanner(byte[] thumb) {
    int strip = 0, text = 0;
    for (int x=146; x<238; x++) {
      int p = (202*384+x)*4;
      int light = (thumb[p]+thumb[p+1]+thumb[p+2])/3;
      if (light > 210) text++;
      if (light >= 110 && light < 180 && Math.Abs(thumb[p]-thumb[p+2]) < 25
        && thumb[p+6*384*4+1] < 95) strip++;
    }
    return strip >= 55 && text >= 5;
  }

  // 结算横幅会淡出到灰白色。同一列必须同时有上、下两条暗边，排除雪地图块。
  static bool SettlementBanner(byte[] thumb) {
    int k=19*6, top=SceneRules[k+1], bottom=SceneRules[k+3];
    if (top<12 || bottom>205 || bottom-top<10 || !Region(thumb,19)) return false;
    int columns=0;
    for (int x=SceneRules[k]; x<SceneRules[k+2]; x++) {
      int above=0, below=0;
      for (int j=0; j<5; j++) {
        int a=((top+j)*384+x)*4, b=((bottom-5+j)*384+x)*4;
        for (int c=0; c<3; c++) {
          above+=thumb[a+c]-thumb[a+c-12*384*4];
          below+=thumb[b+c]-thumb[b+c+11*384*4];
        }
      }
      if (above>35*15 && below>35*15) columns++;
    }
    return columns*100 >= (SceneRules[k+2]-SceneRules[k])*SceneRules[k+5];
  }

  static bool CentralPopup(byte[] thumb) {
    if (SettlementBanner(thumb)) return true;
    bool dark = Region(thumb,6);
    if (!dark && !Region(thumb,7)) return false;
    if (dark) {
      int inkColumns = 0;
      for (int x=115; x<269; x+=2) {
        for (int y=94; y<132; y+=2) {
          int i=(384*y+x)*4;
          if (thumb[i]+thumb[i+1]+thumb[i+2] > 360) { inkColumns++; break; }
        }
        if (inkColumns>=12) return true;
      }
    }
    int rows = 0;
    for (int y=94; y<132; y+=3) {
      int contrast=0;
      for (int flank=80; flank<=300; flank+=220) for (int x=flank-8; x<=flank+8; x+=4) {
        int i=(384*y+x)*4, light=(thumb[i]+thumb[i+1]+thumb[i+2])/3;
        if (dark ? light >= 50 : light < 190) contrast++;
      }
      rows = contrast>=6 ? rows+1 : 0;
      if (rows>=4) return true;
    }
    return false;
  }

  // 广播纸带进出时上下边会移动，分别找横贯纸面的紫色条，单侧装饰不算。
  static bool BroadcastEdge(byte[] thumb, int id) {
    int k=id*6, width=SceneRules[k+2]-SceneRules[k];
    for (int y=SceneRules[k+1]; y<SceneRules[k+3]; y++) {
      int purple=0;
      for (int x=SceneRules[k]; x<SceneRules[k+2]; x++) {
        int i=(384*y+x)*4, b=thumb[i], g=thumb[i+1], r=thumb[i+2];
        if (b>=SceneRules[k+4] && b-r>27 && b-g>45 && r+25>g) purple++;
      }
      if (purple*100 >= width*SceneRules[k+5]) return true;
    }
    return false;
  }

  static bool PhaseBroadcast(byte[] thumb) {
    return !Region(thumb,6) && BroadcastEdge(thumb,21) && BroadcastEdge(thumb,22);
  }

  static Cover SceneCover(byte[] thumb, bool exitBlocked) {
    if (thumb == null || thumb.Length < 384*216*4) return Cover.Clear;
    if ((!exitBlocked && !Region(thumb,0)) || ThinCyanText(thumb)) return Cover.Popup;
    if (!CentralPopup(thumb)) return Cover.Clear;
    return PhaseBroadcast(thumb) ? Cover.Broadcast : Cover.Popup;
  }

  public static bool CompanionObstructed(byte[] thumb, bool exitBlocked) {
    return SceneCover(thumb,exitBlocked) == Cover.Popup;
  }

  // Bit 1 describes the native rail for scene sampling only. Bit 2 allows a shelf probe.
  public static int SceneMask(byte[] pixels, bool detail) {
    if (SceneConfirm == 0 || detail || pixels == null || pixels.Length < 384*216*4
      || !Region(pixels,0) || !Region(pixels,1) || !Region(pixels,9) || Region(pixels,7)) return 0;
    bool west = Region(pixels,4), east = Region(pixels,5), portraits = Region(pixels,3) && Region(pixels,8);
    // During clock animation require both lower controls and a sharp rail instead.
    if (!Region(pixels,2) && !(west && east && portraits && Region(pixels,10) && Region(pixels,11))) return 0;
    if (west && east && !Region(pixels,6)) return portraits ? 3 : 2;
    // In preparation the right flank may be dark. A visible ready control plus
    // the cyan waiting banner or seats corroborates the rail, never a shelf.
    // The ready button may overlap the clock, including in older signed rules.
    if (portraits && (west || east) && !Region(pixels,6) && Region(pixels,12)
      && (Region(pixels,13) || Region(pixels,14)) && Region(pixels,2,12)) return 1;
    // A full-width roster replaces both board flanks, but not the shop below it.
    return !west && !east && portraits && Region(pixels,6) ? 2 : 0;
  }

  // Only block luminance leaves the watcher; text, colours and raw frames never cross IPC.
  static string LightMap(byte[] pixels) {
    StringBuilder result = new StringBuilder(288);
    for (int y=0; y<216; y+=18) for (int x=0; x<384; x+=16) {
      int sum=0;
      for (int j=y; j<y+18; j++) for (int i=x; i<x+16; i++) {
        int k=(j*384+i)*4;
        sum+=pixels[k]+pixels[k+1]+pixels[k+2];
      }
      result.Append("0123456789abcdef"[sum/(16*18*3*16)]);
    }
    return result.ToString();
  }

  public sealed class SceneGate {
    int leftHits, shopHits, visible, missed;
    public Cover Obstruction { get; private set; }
    public bool BlocksCompanion { get { return Obstruction == Cover.Detail || Obstruction == Cover.Popup; } }
    public bool ProbeShop { get; private set; }
    public bool FreezeBoard { get; private set; }
    bool hardStop;
    public int Sample(byte[] thumb, bool blue, Cover texture) {
      if (SceneConfirm == 0) return Reset();
      if (thumb == null || thumb.Length < 384*216*4) {
        ProbeShop = false;
        FreezeBoard = true;
        return Observe(0);
      }
      Cover cover = texture == Cover.Popup ? Cover.Popup : SceneCover(thumb,false);
      if (cover != Cover.Clear) {
        Reset();
        // 广播仍立即停商店并冻结锚点；同时出现的真实详情优先避让。
        Obstruction = blue || texture == Cover.Detail ? Cover.Popup : cover;
        return 0;
      }
      Obstruction = blue ? Cover.Detail : texture;
      FreezeBoard = Obstruction != Cover.Clear || Spectating(thumb);
      int mask = SceneMask(thumb,false);
      // Weak terrain can request a probe, never paint a shelf by itself.
      hardStop = mask == 1 || ReadyBanner(thumb);
      ProbeShop = !hardStop && Region(thumb,1) && Region(thumb,9);
      return Observe(mask);
    }
    // 无探测时只对新采样计一次 miss，轮询空转不消耗防抖票数。
    public bool NoProbeVisible(bool previous, bool attempted, int limit, ref int misses) {
      if (hardStop || !previous) { misses=0; return false; }
      return !attempted || ++misses < limit;
    }
    public bool ExitCovered { get; private set; }
    public void ObserveExit(bool checking, bool blocked) {
      ExitCovered = checking && blocked;
    }
    public int Reset() {
      leftHits = shopHits = visible = missed = 0;
      Obstruction = Cover.Clear;
      hardStop = true;
      ProbeShop = false;
      FreezeBoard = true;
      ExitCovered = false;
      return 0;
    }
    public int Observe(int mask, bool detailBlue = false) {
      if (detailBlue || SceneConfirm == 0) return Reset();
      // Left rail and shelf can miss independently. Only hold a previously confirmed bit.
      int missing = visible & ~mask;
      visible &= ~(missed & missing);
      missed = missing;
      leftHits = (mask & 1) == 0 ? 0 : Math.Min(5, leftHits+1);
      shopHits = (mask & 2) == 0 ? 0 : Math.Min(5, shopHits+1);
      if (leftHits >= SceneConfirm) visible |= 1;
      if (shopHits >= SceneConfirm) visible |= 2;
      return visible;
    }
  }

  public static int CompanionInterval(bool burst, int steadyTicks, bool locked, int sceneMask) {
    if (burst) return FastMs;
    return steadyTicks >= 2 && (locked || sceneMask == 0) ? SteadyMs : COMPANION_CHECK_INTERVAL_MS;
  }

  // 详情和弹窗已有多项独立证据，首帧避让。自身窗口挡住退出键时仍需两票。
  public sealed class CompanionGate {
    bool hidden;
    int pending;
    public int SteadyTicks { get; private set; }

    public void Reset() {
      hidden = false;
      pending = SteadyTicks = 0;
    }

    void EvaluateBoardHudState(bool veto) {
      if (veto == hidden) {
        pending = 0;
        SteadyTicks = Math.Min(10, SteadyTicks + 1);
        return;
      }
      SteadyTicks = 0;
      if (++pending >= 2) {
        hidden = veto;
        pending = 0;
      }
    }

    public bool CompanionVisible(bool enabled, bool windowClear, bool sampled, bool exitBlocked, bool detailOrPopup) {
      if (!enabled || !windowClear || SceneConfirm == 0) {
        Reset();
        return false;
      }
      if (sampled && detailOrPopup && !hidden) {
        hidden = true;
        pending = SteadyTicks = 0;
      } else if (sampled) EvaluateBoardHudState(detailOrPopup || exitBlocked);
      return !hidden;
    }
  }

  // The game's gold and purple portrait rims may cover the white border.
  // A coloured edge still needs matching top and opposite edges at native pitch.
  static bool PortraitEdge(byte[] pixels, int stride, int start, int x, int y, int dx, int dy) {
    int p = (y - start) * stride + x * 4;
    int lo = Math.Min((int)pixels[p], Math.Min((int)pixels[p+1], (int)pixels[p+2]));
    int light = (pixels[p]+pixels[p+1]+pixels[p+2])/3;
    if (lo < 70 || light < 155) return false;
    int q = p + dy * stride + dx * 4;
    return (pixels[q] + pixels[q+1] + pixels[q+2]) < 3 * (light - 38);
  }

  // Preserve the R4 candidates on ties. Only refine a column after it has
  // passed the common vertical-edge vote; do not rescan the strip per scale.
  static readonly int[] GridScales = { 100, 95, 90, 99, 98, 97, 96, 94, 93, 92, 91 };

  public static bool DetectPortraitAnchor(byte[] pixels, int stripW, int stripH, int start, int w, int h, int right,
      out int left, out int ui) {
    left = -1; ui = 0;
    if (pixels == null || w < 320 || h < 180 || stripW < 64 || stripH < 48 || pixels.Length < stripW * stripH * 4) return false;
    int stride = stripW * 4;
    double unit = Math.Min(w / 1920.0, h / 1080.0);
    int gap = Math.Max(2, (int)Math.Round(3 * unit));
    int tol = Math.Max(2, (int)Math.Round(4 * unit));
    int step = Math.Max(2, (int)Math.Round(8 * unit));
    int endX = Math.Min(stripW - gap - 1, (int)Math.Round(w * 0.14 + 42 * unit));
    int best = 0;
    for (int x = Math.Max(gap, (int)(14 * unit)); x <= endX; x++) {
      int votes = 0;
      for (int y = Math.Max(start, (int)(h * 0.5 - 270 * unit)); y < Math.Min(start + stripH, h * 0.5 + 148 * unit); y += step) {
        if (PortraitEdge(pixels, stride, start, x, y, -gap, 0)) votes++;
      }
      if (votes < 9) continue;
      for (int index = 0; index < GridScales.Length; index++) {
        int pct = GridScales[index];
        int radius = index < 3 ? tol : Math.Max(1, tol / 2);
        int origin = Math.Max(0, (int)Math.Round(x - 34.5 * unit * pct / 100.0));
        double sc = Math.Min((w - origin - right) / 1920.0, unit) * pct / 100.0;
        origin = Math.Max(0, (int)Math.Round(x - 34.5 * sc));
        if (origin <= Math.Max(2, 4 * unit)) origin = 0;
        if (origin > w * 0.14 || sc <= 0) continue;
        int side = (int)Math.Round(107 * sc);
        if (x + side + tol + gap >= stripW) continue;
        // Two-player positions are the middle two rows of the four-player grid.
        for (int count = 4; count >= 3; count--) {
          int matches = 0, quality = 0;
          for (int i = 0; i < count; i++) {
            int top = (int)Math.Round(h * 0.5 + (207.5 + (i + (4-count)*0.5) * 126.4 - 540) * sc);
            if (top - gap - tol < start || top + side + tol + gap >= start + stripH) continue;
            int vertical = 0, horizontal = 0, opposite = 0;
            for (int j = 1; j <= 9; j++) {
              int pos = j * side / 10;
              if (PortraitEdge(pixels, stride, start, x, top + pos, -gap, 0)) vertical++;
            }
            if (vertical < 5) continue;
            // Broad tolerances still admit the original three scales. Rank
            // coincident hits by residuals to both top and right edges.
            int rowError = tol, colError = tol + 1;
            for (int d = -radius; d <= radius; d++) {
              int row = 0, col = 0;
              for (int j = 1; j <= 9; j++) {
                int pos = j * side / 10;
                if (PortraitEdge(pixels, stride, start, x + pos, top + d, 0, -gap)) row++;
                if (PortraitEdge(pixels, stride, start, x + side + d, top + pos, gap, 0)) col++;
              }
              if (row > horizontal) { horizontal = row; rowError = Math.Abs(d); }
              else if (row == horizontal) rowError = Math.Min(rowError, Math.Abs(d));
              if (col > opposite) { opposite = col; colError = Math.Abs(d + 1); }
              else if (col == opposite) colError = Math.Min(colError, Math.Abs(d + 1));
            }
            if (horizontal >= 5 && opposite >= 4) {
              matches++;
              quality += 16 * (vertical + horizontal + opposite) - rowError - colError;
            }
          }
          if (matches >= 2 && quality > best) {
            left = origin; ui = pct; best = quality;
          }
        }
      }
    }
    return best > 0;
  }

  public sealed class BoardAnchor {
    public int Left = -1, Right = -1, Ui;
    public bool Locked { get { return Left >= 0; } }
    int candL, candR, candUi, streak;
    public void Reset() { Left = Right = -1; Ui = streak = 0; }
    public void Freeze() { streak = 0; }
    public void Observe(int width, int natural, int left, int right, int ui, bool blocked, bool spectating = false) {
      // Unknown frames only break a pending streak. A red title may bootstrap
      // near the expected margin, but never move a previously fitted grid.
      int slack = Math.Max(6, (int)Math.Round(width * 0.012));
      bool portraits = ui >= 90 && ui <= 100;
      if (blocked || spectating || left < 0 || right < 0 || Math.Max(left, right) > Math.Round(width * 0.14)
        || (!portraits && (ui != 0 || Locked || Math.Abs(left - natural) > slack))) {
        Freeze();
        return;
      }
      if (streak == 0 || Math.Abs(candL - left) > 6 || Math.Abs(candR - right) > 6 || ui != candUi) {
        candL = left; candR = right; candUi = ui; streak = 1;
      } else if (streak < 3) streak++;
      if (streak < 3) return;
      if (!Locked || Math.Abs(candL - Left) > 3 || Math.Abs(candR - Right) > 3 || Ui != ui) {
        Left = candL; Right = candR; Ui = ui;
      }
    }
  }


  public static bool IsBandPureBlack(byte[] bgra, int w, int h, int nx, int ny) {
    if (bgra == null || w <= 0 || h <= 0 || nx <= 0 || ny <= 0) return false;
    if (bgra.Length < w * h * 4) return false;
    int blackCount = 0;
    int total = 0;
    for (int iy = 0; iy < ny; iy++) {
      int py = (int)Math.Round(h * (iy + 0.5) / ny);
      if (py < 0) py = 0;
      if (py >= h) py = h - 1;
      int rowOff = py * w * 4;
      for (int ix = 0; ix < nx; ix++) {
        int px = (int)Math.Round(w * (ix + 0.5) / nx);
        if (px < 0) px = 0;
        if (px >= w) px = w - 1;
        int off = rowOff + px * 4;
        int b = bgra[off];
        int g = bgra[off + 1];
        int r = bgra[off + 2];
        if (r <= 5 && g <= 5 && b <= 5) blackCount++;
        total++;
      }
    }
    return total > 0 && (blackCount * 100 >= total * 96);
  }

  public static bool ShouldCheckPcBlackBars(int rawW, int rawH) {
    if (rawW < 480 || rawH < 270) return false;
    double aspect = rawW / (double)rawH;
    // Maximized 16:9 windowed clients with titlebar/taskbar (e.g. 2560x1404=1.823, 2560x1369=1.870, 1920x1009=1.903)
    // render edge-to-edge without pillarboxes; only check horizontal black bars above 1.98 aspect.
    return aspect > BLACK_BAR_WIDE_ASPECT_MIN || aspect < BLACK_BAR_TALL_ASPECT_MAX;
  }

  public sealed class TrimGate {
    public bool Active { get; private set; }
    int trimConfirmStreak, trimExitStreak;
    public void Freeze() { trimConfirmStreak = trimExitStreak = 0; }
    public void Reset() { Active = false; Freeze(); }
    public void Observe(bool detected) {
      if (detected) {
        trimExitStreak = 0;
        if (!Active && ++trimConfirmStreak >= 2) Active = true;
      } else {
        trimConfirmStreak = 0;
        if (Active && ++trimExitStreak >= 3) Active = false;
      }
    }
  }

  static bool IsViewportCenterAllBlack(RECT rawCr, int innerW, int innerH, ShopStripCapture barCapture) {
    int rawW = rawCr.Right - rawCr.Left;
    int rawH = rawCr.Bottom - rawCr.Top;
    int cW = Math.Max(32, Math.Min(320, Math.Min(innerW, rawW) / 3));
    int cH = Math.Max(32, Math.Min(240, Math.Min(innerH, rawH) / 3));
    int cX = rawCr.Left + (rawW - cW) / 2;
    int cY = rawCr.Top + (rawH - cH) / 2;
    byte[] centerBuf;
    if (!barCapture.Capture(cX, cY, cW, cH, out centerBuf)) return true;
    return IsBandPureBlack(centerBuf, cW, cH, 12, 10);
  }

  static bool TryTrimPcBlackBars(RECT rawCr, ShopStripCapture barCapture, out RECT trimmedCr) {
    trimmedCr = rawCr;
    int rawW = rawCr.Right - rawCr.Left;
    int rawH = rawCr.Bottom - rawCr.Top;
    if (!ShouldCheckPcBlackBars(rawW, rawH)) return false;
    double aspect = rawW / (double)rawH;
    if (aspect > BLACK_BAR_WIDE_ASPECT_MIN) {
      int innerW = (int)Math.Round(rawH * 16.0 / 9.0);
      int margin = (rawW - innerW) / 2;
      if (margin < 24 || innerW < 320) return false;
      int bandW = Math.Max(8, Math.Min(margin / 2, 240));
      int bandH = Math.Min(rawH, MAX_CAPTURE_H);
      int yOff = (rawH - bandH) / 2;
      byte[] leftBuf;
      if (!barCapture.Capture(rawCr.Left, rawCr.Top + yOff, bandW, bandH, out leftBuf)) return false;
      if (!IsBandPureBlack(leftBuf, bandW, bandH, 8, 24)) return false;
      byte[] rightBuf;
      if (!barCapture.Capture(rawCr.Right - bandW, rawCr.Top + yOff, bandW, bandH, out rightBuf)) return false;
      if (!IsBandPureBlack(rightBuf, bandW, bandH, 8, 24)) return false;
      // Guard against full-black transitions / Alt+Tab dark frames falsely triggering pillarbox trim
      if (IsViewportCenterAllBlack(rawCr, innerW, rawH, barCapture)) return false;
      trimmedCr.Left = rawCr.Left + margin;
      trimmedCr.Top = rawCr.Top;
      trimmedCr.Right = trimmedCr.Left + innerW;
      trimmedCr.Bottom = rawCr.Bottom;
      return true;
    }
    if (aspect < BLACK_BAR_TALL_ASPECT_MAX) {
      int innerH = (int)Math.Round(rawW * 9.0 / 16.0);
      int margin = (rawH - innerH) / 2;
      if (margin < 24 || innerH < 180) return false;
      int bandH = Math.Max(8, Math.Min(margin / 2, 240));
      int bandW = Math.Min(rawW, MAX_CAPTURE_W);
      int xOff = (rawW - bandW) / 2;
      byte[] topBuf;
      if (!barCapture.Capture(rawCr.Left + xOff, rawCr.Top, bandW, bandH, out topBuf)) return false;
      if (!IsBandPureBlack(topBuf, bandW, bandH, 24, 8)) return false;
      byte[] botBuf;
      if (!barCapture.Capture(rawCr.Left + xOff, rawCr.Bottom - bandH, bandW, bandH, out botBuf)) return false;
      if (!IsBandPureBlack(botBuf, bandW, bandH, 24, 8)) return false;
      if (IsViewportCenterAllBlack(rawCr, rawW, innerH, barCapture)) return false;
      trimmedCr.Left = rawCr.Left;
      trimmedCr.Top = rawCr.Top + margin;
      trimmedCr.Right = rawCr.Right;
      trimmedCr.Bottom = trimmedCr.Top + innerH;
      return true;
    }
    return false;
  }

  static RoiStats SampleRoi(byte[] bgra, int stripW, int stripH, double x0, double y0, double x1, double y1, int nx, int ny) {
    RoiStats stats = new RoiStats();
    if (bgra == null || stripW <= 0 || stripH <= 0 || nx <= 0 || ny <= 0) return stats;
    double cx0 = Math.Max(0.0, Math.Min(stripW - 1.0, x0));
    double cx1 = Math.Max(0.0, Math.Min(stripW - 1.0, x1));
    double cy0 = Math.Max(0.0, Math.Min(stripH - 1.0, y0));
    double cy1 = Math.Max(0.0, Math.Min(stripH - 1.0, y1));
    if (cx1 <= cx0 || cy1 <= cy0) return stats;

    double sumLum = 0.0;
    double sumLum2 = 0.0;
    double sumSat = 0.0;
    double minLum = 255.0;
    double maxLum = 0.0;
    int darkCount = 0;
    int goldCount = 0;
    int greyCount = 0;
    int achromBrightCount = 0;
    int darkNavyCount = 0;
    int count = 0;

    double dx = cx1 - cx0;
    double dy = cy1 - cy0;

    for (int iy = 0; iy < ny; iy++) {
      int py = (int)Math.Round(cy0 + dy * (iy + 0.5) / ny);
      if (py < 0) py = 0;
      if (py >= stripH) py = stripH - 1;
      int rowOff = py * stripW * 4;
      for (int ix = 0; ix < nx; ix++) {
        int px = (int)Math.Round(cx0 + dx * (ix + 0.5) / nx);
        if (px < 0) px = 0;
        if (px >= stripW) px = stripW - 1;
        int off = rowOff + px * 4;
        int b = bgra[off];
        int g = bgra[off + 1];
        int r = bgra[off + 2];

        double lum = 0.299 * r + 0.587 * g + 0.114 * b;
        int maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        int minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        double sat = (double)(maxC - minC);

        sumLum += lum;
        sumLum2 += lum * lum;
        sumSat += sat;
        if (lum < minLum) minLum = lum;
        if (lum > maxLum) maxLum = lum;
        if (sat <= 36.0) greyCount++;
        if (lum < 48.0) darkCount++;
        if (r > 155 && g >= 85 && g <= 235 && b < 110 && (r - b) > 75) goldCount++;
        if (lum > 145.0 && sat < 30.0) achromBrightCount++;
        if (r < 68 && g < 85 && b >= 40 && b <= 150 && (b - r) > 12) darkNavyCount++;
        count++;
      }
    }

    if (count <= 0) return stats;
    double meanLum = sumLum / count;
    double variance = (sumLum2 / count) - (meanLum * meanLum);
    stats.Count = count;
    stats.MeanLum = meanLum;
    stats.StdLum = variance > 0.0 ? Math.Sqrt(variance) : 0.0;
    stats.MinLum = minLum;
    stats.MaxLum = maxLum;
    stats.MeanSat = sumSat / count;
    stats.GreyPct = greyCount / (double)count;
    stats.DarkPct = darkCount / (double)count;
    stats.GoldPct = goldCount / (double)count;
    stats.AchromBrightPct = achromBrightCount / (double)count;
    stats.DarkNavyPct = darkNavyCount / (double)count;
    return stats;
  }

  public static bool EvaluateShopUi(byte[] bgra, int stripW, int stripH, int fullW, int fullH, int stripTopOffset, int configuredUiScale, int configuredTotalSlots) {
    return EvaluateShopUi(bgra, stripW, stripH, fullW, fullH, stripTopOffset, configuredUiScale, configuredTotalSlots, 3, -1, -1, false);
  }

  public static bool EvaluateShopUi(byte[] bgra, int stripW, int stripH, int fullW, int fullH, int stripTopOffset, int configuredUiScale, int configuredTotalSlots, int minAnchorsRequired) {
    return EvaluateShopUi(bgra, stripW, stripH, fullW, fullH, stripTopOffset, configuredUiScale, configuredTotalSlots, minAnchorsRequired, -1, -1, false);
  }

  public static bool EvaluateShopUi(byte[] bgra, int stripW, int stripH, int fullW, int fullH, int stripTopOffset, int configuredUiScale, int configuredTotalSlots, int minAnchorsRequired, int overrideLeftInset, int overrideRightInset, bool rightCornerBlockedByPrts) {
    int matchedScale;
    return ScoreShopUi(bgra, stripW, stripH, fullW, fullH, stripTopOffset, configuredUiScale, configuredTotalSlots,
        minAnchorsRequired, overrideLeftInset, overrideRightInset, rightCornerBlockedByPrts, out matchedScale) > 0;
  }

  public static int ScoreShopUi(byte[] bgra, int stripW, int stripH, int fullW, int fullH, int stripTopOffset,
      int configuredUiScale, int configuredTotalSlots, int minAnchorsRequired, int overrideLeftInset,
      int overrideRightInset, bool rightCornerBlockedByPrts, out int matchedScale) {
    bool hasPrices, precise;
    return ScoreShopUi(bgra, stripW, stripH, fullW, fullH, stripTopOffset, configuredUiScale,
        configuredTotalSlots, minAnchorsRequired, overrideLeftInset, overrideRightInset,
        rightCornerBlockedByPrts, out matchedScale, out hasPrices, out precise);
  }

  // A narrow price centre or a dark gap flanked by two card faces is
  // scale-specific. Probe a few pixels on the existing capture, not eleven
  // full sets of ROIs. This is a refinement gate, never a visibility vote.
  static int PriceOffsetV31 = 155;
  static bool GoldPrice(byte[] pixels, int w, int h, double cx, double y, double scale) {
    RoiStats price = SampleRoi(pixels, w, h, cx - 12*scale, y + 7*scale, cx + 12*scale, y + 31*scale, 8, 8);
    return price.GoldPct >= 4.0/64.0 && price.DarkPct >= 0.5;
  }
  // 余额不足时价格变灰，已购槽甚至没有价格。两个同间距圆环须共享动画偏移。
  static readonly double[] RingDirections = { 1, .707, 0, -.707, -1, -.707, 0, .707 };
  static bool GreyPriceGrid(byte[] pixels, int w, int h, double x, double y, double scale, double pitch) {
    double cy=y+17*scale;
    if (cy-20*scale<0 || cy+20*scale>=h-1) return false;
    for (int shift=-4; shift<=14; shift+=2) {
      int rings=0;
      for (int slot=0; slot<4; slot++) {
        double cx=x+(PriceOffsetV31+shift)*scale-slot*pitch;
        if (cx-20*scale<0 || cx+20*scale>=w-1) continue;
        int hits=0;
        for (int j=0; j<8; j++) {
          double dx=scale*RingDirections[j], dy=scale*RingDirections[(j+2)%8];
          int inside=((int)Math.Round(cy+10*dy)*w+(int)Math.Round(cx+10*dx))*4;
          for (int radius=15; radius<=19; radius+=2) {
            int p=((int)Math.Round(cy+radius*dy)*w+(int)Math.Round(cx+radius*dx))*4;
            if (pixels[p+1]>=132 && pixels[p+1]-pixels[inside+1]>=30) {
              hits++;
              break;
            }
          }
        }
        if (hits>=4 && ++rings>=2) return true;
      }
    }
    return false;
  }

  static bool HasFineShopGrid(byte[] pixels, int w, int h, double x, double y, double scale, double pitch) {
    int prices = 0, legacyPrices = 0, gaps = 0;
    for (int i = 0; i < 4; i++) {
      double start = x - i * pitch;
      for (int variant = 0; variant < 2; variant++) {
        double center = start + (variant == 0 ? PriceOffsetV31 : 105) * scale;
        int cx = (int)Math.Round(center);
        if (cx < 0 || cx >= w) continue;
        for (int dy = 13; dy <= 25; dy += 4) {
          int py = (int)Math.Round(y + dy * scale);
          if (py < 0 || py >= h) continue;
          int p = (py * w + cx) * 4;
          int r = pixels[p+2], g = pixels[p+1], b = pixels[p];
          if (r > 155 && g >= 85 && g <= 235 && b < 110 && r - b > 75) {
            if (GoldPrice(pixels, w, h, center, y, scale)) {
              if (variant == 0) prices++; else legacyPrices++;
            }
            break;
          }
        }
      }
      if (i == 3) continue;
      int mid = (int)Math.Round(start - 5 * scale);
      int side = Math.Max(2, (int)Math.Round(12 * scale));
      int row = (int)Math.Round(y + 120 * scale);
      if (mid < side || mid + side >= w || row < 0 || row >= h) continue;
      int gap = (row * w + mid) * 4 + 1;
      if (pixels[gap] + 35 < Math.Min(pixels[gap - 4 * side], pixels[gap + 4 * side])) gaps++;
    }
    if (prices >= 3 || legacyPrices >= 3 || gaps >= 3) return true;
    // During the opening slide all four edges move together, unlike a scale change.
    int delta = Math.Max(1,(int)Math.Round(2*scale));
    for (int shift=0; shift<=8; shift+=2) {
      int edges = 0;
      for (int i=0; i<4; i++) {
        int border = (int)Math.Round(x-i*pitch+shift*scale);
        if (border<delta || border+delta>=w) break;
        int hits=0;
        for (int dy=50; dy<=210; dy+=10) {
          int py = (int)Math.Round(y+dy*scale);
          if (py<0 || py>=h) continue;
          int p=(py*w+border)*4+1;
          if (Math.Abs(pixels[p-delta*4]-pixels[p+delta*4]) >= 30) hits++;
        }
        if (hits<12) break;
        edges++;
      }
      if (edges==4) return true;
    }
    return false;
  }

  static int ScoreShopUi(byte[] bgra, int stripW, int stripH, int fullW, int fullH, int stripTopOffset,
      int configuredUiScale, int configuredTotalSlots, int minAnchorsRequired, int overrideLeftInset,
      int overrideRightInset, bool rightCornerBlockedByPrts, out int matchedScale, out bool hasPrices, out bool precise) {
    matchedScale = 0;
    hasPrices = precise = false;
    int best = 0;
    if (bgra == null || stripW <= 0 || stripH <= 0 || fullW < 320 || fullH < 180) return 0;
    if (bgra.Length < stripW * stripH * 4) return 0;
    int minAnchors = Math.Max(3, Math.Min(4, minAnchorsRequired));

    int leftInset = overrideLeftInset >= 0 ? overrideLeftInset : ResolveUltraWideHorizontalInset(fullW, fullH);
    int rightInset = overrideRightInset >= 0 ? overrideRightInset : ResolveUltraWideHorizontalInset(fullW, fullH);
    int effectiveW = Math.Max(1, fullW - leftInset - rightInset);
    double rightEdge = Math.Max(1.0, (double)(fullW - rightInset));

    int cfgScale = Math.Max(90, Math.Min(100, configuredUiScale));
    bool cornerSeen = false;
    int cfgSlots = Math.Max(1, Math.Min(6, configuredTotalSlots));
    int[] baseSlots = new int[] { cfgSlots, 5, 6, 4 };
    int[] slotCandidates = new int[4];
    int slotCandidateCount = 0;
    for (int i = 0; i < baseSlots.Length; i++) {
      int tot = baseSlots[i];
      bool dup = false;
      for (int j = 0; j < slotCandidateCount; j++) {
        if (slotCandidates[j] == tot) {
          dup = true;
          break;
        }
      }
      if (!dup) slotCandidates[slotCandidateCount++] = tot;
    }

    double baseScale = Math.Min(effectiveW / 1920.0, fullH / 1080.0);

    for (int si = -1; si < GridScales.Length; si++) {
      bool fine = si >= 3;
      if (fine && (!cornerSeen || precise || rightCornerBlockedByPrts)) break;
      int pct = si < 0 ? cfgScale : GridScales[si];
      if (si >= 0 && pct == cfgScale) continue;
      double k = pct / 90.0;
      double scale = baseScale * k;
      double anchor = (k - 1.0) * baseScale;

      double pitch = 220.0 * scale - 13.0 * anchor;
      double s5x = rightEdge - 459.0 * scale - 36.0 * anchor;
      double s5y = (fullH - (1080.0 - 808.0) * scale - 36.0 * anchor) - stripTopOffset;
      double s5w = 210.0 * scale;
      double s5h = 262.0 * scale + 36.0 * anchor;

      if (fine && !HasFineShopGrid(bgra, stripW, stripH, s5x, s5y, scale, pitch)) continue;

      // Anchor 1: Coin badge
      double coinX = s5x + s5w + 18.0 * scale;
      double coinW = Math.Min(rightEdge - coinX - 8.0 * scale, 185.0 * scale);
      double coinY = s5y;
      double coinH = 42.0 * scale;
      bool coinOk = false;
      double fit = 0.0;
      if (!rightCornerBlockedByPrts && coinW > 8.0 && coinH > 4.0) {
        RoiStats coinStats = SampleRoi(bgra, stripW, stripH, coinX, coinY, coinX + coinW, coinY + coinH, 18, 8);
        coinOk = coinStats.Count > 0
          && coinStats.DarkPct >= 0.25
          && coinStats.MeanLum <= 125.0
          && coinStats.GoldPct >= 0.010;
        if (coinOk) fit += Math.Min(1.0, coinStats.GoldPct * 6.0);
      }

      // Anchor 2: Collapse button
      double colX = coinX + 5.0 * scale;
      double colW = coinW - 10.0 * scale;
      double colY = s5y + s5h - 68.0 * scale;
      double colH = 46.0 * scale;
      bool collapseOk = false, tintedCollapse = false, keyedCollapse = false;
      if (!rightCornerBlockedByPrts && colW > 8.0 && colH > 4.0) {
        RoiStats colStats = SampleRoi(bgra, stripW, stripH, colX, colY, colX + colW, colY + colH, 16, 8);
        bool collapseShape = colStats.Count > 0
          && colStats.DarkPct >= 0.10
          && colStats.MeanLum >= 32.0
          && colStats.MeanLum <= 170.0
          && colStats.AchromBrightPct >= 0.028
          && colStats.StdLum >= 22.0
          && colStats.MaxLum >= 160.0;
        collapseOk = collapseShape && colStats.MeanSat <= 36.0;
        // Saturated lettering can skew the mean on a mostly neutral button.
        // Require independent price alignment before accepting this variant.
        tintedCollapse = collapseShape && colStats.GreyPct >= 2.0 / 3.0;
        keyedCollapse = colStats.AchromBrightPct >= 0.02 && colStats.MeanSat <= 55
          && colStats.StdLum >= 22 && colStats.DarkPct >= 0.10 && colStats.MaxLum >= 160;
      }

      // Fast-path: composite requires (coinOk || collapseOk) unless PRTS window covers right corner
      if (!rightCornerBlockedByPrts && !coinOk && !collapseOk && !keyedCollapse) continue;
      cornerSeen = true;

      // Anchor 3: LEVEL button
      bool levelOk = false, keyedLevel = false;
      for (int li = 0; li < slotCandidateCount; li++) {
        int tot = slotCandidates[li];
        int firstSlot = Math.Max(0, Math.Min(5, 6 - tot));
        double fcX = s5x - (5-firstSlot)*pitch;
        double upW = 150.0 * scale;
        double upX = (fcX - 85.0 * scale) - upW / 2.0;
        if (upX < leftInset + 6.0) upX = leftInset + 6.0;
        double upY = s5y;
        double upH = s5h;

        RoiStats upper = SampleRoi(bgra, stripW, stripH, upX + 0.16 * upW, upY + 0.22 * upH, upX + 0.84 * upW, upY + 0.64 * upH, 12, 10);
        RoiStats lower = SampleRoi(bgra, stripW, stripH, upX + 0.16 * upW, upY + 0.70 * upH, upX + 0.84 * upW, upY + 0.93 * upH, 10, 6);
        keyedLevel |= upper.AchromBrightPct >= 0.075 && upper.MeanSat <= 45
          && upper.MinLum <= 80 && upper.MaxLum >= 160 && upper.StdLum >= 20 && lower.MeanLum <= 175;
        if (upper.Count > 0 && lower.Count > 0
          && upper.AchromBrightPct >= 0.22
          && upper.MeanSat <= 34.0
          && upper.MinLum <= 80.0
          && upper.MaxLum >= 160.0
          && upper.StdLum >= 20.0
          && lower.MeanSat <= 34.0
          && lower.MeanLum >= 36.0
          && lower.MeanLum <= 175.0
          && (upper.MeanLum - lower.MeanLum) >= 22.0) {
          levelOk = true;
          break;
        }
      }

      // Anchor 4: Shop cards (slots 2, 3, 4, 5)
      int cardHits = 0, priceHits = 0, legacyPriceHits = 0, keyedHits = 0;
      for (int slot = 2; slot <= 5; slot++) {
        double cx = s5x - (5-slot)*pitch;
        double cy = s5y;
        double cw = 210.0 * scale;
        double ch = s5h;

        // V3.1 的价格右移，阶数贴左上角。两处必须在同一张卡同时命中。
        RoiStats badge = SampleRoi(bgra, stripW, stripH, cx + (PriceOffsetV31-12)*scale, cy,
          cx + (PriceOffsetV31+12)*scale, cy + 24*scale, 8, 8);
        RoiStats corner = SampleRoi(bgra, stripW, stripH, cx + .02*cw, cy + .02*ch, cx + .22*cw, cy + .14*ch, 8, 8);
        bool priceVisible = (badge.GoldPct >= 0.05 && badge.DarkPct >= 0.20)
          || (badge.MinLum < 85 && badge.MaxLum >= 160 && badge.GreyPct >= 0.55);
        bool keyed = priceVisible && corner.DarkPct >= 0.15 && corner.MaxLum >= 150;
        if (keyed) keyedHits++;
        if (coinOk) {
          // 新旧价格行各自成排，不能把两个位置的零散金色拼成一行。
          if (GoldPrice(bgra, stripW, stripH, cx + PriceOffsetV31*scale, cy, scale)) priceHits++;
          if (GoldPrice(bgra, stripW, stripH, cx + 105*scale, cy, scale)) legacyPriceHits++;
        }
        RoiStats tierBox = SampleRoi(bgra, stripW, stripH, cx + 0.11 * cw, cy + 0.09 * ch, cx + 0.29 * cw, cy + 0.25 * ch, 8, 8);
        RoiStats midBox = SampleRoi(bgra, stripW, stripH, cx + 0.16 * cw, cy + 0.28 * ch, cx + 0.84 * cw, cy + 0.72 * ch, 12, 8);
        if (tierBox.Count <= 0 || midBox.Count <= 0) continue;

        bool unbought = tierBox.DarkPct >= 0.24
          && tierBox.MinLum <= 45.0
          && midBox.MeanLum >= 50.0
          && midBox.MeanLum <= 238.0;
        bool bought = midBox.DarkNavyPct >= 0.18
          && midBox.MeanLum >= 10.0
          && midBox.MeanLum <= 78.0
          && tierBox.DarkPct >= 0.28;
        if (unbought || bought || keyed) {
          cardHits++;
          // A neighbouring grid can still hit the dark gaps between cards. Rank
          // by the tier/interior contrast, not just the binary anchor count.
          fit += Math.Max(0.0, Math.Min(1.0, (midBox.MeanLum - tierBox.MeanLum) / 100.0));
        }
      }
      bool cardsOk = (cardHits >= 3);
      if (!cardsOk || (!rightCornerBlockedByPrts && !coinOk && !collapseOk && keyedHits < 3)) continue;
      if (keyedHits >= 3) { levelOk |= keyedLevel; collapseOk |= keyedCollapse; }
      bool greyPrices = !fine && !rightCornerBlockedByPrts && levelOk && keyedHits<3
        && GreyPriceGrid(bgra, stripW, stripH, s5x, s5y, scale, pitch);
      bool goldRow = priceHits >= 3 || legacyPriceHits >= 3;
      bool alignedPrices = goldRow || keyedHits >= 3 || greyPrices;
      if (alignedPrices && tintedCollapse) collapseOk = true;

      int score = (coinOk ? 1 : 0) + (collapseOk ? 1 : 0) + (levelOk ? 1 : 0) + (cardsOk ? 1 : 0);
      if (rightCornerBlockedByPrts ? !(levelOk && cardsOk) : score < minAnchors) continue;
      // Prefer the best supported grid, not the first plausible configured scale.
      // Within one anchor count, a verified price row beats one extra card hit.
      int quality = 1000 * score + (alignedPrices ? 200 : 0) + 100 * cardHits + (int)Math.Round(16.0 * fit);
      bool exact = fine || greyPrices || (!rightCornerBlockedByPrts && HasFineShopGrid(bgra, stripW, stripH, s5x, s5y, scale, pitch));
      // 雪地砖缝也会命中置灰角标。缺少 LEVEL 时必须另有独立价格或精细网格。
      if (!levelOk && !exact && !goldRow) continue;
      if (exact) quality += 300;
      // fit 最多 80 分；同等锚点下，亮度波动和单格差异不推翻精确的配置网格。
      if (exact && pct == cfgScale) quality += 185;
      if (quality > best) { best = quality; matchedScale = pct; hasPrices = alignedPrices; precise = exact; }
    }
    return best;
  }

  public sealed class ShopAnchor {
    public int Inset = -1, Ui;
    public bool Ready { get { return Inset >= 0; } }
    public bool Pending { get { return hits > 0; } }
    int nextInset, nextUi, hits;
    public void Freeze() { hits = 0; }
    public void Reset() { Inset = -1; Ui = hits = 0; }
    public bool Observe(byte[] pixels, int w, int stripH, int h, int top, int configured, int slots,
        int required, int leftHint, bool blocked, bool freezeFit = false, bool detailOnly = false, bool previousVisible = false) {
      int natural = ResolveUltraWideHorizontalInset(w, h);
      int best = 0, inset = -1, scale = 0;
      bool confirmedPrices = false, precise = false;
      // The board's left margin is a hypothesis, never the shop's right edge.
      // Require the shelf's own coin, collapse, level and card evidence.
      int[] candidates = new int[] { natural, 0, leftHint };
      for (int i = 0; i < candidates.Length; i++) {
        int n = candidates[i];
        if (n < 0 || (i > 0 && Math.Abs(n-natural) <= 4) || (i == 2 && (natural == 0 || n <= 4 || blocked))) continue;
        int matched;
        bool prices, exact;
        int quality = ScoreShopUi(pixels, w, stripH, w, h, top, configured, slots, required,
            n, n, blocked, out matched, out prices, out exact);
        if (n != natural && !(prices && exact)) continue;
        if (n == natural && exact) quality += 185;
        if (quality > best) { best = quality; inset = n; scale = matched; confirmedPrices = prices; precise = exact; }
      }
      // Absence is evidence about visibility, never a new coordinate system.
      // Keep a verified grid across purchases, a collapsed shelf and long idle spells.
      if (best == 0 || (!Ready && !(detailOnly ? confirmedPrices && precise : confirmedPrices || precise))) {
        Freeze();
        return false;
      }
      bool baseline = scale == configured && inset == natural;
      // 自然边距冷启动可凭独立价格行累计四票；已就绪后的非基准改位仍需精细网格。
      if (freezeFit || blocked || (Ready && (detailOnly || (!precise && (!baseline || !confirmedPrices))
        || (scale == Ui && Math.Abs(inset - Inset) <= 4)))) {
        Freeze();
        // 旧坐标只能维持已显示的货架，不能让展开动画提前亮框。
        return confirmedPrices || precise || blocked || (previousVisible && Ready && scale == Ui);
      }
      int requiredHits = Ready ? 5 : baseline ? 2 : 4;
      if (hits == 0 || scale != nextUi || Math.Abs(inset - nextInset) > 4) {
        nextInset = inset; nextUi = scale; hits = 1;
      } else hits++;
      if (hits >= requiredHits) { Inset = nextInset; Ui = nextUi; Freeze(); }
      return true;
    }
  }

  public static bool ShelfVisible(bool previous, bool ready, bool raw, bool immediate, int limit, ref int misses) {
    if (!ready || raw || immediate) {
      misses = 0;
      return ready && raw;
    }
    return previous && ++misses < limit;
  }

  public static void Run(int prtsPidInt) {
    EnablePerMonitorDpiAwareness();
    StartStdinReaderThread();
    uint prtsPid = prtsPidInt > 0 ? (uint)prtsPidInt : 0u;
    Stopwatch sw = Stopwatch.StartNew();

    TargetInfo current = null;
    bool minimizedTarget = false;
    IntPtr minimizedHwnd = IntPtr.Zero;
    long lastDiscoveryMs = -10000;
    long shelfSettleUntilMs = -1;
    string lastPreferredClient = _preferredClient;

    IntPtr lastTrimHwnd = IntPtr.Zero;
    RECT lastTrimRawRect = new RECT();
    RECT lastTrimmedRect = new RECT();
    TrimGate trim = new TrimGate();
    long lastTrimCheckMs = -10000;
    bool prevExitCovered = false;
    bool prevForegroundClear = false;
    long focusSettleUntilMs = -10000;

    IntPtr lastTargetRenderHwnd = IntPtr.Zero;
    bool shopUiVisible = false;
    int shopCheckSeq = 0;
    int lastCheckedSeq = -1;
    long lastShopCheckMs = -10000;
    int shopNegStreak = 0;
    int shopSteadyTicks = 0;
    int gdiFailStreak = 0;

    bool companionUiVisible = false;
    CompanionGate companionGate = new CompanionGate();
    long burstUntil = -1;
    long lastCompanionCheckMs = -10000;

    int anchorLastW = -1, anchorLastH = -1;
    BoardAnchor board = new BoardAnchor();
    ShopAnchor shelf = new ShopAnchor();
    int lastConfiguredUi = -1;
    bool freezeShelfFit = true, lastShopCaptureFailed = false;

    bool hasEmitted = false;
    string lastClient = "";
    int lastX = 0, lastY = 0, lastW = 0, lastH = 0, lastRawW = 0, lastRawH = 0;
    bool lastFg = false, lastPrtsFg = false, lastOcc = false, lastPrtsOcc = false, lastDrag = false;
    bool lastShopUiVisible = false, lastShopColdPause = false;
    bool lastCompanionUiVisible = true;
    int lastEmittedShopSeq = -1;
    long lastHwnd = 0;
    bool lastMinimized = false;
    int lastAutoInsetL = -1, lastAutoInsetR = -1;
    int lastBoardUi = 0, lastShelfUi = 0, lastShelfInset = -1;

    SceneGate sceneGate = new SceneGate();
    int sceneMask = 0;
    string lightMap = "";
    long lastMapMs = -10000;
    using (ShopStripCapture stripCapture = new ShopStripCapture())
    using (ShopStripCapture barCapture = new ShopStripCapture())
    using (ShopStripCapture cornerCapture = new ShopStripCapture())
    using (ShopStripCapture sceneCapture = new ShopStripCapture())
    using (ShopStripCapture detailCapture = new ShopStripCapture()) {
      while (true) {
        long nowMs = sw.ElapsedMilliseconds;
        int seenCfgSeq = _cfgSeq;
        bool checkShopUi = _checkShopUi;
        bool checkCompanionUi = _checkCompanionUi;
        int uiScale = _uiScale;
        int totalSlots = _totalSlots;
        string prefClient = _preferredClient;
        int minAnchorsRequired = _minAnchorsRequired;
        int hideConfirmTicks = _hideConfirmTicks;

        if (_shopResetPending) {
          _shopResetPending = false;
          shelf.Freeze();
          shopUiVisible = false;
          shopNegStreak = 0;
          shopSteadyTicks = 0;
          gdiFailStreak = 0;
          lastShopCheckMs = -10000;
        }

        bool prefChanged = !string.Equals(prefClient, lastPreferredClient, StringComparison.Ordinal);
        if (prefChanged) {
          lastPreferredClient = prefClient;
        }

        bool needDiscovery = (current == null)
          || prefChanged
          || !IsWindow(current.TopHwnd)
          || !IsWindowVisible(current.TopHwnd)
          || IsIconic(current.TopHwnd)
          || IsCloaked(current.TopHwnd)
          || (current.RenderHwnd != current.TopHwnd && (!IsWindow(current.RenderHwnd) || !IsWindowVisible(current.RenderHwnd)))
          || (nowMs - lastDiscoveryMs >= REDISCOVERY_MS);

        if (needDiscovery) {
          bool prtsAlive;
          Dictionary<uint, string> procMap = SnapshotProcesses(prtsPid, out prtsAlive);
          if (prtsPid != 0 && !prtsAlive) break;
          current = DiscoverTarget(procMap, prefClient, out minimizedTarget, out minimizedHwnd);
          lastDiscoveryMs = nowMs;
        }

        string client = "none";
        int x = 0, y = 0, width = 0, height = 0, rawW = 0, rawH = 0;
        bool foreground = false;
        bool prtsFocused = false;
        bool occluded = false;
        bool prtsOccluded = false;
        bool dragging = false;

        IntPtr fg = GetForegroundWindow();
        uint fgPid = 0;
        if (fg != IntPtr.Zero) {
          GetWindowThreadProcessId(fg, out fgPid);
          prtsFocused = (prtsPid != 0 && fgPid == prtsPid);
        }

        if (current != null) {
          RECT cr;
          if (!GetClientRectScreen(current.RenderHwnd, out cr)
            || (cr.Right - cr.Left) < 320
            || (cr.Bottom - cr.Top) < 180) {
            current = null;
            lastDiscoveryMs = -10000;
            trim.Reset();
            lastTrimHwnd = IntPtr.Zero;
            prevForegroundClear = false;
          } else {
            client = current.Client;
            rawW = cr.Right - cr.Left;
            rawH = cr.Bottom - cr.Top;
            if (current.RenderHwnd != lastTargetRenderHwnd) {
              lastTargetRenderHwnd = current.RenderHwnd;
              shopUiVisible = false;
              shopNegStreak = 0;
              shopSteadyTicks = 0;
              gdiFailStreak = 0;
              lastShopCheckMs = -10000;
              companionGate.Reset();
              lastCompanionCheckMs = -10000;
              anchorLastW = -1;
              anchorLastH = -1;
              board.Reset();
              shelf.Reset();
            }
            bool gameFocused = (fg != IntPtr.Zero) && (
              fg == current.TopHwnd
              || fg == current.RenderHwnd
              || GetAncestor(fg, GA_ROOT) == current.TopHwnd
              || fgPid == current.GamePid
              || (current.RenderPid != 0 && fgPid == current.RenderPid)
            );
            foreground = gameFocused || prtsFocused;

            bool lbtnDown = (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0;
            // Freeze learning during a press and release animation, never visibility.
            dragging = lbtnDown && gameFocused;
            if (dragging) {
              shelfSettleUntilMs = nowMs + FastMs;
              burstUntil = nowMs + BurstMs;
            }
            bool shelfInMotion = nowMs < shelfSettleUntilMs;

            RECT occRect = cr;
            if (string.Equals(client, "pc", StringComparison.Ordinal)) {
              if (current.RenderHwnd != lastTrimHwnd || !RectEquals(cr, lastTrimRawRect)) {
                lastTrimHwnd = current.RenderHwnd;
                lastTrimRawRect = cr;
                trim.Reset();
                lastTrimCheckMs = -10000;
              } else if (trim.Active) {
                occRect = lastTrimmedRect;
              }
            } else {
              trim.Reset();
              lastTrimHwnd = IntPtr.Zero;
            }

            occluded = IsOccluded(current.TopHwnd, current.GamePid, current.RenderPid, prtsPid, occRect, out prtsOccluded);

            bool foregroundClear = (foreground || _allowUnfocused) && !occluded;
            if (foregroundClear && !prevForegroundClear) {
              // Give DirectX / DWM a short settle window after Alt+Tab return so unsettled black frames
              // never flash companionUiVisible false or trigger false black-bar trimming.
              focusSettleUntilMs = nowMs + FOCUS_SETTLE_GRACE_MS;
              companionGate.Reset();
              trim.Freeze();
            }
            prevForegroundClear = foregroundClear;
            bool inFocusSettle = foregroundClear && (nowMs < focusSettleUntilMs);

            if (string.Equals(client, "pc", StringComparison.Ordinal)) {
              if (ShouldCheckPcBlackBars(rawW, rawH)) {
                if (foregroundClear && !inFocusSettle && !shelfInMotion && (nowMs - lastTrimCheckMs >= BLACK_BAR_CHECK_INTERVAL_MS)) {
                  RECT trimmed;
                  bool detectedTrim = TryTrimPcBlackBars(cr, barCapture, out trimmed);
                  trim.Observe(detectedTrim);
                  if (detectedTrim && trim.Active) lastTrimmedRect = trimmed;
                  lastTrimCheckMs = nowMs;
                }
                if (trim.Active) cr = lastTrimmedRect;
              } else {
                trim.Reset();
              }
            }

            x = cr.Left;
            y = cr.Top;
            width = cr.Right - cr.Left;
            height = cr.Bottom - cr.Top;

            if (width != anchorLastW || height != anchorLastH || lastConfiguredUi != uiScale) {
              sceneMask = sceneGate.Reset();
              companionGate.Reset();
              lastConfiguredUi = uiScale;
              shopUiVisible = false;
              shopNegStreak = shopSteadyTicks = 0;
              freezeShelfFit = true;
              lastCompanionCheckMs = lastShopCheckMs = -10000;
              if (width != anchorLastW || height != anchorLastH) {
                anchorLastW = width;
                anchorLastH = height;
                board.Reset();
                shelf.Reset();
              } else {
                board.Freeze();
                shelf.Freeze();
              }
            }

            int naturalInset = ResolveUltraWideHorizontalInset(width, height);
            int shelfInset = shelf.Inset >= 0 ? shelf.Inset : naturalInset;

            // Never learn coordinates from an idle desktop, an obscured/dragged window,
            // a calibration preview, or a partially opened operator drawer.
            bool probeBoard = checkCompanionUi || checkShopUi;
            if (occluded || prtsOccluded || !foregroundClear || inFocusSettle || shelfInMotion || !probeBoard) {
              board.Freeze();
              shelf.Freeze();
              freezeShelfFit = true;
            }
            bool windowClear = !occluded && !prtsOccluded && foregroundClear && !inFocusSettle;
            if (!probeBoard || !windowClear) sceneMask = sceneGate.Reset();
            if (!checkCompanionUi) sceneGate.ObserveExit(false, false);
            bool sampledCompanion = false, attemptedScene = false, exitBlocked = false;
            if (probeBoard && windowClear) {
              int compIntervalMs = CompanionInterval(nowMs < burstUntil, companionGate.SteadyTicks, board.Locked, sceneMask);
              if (nowMs - lastCompanionCheckMs >= compIntervalMs) {
                attemptedScene = true;
                lastCompanionCheckMs = nowMs;
                int insetX = board.Locked ? board.Left : naturalInset;
                double bScale = Math.Min(width / 1920.0, height / 1080.0);
                int cornerW = Math.Min(width, Math.Max(64, (int)Math.Round(width * 0.16 + 210.0 * bScale)));
                int cornerH = Math.Min(height, Math.Max(48, (int)Math.Round(150.0 * bScale)));
                RECT exitRoi = new RECT();
                exitRoi.Left = cr.Left + insetX + (int)Math.Round(42.0 * bScale);
                exitRoi.Top = cr.Top + (int)Math.Round(34.0 * bScale);
                exitRoi.Right = cr.Left + insetX + (int)Math.Round(144.0 * bScale);
                exitRoi.Bottom = cr.Top + (int)Math.Round(120.0 * bScale);
                exitBlocked = IsRoiCoveredByOwnPrtsWindow(current.TopHwnd, prtsPid, cr, exitRoi);
                int detL = -1, detR = -1, detUi = 0;
                // Reuse a single left-side strip for the detail check and portrait fit.
                int stripTop = Math.Max(0, (int)Math.Round(height * 165.0 / 1080));
                int stripBot = Math.Min(height, (int)Math.Round(height * 805.0 / 1080));
                int dStripH = stripBot - stripTop;
                int dStripW = Math.Min(width, Math.Max(160, (int)Math.Round(width * 0.14 + 740.0 * bScale)));
                byte[] detailBuf;
                if (detailCapture.Capture(cr.Left, cr.Top + stripTop, dStripW, dStripH, out detailBuf)) {
                  byte[] thumb = null;
                  int right = board.Locked ? board.Right : naturalInset;
                  bool hasThumb = !exitBlocked && sceneCapture.Thumbnail(cr.Left + insetX, cr.Top, width-insetX-right, height, out thumb);
                  bool blue = EvaluateOperatorDetailBlueBar(detailBuf, dStripW, dStripH, width, height, stripTop, insetX)
                    || (insetX > 0 && EvaluateOperatorDetailBlueBar(detailBuf, dStripW, dStripH, width, height, stripTop, 0));
                  Cover texture = TextureCover(detailBuf, dStripW, dStripH, width, height, stripTop, insetX, thumb);
                  sampledCompanion = hasThumb || exitBlocked;
                  sceneMask = sceneGate.Sample(thumb,blue,texture);
                  if (hasThumb && sceneMask != 0 && (lightMap.Length == 0 || nowMs - lastMapMs >= 1000)) {
                    lightMap = LightMap(thumb);
                    lastMapMs = nowMs;
                  }
                  freezeShelfFit = !foregroundClear || !sceneGate.ProbeShop;
                  if (hasThumb && !sceneGate.FreezeBoard && foregroundClear && !shelfInMotion) {
                    if (DetectPortraitAnchor(detailBuf, dStripW, dStripH, stripTop, width, height, naturalInset, out detL, out detUi)) {
                      detR = naturalInset;
                    } else if (!exitBlocked) {
                      byte[] cornerBuf;
                      if (cornerCapture.Capture(cr.Left, cr.Top, cornerW, cornerH, out cornerBuf)) {
                        if (!DetectPcHorizontalAnchor(cornerBuf, cornerW, cornerH, width, height, out detL, out detR)) detL = -1;
                      }
                    }
                  }
                  board.Observe(width, naturalInset, detL, detR, detUi, !hasThumb || sceneGate.Obstruction != Cover.Clear
                    || shelfInMotion || !foregroundClear, sceneGate.FreezeBoard);
                } else {
                  sampledCompanion = exitBlocked;
                  board.Freeze();
                  freezeShelfFit = true;
                  sceneMask = sceneGate.Sample(null,false,Cover.Clear);
                }
                sceneGate.ObserveExit(checkCompanionUi, exitBlocked);
              }
            } else {
              lastCompanionCheckMs = -10000;
            }

            companionUiVisible = companionGate.CompanionVisible(checkCompanionUi, windowClear, sampledCompanion, exitBlocked,
              sceneGate.BlocksCompanion);
            if (checkCompanionUi && sampledCompanion && companionGate.SteadyTicks == 0)
              burstUntil = nowMs + BurstMs;
            if (!checkShopUi || shelfInMotion || freezeShelfFit) shelf.Freeze();
            if (checkShopUi && sceneGate.ProbeShop && windowClear) {
              bool seqChanged = (seenCfgSeq != lastCheckedSeq);
              int shopIntervalMs = nowMs < burstUntil || shelf.Pending || shopNegStreak > 0 ? FastMs
                : shopSteadyTicks >= 2 ? SHOP_STEADY_INTERVAL_MS : SHOP_CHECK_INTERVAL_MS;
              if (seqChanged || nowMs - lastShopCheckMs >= shopIntervalMs
                  || (sampledCompanion && sceneGate.Obstruction == Cover.Detail)) {
                lastShopCheckMs = nowMs;
                int stripTopOffset = (int)(height * 0.66);
                int stripH = height - stripTopOffset;
                int stripW = width;
                if (stripW <= 0 || stripH <= 0 || stripW > MAX_CAPTURE_W || stripH > MAX_CAPTURE_H) {
                  shopUiVisible = false;
                  shopNegStreak = 0;
                  shopSteadyTicks = 2;
                  gdiFailStreak = 3;
                  lastCheckedSeq = seenCfgSeq;
                  shopCheckSeq = seenCfgSeq;
                } else {
                  int effW = Math.Max(1, width - 2 * shelfInset);
                  double sBase = Math.Min(effW / 1920.0, height / 1080.0);
                  double sRight = Math.Max(1.0, (double)(width - shelfInset));
                  RECT rightCornerRoi = new RECT();
                  rightCornerRoi.Left = cr.Left + Math.Max(0, (int)Math.Round(sRight - 220.0 * sBase));
                  rightCornerRoi.Top = cr.Top + stripTopOffset;
                  rightCornerRoi.Right = cr.Left + (int)Math.Round(sRight);
                  rightCornerRoi.Bottom = cr.Bottom;
                  bool rightCornerBlocked = IsRoiCoveredByOwnPrtsWindow(current.TopHwnd, prtsPid, cr, rightCornerRoi);

                  byte[] stripBuf;
                  if (stripCapture.Capture(cr.Left, cr.Top + stripTopOffset, stripW, stripH, out stripBuf)) {
                    gdiFailStreak = 0;
                    bool prevShopVisible = shopUiVisible;
                    bool rawVisible = shelf.Observe(stripBuf, width, stripH, height, stripTopOffset, uiScale,
                      totalSlots, minAnchorsRequired, board.Ui > 0 ? board.Left : -1, rightCornerBlocked, freezeShelfFit || shelfInMotion,
                      sceneGate.Obstruction == Cover.Detail, prevShopVisible);
                    // On a cold start do not paint one frame at the configured
                    // scale while the first detected grid is still unconfirmed.
                    shopUiVisible = ShelfVisible(prevShopVisible, shelf.Ready, rawVisible,
                      sceneGate.Obstruction == Cover.Detail, hideConfirmTicks, ref shopNegStreak);
                    if (!shopUiVisible) shopNegStreak = 0;
                    shopSteadyTicks = prevShopVisible == shopUiVisible ? Math.Min(10, shopSteadyTicks + 1) : 0;
                    lastCheckedSeq = seenCfgSeq;
                    shopCheckSeq = seenCfgSeq;
                  } else {
                    shelf.Freeze();
                    gdiFailStreak++;
                    shopSteadyTicks = 0;
                    shopUiVisible = ShelfVisible(shopUiVisible, shelf.Ready, false, false, hideConfirmTicks, ref shopNegStreak);
                    if (gdiFailStreak >= 3) {
                      shopUiVisible = false;
                      shopNegStreak = 0;
                      lastCheckedSeq = seenCfgSeq;
                      shopCheckSeq = seenCfgSeq;
                    }
                  }
                }
              }
            } else if (!checkShopUi) {
              shopUiVisible = false;
              shopNegStreak = 0;
              shopSteadyTicks = 0;
              gdiFailStreak = 0;
              lastShopCheckMs = -10000;
              lastCheckedSeq = seenCfgSeq;
              shopCheckSeq = seenCfgSeq;
            } else {
              shopUiVisible = sceneGate.NoProbeVisible(shopUiVisible, attemptedScene, hideConfirmTicks, ref shopNegStreak);
              shopSteadyTicks = 0;
              lastShopCheckMs = -10000;
            }
          }
        } else {
          lastTargetRenderHwnd = IntPtr.Zero;
          trim.Reset();
          lastTrimHwnd = IntPtr.Zero;
          prevForegroundClear = false;
          focusSettleUntilMs = -10000;
          shopUiVisible = false;
          shopNegStreak = 0;
          gdiFailStreak = 0;
          lastShopCheckMs = -10000;
          companionGate.Reset();
          lastCompanionCheckMs = -10000;
          anchorLastW = -1;
          anchorLastH = -1;
          board.Reset();
          shelf.Reset();
          if (!checkShopUi) {
            lastCheckedSeq = seenCfgSeq;
            shopCheckSeq = seenCfgSeq;
          }
        }

        if (current == null || minimizedTarget || occluded || prtsOccluded) {
          sceneMask = sceneGate.Reset();
          companionGate.Reset();
          companionUiVisible = shopUiVisible = false;
        }
        bool exitCovered = sceneGate.ExitCovered;
        if (sceneMask == 0) lightMap = "";
        long hwndVal = current != null ? current.TopHwnd.ToInt64() : (minimizedTarget ? minimizedHwnd.ToInt64() : 0L);
        bool minimized = (current == null && minimizedTarget);
        // The protocol timeout must not run before we can sample the first grid.
        bool shopColdPause = checkShopUi && current != null && !shelf.Ready
          && (nowMs < shelfSettleUntilMs || nowMs < focusSettleUntilMs);

        bool changed = !hasEmitted || exitCovered != prevExitCovered || (lightMap.Length > 0 && lastMapMs == nowMs)
          || !string.Equals(client, lastClient, StringComparison.Ordinal)
          || Math.Abs(x - lastX) >= 1
          || Math.Abs(y - lastY) >= 1
          || Math.Abs(width - lastW) >= 1
          || Math.Abs(height - lastH) >= 1
          || rawW != lastRawW || rawH != lastRawH
          || foreground != lastFg
          || prtsFocused != lastPrtsFg
          || occluded != lastOcc
          || prtsOccluded != lastPrtsOcc
          || dragging != lastDrag
          || (gdiFailStreak >= 3) != lastShopCaptureFailed
          || shopColdPause != lastShopColdPause
          || shopUiVisible != lastShopUiVisible
          || companionUiVisible != lastCompanionUiVisible
          || shopCheckSeq != lastEmittedShopSeq
          || hwndVal != lastHwnd
          || minimized != lastMinimized
          || board.Left != lastAutoInsetL || board.Right != lastAutoInsetR
          || board.Ui != lastBoardUi || shelf.Ui != lastShelfUi || shelf.Inset != lastShelfInset;

        if (changed) {
          hasEmitted = true;
          lastClient = client;
          lastX = x;
          lastY = y;
          lastW = width;
          lastH = height;
          lastRawW = rawW;
          lastRawH = rawH;
          lastFg = foreground;
          lastPrtsFg = prtsFocused;
          lastOcc = occluded;
          lastPrtsOcc = prtsOccluded;
          prevExitCovered = exitCovered;
          lastDrag = dragging;
          lastShopCaptureFailed = gdiFailStreak >= 3;
          lastShopUiVisible = shopUiVisible;
          lastShopColdPause = shopColdPause;
          lastCompanionUiVisible = companionUiVisible;
          lastEmittedShopSeq = shopCheckSeq;
          lastHwnd = hwndVal;
          lastMinimized = minimized;
          lastAutoInsetL = board.Left; lastAutoInsetR = board.Right;
          lastBoardUi = board.Ui; lastShelfUi = shelf.Ui; lastShelfInset = shelf.Inset;
          try {
            Console.Out.WriteLine(string.Format(
              CultureInfo.InvariantCulture,
              "{{\"client\":\"{0}\",\"x\":{1},\"y\":{2},\"width\":{3},\"height\":{4},\"foreground\":{5},\"prtsFocused\":{6},\"occluded\":{7},\"prtsOccluded\":{8},\"dragging\":{9},\"shopUiVisible\":{10},\"companionUiVisible\":{11},\"shopCheckSeq\":{12},\"hwnd\":{13},\"minimized\":{14},\"autoInsetLeft\":{15},\"autoInsetRight\":{16},\"autoAnchorLocked\":{17},\"boardUiScale\":{18},\"shopUiScale\":{19},\"shopInset\":{20},\"shopCaptureFailed\":{21},\"shopColdPause\":{22},\"sceneGuard\":true,\"scenePaused\":{24},\"exitCovered\":{25},\"lightMap\":\"{23}\",\"rawWidth\":{26},\"rawHeight\":{27},\"trimActive\":{28}}}",
              client, x, y, width, height,
              foreground ? "true" : "false",
              prtsFocused ? "true" : "false",
              occluded ? "true" : "false",
              prtsOccluded ? "true" : "false",
              dragging ? "true" : "false",
              shopUiVisible ? "true" : "false",
              companionUiVisible ? "true" : "false",
              shopCheckSeq,
              hwndVal,
              minimized ? "true" : "false",
              board.Left, board.Right, board.Locked ? "true" : "false",
              board.Ui, shelf.Ui, shelf.Inset, lastShopCaptureFailed ? "true" : "false",
              shopColdPause ? "true" : "false", sceneMask != 0 ? lightMap : "", SceneConfirm == 0 ? "true" : "false", exitCovered ? "true" : "false",
              rawW, rawH, trim.Active ? "true" : "false"
            ));
            Console.Out.Flush();
          } catch {
            break;
          }
        }

        _wakeEvent.Reset();
        if (_cfgSeq == seenCfgSeq) {
          _wakeEvent.Wait(current != null ? ACTIVE_POLL_MS : IDLE_POLL_MS);
        }
      }
    }
  }
}
'@
Add-Type -TypeDefinition $cs -Language CSharp -ErrorAction Stop
[PrtsGameViewportWatcher]::Run($PrtsPid)
`;

function normalizeOverlayShortcut(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 48) return null;
  if (!/^[A-Za-z0-9+`~_-]+$/.test(trimmed)) return null;
  return trimmed;
}

function normalizeSlotOrderMode(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || !ALLOWED_SLOT_ORDER_MODES.has(trimmed)) return null;
  return trimmed;
}

function clampUiScale(value, fallback = DEFAULT_GAME_OVERLAY_PREFS.uiScale) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(90, Math.min(100, Math.round(num)));
}

function normalizeDetectorOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  if (raw.minAnchorsRequired !== undefined && raw.minAnchorsRequired !== null && typeof raw.minAnchorsRequired !== 'boolean' && raw.minAnchorsRequired !== '') {
    const n = Number(raw.minAnchorsRequired);
    if (Number.isFinite(n)) {
      out.minAnchorsRequired = Math.max(3, Math.min(4, Math.round(n)));
    }
  }
  if (raw.hideConfirmTicks !== undefined && raw.hideConfirmTicks !== null && typeof raw.hideConfirmTicks !== 'boolean' && raw.hideConfirmTicks !== '') {
    const n = Number(raw.hideConfirmTicks);
    if (Number.isFinite(n)) {
      out.hideConfirmTicks = Math.max(1, Math.min(5, Math.round(n)));
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// Only explicit edits create profiles. Window handles, desktop coordinates and
// DPI are deliberately NOT part of the key. Insets are physical, not DIP.
const MAX_CALIBRATION_PROFILES = 24;
const CALIBRATION_FIELDS = {
  left: ['companionOffsetX', 'companionOffsetY', 'companionScale'],
  shop: ['shopOffsetX', 'shopOffsetY', 'shopScale'],
};
const LOCK_FIELD = { left: 'companionPositionLocked', shop: 'shopPositionLocked' };
const CALIBRATION_TARGETS = Object.keys(CALIBRATION_FIELDS);

function calibrationEnv(client, { width, height }) {
  if (normalizeClientSource(client) === 'none'
    || !Number.isInteger(width) || width < 320 || width > 65536
    || !Number.isInteger(height) || height < 180 || height > 65536) return null;
  return { client, width, height };
}

function sameEnv(a, b) {
  return a.client === b.client && a.width === b.width && a.height === b.height;
}

function validScale(value) {
  return Number.isInteger(value) && value >= 90 && value <= 100;
}

function physicalPin(width, left, right, uiScale) {
  if (!Number.isInteger(left) || !Number.isInteger(right) || left < 0 || right < 0
    || Math.max(left, right) > Math.round(width * 0.14)) return null;
  return { left, right, ...(validScale(uiScale) ? { uiScale } : {}) };
}

// Match resolveUltraWideHorizontalInset in the renderer, before DIP conversion.
function standardPin({ width, height }, uiScale) {
  const inset = width / height > 2.10
    ? Math.min(Math.round(width * 0.12), Math.round((width - height * 2.01) * 0.5)) : 0;
  return { left: inset, right: inset, uiScale };
}

function visiblePin(view, target, configured) {
  const anchor = target === 'left' ? view.autoInsets : view.shopInsets;
  if (!anchor) return standardPin(view.physicalRect, configured);
  return {
    left: anchor.physicalLeft, right: anchor.physicalRight,
    uiScale: configured === 100 ? anchor.uiScale ?? 100 : configured,
  };
}

// Match the renderer's reference-pixel offsets and independent multipliers.
function calibrationValues(target, source, base) {
  const [x, y, scale] = CALIBRATION_FIELDS[target];
  const read = (key, min, max, fallback) => Number.isFinite(source?.[key])
    ? Math.max(min, Math.min(max, Math.round(source[key]))) : (base?.[key] ?? fallback);
  return { [x]: read(x, -120, 120, 0), [y]: read(y, -120, 120, 0), [scale]: read(scale, 85, 115, 100) };
}

function completeCalibration(target, source) {
  return CALIBRATION_FIELDS[target].every(key => Number.isFinite(source?.[key]));
}

function readCalibrationGroup(target, source, env, uiScale) {
  let pin = source?.pin;
  if (pin === 'standard') {
    pin = standardPin(env, uiScale);
  } else {
    pin = pin && (target === 'left' || pin.left === pin.right)
      && (pin.uiScale === undefined || validScale(pin.uiScale))
      ? physicalPin(env.width, pin.left, pin.right, pin.uiScale ?? uiScale) : null;
  }
  return { ...calibrationValues(target, source), pin };
}

function calibrationProfile(env, source, uiScale = 100) {
  const profile = { ...env, undo: {} };
  for (const target of CALIBRATION_TARGETS) {
    profile[target] = readCalibrationGroup(target, source?.[target], env, uiScale);
    if (completeCalibration(target, source?.undo?.[target])) {
      profile.undo[target] = readCalibrationGroup(target, source.undo[target], env, uiScale);
    }
  }
  return profile;
}

function readCalibrationProfiles(src, uiScale) {
  const profiles = [];
  // R4 had one global switch and up to four physical shelf pins. Migrate
  // existing pins, never the implicit permission to lock a future viewport.
  const legacy = !Array.isArray(src.calibrationProfiles);
  const rows = legacy ? (src.shopPositionLocked === true && src.shopPositionPins) : src.calibrationProfiles;
  if (!Array.isArray(rows)) return profiles;
  for (const row of rows.slice(0, MAX_CALIBRATION_PROFILES)) {
    if (!row) continue;
    const env = calibrationEnv(row.client, row);
    if (!env || profiles.some(p => sameEnv(p, env))) continue;
    const profile = calibrationProfile(env, legacy ? null : row, uiScale);
    if (legacy) {
      if (!validScale(row.uiScale)) continue;
      profile.shop.pin = row.inset === -1 ? standardPin(env, row.uiScale) : physicalPin(env.width, row.inset, row.inset, row.uiScale);
      if (!profile.shop.pin) continue;
    }
    profiles.push(profile);
  }
  return profiles;
}

function normalizeOverlaySwitches(raw, fallback = DEFAULT_GAME_OVERLAY_PREFS) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_GAME_OVERLAY_PREFS;
  const detectorOverrides = src.detectorOverrides === null
    ? undefined
    : normalizeDetectorOverrides(
      src.detectorOverrides !== undefined ? src.detectorOverrides : base.detectorOverrides,
    );
  const result = {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(base.enabled),
    shortcut: normalizeOverlayShortcut(src.shortcut)
      || normalizeOverlayShortcut(base.shortcut)
      || DEFAULT_GAME_OVERLAY_SHORTCUT,
    uiScale: clampUiScale(src.uiScale, clampUiScale(base.uiScale, DEFAULT_GAME_OVERLAY_PREFS.uiScale)),
    autoTriple: typeof src.autoTriple === 'boolean' ? src.autoTriple : Boolean(base.autoTriple),
    autoTrackBoardNonGold: typeof src.autoTrackBoardNonGold === 'boolean'
      ? src.autoTrackBoardNonGold : base.autoTrackBoardNonGold !== false,
    stopOnGold: typeof src.stopOnGold === 'boolean' ? src.stopOnGold : Boolean(base.stopOnGold),
    showSubtag: typeof src.showSubtag === 'boolean' ? src.showSubtag : Boolean(base.showSubtag),
    suggestUpgrade: typeof src.suggestUpgrade === 'boolean' ? src.suggestUpgrade : Boolean(base.suggestUpgrade),
    slotOrderMode: normalizeSlotOrderMode(src.slotOrderMode)
      || normalizeSlotOrderMode(base.slotOrderMode)
      || DEFAULT_GAME_OVERLAY_PREFS.slotOrderMode,
    companionPositionLocked: typeof src.companionPositionLocked === 'boolean' ? src.companionPositionLocked : base.companionPositionLocked === true,
    shopPositionLocked: typeof src.shopPositionLocked === 'boolean' ? src.shopPositionLocked : base.shopPositionLocked === true,
    shopProtocolPriority: typeof src.shopProtocolPriority === 'boolean'
      ? src.shopProtocolPriority
      : (typeof base.shopProtocolPriority === 'boolean' ? base.shopProtocolPriority : DEFAULT_GAME_OVERLAY_PREFS.shopProtocolPriority),
    keepVisibleWhenUnfocused: typeof src.keepVisibleWhenUnfocused === 'boolean'
      ? src.keepVisibleWhenUnfocused
      : (typeof base.keepVisibleWhenUnfocused === 'boolean' ? base.keepVisibleWhenUnfocused : DEFAULT_GAME_OVERLAY_PREFS.keepVisibleWhenUnfocused),
  };
  if (detectorOverrides) result.detectorOverrides = detectorOverrides;
  return result;
}

function normalizeGameOverlayPrefs(raw, fallback = DEFAULT_GAME_OVERLAY_PREFS) {
  const result = normalizeOverlaySwitches(raw, fallback);
  const profiles = readCalibrationProfiles(raw || {}, result.uiScale);
  if (profiles.length) result.calibrationProfiles = profiles;
  if (raw?.calibrationInitialized === true) result.calibrationInitialized = true;
  return result;
}

function readPersistedGameOverlayPrefs(prefsPath) {
  if (!prefsPath) return { ...DEFAULT_GAME_OVERLAY_PREFS };
  try {
    if (!fs.existsSync(prefsPath)) return { ...DEFAULT_GAME_OVERLAY_PREFS };
    const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    return normalizeGameOverlayPrefs(parsed, DEFAULT_GAME_OVERLAY_PREFS);
  } catch {
    return { ...DEFAULT_GAME_OVERLAY_PREFS };
  }
}

function writePersistedGameOverlayPrefs(prefsPath, prefs) {
  if (!prefsPath) return false;
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    const clean = normalizeGameOverlayPrefs(prefs, DEFAULT_GAME_OVERLAY_PREFS);
    fs.writeFileSync(prefsPath, JSON.stringify(clean, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

let asyncPrefsWriteCounter = 0;

async function writePersistedGameOverlayPrefsAsync(prefsPath, prefs, isCurrent = () => true) {
  if (!prefsPath) return false;
  const clean = normalizeGameOverlayPrefs(prefs, DEFAULT_GAME_OVERLAY_PREFS);
  const content = JSON.stringify(clean, null, 2);
  const tmpPath = `${prefsPath}.${process.pid}.${++asyncPrefsWriteCounter}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(prefsPath), { recursive: true });
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    // A newer edit or a synchronous shutdown flush can overtake the async
    // write. Do the version check and final swap in the same event-loop turn.
    if (!isCurrent()) {
      await fs.promises.unlink(tmpPath);
      return false;
    }
    try {
      fs.renameSync(tmpPath, prefsPath);
    } catch {
      try { await fs.promises.unlink(tmpPath); } catch {}
      return isCurrent() && writePersistedGameOverlayPrefs(prefsPath, clean);
    }
    return true;
  } catch {
    try { await fs.promises.unlink(tmpPath); } catch {}
    return false;
  }
}

function convertPhysicalRectToDip(physRect, screenApi = screen) {
  if (!physRect || typeof physRect !== 'object') return null;
  const x = Number(physRect.x);
  const y = Number(physRect.y);
  const width = Number(physRect.width);
  const height = Number(physRect.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  const rounded = {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
  if (screenApi && typeof screenApi.screenToDipRect === 'function') {
    try {
      const converted = screenApi.screenToDipRect(null, rounded);
      if (
        converted
        && Number.isFinite(converted.x)
        && Number.isFinite(converted.y)
        && Number.isFinite(converted.width)
        && Number.isFinite(converted.height)
        && converted.width > 0
        && converted.height > 0
      ) {
        return {
          x: Math.round(converted.x),
          y: Math.round(converted.y),
          width: Math.round(converted.width),
          height: Math.round(converted.height),
        };
      }
    } catch {
      // fall through to safe fallback
    }
  }
  return rounded;
}

function hasVisibleSection(section) {
  if (!section || typeof section !== 'object') return false;
  if (Array.isArray(section)) return section.length > 0;
  if (typeof section.visible === 'boolean') return section.visible;
  if (typeof section.active === 'boolean') return section.active;
  if (typeof section.enabled === 'boolean' && !section.enabled) return false;
  const listKeys = [
    'slots',
    'cards',
    'items',
    'highlights',
    'hints',
    'markers',
    'cells',
    'tiles',
    'units',
    'operators',
    'badges',
    'banners',
    'arrows',
    'overlays',
  ];
  for (const key of listKeys) {
    if (Array.isArray(section[key]) && section[key].length > 0) return true;
  }
  if (section.upgradeHint || section.banner || section.summary || section.tip) return true;
  return false;
}

function hasVisibleShopPayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (typeof payload.hasVisibleContent === 'boolean') return payload.hasVisibleContent;
  if (typeof payload.visible === 'boolean') return payload.visible;
  if (typeof payload.active === 'boolean') return payload.active;
  if (hasVisibleSection(payload.shop)) return true;
  if (hasVisibleSection(payload.board)) return true;
  if (hasVisibleSection(payload)) return true;
  return false;
}

function hasVisibleCompanionPayload(companions) {
  if (!companions || typeof companions !== 'object') return false;
  if (companions.visible !== true) return false;
  if (companions.view === 'off') return false;
  return Array.isArray(companions.rows) && companions.rows.length > 0;
}

function hasVisibleOverlayPayload(payload) {
  return hasVisibleShopPayload(payload) || hasVisibleCompanionPayload(payload?.companions);
}

function computeGameOverlayShouldShow({
  disposed = false,
  safeGpu = false,
  tempHidden = false,
  enabled = false,
  viewport = null,
  hasVisibleContent = false,
  hasShopContent,
  hasCompanionContent = false,
  companionLockVisible = false,
  keepVisibleWhenUnfocused = false,
  shopProtocolPriority = false,
  shopVisualDegraded = false,
  picking = false,
} = {}) {
  if (disposed || safeGpu || tempHidden) return false;
  if (!viewport || viewport.client === 'none' || !viewport.dipRect) return false;
  if (viewport.dipRect.width < 160 || viewport.dipRect.height < 90) return false;
  if (viewport.occluded || viewport.prtsOccluded) return false;
  if (picking) return Boolean((viewport.foreground || viewport.prtsFocused) && !viewport.scenePaused && !viewport.dragging);
  if (!viewport.foreground && !keepVisibleWhenUnfocused) return false;
  const resolvedShopContent = typeof hasShopContent === 'boolean' ? hasShopContent : Boolean(hasVisibleContent);
  const effectiveShopVisible = viewport.shopUiVisible !== false || Boolean(!viewport.sceneGuard && shopProtocolPriority && shopVisualDegraded);
  const showShop = Boolean(enabled) && resolvedShopContent && effectiveShopVisible;
  const showCompanions = Boolean(hasCompanionContent) && (viewport.companionUiVisible !== false || Boolean(!viewport.sceneGuard && companionLockVisible));
  return showShop || showCompanions;
}

function isTrustedOverlayUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  if (url.startsWith('prts://app/')) return true;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

function normalizeClientSource(value) {
  if (value === 'pc' || value === 'mumu' || value === 'ldplayer' || value === 'emulator') return value;
  return 'none';
}

function createWin32ViewportWatcher({
  sceneRoot,
  prtsPid = process.pid,
  onUpdate,
  onFailed,
  spawnFn = spawn,
  scriptDir = path.join(os.tmpdir(), 'prts-overlay'),
  maxRestarts = 3,
  restartDelayMs = 1500,
} = {}) {
  if (process.platform !== 'win32' || typeof onUpdate !== 'function') return null;

  const pidArg = Number.isInteger(prtsPid) && prtsPid > 0 ? prtsPid : 0;
  let scriptPath = path.join(scriptDir, WATCHER_SCRIPT_FILENAME);
  let useScriptFile = false;
  const candidateDirs = [scriptDir];
  const fallbackDir = path.join(os.tmpdir(), 'prts-overlay');
  if (fallbackDir !== scriptDir) candidateDirs.push(fallbackDir);
  const watcherScript = withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, sceneRoot);
  const scriptContent = `\uFEFF${watcherScript}`;
  for (const dir of candidateDirs) {
    try {
      const targetPath = path.join(dir, WATCHER_SCRIPT_FILENAME);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
      try {
        fs.writeFileSync(tmpPath, scriptContent, 'utf8');
        fs.renameSync(tmpPath, targetPath);
      } catch {
        try { fs.unlinkSync(tmpPath); } catch {}
        fs.writeFileSync(targetPath, scriptContent, 'utf8');
      }
      scriptPath = targetPath;
      useScriptFile = true;
      break;
    } catch {
      // try next candidate directory
    }
  }

  let child = null;
  let closed = false;
  let failed = false;
  let restartCount = 0;
  let restartTimer = null;
  let lastStderr = '';

  let lastShopCfg = {
    checkShopUi: false,
    checkCompanionUi: false,
    uiScale: 100,
    totalSlots: 5,
    preferredClient: 'none',
    minAnchorsRequired: undefined,
    hideConfirmTicks: undefined,
  };
  let hasSentCompanionCheck = false;
  let hasSentDetectorOverrides = false;
  let cfgSeq = 0;

  function resolvePowershellExe() {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const full = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return fs.existsSync(full) ? full : 'powershell.exe';
  }

  function writeShopConfigToProc(proc, includeReset = false) {
    if (!proc || !proc.stdin || proc.stdin.destroyed || proc.stdin.writableEnded) return false;
    const payload = {
      checkShopUi: Boolean(lastShopCfg.checkShopUi),
      uiScale: lastShopCfg.uiScale,
      totalSlots: lastShopCfg.totalSlots,
      preferredClient: lastShopCfg.preferredClient,
      seq: cfgSeq,
    };
    if (lastShopCfg.allowUnfocused !== undefined) payload.allowUnfocused = lastShopCfg.allowUnfocused;
    if (hasSentCompanionCheck || lastShopCfg.checkCompanionUi) {
      hasSentCompanionCheck = true;
      payload.checkCompanionUi = Boolean(lastShopCfg.checkCompanionUi);
    }
    if (includeReset) {
      payload.resetShopUi = true;
    }
    if (hasSentDetectorOverrides || lastShopCfg.minAnchorsRequired !== undefined || lastShopCfg.hideConfirmTicks !== undefined) {
      hasSentDetectorOverrides = true;
      payload.minAnchorsRequired = lastShopCfg.minAnchorsRequired ?? 3;
      payload.hideConfirmTicks = lastShopCfg.hideConfirmTicks ?? 2;
    }
    try {
      proc.stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function startChild() {
    if (closed) return;
    failed = false;
    const executable = resolvePowershellExe();
    let spawnEnv = undefined;
    let args;
    if (useScriptFile) {
      args = [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        scriptPath,
        '-PrtsPid',
        String(pidArg),
      ];
    } else {
      // Chunk script across environment variables (<= 20KB each) so we never hit Windows' 32KB command-line limit
      // while keeping stdin free for live JSON configuration updates.
      const inlineScript = watcherScript.replace('param([int]$PrtsPid = 0)', `$PrtsPid = ${pidArg}`);
      const chunkSize = 20_000;
      const chunkVars = [];
      spawnEnv = { ...process.env };
      for (let i = 0; i * chunkSize < inlineScript.length; i += 1) {
        const key = `PRTS_WS_${i}`;
        spawnEnv[key] = inlineScript.slice(i * chunkSize, (i + 1) * chunkSize);
        chunkVars.push(`$env:${key}`);
      }
      args = [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-Command',
        `Invoke-Expression (${chunkVars.join('+')})`,
      ];
    }

    let proc;
    try {
      proc = spawnFn(executable, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        ...(spawnEnv ? { env: spawnEnv } : {}),
      });
    } catch (err) {
      lastStderr = String(err?.message || err || 'spawn failed').slice(-MAX_WATCHER_STDERR_CHARS);
      failed = true;
      onFailed?.({ stderr: lastStderr, restarts: restartCount });
      return;
    }
    child = proc;
    proc.stdin?.on?.('error', () => {});

    let buf = '';
    proc.stdout?.setEncoding?.('utf8');
    proc.stdout?.on('data', (chunk) => {
      if (closed || child !== proc) return;
      buf += String(chunk);
      if (buf.length > MAX_WATCHER_STDOUT_BUF) {
        buf = buf.slice(-MAX_WATCHER_STDOUT_BUF);
      }
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object') {
            restartCount = 0;
            failed = false;
            onUpdate(parsed);
          }
        } catch {
          // ignore non-JSON output lines
        }
      }
    });

    proc.stderr?.setEncoding?.('utf8');
    proc.stderr?.on('data', (chunk) => {
      if (closed || child !== proc) return;
      lastStderr += String(chunk);
      if (lastStderr.length > MAX_WATCHER_STDERR_CHARS) {
        lastStderr = lastStderr.slice(-MAX_WATCHER_STDERR_CHARS);
      }
    });

    if (cfgSeq > 0) {
      writeShopConfigToProc(proc, false);
    }

    let exitHandled = false;
    const handleExit = () => {
      if (exitHandled) return;
      exitHandled = true;
      if (closed || child !== proc) return;
      child = null;
      // Input capture must not outlive a watcher, even during a retry delay.
      onUpdate({ client: 'none' });
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      if (restartCount < maxRestarts) {
        restartCount += 1;
        restartTimer = setTimeout(() => {
          restartTimer = null;
          startChild();
        }, restartDelayMs);
        restartTimer.unref?.();
      } else {
        failed = true;
        onFailed?.({ stderr: lastStderr, restarts: restartCount });
      }
    };
    proc.on('error', handleExit);
    proc.on('close', handleExit);
  }

  startChild();

  return {
    setShopCheckConfig({
      checkShopUi = false,
      checkCompanionUi = false, allowUnfocused,
      uiScale = 100,
      totalSlots = 5,
      preferredClient = 'none',
      detectorOverrides,
      forceSeqBump = false,
      resetShopUi = false,
    } = {}) {
      const overrides = normalizeDetectorOverrides(detectorOverrides);
      const nextCfg = {
        checkShopUi: Boolean(checkShopUi),
        checkCompanionUi: Boolean(checkCompanionUi), allowUnfocused,
        uiScale: clampUiScale(uiScale, 100),
        totalSlots: Math.max(1, Math.min(6, Number.isFinite(Number(totalSlots)) ? Math.trunc(Number(totalSlots)) : 5)),
        preferredClient: normalizeClientSource(preferredClient),
        minAnchorsRequired: overrides?.minAnchorsRequired,
        hideConfirmTicks: overrides?.hideConfirmTicks,
      };
      const prevCheck = lastShopCfg.checkShopUi;
      const changed = nextCfg.checkShopUi !== lastShopCfg.checkShopUi
        || nextCfg.checkCompanionUi !== lastShopCfg.checkCompanionUi
        || nextCfg.allowUnfocused !== lastShopCfg.allowUnfocused
        || nextCfg.uiScale !== lastShopCfg.uiScale
        || nextCfg.totalSlots !== lastShopCfg.totalSlots
        || nextCfg.preferredClient !== lastShopCfg.preferredClient
        || nextCfg.minAnchorsRequired !== lastShopCfg.minAnchorsRequired
        || nextCfg.hideConfirmTicks !== lastShopCfg.hideConfirmTicks;

      if (!changed && !forceSeqBump) {
        return { changed: false, seq: cfgSeq, written: true };
      }
      lastShopCfg = nextCfg;
      cfgSeq += 1;
      const needExplicitReset = Boolean(resetShopUi && nextCfg.checkShopUi && prevCheck);
      const written = writeShopConfigToProc(child, needExplicitReset);
      return { changed: true, seq: cfgSeq, written };
    },
    getStderr: () => lastStderr,
    isFailed: () => failed,
    restart() {
      if (closed) return false;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      const prevProc = child;
      child = null;
      try { prevProc?.kill(); } catch {}
      restartCount = 0;
      failed = false;
      startChild();
      return true;
    },
    stop() {
      if (closed) return;
      closed = true;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      const proc = child;
      child = null;
      try {
        proc?.stdin?.end?.();
      } catch {
        // ignore stdin close failure
      }
      try {
        proc?.kill();
      } catch {
        // ignore kill failure
      }
    },
  };
}

function installGameOverlay({
  app,
  mainWindow,
  ipcMain,
  globalShortcut,
  screen: screenParam,
  screenApi,
  product,
  safeGpu: safeGpuOverride,
  userDataDir,
  getActiveUiDir,
  getHudWindow,
  onGameFocusRegained,
  createViewportWatcher,
  Window = BrowserWindow,
  readyShowFallbackMs = 1200,
  dpiSettleMs = DEFAULT_DPI_SETTLE_MS,
  prefsPersistDebounceMs = DEFAULT_PREFS_PERSIST_DEBOUNCE_MS,
  shopProtocolFallbackMs = DEFAULT_SHOP_PROTOCOL_FALLBACK_MS,
} = {}) {
  const resolvedScreen = screenApi || screenParam || screen;
  const safeGpu = typeof safeGpuOverride === 'boolean'
    ? safeGpuOverride
    : isSafeGpuMode({ argv: process.argv, commandLine: app?.commandLine });

  const resolvedUserDataDir = userDataDir
    || (app && typeof app.getPath === 'function' ? app.getPath('userData') : null);
  const prefsPath = resolvedUserDataDir
    ? path.join(resolvedUserDataDir, 'game-overlay-prefs.json')
    : null;
  const watcherScriptDir = resolvedUserDataDir
    ? path.join(resolvedUserDataDir, 'overlay-watcher')
    : (prefsPath ? path.join(path.dirname(prefsPath), 'overlay-watcher') : undefined);

  let { calibrationProfiles: profiles = [], calibrationInitialized = false, ...prefs } = readPersistedGameOverlayPrefs(prefsPath);
  // The public booleans are always derived from the current profile, not the
  // old global switch. Only the persistence path ever sees the profile list.
  prefs.companionPositionLocked = prefs.shopPositionLocked = false;
  let initialEnv = null;
  let pendingSeed = null;
  let pick = null;
  let pickId = 0;
  let rendererLoaded = false;
  let lastBroadcastJson = '';
  let overlayWindow = null;
  let overlayWindowReady = false;
  let overlayVisible = false;
  let lastAppliedBounds = null;
  let lastDisplayId = null;
  let readyShowTimer = null;
  let dpiSettleTimer = null;
  let crashReloadTimer = null;
  let persistPrefsTimer = null;
  let prefsDirty = false;
  let prefsWriteVersion = 0;
  let lastFlushedVersion = 0;
  let persistChain = Promise.resolve();
  let tempHidden = false;
  let finishTimer = null;
  let finishedKey = '';
  // 回合结算只压住旧货架，左标仍由当前载荷和实时遮挡决定。
  function refreshFinishVisibility() {
    reconcileWindow();
    pushPayloadToOverlay();
    broadcastState();
  }

  function observeRoundFinish(capture) {
    if (disposed || !capture) return;
    const round = capture.finishedRound;
    if (!Number.isInteger(round) || round < 1 || round > 15 || round !== capture.round) return;
    const key = `${capture.continuity || capture.match}:${round}`;
    if (key === finishedKey) return;
    finishedKey = key;
    if (finishTimer) clearTimeout(finishTimer);
    finishTimer = setTimeout(() => {
      finishTimer = null;
      if (!disposed) refreshFinishVisibility();
    }, 1250);
    refreshFinishVisibility();
  }
  let disposed = false;
  let shortcutAvailable = false;
  let registeredShortcut = null;
  let crashRecoveries = 0;
  let watcher = null;
  let watcherFailed = false;
  let watcherLastError = '';
  let hasWatcherSample = false;
  let lastRawHwnd = 0;
  let lastRawMinimized = false;

  let latestPayload = null;
  let latestCompanions = null;
  let battleInactive = false;
  let lastCompanionsJson = '';
  let payloadUpdatedAt = 0;
  let hasShopContent = false;
  let hasCompanionContent = false;
  let hasVisibleContent = false;
  let currentViewport = null;
  const recentScenes = [];
  let lastMap = '', lastMapAt = 0;
  let preferredClient = 'none';
  let lastCheckShopUi = false;
  let lastMatchKey = '';
  let expectedShopSeq = 0;
  let shopVisualConfirmed = false;
  let shopVisualDegraded = false;
  let shopProtocolFallbackTimer = null;

  function clearShopProtocolFallbackTimer() {
    if (shopProtocolFallbackTimer) {
      clearTimeout(shopProtocolFallbackTimer);
      shopProtocolFallbackTimer = null;
    }
  }

  function resetVisualSession() {
    clearShopProtocolFallbackTimer();
    shopVisualConfirmed = false;
    shopVisualDegraded = false;
  }

  function canUseShopFallback() {
    return Boolean(!currentViewport?.sceneGuard && watcher?.setShopCheckConfig && computeCheckShopUi() && prefs.shopProtocolPriority
      && !shopVisualConfirmed && !shopVisualDegraded && shopProtocolFallbackMs > 0
      && currentViewport?.dipRect && !currentViewport.occluded && !currentViewport.prtsOccluded
      && !currentViewport.shopColdPause
      && (currentViewport.foreground || prefs.keepVisibleWhenUnfocused));
  }

  function syncShopFallbackTimer() {
    // Start the countdown on the first usable viewport, not on payload arrival.
    // Repeated telemetry/viewport updates must not keep pushing the deadline out.
    if (!canUseShopFallback()) return clearShopProtocolFallbackTimer();
    if (shopProtocolFallbackTimer) return;
    shopProtocolFallbackTimer = setTimeout(() => {
      shopProtocolFallbackTimer = null;
      if (!canUseShopFallback()) return;
      shopVisualDegraded = true;
      reconcileWindow({ broadcastIfVisibilityChanged: true });
      pushPayloadToOverlay();
      broadcastState();
    }, shopProtocolFallbackMs);
    shopProtocolFallbackTimer.unref?.();
  }

  function clearReadyShowTimer() {
    if (readyShowTimer) {
      clearTimeout(readyShowTimer);
      readyShowTimer = null;
    }
  }

  function clearCrashReloadTimer() {
    if (crashReloadTimer) {
      clearTimeout(crashReloadTimer);
      crashReloadTimer = null;
    }
  }

  function clearDpiSettleTimer() {
    if (dpiSettleTimer) {
      clearTimeout(dpiSettleTimer);
      dpiSettleTimer = null;
    }
  }

  function persistedPrefs() {
    return { ...prefs, calibrationProfiles: profiles, calibrationInitialized };
  }

  function flushPersistedPrefs() {
    if (persistPrefsTimer) {
      clearTimeout(persistPrefsTimer);
      persistPrefsTimer = null;
    }
    if (!prefsDirty && lastFlushedVersion >= prefsWriteVersion) return;
    if (writePersistedGameOverlayPrefs(prefsPath, persistedPrefs())) {
      prefsDirty = false;
      lastFlushedVersion = prefsWriteVersion;
    }
  }

  function schedulePersistPrefs() {
    prefsDirty = true;
    prefsWriteVersion += 1;
    if (persistPrefsTimer) {
      clearTimeout(persistPrefsTimer);
      persistPrefsTimer = null;
    }
    if (prefsPersistDebounceMs <= 0) {
      flushPersistedPrefs();
      return;
    }
    const targetVersion = prefsWriteVersion;
    persistPrefsTimer = setTimeout(() => {
      persistPrefsTimer = null;
      if (!prefsDirty || targetVersion < prefsWriteVersion) return;
      prefsDirty = false;
      const snapshot = persistedPrefs();
      persistChain = persistChain.then(async () => {
        const isCurrent = () => !disposed && targetVersion === prefsWriteVersion && lastFlushedVersion < targetVersion;
        if (isCurrent() && await writePersistedGameOverlayPrefsAsync(prefsPath, snapshot, isCurrent)) {
          lastFlushedVersion = targetVersion;
        }
      }).catch(() => {});
    }, prefsPersistDebounceMs);
    persistPrefsTimer.unref?.();
  }

  function getEffectiveDetectorOverrides() {
    const prefOverrides = normalizeDetectorOverrides(prefs.detectorOverrides);
    const payloadOverrides = normalizeDetectorOverrides(latestPayload?.detectorOverrides);
    if (!prefOverrides && !payloadOverrides) return undefined;
    return { ...(prefOverrides || {}), ...(payloadOverrides || {}) };
  }

  function extractPayloadTotalSlots(payload) {
    const raw = payload && typeof payload === 'object'
      ? (payload.totalSlots ?? payload.shop?.totalSlots)
      : undefined;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 1 && n <= 6) return Math.trunc(n);
    return 5;
  }

  function computeCheckShopUi() {
    return Boolean(!disposed && !safeGpu && !tempHidden && (pick ? currentViewport?.sceneGuard : prefs.enabled && hasShopContent));
  }

  function syncWatcherShopConfig({ forceGate = false } = {}) {
    const nextCheckShopUi = computeCheckShopUi();
    const nextCheckCompanionUi = pick ? nextCheckShopUi : !disposed && !safeGpu && !tempHidden && hasCompanionContent;
    const prevCheckShopUi = lastCheckShopUi;
    lastCheckShopUi = nextCheckShopUi;

    const supportsShopUiCheck = Boolean(watcher && typeof watcher.setShopCheckConfig === 'function');
    if (!supportsShopUiCheck) {
      expectedShopSeq = 0;
      return;
    }

    const activating = (!prevCheckShopUi && nextCheckShopUi) || (nextCheckShopUi && forceGate);
    const effectiveOverrides = getEffectiveDetectorOverrides();
    const result = watcher.setShopCheckConfig({
      checkShopUi: nextCheckShopUi,
      checkCompanionUi: nextCheckCompanionUi,
      allowUnfocused: Boolean(prefs.keepVisibleWhenUnfocused && !pick),
      uiScale: prefs.uiScale,
      totalSlots: extractPayloadTotalSlots(latestPayload),
      preferredClient,
      ...(effectiveOverrides ? { detectorOverrides: effectiveOverrides } : {}),
      forceSeqBump: activating,
      resetShopUi: activating || !nextCheckShopUi,
    });

    if (activating) {
      const writeSucceeded = result?.written !== false;
      expectedShopSeq = result && typeof result.seq === 'number' ? result.seq : expectedShopSeq + 1;
      if (!writeSucceeded && prefs.shopProtocolPriority) shopVisualDegraded = true;
      if (currentViewport) currentViewport = { ...currentViewport, shopUiVisible: false };
    } else if (!nextCheckShopUi) {
      expectedShopSeq = 0;
      shopVisualDegraded = false;
    }
    syncShopFallbackTimer();
  }

  function computeBlockingReason() {
    if (safeGpu) return 'safe-gpu';
    if (watcherFailed) return 'watcher-failed';
    if (!currentViewport || currentViewport.client === 'none' || !currentViewport.dipRect) {
      return lastRawMinimized ? 'minimized' : 'no-game-window';
    }
    if (currentViewport.occluded) return 'occluded';
    if (currentViewport.prtsOccluded) return 'prts-occluded';
    if (!currentViewport.foreground && !(pick ? currentViewport.prtsFocused : prefs.keepVisibleWhenUnfocused)) return 'unfocused';
    if (pick) return 'ready';
    if (!prefs.enabled && !hasCompanionContent) return 'shop-disabled';
    if (prefs.enabled && !hasShopContent && !hasCompanionContent) return 'no-shop-targets';
    if (prefs.enabled && hasShopContent && !isShopUiVisible()) {
      return 'shop-visual-hidden';
    }
    return 'ready';
  }

  function findProfile(env) {
    return env && profiles.find(profile => sameEnv(profile, env));
  }

  function calibrationState() {
    const env = currentViewport?.env;
    const profile = findProfile(env);
    const locks = {
      companionPositionLocked: Boolean(profile?.left.pin),
      shopPositionLocked: Boolean(profile?.shop.pin),
    };
    return {
      ...locks,
      prefs: { ...prefs, ...locks },
      ...(calibrationInitialized && env ? { activeCalibration: {
        ...calibrationValues('left', profile?.left),
        ...calibrationValues('shop', profile?.shop),
      } } : {}),
      canUndoLeft: Boolean(profile?.undo.left),
      canUndoShop: Boolean(profile?.undo.shop),
      pickTarget: pick?.target ?? null,
      pickId,
      ...(pick ? {
        pickDraft: pick.draft ? { ...pick.draft } : null,
        pickPartial: pick.partial,
        pickReset: pick.reset,
        pickStandardInsets: env && toDipInsets(currentViewport, standardPin(env, pick.reset ? 100 : prefs.uiScale)),
      } : {}),
    };
  }

  function isShopUiVisible() {
    return Boolean(!finishTimer && currentViewport
      && (currentViewport.shopUiVisible !== false || (!currentViewport.sceneGuard && prefs.shopProtocolPriority && shopVisualDegraded)),
    );
  }

  function getState() {
    const available = !safeGpu && !watcherFailed;
    const calibration = calibrationState();
    const reason = safeGpu ? 'safe-gpu' : (watcherFailed ? 'watcher-failed' : '');
    const physW = currentViewport?.physicalRect?.width || 0;
    const physH = currentViewport?.physicalRect?.height || 0;
    const dipW = currentViewport?.dipRect?.width || 0;
    const dipH = currentViewport?.dipRect?.height || 0;
    const dpiScalePct = (physW > 0 && dipW > 0) ? Math.round((physW / dipW) * 100) : 100;
    return {
      available,
      reason,
      blockingReason: computeBlockingReason(),
      safeGpu: Boolean(safeGpu),
      ...calibration.prefs,
      ...calibration,
      visible: Boolean(overlayVisible),
      calibrationPending: Boolean(pick && pick.phase !== 'interactive'),
      hasVisibleContent: Boolean(hasVisibleContent),
      hasShopContent: Boolean(hasShopContent),
      hasCompanionContent: Boolean(hasCompanionContent),
      dragging: Boolean(currentViewport?.dragging),
      foreground: Boolean(currentViewport?.foreground),
      prtsFocused: Boolean(currentViewport?.prtsFocused),
      occluded: Boolean(currentViewport?.occluded),
      prtsOccluded: Boolean(currentViewport?.prtsOccluded),
      sceneGuard: Boolean(currentViewport?.sceneGuard),
      scenePaused: Boolean(currentViewport?.scenePaused), exitCovered: Boolean(currentViewport?.exitCovered),
      shopUiVisible: isShopUiVisible(),
      shopVisualConfirmed: Boolean(shopVisualConfirmed),
      shopVisualDegraded: Boolean(shopVisualDegraded),
      companionUiVisible: Boolean(!currentViewport || currentViewport.companionUiVisible !== false),
      clientSource: currentViewport ? currentViewport.client : 'none',
      viewportWidth: dipW,
      viewportHeight: dipH,
      physicalWidth: physW,
      physicalHeight: physH,
      dpiScalePct,
      autoInsets: currentViewport?.autoInsets ? { ...currentViewport.autoInsets } : null,
      shopInsets: currentViewport?.shopInsets ? { ...currentViewport.shopInsets } : null,
      bounds: currentViewport ? { ...currentViewport.dipRect } : null,
      shortcutAvailable: Boolean(shortcutAvailable),
      ...(watcherLastError ? { watcherError: watcherLastError } : {}),
    };
  }

  function buildPayloadPush() {
    const physW = currentViewport?.physicalRect?.width || 0;
    const dipW = currentViewport?.dipRect?.width || 0;
    const dpiScalePct = (physW > 0 && dipW > 0) ? Math.round((physW / dipW) * 100) : 100;
    return {
      payload: latestPayload,
      companions: latestCompanions,
      viewport: currentViewport
        ? {
            clientSource: currentViewport.client,
            x: currentViewport.dipRect.x,
            y: currentViewport.dipRect.y,
            width: currentViewport.dipRect.width,
            height: currentViewport.dipRect.height,
            viewportWidth: currentViewport.dipRect.width,
            viewportHeight: currentViewport.dipRect.height,
            physicalRect: { ...currentViewport.physicalRect },
            dpiScalePct,
            autoInsets: currentViewport.autoInsets ? { ...currentViewport.autoInsets } : null,
            foreground: Boolean(currentViewport.foreground),
            prtsFocused: Boolean(currentViewport.prtsFocused),
            occluded: Boolean(currentViewport.occluded),
            prtsOccluded: Boolean(currentViewport.prtsOccluded),
            sceneGuard: currentViewport.sceneGuard,
            scenePaused: currentViewport.scenePaused, exitCovered: currentViewport.exitCovered,
            shopUiVisible: isShopUiVisible(),
            companionUiVisible: currentViewport.companionUiVisible !== false,
            dragging: Boolean(currentViewport.dragging),
          }
        : null,
      clientSource: currentViewport ? currentViewport.client : 'none',
      viewportWidth: currentViewport ? currentViewport.dipRect.width : 0,
      viewportHeight: currentViewport ? currentViewport.dipRect.height : 0,
      dpiScalePct,
      autoInsets: currentViewport?.autoInsets ? { ...currentViewport.autoInsets } : null,
      shopInsets: currentViewport?.shopInsets ? { ...currentViewport.shopInsets } : null,
      ...calibrationState(),
      dragging: Boolean(currentViewport?.dragging),
      visible: Boolean(overlayVisible),
      updatedAt: payloadUpdatedAt,
    };
  }

  function pushPayloadToOverlay() {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    try {
      overlayWindow.webContents.send('game-overlay-payload-push', buildPayloadPush());
    } catch {
      // A clickable overlay without its pick UI would block the whole game.
      if (pick?.phase === 'interactive') cancelCalibration();
    }
  }

  function broadcastState({ force = false } = {}) {
    const snapshot = getState();
    const json = JSON.stringify(snapshot);
    if (!force && json === lastBroadcastJson) return snapshot;
    lastBroadcastJson = json;
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('game-overlay-state', snapshot); } catch {}
    }
    const hudWin = typeof getHudWindow === 'function' ? getHudWindow() : null;
    if (hudWin && !hudWin.isDestroyed()) {
      try { hudWin.webContents.send('game-overlay-state', snapshot); } catch {}
    }
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      try { overlayWindow.webContents.send('game-overlay-state', snapshot); } catch {}
    }
    return snapshot;
  }

  function isTrustedSender(event) {
    const sender = event?.sender;
    const frame = event?.senderFrame;
    if (!sender || !frame || !isTrustedOverlayUrl(frame.url)) return false;
    if (mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents && frame === mainWindow.webContents.mainFrame) {
      return true;
    }
    const hudWin = typeof getHudWindow === 'function' ? getHudWindow() : null;
    if (hudWin && !hudWin.isDestroyed() && sender === hudWin.webContents && frame === hudWin.webContents.mainFrame) {
      return true;
    }
    if (overlayWindow && !overlayWindow.isDestroyed() && sender === overlayWindow.webContents && frame === overlayWindow.webContents.mainFrame) {
      return true;
    }
    return false;
  }

  function getDisplayIdForRect(rect) {
    if (!rect || !resolvedScreen || typeof resolvedScreen.getDisplayMatching !== 'function') return null;
    try {
      const display = resolvedScreen.getDisplayMatching({
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      });
      return display && display.id !== undefined ? display.id : null;
    } catch {
      return null;
    }
  }

  function hasBoundsDrift(actual, target) {
    if (!actual || !target) return true;
    if (
      !Number.isFinite(actual.x)
      || !Number.isFinite(actual.y)
      || !Number.isFinite(actual.width)
      || !Number.isFinite(actual.height)
    ) {
      return true;
    }
    return Math.abs(actual.x - target.x) >= 2
      || Math.abs(actual.y - target.y) >= 2
      || Math.abs(actual.width - target.width) >= 2
      || Math.abs(actual.height - target.height) >= 2;
  }

  function applyWindowBounds(dipRect) {
    if (!overlayWindow || overlayWindow.isDestroyed() || !dipRect) return;
    const nextDisplayId = getDisplayIdForRect(dipRect);
    const crossDisplay = lastDisplayId !== null && nextDisplayId !== null && lastDisplayId !== nextDisplayId;

    let currentBounds = lastAppliedBounds;
    try {
      if (typeof overlayWindow.getBounds === 'function') {
        const live = overlayWindow.getBounds();
        if (live && Number.isFinite(live.x) && Number.isFinite(live.y)) {
          currentBounds = live;
        }
      }
    } catch {
      // ignore getBounds error
    }

    const sizeChanged = Boolean(
      currentBounds
      && (Math.abs(currentBounds.width - dipRect.width) >= 4 || Math.abs(currentBounds.height - dipRect.height) >= 4),
    );
    const needsMove = crossDisplay
      || !currentBounds
      || currentBounds.x !== dipRect.x
      || currentBounds.y !== dipRect.y
      || currentBounds.width !== dipRect.width
      || currentBounds.height !== dipRect.height;

    if (needsMove) {
      clearDpiSettleTimer();
      overlayWindow.setBounds(dipRect, false);
      let applied = dipRect;
      try {
        if (typeof overlayWindow.getBounds === 'function') {
          const after = overlayWindow.getBounds();
          if (crossDisplay || hasBoundsDrift(after, dipRect)) {
            overlayWindow.setBounds(dipRect, false);
            const retried = overlayWindow.getBounds();
            if (retried && Number.isFinite(retried.x) && Number.isFinite(retried.y)) {
              applied = retried;
            }
          } else if (after && Number.isFinite(after.x) && Number.isFinite(after.y)) {
            applied = after;
          }
        }
      } catch {
        // ignore getBounds error
      }
      lastAppliedBounds = { ...applied };
      if (nextDisplayId !== null) lastDisplayId = nextDisplayId;

      if ((crossDisplay || sizeChanged || hasBoundsDrift(applied, dipRect)) && dpiSettleMs > 0) {
        dpiSettleTimer = setTimeout(() => {
          dpiSettleTimer = null;
          if (disposed || !overlayWindow || overlayWindow.isDestroyed() || !currentViewport?.dipRect) return;
          const target = currentViewport.dipRect;
          try {
            const live = overlayWindow.getBounds?.();
            if (hasBoundsDrift(live, target)) {
              overlayWindow.setBounds(target, false);
              const settled = overlayWindow.getBounds?.();
              lastAppliedBounds = settled && Number.isFinite(settled.x) ? { ...settled } : { ...target };
            }
          } catch {
            // ignore settle error
          }
        }, dpiSettleMs);
        dpiSettleTimer.unref?.();
      }
    } else if (nextDisplayId !== null && lastDisplayId === null) {
      lastDisplayId = nextDisplayId;
    }
  }

  function ensureReadyShowTimer(win) {
    if (overlayWindowReady || readyShowTimer || disposed || !win || win.isDestroyed()) return;
    if (readyShowFallbackMs > 0) {
      readyShowTimer = setTimeout(() => {
        readyShowTimer = null;
        if (disposed || overlayWindow !== win || win.isDestroyed()) return;
        overlayWindowReady = true;
        pushPayloadToOverlay();
        reconcileWindow({ broadcastIfVisibilityChanged: true });
      }, readyShowFallbackMs);
      readyShowTimer.unref?.();
    } else {
      overlayWindowReady = true;
    }
  }

  function ensureOverlayWindow(dipRect) {
    if (disposed || safeGpu) return null;
    if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow;
    if (typeof Window !== 'function') return null;

    overlayWindowReady = false;
    overlayVisible = false;
    lastAppliedBounds = { ...dipRect };
    lastDisplayId = getDisplayIdForRect(dipRect);

    const win = new Window({
      title: `${product?.shortName || 'PRTS'} 游戏覆层`,
      x: dipRect.x,
      y: dipRect.y,
      width: dipRect.width,
      height: dipRect.height,
      frame: false,
      thickFrame: false,
      transparent: true,
      focusable: false,
      resizable: true,
      enableLargerThanScreen: true,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      closable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        additionalArguments: product?.mode ? [`--prts-mode=${product.mode}`] : [],
        partition: GAME_OVERLAY_PARTITION,
        zoomFactor: 1.0,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: !safeGpu && !isNoSandboxMode({ argv: process.argv, commandLine: app?.commandLine }),
        backgroundThrottling: false,
      },
    });
    overlayWindow = win;
    rendererLoaded = false;
    // The watcher must still identify our own surface while it is clickable.
    win.on?.('page-title-updated', event => event.preventDefault());
    const cancelPick = () => {
      if (!disposed && pick && overlayWindow === win) cancelCalibration();
    };
    win.on?.('blur', () => {
      if (pick?.phase !== 'interactive' || overlayWindow !== win) return;
      suspendPick();
      reconcileWindow();
      broadcastState();
    });
    win.on?.('hide', () => { if (pick?.phase === 'interactive' && overlayWindow === win) suspendPick(); });
    const checkPickBounds = () => {
      if (pick?.phase === 'interactive' && overlayWindow === win && !win.isDestroyed()
        && hasBoundsDrift(win.getBounds(), currentViewport?.dipRect)) cancelPick();
    };
    win.on?.('move', checkPickBounds);
    win.on?.('resize', checkPickBounds);
    win.on?.('unresponsive', cancelPick);
    win.webContents?.on?.('unresponsive', cancelPick);
    win.webContents?.on?.('did-start-loading', () => {
      if (overlayWindow !== win) return;
      if (rendererLoaded) cancelPick();
      rendererLoaded = false;
    });

    const lockOverlayZoom = () => {
      try { win.webContents?.setZoomFactor?.(1.0); } catch {}
      try {
        const maybePromise = win.webContents?.setVisualZoomLevelLimits?.(1, 1);
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => {});
        }
      } catch {}
    };

    try { win.setMenu?.(null); } catch {}
    if (!requirePassThrough(win)) return null;
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
    try { win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true }); } catch {}
    lockOverlayZoom();

    win.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    win.webContents?.on?.('will-navigate', (event, url) => {
      if (!isTrustedOverlayUrl(url)) event.preventDefault();
    });
    win.webContents?.on?.('zoom-changed', () => {
      if (disposed || overlayWindow !== win || win.isDestroyed()) return;
      lockOverlayZoom();
    });

    win.webContents?.on?.('render-process-gone', (_event, details) => {
      if (disposed || overlayWindow !== win || win.isDestroyed()) return;
      rendererLoaded = false;
      cancelPick();
      if (details?.reason === 'clean-exit') return;
      if (crashRecoveries < 2) {
        crashRecoveries += 1;
        overlayWindowReady = false;
        clearCrashReloadTimer();
        crashReloadTimer = setTimeout(() => {
          crashReloadTimer = null;
          if (!disposed && overlayWindow === win && !win.isDestroyed()) {
            win.loadURL('prts://app/?game-overlay=1');
          }
        }, 300);
        crashReloadTimer.unref?.();
      } else {
        try { win.destroy(); } catch {}
      }
    });

    win.on?.('closed', () => {
      if (overlayWindow !== win) return;
      rendererLoaded = false;
      if (pick) {
        endCalibration();
        syncWatcherShopConfig();
      }
      clearReadyShowTimer();
      clearCrashReloadTimer();
      clearDpiSettleTimer();
      overlayWindow = null;
      overlayWindowReady = false;
      overlayVisible = false;
      lastAppliedBounds = null;
      lastDisplayId = null;
      if (!disposed) {
        broadcastState();
      }
    });

    win.webContents?.on?.('did-finish-load', () => {
      if (disposed || overlayWindow !== win || win.isDestroyed()) return;
      lockOverlayZoom();
      rendererLoaded = true;
      overlayWindowReady = true;
      clearReadyShowTimer();
      reconcileWindow({ raiseForCalibration: Boolean(pick) });
      pushPayloadToOverlay();
      broadcastState({ force: Boolean(pick) });
    });

    clearReadyShowTimer();
    ensureReadyShowTimer(win);

    win.loadURL('prts://app/?game-overlay=1');
    return win;
  }

  function requirePassThrough(win) {
    try { win.setIgnoreMouseEvents(true); return true; } catch {
      // A transparent window is still an input surface until the OS acknowledges this call.
      overlayVisible = false;
      if (win === overlayWindow) overlayWindow = null;
      try { win.hide(); } catch {}
      try { win.destroy(); } catch {}
      return false;
    }
  }

  function raiseHudAboveOverlay() {
    try {
      const hudWin = typeof getHudWindow === 'function' ? getHudWindow() : null;
      if (hudWin && !hudWin.isDestroyed?.() && hudWin.isVisible?.()) {
        try { hudWin.setAlwaysOnTop?.(true, 'screen-saver'); } catch {}
        hudWin.moveTop?.();
      }
    } catch {
      // ignore hud z-order error
    }
  }

  function reconcileWindow({ regainedFocus = false, broadcastIfVisibilityChanged = false, suppressHudRaise = false, raiseForCalibration = false } = {}) {
    const prevVisible = overlayVisible;
    const shouldShow = pick ? pick.phase !== 'waiting' && canPickHere() : computeGameOverlayShouldShow({
      disposed,
      safeGpu,
      tempHidden,
      enabled: prefs.enabled,
      viewport: currentViewport,
      hasVisibleContent,
      hasShopContent: hasShopContent && !finishTimer,
      hasCompanionContent,
      companionLockVisible: Boolean(latestCompanions?.lockVisible),
      keepVisibleWhenUnfocused: prefs.keepVisibleWhenUnfocused,
      shopProtocolPriority: Boolean(prefs.shopProtocolPriority),
      shopVisualDegraded,
    });

    if (!shouldShow) {
      clearReadyShowTimer();
      clearDpiSettleTimer();
      if (pick?.phase === 'interactive') suspendPick();
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        const isVis = typeof overlayWindow.isVisible === 'function' ? overlayWindow.isVisible() : overlayVisible;
        if (isVis) {
          try { overlayWindow.hide(); } catch {}
        }
      }
      overlayVisible = false;
      if (broadcastIfVisibilityChanged && prevVisible !== overlayVisible) {
        broadcastState();
      }
      return false;
    }

    const win = ensureOverlayWindow(currentViewport.dipRect);
    if (!win || win.isDestroyed()) {
      overlayVisible = false;
      return false;
    }

    applyWindowBounds(currentViewport.dipRect);

    if (!overlayWindowReady) {
      ensureReadyShowTimer(win);
    }

    if (overlayWindowReady) {
      const wasVisible = typeof win.isVisible === 'function' ? win.isVisible() : overlayVisible;
      const shouldMoveOverlayTop = Boolean(pick) || !currentViewport.prtsFocused;
      if (!wasVisible) {
        if (!requirePassThrough(win)) return false;
        try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
        try { win.showInactive(); } catch {}
        try {
          const afterShow = win.getBounds?.();
          if (afterShow && hasBoundsDrift(afterShow, currentViewport.dipRect)) {
            win.setBounds(currentViewport.dipRect, false);
            const retried = win.getBounds?.();
            lastAppliedBounds = retried && Number.isFinite(retried.x) ? { ...retried } : { ...currentViewport.dipRect };
          }
        } catch {}
        if (shouldMoveOverlayTop) {
          try { win.moveTop?.(); } catch {}
        }
        if (!suppressHudRaise) {
          raiseHudAboveOverlay();
        }
      } else if (regainedFocus || raiseForCalibration) {
        try { win.setAlwaysOnTop(true, 'screen-saver'); } catch {}
        if (shouldMoveOverlayTop) {
          try { win.moveTop?.(); } catch {}
          if (!suppressHudRaise) {
            raiseHudAboveOverlay();
          }
        }
      }
      overlayVisible = typeof win.isVisible !== 'function' || win.isVisible();
      onOverlayShown(win);
    }

    if (broadcastIfVisibilityChanged && prevVisible !== overlayVisible) {
      broadcastState();
    }
    return overlayVisible;
  }

  function unregisterToggleShortcut() {
    if (registeredShortcut && globalShortcut) {
      try { globalShortcut.unregister(registeredShortcut); } catch {}
    }
    registeredShortcut = null;
    shortcutAvailable = false;
  }

  function registerToggleShortcut(shortcut) {
    unregisterToggleShortcut();
    if (disposed || safeGpu || !globalShortcut) return false;
    const target = normalizeOverlayShortcut(shortcut);
    if (!target) return false;
    try {
      const ok = globalShortcut.register(target, () => {
        if (disposed) return;
        updatePrefs({ enabled: !prefs.enabled });
      });
      if (ok) {
        registeredShortcut = target;
        shortcutAvailable = true;
        return true;
      }
    } catch {
      // shortcut already taken or unsupported; fail cleanly without blocking
    }
    shortcutAvailable = false;
    return false;
  }

  function stopWatcher() {
    if (watcher) {
      try { watcher.stop(); } catch {}
      watcher = null;
    }
  }

  function startViewportWatcher() {
    if (disposed || safeGpu) return;
    stopWatcher();
    watcherFailed = false;
    watcherLastError = '';
    const watcherFactory = typeof createViewportWatcher === 'function'
      ? createViewportWatcher
      : createWin32ViewportWatcher;
    watcher = watcherFactory({
      sceneRoot: getActiveUiDir?.(),
      prtsPid: process.pid,
      onUpdate: handleViewportUpdate,
      onFailed: ({ stderr } = {}) => {
        if (disposed) return;
        watcherFailed = true;
        if (pick) endCalibration();
        resetVisualSession();
        watcherLastError = typeof stderr === 'string' ? stderr.slice(-MAX_WATCHER_STDERR_CHARS) : '';
        hasWatcherSample = false;
        lastRawHwnd = 0;
        lastRawMinimized = false;
        currentViewport = null;
        reconcileWindow();
        pushPayloadToOverlay();
        broadcastState();
      },
      ...(watcherScriptDir ? { scriptDir: watcherScriptDir } : {}),
    });
    lastCheckShopUi = false;
    resetVisualSession();
    syncWatcherShopConfig();
  }

  function maybeRecoverFailedWatcher() {
    if (!watcherFailed || disposed || safeGpu) return;
    startViewportWatcher();
  }

  function storeProfile(profile) {
    profiles = [profile, ...profiles.filter(p => !sameEnv(p, profile))].slice(0, MAX_CALIBRATION_PROFILES);
  }

  // The renderer and the first watcher sample can arrive in either order.
  // Never copy legacy offsets to a second resolution, even after restarting.
  function migrateCalibration(seed) {
    if (calibrationInitialized) return false;
    if (!pendingSeed && CALIBRATION_TARGETS.every(t => completeCalibration(t, seed))) {
      pendingSeed = { ...calibrationValues('left', seed), ...calibrationValues('shop', seed) };
    }
    if (!initialEnv || !pendingSeed) return false;
    const profile = calibrationProfile(initialEnv, findProfile(initialEnv));
    for (const target of CALIBRATION_TARGETS) {
      const values = calibrationValues(target, pendingSeed);
      Object.assign(profile[target], values);
      if (profile.undo[target]) Object.assign(profile.undo[target], values);
    }
    storeProfile(profile);
    pendingSeed = null;
    calibrationInitialized = true;
    return true;
  }

  function resolvePositions(viewport) {
    const profile = findProfile(viewport.env);
    viewport.autoInsets = toDipInsets(viewport, profile?.left.pin ?? viewport.detected.left);
    viewport.shopInsets = toDipInsets(viewport, profile?.shop.pin ?? viewport.detected.shop);
  }

  // A group is a single undo unit: its three adjustments AND its physical pin.
  // A failed lock cannot partially apply the adjustments sent alongside it.
  function editCalibration(patch) {
    const env = currentViewport?.env;
    if (!env || currentViewport.dragging || (patch.resetCalibration && patch.undoCalibration)) return false;
    const onlyTarget = patch.resetCalibration ?? patch.undoCalibration;
    const existing = findProfile(env);
    const profile = existing ? { ...existing, undo: { ...existing.undo } } : calibrationProfile(env);
    let changed = false;
    for (const target of CALIBRATION_TARGETS) {
      if (onlyTarget !== undefined && target !== onlyTarget) continue;
      const before = profile[target];
      const locking = patch[LOCK_FIELD[target]];
      const adjusting = CALIBRATION_FIELDS[target].some(key => Number.isFinite(patch[key]));
      let after;
      if (patch.undoCalibration === target) {
        if (!profile.undo[target]) continue;
        profile[target] = profile.undo[target];
        delete profile.undo[target];
        changed = true;
        continue;
      }
      if (patch.resetCalibration === target) {
        after = { ...calibrationValues(target), pin: null };
      } else {
        if (!adjusting && typeof locking !== 'boolean') continue;
        let pin = before.pin;
        if (locking === false) pin = null;
        if (locking === true && (pick || !pin)) {
          const detected = currentViewport.detected[target];
          // A title-only inset has no measured scale. A late standard confirmation
          // may not pin a different grid that arrived between the two clicks.
          if (!pick && !validScale(detected?.uiScale) !== (patch.confirmStandard === true)) continue;
          // Capture the scale visible when locking. Later global overrides are
          // temporary and cannot mutate this pin or its undo snapshot.
          pin = pick?.reset ? standardPin(env, 100) : visiblePin(currentViewport, target, prefs.uiScale);
        }
        after = { ...calibrationValues(target, patch, before), pin };
      }
      if ((adjusting || patch.resetCalibration === target) && !calibrationInitialized) {
        calibrationInitialized = true;
        changed = true;
      }
      if (after.pin?.left === before.pin?.left && after.pin?.right === before.pin?.right
        && after.pin?.uiScale === before.pin?.uiScale && CALIBRATION_FIELDS[target].every(key => after[key] === before[key])) continue;
      profile.undo[target] = before;
      profile[target] = after;
      changed = true;
    }
    if (changed) storeProfile(profile);
    return changed;
  }

  function updatePrefs(patch) {
    if (disposed || !patch || typeof patch !== 'object' || Array.isArray(patch)) return getState();
    // A stale UI event must not overwrite the profile for a newly selected window.
    if (Object.hasOwn(patch, 'expectedFrame') && (!currentViewport?.env || !patch.expectedFrame
      || !sameEnv(patch.expectedFrame, currentViewport.env))) return getState();
    if (Object.hasOwn(patch, 'pickTarget') || Object.hasOwn(patch, 'pickId') || patch.pickAction) return updatePick(patch);

    // IPC can edit switches and numeric values, never supply a profile or pin.
    const nextPrefs = normalizeOverlaySwitches({ ...patch, companionPositionLocked: false, shopPositionLocked: false }, prefs);
    const scaleChanged = nextPrefs.uiScale !== prefs.uiScale;
    const switchesChanged = JSON.stringify(nextPrefs) !== JSON.stringify(prefs);
    const seeded = migrateCalibration(patch.seedCalibration);
    const edited = !pick && editCalibration(patch);
    if (!seeded && !edited && !switchesChanged) return getState();
    if (pick && (scaleChanged || seeded)) endCalibration();
    const prevEnabled = prefs.enabled;
    const prevShortcut = prefs.shortcut;
    prefs = nextPrefs;
    if (!prefs.shopProtocolPriority) shopVisualDegraded = false;
    if (!prefs.enabled || scaleChanged) resetVisualSession();
    // A manual global scale is an override, not evidence against either pin.
    if (currentViewport) resolvePositions(currentViewport);
    schedulePersistPrefs();
    if (prefs.shortcut !== prevShortcut) registerToggleShortcut(prefs.shortcut);
    if (!prevEnabled && prefs.enabled && watcherFailed) {
      maybeRecoverFailedWatcher();
    } else {
      syncWatcherShopConfig({ forceGate: scaleChanged });
    }
    reconcileWindow();
    pushPayloadToOverlay();
    return broadcastState();
  }

  function updateBattleFeed(feed) {
    if (disposed) return;
    if (feed.report && !feed.reportEnded && feed.status === 'listening') {
      battleInactive = false;
      observeRoundFinish(feed.report.capture);
      return;
    }
    if (battleInactive) return;
    battleInactive = true;
    if (finishTimer) clearTimeout(finishTimer);
    finishTimer = null;
    finishedKey = lastMatchKey = '';
    // Clear both renderer channels in the same push, including the closed-HUD path.
    syncPayload({ active: false, shopMarkers: [], companions: null });
  }

  function syncPayload(payload) {
    if (disposed) return getState();
    if (battleInactive && hasVisibleOverlayPayload(payload)) return getState();
    latestPayload = payload && typeof payload === 'object' ? payload : null;
    if (latestPayload && Object.prototype.hasOwnProperty.call(latestPayload, 'companions')) {
      latestCompanions = latestPayload.companions && typeof latestPayload.companions === 'object'
        ? latestPayload.companions
        : null;
      try {
        lastCompanionsJson = latestCompanions ? JSON.stringify(latestCompanions) : '';
      } catch {
        lastCompanionsJson = '';
      }
    }
    payloadUpdatedAt = Date.now();
    hasShopContent = hasVisibleShopPayload(latestPayload);
    hasCompanionContent = hasVisibleCompanionPayload(latestCompanions);
    hasVisibleContent = hasShopContent || hasCompanionContent;
    const nextMatchKey = latestPayload && typeof latestPayload.matchKey === 'string'
      ? latestPayload.matchKey
      : '';
    const matchChanged = Boolean(nextMatchKey && lastMatchKey && nextMatchKey !== lastMatchKey);
    if (matchChanged && !Object.prototype.hasOwnProperty.call(latestPayload, 'companions')) {
      latestCompanions = null;
      lastCompanionsJson = '';
      hasCompanionContent = false;
      hasVisibleContent = hasShopContent;
    }
    if (nextMatchKey) lastMatchKey = nextMatchKey;
    if (matchChanged || (!nextMatchKey && !hasShopContent)) resetVisualSession();
    const prevVisible = overlayVisible;
    syncWatcherShopConfig({ forceGate: matchChanged });
    reconcileWindow();
    pushPayloadToOverlay();
    if (prevVisible !== overlayVisible) {
      broadcastState();
    }
    return getState();
  }

  function syncCompanions(companions) {
    if (disposed) return getState();
    if (battleInactive && hasVisibleCompanionPayload(companions)) return getState();
    const nextCompanions = companions && typeof companions === 'object' ? companions : null;
    let nextJson = '';
    try {
      nextJson = nextCompanions ? JSON.stringify(nextCompanions) : '';
    } catch {
      nextJson = '';
    }
    const changed = nextJson !== lastCompanionsJson || Boolean(nextCompanions) !== Boolean(latestCompanions);
    const prevHasCompanion = hasCompanionContent;
    latestCompanions = nextCompanions;
    lastCompanionsJson = nextJson;
    hasCompanionContent = hasVisibleCompanionPayload(latestCompanions);
    hasVisibleContent = hasShopContent || hasCompanionContent;
    if (!changed && prevHasCompanion === hasCompanionContent) {
      return getState();
    }
    payloadUpdatedAt = Date.now();
    const prevVisible = overlayVisible;
    if (prevHasCompanion !== hasCompanionContent) {
      syncWatcherShopConfig();
    }
    reconcileWindow();
    pushPayloadToOverlay();
    if (prevVisible !== overlayVisible) {
      broadcastState();
    }
    return getState();
  }

  function suspendPick() {
    const interactive = pick.phase === 'interactive';
    pick.phase = 'waiting';
    if (interactive && overlayWindow && !overlayWindow.isDestroyed()) requirePassThrough(overlayWindow);
  }

  function endCalibration() {
    const interactive = pick?.phase === 'interactive';
    pick = null;
    if (interactive && overlayWindow && !overlayWindow.isDestroyed()) {
      requirePassThrough(overlayWindow);
      raiseHudAboveOverlay();
    }
  }

  function refreshCalibration({ starting = false } = {}) {
    if (watcherFailed && starting) maybeRecoverFailedWatcher();
    else syncWatcherShopConfig();
    reconcileWindow({ raiseForCalibration: starting });
    pushPayloadToOverlay();
    return broadcastState();
  }

  function cancelCalibration() {
    endCalibration();
    return refreshCalibration();
  }

  function changedPickBounds(prev, next) {
    return ['x', 'y', 'width', 'height'].some(k => prev.physicalRect[k] !== next.physicalRect[k]
      || prev.dipRect[k] !== next.dipRect[k]);
  }

  function canPickHere() {
    return !watcherFailed && currentViewport?.env && computeGameOverlayShouldShow({
      disposed, safeGpu, tempHidden, viewport: currentViewport, picking: true,
    });
  }

  function bindPickFrame(view) {
    if (!view?.env || pick.frame) return;
    pick.frame = { env: view.env, hwnd: view.hwnd, dipRect: view.dipRect, detected: { ...view.detected } };
  }

  function updatePick(patch) {
    if (patch.pickAction === 'start') {
      if (pick || safeGpu || Object.hasOwn(patch, 'pickId') || !CALIBRATION_TARGETS.includes(patch.pickTarget)) return getState();
      pickId++;
      pick = {
        target: patch.pickTarget, draft: null, partial: false, reset: false,
        phase: canPickHere() ? 'ready' : 'waiting',
      };
      bindPickFrame(currentViewport);
      return refreshCalibration({ starting: true });
    }
    if (!pick || patch.pickId !== pickId) return getState();
    if (patch.pickTarget === null) return cancelCalibration();
    if (patch.pickAction === 'reset') {
      // 换令牌使重置前在途的点选回执失效，默认位仍是草稿。
      if (pick.phase === 'interactive') {
        pick.phase = 'ready';
        if (!requirePassThrough(overlayWindow)) return cancelCalibration();
      }
      pickId++;
      pick.reset = true;
      pick.partial = false;
      pick.draft = null;
      return refreshCalibration();
    }
    if (!currentViewport?.env || currentViewport.dragging || !pick.frame
        || !sameEnv(pick.frame.env, currentViewport.env) || pick.frame.hwnd !== currentViewport.hwnd) return getState();
    if (patch.pickAction === 'draft') {
      const targets = patch.pickTargets ?? [];
      if (pick.phase === 'waiting' || !overlayVisible || !rendererLoaded || !CALIBRATION_TARGETS.includes(patch.pickTarget)
          || !Array.isArray(targets) || targets.length > 2 || !targets.every(t => CALIBRATION_TARGETS.includes(t))
          || !CALIBRATION_TARGETS.every(target => completeCalibration(target, patch))) return getState();
      pick.draft = { ...calibrationValues('left', patch), ...calibrationValues('shop', patch) };
      pick.targets = targets;
      pick.partial = patch.pickPartial === true;
      pick.target = patch.pickTarget;
      return refreshCalibration();
    }
    if (patch.pickAction !== 'finish' || !pick.draft || pick.partial || patch.confirmStandard !== true) return getState();
    const scaleChanged = pick.reset && prefs.uiScale !== 100;
    if (scaleChanged) prefs.uiScale = 100;
    // 双框草稿只是预览。未取点时仅确认当前组，明确重置才同时确认两组。
    const targets = pick.reset ? CALIBRATION_TARGETS : pick.targets.length ? pick.targets : [pick.target];
    const edits = {};
    for (const target of targets) {
      Object.assign(edits, calibrationValues(target, pick.draft));
      edits[LOCK_FIELD[target]] = true;
    }
    const changed = editCalibration(edits);
    endCalibration();
    resolvePositions(currentViewport);
    if (changed || scaleChanged) schedulePersistPrefs();
    return refreshCalibration();
  }

  function onOverlayShown(win) {
    // 收到渲染端完整双框草稿后，才允许全屏窗口接管点击。
    if (pick?.phase !== 'ready' || !pick.draft || !overlayVisible || !rendererLoaded) return;
    if (!canPickHere() || hasBoundsDrift(win.getBounds?.(), currentViewport.dipRect)) return cancelCalibration();
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop?.();
      pick.phase = 'interactive';
      win.setIgnoreMouseEvents(false);
      raiseHudAboveOverlay();
    } catch {
      cancelCalibration();
    }
  }

  function setPreferredClient(client) {
    if (disposed) return preferredClient;
    const normalized = normalizeClientSource(client);
    if (normalized === preferredClient) return preferredClient;
    preferredClient = normalized;
    syncWatcherShopConfig();
    return preferredClient;
  }

  function toDipInsets(viewport, pin) {
    if (!pin) return null;
    const factor = viewport.dipRect.width / viewport.physicalRect.width;
    return {
      locked: true,
      left: Math.round(pin.left * factor), right: Math.round(pin.right * factor),
      physicalLeft: pin.left, physicalRight: pin.right,
      ...(pin.uiScale ? { uiScale: pin.uiScale } : {}),
    };
  }

  function handleViewportUpdate(raw) {
    if (disposed || !raw || typeof raw !== 'object') return;
    if (watcherFailed) {
      watcherFailed = false;
      watcherLastError = '';
    }
    hasWatcherSample = true;
    const prevMinimized = lastRawMinimized;
    lastRawMinimized = Boolean(raw.minimized);
    lastRawHwnd = (typeof raw.hwnd === 'string' && raw.hwnd.trim())
      ? raw.hwnd.trim()
      : (Number.isFinite(Number(raw.hwnd)) && Number(raw.hwnd) > 0 ? Math.trunc(Number(raw.hwnd)) : 0);
    const prevViewport = currentViewport;
    const prevVisible = overlayVisible;
    const client = lastRawMinimized ? 'none' : normalizeClientSource(raw.client ?? raw.clientSource);

    const supportsShopUiCheck = Boolean(watcher && typeof watcher.setShopCheckConfig === 'function');
    const incomingSeq = Number.isFinite(Number(raw.shopCheckSeq)) ? Math.trunc(Number(raw.shopCheckSeq)) : 0;
    const rawShopUiVisible = typeof raw.shopUiVisible === 'boolean' ? raw.shopUiVisible : !raw.sceneGuard;
    const rawCompanionUiVisible = typeof raw.companionUiVisible === 'boolean' ? raw.companionUiVisible : !raw.sceneGuard;
    const seqSatisfied = !supportsShopUiCheck || expectedShopSeq <= 0 || incomingSeq >= expectedShopSeq;
    const targetChanged = prevViewport && (prevViewport.client !== client || lastRawHwnd !== prevViewport.hwnd
      || prevViewport.physicalRect.width !== Number(raw.width) || prevViewport.physicalRect.height !== Number(raw.height));
    if (targetChanged) resetVisualSession();
    if (seqSatisfied && raw.shopCaptureFailed) shopVisualConfirmed = false;
    const resolvedShopUiVisible = seqSatisfied && rawShopUiVisible && !raw.shopCaptureFailed;

    let nextViewport = null;
    if (client !== 'none') {
      const physicalRect = {
        x: Math.round(Number(raw.x)),
        y: Math.round(Number(raw.y)),
        width: Math.round(Number(raw.width)),
        height: Math.round(Number(raw.height)),
      };
      const dipRect = convertPhysicalRectToDip(physicalRect, resolvedScreen);
      if (dipRect) {
        const env = calibrationEnv(client, physicalRect);
        const detected = pick?.frame && env && sameEnv(pick.frame.env, env) && pick.frame.hwnd === lastRawHwnd
          ? { ...pick.frame.detected }
          : !targetChanged && prevViewport ? { ...prevViewport.detected } : { left: null, shop: null };
        const canLearn = !pick && !tempHidden && !raw.dragging && !raw.occluded && !raw.prtsOccluded
          && (raw.foreground || raw.prtsFocused);
        if (canLearn && raw.autoAnchorLocked === true && raw.companionUiVisible !== false
          && (raw.boardUiScale === undefined || raw.boardUiScale === 0 || validScale(raw.boardUiScale))) {
          const fit = physicalPin(physicalRect.width, raw.autoInsetLeft, raw.autoInsetRight, raw.boardUiScale);
          // A title alone must not erase a previously verified portrait scale.
          if (fit && (fit.uiScale || !detected.left?.uiScale)) detected.left = fit;
        }
        if (canLearn && seqSatisfied && !raw.shopCaptureFailed) {
          const fit = physicalPin(physicalRect.width, raw.shopInset, raw.shopInset, raw.shopUiScale);
          if (fit && validScale(raw.shopUiScale)) detected.shop = fit;
          if (resolvedShopUiVisible && raw.shopUiVisible === true && computeCheckShopUi()) {
            shopVisualConfirmed = true;
            shopVisualDegraded = false;
          }
        }
        nextViewport = {
          client,
          physicalRect,
          dipRect,
          rawWidth: Number.isInteger(raw.rawWidth) && raw.rawWidth >= physicalRect.width && raw.rawWidth <= 65535 ? raw.rawWidth : undefined,
          rawHeight: Number.isInteger(raw.rawHeight) && raw.rawHeight >= physicalRect.height && raw.rawHeight <= 65535 ? raw.rawHeight : undefined,
          trimActive: typeof raw.trimActive === 'boolean' ? +raw.trimActive : undefined,
          env,
          detected,
          foreground: Boolean(raw.foreground),
          prtsFocused: Boolean(raw.prtsFocused),
          occluded: Boolean(raw.occluded),
          prtsOccluded: Boolean(raw.prtsOccluded),
          sceneGuard: raw.sceneGuard === true,
          scenePaused: raw.scenePaused === true, exitCovered: raw.exitCovered === true,
          shopUiVisible: resolvedShopUiVisible,
          shopColdPause: Boolean(raw.shopColdPause),
          companionUiVisible: rawCompanionUiVisible,
          shopCheckSeq: incomingSeq,
          dragging: Boolean(raw.dragging && !(pick?.phase === 'interactive' && raw.sceneGuard)),
          hwnd: lastRawHwnd,
        };
        if (env && !initialEnv && !raw.dragging) {
          initialEnv = env;
          if (migrateCalibration()) schedulePersistPrefs();
        }
        resolvePositions(nextViewport);
      }
    }

    const prevGameFocused = Boolean(prevViewport && prevViewport.foreground && !prevViewport.prtsFocused);
    const nextGameFocused = Boolean(nextViewport && nextViewport.foreground && !nextViewport.prtsFocused);
    const regainedFocus = (!prevViewport?.foreground && Boolean(nextViewport?.foreground))
      || (!prevGameFocused && nextGameFocused);

    const changed = (prevViewport?.client || 'none') !== (nextViewport?.client || 'none')
      || prevMinimized !== lastRawMinimized
      || (prevViewport?.dipRect?.x ?? null) !== (nextViewport?.dipRect?.x ?? null)
      || (prevViewport?.dipRect?.y ?? null) !== (nextViewport?.dipRect?.y ?? null)
      || (prevViewport?.dipRect?.width ?? null) !== (nextViewport?.dipRect?.width ?? null)
      || (prevViewport?.dipRect?.height ?? null) !== (nextViewport?.dipRect?.height ?? null)
      || (prevViewport?.autoInsets?.left ?? -1) !== (nextViewport?.autoInsets?.left ?? -1)
      || (prevViewport?.autoInsets?.right ?? -1) !== (nextViewport?.autoInsets?.right ?? -1)
      || prevViewport?.autoInsets?.uiScale !== nextViewport?.autoInsets?.uiScale
      || prevViewport?.autoInsets?.physicalLeft !== nextViewport?.autoInsets?.physicalLeft
      || prevViewport?.autoInsets?.physicalRight !== nextViewport?.autoInsets?.physicalRight
      || prevViewport?.shopInsets?.physicalRight !== nextViewport?.shopInsets?.physicalRight
      || prevViewport?.shopInsets?.uiScale !== nextViewport?.shopInsets?.uiScale
      || prevViewport?.shopInsets?.left !== nextViewport?.shopInsets?.left
      || prevViewport?.physicalRect?.width !== nextViewport?.physicalRect?.width
      || prevViewport?.physicalRect?.height !== nextViewport?.physicalRect?.height
      || Boolean(prevViewport?.autoInsets?.locked) !== Boolean(nextViewport?.autoInsets?.locked)
      || Boolean(prevViewport?.foreground) !== Boolean(nextViewport?.foreground)
      || Boolean(prevViewport?.prtsFocused) !== Boolean(nextViewport?.prtsFocused)
      || Boolean(prevViewport?.occluded) !== Boolean(nextViewport?.occluded)
      || Boolean(prevViewport?.prtsOccluded) !== Boolean(nextViewport?.prtsOccluded)
      || Boolean(prevViewport?.shopUiVisible !== false) !== Boolean(nextViewport?.shopUiVisible !== false)
      || Boolean(prevViewport?.companionUiVisible !== false) !== Boolean(nextViewport?.companionUiVisible !== false)
      || Boolean(prevViewport?.exitCovered) !== Boolean(nextViewport?.exitCovered)
      || Boolean(prevViewport?.scenePaused) !== Boolean(nextViewport?.scenePaused)
      || Boolean(prevViewport?.dragging) !== Boolean(nextViewport?.dragging);

    currentViewport = nextViewport;
    if (!nextViewport || targetChanged) recentScenes.length = 0;
    lastMap = nextViewport?.foreground && !nextViewport.occluded && !nextViewport.prtsOccluded
      && typeof raw.lightMap === 'string' && /^[0-9a-f]{288}$/.test(raw.lightMap) ? raw.lightMap : '';
    lastMapAt = Date.now();
    if (nextViewport && changed) {
      recentScenes.push([+nextViewport.foreground, +nextViewport.dragging, +rawCompanionUiVisible,
        +resolvedShopUiVisible, +hasCompanionContent, +hasShopContent]);
      if (recentScenes.length > 16) recentScenes.shift();
    }
    if (pick && nextViewport?.sceneGuard && !prevViewport?.sceneGuard) syncWatcherShopConfig();
    const cancelled = pick?.frame && nextViewport && (!nextViewport.env || !sameEnv(pick.frame.env, nextViewport.env)
      || pick.frame.hwnd !== nextViewport.hwnd || pick.frame.dipRect.width !== nextViewport.dipRect.width
      || pick.frame.dipRect.height !== nextViewport.dipRect.height);
    if (cancelled) {
      endCalibration();
      syncWatcherShopConfig();
    } else if (pick) {
      bindPickFrame(nextViewport);
      const ready = canPickHere();
      if (!ready || (prevViewport && changedPickBounds(prevViewport, nextViewport))) suspendPick();
      if (ready && pick.phase === 'waiting') pick.phase = 'ready';
    }
    syncShopFallbackTimer();
    reconcileWindow({ regainedFocus, suppressHudRaise: regainedFocus });
    if (regainedFocus && !pick) {
      if (typeof onGameFocusRegained === 'function') {
        try { onGameFocusRegained(nextViewport); } catch {}
      } else {
        raiseHudAboveOverlay();
      }
    }

    if (changed || cancelled || prevVisible !== overlayVisible) {
      pushPayloadToOverlay();
      broadcastState();
    }
  }

  function setTemporarilyHidden(flag) {
    if (disposed) return false;
    const nextHidden = Boolean(flag);
    if (nextHidden) {
      if (pick) cancelCalibration();
      if (overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()) {
        tempHidden = true;
        clearReadyShowTimer();
        clearDpiSettleTimer();
        syncWatcherShopConfig();
        try { overlayWindow.hide(); } catch {}
        overlayVisible = false;
        return true;
      }
      return false;
    }
    if (!tempHidden) return false;
    tempHidden = false;
    syncWatcherShopConfig();
    reconcileWindow();
    return true;
  }

  const onDisplayChanged = () => {
    if (disposed || !currentViewport || currentViewport.client === 'none' || !currentViewport.physicalRect) return;
    const nextDipRect = convertPhysicalRectToDip(currentViewport.physicalRect, resolvedScreen);
    if (!nextDipRect) return;
    if (pick) {
      endCalibration();
      syncWatcherShopConfig();
    }
    currentViewport = { ...currentViewport, dipRect: nextDipRect };
    resolvePositions(currentViewport);
    reconcileWindow();
    pushPayloadToOverlay();
    broadcastState();
  };

  const screenEvents = ['display-metrics-changed', 'display-added', 'display-removed'];

  const onBeforeQuit = () => {
    endCalibration();
    flushPersistedPrefs();
  };
  const onWillQuit = () => {
    endCalibration();
    flushPersistedPrefs();
    stopWatcher();
    unregisterToggleShortcut();
  };
  app?.on?.('before-quit', onBeforeQuit);
  app?.on?.('will-quit', onWillQuit);

  if (!safeGpu) {
    for (const evt of screenEvents) {
      try { resolvedScreen?.on?.(evt, onDisplayChanged); } catch {}
    }
    registerToggleShortcut(prefs.shortcut);
    startViewportWatcher();
  }

  const ipcHandlers = {
    'game-overlay-diagnostic': () => {
      const view = currentViewport;
      const state = getState();
      const left = view && visiblePin(view, 'left', prefs.uiScale);
      const shop = view && visiblePin(view, 'shop', prefs.uiScale);
      const cal = (target, legacy) => {
        const [x, y, scale] = CALIBRATION_FIELDS[target];
        const values = state.activeCalibration ?? calibrationValues(target, {
          [x]: legacy?.offsetX, [y]: legacy?.offsetY, [scale]: legacy?.scale,
        });
        return [values[x], values[y], values[scale]];
      };
      return {
        width: view?.physicalRect.width, height: view?.physicalRect.height,
        density: state.dpiScalePct, left: left?.left, right: left?.right,
        rawWidth: view?.rawWidth, rawHeight: view?.rawHeight, trimActive: view?.trimActive,
        dipWidth: view?.dipRect.width, dipHeight: view?.dipRect.height, uiScale: prefs.uiScale,
        leftLocked: +state.companionPositionLocked, shopLocked: +state.shopPositionLocked,
        leftUiScale: left?.uiScale, shopUiScale: shop?.uiScale,
        shopLeft: shop?.left, shopRight: shop?.right,
        detectedLeftUiScale: view?.detected.left?.uiScale, detectedShopUiScale: view?.detected.shop?.uiScale,
        leftCal: cal('left', latestCompanions?.calibration ?? latestPayload?.companionCalibration),
        shopCal: cal('shop', latestPayload?.shopCalibration),
        lightMap: view && Date.now() - lastMapAt < 1800 ? lastMap : '',
        events: recentScenes.slice(),
      };
    },
    'game-overlay-get': (event) => {
      if (overlayWindow && !overlayWindow.isDestroyed() && event.sender === overlayWindow.webContents) {
        pushPayloadToOverlay();
      }
      return getState();
    },
    'game-overlay-prefs': (event, patch) => {
      if (patch?.seedCalibration !== undefined && event.sender !== mainWindow?.webContents) return getState();
      return updatePrefs(patch);
    },
    'game-overlay-payload': (_event, payload) => syncPayload(payload),
    'game-overlay-companions': (_event, companions) => syncCompanions(companions),
  };

  if (ipcMain && typeof ipcMain.handle === 'function') {
    for (const [channel, fn] of Object.entries(ipcHandlers)) {
      ipcMain.handle(channel, (event, arg) => {
        if (!isTrustedSender(event)) throw new Error('Forbidden');
        return fn(event, arg);
      });
    }
  }

  function getTargetWindowInfo() {
    if (disposed || safeGpu || watcherFailed || !hasWatcherSample) {
      return null;
    }
    if (currentViewport && currentViewport.client !== 'none') {
      return {
        detected: true,
        client: currentViewport.client,
        ...(currentViewport.hwnd ? { hwnd: currentViewport.hwnd } : {}),
        foreground: Boolean(currentViewport.foreground),
        prtsFocused: Boolean(currentViewport.prtsFocused),
        occluded: Boolean(currentViewport.occluded),
        prtsOccluded: Boolean(currentViewport.prtsOccluded),
        minimized: Boolean(lastRawMinimized),
        ...(currentViewport.dipRect ? { clientBounds: { ...currentViewport.dipRect } } : {}),
      };
    }
    return {
      detected: Boolean(lastRawMinimized),
      client: 'none',
      ...(lastRawHwnd ? { hwnd: lastRawHwnd } : {}),
      occluded: false,
      minimized: Boolean(lastRawMinimized),
    };
  }

  return {
    getState,
    getTargetWindowInfo,
    reloadSceneRules() {
      if (disposed || safeGpu) return;
      endCalibration();
      currentViewport = null;
      hasWatcherSample = false;
      recentScenes.length = 0;
      lastMap = '';
      reconcileWindow();
      startViewportWatcher();
      broadcastState({ force: true });
    },
    getWindow: () => overlayWindow,
    isVisible: () => Boolean(overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()),
    getMediaSourceId: () => (
      overlayWindow && !overlayWindow.isDestroyed() && typeof overlayWindow.getMediaSourceId === 'function'
        ? overlayWindow.getMediaSourceId()
        : ''
    ),
    updatePrefs,
    syncPayload,
    syncCompanions,
    updateBattleFeed,
    setPreferredClient,
    handleViewportUpdate,
    observeRoundFinish,
    setTemporarilyHidden,
    flushPersistedPrefs,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (finishTimer) clearTimeout(finishTimer);
      endCalibration();
      flushPersistedPrefs();
      clearReadyShowTimer();
      clearCrashReloadTimer();
      clearDpiSettleTimer();
      clearShopProtocolFallbackTimer();
      stopWatcher();
      unregisterToggleShortcut();
      for (const evt of screenEvents) {
        try {
          if (typeof resolvedScreen?.removeListener === 'function') {
            resolvedScreen.removeListener(evt, onDisplayChanged);
          } else if (typeof resolvedScreen?.off === 'function') {
            resolvedScreen.off(evt, onDisplayChanged);
          }
        } catch {}
      }
      try { app?.removeListener?.('before-quit', onBeforeQuit); } catch {}
      try { app?.removeListener?.('will-quit', onWillQuit); } catch {}
      if (ipcMain && typeof ipcMain.removeHandler === 'function') {
        for (const channel of Object.keys(ipcHandlers)) {
          try { ipcMain.removeHandler(channel); } catch {}
        }
      }
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        try { overlayWindow.destroy(); } catch {}
      }
      overlayWindow = null;
      overlayWindowReady = false;
      overlayVisible = false;
      lastDisplayId = null;
    },
  };
}

module.exports = {
  withSceneRules,
  DEFAULT_GAME_OVERLAY_SHORTCUT,
  DEFAULT_GAME_OVERLAY_PREFS,
  ALLOWED_SLOT_ORDER_MODES,
  WATCHER_SCRIPT_FILENAME,
  GAME_OVERLAY_PARTITION,
  PS_VIEWPORT_WATCHER_SCRIPT,
  normalizeOverlayShortcut,
  normalizeSlotOrderMode,
  normalizeDetectorOverrides,
  clampUiScale,
  normalizeGameOverlayPrefs,
  readPersistedGameOverlayPrefs,
  writePersistedGameOverlayPrefs,
  writePersistedGameOverlayPrefsAsync,
  convertPhysicalRectToDip,
  hasVisibleShopPayload,
  hasVisibleCompanionPayload,
  hasVisibleOverlayPayload,
  computeGameOverlayShouldShow,
  isTrustedOverlayUrl,
  createWin32ViewportWatcher,
  installGameOverlay,
};
