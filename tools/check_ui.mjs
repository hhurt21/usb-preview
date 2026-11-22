// 画面の JavaScript を、ブラウザーと同じ「ふつうのスクリプト」として読めるか確かめる。
// node --check はモジュール扱いになることがあり、処理の外の await などを見逃すため。
// 使い方: node tools/check_ui.mjs
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";

const dir = new URL("../ui/", import.meta.url);
let bad = 0;
for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
  try {
    new vm.Script(readFileSync(new URL(f, dir), "utf8"), { filename: f });
    console.log(`ok   ${f}`);
  } catch (e) {
    bad++;
    console.log(`NG   ${f}: ${e.message}`);
  }
}
// index.html の中の <script> も
const html = readFileSync(new URL("index.html", dir), "utf8");
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
  (m) => m[1],
);
inline.forEach((code, i) => {
  try {
    new vm.Script(code, { filename: `index.html#${i}` });
    console.log(`ok   index.html の script ${i + 1}`);
  } catch (e) {
    bad++;
    console.log(`NG   index.html の script ${i + 1}: ${e.message}`);
  }
});
process.exit(bad ? 1 : 0);
