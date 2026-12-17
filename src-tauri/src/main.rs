#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[allow(unused_imports)]
use crate::ssort::SSort;
mod ssort;
mod audio;
mod browser;
mod devices;
mod diag;
mod diskrate;
mod display;
mod net_bt_tools;
mod overview;
mod perf;
mod power;
mod power_tools;
mod ram;
mod repair_tools;
mod smart;
mod sound;
mod spec;
mod store;
mod sys_tools;
mod taskmgr;
mod usbinfo;
mod watch;

use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tauri::{Manager, State};
use watch::{now_ms, Shared};

#[derive(Serialize)]
struct DevRow {
    #[serde(flatten)]
    dev: devices::Dev,
    /// アプリを開いてから外れた回数
    removed_total: usize,
    /// 直近 10 分で外れた回数
    removed_10min: usize,
    last_removed_seen: Option<i64>,
    last_arrived_seen: Option<i64>,
}

#[derive(Serialize)]
struct DevicesReply {
    devices: Vec<DevRow>,
    /// USB ではない親 (コントローラー)。つながり方の木の根っこ
    controllers: Vec<devices::Dev>,
    names: store::Names,
    time: i64,
}

#[tauri::command]
fn get_devices(shared: State<Shared>) -> DevicesReply {
    let all = devices::list(false);
    let t = now_ms();
    let c = shared.lock().unwrap();
    let ids: HashSet<String> = all.iter().map(|d| d.id.to_ascii_uppercase()).collect();
    let mut ctrl_ids: Vec<String> = all
        .iter()
        .filter(|d| d.present)
        .filter_map(|d| d.parent.clone())
        .filter(|p| !ids.contains(&p.to_ascii_uppercase()))
        .collect();
    ctrl_ids.ssort();
    ctrl_ids.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    let controllers = ctrl_ids.iter().filter_map(|id| devices::get(id)).collect();

    let devices = all
        .into_iter()
        .map(|d| {
            let rem = c.removals.get(&d.id).cloned().unwrap_or_default();
            let arr = c.arrivals.get(&d.id).cloned().unwrap_or_default();
            DevRow {
                removed_total: rem.len(),
                removed_10min: rem.iter().filter(|&&x| t - x < 10 * 60 * 1000).count(),
                last_removed_seen: rem.last().copied(),
                last_arrived_seen: arr.last().copied(),
                dev: d,
            }
        })
        .collect();
    DevicesReply { devices, controllers, names: store::load_names(), time: t }
}

fn is_admin() -> bool {
    unsafe { windows::Win32::UI::Shell::IsUserAnAdmin().as_bool() }
}

#[tauri::command]
fn check_admin() -> bool {
    is_admin()
}

#[tauri::command]
fn relaunch_admin(app: tauri::AppHandle) -> Result<(), String> {
    use windows::core::{w, PCWSTR};
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let wexe: Vec<u16> = exe.as_os_str().to_string_lossy().encode_utf16().chain([0]).collect();
    let r = unsafe {
        windows::Win32::UI::Shell::ShellExecuteW(
            None,
            w!("runas"),
            PCWSTR(wexe.as_ptr()),
            w!("--relaunched"),
            None,
            windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
        )
    };
    if (r.0 as isize) <= 32 {
        return Err("管理者で開けませんでした (確認画面で「いいえ」を押したかもしれません)".into());
    }
    app.exit(0);
    Ok(())
}

fn need_admin() -> Result<(), String> {
    if is_admin() {
        Ok(())
    } else {
        Err("管理者の権限が必要です。上の「管理者で開き直す」を押してください".into())
    }
}

#[tauri::command]
async fn set_enabled(id: String, enabled: bool) -> Result<(), String> {
    need_admin()?;
    tauri::async_runtime::spawn_blocking(move || devices::set_enabled(&id, enabled))
        .await
        .map_err(|e| e.to_string())?
}

/// 無効にしてすぐ有効に戻す (つなぎ直し)
#[tauri::command]
async fn restart_device(id: String) -> Result<(), String> {
    need_admin()?;
    tauri::async_runtime::spawn_blocking(move || {
        devices::set_enabled(&id, false)?;
        std::thread::sleep(std::time::Duration::from_millis(800));
        devices::set_enabled(&id, true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_device_name(id: String, name: String) -> Result<store::Names, String> {
    store::set_device_name(&id, &name)
}

#[tauri::command]
fn set_port_name(key: String, name: String) -> Result<store::Names, String> {
    store::set_port_name(&key, &name)
}

#[tauri::command]
fn get_history(limit: usize) -> Vec<serde_json::Value> {
    store::read_history(limit)
}

#[tauri::command]
fn open_data_folder() -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg(store::data_dir())
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_sound() -> HashMap<String, bool> {
    sound::get()
}

#[tauri::command]
fn set_sound(on: bool) -> Result<HashMap<String, bool>, String> {
    sound::set(on)?;
    Ok(sound::get())
}

#[tauri::command]
async fn get_power_states() -> Result<HashMap<String, bool>, String> {
    tauri::async_runtime::spawn_blocking(power::get_devices).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_power(id: String, allow: bool) -> Result<(), String> {
    need_admin()?;
    tauri::async_runtime::spawn_blocking(move || power::set_device(&id, allow))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct GlobalSuspend {
    ac: bool,
    dc: bool,
}

#[tauri::command]
async fn get_global_suspend() -> Result<GlobalSuspend, String> {
    tauri::async_runtime::spawn_blocking(|| power::get_global().map(|(ac, dc)| GlobalSuspend { ac, dc }))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_global_suspend(on: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || power::set_global(on)).await.map_err(|e| e.to_string())?
}

/// 窓を作る。mode: "" (通常) / "taskmgr" (タスクマネージャー) / "hud" (小型ミニ監視窓)
fn build_window(app: &tauri::AppHandle, label: &str, title: &str, mode: &str, visible: bool) -> tauri::Result<tauri::WebviewWindow> {
    // WebView2 の余計なバックグラウンド処理と V8 ヒープ膨張を抑えて RAM / CPU を節約
    let mut args = String::from(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
         --disable-background-networking --disable-component-update --disable-sync \
         --disable-default-apps --disable-extensions --no-first-run \
         --js-flags=--max-old-space-size=96",
    );
    if cfg!(debug_assertions) {
        args.push_str(" --remote-debugging-port=9333");
    }
    let mut folder = String::from("webview");
    if is_admin() {
        folder.push_str("-admin");
    }
    if cfg!(debug_assertions) {
        folder.push_str("-debug");
    }
    let data_dir = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("usb-watch")
        .join(folder);
    let (w, h, minw, minh) = match mode {
        "taskmgr" => (1080.0, 740.0, 560.0, 380.0),
        "hud" => (390.0, 185.0, 300.0, 140.0),
        _ => (1220.0, 820.0, 760.0, 520.0),
    };
    let init = match mode {
        "taskmgr" => "window.__USBWATCH_MODE = 'taskmgr';",
        "hud" => "window.__USBWATCH_MODE = 'hud';",
        _ => "",
    };
    let mut b = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(w, h)
        .min_inner_size(minw, minh)
        .visible(visible)
        .additional_browser_args(&args)
        .data_directory(data_dir)
        .initialization_script(init);
    if mode == "hud" {
        b = b.always_on_top(true);
    }
    b.build()
}

/// タスク マネージャーだけの窓を開く (もう開いていれば前に出す)
#[tauri::command]
async fn open_taskmgr_window(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("taskmgr") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    let title = if is_admin() { "タスクマネージャー - USB 見張り（管理者）" } else { "タスクマネージャー - USB 見張り" };
    build_window(&app, "taskmgr", title, "taskmgr", true).map(|_| ()).map_err(|e| e.to_string())
}

/// CPU / RAM / GPU / 温度の小型フローティング監視窓を開く
#[tauri::command]
async fn open_mini_hud_window(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("hud") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    build_window(&app, "hud", "ミニ監視 - USB 見張り", "hud", true).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn suspend_process(pid: u32, name: String, suspend: bool) -> Result<(), String> {
    taskmgr::suspend(pid, &name, suspend)
}

#[tauri::command]
fn set_process_priority(pid: u32, name: String, level: String) -> Result<(), String> {
    taskmgr::set_priority(pid, &name, &level)
}

fn show_error(msg: &str) {
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let wmsg: Vec<u16> = msg.encode_utf16().chain([0]).collect();
    unsafe {
        MessageBoxW(None, PCWSTR(wmsg.as_ptr()), w!("USB 見張り"), MB_OK | MB_ICONERROR);
    }
}

#[tauri::command]
async fn get_audio_state() -> Result<audio::AudioState, String> {
    tauri::async_runtime::spawn_blocking(audio::state).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_disk_rates() -> Result<Vec<diskrate::DiskRate>, String> {
    diskrate::rates()
}

#[tauri::command]
async fn get_cache_policy() -> Result<Vec<browser::BrowserCache>, String> {
    tauri::async_runtime::spawn_blocking(browser::list).await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct TaskMgrReply {
    procs: Vec<taskmgr::Proc>,
    perf: perf::Perf,
}

/// タスク マネージャー: プロセスの一覧と性能を一緒に (GPU の割合はプロセスに混ぜる)
#[tauri::command]
async fn get_taskmgr() -> Result<TaskMgrReply, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let perf = perf::read()?;
        let mut procs = taskmgr::list()?;
        for p in &mut procs {
            if let Some((g, e, m)) = perf.proc_gpu.get(&p.pid) {
                p.gpu = *g;
                p.gpu_engine = e.clone();
                p.gpu_memory = *m;
            }
        }
        Ok(TaskMgrReply { procs, perf })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 超軽量パフォーマンス取得 (プロセス列挙・巨大 JSON 転送なし。ホーム / HUD / パフォーマンス画面用)
#[tauri::command]
async fn get_perf_only() -> Result<perf::Perf, String> {
    tauri::async_runtime::spawn_blocking(perf::read_perf_only)
        .await
        .map_err(|e| e.to_string())?
}

/// 自アプリ + WebView2 子プロセスの未使用メモリだけを安全にトリムする
#[tauri::command]
async fn trim_self_memory() -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(ram::trim_self_and_children)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_process_detail(pid: u32) -> Result<taskmgr::ProcDetail, String> {
    tauri::async_runtime::spawn_blocking(move || taskmgr::detail(pid)).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn kill_process(pid: u32, name: String) -> Result<(), String> {
    taskmgr::kill(pid, &name)
}

#[tauri::command]
fn open_process_location(path: String) -> Result<(), String> {
    taskmgr::open_location(&path)
}

#[tauri::command]
async fn get_hw_sensors() -> Result<Vec<perf::HwSensor>, String> {
    tauri::async_runtime::spawn_blocking(perf::hw_sensors).await.map_err(|e| e.to_string())
}

/// ブラウザーを閉じて、タブごと開き直す (管理者で動いているときは閉じるだけ)
#[tauri::command]
async fn restart_browser(id: String) -> Result<String, String> {
    let admin = is_admin();
    tauri::async_runtime::spawn_blocking(move || browser::restart(&id, admin)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_cache_policy(id: String, mode: String, dir: Option<String>) -> Result<Vec<browser::BrowserCache>, String> {
    let mode = browser::Mode::parse(&mode).ok_or("知らない決め方です")?;
    tauri::async_runtime::spawn_blocking(move || browser::set(&id, mode, dir.as_deref())).await.map_err(|e| e.to_string())?
}

/// キャッシュの置き場所の最初の案 (D:\BrowserCache など。無ければ空)
#[tauri::command]
fn get_cache_base() -> String {
    browser::suggest_base()
}

/// NVMe SSD の健康記録 (管理者のときだけ。普通の権限なら空)
#[tauri::command]
async fn get_nvme_health() -> Result<Vec<smart::NvmeHealth>, String> {
    if !is_admin() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(smart::read_all).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_monitor_usage() -> Result<Vec<display::MonitorUsage>, String> {
    tauri::async_runtime::spawn_blocking(display::usage).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_spec() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(spec::get).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_overview() -> Result<overview::Overview, String> {
    tauri::async_runtime::spawn_blocking(overview::get).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_overview_extra() -> Result<overview::Extra, String> {
    tauri::async_runtime::spawn_blocking(overview::extra).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_usb_ports() -> Result<HashMap<String, usbinfo::UsbPortInfo>, String> {
    tauri::async_runtime::spawn_blocking(usbinfo::query_all).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_proc_io_rates() -> Result<Vec<diskrate::ProcIoRate>, String> {
    tauri::async_runtime::spawn_blocking(diskrate::proc_io_rates)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn reset_proc_io_totals() {
    diskrate::reset_proc_totals();
}

#[tauri::command]
async fn set_monitor_brightness(gdi_name: String, value: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || display::set_brightness(&gdi_name, value))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_all_monitor_brightness(pct: u32) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || display::set_all_brightness(pct))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_wake_info() -> Result<power::WakeInfo, String> {
    tauri::async_runtime::spawn_blocking(power::get_wake_info)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn disable_device_wake(device_name: String) -> Result<(), String> {
    need_admin()?;
    tauri::async_runtime::spawn_blocking(move || power::disable_device_wake(&device_name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_audio_mute(id: String, muted: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || audio::set_endpoint_mute(&id, muted))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_audio_volume(id: String, volume: f32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || audio::set_endpoint_volume(&id, volume))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_audio_session_volume(endpoint_id: String, pid: u32, volume: f32, muted: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || audio::set_session_volume(&endpoint_id, pid, volume, muted))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_default_audio(id: String, role: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || audio::set_default_endpoint(&id, &role))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_app_settings() -> store::AppSettings {
    store::load_settings()
}

#[tauri::command]
fn save_app_settings(settings: store::AppSettings) -> Result<store::AppSettings, String> {
    store::save_settings(&settings)
}

#[tauri::command]
fn get_autostart() -> bool {
    diag::get_autostart()
}

#[tauri::command]
fn set_autostart(on: bool) -> Result<bool, String> {
    diag::set_autostart(on)?;
    Ok(diag::get_autostart())
}

#[tauri::command]
fn test_notification() {
    diag::notify_toast("USB 見張り", "通知のテストです。異常があればこのようにお知らせします。");
}

#[tauri::command]
fn get_baseline() -> Option<serde_json::Value> {
    store::load_baseline()
}

#[tauri::command]
fn save_baseline(snapshot: serde_json::Value) -> Result<(), String> {
    store::save_baseline(&snapshot)
}

#[tauri::command]
async fn get_system_events() -> Result<Vec<diag::SysEvent>, String> {
    tauri::async_runtime::spawn_blocking(diag::get_system_events)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_startup_apps() -> Result<Vec<diag::StartupApp>, String> {
    let admin = is_admin();
    tauri::async_runtime::spawn_blocking(move || diag::get_startup_apps(admin))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_startup_enabled(scope: String, name: String, enabled: bool) -> Result<(), String> {
    let admin = is_admin();
    tauri::async_runtime::spawn_blocking(move || diag::set_startup_enabled(&scope, &name, enabled, admin))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn eject_device(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || devices::eject_device(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn remove_ghost_device(id: String) -> Result<(), String> {
    need_admin()?;
    tauri::async_runtime::spawn_blocking(move || devices::remove_ghost_device(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_ram_status(with_temp: bool) -> Result<ram::RamStatus, String> {
    tauri::async_runtime::spawn_blocking(move || ram::status(with_temp))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn boost_ram(clean_temp: bool) -> Result<ram::BoostResult, String> {
    tauri::async_runtime::spawn_blocking(move || ram::boost(clean_temp, false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_windows() -> Result<Vec<sys_tools::WinItem>, String> {
    tauri::async_runtime::spawn_blocking(sys_tools::list_windows).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn set_window_topmost(hwnd: isize, topmost: bool) -> Result<(), String> {
    sys_tools::set_window_topmost(hwnd, topmost)
}

#[tauri::command]
async fn find_file_locks(path: String) -> Result<Vec<sys_tools::FileLocker>, String> {
    tauri::async_runtime::spawn_blocking(move || sys_tools::find_file_locks(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_dir_sizes(root: String) -> Result<sys_tools::DirScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || sys_tools::scan_dir_sizes(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_file_signature(path: String) -> Result<sys_tools::FileSig, String> {
    tauri::async_runtime::spawn_blocking(move || sys_tools::get_file_signature(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_web_search(query: String) -> Result<(), String> {
    sys_tools::open_web_search(&query)
}

#[tauri::command]
async fn toggle_default_mic_mute() -> Result<sys_tools::MicMuteResult, String> {
    tauri::async_runtime::spawn_blocking(sys_tools::toggle_default_mic_mute)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ping_once(host: String) -> Result<net_bt_tools::PingResult, String> {
    tauri::async_runtime::spawn_blocking(move || net_bt_tools::ping_once(&host))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_net_diag() -> Result<net_bt_tools::NetDiagInfo, String> {
    tauri::async_runtime::spawn_blocking(net_bt_tools::get_net_diag)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn flush_dns() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(net_bt_tools::flush_dns)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_bt_batteries() -> Result<Vec<net_bt_tools::BtBattery>, String> {
    tauri::async_runtime::spawn_blocking(net_bt_tools::get_bt_batteries)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_winget_upgrades() -> Result<Vec<net_bt_tools::WingetApp>, String> {
    tauri::async_runtime::spawn_blocking(net_bt_tools::check_winget_upgrades)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn run_winget_upgrade(id: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || net_bt_tools::run_winget_upgrade(id.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_power_plans() -> Result<Vec<power_tools::PowerPlan>, String> {
    tauri::async_runtime::spawn_blocking(power_tools::list_power_plans)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_power_plan(guid: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || power_tools::set_power_plan(&guid))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_active_game_mode() -> Option<String> {
    power_tools::active_game_mode()
}

#[tauri::command]
async fn list_display_modes() -> Result<Vec<power_tools::DisplayHzInfo>, String> {
    tauri::async_runtime::spawn_blocking(power_tools::list_display_modes)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_display_hz(gdi_name: String, hz: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || power_tools::set_display_hz(&gdi_name, hz))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn apply_display_preset(preset: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || power_tools::apply_display_preset(&preset))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn trigger_power_action(action: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || power_tools::trigger_power_action(&action))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_discord_status() -> Vec<repair_tools::DiscordVariantStatus> {
    tauri::async_runtime::spawn_blocking(repair_tools::get_discord_status)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn refresh_text_input_host() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(repair_tools::refresh_text_input_host)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fix_discord_input(variant: String, clear_cache: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || repair_tools::fix_discord_input(&variant, clear_cache))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_tune_status() -> Result<repair_tools::TuneStatus, String> {
    tauri::async_runtime::spawn_blocking(repair_tools::get_tune_status)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn apply_nic_optimize() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(repair_tools::apply_nic_optimize)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn apply_usb_pcie_power_off() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(repair_tools::apply_usb_pcie_power_off)
        .await
        .map_err(|e| e.to_string())?
}

/// 1 つだけ開くための目印 (名前付きミューテックス)。取れたら true。
/// 取れたハンドルはアプリが終わるまで持ち続ける。
fn take_single_instance() -> bool {
    use windows::core::w;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;
    unsafe {
        match CreateMutexW(None, false, w!("Local\\usb-watch-single-instance")) {
            Ok(h) => {
                if GetLastError() == ERROR_ALREADY_EXISTS {
                    // 自分のハンドルは閉じる (持ったままだと、先の窓が閉じても目印が残る)
                    let _ = CloseHandle(h);
                    false
                } else {
                    true
                }
            }
            // 管理者の窓が作った目印は、普通の権限からは開けない (= もう開いている)
            Err(_) => false,
        }
    }
}

/// すでに開いている窓を前に出す。見つからなければ false。
fn focus_existing(prefer_tm: bool) -> bool {
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW};
    unsafe {
        let main = [w!("USB 見張り"), w!("USB 見張り（管理者）")];
        let tm = [w!("タスクマネージャー - USB 見張り"), w!("タスクマネージャー - USB 見張り（管理者）")];
        // --taskmgr で開こうとしたときは、タスク マネージャーの窓を先に探す
        let order: Vec<_> = if prefer_tm { tm.iter().chain(main.iter()).collect() } else { main.iter().chain(tm.iter()).collect() };
        for &title in order {
            if let Ok(h) = FindWindowW(None, title) {
                if !h.is_invalid() {
                    let _ = ShowWindow(h, SW_SHOW);
                    let _ = ShowWindow(h, SW_RESTORE);
                    let _ = SetForegroundWindow(h);
                    return true;
                }
            }
        }
    }
    false
}

fn main() {
    // 2 つ同時に動くと、両方が履歴に書き込んで記録が二重になる
    let relaunched = std::env::args().any(|a| a == "--relaunched");
    let mut got = take_single_instance();
    if !got && relaunched {
        // 「管理者で開き直す」のときは、前の窓が閉じるのを最大 10 秒待つ
        for _ in 0..50 {
            std::thread::sleep(std::time::Duration::from_millis(200));
            got = take_single_instance();
            if got {
                break;
            }
        }
    }
    if !got {
        if !focus_existing(std::env::args().any(|a| a == "--taskmgr")) {
            show_error("USB 見張りはもう開いています。");
        }
        return;
    }

    let shared: Shared = Arc::new(Mutex::new(watch::Counters::default()));
    tauri::Builder::default()
        .manage(shared.clone())
        .setup(move |app| {
            watch::start(app.handle().clone(), shared.clone());
            ram::start_auto_worker(app.handle().clone());
            power_tools::start_monitor_worker(app.handle().clone());
            sys_tools::start_mic_hotkey_worker(app.handle().clone());
            let only_tm = std::env::args().any(|a| a == "--taskmgr");
            let title = match (only_tm, is_admin()) {
                (true, true) => "タスクマネージャー - USB 見張り（管理者）",
                (true, false) => "タスクマネージャー - USB 見張り",
                (false, true) => "USB 見張り（管理者）",
                (false, false) => "USB 見張り",
            };
            let start_minimized = std::env::args().any(|a| a == "--minimized");
            let built = build_window(app.handle(), "main", title, if only_tm { "taskmgr" } else { "" }, !start_minimized);
            if let Err(e) = built {
                show_error(&format!(
                    "画面を開けませんでした。\n\nUSB 見張りがもう開いていないか確かめて、閉じてからもう一度開いてください。\n\n詳しい理由: {e}"
                ));
                std::process::exit(1);
            }
            // タスクトレイのアイコン (閉じてトレイにしまう設定のときや、いつでも呼び戻せるように)
            if let (Ok(open_i), Ok(boost_i), Ok(quit_i)) = (
                tauri::menu::MenuItem::with_id(app, "open", "画面を開く", true, None::<&str>),
                tauri::menu::MenuItem::with_id(app, "boost", "今すぐ RAM を解放（ブースト）", true, None::<&str>),
                tauri::menu::MenuItem::with_id(app, "quit", "終了する", true, None::<&str>),
            ) {
                if let Ok(menu) = tauri::menu::Menu::with_items(app, &[&open_i, &boost_i, &quit_i]) {
                    let mut tb = tauri::tray::TrayIconBuilder::with_id("main-tray")
                        .tooltip(title)
                        .menu(&menu)
                        .on_menu_event(|app, ev| match ev.id.as_ref() {
                            "open" => {
                                if let Some(w) = app.get_webview_window("main") {
                                    let _ = w.show();
                                    let _ = w.unminimize();
                                    let _ = w.set_focus();
                                }
                            }
                            "boost" => {
                                std::thread::spawn(|| {
                                    let r = ram::boost(false, false);
                                    diag::notify_toast(
                                        "USB 見張り：RAM を解放しました",
                                        &format!("{} MB 解放（使用率 {}% → {}%）", r.freed_mb, r.before_pct, r.after_pct),
                                    );
                                });
                            }
                            "quit" => app.exit(0),
                            _ => {}
                        })
                        .on_tray_icon_event(|tray, ev| {
                            if let tauri::tray::TrayIconEvent::Click {
                                button: tauri::tray::MouseButton::Left,
                                button_state: tauri::tray::MouseButtonState::Up,
                                ..
                            } = ev
                            {
                                if let Some(w) = tray.app_handle().get_webview_window("main") {
                                    let _ = w.show();
                                    let _ = w.unminimize();
                                    let _ = w.set_focus();
                                }
                            }
                        });
                    if let Some(ic) = app.default_window_icon().cloned() {
                        tb = tb.icon(ic);
                    }
                    let _ = tb.build(app);
                }
            }
            Ok(())
        })
        .on_window_event(|w, ev| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                // タスク マネージャーだけの別の窓は、ふつうに閉じる
                if w.label() == "main" && store::load_settings().minimize_to_tray {
                    api.prevent_close();
                    let _ = w.hide();
                    // トレイ常駐に入った瞬間に自プロセス＆WebView2の未使用 RAM を解放
                    std::thread::spawn(|| {
                        let _ = ram::trim_self_and_children();
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_devices,
            check_admin,
            relaunch_admin,
            set_enabled,
            restart_device,
            set_device_name,
            set_port_name,
            get_history,
            open_data_folder,
            get_sound,
            set_sound,
            get_power_states,
            set_power,
            get_global_suspend,
            set_global_suspend,
            get_overview,
            get_overview_extra,
            get_audio_state,
            get_spec,
            get_monitor_usage,
            get_nvme_health,
            get_disk_rates,
            get_cache_policy,
            set_cache_policy,
            get_cache_base,
            restart_browser,
            get_taskmgr,
            get_perf_only,
            trim_self_memory,
            get_process_detail,
            kill_process,
            open_process_location,
            get_hw_sensors,
            open_taskmgr_window,
            suspend_process,
            set_process_priority,
            get_usb_ports,
            get_proc_io_rates,
            reset_proc_io_totals,
            set_monitor_brightness,
            set_all_monitor_brightness,
            get_wake_info,
            disable_device_wake,
            set_audio_mute,
            set_audio_volume,
            set_audio_session_volume,
            set_default_audio,
            get_app_settings,
            save_app_settings,
            get_autostart,
            set_autostart,
            test_notification,
            get_baseline,
            save_baseline,
            get_system_events,
            get_startup_apps,
            set_startup_enabled,
            eject_device,
            remove_ghost_device,
            get_ram_status,
            boost_ram,
            open_mini_hud_window,
            list_windows,
            set_window_topmost,
            find_file_locks,
            scan_dir_sizes,
            get_file_signature,
            open_web_search,
            toggle_default_mic_mute,
            ping_once,
            get_net_diag,
            flush_dns,
            get_bt_batteries,
            check_winget_upgrades,
            run_winget_upgrade,
            list_power_plans,
            set_power_plan,
            get_active_game_mode,
            list_display_modes,
            set_display_hz,
            apply_display_preset,
            trigger_power_action,
            get_discord_status,
            refresh_text_input_host,
            fix_discord_input,
            get_tune_status,
            apply_nic_optimize,
            apply_usb_pcie_power_off,
        ])
        .run(tauri::generate_context!())
        .expect("起動できませんでした");
}
