"""ssd.js: ブラウザーのキャッシュを「ふつう / 8MB / 置き場所を変える」から選べるようにする (一度だけ流す)。"""
import re
import sys

p = r"D:\claude\usb-watch\ui\ssd.js"
t = open(p, encoding="utf-8").read()
nl = "\r\n" if "\r\n" in t else "\n"
t = t.replace("\r\n", "\n")

ROWS = r'''const STATE_WORD = {
  small: "8MB にしている",
  moved: "置き場所を変えている",
  default: "ふつう（ブラウザーにまかせている）",
  partial: "一部だけ変えている",
  none: "設定する場所が見つからない",
};
/** 押したボタンの決め方 → そうなったときの状態 */
const MODE_STATE = { default: "default", small: "small", move: "moved" };

function browserRow(p) {
  const canSet = p.state !== "none";
  const btn = (mode, label, cls = "") =>
    `<button class="${cls}" data-pol="${p.id}" data-mode="${mode}" ${!canSet || p.state === MODE_STATE[mode] ? "disabled" : ""}>${label}</button>`;
  return `<div class="pol">
      <div class="pol-head"><b>${esc(p.name)}</b>
        <span class="pol-tag ${p.tested ? "ok" : "warn"}">${p.tested ? "この PC で効くのを確かめた" : "この PC では未確認"}</span></div>
      <div>${p.running ? `<span class="pol-tag ok">開いている</span> ` : ""}今：<span class="state">${esc(STATE_WORD[p.state] || p.state)}</span>${p.detail ? `<span class="sub">　${esc(p.detail)}</span>` : ""}</div>
      <div class="sub">${esc(METHOD_WORD[p.method] || "")}</div>
      ${p.state === "small" ? `<div class="sub warn-note">動画の途中から先にシークできないサイトがあったら、「置き場所を変える」か「ふつう」にして開き直してください。</div>` : ""}
      <div class="row-btns">
        ${btn("move", "置き場所を変える", "primary")}
        ${btn("small", "8MB にする")}
        ${btn("default", "ふつうに戻す")}
        <button data-restart="${p.id}" ${p.running ? "" : "disabled"}>今すぐ開き直す</button>
      </div>
      <div class="sub">変えたあとは開き直すと効きます（「今すぐ開き直す」で自動。ただし開いていたタブは戻らないことがあります。タブを残すなら下のアドレスで自分で開き直してください）。手で開き直すなら：${p.restart.includes("://") ? `アドレス欄に <code>${esc(p.restart)}</code> と入れて Enter` : esc(p.restart)}</div>
    </div>`;
}

function policyRows() {
  if (!ssdState.policy.length) return `<div class="sub">読んでいます…</div>`;
  const inst = ssdState.policy.filter((p) => p.installed);
  const others = ssdState.policy.filter((p) => !p.installed);
  const usable = inst.filter((p) => p.state !== "none");
  const count = (st) => usable.filter((p) => p.state !== st).length;
  const states = [...new Set(usable.map((p) => p.state))];
  const modeWord = !usable.length ? "" : states.length === 1 ? STATE_WORD[states[0]] : "ブラウザーによって違う";
  const master = usable.length
    ? `<div class="pol pol-master">
        <div><b>SSD 節約モード（まとめて）</b>：<span class="state">${esc(modeWord)}</span></div>
        <label class="ssd-base">キャッシュを置くフォルダー：
          <input type="text" id="ssdBase" value="${esc(ssdState.base || "")}" placeholder="例：D:\\BrowserCache" aria-label="キャッシュを置くフォルダー" />
        </label>
        <div class="sub">ブラウザーごとのフォルダーをこの中に作ります。Windows の入っていない、もう1つの SSD や HDD がおすすめです（この PC なら D:）。</div>
        <div class="row-btns">
          <button class="primary" data-pol-all="move" ${count("moved") ? "" : "disabled"}>全部 置き場所を変える（${count("moved")} 個）</button>
          <button data-pol-all="small" ${count("small") ? "" : "disabled"}>全部 8MB にする（${count("small")} 個）</button>
          <button data-pol-all="default" ${count("default") ? "" : "disabled"}>全部 ふつうに戻す（${count("default")} 個）</button>
        </div>
        <dl class="skv ssd-modes">
          <dt>置き場所を変える</dt><dd>キャッシュはふつうに使い、書く先だけを上のフォルダーにします。<b>C: の SSD を守れて、動画のシークも止まりません。</b>そのフォルダーのドライブには書き込みます。</dd>
          <dt>8MB にする</dt><dd>1 MB を超えるファイルをキャッシュに保存しません。書き込みは一番減りますが、<b>動画を1本の大きなファイルとして少しずつ読むサイトでは、途中（半分くらいなど）から先にシークできなくなることがあります</b>（実際に起きました）。</dd>
          <dt>ふつうに戻す</dt><dd>ブラウザーの最初の設定に戻します。</dd>
        </dl>
        <div class="sub">ブラウザーごとに分けたいときは、下でそれぞれ選べます。</div>
      </div>`
    : "";
  return `${master}
    ${inst.map(browserRow).join("") || `<div class="sub">対応しているブラウザーが見つかりませんでした。</div>`}
    ${others.length ? `<details><summary>ほかに対応しているブラウザー（この PC には入っていない）${others.length} 個</summary><p class="sub">${others.map((p) => esc(p.name)).join("・")}</p></details>` : ""}`;
}

'''

m = re.search(r"const STATE_WORD = \{.*?\n(?=function renderSsd\(\))", t, re.S)
if not m:
    sys.exit("STATE_WORD..policyRows not found")
t = t[:m.start()] + ROWS + t[m.end():]

CLICK = r'''  const all = e.target.closest("[data-pol-all]");
  const b = e.target.closest("[data-pol]");
  if (!all && !b) return;
  const msg = document.getElementById("ssdPolMsg");
  const mode = all ? all.dataset.polAll : b.dataset.mode;
  const dir = (document.getElementById("ssdBase")?.value || "").trim();
  if (mode === "move" && !dir) {
    setMsg(msg, "キャッシュを置くフォルダーを入れてください（例：D:\\BrowserCache）", "err");
    return;
  }
  ssdState.base = dir || ssdState.base;
  setMsg(msg, "書いています…");
  const ids = all
    ? ssdState.policy.filter((p) => p.installed && p.state !== "none" && p.state !== MODE_STATE[mode]).map((p) => p.id)
    : [b.dataset.pol];
  const errors = [];
  for (const id of ids) {
    try {
      ssdState.policy = await invoke("set_cache_policy", { id, mode, dir: mode === "move" ? dir : null });
    } catch (err) {
      errors.push(String(err));
    }
  }
  if (errors.length) ssdState.policy = await invoke("get_cache_policy").catch(() => ssdState.policy);
  document.getElementById("ssdPol").innerHTML = policyRows();
  const done = { move: `キャッシュの置き場所を ${dir} の中に変えました`, small: "8MB にしました", default: "ふつうに戻しました" }[mode];
  const m2 = document.getElementById("ssdPolMsg");
  if (errors.length) setMsg(m2, errors.join(" / "), "err");
  else setMsg(m2, `${done}。それぞれのブラウザーを開き直すと効きます`, "good");
  const running = ssdState.policy.filter((p) => ids.includes(p.id) && p.running).map((p) => p.id);
  if (!errors.length && running.length) await restartBrowsers(running, true);
});
'''
m = re.search(r'  const all = e\.target\.closest\("\[data-pol-all\]"\);.*\n\}\);\n', t, re.S)
if not m:
    sys.exit("click block not found")
t = t[:m.start()] + CLICK + t[m.end():]

# 置き場所の最初の案を読む
t = t.replace('''    ssdState.policy = await invoke("get_cache_policy");''',
              '''    ssdState.policy = await invoke("get_cache_policy");
    if (!ssdState.base) {
      const cur = ssdState.policy.find((p) => p.cache_dir)?.cache_dir;
      // 今の置き場所 (D:\\BrowserCache\\Google Chrome など) があれば、その 1 つ上を案にする
      ssdState.base = cur ? cur.replace(/\\\\[^\\\\]+(\\\\[^\\\\]+)?$/, "") : await invoke("get_cache_base").catch(() => "");
    }''', 1)
if "get_cache_base" not in t:
    sys.exit("loadSsd not patched")
open(p, "w", encoding="utf-8", newline="").write(t.replace("\n", nl))
print("ok")
