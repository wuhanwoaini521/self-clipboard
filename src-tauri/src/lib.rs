mod clipboard;
mod compatibility_drag;
mod edge_hide;
mod storage;

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    window::{Effect, EffectsBuilder},
    AppHandle, Emitter, Manager, WebviewWindow,
};
use tauri_plugin_clipboard_manager::ClipboardExt;

use clipboard::ClipboardState;
use storage::{ClipItem, WindowGeometry};

#[tauri::command]
fn load_pinned_items(app: AppHandle) -> Result<Vec<ClipItem>, String> {
    storage::load_pinned_items(&app)
}

#[tauri::command]
fn save_pinned_items(app: AppHandle, items: Vec<ClipItem>) -> Result<(), String> {
    storage::save_pinned_items(&app, items)
}

#[tauri::command]
fn load_history_items(app: AppHandle) -> Result<Vec<ClipItem>, String> {
    storage::load_history_items(&app)
}

#[tauri::command]
fn save_history_items(app: AppHandle, items: Vec<ClipItem>) -> Result<(), String> {
    storage::save_history_items(&app, items)
}

#[tauri::command]
fn load_app_settings(app: AppHandle) -> Result<storage::SettingsLoad, String> {
    storage::load_settings(&app)
}

#[tauri::command]
fn save_always_on_top(app: AppHandle, enabled: bool) -> Result<(), String> {
    storage::save_always_on_top(&app, enabled)
}

#[tauri::command]
fn save_theme(app: AppHandle, theme: storage::AppTheme) -> Result<(), String> {
    storage::save_theme(&app, theme)
}

#[tauri::command]
fn save_direct_drag_paste(app: AppHandle, enabled: bool) -> Result<(), String> {
    storage::save_direct_drag_paste(&app, enabled)
}

#[tauri::command]
fn save_window_geometry(app: AppHandle) -> Result<(), String> {
    persist_window_geometry(&app)
}

#[tauri::command]
fn take_pending_clipboard(state: tauri::State<'_, ClipboardState>) -> Result<Option<clipboard::CapturedClipboard>, String> {
    state.take_pending()
}

#[tauri::command]
fn copy_text(
    app: AppHandle,
    state: tauri::State<'_, ClipboardState>,
    value: String,
    html: Option<String>,
    sensitive: bool,
) -> Result<(), String> {
    if value.is_empty() || value.encode_utf16().count() > 100_000 {
        return Err("待复制内容不能为空且不能超过 100,000 个字符。".to_owned());
    }
    let html = (!sensitive).then_some(html).flatten().filter(|value| clipboard::usable_clipboard_html(value));
    state.expect_self_copy(value.clone())?;
    let result = if sensitive {
        app.clipboard().write_secret(value).map_err(|error| error.to_string())
    } else {
        #[cfg(windows)]
        {
            clipboard::write_unicode_with_html(&value, html.as_deref())
        }
        #[cfg(not(windows))]
        {
            let _ = html;
            app.clipboard().write_text(value).map_err(|error| error.to_string())
        }
    };
    if let Err(error) = result {
        state.clear_self_copy();
        return Err(format!("写入系统剪贴板失败：{error}"));
    }
    Ok(())
}

#[tauri::command]
fn exit_app(app: AppHandle) -> Result<(), String> {
    persist_window_geometry(&app)?;
    app.exit(0);
    Ok(())
}

pub(crate) fn apply_acrylic_glass(window: &WebviewWindow) {
    if let Err(error) = window.set_effects(EffectsBuilder::new().effect(Effect::Acrylic).build()) {
        eprintln!("self-clip could not enable acrylic glass: {error}");
    }
}

fn persist_window_geometry(app: &AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or_else(|| "面板窗口不存在。".to_owned())?;
    let position = edge_hide::visible_position(app, window.outer_position().map_err(|error| format!("无法读取窗口位置：{error}"))?);
    let size = window.inner_size().map_err(|error| format!("无法读取窗口大小：{error}"))?;
    storage::save_window_geometry(app, WindowGeometry {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示面板", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 self-clip", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let icon = app.default_window_icon().cloned().ok_or_else(|| tauri::Error::AssetNotFound("应用托盘图标缺失".to_owned()))?;
    TrayIconBuilder::new()
        .icon(icon)
        .menu(&menu)
        .tooltip("self-clip · 测试文本面板")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    apply_acrylic_glass(&window);
                    let result = edge_hide::reveal(app).and_then(|_| {
                        window.show().and_then(|_| window.set_focus()).map_err(|error| error.to_string())
                    });
                    if let Err(error) = result {
                        let _ = app.emit("runtime-error", format!("无法显示 self-clip 面板：{error}"));
                    }
                }
            }
            "quit" => {
                if let Err(error) = persist_window_geometry(app) {
                    let _ = app.emit("runtime-error", error);
                }
                let handle = app.clone();
                if handle.emit("request-exit", ()).is_err() {
                    handle.exit(0);
                    return;
                }
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2_000));
                    handle.exit(0);
                });
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        .manage(ClipboardState::default())
        .manage(edge_hide::State::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            load_pinned_items,
            save_pinned_items,
            load_history_items,
            save_history_items,
            load_app_settings,
            save_always_on_top,
            save_theme,
            save_direct_drag_paste,
            save_window_geometry,
            edge_hide::enable_edge_hide,
            edge_hide::set_edge_hide_blocked,
            take_pending_clipboard,
            copy_text,
            compatibility_drag::compatibility_drag,
            compatibility_drag::cancel_compatibility_drag,
            exit_app
        ])
        .setup(|app| {
            clipboard::start_listener(app.handle().clone()).map_err(std::io::Error::other)?;
            build_tray(app)?;
            if let Some(window) = app.get_webview_window("main") {
                apply_acrylic_glass(&window);
            }
            edge_hide::start(app.handle().clone())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Err(error) = window.emit("close-to-tray", ()) {
                    eprintln!("self-clip could not request tray confirmation: {error}");
                }
            }
        })
        .run(tauri::generate_context!());
    if let Err(error) = app {
        eprintln!("self-clip failed to start: {error}");
    }
}
