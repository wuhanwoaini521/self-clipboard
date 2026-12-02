use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize};

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Rect {
    fn contains(self, x: f64, y: f64) -> bool {
        x >= self.x as f64
            && x < self.x as f64 + self.width as f64
            && y >= self.y as f64
            && y < self.y as f64 + self.height as f64
    }

    fn overlaps(self, other: Self) -> bool {
        (self.x as i64) < other.x as i64 + other.width as i64
            && (other.x as i64) < self.x as i64 + self.width as i64
            && (self.y as i64) < other.y as i64 + other.height as i64
            && (other.y as i64) < self.y as i64 + self.height as i64
    }
}

fn dock_positions(rect: Rect, work: Rect, scale: f64) -> Option<(Rect, Rect)> {
    let threshold = (12.0 * scale).round() as i32;
    let strip = (4.0 * scale).round().max(2.0) as i32;
    let right = work.x + work.width as i32;
    let bottom = work.y + work.height as i32;
    if rect.width >= work.width || rect.height > work.height {
        return None;
    }
    let mut shown = rect;
    shown.y = shown.y.clamp(work.y, bottom - rect.height as i32);
    shown.x = shown.x.clamp(work.x, right - rect.width as i32);
    let mut hidden = shown;
    if (rect.x - work.x).abs() <= threshold {
        shown.x = work.x;
        hidden.x = work.x - rect.width as i32 + strip;
    } else if (rect.x + rect.width as i32 - right).abs() <= threshold {
        shown.x = right - rect.width as i32;
        hidden.x = right - strip;
    } else if (rect.y - work.y).abs() <= threshold {
        shown.y = work.y;
        hidden.y = work.y - rect.height as i32 + strip;
    } else {
        return None;
    }
    Some((shown, hidden))
}

pub struct EdgeHide {
    hidden: Option<(Rect, Rect)>,
    last_rect: Option<Rect>,
    idle_since: Instant,
    blocked: bool,
    ready: bool,
}

impl Default for EdgeHide {
    fn default() -> Self {
        Self {
            hidden: None,
            last_rect: None,
            idle_since: Instant::now(),
            blocked: false,
            ready: false,
        }
    }
}

pub type State = Mutex<EdgeHide>;

pub fn visible_position(app: &AppHandle, actual: PhysicalPosition<i32>) -> PhysicalPosition<i32> {
    let state = app.state::<State>();
    let state = state.lock().unwrap_or_else(|error| error.into_inner());
    match state.hidden {
        Some((shown, _)) => PhysicalPosition::new(shown.x, shown.y),
        None => actual,
    }
}

fn restore_visible(window: &tauri::WebviewWindow, x: i32, y: i32) -> tauri::Result<()> {
    window.set_position(PhysicalPosition::new(x, y))?;
    crate::apply_acrylic_glass(window);
    Ok(())
}

pub fn reveal(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<State>();
    let mut state = state.lock().unwrap_or_else(|error| error.into_inner());
    if let Some((shown, _)) = state.hidden {
        let window = app.get_webview_window("main").ok_or("面板窗口不存在。")?;
        restore_visible(&window, shown.x, shown.y).map_err(|error| error.to_string())?;
        state.hidden = None;
    }
    state.idle_since = Instant::now();
    Ok(())
}

#[tauri::command]
pub fn set_edge_hide_blocked(app: AppHandle, blocked: bool) {
    let state = app.state::<State>();
    let mut state = state.lock().unwrap_or_else(|error| error.into_inner());
    state.blocked = blocked;
    state.idle_since = Instant::now();
}

#[tauri::command]
pub fn enable_edge_hide(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        crate::apply_acrylic_glass(&window);
    }
    app.state::<State>()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .ready = true;
}

#[cfg(windows)]
fn mouse_pressed() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    unsafe { GetAsyncKeyState(VK_LBUTTON as i32) < 0 || GetAsyncKeyState(VK_RBUTTON as i32) < 0 }
}

#[cfg(not(windows))]
fn mouse_pressed() -> bool {
    false
}

fn tick(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let state = app.state::<State>();
    let mut state = state.lock().unwrap_or_else(|error| error.into_inner());
    if !state.ready || !window.is_visible()? || window.is_minimized()? {
        return Ok(());
    }
    let position = window.outer_position()?;
    let PhysicalSize { width, height } = window.outer_size()?;
    let rect = Rect {
        x: position.x,
        y: position.y,
        width,
        height,
    };
    let cursor = window.cursor_position()?;
    let monitors = window.available_monitors()?;
    let work_rect = |monitor: &tauri::Monitor| {
        let work = monitor.work_area();
        Rect {
            x: work.position.x,
            y: work.position.y,
            width: work.size.width,
            height: work.size.height,
        }
    };
    if let Some((shown, hidden)) = state.hidden {
        let monitor_exists = monitors.iter().any(|monitor| {
            let work = work_rect(monitor);
            work.contains(shown.x as f64, shown.y as f64)
                && shown.x as i64 + shown.width as i64 <= work.x as i64 + work.width as i64
                && shown.y as i64 + shown.height as i64 <= work.y as i64 + work.height as i64
        });
        if !monitor_exists {
            if let Some(monitor) = window
                .primary_monitor()?
                .or_else(|| monitors.first().cloned())
            {
                let work = work_rect(&monitor);
                restore_visible(&window, work.x, work.y)?;
            } else {
                crate::apply_acrylic_glass(&window);
            }
            state.hidden = None;
        } else if rect != hidden {
            // Windows or the user moved/resized the window while it was tucked away.
            crate::apply_acrylic_glass(&window);
            state.hidden = None;
        } else if rect.contains(cursor.x, cursor.y) || state.blocked {
            restore_visible(&window, shown.x, shown.y)?;
            state.hidden = None;
        }
        state.idle_since = Instant::now();
        return Ok(());
    }
    if !monitors
        .iter()
        .any(|monitor| rect.overlaps(work_rect(monitor)))
    {
        if let Some(monitor) = window
            .primary_monitor()?
            .or_else(|| monitors.first().cloned())
        {
            let work = work_rect(&monitor);
            window.set_position(PhysicalPosition::new(work.x, work.y))?;
        }
        state.idle_since = Instant::now();
        return Ok(());
    }
    if state.last_rect != Some(rect)
        || rect.contains(cursor.x, cursor.y)
        || state.blocked
        || mouse_pressed()
    {
        state.last_rect = Some(rect);
        state.idle_since = Instant::now();
        return Ok(());
    }
    if state.idle_since.elapsed() < Duration::from_millis(600) {
        return Ok(());
    }
    let Some(monitor) = window.current_monitor()? else {
        return Ok(());
    };
    if let Some((shown, hidden)) = dock_positions(rect, work_rect(&monitor), monitor.scale_factor())
    {
        // Do not slide the panel onto a neighbouring display at an internal seam.
        let crosses_display = monitors.iter().any(|other| {
            other.position() != monitor.position()
                && hidden.overlaps(Rect {
                    x: other.position().x,
                    y: other.position().y,
                    width: other.size().width,
                    height: other.size().height,
                })
        });
        if !crosses_display {
            window.set_position(PhysicalPosition::new(hidden.x, hidden.y))?;
            state.hidden = Some((shown, hidden));
        }
    }
    Ok(())
}

pub fn start(app: AppHandle) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name("edge-hide".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_millis(150));
            let handle = app.clone();
            if app
                .run_on_main_thread(move || {
                    if let Err(error) = tick(&handle) {
                        eprintln!("self-clip edge hide: {error}");
                    }
                })
                .is_err()
            {
                break;
            }
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const WORK: Rect = Rect {
        x: -1920,
        y: 0,
        width: 1920,
        height: 1040,
    };
    fn panel(x: i32, y: i32) -> Rect {
        Rect {
            x,
            y,
            width: 380,
            height: 760,
        }
    }

    #[test]
    fn docks_left_right_and_top_with_visible_strip() {
        for (rect, shown, hidden) in [
            (panel(-1912, 50), panel(-1920, 50), panel(-2296, 50)),
            (panel(-385, 50), panel(-380, 50), panel(-4, 50)),
            (panel(-900, 9), panel(-900, 0), panel(-900, -756)),
        ] {
            assert_eq!(dock_positions(rect, WORK, 1.0), Some((shown, hidden)));
        }
    }

    #[test]
    fn leaves_free_windows_and_oversized_windows_alone() {
        assert_eq!(dock_positions(panel(-900, 100), WORK, 1.0), None);
        assert_eq!(
            dock_positions(
                Rect {
                    height: 1100,
                    ..panel(-1920, 0)
                },
                WORK,
                1.0
            ),
            None
        );
    }

    #[test]
    fn scales_threshold_and_strip_and_clamps_vertical_position() {
        let (shown, hidden) = dock_positions(panel(-1900, 700), WORK, 2.0).unwrap();
        assert_eq!(shown, panel(-1920, 280));
        assert_eq!(hidden, panel(-2292, 280));
        assert!(hidden.contains(-1915.0, 300.0));
        assert!(!hidden.contains(-1911.0, 300.0));
        assert!(!hidden.overlaps(Rect { x: 0, ..WORK }));
    }
}
