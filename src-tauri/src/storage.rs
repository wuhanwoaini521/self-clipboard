use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const CURRENT_STORE_VERSION: u32 = 1;
const MAX_PINNED_ITEMS: usize = 200;
const MAX_HISTORY_ITEMS: usize = 100;
const MAX_VALUE_CHARS: usize = 100_000;
const MAX_NOTE_CHARS: usize = 500;
const MAX_HTML_BYTES: usize = 500_000;
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());
static PINNED_LOCK: Mutex<()> = Mutex::new(());
static HISTORY_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipItem {
    pub id: String,
    pub value: String,
    pub note: String,
    pub sensitive: bool,
    #[serde(default)]
    pub pair_id: Option<String>,
    #[serde(default)]
    pub pair_side: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// Windows HTML Format payload. Keeps hyperlinks when the item is copied back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AppTheme {
    #[default]
    Dark,
    Light,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub always_on_top: bool,
    #[serde(default)]
    pub theme: AppTheme,
    #[serde(default = "default_direct_drag_paste")]
    pub direct_drag_paste: bool,
    pub geometry: Option<WindowGeometry>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self { always_on_top: true, theme: AppTheme::Dark, direct_drag_paste: true, geometry: None }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinnedStore {
    version: u32,
    items: Vec<ClipItem>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryStore {
    version: u32,
    items: Vec<ClipItem>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsStore {
    version: u32,
    always_on_top: bool,
    #[serde(default)]
    theme: AppTheme,
    #[serde(default = "default_direct_drag_paste")]
    direct_drag_paste: bool,
    geometry: Option<WindowGeometry>,
}

fn default_direct_drag_paste() -> bool { true }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsLoad {
    pub settings: AppSettings,
    pub warning: Option<String>,
}

fn data_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| format!("无法确定应用数据目录：{error}"))?;
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建应用数据目录：{error}"))?;
    Ok(directory.join(name))
}

fn atomic_write(path: &Path, contents: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| "应用数据路径无效。".to_owned())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建应用数据目录：{error}"))?;
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| format!("系统时间不可用：{error}"))?.as_nanos();
    let temp_path = path.with_extension(format!("tmp-{}-{nonce}", std::process::id()));
    let result = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temp_path)
            .map_err(|error| format!("无法创建临时数据文件：{error}"))?;
        file.write_all(contents).map_err(|error| format!("无法写入临时数据文件：{error}"))?;
        file.sync_all().map_err(|error| format!("无法刷新临时数据文件：{error}"))?;
        drop(file);
        fs::rename(&temp_path, path).map_err(|error| format!("无法替换应用数据文件：{error}"))
    })();
    if let Err(error) = result {
        if temp_path.exists() {
            if let Err(cleanup_error) = fs::remove_file(&temp_path) {
                return Err(format!("{error} 临时文件清理也失败：{cleanup_error}"));
            }
        }
        return Err(error);
    }
    Ok(())
}

fn read_settings(path: &Path) -> Result<AppSettings, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(AppSettings::default()),
        Err(error) => return Err(format!("无法读取应用设置：{error}")),
    };
    let store: SettingsStore = serde_json::from_slice(&bytes).map_err(|_| "应用设置文件已损坏，原文件已保留。".to_owned())?;
    if store.version != CURRENT_STORE_VERSION {
        return Err(format!("应用设置版本 {} 暂不受支持，原文件已保留。", store.version));
    }
    if store.geometry.as_ref().is_some_and(|geometry| !valid_geometry(geometry)) {
        return Err("应用设置中的窗口位置或大小无效；原文件已保留。".to_owned());
    }
    Ok(AppSettings { always_on_top: store.always_on_top, theme: store.theme, direct_drag_paste: store.direct_drag_paste, geometry: store.geometry })
}

fn valid_geometry(geometry: &WindowGeometry) -> bool {
    geometry.x.unsigned_abs() <= 1_000_000
        && geometry.y.unsigned_abs() <= 1_000_000
        && (340..=10_000).contains(&geometry.width)
        && (160..=10_000).contains(&geometry.height)
}

fn write_settings(path: &Path, settings: &AppSettings) -> Result<(), String> {
    let store = SettingsStore {
        version: CURRENT_STORE_VERSION,
        always_on_top: settings.always_on_top,
        theme: settings.theme,
        direct_drag_paste: settings.direct_drag_paste,
        geometry: settings.geometry.clone(),
    };
    let bytes = serde_json::to_vec(&store).map_err(|_| "无法编码应用设置。".to_owned())?;
    atomic_write(path, &bytes)
}

pub fn load_settings(app: &AppHandle) -> Result<SettingsLoad, String> {
    let _guard = SETTINGS_LOCK.lock().map_err(|_| "应用设置状态不可用。".to_owned())?;
    let path = data_file(app, "settings.json")?;
    match read_settings(&path) {
        Ok(settings) => Ok(SettingsLoad { settings, warning: None }),
        Err(error) => Ok(SettingsLoad { settings: AppSettings::default(), warning: Some(error) }),
    }
}

pub fn save_always_on_top(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let _guard = SETTINGS_LOCK.lock().map_err(|_| "应用设置状态不可用。".to_owned())?;
    let path = data_file(app, "settings.json")?;
    let mut settings = read_settings(&path)?;
    settings.always_on_top = enabled;
    write_settings(&path, &settings)
}

pub fn save_theme(app: &AppHandle, theme: AppTheme) -> Result<(), String> {
    let _guard = SETTINGS_LOCK.lock().map_err(|_| "应用设置状态不可用。".to_owned())?;
    let path = data_file(app, "settings.json")?;
    let mut settings = read_settings(&path)?;
    settings.theme = theme;
    write_settings(&path, &settings)
}

pub fn save_direct_drag_paste(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let _guard = SETTINGS_LOCK.lock().map_err(|_| "应用设置状态不可用。".to_owned())?;
    let path = data_file(app, "settings.json")?;
    let mut settings = read_settings(&path)?;
    settings.direct_drag_paste = enabled;
    write_settings(&path, &settings)
}

pub fn save_window_geometry(app: &AppHandle, geometry: WindowGeometry) -> Result<(), String> {
    if !valid_geometry(&geometry) {
        return Err("窗口位置或大小超出允许范围。".to_owned());
    }
    let _guard = SETTINGS_LOCK.lock().map_err(|_| "应用设置状态不可用。".to_owned())?;
    let path = data_file(app, "settings.json")?;
    let mut settings = read_settings(&path)?;
    settings.geometry = Some(geometry);
    write_settings(&path, &settings)
}

fn read_pinned_items(path: &Path) -> Result<Vec<ClipItem>, String> {
    let encrypted = match fs::read(path) {
        Ok(encrypted) => encrypted,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("无法读取固定条目：{error}")),
    };
    let plaintext = protect::unprotect(&encrypted)?;
    let store: PinnedStore = serde_json::from_slice(&plaintext).map_err(|_| "固定条目文件损坏；原文件已保留。".to_owned())?;
    if store.version != CURRENT_STORE_VERSION {
        return Err(format!("固定条目版本 {} 暂不受支持；原文件已保留。", store.version));
    }
    validate_items(&store.items)?;
    Ok(store.items)
}

pub fn load_pinned_items(app: &AppHandle) -> Result<Vec<ClipItem>, String> {
    let _guard = PINNED_LOCK.lock().map_err(|_| "固定条目存储状态不可用。".to_owned())?;
    read_pinned_items(&data_file(app, "pinned.dat")?)
}

pub fn save_pinned_items(app: &AppHandle, items: Vec<ClipItem>) -> Result<(), String> {
    validate_items(&items)?;
    let _guard = PINNED_LOCK.lock().map_err(|_| "固定条目存储状态不可用。".to_owned())?;
    let path = data_file(app, "pinned.dat")?;
    // Never replace a file that could not be decrypted or parsed during load.
    let _ = read_pinned_items(&path)?;
    let store = PinnedStore { version: CURRENT_STORE_VERSION, items };
    let plaintext = serde_json::to_vec(&store).map_err(|_| "无法编码固定条目。".to_owned())?;
    let encrypted = protect::protect(&plaintext)?;
    atomic_write(&path, &encrypted)
}

fn read_history_items(path: &Path) -> Result<Vec<ClipItem>, String> {
    let encrypted = match fs::read(path) {
        Ok(encrypted) => encrypted,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("无法读取剪贴板历史：{error}")),
    };
    let plaintext = protect::unprotect(&encrypted)
        .map_err(|_| "无法用当前 Windows 用户解密剪贴板历史；原文件已保留。".to_owned())?;
    let store: HistoryStore = serde_json::from_slice(&plaintext)
        .map_err(|_| "剪贴板历史文件损坏；原文件已保留。".to_owned())?;
    if store.version != CURRENT_STORE_VERSION {
        return Err(format!("剪贴板历史版本 {} 暂不受支持；原文件已保留。", store.version));
    }
    let mut items = store.items;
    items.truncate(MAX_HISTORY_ITEMS);
    normalize_history_pairs(&mut items);
    validate_history_items(&items)?;
    Ok(items)
}

fn normalize_history_pairs(items: &mut [ClipItem]) {
    let mut pairs: HashMap<String, (usize, bool, bool)> = HashMap::new();
    for item in items.iter() {
        let Some(pair_id) = &item.pair_id else { continue };
        let pair = pairs.entry(pair_id.clone()).or_default();
        pair.0 += 1;
        match item.pair_side.as_deref() {
            Some("left") => pair.1 = true,
            Some("right") => pair.2 = true,
            _ => {}
        }
    }

    for item in items.iter_mut() {
        let valid_pair = item.pair_id.as_ref()
            .and_then(|pair_id| pairs.get(pair_id))
            .is_some_and(|(count, left, right)| *count == 2 && *left && *right);
        if item.pair_id.is_some() && !valid_pair {
            item.pair_id = None;
            item.pair_side = None;
        }
    }
}

pub fn load_history_items(app: &AppHandle) -> Result<Vec<ClipItem>, String> {
    let _guard = HISTORY_LOCK.lock().map_err(|_| "剪贴板历史存储状态不可用。".to_owned())?;
    read_history_items(&data_file(app, "history.dat")?)
}

pub fn save_history_items(app: &AppHandle, items: Vec<ClipItem>) -> Result<(), String> {
    validate_history_items(&items)?;
    let _guard = HISTORY_LOCK.lock().map_err(|_| "剪贴板历史存储状态不可用。".to_owned())?;
    let path = data_file(app, "history.dat")?;
    // Keep the existing history intact if it cannot be decrypted or parsed.
    let _ = read_history_items(&path)?;
    let store = HistoryStore { version: CURRENT_STORE_VERSION, items };
    let plaintext = serde_json::to_vec(&store).map_err(|_| "无法编码剪贴板历史。".to_owned())?;
    let encrypted = protect::protect(&plaintext)?;
    atomic_write(&path, &encrypted)
}

fn validate_items(items: &[ClipItem]) -> Result<(), String> {
    validate_collection(items, MAX_PINNED_ITEMS, "固定条目")
}

fn validate_history_items(items: &[ClipItem]) -> Result<(), String> {
    validate_collection(items, MAX_HISTORY_ITEMS, "剪贴板历史")
}

fn validate_collection(items: &[ClipItem], limit: usize, label: &str) -> Result<(), String> {
    if items.len() > limit {
        return Err(format!("{label}最多保存 {limit} 条。"));
    }
    let mut ids = HashSet::with_capacity(items.len());
    let mut pair_sides: HashMap<&str, (usize, bool, bool)> = HashMap::new();
    for item in items {
        if item.id.is_empty() || item.id.len() > 64 || !ids.insert(&item.id) {
            return Err(format!("{label}标识无效或重复。"));
        }
        if item.value.encode_utf16().count() > MAX_VALUE_CHARS || item.value.is_empty() {
            return Err(format!("{label}内容不能为空且不能超过 100,000 个字符。"));
        }
        if item.note.encode_utf16().count() > MAX_NOTE_CHARS {
            return Err(format!("{label}备注不能超过 500 个字符。"));
        }
        if let Some(html) = &item.html {
            if html.is_empty() || html.len() > MAX_HTML_BYTES || html.contains('\0') || !html.contains("StartHTML:") {
                return Err(format!("{label}的超链接数据无效或过长。"));
            }
        }
        match (&item.pair_id, &item.pair_side) {
            (None, None) => {}
            (Some(pair_id), Some(side)) if !pair_id.is_empty() && pair_id.len() <= 64 => {
                if side != "left" && side != "right" {
                    return Err(format!("{label}的并排位置无效。"));
                }
                let pair = pair_sides.entry(pair_id).or_default();
                pair.0 += 1;
                if side == "left" {
                    pair.1 = true;
                } else {
                    pair.2 = true;
                }
            }
            _ => return Err(format!("{label}的并排关系不完整。")),
        }
        if item.created_at.len() > 64 || item.updated_at.len() > 64 {
            return Err(format!("{label}的时间字段无效。"));
        }
    }
    if pair_sides.values().any(|(count, left, right)| *count != 2 || !left || !right) {
        return Err(format!("{label}的并排关系必须恰好包含左、右两项。"));
    }
    Ok(())
}

#[cfg(windows)]
mod protect {
    use std::{ptr, slice};
    use windows_sys::Win32::{
        Foundation::{GetLastError, LocalFree},
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
        },
    };

    fn transform(input: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
        let input_length = u32::try_from(input.len()).map_err(|_| "固定条目数据过大。".to_owned())?;
        let input_blob = CRYPT_INTEGER_BLOB { cbData: input_length, pbData: input.as_ptr() as *mut u8 };
        let mut output_blob = CRYPT_INTEGER_BLOB { cbData: 0, pbData: ptr::null_mut() };
        let succeeded = unsafe {
            if encrypt {
                CryptProtectData(&input_blob, ptr::null(), ptr::null(), ptr::null(), ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output_blob)
            } else {
                CryptUnprotectData(&input_blob, ptr::null_mut(), ptr::null(), ptr::null(), ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output_blob)
            }
        };
        if succeeded == 0 {
            let code = unsafe { GetLastError() };
            return Err(if encrypt {
                format!("Windows 用户级加密失败（错误码 {code}）。")
            } else {
                "无法用当前 Windows 用户解密固定条目；原文件已保留。".to_owned()
            });
        }
        let bytes = unsafe { slice::from_raw_parts(output_blob.pbData, output_blob.cbData as usize).to_vec() };
        unsafe { LocalFree(output_blob.pbData.cast()) };
        Ok(bytes)
    }

    pub fn protect(input: &[u8]) -> Result<Vec<u8>, String> { transform(input, true) }
    pub fn unprotect(input: &[u8]) -> Result<Vec<u8>, String> { transform(input, false) }
}

#[cfg(not(windows))]
mod protect {
    pub fn protect(_: &[u8]) -> Result<Vec<u8>, String> {
        Err("固定条目加密目前仅支持 Windows 用户级 DPAPI。".to_owned())
    }
    pub fn unprotect(_: &[u8]) -> Result<Vec<u8>, String> {
        Err("固定条目加密目前仅支持 Windows 用户级 DPAPI。".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_item() -> ClipItem {
        ClipItem {
            id: "fake-id".to_owned(),
            value: "虚构测试文本\nwith spaces".to_owned(),
            note: "演示条目".to_owned(),
            sensitive: true,
            pair_id: None,
            pair_side: None,
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
            updated_at: "2026-01-01T00:00:00.000Z".to_owned(),
            html: None,
        }
    }

    #[test]
    fn pinned_items_reject_duplicate_ids_and_unbounded_values() {
        let valid = sample_item();
        assert!(validate_items(&[valid.clone()]).is_ok());
        assert!(validate_items(&[valid.clone(), valid]).is_err());
        let mut too_long = sample_item();
        too_long.value = "x".repeat(MAX_VALUE_CHARS + 1);
        assert!(validate_items(&[too_long]).is_err());
    }

    #[test]
    fn pinned_items_require_complete_left_right_pairs_and_read_older_items() {
        let left = ClipItem {
            pair_id: Some("pair-1".to_owned()),
            pair_side: Some("left".to_owned()),
            ..sample_item()
        };
        let right = ClipItem {
            id: "other-id".to_owned(),
            pair_id: Some("pair-1".to_owned()),
            pair_side: Some("right".to_owned()),
            ..sample_item()
        };
        assert!(validate_items(&[left.clone(), right]).is_ok());
        assert!(validate_items(&[left]).is_err());

        let old_item = serde_json::json!({
            "id": "old-id",
            "value": "fictional-old-value",
            "note": "",
            "sensitive": false,
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        });
        let decoded: ClipItem = serde_json::from_value(old_item).expect("older pinned item remains readable");
        assert_eq!(decoded.pair_id, None);
        assert_eq!(decoded.pair_side, None);
        assert_eq!(decoded.html, None);
    }

    #[test]
    fn settings_reject_unknown_versions_without_reinterpreting_them() {
        let encoded = serde_json::json!({ "version": 99, "alwaysOnTop": true, "geometry": null });
        let decoded: SettingsStore = serde_json::from_value(encoded).expect("known shape");
        assert_ne!(decoded.version, CURRENT_STORE_VERSION);
    }

    #[test]
    fn settings_read_legacy_files_without_theme() {
        let encoded = serde_json::json!({ "version": 1, "alwaysOnTop": false, "geometry": null });
        let decoded: SettingsStore = serde_json::from_value(encoded).expect("legacy settings");
        assert_eq!(decoded.theme, AppTheme::Dark);
        assert!(decoded.direct_drag_paste);
        assert!(!decoded.always_on_top);
    }

    #[test]
    fn geometry_matches_window_minimum_size() {
        assert!(valid_geometry(&WindowGeometry { x: 0, y: 0, width: 340, height: 160 }));
        assert!(!valid_geometry(&WindowGeometry { x: 0, y: 0, width: 339, height: 160 }));
        assert!(!valid_geometry(&WindowGeometry { x: 0, y: 0, width: 340, height: 159 }));
    }

    #[test]
    fn direct_drag_paste_defaults_on_for_old_settings_and_preserves_disabled_choice() {
        let old = serde_json::json!({ "version": 1, "alwaysOnTop": false, "geometry": null });
        let decoded: SettingsStore = serde_json::from_value(old.clone()).expect("old settings");
        assert!(decoded.direct_drag_paste);
        assert!(AppSettings::default().direct_drag_paste);
        let mut disabled = old;
        disabled["directDragPaste"] = serde_json::json!(false);
        let decoded: SettingsStore = serde_json::from_value(disabled).expect("disabled settings");
        let encoded = serde_json::to_value(decoded).expect("round trip");
        assert_eq!(encoded["directDragPaste"], false);
        assert_eq!(encoded["alwaysOnTop"], false);
    }

    #[test]
    fn atomic_write_replaces_the_previous_file_with_complete_contents() {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).expect("clock").as_nanos();
        let path = std::env::temp_dir().join(format!("self-clip-atomic-{}-{nonce}.dat", std::process::id()));
        atomic_write(&path, b"old fake settings").expect("first write");
        atomic_write(&path, b"new fake settings").expect("atomic replacement");
        let stored = fs::read(&path).expect("read replaced file");
        assert!(stored == b"new fake settings");
        fs::remove_file(path).expect("remove test fixture");
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_round_trip_keeps_fake_sensitive_text_encrypted_at_rest() {
        let fake_secret = b"fictional-password-123\n";
        let encrypted = protect::protect(fake_secret).expect("Windows DPAPI encrypt");
        assert!(!encrypted.windows(fake_secret.len()).any(|window| window == fake_secret));
        let decrypted = protect::unprotect(&encrypted).expect("Windows DPAPI decrypt");
        assert!(decrypted == fake_secret);
    }
}
