//! タスク マネージャー: プロセスの一覧 (CPU・メモリ・ディスク・GPU)、プロセスの詳しい情報、終わらせる。
//! 一覧は NtQuerySystemInformation (SystemProcessInformation) で 1 回に全部取る (Windows のタスク マネージャーと同じ元)。
//! CPU の割合は「前に読んだときからの差」で出すので、1 回目は 0。

use serde::Serialize;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::Mutex;
use std::time::Instant;
use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};

#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(class: u32, info: *mut c_void, len: u32, ret: *mut u32) -> i32;
    fn NtQueryInformationProcess(h: HANDLE, class: u32, info: *mut c_void, len: u32, ret: *mut u32) -> i32;
}

const SYSTEM_PROCESS_INFORMATION: u32 = 5;
const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;
const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004u32 as i32;

#[derive(Serialize, Clone, Debug, Default)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    /// ファイルの説明 (例: Google Chrome)。取れないときは空
    pub description: String,
    pub path: String,
    /// CPU (全部のコアを 100% とした割合)
    pub cpu: f64,
    /// メモリ (プライベート ワーキング セット。Windows のタスク マネージャーの「メモリ」と同じ)
    pub memory: u64,
    pub working_set: u64,
    /// コミット (プライベート バイト)
    pub commit: u64,
    /// ディスクなど (通信も入る) の読み書きの速さ (バイト/秒)
    pub io_read_bps: f64,
    pub io_write_bps: f64,
    pub threads: u32,
    pub handles: u32,
    pub session: u32,
    /// 起動した時刻 (UNIX ミリ秒)
    pub start_ms: i64,
    /// GPU (いちばん使っているエンジンの割合) と GPU 専用メモリ (perf.rs で足す)
    pub gpu: f64,
    pub gpu_engine: String,
    pub gpu_memory: u64,
}

#[derive(Clone)]
struct Prev {
    cpu_time: i64,
    read: u64,
    write: u64,
}

struct State {
    last: Option<Instant>,
    prev: HashMap<(u32, i64), Prev>,
    /// (PID, 起動時刻) → (場所, 説明)
    paths: HashMap<(u32, i64), (String, String)>,
    /// 場所 → 説明
    descs: HashMap<String, String>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn rd<T: Copy>(b: &[u8], off: usize) -> T {
    unsafe { std::ptr::read_unaligned(b.as_ptr().add(off) as *const T) }
}

fn filetime_to_ms(ft: i64) -> i64 {
    if ft <= 116_444_736_000_000_000 {
        return 0;
    }
    (ft - 116_444_736_000_000_000) / 10_000
}

/// exe の「ファイルの説明」(バージョン情報の FileDescription)
pub fn file_description(path: &str) -> String {
    file_version_string(path, "FileDescription")
}

pub fn file_version_string(path: &str, key: &str) -> String {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    if path.is_empty() {
        return String::new();
    }
    let wpath: Vec<u16> = path.encode_utf16().chain([0]).collect();
    unsafe {
        let size = GetFileVersionInfoSizeW(PCWSTR(wpath.as_ptr()), None);
        if size == 0 {
            return String::new();
        }
        let mut buf = vec![0u8; size as usize];
        if GetFileVersionInfoW(PCWSTR(wpath.as_ptr()), 0, size, buf.as_mut_ptr() as *mut c_void).is_err() {
            return String::new();
        }
        let mut p: *mut c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let trans: Vec<u16> = "\\VarFileInfo\\Translation".encode_utf16().chain([0]).collect();
        let mut langs: Vec<(u16, u16)> = Vec::new();
        if VerQueryValueW(buf.as_ptr() as *const c_void, PCWSTR(trans.as_ptr()), &mut p, &mut len).as_bool() && len >= 4 {
            let n = (len / 4) as usize;
            let arr = std::slice::from_raw_parts(p as *const u16, n * 2);
            for i in 0..n {
                langs.push((arr[i * 2], arr[i * 2 + 1]));
            }
        }
        langs.push((0x0409, 0x04B0));
        langs.push((0x0411, 0x04B0));
        for (lang, cp) in langs {
            let q: Vec<u16> = format!("\\StringFileInfo\\{lang:04x}{cp:04x}\\{key}").encode_utf16().chain([0]).collect();
            if VerQueryValueW(buf.as_ptr() as *const c_void, PCWSTR(q.as_ptr()), &mut p, &mut len).as_bool() && len > 0 {
                let s = std::slice::from_raw_parts(p as *const u16, len as usize);
                let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
                let v = String::from_utf16_lossy(&s[..end]).trim().to_string();
                if !v.is_empty() {
                    return v;
                }
            }
        }
    }
    String::new()
}

fn image_path(pid: u32) -> String {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return String::new();
        };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        if ok {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            String::new()
        }
    }
}

/// 全部のプロセス。CPU と読み書きは前に呼んだときからの差
pub fn list() -> Result<Vec<Proc>, String> {
    // 大きさが足りなければ増やして取り直す
    let mut buf: Vec<u8> = vec![0u8; 1 << 20];
    loop {
        let mut ret = 0u32;
        let st = unsafe { NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut ret) };
        if st == STATUS_INFO_LENGTH_MISMATCH {
            buf.resize((ret as usize).max(buf.len() * 2) + 65536, 0);
            continue;
        }
        if st < 0 {
            return Err(format!("プロセスの一覧を読めませんでした ({st:#x})"));
        }
        break;
    }

    let ncpu = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64;
    let now = Instant::now();
    let mut guard = STATE.lock().map_err(|e| e.to_string())?;
    let state = guard.get_or_insert_with(|| State { last: None, prev: HashMap::new(), paths: HashMap::new(), descs: HashMap::new() });
    let dt = state.last.map(|t| now.duration_since(t).as_secs_f64()).unwrap_or(0.0);

    let mut out = Vec::new();
    let mut next_prev: HashMap<(u32, i64), Prev> = HashMap::new();
    let mut off = 0usize;
    loop {
        if off + 256 > buf.len() {
            break;
        }
        let e = &buf[off..];
        let next: u32 = rd(e, 0);
        let threads: u32 = rd(e, 4);
        let private_ws: i64 = rd(e, 8);
        let create: i64 = rd(e, 32);
        let user: i64 = rd(e, 40);
        let kernel: i64 = rd(e, 48);
        let name_len: u16 = rd(e, 56);
        let name_ptr: *const u16 = rd(e, 64);
        let pid: usize = rd(e, 80);
        let ppid: usize = rd(e, 88);
        let handles: u32 = rd(e, 96);
        let session: u32 = rd(e, 100);
        let ws: usize = rd(e, 144);
        let commit: usize = rd(e, 184);
        let read: u64 = rd(e, 232);
        let write: u64 = rd(e, 240);
        let pid = pid as u32;

        let name = if pid == 0 {
            "System Idle Process".to_string()
        } else if !name_ptr.is_null() && name_len > 0 {
            unsafe { String::from_utf16_lossy(std::slice::from_raw_parts(name_ptr, (name_len / 2) as usize)) }
        } else {
            String::new()
        };

        let key = (pid, create);
        let cpu_time = user + kernel;
        let (mut cpu, mut rbps, mut wbps) = (0.0, 0.0, 0.0);
        if dt > 0.05 {
            if let Some(p) = state.prev.get(&key) {
                cpu = ((cpu_time - p.cpu_time).max(0) as f64 / 1e7) / (dt * ncpu) * 100.0;
                rbps = read.saturating_sub(p.read) as f64 / dt;
                wbps = write.saturating_sub(p.write) as f64 / dt;
            }
        }
        next_prev.insert(key, Prev { cpu_time, read, write });

        // 場所と説明は、プロセスごとに 1 回だけ調べる
        let (path, description) = if pid <= 4 {
            (String::new(), String::new())
        } else if let Some(v) = state.paths.get(&key) {
            v.clone()
        } else {
            let path = image_path(pid);
            let desc = if path.is_empty() {
                String::new()
            } else if let Some(d) = state.descs.get(&path) {
                d.clone()
            } else {
                let d = file_description(&path);
                state.descs.insert(path.clone(), d.clone());
                d
            };
            state.paths.insert(key, (path.clone(), desc.clone()));
            (path, desc)
        };

        out.push(Proc {
            pid,
            ppid: ppid as u32,
            name,
            description,
            path,
            cpu: cpu.min(100.0),
            memory: private_ws.max(0) as u64,
            working_set: ws as u64,
            commit: commit as u64,
            io_read_bps: rbps,
            io_write_bps: wbps,
            threads,
            handles,
            session,
            start_ms: filetime_to_ms(create),
            ..Default::default()
        });
        if next == 0 {
            break;
        }
        off += next as usize;
    }
    // 終わったプロセスの記録は捨てる
    state.paths.retain(|k, _| next_prev.contains_key(k));
    state.prev = next_prev;
    state.last = Some(now);
    Ok(out)
}

#[derive(Serialize, Default)]
pub struct ProcDetail {
    pub pid: u32,
    pub path: String,
    pub command_line: String,
    pub description: String,
    pub company: String,
    pub version: String,
}

fn command_line(pid: u32) -> String {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
        let mut buf = vec![0u8; 65536];
        let mut ret = 0u32;
        let st = NtQueryInformationProcess(h, PROCESS_COMMAND_LINE_INFORMATION, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut ret);
        let _ = CloseHandle(h);
        if st < 0 {
            return String::new();
        }
        // UNICODE_STRING { Length: u16, MaximumLength: u16, (4 バイト空き), Buffer: ポインター } のあとに文字列
        let len: u16 = rd(&buf, 0);
        let ptr: *const u16 = rd(&buf, 8);
        if ptr.is_null() || len == 0 {
            return String::new();
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, (len / 2) as usize))
    }
}

pub fn detail(pid: u32) -> ProcDetail {
    let path = image_path(pid);
    ProcDetail {
        pid,
        command_line: command_line(pid),
        description: file_description(&path),
        company: file_version_string(&path, "CompanyName"),
        version: file_version_string(&path, "FileVersion"),
        path,
    }
}

/// 終わらせると Windows が止まる・不安定になるプロセス (名前で守る)
const PROTECTED: &[&str] = &[
    "system", "system idle process", "registry", "smss.exe", "csrss.exe", "wininit.exe", "winlogon.exe",
    "services.exe", "lsass.exe", "lsaiso.exe", "memory compression", "secure system", "fontdrvhost.exe", "dwm.exe",
];

pub fn kill(pid: u32, name: &str) -> Result<(), String> {
    if pid <= 4 || pid == std::process::id() {
        return Err("このプロセスは終わらせられません".into());
    }
    if PROTECTED.contains(&name.to_ascii_lowercase().as_str()) {
        return Err(format!("{name} は Windows の動きに必要なので、終わらせられないようにしています"));
    }
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, false, pid)
            .map_err(|_| "終わらせる権限がありません（管理者で開くと終わらせられることがあります）".to_string())?;
        let r = TerminateProcess(h, 1);
        let _ = CloseHandle(h);
        r.map_err(|e| format!("終わらせられませんでした: {e}"))
    }
}

pub fn open_location(path: &str) -> Result<(), String> {
    if path.is_empty() || !std::path::Path::new(path).exists() {
        return Err("ファイルの場所が分かりません".into());
    }
    std::process::Command::new("explorer.exe")
        .arg(format!("/select,{path}"))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_processes_and_finds_self() {
        let l = list().unwrap();
        assert!(l.len() > 10);
        let me = std::process::id();
        assert!(l.iter().any(|p| p.pid == me));
        assert!(l.iter().any(|p| p.pid == 4));
        // 2 回目は CPU の差が出せる (落ちない)
        std::thread::sleep(std::time::Duration::from_millis(100));
        let l2 = list().unwrap();
        assert!(l2.iter().all(|p| p.cpu >= 0.0 && p.cpu <= 100.0));
    }

    #[test]
    fn protects_system_processes() {
        assert!(kill(4, "System").is_err());
        assert!(kill(12345678, "csrss.exe").is_err());
        assert!(kill(std::process::id(), "x").is_err());
    }

    #[test]
    fn reads_own_command_line_and_description() {
        let d = detail(std::process::id());
        assert!(!d.path.is_empty());
        assert!(!d.command_line.is_empty());
    }
}
