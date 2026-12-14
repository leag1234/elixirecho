// OpenContact invite page. No network access, no storage beyond this tab.
// The fragment is a chatmail SecureJoin v3 invite, kept byte-identical.
(function () {
  "use strict";

  var KEY = "opencontact-invite";

  function parseInvite(frag) {
    if (!frag) throw new Error("Le lien ne contient pas d'invitation.");
    var parts = frag.split("&");
    var fpr = parts.shift();
    if (!/^[0-9A-Fa-f]{40}$/.test(fpr)) throw new Error("Empreinte de clé absente ou invalide.");
    var p = {};
    parts.forEach(function (kv) {
      var i = kv.indexOf("=");
      if (i > 0) p[kv.slice(0, i)] = kv.slice(i + 1);
    });
    if (p.v !== "3") throw new Error("Version d'invitation non prise en charge.");
    if (p.x) throw new Error("Les invitations de groupe ne sont pas encore prises en charge.");
    ["i", "s", "a"].forEach(function (k) {
      if (!p[k]) throw new Error("Paramètre « " + k + " » manquant.");
    });
    return { fpr: fpr.toUpperCase(), params: p, fragment: frag };
  }

  function dec(v) {
    try { return decodeURIComponent((v || "").replace(/\+/g, " ")); } catch (e) { return v || ""; }
  }

  function readFragment() {
    var frag = location.hash.replace(/^#/, "");
    if (frag) {
      try { sessionStorage.setItem(KEY, frag); } catch (e) { /* private mode: fine */ }
      // Drop the secret from the address bar and history (it stays in this tab only).
      history.replaceState(null, "", location.pathname + location.search);
      return frag;
    }
    try { return sessionStorage.getItem(KEY) || ""; } catch (e) { return ""; }
  }

  function isMobile() {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  }

  function svgQr(text) {
    var qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    var n = qr.getModuleCount(), q = 4, size = n + 2 * q;
    var NS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + size + " " + size);
    svg.setAttribute("shape-rendering", "crispEdges");
    var bg = document.createElementNS(NS, "rect");
    bg.setAttribute("width", size); bg.setAttribute("height", size); bg.setAttribute("class", "qr-bg");
    svg.appendChild(bg);
    var d = "";
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++)
      if (qr.isDark(r, c)) d += "M" + (c + q) + " " + (r + q) + "h1v1h-1z";
    var path = document.createElementNS(NS, "path");
    path.setAttribute("d", d); path.setAttribute("class", "qr-fg");
    svg.appendChild(path);
    return svg;
  }

  function text(sel, value) {
    document.querySelectorAll(sel).forEach(function (el) { el.textContent = value; });
  }

  function render(inv) {
    var name = dec(inv.params.n) || "Quelqu'un";
    var coreUrl = "https://i.delta.chat/#" + inv.fragment;
    var rest = inv.fragment.slice(41);
    var pgpUri = "OPENPGP4FPR:" + inv.fpr + "#" + rest;
    var relays = [dec(inv.params.a)].concat((inv.params.r || "").split(",").filter(Boolean).map(dec))
      .map(function (a) { return a.split("@")[1] || a; });

    text("#inviter", name);
    text(".inviter-again", name);
    document.title = name + " vous invite";
    text("#fpr", inv.fpr.slice(0, 16).replace(/(.{4})/g, "$1 ").trim() + " …");
    text("#relays", relays.filter(function (v, i, a) { return a.indexOf(v) === i; }).join(", "));

    var open = document.getElementById("open-app");
    open.href = isMobile() ? coreUrl : pgpUri;

    document.getElementById("copy").onclick = function () {
      navigator.clipboard.writeText(coreUrl).then(function () {
        document.getElementById("copied").hidden = false;
      });
    };

    document.getElementById("qr-step").hidden = isMobile();
    if (isMobile()) return document.getElementById("invite").hidden = false;
    else document.getElementById("qr").appendChild(svgQr(coreUrl));

    document.getElementById("invite").hidden = false;
  }

  function start() {
    document.getElementById("invite").hidden = true;
    document.getElementById("error").hidden = true;
    document.getElementById("qr").textContent = "";
    try {
      render(parseInvite(readFragment()));
    } catch (e) {
      text("#error-detail", e.message);
      document.getElementById("error").hidden = false;
    }
  }

  // A second invite opened in the same tab only changes the fragment.
  window.addEventListener("hashchange", function () { if (location.hash) start(); });
  start();
})();
