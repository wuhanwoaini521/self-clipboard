use std::{
    ptr,
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

pub const MAX_HTML_BYTES: usize = 500_000;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedClipboard {
    pub text: String,
    pub html: Option<String>,
}

pub fn usable_clipboard_html(html: &str) -> bool {
    !html.is_empty() && html.len() <= MAX_HTML_BYTES && !html.contains('\0') && html.contains("StartHTML:")
}

struct ClipboardBuffer {
    expected_self_copy: Option<(String, Instant)>,
    pending: Option<CapturedClipboard>,
    frontend_ready: bool,
}

pub struct ClipboardState {
    buffer: Mutex<ClipboardBuffer>,
}

impl Default for ClipboardState {
    fn default() -> Self {
        Self { buffer: Mutex::new(ClipboardBuffer { expected_self_copy: None, pending: None, frontend_ready: false }) }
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

    fn record_external(&self, capture: &CapturedClipboard) -> Result<bool, String> {
        let mut buffer = self.buffer.lock().map_err(|_| "剪贴板状态不可用。".to_owned())?;
        let is_recent_self_copy = buffer.expected_self_copy.as_ref()
            .is_some_and(|(expected, at)| expected == &capture.text && at.elapsed() <= Duration::from_secs(5));
        if is_recent_self_copy {
            buffer.expected_self_copy = None;
            return Ok(false);
        }
        buffer.expected_self_copy = None;
        if buffer.frontend_ready {
            Ok(true)
        } else {
            buffer.pending = Some(capture.clone());
            Ok(false)
        }
    }

    pub fn take_pending(&self) -> Result<Option<CapturedClipboard>, String> {
        let mut buffer = self.buffer.lock().map_err(|_| "剪贴板状态不可用。".to_owned())?;
        buffer.frontend_ready = true;
        Ok(buffer.pending.take())
    }

    fn queue_undelivered(&self, capture: CapturedClipboard) {
        if let Ok(mut buffer) = self.buffer.lock() {
            buffer.pending = Some(capture);
        }
    }
}

#[cfg(windows)]
mod windows_listener {
    use super::*;
    use std::{ptr::null, slice};
    use tauri::Wry;
    use windows_sys::Win32::{
        Foundation::{GetLastError, GlobalFree, ERROR_CLASS_ALREADY_EXISTS, HWND},
        System::{
            DataExchange::{
                AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
                OpenClipboard, RegisterClipboardFormatW, RemoveClipboardFormatListener, SetClipboardData,
            },
            LibraryLoader::GetModuleHandleW,
            Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE},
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
                match read_capture(hwnd) {
                    Ok(Some(capture)) => {
                        let state = app.state::<ClipboardState>();
                        match state.record_external(&capture) {
                            Ok(true) => {
                                if app.emit("clipboard-text", &capture).is_err() {
                                    state.queue_undelivered(capture);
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

    fn read_capture(hwnd: HWND) -> Result<Option<CapturedClipboard>, String> {
        if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT as u32) } == 0 {
            return Ok(None);
        }
        if unsafe { OpenClipboard(hwnd) } == 0 {
            // Another application may hold the clipboard briefly during a copy.
            return Ok(None);
        }
        let text = match read_unicode_text_unlocked() {
            Ok(value) => value,
            Err(error) => {
                unsafe { CloseClipboard() };
                return Err(error);
            }
        };
        let Some(text) = text else {
            unsafe { CloseClipboard() };
            return Ok(None);
        };
        let html = read_html_unlocked();
        unsafe { CloseClipboard() };
        Ok(Some(CapturedClipboard { text, html }))
    }

    fn read_unicode_text_unlocked() -> Result<Option<String>, String> {
        let handle = unsafe { GetClipboardData(CF_UNICODETEXT as u32) };
        if handle.is_null() {
            return Err("无法读取系统剪贴板文字。".to_owned());
        }
        let byte_len = unsafe { GlobalSize(handle) };
        if byte_len == 0 || byte_len > MAX_TEXT_CHARS * 2 + 2 {
            return Err("剪贴板文字超过单条 10 万字符限制。".to_owned());
        }
        let locked = unsafe { GlobalLock(handle) } as *const u16;
        if locked.is_null() {
            return Err("无法读取系统剪贴板文字。".to_owned());
        }
        let units = unsafe { slice::from_raw_parts(locked, byte_len / 2) }
            .iter()
            .take_while(|unit| **unit != 0)
            .copied()
            .collect::<Vec<_>>();
        unsafe { GlobalUnlock(handle) };
        if units.len() > MAX_TEXT_CHARS {
            return Err("剪贴板文字超过单条 10 万字符限制。".to_owned());
        }
        Ok(Some(String::from_utf16_lossy(&units)))
    }

    fn read_html_unlocked() -> Option<String> {
        let format = html_format_id();
        if format == 0 || unsafe { IsClipboardFormatAvailable(format) } == 0 {
            return None;
        }
        let handle = unsafe { GetClipboardData(format) };
        if handle.is_null() {
            return None;
        }
        let byte_len = unsafe { GlobalSize(handle) };
        if byte_len == 0 || byte_len > MAX_HTML_BYTES + 1 {
            return None;
        }
        let locked = unsafe { GlobalLock(handle) } as *const u8;
        if locked.is_null() {
            return None;
        }
        let bytes = unsafe { slice::from_raw_parts(locked, byte_len) };
        let end = bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len());
        let html = String::from_utf8_lossy(&bytes[..end]).into_owned();
        unsafe { GlobalUnlock(handle) };
        usable_clipboard_html(&html).then_some(html)
    }

    fn html_format_id() -> u32 {
        const NAME: &[u16] = &[72, 84, 77, 76, 32, 70, 111, 114, 109, 97, 116, 0];
        unsafe { RegisterClipboardFormatW(NAME.as_ptr()) }
    }

    fn set_clipboard_bytes(format: u32, bytes: &[u8]) -> Result<(), String> {
        let handle = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) };
        if handle.is_null() {
            return Err("无法分配剪贴板内存。".to_owned());
        }
        let locked = unsafe { GlobalLock(handle) };
        if locked.is_null() {
            unsafe { GlobalFree(handle) };
            return Err("无法写入剪贴板内存。".to_owned());
        }
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), locked.cast(), bytes.len());
            GlobalUnlock(handle);
            if SetClipboardData(format, handle).is_null() {
                GlobalFree(handle);
                return Err("无法写入系统剪贴板。".to_owned());
            }
        }
        Ok(())
    }

    pub fn write_unicode_with_html(text: &str, html: Option<&str>) -> Result<(), String> {
        let mut units: Vec<u16> = text.encode_utf16().collect();
        units.push(0);
        let mut text_bytes = Vec::with_capacity(units.len() * 2);
        for unit in units {
            text_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let html_bytes = html.filter(|value| usable_clipboard_html(value)).map(|value| {
            let mut bytes = value.as_bytes().to_vec();
            bytes.push(0);
            bytes
        });
        for _ in 0..8 {
            if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                let result = (|| {
                    if unsafe { EmptyClipboard() } == 0 {
                        return Err("无法清空系统剪贴板。".to_owned());
                    }
                    set_clipboard_bytes(CF_UNICODETEXT as u32, &text_bytes)?;
                    if let Some(bytes) = html_bytes.as_deref() {
                        let format = html_format_id();
                        if format != 0 {
                            set_clipboard_bytes(format, bytes)?;
                        }
                    }
                    Ok(())
                })();
                unsafe { CloseClipboard() };
                return result;
            }
            thread::sleep(Duration::from_millis(15));
        }
        Err("无法打开系统剪贴板。".to_owned())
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

#[cfg(windows)]
pub fn write_unicode_with_html(text: &str, html: Option<&str>) -> Result<(), String> {
    windows_listener::write_unicode_with_html(text, html)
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
        assert_eq!(state.record_external(&capture("fictional value", None)).expect("state lock"), false);
        assert_eq!(state.take_pending().expect("state lock").map(|item| item.text), None);
        assert_eq!(state.record_external(&capture("fictional value", None)).expect("state lock"), true);
        assert_eq!(state.take_pending().expect("state lock").map(|item| item.text), None);
    }

    #[test]
    fn startup_text_waits_until_frontend_is_listening_and_keeps_html() {
        let state = ClipboardState::default();
        let html = "Version:0.9\r\nStartHTML:0000000105\r\n<a href=\"https://example.test\">link</a>";
        assert_eq!(state.record_external(&capture("early fake text", Some(html))).expect("state lock"), false);
        let pending = state.take_pending().expect("state lock").expect("pending capture");
        assert_eq!(pending.text, "early fake text");
        assert_eq!(pending.html.as_deref(), Some(html));
        assert_eq!(state.record_external(&capture("later fake text", None)).expect("state lock"), true);
        assert!(state.take_pending().expect("state lock").is_none());
    }

    #[test]
    fn clipboard_html_must_be_a_bounded_html_format_payload() {
        assert!(super::usable_clipboard_html("Version:0.9\r\nStartHTML:0000000105\r\n"));
        assert!(!super::usable_clipboard_html("https://example.test"));
        assert!(!super::usable_clipboard_html("StartHTML:\0"));
        assert!(!super::usable_clipboard_html(&format!("StartHTML:{}", "x".repeat(super::MAX_HTML_BYTES))));
    }

    fn capture(text: &str, html: Option<&str>) -> super::CapturedClipboard {
        super::CapturedClipboard { text: text.to_owned(), html: html.map(str::to_owned) }
    }
}
