"""index.html にタスク マネージャー タブをつなぐ (一度だけ流す)。"""
import sys

p = r"D:\claude\usb-watch\ui\index.html"
t = open(p, encoding="utf-8").read()
nl = "\r\n" if "\r\n" in t else "\n"
t = t.replace("\r\n", "\n")


def rep(old, new):
    global t
    if t.count(old) != 1:
        sys.exit(f"match {t.count(old)}: {old[:60]!r}")
    t = t.replace(old, new)


rep('        <button role="tab" data-tab="diag" aria-selected="false">診断・お手入れ</button>',
    '        <button role="tab" data-tab="tm" aria-selected="false">タスクマネージャー</button>\n'
    '        <button role="tab" data-tab="diag" aria-selected="false">診断・お手入れ</button>')
rep('      <section id="tab-diag" hidden>', '''      <section id="tab-tm" hidden>
        <div class="mtools">
          <div class="tabs tm-views" role="tablist" style="margin:0">
            <button role="tab" data-tm-view="procs" aria-selected="true">プロセス</button>
            <button role="tab" data-tm-view="perf" aria-selected="false">パフォーマンス</button>
            <button role="tab" data-tm-view="temps" aria-selected="false">温度・センサー</button>
          </div>
          <span class="sub" id="tmSummary"></span>
        </div>
        <div class="mtools" id="tmProcTools">
          <input type="text" id="tmSearch" placeholder="名前・PID で探す" aria-label="名前・PID で探す" />
          <label class="filters" style="margin:0"><input type="checkbox" id="tmGroup" checked /> 同じアプリをまとめる</label>
          <span class="sub">見出しを押すと並べ替えます。2秒ごとに更新します。</span>
        </div>
        <div id="tmBody"><div class="empty">読んでいます…</div></div>
      </section>

      <section id="tab-diag" hidden>''')
rep('          for (const t of ["list", "map", "spec", "ssd", "diag", "tree", "hist", "settings"])',
    '          for (const t of ["list", "map", "spec", "ssd", "tm", "diag", "tree", "hist", "settings"])')
rep('          if (b.dataset.tab === "diag") loadDiag();',
    '          if (b.dataset.tab === "diag") loadDiag();\n          if (b.dataset.tab === "tm") loadTaskMgr();')
rep('    <script src="diag.js"></script>', '    <script src="diag.js"></script>\n    <script src="taskmgr.js"></script>')
rep('      .mtools {', '''      /* タスク マネージャー */
      .tm-procs-wrap {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(260px, 340px);
        gap: 12px;
        align-items: start;
      }
      @media (max-width: 980px) {
        .tm-procs-wrap {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .tm-table {
        max-height: calc(100vh - 260px);
        overflow: auto;
      }
      .tm-table th {
        position: sticky;
        top: 0;
        background: var(--panel);
        z-index: 1;
        padding: 0;
      }
      .tm-sort {
        width: 100%;
        text-align: left;
        border: none;
        border-radius: 0;
        background: transparent;
        font-size: 13px;
        font-weight: 600;
        color: var(--muted);
        padding: 8px 10px;
        min-height: 0;
      }
      .tm-sort.on {
        color: var(--accent);
      }
      .tm-row {
        cursor: pointer;
      }
      .tm-row:hover td {
        background: var(--bg);
      }
      .tm-row.sel td {
        background: var(--ok-bg);
      }
      .tm-heat.mid {
        background: var(--off-bg);
      }
      .tm-heat.high {
        background: var(--bad-bg);
        color: var(--bad);
        font-weight: 700;
      }
      .tm-detail {
        position: sticky;
        top: 10px;
      }
      .tm-detail h3 {
        margin: 0 0 8px;
        font-size: 17px;
      }
      .tm-mono {
        font-family: Consolas, "Cascadia Mono", monospace;
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .tm-grid {
        display: grid;
        gap: 12px;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 360px), 1fr));
        align-items: start;
      }
      .tm-card h3 {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .tm-big {
        margin-left: auto;
        font-size: 24px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .tm-big.mid,
      .tm-t.mid {
        color: var(--off);
      }
      .tm-big.high,
      .tm-t.high {
        color: var(--bad);
      }
      .tm-spark {
        width: 100%;
        height: 70px;
        display: block;
        margin: 4px 0 6px;
        background: var(--bg);
        border-radius: 6px;
      }
      .tm-spark .line {
        fill: none;
        stroke: var(--accent);
        stroke-width: 2;
        vector-effect: non-scaling-stroke;
      }
      .tm-spark .fill {
        fill: var(--ok-bg);
        stroke: none;
      }
      .tm-spark.temp .line {
        stroke: var(--bad);
      }
      .tm-spark.temp .fill {
        fill: var(--bad-bg);
      }
      .tm-cores {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(26px, 1fr));
        gap: 4px;
        margin-top: 8px;
      }
      .tm-core {
        position: relative;
        height: 54px;
        background: var(--bg);
        border: 1px solid var(--line);
        border-radius: 4px;
        overflow: hidden;
      }
      .tm-core span {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        background: var(--accent);
        opacity: 0.75;
      }
      .tm-core em {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 1px;
        text-align: center;
        font-size: 10px;
        font-style: normal;
        color: var(--text);
      }
      .tm-membar {
        display: flex;
        height: 14px;
        border-radius: 4px;
        overflow: hidden;
        background: var(--line);
        margin: 6px 0;
      }
      .tm-membar .use,
      .tm-legend .use::before {
        background: var(--accent);
      }
      .tm-membar .mod,
      .tm-legend .mod::before {
        background: var(--off);
      }
      .tm-membar .stb,
      .tm-legend .stb::before {
        background: #6d9be0;
      }
      .tm-membar .free,
      .tm-legend .free::before {
        background: var(--line);
      }
      .tm-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 14px;
        font-size: 13px;
      }
      .tm-legend span::before {
        content: "";
        display: inline-block;
        width: 10px;
        height: 10px;
        border-radius: 2px;
        margin-right: 4px;
      }
      .tm-engines {
        display: grid;
        gap: 4px;
        margin: 6px 0;
      }
      .tm-engines > div {
        display: grid;
        grid-template-columns: minmax(0, 150px) 1fr 44px;
        gap: 8px;
        align-items: center;
      }
      .tm-engines b {
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .tm-gauges {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
        gap: 8px;
      }
      .tm-gauge {
        border: 1px solid var(--line);
        border-left-width: 6px;
        border-radius: 10px;
        padding: 8px 10px;
        background: var(--bg);
      }
      .tm-gauge.low {
        border-left-color: var(--ok);
      }
      .tm-gauge.mid {
        border-left-color: var(--off);
      }
      .tm-gauge.high {
        border-left-color: var(--bad);
      }
      .tm-gv {
        font-size: 26px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .tm-gv small {
        font-size: 14px;
        font-weight: 600;
        margin-left: 2px;
      }
      .tm-sensors dt {
        font-size: 14px;
      }
      .mtools {''')
open(p, "w", encoding="utf-8", newline="").write(t.replace("\n", nl))
print("ok")
