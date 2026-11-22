"""「キャッシュの置き場所を変える」が本当に効くか試す (test_browser_cache.py の道具を使う)。
試験用の一時プロファイルでブラウザーを窓なしで開き、3 MB のファイルが指定したフォルダーにキャッシュされるかを見る。
ポリシーは試験のあいだだけ書き換え、終わったら元の値 (DiskCacheSize と DiskCacheDir の両方) に戻す。
"""
import os
import shutil
import sys
import tempfile
import winreg

sys.path.insert(0, os.path.dirname(__file__))
import test_browser_cache as t  # noqa: E402


class TempDirPolicy:
    def __init__(self, key, folder):
        self.key, self.folder, self.saved = key, folder, {}

    def __enter__(self):
        k = winreg.CreateKey(winreg.HKEY_CURRENT_USER, self.key)
        for name in ("DiskCacheSize", "DiskCacheDir"):
            try:
                self.saved[name] = winreg.QueryValueEx(k, name)
            except FileNotFoundError:
                pass
        try:
            winreg.DeleteValue(k, "DiskCacheSize")
        except FileNotFoundError:
            pass
        winreg.SetValueEx(k, "DiskCacheDir", 0, winreg.REG_SZ, self.folder)
        winreg.CloseKey(k)

    def __exit__(self, *a):
        k = winreg.OpenKey(winreg.HKEY_CURRENT_USER, self.key, 0, winreg.KEY_ALL_ACCESS)
        for name in ("DiskCacheSize", "DiskCacheDir"):
            try:
                winreg.DeleteValue(k, name)
            except FileNotFoundError:
                pass
            if name in self.saved:
                v, typ = self.saved[name]
                winreg.SetValueEx(k, name, 0, typ, v)
        winreg.CloseKey(k)


def main():
    srv, url = t.serve()
    mb = lambda n: f"{n / 1024 / 1024:.1f} MB"
    for name, exe, key in t.CHROMIUMS:
        if not exe:
            continue
        target = tempfile.mkdtemp(prefix="cachedir_")
        try:
            with TempDirPolicy(key, target):
                in_profile = t.chromium_test(exe, url)  # 一時プロファイルの Cache の中
            in_target = t.largest_file(target)
            print(f"{name}: 指定したフォルダーに {mb(in_target)} / プロファイルの中に {mb(in_profile)}")
        finally:
            shutil.rmtree(target, ignore_errors=True)
    ff = t.first(r"C:\Program Files\Mozilla Firefox\firefox.exe")
    if ff:
        target = tempfile.mkdtemp(prefix="cachedir_ff_")
        try:
            prefs = 'user_pref("browser.cache.disk.parent_directory", "%s");\n' % target.replace("\\", "\\\\")
            d = tempfile.mkdtemp(prefix="cachetest_ff_")
            with open(os.path.join(d, "user.js"), "w", encoding="utf-8") as f:
                f.write(prefs)
            t.run([ff, "-headless", "-no-remote", "-profile", d, url], wait=10)
            print(f"Firefox: 指定したフォルダーに {mb(t.largest_file(target))} / プロファイルの中に {mb(t.largest_file(os.path.join(d, 'cache2')))}")
            shutil.rmtree(d, ignore_errors=True)
        finally:
            shutil.rmtree(target, ignore_errors=True)
    srv.shutdown()


if __name__ == "__main__":
    main()
