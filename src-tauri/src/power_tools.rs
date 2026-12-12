//! 電源プラン切替・モニター表示プリセット (Hz + 明るさ)・電源タイマー・ゲームモード＆高温/高負荷アラート監視。

#[allow(unused_imports)]
use crate::ssort::SSort;
use crate::{diag, display, net_bt_tools, perf, ram, store};
use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::core::PCWSTR;
use windows::Win32::Graphics::Gdi::{
    ChangeDisplaySettingsExW, EnumDisplaySettingsW, CDS_UPDATEREGISTRY, DEVMODEW, DM_DISPLAYFREQUENCY,
    ENUM_CURRENT_SETTINGS,
};

const NO_WINDOW: u32 = 0x0800_0000;

// ---------- 電源プラン ----------
#[derive(Serialize, Clone, Debug)]
pub struct PowerPlan {
    pub guid: String,
    pub name: String,
    pub active: bool,
}

pub fn list_power_plans() -> Result<Vec<PowerPlan>, String> {
    let out = Command::new("powercfg.exe")
        .arg("/list")
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut plans = Vec::new();
    for line in text.lines() {
        let Some(colon) = line.find(':') else { continue };
        let rest = line[colon + 1..].trim();
        let Some(sp) = rest.find(' ') else { continue };
        let guid = rest[..sp].trim();
        if guid.len() != 36 || guid.matches('-').count() != 4 {
            continue;
        }
        let after = rest[sp..].trim();
        let active = after.ends_with('*');
        let name = after
            .trim_end_matches('*')
            .trim()
            .trim_start_matches('(')
            .trim_end_matches(')')
            .trim()
            .to_string();
        plans.push(PowerPlan { guid: guid.to_string(), name, active });
    }
    Ok(plans)
}

pub fn set_power_plan(guid: &str) -> Result<(), String> {
    let g = guid.trim();
    if g.len() != 36 || !g.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("電源プランの指定が正しくありません".into());
    }
    let out = Command::new("powercfg.exe")
        .args(["/setactive", g])
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err("電源プランを切り替えられませんでした".into())
    }
}

// ---------- モニター表示プリセット (リフレッシュレート + 明るさ) ----------
#[derive(Serialize, Clone, Debug)]
pub struct DisplayHzInfo {
    pub gdi_name: String,
    pub width: u32,
    pub height: u32,
    pub current_hz: u32,
    pub available_hz: Vec<u32>,
}

pub fn list_display_modes() -> Vec<DisplayHzInfo> {
    let mons = display::list();
    let mut out = Vec::new();
    for m in mons {
        let Some(gdi) = m.gdi_name else { continue };
        let wgdi: Vec<u16> = gdi.encode_utf16().chain([0]).collect();
        unsafe {
            let mut cur = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
            if !EnumDisplaySettingsW(PCWSTR(wgdi.as_ptr()), ENUM_CURRENT_SETTINGS, &mut cur).as_bool() {
                continue;
            }
            let (cw, ch, chz) = (cur.dmPelsWidth, cur.dmPelsHeight, cur.dmDisplayFrequency);
            let mut hzs = Vec::new();
            let mut idx = 0u32;
            loop {
                let mut dm = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
                if !EnumDisplaySettingsW(PCWSTR(wgdi.as_ptr()), windows::Win32::Graphics::Gdi::ENUM_DISPLAY_SETTINGS_MODE(idx), &mut dm).as_bool() {
                    break;
                }
                idx += 1;
                if dm.dmPelsWidth == cw && dm.dmPelsHeight == ch && dm.dmDisplayFrequency >= 30 {
                    if !hzs.contains(&dm.dmDisplayFrequency) {
                        hzs.push(dm.dmDisplayFrequency);
                    }
                }
            }
            hzs.ssort();
            out.push(DisplayHzInfo { gdi_name: gdi, width: cw, height: ch, current_hz: chz, available_hz: hzs });
        }
    }
    out
}

pub fn set_display_hz(gdi_name: &str, target_hz: u32) -> Result<(), String> {
    let wgdi: Vec<u16> = gdi_name.encode_utf16().chain([0]).collect();
    unsafe {
        let mut dm = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
        if !EnumDisplaySettingsW(PCWSTR(wgdi.as_ptr()), ENUM_CURRENT_SETTINGS, &mut dm).as_bool() {
            return Err("画面の現在設定を取得できませんでした".into());
        }
        dm.dmDisplayFrequency = target_hz;
        dm.dmFields = DM_DISPLAYFREQUENCY;
        let r = ChangeDisplaySettingsExW(PCWSTR(wgdi.as_ptr()), Some(&dm), None, CDS_UPDATEREGISTRY, None);
        if r.0 == 0 {
            Ok(())
        } else {
            Err(format!("リフレッシュレート {target_hz}Hz への変更に失敗しました ({})", r.0))
        }
    }
}

/// プリセット適用: "game" (最大Hz + 明るさ80%) / "work" (最大Hz + 明るさ50%) / "night" (60Hz + 明るさ25%)
pub fn apply_display_preset(preset: &str) -> Result<String, String> {
    let modes = list_display_modes();
    let (br_pct, want_max_hz) = match preset {
        "game" => (80u32, true),
        "work" => (50u32, true),
        "night" => (25u32, false),
        _ => return Err("知らないプリセットです".into()),
    };
    let mut hz_changed = 0usize;
    for m in &modes {
        let target = if want_max_hz {
            m.available_hz.iter().copied().max()
        } else {
            m.available_hz.iter().copied().find(|&h| h == 60).or_else(|| m.available_hz.iter().copied().min())
        };
        if let Some(hz) = target {
            if hz != m.current_hz && set_display_hz(&m.gdi_name, hz).is_ok() {
                hz_changed += 1;
            }
        }
    }
    let br_cnt = display::set_all_brightness(br_pct).unwrap_or(0);
    Ok(format!("明るさ {br_pct}%（{br_cnt}台）・リフレッシュレート変更（{hz_changed}台）を適用しました"))
}

// ---------- スリープ / シャットダウン実行 ----------
#[link(name = "powrprof")]
extern "system" {
    fn SetSuspendState(hibernate: u8, force_critical: u8, disable_wake_event: u8) -> u8;
}

pub fn trigger_power_action(action: &str) -> Result<String, String> {
    match action {
        "sleep" => unsafe {
            if SetSuspendState(0, 0, 0) != 0 {
                Ok("スリープに入ります".into())
            } else {
                Err("スリープを実行できませんでした".into())
            }
        },
        "shutdown" => {
            Command::new("shutdown.exe")
                .args(["/s", "/t", "10", "/c", "USB 見張りタイマーにより 10 秒後にシャットダウンします"])
                .creation_flags(NO_WINDOW)
                .spawn()
                .map_err(|e| e.to_string())?;
            Ok("10 秒後にシャットダウンします（shutdown /a で中止可能）".into())
        }
        "cancel_shutdown" => {
            let _ = Command::new("shutdown.exe").arg("/a").creation_flags(NO_WINDOW).output();
            Ok("シャットダウン予定をキャンセルしました".into())
        }
        _ => Err("不明な電源操作です".into()),
    }
}

// ---------- バックグラウンド監視ワーカー (ゲームモード ＆ 高温・高負荷・BT低下アラート) ----------
static WORKER_STARTED: AtomicBool = AtomicBool::new(false);
static GAME_STATE: Mutex<Option<(String, String)>> = Mutex::new(None); // (検出中ゲーム名, 元の電源プランGUID)

pub fn active_game_mode() -> Option<String> {
    GAME_STATE.lock().ok().and_then(|g| g.as_ref().map(|x| x.0.clone()))
}

/// 超軽量な実行中 exe チェック (CreateToolhelp32Snapshot のみ。0.3ms 未満・メモリ確保ほぼゼロ)
fn find_running_exe(targets: &[String]) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let lowers: Vec<String> = targets.iter().map(|t| t.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()).collect();
    if lowers.is_empty() {
        return None;
    }
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return None };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found = None;
        if Process32FirstW(snap, &mut e).is_ok() {
            loop {
                let end = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                let name = String::from_utf16_lossy(&e.szExeFile[..end]);
                let low = name.to_ascii_lowercase();
                if lowers.iter().any(|t| t == &low) {
                    found = Some(name);
                    break;
                }
                if Process32NextW(snap, &mut e).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

pub fn start_monitor_worker(app: AppHandle) {
    if WORKER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let mut last_gpu_alert = Instant::now() - Duration::from_secs(600);
        let mut last_ram_alert = Instant::now() - Duration::from_secs(600);
        let mut last_bt_check = Instant::now(); // 起動直後に powershell を走らせない
        let mut alerted_bt: std::collections::HashSet<String> = std::collections::HashSet::new();

        loop {
            std::thread::sleep(Duration::from_secs(25));
            let s = store::load_settings();

            // 1. ゲームモード監視 (超軽量な Toolhelp スナップショットのみ)
            if s.game_mode_enabled && !s.game_mode_exes.is_empty() {
                let found = find_running_exe(&s.game_mode_exes);
                let mut st = GAME_STATE.lock().unwrap();
                match (st.as_ref(), found) {
                    (None, Some(game_name)) => {
                        if let Ok(plans) = list_power_plans() {
                            let prev = plans.iter().find(|p| p.active).map(|p| p.guid.clone()).unwrap_or_default();
                            let hi = plans.iter().find(|p| {
                                p.guid.eq_ignore_ascii_case("8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c")
                                    || p.name.contains("高パフォーマンス")
                                    || p.name.to_ascii_lowercase().contains("high performance")
                            });
                            if let Some(target) = hi {
                                let _ = set_power_plan(&target.guid);
                            }
                            *st = Some((game_name.clone(), prev));
                            let _ = app.emit("game-mode-changed", Some(game_name.clone()));
                            diag::notify_toast(
                                "🎮 ゲームモード ON",
                                &format!("{game_name} を検出しました。電源プランを高パフォーマンスに切り替えました。"),
                            );
                        }
                    }
                    (Some((old_name, prev_guid)), None) => {
                        let old = old_name.clone();
                        if !prev_guid.is_empty() {
                            let _ = set_power_plan(prev_guid);
                        }
                        *st = None;
                        let _ = app.emit("game-mode-changed", None::<String>);
                        diag::notify_toast(
                            "🎮 ゲームモード OFF",
                            &format!("{old} が終了したため、元の電源プランに戻しました。"),
                        );
                    }
                    _ => {}
                }
            } else {
                let mut st = GAME_STATE.lock().unwrap();
                if let Some((_, prev_guid)) = st.take() {
                    if !prev_guid.is_empty() {
                        let _ = set_power_plan(&prev_guid);
                    }
                    let _ = app.emit("game-mode-changed", None::<String>);
                }
            }

            // 2. 高温・高負荷アラート (5 分クールダウン・PDH を使わない超軽量チェック)
            if s.alert_ram_pct > 0 && last_ram_alert.elapsed() >= Duration::from_secs(300) {
                let rs = ram::status(false);
                if rs.used_pct >= s.alert_ram_pct {
                    last_ram_alert = Instant::now();
                    diag::notify_toast(
                        "⚠ メモリ使用率が高くなっています",
                        &format!("現在のメモリ使用率: {}%（空き {:.1} GB）", rs.used_pct, rs.avail_mb as f64 / 1024.0),
                    );
                }
            }
            if s.alert_gpu_temp > 0 && last_gpu_alert.elapsed() >= Duration::from_secs(300) {
                for (name, t) in perf::read_gpu_temps_only() {
                    if t >= s.alert_gpu_temp as f64 {
                        last_gpu_alert = Instant::now();
                        diag::notify_toast(
                            "🔥 GPU 温度アラート",
                            &format!("{name} が {t:.0}℃ に達しました（通知基準 {}℃）", s.alert_gpu_temp),
                        );
                        break;
                    }
                }
            }

            // 3. Bluetooth バッテリー低下チェック (15 分おき・powershell 起動を抑える)
            if s.alert_bt_low && last_bt_check.elapsed() >= Duration::from_secs(900) {
                last_bt_check = Instant::now();
                for b in net_bt_tools::get_bt_batteries() {
                    if b.battery <= 20 && !alerted_bt.contains(&b.name) {
                        alerted_bt.insert(b.name.clone());
                        diag::notify_toast(
                            "🔋 Bluetooth 機器の電池残量低下",
                            &format!("{} のバッテリー残量が {}% です", b.name, b.battery),
                        );
                    } else if b.battery >= 30 {
                        alerted_bt.remove(&b.name);
                    }
                }
            }
        }
    });
}
