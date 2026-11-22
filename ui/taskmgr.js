// タスク マネージャー タブ (プロセス / パフォーマンス / 温度・センサー)。
// index.html の state・invoke・esc・setMsg・fmtTime と、icons.js の iconSvg を使う。

const tmState = {
  view: "procs",
  procs: [],
  perf: null,
  sort: { key: "cpu", dir: -1 },
  group: true,
  selected: null, // 選んだ PID (まとめているときは名前)
  detail: null,
  hist: new Map(), // グラフの記録: 名前 → 値の配列
  sensors: null,
  nvme: null,
  busy: false,
};
const TM_POINTS = 60;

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
  while (a.length > TM_POINTS) a.shift();
  tmState.hist.set(key, a);
}

/** 0〜max の値のグラフ (SVG)。色は CSS の変数 */
function tmSpark(key, max = 100, cls = "") {
  const a = tmState.hist.get(key) || [];
  const w = 300,
    h = 60;
  const pts = a
    .map(
      (v, i) =>
        `${((i + TM_POINTS - a.length) / (TM_POINTS - 1)) * w},${h - Math.min(1, v / (max || 1)) * h}`,
    )
    .join(" ");
  return `<svg class="tm-spark ${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${a.length ? `${((TM_POINTS - a.length) / (TM_POINTS - 1)) * w},${h} ${pts} ${w},${h}` : ""}" class="fill"/><polyline points="${pts}" class="line"/></svg>`;
}

function tmLevel(v, warn, hot) {
  return v >= hot ? "high" : v >= warn ? "mid" : "low";
}

// ---------- プロセス ----------
function tmRows() {
  const q = (document.getElementById("tmSearch")?.value || "")
    .trim()
    .toLowerCase();
  let rows = tmState.procs.filter((p) => p.pid !== 0);
  if (q)
    rows = rows.filter((p) =>
      [p.name, p.description, String(p.pid), p.path].some((s) =>
        String(s || "")
          .toLowerCase()
          .includes(q),
      ),
    );
  if (tmState.group) {
    const m = new Map();
    for (const p of rows) {
      // 名前が同じでも場所が違う物 (Chrome と Iron はどちらも chrome.exe) は分ける
      const k = (p.path || p.name).toLowerCase();
      if (!m.has(k))
        m.set(k, {
          ...p,
          key: k,
          count: 0,
          cpu: 0,
          memory: 0,
          io_read_bps: 0,
          io_write_bps: 0,
          gpu: 0,
          gpu_memory: 0,
          threads: 0,
          handles: 0,
          pids: [],
        });
      const g = m.get(k);
      g.count++;
      g.pids.push(p.pid);
      g.cpu += p.cpu;
      g.memory += p.memory;
      g.io_read_bps += p.io_read_bps;
      g.io_write_bps += p.io_write_bps;
      g.gpu = Math.max(g.gpu, p.gpu);
      g.gpu_memory += p.gpu_memory;
      g.threads += p.threads;
      g.handles += p.handles;
      if (!g.description && p.description) g.description = p.description;
    }
    rows = [...m.values()];
  } else
    rows = rows.map((p) => ({
      ...p,
      key: String(p.pid),
      count: 1,
      pids: [p.pid],
    }));
  const { key, dir } = tmState.sort;
  const val = (r) =>
    key === "io"
      ? r.io_read_bps + r.io_write_bps
      : key === "name"
        ? (r.description || r.name).toLowerCase()
        : r[key];
  rows.sort((a, b) => {
    const x = val(a),
      y = val(b);
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  });
  return rows;
}

function tmCell(v, warn, hot, text) {
  return `<td class="num tm-heat ${v > 0 ? tmLevel(v, warn, hot) : ""}">${text}</td>`;
}

function tmProcTable() {
  const rows = tmRows();
  const head = [
    ["name", "名前"],
    ["pid", "PID"],
    ["cpu", "CPU"],
    ["memory", "メモリ"],
    ["io", "読み書き（通信も入る）"],
    ["gpu", "GPU"],
    ["gpu_memory", "GPU メモリ"],
    ["threads", "スレッド"],
    ["handles", "ハンドル"],
  ];
  const th = head
    .map(([k, label]) => {
      const on = tmState.sort.key === k;
      return `<th><button class="tm-sort ${on ? "on" : ""}" data-sort="${k}" aria-sort="${on ? (tmState.sort.dir < 0 ? "descending" : "ascending") : "none"}">${label}${on ? (tmState.sort.dir < 0 ? " ▼" : " ▲") : ""}</button></th>`;
    })
    .join("");
  const body = rows
    .slice(0, 400)
    .map((r) => {
      const sel = tmState.selected === r.key ? "sel" : "";
      const title =
        r.description &&
        r.description.toLowerCase() !==
          r.name.toLowerCase().replace(/\.exe$/, "")
          ? r.description
          : "";
      return `<tr class="tm-row ${sel}" data-key="${esc(r.key)}">
      <td><b>${esc(title || r.name)}</b>${title ? ` <span class="sub">${esc(r.name)}</span>` : ""}${r.count > 1 ? ` <span class="sub">（${r.count} 個）</span>` : ""}</td>
      <td class="num">${r.count > 1 ? "−" : r.pid}</td>
      ${tmCell(r.cpu, 10, 40, `${r.cpu.toFixed(1)}%`)}
      ${tmCell(r.memory / 1024 ** 2, 500, 2000, tmFmtBytes(r.memory))}
      ${tmCell((r.io_read_bps + r.io_write_bps) / 1024 ** 2, 1, 10, tmFmtRate(r.io_read_bps + r.io_write_bps))}
      ${tmCell(r.gpu, 20, 60, r.gpu > 0 ? `${r.gpu.toFixed(0)}%${r.gpu_engine ? ` <span class="sub">${esc(r.gpu_engine)}</span>` : ""}` : "0%")}
      ${tmCell(r.gpu_memory / 1024 ** 2, 500, 2000, r.gpu_memory ? tmFmtBytes(r.gpu_memory) : "0")}
      <td class="num">${r.threads}</td><td class="num">${r.handles.toLocaleString("ja-JP")}</td>
    </tr>`;
    })
    .join("");
  return `<div class="tablewrap tm-table"><table><thead><tr>${th}</tr></thead><tbody>${body || `<tr><td colspan="9" class="empty">ありません</td></tr>`}</tbody></table></div>
    ${rows.length > 400 ? `<p class="sub">多いので上から 400 件だけ出しています（検索で絞り込めます）。</p>` : ""}`;
}

function tmDetailHtml() {
  if (!tmState.selected)
    return `<p class="sub">一覧の行を押すと、くわしい情報と操作がここに出ます。</p>`;
  const rows = tmRows();
  const r =
    rows.find((x) => x.key === tmState.selected) ||
    tmState.procs.find((p) => String(p.pid) === tmState.selected);
  if (!r) return `<p class="sub">このプロセスは終わりました。</p>`;
  const d =
    tmState.detail && r.pids && r.pids.includes(tmState.detail.pid)
      ? tmState.detail
      : null;
  const parent = tmState.procs.find((p) => p.pid === r.ppid);
  return `<h3>${esc(r.description || r.name)}</h3>
    <dl class="kv">
      <dt>名前</dt><dd>${esc(r.name)}</dd>
      <dt>PID</dt><dd>${r.pids.length > 1 ? `${r.pids.length} 個：${r.pids.slice(0, 20).join(", ")}${r.pids.length > 20 ? " …" : ""}` : r.pid}</dd>
      ${r.pids.length === 1 && parent ? `<dt>親のプロセス</dt><dd>${esc(parent.name)}（${parent.pid}）</dd>` : ""}
      ${r.start_ms ? `<dt>起動した時刻</dt><dd>${esc(new Date(r.start_ms).toLocaleString("ja-JP"))}</dd>` : ""}
      <dt>メモリ</dt><dd>${tmFmtBytes(r.memory)}（ワーキング セット ${tmFmtBytes(r.working_set || 0)}・コミット ${tmFmtBytes(r.commit || 0)}）</dd>
      ${d?.company ? `<dt>会社</dt><dd>${esc(d.company)}</dd>` : ""}
      ${d?.version ? `<dt>版</dt><dd>${esc(d.version)}</dd>` : ""}
      <dt>場所</dt><dd class="tm-mono">${esc(d?.path || r.path || "（権限が足りず読めません。管理者で開くと読めることがあります）")}</dd>
      ${d?.command_line ? `<dt>コマンドライン</dt><dd class="tm-mono">${esc(d.command_line)}</dd>` : ""}
    </dl>
    <div class="row-btns">
      <button data-tm-open ${d?.path || r.path ? "" : "disabled"}>ファイルの場所を開く</button>
      <button class="danger" data-tm-kill>${r.pids.length > 1 ? `${r.pids.length} 個とも終わらせる` : "終わらせる"}</button>
    </div>
    <div class="msgline" id="tmMsg"></div>`;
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
    const max = Math.max(1, ...(tmState.hist.get(key) || [1]));
    cards.push(`<section class="scard tm-card">
      <h3><span class="mic-wrap big">${iconSvg(/wi-?fi|wireless/i.test(n.name) ? "wifi" : "ethernet", 30)}</span>${esc(n.name)}</h3>
      ${tmSpark(key, max, "net")}
      <div class="sub">受信 ${tmFmtBits(n.recv_bps)}・送信 ${tmFmtBits(n.sent_bps)}・つながりの速さ ${tmFmtBits(n.bandwidth_bps / 8)}（グラフの上は ${tmFmtBits(max)}）</div>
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
  return `<div class="tm-gauge ${tmLevel(v, warn, hot)}"><div class="sub">${esc(label)}</div><div class="tm-gv">${v.toFixed(unit === "℃" ? 0 : 0)}<small>${unit}</small></div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div>`;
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
      ${s.temperature != null ? tmSpark("gputemp:" + i, 100, "temp") : ""}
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
  document.getElementById("tmProcTools").hidden = tmState.view !== "procs";
  if (tmState.view === "procs") {
    if (full || !document.getElementById("tmProcs")) {
      box.innerHTML = `<div class="tm-procs-wrap"><div id="tmProcs">${tmProcTable()}</div><aside class="scard tm-detail" id="tmDetail">${tmDetailHtml()}</aside></div>`;
    } else {
      const wrap = document.querySelector("#tmProcs .tablewrap");
      const st = wrap ? wrap.scrollTop : 0;
      document.getElementById("tmProcs").innerHTML = tmProcTable();
      const w2 = document.querySelector("#tmProcs .tablewrap");
      if (w2) w2.scrollTop = st;
      // 操作の途中 (結果の文字) を消さないように、詳しい欄は選んだ物が変わったときだけ描き直す
      const det = document.getElementById("tmDetail");
      if (
        det &&
        !det.contains(document.activeElement) &&
        !document.getElementById("tmMsg")?.textContent
      )
        det.innerHTML = tmDetailHtml();
    }
  } else if (tmState.view === "perf") box.innerHTML = tmPerfHtml();
  else box.innerHTML = tmSensorsHtml();
  const p = tmState.perf;
  document.getElementById("tmSummary").textContent = p
    ? `CPU ${p.cpu.total.toFixed(0)}%・メモリ ${((p.memory.used / p.memory.total) * 100).toFixed(0)}%・プロセス ${tmState.procs.length - 1}${p.gpus[0] ? `・GPU ${p.gpus[0].util.toFixed(0)}%` : ""}${p.gpus[0]?.sensors?.temperature != null ? `（${p.gpus[0].sensors.temperature.toFixed(0)}℃）` : ""}`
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
    tmRender(false);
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
}, 2000);
setInterval(() => {
  if (tmVisible() && !document.hidden && tmState.view === "temps")
    tmPollSensors();
}, 6000);

document.getElementById("tab-tm").addEventListener("click", async (e) => {
  const v = e.target.closest("[data-tm-view]");
  if (v) {
    tmState.view = v.dataset.tmView;
    tmRender();
    if (tmState.view === "temps") tmPollSensors();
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
  const row = e.target.closest(".tm-row");
  if (row) {
    tmState.selected = row.dataset.key;
    tmState.detail = null;
    const r = tmRows().find((x) => x.key === tmState.selected);
    tmRender();
    if (r) {
      tmState.detail = await invoke("get_process_detail", {
        pid: r.pids[0],
      }).catch(() => null);
      const det = document.getElementById("tmDetail");
      if (det) det.innerHTML = tmDetailHtml();
    }
    return;
  }
  if (e.target.closest("[data-tm-open]")) {
    const r = tmRows().find((x) => x.key === tmState.selected);
    const path = tmState.detail?.path || r?.path;
    await invoke("open_process_location", { path }).catch((err) =>
      setMsg(document.getElementById("tmMsg"), String(err), "err"),
    );
    return;
  }
  if (e.target.closest("[data-tm-kill]")) {
    const r = tmRows().find((x) => x.key === tmState.selected);
    if (!r) return;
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
    setMsg(
      document.getElementById("tmMsg"),
      errs.length
        ? [...new Set(errs)].join(" / ")
        : `${label} を終わらせました`,
      errs.length ? "err" : "good",
    );
    setTimeout(tmPoll, 500);
  }
});
document
  .getElementById("tmSearch")
  .addEventListener("input", () => tmRender(false));
document.getElementById("tmGroup").addEventListener("change", (e) => {
  tmState.group = e.target.checked;
  tmState.selected = null;
  tmRender();
});
