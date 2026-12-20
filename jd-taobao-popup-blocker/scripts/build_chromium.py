#!/usr/bin/env python3
"""构建适用于 Chrome 与 Microsoft Edge (Chromium MV3) 的扩展目录与 .zip 发行包。

产物：
  1. dist/chrome-edge/ — 解压即用目录（可在 chrome://extensions 或 edge://extensions 开启开发者模式后「加载已解压的扩展程序」）
  2. dist/jd-taobao-popup-blocker-chrome-edge.zip — 符合 Chrome Web Store 与 Edge Add-ons 规范的标准上传包
"""
import hashlib
import json
import os
import shutil
import zipfile

ROOT = "/home/culy/dev/webad"
EXT_DIR = os.path.join(ROOT, "extension")
DIST_DIR = os.path.join(ROOT, "dist")
OUT_DIR = os.path.join(DIST_DIR, "chrome-edge")
OUT_ZIP = os.path.join(DIST_DIR, "jd-taobao-popup-blocker-chrome-edge.zip")

CHROMIUM_MANIFEST = os.path.join(EXT_DIR, "manifest.chromium.json")
EXCLUDE_REL = {
    "manifest.json",
    "manifest.chromium.json",
    "icons/icon-96.png",
}


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_chromium():
    if os.path.exists(OUT_DIR):
        shutil.rmtree(OUT_DIR)
    os.makedirs(OUT_DIR, exist_ok=True)

    # 1. 复制 Chromium manifest.json
    with open(CHROMIUM_MANIFEST, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")

    # 2. 复制其余共享资源
    for dirpath, dirnames, filenames in os.walk(EXT_DIR):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        for fn in sorted(filenames):
            if fn.startswith("."):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, EXT_DIR).replace(os.sep, "/")
            if rel in EXCLUDE_REL:
                continue
            dst = os.path.join(OUT_DIR, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(full, dst)

    # 3. 打包标准 .zip
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for dirpath, dirnames, filenames in os.walk(OUT_DIR):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for fn in sorted(filenames):
                if fn.startswith("."):
                    continue
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, OUT_DIR).replace(os.sep, "/")
                zi = zipfile.ZipInfo(rel)
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.external_attr = 0o100644 << 16
                with open(full, "rb") as f:
                    zf.writestr(zi, f.read())

    with zipfile.ZipFile(OUT_ZIP, "r") as zf:
        names = sorted(zf.namelist())
        assert "manifest.json" in names, "manifest.json must be at ZIP root"
        assert zf.testzip() is None, "Corrupted ZIP entry"

    print(f"Built Chrome/Edge unpacked dir : {OUT_DIR}")
    print(f"Built Chrome/Edge ZIP package  : {OUT_ZIP} ({os.path.getsize(OUT_ZIP)} bytes, {len(names)} files)")
    print(f"ZIP sha256                     : {sha256_file(OUT_ZIP)}")
    for n in names:
        print("  -", n)


if __name__ == "__main__":
    build_chromium()
