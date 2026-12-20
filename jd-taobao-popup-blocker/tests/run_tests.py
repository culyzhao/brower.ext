#!/usr/bin/env python3
"""静态校验 Firefox WebExtension 清单、DNR 规则、CSS、图标，并运行 SpiderMonkey 测试。"""
import hashlib
import json
import os
import subprocess
import sys
import zipfile

ROOT = "/home/culy/dev/webad"
EXT = os.path.join(ROOT, "extension")

errors = []


def check(cond, msg):
    if cond:
        print(f"  [PASS] {msg}")
    else:
        print(f"  [FAIL] {msg}")
        errors.append(msg)


print("=== Static Validation of Firefox Extension ===")

# 1. manifest.json
manifest_path = os.path.join(EXT, "manifest.json")
with open(manifest_path, "r", encoding="utf-8") as f:
    manifest = json.load(f)

check(manifest.get("manifest_version") == 3, "manifest_version === 3")
gecko = manifest.get("browser_specific_settings", {}).get("gecko", {})
check(bool(gecko.get("id")), f"browser_specific_settings.gecko.id present ({gecko.get('id')})")
min_ver = gecko.get("strict_min_version", "")
check(bool(min_ver), f"gecko.strict_min_version present ({min_ver})")
try:
    check(int(min_ver.split(".")[0]) >= 140, f"gecko.strict_min_version >= 140.0 for data_collection_permissions ({min_ver})")
except Exception:
    check(False, f"Invalid gecko.strict_min_version: {min_ver}")

update_url = gecko.get("update_url", "")
check(update_url.startswith("https://"), f"gecko.update_url uses HTTPS ({update_url})")
check(update_url.endswith(".json"), f"gecko.update_url points to JSON update manifest, not .xpi ({update_url})")

dcp = gecko.get("data_collection_permissions", {})
check(
    isinstance(dcp, dict) and dcp.get("required") == ["none"],
    f"gecko.data_collection_permissions.required == ['none'] ({dcp})",
)

# Verify all referenced files exist
referenced = []
for icon_path in manifest.get("icons", {}).values():
    referenced.append(icon_path)
for icon_path in manifest.get("action", {}).get("default_icon", {}).values():
    referenced.append(icon_path)
if manifest.get("action", {}).get("default_popup"):
    referenced.append(manifest["action"]["default_popup"])
for s in manifest.get("background", {}).get("scripts", []):
    referenced.append(s)
for cs in manifest.get("content_scripts", []):
    referenced.extend(cs.get("js", []))
    referenced.extend(cs.get("css", []))
for rr in manifest.get("declarative_net_request", {}).get("rule_resources", []):
    referenced.append(rr["path"])

for rel in sorted(set(referenced)):
    full = os.path.join(EXT, rel)
    check(os.path.isfile(full) and os.path.getsize(full) > 0, f"Referenced file exists & non-empty: {rel}")

# 2. DNR rulesets
seen_rule_ids = set()
for rr in manifest["declarative_net_request"]["rule_resources"]:
    rpath = os.path.join(EXT, rr["path"])
    with open(rpath, "r", encoding="utf-8") as f:
        rules = json.load(f)
    check(isinstance(rules, list) and len(rules) > 0, f"Ruleset {rr['id']} has {len(rules)} rules")
    for r in rules:
        rid = r.get("id")
        check(isinstance(rid, int) and rid > 0 and rid not in seen_rule_ids, f"Unique positive rule id={rid}")
        seen_rule_ids.add(rid)
        check(r.get("action", {}).get("type") == "block", f"Rule {rid} action.type == block")
        cond = r.get("condition", {})
        check(bool(cond.get("urlFilter")), f"Rule {rid} has urlFilter")
        check(bool(cond.get("initiatorDomains")), f"Rule {rid} scoped by initiatorDomains")

# 3. Verify PNG headers on icons
for icon_path in manifest.get("icons", {}).values():
    with open(os.path.join(EXT, icon_path), "rb") as f:
        sig = f.read(8)
    check(sig == b"\x89PNG\r\n\x1a\n", f"Valid PNG signature: {icon_path}")

# 4. Security hygiene check: no innerHTML/eval/Function in extension JS
for dirpath, _, filenames in os.walk(EXT):
    for fn in filenames:
        if fn.endswith(".js"):
            p = os.path.join(dirpath, fn)
            txt = open(p, encoding="utf-8").read()
            check("innerHTML" not in txt, f"No unsafe innerHTML in {os.path.relpath(p, EXT)}")
            check("eval(" not in txt, f"No eval() in {os.path.relpath(p, EXT)}")

# 5. Run SpiderMonkey functional test suite
print("\n=== Running SpiderMonkey (gjs) Functional Tests ===")
res = subprocess.run(["gjs", os.path.join(ROOT, "tests", "run_spidermonkey_tests.js")], capture_output=False)
check(res.returncode == 0, "SpiderMonkey test suite exited with code 0")

# 6. Syntax check popup.js in SpiderMonkey
res2 = subprocess.run(
    ["gjs", "-c", f"const GLib = imports.gi.GLib; const [, b] = GLib.file_get_contents('{EXT}/popup/popup.js'); new Function(new TextDecoder().decode(b)); print('popup.js syntax OK');"],
    capture_output=False,
)
check(res2.returncode == 0, "popup.js SpiderMonkey syntax check passed")

# 7. Self-distribution artifact check: dist/jd-taobao-popup-blocker.xpi & dist/updates.json
print("\n=== Self-Distribution XPI & updates.json Validation ===")
xpi_path = os.path.join(ROOT, "dist", "jd-taobao-popup-blocker.xpi")
updates_path = os.path.join(ROOT, "dist", "updates.json")
check(os.path.isfile(xpi_path), "dist/jd-taobao-popup-blocker.xpi exists")
check(os.path.isfile(updates_path), "dist/updates.json exists")

if os.path.isfile(xpi_path) and os.path.isfile(updates_path):
    with zipfile.ZipFile(xpi_path, "r") as zf:
        names = zf.namelist()
        check("manifest.json" in names, "manifest.json is at XPI archive root")
        check(zf.testzip() is None, "XPI ZIP CRC integrity OK")
        check(all(not n.startswith("/") and "\\" not in n for n in names), "XPI paths are clean relative POSIX paths")

    actual_sha256 = hashlib.sha256(open(xpi_path, "rb").read()).hexdigest()
    with open(updates_path, "r", encoding="utf-8") as f:
        upd = json.load(f)
    addon_id = gecko.get("id")
    updates_list = upd.get("addons", {}).get(addon_id, {}).get("updates", [])
    check(isinstance(updates_list, list) and len(updates_list) >= 1, f"updates.json contains updates entry for {addon_id}")
    if updates_list:
        u0 = updates_list[0]
        check(u0.get("version") == manifest.get("version"), f"updates.json version matches manifest ({u0.get('version')})")
        link = u0.get("update_link", "")
        check(link.startswith(("http://", "https://")) and link.endswith(".xpi"), f"updates.json update_link points to .xpi ({link})")
        uhash = u0.get("update_hash", "")
        check(uhash == f"sha256:{actual_sha256}", f"updates.json update_hash matches XPI sha256 ({uhash[:24]}...)")
        if link.startswith("http://"):
            check(uhash.startswith("sha256:"), "HTTP update_link has mandatory sha256 update_hash")

# 8. Chrome / Edge (Chromium MV3) package validation
print("\n=== Chrome / Edge MV3 Package Validation ===")
ce_dir = os.path.join(ROOT, "dist", "chrome-edge")
ce_zip = os.path.join(ROOT, "dist", "jd-taobao-popup-blocker-chrome-edge.zip")
ce_manifest_path = os.path.join(ce_dir, "manifest.json")

check(os.path.isdir(ce_dir), "dist/chrome-edge/ unpacked directory exists")
check(os.path.isfile(ce_zip), "dist/jd-taobao-popup-blocker-chrome-edge.zip exists")
check(os.path.isfile(ce_manifest_path), "dist/chrome-edge/manifest.json exists")

if os.path.isfile(ce_manifest_path):
    with open(ce_manifest_path, "r", encoding="utf-8") as f:
        cm = json.load(f)
    check(cm.get("manifest_version") == 3, "Chrome/Edge manifest_version === 3")
    check("browser_specific_settings" not in cm, "Chrome/Edge manifest omits Firefox-only browser_specific_settings")
    check(
        cm.get("background", {}).get("service_worker") == "background/service-worker.js",
        "Chrome/Edge background.service_worker configured",
    )
    check("scripts" not in cm.get("background", {}), "Chrome/Edge background omits Firefox-only scripts array")
    check(int(cm.get("minimum_chrome_version", "0")) >= 111, f"minimum_chrome_version >= 111 ({cm.get('minimum_chrome_version')})")

    for sz in ("16", "32", "48", "128"):
        ip = cm.get("icons", {}).get(sz)
        full_ip = os.path.join(ce_dir, ip) if ip else ""
        check(bool(ip) and os.path.isfile(full_ip), f"Chrome/Edge icon {sz}px exists: {ip}")
        if os.path.isfile(full_ip):
            with open(full_ip, "rb") as f:
                check(f.read(8) == b"\x89PNG\r\n\x1a\n", f"Chrome/Edge icon {sz}px valid PNG")

    ce_refs = []
    ce_refs.append(cm["background"]["service_worker"])
    ce_refs.append(cm["action"]["default_popup"])
    for cs in cm.get("content_scripts", []):
        ce_refs.extend(cs.get("js", []))
        ce_refs.extend(cs.get("css", []))
    for rr in cm.get("declarative_net_request", {}).get("rule_resources", []):
        ce_refs.append(rr["path"])
    for rel in sorted(set(ce_refs)):
        check(os.path.isfile(os.path.join(ce_dir, rel)), f"Chrome/Edge referenced file exists: {rel}")

if os.path.isfile(ce_zip):
    with zipfile.ZipFile(ce_zip, "r") as zf:
        znames = zf.namelist()
        check("manifest.json" in znames, "Chrome/Edge ZIP has manifest.json at root")
        check(zf.testzip() is None, "Chrome/Edge ZIP CRC integrity OK")
        check("manifest.chromium.json" not in znames, "Chrome/Edge ZIP excludes temporary manifest.chromium.json")

if errors:
    print(f"\nFAILED with {len(errors)} error(s):")
    for e in errors:
        print(" -", e)
    sys.exit(1)
else:
    print("\nALL TESTS PASSED!")
