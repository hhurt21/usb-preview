"""README にタスク マネージャーの説明を足す (一度だけ流す)。"""
import sys

p = r"D:\claude\usb-watch\README.md"
t = open(p, encoding="utf-8").read()
lines = t.split("\n")
i = next((k for k, l in enumerate(lines) if l.startswith("| SSD の書き込み ")), None)
j = next((k for k, l in enumerate(lines) if l.startswith("### 抜いて当てる")), None)
if i is None or j is None:
    sys.exit("anchor not found")
lines.insert(i + 1, "| タスクマネージャー | プロセス（CPU・メモリ・読み書き・GPU・GPU メモリ・スレッド・ハンドル）、パフォーマンス（CPU のコアごと・メモリの内訳・ディスク・ネットワーク・GPU のエンジンごと）、温度・センサー（GPU の温度・ファン・電力、SSD の温度） | 要らない（SSD の温度と一部のプロセスの終了は管理者） |")
j += 1
section = """### タスクマネージャー

Windows のタスク マネージャーより多くの情報を、1つのタブにまとめました。2秒ごとに更新します。

- **プロセス**：名前と説明・PID・CPU・メモリ・読み書き（通信も入る目安）・GPU（いちばん使っているエンジン）・GPU メモリ・スレッド・ハンドル。見出しで並べ替え、名前・PID で検索、同じアプリ（同じ exe の場所）をまとめる。値が大きい所は色が変わります。行を押すと、会社・版・場所・コマンドライン・親のプロセス・起動した時刻と、「ファイルの場所を開く」「終わらせる」（確認つき。Windows の動きに必要なプロセスは終わらせられないようにしています）
- **パフォーマンス**：CPU（全体とコアごと・今の速さ）、メモリ（使用中・変更済み・スタンバイ・空き・コミット・プール）、ディスクごと（アクティブな時間・読み書き・応答時間）、ネットワークごと、GPU（エンジンごとの使用率・VRAM・共有メモリ）。それぞれ直近 2 分のグラフつき
- **温度・センサー**：GPU の温度・ファンの回転数・電力・メモリの速さ（Windows のタスク マネージャーの「GPU 温度」と同じ D3DKMT から）、SSD の温度（管理者のとき）、マザーボードの ACPI 温度センサー（ある PC だけ）

**CPU の温度について**：Windows だけでは取れません。読むには特別なドライバーが要りますが、ゲームの不正対策に引っかかる・Microsoft の署名が要る・不具合でブルースクリーンになる、といった理由で USB 見張りには入れていません。LibreHardwareMonitor（または OpenHardwareMonitor）が動いていて、センサーを Windows（WMI）に公開している場合は、その値を全部出します（この PC ではまだ試していません）。

"""
lines[j:j] = section.split("\n")
t = "\n".join(lines)
t = t.replace("| `src-tauri/src/smart.rs`",
              "| `src-tauri/src/taskmgr.rs` | プロセスの一覧（NtQuerySystemInformation）・くわしい情報・終わらせる |\n"
              "| `src-tauri/src/perf.rs` | パフォーマンス（PDH）・GPU（DXGI と D3DKMT）・温度・LibreHardwareMonitor のセンサー |\n"
              "| `src-tauri/src/smart.rs`", 1)
t = t.replace("| `ui/ssd.js`", "| `ui/taskmgr.js` | タスクマネージャー タブ |\n| `ui/ssd.js`", 1)
open(p, "w", encoding="utf-8", newline="").write(t)
print("ok")
