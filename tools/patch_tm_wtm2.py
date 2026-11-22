"""index.html: タスク マネージャーの行を詰める・くわしい欄は選んだときだけ・空の結果欄を隠す (一度だけ流す)。"""
import sys

p = r"D:\claude\usb-watch\ui\index.html"
t = open(p, encoding="utf-8").read()
nl = "\r\n" if "\r\n" in t else "\n"
t = t.replace("\r\n", "\n")

OLD = '''      .tm-procs-wrap {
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
'''
NEW = '''      .tm-procs-wrap {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 12px;
        align-items: start;
      }
      .tm-procs-wrap.has-detail {
        grid-template-columns: minmax(0, 1fr) minmax(260px, 320px);
      }
      @media (max-width: 900px) {
        .tm-procs-wrap.has-detail {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .tm-detail-head {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        justify-content: space-between;
      }
      #tmToast:empty {
        display: none;
      }
'''
if OLD not in t:
    sys.exit("procs-wrap css not found")
t = t.replace(OLD, NEW)

OLD2 = '''      .tm-table td {
        padding: 3px 8px;
        white-space: nowrap;
      }'''
NEW2 = '''      .tm-table td {
        padding: 2px 8px;
        line-height: 1.35;
        white-space: nowrap;
        vertical-align: middle;
        border-bottom-color: color-mix(in srgb, var(--line) 55%, transparent);
      }'''
if OLD2 not in t:
    sys.exit("td css not found")
t = t.replace(OLD2, NEW2)
open(p, "w", encoding="utf-8", newline="").write(t.replace("\n", nl))
print("ok")
