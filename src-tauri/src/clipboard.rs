use std::{
    ptr,
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

use tauri::{AppHandle, Emitter, Manager};

struct ClipboardBuffer {
    expected_self_copy: Option<(String, Instant)>,
    pending_text: Option<String>,
    frontend_ready: bool,
}

pub struct ClipboardState {
    buffer: Mutex<ClipboardBuffer>,
}

impl Default for ClipboardState {
    fn default() -> Self {
        Self { buffer: Mutex::new(ClipboardBuffer { expected_self_copy: None, pending_text: None, frontend_ready: false }) }
    }
}

impl ClipboardState {
    pub fn expect_self_copy(&self, value: String) -> Result<(), String> {
        self.buffer.lock().map_err(|_| "剪贴板状态不可用。".to_owned())?.expected_self_copy = Some((value, Instant::now()));
        Ok(())
    }

    pub fn clear_self_copy(&self) {
        if let Ok(mut buffer) = self.buffer.lock() {
            buffer.expected_self_copy = None;
        }
    }

    fn record_external_text(&self, value: &str) -> Result<bool, String> {
        let mut buffer = self.buffer.lock().map_err(|_| "剪贴板状态不可用。".to_owned())?;
        let is_recent_self_copy = buffer.expected_self_copy.as_ref()
            .is_some_and(|(expected, at)| expected == value && at.elapsed() <= Duration::from_secs(5));
        if is_recent_self_copy {
            buffer.expected_self_copy = None;
            return Ok(false);
        }
        buffer.expected_self_copy = None;
        if buffer.frontend_ready {
            Ok(true)
        } else {
            buffer.pending_text = Some(value.to_owned());
            Ok(false)
        }
    }

    pub fn take_pending_text(&self) -> Result<Option<String>, String> {
        let mut buffer = self.buffer.lock().map_err(|_| "剪贴板状态不可用。".to_owned())?;
        buffer.frontend_ready = true;
        Ok(buffer.pending_text.take())
    }

    fn queue_undelivered_text(&self, value: String) {
        if let Ok(mut buffer) = self.buffer.lock() {
            buffer.pending_text = Some(value);
        }
    }
}

#[cfg(windows)]
mod windows_listener {
    use super::*;
    use std::{ptr::null, slice};
    use tauri::Wry;
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_CLASS_ALREADY_EXISTS, HWND},
        System::{
            DataExchange::{AddClipboardFormatListener, CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard, RemoveClipboardFormatListener},
            LibraryLoader::GetModuleHandleW,
            Memory::{GlobalLock, GlobalSize, GlobalUnlock},
            Ole::CF_UNICODETEXT,
        },
        UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
            TranslateMessage, WNDCLASSW, MSG, WM_CLIPBOARDUPDATE, HWND_MESSAGE,
        },
    };

    const MAX_TEXT_CHARS: usize = 100_000;
    static APP_HANDLE: std::sync::OnceLock<AppHandle<Wry>> = std::sync::OnceLock::new();
    const CLASS_NAME: &[u16] = &[115, 101, 108, 102, 95, 99, 108, 105, 112, 95, 99, 108, 105, 112, 98, 111, 97, 114, 100, 0];

    pub fn start(app: AppHandle<Wry>) -> Result<(), String> {
        APP_HANDLE.set(app).map_err(|_| "剪贴板监听已启动。".to_owned())?;
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("self-clip-clipboard-listener".to_owned())
            .spawn(move || message_loop(ready_tx))
            .map_err(|error| format!("无法启动剪贴板监听：{error}"))?;
        ready_rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "Windows 剪贴板通知窗口启动超时。".to_owned())?
    }

    fn message_loop(ready: mpsc::SyncSender<Result<(), String>>) {
        let instance = unsafe { GetModuleHandleW(null()) };
        let mut class = unsafe { std::mem::zeroed::<WNDCLASSW>() };
        class.hInstance = instance;
        class.lpszClassName = CLASS_NAME.as_ptr();
        class.lpfnWndProc = Some(window_proc);
        let registered = unsafe { RegisterClassW(&class) };
        if registered == 0 {
            let code = unsafe { GetLastError() };
            if code != ERROR_CLASS_ALREADY_EXISTS {
                let _ = ready.send(Err(format!("无法注册 Windows 剪贴板通知窗口（错误码 {code}）。")));
                return;
            }
        }

        let hwnd = unsafe {
            CreateWindowExW(0, CLASS_NAME.as_ptr(), CLASS_NAME.as_ptr(), 0, 0, 0, 0, 0, HWND_MESSAGE, ptr::null_mut(), instance, ptr::null())
        };
        if hwnd.is_null() {
            let code = unsafe { GetLastError() };
            let _ = ready.send(Err(format!("无法创建 Windows 剪贴板通知窗口（错误码 {code}）。")));
            return;
        }
        if unsafe { AddClipboardFormatListener(hwnd) } == 0 {
            let code = unsafe { GetLastError() };
            unsafe { windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(hwnd) };
            let _ = ready.send(Err(format!("无法订阅系统剪贴板通知（错误码 {code}）。")));
            return;
        }
        let _ = ready.send(Ok(()));

        let mut message = unsafe { std::mem::zeroed::<MSG>() };
        loop {
            let result = unsafe { GetMessageW(&mut message, ptr::null_mut(), 0, 0) };
            if result <= 0 {
                if result == -1 {
                    emit_runtime_error("Windows 剪贴板监听已停止，请重新启动应用。".to_owned());
                }
                break;
            }
            unsafe {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        unsafe {
            RemoveClipboardFormatListener(hwnd);
            windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(hwnd);
        }
    }

    unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: usize, lparam: isize) -> isize {
        if message == WM_CLIPBOARDUPDATE {
            if let Some(app) = APP_HANDLE.get() {
                match read_unicode_text(hwnd) {
                    Ok(Some(value)) => {
                        let state = app.state::<ClipboardState>();
                        match state.record_external_text(&value) {
                            Ok(true) => {
                                if app.emit("clipboard-text", value.clone()).is_err() {
                                    state.queue_undelivered_text(value);
                                    emit_runtime_error("剪贴板内容未能发送到面板。".to_owned());
                                }
                            }
                            Ok(false) => {}
                            Err(error) => emit_runtime_error(error),
                        }
                    }
                    Ok(None) => {}
                    Err(error) => emit_clipboard_error(error),
                }
            }
            return 0;
        }
        DefWindowProcW(hwnd, message, wparam, lparam)
    }

    fn read_unicode_text(hwnd: HWND) -> Result<Option<String>, String> {
        if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT as u32) } == 0 {
            return Ok(None);
        }
        if unsafe { OpenClipboard(hwnd) } == 0 {
            // Another application may hold the clipboard briefly during a copy.
            return Ok(None);
        }
        let handle = unsafe { GetClipboardData(CF_UNICODETEXT as u32) };
        if handle.is_null() {
            unsafe { CloseClipboard() };
            return Err("无法读取系统剪贴板文字。".to_owned());
        }
        let byte_len = unsafe { GlobalSize(handle) };
        if byte_len == 0 || byte_len > MAX_TEXT_CHARS * 2 + 2 {
            unsafe { CloseClipboard() };
            return Err("剪贴板文字超过单条 10 万字符限制。".to_owned());
        }
        let locked = unsafe { GlobalLock(handle) } as *const u16;
        if locked.is_null() {
            unsafe { CloseClipboard() };
            return Err("无法读取系统剪贴板文字。".to_owned());
        }
        let units = unsafe { slice::from_raw_parts(locked, byte_len / 2) }
            .iter()
            .take_while(|unit| **unit != 0)
            .copied()
            .collect::<Vec<_>>();
        unsafe {
            GlobalUnlock(handle);
            CloseClipboard();
        }
        if units.len() > MAX_TEXT_CHARS {
            return Err("剪贴板文字超过单条 10 万字符限制。".to_owned());
        }
        Ok(Some(String::from_utf16_lossy(&units)))
    }

    fn emit_clipboard_error(message: String) {
        if let Some(app) = APP_HANDLE.get() {
            let _ = app.emit("clipboard-error", message);
        }
    }

    fn emit_runtime_error(message: String) {
        if let Some(app) = APP_HANDLE.get() {
            let _ = app.emit("runtime-error", message);
        }
    }
}

#[cfg(windows)]
pub fn start_listener(app: AppHandle) -> Result<(), String> {
    windows_listener::start(app)
}

#[cfg(not(windows))]
pub fn start_listener(_: AppHandle) -> Result<(), String> {
    Err("系统剪贴板事件监听目前仅支持 Windows。".to_owned())
}

#[cfg(test)]
mod tests {
    use super::ClipboardState;

    #[test]
    fn own_copy_is_suppressed_once_and_external_duplicates_are_available_for_frontend_deduplication() {
        let state = ClipboardState::default();
        assert!(state.expect_self_copy("fictional value".to_owned()).is_ok());
        assert_eq!(state.record_external_text("fictional value").expect("state lock"), false);
        assert_eq!(state.take_pending_text().expect("state lock"), None);
        assert_eq!(state.record_external_text("fictional value").expect("state lock"), true);
        assert_eq!(state.take_pending_text().expect("state lock"), None);
    }

    #[test]
    fn startup_text_waits_until_frontend_is_listening() {
        let state = ClipboardState::default();
        assert_eq!(state.record_external_text("early fake text").expect("state lock"), false);
        assert_eq!(state.take_pending_text().expect("state lock"), Some("early fake text".to_owned()));
        assert_eq!(state.record_external_text("later fake text").expect("state lock"), true);
        assert_eq!(state.take_pending_text().expect("state lock"), None);
    }
}
