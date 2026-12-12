//! システム便利ツール群:
//! - 応答なし (フリーズ) ウィンドウの PID 検出 (IsHungAppWindow)
//! - ファイルを掴んでいるプロセス特定 (Restart Manager API: rstrtmgr.dll)
//! - フォルダ容量スキャン (C ドライブ容量の犯人探し)
//! - 開いているウィンドウ一覧＆最前面ピン留め (SetWindowPos HWND_TOPMOST)
//! - 実行ファイルのデジタル署名確認 (Get-AuthenticodeSignature)
//! - 既定マイク即ミュート＆グローバルホットキー (Ctrl+Shift+M)

#[allow(unused_imports)]
use crate::ssort::SSort;
use crate::{audio, diag, store};
use serde::Serialize;
use std::collections::HashSet;
use std::ffi::c_void;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
    IsWindowVisible, SetWindowPos, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};

const NO_WINDOW: u32 = 0x0800_0000;

#[link(name = "user32")]
extern "system" {
    fn IsHungAppWindow(hwnd: HWND) -> BOOL;
    fn RegisterHotKey(hwnd: HWND, id: i32, fs_modifiers: u32, vk: u32) -> BOOL;
    fn UnregisterHotKey(hwnd: HWND, id: i32) -> BOOL;
    fn PeekMessageW(msg: *mut RawMsg, hwnd: HWND, min: u32, max: u32, remove: u32) -> BOOL;
}

#[repr(C)]
#[derive(Default)]
struct RawMsg {
    hwnd: isize,
    message: u32,
    wparam: usize,
    lparam: isize,
    time: u32,
    pt_x: i32,
    pt_y: i32,
}

/// 応答なし (フリーズ) 状態のトップレベルウィンドウを持つ PID 集合を返す
pub fn hung_pids() -> HashSet<u32> {
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd).as_bool() && IsHungAppWindow(hwnd).as_bool() {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid > 4 {
                let set = &mut *(lparam.0 as *mut HashSet<u32>);
                set.insert(pid);
            }
        }
        BOOL(1)
    }
    let mut set = HashSet::new();
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut set as *mut _ as isize));
    }
    set
}

// ---------- 開いているウィンドウ一覧 ＆ 最前面ピン留め ----------
#[derive(Serialize, Clone, Debug)]
pub struct WinItem {
    pub hwnd: isize,
    pub pid: u32,
    pub title: String,
    pub topmost: bool,
}

pub fn list_windows() -> Vec<WinItem> {
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if (ex & WS_EX_TOOLWINDOW.0) != 0 {
            return BOOL(1);
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return BOOL(1);
        }
        let mut buf = vec![0u16; (len as usize) + 2];
        let got = GetWindowTextW(hwnd, &mut buf);
        if got <= 0 {
            return BOOL(1);
        }
        let title = String::from_utf16_lossy(&buf[..got as usize]).trim().to_string();
        if title.is_empty() || title == "Program Manager" || title == "Windows Input Experience" {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let topmost = (ex & WS_EX_TOPMOST.0) != 0;
        let out = &mut *(lparam.0 as *mut Vec<WinItem>);
        out.push(WinItem { hwnd: hwnd.0 as isize, pid, title, topmost });
        BOOL(1)
    }
    let mut out: Vec<WinItem> = Vec::new();
    let me = std::process::id();
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut out as *mut _ as isize));
    }
    out.retain(|w| w.pid != me);
    out.ssort_by(|a, b| b.topmost.cmp(&a.topmost).then_with(|| a.title.cmp(&b.title)));
    out
}

pub fn set_window_topmost(hwnd: isize, topmost: bool) -> Result<(), String> {
    unsafe {
        let h = HWND(hwnd as *mut c_void);
        let insert_after = if topmost { HWND_TOPMOST } else { HWND_NOTOPMOST };
        SetWindowPos(h, insert_after, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)
            .map_err(|e| format!("最前面の変更に失敗しました（管理者ウィンドウは管理者権限が必要です）: {e}"))
    }
}

// ---------- ファイルロック犯人探し (Restart Manager API) ----------
#[repr(C)]
#[derive(Copy, Clone, Default)]
struct RmUniqueProcess {
    dw_process_id: u32,
    ft_low: u32,
    ft_high: u32,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct RmProcessInfo {
    process: RmUniqueProcess,
    str_app_name: [u16; 256],
    str_service_short_name: [u16; 64],
    application_type: u32,
    app_status: u32,
    ts_session_id: u32,
    b_restartable: i32,
}

impl Default for RmProcessInfo {
    fn default() -> Self {
        Self {
            process: RmUniqueProcess::default(),
            str_app_name: [0u16; 256],
            str_service_short_name: [0u16; 64],
            application_type: 0,
            app_status: 0,
            ts_session_id: 0,
            b_restartable: 0,
        }
    }
}

#[link(name = "rstrtmgr")]
extern "system" {
    fn RmStartSession(session_handle: *mut u32, session_flags: u32, session_key: *mut u16) -> u32;
    fn RmRegisterResources(
        session_handle: u32,
        n_files: u32,
        rgs_filenames: *const *const u16,
        n_applications: u32,
        rg_applications: *const c_void,
        n_services: u32,
        rgs_service_names: *const c_void,
    ) -> u32;
    fn RmGetList(
        session_handle: u32,
        pn_proc_info_needed: *mut u32,
        pn_proc_info: *mut u32,
        rg_affected_apps: *mut RmProcessInfo,
        lpdw_reboot_reasons: *mut u32,
    ) -> u32;
    fn RmEndSession(session_handle: u32) -> u32;
}

#[derive(Serialize, Clone, Debug)]
pub struct FileLocker {
    pub pid: u32,
    pub name: String,
    pub service: String,
    pub app_type: String,
}

fn wide_z(s: &[u16]) -> String {
    let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
    String::from_utf16_lossy(&s[..end]).trim().to_string()
}

pub fn find_file_locks(raw_path: &str) -> Result<Vec<FileLocker>, String> {
    let clean = raw_path.trim().trim_matches('"');
    if clean.is_empty() {
        return Err("ファイルまたはフォルダのパスを入力してください".into());
    }
    let p = Path::new(clean);
    if !p.exists() {
        return Err("指定されたパスが見つかりません".into());
    }
    // フォルダ指定のときは、直下・1階層下のファイルを最大 80 個登録して調べる
    let mut files: Vec<Vec<u16>> = Vec::new();
    if p.is_file() {
        files.push(clean.encode_utf16().chain([0]).collect());
    } else if p.is_dir() {
        let mut stack = vec![(p.to_path_buf(), 0usize)];
        while let Some((dir, depth)) = stack.pop() {
            if files.len() >= 80 {
                break;
            }
            if let Ok(rd) = std::fs::read_dir(&dir) {
                for ent in rd.flatten() {
                    if files.len() >= 80 {
                        break;
                    }
                    let ep = ent.path();
                    if ep.is_file() {
                        files.push(ep.to_string_lossy().encode_utf16().chain([0]).collect());
                    } else if ep.is_dir() && depth < 2 {
                        stack.push((ep, depth + 1));
                    }
                }
            }
        }
        if files.is_empty() {
            return Ok(Vec::new());
        }
    }

    let ptrs: Vec<*const u16> = files.iter().map(|v| v.as_ptr()).collect();
    unsafe {
        let mut handle = 0u32;
        let mut key = [0u16; 64];
        let st = RmStartSession(&mut handle, 0, key.as_mut_ptr());
        if st != 0 {
            return Err(format!("Restart Manager を開始できませんでした ({st})"));
        }
        let reg = RmRegisterResources(
            handle,
            ptrs.len() as u32,
            ptrs.as_ptr(),
            0,
            std::ptr::null(),
            0,
            std::ptr::null(),
        );
        if reg != 0 {
            let _ = RmEndSession(handle);
            return Err(format!("対象を登録できませんでした ({reg})"));
        }
        let mut needed = 0u32;
        let mut count = 0u32;
        let mut reason = 0u32;
        let r1 = RmGetList(handle, &mut needed, &mut count, std::ptr::null_mut(), &mut reason);
        let mut out: Vec<FileLocker> = Vec::new();
        if r1 == 234 && needed > 0 {
            // ERROR_MORE_DATA = 234
            let mut list = vec![RmProcessInfo::default(); (needed as usize) + 4];
            count = list.len() as u32;
            let r2 = RmGetList(handle, &mut needed, &mut count, list.as_mut_ptr(), &mut reason);
            if r2 == 0 {
                let mut seen = HashSet::new();
                for info in list.into_iter().take(count as usize) {
                    if !seen.insert(info.process.dw_process_id) {
                        continue;
                    }
                    let app_type = match info.application_type {
                        1 => "通常アプリ",
                        2 => "アプリ",
                        3 => "Windows サービス",
                        4 => "エクスプローラー",
                        5 => "コンソール",
                        1000 => "重要プロセス",
                        _ => "その他",
                    };
                    out.push(FileLocker {
                        pid: info.process.dw_process_id,
                        name: wide_z(&info.str_app_name),
                        service: wide_z(&info.str_service_short_name),
                        app_type: app_type.to_string(),
                    });
                }
            }
        }
        let _ = RmEndSession(handle);
        Ok(out)
    }
}

// ---------- フォルダ容量スキャン (C ドライブ容量の犯人探し) ----------
#[derive(Serialize, Clone, Debug)]
pub struct DirSizeEntry {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub is_dir: bool,
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct DirScanResult {
    pub root: String,
    pub total_bytes: u64,
    pub entries: Vec<DirSizeEntry>,
}

fn dir_size_fast(dir: &Path, depth: usize, budget: &mut usize) -> (u64, bool) {
    if depth > 6 {
        return (0, true);
    }
    if *budget == 0 {
        return (0, true);
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return (0, false);
    };
    let mut sum = 0u64;
    let mut trunc = false;
    for ent in rd.flatten() {
        if *budget == 0 {
            trunc = true;
            break;
        }
        *budget -= 1;
        let p = ent.path();
        let Ok(md) = std::fs::symlink_metadata(&p) else { continue };
        if md.file_type().is_symlink() {
            continue;
        }
        if md.is_file() {
            sum = sum.saturating_add(md.len());
        } else if md.is_dir() {
            let (sub, t) = dir_size_fast(&p, depth + 1, budget);
            sum = sum.saturating_add(sub);
            trunc |= t;
        }
    }
    (sum, trunc)
}

pub fn scan_dir_sizes(raw_root: &str) -> Result<DirScanResult, String> {
    let root_str = if raw_root.trim().is_empty() { "C:\\" } else { raw_root.trim() };
    let root = Path::new(root_str);
    if !root.is_dir() {
        return Err("指定されたフォルダが見つかりません".into());
    }
    let rd = std::fs::read_dir(root).map_err(|e| format!("フォルダを開けませんでした: {e}"))?;
    let mut entries = Vec::new();
    let mut total = 0u64;
    for ent in rd.flatten() {
        let p = ent.path();
        let name = ent.file_name().to_string_lossy().to_string();
        let Ok(md) = std::fs::symlink_metadata(&p) else { continue };
        if md.file_type().is_symlink() {
            continue;
        }
        if md.is_file() {
            let b = md.len();
            total = total.saturating_add(b);
            entries.push(DirSizeEntry {
                name,
                path: p.to_string_lossy().to_string(),
                bytes: b,
                is_dir: false,
                truncated: false,
            });
        } else if md.is_dir() {
            let mut budget = 18_000usize;
            let (b, trunc) = dir_size_fast(&p, 0, &mut budget);
            total = total.saturating_add(b);
            entries.push(DirSizeEntry {
                name,
                path: p.to_string_lossy().to_string(),
                bytes: b,
                is_dir: true,
                truncated: trunc,
            });
        }
    }
    entries.ssort_by(|a, b| b.bytes.cmp(&a.bytes));
    entries.truncate(30);
    Ok(DirScanResult { root: root_str.to_string(), total_bytes: total, entries })
}

// ---------- デジタル署名確認 ("このプロセスは何？") ----------
#[derive(Serialize, Clone, Debug)]
pub struct FileSig {
    pub status: String,
    pub signer: String,
    pub message: String,
}

pub fn get_file_signature(path: &str) -> Result<FileSig, String> {
    if path.trim().is_empty() || !Path::new(path).exists() {
        return Err("ファイルが見つかりません".into());
    }
    let esc = path.replace('\'', "''");
    let script = format!(
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $s=Get-AuthenticodeSignature -LiteralPath '{esc}'; [pscustomobject]@{{status=[string]$s.Status; signer=if($s.SignerCertificate){{[string]$s.SignerCertificate.Subject}}else{{''}}; message=[string]$s.StatusMessage}} | ConvertTo-Json -Compress"
    );
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    let s = String::from_utf8_lossy(&out.stdout).trim().trim_start_matches('\u{feff}').to_string();
    #[derive(serde::Deserialize)]
    struct Raw {
        status: String,
        signer: String,
        message: String,
    }
    let r: Raw = serde_json::from_str(&s).map_err(|_| "署名情報を読めませんでした".to_string())?;
    let status_ja = match r.status.as_str() {
        "Valid" => "正規の署名あり（有効）",
        "NotSigned" => "署名なし",
        "HashMismatch" => "改ざん・破損の疑い",
        "NotTrusted" => "信頼されていない署名",
        other => other,
    };
    Ok(FileSig { status: status_ja.to_string(), signer: r.signer, message: r.message })
}

pub fn open_web_search(query: &str) -> Result<(), String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("検索語が空です".into());
    }
    let mut enc = String::new();
    for b in q.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            enc.push(*b as char);
        } else {
            enc.push_str(&format!("%{:02X}", b));
        }
    }
    let url = format!("https://www.google.com/search?q={enc}+windows+process");
    Command::new("cmd")
        .args(["/C", "start", "", &url])
        .creation_flags(NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

// ---------- 既定マイク即ミュート ＆ グローバルホットキー (Ctrl+Shift+M) ----------
#[derive(Serialize, Clone, Debug)]
pub struct MicMuteResult {
    pub muted: bool,
    pub endpoint_id: String,
}

pub fn toggle_default_mic_mute() -> Result<MicMuteResult, String> {
    let st = audio::state()?;
    let cap_id = st
        .capture
        .or(st.capture_comm)
        .ok_or_else(|| "既定のマイクが見つかりませんでした".to_string())?;
    let cur = st.endpoints.iter().find(|e| e.id == cap_id).map(|e| e.muted).unwrap_or(false);
    let next = !cur;
    audio::set_endpoint_mute(&cap_id, next)?;
    Ok(MicMuteResult { muted: next, endpoint_id: cap_id })
}

static HOTKEY_STARTED: AtomicBool = AtomicBool::new(false);

/// Ctrl + Shift + M のグローバルホットキーを監視する (設定で有効なときだけ反応)
pub fn start_mic_hotkey_worker(app: AppHandle) {
    if HOTKEY_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        const MOD_CONTROL: u32 = 0x0002;
        const MOD_SHIFT: u32 = 0x0004;
        const MOD_NOREPEAT: u32 = 0x4000;
        const VK_M: u32 = 0x4D;
        const WM_HOTKEY: u32 = 0x0312;
        const PM_REMOVE: u32 = 0x0001;
        const HK_ID: i32 = 9101;

        let mut registered = false;
        let mut last_check = Instant::now() - Duration::from_secs(10);
        loop {
            if last_check.elapsed() >= Duration::from_secs(3) {
                last_check = Instant::now();
                let want = store::load_settings().mic_hotkey_enabled;
                unsafe {
                    if want && !registered {
                        registered = RegisterHotKey(HWND(std::ptr::null_mut()), HK_ID, MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, VK_M).as_bool();
                    } else if !want && registered {
                        let _ = UnregisterHotKey(HWND(std::ptr::null_mut()), HK_ID);
                        registered = false;
                    }
                }
            }
            if registered {
                let mut msg = RawMsg::default();
                unsafe {
                    while PeekMessageW(&mut msg, HWND(std::ptr::null_mut()), 0, 0, PM_REMOVE).as_bool() {
                        if msg.message == WM_HOTKEY && msg.wparam == HK_ID as usize {
                            if let Ok(res) = toggle_default_mic_mute() {
                                let _ = app.emit("mic-mute-toggled", &res);
                                diag::notify_toast(
                                    if res.muted { "🔇 マイクをミュートにしました" } else { "🎙 マイクのミュートを解除しました" },
                                    "Ctrl + Shift + M で切り替えました",
                                );
                            }
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(120));
            } else {
                // ホットキー OFF のときは 1 秒スリープして CPU 消費をほぼゼロに保つ
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    });
}
