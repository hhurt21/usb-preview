// タスク マネージャー タブ (プロセス / パフォーマンス / 温度・センサー)。
// index.html の state・invoke・esc・setMsg・fmtTime と、icons.js の iconSvg を使う。
// window.__USBWATCH_MODE === "taskmgr" のときは、タスク マネージャーだけの画面になる。

const TM_ONLY = window.__USBWATCH_MODE === "taskmgr";
const TM_STEP = 2; // 何秒ごとに読むか
const TM_MAX = 150; // グラフの記録 (5 分ぶん)

const tmState = {
  view: "procs",
  procView: "apps", // apps: アプリごと / list: 1つずつ / tree: 親子
  procs: [],
  perf: null,
  sort: { key: "cpu", dir: -1 },
  selected: null, // 選んだ行の key
  detail: null,
  hist: new Map(), // グラフの記録: 名前 → 値の配列
  range: 60, // グラフの長さ (秒)
  closed: new Set(), // ツリーで閉じた PID
  menuKey: null,
  sensors: null,
  nvme: null,
  busy: false,
};
try {
  const saved = JSON.parse(localStorage.getItem("tm-prefs") || "{}");
  if (["apps", "list", "tree"].includes(saved.procView))
    tmState.procView = saved.procView;
  if ([60, 120, 300].includes(saved.range)) tmState.range = saved.range;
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
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${Math.round(n)} B`;
};
const tmFmtRate = (bps) =>
  bps < 0.05 * 1024 * 1024
    ? bps > 0
      ? "0.1 MB/秒 未満"
      : "0"
    : `${(bps / 1024 / 1024).toFixed(1)} MB/秒`;
/** 表の中の短い書き方 */
const tmFmtRateShort = (bps) =>
  bps <= 0 ? "0" : bps < 0.05 * 1024 * 1024 ? "わずか" : tmFmtRate(bps);
const tmFmtBits = (bps) => {
  const b = bps * 8;
  if (b >= 1e9) return `${(b / 1e9).toFixed(2)} Gbps`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} Mbps`;
  return `${(b / 1e3).toFixed(0)} Kbps`;
};
const tmUptime = (s) => {
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60);
  return d ? `${d} 日 ${h} 時間 ${m} 分` : `${h} 時間 ${m} 分`;
};

function tmPush(key, v) {
  const a = tmState.hist.get(key) || [];
  a.push(v);
  while (a.length > TM_MAX) a.shift();
  tmState.hist.set(key, a);
}

/** グラフに今出している点 */
function tmWindow(key) {
  const n = Math.round(tmState.range / TM_STEP);
  return { n, a: (tmState.hist.get(key) || []).slice(-n) };
}

/** 0〜max の値のグラフ (SVG)。fmt はマウスを置いたときの値の書き方 (pct / temp / bits) */
function tmSpark(key, max = 100, cls = "", fmt = "pct") {
  const { n, a } = tmWindow(key);
  const w = 300,
    h = 60;
  const x = (i) => ((i + n - a.length) / (n - 1)) * w;
  const pts = a
    .map((v, i) => `${x(i)},${h - Math.min(1, v / (max || 1)) * h}`)
    .join(" ");
  const label = tmState.range >= 120 ? `${tmState.range / 60} 分前` : "1 分前";
  return `<div class="tm-spark-wrap"><svg class="tm-spark ${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" data-hist="${esc(key)}" data-fmt="${fmt}" role="img" aria-label="${esc(label)}から今までのグラフ">
    <polyline points="${a.length ? `${x(0)},${h} ${pts} ${w},${h}` : ""}" class="fill"/><polyline points="${pts}" class="line"/></svg>
    <div class="tm-axis"><span>${label}</span><span>今</span></div></div>`;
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
  const val = (r) =>
    key === "io"
      ? r.io_read_bps + r.io_write_bps
      : key === "name"
        ? (r.description || r.name).toLowerCase()
        : r[key];
  return (a, b) => {
    const x = val(a),
      y = val(b);
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  };
}

/** 表に出す行 (ツリーのときは depth と kids もつく) */
function tmRows() {
  const q = tmQuery();
  const all = tmState.procs.filter((p) => p.pid !== 0);
  if (tmState.procView === "apps") {
    const m = new Map();
    for (const p of q ? all.filter((p) => tmMatch(p, q)) : all) {
      // 名前が同じでも場所が違う物 (Chrome と Iron はどちらも chrome.exe) は分ける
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

  // 親子: 親が先に起動しているときだけ親子とみなす (PID は使い回されるため)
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
  // 探しているときは、当たった物とその親たちだけ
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

/** 値の大きさで濃くなる色 (0〜1) */
function tmHeat(v, full) {
  return Math.max(0, Math.min(1, v / full));
}
function tmCell(v, full, text) {
  const h = tmHeat(v, full);
  return `<td class="num tm-heat${h >= 0.8 ? " high" : ""}" style="--h:${h.toFixed(2)}">${text}</td>`;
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
    ["name", "名前", ""],
    ["pid", "PID", ""],
    ["cpu", "CPU", "全部のコアを 100% として"],
    ["memory", "メモリ", "全体はメモリの使用率"],
    [
      "io",
      "ディスク等",
      "読み書きの速さ（通信も入る）。全体はいちばん忙しいディスクのアクティブな時間",
    ],
    ["gpu", "GPU", ""],
    ["gpu_memory", "GPU メモリ", "全体は専用メモリ（VRAM）の使用率"],
    ["threads", "スレッド", ""],
    ["handles", "ハンドル", ""],
  ];
  const th = head
    .map(([k, label, tip]) => {
      const on = tmState.sort.key === k;
      const num = k !== "name";
      return `<th class="${num ? "num" : ""}"><button class="tm-sort ${on ? "on" : ""}" data-sort="${k}" aria-sort="${on ? (tmState.sort.dir < 0 ? "descending" : "ascending") : "none"}" ${tip ? `title="${esc(tip)}"` : ""}>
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
      return `<tr class="tm-row${sel}${r.suspended ? " susp" : ""}" data-key="${esc(r.key)}" tabindex="0" aria-selected="${!!sel}">
      <td class="tm-name" title="${esc(r.path || r.name)}">${tree}<b>${esc(title || r.name)}</b>${title ? ` <span class="sub">${esc(r.name)}</span>` : ""}${r.count > 1 ? ` <span class="sub">（${r.count} 個）</span>` : ""}${r.suspended ? ` <span class="tm-tag">一時停止中</span>` : r.susp ? ` <span class="tm-tag">${r.susp} 個 一時停止中</span>` : ""}</td>
      <td class="num">${r.count > 1 ? "−" : r.pid}</td>
      ${tmCell(r.cpu, 50, `${r.cpu.toFixed(1)}%`)}
      ${tmCell(r.memory / 1024 ** 2, 2000, tmFmtBytes(r.memory))}
      ${tmCell((r.io_read_bps + r.io_write_bps) / 1024 ** 2, 10, tmFmtRateShort(r.io_read_bps + r.io_write_bps))}
      ${tmCell(r.gpu, 60, r.gpu > 0 ? `${r.gpu.toFixed(0)}%${r.gpu_engine && r.gpu >= 5 ? ` <span class="sub">${esc(r.gpu_engine)}</span>` : ""}` : "0%")}
      ${tmCell(r.gpu_memory / 1024 ** 2, 2000, r.gpu_memory ? tmFmtBytes(r.gpu_memory) : "0")}
      <td class="num">${r.threads}</td><td class="num">${r.handles.toLocaleString("ja-JP")}</td>
    </tr>`;
    })
    .join("");
  return `<div class="tablewrap tm-table"><table><thead><tr>${th}</tr></thead><tbody>${body || `<tr><td colspan="9" class="empty">ありません</td></tr>`}</tbody></table></div>
    ${rows.length > limit ? `<p class="sub">多いので上から ${limit} 件だけ出しています（検索で絞り込めます）。</p>` : ""}`;
}

function tmFind(key) {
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
    return `<p class="sub">一覧の行を押すと、くわしい情報と操作がここに出ます。行の上で右クリック（またはメニュー キー）でも操作できます。</p>`;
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
      <dt>状態</dt><dd>${r.suspended ? "<b>一時停止中</b>" : r.susp ? `${r.susp} 個が一時停止中` : "動いている"}</dd>
      <dt>PID</dt><dd>${r.pids.length > 1 ? `${r.pids.length} 個：${r.pids.slice(0, 20).join(", ")}${r.pids.length > 20 ? " …" : ""}` : r.pid}</dd>
      ${r.pids.length === 1 && parent ? `<dt>親のプロセス</dt><dd>${esc(parent.name)}（${parent.pid}）</dd>` : ""}
      ${r.start_ms ? `<dt>起動した時刻</dt><dd>${esc(new Date(r.start_ms).toLocaleString("ja-JP"))}</dd>` : ""}
      <dt>メモリ</dt><dd>${tmFmtBytes(r.memory)}（ワーキング セット ${tmFmtBytes(r.working_set || 0)}・コミット ${tmFmtBytes(r.commit || 0)}）</dd>
      ${d?.company ? `<dt>会社</dt><dd>${esc(d.company)}</dd>` : ""}
      ${d?.version ? `<dt>版</dt><dd>${esc(d.version)}</dd>` : ""}
      <dt>場所</dt><dd class="tm-mono">${esc(d?.path || r.path || "（権限が足りず読めません。管理者で開くと読めることがあります）")}</dd>
      ${d?.command_line ? `<dt>コマンドライン</dt><dd class="tm-mono">${esc(d.command_line)}</dd>` : ""}
    </dl>
    <label class="tm-prio">優先度${r.pids.length > 1 ? `（${r.pids.length} 個とも変える）` : ""}：
      <select data-tm-prio aria-label="優先度">
        ${prio ? "" : `<option value="" selected>${d ? "読めません" : "読んでいます…"}</option>`}
        ${PRIO.map(([v, w]) => `<option value="${v}" ${prio === v ? "selected" : ""}>${w}</option>`).join("")}
        ${prio === "realtime" ? `<option value="realtime" selected disabled>リアルタイム</option>` : ""}
      </select></label>
    <div class="row-btns">
      <button data-tm-open ${d?.path || r.path ? "" : "disabled"}>ファイルの場所を開く</button>
      <button data-tm-suspend="${r.suspended ? "0" : "1"}">${r.suspended ? "再開する" : "一時停止する"}</button>
      <button class="danger" data-tm-kill>${r.pids.length > 1 ? `${r.pids.length} 個とも終わらせる` : "終わらせる"}</button>
    </div>
    <div class="msgline" id="tmMsg"></div>`;
}

// ---------- 右クリックのメニュー ----------
function tmMenuHtml(r, prio) {
  const many = r.pids.length > 1;
  return `<div class="hd">${esc(r.description || r.name)}${many ? `（${r.pids.length} 個）` : ""}</div>
    <button role="menuitem" data-m="detail">くわしく見る</button>
    <button role="menuitem" data-m="open" ${r.path ? "" : "disabled"}>ファイルの場所を開く</button>
    <div class="sep" role="separator"></div>
    <button role="menuitem" data-m="${r.suspended ? "resume" : "suspend"}">${r.suspended ? "再開する" : "一時停止する"}</button>
    <div class="hd">優先度${many ? "（全部）" : ""}${prio ? `：今は ${esc(PRIO_WORD[prio] || prio)}` : ""}</div>
    ${PRIO.map(([v, w]) => `<button role="menuitemradio" aria-checked="${prio === v}" data-m="prio" data-v="${v}">${w}</button>`).join("")}
    <div class="sep" role="separator"></div>
    <button role="menuitem" data-m="copy-name">名前をコピー</button>
    ${many ? "" : `<button role="menuitem" data-m="copy-pid">PID をコピー</button>`}
    <button role="menuitem" data-m="copy-path" ${r.path ? "" : "disabled"}>場所をコピー</button>
    <div class="sep" role="separator"></div>
    <button role="menuitem" class="danger" data-m="kill">${many ? `${r.pids.length} 個とも終わらせる` : "終わらせる"}</button>`;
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
  // 今の優先度を読んで、印をつける
  const d = await invoke("get_process_detail", { pid: r.pids[0] }).catch(
    () => null,
  );
  if (!menu.hidden && tmState.menuKey === key && d?.priority) {
    const focusM = document.activeElement?.dataset?.m;
    const focusV = document.activeElement?.dataset?.v;
    menu.innerHTML = tmMenuHtml(r, d.priority);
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
/** 結果の文字 (詳しい欄が無くても見えるように、上の要約の横にも出す) */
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
      `${label}${r.pids.length > 1 ? `（${r.pids.length} 個）` : ""} を終わらせますか？\n\n保存していない作業は消えます。`,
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
    errs.length ? [...new Set(errs)].join(" / ") : `${label} を終わらせました`,
    errs.length ? "err" : "good",
  );
  setTimeout(tmPoll, 500);
}

async function tmSuspend(r, suspend) {
  const label = r.description || r.name;
  if (
    suspend &&
    !confirm(
      `${label}${r.pids.length > 1 ? `（${r.pids.length} 個）` : ""} を一時停止しますか？\n\n再開するまで、このアプリは何もしなくなります（画面も固まったように見えます）。音や通信が途切れることがあります。\n元に戻すには、同じところで「再開する」を押してください。`,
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
  setTimeout(tmPoll, 300);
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

async function tmSelect(key) {
  tmState.selected = key;
  tmState.detail = null;
  const r = tmFind(key);
  tmRender();
  document.querySelector(`.tm-row[data-key="${CSS.escape(key)}"]`)?.focus();
  if (r) {
    tmState.detail = await invoke("get_process_detail", {
      pid: r.pids[0],
    }).catch(() => null);
    const det = document.getElementById("tmDetail");
    if (det) det.innerHTML = tmDetailHtml();
  }
}

// ---------- パフォーマンス ----------
function tmPerfHtml() {
  const p = tmState.perf;
  if (!p) return `<div class="empty">読んでいます…</div>`;
  const cards = [];
  const c = p.cpu;
  cards.push(`<section class="scard tm-card">
    <h3><span class="mic-wrap big">${iconSvg("cpu", 30)}</span>CPU<span class="tm-big ${tmLevel(c.total, 60, 90)}">${c.total.toFixed(0)}%</span></h3>
    ${tmSpark("cpu")}
    <div class="sub">今の速さ ${(c.mhz / 1000).toFixed(2)} GHz（基本 ${(c.base_mhz / 1000).toFixed(2)} GHz）・プロセス ${p.processes}・スレッド ${p.threads.toLocaleString("ja-JP")}・ハンドル ${p.handles.toLocaleString("ja-JP")}・起動してから ${tmUptime(p.uptime_sec)}</div>
    <div class="tm-cores">${c.cores.map((v, i) => `<div class="tm-core" title="コア ${i}：${v.toFixed(0)}%"><span style="height:${Math.min(100, v)}%"></span><em>${i}</em></div>`).join("")}</div>
  </section>`);
  const m = p.memory;
  const usedPct = m.total ? (m.used / m.total) * 100 : 0;
  const seg = (v, cls, label) =>
    m.total
      ? `<span class="${cls}" style="width:${(v / m.total) * 100}%" title="${label} ${tmFmtBytes(v)}"></span>`
      : "";
  const inUse = Math.max(0, m.used - m.modified);
  cards.push(`<section class="scard tm-card">
    <h3><span class="mic-wrap big">${iconSvg("memory", 30)}</span>メモリ<span class="tm-big ${tmLevel(usedPct, 75, 90)}">${usedPct.toFixed(0)}%</span></h3>
    ${tmSpark("mem")}
    <div class="tm-membar">${seg(inUse, "use", "使用中")}${seg(m.modified, "mod", "変更済み")}${seg(m.standby, "stb", "スタンバイ")}${seg(m.free, "free", "空き")}</div>
    <div class="tm-legend"><span class="use">使用中 ${tmFmtBytes(inUse)}</span><span class="mod">変更済み ${tmFmtBytes(m.modified)}</span><span class="stb">スタンバイ（キャッシュ） ${tmFmtBytes(m.standby)}</span><span class="free">空き ${tmFmtBytes(m.free)}</span></div>
    <div class="sub">合計 ${tmFmtBytes(m.total)}・使える ${tmFmtBytes(m.available)}・コミット ${tmFmtBytes(m.committed)} / ${tmFmtBytes(m.commit_limit)}・ページ プール ${tmFmtBytes(m.paged_pool)}・非ページ プール ${tmFmtBytes(m.nonpaged_pool)}・ページの出し入れ ${m.pages_per_sec.toFixed(0)} 回/秒</div>
  </section>`);
  for (const d of p.disks) {
    cards.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big">${iconSvg("ssd", 30)}</span>ディスク ${esc(d.name)}<span class="tm-big ${tmLevel(d.active, 50, 90)}">${d.active.toFixed(0)}%</span></h3>
      ${tmSpark("disk:" + d.name)}
      <div class="sub">アクティブな時間 ${d.active.toFixed(0)}%・読み込み ${tmFmtRate(d.read_bps)}・書き込み ${tmFmtRate(d.write_bps)}・平均の応答時間 ${d.response_ms.toFixed(1)} ミリ秒</div>
    </section>`);
  }
  for (const n of p.nets) {
    const key = "net:" + n.name;
    const max = Math.max(1, ...tmWindow(key).a);
    cards.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big">${iconSvg(/wi-?fi|wireless/i.test(n.name) ? "wifi" : "ethernet", 30)}</span>${esc(n.name)}</h3>
      ${tmSpark(key, max, "net", "bits")}
      <div class="sub">受信 ${tmFmtBits(n.recv_bps)}・送信 ${tmFmtBits(n.sent_bps)}・つながりの速さ ${tmFmtBits(n.bandwidth_bps / 8)}（グラフの上は ${tmFmtBits(max / 8)}）</div>
    </section>`);
  }
  for (const [i, g] of p.gpus.entries()) {
    const s = g.sensors || {};
    cards.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big">${iconSvg("gpu", 30)}</span>${esc(g.name)}<span class="tm-big ${tmLevel(g.util, 60, 90)}">${g.util.toFixed(0)}%</span></h3>
      ${tmSpark("gpu:" + i)}
      <div class="tm-engines">${g.engines
        .slice(0, 6)
        .map(
          (e) =>
            `<div><span class="sub">${esc(e.name)}</span><span class="sbar"><span style="width:${Math.min(100, e.util)}%"></span></span><b>${e.util.toFixed(0)}%</b></div>`,
        )
        .join("")}</div>
      <div class="sub">専用メモリ（VRAM） ${tmFmtBytes(g.dedicated_used)} / ${tmFmtBytes(g.dedicated_total)}・共有メモリ ${tmFmtBytes(g.shared_used)} / ${tmFmtBytes(g.shared_total)}${s.temperature != null ? `・温度 ${s.temperature.toFixed(0)}℃` : ""}${s.fan_rpm ? `・ファン ${s.fan_rpm} rpm` : ""}</div>
      <span class="sbar" role="meter" aria-label="VRAM の使用" aria-valuenow="${g.dedicated_total ? Math.round((g.dedicated_used / g.dedicated_total) * 100) : 0}" aria-valuemin="0" aria-valuemax="100"><span style="width:${g.dedicated_total ? (g.dedicated_used / g.dedicated_total) * 100 : 0}%"></span></span>
    </section>`);
  }
  return `<div class="tm-grid">${cards.join("")}</div>`;
}

// ---------- 温度・センサー ----------
function tmGauge(label, v, unit, warn, hot, sub = "") {
  return `<div class="tm-gauge ${tmLevel(v, warn, hot)}"><div class="sub">${esc(label)}</div><div class="tm-gv">${v.toFixed(0)}<small>${unit}</small></div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div>`;
}

function tmSensorsHtml() {
  const p = tmState.perf;
  const parts = [];
  // GPU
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
        ),
      );
    if (s.power_pct != null)
      gauges.push(tmGauge("電力（最大に対して）", s.power_pct, "%", 80, 95));
    if (s.memory_mhz)
      gauges.push(tmGauge("メモリの速さ", s.memory_mhz, " MHz", 1e9, 1e9));
    parts.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big">${iconSvg("gpu", 30)}</span>${esc(g.name)}</h3>
      ${s.temperature != null ? tmSpark("gputemp:" + i, 100, "temp", "temp") : ""}
      <div class="tm-gauges">${gauges.join("") || `<div class="sub">この GPU は温度などを Windows に教えていません。</div>`}</div>
      <p class="sub">Windows のタスク マネージャーの「GPU 温度」と同じ元（D3DKMT）から読んでいます。</p>
    </section>`);
  }
  // ディスク
  const disks = tmState.nvme;
  parts.push(`<section class="scard tm-card">
    <h3><span class="mic-wrap big">${iconSvg("ssd", 30)}</span>SSD の温度</h3>
    ${
      disks && disks.length
        ? `<div class="tm-gauges">${disks.map((d) => tmGauge(`ディスク ${d.number}`, d.temp_c, "℃", 60, 70, `消耗 ${d.percent_used}%`)).join("")}</div>`
        : `<p class="sub">${state.admin ? "NVMe SSD が見つからないか、温度を教えていません。" : "SSD の温度は、管理者で開くと見られます（SSD 自身の健康記録を読むため）。"}</p>`
    }
  </section>`);
  // ACPI
  if (p?.thermal?.length) {
    parts.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big">${iconSvg("chip", 30)}</span>マザーボードの温度センサー（ACPI）</h3>
      <div class="tm-gauges">${p.thermal.map((t) => tmGauge(t.name, t.celsius, "℃", 70, 85)).join("")}</div>
      <p class="sub">PC によっては、CPU の温度とは違う場所の温度です。</p>
    </section>`);
  }
  // LibreHardwareMonitor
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
      <h3><span class="mic-wrap big">${iconSvg("cpu", 30)}</span>CPU・マザーボードなどのセンサー（${esc(hw[0].source)} から）</h3>
      ${[...byHw.entries()]
        .map(
          ([
            name,
            list,
          ]) => `<details open><summary><b>${esc(name || "（名前なし）")}</b>（${list.length}）</summary>
        <dl class="skv tm-sensors">${list
          .sort((a, b) => a.kind.localeCompare(b.kind))
          .map(
            (s) =>
              `<dt>${esc(kindJa[s.kind] || s.kind)}：${esc(s.name)}</dt><dd><b class="${s.kind === "Temperature" ? "tm-t " + tmLevel(s.value, 75, 90) : ""}">${s.value.toFixed(s.kind === "Voltage" ? 3 : s.kind === "Temperature" || s.kind === "Load" ? 1 : 0)}${unit[s.kind] ?? ""}</b></dd>`,
          )
          .join("")}</dl>
      </details>`,
        )
        .join("")}
    </section>`);
  } else {
    parts.push(`<section class="scard ssd-wide">
      <h3><span class="mic-wrap big">${iconSvg("cpu", 30)}</span>CPU の温度・電圧・ファン</h3>
      <p>${hw == null ? "調べています…" : "<b>Windows だけでは、CPU の温度は取れません。</b>"}</p>
      <p class="sub">CPU の温度を読むには、特別なドライバーが要ります。USB 見張りの中にそのドライバーを入れるのは安全ではないので入れていません。代わりに、無料でオープンソースの <b>LibreHardwareMonitor</b> を使うと、CPU・マザーボード・ファン・電圧などのセンサーをここに出せます。LibreHardwareMonitor（または OpenHardwareMonitor）を管理者で起動していて、センサーを Windows（WMI）に公開している場合に読みます。版や設定によっては公開しないことがあり、この PC ではまだ試していません。</p>
    </section>`);
  }
  return `<div class="tm-grid">${parts.join("")}</div>`;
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
  document.getElementById("tmProcTools").hidden = tmState.view !== "procs";
  document.getElementById("tmPerfTools").hidden = tmState.view === "procs";
  if (tmState.view === "procs") {
    // 描き直しても、キーボードで選んでいた行から外れないようにする
    const focusKey = document.activeElement?.closest?.(".tm-row")?.dataset.key;
    if (full || !document.getElementById("tmProcs")) {
      // くわしい欄は、行を選んだときだけ出す (選んでいないときは表を広く使う)
      box.innerHTML = tmState.selected
        ? `<div class="tm-procs-wrap has-detail"><div id="tmProcs">${tmProcTable()}</div><aside class="scard tm-detail" id="tmDetail" aria-label="選んだプロセスのくわしい情報">${tmDetailHtml()}</aside></div>`
        : `<div class="tm-procs-wrap"><div id="tmProcs">${tmProcTable()}</div></div>`;
    } else {
      const wrap = document.querySelector("#tmProcs .tablewrap");
      const st = wrap ? wrap.scrollTop : 0;
      document.getElementById("tmProcs").innerHTML = tmProcTable();
      const w2 = document.querySelector("#tmProcs .tablewrap");
      if (w2) w2.scrollTop = st;
      // 操作の途中 (結果の文字や優先度の選択) を消さないように、詳しい欄は触っていないときだけ描き直す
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
  } else if (tmState.view === "perf") box.innerHTML = tmPerfHtml();
  else box.innerHTML = tmSensorsHtml();
  const p = tmState.perf;
  const net = p ? p.nets.reduce((s, n) => s + n.recv_bps + n.sent_bps, 0) : 0;
  document.getElementById("tmSummary").textContent = p
    ? `CPU ${p.cpu.total.toFixed(0)}%・メモリ ${((p.memory.used / p.memory.total) * 100).toFixed(0)}%・通信 ${tmFmtBits(net)}・プロセス ${tmState.procs.length - 1}${p.gpus[0] ? `・GPU ${p.gpus[0].util.toFixed(0)}%` : ""}${p.gpus[0]?.sensors?.temperature != null ? `（${p.gpus[0].sensors.temperature.toFixed(0)}℃）` : ""}`
    : "";
}

async function tmPoll() {
  if (tmState.busy) return;
  tmState.busy = true;
  try {
    const r = await invoke("get_taskmgr");
    tmState.procs = r.procs;
    tmState.perf = r.perf;
    const p = r.perf;
    tmPush("cpu", p.cpu.total);
    tmPush("mem", p.memory.total ? (p.memory.used / p.memory.total) * 100 : 0);
    for (const d of p.disks) tmPush("disk:" + d.name, d.active);
    for (const n of p.nets)
      tmPush("net:" + n.name, (n.recv_bps + n.sent_bps) * 8);
    p.gpus.forEach((g, i) => {
      tmPush("gpu:" + i, g.util);
      if (g.sensors?.temperature != null)
        tmPush("gputemp:" + i, g.sensors.temperature);
    });
    // メニューを開いている間は、表がずれないように描き直さない
    if (document.getElementById("tmMenu")?.hidden !== false) tmRender(false);
    tmTipRefresh();
  } catch (e) {
    document.getElementById("tmSummary").textContent = "読めませんでした: " + e;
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
  tmPoll();
  tmPollSensors();
}
setInterval(() => {
  if (tmVisible() && !document.hidden) tmPoll();
}, TM_STEP * 1000);
setInterval(() => {
  if (tmVisible() && !document.hidden && tmState.view === "temps")
    tmPollSensors();
}, 6000);

// ---------- グラフにマウスを置いたときの値 ----------
let tmTipAt = null; // { svg のキー, x, y }
function tmTipShow(svg, clientX, clientY) {
  const tip = document.getElementById("tmTip");
  if (!tip) return;
  const rect = svg.getBoundingClientRect();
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
  const svg = e.target.closest(".tm-spark");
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

// ---------- 押したとき ----------
document.getElementById("tab-tm").addEventListener("click", async (e) => {
  const mi = e.target.closest("#tmMenu [data-m]");
  if (mi) {
    const r = tmFind(tmState.menuKey);
    const key = tmState.menuKey;
    tmCloseMenu();
    if (!r) return;
    const m = mi.dataset.m;
    if (m === "detail") return tmSelect(key);
    if (m === "open")
      return invoke("open_process_location", { path: r.path }).catch((err) =>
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
  const v = e.target.closest("[data-tm-view]");
  if (v) {
    tmState.view = v.dataset.tmView;
    tmRender();
    if (tmState.view === "temps") tmPollSensors();
    return;
  }
  const pv = e.target.closest("[data-tm-pv]");
  if (pv) {
    tmState.procView = pv.dataset.tmPv;
    tmState.selected = null;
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
  if (e.target.closest("[data-tm-close]")) {
    const key = tmState.selected;
    tmState.selected = null;
    tmState.detail = null;
    tmRender();
    if (key)
      document.querySelector(`.tm-row[data-key="${CSS.escape(key)}"]`)?.focus();
    return;
  }
  const row = e.target.closest(".tm-row");
  if (row) return tmSelect(row.dataset.key);
  const sel = tmState.selected && tmFind(tmState.selected);
  if (!sel) return;
  if (e.target.closest("[data-tm-open]")) {
    const path = tmState.detail?.path || sel.path;
    await invoke("open_process_location", { path }).catch((err) =>
      tmToast(String(err), "err"),
    );
    return;
  }
  const sp = e.target.closest("[data-tm-suspend]");
  if (sp) return tmSuspend(sel, sp.dataset.tmSuspend === "1");
  if (e.target.closest("[data-tm-kill]")) return tmKill(sel);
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
    tmSelect(row.dataset.key);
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
