// 「便利ツール」タブ:
// - 電源プラン切替 ＆ ゲームモード (自動最適化)
// - モニター表示プリセット (Hz + 明るさ) ＆ 個別 Hz 切替
// - マイク即ミュート (ホットキー Ctrl+Shift+M)
// - ウィンドウ最前面固定 (ピン留め)
// - Bluetooth 機器バッテリー残量
// - スリープ / シャットダウン予約タイマー (ダウンロード完了待ちモード付き)
// - ファイルロック犯人探し (消せないファイル解放)
// - C ドライブ容量の犯人探し (フォルダ容量バー)
// - かんたんネット診断 ＆ Ping ライブ波グラフ
// - アプリ更新チェック (winget)

const toolsState = {
  plans: [],
  activeGame: null,
  dispModes: [],
  windows: [],
  bt: [],
  lockPath: "",
  lockers: null,
  scanRoot: "C:\\",
  scanRes: null,
  scanBusy: false,
  netDiag: null,
  pingHost: "1.1.1.1",
  pingRunning: false,
  pingTimer: null,
  pingHist: [], // { ok, ms }
  wingetApps: null,
  wingetBusy: false,
  // 電源タイマー
  powerTimer: null, // { action, mode: 'countdown'|'idle', remainSec, idleSec, needIdleSec }
  discordList: [],
  discordBusy: false,
  tuneStatus: null,
  tuneBusy: false,
};

function toolsVisible() {
  const el = document.getElementById("tab-tools");
  return el && !el.hidden;
}

function fmtSizeShort(b) {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}

function pingWaveSvg() {
  const w = 640, h = 120, n = 40;
  const hist = toolsState.pingHist.slice(-n);
  const vals = hist.filter((x) => x.ok && x.ms != null).map((x) => x.ms);
  const maxMs = Math.max(50, ...vals, 1);
  const x = (i) => ((i + n - hist.length) / (n - 1)) * w;
  const y = (ms) => h - Math.min(1, ms / maxMs) * (h - 10) - 4;
  let pts = "";
  const segs = [];
  let cur = [];
  hist.forEach((it, i) => {
    if (it.ok && it.ms != null) {
      cur.push(`${x(i).toFixed(1)},${y(it.ms).toFixed(1)}`);
    } else if (cur.length) {
      segs.push(cur);
      cur = [];
    }
  });
  if (cur.length) segs.push(cur);
  const lossMarks = hist
    .map((it, i) =>
      !it.ok
        ? `<line x1="${x(i).toFixed(1)}" y1="0" x2="${x(i).toFixed(1)}" y2="${h}" stroke="var(--bad)" stroke-width="2" stroke-dasharray="4 3"/>`
        : "",
    )
    .join("");
  const grid = [1, 2, 3]
    .map((j) => `<line x1="0" y1="${(h / 4) * j}" x2="${w}" y2="${(h / 4) * j}" class="grid-line"/>`)
    .join("");
  const lines = segs
    .map((s) => {
      const p = s.join(" ");
      const firstX = s[0].split(",")[0];
      const lastX = s[s.length - 1].split(",")[0];
      return `<polyline points="${firstX},${h} ${p} ${lastX},${h}" class="fill"/><polyline points="${p}" class="line"/>`;
    })
    .join("");
  pts = lines;
  const avg = vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : "−";
  const maxV = vals.length ? Math.max(...vals).toFixed(0) : "−";
  const loss = hist.length ? Math.round((hist.filter((x) => !x.ok).length / hist.length) * 100) : 0;
  const last = hist.length ? hist[hist.length - 1] : null;
  return `<div class="tm-graph-box">
    <div class="tm-graph-top"><span>Ping 応答速度 (${esc(toolsState.pingHost)})</span><span>上限 ${Math.round(maxMs)} ms</span></div>
    <svg class="tm-spark net" style="height:125px" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${grid}${lossMarks}${pts}</svg>
    <div class="row-btns" style="margin-top:6px;gap:14px">
      <span>最新：<b>${last ? (last.ok ? `${last.ms?.toFixed(0)} ms` : "タイムアウト") : "−"}</b></span>
      <span>平均：<b>${avg} ms</b></span>
      <span>最大：<b>${maxV} ms</b></span>
      <span>パケロス：<b style="color:${loss ? "var(--bad)" : "var(--ok)"}">${loss}%</b></span>
    </div>
  </div>`;
}

function renderTools() {
  const el = document.getElementById("toolsBody");
  if (!el) return;
  const s = state.settings || {};
  const gameExes = s.game_mode_exes || [];
  const pt = toolsState.powerTimer;

  el.innerHTML = `
  <div class="spec">
    <!-- 1. 電源プラン & ゲームモード -->
    <section class="scard">
      <h3><span class="mic-wrap big">${iconSvg("cpu", 28)}</span>電源プラン ＆ ゲームモード</h3>
      <div class="row-btns" style="margin-bottom:10px">
        ${
          toolsState.plans.length
            ? toolsState.plans
                .map(
                  (pl) =>
                    `<button class="${pl.active ? "primary" : ""}" data-tl-plan="${esc(pl.guid)}">${esc(pl.name)}${pl.active ? " ✓" : ""}</button>`,
                )
                .join("")
            : `<span class="sub">読んでいます…</span>`
        }
      </div>
      <div class="section">
        <h4>🎮 ゲームモード（自動最適化）${toolsState.activeGame ? ` <span class="badge ok">稼働中：${esc(toolsState.activeGame)}</span>` : ""}</h4>
        <p class="sub">登録したゲームが起動すると自動で「高パフォーマンス」に切り替え、終了すると元の電源プランに戻します。</p>
        <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px">
          <input type="checkbox" id="tlGameOn" ${s.game_mode_enabled ? "checked" : ""} /> ゲームモード自動最適化を有効にする
        </label>
        <div class="row-btns" style="margin-bottom:8px">
          <input type="text" id="tlGameExe" placeholder="例：Overwatch.exe / VALORANT-Win64-Shipping.exe" />
          <button id="tlGameAdd">追加</button>
        </div>
        <div class="hist-top">
          ${
            gameExes.length
              ? gameExes
                  .map(
                    (ex) =>
                      `<span class="badge absent" style="display:inline-flex;align-items:center;gap:6px">${esc(ex)} <button class="tiny-btn" data-tl-game-del="${esc(ex)}" style="padding:0 5px;min-height:20px">×</button></span>`,
                  )
                  .join("")
              : `<span class="sub">まだゲームが登録されていません</span>`
          }
        </div>
      </div>
      <div class="msgline" id="tlPowerMsg"></div>
    </section>

    <!-- 2. モニター表示プリセット -->
    <section class="scard">
      <h3><span class="mic-wrap big">${iconSvg("monitor", 28)}</span>モニター表示プリセット（Hz・明るさ）</h3>
      <p class="sub">ゲーム用・作業用・夜用をワンクリックで一括切替。個別のリフレッシュレートも変更できます。</p>
      <div class="row-btns" style="margin-bottom:10px">
        <button class="primary" data-tl-preset="game">🎮 ゲーム用（最大Hz・明るさ80%）</button>
        <button data-tl-preset="work">💻 作業用（最大Hz・明るさ50%）</button>
        <button data-tl-preset="night">🌙 夜・省エネ（60Hz・明るさ25%）</button>
      </div>
      ${
        toolsState.dispModes.length
          ? `<div class="diag-list">${toolsState.dispModes
              .map(
                (m) => `<div class="startup-row">
                  <div><b>${esc(m.gdi_name)}</b> <span class="sub">${m.width}×${m.height}・現在 ${m.current_hz}Hz</span></div>
                  <div class="row-btns">
                    ${m.available_hz
                      .slice(-5)
                      .map(
                        (hz) =>
                          `<button class="small-btn ${hz === m.current_hz ? "primary" : ""}" data-tl-hz-gdi="${esc(m.gdi_name)}" data-tl-hz="${hz}">${hz}Hz</button>`,
                      )
                      .join("")}
                  </div>
                </div>`,
              )
              .join("")}</div>`
          : `<p class="sub">画面モードを読んでいます…</p>`
      }
      <div class="msgline" id="tlDispMsg"></div>
    </section>

    <!-- 3. マイク即ミュート & ホットキー -->
    <section class="scard">
      <h3><span class="mic-wrap big">${iconSvg("mic", 28)}</span>マイク即ミュート ＆ ホットキー</h3>
      <p class="sub">どのアプリを使っていても <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>M</kbd> で既定マイクを即ミュート切替＆画面通知できます。</p>
      <div class="row-btns" style="margin-bottom:8px">
        <button class="primary" id="tlMicToggle">🎙 今すぐマイクをミュート切替</button>
        <label style="display:inline-flex;align-items:center;gap:6px">
          <input type="checkbox" id="tlMicHk" ${s.mic_hotkey_enabled ? "checked" : ""} /> グローバルホットキー (Ctrl+Shift+M) を有効にする
        </label>
      </div>
      <div class="msgline" id="tlMicMsg"></div>
    </section>

    <!-- 4. Bluetooth バッテリー残量 -->
    <section class="scard">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <h3 style="margin:0"><span class="mic-wrap big">${iconSvg("bluetooth", 28)}</span>Bluetooth バッテリー残量</h3>
        <button class="small-btn" id="tlBtReload">読み直す</button>
      </div>
      <p class="sub">Windows が電池残量を把握している Bluetooth イヤホン・マウス・キーボード等を表示します（20% 以下で通知）。</p>
      ${
        toolsState.bt.length
          ? `<div class="diag-list">${toolsState.bt
              .map((b) => {
                const lv = b.battery <= 20 ? "high" : b.battery <= 45 ? "mid" : "low";
                return `<div class="proc-row">
                  <div class="proc-head"><b>${esc(b.name)}</b><span class="rate-level ${lv}">🔋 ${b.battery}%</span></div>
                  <span class="sbar ${lv === "high" ? "low" : ""}"><span style="width:${b.battery}%"></span></span>
                </div>`;
              })
              .join("")}</div>`
          : `<p class="sub">電池残量を取得できる Bluetooth 機器が現在見つかりません。</p>`
      }
    </section>

    <!-- 5. ダウンロード完了待ち / スリープ・シャットダウン予約タイマー -->
    <section class="scard">
      <h3><span class="mic-wrap big">${iconSvg("other", 28)}</span>スリープ・シャットダウン予約タイマー</h3>
      <p class="sub">指定時間後、または「ダウンロードやディスク書き込みが落ち着いたら自動実行」ができます。</p>
      ${
        pt
          ? `<div class="diag-item warn" style="margin-bottom:8px">
              <b>${pt.action === "sleep" ? "スリープ" : "シャットダウン"}予約中：</b>
              ${
                pt.mode === "countdown"
                  ? `あと <b>${Math.floor(pt.remainSec / 60)} 分 ${pt.remainSec % 60} 秒</b>`
                  : `通信・ディスク静穏待ち（静かな状態 ${pt.idleSec} / ${pt.needIdleSec} 秒）`
              }
              <div class="row-btns" style="margin-top:8px"><button class="danger small-btn" id="tlTimerCancel">タイマーをキャンセル</button></div>
            </div>`
          : `<div class="row-btns" style="margin-bottom:8px">
              <select id="tlTimerAct">
                <option value="sleep">スリープする</option>
                <option value="shutdown">シャットダウンする</option>
              </select>
              <select id="tlTimerMin">
                <option value="15">15 分後</option>
                <option value="30" selected>30 分後</option>
                <option value="60">60 分後</option>
                <option value="120">120 分後</option>
              </select>
              <button class="primary" id="tlTimerStart">時間で予約</button>
              <button id="tlTimerIdle">ダウンロード完了待ち（静かになったら）</button>
            </div>`
      }
      <div class="msgline" id="tlTimerMsg"></div>
    </section>

    <!-- 6. ウィンドウ最前面ピン留め -->
    <section class="scard">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <h3 style="margin:0"><span class="mic-wrap big">${iconSvg("pc", 28)}</span>ウィンドウの最前面固定（ピン留め）</h3>
        <button class="small-btn" id="tlWinReload">一覧を更新</button>
      </div>
      <p class="sub">動画・メモ帳・電卓などをボタン 1 つで「いつも手前に表示」に固定できます。</p>
      <div class="ghost-list">
        ${
          toolsState.windows.length
            ? toolsState.windows
                .map(
                  (w) => `<div class="startup-row">
                    <div class="startup-main"><b>${esc(w.title)}</b>${w.topmost ? ` <span class="badge ok">📌 最前面</span>` : ""}</div>
                    <button class="small-btn ${w.topmost ? "primary" : ""}" data-tl-pin="${w.hwnd}" data-tl-top="${w.topmost ? "0" : "1"}">${w.topmost ? "解除" : "📌 固定"}</button>
                  </div>`,
                )
                .join("")
            : `<div class="sub">ウィンドウ一覧を読んでいます…</div>`
        }
      </div>
      <div class="msgline" id="tlWinMsg"></div>
    </section>

    <!-- 7. ファイルロック犯人探し -->
    <section class="scard ssd-wide">
      <h3><span class="mic-wrap big">${iconSvg("ssd", 28)}</span>「ファイルが使用中で消せない」犯人探し（ファイルロック特定）</h3>
      <p class="sub">消せないファイルやフォルダのパスを貼り付けると、掴んでいるアプリを特定してそのまま終了できます。</p>
      <div class="row-btns" style="margin-bottom:8px">
        <input type="text" id="tlLockPath" value="${esc(toolsState.lockPath)}" placeholder="例：D:\\download\\sample.zip（フォルダパスもOK）" style="flex:1;min-width:260px" />
        <button class="primary" id="tlLockCheck">掴んでいるアプリを調べる</button>
      </div>
      <div class="msgline" id="tlLockMsg"></div>
      ${
        toolsState.lockers != null
          ? toolsState.lockers.length
            ? `<div class="diag-list">${toolsState.lockers
                .map(
                  (l) => `<div class="startup-row">
                    <div><b>${esc(l.name || "不明なプロセス")}</b> <span class="sub">PID ${l.pid}・${esc(l.app_type)}${l.service ? ` (${esc(l.service)})` : ""}</span></div>
                    <button class="small-btn danger" data-tl-kill-pid="${l.pid}" data-tl-kill-name="${esc(l.name)}">プロセスを終了</button>
                  </div>`,
                )
                .join("")}</div>`
            : `<div class="diag-ok">このファイル／フォルダをロックしているアプリは見つかりませんでした。</div>`
          : ""
      }
    </section>

    <!-- 8. C ドライブ容量の犯人探し -->
    <section class="scard ssd-wide">
      <h3><span class="mic-wrap big">${iconSvg("ssd", 28)}</span>ドライブ容量の犯人探し（フォルダ容量グラフ）</h3>
      <p class="sub">容量を大きく消費しているフォルダを色付きバーで可視化します。フォルダを押すとさらに中を調べられます。</p>
      <div class="row-btns" style="margin-bottom:8px">
        <input type="text" id="tlScanRoot" value="${esc(toolsState.scanRoot)}" style="min-width:220px" />
        <button class="primary" id="tlScanGo" ${toolsState.scanBusy ? "disabled" : ""}>${toolsState.scanBusy ? "スキャン中…" : "容量を調べる"}</button>
        <button class="small-btn" data-tl-scan-q="C:\\">C:\\</button>
        <button class="small-btn" data-tl-scan-q="C:\\Users">C:\\Users</button>
        <button class="small-btn" data-tl-scan-q="D:\\">D:\\</button>
      </div>
      <div class="msgline" id="tlScanMsg"></div>
      ${
        toolsState.scanRes
          ? `<div class="sub" style="margin-bottom:6px">対象：<b>${esc(toolsState.scanRes.root)}</b>（集計合計 ${fmtSizeShort(toolsState.scanRes.total_bytes)}）</div>
            <div class="proc-list">${toolsState.scanRes.entries
              .slice(0, 20)
              .map((en) => {
                const maxB = Math.max(1, toolsState.scanRes.entries[0]?.bytes || 1);
                const pct = Math.min(100, (en.bytes / maxB) * 100);
                return `<div class="proc-row">
                  <div class="proc-head">
                    <span>${en.is_dir ? `<button class="slink" data-tl-drill="${esc(en.path)}">📁 ${esc(en.name)}</button>` : `📄 <b>${esc(en.name)}</b>`}${en.truncated ? ` <span class="sub">（ファイル多数・一部概算）</span>` : ""}</span>
                    <span class="num"><b>${fmtSizeShort(en.bytes)}</b> <button class="tiny-btn" data-tl-open-path="${esc(en.path)}">開く</button></span>
                  </div>
                  <span class="sbar"><span style="width:${pct.toFixed(1)}%"></span></span>
                </div>`;
              })
              .join("")}</div>`
          : ""
      }
    </section>

    <!-- 9. かんたんネット診断 & Ping ライブ波グラフ -->
    <section class="scard ssd-wide">
      <h3><span class="mic-wrap big">${iconSvg("ethernet", 28)}</span>かんたんネット診断 ＆ Ping ライブ波グラフ</h3>
      <div class="row-btns" style="margin-bottom:8px">
        <input type="text" id="tlPingHost" value="${esc(toolsState.pingHost)}" placeholder="1.1.1.1 / 8.8.8.8 / google.com" />
        <button class="primary" id="tlPingToggle">${toolsState.pingRunning ? "⏹ Ping 停止" : "▶ Ping 監視開始"}</button>
        <button id="tlDnsFlush">DNS キャッシュをクリア</button>
        <button class="small-btn" id="tlNetReload">IP 情報更新</button>
      </div>
      ${
        toolsState.netDiag
          ? `<div class="sub" style="margin-bottom:8px">ローカル IP：<b>${esc((toolsState.netDiag.local_ips || []).join(", ") || "−")}</b> ／ ゲートウェイ：<b>${esc((toolsState.netDiag.gateways || []).join(", ") || "−")}</b> ／ DNS：<b>${esc((toolsState.netDiag.dns_servers || []).join(", ") || "−")}</b>${toolsState.netDiag.wifi_signal ? ` ／ Wi-Fi 電波：<b>${esc(toolsState.netDiag.wifi_signal)}</b>` : ""}</div>`
          : ""
      }
      <div id="tlPingBox">${pingWaveSvg()}</div>
      <div class="msgline" id="tlNetMsg"></div>
    </section>

    <!-- 10. アプリ更新チェック (winget) -->
    <section class="scard ssd-wide">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <h3 style="margin:0"><span class="mic-wrap big">${iconSvg("other", 28)}</span>入っているアプリの更新チェック（winget）</h3>
        <div class="row-btns">
          <button class="primary" id="tlWgCheck" ${toolsState.wingetBusy ? "disabled" : ""}>${toolsState.wingetBusy ? "確認中…" : "更新があるか調べる"}</button>
          ${toolsState.wingetApps?.length ? `<button id="tlWgAll" ${toolsState.wingetBusy ? "disabled" : ""}>すべて一括更新 (${toolsState.wingetApps.length} 件)</button>` : ""}
        </div>
      </div>
      <div class="msgline" id="tlWgMsg"></div>
      ${
        toolsState.wingetApps != null
          ? toolsState.wingetApps.length
            ? `<div class="diag-list" style="margin-top:8px">${toolsState.wingetApps
                .map(
                  (a) => `<div class="startup-row">
                    <div><b>${esc(a.name)}</b> <span class="sub">${esc(a.id)}</span><div><span class="sub">${esc(a.version)}</span> → <b style="color:var(--ok)">${esc(a.available)}</b></div></div>
                    <button class="small-btn" data-tl-wg-id="${esc(a.id)}" ${toolsState.wingetBusy ? "disabled" : ""}>更新する</button>
                  </div>`,
                )
                .join("")}</div>`
            : `<div class="diag-ok" style="margin-top:8px">更新が必要なアプリは見つかりませんでした（すべて最新です）。</div>`
          : `<p class="sub" style="margin-top:6px">ボタンを押すと Windows の winget を使って更新可能なソフトを探します（数秒かかります）。</p>`
      }
    </section>

    <!-- 11. Discord 文字入力修復 & IME リフレッシュ -->
    <section class="scard ssd-wide">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <h3 style="margin:0"><span class="mic-wrap big">${iconSvg("other", 28)}</span>Discord 文字入力修復 ＆ IME リフレッシュ</h3>
        <div class="row-btns">
          <button id="tlImeRefresh">🔄 TextInputHost を再起動</button>
          <button class="small-btn" id="tlDiscordReload">状態更新</button>
        </div>
      </div>
      <p class="sub">文字重複・変換できない・Enter 誤送信などが起きたときに、ハードウェアアクセラレーションを ON に戻しキャッシュを削除して対象版だけ再起動します（ログインは消えません）。</p>
      ${
        toolsState.discordList.filter((d) => d.installed).length
          ? `<div class="diag-list" style="margin-top:8px">${toolsState.discordList
              .filter((d) => d.installed)
              .map(
                (d) => `<div class="startup-row">
                  <div>
                    <b>${esc(d.label)}</b>
                    <span class="badge ${d.running ? "ok" : "absent"}" style="margin-left:6px">${d.running ? "起動中" : "停止中"}</span>
                    <span class="sub" style="margin-left:8px">ハードウェアアクセラレーション: <b>${d.hw_accel === true ? "ON" : d.hw_accel === false ? "OFF" : "不明"}</b></span>
                  </div>
                  <div class="row-btns">
                    <button class="primary small-btn" data-tl-discord-fix="${esc(d.id)}" data-tl-discord-cache="1" ${toolsState.discordBusy ? "disabled" : ""}>修復＋キャッシュ削除</button>
                    <button class="small-btn" data-tl-discord-fix="${esc(d.id)}" data-tl-discord-cache="0" ${toolsState.discordBusy ? "disabled" : ""}>設定のみ修復</button>
                  </div>
                </div>`,
              )
              .join("")}</div>`
          : `<p class="sub">Discord の設定フォルダが見つかりません。</p>`
      }
      <div class="msgline" id="tlDiscordMsg"></div>
    </section>

    <!-- 12. 有線 LAN ＆ USB・PCIe 省電力 最適化 -->
    <section class="scard ssd-wide">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <h3 style="margin:0"><span class="mic-wrap big">${iconSvg("ethernet", 28)}</span>有線 LAN ＆ USB・PCIe 省電力 最適化</h3>
        <button class="small-btn" id="tlTuneReload">状態更新</button>
      </div>
      <p class="sub">有線 LAN の 100Mbps 落ち対策（オートネゴシエーション＋オフロード有効化）と、マウス・キーボードの引っかかり対策（USB・Bluetooth・PCIe 省電力 OFF）をワンクリックで適用します（管理者権限が必要です）。</p>
      ${
        toolsState.tuneStatus
          ? `<div class="sub" style="margin-bottom:8px">
              有線 LAN：<b>${esc(toolsState.tuneStatus.nic_name || "なし")}</b>（${esc(toolsState.tuneStatus.link_speed || "−")} / 速度設定: <b>${esc(toolsState.tuneStatus.speed_duplex || "−")}</b>）
              ／ USB セレクティブサスペンド(AC): <b>${toolsState.tuneStatus.usb_suspend_ac === 0 ? "無効 (OK)" : toolsState.tuneStatus.usb_suspend_ac === 1 ? "有効" : "−"}</b>
              ／ PCIe 省電力(AC): <b>${toolsState.tuneStatus.pcie_aspm_ac === 0 ? "オフ (OK)" : toolsState.tuneStatus.pcie_aspm_ac != null ? "有効" : "−"}</b>
            </div>`
          : ""
      }
      <div class="row-btns">
        <button class="primary" id="tlNicOpt" ${toolsState.tuneBusy ? "disabled" : ""}>🌐 有線 LAN を最適化（1Gbps＋オフロード）</button>
        <button class="primary" id="tlUsbPcieOpt" ${toolsState.tuneBusy ? "disabled" : ""}>⚡ USB・Bluetooth・PCIe 省電力を OFF</button>
      </div>
      <div class="msgline" id="tlTuneMsg"></div>
    </section>
  </div>`;
}

async function loadTools() {
  renderTools();
  const [plans, game, modes, wins, bt, nd, dlist, ts] = await Promise.all([
    invoke("list_power_plans").catch(() => []),
    invoke("get_active_game_mode").catch(() => null),
    invoke("list_display_modes").catch(() => []),
    invoke("list_windows").catch(() => []),
    invoke("get_bt_batteries").catch(() => []),
    invoke("get_net_diag").catch(() => null),
    invoke("get_discord_status").catch(() => []),
    invoke("get_tune_status").catch(() => null),
  ]);
  toolsState.plans = plans || [];
  toolsState.activeGame = game;
  toolsState.dispModes = modes || [];
  toolsState.windows = wins || [];
  toolsState.bt = bt || [];
  toolsState.netDiag = nd;
  toolsState.discordList = dlist || [];
  toolsState.tuneStatus = ts;
  if (toolsVisible()) renderTools();
}

// ---------- Ping ポーリング ----------
async function tickPing() {
  if (!toolsState.pingRunning) return;
  const r = await invoke("ping_once", { host: toolsState.pingHost }).catch(() => ({
    ok: false,
    ms: null,
  }));
  toolsState.pingHist.push({ ok: r.ok, ms: r.ms });
  while (toolsState.pingHist.length > 60) toolsState.pingHist.shift();
  const box = document.getElementById("tlPingBox");
  if (box) box.innerHTML = pingWaveSvg();
}

// ---------- 電源タイマー監視 (1 秒ごと) ----------
setInterval(async () => {
  const pt = toolsState.powerTimer;
  if (!pt) return;
  if (pt.mode === "countdown") {
    pt.remainSec--;
    if (pt.remainSec <= 0) {
      const act = pt.action;
      toolsState.powerTimer = null;
      if (toolsVisible()) renderTools();
      await invoke("trigger_power_action", { action: act }).catch(() => {});
      return;
    }
    if (toolsVisible()) renderTools();
  } else if (pt.mode === "idle") {
    // 5 秒に 1 回負荷チェック
    pt.tick = (pt.tick || 0) + 1;
    if (pt.tick % 5 === 0) {
      const perf = await invoke("get_perf_only").catch(() => null);
      if (perf) {
        const netBps = perf.nets.reduce((s, n) => s + n.recv_bps + n.sent_bps, 0);
        const diskBps = perf.disks.reduce((s, d) => s + d.read_bps + d.write_bps, 0);
        // 通信 150 KB/s 未満 かつ ディスク 1 MB/s 未満を「静か」とみなす
        if (netBps < 150 * 1024 && diskBps < 1024 * 1024) pt.idleSec += 5;
        else pt.idleSec = 0;
        if (pt.idleSec >= pt.needIdleSec) {
          const act = pt.action;
          toolsState.powerTimer = null;
          if (toolsVisible()) renderTools();
          await invoke("trigger_power_action", { action: act }).catch(() => {});
          return;
        }
        if (toolsVisible()) renderTools();
      }
    }
  }
}, 1000);

async function runDirScan(root) {
  toolsState.scanRoot = root;
  toolsState.scanBusy = true;
  renderTools();
  const msg = document.getElementById("tlScanMsg");
  if (msg) setMsg(msg, `${root} の容量を集計しています…`);
  try {
    toolsState.scanRes = await invoke("scan_dir_sizes", { root });
  } catch (err) {
    toolsState.scanRes = null;
    renderTools();
    const m2 = document.getElementById("tlScanMsg");
    if (m2) setMsg(m2, String(err), "err");
    toolsState.scanBusy = false;
    return;
  }
  toolsState.scanBusy = false;
  renderTools();
}

document.getElementById("toolsBody")?.addEventListener("change", async (e) => {
  if (e.target.id === "tlGameOn") {
    try {
      state.settings = await invoke("save_app_settings", {
        settings: { ...state.settings, game_mode_enabled: e.target.checked },
      });
      const m = document.getElementById("tlPowerMsg");
      if (m) setMsg(m, e.target.checked ? "ゲームモードを有効にしました" : "ゲームモードをオフにしました", "good");
    } catch (err) {
      const m = document.getElementById("tlPowerMsg");
      if (m) setMsg(m, String(err), "err");
    }
  }
  if (e.target.id === "tlMicHk") {
    try {
      state.settings = await invoke("save_app_settings", {
        settings: { ...state.settings, mic_hotkey_enabled: e.target.checked },
      });
      const m = document.getElementById("tlMicMsg");
      if (m) setMsg(m, e.target.checked ? "Ctrl + Shift + M を有効にしました" : "ホットキーをオフにしました", "good");
    } catch (err) {
      const m = document.getElementById("tlMicMsg");
      if (m) setMsg(m, String(err), "err");
    }
  }
});

document.getElementById("toolsBody")?.addEventListener("click", async (e) => {
  // 電源プラン
  const pl = e.target.closest("[data-tl-plan]");
  if (pl) {
    try {
      await invoke("set_power_plan", { guid: pl.dataset.tlPlan });
      toolsState.plans = await invoke("list_power_plans").catch(() => toolsState.plans);
      renderTools();
      setMsg(document.getElementById("tlPowerMsg"), "電源プランを切り替えました", "good");
    } catch (err) {
      setMsg(document.getElementById("tlPowerMsg"), String(err), "err");
    }
    return;
  }
  // ゲーム追加・削除
  if (e.target.id === "tlGameAdd") {
    const val = (document.getElementById("tlGameExe")?.value || "").trim();
    if (!val) return;
    const list = [...new Set([...(state.settings.game_mode_exes || []), val])];
    state.settings = await invoke("save_app_settings", {
      settings: { ...state.settings, game_mode_exes: list },
    }).catch(() => state.settings);
    renderTools();
    return;
  }
  const gdel = e.target.closest("[data-tl-game-del]");
  if (gdel) {
    const list = (state.settings.game_mode_exes || []).filter((x) => x !== gdel.dataset.tlGameDel);
    state.settings = await invoke("save_app_settings", {
      settings: { ...state.settings, game_mode_exes: list },
    }).catch(() => state.settings);
    renderTools();
    return;
  }
  // 画面プリセット & Hz
  const pre = e.target.closest("[data-tl-preset]");
  if (pre) {
    const m = document.getElementById("tlDispMsg");
    setMsg(m, "適用しています…");
    try {
      const res = await invoke("apply_display_preset", { preset: pre.dataset.tlPreset });
      toolsState.dispModes = await invoke("list_display_modes").catch(() => toolsState.dispModes);
      renderTools();
      setMsg(document.getElementById("tlDispMsg"), res, "good");
    } catch (err) {
      setMsg(m, String(err), "err");
    }
    return;
  }
  const hzBtn = e.target.closest("[data-tl-hz]");
  if (hzBtn) {
    try {
      await invoke("set_display_hz", {
        gdiName: hzBtn.dataset.tlHzGdi,
        hz: Number(hzBtn.dataset.tlHz),
      });
      toolsState.dispModes = await invoke("list_display_modes").catch(() => toolsState.dispModes);
      renderTools();
      setMsg(document.getElementById("tlDispMsg"), `${hzBtn.dataset.tlHz}Hz に変更しました`, "good");
    } catch (err) {
      setMsg(document.getElementById("tlDispMsg"), String(err), "err");
    }
    return;
  }
  // マイク
  if (e.target.id === "tlMicToggle") {
    try {
      const r = await invoke("toggle_default_mic_mute");
      showMicOsd(r.muted);
      setMsg(document.getElementById("tlMicMsg"), r.muted ? "🔇 ミュートにしました" : "🎙 ミュートを解除しました", "good");
    } catch (err) {
      setMsg(document.getElementById("tlMicMsg"), String(err), "err");
    }
    return;
  }
  // BT 更新
  if (e.target.id === "tlBtReload") {
    toolsState.bt = await invoke("get_bt_batteries").catch(() => []);
    renderTools();
    return;
  }
  // 電源タイマー
  if (e.target.id === "tlTimerStart") {
    const action = document.getElementById("tlTimerAct").value;
    const min = Number(document.getElementById("tlTimerMin").value) || 30;
    toolsState.powerTimer = { action, mode: "countdown", remainSec: min * 60 };
    renderTools();
    return;
  }
  if (e.target.id === "tlTimerIdle") {
    const action = document.getElementById("tlTimerAct").value;
    toolsState.powerTimer = { action, mode: "idle", idleSec: 0, needIdleSec: 60 };
    renderTools();
    return;
  }
  if (e.target.id === "tlTimerCancel") {
    toolsState.powerTimer = null;
    await invoke("trigger_power_action", { action: "cancel_shutdown" }).catch(() => {});
    renderTools();
    setMsg(document.getElementById("tlTimerMsg"), "タイマーをキャンセルしました", "good");
    return;
  }
  // ウィンドウピン留め
  if (e.target.id === "tlWinReload") {
    toolsState.windows = await invoke("list_windows").catch(() => []);
    renderTools();
    return;
  }
  const pin = e.target.closest("[data-tl-pin]");
  if (pin) {
    try {
      await invoke("set_window_topmost", {
        hwnd: Number(pin.dataset.tlPin),
        topmost: pin.dataset.tlTop === "1",
      });
      toolsState.windows = await invoke("list_windows").catch(() => toolsState.windows);
      renderTools();
      setMsg(document.getElementById("tlWinMsg"), pin.dataset.tlTop === "1" ? "📌 最前面に固定しました" : "最前面固定を解除しました", "good");
    } catch (err) {
      setMsg(document.getElementById("tlWinMsg"), String(err), "err");
    }
    return;
  }
  // ファイルロック
  if (e.target.id === "tlLockCheck") {
    const p = (document.getElementById("tlLockPath")?.value || "").trim();
    toolsState.lockPath = p;
    const m = document.getElementById("tlLockMsg");
    setMsg(m, "調べています…");
    try {
      toolsState.lockers = await invoke("find_file_locks", { path: p });
      renderTools();
    } catch (err) {
      setMsg(m, String(err), "err");
    }
    return;
  }
  const killP = e.target.closest("[data-tl-kill-pid]");
  if (killP) {
    const pid = Number(killP.dataset.tlKillPid);
    const name = killP.dataset.tlKillName || "";
    if (!confirm(`${name} (PID ${pid}) を終了してロックを解除しますか？`)) return;
    try {
      await invoke("kill_process", { pid, name });
      toolsState.lockers = await invoke("find_file_locks", { path: toolsState.lockPath }).catch(() => []);
      renderTools();
      setMsg(document.getElementById("tlLockMsg"), `${name} を終了しました`, "good");
    } catch (err) {
      setMsg(document.getElementById("tlLockMsg"), String(err), "err");
    }
    return;
  }
  // フォルダ容量
  if (e.target.id === "tlScanGo") {
    const r = (document.getElementById("tlScanRoot")?.value || "C:\\").trim();
    return runDirScan(r);
  }
  const sq = e.target.closest("[data-tl-scan-q]");
  if (sq) return runDirScan(sq.dataset.tlScanQ);
  const drill = e.target.closest("[data-tl-drill]");
  if (drill) return runDirScan(drill.dataset.tlDrill);
  const op = e.target.closest("[data-tl-open-path]");
  if (op) {
    invoke("open_process_location", { path: op.dataset.tlOpenPath }).catch(() => {});
    return;
  }
  // ネット診断・Ping
  if (e.target.id === "tlPingToggle") {
    const host = (document.getElementById("tlPingHost")?.value || "1.1.1.1").trim();
    toolsState.pingHost = host || "1.1.1.1";
    toolsState.pingRunning = !toolsState.pingRunning;
    clearInterval(toolsState.pingTimer);
    if (toolsState.pingRunning) {
      toolsState.pingHist = [];
      tickPing();
      toolsState.pingTimer = setInterval(tickPing, 2000);
    }
    renderTools();
    return;
  }
  if (e.target.id === "tlDnsFlush") {
    try {
      const res = await invoke("flush_dns");
      setMsg(document.getElementById("tlNetMsg"), res, "good");
    } catch (err) {
      setMsg(document.getElementById("tlNetMsg"), String(err), "err");
    }
    return;
  }
  if (e.target.id === "tlNetReload") {
    toolsState.netDiag = await invoke("get_net_diag").catch(() => null);
    renderTools();
    return;
  }
  // winget
  if (e.target.id === "tlWgCheck") {
    toolsState.wingetBusy = true;
    renderTools();
    setMsg(document.getElementById("tlWgMsg"), "winget で確認しています（数秒かかります）…");
    try {
      toolsState.wingetApps = await invoke("check_winget_upgrades");
    } catch (err) {
      toolsState.wingetApps = null;
      toolsState.wingetBusy = false;
      renderTools();
      setMsg(document.getElementById("tlWgMsg"), String(err), "err");
      return;
    }
    toolsState.wingetBusy = false;
    renderTools();
    return;
  }
  if (e.target.id === "tlWgAll") {
    if (!confirm("更新可能なアプリを一括更新しますか？")) return;
    toolsState.wingetBusy = true;
    renderTools();
    setMsg(document.getElementById("tlWgMsg"), "一括更新しています…");
    try {
      const res = await invoke("run_winget_upgrade", { id: null });
      toolsState.wingetApps = await invoke("check_winget_upgrades").catch(() => []);
      toolsState.wingetBusy = false;
      renderTools();
      setMsg(document.getElementById("tlWgMsg"), res, "good");
    } catch (err) {
      toolsState.wingetBusy = false;
      renderTools();
      setMsg(document.getElementById("tlWgMsg"), String(err), "err");
    }
    return;
  }
  const wgOne = e.target.closest("[data-tl-wg-id]");
  if (wgOne) {
    const id = wgOne.dataset.tlWgId;
    toolsState.wingetBusy = true;
    renderTools();
    setMsg(document.getElementById("tlWgMsg"), `${id} を更新しています…`);
    try {
      const res = await invoke("run_winget_upgrade", { id });
      toolsState.wingetApps = (toolsState.wingetApps || []).filter((a) => a.id !== id);
      toolsState.wingetBusy = false;
      renderTools();
      setMsg(document.getElementById("tlWgMsg"), res, "good");
    } catch (err) {
      toolsState.wingetBusy = false;
      renderTools();
      setMsg(document.getElementById("tlWgMsg"), String(err), "err");
    }
    return;
  }
  // Discord 修復 & TextInputHost
  if (e.target.id === "tlImeRefresh") {
    const m = document.getElementById("tlDiscordMsg");
    setMsg(m, "TextInputHost を再起動しています…");
    try {
      const res = await invoke("refresh_text_input_host");
      setMsg(m, res, "good");
    } catch (err) {
      setMsg(m, String(err), "err");
    }
    return;
  }
  if (e.target.id === "tlDiscordReload") {
    toolsState.discordList = await invoke("get_discord_status").catch(() => []);
    renderTools();
    return;
  }
  const dFix = e.target.closest("[data-tl-discord-fix]");
  if (dFix) {
    const variant = dFix.dataset.tlDiscordFix;
    const clearCache = dFix.dataset.tlDiscordCache === "1";
    toolsState.discordBusy = true;
    renderTools();
    setMsg(document.getElementById("tlDiscordMsg"), "Discord を修復しています…");
    try {
      const res = await invoke("fix_discord_input", { variant, clearCache });
      toolsState.discordList = await invoke("get_discord_status").catch(() => []);
      toolsState.discordBusy = false;
      renderTools();
      setMsg(document.getElementById("tlDiscordMsg"), res, "good");
    } catch (err) {
      toolsState.discordBusy = false;
      renderTools();
      setMsg(document.getElementById("tlDiscordMsg"), String(err), "err");
    }
    return;
  }
  // 有線 LAN & USB/PCIe 省電力 最適化
  if (e.target.id === "tlTuneReload") {
    toolsState.tuneStatus = await invoke("get_tune_status").catch(() => null);
    renderTools();
    return;
  }
  if (e.target.id === "tlNicOpt") {
    toolsState.tuneBusy = true;
    renderTools();
    setMsg(document.getElementById("tlTuneMsg"), "有線 LAN を最適化しています（数秒通信が切れます）…");
    try {
      const res = await invoke("apply_nic_optimize");
      toolsState.tuneStatus = await invoke("get_tune_status").catch(() => null);
      toolsState.tuneBusy = false;
      renderTools();
      setMsg(document.getElementById("tlTuneMsg"), res, "good");
    } catch (err) {
      toolsState.tuneBusy = false;
      renderTools();
      setMsg(document.getElementById("tlTuneMsg"), String(err), "err");
    }
    return;
  }
  if (e.target.id === "tlUsbPcieOpt") {
    toolsState.tuneBusy = true;
    renderTools();
    setMsg(document.getElementById("tlTuneMsg"), "USB・Bluetooth・PCIe 省電力を OFF にしています…");
    try {
      const res = await invoke("apply_usb_pcie_power_off");
      toolsState.tuneStatus = await invoke("get_tune_status").catch(() => null);
      toolsState.tuneBusy = false;
      renderTools();
      setMsg(document.getElementById("tlTuneMsg"), res, "good");
    } catch (err) {
      toolsState.tuneBusy = false;
      renderTools();
      setMsg(document.getElementById("tlTuneMsg"), String(err), "err");
    }
  }
});
