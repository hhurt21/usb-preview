//! Discord 文字入力修復・TextInputHost リフレッシュ・有線LAN & USB/PCIe 省電力最適化。

use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const NO_WINDOW: u32 = 0x0800_0000;

fn run_ps(script: &str) -> Result<String, String> {
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script])
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| format!("PowerShell 起動失敗: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() {
        Ok(stdout)
    } else if !stderr.is_empty() {
        Err(stderr)
    } else {
        Err(format!("終了コード {:?}", out.status.code()))
    }
}

fn run_ps_elevated_if_needed(script_body: &str, tag: &str) -> Result<String, String> {
    let dir = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("usb-watch");
    let _ = std::fs::create_dir_all(&dir);
    let ps_path = dir.join(format!("{tag}.ps1"));
    let log_path = dir.join(format!("{tag}_result.txt"));
    let _ = std::fs::remove_file(&log_path);

    let full_script = format!(
        "$ErrorActionPreference = 'Stop'\n$LogPath = '{}'\ntry {{\n{}\n  'OK' | Set-Content -LiteralPath $LogPath -Encoding UTF8\n}} catch {{\n  (\"ERR: \" + $_.Exception.Message) | Set-Content -LiteralPath $LogPath -Encoding UTF8\n  exit 1\n}}\n",
        log_path.display().to_string().replace('\'', "''"),
        script_body
    );
    std::fs::write(&ps_path, full_script.as_bytes()).map_err(|e| format!("スクリプト保存失敗: {e}"))?;

    let is_admin = crate::is_admin();
    if is_admin {
        run_ps(&format!("& '{}'", ps_path.display().to_string().replace('\'', "''")))?;
    } else {
        let launch = format!(
            "$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','{}'; exit $p.ExitCode",
            ps_path.display().to_string().replace('\'', "''")
        );
        run_ps(&launch).map_err(|e| format!("管理者権限での実行がキャンセルされたか失敗しました: {e}"))?;
    }

    let res = std::fs::read_to_string(&log_path).unwrap_or_default();
    let trimmed = res.trim().to_string();
    if let Some(err) = trimmed.strip_prefix("ERR:") {
        Err(err.trim().to_string())
    } else {
        Ok("適用しました".into())
    }
}

// ---------- Discord 修復 & TextInputHost ----------
#[derive(Serialize, Clone, Debug)]
pub struct DiscordVariantStatus {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub running: bool,
    pub hw_accel: Option<bool>,
}

fn find_discord_exe(variant: &str) -> Option<PathBuf> {
    let (folder, exe_name) = match variant {
        "discord" => ("Discord", "Discord.exe"),
        "discordcanary" => ("DiscordCanary", "DiscordCanary.exe"),
        "discordptb" => ("DiscordPTB", "DiscordPTB.exe"),
        _ => return None,
    };

    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        roots.push(PathBuf::from(local).join(folder));
    }
    if let Ok(progdata) = std::env::var("ProgramData") {
        if let Ok(user) = std::env::var("USERNAME") {
            roots.push(PathBuf::from(progdata).join(user).join(folder));
        }
    }

    for root in roots {
        if !root.is_dir() {
            continue;
        }
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(entries) = std::fs::read_dir(&root) {
            for ent in entries.flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                if name.starts_with("phoenix-") || name.starts_with("app-") {
                    let exe = ent.path().join(exe_name);
                    if exe.is_file() {
                        candidates.push(exe);
                    }
                }
            }
        }
        candidates.sort();
        if let Some(last) = candidates.pop() {
            return Some(last);
        }
    }
    None
}

pub fn get_discord_status() -> Vec<DiscordVariantStatus> {
    let variants = [
        ("discord", "Discord (通常版)", "Discord.exe"),
        ("discordcanary", "Discord Canary", "DiscordCanary.exe"),
        ("discordptb", "Discord PTB", "DiscordPTB.exe"),
    ];
    let appdata = std::env::var("APPDATA").unwrap_or_default();
    let running_list = run_ps("Get-Process | Where-Object { $_.Name -like 'Discord*' } | Select-Object -ExpandProperty Name")
        .unwrap_or_default()
        .to_ascii_lowercase();

    variants
        .iter()
        .map(|(id, label, exe)| {
            let dir = Path::new(&appdata).join(id);
            let settings_path = dir.join("settings.json");
            let installed = dir.is_dir() || find_discord_exe(id).is_some();
            let hw_accel = std::fs::read_to_string(&settings_path)
                .ok()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                .and_then(|v| v.get("enableHardwareAcceleration").and_then(|b| b.as_bool()));
            let proc_base = exe.trim_end_matches(".exe").to_ascii_lowercase();
            let running = running_list.lines().any(|l| l.trim() == proc_base);
            DiscordVariantStatus {
                id: (*id).into(),
                label: (*label).into(),
                installed,
                running,
                hw_accel,
            }
        })
        .collect()
}

pub fn refresh_text_input_host() -> Result<String, String> {
    run_ps("Stop-Process -Name 'TextInputHost' -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 800")?;
    Ok("TextInputHost を再起動しました（Discord は閉じずにそのまま使えます）".into())
}

pub fn fix_discord_input(variant: &str, clear_cache: bool) -> Result<String, String> {
    let (proc_pattern, label) = match variant {
        "discord" => ("$_.Name -eq 'Discord' -or $_.Name -like 'Discord Helper*'", "Discord (通常版)"),
        "discordcanary" => ("$_.Name -like 'DiscordCanary*' -or $_.Name -like 'Discord Canary*'", "Discord Canary"),
        "discordptb" => ("$_.Name -like 'DiscordPTB*' -or $_.Name -like 'Discord PTB*'", "Discord PTB"),
        _ => return Err("不明な Discord 種類です".into()),
    };

    let appdata = std::env::var("APPDATA").map_err(|_| "APPDATA が見つかりません".to_string())?;
    let roaming_dir = PathBuf::from(appdata).join(variant);
    if !roaming_dir.is_dir() {
        return Err(format!("{label} の設定フォルダが見つかりません"));
    }

    // 対象バージョンだけ終了（他バージョンは絶対に触らない）
    let stop_cmd = format!(
        "Get-Process | Where-Object {{ {proc_pattern} }} | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2"
    );
    let _ = run_ps(&stop_cmd);

    // settings.json バックアップ + enableHardwareAcceleration = true
    let settings_path = roaming_dir.join("settings.json");
    if settings_path.is_file() {
        let bak_path = roaming_dir.join("settings.json.bak");
        if !bak_path.exists() {
            let _ = std::fs::copy(&settings_path, &bak_path);
        }
        let raw = std::fs::read_to_string(&settings_path).map_err(|e| format!("設定読込失敗: {e}"))?;
        let mut val: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("JSON 解析失敗: {e}"))?;
        if let Some(obj) = val.as_object_mut() {
            obj.insert("enableHardwareAcceleration".into(), serde_json::Value::Bool(true));
        }
        let pretty = serde_json::to_string_pretty(&val).map_err(|e| format!("JSON 生成失敗: {e}"))?;
        std::fs::write(&settings_path, pretty.as_bytes()).map_err(|e| format!("設定保存失敗: {e}"))?;
    }

    // 安全なキャッシュのみ削除（ログイン・設定は保持）
    let mut cleared_cnt = 0usize;
    if clear_cache {
        for dir_name in [
            "Cache",
            "Code Cache",
            "GPUCache",
            "DawnGraphiteCache",
            "DawnWebGPUCache",
            "GrShaderCache",
            "ShaderCache",
        ] {
            let p = roaming_dir.join(dir_name);
            if p.is_dir() && std::fs::remove_dir_all(&p).is_ok() {
                cleared_cnt += 1;
            }
        }
    }

    // 再起動
    let relaunched = if let Some(exe) = find_discord_exe(variant) {
        Command::new(exe)
            .creation_flags(NO_WINDOW)
            .spawn()
            .is_ok()
    } else {
        false
    };

    Ok(format!(
        "{label} を修復しました（ハードウェアアクセラレーション ON{} / 再起動{}）",
        if clear_cache { format!(" / キャッシュ {cleared_cnt} 件削除") } else { String::new() },
        if relaunched { "済み" } else { "は手動で行ってください" }
    ))
}

// ---------- 有線LAN & USB/PCIe 省電力 最適化 ----------
#[derive(Serialize, Clone, Debug)]
pub struct TuneStatus {
    pub nic_name: String,
    pub link_speed: String,
    pub speed_duplex: String,
    pub usb_suspend_ac: Option<u32>,
    pub pcie_aspm_ac: Option<u32>,
}

pub fn get_tune_status() -> Result<TuneStatus, String> {
    let script = r#"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$nic = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and $_.Virtual -eq $false -and $_.InterfaceDescription -notmatch 'Bluetooth|VPN|VMware' } | Select-Object -First 1
$sd = if ($nic) { (Get-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword '*SpeedDuplex' -ErrorAction SilentlyContinue).DisplayValue } else { '' }
function Get-AcIdx($sub, $set) {
  $o = & powercfg /q SCHEME_CURRENT $sub $set 2>$null
  foreach ($l in $o) { if ($l -match '\bAC\b.*0x([0-9a-fA-F]+)') { return [Convert]::ToInt32($Matches[1], 16) } }
  return $null
}
[PSCustomObject]@{
  nic_name = if ($nic) { $nic.Name } else { '' }
  link_speed = if ($nic) { $nic.LinkSpeed } else { '' }
  speed_duplex = [string]$sd
  usb_suspend_ac = Get-AcIdx '2a737441-1930-4402-8d77-b2bebba308a3' '48e6b7a6-50f5-4782-a5d4-53bb8f07e226'
  pcie_aspm_ac = Get-AcIdx '501a4d13-42af-4429-9fd1-a8218c268e20' 'ee12f906-d277-404b-b6da-e5fa1a576df5'
} | ConvertTo-Json -Compress
"#;
    let raw = run_ps(script)?;
    let v: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("状態解析失敗: {e}"))?;
    Ok(TuneStatus {
        nic_name: v.get("nic_name").and_then(|x| x.as_str()).unwrap_or("").into(),
        link_speed: v.get("link_speed").and_then(|x| x.as_str()).unwrap_or("").into(),
        speed_duplex: v.get("speed_duplex").and_then(|x| x.as_str()).unwrap_or("").into(),
        usb_suspend_ac: v.get("usb_suspend_ac").and_then(|x| x.as_u64()).map(|n| n as u32),
        pcie_aspm_ac: v.get("pcie_aspm_ac").and_then(|x| x.as_u64()).map(|n| n as u32),
    })
}

pub fn apply_nic_optimize() -> Result<String, String> {
    let body = r#"
$nic = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and $_.Virtual -eq $false -and $_.InterfaceDescription -notmatch 'Bluetooth|VPN|VMware' } | Select-Object -First 1
if (-not $nic) { throw '有効な有線 LAN アダプターが見つかりません' }
$dir = Join-Path $env:LOCALAPPDATA 'usb-watch'
$bak = Join-Path $dir 'nic_backup.json'
if (-not (Test-Path -LiteralPath $bak)) {
  Get-NetAdapterAdvancedProperty -Name $nic.Name | Select-Object DisplayName, RegistryKeyword, DisplayValue, RegistryValue |
    ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $bak -Encoding UTF8
}
$targets = [ordered]@{
  '*SpeedDuplex' = '0'
  '*IPChecksumOffloadIPv4' = '3'
  '*TCPChecksumOffloadIPv4' = '3'
  '*TCPChecksumOffloadIPv6' = '3'
  '*UDPChecksumOffloadIPv4' = '3'
  '*UDPChecksumOffloadIPv6' = '3'
  '*LsoV2IPv4' = '1'
  '*LsoV2IPv6' = '1'
  '*ReceiveBuffers' = '1024'
  '*TransmitBuffers' = '1024'
  '*FlowControl' = '3'
}
foreach ($kv in $targets.GetEnumerator()) {
  Set-NetAdapterAdvancedProperty -Name $nic.Name -RegistryKeyword $kv.Key -RegistryValue $kv.Value -NoRestart -ErrorAction SilentlyContinue
}
Restart-NetAdapter -Name $nic.Name
"#;
    run_ps_elevated_if_needed(body, "nic_opt")?;
    Ok("有線 LAN をオートネゴシエーション＋オフロード最適化しました".into())
}

pub fn apply_usb_pcie_power_off() -> Result<String, String> {
    let body = r#"
$subUsb = '2a737441-1930-4402-8d77-b2bebba308a3'
$setUsb = '48e6b7a6-50f5-4782-a5d4-53bb8f07e226'
$subPcie = '501a4d13-42af-4429-9fd1-a8218c268e20'
$setPcie = 'ee12f906-d277-404b-b6da-e5fa1a576df5'
& powercfg /setacvalueindex SCHEME_CURRENT $subUsb $setUsb 0
& powercfg /setdcvalueindex SCHEME_CURRENT $subUsb $setUsb 0
& powercfg /setacvalueindex SCHEME_CURRENT $subPcie $setPcie 0
& powercfg /setdcvalueindex SCHEME_CURRENT $subPcie $setPcie 0
& powercfg /setactive SCHEME_CURRENT
$devs = @(Get-CimInstance -Namespace root/wmi -ClassName MSPower_DeviceEnable -ErrorAction SilentlyContinue |
  Where-Object { $_.InstanceName -match '^(USB\\|HID\\|BTH|PCI\\VEN_1022&DEV_149C)' -and $_.Enable -eq $true })
foreach ($d in $devs) {
  try { Set-CimInstance -InputObject $d -Property @{ Enable = $false } -ErrorAction Stop } catch {}
}
"#;
    run_ps_elevated_if_needed(body, "usb_pcie_opt")?;
    Ok("USB・Bluetooth・PCIe 省電力設定をすべて OFF にしました".into())
}
