// ホーム（ダッシュボード）タブ ＆ 小型フローティングミニ監視窓 (HUD) ＆ マイク OSD。
// index.html の state・invoke・listen・esc・fmtTime・setMsg・updateHeaderRam を使う。

const HUD_ONLY = window.__USBWATCH_MODE === "hud";

const homeState = {
  perf: null,
  plans: [],
  activeGame: null,
  bt: [],
  hudHist: { cpu: [], mem: [], gpu: [] },
  loaded: false,
};

// ---------- マイクミュート OSD ----------
let micOsdTimer = null;
function showMicOsd(muted) {
  const el = document.getElementById("micOsd");
  if (!el) return;
  el.className = "mic-osd " + (muted ? "is-muted" : "is-live");
  el.innerHTML = muted
    ? `<span class="mic-osd-ic">🔇</span><div><b>マイク ミュート中</b><div class="sub">Ctrl + Shift + M で解除</div></div>`
    : `<span class="mic-osd-ic">🎙</span><div><b>マイク ON（ミュート解除）</b><div class="sub">Ctrl + Shift + M でミュート</div></div>`;
  el.hidden = false;
  clearTimeout(micOsdTimer);
  micOsdTimer = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

listen("mic-mute-toggled", (ev) => {
  showMicOsd(!!ev.payload?.muted);
});
listen("game-mode-changed", (ev) => {
  homeState.activeGame = ev.payload || null;
  if (homeVisible()) renderHome();
  if (typeof toolsVisible === "function" && toolsVisible()) renderTools();
});

// ---------- USB ハブ電力サマリー ----------
function computeHubPowers() {
  const ports = state.usbPorts || {};
  const byHub = new Map();
  for (const d of state.devices || []) {
    if (!d.present || !d.parent || d.port == null) continue;
    const pk = `${up(d.parent)}|${d.port}`;
    const info = ports[pk];
    if (!info || !info.max_power_ma) continue;
    const hubId = up(d.parent);
    if (!byHub.has(hubId)) {
      const hub = devById(d.parent);
      byHub.set(hubId, {
        id: hubId,
        name: hub ? displayName(hub) : "USB ハブ",
        totalMa: 0,
        limitMa: 500,
        count: 0,
        isUsb3: false,
      });
    }
    const g = byHub.get(hubId);
    g.totalMa += info.max_power_ma;
    g.count++;
    if (/3\.|SuperSpeed/i.test(info.speed_label || "") || /3\.0|3\.1|3\.2/i.test(g.name)) {
      g.isUsb3 = true;
      g.limitMa = 900;
    }
  }
  return [...byHub.values()].sort((a, b) => b.totalMa / b.limitMa - a.totalMa / a.limitMa);
}

// ---------- 健康スコア・アラート集計 ----------
function homeAlerts() {
  const alerts = [];
  const p = homeState.perf;
  const badDevs = (state.devices || []).filter((d) => d.present && d.status === "problem");
  const flapDevs = (state.devices || []).filter((d) => (d.removed_10min || 0) >= 3);
  if (badDevs.length)
    alerts.push({
      level: "bad",
      tab: "list",
      text: `エラーの出ている USB 機器が ${badDevs.length} 台あります（${displayName(badDevs[0])} など）`,
    });
  if (flapDevs.length)
    alerts.push({
      level: "bad",
      tab: "list",
      text: `くり返し外れている USB 機器が ${flapDevs.length} 台あります`,
    });
  const slowPorts = Object.values(state.usbPorts || {}).filter((x) => x?.slow_port).length;
  if (slowPorts)
    alerts.push({
      level: "warn",
      tab: "list",
      text: `USB 3.0 対応なのに USB 2.0 で動いている機器が ${slowPorts} 台あります`,
    });
  if (p) {
    const memPct = p.memory.total ? (p.memory.used / p.memory.total) * 100 : 0;
    if (memPct >= 88)
      alerts.push({ level: "warn", tab: "diag", text: `メモリ使用率が ${memPct.toFixed(0)}% と高めです（RAM 解放できます）` });
    for (const g of p.gpus || []) {
      if (g.sensors?.temperature != null && g.sensors.temperature >= 82)
        alerts.push({
          level: "bad",
          tab: "tm",
          text: `GPU 温度が高くなっています（${g.sensors.temperature.toFixed(0)}℃）`,
        });
    }
  }
  const overHubs = computeHubPowers().filter((h) => h.totalMa >= h.limitMa * 0.85);
  if (overHubs.length)
    alerts.push({
      level: "warn",
      tab: "map",
      text: `USB ハブ「${overHubs[0].name}」の消費電流が ${overHubs[0].totalMa}mA（目安 ${overHubs[0].limitMa}mA）に近づいています`,
    });
  const lowBt = (homeState.bt || []).filter((b) => b.battery <= 20);
  if (lowBt.length)
    alerts.push({
      level: "warn",
      tab: "tools",
      text: `Bluetooth 機器「${lowBt[0].name}」の電池残量が ${lowBt[0].battery}% です`,
    });
  return alerts;
}

function renderHome() {
  const el = document.getElementById("homeBody");
  if (!el) return;
  const p = homeState.perf;
  const alerts = homeAlerts();
  const score = Math.max(
    40,
    100 -
      alerts.filter((a) => a.level === "bad").length * 18 -
      alerts.filter((a) => a.level === "warn").length * 8,
  );
  const scoreCls = score >= 90 ? "ok" : score >= 70 ? "mid" : "bad";
  const presentUsb = (state.devices || []).filter((d) => d.present && !d.is_interface).length;
  const badUsbCount = (state.devices || []).filter((d) => d.present && d.status === "problem").length;
  const memPct = p?.memory?.total ? (p.memory.used / p.memory.total) * 100 : 0;
  const cpuPct = p?.cpu?.total ?? 0;
  const g0 = p?.gpus?.[0];
  const diskMax = p?.disks?.length ? Math.max(...p.disks.map((d) => d.active)) : 0;
  const netBps = p?.nets ? p.nets.reduce((s, n) => s + n.recv_bps + n.sent_bps, 0) : 0;
  const hubs = computeHubPowers();

  const metricCard = (title, val, sub, pct, color, tab) => `
    <button type="button" class="home-metric" style="--mc:${color}" data-home-goto="${tab}">
      <div class="hm-top"><span>${esc(title)}</span><b class="hm-val">${esc(val)}</b></div>
      <span class="hm-bar"><span style="width:${Math.max(0, Math.min(100, pct)).toFixed(0)}%"></span></span>
      <div class="sub">${esc(sub)}</div>
    </button>`;

  const activePlan = homeState.plans.find((x) => x.active);

  el.innerHTML = `
    <div class="home-hero">
      <div class="home-score ${scoreCls}">
        <span class="hs-num">${score}</span>
        <span class="hs-lbl">健康スコア</span>
      </div>
      <div class="home-hero-body">
        <div class="home-hero-title">
          <b>${alerts.length ? `注意・確認事項が ${alerts.length} 件あります` : "PC・USB の状態は良好です"}</b>
          ${homeState.activeGame ? `<span class="badge ok">🎮 ゲームモード稼働中：${esc(homeState.activeGame)}</span>` : ""}
        </div>
        ${
          alerts.length
            ? `<div class="home-alerts">${alerts
                .map(
                  (a) =>
                    `<button type="button" class="home-alert ${a.level}" data-home-goto="${a.tab}"><span>${a.level === "bad" ? "⚠" : "●"} ${esc(a.text)}</span><span class="sub">開く →</span></button>`,
                )
                .join("")}</div>`
            : `<p class="sub" style="margin:4px 0 0">USB 機器の異常、高温、メモリ逼迫は見つかっていません。</p>`
        }
      </div>
    </div>

    <div class="home-metrics">
      ${metricCard("CPU 使用率", p ? `${cpuPct.toFixed(0)}%` : "…", p && p.cpu.mhz > 0 ? `${(p.cpu.mhz / 1000).toFixed(2)} GHz・${p.cpu.cores.length} スレッド` : "クリックでタスクマネージャー", cpuPct, "var(--tm-cpu)", "tm")}
      ${metricCard("メモリ", p ? `${memPct.toFixed(0)}%` : "…", p ? `${tmFmtBytes(p.memory.used)} / ${tmFmtBytes(p.memory.total)}` : "計測中", memPct, "var(--tm-mem)", "tm")}
      ${metricCard("GPU", g0 ? `${g0.util.toFixed(0)}%` : "−", g0 ? `${g0.sensors?.temperature != null ? `温度 ${g0.sensors.temperature.toFixed(0)}℃・` : ""}${g0.name}` : "GPU 情報", g0 ? g0.util : 0, "var(--tm-gpu)", "tm")}
      ${metricCard("ディスク活動", p ? `${diskMax.toFixed(0)}%` : "…", `通信 ${tmFmtBits(netBps)}`, diskMax, "var(--tm-disk)", "ssd")}
      ${metricCard("USB 機器", `${presentUsb} 台`, badUsbCount ? `エラー ${badUsbCount} 台あり` : "すべて正常", badUsbCount ? 100 : Math.min(100, presentUsb * 5), badUsbCount ? "var(--bad)" : "var(--ok)", "list")}
    </div>

    <div class="home-split">
      <section class="scard">
        <h3><span class="mic-wrap big">${iconSvg("pc", 28)}</span>クイック操作</h3>
        <div class="row-btns" style="margin-bottom:10px">
          <button class="primary" data-home-act="hud">📟 ミニ監視窓を開く</button>
          <button data-home-act="tmwin">📊 タスクマネージャー別窓</button>
          <button data-home-act="mic">🎙 マイク ミュート切替</button>
          <button data-home-act="ram">🚀 RAM 解放</button>
        </div>
        <div class="row-btns" style="margin-bottom:10px">
          <span class="sub">画面プリセット：</span>
          <button class="small-btn" data-home-preset="game">🎮 ゲーム (高Hz・80%)</button>
          <button class="small-btn" data-home-preset="work">💻 作業 (50%)</button>
          <button class="small-btn" data-home-preset="night">🌙 夜 (60Hz・25%)</button>
        </div>
        ${
          homeState.plans.length
            ? `<div class="row-btns">
                <span class="sub">電源プラン：</span>
                ${homeState.plans
                  .map(
                    (pl) =>
                      `<button class="small-btn ${pl.active ? "primary" : ""}" data-home-plan="${esc(pl.guid)}">${esc(pl.name)}</button>`,
                  )
                  .join("")}
              </div>`
            : `<div class="sub">電源プラン：${activePlan ? esc(activePlan.name) : "読んでいます…"}</div>`
        }
        <div class="msgline" id="homeActMsg"></div>
      </section>

      <section class="scard">
        <h3><span class="mic-wrap big">${iconSvg("usb", 28)}</span>USB ハブの消費電力メーター</h3>
        <p class="sub">ハブごとの接続機器の合計電流（目安：USB 2.0 = 500mA / USB 3.0 = 900mA）。赤に近づくと電力不足で外れやすくなります。</p>
        ${
          hubs.length
            ? `<div class="hub-power-list">${hubs
                .slice(0, 6)
                .map((h) => {
                  const pct = Math.min(100, Math.round((h.totalMa / h.limitMa) * 100));
                  const lv = pct >= 90 ? "high" : pct >= 70 ? "mid" : "low";
                  return `<div class="hub-power-row">
                    <div class="proc-head">
                      <span><b>${esc(h.name)}</b> <span class="sub">(${h.count}台)</span></span>
                      <span class="num"><span class="rate-level ${lv}">${h.totalMa} / ${h.limitMa} mA (${pct}%)</span></span>
                    </div>
                    <span class="sbar ${lv === "high" ? "low" : ""}"><span style="width:${pct}%"></span></span>
                  </div>`;
                })
                .join("")}</div>`
            : `<p class="sub">USB 電力情報を取得中または対応ポートがありません。</p>`
        }
      </section>
    </div>
  `;
}

const homeVisible = () => {
  const el = document.getElementById("tab-home");
  return el && !el.hidden;
};

async function pollHome(withSlow = false) {
  try {
    // プロセス一覧を取らない超軽量コマンドを使用 (CPU・JSON転送を大幅削減)
    homeState.perf = await invoke("get_perf_only");
    if (withSlow || !homeState.loaded) {
      homeState.loaded = true;
      const [plans, game, bt] = await Promise.all([
        invoke("list_power_plans").catch(() => []),
        invoke("get_active_game_mode").catch(() => null),
        invoke("get_bt_batteries").catch(() => []),
      ]);
      homeState.plans = plans || [];
      homeState.activeGame = game;
      homeState.bt = bt || [];
    }
    if (homeVisible()) renderHome();
  } catch {}
}

function loadHome() {
  renderHome();
  pollHome(true);
}

let homeTickCount = 0;
setInterval(() => {
  if (!HUD_ONLY && !document.body.classList.contains("tm-only") && homeVisible() && !document.hidden) {
    homeTickCount++;
    if (window.isEcoMode?.() && homeTickCount % 2 !== 0) return;
    pollHome(false);
  }
}, 3000);

document.getElementById("homeBody")?.addEventListener("click", async (e) => {
  const g = e.target.closest("[data-home-goto]");
  if (g) {
    document.querySelector(`[data-tab="${g.dataset.homeGoto}"]`)?.click();
    return;
  }
  const msg = document.getElementById("homeActMsg");
  const act = e.target.closest("[data-home-act]")?.dataset.homeAct;
  if (act === "hud") {
    invoke("open_mini_hud_window").catch((err) => msg && setMsg(msg, String(err), "err"));
    return;
  }
  if (act === "tmwin") {
    invoke("open_taskmgr_window").catch((err) => msg && setMsg(msg, String(err), "err"));
    return;
  }
  if (act === "mic") {
    try {
      const r = await invoke("toggle_default_mic_mute");
      showMicOsd(r.muted);
      if (msg) setMsg(msg, r.muted ? "マイクをミュートにしました" : "マイクのミュートを解除しました", "good");
    } catch (err) {
      if (msg) setMsg(msg, String(err), "err");
    }
    return;
  }
  if (act === "ram") {
    if (msg) setMsg(msg, "RAM を解放しています…");
    try {
      const r = await invoke("boost_ram", { cleanTemp: false });
      const st = await invoke("get_ram_status", { withTemp: false });
      updateHeaderRam(st);
      if (msg) setMsg(msg, `${r.freed_mb} MB 解放しました（${r.before_pct}% → ${r.after_pct}%）`, "good");
    } catch (err) {
      if (msg) setMsg(msg, String(err), "err");
    }
    return;
  }
  const preset = e.target.closest("[data-home-preset]")?.dataset.homePreset;
  if (preset) {
    if (msg) setMsg(msg, "画面プリセットを適用しています…");
    try {
      const res = await invoke("apply_display_preset", { preset });
      if (msg) setMsg(msg, res, "good");
    } catch (err) {
      if (msg) setMsg(msg, String(err), "err");
    }
    return;
  }
  const plan = e.target.closest("[data-home-plan]")?.dataset.homePlan;
  if (plan) {
    try {
      await invoke("set_power_plan", { guid: plan });
      homeState.plans = await invoke("list_power_plans").catch(() => homeState.plans);
      renderHome();
      const m2 = document.getElementById("homeActMsg");
      if (m2) setMsg(m2, "電源プランを切り替えました", "good");
    } catch (err) {
      if (msg) setMsg(msg, String(err), "err");
    }
  }
});

// ---------- 小型フローティングミニ監視窓 (HUD モード) ----------
function hudMiniSvg(arr, color) {
  const w = 120, h = 24, n = 24;
  const a = arr.slice(-n);
  const x = (i) => ((i + n - a.length) / (n - 1)) * w;
  const y = (v) => h - Math.max(0, Math.min(1, v / 100)) * (h - 2) - 1;
  const pts = a.length > 1 ? a.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ") : "";
  return `<svg class="hud-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/></svg>`;
}

function renderHud(p) {
  const root = document.getElementById("hudRoot");
  if (!root || !p) return;
  const memPct = p.memory.total ? (p.memory.used / p.memory.total) * 100 : 0;
  const g0 = p.gpus?.[0];
  const gpuPct = g0 ? g0.util : 0;
  const gpuTemp = g0?.sensors?.temperature;
  const net = p.nets.reduce((s, n) => s + n.recv_bps + n.sent_bps, 0);
  homeState.hudHist.cpu.push(p.cpu.total);
  homeState.hudHist.mem.push(memPct);
  homeState.hudHist.gpu.push(gpuPct);
  for (const k of ["cpu", "mem", "gpu"]) {
    while (homeState.hudHist[k].length > 30) homeState.hudHist[k].shift();
  }
  root.innerHTML = `
    <div class="hud-grid">
      <div class="hud-box" style="--hc:var(--tm-cpu)">
        <div class="hud-top"><span>CPU</span><b>${p.cpu.total.toFixed(0)}%</b></div>
        ${hudMiniSvg(homeState.hudHist.cpu, "var(--tm-cpu)")}
      </div>
      <div class="hud-box" style="--hc:var(--tm-mem)">
        <div class="hud-top"><span>RAM</span><b>${memPct.toFixed(0)}%</b></div>
        ${hudMiniSvg(homeState.hudHist.mem, "var(--tm-mem)")}
      </div>
      <div class="hud-box" style="--hc:var(--tm-gpu)">
        <div class="hud-top"><span>GPU</span><b>${gpuPct.toFixed(0)}%${gpuTemp != null ? ` ${gpuTemp.toFixed(0)}℃` : ""}</b></div>
        ${hudMiniSvg(homeState.hudHist.gpu, "var(--tm-gpu)")}
      </div>
    </div>
    <div class="hud-foot">
      <span class="sub">通信 ${tmFmtBits(net)}</span>
      <div class="row-btns">
        <button class="tiny-btn" id="hudMic">🎙 マイク</button>
        <button class="tiny-btn" id="hudRam">🚀 解放</button>
      </div>
    </div>`;
  document.getElementById("hudMic").onclick = async () => {
    const r = await invoke("toggle_default_mic_mute").catch(() => null);
    if (r) showMicOsd(r.muted);
  };
  document.getElementById("hudRam").onclick = async () => {
    await invoke("boost_ram", { cleanTemp: false }).catch(() => {});
  };
}

if (HUD_ONLY) {
  document.body.classList.add("hud-only");
  let hudTick = 0;
  const pollHud = async () => {
    try {
      const perf = await invoke("get_perf_only");
      renderHud(perf);
    } catch {}
  };
  pollHud();
  setInterval(() => {
    if (!document.hidden) {
      hudTick++;
      if (window.isEcoMode?.() && hudTick % 2 !== 0) return;
      pollHud();
    }
  }, 2000);
} else if (!window.__USBWATCH_MODE && homeVisible()) {
  loadHome();
}
