#!/usr/bin/env python3
"""将 extension/ 打包为符合 Mozilla 自打包 (Self-Distribution) 规范的 .xpi 与 updates.json。

用法:
  1. 常规构建未签名 .xpi 并生成对应 updates.json:
       python3 scripts/build_xpi.py
  2. 在 AMO 完成“自行分发 (On your own)”签名后，用已签名 .xpi 刷新 updates.json 的 sha256 哈希:
       python3 scripts/build_xpi.py --signed-xpi /path/to/signed.xpi
"""
import argparse
import hashlib
import json
import os
import zipfile

ROOT = "/home/culy/dev/webad"
EXT_DIR = os.path.join(ROOT, "extension")
DIST_DIR = os.path.join(ROOT, "dist")
OUT_XPI = os.path.join(DIST_DIR, "jd-taobao-popup-blocker.xpi")
OUT_UPDATES = os.path.join(DIST_DIR, "updates.json")
DEFAULT_UPDATE_LINK = "https://github.com/culyzhao/net.zcat/raw/refs/heads/master/firefox/jd-taobao-popup-blocker.xpi"


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_xpi(out_path: str) -> list[str]:
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for dirpath, dirnames, filenames in os.walk(EXT_DIR):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for fn in sorted(filenames):
                if fn.startswith(".") or fn == "manifest.chromium.json":
                    continue
                full = os.path.join(dirpath, fn)
                rel = os.path.relpath(full, EXT_DIR).replace(os.sep, "/")
                zi = zipfile.ZipInfo(rel)
                zi.compress_type = zipfile.ZIP_DEFLATED
                # 统一标准只读文件权限 (0644) 避免打包环境差异
                zi.external_attr = 0o100644 << 16
                with open(full, "rb") as f:
                    zf.writestr(zi, f.read())

    with zipfile.ZipFile(out_path, "r") as zf:
        names = sorted(zf.namelist())
        assert "manifest.json" in names, "manifest.json must be at XPI root"
        bad = zf.testzip()
        assert bad is None, f"Corrupted entry in XPI: {bad}"
        return names


def write_updates_json(manifest: dict, xpi_path: str, update_link: str, out_path: str) -> dict:
    gecko = manifest["browser_specific_settings"]["gecko"]
    addon_id = gecko["id"]
    version = manifest["version"]
    min_ver = gecko.get("strict_min_version", "140.0")
    digest = sha256_file(xpi_path)

    update_entry = {
        "version": version,
        "update_link": update_link,
        "update_hash": f"sha256:{digest}",
        "applications": {
            "gecko": {
                "strict_min_version": min_ver
            }
        }
    }

    payload = {
        "addons": {
            addon_id: {
                "updates": [update_entry]
            }
        }
    }

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    return payload


def main():
    parser = argparse.ArgumentParser(description="Build Firefox self-distributed XPI and updates.json")
    parser.add_argument("--signed-xpi", help="Path to AMO-signed .xpi to compute update_hash for updates.json")
    parser.add_argument("--update-link", default=DEFAULT_UPDATE_LINK, help="Public URL to the hosted .xpi")
    args = parser.parse_args()

    with open(os.path.join(EXT_DIR, "manifest.json"), "r", encoding="utf-8") as f:
        manifest = json.load(f)

    if args.signed_xpi:
        if not os.path.isfile(args.signed_xpi):
            raise SystemExit(f"Signed XPI not found: {args.signed_xpi}")
        target_xpi = args.signed_xpi
        print(f"Refreshing updates.json from signed XPI: {target_xpi}")
    else:
        names = build_xpi(OUT_XPI)
        target_xpi = OUT_XPI
        print(f"Built {OUT_XPI} ({os.path.getsize(OUT_XPI)} bytes), {len(names)} files:")
        for n in names:
            print("  -", n)

    payload = write_updates_json(manifest, target_xpi, args.update_link, OUT_UPDATES)
    addon_id = manifest["browser_specific_settings"]["gecko"]["id"]
    entry = payload["addons"][addon_id]["updates"][0]
    print(f"\nGenerated {OUT_UPDATES}:")
    print(f"  addon_id    : {addon_id}")
    print(f"  version     : {entry['version']}")
    print(f"  update_url  : {manifest['browser_specific_settings']['gecko']['update_url']}")
    print(f"  update_link : {entry['update_link']}")
    print(f"  update_hash : {entry['update_hash']}")


if __name__ == "__main__":
    main()
