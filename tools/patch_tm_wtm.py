"""index.html: タスク マネージャーを RustWTM 風 (2段の見出し・色の濃さ・右クリック) にし、
タスク マネージャーだけの窓 (tm-only) を出せるようにする (一度だけ流す)。"""
import re
import sys

p = r"D:\claude\usb-watch\ui\index.html"
t = open(p, encoding="utf-8").read()
nl = "\r\n" if "\r\n" in t else "\n"
t = t.replace("\r\n", "\n")

# ---- 枠 ----
m = re.search(r'      <section id="tab-tm" hidden>\n.*?\n      </section>\n', t, re.S)
if not m:
    sys.exit("tab-tm not found")
TAB = '''      <section id="tab-tm" hidden>
        <div class="mtools">
          <div class="tabs tm-views" role="tablist" style="margin:0">
            <button role="tab" data-tm-view="procs" aria-selected="true">プロセス</button>
            <button role="tab" data-tm-view="perf" aria-selected="false">パフォーマンス</button>
            <button role="tab" data-tm-view="temps" aria-selected="false">温度・センサー</button>
          </div>
          <span class="sub" id="tmSummary"></span>
          <span class="tm-win">
            <button id="tmPopout" class="tm-main-only">タスクマネージャーだけの窓で開く</button>
            <label class="filters tm-only-only" style="margin:0"><input type="checkbox" id="tmOnTop" /> いつも手前に表示</label>
          </span>
        </div>
        <div class="mtools" id="tmProcTools">
          <div class="tm-seg" role="group" aria-label="並べ方">
            <button data-tm-pv="apps" aria-pressed="true">アプリごと</button>
            <button data-tm-pv="list" aria-pressed="false">1つずつ</button>
            <button data-tm-pv="tree" aria-pressed="false">親子（ツリー）</button>
          </div>
          <input type="text" id="tmSearch" placeholder="名前・PID で探す" aria-label="名前・PID で探す" />
          <span class="sub">見出しで並べ替え・行の上で右クリック（またはメニュー キー）で操作・2秒ごとに更新</span>
        </div>
        <div class="mtools" id="tmPerfTools" hidden>
          <span class="sub">グラフの長さ：</span>
          <div class="tm-seg" role="group" aria-label="グラフの長さ">
            <button data-tm-range="60" aria-pressed="true">1 分</button>
            <button data-tm-range="120" aria-pressed="false">2 分</button>
            <button data-tm-range="300" aria-pressed="false">5 分</button>
          </div>
          <span class="sub">グラフの上にマウスを置くと、その時の値が出ます。</span>
        </div>
        <div class="msgline" id="tmToast" aria-live="polite"></div>
        <div id="tmBody"><div class="empty">読んでいます…</div></div>
        <div id="tmMenu" class="tm-menu" role="menu" aria-label="プロセスの操作" hidden></div>
        <div id="tmTip" class="tm-tip" role="status" hidden></div>
      </section>
'''
t = t[:m.start()] + TAB + t[m.end():]

# ---- 古い色の決まりを消す ----
OLD = '''      .tm-heat.mid {
        background: var(--off-bg);
      }
      .tm-heat.high {
        background: var(--bad-bg);
        color: var(--bad);
        font-weight: 700;
      }
'''
if OLD not in t:
    sys.exit("old heat css not found")
t = t.replace(OLD, "")
t = t.replace('''      .tm-table {
        max-height: calc(100vh - 260px);''', '''      .tm-table {
        max-height: calc(100vh - 290px);''')

CSS = '''      /* タスク マネージャー (RustWTM 風) */
      #tmPerfTools[hidden],
      .tm-menu[hidden],
      .tm-tip[hidden] {
        display: none;
      }
      .tm-win {
        margin-left: auto;
      }
      body:not(.tm-only) .tm-only-only,
      body.tm-only .tm-main-only {
        display: none;
      }
      body.tm-only header,
      body.tm-only #recent,
      body.tm-only #idbox,
      body.tm-only main > .tabs {
        display: none;
      }
      body.tm-only main {
        padding-top: 8px;
      }
      body.tm-only .tm-table {
        max-height: calc(100vh - 170px);
      }
      .tm-seg {
        display: inline-flex;
        border: 1px solid var(--line);
        border-radius: 8px;
        overflow: hidden;
      }
      .tm-seg button {
        border: none;
        border-radius: 0;
        min-height: 32px;
        padding: 4px 12px;
        background: var(--panel);
        color: var(--text);
      }
      .tm-seg button + button {
        border-left: 1px solid var(--line);
      }
      .tm-seg button[aria-pressed="true"] {
        background: var(--accent);
        color: var(--accent-text);
        font-weight: 700;
      }
      .tm-table table {
        font-size: 13px;
      }
      .tm-table td {
        padding: 3px 8px;
        white-space: nowrap;
      }
      .tm-table th.num .tm-sort {
        text-align: right;
      }
      .tm-sort .tm-tot {
        display: block;
        font-size: 18px;
        font-weight: 700;
        color: var(--text);
        line-height: 1.2;
      }
      .tm-sort .tm-lab {
        display: block;
        font-size: 12px;
      }
      .tm-sort.on .tm-lab {
        color: var(--accent);
      }
      .tm-name {
        max-width: 420px;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tm-table .tm-heat {
        --heat: var(--off);
        background: color-mix(in srgb, var(--heat) calc(var(--h, 0) * 42%), transparent);
      }
      .tm-table .tm-heat.high {
        font-weight: 700;
      }
      .tm-row:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: -2px;
      }
      .tm-row.susp td {
        color: var(--muted);
      }
      .tm-tag {
        display: inline-block;
        font-size: 11px;
        padding: 0 6px;
        border-radius: 999px;
        background: var(--off-bg);
        color: var(--off);
        font-weight: 700;
      }
      .tm-indent {
        display: inline-block;
        width: calc(var(--d, 0) * 16px);
      }
      .tm-twisty {
        min-height: 0;
        padding: 0 4px;
        margin-right: 4px;
        font-size: 11px;
        border-radius: 4px;
        min-width: 38px;
        text-align: left;
      }
      .tm-twisty-sp {
        display: inline-block;
        width: 42px;
      }
      .tm-prio {
        display: block;
        margin: 8px 0;
      }
      .tm-menu {
        position: fixed;
        z-index: 50;
        min-width: 230px;
        background: var(--panel);
        color: var(--text);
        border: 1px solid var(--line);
        border-radius: 8px;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28);
        padding: 4px;
      }
      .tm-menu button {
        display: block;
        width: 100%;
        text-align: left;
        border: none;
        background: transparent;
        border-radius: 6px;
        padding: 5px 10px 5px 26px;
        min-height: 0;
        color: var(--text);
      }
      .tm-menu button:hover:not([disabled]),
      .tm-menu button:focus-visible {
        background: var(--bg);
        outline: 2px solid var(--accent);
        outline-offset: -2px;
      }
      .tm-menu button.danger {
        color: var(--bad);
      }
      .tm-menu button[aria-checked="true"] {
        font-weight: 700;
      }
      .tm-menu button[aria-checked="true"]::before {
        content: "●";
        position: absolute;
        margin-left: -16px;
        color: var(--accent);
      }
      .tm-menu .sep {
        height: 1px;
        background: var(--line);
        margin: 4px 0;
      }
      .tm-menu .hd {
        font-size: 12px;
        color: var(--muted);
        padding: 4px 10px;
        max-width: 320px;
        overflow-wrap: anywhere;
      }
      .tm-tip {
        position: fixed;
        z-index: 60;
        pointer-events: none;
        background: var(--text);
        color: var(--panel);
        padding: 3px 8px;
        border-radius: 6px;
        font-size: 12px;
        white-space: nowrap;
      }
      .tm-axis {
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        color: var(--muted);
      }
    </style>
  </head>'''
if t.count("    </style>\n  </head>") != 1:
    sys.exit("style end not unique")
t = t.replace("    </style>\n  </head>", CSS, 1)
open(p, "w", encoding="utf-8", newline="").write(t.replace("\n", nl))
print("ok")
