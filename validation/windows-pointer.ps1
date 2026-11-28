param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('place-app', 'app-origin', 'window-origin', 'drag')]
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
  [string]$WindowName
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class SelfClipValidationInput {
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

  public static void MoveApp() {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    IntPtr hwnd = FindWindow(null, "self-clip");
    if (hwnd == IntPtr.Zero) throw new InvalidOperationException("Could not find the self-clip window.");
    if (!SetWindowPos(hwnd, IntPtr.Zero, 20, 40, 0, 0, 0x0015)) {
      throw new InvalidOperationException("Could not move the validation window.");
    }
  }

  public static Point GetAppClientOrigin() {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    IntPtr hwnd = FindWindow(null, "self-clip");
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

if ($Action -eq 'place-app') {
  [SelfClipValidationInput]::MoveApp()
} elseif ($Action -eq 'app-origin') {
  $point = [SelfClipValidationInput]::GetAppClientOrigin()
  Write-Output ($point.X.ToString() + ',' + $point.Y.ToString())
} elseif ($Action -eq 'window-origin') {
  $point = [SelfClipValidationInput]::GetWindowClientOrigin($WindowName)
  Write-Output ($point.X.ToString() + ',' + $point.Y.ToString())
} else {
  [SelfClipValidationInput]::Drag($StartX, $StartY, $EndX, $EndY)
}
