use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub type RosRow = HashMap<String, String>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Neighbor {
    pub ip: String,
    pub mac: String,
    pub identity: String,
    pub version: String,
    pub board: String,
    pub interface: String,
    pub platform: String,
    pub software_id: String,
    pub uptime_secs: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRouter {
    pub id: String,
    pub host: String,
    pub user: String,
    pub port: u16,
    #[serde(default)]
    pub identity: String,
    #[serde(default)]
    pub board: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub keep_password: bool,
    #[serde(default)]
    pub pass: String,
    #[serde(default)]
    pub last_connected: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastConfig {
    pub host: String,
    pub user: String,
    #[serde(default)]
    pub pass: String,
    pub port: u16,
}

impl Default for LastConfig {
    fn default() -> Self {
        Self {
            host: String::new(),
            user: "admin".to_string(),
            pass: String::new(),
            port: 8728,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub pass: String,
    #[serde(default = "default_true")]
    pub keep_password: bool,
    #[serde(default = "default_true")]
    pub save: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub connected: bool,
    pub host: String,
    pub user: String,
    pub port: u16,
    pub identity: String,
    pub resource: RosRow,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSnapshot {
    pub session: SessionInfo,
    pub hotspot_servers: Vec<RosRow>,
    pub hotspot_profiles: Vec<RosRow>,
    pub user_profiles: Vec<RosRow>,
    pub vouchers: Vec<RosRow>,
    pub active_users: Vec<RosRow>,
    pub trial_config: TrialConfig,
    #[serde(default)]
    pub wireless_ssids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryUpdate {
    pub identity: String,
    pub resource: RosRow,
    pub active_users: Vec<RosRow>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProfileRequest {
    pub name: String,
    #[serde(default)]
    pub rate_limit: String,
    #[serde(default = "default_shared_users")]
    pub shared_users: String,
    #[serde(default)]
    pub session_timeout: String,
    #[serde(default = "default_autorefresh")]
    pub status_autorefresh: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProfileRequest {
    pub id: String,
    #[serde(default)]
    pub original_name: String,
    pub name: String,
    #[serde(default)]
    pub rate_limit: String,
    #[serde(default = "default_shared_users")]
    pub shared_users: String,
    #[serde(default)]
    pub session_timeout: String,
    #[serde(default = "default_autorefresh")]
    pub status_autorefresh: String,
}

fn default_shared_users() -> String {
    "1".to_string()
}

fn default_autorefresh() -> String {
    "1m".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateVouchersRequest {
    pub count: usize,
    #[serde(default)]
    pub server: String,
    #[serde(default = "default_profile")]
    pub profile: String,
    #[serde(default)]
    pub time_limit: String,
    #[serde(default)]
    pub data_limit: String,
    #[serde(default)]
    pub prefix: String,
    #[serde(default = "default_code_len")]
    pub code_length: usize,
    #[serde(default = "default_char_type")]
    pub char_type: String,
    #[serde(default = "default_true")]
    pub same_password: bool,
    #[serde(default)]
    pub comment: String,
}

fn default_profile() -> String {
    "default".to_string()
}

fn default_code_len() -> usize {
    6
}

fn default_char_type() -> String {
    "alphanumeric".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedVoucher {
    pub id: String,
    pub name: String,
    pub password: String,
    pub server: String,
    pub profile: String,
    pub limit_uptime: String,
    pub limit_bytes_total: String,
    pub comment: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateVouchersResponse {
    pub count: usize,
    pub vouchers: Vec<GeneratedVoucher>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialConfig {
    pub enabled: bool,
    pub uptime_limit: String,
    pub uptime_reset: String,
    pub rate_limit: String,
    pub trial_users_count: usize,
    pub profile_name: String,
    pub user_profile_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTrialConfigRequest {
    pub enabled: bool,
    pub uptime_limit: String,
    pub uptime_reset: String,
    pub rate_limit: String,
    #[serde(default)]
    pub profile_name: String,
    #[serde(default)]
    pub user_profile_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialQrRequest {
    pub mode: String, // "wifi" | "url"
    #[serde(default)]
    pub ssid: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub security: String, // "nopass" | "WPA"
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub portal_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialQrResponse {
    pub payload: String,
    pub svg: String,
}
