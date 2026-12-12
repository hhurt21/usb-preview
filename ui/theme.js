// テーマ（OS スタイル・カラーパレット・明暗モード・レイアウト）管理。
// localStorage("usbwatch-theme") に保存し、メイン窓とタスクマネージャー別窓で同期する。

const THEME_KEY = "usbwatch-theme";

const OS_THEMES = [
  { id: "win11", name: "Windows 11", desc: "Mica 風の丸みと柔らかな奥行き" },
  { id: "win10", name: "Windows 10", desc: "シャープな枠とくっきりした強調色" },
  { id: "win8", name: "Windows 8", desc: "ビビッドでフラットなタイル調" },
  { id: "win7", name: "Windows 7", desc: "Aero グラスの光沢と爽やかな青" },
  { id: "macos", name: "macOS", desc: "洗練されたガラス感と3色ドット" },
];

const PALETTES = [
  { id: "vivid-blue", name: "オーシャンブルー", c1: "#0078d4", c2: "#00a2ed" },
  { id: "aurora", name: "オーロラ紫", c1: "#6366f1", c2: "#a855f7" },
  { id: "emerald", name: "エメラルド", c1: "#059669", c2: "#14b8a6" },
  { id: "sunset", name: "サンセット", c1: "#ea580c", c2: "#f59e0b" },
  { id: "sakura", name: "サクラピンク", c1: "#db2777", c2: "#f43f5e" },
  { id: "cyber", name: "サイバーシアン", c1: "#0891b2", c2: "#22d3ee" },
];

const LAYOUTS = [
  { id: "top", name: "上部タブ", desc: "クラシックな横並びタブ（Win10 風）" },
  { id: "sidebar", name: "左サイドバー", desc: "左にメニューを並べる（Win11 / macOS 風）" },
  { id: "compact", name: "コンパクト", desc: "余白を詰めて情報量を増やす" },
];

const MODES = [
  { id: "auto", name: "自動（OS に合わせる）" },
  { id: "light", name: "ライト（明るい）" },
  { id: "dark", name: "ダーク（暗い）" },
];

const FONT_SIZES = [
  { id: "sm", name: "小" },
  { id: "md", name: "標準" },
  { id: "lg", name: "大" },
];

const themeState = {
  os: "win10",
  palette: "vivid-blue",
  customColor: "#0078d4",
  mode: "auto",
  layout: "top",
  fontSize: "md",
  eco: false,
};

window.isEcoMode = () => !!themeState.eco;

function loadThemePrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(THEME_KEY) || "{}");
    if (OS_THEMES.some((x) => x.id === raw.os)) themeState.os = raw.os;
    if (raw.palette === "custom" || PALETTES.some((x) => x.id === raw.palette))
      themeState.palette = raw.palette;
    if (/^#[0-9a-f]{6}$/i.test(raw.customColor || ""))
      themeState.customColor = raw.customColor;
    if (MODES.some((x) => x.id === raw.mode)) themeState.mode = raw.mode;
    if (LAYOUTS.some((x) => x.id === raw.layout))
      themeState.layout = raw.layout;
    if (FONT_SIZES.some((x) => x.id === raw.fontSize))
      themeState.fontSize = raw.fontSize;
    themeState.eco = !!raw.eco;
  } catch {}
}

function saveThemePrefs() {
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify(themeState));
  } catch {}
}

function resolvedMode() {
  if (themeState.mode === "light" || themeState.mode === "dark")
    return themeState.mode;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function applyCustomColorVars(root) {
  if (themeState.palette !== "custom") {
    for (const k of ["--accent", "--accent-2", "--accent-dark", "--accent-soft", "--accent-glow", "--accent-text"])
      root.style.removeProperty(k);
    return;
  }
  const hex = themeState.customColor || "#0078d4";
  const r = parseInt(hex.slice(1, 3), 16),
    g = parseInt(hex.slice(3, 5), 16),
    b = parseInt(hex.slice(5, 7), 16);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const toHex = (rr, gg, bb) =>
    "#" + [rr, gg, bb].map((v) => clamp(v).toString(16).padStart(2, "0")).join("");
  const lighter = toHex(r + (255 - r) * 0.25, g + (255 - g) * 0.25, b + (255 - b) * 0.25);
  const darker = toHex(r * 0.78, g * 0.78, b * 0.78);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  root.style.setProperty("--accent", hex);
  root.style.setProperty("--accent-2", lighter);
  root.style.setProperty("--accent-dark", darker);
  root.style.setProperty("--accent-soft", `rgba(${r}, ${g}, ${b}, ${resolvedMode() === "dark" ? 0.2 : 0.15})`);
  root.style.setProperty("--accent-glow", `rgba(${r}, ${g}, ${b}, 0.34)`);
  root.style.setProperty("--accent-text", lum > 0.62 ? "#0f172a" : "#ffffff");
}

function applyTheme() {
  const root = document.documentElement;
  root.dataset.os = themeState.os;
  root.dataset.palette = themeState.palette;
  root.dataset.mode = resolvedMode();
  root.dataset.layout = themeState.layout;
  root.dataset.fontSize = themeState.fontSize;
  root.dataset.eco = themeState.eco ? "1" : "0";
  applyCustomColorVars(root);
  syncThemeControls();
  if (typeof drawLines === "function" && typeof mapVisible === "function" && mapVisible()) {
    requestAnimationFrame(drawLines);
  }
}

function setTheme(patch) {
  Object.assign(themeState, patch);
  saveThemePrefs();
  applyTheme();
}

function syncThemeControls() {
  const modeLabel =
    themeState.mode === "auto"
      ? resolvedMode() === "dark"
        ? "🌙 自動"
        : "☀ 自動"
      : themeState.mode === "dark"
        ? "🌙 ダーク"
        : "☀ ライト";
  const layoutLabel =
    themeState.layout === "sidebar"
      ? "◧ サイド"
      : themeState.layout === "compact"
        ? "▤ 密"
        : "▬ 上タブ";

  document.querySelectorAll("[data-theme-os-sel]").forEach((el) => {
    el.value = themeState.os;
  });
  document.querySelectorAll("[data-theme-pal]").forEach((el) => {
    el.setAttribute(
      "aria-pressed",
      String(el.dataset.themePal === themeState.palette),
    );
  });
  document.querySelectorAll("[data-theme-os]").forEach((el) => {
    el.setAttribute("aria-pressed", String(el.dataset.themeOs === themeState.os));
  });
  document.querySelectorAll("[data-theme-mode]").forEach((el) => {
    el.setAttribute(
      "aria-pressed",
      String(el.dataset.themeMode === themeState.mode),
    );
  });
  document.querySelectorAll("[data-theme-layout]").forEach((el) => {
    el.setAttribute(
      "aria-pressed",
      String(el.dataset.themeLayout === themeState.layout),
    );
  });
  document.querySelectorAll("[data-theme-font]").forEach((el) => {
    el.setAttribute(
      "aria-pressed",
      String(el.dataset.themeFont === themeState.fontSize),
    );
  });
  document.querySelectorAll("[data-theme-custom-color]").forEach((el) => {
    el.value = themeState.customColor;
  });
  document.querySelectorAll("[data-theme-eco]").forEach((el) => {
    el.checked = !!themeState.eco;
  });
  document.querySelectorAll("[data-theme-mode-cycle]").forEach((el) => {
    el.textContent = modeLabel;
  });
  document.querySelectorAll("[data-theme-layout-cycle]").forEach((el) => {
    el.textContent = layoutLabel;
  });
}

function renderThemeBarHtml(compact = false) {
  return `<div class="theme-bar ${compact ? "tm-only-theme" : ""}" aria-label="見た目の切り替え">
    <select data-theme-os-sel title="OS 風デザインスタイル">
      ${OS_THEMES.map((t) => `<option value="${t.id}">${t.name}</option>`).join("")}
    </select>
    <span class="pal-dots" role="group" aria-label="配色">
      ${PALETTES.map(
        (p) =>
          `<button class="pal-dot" type="button" data-theme-pal="${p.id}" style="--dot-c:${p.c1}" title="${p.name}" aria-label="${p.name}" aria-pressed="false"></button>`,
      ).join("")}
    </span>
    <button class="theme-icon-btn" type="button" data-theme-mode-cycle title="ライト / ダーク / 自動を切り替え">☀</button>
    ${compact ? "" : `<button class="theme-icon-btn" type="button" data-theme-layout-cycle title="レイアウト切り替え（上部タブ / 左サイドバー / コンパクト）">▬ 上タブ</button>`}
  </div>`;
}

function renderSettingsThemeCard() {
  const host = document.getElementById("themeSettingsCard");
  if (!host) return;
  host.innerHTML = `
    <h2>見た目・OS スタイル・配色・レイアウト</h2>
    <p>Windows 7 / 8 / 10 / 11 や macOS 風のデザイン、鮮やかな配色、レイアウトを好みに合わせて切り替えられます（タスクマネージャーの別窓にも自動で反映されます）。</p>
    <div><b>OS スタイル</b></div>
    <div class="theme-grid">
      ${OS_THEMES.map(
        (t) => `<button type="button" class="theme-card" data-theme-os="${t.id}" aria-pressed="${themeState.os === t.id}">
          <div class="theme-preview tp-${t.id}">
            <div class="tp-top">${
              t.id === "macos"
                ? `<span style="width:6px;height:6px;border-radius:50%;background:#ff5f56"></span><span style="width:6px;height:6px;border-radius:50%;background:#ffbd2e"></span><span style="width:6px;height:6px;border-radius:50%;background:#27c93f"></span>`
                : ""
            }</div>
            <div class="tp-body">
              <span class="tp-pill" style="background:var(--accent)"></span>
              <span class="tp-pill" style="background:var(--accent-2);opacity:0.65"></span>
            </div>
          </div>
          <b>${t.name}</b>
          <span class="sub">${t.desc}</span>
        </button>`,
      ).join("")}
    </div>
    <div><b>配色パレット（カスタム色も選べます）</b></div>
    <div class="pal-grid">
      ${PALETTES.map(
        (p) => `<button type="button" class="pal-chip" data-theme-pal="${p.id}" aria-pressed="${themeState.palette === p.id}">
          <span class="sw" style="--c1:${p.c1};--c2:${p.c2}"></span>${p.name}
        </button>`,
      ).join("")}
      <label class="pal-chip" style="cursor:pointer" data-theme-pal="custom" aria-pressed="${themeState.palette === "custom"}">
        <input type="color" data-theme-custom-color value="${themeState.customColor}" style="width:22px;height:22px;border:none;padding:0;background:none;cursor:pointer" aria-label="カスタム色を選ぶ" />
        好きな色
      </label>
    </div>
    <div class="row-btns" style="gap:16px;margin-top:6px">
      <div>
        <div class="sub" style="margin-bottom:4px"><b>明暗モード</b></div>
        <div class="tm-seg" role="group" aria-label="明暗モード">
          ${MODES.map((m) => `<button type="button" data-theme-mode="${m.id}" aria-pressed="${themeState.mode === m.id}">${m.name}</button>`).join("")}
        </div>
      </div>
      <div>
        <div class="sub" style="margin-bottom:4px"><b>画面レイアウト</b></div>
        <div class="tm-seg" role="group" aria-label="画面レイアウト">
          ${LAYOUTS.map((l) => `<button type="button" data-theme-layout="${l.id}" aria-pressed="${themeState.layout === l.id}" title="${l.desc}">${l.name}</button>`).join("")}
        </div>
      </div>
      <div>
        <div class="sub" style="margin-bottom:4px"><b>文字サイズ</b></div>
        <div class="tm-seg" role="group" aria-label="文字サイズ">
          ${FONT_SIZES.map((f) => `<button type="button" data-theme-font="${f.id}" aria-pressed="${themeState.fontSize === f.id}">${f.name}</button>`).join("")}
        </div>
      </div>
    </div>
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;gap:12px;align-items:center">
      <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
        <input type="checkbox" data-theme-eco ${themeState.eco ? "checked" : ""} />
        <b>省エネ・超軽量モード</b>（影・アニメをオフにし、グラフ更新をゆったりにして CPU / GPU 消費をさらに抑える）
      </label>
      <button type="button" class="small-btn" data-trim-self>このアプリの RAM を今すぐ節約</button>
    </div>
  `;
}

function initThemeUi() {
  loadThemePrefs();
  const hBar = document.getElementById("headerThemeMount");
  if (hBar) hBar.innerHTML = renderThemeBarHtml(false);
  const tmBar = document.getElementById("tmThemeMount");
  if (tmBar) tmBar.innerHTML = renderThemeBarHtml(true);
  renderSettingsThemeCard();
  applyTheme();

  document.addEventListener("change", (e) => {
    const sel = e.target.closest("[data-theme-os-sel]");
    if (sel) setTheme({ os: sel.value });
    const eco = e.target.closest("[data-theme-eco]");
    if (eco) setTheme({ eco: eco.checked });
  });
  document.addEventListener("input", (e) => {
    const col = e.target.closest("[data-theme-custom-color]");
    if (col) setTheme({ palette: "custom", customColor: col.value });
  });
  document.addEventListener("click", (e) => {
    const trimBtn = e.target.closest("[data-trim-self]");
    if (trimBtn && window.__TAURI__?.core?.invoke) {
      trimBtn.disabled = true;
      window.__TAURI__.core
        .invoke("trim_self_memory")
        .then(() => {
          trimBtn.textContent = "節約しました ✓";
          setTimeout(() => {
            trimBtn.textContent = "このアプリの RAM を今すぐ節約";
            trimBtn.disabled = false;
          }, 2000);
        })
        .catch(() => {
          trimBtn.disabled = false;
        });
      return;
    }
    const osBtn = e.target.closest("[data-theme-os]");
    if (osBtn) return setTheme({ os: osBtn.dataset.themeOs });
    const palBtn = e.target.closest("[data-theme-pal]");
    if (palBtn && palBtn.dataset.themePal !== "custom")
      return setTheme({ palette: palBtn.dataset.themePal });
    const modeBtn = e.target.closest("[data-theme-mode]");
    if (modeBtn) return setTheme({ mode: modeBtn.dataset.themeMode });
    const layBtn = e.target.closest("[data-theme-layout]");
    if (layBtn) return setTheme({ layout: layBtn.dataset.themeLayout });
    const fontBtn = e.target.closest("[data-theme-font]");
    if (fontBtn) return setTheme({ fontSize: fontBtn.dataset.themeFont });
    if (e.target.closest("[data-theme-mode-cycle]")) {
      const order = ["light", "dark", "auto"];
      const next = order[(order.indexOf(themeState.mode) + 1) % order.length];
      return setTheme({ mode: next });
    }
    if (e.target.closest("[data-theme-layout-cycle]")) {
      const order = ["top", "sidebar", "compact"];
      const next = order[(order.indexOf(themeState.layout) + 1) % order.length];
      return setTheme({ layout: next });
    }
  });

  // システムのダークモード変更に追従
  window
    .matchMedia?.("(prefers-color-scheme: dark)")
    .addEventListener("change", () => {
      if (themeState.mode === "auto") applyTheme();
    });

  // メイン窓 ↔ タスクマネージャー別窓のリアルタイム同期
  window.addEventListener("storage", (e) => {
    if (e.key === THEME_KEY) {
      loadThemePrefs();
      applyTheme();
    }
  });

  // 窓が最小化・非表示になったら数秒後に自プロセス＆WebView2の未使用メモリを自動解放
  let hideTrimTimer = null;
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hideTrimTimer);
    if (document.hidden && window.__TAURI__?.core?.invoke) {
      hideTrimTimer = setTimeout(() => {
        if (document.hidden)
          window.__TAURI__.core.invoke("trim_self_memory").catch(() => {});
      }, 3000);
    }
  });
}

initThemeUi();
