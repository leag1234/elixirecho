#!/usr/bin/env python3
"""Security audit run before every public release (deploy-site.sh and publish-app.sh call it).

    python3 tools/audit.py            # everything; exits 1 if anything blocks the release
    python3 tools/audit.py --offline  # no network: skips the npm and OSV checks (never for a release)

1. Libraries (web/app/vendor): every file is listed in VENDOR.json with its hash, nothing more, nothing
   less; each one is byte for byte the file of the published npm package (tarball downloaded again,
   checked against the registry's integrity hash).
2. Known vulnerabilities: each library and version is looked up in OSV.dev (CVE, GitHub advisories).
   Only package names and versions are sent. A finding blocks the release unless tools/audit-accepted.json
   names it with a reason. A newer version is reported, without blocking.
3. Web code: no HTML built from strings outside the lines marked "audit-ok", no eval, no plain http://,
   every window.open() cut from its opener, and a strict Content-Security-Policy.
4. Android: no backup, no cleartext traffic, the expected permissions and exported components only, the
   WebView kept to Echo's site, debugging only in debug builds, the update checked by its hash.
5. Secrets: no private key, signing key or test identity in what is published (web/).

Writes docs/audit/<seq>.md (seq: the manifest's) and prints a summary.
"""
import base64, hashlib, io, json, os, re, sys, tarfile, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
APP = os.path.join(WEB, "app")
VENDOR = os.path.join(APP, "vendor")
ANDROID = os.path.join(ROOT, "android")
OFFLINE = "--offline" in sys.argv

blocking, warnings, passed = [], [], []
def fail(area, what): blocking.append((area, what))
def warn(area, what): warnings.append((area, what))
def ok(area, what): passed.append((area, what))

def get(url, data=None):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": "echo-audit", **({"Content-Type": "application/json"} if data else {})})
    return urllib.request.urlopen(req, timeout=60).read()

def sha256(b): return hashlib.sha256(b).hexdigest()
def read(p, mode="r"): return open(p, mode).read() if mode == "rb" else open(p, encoding="utf-8").read()

# --- 1. Libraries ---------------------------------------------------------------------------------
inv = json.loads(read(os.path.join(VENDOR, "VENDOR.json")))
listed = {}
for p in inv["packages"]:
    for f, h in p["files"].items(): listed[f] = (p, h)
present = set()
for r, _, fs in os.walk(VENDOR):
    for f in fs:
        rel = os.path.relpath(os.path.join(r, f), VENDOR)
        if rel != "VENDOR.json": present.add(rel)
extra, missing = sorted(present - set(listed)), sorted(set(listed) - present)
changed = sorted(f for f in present & set(listed) if sha256(read(os.path.join(VENDOR, f), "rb")) != listed[f][1])
for f in extra: fail("libraries", f"`vendor/{f}` is not in VENDOR.json")
for f in missing: fail("libraries", f"`vendor/{f}` is in VENDOR.json but missing")
for f in changed: fail("libraries", f"`vendor/{f}` differs from the hash in VENDOR.json")
if not (extra or missing or changed): ok("libraries", f"{len(present)} files in vendor/, each listed in VENDOR.json with its hash")

if not OFFLINE:
    for p in inv["packages"]:
        label = f"{p['name']} {p['version']}"
        try:
            meta = json.loads(get(f"https://registry.npmjs.org/{p['name'].replace('/', '%2f')}"))
            dist = meta["versions"][p["version"]]["dist"]
            tb = get(dist["tarball"])
            algo, want = dist["integrity"].split("-", 1)
            if dist["integrity"] != p["integrity"] or base64.b64encode(hashlib.new(algo, tb).digest()).decode() != want:
                fail("libraries", f"{label}: the npm package does not match its integrity hash"); continue
            theirs = {}
            with tarfile.open(fileobj=io.BytesIO(tb)) as t:
                for m in t.getmembers():
                    if m.isfile(): theirs.setdefault(sha256(t.extractfile(m).read()), []).append(m.name.split("/", 1)[1])
            bad = []
            for f, h in p["files"].items():
                rel = os.path.relpath(f, p["name"]) if f.startswith(p["name"] + "/") else f
                src = p.get("from", {}).get(f, rel)
                if not any(x == src or x.endswith("/" + src) for x in theirs.get(h, [])): bad.append(f)
            if bad: fail("libraries", f"{label}: {len(bad)} file(s) differ from the published package, e.g. `{bad[0]}`")
            else: ok("libraries", f"{label}: identical to the published npm package ({len(p['files'])} files)")
            latest = meta.get("dist-tags", {}).get("latest")
            if latest and latest != p["version"]: warn("libraries", f"{label}: version {latest} is published (read its changelog before updating)")
        except Exception as e:
            fail("libraries", f"{label}: could not be checked against npm ({e})")

# --- 2. Known vulnerabilities (OSV.dev) -------------------------------------------------------------
accepted = {}
acc_path = os.path.join(ROOT, "tools", "audit-accepted.json")
if os.path.exists(acc_path): accepted = json.loads(read(acc_path))
if not OFFLINE:
    try:
        q = {"queries": [{"package": {"ecosystem": "npm", "name": p["name"]}, "version": p["version"]} for p in inv["packages"]]}
        res = json.loads(get("https://api.osv.dev/v1/querybatch", json.dumps(q).encode()))["results"]
        found = 0
        for p, r in zip(inv["packages"], res):
            for v in r.get("vulns", []) or []:
                found += 1
                vid = v["id"]
                try: summary = json.loads(get(f"https://api.osv.dev/v1/vulns/{vid}")).get("summary", "")
                except Exception: summary = ""
                if vid in accepted: warn("vulnerabilities", f"{p['name']} {p['version']}: {vid} {summary} (accepted: {accepted[vid]})")
                else: fail("vulnerabilities", f"{p['name']} {p['version']}: {vid} {summary}")
        if not found: ok("vulnerabilities", f"OSV.dev: no known vulnerability in the {len(inv['packages'])} libraries and versions")
    except Exception as e:
        fail("vulnerabilities", f"OSV.dev could not be reached ({e}): known vulnerabilities not checked")
else:
    warn("vulnerabilities", "offline: npm and OSV.dev not checked")

# --- 3. Web code ------------------------------------------------------------------------------------
main_java_src = read(os.path.join(ANDROID, "src", "io", "github", "leag1234", "echo", "MainActivity.java"))
code = {os.path.relpath(p, APP): read(p) for p in
        [os.path.join(APP, f) for f in ("boot.js", "sw.js", "theme.js")] +
        [os.path.join(r, f) for r, _, fs in os.walk(os.path.join(APP, "src")) for f in fs if f.endswith(".js")]}
rules = [
    (r"\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write", "HTML built from a string"),
    (r"\beval\s*\(|new\s+Function\s*\(|setTimeout\s*\(\s*[\"'`]", "code run from a string"),
    (r"http://(?!127\.0\.0\.1|localhost|www\.w3\.org)", "plain http:// address"),
    (r"\.postMessage\([^)]*,\s*[\"']\*[\"']", "postMessage to any origin"),
]
hits = 0
for f, src in code.items():
    for n, line in enumerate(src.splitlines(), 1):
        if "audit-ok" in line: continue
        for rx, what in rules:
            if re.search(rx, line): fail("web code", f"`{f}:{n}`: {what}"); hits += 1
        near = "\n".join(src.splitlines()[n - 1:n + 2])
        if "window.open(" in line and "noopener" not in line and not re.search(r"opener\s*=\s*null", near):
            fail("web code", f"`{f}:{n}`: window.open() keeps its opener (the page opened could redirect Echo)"); hits += 1
if not hits: ok("web code", f"{len(code)} files: no HTML from strings, no eval, no http://, window.open() cut from its opener")

# Tor mode: ordinary relays only when every request of the page goes through Tor (the Android app, which
# says so only once its proxy is set); never a conversation of the other network on the same connection.
proto_src = code.get("src/proto.js", "")
boot_src = code.get("boot.js", "")
tor_rules = [
    ("this.tor && !this.torProxied ? new Set(ONION_RELAYS)" in proto_src
     and "this.torProxied = this.tor && globalThis.OC_TOR_PROXIED === true;" in proto_src
     and 'A.torState() === "proxied"' in boot_src and 'EchoTor.proxied() ? "proxied"' in main_java_src,
     "Tor mode: ordinary relays only once every request goes through Tor (the app's proxy set), else onion relays only"),
    ("this.offNetEvent(evt) ? Promise.resolve([])" in proto_src and "this.convs.filter((c) => this.onNet(c))" in proto_src,
     "a conversation of the other network (Tor or not) is neither watched nor written to"),
]
for cond, what in tor_rules: (ok if cond else fail)("web code", what)

# Groups: one device changes a group (its admin); a hand-over is a certified commit everyone applies.
admin_rules = [
    ('a.kind === "commit" && a.senderLeafIndex === admin ? "accept" : "reject"' in proto_src
     and 'if (!this.isAdmin(conv)) throw new Error("only the group\'s admin changes the group");' in proto_src,
     "groups: commits accepted from the group's admin only, and only the admin's app commits"),
    ('"admin", `${gid}|${x.k}`, x.s' in proto_src and 'unseal(await this.ctlSecret(before), "admin", td.decode(aad))' in proto_src,
     "groups: a hand-over is certified by the old admin and sealed in the commit (relays see nothing)"),
]
for cond, what in admin_rules: (ok if cond else fail)("web code", what)

html = read(os.path.join(APP, "index.html"))
m = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', html)
if not m: fail("web code", "index.html has no Content-Security-Policy")
else:
    csp = {d.split()[0]: d.split()[1:] for d in (x.strip() for x in m.group(1).split(";")) if d}
    probs = []
    if csp.get("default-src") != ["'none'"]: probs.append("default-src is not 'none'")
    for d in ("script-src", "style-src", "connect-src", "img-src", "worker-src"):
        for s in csp.get(d, []):
            if s in ("'unsafe-inline'", "'unsafe-eval'", "*", "data:" if d == "script-src" else "", "blob:" if d in ("script-src", "connect-src") else "", "http:", "https:"):
                if s: probs.append(f"{d} allows {s}")
    for d, want in (("base-uri", ["'none'"]), ("form-action", ["'none'"])):
        if csp.get(d) != want: probs.append(f"{d} is not 'none'")
    if "object-src" in csp or "frame-src" in csp: probs.append("object-src or frame-src opened")
    for p_ in probs: fail("web code", f"Content-Security-Policy: {p_}")
    if not probs: ok("web code", "Content-Security-Policy: nothing by default, scripts from the site only (no inline, no eval), no frames, no forms")

# --- 4. Android -------------------------------------------------------------------------------------
man = read(os.path.join(ANDROID, "AndroidManifest.xml"))
java = {f: read(os.path.join(r, f)) for r, _, fs in os.walk(os.path.join(ANDROID, "src")) for f in fs if f.endswith(".java")}
main = java.get("MainActivity.java", "")
client = java.get("EchoWebViewClient.java", "")
bg = java.get("BgPage.java", "")
EXPECTED_PERMS = {"INTERNET", "READ_CONTACTS", "CAMERA", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "ACCESS_COARSE_LOCATION",
                  "ACCESS_FINE_LOCATION", "VIBRATE", "POST_NOTIFICATIONS", "REQUEST_INSTALL_PACKAGES",
                  "UPDATE_PACKAGES_WITHOUT_USER_ACTION", "USE_FULL_SCREEN_INTENT", "FOREGROUND_SERVICE",
                  "FOREGROUND_SERVICE_MICROPHONE", "FOREGROUND_SERVICE_CAMERA",
                  "ACCESS_NETWORK_STATE", "RECEIVE_BOOT_COMPLETED",  # the periodic check (CheckJob) waits for a network and survives a reboot
                  # Offline mode (experimental, off by default): asked only when the user turns it on.
                  # BLUETOOTH and BLUETOOTH_ADMIN are capped at Android 11 (maxSdkVersion 30): unused on Android 14+.
                  "BLUETOOTH_SCAN", "BLUETOOTH_ADVERTISE", "BLUETOOTH_CONNECT", "BLUETOOTH", "BLUETOOTH_ADMIN",
                  "FOREGROUND_SERVICE_CONNECTED_DEVICE",
                  "WAKE_LOCK"}  # voice calls: the proximity sensor turns the screen off at the ear (no CPU wake lock)
EXPECTED_EXPORTED = {".MainActivity", ".PushReceiver", ".RaiseService"}  # launcher and Echo links; UnifiedPush
perms = set(re.findall(r'uses-permission android:name="android\.permission\.([A-Z_]+)"', man))
for x in sorted(perms - EXPECTED_PERMS): fail("android", f"new permission {x} (add it to EXPECTED_PERMS once reviewed)")
exported = set(re.findall(r'android:name="([.\w]+)"[^>]*android:exported="true"', man))
for x in sorted(exported - EXPECTED_EXPORTED): fail("android", f"component {x} is exported (reachable by other apps)")
checks = [
    ('android:allowBackup="false"' in man, "no backup of the app's data (keys) by Android"),
    ('android:usesCleartextTraffic="true"' not in man, "no cleartext (http) traffic"),
    ("setAllowFileAccess(false)" in main and "setAllowContentAccess(false)" in main, "the WebView reads no files and no content URIs"),
    ("MIXED_CONTENT_NEVER_ALLOW" in main and "MIXED_CONTENT_ALWAYS_ALLOW" not in main and "MIXED_CONTENT_COMPATIBILITY_MODE" not in main, "no mixed content"),
    ('matches("[a-z2-7]{56}\\\\.onion")' in java.get("OnionSocket.java", "") and "Proxy.Type.SOCKS" in java.get("OnionSocket.java", "") and "EchoTor.socksPort()" in main,
     "connections to onion relays (Tor mode) only to onion addresses, only through Tor"),
    ("setAllowUniversalAccessFromFileURLs(true)" not in main and "setAllowFileAccessFromFileURLs(true)" not in main, "no file:// access across origins"),
    (re.search(r"FLAG_DEBUGGABLE\)\s*!=\s*0\)\s*WebView\.setWebContentsDebuggingEnabled\(true\)", main) is not None and main.count("setWebContentsDebuggingEnabled") == 1,
     "WebView debugging in debug builds only"),
    ("shouldOverrideUrlLoading" in client and "MainActivity.HOST.equals(u.getHost())) return false;" in client
     and "new EchoWebViewClient(" in main and "new EchoWebViewClient(" in bg
     and all("setWebViewClient(" not in src or "new EchoWebViewClient(" in src for src in java.values()),
     "the WebView stays on Echo's site (other links go to the browser)"),
    (all(x in bg for x in ("setAllowFileAccess(false)", "setAllowContentAccess(false)", "MIXED_CONTENT_NEVER_ALLOW", "setGeolocationEnabled(false)"))
     and "WebChromeClient" not in bg and "setWebContentsDebuggingEnabled" not in bg,
     "the background page (notifications) has the same limits: no files, no mixed content, no location, no camera or microphone"),
    ("onPermissionRequest" in main and "request.deny()" in main, "camera and microphone only for Echo's site"),
    (all("onReceivedSslError" not in src for src in java.values()), "certificate errors are never ignored"),
    ("MessageDigest" in java.get("Updater.java", "") and "hash differs" in java.get("Updater.java", ""), "an update is installed only if its hash matches"),
    ('equals(p.getString("token"' in java.get("PushReceiver.java", ""), "push broadcasts only for Echo's own registration token"),
    ("i.setSelector(null)" in main and "OUTSIDE.contains(" in main, "links opened outside: allowed schemes only, never a named component"),
    ("isEchoLink(u.toString())" in main, "only Echo links are taken from the intents that open the app"),
    ('HOST.equals(Uri.parse(origin).getHost())' in main, "location only for Echo's own page (exact host)"),
    ('if (!approved(c, l.optString("sha256"))) return "not signed";' in java.get("Updater.java", "") and "approved(c, new JSONObject" in java.get("Updater.java", "")
     and "updateSigned(info.latest)" in read(os.path.join(WEB, "app", "src", "main.js")) and "update-key.js sign" in read(os.path.join(ROOT, "tools", "build-site.sh")),
     "updates installed only if android.json is signed by Echo's post-quantum update key (ML-DSA-87), on top of Android's signature"),
]
for good, what in checks: (ok if good else fail)("android", what)
if not (perms - EXPECTED_PERMS) and not (exported - EXPECTED_EXPORTED):
    ok("android", f"{len(perms)} permissions and {len(exported)} exported components, as expected")

# --- libraries inside the Android app (android/libs): each file as recorded, and as published ------------
import zipfile
LIBS = os.path.join(ROOT, "android", "libs")
try:
    libs = json.load(open(os.path.join(LIBS, "LIBS.json")))["libs"]
except Exception as e:
    libs = {}; fail("android libraries", f"android/libs/LIBS.json unreadable ({e})")
for name, l in libs.items():
    bad = [f for f, h in l["files"].items() if not os.path.exists(os.path.join(LIBS, name, f)) or hashlib.sha256(read(os.path.join(LIBS, name, f), "rb")).hexdigest() != h]
    if bad: fail("android libraries", f"{name}: `{bad[0]}` differs from LIBS.json")
    else: ok("android libraries", f"{name} {l['version']}: {len(l['files'])} file(s) as recorded in LIBS.json")
    if not OFFLINE:
        try:
            aar = urllib.request.urlopen(urllib.request.Request(l["aar"], headers={"User-Agent": "echo-audit"}), timeout=120).read()
            want = l.get("aarSha512") or l.get("aarSha256")
            got = hashlib.sha512(aar).hexdigest() if l.get("aarSha512") else hashlib.sha256(aar).hexdigest()
            if got != want: fail("android libraries", f"{name}: the published package no longer matches LIBS.json"); continue
            z = zipfile.ZipFile(io.BytesIO(aar))
            diff = [f for f, h in l["files"].items() if hashlib.sha256(z.read(f)).hexdigest() != h]
            if diff: fail("android libraries", f"{name}: `{diff[0]}` is not the published package's")
            else: ok("android libraries", f"{name}: identical to the published package ({l['aar'].split('/')[2]})")
        except Exception as e:
            fail("android libraries", f"{name}: could not be checked against the published package ({e})")
# The compile-time stand-in of TorService must keep the real class's constants (javac copies them).
try:
    real = zipfile.ZipFile(os.path.join(LIBS, "tor-android", "classes.jar")).read("org/torproject/jni/TorService.class")
    stub = read(os.path.join(LIBS, "tor-android", "compile-stub", "org", "torproject", "jni", "TorService.java"))
    consts = re.findall(r'public static final String \w+ = "([^"]+)";', stub)
    missing = [c for c in consts if c.encode() not in real]
    if missing or not consts: fail("android libraries", f"TorService stand-in: constant `{(missing or ['?'])[0]}` not in the real class")
    else: ok("android libraries", f"TorService stand-in: its {len(consts)} constants are the real class's")
except Exception as e:
    fail("android libraries", f"TorService stand-in not checked ({e})")

# --- the live site: headers the page cannot set itself (a warning: the server is configured by hand) ---
if not OFFLINE:
    try:
        req = urllib.request.Request("https://elixirecho.org/app/", method="HEAD", headers={"User-Agent": "echo-audit"})
        hdr = {k.lower(): v for k, v in urllib.request.urlopen(req, timeout=30).headers.items()}
        if "frame-ancestors 'none'" in hdr.get("content-security-policy", "") or hdr.get("x-frame-options", "").upper() == "DENY":
            ok("site", "elixirecho.org cannot be shown inside another site's frame")
        else:
            warn("site", "elixirecho.org can be framed by another site: add the frame-ancestors header (tools/server/elixirecho.org.nginx)")
    except Exception as e:
        warn("site", f"elixirecho.org headers not checked ({e})")

# --- the STUN servers calls draw from: each must still answer (a warning: calls use two at random) ---
if not OFFLINE:
    import socket, struct
    pool = re.findall(r'"stun:([a-z0-9.-]+):(\d+)"', read(os.path.join(WEB, "app", "src", "call.js")))
    dead = []
    for host, port in pool:
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); sock.settimeout(3)
            tid = os.urandom(12)
            sock.sendto(struct.pack("!HHI", 1, 0, 0x2112A442) + tid, (host, int(port)))
            data = sock.recv(2048)
            if data[:2] != b"\x01\x01" or data[8:20] != tid: dead.append(host)
        except Exception: dead.append(host)
    for h in dead: warn("calls", f"STUN server {h} does not answer: remove it from STUN_POOL (web/app/src/call.js)")
    if pool and not dead: ok("calls", f"the {len(pool)} STUN servers calls draw from all answer")
    if len(pool) - len(dead) < 4: fail("calls", "fewer than 4 STUN servers answer: calls would often fail to connect")

# --- 5. Secrets -------------------------------------------------------------------------------------
SECRET = re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----|\bnsec1[02-9ac-hj-np-z]{58}\b|\"(secretKey|privateKey|sk)\"\s*:\s*\"[0-9a-f]{64}\"")
leaks = []
for r, ds, fs in os.walk(WEB):
    ds[:] = [d for d in ds if d not in ("dev",)]
    for f in fs:
        p = os.path.join(r, f)
        if f.endswith((".jks", ".keystore", ".p12", ".pem", ".key")) or f in (".env", "alice.json", "bob.json"): leaks.append(os.path.relpath(p, ROOT)); continue
        try:
            if os.path.getsize(p) < 5_000_000 and SECRET.search(read(p, "rb")): leaks.append(os.path.relpath(p, ROOT))
        except OSError: pass
for x in leaks: fail("secrets", f"`{x}` looks like a secret, in what is published")
if not leaks: ok("secrets", "no private key, signing key or test identity in web/ (what is published)")

# --- report -----------------------------------------------------------------------------------------
seq = json.loads(read(os.path.join(APP, "manifest.json"))).get("seq", "dev")
lines = [f"# Security audit, version {seq}", "",
         f"Result: **{'BLOCKED' if blocking else 'passed'}** ({len(blocking)} blocking, {len(warnings)} warnings, {len(passed)} checks passed)"
         + (" — offline, incomplete" if OFFLINE else ""), ""]
for title, items, mark in (("Blocking", blocking, "✗"), ("Warnings", warnings, "!"), ("Passed", passed, "✓")):
    if items:
        lines += [f"## {title}", ""] + [f"- {mark} {a}: {w}" for a, w in items] + [""]
lines += ["Made by `tools/audit.py`. It does not replace a review of the code (docs/security.md) nor an",
          "independent audit before Echo is opened to the public.", ""]
os.makedirs(os.path.join(ROOT, "docs", "audit"), exist_ok=True)
out = os.path.join(ROOT, "docs", "audit", f"{seq}.md")
open(out, "w", encoding="utf-8").write("\n".join(lines))
for a, w in blocking: print(f"BLOCKING  {a}: {w}")
for a, w in warnings: print(f"warning   {a}: {w}")
print(f"audit: {len(passed)} passed, {len(warnings)} warnings, {len(blocking)} blocking -> {os.path.relpath(out, ROOT)}")
sys.exit(1 if blocking else 0)
