//! タスク マネージャーの「パフォーマンス」と「温度」。
//! - CPU・メモリ・ディスク・ネットワーク・GPU のエンジンとメモリ: パフォーマンス カウンター (PDH)。英語名で登録するので、言語に関係なく動く
//! - GPU の温度・ファンの回転数・電力・メモリの速さ: D3DKMT (Windows のタスク マネージャーの「GPU 温度」と同じ元)
//! - GPU の名前と VRAM の大きさ: DXGI
//! - マザーボードの温度センサー (ACPI の熱ゾーン): パフォーマンス カウンター
//! どれも管理者の権限は要らない。速さは前に読んだときからの差なので、1 回目は 0。

#[allow(unused_imports)]
use crate::ssort::SSort;
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::Mutex;
use windows::core::PCWSTR;
use windows::Win32::Foundation::LUID;
use windows::Win32::System::Performance::*;

// ---------- PDH ----------
struct Pdh {
    q: isize,
    counters: Vec<(String, isize)>,
}
unsafe impl Send for Pdh {}

const COUNTERS: &[&str] = &[
    r"\Processor Information(*)\% Processor Utility",
    r"\Processor Information(_Total)\% Processor Performance",
    r"\Processor Information(_Total)\Processor Frequency",
    r"\Memory\Committed Bytes",
    r"\Memory\Commit Limit",
    r"\Memory\Cache Bytes",
    r"\Memory\Modified Page List Bytes",
    r"\Memory\Standby Cache Normal Priority Bytes",
    r"\Memory\Standby Cache Reserve Bytes",
    r"\Memory\Standby Cache Core Bytes",
    r"\Memory\Free & Zero Page List Bytes",
    r"\Memory\Pool Paged Bytes",
    r"\Memory\Pool Nonpaged Bytes",
    r"\Memory\Pages/sec",
    r"\PhysicalDisk(*)\% Idle Time",
    r"\PhysicalDisk(*)\Disk Read Bytes/sec",
    r"\PhysicalDisk(*)\Disk Write Bytes/sec",
    r"\PhysicalDisk(*)\Avg. Disk sec/Transfer",
    r"\Network Interface(*)\Bytes Received/sec",
    r"\Network Interface(*)\Bytes Sent/sec",
    r"\Network Interface(*)\Current Bandwidth",
    r"\GPU Engine(*)\Utilization Percentage",
    r"\GPU Adapter Memory(*)\Dedicated Usage",
    r"\GPU Adapter Memory(*)\Shared Usage",
    r"\GPU Process Memory(*)\Dedicated Usage",
    r"\Thermal Zone Information(*)\High Precision Temperature",
    r"\System\Processes",
    r"\System\Threads",
    r"\System\System Up Time",
    r"\Process(_Total)\Handle Count",
];

static PDH: Mutex<Option<Pdh>> = Mutex::new(None);

unsafe fn open_pdh() -> Option<Pdh> {
    let mut q = 0isize;
    if PdhOpenQueryW(PCWSTR::null(), 0, &mut q) != 0 {
        return None;
    }
    let mut counters = Vec::new();
    for c in COUNTERS {
        let w: Vec<u16> = c.encode_utf16().chain([0]).collect();
        let mut h = 0isize;
        // 無いカウンター (GPU の無い PC など) は飛ばす
        if PdhAddEnglishCounterW(q, PCWSTR(w.as_ptr()), 0, &mut h) == 0 {
            counters.push((c.to_string(), h));
        }
    }
    let _ = PdhCollectQueryData(q);
    Some(Pdh { q, counters })
}

/// 100% を超える値も切らずに読む (PDH_FMT_NOCAP100 = 0x8000)
fn fmt_double_nocap() -> PDH_FMT {
    PDH_FMT(PDH_FMT_DOUBLE.0 | 0x8000)
}

/// あるカウンターの値を、インスタンス名ごとに
unsafe fn values(p: &Pdh, name: &str) -> Vec<(String, f64)> {
    let Some((_, h)) = p.counters.iter().find(|(n, _)| n == name) else { return Vec::new() };
    let mut size = 0u32;
    let mut count = 0u32;
    let _ = PdhGetFormattedCounterArrayW(*h, fmt_double_nocap(), &mut size, &mut count, None);
    if size == 0 {
        return Vec::new();
    }
    let mut buf = vec![0u8; size as usize];
    let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
    if PdhGetFormattedCounterArrayW(*h, fmt_double_nocap(), &mut size, &mut count, Some(items)) != 0 {
        return Vec::new();
    }
    (0..count as usize)
        .filter_map(|i| {
            let it = &*items.add(i);
            Some((it.szName.to_string().ok()?, it.FmtValue.Anonymous.doubleValue))
        })
        .collect()
}

unsafe fn one(p: &Pdh, name: &str) -> f64 {
    values(p, name).first().map(|v| v.1).unwrap_or(0.0)
}

// ---------- GPU (DXGI と D3DKMT) ----------
#[repr(C)]
struct OpenFromLuid {
    luid: LUID,
    h_adapter: u32,
}
#[repr(C)]
struct QueryAdapterInfo {
    h_adapter: u32,
    kind: u32,
    data: *mut c_void,
    size: u32,
}
#[repr(C)]
struct CloseAdapter {
    h_adapter: u32,
}
/// D3DKMT_ADAPTER_PERFDATA
#[repr(C)]
#[derive(Default)]
struct AdapterPerfData {
    physical_adapter_index: u32,
    memory_frequency: u64,
    max_memory_frequency: u64,
    max_memory_frequency_oc: u64,
    memory_bandwidth: u64,
    pcie_bandwidth: u64,
    fan_rpm: u32,
    power: u32,
    temperature: u32,
    power_state_override: u8,
}
/// D3DKMT_ADAPTER_PERFDATACAPS
#[repr(C)]
#[derive(Default)]
struct AdapterPerfCaps {
    physical_adapter_index: u32,
    max_memory_bandwidth: u64,
    max_pcie_bandwidth: u64,
    max_fan_rpm: u32,
    temperature_max: u32,
    temperature_warning: u32,
}
const KMTQAITYPE_ADAPTERPERFDATA: u32 = 62;
const KMTQAITYPE_ADAPTERPERFDATA_CAPS: u32 = 63;

#[link(name = "gdi32")]
extern "system" {
    fn D3DKMTOpenAdapterFromLuid(p: *mut OpenFromLuid) -> i32;
    fn D3DKMTQueryAdapterInfo(p: *mut QueryAdapterInfo) -> i32;
    fn D3DKMTCloseAdapter(p: *mut CloseAdapter) -> i32;
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct GpuSensors {
    /// ℃ (取れないときは None)
    pub temperature: Option<f64>,
    pub temperature_max: Option<f64>,
    pub temperature_warning: Option<f64>,
    pub fan_rpm: Option<u32>,
    pub fan_rpm_max: Option<u32>,
    /// 電力 (最大に対する割合 %)
    pub power_pct: Option<f64>,
    /// メモリの速さ (MHz)
    pub memory_mhz: Option<f64>,
}

unsafe fn gpu_sensors(luid: LUID) -> GpuSensors {
    let mut s = GpuSensors::default();
    let mut open = OpenFromLuid { luid, h_adapter: 0 };
    if D3DKMTOpenAdapterFromLuid(&mut open) != 0 {
        return s;
    }
    let mut pd = AdapterPerfData::default();
    let mut q = QueryAdapterInfo {
        h_adapter: open.h_adapter,
        kind: KMTQAITYPE_ADAPTERPERFDATA,
        data: &mut pd as *mut _ as *mut c_void,
        size: std::mem::size_of::<AdapterPerfData>() as u32,
    };
    if D3DKMTQueryAdapterInfo(&mut q) == 0 {
        // 温度は 0.1 ℃ 単位、電力は 0.1 % 単位 (0 は「取れない」)
        if pd.temperature > 0 {
            s.temperature = Some(pd.temperature as f64 / 10.0);
        }
        if pd.fan_rpm > 0 {
            s.fan_rpm = Some(pd.fan_rpm);
        }
        if pd.power > 0 {
            s.power_pct = Some(pd.power as f64 / 10.0);
        }
        if pd.memory_frequency > 0 {
            s.memory_mhz = Some(pd.memory_frequency as f64 / 1e6);
        }
    }
    let mut caps = AdapterPerfCaps::default();
    let mut qc = QueryAdapterInfo {
        h_adapter: open.h_adapter,
        kind: KMTQAITYPE_ADAPTERPERFDATA_CAPS,
        data: &mut caps as *mut _ as *mut c_void,
        size: std::mem::size_of::<AdapterPerfCaps>() as u32,
    };
    if D3DKMTQueryAdapterInfo(&mut qc) == 0 {
        // ありえない値 (30 ℃ 未満など) を返すドライバーがあるので、その値は使わない
        if caps.temperature_max >= 300 {
            s.temperature_max = Some(caps.temperature_max as f64 / 10.0);
        }
        if caps.temperature_warning >= 300 {
            s.temperature_warning = Some(caps.temperature_warning as f64 / 10.0);
        }
        if caps.max_fan_rpm > 0 {
            s.fan_rpm_max = Some(caps.max_fan_rpm);
        }
    }
    let mut close = CloseAdapter { h_adapter: open.h_adapter };
    let _ = D3DKMTCloseAdapter(&mut close);
    s
}

struct Adapter {
    name: String,
    luid: LUID,
    dedicated_total: u64,
    shared_total: u64,
    software: bool,
}

unsafe fn adapters() -> Vec<Adapter> {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    let mut out = Vec::new();
    let Ok(f) = CreateDXGIFactory1::<IDXGIFactory1>() else { return out };
    let mut i = 0u32;
    while let Ok(a) = f.EnumAdapters1(i) {
        i += 1;
        let Ok(d) = a.GetDesc1() else { continue };
        let end = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
        out.push(Adapter {
            name: String::from_utf16_lossy(&d.Description[..end]),
            luid: d.AdapterLuid,
            dedicated_total: d.DedicatedVideoMemory as u64,
            shared_total: d.SharedSystemMemory as u64,
            software: (d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) != 0,
        });
    }
    out
}

fn luid_key(l: &LUID) -> String {
    format!("luid_0x{:08x}_0x{:08x}", l.HighPart as u32, l.LowPart)
}

// ---------- まとめ ----------
#[derive(Serialize, Clone, Debug, Default)]
pub struct CpuPerf {
    pub total: f64,
    pub cores: Vec<f64>,
    pub mhz: f64,
    pub base_mhz: f64,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct MemPerf {
    pub total: u64,
    pub available: u64,
    pub used: u64,
    pub committed: u64,
    pub commit_limit: u64,
    pub cached: u64,
    pub modified: u64,
    pub standby: u64,
    pub free: u64,
    pub paged_pool: u64,
    pub nonpaged_pool: u64,
    pub pages_per_sec: f64,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct DiskPerf {
    pub name: String,
    pub active: f64,
    pub read_bps: f64,
    pub write_bps: f64,
    pub response_ms: f64,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct NetPerf {
    pub name: String,
    pub recv_bps: f64,
    pub sent_bps: f64,
    pub bandwidth_bps: f64,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct GpuEngine {
    pub name: String,
    pub util: f64,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct GpuPerf {
    pub name: String,
    pub util: f64,
    pub engines: Vec<GpuEngine>,
    pub dedicated_used: u64,
    pub dedicated_total: u64,
    pub shared_used: u64,
    pub shared_total: u64,
    pub sensors: GpuSensors,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct Thermal {
    pub name: String,
    pub celsius: f64,
}
#[derive(Serialize, Clone, Debug, Default)]
pub struct Perf {
    pub cpu: CpuPerf,
    pub memory: MemPerf,
    pub disks: Vec<DiskPerf>,
    pub nets: Vec<NetPerf>,
    pub gpus: Vec<GpuPerf>,
    pub thermal: Vec<Thermal>,
    pub processes: u64,
    pub threads: u64,
    pub handles: u64,
    pub uptime_sec: f64,
    /// PID → (GPU の割合, いちばん使っているエンジン, GPU 専用メモリ)
    #[serde(skip)]
    pub proc_gpu: HashMap<u32, (f64, String, u64)>,
}

fn engine_label(t: &str) -> String {
    match t.to_ascii_lowercase().as_str() {
        "3d" => "3D".into(),
        "copy" => "コピー".into(),
        "videodecode" => "動画の再生 (デコード)".into(),
        "videoencode" => "動画の書き出し (エンコード)".into(),
        "videoprocessing" => "動画の処理".into(),
        "compute" | "compute_0" | "compute_1" => "計算 (Compute)".into(),
        "legacyoverlay" | "overlay" => "オーバーレイ".into(),
        other => other.to_string(),
    }
}

/// "pid_1234_luid_0x00000000_0x0000D1C7_phys_0_eng_0_engtype_3D" を分ける
fn parse_engine(inst: &str) -> Option<(u32, String, String, String)> {
    let l = inst.to_ascii_lowercase();
    let pid = l.strip_prefix("pid_")?.split('_').next()?.parse().ok()?;
    let li = l.find("luid_")?;
    let luid: String = l[li..].split("_phys").next()?.to_string();
    let eng = l.split("_eng_").nth(1)?.split('_').next()?.to_string();
    let typ = inst.rsplit("engtype_").next()?.to_string();
    Some((pid, luid, eng, typ))
}

/// バックグラウンド温度監視用: PDH を使わず DXGI + D3DKMT だけで GPU 温度だけ超軽量に読む
pub fn read_gpu_temps_only() -> Vec<(String, f64)> {
    let mut out = Vec::new();
    unsafe {
        for a in adapters().into_iter().filter(|a| !a.software) {
            let s = gpu_sensors(a.luid);
            if let Some(t) = s.temperature {
                if !out.iter().any(|(n, _)| n == &a.name) {
                    out.push((a.name, t));
                }
            }
        }
    }
    out
}

pub fn read() -> Result<Perf, String> {
    read_inner(true)
}

/// ホーム・HUD・パフォーマンス画面用: プロセス別 GPU 集計を省いた軽量版
pub fn read_perf_only() -> Result<Perf, String> {
    read_inner(false)
}

fn read_inner(need_proc_gpu: bool) -> Result<Perf, String> {
    let mut g = PDH.lock().map_err(|e| e.to_string())?;
    unsafe {
        if g.is_none() {
            *g = open_pdh();
        }
        let Some(p) = g.as_ref() else { return Err("パフォーマンス カウンターを開けませんでした".into()) };
        if PdhCollectQueryData(p.q) != 0 {
            return Err("読めませんでした".into());
        }
        let mut perf = Perf::default();

        // CPU: "_Total" と "0,_Total" は合計、"0,3" のような物がコア
        let util = values(p, r"\Processor Information(*)\% Processor Utility");
        perf.cpu.total = util.iter().find(|(n, _)| n == "_Total").map(|v| v.1).unwrap_or(0.0).min(100.0);
        let mut cores: Vec<(u32, u32, f64)> = util
            .iter()
            .filter(|(n, _)| !n.contains("_Total"))
            .filter_map(|(n, v)| {
                let (a, b) = n.split_once(',')?;
                Some((a.parse().ok()?, b.parse().ok()?, v.min(100.0)))
            })
            .collect();
        cores.ssort_by_key(|c| (c.0, c.1));
        perf.cpu.cores = cores.into_iter().map(|c| c.2).collect();
        perf.cpu.base_mhz = one(p, r"\Processor Information(_Total)\Processor Frequency");
        perf.cpu.mhz = perf.cpu.base_mhz * one(p, r"\Processor Information(_Total)\% Processor Performance") / 100.0;

        // メモリ
        {
            use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
            let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
            let _ = GlobalMemoryStatusEx(&mut m);
            perf.memory.total = m.ullTotalPhys;
            perf.memory.available = m.ullAvailPhys;
            perf.memory.used = m.ullTotalPhys.saturating_sub(m.ullAvailPhys);
        }
        let b = |n: &str| one(p, n) as u64;
        perf.memory.committed = b(r"\Memory\Committed Bytes");
        perf.memory.commit_limit = b(r"\Memory\Commit Limit");
        perf.memory.cached = b(r"\Memory\Cache Bytes");
        perf.memory.modified = b(r"\Memory\Modified Page List Bytes");
        perf.memory.standby = b(r"\Memory\Standby Cache Normal Priority Bytes")
            + b(r"\Memory\Standby Cache Reserve Bytes")
            + b(r"\Memory\Standby Cache Core Bytes");
        perf.memory.free = b(r"\Memory\Free & Zero Page List Bytes");
        perf.memory.paged_pool = b(r"\Memory\Pool Paged Bytes");
        perf.memory.nonpaged_pool = b(r"\Memory\Pool Nonpaged Bytes");
        perf.memory.pages_per_sec = one(p, r"\Memory\Pages/sec");

        // ディスク
        let idle = values(p, r"\PhysicalDisk(*)\% Idle Time");
        let rd = values(p, r"\PhysicalDisk(*)\Disk Read Bytes/sec");
        let wr = values(p, r"\PhysicalDisk(*)\Disk Write Bytes/sec");
        let rt = values(p, r"\PhysicalDisk(*)\Avg. Disk sec/Transfer");
        let get = |v: &Vec<(String, f64)>, n: &str| v.iter().find(|x| x.0 == n).map(|x| x.1).unwrap_or(0.0);
        for (n, i) in idle.iter().filter(|x| x.0 != "_Total") {
            perf.disks.push(DiskPerf {
                name: n.clone(),
                active: (100.0 - i).clamp(0.0, 100.0),
                read_bps: get(&rd, n),
                write_bps: get(&wr, n),
                response_ms: get(&rt, n) * 1000.0,
            });
        }
        perf.disks.ssort_by(|a, b| a.name.cmp(&b.name));

        // ネットワーク (使っていない仮想のアダプターは、帯域が 0 なので外す)
        let rx = values(p, r"\Network Interface(*)\Bytes Received/sec");
        let tx = values(p, r"\Network Interface(*)\Bytes Sent/sec");
        let bw = values(p, r"\Network Interface(*)\Current Bandwidth");
        for (n, r) in &rx {
            let band = get(&bw, n);
            if band <= 0.0 {
                continue;
            }
            perf.nets.push(NetPerf { name: n.clone(), recv_bps: *r, sent_bps: get(&tx, n), bandwidth_bps: band });
        }

        // GPU: エンジンごとに全プロセスを足し、いちばん高いエンジンを GPU の使用率にする (Windows と同じ考え方)
        let eng = values(p, r"\GPU Engine(*)\Utilization Percentage");
        let mut by_engine: HashMap<(String, String), (String, f64)> = HashMap::new();
        let mut proc_eng: HashMap<(u32, String), f64> = HashMap::new();
        for (inst, v) in &eng {
            let Some((pid, luid, e, typ)) = parse_engine(inst) else { continue };
            let ent = by_engine.entry((luid, e)).or_insert((typ.clone(), 0.0));
            ent.1 += v;
            if need_proc_gpu {
                *proc_eng.entry((pid, typ)).or_insert(0.0) += v;
            }
        }
        if need_proc_gpu {
            for ((pid, typ), v) in proc_eng {
                let ent = perf.proc_gpu.entry(pid).or_insert((0.0, String::new(), 0));
                if v > ent.0 {
                    ent.0 = v.min(100.0);
                    ent.1 = engine_label(&typ);
                }
            }
            for (inst, v) in values(p, r"\GPU Process Memory(*)\Dedicated Usage") {
                if let Some(pid) = inst.to_ascii_lowercase().strip_prefix("pid_").and_then(|s| s.split('_').next()).and_then(|s| s.parse::<u32>().ok()) {
                    perf.proc_gpu.entry(pid).or_insert((0.0, String::new(), 0)).2 += v as u64;
                }
            }
        }
        let ded = values(p, r"\GPU Adapter Memory(*)\Dedicated Usage");
        let sha = values(p, r"\GPU Adapter Memory(*)\Shared Usage");
        for a in adapters().into_iter().filter(|a| !a.software) {
            let key = luid_key(&a.luid);
            let mut engines: HashMap<String, f64> = HashMap::new();
            for ((luid, _), (typ, v)) in &by_engine {
                if luid.eq_ignore_ascii_case(&key) {
                    let e = engines.entry(engine_label(typ)).or_insert(0.0);
                    *e = e.max(v.min(100.0));
                }
            }
            let mut engines: Vec<GpuEngine> = engines.into_iter().map(|(name, util)| GpuEngine { name, util }).collect();
            engines.ssort_by(|x, y| y.util.partial_cmp(&x.util).unwrap_or(std::cmp::Ordering::Equal));
            let sum = |v: &Vec<(String, f64)>| v.iter().filter(|x| x.0.to_ascii_lowercase().starts_with(&key)).map(|x| x.1).sum::<f64>() as u64;
            perf.gpus.push(GpuPerf {
                util: engines.first().map(|e| e.util).unwrap_or(0.0),
                engines,
                dedicated_used: sum(&ded),
                dedicated_total: a.dedicated_total,
                shared_used: sum(&sha),
                shared_total: a.shared_total,
                sensors: gpu_sensors(a.luid),
                name: a.name,
            });
        }

        // 仮想の画面アダプター (Parsec など) があると、同じ GPU が何回も数えられる。
        // 名前と VRAM が同じ物は 1 つにまとめ、いちばん使われている物を残す
        let mut merged: Vec<GpuPerf> = Vec::new();
        for g in std::mem::take(&mut perf.gpus) {
            if let Some(m) = merged.iter_mut().find(|m| m.name == g.name && m.dedicated_total == g.dedicated_total) {
                if g.util + g.dedicated_used as f64 > m.util + m.dedicated_used as f64 {
                    *m = g;
                }
            } else {
                merged.push(g);
            }
        }
        perf.gpus = merged;

        // ACPI の熱ゾーン (0.1 ケルビン単位)
        for (n, v) in values(p, r"\Thermal Zone Information(*)\High Precision Temperature") {
            if v > 0.0 {
                perf.thermal.push(Thermal { name: n, celsius: v / 10.0 - 273.15 });
            }
        }

        perf.processes = one(p, r"\System\Processes") as u64;
        perf.threads = one(p, r"\System\Threads") as u64;
        perf.handles = one(p, r"\Process(_Total)\Handle Count") as u64;
        perf.uptime_sec = one(p, r"\System\System Up Time");
        Ok(perf)
    }
}

/// LibreHardwareMonitor (または OpenHardwareMonitor) が動いていれば、そのセンサーを全部読む (CPU の温度・電圧・ファンなど)。
/// これらのツールが無いと CPU の温度は Windows からは取れない
#[derive(Serialize, Clone, Debug)]
pub struct HwSensor {
    pub source: String,
    pub hardware: String,
    pub kind: String,
    pub name: String,
    pub value: f64,
}

pub fn hw_sensors() -> Vec<HwSensor> {
    use std::os::windows::process::CommandExt;
    let script = r#"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
foreach ($ns in 'root\LibreHardwareMonitor', 'root\OpenHardwareMonitor') {
  $hw = @{}
  Get-CimInstance -Namespace $ns -ClassName Hardware | ForEach-Object { $hw[[string]$_.Identifier] = [string]$_.Name }
  Get-CimInstance -Namespace $ns -ClassName Sensor | ForEach-Object {
    $out += [pscustomobject]@{ source = ($ns -split '\\')[-1]; hardware = [string]$hw[[string]$_.Parent]; kind = [string]$_.SensorType; name = [string]$_.Name; value = [double]$_.Value }
  }
}
@($out) | ConvertTo-Json -Compress
"#;
    let out = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(0x0800_0000)
        .output();
    let Ok(out) = out else { return Vec::new() };
    let s = String::from_utf8_lossy(&out.stdout);
    let s = s.trim().trim_start_matches('\u{feff}');
    #[derive(serde::Deserialize)]
    struct Raw {
        source: String,
        hardware: String,
        kind: String,
        name: String,
        value: f64,
    }
    let parsed: Vec<Raw> = if s.starts_with('{') {
        serde_json::from_str::<Raw>(s).map(|r| vec![r]).unwrap_or_default()
    } else {
        serde_json::from_str(s).unwrap_or_default()
    };
    parsed
        .into_iter()
        .map(|r| HwSensor { source: r.source, hardware: r.hardware, kind: r.kind, name: r.name, value: r.value })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gpu_engine_instance() {
        let (pid, luid, eng, typ) = parse_engine("pid_1234_luid_0x00000000_0x0000D1C7_phys_0_eng_3_engtype_VideoDecode").unwrap();
        assert_eq!(pid, 1234);
        assert_eq!(luid, "luid_0x00000000_0x0000d1c7");
        assert_eq!(eng, "3");
        assert_eq!(typ, "VideoDecode");
        assert_eq!(engine_label(&typ), "動画の再生 (デコード)");
    }

    #[test]
    fn luid_key_matches_counter_format() {
        let l = LUID { LowPart: 0xD1C7, HighPart: 0 };
        assert_eq!(luid_key(&l), "luid_0x00000000_0x0000d1c7");
    }

    #[test]
    fn reads_perf_twice() {
        let _ = read().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let p = read().unwrap();
        assert!(p.memory.total > 0);
        assert!(!p.cpu.cores.is_empty());
        assert!(p.cpu.total >= 0.0 && p.cpu.total <= 100.0);
    }
}
