<#
.SYNOPSIS
  Drive the tray of an installed Voltip on a real Windows desktop: the icon is the logo, the
  right-click menu lists its entries, and each entry does what it says.

.DESCRIPTION
  What it proves (docs/dictation.md, section 15.4), on a machine with an interactive desktop and a shell
  taskbar (GitHub's windows-2025 image: install-scripts.yml runs it on the published release):
    1. the GUI starts, the tray is installed (the app's log names the menu's language and whether
       the build has an update source), and the main window hides on WM_CLOSE;
    2. the notification area (or its overflow flyout) holds a button named after the tray tooltip,
       and its pixels are the app mark: a black stroke on a white square (saved as tray-icon.png),
       not a blank or foreign icon;
    3. a right click opens the native menu with exactly the build's entries in the UI's language
       (tray-menu.png);
    4. Open shows the main window; Settings shows it with the Settings dialog open (found in the
       webview's accessibility tree, settings.png), and a settings window the user has moved and
       resized opens again where and as large as it was; Check for Updates asks the update source and
       gets an answer (update.png); Send Feedback shows it with the Feedback dialog open
       (feedback.png); the AI Polish submenu lists its switch and every preset with
       the ones in use checked, choosing a preset or the switch reaches the core and the menu is
       rebuilt from what it saved, and choosing the preset in use keeps it checked
       (tray-polish.png, docs/dictation.md section 21); a double click on the tray button shows
       the main window (user request 2026-09-30); Quit ends the process with exit code 0.
  Mouse input is real (SetCursorPos + mouse_event). The popup menu is read through Win32
  (MN_GETHMENU, GetMenuStringW, GetMenuItemRect): UI Automation does not list the entries of the
  app's menu, which the screen shows. The profile's record of the automatic prompts is set aside
  and put back at the end; the run's own says this build's version was seen, so that no new
  features' dialog (docs/dictation.md section 40), which an earlier run's profile can make due,
  covers the window or stands in for the dialogs looked for. Each step has a timeout and the first
  failure stops the run.
  <OutDir> receives summary.txt, app.log and the screenshots.

.PARAMETER Binary
  Path to the installed voltip-desktop.exe.

.PARAMETER NoUpdater
  The build has no update source (a CI build): the menu has no Check for Updates entry.
#>
param(
  [Parameter(Mandatory = $true)] [string] $Binary,
  [string] $OutDir = 'smoke-tray-windows',
  [switch] $NoUpdater,
  [int] $WindowTimeoutSec = 120,
  [int] $StepTimeoutSec = 30
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Binary = (Resolve-Path -LiteralPath $Binary).Path
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path
$log = Join-Path $OutDir 'app.log'
$summary = New-Object System.Collections.Generic.List[string]
function Note([string] $line) { $summary.Add($line); Write-Host "smoke-tray-windows: $line" }

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class VoltipMenuEntry { public string Name; public int X; public int Y; public bool Checked; }
public class VoltipMenu {
  public IntPtr Hwnd;
  public int Left, Top, Right, Bottom;
  public List<VoltipMenuEntry> Entries = new List<VoltipMenuEntry>();
}
public static class VoltipTray {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr hwnd, StringBuilder name, int max);
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMenuStringW(IntPtr menu, uint item, StringBuilder text, int max, uint flags);
  [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr hwnd, IntPtr menu, uint item, out RECT rect);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr menu, uint item, uint flags);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  const uint MN_GETHMENU = 0x01E1, MF_BYPOSITION = 0x0400, MF_CHECKED = 0x0008, KEYUP = 0x0002;
  // The visible popup menu (window class #32768) and its entries with their centres on screen;
  // separators have no text and are left out. null while no such menu is up.
  public static VoltipMenu FindOpenMenu() {
    var all = FindOpenMenus();
    return all.Count == 0 ? null : all[0];
  }
  // Every visible popup menu, topmost first (an open submenu is its own #32768 window).
  public static List<VoltipMenu> FindOpenMenus() {
    var found = new List<VoltipMenu>();
    EnumWindows((hwnd, _) => {
      var cls = new StringBuilder(64);
      GetClassNameW(hwnd, cls, cls.Capacity);
      if (cls.ToString() != "#32768" || !IsWindowVisible(hwnd)) return true;
      IntPtr menu = SendMessageW(hwnd, MN_GETHMENU, IntPtr.Zero, IntPtr.Zero);
      if (menu == IntPtr.Zero) return true;
      RECT frame;
      GetWindowRect(hwnd, out frame);
      var open = new VoltipMenu { Hwnd = hwnd, Left = frame.Left, Top = frame.Top, Right = frame.Right, Bottom = frame.Bottom };
      int count = GetMenuItemCount(menu);
      for (uint i = 0; i < count; i++) {
        var text = new StringBuilder(256);
        if (GetMenuStringW(menu, i, text, text.Capacity, MF_BYPOSITION) <= 0) continue;
        RECT r;
        if (!GetMenuItemRect(IntPtr.Zero, menu, i, out r)) continue;
        bool on = (GetMenuState(menu, i, MF_BYPOSITION) & MF_CHECKED) != 0;
        open.Entries.Add(new VoltipMenuEntry { Name = text.ToString(), X = (r.Left + r.Right) / 2, Y = (r.Top + r.Bottom) / 2, Checked = on });
      }
      if (open.Entries.Count > 0) found.Add(open);
      return true;
    }, IntPtr.Zero);
    return found;
  }
  // Esc twice: closes a submenu and the menu under it.
  public static void Escape() {
    for (int i = 0; i < 2; i++) {
      keybd_event(0x1B, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(40);
      keybd_event(0x1B, 0, KEYUP, UIntPtr.Zero);
      System.Threading.Thread.Sleep(120);
    }
  }
  delegate bool EnumProc(IntPtr hwnd, IntPtr lparam);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lparam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  public const uint WM_CLOSE = 0x0010;
  const uint MOVED = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;
  // The top-level window of `pid` titled exactly `title`, visible or not; IntPtr.Zero when none.
  public static IntPtr Find(uint pid, string title) {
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
  public static void Click(int x, int y, bool right) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(150);
    mouse_event(right ? RIGHTDOWN : LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    mouse_event(right ? RIGHTUP : LEFTUP, 0, 0, 0, UIntPtr.Zero);
  }
  // Press at one point, move to the other at a hand's pace, release.
  public static void Drag(int x, int y, int toX, int toY) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(300);
    mouse_event(LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(300);
    for (int step = 1; step <= 10; step++) {
      SetCursorPos(x + (toX - x) * step / 10, y + (toY - y) * step / 10);
      // The move the system's own drag loop follows.
      mouse_event(MOVED, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(40);
    }
    mouse_event(LEFTUP, 0, 0, 0, UIntPtr.Zero);
  }
  // Left, top, width, height.
  public static int[] Frame(IntPtr hwnd) {
    RECT r;
    GetWindowRect(hwnd, out r);
    return new[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
  }
  // Two left presses 100 ms apart, well inside the double-click time.
  public static void DoubleClick(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(150);
    for (int press = 0; press < 2; press++) {
      if (press > 0) System.Threading.Thread.Sleep(60);
      mouse_event(LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(40);
      mouse_event(LEFTUP, 0, 0, 0, UIntPtr.Zero);
    }
  }
}
'@
# Physical pixels everywhere: UI Automation rectangles, the cursor and the screen copy agree.
[void][VoltipTray]::SetProcessDPIAware()

$A = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]
function Cond($property, $value) { New-Object System.Windows.Automation.PropertyCondition($property, $value) }
function And-Cond($a, $b) { New-Object System.Windows.Automation.AndCondition($a, $b) }

function Wait-For([scriptblock] $probe, [int] $seconds, [string] $what) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $value = & $probe
    if ($value) { return $value }
    Start-Sleep -Milliseconds 250
  }
  throw "smoke-tray-windows: timed out after ${seconds}s waiting for $what"
}

# A string from code points: U 0x8BBE 0x7F6E.
function U { -join ($args | ForEach-Object { [char][int]$_ }) }

function Log-Text { if (Test-Path -LiteralPath $log) { (Get-Content -LiteralPath $log -Raw) -replace "$([char]27)\[[0-9;]*m", '' } else { '' } }

function Center($element) {
  $r = $element.Current.BoundingRectangle
  return @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
}

function Save-Rect([int] $x, [int] $y, [int] $w, [int] $h, [string] $name) {
  if ($w -le 0 -or $h -le 0) { throw "smoke-tray-windows: $name has an empty rectangle" }
  $bitmap = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  $g.CopyFromScreen($x, $y, 0, 0, $bitmap.Size)
  $g.Dispose()
  $bitmap.Save((Join-Path $OutDir $name), [System.Drawing.Imaging.ImageFormat]::Png)
  return $bitmap
}

function Save-Shot($element, [string] $name) {
  $r = $element.Current.BoundingRectangle
  return (Save-Rect ([int]$r.X) ([int]$r.Y) ([int][Math]::Ceiling($r.Width)) ([int][Math]::Ceiling($r.Height)) $name)
}

# The tray button: named after the tooltip ("Voltip" while idle), in the taskbar's notification
# area or, for an icon the shell has not promoted, in the overflow flyout behind "Show Hidden Icons".
# A closed flyout can still list its buttons (off screen): then the chevron opens it and the next
# call finds the button on screen.
function Find-TrayButton {
  $button = And-Cond (Cond $A::ControlTypeProperty $CT::Button) (Cond $A::NameProperty 'Voltip')
  $taskbar = $A::RootElement.FindFirst($TS::Children, (Cond $A::ClassNameProperty 'Shell_TrayWnd'))
  # UI Automation now and then misses the taskbar among the desktop's children: ask again.
  if ($null -eq $taskbar) { return $null }
  $found = $taskbar.FindFirst($TS::Descendants, $button)
  if ($null -ne $found -and -not $found.Current.IsOffscreen) { return @($found, 'notification area') }
  $overflow = $A::RootElement.FindFirst($TS::Children, (Cond $A::ClassNameProperty 'TopLevelWindowForOverflowXamlIsland'))
  if ($null -ne $overflow -and -not $overflow.Current.IsOffscreen) {
    $found = $overflow.FindFirst($TS::Descendants, $button)
    if ($null -ne $found -and -not $found.Current.IsOffscreen) { return @($found, 'overflow flyout') }
  }
  $chevron = $taskbar.FindFirst($TS::Descendants, (Cond $A::AutomationIdProperty 'SystemTrayIcon'))
  if ($null -eq $chevron) { $chevron = $taskbar.FindFirst($TS::Descendants, (Cond $A::NameProperty 'Show Hidden Icons')) }
  if ($null -ne $chevron) {
    $xy = Center $chevron
    [VoltipTray]::Click($xy[0], $xy[1], $false)
    Start-Sleep -Milliseconds 700
  }
  return $null
}

# Right-click the tray button and return the menu it opens (VoltipMenu: its frame and entries). A
# click that lands while the flyout closes opens nothing: the button is looked up and clicked again.
function Open-TrayMenu {
  for ($attempt = 1; $attempt -le 4; $attempt++) {
    $tray = Wait-For { Find-TrayButton } $StepTimeoutSec 'the tray button'
    $xy = Center $tray[0]
    [VoltipTray]::Click($xy[0], $xy[1], $true)
    $deadline = (Get-Date).AddSeconds(5)
    while ((Get-Date) -lt $deadline) {
      $menu = [VoltipTray]::FindOpenMenu()
      if ($null -ne $menu) { return $menu }
      Start-Sleep -Milliseconds 250
    }
    Note "right click $attempt on the tray button opened no menu; looking for the button again"
  }
  throw 'smoke-tray-windows: four right clicks on the tray button opened no menu'
}

function Click-MenuItem($menu, [string] $name) {
  foreach ($entry in $menu.Entries) {
    if ($entry.Name -eq $name) {
      [VoltipTray]::Click($entry.X, $entry.Y, $false)
      return
    }
  }
  throw "smoke-tray-windows: no menu entry '$name'"
}

# The AI Polish submenu: its entry clicked in the tray menu, then the popup that lists the switch.
function Open-PolishMenu {
  $opened = Open-TrayMenu
  Click-MenuItem $opened $polishLabel
  return Wait-For {
    foreach ($m in [VoltipTray]::FindOpenMenus()) {
      if (@($m.Entries | Where-Object { $_.Name -eq $toggleLabel }).Count -gt 0) { return $m }
    }
  } $StepTimeoutSec 'the AI Polish submenu'
}

# The checked entries of the submenu once the menu shows `$want` (rebuilt from the core's settings
# after a choice): the submenu is opened, read and closed until it does.
function Wait-PolishChecked([string[]] $want, [string] $what) {
  return Wait-For {
    $sub = Open-PolishMenu
    $checked = @($sub.Entries | Where-Object { $_.Checked } | ForEach-Object { $_.Name })
    [VoltipTray]::Escape()
    if (($checked -join "`n") -eq ($want -join "`n")) { return ,$checked }
  } $StepTimeoutSec $what
}

# Whether the settings have AI Polish switched on; a profile without the entry has the default, on.
function Polish-SwitchSaved {
  $file = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'voltip\Voltip\data\settings.json'
  if (-not (Test-Path -LiteralPath $file)) { return $true }
  $engines = (Get-Content -LiteralPath $file -Raw -Encoding utf8 | ConvertFrom-Json).PSObject.Properties['engines']
  if ($null -eq $engines) { return $true }
  $saved = $engines.Value.PSObject.Properties['refine_enabled']
  return ($null -eq $saved) -or [bool] $saved.Value
}

function Count-Near($bitmap, [int[]] $rgb, [int] $tolerance) {
  $n = 0
  for ($y = 0; $y -lt $bitmap.Height; $y++) {
    for ($x = 0; $x -lt $bitmap.Width; $x++) {
      $p = $bitmap.GetPixel($x, $y)
      $d = [Math]::Abs($p.R - $rgb[0]) + [Math]::Abs($p.G - $rgb[1]) + [Math]::Abs($p.B - $rgb[2])
      if ($d -le $tolerance) { $n++ }
    }
  }
  return $n
}

$env:RUST_LOG = 'voltip=info'
$env:NO_COLOR = '1'
$app = $null
$prompts = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'voltip\Voltip\data\prompts.json'
$promptsAside = $false
try {
  Get-Process -Name 'voltip-desktop' -ErrorAction SilentlyContinue | Stop-Process -Force
  $version = [regex]::Match([string](Get-Item -LiteralPath $Binary).VersionInfo.ProductVersion, '^\d+\.\d+\.\d+').Value
  if (-not $version) { throw "smoke-tray-windows: $Binary names no version" }
  if (Test-Path -LiteralPath $prompts) { Move-Item -LiteralPath $prompts -Destination "$prompts.smoke-backup" -Force; $promptsAside = $true }
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $prompts) | Out-Null
  [System.IO.File]::WriteAllText($prompts, "{`n  ""install"": ""upgrade"",`n  ""last_seen_version"": ""$version""`n}`n", (New-Object System.Text.UTF8Encoding $false))
  Note "prompts record: version $version seen$(if ($promptsAside) { ' (the profile''s own set aside)' })"
  Note "binary $Binary ($((Get-FileHash -LiteralPath $Binary -Algorithm SHA256).Hash.ToLowerInvariant()))"
  $app = Start-Process -FilePath $Binary -PassThru -RedirectStandardError $log -RedirectStandardOutput (Join-Path $OutDir 'app.out')
  $null = $app.Handle
  Note "started pid $($app.Id)"

  # 1. The main window, the tray, and the window hidden (so Open has something to show).
  $hwnd = Wait-For {
    $h = [VoltipTray]::Find([uint32]$app.Id, 'Voltip')
    if ($h -ne [IntPtr]::Zero -and [VoltipTray]::IsWindowVisible($h)) { $h }
  } $WindowTimeoutSec 'the main window'
  $installed = Wait-For { if ((Log-Text) -match 'tray icon (not )?installed[^\r\n]*') { $Matches[0] } } $StepTimeoutSec 'the tray install line'
  if ($installed -match 'not installed') { throw "smoke-tray-windows: $installed" }
  Note $installed
  $zh = $installed -match 'locale=ZhCn'
  $updater = $installed -match 'updater=true'
  if ($updater -eq [bool]$NoUpdater) { throw "smoke-tray-windows: updater=$updater, expected $(-not $NoUpdater)" }
  # Windows PowerShell 5.1 reads a BOM-less script as ANSI, so the labels' non-ASCII characters
  # are spelled as code points: the ellipsis U+2026 and the Chinese labels.
  $dots = [string][char]0x2026
  $settingsZh = U 0x8BBE 0x7F6E
  $feedbackZh = U 0x53CD 0x9988
  $labels = if ($zh) {
    @("$(U 0x6253 0x5F00) Voltip", "$(U 0x590D 0x5236 0x4E0A 0x4E00 0x6761 0x7ED3 0x679C)", "AI $(U 0x6DA6 0x8272)", "$settingsZh$dots", "$(U 0x68C0 0x67E5 0x66F4 0x65B0)$dots", "$(U 0x53D1 0x9001)$feedbackZh$dots", "$(U 0x9000 0x51FA) Voltip")
  } else {
    @('Open Voltip', 'Copy Last Result', 'AI Polish', "Settings$dots", "Check for Updates$dots", "Send Feedback$dots", 'Quit Voltip')
  }
  # Copy Last Result (docs/dictation.md section 28) is listed, greyed until there is a result.
  $openLabel, $copyLastLabel, $polishLabel, $settingsLabel, $updateLabel, $feedbackLabel, $quitLabel = $labels
  $expected = @($labels | Where-Object { $updater -or $_ -ne $updateLabel })
  # The AI Polish submenu: the switch, then the offered built-in presets (a fresh profile has no custom one).
  $toggleLabel = if ($zh) { "$(U 0x542F 0x7528) AI $(U 0x6DA6 0x8272)" } else { 'Enable AI Polish' }
  $presetLabels = if ($zh) {
    @("$(U 0x6821 0x5BF9)", "$(U 0x63D0 0x793A 0x8BCD 0x4F18 0x5316)", "$(U 0x8981 0x70B9 0x6574 0x7406)", "$(U 0x4E66 0x9762 0x8BED)")
  } else {
    @('Proofread', 'Prompt optimizer', 'Key points', 'Formal')
  }
  [void][VoltipTray]::PostMessageW($hwnd, [VoltipTray]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
  Wait-For { -not [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'the window to hide' | Out-Null
  Note 'main window hidden to the tray'

  # 2. The icon in the notification area is the app mark.
  $tray = Wait-For { Find-TrayButton } $StepTimeoutSec 'the tray button'
  $shot = Save-Shot $tray[0] 'tray-icon.png'
  # At 16 px the mark has 28 black pixels and 152 white ones. A dark taskbar is grey, not black, and
  # a light one has no black in it.
  $black = Count-Near $shot @(0, 0, 0) 60
  $white = Count-Near $shot @(0xFF, 0xFF, 0xFF) 15
  Note "tray button in the $($tray[1]) ($($shot.Width)x$($shot.Height) px): black $black, white $white pixels"
  if ($black -lt 15 -or $white -lt 80) { throw 'smoke-tray-windows: the tray icon is not the Voltip mark (see tray-icon.png)' }
  $shot.Dispose()

  # 3. The menu.
  $opened = Open-TrayMenu
  $names = @($opened.Entries | ForEach-Object { $_.Name })
  (Save-Rect $opened.Left $opened.Top ($opened.Right - $opened.Left) ($opened.Bottom - $opened.Top) 'tray-menu.png').Dispose()
  Note "menu: $($names -join ' | ')"
  if (($names -join "`n") -ne ($expected -join "`n")) { throw "smoke-tray-windows: menu is '$($names -join ' | ')', expected '$($expected -join ' | ')'" }

  # 4a. Open.
  Click-MenuItem $opened $openLabel
  Wait-For { (Log-Text) -match 'tray menu action=Open' } $StepTimeoutSec 'the Open entry in the log' | Out-Null
  Wait-For { [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'Open to show the window' | Out-Null
  Note 'Open: main window shown'
  [void][VoltipTray]::PostMessageW($hwnd, [VoltipTray]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
  Wait-For { -not [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'the window to hide' | Out-Null

  # 4b. Settings: the window with the Settings dialog (the webview's role=dialog, named by its title).
  $opened = Open-TrayMenu
  Click-MenuItem $opened $settingsLabel
  Wait-For { (Log-Text) -match 'tray menu action=Settings' } $StepTimeoutSec 'the Settings entry in the log' | Out-Null
  Wait-For { [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'Settings to show the window' | Out-Null
  $window = $A::FromHandle($hwnd)
  $title = if ($zh) { $settingsZh } else { 'Settings' }
  $dialog = Wait-For {
    $window.FindFirst($TS::Descendants, (And-Cond (Cond $A::NameProperty $title) (Cond $A::LocalizedControlTypeProperty 'dialog')))
  } $StepTimeoutSec "the '$title' dialog in the webview"
  (Save-Shot $window 'settings.png').Dispose()
  Note "Settings: window shown with the '$($dialog.Current.Name)' dialog"

  # The settings window opens again as the user left it (docs/frontend.md, section 4): made smaller
  # by its corner, moved by its title row, closed and opened. A release from before that says
  # nothing of the window's place in its log.
  if ($NoUpdater -or (Log-Text) -match 'settings window place') {
    $settingsTitle = "$title - Voltip"
    $settings = Wait-For {
      $h = [VoltipTray]::Find([uint32]$app.Id, $settingsTitle)
      if ($h -ne [IntPtr]::Zero -and [VoltipTray]::IsWindowVisible($h)) { $h }
    } $StepTimeoutSec 'the settings window'
    $opened = [VoltipTray]::Frame($settings)
    # The corner answers within a few pixels of the frame.
    foreach ($inset in 3, 6, 9) {
      $x, $y = ($opened[0] + $opened[2] - $inset), ($opened[1] + $opened[3] - $inset)
      [VoltipTray]::Drag($x, $y, $x - 120, $y - 90)
      Start-Sleep -Milliseconds 500
      $sized = [VoltipTray]::Frame($settings)
      if ($sized[2] -lt $opened[2] - 60 -and $sized[3] -lt $opened[3] - 40) { break }
    }
    if ($sized[2] -ge $opened[2] - 60 -or $sized[3] -ge $opened[3] - 40) { throw "smoke-tray-windows: dragging the settings window's corner left it at $($sized -join ','); it was at $($opened -join ',')" }
    # On the title, 23 to 66 px below the frame's top; above it is the panel's own edge.
    [VoltipTray]::Drag($sized[0] + 60, $sized[1] + 44, $sized[0] + 130, $sized[1] + 99)
    Start-Sleep -Milliseconds 500
    $left = [VoltipTray]::Frame($settings)
    if ($left[0] -lt $sized[0] + 40 -or $left[1] -lt $sized[1] + 30) { throw "smoke-tray-windows: dragging the settings window's title row left it at $($left -join ','); it was at $($sized -join ',')" }
    [void][VoltipTray]::PostMessageW($settings, [VoltipTray]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
    Wait-For { [VoltipTray]::Find([uint32]$app.Id, $settingsTitle) -eq [IntPtr]::Zero } $StepTimeoutSec 'the settings window to close' | Out-Null
    $menu = Open-TrayMenu
    Click-MenuItem $menu $settingsLabel
    $again = Wait-For {
      $h = [VoltipTray]::Find([uint32]$app.Id, $settingsTitle)
      if ($h -ne [IntPtr]::Zero -and [VoltipTray]::IsWindowVisible($h)) { $h }
    } $StepTimeoutSec 'the settings window again'
    $back = [VoltipTray]::Frame($again)
    if (($back -join ',') -ne ($left -join ',')) { throw "smoke-tray-windows: the settings window opened again at $($back -join ','); the user had left it at $($left -join ',')" }
    Note "Settings: opened at $($opened -join ','), left at $($left -join ',') by the user, and opened there again"
    [void][VoltipTray]::PostMessageW($again, [VoltipTray]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
    Wait-For { [VoltipTray]::Find([uint32]$app.Id, $settingsTitle) -eq [IntPtr]::Zero } $StepTimeoutSec 'the settings window to close' | Out-Null
  }
  [void][VoltipTray]::PostMessageW($hwnd, [VoltipTray]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
  Wait-For { -not [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'the window to hide' | Out-Null

  # 4c. Check for Updates: the webview asks the update source and gets an answer.
  if ($updater) {
    $opened = Open-TrayMenu
    Click-MenuItem $opened $updateLabel
    Wait-For { (Log-Text) -match 'tray menu action=CheckUpdate' } $StepTimeoutSec 'the Check for Updates entry in the log' | Out-Null
    $answer = Wait-For { if ((Log-Text) -match '(no update available|update available)[^\r\n]*') { $Matches[0] } } 60 'the update check to answer'
    Wait-For { [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'Check for Updates to show the window' | Out-Null
    (Save-Shot $A::FromHandle($hwnd) 'update.png').Dispose()
    Note "Check for Updates: $answer"
  }

  # Send Feedback: the window with the Feedback dialog.
  $opened = Open-TrayMenu
  Click-MenuItem $opened $feedbackLabel
  Wait-For { (Log-Text) -match 'tray menu action=Feedback' } $StepTimeoutSec 'the Send Feedback entry in the log' | Out-Null
  Wait-For { [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'Send Feedback to show the window' | Out-Null
  $window = $A::FromHandle($hwnd)
  $title = if ($zh) { $feedbackZh } else { 'Feedback' }
  $dialog = Wait-For {
    $window.FindFirst($TS::Descendants, (And-Cond (Cond $A::NameProperty $title) (Cond $A::LocalizedControlTypeProperty 'dialog')))
  } $StepTimeoutSec "the '$title' dialog in the webview"
  (Save-Shot $window 'feedback.png').Dispose()
  Note "Send Feedback: window shown with the '$($dialog.Current.Name)' dialog"

  # 4d. AI Polish (docs/dictation.md section 21): the switch and every preset, the ones in use
  # checked; each choice goes through the core, and the menu is rebuilt from what it saved. The
  # switch starts as the settings have it: a new install of a build without a built-in polish
  # service (CI's) starts with it off (docs/dictation.md section 3.19), others with it on.
  $sub = Open-PolishMenu
  (Save-Rect $sub.Left $sub.Top ($sub.Right - $sub.Left) ($sub.Bottom - $sub.Top) 'tray-polish.png').Dispose()
  $names = @($sub.Entries | ForEach-Object { $_.Name })
  $want = @($toggleLabel) + $presetLabels
  Note "AI Polish: $($names -join ' | ')"
  if (($names -join "`n") -ne ($want -join "`n")) { throw "smoke-tray-windows: the AI Polish submenu is '$($names -join ' | ')', expected '$($want -join ' | ')'" }
  $checked = @($sub.Entries | Where-Object { $_.Checked } | ForEach-Object { $_.Name })
  $start = Polish-SwitchSaved
  # The entries checked with the switch on or off and a preset in use.
  function Ticks([bool] $on, [string] $preset) { if ($on) { @($toggleLabel, $preset) } else { @($preset) } }
  $state = @{ $true = 'on'; $false = 'off' }
  if (($checked -join "`n") -ne ((Ticks $start $presetLabels[0]) -join "`n")) { throw "smoke-tray-windows: checked '$($checked -join ' | ')', expected the switch $($state[$start]) (as in the settings) and the first preset" }
  Note "AI Polish: the switch starts $($state[$start]), as in the settings"
  Click-MenuItem $sub $presetLabels[1]
  Wait-For { (Log-Text) -match 'tray menu polish action=Preset\("prompt"\)' } $StepTimeoutSec 'the preset entry in the log' | Out-Null
  Wait-PolishChecked (Ticks $start $presetLabels[1]) 'the second preset checked' | Out-Null
  Note "AI Polish: chose '$($presetLabels[1])'"
  # The preset in use again: the OS unchecks a clicked check item; the menu must show it checked.
  $sub = Open-PolishMenu
  Click-MenuItem $sub $presetLabels[1]
  Wait-PolishChecked (Ticks $start $presetLabels[1]) 'the preset in use still checked' | Out-Null
  $sub = Open-PolishMenu
  Click-MenuItem $sub $toggleLabel
  Wait-For { (Log-Text) -match 'tray menu polish action=Toggle' } $StepTimeoutSec 'the switch in the log' | Out-Null
  Wait-PolishChecked (Ticks (-not $start) $presetLabels[1]) 'the switch the other way' | Out-Null
  Note "AI Polish: switched $($state[-not $start])"
  # Leave the profile as it was found: the switch as it was, the first preset.
  $sub = Open-PolishMenu
  Click-MenuItem $sub $toggleLabel
  Wait-PolishChecked (Ticks $start $presetLabels[1]) 'the switch back' | Out-Null
  $sub = Open-PolishMenu
  Click-MenuItem $sub $presetLabels[0]
  Wait-PolishChecked (Ticks $start $presetLabels[0]) 'the first preset back' | Out-Null

  # 4e. A double click on the tray button (user request 2026-09-30) leaves the main window shown.
  # Its first click shows the window already, and where the button sits in the overflow flyout
  # the window coming up can close the flyout before the second click: whether the shell reported
  # a double click is noted, the window is what is checked. As with a right click, a double click
  # that lands while the flyout closes reaches nothing (CI 2026-10-01: no click in the app's log):
  # the button is looked up and double-clicked again.
  if ([VoltipTray]::IsWindowVisible($hwnd)) {
    [void][VoltipTray]::PostMessageW($hwnd, [VoltipTray]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
    Wait-For { -not [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'the window to hide' | Out-Null
  }
  $doubles = ([regex]::Matches((Log-Text), 'tray double click: main window')).Count
  $shown = $false
  for ($attempt = 1; $attempt -le 4 -and -not $shown; $attempt++) {
    $clicks = ([regex]::Matches((Log-Text), 'tray click: main window')).Count
    $tray = Wait-For { Find-TrayButton } $StepTimeoutSec 'the tray button'
    $xy = Center $tray[0]
    [VoltipTray]::DoubleClick($xy[0], $xy[1])
    $deadline = (Get-Date).AddSeconds(5)
    while (-not $shown -and (Get-Date) -lt $deadline) {
      $shown = [VoltipTray]::IsWindowVisible($hwnd)
      if (-not $shown) { Start-Sleep -Milliseconds 250 }
    }
    if (-not $shown) {
      $reached = ([regex]::Matches((Log-Text), 'tray click: main window')).Count - $clicks
      Note "double click $attempt on the tray button showed no window ($reached clicks reached the app); looking for the button again"
    }
  }
  if (-not $shown) { throw 'smoke-tray-windows: four double clicks on the tray button showed no window' }
  # The shell's report, when it makes one, follows the second press.
  $reported = $false
  $deadline = (Get-Date).AddSeconds(3)
  while (-not $reported -and (Get-Date) -lt $deadline) {
    $reported = ([regex]::Matches((Log-Text), 'tray double click: main window')).Count -gt $doubles
    if (-not $reported) { Start-Sleep -Milliseconds 250 }
  }
  Note "double click in the $($tray[1]): main window shown (reported as a double click: $reported)"
  [void][VoltipTray]::PostMessageW($hwnd, [VoltipTray]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
  Wait-For { -not [VoltipTray]::IsWindowVisible($hwnd) } $StepTimeoutSec 'the window to hide' | Out-Null

  # 4f. Quit.
  $opened = Open-TrayMenu
  Click-MenuItem $opened $quitLabel
  if (-not $app.WaitForExit($StepTimeoutSec * 1000)) { throw 'smoke-tray-windows: Quit did not end the process' }
  if (-not ((Log-Text) -match 'tray menu action=Quit')) { throw 'smoke-tray-windows: the process ended without the Quit entry in the log' }
  Note "Quit: process exited with $($app.ExitCode)"
  if ($app.ExitCode -ne 0) { throw "smoke-tray-windows: exit code $($app.ExitCode)" }
  $app = $null
  Note 'OK'
} catch {
  Note "FAIL: $($_.Exception.Message)"
  try { (Save-Shot $A::RootElement 'failure-screen.png').Dispose() } catch { Note "no failure screenshot: $($_.Exception.Message)" }
  throw
} finally {
  if ($null -ne $app -and -not $app.HasExited) {
    Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
    if (-not $app.WaitForExit($StepTimeoutSec * 1000)) { Note 'cleanup: the instance did not exit' }
  }
  try {
    if (Test-Path -LiteralPath $prompts) { Remove-Item -LiteralPath $prompts -Force }
    if ($promptsAside) { Move-Item -LiteralPath "$prompts.smoke-backup" -Destination $prompts -Force }
  } catch { Note "cleanup: $($_.Exception.Message)" }
  $summary | Set-Content -LiteralPath (Join-Path $OutDir 'summary.txt') -Encoding utf8
}
