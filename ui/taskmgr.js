// タスク マネージャー タブ (Windows 10 風プロセス / パフォーマンス / 温度・センサー)。
// index.html の state・invoke・esc・setMsg・fmtTime と、icons.js の iconSvg を使う。
// window.__USBWATCH_MODE === "taskmgr" のときは、タスク マネージャーだけの画面になる。

const TM_ONLY = window.__USBWATCH_MODE === "taskmgr";
const TM_STEP = 2; // 何秒ごとに読むか
const TM_MAX = 150; // グラフの記録 (5 分ぶん)

const tmState = {
  view: "procs",
  procView: "apps", // apps: アプリごと / list: 1つずつ / tree: 親子
  perfLayout: "win10", // win10: 左一覧＋右大グラフ / grid: カード一覧
  perfSel: "cpu", // パフォーマンス画面で選択中の項目
  cpuGraphMode: "overall", // overall: 全体 / cores: 論理プロセッサ
  paused: false,
  procs: [],
  perf: null,
  sort: { key: "cpu", dir: -1 },
  selected: null, // 選んだ行の key
  detailOpen: false, // 右の詳細パネルを開くか
  detail: null,
  hist: new Map(), // グラフの記録: 名前 → 値の配列
  range: 60, // グラフの長さ (秒)
  closed: new Set(), // ツリーで閉じた PID
  sensorClosed: new Set(), // 温度タブで閉じたハードウェア名
  menuKey: null,
  sensors: null,
  nvme: null,
  startups: null,
  sigInfo: null,
  busy: false,
};

try {
  const saved = JSON.parse(localStorage.getItem("tm-prefs") || "{}");
  if (["apps", "list", "tree"].includes(saved.procView))
    tmState.procView = saved.procView;
  if ([60, 120, 300].includes(saved.range)) tmState.range = saved.range;
  if (["win10", "grid"].includes(saved.perfLayout))
    tmState.perfLayout = saved.perfLayout;
  if (["overall", "cores"].includes(saved.cpuGraphMode))
    tmState.cpuGraphMode = saved.cpuGraphMode;
} catch {}

function tmSavePrefs(extra = {}) {
  try {
    const old = JSON.parse(localStorage.getItem("tm-prefs") || "{}");
    localStorage.setItem(
      "tm-prefs",
      JSON.stringify({
        ...old,
        procView: tmState.procView,
        range: tmState.range,
        perfLayout: tmState.perfLayout,
        cpuGraphMode: tmState.cpuGraphMode,
        ...extra,
      }),
    );
  } catch {}
}

const PRIO = [
  ["high", "高"],
  ["above", "通常以上"],
  ["normal", "通常"],
  ["below", "通常以下"],
  ["idle", "低"],
];
const PRIO_WORD = Object.fromEntries([...PRIO, ["realtime", "リアルタイム"]]);

const tmFmtBytes = (n) => {
  const v = Number(n) || 0;
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(1)} GB`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${Math.round(v)} B`;
};

const tmFmtRate = (bps) =>
  bps < 0.05 * 1024 * 1024
    ? bps > 0
      ? "0.1 MB/秒 未満"
      : "0 MB/秒"
    : `${(bps / 1024 / 1024).toFixed(1)} MB/秒`;

const tmFmtRateShort = (bps) =>
  bps <= 0 ? "0" : bps < 0.05 * 1024 * 1024 ? "0.1未満" : tmFmtRate(bps);

const tmFmtBits = (bps) => {
  const b = Math.max(0, Number(bps) || 0) * 8;
  if (b >= 1e9) return `${(b / 1e9).toFixed(2)} Gbps`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} Mbps`;
  return `${(b / 1e3).toFixed(0)} Kbps`;
};

const tmUptime = (s) => {
  const sec = Math.max(0, Math.floor(Number(s) || 0));
  const d = Math.floor(sec / 86400),
    h = Math.floor((sec % 86400) / 3600),
    m = Math.floor((sec % 3600) / 60),
    ss = sec % 60;
  const pad = (x) => String(x).padStart(2, "0");
  return `${d}:${pad(h)}:${pad(m)}:${pad(ss)}`;
};

function tmPush(key, v) {
  const a = tmState.hist.get(key) || [];
  a.push(Number.isFinite(v) ? v : 0);
  while (a.length > TM_MAX) a.shift();
  tmState.hist.set(key, a);
}

/** グラフに今出している点 */
function tmWindow(key) {
  const n = Math.max(2, Math.round(tmState.range / TM_STEP));
  return { n, a: (tmState.hist.get(key) || []).slice(-n) };
}

/** Windows 10 風方眼グリッド付き SVG グラフ */
function tmGridLines(w, h, cols = 10, rows = 4) {
  let out = "";
  for (let i = 1; i < cols; i++) {
    const x = ((w / cols) * i).toFixed(1);
    out += `<line x1="${x}" y1="0" x2="${x}" y2="${h}" class="grid-line"/>`;
  }
  for (let j = 1; j < rows; j++) {
    const y = ((h / rows) * j).toFixed(1);
    out += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" class="grid-line"/>`;
  }
  return out;
}

/** 0〜max の値のグラフ (SVG)。fmt はマウスを置いたときの値の書き方 (pct / temp / bits) */
function tmSpark(key, max = 100, cls = "", fmt = "pct", opts = {}) {
  const { n, a } = tmWindow(key);
  const w = opts.w || (opts.big ? 800 : 640);
  const h = opts.h || (opts.big ? 240 : 130);
  const safeMax = max > 0 ? max : 1;
  const x = (i) => ((i + n - a.length) / (n - 1)) * w;
  const y = (v) => h - Math.max(0, Math.min(1, v / safeMax)) * (h - 4) - 2;
  // データ点が 1 点だけのときでも線と塗りが見えるように右端へ少し伸ばす
  let linePts = "";
  let fillPts = "";
  if (a.length === 1) {
    const y0 = y(a[0]).toFixed(1);
    linePts = `${(w - 14).toFixed(1)},${y0} ${w},${y0}`;
    fillPts = `${(w - 14).toFixed(1)},${h} ${linePts} ${w},${h}`;
  } else if (a.length > 1) {
    linePts = a.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    fillPts = `${x(0).toFixed(1)},${h} ${linePts} ${w},${h}`;
  }
  const label = tmState.range >= 120 ? `${tmState.range / 60} 分前` : "60 秒";
  const grid = opts.noGrid
    ? ""
    : tmGridLines(w, h, opts.cols || (opts.big ? 12 : 10), opts.rows || (opts.big ? 5 : 4));
  const svgClass = `tm-spark ${cls}${opts.big ? " big" : ""}`;
  const svg = `<svg class="${svgClass}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" data-hist="${esc(key)}" data-fmt="${fmt}" role="img" aria-label="${esc(label)}から今までのグラフ">
    ${grid}
    <polyline points="${fillPts}" class="fill"/>
    <polyline points="${linePts}" class="line"/>
  </svg>`;
  if (opts.bare) return svg;
  return `<div class="tm-spark-wrap">${svg}<div class="tm-axis"><span>${label}</span><span>0</span></div></div>`;
}

/** サイドバー用ワイドミニスパークライン */
function tmMiniSpark(key, max = 100, cls = "") {
  const { n, a } = tmWindow(key);
  const w = 220,
    h = 44;
  const safeMax = max > 0 ? max : 1;
  const x = (i) => ((i + n - a.length) / (n - 1)) * w;
  const y = (v) => h - Math.max(0, Math.min(1, v / safeMax)) * (h - 4) - 2;
  let linePts = "";
  let fillPts = "";
  if (a.length === 1) {
    const y0 = y(a[0]).toFixed(1);
    linePts = `${w - 8},${y0} ${w},${y0}`;
    fillPts = `${w - 8},${h} ${linePts} ${w},${h}`;
  } else if (a.length > 1) {
    linePts = a.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    fillPts = `${x(0).toFixed(1)},${h} ${linePts} ${w},${h}`;
  }
  return `<svg class="tm-mini-svg tm-spark ${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <line x1="0" y1="22" x2="${w}" y2="22" class="grid-line"/>
    <line x1="${w / 3}" y1="0" x2="${w / 3}" y2="${h}" class="grid-line"/>
    <line x1="${(w * 2) / 3}" y1="0" x2="${(w * 2) / 3}" y2="${h}" class="grid-line"/>
    <polyline points="${fillPts}" class="fill"/>
    <polyline points="${linePts}" class="line"/>
  </svg>`;
}

function tmFmtValue(fmt, v) {
  if (fmt === "temp") return `${v.toFixed(0)}℃`;
  if (fmt === "bits") return tmFmtBits(v / 8);
  return `${v.toFixed(1)}%`;
}

function tmLevel(v, warn, hot) {
  return v >= hot ? "high" : v >= warn ? "mid" : "low";
}

// ---------- プロセス ----------
const tmSum = (r) => {
  r.cpu = 0;
  r.memory = 0;
  r.io_read_bps = 0;
  r.io_write_bps = 0;
  r.gpu = 0;
  r.gpu_memory = 0;
  r.threads = 0;
  r.handles = 0;
  r.working_set = 0;
  r.commit = 0;
};
function tmAdd(g, p) {
  g.cpu += p.cpu;
  g.memory += p.memory;
  g.working_set += p.working_set || 0;
  g.commit += p.commit || 0;
  g.io_read_bps += p.io_read_bps;
  g.io_write_bps += p.io_write_bps;
  g.gpu = Math.max(g.gpu, p.gpu);
  g.gpu_memory += p.gpu_memory;
  g.threads += p.threads;
  g.handles += p.handles;
}

function tmQuery() {
  return (document.getElementById("tmSearch")?.value || "")
    .trim()
    .toLowerCase();
}
const tmMatch = (p, q) =>
  [p.name, p.description, String(p.pid), p.path].some((s) =>
    String(s || "")
      .toLowerCase()
      .includes(q),
  );

function tmSortFn() {
  const { key, dir } = tmState.sort;
  const val = (r) => {
    if (key === "io") return (r.io_read_bps || 0) + (r.io_write_bps || 0);
    if (key === "name") return (r.description || r.name || "").toLowerCase();
    return Number(r[key]) || 0;
  };
  return (a, b) => {
    const x = val(a),
      y = val(b);
    if (x !== y) return (x < y ? -1 : 1) * dir;
    // 同値のときに 2 秒ごとにガタガタ入れ替わらないよう安定タイブレーカー
    const na = (a.description || a.name || "").toLowerCase();
    const nb = (b.description || b.name || "").toLowerCase();
    if (na !== nb) return na < nb ? -1 : 1;
    return (a.pid || 0) - (b.pid || 0);
  };
}

/** プロセス種別の鮮やかなバッジ色＆文字 */
function tmProcBadge(r) {
  const nm = (r.name || "").toLowerCase();
  const path = (r.path || "").toLowerCase();
  if (r.suspended) return { c: "#64748b", ch: "⏸" };
  if (/chrome|msedge|firefox|brave|vivaldi|opera|iron|waterfox/.test(nm))
    return { c: "#2563eb", ch: "W" };
  if (/discord|slack|teams|zoom|line|skype/.test(nm))
    return { c: "#6366f1", ch: "C" };
  if (/code|devenv|cursor|windsurf|antigravity|idea|wt\.exe|powershell|pwsh|cmd/.test(nm))
    return { c: "#0891b2", ch: ">" };
  if (/explorer|dwm|svchost|system|registry|csrss|lsass|services|audiodg|searchhost|startmenu|shellexperience/.test(nm) || path.includes("\\windows\\"))
    return { c: "#475569", ch: "S" };
  if (r.gpu >= 5 || /steam|epic|riot|valorant|overwatch|obs|nvidia|radeon/.test(nm))
    return { c: "#db2777", ch: "G" };
  // 名前ハッシュで落ち着いた鮮やか色
  const colors = ["#0078d4", "#059669", "#7c3aed", "#d97706", "#0284c7", "#e11d48"];
  let h = 0;
  for (let i = 0; i < nm.length; i++) h = (h * 31 + nm.charCodeAt(i)) | 0;
  const label = (r.description || r.name || "?").trim().charAt(0).toUpperCase() || "?";
  return { c: colors[Math.abs(h) % colors.length], ch: label };
}

/** 表に出す行 (ツリーのときは depth と kids もつく) */
function tmRows() {
  const q = tmQuery();
  const all = tmState.procs.filter((p) => p.pid !== 0);
  if (tmState.procView === "apps") {
    const m = new Map();
    for (const p of q ? all.filter((p) => tmMatch(p, q)) : all) {
      const k = (p.path || p.name).toLowerCase();
      if (!m.has(k)) {
        const g = { ...p, key: k, count: 0, pids: [], susp: 0 };
        tmSum(g);
        m.set(k, g);
      }
      const g = m.get(k);
      g.count++;
      g.pids.push(p.pid);
      if (p.suspended) g.susp++;
      if (p.not_responding) g.not_responding = true;
      tmAdd(g, p);
      if (!g.description && p.description) g.description = p.description;
    }
    const rows = [...m.values()];
    for (const g of rows) g.suspended = g.susp === g.count;
    return rows.sort(tmSortFn());
  }
  const one = (p) => ({ ...p, key: String(p.pid), count: 1, pids: [p.pid] });
  if (tmState.procView === "list")
    return (q ? all.filter((p) => tmMatch(p, q)) : all)
      .map(one)
      .sort(tmSortFn());

  // 親子: 親が先に起動しているときだけ親子とみなす
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const parentOf = (p) => {
    const par = byPid.get(p.ppid);
    return par && par.pid !== p.pid && (par.start_ms || 0) <= (p.start_ms || 0)
      ? par
      : null;
  };
  const kids = new Map();
  for (const p of all) {
    const par = parentOf(p);
    const k = par ? par.pid : 0;
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(p);
  }
  let keep = null;
  if (q) {
    keep = new Set();
    for (const p of all)
      if (tmMatch(p, q))
        for (let c = p; c && !keep.has(c.pid); c = parentOf(c)) keep.add(c.pid);
  }
  const out = [];
  const sortFn = tmSortFn();
  const walk = (pid, depth) => {
    const list = (kids.get(pid) || [])
      .filter((p) => !keep || keep.has(p.pid))
      .map(one)
      .sort(sortFn);
    for (const r of list) {
      r.depth = depth;
      r.kids = (kids.get(r.pid) || []).filter(
        (p) => !keep || keep.has(p.pid),
      ).length;
      out.push(r);
      if (r.kids && (q || !tmState.closed.has(r.pid))) walk(r.pid, depth + 1);
    }
  };
  walk(0, 0);
  return out;
}

/** Windows 10 タスクマネージャー風の 5 段階ヒートマップ (h0〜h4) */
function tmHeatClass(v, full) {
  const ratio = Math.max(0, Math.min(1, v / (full || 1)));
  if (ratio < 0.04) return "h0";
  if (ratio < 0.22) return "h1";
  if (ratio < 0.5) return "h2";
  if (ratio < 0.8) return "h3";
  return "h4";
}
function tmCell(v, full, text) {
  return `<td class="num tm-heat ${tmHeatClass(v, full)}">${text}</td>`;
}

/** 見出しの上に出す PC 全体の値 */
function tmTotals() {
  const p = tmState.perf;
  if (!p) return {};
  const disk = Math.max(0, ...p.disks.map((d) => d.active));
  const g = p.gpus[0];
  const gpuMem = p.gpus.reduce((s, x) => s + x.dedicated_used, 0);
  const gpuTot = p.gpus.reduce((s, x) => s + x.dedicated_total, 0);
  return {
    cpu: `${p.cpu.total.toFixed(0)}%`,
    memory: `${p.memory.total ? ((p.memory.used / p.memory.total) * 100).toFixed(0) : 0}%`,
    io: `${disk.toFixed(0)}%`,
    gpu: g ? `${Math.max(...p.gpus.map((x) => x.util)).toFixed(0)}%` : "",
    gpu_memory: gpuTot ? `${((gpuMem / gpuTot) * 100).toFixed(0)}%` : "",
  };
}

function tmProcTable() {
  const rows = tmRows();
  const tot = tmTotals();
  const head = [
    ["name", "名前", "", "var(--accent)"],
    ["pid", "PID", "", "transparent"],
    ["cpu", "CPU", "全部のコアを 100% として", "var(--tm-cpu)"],
    ["memory", "メモリ", "全体はメモリの使用率", "var(--tm-mem)"],
    [
      "io",
      "ディスク等",
      "読み書きの速さ（通信も入る）。全体はいちばん忙しいディスクのアクティブ時間",
      "var(--tm-disk)",
    ],
    ["gpu", "GPU", "", "var(--tm-gpu)"],
    ["gpu_memory", "GPU メモリ", "全体は専用メモリ（VRAM）の使用率", "var(--tm-gpu)"],
    ["threads", "スレッド", "", "transparent"],
    ["handles", "ハンドル", "", "transparent"],
  ];
  const th = head
    .map(([k, label, tip, col]) => {
      const on = tmState.sort.key === k;
      const num = k !== "name";
      return `<th class="${num ? "num" : ""}"><button class="tm-sort ${on ? "on" : ""}" style="--col-c:${col}" data-sort="${k}" aria-sort="${on ? (tmState.sort.dir < 0 ? "descending" : "ascending") : "none"}" ${tip ? `title="${esc(tip)}"` : ""}>
        <span class="tm-tot">${tot[k] || "&nbsp;"}</span><span class="tm-lab">${label}${on ? (tmState.sort.dir < 0 ? " ▼" : " ▲") : ""}</span></button></th>`;
    })
    .join("");
  const limit = tmState.procView === "tree" ? 800 : 400;
  const body = rows
    .slice(0, limit)
    .map((r) => {
      const sel = tmState.selected === r.key ? " sel" : "";
      const title =
        r.description &&
        r.description.toLowerCase() !==
          r.name.toLowerCase().replace(/\.exe$/, "")
          ? r.description
          : "";
      const tree =
        tmState.procView === "tree"
          ? `<span class="tm-indent" style="--d:${r.depth}"></span>${
              r.kids
                ? `<button class="tm-twisty" data-twisty="${r.pid}" aria-expanded="${!tmState.closed.has(r.pid)}" title="${tmState.closed.has(r.pid) ? "子のプロセスを出す" : "子のプロセスをしまう"}">${tmState.closed.has(r.pid) ? "▸" : "▾"} ${r.kids}</button>`
                : `<span class="tm-twisty-sp"></span>`
            }`
          : "";
      const pb = tmProcBadge(r);
      return `<tr class="tm-row${sel}${r.suspended ? " susp" : ""}${r.not_responding ? " hung" : ""}" data-key="${esc(r.key)}" tabindex="0" aria-selected="${!!sel}">
      <td class="tm-name" title="${esc(r.path || r.name)}">${tree}<span class="tm-pbadge" style="--pb-c:${pb.c}">${esc(pb.ch)}</span><b>${esc(title || r.name)}</b>${title ? ` <span class="sub">${esc(r.name)}</span>` : ""}${r.count > 1 ? ` <span class="sub">(${r.count})</span>` : ""}${r.not_responding ? ` <span class="tm-tag hung">応答なし</span>` : ""}${r.suspended ? ` <span class="tm-tag">一時停止</span>` : r.susp ? ` <span class="tm-tag">${r.susp}個停止</span>` : ""}</td>
      <td class="num">${r.count > 1 ? "−" : r.pid}</td>
      ${tmCell(r.cpu, 40, `${r.cpu.toFixed(1)}%`)}
      ${tmCell(r.memory / 1024 ** 2, 1800, tmFmtBytes(r.memory))}
      ${tmCell((r.io_read_bps + r.io_write_bps) / 1024 ** 2, 10, tmFmtRateShort(r.io_read_bps + r.io_write_bps))}
      ${tmCell(r.gpu, 50, r.gpu > 0 ? `${r.gpu.toFixed(0)}%${r.gpu_engine && r.gpu >= 5 ? ` <span class="sub">${esc(r.gpu_engine)}</span>` : ""}` : "0%")}
      ${tmCell(r.gpu_memory / 1024 ** 2, 1800, r.gpu_memory ? tmFmtBytes(r.gpu_memory) : "0")}
      <td class="num">${r.threads}</td><td class="num">${r.handles.toLocaleString("ja-JP")}</td>
    </tr>`;
    })
    .join("");
  const selRow = tmState.selected ? tmFind(tmState.selected) : null;
  const p = tmState.perf;
  const procCount = tmState.procs.filter((x) => x.pid !== 0).length;
  const footer = `<div class="tm-footer">
    <div class="tm-footer-info">
      <span>プロセス: <b>${procCount}</b>（表示 ${Math.min(rows.length, limit)} 件）</span>
      ${p ? `<span>スレッド: <b>${p.threads.toLocaleString("ja-JP")}</b></span><span>稼働: <b>${tmUptime(p.uptime_sec)}</b></span>` : ""}
      ${selRow ? `<span>選択中: <b>${esc(selRow.description || selRow.name)}</b></span>` : `<span class="sub">行をクリックで選択・右クリックでメニュー</span>`}
    </div>
    <div class="tm-footer-actions">
      <button class="small-btn" data-tm-toggle-detail ${selRow ? "" : "disabled"}>${tmState.detailOpen ? "詳細を隠す" : "くわしく見る"}</button>
      <button class="small-btn" data-tm-open ${selRow && (tmState.detail?.path || selRow.path) ? "" : "disabled"}>場所を開く</button>
      <button class="small-btn" data-tm-suspend="${selRow?.suspended ? "0" : "1"}" ${selRow ? "" : "disabled"}>${selRow?.suspended ? "再開" : "一時停止"}</button>
      <button class="small-btn danger" data-tm-kill ${selRow ? "" : "disabled"}>タスクの終了${selRow && selRow.pids.length > 1 ? ` (${selRow.pids.length})` : ""}</button>
    </div>
  </div>`;
  return `<div class="tablewrap tm-table"><table><thead><tr>${th}</tr></thead><tbody>${body || `<tr><td colspan="9" class="empty">一致するプロセスがありません</td></tr>`}</tbody></table></div>
    ${rows.length > limit ? `<p class="sub">多いので上から ${limit} 件だけ出しています（検索で絞り込めます）。</p>` : ""}
    ${footer}`;
}

function tmFind(key) {
  if (!key) return null;
  return (
    tmRows().find((x) => x.key === key) ||
    (() => {
      const p = tmState.procs.find((p) => String(p.pid) === key);
      return p ? { ...p, key, count: 1, pids: [p.pid] } : null;
    })()
  );
}

function tmDetailHtml() {
  if (!tmState.selected)
    return `<p class="sub">一覧の行を選ぶと、くわしい情報と操作がここに出ます。</p>`;
  const r = tmFind(tmState.selected);
  if (!r)
    return `<p class="sub">このプロセスは終わりました。</p><button data-tm-close>くわしい欄を閉じる</button>`;
  const d =
    tmState.detail && r.pids && r.pids.includes(tmState.detail.pid)
      ? tmState.detail
      : null;
  const parent = tmState.procs.find((p) => p.pid === r.ppid);
  const prio = d?.priority || "";
  return `<div class="tm-detail-head"><h3>${esc(r.description || r.name)}</h3><button class="small-btn" data-tm-close>閉じる</button></div>
    <dl class="kv">
      <dt>名前</dt><dd>${esc(r.name)}</dd>
      <dt>状態</dt><dd>${r.suspended ? "<b>一時停止中</b>" : r.susp ? `${r.susp} 個が一時停止中` : "実行中"}</dd>
      <dt>PID</dt><dd>${r.pids.length > 1 ? `${r.pids.length} 個：${r.pids.slice(0, 20).join(", ")}${r.pids.length > 20 ? " …" : ""}` : r.pid}</dd>
      ${r.pids.length === 1 && parent ? `<dt>親プロセス</dt><dd>${esc(parent.name)}（${parent.pid}）</dd>` : ""}
      ${r.start_ms ? `<dt>起動時刻</dt><dd>${esc(new Date(r.start_ms).toLocaleString("ja-JP"))}</dd>` : ""}
      <dt>メモリ</dt><dd>${tmFmtBytes(r.memory)}（WS ${tmFmtBytes(r.working_set || 0)}・コミット ${tmFmtBytes(r.commit || 0)}）</dd>
      ${d?.company ? `<dt>会社</dt><dd>${esc(d.company)}</dd>` : ""}
      ${d?.version ? `<dt>版</dt><dd>${esc(d.version)}</dd>` : ""}
      <dt>場所</dt><dd class="tm-mono">${esc(d?.path || r.path || "（権限が足りず読めません。管理者で開くと読めることがあります）")}</dd>
      ${d?.command_line ? `<dt>コマンド</dt><dd class="tm-mono">${esc(d.command_line)}</dd>` : ""}
    </dl>
    <label class="tm-prio">優先度${r.pids.length > 1 ? `（${r.pids.length} 個とも変える）` : ""}：
      <select data-tm-prio aria-label="優先度">
        ${prio ? "" : `<option value="" selected>${d ? "読めません" : "読んでいます…"}</option>`}
        ${PRIO.map(([v, w]) => `<option value="${v}" ${prio === v ? "selected" : ""}>${w}</option>`).join("")}
        ${prio === "realtime" ? `<option value="realtime" selected disabled>リアルタイム</option>` : ""}
      </select></label>
    <div class="row-btns">
      <button data-tm-open ${d?.path || r.path ? "" : "disabled"}>ファイルの場所を開く</button>
      <button data-tm-sig ${d?.path || r.path ? "" : "disabled"}>🔍 デジタル署名を確認</button>
      <button data-tm-web>🌐 Web で調べる</button>
      <button data-tm-suspend="${r.suspended ? "0" : "1"}">${r.suspended ? "再開する" : "一時停止する"}</button>
      <button class="danger" data-tm-kill>${r.pids.length > 1 ? `${r.pids.length} 個とも終了` : "タスクの終了"}</button>
    </div>
    ${tmState.sigInfo && tmState.sigInfo.key === r.key ? `<div class="diag-item info" style="margin-top:8px"><b>署名：${esc(tmState.sigInfo.status)}</b>${tmState.sigInfo.signer ? `<div class="sub">${esc(tmState.sigInfo.signer)}</div>` : ""}</div>` : ""}
    <div class="msgline" id="tmMsg"></div>`;
}

// ---------- 右クリックのメニュー ----------
function tmMenuHtml(r, prio) {
  const many = r.pids.length > 1;
  return `<div class="hd">${esc(r.description || r.name)}${many ? `（${r.pids.length} 個）` : ""}</div>
    <button role="menuitem" data-m="detail">くわしく見る</button>
    <button role="menuitem" data-m="open" ${r.path ? "" : "disabled"}>ファイルの場所を開く</button>
    <button role="menuitem" data-m="sig" ${r.path ? "" : "disabled"}>🔍 デジタル署名を確認</button>
    <button role="menuitem" data-m="web">🌐 このプロセスを Web で調べる</button>
    <div class="sep" role="separator"></div>
    <button role="menuitem" data-m="${r.suspended ? "resume" : "suspend"}">${r.suspended ? "再開する" : "一時停止する"}</button>
    <div class="hd">優先度${many ? "（全部）" : ""}${prio ? `：今は ${esc(PRIO_WORD[prio] || prio)}` : ""}</div>
    ${PRIO.map(([v, w]) => `<button role="menuitemradio" aria-checked="${prio === v}" data-m="prio" data-v="${v}">${w}</button>`).join("")}
    <div class="sep" role="separator"></div>
    <button role="menuitem" data-m="copy-name">名前をコピー</button>
    ${many ? "" : `<button role="menuitem" data-m="copy-pid">PID をコピー</button>`}
    <button role="menuitem" data-m="copy-path" ${r.path ? "" : "disabled"}>場所をコピー</button>
    <div class="sep" role="separator"></div>
    <button role="menuitem" class="danger" data-m="kill">${many ? `${r.pids.length} 個とも終了` : "タスクの終了"}</button>`;
}

async function tmOpenMenu(key, x, y) {
  const r = tmFind(key);
  const menu = document.getElementById("tmMenu");
  if (!r || !menu) return;
  tmState.menuKey = key;
  menu.innerHTML = tmMenuHtml(r, "");
  menu.hidden = false;
  const w = menu.offsetWidth,
    h = menu.offsetHeight;
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - h - 4))}px`;
  menu.querySelector("button:not([disabled])")?.focus();
  const d = await invoke("get_process_detail", { pid: r.pids[0] }).catch(
    () => null,
  );
  const latest = tmFind(key);
  if (!menu.hidden && tmState.menuKey === key && latest && d?.priority) {
    const focusM = document.activeElement?.dataset?.m;
    const focusV = document.activeElement?.dataset?.v;
    menu.innerHTML = tmMenuHtml(latest, d.priority);
    (
      menu.querySelector(
        `[data-m="${focusM}"]${focusV ? `[data-v="${focusV}"]` : ""}`,
      ) || menu.querySelector("button:not([disabled])")
    )?.focus();
  }
}
function tmCloseMenu(refocus = true) {
  const menu = document.getElementById("tmMenu");
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  if (refocus && tmState.menuKey)
    document
      .querySelector(`.tm-row[data-key="${CSS.escape(tmState.menuKey)}"]`)
      ?.focus();
  tmState.menuKey = null;
}

async function tmCopy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    tmToast(`${label}をコピーしました`, "good");
  } catch (e) {
    tmToast(`コピーできませんでした: ${e}`, "err");
  }
}
function tmToast(text, kind) {
  const m = document.getElementById("tmMsg");
  if (m) setMsg(m, text, kind);
  const t = document.getElementById("tmToast");
  if (t) {
    setMsg(t, text, kind);
    clearTimeout(tmToast.timer);
    tmToast.timer = setTimeout(() => setMsg(t, ""), 6000);
  }
}

// ---------- 操作 ----------
async function tmKill(r) {
  const label = r.description || r.name;
  if (
    !confirm(
      `${label}${r.pids.length > 1 ? `（${r.pids.length} 個）` : ""} を終了しますか？\n\n保存していない作業は消えます。`,
    )
  )
    return;
  const errs = [];
  for (const pid of r.pids) {
    try {
      await invoke("kill_process", { pid, name: r.name });
    } catch (err) {
      errs.push(String(err));
    }
  }
  tmToast(
    errs.length ? [...new Set(errs)].join(" / ") : `${label} を終了しました`,
    errs.length ? "err" : "good",
  );
  setTimeout(() => tmPoll(true), 500);
}

async function tmSuspend(r, suspend) {
  const label = r.description || r.name;
  if (
    suspend &&
    !confirm(
      `${label}${r.pids.length > 1 ? `（${r.pids.length} 個）` : ""} を一時停止しますか？\n\n再開するまで、このアプリは何もしなくなります（画面も固まったように見えます）。音や通信が途切れることがあります。\n元に戻すには、同じところで「再開」を押してください。`,
    )
  )
    return;
  const errs = [];
  for (const pid of r.pids) {
    try {
      await invoke("suspend_process", { pid, name: r.name, suspend });
    } catch (err) {
      errs.push(String(err));
    }
  }
  tmToast(
    errs.length
      ? [...new Set(errs)].join(" / ")
      : `${label} を${suspend ? "一時停止しました" : "再開しました"}`,
    errs.length ? "err" : "good",
  );
  setTimeout(() => tmPoll(true), 300);
}

async function tmSetPrio(r, level) {
  const label = r.description || r.name;
  const errs = [];
  for (const pid of r.pids) {
    try {
      await invoke("set_process_priority", { pid, name: r.name, level });
    } catch (err) {
      errs.push(String(err));
    }
  }
  if (tmState.detail && r.pids.includes(tmState.detail.pid) && !errs.length)
    tmState.detail.priority = level;
  const det = document.getElementById("tmDetail");
  if (det) det.innerHTML = tmDetailHtml();
  tmToast(
    errs.length
      ? [...new Set(errs)].join(" / ")
      : `${label} の優先度を「${PRIO_WORD[level]}」にしました（アプリを開き直すと元に戻ります）`,
    errs.length ? "err" : "good",
  );
}

async function tmSelect(key, openDetail = false) {
  const reqKey = key;
  tmState.selected = key;
  if (openDetail) tmState.detailOpen = true;
  tmState.detail = null;
  const r = tmFind(key);
  tmRender(openDetail);
  document
    .querySelector(`.tm-row[data-key="${CSS.escape(key)}"]`)
    ?.focus({ preventScroll: true });
  if (r) {
    const detData = await invoke("get_process_detail", {
      pid: r.pids[0],
    }).catch(() => null);
    // 非同期完了時にすでに別の行を選んでいたら破棄（レースコンディション防止）
    if (tmState.selected !== reqKey) return;
    tmState.detail = detData;
    const det = document.getElementById("tmDetail");
    if (det) det.innerHTML = tmDetailHtml();
  }
}

// ---------- パフォーマンス (Windows 10 風サイドバー＋大グラフ ＆ カード切替) ----------
function tmPerfItems(p) {
  const items = [];
  const c = p.cpu;
  const ghz = c.mhz > 0 ? `${(c.mhz / 1000).toFixed(2)} GHz` : c.base_mhz > 0 ? `${(c.base_mhz / 1000).toFixed(2)} GHz` : "";
  items.push({
    id: "cpu",
    title: "CPU",
    sub: `${c.total.toFixed(0)}%${ghz ? `  ${ghz}` : ""}`,
    cls: "cpu",
    color: "var(--tm-cpu)",
    hist: "cpu",
    max: 100,
  });
  const m = p.memory;
  const usedPct = m.total ? (m.used / m.total) * 100 : 0;
  items.push({
    id: "mem",
    title: "メモリ",
    sub: `${tmFmtBytes(m.used)} / ${tmFmtBytes(m.total)} (${usedPct.toFixed(0)}%)`,
    cls: "mem",
    color: "var(--tm-mem)",
    hist: "mem",
    max: 100,
  });
  for (const d of p.disks) {
    items.push({
      id: "disk:" + d.name,
      title: `ディスク ${d.name}`,
      sub: `${d.active.toFixed(0)}%`,
      cls: "disk",
      color: "var(--tm-disk)",
      hist: "disk:" + d.name,
      max: 100,
      data: d,
    });
  }
  for (const n of p.nets) {
    const key = "net:" + n.name;
    const max = Math.max(1000, ...tmWindow(key).a);
    items.push({
      id: key,
      title: n.name,
      sub: `受 ${tmFmtBits(n.recv_bps)} / 送 ${tmFmtBits(n.sent_bps)}`,
      cls: "net",
      color: "var(--tm-net)",
      hist: key,
      max,
      data: n,
    });
  }
  for (const [i, g] of p.gpus.entries()) {
    const t = g.sensors?.temperature != null ? ` (${g.sensors.temperature.toFixed(0)}℃)` : "";
    items.push({
      id: "gpu:" + i,
      title: `GPU ${i}`,
      sub: `${g.util.toFixed(0)}%${t}`,
      cls: "gpu",
      color: "var(--tm-gpu)",
      hist: "gpu:" + i,
      max: 100,
      data: g,
      gpuIndex: i,
    });
  }
  return items;
}

function tmPerfDetailHtml(p, item) {
  if (item.id === "cpu") {
    const c = p.cpu;
    const cpuName = (
      typeof mapState !== "undefined" && mapState?.ov?.pc?.cpu
        ? mapState.ov.pc.cpu
        : ""
    ).replace(/\s+/g, " ");
    const curGhz = c.mhz > 0 ? `${(c.mhz / 1000).toFixed(2)} GHz` : "計測中";
    const baseGhz = c.base_mhz > 0 ? `${(c.base_mhz / 1000).toFixed(2)} GHz` : "−";
    const graphHtml =
      tmState.cpuGraphMode === "cores" && c.cores.length
        ? `<div class="tm-core-graphs">${c.cores
            .map(
              (v, i) => `<div class="tm-core-tile">
                <div class="tm-core-tile-head"><span>CPU ${i}</span><b>${v.toFixed(0)}%</b></div>
                ${tmSpark("core:" + i, 100, "cpu", "pct", { bare: true, h: 72, w: 180, cols: 4, rows: 2 })}
              </div>`,
            )
            .join("")}</div>`
        : `<div class="tm-graph-box">
            <div class="tm-graph-top"><span>使用率 %</span><span>100%</span></div>
            ${tmSpark("cpu", 100, "cpu", "pct", { big: true })}
          </div>`;
    return `<div class="tm-perf-head">
        <h2><span class="mic-wrap big" style="color:var(--tm-cpu)">${iconSvg("cpu", 30)}</span>CPU</h2>
        <div class="row-btns">
          ${cpuName ? `<span class="tm-perf-subname">${esc(cpuName)}</span>` : ""}
          <div class="tm-seg" role="group" aria-label="CPU グラフの表示">
            <button data-tm-cpumode="overall" aria-pressed="${tmState.cpuGraphMode === "overall"}">全体使用率</button>
            <button data-tm-cpumode="cores" aria-pressed="${tmState.cpuGraphMode === "cores"}">論理プロセッサ (${c.cores.length})</button>
          </div>
        </div>
      </div>
      ${graphHtml}
      <div class="tm-stats-grid">
        <div class="tm-stat"><span class="tm-stat-label">使用率</span><span class="tm-stat-val" style="color:var(--tm-cpu)">${c.total.toFixed(0)}%</span></div>
        <div class="tm-stat"><span class="tm-stat-label">速度</span><span class="tm-stat-val">${curGhz}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">基本速度</span><span class="tm-stat-val sm">${baseGhz}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">プロセス</span><span class="tm-stat-val">${p.processes}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">スレッド</span><span class="tm-stat-val">${p.threads.toLocaleString("ja-JP")}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">ハンドル</span><span class="tm-stat-val">${p.handles.toLocaleString("ja-JP")}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">稼働時間</span><span class="tm-stat-val sm">${tmUptime(p.uptime_sec)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">論理プロセッサ</span><span class="tm-stat-val">${c.cores.length}</span></div>
      </div>`;
  }

  if (item.id === "mem") {
    const m = p.memory;
    const usedPct = m.total ? (m.used / m.total) * 100 : 0;
    const inUse = Math.max(0, m.used - m.modified);
    const seg = (v, cls, label) =>
      m.total
        ? `<span class="${cls}" style="width:${((v / m.total) * 100).toFixed(2)}%" title="${label} ${tmFmtBytes(v)}"></span>`
        : "";
    return `<div class="tm-perf-head">
        <h2><span class="mic-wrap big" style="color:var(--tm-mem)">${iconSvg("memory", 30)}</span>メモリ</h2>
        <span class="tm-perf-subname">${tmFmtBytes(m.total)}</span>
      </div>
      <div class="tm-graph-box">
        <div class="tm-graph-top"><span>メモリ使用量</span><span>${tmFmtBytes(m.total)}</span></div>
        ${tmSpark("mem", 100, "mem", "pct", { big: true })}
      </div>
      <div>
        <div class="sub" style="margin-bottom:4px"><b>メモリ構成</b></div>
        <div class="tm-membar">${seg(inUse, "use", "使用中")}${seg(m.modified, "mod", "変更済み")}${seg(m.standby, "stb", "スタンバイ")}${seg(m.free, "free", "空き")}</div>
        <div class="tm-legend"><span class="use">使用中 ${tmFmtBytes(inUse)}</span><span class="mod">変更済み ${tmFmtBytes(m.modified)}</span><span class="stb">スタンバイ ${tmFmtBytes(m.standby)}</span><span class="free">空き ${tmFmtBytes(m.free)}</span></div>
      </div>
      <div class="tm-stats-grid">
        <div class="tm-stat"><span class="tm-stat-label">使用中</span><span class="tm-stat-val" style="color:var(--tm-mem)">${tmFmtBytes(m.used)} (${usedPct.toFixed(0)}%)</span></div>
        <div class="tm-stat"><span class="tm-stat-label">利用可能</span><span class="tm-stat-val">${tmFmtBytes(m.available)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">コミット済み</span><span class="tm-stat-val sm">${tmFmtBytes(m.committed)} / ${tmFmtBytes(m.commit_limit)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">キャッシュ済み</span><span class="tm-stat-val sm">${tmFmtBytes(m.standby + m.modified)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">ページ プール</span><span class="tm-stat-val sm">${tmFmtBytes(m.paged_pool)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">非ページ プール</span><span class="tm-stat-val sm">${tmFmtBytes(m.nonpaged_pool)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">ページの出し入れ</span><span class="tm-stat-val sm">${m.pages_per_sec.toFixed(0)} 回/秒</span></div>
      </div>`;
  }

  if (item.id.startsWith("disk:")) {
    const d = item.data;
    return `<div class="tm-perf-head">
        <h2><span class="mic-wrap big" style="color:var(--tm-disk)">${iconSvg("ssd", 30)}</span>ディスク ${esc(d.name)}</h2>
        <span class="tm-perf-subname">アクティブ時間 ${d.active.toFixed(0)}%</span>
      </div>
      <div class="tm-graph-box">
        <div class="tm-graph-top"><span>アクティブな時間</span><span>100%</span></div>
        ${tmSpark("disk:" + d.name, 100, "disk", "pct", { big: true })}
      </div>
      <div class="tm-stats-grid">
        <div class="tm-stat"><span class="tm-stat-label">アクティブ時間</span><span class="tm-stat-val" style="color:var(--tm-disk)">${d.active.toFixed(0)}%</span></div>
        <div class="tm-stat"><span class="tm-stat-label">平均応答時間</span><span class="tm-stat-val">${d.response_ms.toFixed(1)} ms</span></div>
        <div class="tm-stat"><span class="tm-stat-label">読み取り速度</span><span class="tm-stat-val sm">${tmFmtRate(d.read_bps)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">書き込み速度</span><span class="tm-stat-val sm">${tmFmtRate(d.write_bps)}</span></div>
      </div>`;
  }

  if (item.id.startsWith("net:")) {
    const n = item.data;
    const key = item.id;
    const max = item.max;
    const ic = /wi-?fi|wireless/i.test(n.name) ? "wifi" : "ethernet";
    return `<div class="tm-perf-head">
        <h2><span class="mic-wrap big" style="color:var(--tm-net)">${iconSvg(ic, 30)}</span>${ic === "wifi" ? "Wi-Fi" : "イーサネット"}</h2>
        <span class="tm-perf-subname">${esc(n.name)}</span>
      </div>
      <div class="tm-graph-box">
        <div class="tm-graph-top"><span>スループット（送受信合計）</span><span>${tmFmtBits(max / 8)}</span></div>
        ${tmSpark(key, max, "net", "bits", { big: true })}
      </div>
      <div class="tm-stats-grid">
        <div class="tm-stat"><span class="tm-stat-label">受信</span><span class="tm-stat-val" style="color:var(--tm-net)">${tmFmtBits(n.recv_bps)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">送信</span><span class="tm-stat-val">${tmFmtBits(n.sent_bps)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">リンク速度</span><span class="tm-stat-val sm">${tmFmtBits(n.bandwidth_bps / 8)}</span></div>
      </div>`;
  }

  if (item.id.startsWith("gpu:")) {
    const g = item.data;
    const s = g.sensors || {};
    const vramPct = g.dedicated_total ? (g.dedicated_used / g.dedicated_total) * 100 : 0;
    return `<div class="tm-perf-head">
        <h2><span class="mic-wrap big" style="color:var(--tm-gpu)">${iconSvg("gpu", 30)}</span>GPU ${item.gpuIndex}</h2>
        <span class="tm-perf-subname">${esc(g.name)}</span>
      </div>
      <div class="tm-graph-box">
        <div class="tm-graph-top"><span>GPU 使用率</span><span>100%</span></div>
        ${tmSpark("gpu:" + item.gpuIndex, 100, "gpu", "pct", { big: true })}
      </div>
      ${
        g.engines.length
          ? `<div class="tm-engines">${g.engines
              .slice(0, 6)
              .map(
                (e) =>
                  `<div><span class="sub">${esc(e.name)}</span><span class="sbar"><span style="width:${Math.min(100, e.util)}%;background:var(--tm-gpu)"></span></span><b>${e.util.toFixed(0)}%</b></div>`,
              )
              .join("")}</div>`
          : ""
      }
      <div>
        <div class="sub" style="margin-bottom:4px">専用 GPU メモリ（VRAM）: <b>${tmFmtBytes(g.dedicated_used)} / ${tmFmtBytes(g.dedicated_total)}</b> (${vramPct.toFixed(0)}%)</div>
        <span class="sbar" style="height:10px" role="meter" aria-label="VRAM の使用" aria-valuenow="${Math.round(vramPct)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${vramPct.toFixed(1)}%;background:var(--tm-gpu)"></span></span>
      </div>
      <div class="tm-stats-grid">
        <div class="tm-stat"><span class="tm-stat-label">使用率</span><span class="tm-stat-val" style="color:var(--tm-gpu)">${g.util.toFixed(0)}%</span></div>
        <div class="tm-stat"><span class="tm-stat-label">専用 GPU メモリ</span><span class="tm-stat-val sm">${tmFmtBytes(g.dedicated_used)} / ${tmFmtBytes(g.dedicated_total)}</span></div>
        <div class="tm-stat"><span class="tm-stat-label">共有 GPU メモリ</span><span class="tm-stat-val sm">${tmFmtBytes(g.shared_used)} / ${tmFmtBytes(g.shared_total)}</span></div>
        ${s.temperature != null ? `<div class="tm-stat"><span class="tm-stat-label">GPU 温度</span><span class="tm-stat-val" style="color:${s.temperature >= 85 ? "var(--bad)" : s.temperature >= 70 ? "var(--off)" : "var(--ok)"}">${s.temperature.toFixed(0)}℃</span></div>` : ""}
        ${s.fan_rpm ? `<div class="tm-stat"><span class="tm-stat-label">ファン速度</span><span class="tm-stat-val sm">${s.fan_rpm} rpm</span></div>` : ""}
        ${s.power_pct != null ? `<div class="tm-stat"><span class="tm-stat-label">電力</span><span class="tm-stat-val sm">${s.power_pct.toFixed(0)}%</span></div>` : ""}
      </div>`;
  }
  return "";
}

function tmPerfHtml() {
  const p = tmState.perf;
  if (!p) return `<div class="empty">読んでいます…</div>`;

  if (tmState.perfLayout === "win10") {
    const items = tmPerfItems(p);
    let cur = items.find((x) => x.id === tmState.perfSel);
    if (!cur) {
      cur = items[0];
      tmState.perfSel = cur.id;
    }
    const nav = items
      .map(
        (it) => `<button type="button" class="tm-nav-item" style="--item-c:${it.color}" data-tm-psel="${esc(it.id)}" aria-selected="${it.id === cur.id}">
          <span class="tm-nav-top">
            <span class="tm-nav-title">${esc(it.title)}</span>
            <span class="tm-nav-val">${esc(it.sub)}</span>
          </span>
          ${tmMiniSpark(it.hist, it.max, it.cls)}
        </button>`,
      )
      .join("");
    return `<div class="tm-perf-split">
      <nav class="tm-perf-nav" aria-label="パフォーマンス項目">${nav}</nav>
      <section class="tm-perf-main">${tmPerfDetailHtml(p, cur)}</section>
    </div>`;
  }

  // カード一覧（グリッド）モード
  const cards = [];
  const c = p.cpu;
  const ghz = c.mhz > 0 ? `${(c.mhz / 1000).toFixed(2)} GHz` : "計測中";
  cards.push(`<section class="scard tm-card">
    <h3><span class="mic-wrap big" style="color:var(--tm-cpu)">${iconSvg("cpu", 28)}</span>CPU<span class="tm-big ${tmLevel(c.total, 60, 90)}" style="color:var(--tm-cpu)">${c.total.toFixed(0)}%</span></h3>
    ${tmSpark("cpu", 100, "cpu", "pct")}
    <div class="sub">速度 ${ghz}・プロセス ${p.processes}・スレッド ${p.threads.toLocaleString("ja-JP")}・稼働 ${tmUptime(p.uptime_sec)}</div>
    <div class="tm-cores">${c.cores.map((v, i) => `<div class="tm-core" title="コア ${i}：${v.toFixed(0)}%"><span style="height:${Math.min(100, v)}%;background:var(--tm-cpu)"></span><em>${i}</em></div>`).join("")}</div>
  </section>`);

  const m = p.memory;
  const usedPct = m.total ? (m.used / m.total) * 100 : 0;
  const seg = (v, cls, label) =>
    m.total
      ? `<span class="${cls}" style="width:${(v / m.total) * 100}%" title="${label} ${tmFmtBytes(v)}"></span>`
      : "";
  const inUse = Math.max(0, m.used - m.modified);
  cards.push(`<section class="scard tm-card">
    <h3><span class="mic-wrap big" style="color:var(--tm-mem)">${iconSvg("memory", 28)}</span>メモリ<span class="tm-big ${tmLevel(usedPct, 75, 90)}" style="color:var(--tm-mem)">${usedPct.toFixed(0)}%</span></h3>
    ${tmSpark("mem", 100, "mem", "pct")}
    <div class="tm-membar">${seg(inUse, "use", "使用中")}${seg(m.modified, "mod", "変更済み")}${seg(m.standby, "stb", "スタンバイ")}${seg(m.free, "free", "空き")}</div>
    <div class="tm-legend"><span class="use">使用中 ${tmFmtBytes(inUse)}</span><span class="mod">変更済み ${tmFmtBytes(m.modified)}</span><span class="stb">スタンバイ ${tmFmtBytes(m.standby)}</span><span class="free">空き ${tmFmtBytes(m.free)}</span></div>
    <div class="sub">合計 ${tmFmtBytes(m.total)}・利用可能 ${tmFmtBytes(m.available)}・コミット ${tmFmtBytes(m.committed)} / ${tmFmtBytes(m.commit_limit)}</div>
  </section>`);

  for (const d of p.disks) {
    cards.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big" style="color:var(--tm-disk)">${iconSvg("ssd", 28)}</span>ディスク ${esc(d.name)}<span class="tm-big ${tmLevel(d.active, 50, 90)}" style="color:var(--tm-disk)">${d.active.toFixed(0)}%</span></h3>
      ${tmSpark("disk:" + d.name, 100, "disk", "pct")}
      <div class="sub">読み込み ${tmFmtRate(d.read_bps)}・書き込み ${tmFmtRate(d.write_bps)}・応答 ${d.response_ms.toFixed(1)} ms</div>
    </section>`);
  }
  for (const n of p.nets) {
    const key = "net:" + n.name;
    const max = Math.max(1000, ...tmWindow(key).a);
    cards.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big" style="color:var(--tm-net)">${iconSvg(/wi-?fi|wireless/i.test(n.name) ? "wifi" : "ethernet", 28)}</span>${esc(n.name)}</h3>
      ${tmSpark(key, max, "net", "bits")}
      <div class="sub">受信 ${tmFmtBits(n.recv_bps)}・送信 ${tmFmtBits(n.sent_bps)}・リンク ${tmFmtBits(n.bandwidth_bps / 8)}</div>
    </section>`);
  }
  for (const [i, g] of p.gpus.entries()) {
    const s = g.sensors || {};
    cards.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big" style="color:var(--tm-gpu)">${iconSvg("gpu", 28)}</span>${esc(g.name)}<span class="tm-big ${tmLevel(g.util, 60, 90)}" style="color:var(--tm-gpu)">${g.util.toFixed(0)}%</span></h3>
      ${tmSpark("gpu:" + i, 100, "gpu", "pct")}
      <div class="tm-engines">${g.engines
        .slice(0, 6)
        .map(
          (e) =>
            `<div><span class="sub">${esc(e.name)}</span><span class="sbar"><span style="width:${Math.min(100, e.util)}%;background:var(--tm-gpu)"></span></span><b>${e.util.toFixed(0)}%</b></div>`,
        )
        .join("")}</div>
      <div class="sub">VRAM ${tmFmtBytes(g.dedicated_used)} / ${tmFmtBytes(g.dedicated_total)}${s.temperature != null ? `・温度 ${s.temperature.toFixed(0)}℃` : ""}${s.fan_rpm ? `・ファン ${s.fan_rpm} rpm` : ""}</div>
    </section>`);
  }
  return `<div class="tm-grid">${cards.join("")}</div>`;
}

// ---------- 温度・センサー ----------
function tmGauge(label, v, unit, warn, hot, sub = "", maxVal = 100) {
  const pct = Math.max(0, Math.min(100, (v / (maxVal || 100)) * 100));
  return `<div class="tm-gauge ${tmLevel(v, warn, hot)}">
    <div class="sub">${esc(label)}</div>
    <div class="tm-gv">${v.toFixed(0)}<small>${unit}</small></div>
    <span class="tm-gauge-bar"><span style="width:${pct.toFixed(0)}%"></span></span>
    ${sub ? `<div class="sub" style="margin-top:4px">${esc(sub)}</div>` : ""}
  </div>`;
}

function tmSensorsHtml() {
  const p = tmState.perf;
  const parts = [];
  for (const [i, g] of (p?.gpus || []).entries()) {
    const s = g.sensors || {};
    const gauges = [];
    if (s.temperature != null)
      gauges.push(
        tmGauge(
          "温度",
          s.temperature,
          "℃",
          75,
          88,
          s.temperature_max ? `最高 ${s.temperature_max.toFixed(0)}℃` : "",
          s.temperature_max || 100,
        ),
      );
    if (s.fan_rpm)
      gauges.push(
        tmGauge(
          "ファン",
          s.fan_rpm,
          " rpm",
          (s.fan_rpm_max || 4000) * 0.7,
          (s.fan_rpm_max || 4000) * 0.9,
          s.fan_rpm_max ? `最大 ${s.fan_rpm_max} rpm` : "",
          s.fan_rpm_max || 4000,
        ),
      );
    if (s.power_pct != null)
      gauges.push(tmGauge("電力（最大比）", s.power_pct, "%", 80, 95, "", 100));
    if (s.memory_mhz)
      gauges.push(tmGauge("メモリ速度", s.memory_mhz, " MHz", 1e9, 1e9, "", s.memory_mhz * 1.2));
    parts.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big" style="color:var(--tm-temp)">${iconSvg("gpu", 28)}</span>${esc(g.name)}</h3>
      ${s.temperature != null ? tmSpark("gputemp:" + i, 100, "temp", "temp") : ""}
      <div class="tm-gauges">${gauges.join("") || `<div class="sub">この GPU は温度などを Windows に教えていません。</div>`}</div>
      <p class="sub">Windows のタスク マネージャーと同じ元（D3DKMT）から読んでいます。</p>
    </section>`);
  }
  const disks = tmState.nvme;
  parts.push(`<section class="scard tm-card">
    <h3><span class="mic-wrap big" style="color:var(--tm-disk)">${iconSvg("ssd", 28)}</span>SSD の温度</h3>
    ${
      disks && disks.length
        ? `<div class="tm-gauges">${disks.map((d) => tmGauge(`ディスク ${d.number}`, d.temp_c, "℃", 60, 70, `消耗 ${d.percent_used}%`, 85)).join("")}</div>`
        : `<p class="sub">${state.admin ? "NVMe SSD が見つからないか、温度を教えていません。" : "SSD の温度は、管理者で開くと見られます（SSD 自身の健康記録を読むため）。"}</p>`
    }
  </section>`);
  if (p?.thermal?.length) {
    parts.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big">${iconSvg("chip", 28)}</span>マザーボードの温度センサー（ACPI）</h3>
      <div class="tm-gauges">${p.thermal.map((t) => tmGauge(t.name, t.celsius, "℃", 70, 85, "", 100)).join("")}</div>
      <p class="sub">PC によっては、CPU の温度とは違う場所の温度です。</p>
    </section>`);
  }
  const hw = tmState.sensors;
  if (hw && hw.length) {
    const byHw = new Map();
    for (const s of hw) {
      const k = `${s.hardware}`;
      if (!byHw.has(k)) byHw.set(k, []);
      byHw.get(k).push(s);
    }
    const unit = {
      Temperature: "℃",
      Fan: " rpm",
      Voltage: " V",
      Clock: " MHz",
      Load: "%",
      Power: " W",
      Control: "%",
      Data: " GB",
      SmallData: " MB",
      Throughput: " B/s",
      Frequency: " Hz",
      Level: "%",
      Flow: " L/h",
      Current: " A",
      Energy: " mWh",
      Factor: "",
    };
    const kindJa = {
      Temperature: "温度",
      Fan: "ファン",
      Voltage: "電圧",
      Clock: "クロック",
      Load: "使用率",
      Power: "電力",
      Control: "制御",
      Data: "データ",
      SmallData: "データ",
      Throughput: "転送量",
      Level: "残量",
      Frequency: "周波数",
      Current: "電流",
      Energy: "エネルギー",
      Factor: "係数",
      Flow: "流量",
    };
    parts.push(`<section class="scard ssd-wide">
      <h3><span class="mic-wrap big">${iconSvg("cpu", 28)}</span>CPU・マザーボードなどのセンサー（${esc(hw[0].source)} から）</h3>
      ${[...byHw.entries()]
        .map(([name, list]) => {
          const isOpen = !tmState.sensorClosed.has(name);
          return `<details data-tm-hw="${esc(name)}" ${isOpen ? "open" : ""}><summary><b>${esc(name || "（名前なし）")}</b>（${list.length}）</summary>
        <dl class="skv tm-sensors">${list
          .sort((a, b) => a.kind.localeCompare(b.kind))
          .map(
            (s) =>
              `<dt>${esc(kindJa[s.kind] || s.kind)}：${esc(s.name)}</dt><dd><b class="${s.kind === "Temperature" ? "tm-t " + tmLevel(s.value, 75, 90) : ""}">${s.value.toFixed(s.kind === "Voltage" ? 3 : s.kind === "Temperature" || s.kind === "Load" ? 1 : 0)}${unit[s.kind] ?? ""}</b></dd>`,
          )
          .join("")}</dl>
      </details>`;
        })
        .join("")}
    </section>`);
  } else {
    parts.push(`<section class="scard ssd-wide">
      <h3><span class="mic-wrap big">${iconSvg("cpu", 28)}</span>CPU の温度・電圧・ファン</h3>
      <p>${hw == null ? "調べています…" : "<b>Windows だけでは、CPU の温度は取れません。</b>"}</p>
      <p class="sub">無料のオープンソース <b>LibreHardwareMonitor</b>（または OpenHardwareMonitor）を管理者で起動して WMI 公開していると、CPU・マザーボード・ファン・電圧のセンサーをここに表示できます。</p>
    </section>`);
  }
  return `<div class="tm-grid">${parts.join("")}</div>`;
}

function tmStartupHtml() {
  const list = tmState.startups;
  const scopeLabel = { hkcu: "自分のみ", hklm: "PC 全体", folder: "フォルダー" };
  if (!list) return `<div class="empty">自動起動アプリを読んでいます…</div>`;
  if (!list.length) return `<div class="empty">自動起動の項目は見つかりませんでした。</div>`;
  return `<section class="scard">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
      <h3 style="margin:0"><span class="mic-wrap big">${iconSvg("pc", 26)}</span>スタートアップ アプリ（${list.length} 件）</h3>
      <button class="small-btn" data-tm-st-reload>読み直す</button>
    </div>
    <p class="sub">Windows 起動時に自動で立ち上がるアプリです。ここでオン／オフを切り替えられます。</p>
    <div class="diag-list">${list
      .map(
        (s) => `<div class="startup-row">
          <div class="startup-main">
            <b>${esc(s.name)}</b>
            <span class="badge ${s.enabled ? "ok" : "absent"}">${s.enabled ? "有効" : "無効"}</span>
            <span class="sub">${esc(scopeLabel[s.scope] || s.scope)}</span>
            <div class="sub" style="word-break:break-all">${esc(s.command)}</div>
          </div>
          <div>${
            s.can_toggle
              ? `<button class="small-btn ${s.enabled ? "" : "primary"}" data-tm-st-scope="${esc(s.scope)}" data-tm-st-name="${esc(s.name)}" data-tm-st-en="${s.enabled ? "0" : "1"}">${s.enabled ? "無効にする" : "有効にする"}</button>`
              : `<span class="sub">${s.scope === "hklm" ? "管理者が必要" : "フォルダー管理"}</span>`
          }</div>
        </div>`,
      )
      .join("")}</div>
  </section>`;
}

async function tmLoadStartups() {
  tmState.startups = await invoke("get_startup_apps").catch(() => []);
  if (tmVisible() && tmState.view === "startup") tmRender();
}

// ---------- 上部ライブステータスチップ ----------
function tmUpdateChips() {
  const host = document.getElementById("tmSummary");
  if (!host) return;
  const p = tmState.perf;
  if (!p) {
    host.innerHTML = `<span class="sub">計測しています…</span>`;
    return;
  }
  const memPct = p.memory.total ? (p.memory.used / p.memory.total) * 100 : 0;
  const diskMax = Math.max(0, ...p.disks.map((d) => d.active));
  const net = p.nets.reduce((s, n) => s + n.recv_bps + n.sent_bps, 0);
  const g0 = p.gpus[0];
  const procCount = p.processes || tmState.procs.filter((x) => x.pid !== 0).length;
  const chip = (label, val, color, cls = "") =>
    `<span class="tm-chip ${cls}" style="--chip-c:${color}"><span>${label}</span><b>${val}</b></span>`;
  host.innerHTML = [
    chip("CPU", `${p.cpu.total.toFixed(0)}%`, "var(--tm-cpu)", p.cpu.total >= 90 ? "hot" : p.cpu.total >= 70 ? "warn" : ""),
    chip("メモリ", `${memPct.toFixed(0)}%`, "var(--tm-mem)", memPct >= 90 ? "hot" : memPct >= 78 ? "warn" : ""),
    chip("ディスク", `${diskMax.toFixed(0)}%`, "var(--tm-disk)", diskMax >= 90 ? "hot" : ""),
    chip("通信", tmFmtBits(net), "var(--tm-net)"),
    g0
      ? chip(
          "GPU",
          `${g0.util.toFixed(0)}%${g0.sensors?.temperature != null ? ` ${g0.sensors.temperature.toFixed(0)}℃` : ""}`,
          "var(--tm-gpu)",
          g0.sensors?.temperature >= 88 ? "hot" : "",
        )
      : "",
    chip("プロセス", String(procCount), "var(--accent)"),
  ].join("");
}

// ---------- 描く・読む ----------
function tmRender(full = true) {
  const box = document.getElementById("tmBody");
  if (!box) return;
  document
    .querySelectorAll("[data-tm-view]")
    .forEach((b) =>
      b.setAttribute(
        "aria-selected",
        String(b.dataset.tmView === tmState.view),
      ),
    );
  document
    .querySelectorAll("[data-tm-pv]")
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.tmPv === tmState.procView),
      ),
    );
  document
    .querySelectorAll("[data-tm-range]")
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(Number(b.dataset.tmRange) === tmState.range),
      ),
    );
  document
    .querySelectorAll("[data-tm-playout]")
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.tmPlayout === tmState.perfLayout),
      ),
    );
  const pauseBtn = document.getElementById("tmPause");
  if (pauseBtn) {
    pauseBtn.setAttribute("aria-pressed", String(tmState.paused));
    pauseBtn.textContent = tmState.paused ? "▶ 更新を再開" : "⏸ 更新を一時停止";
  }
  document.getElementById("tmProcTools").hidden = tmState.view !== "procs";
  document.getElementById("tmPerfTools").hidden =
    tmState.view !== "perf" && tmState.view !== "temps";
  const plWrap = document.getElementById("tmPerfLayoutWrap");
  if (plWrap) plWrap.hidden = tmState.view !== "perf";

  if (tmState.view === "procs") {
    const focusKey = document.activeElement?.closest?.(".tm-row")?.dataset.key;
    const showDet = Boolean(tmState.selected && tmState.detailOpen);
    const hasDetNow = Boolean(document.getElementById("tmDetail"));
    if (full || !document.getElementById("tmProcs") || showDet !== hasDetNow) {
      const oldWrap = document.querySelector("#tmProcs .tablewrap");
      const st = oldWrap ? oldWrap.scrollTop : 0;
      const sl = oldWrap ? oldWrap.scrollLeft : 0;
      box.innerHTML = showDet
        ? `<div class="tm-procs-wrap has-detail"><div id="tmProcs">${tmProcTable()}</div><aside class="scard tm-detail" id="tmDetail" aria-label="選んだプロセスのくわしい情報">${tmDetailHtml()}</aside></div>`
        : `<div class="tm-procs-wrap"><div id="tmProcs">${tmProcTable()}</div></div>`;
      const nw = document.querySelector("#tmProcs .tablewrap");
      if (nw) {
        nw.scrollTop = st;
        nw.scrollLeft = sl;
      }
    } else {
      const wrap = document.querySelector("#tmProcs .tablewrap");
      const st = wrap ? wrap.scrollTop : 0;
      const sl = wrap ? wrap.scrollLeft : 0;
      document.getElementById("tmProcs").innerHTML = tmProcTable();
      const w2 = document.querySelector("#tmProcs .tablewrap");
      if (w2) {
        w2.scrollTop = st;
        w2.scrollLeft = sl;
      }
      const det = document.getElementById("tmDetail");
      if (
        det &&
        !det.contains(document.activeElement) &&
        !document.getElementById("tmMsg")?.textContent
      )
        det.innerHTML = tmDetailHtml();
    }
    if (focusKey)
      document
        .querySelector(`.tm-row[data-key="${CSS.escape(focusKey)}"]`)
        ?.focus({ preventScroll: true });
  } else if (tmState.view === "perf") {
    box.innerHTML = tmPerfHtml();
  } else if (tmState.view === "startup") {
    box.innerHTML = tmStartupHtml();
  } else {
    box.innerHTML = tmSensorsHtml();
  }
  tmUpdateChips();
}

async function tmPoll(force = false) {
  if (tmState.busy || (tmState.paused && !force)) return;
  if (tmState.view === "startup" && !force) return;
  tmState.busy = true;
  try {
    let p;
    if (tmState.view === "procs") {
      const r = await invoke("get_taskmgr");
      tmState.procs = r.procs;
      p = r.perf;
    } else {
      // パフォーマンス・温度タブ時はプロセス列挙をスキップして CPU/RAM を大幅節約
      p = await invoke("get_perf_only");
    }
    tmState.perf = p;
    const activeKeys = new Set(["cpu", "mem"]);
    tmPush("cpu", p.cpu.total);
    tmPush("mem", p.memory.total ? (p.memory.used / p.memory.total) * 100 : 0);
    p.cpu.cores.forEach((v, i) => {
      const k = "core:" + i;
      activeKeys.add(k);
      tmPush(k, v);
    });
    for (const d of p.disks) {
      const k = "disk:" + d.name;
      activeKeys.add(k);
      tmPush(k, d.active);
    }
    for (const n of p.nets) {
      const k = "net:" + n.name;
      activeKeys.add(k);
      tmPush(k, (n.recv_bps + n.sent_bps) * 8);
    }
    p.gpus.forEach((g, i) => {
      const k = "gpu:" + i;
      activeKeys.add(k);
      tmPush(k, g.util);
      if (g.sensors?.temperature != null) {
        const tk = "gputemp:" + i;
        activeKeys.add(tk);
        tmPush(tk, g.sensors.temperature);
      }
    });
    // 抜けたディスク等の古い履歴キーを掃除（メモリリーク防止）
    for (const k of [...tmState.hist.keys()]) {
      if (!activeKeys.has(k)) tmState.hist.delete(k);
    }
    if (document.getElementById("tmMenu")?.hidden !== false) tmRender(false);
    tmTipRefresh();
  } catch (e) {
    const sum = document.getElementById("tmSummary");
    if (sum) sum.textContent = "読めませんでした: " + e;
  } finally {
    tmState.busy = false;
  }
}

async function tmPollSensors() {
  tmState.sensors = await invoke("get_hw_sensors").catch(() => []);
  if (state.admin)
    tmState.nvme = await invoke("get_nvme_health").catch(() => []);
  if (tmVisible() && tmState.view === "temps") tmRender();
}

const tmVisible = () => !document.getElementById("tab-tm").hidden;
function loadTaskMgr() {
  tmRender();
  tmPoll(true);
  tmPollSensors();
}
let tmTickCount = 0;
setInterval(() => {
  if (tmVisible() && !document.hidden && !tmState.paused) {
    tmTickCount++;
    if (window.isEcoMode?.() && tmTickCount % 2 !== 0) return;
    tmPoll();
  }
}, TM_STEP * 1000);
setInterval(() => {
  if (tmVisible() && !document.hidden && !tmState.paused && tmState.view === "temps")
    tmPollSensors();
}, 6000);

// ---------- グラフにマウスを置いたときの値 ----------
let tmTipAt = null;
function tmTipShow(svg, clientX, clientY) {
  const tip = document.getElementById("tmTip");
  if (!tip || !svg.dataset.hist) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;
  const { n, a } = tmWindow(svg.dataset.hist);
  const i = Math.round(
    Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * (n - 1),
  );
  const j = i - (n - a.length);
  tmTipAt = { key: svg.dataset.hist, x: clientX, y: clientY };
  if (j < 0 || j >= a.length) {
    tip.textContent = "この時間はまだ記録がありません";
  } else {
    const ago = (n - 1 - i) * TM_STEP;
    tip.textContent = `${tmFmtValue(svg.dataset.fmt, a[j])}（${ago ? `${ago} 秒前` : "今"}）`;
  }
  tip.hidden = false;
  tip.style.left = `${Math.min(clientX + 12, innerWidth - tip.offsetWidth - 4)}px`;
  tip.style.top = `${Math.max(4, clientY - 30)}px`;
}
function tmTipRefresh() {
  if (!tmTipAt) return;
  const svg = document.querySelector(
    `.tm-spark[data-hist="${CSS.escape(tmTipAt.key)}"]`,
  );
  if (svg) tmTipShow(svg, tmTipAt.x, tmTipAt.y);
}
document.getElementById("tab-tm").addEventListener("mousemove", (e) => {
  const svg = e.target.closest(".tm-spark[data-hist]");
  if (svg) tmTipShow(svg, e.clientX, e.clientY);
  else if (tmTipAt) {
    tmTipAt = null;
    document.getElementById("tmTip").hidden = true;
  }
});
document.getElementById("tab-tm").addEventListener("mouseleave", () => {
  tmTipAt = null;
  document.getElementById("tmTip").hidden = true;
});

// 温度・センサーの <details> 開閉を記憶（2 秒更新で勝手に開かないようにする）
document.getElementById("tab-tm").addEventListener(
  "toggle",
  (e) => {
    const det = e.target;
    if (det?.matches?.("details[data-tm-hw]")) {
      const name = det.dataset.tmHw;
      if (det.open) tmState.sensorClosed.delete(name);
      else tmState.sensorClosed.add(name);
    }
  },
  true,
);

// ---------- 押したとき ----------
document.getElementById("tab-tm").addEventListener("click", async (e) => {
  const mi = e.target.closest("#tmMenu [data-m]");
  if (mi) {
    const r = tmFind(tmState.menuKey);
    const key = tmState.menuKey;
    tmCloseMenu();
    if (!r) return;
    const m = mi.dataset.m;
    if (m === "detail") return tmSelect(key, true);
    if (m === "open")
      return invoke("open_process_location", { path: r.path }).catch((err) =>
        tmToast(String(err), "err"),
      );
    if (m === "sig") {
      tmToast("デジタル署名を調べています…");
      return invoke("get_file_signature", { path: r.path })
        .then((sig) => {
          tmState.sigInfo = { key: r.key, ...sig };
          tmSelect(key, true);
          tmToast(`署名：${sig.status}${sig.signer ? `（${sig.signer}）` : ""}`, "good");
        })
        .catch((err) => tmToast(String(err), "err"));
    }
    if (m === "web")
      return invoke("open_web_search", { query: r.name }).catch((err) =>
        tmToast(String(err), "err"),
      );
    if (m === "suspend" || m === "resume") return tmSuspend(r, m === "suspend");
    if (m === "prio") return tmSetPrio(r, mi.dataset.v);
    if (m === "copy-name") return tmCopy(r.description || r.name, "名前");
    if (m === "copy-pid") return tmCopy(String(r.pid), "PID ");
    if (m === "copy-path") return tmCopy(r.path, "場所");
    if (m === "kill") return tmKill(r);
    return;
  }
  if (!e.target.closest("#tmMenu")) tmCloseMenu(false);

  if (e.target.closest("#tmPause")) {
    tmState.paused = !tmState.paused;
    tmRender(false);
    if (!tmState.paused) tmPoll(true);
    return;
  }
  const v = e.target.closest("[data-tm-view]");
  if (v) {
    tmState.view = v.dataset.tmView;
    if (tmState.view !== "procs") {
      // 非表示タブでプロセス配列を持ち続けない
      tmState.procs = [];
    } else if (!tmState.procs.length) {
      tmPoll(true);
    }
    tmRender();
    if (tmState.view === "temps") tmPollSensors();
    if (tmState.view === "startup") tmLoadStartups();
    return;
  }
  if (e.target.closest("[data-tm-st-reload]")) {
    tmLoadStartups();
    return;
  }
  const stBtn = e.target.closest("[data-tm-st-name]");
  if (stBtn) {
    const scope = stBtn.dataset.tmStScope;
    const name = stBtn.dataset.tmStName;
    const enabled = stBtn.dataset.tmStEn === "1";
    await invoke("set_startup_enabled", { scope, name, enabled })
      .then(() => {
        tmToast(`「${name}」を${enabled ? "有効" : "無効"}にしました`, "good");
        tmLoadStartups();
      })
      .catch((err) => tmToast(String(err), "err"));
    return;
  }
  if (e.target.closest("#tmHud")) {
    await invoke("open_mini_hud_window").catch((err) =>
      tmToast(String(err), "err"),
    );
    return;
  }
  const pv = e.target.closest("[data-tm-pv]");
  if (pv) {
    tmState.procView = pv.dataset.tmPv;
    tmState.selected = null;
    tmState.detailOpen = false;
    tmSavePrefs();
    tmRender();
    return;
  }
  const pl = e.target.closest("[data-tm-playout]");
  if (pl) {
    tmState.perfLayout = pl.dataset.tmPlayout;
    tmSavePrefs();
    tmRender();
    return;
  }
  const psel = e.target.closest("[data-tm-psel]");
  if (psel) {
    tmState.perfSel = psel.dataset.tmPsel;
    tmRender();
    return;
  }
  const cm = e.target.closest("[data-tm-cpumode]");
  if (cm) {
    tmState.cpuGraphMode = cm.dataset.tmCpumode;
    tmSavePrefs();
    tmRender();
    return;
  }
  const rg = e.target.closest("[data-tm-range]");
  if (rg) {
    tmState.range = Number(rg.dataset.tmRange);
    tmSavePrefs();
    tmRender();
    return;
  }
  const tw = e.target.closest("[data-twisty]");
  if (tw) {
    const pid = Number(tw.dataset.twisty);
    if (tmState.closed.has(pid)) tmState.closed.delete(pid);
    else tmState.closed.add(pid);
    tmRender(false);
    return;
  }
  const s = e.target.closest("[data-sort]");
  if (s) {
    const k = s.dataset.sort;
    tmState.sort = {
      key: k,
      dir:
        tmState.sort.key === k
          ? -tmState.sort.dir
          : k === "name" || k === "pid"
            ? 1
            : -1,
    };
    tmRender(false);
    return;
  }
  if (e.target.closest("#tmPopout")) {
    await invoke("open_taskmgr_window").catch((err) =>
      tmToast(String(err), "err"),
    );
    return;
  }
  if (e.target.closest("[data-tm-toggle-detail]")) {
    if (!tmState.selected) return;
    tmState.detailOpen = !tmState.detailOpen;
    tmRender(true);
    if (tmState.detailOpen && !tmState.detail) {
      tmSelect(tmState.selected, true);
    }
    return;
  }
  if (e.target.closest("[data-tm-close]")) {
    const key = tmState.selected;
    tmState.detailOpen = false;
    tmRender(true);
    if (key)
      document.querySelector(`.tm-row[data-key="${CSS.escape(key)}"]`)?.focus();
    return;
  }
  const row = e.target.closest(".tm-row");
  if (row) return tmSelect(row.dataset.key, tmState.detailOpen);

  const sel = tmState.selected && tmFind(tmState.selected);
  if (!sel) return;
  if (e.target.closest("[data-tm-open]")) {
    const path = tmState.detail?.path || sel.path;
    await invoke("open_process_location", { path }).catch((err) =>
      tmToast(String(err), "err"),
    );
    return;
  }
  if (e.target.closest("[data-tm-sig]")) {
    const path = tmState.detail?.path || sel.path;
    tmToast("デジタル署名を調べています…");
    try {
      const sig = await invoke("get_file_signature", { path });
      tmState.sigInfo = { key: sel.key, ...sig };
      const det = document.getElementById("tmDetail");
      if (det) det.innerHTML = tmDetailHtml();
      tmToast(`署名：${sig.status}`, "good");
    } catch (err) {
      tmToast(String(err), "err");
    }
    return;
  }
  if (e.target.closest("[data-tm-web]")) {
    await invoke("open_web_search", { query: sel.name }).catch((err) =>
      tmToast(String(err), "err"),
    );
    return;
  }
  const sp = e.target.closest("[data-tm-suspend]");
  if (sp) return tmSuspend(sel, sp.dataset.tmSuspend === "1");
  if (e.target.closest("[data-tm-kill]")) return tmKill(sel);
});

// ダブルクリックで詳細パネルをすぐ開く
document.getElementById("tab-tm").addEventListener("dblclick", (e) => {
  const row = e.target.closest(".tm-row");
  if (row) tmSelect(row.dataset.key, true);
});

document.getElementById("tab-tm").addEventListener("change", (e) => {
  if (e.target.matches("[data-tm-prio]") && e.target.value) {
    const sel = tmState.selected && tmFind(tmState.selected);
    if (sel) tmSetPrio(sel, e.target.value);
  }
});

document.getElementById("tab-tm").addEventListener("contextmenu", (e) => {
  const row = e.target.closest(".tm-row");
  if (!row) return;
  e.preventDefault();
  tmOpenMenu(row.dataset.key, e.clientX, e.clientY);
});

document.getElementById("tab-tm").addEventListener("keydown", (e) => {
  const menu = document.getElementById("tmMenu");
  if (!menu.hidden && menu.contains(document.activeElement)) {
    const items = [...menu.querySelectorAll("button:not([disabled])")];
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") {
      e.preventDefault();
      tmCloseMenu();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      items[(i + d + items.length) % items.length]?.focus();
    } else if (e.key === "Tab") tmCloseMenu();
    return;
  }
  const row = e.target.closest?.(".tm-row");
  if (!row) return;
  if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
    e.preventDefault();
    const rc = row.getBoundingClientRect();
    tmOpenMenu(row.dataset.key, rc.left + 40, rc.bottom);
  } else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    tmSelect(row.dataset.key, true);
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next =
      e.key === "ArrowDown"
        ? row.nextElementSibling
        : row.previousElementSibling;
    next?.focus();
  } else if (e.key === "Delete") {
    e.preventDefault();
    const r = tmFind(row.dataset.key);
    if (r) tmKill(r);
  }
});
document.addEventListener("mousedown", (e) => {
  if (!e.target.closest("#tmMenu")) tmCloseMenu(false);
});
window.addEventListener("blur", () => tmCloseMenu(false));

document
  .getElementById("tmSearch")
  .addEventListener("input", () => tmRender(false));

// ---------- タスク マネージャーだけの窓 ----------
async function tmSetOnTop(on) {
  try {
    await window.__TAURI__.window.getCurrentWindow().setAlwaysOnTop(on);
    tmSavePrefs({ onTop: on });
  } catch (e) {
    tmToast(`いつも手前に表示できませんでした: ${e}`, "err");
  }
}
document
  .getElementById("tmOnTop")
  .addEventListener("change", (e) => tmSetOnTop(e.target.checked));

if (TM_ONLY) {
  document.body.classList.add("tm-only");
  document.querySelector('[data-tab="tm"]').click();
  try {
    if (JSON.parse(localStorage.getItem("tm-prefs") || "{}").onTop) {
      document.getElementById("tmOnTop").checked = true;
      tmSetOnTop(true);
    }
  } catch {}
}
