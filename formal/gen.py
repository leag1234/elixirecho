"""Generate the ProVerif variants of the Echo models and run them if proverif is available.

  python3 formal/gen.py            # writes formal/out/*.pv, runs proverif, prints the verdicts

Each model has variants; the "control" ones remove a protection and must yield an attack,
which shows the corresponding proof really relies on that protection.
"""
import pathlib, re, shutil, subprocess, sys

here = pathlib.Path(__file__).parent
out = here / "out"
out.mkdir(exist_ok=True)

# invite.pv.in: link channel, fingerprint check, Welcome signature check
FPR = "if h(spkA) = f then"
SIG = "let (hg: bitstring, p: pkey) = checksign(gsig, spkA) in\n  if hg = h2(gs) && p = pk(dkB) then"
# group.pv.in
CREATOR_ONLY = "if signer = spk(skA) then"
ANY_MEMBER = "if signer = spk(skA) || signer = spk(skC) || signer = spk(skM) then"
SENDER_SIG = "let (he: bitstring, mm: bitstring) = checksign(sg, sender) in\n  if he = h(e0) && mm = m then"
# rekey.pv.in
STATE = "out(c, (e0, dkB0));"
STATE_PENDING = "out(c, (e0, dkB0, dkB1));"
STATE_PENDING_SIG = "out(c, (e0, dkB0, dkB1, skB));"
EPOCH0, EPOCH1 = "if he1 = h(e0) then", "if he2 = h(e1) then"
# link.pv.in
SEEN = "out(c, (s, exp(g, n)));"  # someone else sees the QR (screen sharing, over the shoulder)
ECDH_NEW, ECDH_OLD = "kdf(exp(eo, n), s)", "kdf(exp(pn, o), s)"
CONFIRM = "in(screen, cd: bitstring);\n  if cd = code(k) then"

# rejoin.pv.in
RJ_SIG = ("if checksign(fs, spk(skB)) = rq then\n  if checksign(rs, spk(skB)) = (gid, wt, wkr, kp) then\n"
          "  if checksign(kp, spk(skB)) = (pr, sp) && sp = spk(skB) then")
RJ_WSIG = "if checksign(ws, spk(skA)) = (gid, h(w)) && checksign(gi, spk(skA)) = h(e2) then"
RJ_HPKE = {"WELCOMEKEY": "aenc((e2, sign(h(e2), skA)), pr)", "WELCOMEOPEN": "adec(w, dkR)"}
RJ_SEALED = {"WELCOMEKEY": "(e2, sign(h(e2), skA))", "WELCOMEOPEN": "w"}
RJ_STATE, RJ_PENDING = "out(c, (e0, dkB0));", "out(c, (e0, dkB0, dkR, wk));"
# pq.pv.in: signature suite, quantum computer now or later (phase 1), key exchange
MLDSA = {"SPKT": "spkQt", "SSKT": "sskQ", "SPK": "spkQ", "SIGN": "signQ", "CHECK": "checkQ"}
ED25519 = {"SPKT": "spkCt", "SSKT": "sskC", "SPK": "spkC", "SIGN": "signC", "CHECK": "checkC"}
LATER = {"QUANTUMNOW": "", "QUANTUMLATER": "(phase 1; out(c, qt))", "LINKLATER": "phase 1; out(c, s)"}  # link kept by its carrier
NOW = {"QUANTUMNOW": "out(c, qt);", "QUANTUMLATER": "0", "LINKLATER": "0"}
XWING = {"KEMKEY2": "kdf2(ss2C, ss2Q)", "KEMKEY": "kdf2(ssC, ssQ)"}
X25519 = {"KEMKEY2": "kdf1(ss2C)", "KEMKEY": "kdf1(ssC)"}
# zerowait.pv.in: the invitee checks the hello's key against the link, and the hello's signature over the KeyPackage
ZW_FPR = "if h(spkA) = f then"
ZW_SIG = "if checksign(hs, spkA) = (tag(s, lHello), (m, pkA)) then"
# dminvite.pv.in: HPKE with the sender in the info, MLS sender signature
DM_SEAL = "hseal((sDm, h(spk(skA1))), pk(dkB), (gid, spk(skA), spk(skB)))"
DM_OPEN = "hopen(box, dkB, (gid, sx, spk(skB)))"
DM_SIG = "if checksign(sg, sx) = (h2(e), (lDm, spk(skB), box)) then"

models = {
    "invite.pv.in": {
        "invite-1-secret-link": {"LINKMODE": "[private]", "FPRCHECK": FPR, "SIGCHECK": SIG},
        "invite-2-intercepted-link": {"LINKMODE": "", "FPRCHECK": FPR, "SIGCHECK": SIG},
        "invite-3-intercepted-no-fingerprint-check": {"LINKMODE": "", "FPRCHECK": "", "SIGCHECK": SIG},  # control
        "invite-4-intercepted-no-welcome-signature": {"LINKMODE": "", "FPRCHECK": FPR, "SIGCHECK": ""},  # control (first version of the code)
    },
    "group.pv.in": {
        "group-1": {"COMMITTER": CREATOR_ONLY, "SENDERSIG": SENDER_SIG},
        "group-2-any-member-commits": {"COMMITTER": ANY_MEMBER, "SENDERSIG": SENDER_SIG},  # control
        "group-3-unsigned-messages": {"COMMITTER": CREATOR_ONLY, "SENDERSIG": ""},  # control
    },
    "rekey.pv.in": {
        "rekey-1-state-stolen": {"LEAK": STATE, "EPOCHCHECK0": EPOCH0, "EPOCHCHECK1": EPOCH1},
        "rekey-2-state-and-pending-request-stolen": {"LEAK": STATE_PENDING, "EPOCHCHECK0": EPOCH0, "EPOCHCHECK1": EPOCH1},
        "rekey-3-no-epoch-binding": {"LEAK": STATE_PENDING, "EPOCHCHECK0": "", "EPOCHCHECK1": ""},  # control
        "rekey-4-signature-key-stolen": {"LEAK": STATE_PENDING_SIG, "EPOCHCHECK0": EPOCH0, "EPOCHCHECK1": EPOCH1},  # limit
    },
    "link.pv.in": {
        "link-1-qr-seen": {"QRMODE": "[private]", "QROBS": SEEN, "KDFNEW": ECDH_NEW, "KDFOLD": ECDH_OLD, "CONFIRM": CONFIRM},
        "link-2-qr-seen-no-confirmation": {"QRMODE": "[private]", "QROBS": SEEN, "KDFNEW": ECDH_NEW, "KDFOLD": ECDH_OLD, "CONFIRM": ""},
        "link-3-qr-seen-no-ecdh": {"QRMODE": "[private]", "QROBS": SEEN, "KDFNEW": "kdfs(s)", "KDFOLD": "kdfs(s)", "CONFIRM": CONFIRM},  # control
        "link-4-attacker-qr": {"QRMODE": "", "QROBS": "", "KDFNEW": ECDH_NEW, "KDFOLD": ECDH_OLD, "CONFIRM": CONFIRM},  # limit (phishing)
    },
    "device.pv.in": {
        "device-1": {"CERT": "sign((gr, spk(skD)), skB)", "CHECK": "let (=gr, =d) = checksign(cert, o) in"},
        "device-2-no-verification": {"CERT": "sign((gr, spk(skD)), skB)", "CHECK": ""},  # control
        "device-3-certificate-without-group": {"CERT": "sign((lDev, spk(skD)), skB)", "CHECK": "let (=lDev, =d) = checksign(cert, o) in"},  # control
    },
    "rejoin.pv.in": {
        "rejoin-1-old-state-stolen": {"LEAK": RJ_STATE, "SIGCHECK": RJ_SIG, "WELCOMESIG": RJ_WSIG, **RJ_HPKE},
        "rejoin-2-pending-request-stolen": {"LEAK": RJ_PENDING, "SIGCHECK": RJ_SIG, "WELCOMESIG": RJ_WSIG, **RJ_HPKE},  # limit
        "rejoin-3-unsigned-request": {"LEAK": RJ_STATE, "SIGCHECK": "if sp = spk(skB) then", "WELCOMESIG": RJ_WSIG, **RJ_HPKE},  # control
        "rejoin-4-welcome-only-sealed": {"LEAK": RJ_STATE, "SIGCHECK": RJ_SIG, "WELCOMESIG": RJ_WSIG, **RJ_SEALED},  # control
        "rejoin-5-welcome-unsigned": {"LEAK": RJ_STATE, "SIGCHECK": RJ_SIG, "WELCOMESIG": "", **RJ_HPKE},  # control
    },
    "ephemeral.pv.in": {
        "ephemeral-1-device-that-read-it": {"STOLEN": "(adv(adv(r0)), e2)"},
        "ephemeral-2-message-key-kept": {"STOLEN": "(r0, e2)"},  # control
        "ephemeral-3-device-that-missed-it": {"STOLEN": "(adv(adv(r0)), kdf(r0, lKey), e2)"},  # before the purge
        "ephemeral-4-device-that-missed-it-after-purge": {"STOLEN": "(adv(adv(r0)), e2)"},  # strict: kept keys dropped after 10 min
    },
    "pq.pv.in": {
        "pq-1-mldsa-quantum-later-link-kept": {"LINKMODE": "[private]", **MLDSA, **LATER, **XWING},
        "pq-2-ed25519-quantum-later-link-kept": {"LINKMODE": "[private]", **ED25519, **LATER, **XWING},
        "pq-3-x25519-only-quantum-later-link-kept": {"LINKMODE": "[private]", **MLDSA, **LATER, **X25519},  # control
        "pq-4-mldsa-quantum-now-intercepted-link": {"LINKMODE": "", **MLDSA, **NOW, **XWING},
        "pq-5-ed25519-quantum-now-intercepted-link": {"LINKMODE": "", **ED25519, **NOW, **XWING},  # limit
    },
    "zerowait.pv.in": {
        "zerowait-1-secret-link": {"LINKMODE": "[private]", "FPRCHECK": ZW_FPR, "HELLOSIG": ZW_SIG},
        "zerowait-2-intercepted-link": {"LINKMODE": "", "FPRCHECK": ZW_FPR, "HELLOSIG": ZW_SIG},
        "zerowait-3-intercepted-no-fingerprint-check": {"LINKMODE": "", "FPRCHECK": "", "HELLOSIG": ZW_SIG},  # control
        "zerowait-4-intercepted-unsigned-keypackage": {"LINKMODE": "", "FPRCHECK": ZW_FPR, "HELLOSIG": ""},  # control
    },
    "dminvite.pv.in": {
        "dminvite-1": {"DMSEAL": DM_SEAL, "DMOPEN": DM_OPEN, "SIGCHECK": DM_SIG},
        "dminvite-2-not-sealed": {"DMSEAL": "(sDm, h(spk(skA1)))", "DMOPEN": "box", "SIGCHECK": DM_SIG},  # control
        "dminvite-3-sender-not-in-info": {"DMSEAL": DM_SEAL.replace("spk(skA), spk(skB)", "spk(skB)"), "DMOPEN": "hopen(box, dkB, (gid, spk(skB)))", "SIGCHECK": DM_SIG},  # control
        "dminvite-4-unsigned-group-messages": {"DMSEAL": DM_SEAL, "DMOPEN": DM_OPEN, "SIGCHECK": ""},  # control
    },
}

pv = shutil.which("proverif")
failed = False
only = sys.argv[1:]
for model, variants in models.items():
    if only and not any(model.startswith(o) for o in only):
        continue
    src = (here / model).read_text()
    for name, subst in variants.items():
        text = src
        for k, v in subst.items():
            text = text.replace(k, v)
        path = out / f"{name}.pv"
        path.write_text(text)
        if not pv:
            continue
        res = subprocess.run([pv, str(path)], capture_output=True, text=True)
        (out / f"{name}.log").write_text(res.stdout + res.stderr)
        verdicts = re.findall(r"^RESULT (.*)$", res.stdout, re.M)
        print(f"\n== {name}")
        for v in verdicts:
            print("  ", v)
        if res.returncode or not verdicts:
            failed = True
            print(res.stdout[-1500:], res.stderr[-1500:])
if not pv:
    print("proverif not found: models written to", out)
    sys.exit(1)
sys.exit(1 if failed else 0)
