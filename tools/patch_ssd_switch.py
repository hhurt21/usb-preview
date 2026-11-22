"""ssd.js: SSD 節約モードのまとめてのスイッチ、ブラウザーごとのオン・オフ、シークが止まる注意書き (一度だけ流す)。"""
import re
import sys

p = r"D:\claude\usb-watch\ui\ssd.js"
t = open(p, encoding="utf-8").read()
nl = "\r\n" if "\r\n" in t else "\n"
t = t.replace("\r\n", "\n")


def rep(old, new):
    global t
    if t.count(old) != 1:
        sys.exit(f"match {t.count(old)}: {old[:60]!r}")
    t = t.replace(old, new)


SEEK_NOTE = ("<b>注意：</b>オンにすると、1 MB を超えるファイルをキャッシュに保存しなくなります。生配信の書き込みは減りますが、"
             "<b>動画を1本の大きなファイルとして少しずつ読むサイトでは、途中（半分くらいなど）から先にシークできなくなることがあります</b>"
             "（実際に起きました）。困ったら、そのブラウザーをオフにして開き直してください。")

# まとめてのスイッチ
m = re.search(r"  const settable = inst\.filter\(\n.*?\n  \);\n  return `\$\{inst\.length \? `<div class=\"row-btns\"><button class=\"primary\" data-pol-all=\"1\".*?</button></div>` : \"\"\}\n", t, re.S)
if not m:
    sys.exit("master block not found")
MASTER = """  const usable = inst.filter((p) => p.state !== "none");
  const onList = usable.filter((p) => p.state === "small");
  const toOn = usable.filter((p) => p.state !== "small");
  const toOff = usable.filter((p) => p.state !== "default");
  let modeWord = "オフ（どのブラウザーもふつうのキャッシュ）";
  if (usable.length && onList.length === usable.length) modeWord = "オン（全部のブラウザーでキャッシュを小さくしている）";
  else if (onList.length) modeWord = `一部オン（${onList.length} / ${usable.length} 個）`;
  const master = usable.length
    ? `<div class="pol pol-master">
        <div><b>SSD 節約モード（まとめて）</b>：<span class="state">${esc(modeWord)}</span></div>
        <div class="row-btns">
          <button class="primary" data-pol-all="1" ${toOn.length ? "" : "disabled"}>全部オンにする（${toOn.length} 個）</button>
          <button data-pol-all="0" ${toOff.length ? "" : "disabled"}>全部オフにする（${toOff.length} 個・元に戻す）</button>
        </div>
        <div class="sub">SEEK_NOTE ブラウザーごとに分けたいときは、下でそれぞれオン・オフできます。</div>
      </div>`
    : "";
  return `${master}
""".replace("SEEK_NOTE", SEEK_NOTE)
t = t[:m.start()] + MASTER + t[m.end():]

# ブラウザーごとのボタンを「オン・オフ」の言葉に
rep('data-small="1" ${!canSet || p.state === "small" ? "disabled" : ""}>キャッシュを小さくする</button>',
    'data-small="1" ${!canSet || p.state === "small" ? "disabled" : ""}>オンにする（小さくする）</button>')
rep('data-small="0" ${!canSet || p.state === "default" ? "disabled" : ""}>元に戻す</button>',
    'data-small="0" ${!canSet || p.state === "default" ? "disabled" : ""}>オフにする（元に戻す）</button>')
rep('  small: "小さくしている",', '  small: "オン（小さくしている）",')
rep('  default: "ブラウザーにまかせている（最初の設定）",', '  default: "オフ（ブラウザーにまかせている・最初の設定）",')
rep('  partial: "一部だけ小さくしている",', '  partial: "一部だけオン",')
# オンのブラウザーには、行の中にも注意を出す
rep('      <div class="sub">${esc(METHOD_WORD[p.method] || "")}</div>',
    '      <div class="sub">${esc(METHOD_WORD[p.method] || "")}</div>\n      ${p.state === "small" || p.state === "partial" ? `<div class="sub warn-note">動画の途中から先にシークできないサイトがあったら、「オフにする」を押して開き直してください。</div>` : ""}')

# 説明の欄 (よくある原因の下) にも注意書き
m = re.search(r"(<dt>ブラウザーで生配信</dt><dd>)(.*?)(</dd>)", t, re.S)
if not m:
    sys.exit("explain row not found")
t = t[:m.end(2)] + "ただし、オンにすると動画を1本の大きなファイルとして読むサイトでは、途中から先にシークできなくなることがあります（下の「困ったとき」）。" + t[m.end(2):]
m = re.search(r"(<dt>ドライバーの不具合</dt>)", t)
if not m:
    sys.exit("driver row not found")
t = t[:m.start()] + "<dt>困ったとき（シークできない）</dt><dd>SSD 節約モードをオンにしてから、一部の動画サイトで半分くらいから先にシークできなくなることがありました。大きな動画ファイルの読んだ所をキャッシュに保存できないためです。そのサイトをよく使うブラウザーだけオフにして、開き直してください（オン・オフはブラウザーごとに選べます）。</dd>\n      " + t[m.start():]
open(p, "w", encoding="utf-8", newline="").write(t.replace("\n", nl))
print("ok")
