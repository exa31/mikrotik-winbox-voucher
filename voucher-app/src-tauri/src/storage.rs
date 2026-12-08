use crate::models::{LastConfig, SavedRouter};
use std::fs;
use std::path::{Path, PathBuf};

/// Resolves the directory where `saved_routers.json` and `config.json` are stored.
/// Prefers the workspace `voucher-app/` folder if running in dev/repo, otherwise uses OS app config dir.
pub fn resolve_data_dir(fallback_dir: Option<PathBuf>) -> PathBuf {
    // 1. Check current working directory or parent (when launched via `cargo run` inside src-tauri)
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join("saved_routers.json").exists() || cwd.join("src-tauri").exists() {
            return cwd;
        }
        if let Some(parent) = cwd.parent() {
            if parent.join("saved_routers.json").exists() || parent.join("src-tauri").exists() {
                return parent.to_path_buf();
            }
        }
    }

    // 2. Fallback to Tauri's app_config_dir
    if let Some(dir) = fallback_dir {
        let _ = fs::create_dir_all(&dir);
        return dir;
    }

    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

pub fn load_saved_routers(data_dir: &Path) -> Vec<SavedRouter> {
    let path = data_dir.join("saved_routers.json");
    match fs::read_to_string(path) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

pub fn save_saved_routers(data_dir: &Path, routers: &[SavedRouter]) -> Result<(), String> {
    let _ = fs::create_dir_all(data_dir);
    let path = data_dir.join("saved_routers.json");
    let json = serde_json::to_string_pretty(routers)
        .map_err(|e| format!("Gagal serialize saved_routers.json: {e}"))?;
    fs::write(path, json).map_err(|e| format!("Gagal menulis saved_routers.json: {e}"))
}

pub fn load_last_config(data_dir: &Path) -> LastConfig {
    let path = data_dir.join("config.json");
    match fs::read_to_string(path) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_default(),
        Err(_) => LastConfig::default(),
    }
}

pub fn save_last_config(data_dir: &Path, cfg: &LastConfig) -> Result<(), String> {
    let _ = fs::create_dir_all(data_dir);
    let path = data_dir.join("config.json");
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Gagal serialize config.json: {e}"))?;
    fs::write(path, json).map_err(|e| format!("Gagal menulis config.json: {e}"))
}
