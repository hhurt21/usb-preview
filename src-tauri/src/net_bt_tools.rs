//! ネットワーク診断・Ping・Bluetooth バッテリー残量・winget アプリ更新チェック。

use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::process::Command;

const NO_WINDOW: u32 = 0x0800_0000;

// ---------- Ping 1 回計測 ----------
#[derive(Serialize, Clone, Debug)]
pub struct PingResult {
    pub host: String,
    pub ok: bool,
    pub ms: Option<f64>,
    pub detail: String,
}

pub fn ping_once(host: &str) -> PingResult {
    let h = host.trim();
    let target = if h.is_empty() { "1.1.1.1" } else { h };
    // ホスト名の簡易サニタイズ (コマンドインジェクション防止)
    if !target.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':')) {
        return PingResult { host: target.into(), ok: false, ms: None, detail: "ホスト名に使えない文字があります".into() };
    }
    let out = Command::new("ping.exe")
        .args(["-n", "1", "-w", "1500", target])
        .creation_flags(NO_WINDOW)
        .output();
    let Ok(out) = out else {
        return PingResult { host: target.into(), ok: false, ms: None, detail: "ping を実行できませんでした".into() };
    };
    let text = String::from_utf8_lossy(&out.stdout);
    // 日本語 ("時間=12ms" / "時間<1ms")・英語 ("time=12ms" / "time<1ms") 両対応
    for tok in text.split_whitespace() {
        let low = tok.to_ascii_lowercase();
        if let Some(rest) = low.strip_prefix("time=").or_else(|| low.strip_prefix("time<")).or_else(|| tok.strip_prefix("時間=")).or_else(|| tok.strip_prefix("時間<")) {
            let num = rest.trim_end_matches("ms");
            if let Ok(v) = num.parse::<f64>() {
                return PingResult { host: target.into(), ok: true, ms: Some(v), detail: format!("{v:.0} ms") };
            }
        }
    }
    if out.status.success() {
        return PingResult { host: target.into(), ok: true, ms: Some(1.0), detail: "応答あり".into() };
    }
    PingResult { host: target.into(), ok: false, ms: None, detail: "タイムアウト / 到達不能".into() }
}

// ---------- ネットワーク診断情報 ＆ DNS キャッシュクリア ----------
#[derive(Serialize, Clone, Debug)]
pub struct NetDiagInfo {
    pub local_ips: Vec<String>,
    pub gateways: Vec<String>,
    pub dns_servers: Vec<String>,
    pub wifi_signal: Option<String>,
}

pub fn get_net_diag() -> Result<NetDiagInfo, String> {
    let script = r#"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$cfgs = @(Get-NetIPConfiguration | Where-Object { $_.IPv4Address -or $_.IPv4DefaultGateway })
$ips = @($cfgs | ForEach-Object { $_.IPv4Address.IPAddress } | Where-Object { $_ } | Select-Object -Unique)
$gws = @($cfgs | ForEach-Object { $_.IPv4DefaultGateway.NextHop } | Where-Object { $_ } | Select-Object -Unique)
$dns = @($cfgs | ForEach-Object { $_.DNSServer.ServerAddresses } | Where-Object { $_ -and $_ -notmatch '^fec0' } | Select-Object -Unique)
$wifi = ''
$nl = (netsh wlan show interfaces 2>$null) -join "`n"
if ($nl -match 'Signal|シグナル\s*:\s*(\d+%)') { $wifi = $Matches[1] }
elseif ($nl -match '(\d+%)') { $wifi = $Matches[1] }
[pscustomobject]@{ local_ips = $ips; gateways = $gws; dns_servers = $dns; wifi_signal = if($wifi){$wifi}else{$null} } | ConvertTo-Json -Compress
"#;
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    let s = String::from_utf8_lossy(&out.stdout).trim().trim_start_matches('\u{feff}').to_string();
    #[derive(serde::Deserialize, Default)]
    struct Raw {
        #[serde(default)]
        local_ips: Vec<String>,
        #[serde(default)]
        gateways: Vec<String>,
        #[serde(default)]
        dns_servers: Vec<String>,
        wifi_signal: Option<String>,
    }
    let r: Raw = serde_json::from_str(&s).unwrap_or_default();
    Ok(NetDiagInfo { local_ips: r.local_ips, gateways: r.gateways, dns_servers: r.dns_servers, wifi_signal: r.wifi_signal })
}

pub fn flush_dns() -> Result<String, String> {
    let out = Command::new("ipconfig.exe")
        .arg("/flushdns")
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok("DNS キャッシュをクリアしました".into())
    } else {
        Err("DNS キャッシュのクリアに失敗しました".into())
    }
}

// ---------- Bluetooth 機器のバッテリー残量 ----------
#[derive(Serialize, Clone, Debug)]
pub struct BtBattery {
    pub name: String,
    pub battery: u8,
    pub instance_id: String,
}

pub fn get_bt_batteries() -> Vec<BtBattery> {
    let script = r#"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$key = '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'
$out = @()
$devs = @(Get-PnpDevice -Class Bluetooth -Status OK) + @(Get-PnpDevice -Class System -Status OK | Where-Object { $_.InstanceId -like 'BTHENUM\*' -or $_.InstanceId -like 'BTHLE*' })
$seen = @{}
foreach ($d in $devs) {
  $p = Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName $key -ErrorAction SilentlyContinue
  if ($p -and $p.Data -ne $null) {
    $v = [int]$p.Data
    if ($v -ge 0 -and $v -le 100) {
      $nm = ([string]$d.FriendlyName -replace ' バッテリー.*$','').Trim()
      if (-not $nm) { $nm = [string]$d.InstanceId }
      if (-not $seen.ContainsKey($nm)) {
        $seen[$nm] = $true
        $out += [pscustomobject]@{ name = $nm; battery = $v; instance_id = [string]$d.InstanceId }
      }
    }
  }
}
@($out) | ConvertTo-Json -Compress
"#;
    let Ok(out) = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    let s = String::from_utf8_lossy(&out.stdout).trim().trim_start_matches('\u{feff}').to_string();
    if s.is_empty() || s == "null" {
        return Vec::new();
    }
    #[derive(serde::Deserialize)]
    struct Raw {
        name: String,
        battery: u8,
        instance_id: String,
    }
    let list: Vec<Raw> = if s.starts_with('{') {
        serde_json::from_str::<Raw>(&s).map(|x| vec![x]).unwrap_or_default()
    } else {
        serde_json::from_str(&s).unwrap_or_default()
    };
    list.into_iter().map(|r| BtBattery { name: r.name, battery: r.battery, instance_id: r.instance_id }).collect()
}

// ---------- winget アプリ更新チェック ＆ 更新 ----------
#[derive(Serialize, Clone, Debug)]
pub struct WingetApp {
    pub name: String,
    pub id: String,
    pub version: String,
    pub available: String,
}

pub fn check_winget_upgrades() -> Result<Vec<WingetApp>, String> {
    let out = Command::new("winget.exe")
        .args(["upgrade", "--accept-source-agreements", "--disable-interactivity"])
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|_| "winget が見つかりませんでした（Microsoft Store から「アプリ インストーラー」を入れると使えます）".to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut apps = Vec::new();
    let mut in_table = false;
    for line in text.lines() {
        let tr = line.trim();
        if tr.starts_with("---") && tr.chars().all(|c| c == '-') {
            in_table = true;
            continue;
        }
        if !in_table || tr.is_empty() {
            continue;
        }
        if tr.contains("アップグレード") || tr.contains("upgrades available") || tr.starts_with("次のパッケージ") {
            break;
        }
        // 2 つ以上の連続スペースで列分割
        let cols: Vec<&str> = tr.split("  ").map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        if cols.len() >= 4 {
            let id = cols[cols.len() - 4];
            let ver = cols[cols.len() - 3];
            let avail = cols[cols.len() - 2];
            let name = cols[..cols.len() - 4].join(" ");
            let (name, id, ver, avail) = if name.is_empty() {
                (cols[0].to_string(), cols[1].to_string(), cols[2].to_string(), cols[3].to_string())
            } else {
                (name, id.to_string(), ver.to_string(), avail.to_string())
            };
            if id.contains('.') && !ver.is_empty() && !avail.is_empty() {
                apps.push(WingetApp { name, id, version: ver, available: avail });
            }
        }
    }
    Ok(apps)
}

pub fn run_winget_upgrade(id: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new("winget.exe");
    cmd.args(["upgrade", "--accept-package-agreements", "--accept-source-agreements", "--silent"]);
    if let Some(pkg) = id {
        let p = pkg.trim();
        if p.is_empty() || !p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) {
            return Err("不正なパッケージ ID です".into());
        }
        cmd.args(["--id", p, "--exact"]);
    } else {
        cmd.arg("--all");
    }
    let out = cmd.creation_flags(NO_WINDOW).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(match id {
            Some(p) => format!("{p} を更新しました"),
            None => "更新可能なアプリを一括更新しました".into(),
        })
    } else {
        let err = String::from_utf8_lossy(&out.stdout);
        let tail = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("一部更新できないアプリがありました");
        Err(format!("更新完了せず: {tail}"))
    }
}
