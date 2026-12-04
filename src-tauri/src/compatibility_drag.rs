use tauri::AppHandle;

#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DragResult {
    Cancelled,
    Pasted,
    Inside { x: f64, y: f64 },
}

/// A pointer gesture chosen before dragging, never a retry of an OLE drop.
#[tauri::command]
pub async fn compatibility_drag(
    app: AppHandle,
    value: String,
    html: Option<String>,
    sensitive: bool,
    allow_internal: bool,
) -> Result<DragResult, String> {
    if value.is_empty() || value.encode_utf16().count() > 100_000 || value.contains('\0') {
        return Err("待粘贴内容不能为空、包含空字符或超过 100,000 个字符。".to_owned());
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            windows::run(app, value, html, sensitive, allow_internal)
        })
        .await
        .map_err(|error| format!("兼容拖动失败：{error}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, value, html, sensitive, allow_internal);
        Err("兼容拖动仅支持 Windows。".to_owned())
    }
}

#[tauri::command]
pub fn cancel_compatibility_drag() {
    #[cfg(windows)]
    windows::cancel();
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        mem::size_of,
        sync::atomic::{AtomicBool, Ordering},
        thread,
        time::{Duration, Instant},
    };
    use tauri::Manager;
    use windows_sys::Win32::{
        Foundation::{HWND, POINT},
        UI::{
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, IsWindowEnabled, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD,
                INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
                MOUSEINPUT, VK_CONTROL, VK_ESCAPE, VK_LBUTTON, VK_LWIN, VK_MENU, VK_RBUTTON,
                VK_RWIN, VK_SHIFT,
            },
            WindowsAndMessaging::{
                BringWindowToTop, GetAncestor, GetCursorPos, GetForegroundWindow,
                GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow, WindowFromPoint, GA_ROOT,
            },
        },
        System::Threading::{AttachThreadInput, GetCurrentThreadId},
    };

    static ACTIVE: AtomicBool = AtomicBool::new(false);
    static CANCELLED: AtomicBool = AtomicBool::new(false);
    pub fn cancel() {
        CANCELLED.store(true, Ordering::Release);
    }
    struct Gesture;
    impl Drop for Gesture {
        fn drop(&mut self) {
            ACTIVE.store(false, Ordering::Release);
        }
    }

    fn pressed(key: u16) -> bool {
        unsafe { GetAsyncKeyState(key as i32) < 0 }
    }
    fn cancelled() -> bool {
        CANCELLED.load(Ordering::Acquire) || pressed(VK_ESCAPE) || pressed(VK_RBUTTON)
    }
    fn modifiers_pressed() -> bool {
        [VK_MENU, VK_CONTROL, VK_SHIFT, VK_LWIN, VK_RWIN]
            .into_iter()
            .any(pressed)
    }
    fn cursor() -> Result<POINT, String> {
        let mut point = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut point) } == 0 {
            return Err("无法读取鼠标位置，已取消。".to_owned());
        }
        Ok(point)
    }
    fn moved(a: POINT, b: POINT, threshold: i64) -> bool {
        (i64::from(a.x) - i64::from(b.x)).abs() >= threshold
            || (i64::from(a.y) - i64::from(b.y)).abs() >= threshold
    }
    fn target_at(point: POINT) -> HWND {
        unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) }
    }
    fn root_window(hwnd: HWND) -> HWND {
        if hwnd.is_null() {
            return hwnd;
        }
        let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        if root.is_null() { hwnd } else { root }
    }
    fn same_target(candidate: HWND, target: HWND) -> bool {
        !target.is_null() && root_window(candidate) == root_window(target)
    }
    /// Teams and other large apps often become foreground after the 60ms check used to fail.
    /// A later drop then succeeds because that first request has already completed.
    fn activate_target(target: HWND) -> Result<(), String> {
        unsafe {
            let foreground = GetForegroundWindow();
            let foreground_thread = GetWindowThreadProcessId(foreground, std::ptr::null_mut());
            let current_thread = GetCurrentThreadId();
            let attached = foreground_thread != 0
                && foreground_thread != current_thread
                && AttachThreadInput(current_thread, foreground_thread, 1) != 0;
            SetForegroundWindow(target);
            BringWindowToTop(target);
            if attached {
                AttachThreadInput(current_thread, foreground_thread, 0);
            }
        }
        let deadline = Instant::now() + Duration::from_millis(500);
        loop {
            if same_target(unsafe { GetForegroundWindow() }, target) {
                return Ok(());
            }
            if cancelled() || pressed(VK_LBUTTON) || modifiers_pressed() || !same_target(target_at(cursor()?), target) {
                break;
            }
            if Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        Err("目标窗口未获得焦点，已取消粘贴。".to_owned())
    }
    fn drop_still_valid(target: HWND) -> Result<bool, String> {
        Ok(same_target(unsafe { GetForegroundWindow() }, target)
            && same_target(target_at(cursor()?), target)
            && !cancelled()
            && !modifiers_pressed()
            && !pressed(VK_LBUTTON))
    }
    fn external_target(target: HWND) -> bool {
        let mut process = 0;
        unsafe {
            !target.is_null()
                && IsWindowVisible(target) != 0
                && IsWindowEnabled(target) != 0
                && GetWindowThreadProcessId(target, &mut process) != 0
                && process != std::process::id()
        }
    }
    fn mouse(flags: u32) -> INPUT {
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dwFlags: flags,
                    ..unsafe { std::mem::zeroed() }
                },
            },
        }
    }
    fn key(code: u16, flags: u32) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: code,
                    dwFlags: flags,
                    ..unsafe { std::mem::zeroed() }
                },
            },
        }
    }
    fn send(inputs: &[INPUT]) -> Result<(), String> {
        if unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                size_of::<INPUT>() as i32,
            )
        } != inputs.len() as u32
        {
            // A partial SendInput must not leave a synthetic mouse button or Ctrl held down.
            let release = [
                mouse(MOUSEEVENTF_LEFTUP),
                key(b'V' as u16, KEYEVENTF_KEYUP),
                key(VK_CONTROL, KEYEVENTF_KEYUP),
            ];
            unsafe {
                SendInput(
                    release.len() as u32,
                    release.as_ptr(),
                    size_of::<INPUT>() as i32,
                );
            }
            return Err("Windows 未能发送输入，请检查目标是否以更高权限运行。".to_owned());
        }
        Ok(())
    }

    pub fn run(
        app: AppHandle,
        value: String,
        html: Option<String>,
        sensitive: bool,
        allow_internal: bool,
    ) -> Result<DragResult, String> {
        if ACTIVE.swap(true, Ordering::AcqRel) {
            return Err("已有兼容拖动正在进行。".to_owned());
        }
        let _gesture = Gesture;
        CANCELLED.store(false, Ordering::Release);
        if !pressed(VK_LBUTTON) {
            return Ok(DragResult::Cancelled);
        }
        let start = cursor()?;
        let started = Instant::now();
        let mut dragged = false;
        while pressed(VK_LBUTTON) {
            if cancelled() || started.elapsed() > Duration::from_secs(60) {
                return Ok(DragResult::Cancelled);
            }
            dragged |= moved(start, cursor()?, 6);
            thread::sleep(Duration::from_millis(10));
        }
        let drop_point = cursor()?;
        dragged |= moved(start, drop_point, 6);
        if !dragged || cancelled() {
            return Ok(DragResult::Cancelled);
        }
        let target = target_at(drop_point);
        if !external_target(target) {
            if allow_internal {
                let window = app.get_webview_window("main").ok_or("面板窗口不存在。")?;
                let hwnd = window.hwnd().map_err(|error| error.to_string())?;
                if target == hwnd.0 {
                    let origin = window.inner_position().map_err(|error| error.to_string())?;
                    let scale = window.scale_factor().map_err(|error| error.to_string())?;
                    return Ok(DragResult::Inside {
                        x: (drop_point.x - origin.x) as f64 / scale,
                        y: (drop_point.y - origin.y) as f64 / scale,
                    });
                }
            }
            return Ok(DragResult::Cancelled);
        }
        let foreground_on_drop = unsafe { GetForegroundWindow() };

        // Alt+click and Alt+Ctrl+V have different meanings in many editors. Wait for
        // real key-up instead of synthesizing releases for keys the user still holds.
        let released = Instant::now();
        while modifiers_pressed() {
            if cancelled()
                || pressed(VK_LBUTTON)
                || moved(drop_point, cursor()?, 6)
                || unsafe { GetForegroundWindow() } != foreground_on_drop
            {
                return Ok(DragResult::Cancelled);
            }
            if released.elapsed() > Duration::from_secs(3) {
                return Err("请在松开鼠标后松开 Alt，再重试兼容拖动。".to_owned());
            }
            thread::sleep(Duration::from_millis(10));
        }
        if cancelled()
            || pressed(VK_LBUTTON)
            || unsafe { GetForegroundWindow() } != foreground_on_drop
            || target_at(cursor()?) != target
            || moved(drop_point, cursor()?, 6)
        {
            return Ok(DragResult::Cancelled);
        }
        activate_target(target)?;
        if !drop_still_valid(target)? {
            return Err("目标窗口未获得焦点，已取消粘贴。".to_owned());
        }
        send(&[mouse(MOUSEEVENTF_LEFTDOWN), mouse(MOUSEEVENTF_LEFTUP)])?;
        thread::sleep(Duration::from_millis(80));
        if !drop_still_valid(target)? {
            return Err("目标窗口或输入状态已改变，已取消粘贴。".to_owned());
        }
        crate::copy_text(
            app.clone(),
            app.state::<crate::clipboard::ClipboardState>(),
            value,
            html,
            sensitive,
        )?;
        if !drop_still_valid(target)? {
            return Err("目标焦点已改变；内容已复制，请手动粘贴。".to_owned());
        }
        send(&[
            key(VK_CONTROL, 0),
            key(b'V' as u16, 0),
            key(b'V' as u16, KEYEVENTF_KEYUP),
            key(VK_CONTROL, KEYEVENTF_KEYUP),
        ])?;
        Ok(DragResult::Pasted)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn threshold_handles_small_motion_and_negative_monitor_coordinates() {
            let start = POINT { x: -1920, y: 100 };
            assert!(!moved(start, POINT { x: -1915, y: 105 }, 6));
            assert!(moved(start, POINT { x: -1926, y: 100 }, 6));
            assert!(moved(start, POINT { x: -1920, y: 106 }, 6));
            assert!(moved(
                POINT { x: i32::MIN, y: 0 },
                POINT { x: i32::MAX, y: 0 },
                6
            ));
        }
    }
}
