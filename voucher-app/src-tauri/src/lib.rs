mod mndp;
mod models;
mod ros_api;
mod storage;

use chrono::Utc;
use models::*;
use rand::Rng;
use ros_api::{ActiveSession, RouterCredentials};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;

pub struct AppState {
    pub session: Mutex<Option<ActiveSession>>,
    pub data_dir: PathBuf,
}

fn build_trial_config(
    hotspot_profiles: &[RosRow],
    user_profiles: &[RosRow],
    vouchers: &[RosRow],
) -> TrialConfig {
    let hp = hotspot_profiles
        .iter()
        .find(|p| p.get("name").map(|n| n != "default").unwrap_or(false))
        .or_else(|| hotspot_profiles.first());

    let trial_user_prof_name = hp
        .and_then(|p| p.get("trial-user-profile"))
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "trial-5min".to_string());

    let tup = user_profiles
        .iter()
        .find(|p| p.get("name").map(|n| n == &trial_user_prof_name).unwrap_or(false))
        .or_else(|| {
            user_profiles
                .iter()
                .find(|p| p.get("name").map(|n| n.to_lowercase().contains("trial")).unwrap_or(false))
        })
        .or_else(|| user_profiles.first());

    let trial_users_count = vouchers
        .iter()
        .filter(|u| u.get("name").map(|n| n.starts_with("T-")).unwrap_or(false))
        .count();

    let login_by = hp
        .and_then(|p| p.get("login-by"))
        .map(|s| s.as_str())
        .unwrap_or("");
    let enabled = login_by.split(',').any(|m| m.trim() == "trial");

    TrialConfig {
        enabled,
        uptime_limit: hp
            .and_then(|p| p.get("trial-uptime-limit"))
            .cloned()
            .unwrap_or_else(|| "5m".to_string()),
        uptime_reset: hp
            .and_then(|p| p.get("trial-uptime-reset"))
            .cloned()
            .unwrap_or_else(|| "1d".to_string()),
        rate_limit: tup
            .and_then(|p| p.get("rate-limit"))
            .cloned()
            .unwrap_or_default(),
        trial_users_count,
        profile_name: hp
            .and_then(|p| p.get("name"))
            .cloned()
            .unwrap_or_else(|| "default".to_string()),
        user_profile_name: tup
            .and_then(|p| p.get("name"))
            .cloned()
            .unwrap_or_else(|| "default".to_string()),
    }
}

async fn fetch_snapshot_from_session(session: &mut ActiveSession) -> Result<DashboardSnapshot, String> {
    let id_res = session.command("/system/identity/print", &[]).await?;
    let res_res = session.command("/system/resource/print", &[]).await?;
    let hs_servers = session
        .command("/ip/hotspot/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    let hs_profiles = session
        .command("/ip/hotspot/profile/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    let user_profiles = session
        .command("/ip/hotspot/user/profile/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    let vouchers = session
        .command("/ip/hotspot/user/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    let active_users = session
        .command("/ip/hotspot/active/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();

    // Auto-detect wireless SSIDs (gracefully skipped on wired-only routers like CHR / hEX)
    let mut wireless_ssids: Vec<String> = Vec::new();
    let legacy_wifi = session
        .command("/interface/wireless/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    for row in legacy_wifi {
        if row.get("disabled").map(|v| v == "true").unwrap_or(false) {
            continue;
        }
        if let Some(ssid) = row.get("ssid").map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if !wireless_ssids.iter().any(|existing| existing == ssid) {
                wireless_ssids.push(ssid.to_string());
            }
        }
    }
    if wireless_ssids.is_empty() {
        let wifi_v7 = session
            .command("/interface/wifi/print", &[])
            .await
            .map(|r| r.rows)
            .unwrap_or_default();
        for row in wifi_v7 {
            if row.get("disabled").map(|v| v == "true").unwrap_or(false) {
                continue;
            }
            if let Some(ssid) = row
                .get("configuration.ssid")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !wireless_ssids.iter().any(|existing| existing == ssid) {
                    wireless_ssids.push(ssid.to_string());
                }
            }
        }
    }

    let identity = id_res
        .rows
        .first()
        .and_then(|r| r.get("name"))
        .cloned()
        .unwrap_or_else(|| "MikroTik Router".to_string());
    let resource = res_res.rows.into_iter().next().unwrap_or_default();
    let trial_config = build_trial_config(&hs_profiles, &user_profiles, &vouchers);

    Ok(DashboardSnapshot {
        session: SessionInfo {
            connected: true,
            host: session.creds.host.clone(),
            user: session.creds.user.clone(),
            port: session.creds.port,
            identity,
            resource,
        },
        hotspot_servers: hs_servers,
        hotspot_profiles: hs_profiles,
        user_profiles,
        vouchers,
        active_users,
        trial_config,
        wireless_ssids,
    })
}

fn generate_random_code(len: usize, char_type: &str) -> String {
    let alphabet: &[u8] = match char_type {
        "numeric" => b"0123456789",
        "lowercase" => b"23456789abcdefghjkmnpqrstuvwxyz",
        _ => b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ",
    };
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| {
            let idx = rng.gen_range(0..alphabet.len());
            alphabet[idx] as char
        })
        .collect()
}

#[tauri::command]
async fn scan_neighbors(app: AppHandle, timeout_ms: Option<u64>) -> Result<Vec<Neighbor>, String> {
    mndp::discover_neighbors_with_callback(timeout_ms.unwrap_or(3500), |neighbor| {
        let _ = app.emit("mndp-neighbor", neighbor);
    })
    .await
}

#[tauri::command]
fn get_saved_routers(state: State<'_, AppState>) -> Vec<SavedRouter> {
    storage::load_saved_routers(&state.data_dir)
}

#[tauri::command]
fn delete_saved_router(id: String, host: Option<String>, state: State<'_, AppState>) -> Result<Vec<SavedRouter>, String> {
    let mut list = storage::load_saved_routers(&state.data_dir);
    list.retain(|r| r.id != id && host.as_deref().map(|h| r.host != h).unwrap_or(true));
    storage::save_saved_routers(&state.data_dir, &list)?;
    Ok(list)
}

#[tauri::command]
fn get_last_config(state: State<'_, AppState>) -> LastConfig {
    storage::load_last_config(&state.data_dir)
}

#[tauri::command]
async fn connect_router(
    req: ConnectRequest,
    state: State<'_, AppState>,
) -> Result<DashboardSnapshot, String> {
    let host = req.host.trim().to_string();
    let user = req.user.trim().to_string();
    let port = if req.port == 0 { 8728 } else { req.port };

    if host.is_empty() {
        return Err("Alamat IP / Host MikroTik harus diisi".to_string());
    }
    if user.is_empty() {
        return Err("Username login MikroTik harus diisi".to_string());
    }

    let creds = RouterCredentials {
        host: host.clone(),
        port,
        user: user.clone(),
        pass: req.pass.clone(),
    };

    let mut active = ActiveSession::connect(creds).await?;
    let snapshot = fetch_snapshot_from_session(&mut active).await?;

    // Save last config
    let _ = storage::save_last_config(
        &state.data_dir,
        &LastConfig {
            host: host.clone(),
            user: user.clone(),
            pass: if req.keep_password {
                req.pass.clone()
            } else {
                String::new()
            },
            port,
        },
    );

    // Save into saved_routers.json if requested
    if req.save {
        let mut saved = storage::load_saved_routers(&state.data_dir);
        let id = format!("{host}:{port}");
        let entry = SavedRouter {
            id: id.clone(),
            host: host.clone(),
            user: user.clone(),
            port,
            identity: snapshot.session.identity.clone(),
            board: snapshot
                .session
                .resource
                .get("board-name")
                .cloned()
                .unwrap_or_default(),
            version: snapshot
                .session
                .resource
                .get("version")
                .cloned()
                .unwrap_or_default(),
            keep_password: req.keep_password,
            pass: if req.keep_password {
                req.pass.clone()
            } else {
                String::new()
            },
            last_connected: Utc::now().to_rfc3339(),
        };

        if let Some(pos) = saved.iter().position(|r| r.id == id || (r.host == host && r.port == port)) {
            saved.remove(pos);
        }
        saved.insert(0, entry);
        let _ = storage::save_saved_routers(&state.data_dir, &saved);
    }

    let mut guard = state.session.lock().await;
    *guard = Some(active);

    Ok(snapshot)
}

#[tauri::command]
async fn disconnect_router(state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.session.lock().await;
    *guard = None;
    Ok(())
}

#[tauri::command]
async fn get_dashboard_snapshot(state: State<'_, AppState>) -> Result<DashboardSnapshot, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;
    fetch_snapshot_from_session(session).await
}

#[tauri::command]
async fn poll_telemetry(state: State<'_, AppState>) -> Result<TelemetryUpdate, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;

    let id_res = session.command("/system/identity/print", &[]).await?;
    let res_res = session.command("/system/resource/print", &[]).await?;
    let active_res = session.command("/ip/hotspot/active/print", &[]).await?;

    Ok(TelemetryUpdate {
        identity: id_res
            .rows
            .first()
            .and_then(|r| r.get("name"))
            .cloned()
            .unwrap_or_else(|| "MikroTik Router".to_string()),
        resource: res_res.rows.into_iter().next().unwrap_or_default(),
        active_users: active_res.rows,
    })
}

#[tauri::command]
async fn get_vouchers(state: State<'_, AppState>) -> Result<Vec<RosRow>, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;
    Ok(session.command("/ip/hotspot/user/print", &[]).await?.rows)
}

#[tauri::command]
async fn generate_vouchers(
    req: GenerateVouchersRequest,
    state: State<'_, AppState>,
) -> Result<GenerateVouchersResponse, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;

    let count = req.count.clamp(1, 100);
    let code_len = req.code_length.clamp(4, 12);
    let profile = if req.profile.trim().is_empty() {
        "default".to_string()
    } else {
        req.profile.trim().to_string()
    };
    let prefix = req.prefix.trim();
    let comment = if req.comment.trim().is_empty() {
        "Voucher Admin".to_string()
    } else {
        req.comment.trim().to_string()
    };

    let mut created = Vec::with_capacity(count);
    let mut errors = Vec::new();

    for _ in 0..count {
        let code = format!("{prefix}{}", generate_random_code(code_len, &req.char_type));
        let password = if req.same_password {
            code.clone()
        } else {
            generate_random_code(4, "numeric")
        };

        let mut params: Vec<(&str, &str)> = vec![
            ("name", &code),
            ("password", &password),
            ("profile", &profile),
            ("comment", &comment),
        ];

        let server_trimmed = req.server.trim();
        if !server_trimmed.is_empty() && server_trimmed != "all" {
            params.push(("server", server_trimmed));
        }

        let time_trimmed = req.time_limit.trim();
        if !time_trimmed.is_empty() {
            params.push(("limit-uptime", time_trimmed));
        }

        let data_trimmed = req.data_limit.trim();
        if !data_trimmed.is_empty() {
            params.push(("limit-bytes-total", data_trimmed));
        }

        match session.command("/ip/hotspot/user/add", &params).await {
            Ok(reply) => {
                created.push(GeneratedVoucher {
                    id: reply.ret.unwrap_or_default(),
                    name: code,
                    password,
                    server: if server_trimmed.is_empty() {
                        "all".to_string()
                    } else {
                        server_trimmed.to_string()
                    },
                    profile: profile.clone(),
                    limit_uptime: time_trimmed.to_string(),
                    limit_bytes_total: data_trimmed.to_string(),
                    comment: comment.clone(),
                });
            }
            Err(e) => {
                errors.push(format!("{code}: {e}"));
            }
        }
    }

    if created.is_empty() && !errors.is_empty() {
        return Err(errors[0].clone());
    }

    Ok(GenerateVouchersResponse {
        count: created.len(),
        vouchers: created,
        errors,
    })
}

#[tauri::command]
async fn delete_voucher(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;
    session
        .command("/ip/hotspot/user/remove", &[(".id", &id)])
        .await?;
    Ok(())
}

#[tauri::command]
async fn delete_vouchers_bulk(ids: Vec<String>, state: State<'_, AppState>) -> Result<usize, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;

    let mut deleted = 0usize;
    for id in ids {
        if session
            .command("/ip/hotspot/user/remove", &[(".id", &id)])
            .await
            .is_ok()
        {
            deleted += 1;
        }
    }
    Ok(deleted)
}

#[tauri::command]
async fn get_profiles(state: State<'_, AppState>) -> Result<Vec<RosRow>, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;
    Ok(session
        .command("/ip/hotspot/user/profile/print", &[])
        .await?
        .rows)
}

#[tauri::command]
async fn create_profile(
    req: CreateProfileRequest,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err("Nama profil paket harus diisi".to_string());
    }

    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;

    let shared = if req.shared_users.trim().is_empty() {
        "1"
    } else {
        req.shared_users.trim()
    };
    let autorefresh = if req.status_autorefresh.trim().is_empty() {
        "1m"
    } else {
        req.status_autorefresh.trim()
    };

    let mut params: Vec<(&str, &str)> = vec![
        ("name", name),
        ("shared-users", shared),
        ("status-autorefresh", autorefresh),
    ];

    let rate = req.rate_limit.trim();
    if !rate.is_empty() {
        params.push(("rate-limit", rate));
    }

    let timeout = req.session_timeout.trim();
    if !timeout.is_empty() {
        params.push(("session-timeout", timeout));
    }

    session
        .command("/ip/hotspot/user/profile/add", &params)
        .await?;
    Ok(())
}

#[tauri::command]
async fn update_profile(
    req: UpdateProfileRequest,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let id = req.id.trim();
    if id.is_empty() {
        return Err("ID profil tidak valid".to_string());
    }

    let name = req.name.trim();
    let is_default = req.original_name.trim() == "default";
    if !is_default && name.is_empty() {
        return Err("Nama profil paket harus diisi".to_string());
    }

    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;

    let shared = if req.shared_users.trim().is_empty() {
        "1"
    } else {
        req.shared_users.trim()
    };
    let autorefresh = if req.status_autorefresh.trim().is_empty() {
        "1m"
    } else {
        req.status_autorefresh.trim()
    };
    let rate = req.rate_limit.trim();
    let timeout = req.session_timeout.trim();

    let mut params: Vec<(&str, &str)> = vec![(".id", id)];
    if !is_default && !name.is_empty() {
        params.push(("name", name));
    }
    params.push(("shared-users", shared));
    params.push(("status-autorefresh", autorefresh));
    params.push(("rate-limit", rate));

    let clear_timeout = timeout.is_empty() || timeout == "none" || timeout == "0s";
    if !clear_timeout {
        params.push(("session-timeout", timeout));
    }

    session
        .command("/ip/hotspot/user/profile/set", &params)
        .await?;

    if clear_timeout
        && session
            .command(
                "/ip/hotspot/user/profile/unset",
                &[("numbers", id), ("value-name", "session-timeout")],
            )
            .await
            .is_err()
    {
        // Fallback for RouterOS variants that prefer explicit "none"
        let _ = session
            .command(
                "/ip/hotspot/user/profile/set",
                &[(".id", id), ("session-timeout", "none")],
            )
            .await;
    }

    Ok(())
}

#[tauri::command]
async fn delete_profile(
    id: String,
    name: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if name == "default" {
        return Err("Profil default bawaan RouterOS tidak boleh dihapus".to_string());
    }
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;
    session
        .command("/ip/hotspot/user/profile/remove", &[(".id", &id)])
        .await?;
    Ok(())
}

#[tauri::command]
async fn kick_active_user(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;
    session
        .command("/ip/hotspot/active/remove", &[(".id", &id)])
        .await?;
    Ok(())
}

#[tauri::command]
async fn reset_trial_users(state: State<'_, AppState>) -> Result<usize, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;

    let users = session.command("/ip/hotspot/user/print", &[]).await?.rows;
    let mut deleted = 0usize;
    for u in users {
        if u.get("name").map(|n| n.starts_with("T-")).unwrap_or(false) {
            if let Some(id) = u.get(".id") {
                if session
                    .command("/ip/hotspot/user/remove", &[(".id", id.as_str())])
                    .await
                    .is_ok()
                {
                    deleted += 1;
                }
            }
        }
    }
    Ok(deleted)
}

#[tauri::command]
async fn update_trial_config(
    req: UpdateTrialConfigRequest,
    state: State<'_, AppState>,
) -> Result<TrialConfig, String> {
    let mut guard = state.session.lock().await;
    let session = guard
        .as_mut()
        .ok_or_else(|| "Belum terhubung ke router MikroTik".to_string())?;

    let hs_profiles = session.command("/ip/hotspot/profile/print", &[]).await?.rows;
    let hp = hs_profiles
        .iter()
        .find(|p| {
            !req.profile_name.is_empty()
                && p.get("name").map(|n| n == &req.profile_name).unwrap_or(false)
        })
        .or_else(|| {
            hs_profiles
                .iter()
                .find(|p| p.get("name").map(|n| n != "default").unwrap_or(false))
        })
        .or_else(|| hs_profiles.first())
        .ok_or_else(|| "Hotspot server profile tidak ditemukan di router ini".to_string())?;

    let hp_id = hp
        .get(".id")
        .ok_or_else(|| "ID Hotspot server profile tidak valid".to_string())?;

    let current_login_by = hp
        .get("login-by")
        .map(|s| s.as_str())
        .unwrap_or("cookie,http-chap");
    let mut methods: Vec<&str> = current_login_by
        .split(',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();

    if req.enabled {
        if !methods.contains(&"trial") {
            methods.push("trial");
        }
    } else {
        methods.retain(|m| *m != "trial");
    }
    let new_login_by = methods.join(",");

    let mut params: Vec<(&str, &str)> = vec![(".id", hp_id.as_str()), ("login-by", &new_login_by)];
    let uptime_limit = req.uptime_limit.trim();
    if !uptime_limit.is_empty() {
        params.push(("trial-uptime-limit", uptime_limit));
    }
    let uptime_reset = req.uptime_reset.trim();
    if !uptime_reset.is_empty() {
        params.push(("trial-uptime-reset", uptime_reset));
    }
    let req_user_prof = req.user_profile_name.trim();
    if !req_user_prof.is_empty() {
        params.push(("trial-user-profile", req_user_prof));
    }

    session.command("/ip/hotspot/profile/set", &params).await?;

    let rate_limit = req.rate_limit.trim();
    let target_prof_name = if !req_user_prof.is_empty() {
        req_user_prof.to_string()
    } else {
        hp.get("trial-user-profile")
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or_else(|| "trial-5min".to_string())
    };

    let user_profiles = session
        .command("/ip/hotspot/user/profile/print", &[])
        .await?
        .rows;
    let tup = user_profiles
        .iter()
        .find(|p| p.get("name").map(|n| n == &target_prof_name).unwrap_or(false))
        .or_else(|| {
            user_profiles
                .iter()
                .find(|p| p.get("name").map(|n| n == "trial-5min").unwrap_or(false))
        })
        .or_else(|| {
            user_profiles
                .iter()
                .find(|p| p.get("name").map(|n| n.to_lowercase().contains("trial")).unwrap_or(false))
        });

    let tup_row = tup.ok_or_else(|| {
        format!("User profile trial '{target_prof_name}' tidak ditemukan di RouterOS")
    })?;
    let tup_id = tup_row
        .get(".id")
        .ok_or_else(|| "ID user profile trial tidak valid".to_string())?;
    session
        .command(
            "/ip/hotspot/user/profile/set",
            &[(".id", tup_id.as_str()), ("rate-limit", rate_limit)],
        )
        .await?;

    // Re-read fresh config
    let fresh_hp = session
        .command("/ip/hotspot/profile/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    let fresh_up = session
        .command("/ip/hotspot/user/profile/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();
    let fresh_users = session
        .command("/ip/hotspot/user/print", &[])
        .await
        .map(|r| r.rows)
        .unwrap_or_default();

    Ok(build_trial_config(&fresh_hp, &fresh_up, &fresh_users))
}

fn escape_wifi_qr_field(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' | ';' | ',' | '"' | ':' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn build_trial_qr_payload(req: &TrialQrRequest) -> Result<String, String> {
    if req.mode.trim() == "url" {
        let raw = req.portal_url.trim();
        if raw.is_empty() {
            return Err("Alamat portal login harus diisi".to_string());
        }
        let with_scheme = if raw.starts_with("http://") || raw.starts_with("https://") {
            raw.to_string()
        } else {
            format!("http://{raw}")
        };
        let trimmed = with_scheme.trim_end_matches('/');
        if trimmed.to_lowercase().ends_with(".html") {
            Ok(trimmed.to_string())
        } else {
            Ok(format!("{trimmed}/trial.html"))
        }
    } else {
        let ssid = req.ssid.trim();
        if ssid.is_empty() {
            return Err("Nama WiFi (SSID) harus diisi".to_string());
        }
        let s_esc = escape_wifi_qr_field(ssid);
        let hidden_part = if req.hidden { "H:true;" } else { "" };
        if req.security.trim().eq_ignore_ascii_case("WPA") && !req.password.is_empty() {
            let p_esc = escape_wifi_qr_field(&req.password);
            Ok(format!("WIFI:T:WPA;S:{s_esc};P:{p_esc};{hidden_part};"))
        } else {
            Ok(format!("WIFI:T:nopass;S:{s_esc};{hidden_part};"))
        }
    }
}

#[tauri::command]
fn generate_trial_qr(req: TrialQrRequest) -> Result<TrialQrResponse, String> {
    let payload = build_trial_qr_payload(&req)?;
    let code = qrcode::QrCode::with_error_correction_level(payload.as_bytes(), qrcode::EcLevel::M)
        .map_err(|e| format!("Gagal membuat QR Code: {e}"))?;
    let svg = code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .dark_color(qrcode::render::svg::Color("#0f172a"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .quiet_zone(true)
        .build();

    Ok(TrialQrResponse { payload, svg })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let fallback = app.path().app_config_dir().ok();
            let data_dir = storage::resolve_data_dir(fallback);
            app.manage(AppState {
                session: Mutex::new(None),
                data_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_neighbors,
            get_saved_routers,
            delete_saved_router,
            get_last_config,
            connect_router,
            disconnect_router,
            get_dashboard_snapshot,
            poll_telemetry,
            get_vouchers,
            generate_vouchers,
            delete_voucher,
            delete_vouchers_bulk,
            get_profiles,
            create_profile,
            update_profile,
            delete_profile,
            kick_active_user,
            reset_trial_users,
            update_trial_config,
            generate_trial_qr,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MikroTik WinBox Voucher application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn build_trial_config_handles_unlimited_and_high_speeds() {
        let mut hp = HashMap::new();
        hp.insert("name".to_string(), "hsprof1".to_string());
        hp.insert("login-by".to_string(), "cookie,http-chap,trial".to_string());
        hp.insert("trial-user-profile".to_string(), "trial-5min".to_string());
        hp.insert("trial-uptime-limit".to_string(), "5m".to_string());
        hp.insert("trial-uptime-reset".to_string(), "1d".to_string());

        let mut up_unlimited = HashMap::new();
        up_unlimited.insert("name".to_string(), "trial-5min".to_string());

        let cfg_unlimited = build_trial_config(
            std::slice::from_ref(&hp),
            &[up_unlimited],
            &[],
        );
        assert!(cfg_unlimited.enabled);
        assert_eq!(cfg_unlimited.rate_limit, "");
        assert_eq!(cfg_unlimited.user_profile_name, "trial-5min");

        let mut up_fast = HashMap::new();
        up_fast.insert("name".to_string(), "trial-5min".to_string());
        up_fast.insert("rate-limit".to_string(), "20M/20M".to_string());

        let cfg_fast = build_trial_config(&[hp], &[up_fast], &[]);
        assert_eq!(cfg_fast.rate_limit, "20M/20M");
    }

    #[test]
    fn formats_wifi_qr_payload_and_escapes_special_chars() {
        let open_req = TrialQrRequest {
            mode: "wifi".to_string(),
            ssid: "Kafe Free;WiFi".to_string(),
            password: String::new(),
            security: "nopass".to_string(),
            hidden: false,
            portal_url: String::new(),
        };
        assert_eq!(
            build_trial_qr_payload(&open_req).unwrap(),
            "WIFI:T:nopass;S:Kafe Free\\;WiFi;;"
        );

        let wpa_req = TrialQrRequest {
            mode: "wifi".to_string(),
            ssid: "My:WiFi".to_string(),
            password: "pass\\word;1".to_string(),
            security: "WPA".to_string(),
            hidden: true,
            portal_url: String::new(),
        };
        assert_eq!(
            build_trial_qr_payload(&wpa_req).unwrap(),
            "WIFI:T:WPA;S:My\\:WiFi;P:pass\\\\word\\;1;H:true;;"
        );

        let url_req = TrialQrRequest {
            mode: "url".to_string(),
            ssid: String::new(),
            password: String::new(),
            security: "nopass".to_string(),
            hidden: false,
            portal_url: "10.10.10.1/".to_string(),
        };
        assert_eq!(
            build_trial_qr_payload(&url_req).unwrap(),
            "http://10.10.10.1/trial.html"
        );
    }

    #[test]
    fn generates_valid_trial_qr_svg() {
        let res = generate_trial_qr(TrialQrRequest {
            mode: "wifi".to_string(),
            ssid: "Restubunda-Free".to_string(),
            password: String::new(),
            security: "nopass".to_string(),
            hidden: false,
            portal_url: String::new(),
        })
        .expect("QR generation should succeed");

        assert_eq!(res.payload, "WIFI:T:nopass;S:Restubunda-Free;;");
        assert!(res.svg.contains("<svg"));
        assert!(res.svg.contains("</svg>"));
    }
}
