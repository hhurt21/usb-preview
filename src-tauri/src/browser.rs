//! いろいろなブラウザーのディスク キャッシュを小さくする (生配信の映像の切れ端を SSD に保存させない)。
//! やり方はブラウザーによって 3 通り:
//! - ポリシー (HKCU\Software\Policies\…\DiskCacheSize): Chromium 系で会社がポリシーに対応している物。どこから開いても効く
//! - user.js: Firefox 系。プロファイルごとの設定ファイルに書く
//! キャッシュは 8 MB にする (Small) か、置き場所を別のドライブに変える (Move: DiskCacheDir / --disk-cache-dir /
//! browser.cache.disk.parent_directory) かを選べる。
//! - ショートカット: ポリシーに対応していない Chromium 系。スタート・デスクトップ・タスク バーのショートカットに
//!   `--disk-cache-size=` を足す。ほかのアプリのリンクから開いたときは効かない
//! どれも自分のユーザーの中だけを変えるので、管理者の権限は要らない。

use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use winreg::enums::*;
use winreg::RegKey;

/// 8 MB。これより大きいファイル (1 MB を超える物) はキャッシュに入らなくなる
pub const SMALL_CACHE: u32 = 8_000_000;
const FLAG: &str = "--disk-cache-size=8000000";
const UJ_BEGIN: &str = "// ---- usb-watch: ディスク キャッシュの設定 ここから (このアプリが書いた。消してもよい) ----";
const UJ_END: &str = "// ---- usb-watch: ここまで ----";

#[derive(Clone, Copy, PartialEq)]
enum Method {
    Policy(&'static str),
    UserJs(&'static str),
    Shortcut,
}

struct Def {
    id: &'static str,
    name: &'static str,
    method: Method,
    /// この PC で本当に効くか試験した (tools/test_browser_cache.py)
    tested: bool,
    /// 入っているか調べる exe (%LOCALAPPDATA% などを含む)
    exes: &'static [&'static str],
    restart: &'static str,
}

const DEFS: &[Def] = &[
    Def { id: "chrome", name: "Google Chrome", method: Method::Policy(r"Software\Policies\Google\Chrome"), tested: true,
        exes: &[r"%ProgramFiles%\Google\Chrome\Application\chrome.exe", r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe", r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"], restart: "chrome://restart" },
    Def { id: "edge", name: "Microsoft Edge", method: Method::Policy(r"Software\Policies\Microsoft\Edge"), tested: true,
        exes: &[r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe", r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"], restart: "edge://restart" },
    Def { id: "brave", name: "Brave", method: Method::Policy(r"Software\Policies\BraveSoftware\Brave"), tested: true,
        exes: &[r"%ProgramFiles%\BraveSoftware\Brave-Browser\Application\brave.exe", r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe"], restart: "brave://restart" },
    Def { id: "vivaldi", name: "Vivaldi", method: Method::Policy(r"Software\Policies\Vivaldi"), tested: true,
        exes: &[r"%LOCALAPPDATA%\Vivaldi\Application\vivaldi.exe", r"%ProgramFiles%\Vivaldi\Application\vivaldi.exe"], restart: "vivaldi://restart" },
    Def { id: "chromium", name: "Chromium", method: Method::Policy(r"Software\Policies\Chromium"), tested: false,
        exes: &[r"%LOCALAPPDATA%\Chromium\Application\chrome.exe", r"%ProgramFiles%\Chromium\Application\chrome.exe"], restart: "chrome://restart" },
    Def { id: "yandex", name: "Yandex Browser", method: Method::Policy(r"Software\Policies\YandexBrowser"), tested: false,
        exes: &[r"%LOCALAPPDATA%\Yandex\YandexBrowser\Application\browser.exe"], restart: "browser://restart" },
    Def { id: "opera", name: "Opera", method: Method::Shortcut, tested: false,
        exes: &[r"%LOCALAPPDATA%\Programs\Opera\opera.exe", r"%ProgramFiles%\Opera\opera.exe"], restart: "Opera を全部閉じて、ショートカットから開く" },
    Def { id: "operagx", name: "Opera GX", method: Method::Shortcut, tested: false,
        exes: &[r"%LOCALAPPDATA%\Programs\Opera GX\opera.exe"], restart: "Opera GX を全部閉じて、ショートカットから開く" },
    // Iron は Chromium と同じ場所のポリシーを読む (試験で確かめた)。Chromium も入っていれば一緒に変わる
    Def { id: "iron", name: "SRWare Iron", method: Method::Policy(r"Software\Policies\Chromium"), tested: true,
        exes: &[r"%ProgramFiles%\SRWare Iron (64-Bit)\chrome.exe", r"%ProgramFiles%\SRWare Iron\chrome.exe", r"%ProgramFiles(x86)%\SRWare Iron\chrome.exe"], restart: "Iron を全部閉じて開き直す" },
    Def { id: "thorium", name: "Thorium", method: Method::Shortcut, tested: false,
        exes: &[r"%LOCALAPPDATA%\Thorium\Application\thorium.exe", r"%ProgramFiles%\Thorium\Application\thorium.exe"], restart: "Thorium を全部閉じて、ショートカットから開く" },
    Def { id: "supermium", name: "Supermium", method: Method::Shortcut, tested: false,
        exes: &[r"%ProgramFiles%\Supermium\chrome.exe", r"%LOCALAPPDATA%\Supermium\chrome.exe"], restart: "Supermium を全部閉じて、ショートカットから開く" },
    Def { id: "firefox", name: "Firefox", method: Method::UserJs(r"%APPDATA%\Mozilla\Firefox\Profiles"), tested: true,
        exes: &[r"%ProgramFiles%\Mozilla Firefox\firefox.exe", r"%ProgramFiles(x86)%\Mozilla Firefox\firefox.exe"], restart: "Firefox を全部閉じて開き直す" },
    Def { id: "floorp", name: "Floorp", method: Method::UserJs(r"%APPDATA%\Floorp\Profiles"), tested: false,
        exes: &[r"%ProgramFiles%\Ablaze Floorp\floorp.exe", r"%LOCALAPPDATA%\Programs\Ablaze Floorp\floorp.exe"], restart: "Floorp を全部閉じて開き直す" },
    Def { id: "waterfox", name: "Waterfox", method: Method::UserJs(r"%APPDATA%\Waterfox\Profiles"), tested: false,
        exes: &[r"%ProgramFiles%\Waterfox\waterfox.exe"], restart: "Waterfox を全部閉じて開き直す" },
    Def { id: "librewolf", name: "LibreWolf", method: Method::UserJs(r"%APPDATA%\librewolf\Profiles"), tested: false,
        exes: &[r"%ProgramFiles%\LibreWolf\librewolf.exe"], restart: "LibreWolf を全部閉じて開き直す" },
    Def { id: "zen", name: "Zen Browser", method: Method::UserJs(r"%APPDATA%\zen\Profiles"), tested: false,
        exes: &[r"%ProgramFiles%\Zen Browser\zen.exe", r"%LOCALAPPDATA%\Zen Browser\zen.exe"], restart: "Zen を全部閉じて開き直す" },
    Def { id: "palemoon", name: "Pale Moon", method: Method::UserJs(r"%APPDATA%\Moonchild Productions\Pale Moon\Profiles"), tested: false,
        exes: &[r"%ProgramFiles%\Pale Moon\palemoon.exe"], restart: "Pale Moon を全部閉じて開き直す" },
];

// ---------- 開き直す ----------
/// 動いているプロセスのうち、exe の場所が同じ物の PID
fn running_pids(exe: &Path) -> Vec<u32> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let want = exe.to_string_lossy().to_lowercase();
    let file = exe.file_name().map(|f| f.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut out = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        if Process32FirstW(snap, &mut e).is_ok() {
            loop {
                let end = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                // 名前が同じ物だけ、場所まで確かめる (Chrome と Iron はどちらも chrome.exe なので、場所で見分ける)
                if String::from_utf16_lossy(&e.szExeFile[..end]).to_lowercase() == file {
                    if let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, e.th32ProcessID) {
                        let mut buf = [0u16; 1024];
                        let mut len = buf.len() as u32;
                        if QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok()
                            && String::from_utf16_lossy(&buf[..len as usize]).to_lowercase() == want
                        {
                            out.push(e.th32ProcessID);
                        }
                        let _ = CloseHandle(h);
                    }
                }
                if Process32NextW(snap, &mut e).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }
    out
}

fn kill(pids: &[u32]) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    for &pid in pids {
        unsafe {
            if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
                let _ = TerminateProcess(h, 1);
                let _ = CloseHandle(h);
            }
        }
    }
}

/// ブラウザーを閉じて、開いていたタブごと開き直す。is_admin のときは閉じるだけ (管理者の権限で開かないため)。
/// 返事は画面に出す説明の文
pub fn restart(id: &str, is_admin: bool) -> Result<String, String> {
    let d = DEFS.iter().find(|d| d.id == id).ok_or("知らないブラウザーです")?;
    let exe = installed_exe(d).ok_or("このブラウザーは入っていません")?;
    let pids = running_pids(&exe);
    if pids.is_empty() {
        return Ok(format!("{} は開いていませんでした。次に開いたときから効きます", d.name));
    }
    // 窓を 1 つずつ閉じると、ブラウザーは「タブは空になった」と記録してしまい、開き直してもタブが戻らない
    // (試験で確かめた)。ブラウザーは開いているタブを少しずつ記録し続けているので、窓を閉じずに直接終わらせ、
    // 落ちたあとの復元と同じ仕組みでタブを戻す
    kill(&pids);
    let mut left = pids.clone();
    for _ in 0..25 {
        std::thread::sleep(std::time::Duration::from_millis(200));
        left = running_pids(&exe);
        if left.is_empty() {
            break;
        }
        kill(&left);
    }
    if !left.is_empty() {
        return Err(format!("{} を終わらせられませんでした。ご自分で閉じてから開き直してください", d.name));
    }
    std::thread::sleep(std::time::Duration::from_millis(500));
    if is_admin {
        return Ok(format!(
            "{} を閉じました。このアプリが管理者で動いているので、安全のため自動では開きません。ご自分で開いてください",
            d.name
        ));
    }
    let mut cmd = std::process::Command::new(&exe);
    if matches!(d.method, Method::Policy(_) | Method::Shortcut) {
        // Chromium 系: 開いていたタブを戻す
        cmd.arg("--restore-last-session");
    }
    if let Method::Shortcut = d.method {
        // ショートカットの方式は、設定を書いたショートカットそのものから開く (書いた指定がそのまま効く)
        if let Some((lnk, _, _)) = shortcuts(&exe, None).into_iter().next() {
            std::process::Command::new("explorer.exe").arg(lnk).spawn().map_err(|e| format!("開き直せませんでした: {e}"))?;
            return Ok(format!("{} を開き直しました。開いていたタブは戻らないことがあります（ブラウザーの「履歴」から開き直せます）", d.name));
        }
    }
    cmd.spawn().map_err(|e| format!("開き直せませんでした: {e}"))?;
    Ok(format!("{} を開き直しました。開いていたタブは戻らないことがあります（ブラウザーの「履歴」から開き直せます）", d.name))
}

/// キャッシュの決め方
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode {
    /// ブラウザーにまかせる (最初の設定)
    Default,
    /// 8 MB にする (書き込みが一番減るが、一部の動画サイトでシークが止まることがある)
    Small,
    /// 置き場所を変える (キャッシュはふつうに使い、書く先を別のドライブにする)
    Move,
}

impl Mode {
    pub fn parse(s: &str) -> Option<Mode> {
        match s {
            "default" => Some(Mode::Default),
            "small" => Some(Mode::Small),
            "move" => Some(Mode::Move),
            _ => None,
        }
    }
}

#[derive(Serialize)]
pub struct BrowserCache {
    pub id: String,
    pub name: String,
    /// "policy" / "userjs" / "shortcut"
    pub method: String,
    pub tested: bool,
    pub installed: bool,
    /// "small" (8 MB) / "moved" (置き場所を変えた) / "default" (ブラウザーにまかせている) / "partial" (一部だけ) / "none" (設定する場所がない)
    pub state: String,
    /// 何に書いたか (プロファイルの数・ショートカットの数・置き場所など)
    pub detail: String,
    /// 置き場所を変えているときの場所
    pub cache_dir: Option<String>,
    pub restart: String,
    /// 今開いているか
    pub running: bool,
}

fn expand(p: &str) -> PathBuf {
    let mut s = p.to_string();
    for var in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "PUBLIC", "ProgramData"] {
        let pat = format!("%{var}%");
        if s.contains(&pat) {
            s = s.replace(&pat, &std::env::var(var).unwrap_or_default());
        }
    }
    PathBuf::from(s)
}

fn installed_exe(d: &Def) -> Option<PathBuf> {
    d.exes.iter().map(|e| expand(e)).find(|p| p.exists())
}

/// 置き場所の最初の案: Windows の入っていない固定ドライブ (D: など) の \BrowserCache。無ければ空
pub fn suggest_base() -> String {
    let sys = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()).to_ascii_uppercase();
    for letter in b'D'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        if format!("{}:", letter as char) == sys {
            continue;
        }
        let w: Vec<u16> = root.encode_utf16().chain([0]).collect();
        // DRIVE_FIXED = 3 (USB メモリや DVD は選ばない)
        let kind = unsafe { windows::Win32::Storage::FileSystem::GetDriveTypeW(windows::core::PCWSTR(w.as_ptr())) };
        if kind == 3 {
            return format!("{}:\\BrowserCache", letter as char);
        }
    }
    String::new()
}

/// ブラウザーごとのフォルダー (例: D:\BrowserCache\Google Chrome)
fn browser_dir(base: &str, d: &Def) -> PathBuf {
    let safe: String = d.name.chars().map(|c| if r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    PathBuf::from(base).join(safe)
}

fn check_base(base: Option<&str>) -> Result<String, String> {
    let b = base.unwrap_or("").trim().trim_end_matches('\\').to_string();
    if b.is_empty() {
        return Err("キャッシュを置くフォルダーを決めてください".into());
    }
    let p = Path::new(&b);
    if !p.is_absolute() || b.len() < 3 {
        return Err("フォルダーは D:\\BrowserCache のように、ドライブから書いてください".into());
    }
    let root: String = b.chars().take(3).collect();
    if !Path::new(&root).exists() {
        return Err(format!("{root} のドライブが見つかりません"));
    }
    std::fs::create_dir_all(p).map_err(|e| format!("フォルダーを作れませんでした: {e}"))?;
    Ok(b)
}

// ---------- ポリシー ----------
fn policy_get(key: &str) -> (Option<u32>, Option<String>) {
    let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(key) else { return (None, None) };
    (k.get_value::<u32, _>("DiskCacheSize").ok(), k.get_value::<String, _>("DiskCacheDir").ok())
}

fn policy_set(key: &str, mode: Mode, dir: Option<&Path>) -> Result<(), String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (k, _) = hkcu.create_subkey(key).map_err(|e| e.to_string())?;
    let _ = k.delete_value("DiskCacheSize");
    let _ = k.delete_value("DiskCacheDir");
    match mode {
        Mode::Small => k.set_value("DiskCacheSize", &SMALL_CACHE).map_err(|e| e.to_string()),
        Mode::Move => {
            let d = dir.ok_or("フォルダーがありません")?;
            k.set_value("DiskCacheDir", &d.to_string_lossy().to_string()).map_err(|e| e.to_string())
        }
        Mode::Default => Ok(()),
    }
}

// ---------- user.js (Firefox 系) ----------
fn profiles(root: &str) -> Vec<PathBuf> {
    std::fs::read_dir(expand(root))
        .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.join("prefs.js").exists()).collect())
        .unwrap_or_default()
}

/// user.js の中の、このアプリの部分だけを取り出す・置き換える
fn split_userjs(text: &str) -> (String, Option<String>) {
    match (text.find(UJ_BEGIN), text.find(UJ_END)) {
        (Some(b), Some(e)) if e > b => {
            let block = text[b..e + UJ_END.len()].to_string();
            let rest = format!("{}{}", &text[..b], &text[e + UJ_END.len()..]);
            (rest.trim_end().to_string(), Some(block))
        }
        _ => (text.trim_end().to_string(), None),
    }
}

fn js_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

pub fn userjs_block(mode: Mode, dir: Option<&Path>) -> String {
    let body = match mode {
        Mode::Small => "user_pref(\"browser.cache.disk.smart_size.enabled\", false);\n\
                        user_pref(\"browser.cache.disk.capacity\", 8192);\n\
                        user_pref(\"browser.cache.disk.max_entry_size\", 1024);\n\
                        user_pref(\"browser.cache.disk.parent_directory\", \"\");"
            .to_string(),
        Mode::Move => format!(
            "user_pref(\"browser.cache.disk.smart_size.enabled\", true);\n\
             user_pref(\"browser.cache.disk.capacity\", 256000);\n\
             user_pref(\"browser.cache.disk.max_entry_size\", 51200);\n\
             user_pref(\"browser.cache.disk.parent_directory\", {});",
            js_string(&dir.map(|d| d.to_string_lossy().to_string()).unwrap_or_default())
        ),
        // user.js を消しても前の値が残る作りなので、元の値 (Firefox の最初の設定) を書いて戻す
        Mode::Default => "user_pref(\"browser.cache.disk.smart_size.enabled\", true);\n\
                          user_pref(\"browser.cache.disk.capacity\", 256000);\n\
                          user_pref(\"browser.cache.disk.max_entry_size\", 51200);\n\
                          user_pref(\"browser.cache.disk.parent_directory\", \"\");"
            .to_string(),
    };
    format!("{UJ_BEGIN}\n{body}\n{UJ_END}\n")
}

/// このプロファイルが今どうなっているか (Small / Move(場所) / Default)
fn userjs_state(dir: &Path) -> (Mode, Option<String>) {
    let text = std::fs::read_to_string(dir.join("user.js")).unwrap_or_default();
    let Some(b) = split_userjs(&text).1 else { return (Mode::Default, None) };
    if b.contains("\"browser.cache.disk.capacity\", 8192") {
        return (Mode::Small, None);
    }
    let key = "\"browser.cache.disk.parent_directory\", \"";
    if let Some(i) = b.find(key) {
        let rest = &b[i + key.len()..];
        let v = rest.split("\");").next().unwrap_or("").replace("\\\\", "\\");
        if !v.is_empty() {
            return (Mode::Move, Some(v));
        }
    }
    (Mode::Default, None)
}

fn userjs_set(dir: &Path, mode: Mode, cache_dir: Option<&Path>) -> Result<(), String> {
    let path = dir.join("user.js");
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let (rest, block) = split_userjs(&text);
    // もともとこのアプリが書いていなくて、元に戻すだけなら何もしない
    if mode == Mode::Default && block.is_none() {
        return Ok(());
    }
    let mut out = rest;
    if !out.is_empty() {
        out.push_str("\n\n");
    }
    out.push_str(&userjs_block(mode, cache_dir));
    std::fs::write(&path, out).map_err(|e| format!("{}: {e}", path.display()))
}

// ---------- ショートカット ----------
fn shortcut_dirs() -> Vec<PathBuf> {
    [
        r"%APPDATA%\Microsoft\Windows\Start Menu\Programs",
        r"%ProgramData%\Microsoft\Windows\Start Menu\Programs",
        r"%USERPROFILE%\Desktop",
        r"%PUBLIC%\Desktop",
        r"%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar",
    ]
    .iter()
    .map(|d| expand(d))
    .filter(|p| p.exists())
    .collect()
}

fn ps(script: &str) -> Result<String, String> {
    let out = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// exe を指すショートカットを探して、キャッシュの指定を入れ替える。write=None なら数えるだけ。
/// 返事: (パス, 今の指定 "none"/"small"/"moved", 書けたか)
fn shortcuts(exe: &Path, write: Option<&str>) -> Vec<(String, String, Option<bool>)> {
    let dirs: Vec<String> = shortcut_dirs().iter().map(|d| ps_quote(&d.to_string_lossy())).collect();
    if dirs.is_empty() {
        return Vec::new();
    }
    let script = format!(
        r#"[Console]::OutputEncoding = [Text.Encoding]::UTF8
$sh = New-Object -ComObject WScript.Shell
$exe = {exe}
$write = {write}
foreach ($d in @({dirs})) {{
  Get-ChildItem -LiteralPath $d -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {{
    $l = $sh.CreateShortcut($_.FullName)
    if ($l.TargetPath -ne $exe) {{ return }}
    $ok = '-'
    if ($null -ne $write) {{
      $a = ($l.Arguments -replace '\s*--disk-cache-(size|dir)=("[^"]*"|\S+)', '').Trim()
      $l.Arguments = ($a + ' ' + $write).Trim()
      try {{ $l.Save(); $ok = '1' }} catch {{ $ok = '0' }}
    }}
    $kind = if ($l.Arguments -match '--disk-cache-dir=') {{ 'moved' }} elseif ($l.Arguments -match '--disk-cache-size=') {{ 'small' }} else {{ 'none' }}
    "$($_.FullName)|$kind|$ok"
  }}
}}"#,
        exe = ps_quote(&exe.to_string_lossy()),
        write = write.map(ps_quote).unwrap_or_else(|| "$null".into()),
        dirs = dirs.join(","),
    );
    ps(&script)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut it = l.trim().rsplitn(3, '|');
            let ok = it.next()?;
            let kind = it.next()?.to_string();
            let path = it.next()?.to_string();
            Some((path, kind, match ok { "1" => Some(true), "0" => Some(false), _ => None }))
        })
        .collect()
}

// ---------- まとめ ----------
fn summarize(kinds: &[&str]) -> &'static str {
    if kinds.is_empty() {
        return "none";
    }
    let all = |k: &str| kinds.iter().all(|x| *x == k);
    if all("small") {
        "small"
    } else if all("moved") {
        "moved"
    } else if all("default") {
        "default"
    } else {
        "partial"
    }
}

fn status(d: &Def) -> BrowserCache {
    let exe = installed_exe(d);
    let mut cache_dir = None;
    let (method, state, detail) = match d.method {
        Method::Policy(key) => {
            let (size, dir) = policy_get(key);
            let st = if dir.is_some() {
                "moved"
            } else {
                match size {
                    Some(n) if n <= 16_000_000 => "small",
                    Some(_) => "partial",
                    None => "default",
                }
            };
            let detail = match (&dir, size) {
                (Some(p), _) => format!("置き場所 {p}"),
                (None, Some(n)) => format!("ポリシー {} MB", n / 1_000_000),
                _ => String::new(),
            };
            cache_dir = dir;
            ("policy", st.to_string(), detail)
        }
        Method::UserJs(root) => {
            let ps = profiles(root);
            let states: Vec<(Mode, Option<String>)> = ps.iter().map(|p| userjs_state(p)).collect();
            let kinds: Vec<&str> = states
                .iter()
                .map(|(m, _)| match m {
                    Mode::Small => "small",
                    Mode::Move => "moved",
                    Mode::Default => "default",
                })
                .collect();
            cache_dir = states.iter().find_map(|(_, d)| d.clone());
            let changed = kinds.iter().filter(|k| **k != "default").count();
            ("userjs", summarize(&kinds).to_string(), format!("プロファイル {} 個中 {} 個を変更", ps.len(), changed))
        }
        Method::Shortcut => match &exe {
            Some(e) => {
                let list = shortcuts(e, None);
                let kinds: Vec<&str> = list
                    .iter()
                    .map(|x| match x.1.as_str() {
                        "small" => "small",
                        "moved" => "moved",
                        _ => "default",
                    })
                    .collect();
                let changed = kinds.iter().filter(|k| **k != "default").count();
                ("shortcut", summarize(&kinds).to_string(), format!("ショートカット {} 個中 {} 個を変更", list.len(), changed))
            }
            None => ("shortcut", "none".to_string(), String::new()),
        },
    };
    BrowserCache {
        id: d.id.into(),
        name: d.name.into(),
        method: method.into(),
        tested: d.tested,
        installed: exe.is_some(),
        state,
        detail,
        cache_dir,
        restart: d.restart.into(),
        running: exe.as_ref().map(|e| !running_pids(e).is_empty()).unwrap_or(false),
    }
}

pub fn list() -> Vec<BrowserCache> {
    DEFS.iter().map(status).collect()
}

/// キャッシュの決め方を変える。Move のときは base (例: D:\BrowserCache) の下にブラウザーごとのフォルダーを作る
pub fn set(id: &str, mode: Mode, base: Option<&str>) -> Result<Vec<BrowserCache>, String> {
    let d = DEFS.iter().find(|d| d.id == id).ok_or("知らないブラウザーです")?;
    let base = if mode == Mode::Move { Some(check_base(base)?) } else { None };
    let dir = base.as_deref().map(|b| browser_dir(b, d));
    if let Some(p) = &dir {
        std::fs::create_dir_all(p).map_err(|e| format!("フォルダーを作れませんでした: {e}"))?;
    }
    let mut errors: Vec<String> = Vec::new();
    match d.method {
        Method::Policy(key) => policy_set(key, mode, dir.as_deref())?,
        Method::UserJs(root) => {
            for p in profiles(root) {
                // Firefox は 1 つの置き場所を 1 つのプロファイルで使うので、プロファイルごとに分ける
                let pdir = dir.as_ref().map(|d| d.join(p.file_name().unwrap_or_default()));
                if let Some(x) = &pdir {
                    let _ = std::fs::create_dir_all(x);
                }
                if let Err(e) = userjs_set(&p, mode, pdir.as_deref()) {
                    errors.push(e);
                }
            }
        }
        Method::Shortcut => {
            let exe = installed_exe(d).ok_or("このブラウザーは入っていません")?;
            let flag = match mode {
                Mode::Small => FLAG.to_string(),
                Mode::Move => format!("--disk-cache-dir=\"{}\"", dir.as_ref().unwrap().display()),
                Mode::Default => String::new(),
            };
            for (path, _, ok) in shortcuts(&exe, Some(&flag)) {
                if ok == Some(false) {
                    errors.push(format!("{path}（みんなのスタート メニューの物は管理者の権限が要ります）"));
                }
            }
        }
    }
    if errors.is_empty() {
        Ok(list())
    } else {
        Err(format!("書けなかった所があります: {}", errors.join(" / ")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn userjs_block_is_replaced_not_duplicated() {
        let user = "user_pref(\"a\", 1);";
        let once = format!("{user}\n\n{}", userjs_block(Mode::Small, None));
        let (rest, block) = split_userjs(&once);
        assert_eq!(rest, user);
        assert!(block.unwrap().contains("8192"));
        // 元に戻すと、同じ場所が元の値に置き換わる (ほかの行は残る)
        let back = format!("{rest}\n\n{}", userjs_block(Mode::Default, None));
        let (rest2, block2) = split_userjs(&back);
        assert_eq!(rest2, user);
        assert!(block2.unwrap().contains("256000"));
        assert_eq!(back.matches(UJ_BEGIN).count(), 1);
    }

    #[test]
    fn move_block_round_trips_folder() {
        let dir = std::env::temp_dir().join(format!("usbwatch_uj_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("user.js"), "user_pref(\"keep\", 1);\n").unwrap();
        let cache = Path::new(r"D:\BrowserCache\Firefox\abc.default");
        userjs_set(&dir, Mode::Move, Some(cache)).unwrap();
        let (m, d) = userjs_state(&dir);
        assert_eq!(m, Mode::Move);
        assert_eq!(d.as_deref(), Some(r"D:\BrowserCache\Firefox\abc.default"));
        userjs_set(&dir, Mode::Small, None).unwrap();
        assert_eq!(userjs_state(&dir).0, Mode::Small);
        userjs_set(&dir, Mode::Default, None).unwrap();
        assert_eq!(userjs_state(&dir).0, Mode::Default);
        let text = std::fs::read_to_string(dir.join("user.js")).unwrap();
        assert!(text.contains("\"keep\""));
        assert_eq!(text.matches(UJ_BEGIN).count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejects_bad_base_folder() {
        assert!(check_base(Some("")).is_err());
        assert!(check_base(Some("relative\\x")).is_err());
        assert!(check_base(Some("Q:\\nope")).is_err() || Path::new("Q:\\").exists());
    }

    #[test]
    fn expands_env_vars() {
        let p = expand(r"%LOCALAPPDATA%\x");
        assert!(!p.to_string_lossy().contains('%'));
    }
}
