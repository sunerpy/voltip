<#
.SYNOPSIS
  Paste a history entry into Notepad through the real window: the "Paste into the last window"
  button of an opened result on the home page. Then the settings window: it opens as it was left.

.DESCRIPTION
  What it proves (the history paste, apps/desktop/src-tauri/src/paste.rs), on a machine with an
  interactive desktop (CI `windows-native`: GitHub's windows-2025 image has one):
    1. with one entry seeded in the history, the home page lists it, and opening it offers the
       button;
    2. pressing it (UI Automation Invoke) moves Voltip out of the way, Notepad comes back to the
       front and receives the entry's text, CJK included (read back from its edit control). The
       script never activates Notepad itself (a background script may not): Voltip, still in
       front, activates the window below its own and then minimises;
    3. Voltip stays minimised after a paste that landed (it comes back only when it did not);
    4. closed from there, as from its taskbar button, it goes into the tray, and opening it again
       (a second start, which ends where a click on the tray icon does) puts it back on the screen
       where it was. In 0.3.3 it stayed where Windows keeps minimised windows, outside the screen;
    5. the settings window opens again as it was left: after it was only moved, after it was moved
       and made smaller, and after Voltip has ended and started again. On this screen (1024 x 768 on
       GitHub's image) there is no room for its first size, so the move alone also says that the
       size it was given is not taken for one the user chose.
  The entry goes into the runner user's real data directory (Windows resolves it through the
  Known Folder API, which no environment variable redirects) as a history.json that the app
  imports into a new history.sqlite3 at start-up (docs/dictation.md section 4.3); a database or a
  history.json that is already there is set aside first and put back at the end, and what the run
  wrote is removed. So are the settings: a run before this one may have left a profile whose setup
  guide is still to open (docs/dictation.md section 15.1), and the button is on the home page, which
  a profile with a history and no settings opens. The record of the automatic prompts goes aside
  too, and the run's own says this build's version was seen: a profile with a history is an
  upgrade's, whose first start opens the new features' dialog over the home page (docs/dictation.md
  section 40). Each step has a timeout and the first
  failure stops the run. <OutDir> receives summary.txt and app.log, and uia-tree.txt (the main
  window's accessibility tree) when the text does not arrive.
  The result is opened once, and the button is pressed once, each only when the accessibility tree
  shows the same element (its UI Automation runtime id), enabled, for SettleMs; the element used is
  the one the last lookup returned. Twice in some 190 CI runs (2026-11-08, runs 42458882631 and 42495010182) a
  press on the button of the very first lookup, 162 and 171 ms after the main window's page loaded,
  reached nothing: no paste request in the log, Voltip left in front. Of the 61 runs whose logs
  tell, all 58 presses 220 ms or more after the page loaded pasted. Every element id seen, the
  button's state before and after the press, the windows in front and, when the text does not
  arrive, the tree and the log's tail are noted.
  Windows PowerShell 5.1 reads a BOM-less script as ANSI, so every non-ASCII string below is built
  from code points.

.PARAMETER Binary
  Path to voltip-desktop.exe.
.PARAMETER SettleMs
  How long the result and its button must stay the same element before they are used. 0 takes the
  first one found, as runs before 2026-11-09 did (to reproduce the lost press).
.PARAMETER PollMs
  How often the tree is looked up while waiting for them.
#>
param(
  [Parameter(Mandatory = $true)] [string] $Binary,
  [string] $OutDir = 'smoke-windows-paste',
  [int] $WindowTimeoutSec = 120,
  [int] $StepTimeoutSec = 30,
  [int] $SettleMs = 1000,
  [int] $PollMs = 250
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Binary = (Resolve-Path -LiteralPath $Binary).Path
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path
$log = Join-Path $OutDir 'app.log'
$summary = New-Object System.Collections.Generic.List[string]
function Note([string] $line) { $summary.Add($line); Write-Host "smoke-windows-paste: $line" }

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class VoltipPaste {
  delegate bool EnumProc(IntPtr hwnd, IntPtr lparam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lparam);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc proc, IntPtr lparam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr hwnd, StringBuilder name, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageW")] static extern IntPtr SendText(IntPtr hwnd, uint msg, IntPtr w, StringBuilder l);
  [DllImport("user32.dll", EntryPoint = "SendMessageW")] static extern IntPtr Send(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  const uint WM_CLOSE = 0x0010;
  // Where the window is: "left,top widthxheight".
  public static string Place(IntPtr hwnd) { RECT r; GetWindowRect(hwnd, out r); return r.Left + "," + r.Top + " " + (r.Right - r.Left) + "x" + (r.Bottom - r.Top); }
  // Put it there as a person who drags it does: neither activated nor raised.
  public static void Move(IntPtr hwnd, int right, int down, int narrower, int lower) {
    RECT r; GetWindowRect(hwnd, out r);
    SetWindowPos(hwnd, IntPtr.Zero, r.Left + right, r.Top + down, r.Right - r.Left - narrower, r.Bottom - r.Top - lower, SWP_NOZORDER | SWP_NOACTIVATE);
  }
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  const uint SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010;
  public static void Close(IntPtr hwnd) { PostMessageW(hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); }
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  const uint GA_ROOT = 2;
  // The top-level window `hwnd` is part of (itself when it is one).
  public static IntPtr Root(IntPtr hwnd) { var root = GetAncestor(hwnd, GA_ROOT); return root == IntPtr.Zero ? hwnd : root; }
  const uint WM_GETTEXT = 0x000D, WM_GETTEXTLENGTH = 0x000E;

  public static string ClassOf(IntPtr hwnd) { var name = new StringBuilder(256); GetClassNameW(hwnd, name, name.Capacity); return name.ToString(); }

  // The top-level window of `pid` titled exactly `title`; IntPtr.Zero when none.
  public static IntPtr FindByTitle(uint pid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, _) => {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      if (owner != pid) return true;
      var text = new StringBuilder(256);
      GetWindowTextW(hwnd, text, text.Capacity);
      if (text.ToString() != title) return true;
      found = hwnd;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  // A visible top-level window of class `cls` (Notepad's is "Notepad", whichever process owns it:
  // the notepad.exe started may hand over to another one).
  public static IntPtr FindByClass(string cls) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, _) => {
      if (!IsWindowVisible(hwnd) || ClassOf(hwnd) != cls) return true;
      found = hwnd;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  public static uint Owner(IntPtr hwnd) { uint pid; GetWindowThreadProcessId(hwnd, out pid); return pid; }

  // The text of the window's edit control: the classic "Edit", or the RichEdit of the newer Notepad.
  public static string EditText(IntPtr hwnd) {
    IntPtr edit = IntPtr.Zero;
    EnumChildWindows(hwnd, (child, _) => {
      var cls = ClassOf(child);
      if (cls != "Edit" && cls != "RichEditD2DPT") return true;
      edit = child;
      return false;
    }, IntPtr.Zero);
    if (edit == IntPtr.Zero) return null;
    int length = Send(edit, WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero).ToInt32();
    var text = new StringBuilder(length + 1);
    SendText(edit, WM_GETTEXT, new IntPtr(length + 1), text);
    return text.ToString();
  }
}
'@

function Wait-For([scriptblock] $probe, [int] $seconds, [string] $what, [int] $pollMs = 250) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $value = & $probe
    if ($value) { return $value }
    Start-Sleep -Milliseconds $pollMs
  }
  throw "smoke-windows-paste: timed out after ${seconds}s waiting for $what"
}

function Log-Text { if (Test-Path -LiteralPath $log) { (Get-Content -LiteralPath $log -Raw -Encoding UTF8) -replace "$([char]27)\[[0-9;]*m", '' } else { '' } }

$A = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]
function Cond($property, $value) { New-Object System.Windows.Automation.PropertyCondition($property, $value) }
# Bring a window to the front through UI Automation (a background script may not call
# SetForegroundWindow itself); a refusal is noted, not fatal: the paste reads what is in front.
function Focus([IntPtr] $window, [string] $what) {
  try { $A::FromHandle($window).SetFocus() } catch { Note "focus ${what}: $($_.Exception.Message)" }
}
function Window-Text([IntPtr] $window) {
  $owner = 'none'
  if ($window -ne [IntPtr]::Zero) { $owner = (Get-Process -Id ([VoltipPaste]::Owner($window)) -ErrorAction SilentlyContinue).ProcessName }
  "0x$($window.ToString('x')) ($owner, $([VoltipPaste]::ClassOf($window)))"
}
# A UI Automation element as the notes name it: its runtime id (another id is another element),
# name, whether it is enabled and off screen, and its rectangle; one that is gone says so.
function Runtime-Id($element) { try { ($element.GetRuntimeId()) -join '.' } catch { 'gone' } }
function Element-Text($element) {
  if ($null -eq $element) { return 'none' }
  try {
    $c = $element.Current
    $r = $c.BoundingRectangle
    $rect = if ($r.IsEmpty) { 'empty' } else { '{0:0},{1:0} {2:0}x{3:0}' -f $r.X, $r.Y, $r.Width, $r.Height }
    "'$($c.Name)' id=$(Runtime-Id $element) enabled=$($c.IsEnabled) offscreen=$($c.IsOffscreen) rect=$rect"
  } catch { "gone ($($_.Exception.GetType().Name))" }
}
# The main window's tree in the control view, one element a line, for the run whose text does not
# arrive: the toast a paste ends with is in it when the press reached the page.
function Dump-Tree($root, [string] $path, [int] $max = 1500) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $lines = New-Object System.Collections.Generic.List[string]
  $stack = New-Object System.Collections.Generic.Stack[object]
  $stack.Push(@($root, 0))
  $budget = [System.Diagnostics.Stopwatch]::StartNew()
  while ($stack.Count -gt 0 -and $lines.Count -lt $max -and $budget.Elapsed.TotalSeconds -lt 20) {
    $item = $stack.Pop()
    $type = '?'
    try { $type = $item[0].Current.ControlType.ProgrammaticName -replace '^ControlType\.', '' } catch { }
    $lines.Add(('  ' * $item[1]) + "$type $(Element-Text $item[0])")
    $children = New-Object System.Collections.Generic.List[object]
    try {
      $child = $walker.GetFirstChild($item[0])
      while ($null -ne $child) { $children.Add($child); $child = $walker.GetNextSibling($child) }
    } catch { }
    for ($i = $children.Count - 1; $i -ge 0; $i--) { $stack.Push(@($children[$i], ($item[1] + 1))) }
  }
  if ($stack.Count -gt 0) { $lines.Add("(stopped after $($lines.Count) elements, $([int]$budget.Elapsed.TotalSeconds) s)") }
  [System.IO.File]::WriteAllLines($path, $lines, (New-Object System.Text.UTF8Encoding $false))
  $lines
}
# When the main window's page ran the interface check (src-tauri/src/ui_guard.rs), from the log.
function Main-Loaded {
  $m = [regex]::Match((Log-Text), '(?m)^(\S+Z)\s+INFO\s+\S*ui_guard\S*:.*window="main"')
  if (-not $m.Success) { return $null }
  [DateTime]::ParseExact($m.Groups[1].Value, 'yyyy-MM-ddTHH:mm:ss.FFFFFFFK', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal)
}
# The window in front, and the top-level window it is part of when it is a child (a web view's
# render window: CI 2026-10-01).
function Front-Text {
  $front = [VoltipPaste]::GetForegroundWindow()
  $text = Window-Text $front
  $root = [VoltipPaste]::Root($front)
  if ($front -ne [IntPtr]::Zero -and $root -ne $front) { $text += " in $(Window-Text $root)" }
  $text
}

# The text to paste: ASCII and CJK ("paste test" in Chinese), so the clipboard path carries both.
$cjk = -join ([char[]](0x7C98, 0x8D34, 0x6D4B, 0x8BD5))
$text = "Voltip paste smoke $cjk"
# The button's accessible name in both interface languages (English, and the Chinese of zh-CN.ts).
$buttonNames = @('Paste into the last window', (-join ([char[]](0x7C98, 0x8D34, 0x5230, 0x4E0A, 0x4E00, 0x4E2A, 0x7A97, 0x53E3))))
# The entry in the home page's list, closed or open: the button that expands it is named after its text.
function Find-Row {
  $expands = New-Object System.Windows.Automation.AndCondition((Cond $A::ControlTypeProperty $CT::Button), (Cond $A::IsExpandCollapsePatternAvailableProperty $true))
  foreach ($found in $window.FindAll($TS::Descendants, $expands)) {
    try { if ($found.Current.Name.Contains($text)) { return $found } } catch { }
  }
  $null
}
# The paste button of the opened entry, looked up afresh in the main window's tree ($window, step 2).
function Find-Button { Find-Named $buttonNames }
# The sidebar's button of the settings, in both languages, and the title of their window.
$settingsZh = -join ([char[]](0x8BBE, 0x7F6E))
$settingsNames = @('Settings', $settingsZh)
$settingsTitles = @('Settings - Voltip', "$settingsZh - Voltip")
function Find-Named([string[]] $names) {
  foreach ($name in $names) {
    $found = $window.FindFirst($TS::Descendants, (New-Object System.Windows.Automation.AndCondition((Cond $A::NameProperty $name), (Cond $A::ControlTypeProperty $CT::Button))))
    if ($null -ne $found) { return $found }
  }
  $null
}

$dataDir = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'voltip\Voltip\data'
$history = Join-Path $dataDir 'history.json'
$database = Join-Path $dataDir 'history.sqlite3'
# The history's files: the database with its WAL files, and the file of before it.
$historyFiles = @($database, "$database-wal", "$database-shm", $history)
# Set aside with them, and put back: the settings (the description says why).
$prompts = Join-Path $dataDir 'prompts.json'
$profileFiles = $historyFiles + (Join-Path $dataDir 'settings.json') + (Join-Path $dataDir 'settings-window.json') + $prompts
# The import renames the file history.json.imported-<seconds>: only the ones this run adds go.
function Imported { @(Get-ChildItem -LiteralPath $dataDir -Filter 'history.json.imported-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) }
$importedBefore = @()
$env:RUST_LOG = 'voltip=info'
$env:NO_COLOR = '1'
$app = $null
$notepad = $null
try {
  # 1. One entry in the history (UTF-8 without a BOM: the app's JSON reader takes no BOM), in a
  #    history.json the app imports because no database is there.
  New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
  $importedBefore = Imported
  foreach ($file in $profileFiles) {
    if (Test-Path -LiteralPath $file) { Move-Item -LiteralPath $file -Destination "$file.smoke-backup" -Force; Note "existing $(Split-Path -Leaf $file) set aside" }
  }
  $entry = [ordered]@{
    id = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b'
    at_ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    raw_text = $text
    text = $text
    refined = $false
    asr_model = 'sense-voice-small'
    duration_ms = 1200
    asr_ms = 300
    outcome = @{ kind = 'inserted'; via = 'paste' }
    starred = $false
    mode = 'whole_take'
    kind = 'dictation'
  }
  $json = ConvertTo-Json -InputObject ([ordered]@{ schema = 1; entries = @($entry) }) -Depth 5
  [System.IO.File]::WriteAllText($history, $json, (New-Object System.Text.UTF8Encoding $false))
  Note "history seeded at $history"
  # A profile with a history is an upgrade's, and an upgrade's first start opens the new features'
  # dialog over the home page (docs/dictation.md section 40): the record of the automatic prompts
  # says this build's version was seen.
  $version = [regex]::Match([string](Get-Item -LiteralPath $Binary).VersionInfo.ProductVersion, '^\d+\.\d+\.\d+').Value
  if (-not $version) { throw "smoke-windows-paste: $Binary names no version" }
  [System.IO.File]::WriteAllText($prompts, "{`n  ""install"": ""upgrade"",`n  ""last_seen_version"": ""$version""`n}`n", (New-Object System.Text.UTF8Encoding $false))
  Note "prompts record: version $version seen"

  # 2. Notepad first, Voltip on top of it.
  $notepad = Start-Process -FilePath 'notepad.exe' -PassThru
  $script:pad = Wait-For { $w = [VoltipPaste]::FindByClass('Notepad'); if ($w -ne [IntPtr]::Zero) { $w } } $StepTimeoutSec 'the Notepad window'
  $pad = $script:pad
  if ($null -eq [VoltipPaste]::EditText($pad)) { throw 'smoke-windows-paste: Notepad has no edit control this script can read' }
  Focus $pad 'Notepad'
  Note "notepad window 0x$($pad.ToString('x')) (pid $([VoltipPaste]::Owner($pad)))"

  $started = [System.Diagnostics.Stopwatch]::StartNew()
  $app = Start-Process -FilePath $Binary -PassThru -RedirectStandardError $log -RedirectStandardOutput (Join-Path $OutDir 'app.out')
  $null = $app.Handle
  $script:hwnd = [IntPtr]::Zero
  Wait-For { $script:hwnd = [VoltipPaste]::FindByTitle([uint32]$app.Id, 'Voltip'); $script:hwnd -ne [IntPtr]::Zero -and [VoltipPaste]::IsWindowVisible($script:hwnd) } $WindowTimeoutSec 'the main window' | Out-Null
  $hwnd = $script:hwnd
  $windowMs = $started.ElapsedMilliseconds
  $window = $A::FromHandle($hwnd)
  Focus $hwnd 'Voltip'
  $place = [VoltipPaste]::Place($hwnd)
  Note "voltip window 0x$($hwnd.ToString('x')) (pid $($app.Id)) at $windowMs ms; in front: $(Front-Text)"

  # 3. The entry is opened and its paste button pressed, each once it has been the same element,
  #    enabled, for SettleMs (the description says why). Every element the lookups return is noted
  #    with the time since Voltip started.
  $script:ids = New-Object System.Collections.Generic.List[string]
  function Wait-Settled([scriptblock] $find, [string] $what) {
    $script:sameId = ''
    $script:sameSince = 0
    $script:ids.Clear()
    try {
      Wait-For {
        $found = & $find
        $id = ''
        $enabled = $false
        if ($null -ne $found) {
          $id = Runtime-Id $found
          try { $enabled = $found.Current.IsEnabled } catch { $id = 'gone' }
        }
        if ($id -ne $script:sameId) {
          $script:sameId = $id
          $script:sameSince = $started.ElapsedMilliseconds
          $script:ids.Add("$(if ($id) { $id } else { 'none' }) at $($script:sameSince) ms")
        }
        if ($id -and $id -ne 'gone' -and $enabled -and ($started.ElapsedMilliseconds - $script:sameSince) -ge $SettleMs) { $found }
      } $StepTimeoutSec "$what, the same element for $SettleMs ms" $PollMs
    } catch {
      Note "$what, ids seen: $($script:ids -join ' > '); now: $(Element-Text (& $find))"
      $tree = @(Dump-Tree $window (Join-Path $OutDir 'uia-tree.txt'))
      Note "uia-tree.txt: $($tree.Count) lines"
      throw
    }
  }
  $row = Wait-Settled { Find-Row } 'the entry on the home page'
  Note "entry $(Element-Text $row) opened at $($started.ElapsedMilliseconds) ms"
  $row.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
  $button = Wait-Settled { Find-Button } 'the paste button'
  $pressedMs = $started.ElapsedMilliseconds
  Note "button $(Element-Text $button) pressed at $pressedMs ms; in front: $(Front-Text)"
  $pressedAt = [DateTime]::UtcNow
  $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  # What is in front while Voltip steps aside, change by change (the diagnosis when the paste does
  # not land: Voltip minimised or not, and which window Windows activated), and the button half a
  # second after the press: disabled while the paste runs, the same element and enabled when the
  # press did not reach the page.
  $seen = New-Object System.Collections.Generic.List[string]
  $buttonAfter = $null
  $until = (Get-Date).AddSeconds(3)
  while ((Get-Date) -lt $until) {
    $now = "$(Front-Text) voltip-minimised=$([VoltipPaste]::IsIconic($hwnd))"
    if ($seen.Count -eq 0 -or $seen[$seen.Count - 1] -ne $now) { $seen.Add($now) }
    if ($null -eq $buttonAfter -and $started.ElapsedMilliseconds - $pressedMs -ge 500) { $buttonAfter = Element-Text (Find-Button) }
    Start-Sleep -Milliseconds 50
  }
  Note "in front after the click: $($seen -join ' > ')"
  Note "button ids seen: $($script:ids -join ' > '); 500 ms after the press: $buttonAfter"
  $loaded = Main-Loaded
  if ($null -ne $loaded) { Note "pressed $([int]($pressedAt - $loaded).TotalMilliseconds) ms after the main window's page loaded" }

  # 4. Notepad receives the text; Voltip stays out of the way.
  try {
    $pasted = Wait-For { $now = [VoltipPaste]::EditText($pad); if ($now -eq $text) { $now } } $StepTimeoutSec 'the text in Notepad'
  } catch {
    Note "in front: $(Front-Text); notepad holds '$([VoltipPaste]::EditText($pad))'"
    Note "button now: $(Element-Text (Find-Button))"
    $tree = @(Dump-Tree $window (Join-Path $OutDir 'uia-tree.txt'))
    Note "uia-tree.txt: $($tree.Count) lines; those that name a paste: $(@($tree | Where-Object { $_ -match 'paste|copied|clipboard' } | ForEach-Object { $_.Trim() } | Select-Object -First 8) -join ' | ')"
    Note "log: $(((Log-Text) -split "`n" | Where-Object { $_ -match 'paste|foreground' } | Select-Object -Last 5) -join ' | ')"
    Note "log tail: $(((Log-Text) -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 12) -join ' | ')"
    throw
  }
  Note "notepad holds '$pasted'"
  $answer = Wait-For { if ((Log-Text) -match 'paste from the history handled[^\r\n]*') { $Matches[0] } } $StepTimeoutSec 'the paste in the log'
  Note $answer
  if ($answer -notmatch 'Pasted') { throw "smoke-windows-paste: the core did not report a paste: $answer" }
  if (-not [VoltipPaste]::IsIconic($hwnd)) { throw 'smoke-windows-paste: Voltip came back after a paste that landed' }
  Note 'voltip stays minimised'

  # 5. Closed while it is minimised, then opened again.
  [VoltipPaste]::Close($hwnd)
  Wait-For { -not [VoltipPaste]::IsWindowVisible($hwnd) } $StepTimeoutSec 'the main window to close into the tray' | Out-Null
  $again = Start-Process -FilePath $Binary -PassThru
  try {
    Wait-For { [VoltipPaste]::IsWindowVisible($hwnd) -and -not [VoltipPaste]::IsIconic($hwnd) -and [VoltipPaste]::Place($hwnd) -eq $place } $StepTimeoutSec "the main window back at $place" | Out-Null
  } catch {
    Note "voltip visible=$([VoltipPaste]::IsWindowVisible($hwnd)) minimised=$([VoltipPaste]::IsIconic($hwnd)) at $([VoltipPaste]::Place($hwnd)), was at $place"
    throw
  }
  [void]$again.WaitForExit($StepTimeoutSec * 1000)
  Note "closed and opened again at $place"

  # 6. The settings window: moved, then moved and made smaller. It is as large as before when it was
  #    only moved, though the screen has no room for the size it asks for.
  function Settings-Window {
    foreach ($title in $settingsTitles) {
      $found = [VoltipPaste]::FindByTitle([uint32]$app.Id, $title)
      if ($found -ne [IntPtr]::Zero) { return $found }
    }
    [IntPtr]::Zero
  }
  # Opens them and waits until they are in front: before that nothing about the window is kept.
  function Open-Settings {
    $button = Wait-Settled { Find-Named $settingsNames } 'the settings button'
    # A button that says it opens something can be expanded and not invoked.
    $press = $null
    if ($button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref] $press)) { $press.Invoke() }
    else { $button.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand() }
    $opened = Wait-For { $w = Settings-Window; if ($w -ne [IntPtr]::Zero -and [VoltipPaste]::IsWindowVisible($w)) { $w } } $StepTimeoutSec 'the settings window'
    Focus $opened 'the settings window'
    try {
      Wait-For { [VoltipPaste]::Root([VoltipPaste]::GetForegroundWindow()) -eq $opened } $StepTimeoutSec 'the settings window in front' | Out-Null
    } catch { Note "in front: $(Front-Text)"; throw }
    $opened
  }
  function Close-Settings([IntPtr] $opened) {
    [VoltipPaste]::Close($opened)
    Wait-For { (Settings-Window) -eq [IntPtr]::Zero } $StepTimeoutSec 'the settings window to close' | Out-Null
  }
  # Read twice, half a second apart: a window that is still on its way is not where it stays.
  function Settled-Place([IntPtr] $opened) {
    Wait-For { $at = [VoltipPaste]::Place($opened); Start-Sleep -Milliseconds 500; if ([VoltipPaste]::Place($opened) -eq $at) { $at } } $StepTimeoutSec 'the settings window to stand still'
  }
  function Quit-App {
    $quit = Start-Process -FilePath $Binary -ArgumentList '--quit' -PassThru
    if (-not $app.WaitForExit($StepTimeoutSec * 1000)) { throw 'smoke-windows-paste: --quit did not end the running instance' }
    [void]$quit.WaitForExit($StepTimeoutSec * 1000)
    if ($app.ExitCode -ne 0) { throw "smoke-windows-paste: the instance exited with $($app.ExitCode)" }
  }
  Focus $hwnd 'Voltip'
  $settings = Open-Settings
  $first = Settled-Place $settings
  $left = $first
  foreach ($change in @(@(30, 20, 0, 0, 'moved'), @(20, 15, 150, 80, 'moved and made smaller'))) {
    $before = $left
    [VoltipPaste]::Move($settings, $change[0], $change[1], $change[2], $change[3])
    $left = Settled-Place $settings
    if ($left -eq $before) { throw "smoke-windows-paste: the settings window was not $($change[4]): it is still at $before" }
    Close-Settings $settings
    $settings = Open-Settings
    $now = Settled-Place $settings
    if ($now -ne $left) { throw "smoke-windows-paste: the settings window was $($change[4]) to $left and opened again at $now" }
    Note "settings window $($change[4]) from $before to $left, opened again there"
  }

  # 7. --quit ends the instance, and the next one opens the settings where they were.
  Quit-App
  $app = Start-Process -FilePath $Binary -PassThru -RedirectStandardError (Join-Path $OutDir 'app-again.log') -RedirectStandardOutput (Join-Path $OutDir 'app-again.out')
  $null = $app.Handle
  $script:hwnd = [IntPtr]::Zero
  Wait-For { $script:hwnd = [VoltipPaste]::FindByTitle([uint32]$app.Id, 'Voltip'); $script:hwnd -ne [IntPtr]::Zero -and [VoltipPaste]::IsWindowVisible($script:hwnd) } $WindowTimeoutSec 'the main window of the next start' | Out-Null
  $window = $A::FromHandle($script:hwnd)
  Focus $script:hwnd 'Voltip'
  $now = Settled-Place (Open-Settings)
  if ($now -ne $left) { throw "smoke-windows-paste: after a restart the settings window opened at $now; it was left at $left" }
  Note "after a restart the settings window opened at $now"
  Quit-App
  $app = $null
  Note 'OK'
} finally {
  # The instance is stopped and waited for: until it has exited it holds the database open, and a
  # removal that fails here would hide the step that failed (CI 2026-10-01).
  if ($null -ne $app -and -not $app.HasExited) {
    Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
    if (-not $app.WaitForExit($StepTimeoutSec * 1000)) { Note 'cleanup: the instance did not exit' }
  }
  $pads = Get-Process -Name notepad -ErrorAction SilentlyContinue
  if ($null -ne $pads) { $pads | Stop-Process -Force -ErrorAction SilentlyContinue }
  # What the run wrote goes (the database the seed was imported into, the renamed seed, the
  # settings), then what was set aside comes back. A step that fails is noted, and the rest still run.
  function Cleanup([scriptblock] $step) { try { & $step } catch { Note "cleanup: $($_.Exception.Message)" } }
  foreach ($file in $profileFiles) { if (Test-Path -LiteralPath $file) { Cleanup { Remove-Item -LiteralPath $file -Force } } }
  foreach ($name in (Imported)) { if ($importedBefore -notcontains $name) { Cleanup { Remove-Item -LiteralPath (Join-Path $dataDir $name) -Force } } }
  foreach ($file in $profileFiles) { if (Test-Path -LiteralPath "$file.smoke-backup") { Cleanup { Move-Item -LiteralPath "$file.smoke-backup" -Destination $file -Force } } }
  $summary | Set-Content -LiteralPath (Join-Path $OutDir 'summary.txt') -Encoding utf8
}
