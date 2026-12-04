param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('place-app', 'app-origin', 'window-origin', 'drag', 'compatibility-drag')]
  [string]$Action,
  [Parameter(Position = 1)]
  [int]$StartX,
  [Parameter(Position = 2)]
  [int]$StartY,
  [Parameter(Position = 3)]
  [int]$EndX,
  [Parameter(Position = 4)]
  [int]$EndY,
  [Parameter(Position = 5)]
  [string]$WindowName,
  [switch]$Cancel,
  [switch]$NoMovement,
  [switch]$NoAlt
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class SelfClipValidationInput {
  public static string AppTitle = "self-clip";
  [StructLayout(LayoutKind.Sequential)]
  public struct Point {
    public int X;
    public int Y;
  }

  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr parameter);

  [DllImport("user32.dll")]
  public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr FindWindow(string className, string windowName);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hwnd);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool ClientToScreen(IntPtr hwnd, ref Point point);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr parameter);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text, int maxCount);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetCursorPos(int x, int y);

  [DllImport("user32.dll")]
  public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);

  [DllImport("user32.dll")]
  public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extraInfo);

  public static void CompatibilityDrag(int startX, int startY, int endX, int endY, bool cancel, bool noMovement, bool noAlt) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    SetCursorPos(startX, startY);
    Thread.Sleep(200);
    if (!noAlt) keybd_event(0x12, 0, 0, UIntPtr.Zero);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    try {
      Thread.Sleep(350);
      if (!noMovement) {
        for (int i = 1; i <= 18; i++) {
          SetCursorPos(startX + (endX - startX) * i / 18, startY + (endY - startY) * i / 18);
          Thread.Sleep(35);
        }
      }
      if (cancel) {
        keybd_event(0x1B, 0, 0, UIntPtr.Zero);
        Thread.Sleep(100);
        keybd_event(0x1B, 0, 2, UIntPtr.Zero);
      }
      mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
      Thread.Sleep(150);
    } finally {
      mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
      if (!noAlt) keybd_event(0x12, 0, 2, UIntPtr.Zero);
    }
    Thread.Sleep(600);
  }

  public static void MoveApp() {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    IntPtr hwnd = FindWindow(null, AppTitle);
    if (hwnd == IntPtr.Zero) throw new InvalidOperationException("Could not find the self-clip window.");
    if (!SetWindowPos(hwnd, new IntPtr(-1), 20, 40, 0, 0, 0x0011)) {
      throw new InvalidOperationException("Could not move the validation window.");
    }
    SetForegroundWindow(hwnd);
  }

  public static Point GetAppClientOrigin() {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    IntPtr hwnd = FindWindow(null, AppTitle);
    if (hwnd == IntPtr.Zero) throw new InvalidOperationException("Could not find the self-clip window.");
    Point point = new Point();
    if (!ClientToScreen(hwnd, ref point)) throw new InvalidOperationException("Could not read the app client origin.");
    return point;
  }

  public static Point GetWindowClientOrigin(string titleFragment) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, parameter) => {
      var title = new System.Text.StringBuilder(512);
      GetWindowText(hwnd, title, title.Capacity);
      if (title.ToString().Contains(titleFragment)) {
        found = hwnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    if (found == IntPtr.Zero) throw new InvalidOperationException("Could not find the target browser window.");
    Point point = new Point();
    if (!ClientToScreen(found, ref point)) throw new InvalidOperationException("Could not read the target client origin.");
    return point;
  }

  public static void Drag(int startX, int startY, int endX, int endY) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    if (!SetCursorPos(startX, startY)) throw new InvalidOperationException("Could not set the drag start position.");
    Thread.Sleep(250);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(250);
    const int steps = 14;
    for (int i = 1; i <= steps; i++) {
      int x = startX + (endX - startX) * i / steps;
      int y = startY + (endY - startY) * i / steps;
      if (!SetCursorPos(x, y)) throw new InvalidOperationException("Could not move the pointer during drag.");
      Thread.Sleep(45);
    }
    Thread.Sleep(300);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    Thread.Sleep(700);
  }
}
'@

if ($WindowName -and ($Action -eq 'place-app' -or $Action -eq 'app-origin')) {
  [SelfClipValidationInput]::AppTitle = $WindowName
}

if ($Action -eq 'place-app') {
  [SelfClipValidationInput]::MoveApp()
} elseif ($Action -eq 'app-origin') {
  $point = [SelfClipValidationInput]::GetAppClientOrigin()
  Write-Output ($point.X.ToString() + ',' + $point.Y.ToString())
} elseif ($Action -eq 'window-origin') {
  $point = [SelfClipValidationInput]::GetWindowClientOrigin($WindowName)
  Write-Output ($point.X.ToString() + ',' + $point.Y.ToString())
} elseif ($Action -eq 'compatibility-drag') {
  [SelfClipValidationInput]::CompatibilityDrag($StartX, $StartY, $EndX, $EndY, $Cancel.IsPresent, $NoMovement.IsPresent, $NoAlt.IsPresent)
} else {
  [SelfClipValidationInput]::Drag($StartX, $StartY, $EndX, $EndY)
}
