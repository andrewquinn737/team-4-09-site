// Runs inside the visual editor's frame (the public site at ?edit=1, staff only). Anything on the
// page can be clicked: it gets a dotted outline and the admin page (public/js/visual-editor.js)
// shows what it is: wording to edit, where database text comes from, and the colors of the
// banner, section, card or button it sits in. Links don't navigate on click (the editor offers
// "Go to this page"); forms don't send.
(function () {
  if (window.parent === window) return;
  var ORIGIN = location.origin;
  var send = function (msg) { window.parent.postMessage(msg, ORIGIN); };
  document.documentElement.classList.add("srca-editing");
  var all = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };
  all(".srca-edit").forEach(function (s) { s.setAttribute("tabindex", "0"); });
  var PATH = (location.pathname.replace(/\/+$/, "") || "/");
  var picked = null, block = null;

  // ---- Colors ----------------------------------------------------------------------------------
  function hex(c) {
    var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(c || "");
    if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return null;
    return "#" + [m[1], m[2], m[3]].map(function (x) { return ("0" + Number(x).toString(16)).slice(-2); }).join("").toUpperCase();
  }
  function colored(el) {
    var cs = getComputedStyle(el);
    return hex(cs.backgroundColor) || cs.backgroundImage !== "none";
  }
  function isButton(el) { return el.matches(".btn, button, .pill, .tag, .pillar-tab"); }
  function blockOf(el) {
    for (var x = el; x && x !== document.body; x = x.parentElement) {
      if (x.matches(".srca-edit, .srca-edit *")) continue;
      if (isButton(x) || colored(x) || /^(SECTION|HEADER|FOOTER|ASIDE|ARTICLE)$/.test(x.tagName)) return x;
    }
    return null;
  }
  function parentBlock(el) { return el && el.parentElement ? blockOf(el.parentElement) : null; }
  // A selector the server accepts (tags, #ids, :nth-of-type, >), and whether it's on every page.
  function where(el) {
    var shell = el.closest(".site-header, .site-footer");
    var parts = [];
    for (var x = el; x && x !== document.body; x = x.parentElement) {
      if (shell && x === shell) { parts.unshift(x.tagName.toLowerCase() + (x.classList.contains("site-header") ? ".site-header" : ".site-footer")); break; }
      if (x.id && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(x.id) && !shell) { parts.unshift("#" + x.id); break; }
      var tag = x.tagName.toLowerCase(), i = 1;
      for (var s = x.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === x.tagName) i++;
      parts.unshift(tag + ":nth-of-type(" + i + ")");
      if (!x.parentElement || x.parentElement === document.body) parts.unshift("body");
    }
    return { selector: parts.join(" > "), scope: shell ? "*" : PATH };
  }
  function describeBlock(el) {
    if (!el) return null;
    var w = where(el), cs = getComputedStyle(el);
    var heading = el.querySelector("h1, h2, h3, .eyebrow");
    var name = isButton(el) ? "Button" : el.matches(".site-header") ? "Site header" : el.matches(".site-footer") ? "Site footer"
      : /hero/.test(el.className) ? "Top banner" : /cta|banner/.test(el.className) ? "Banner" : el.tagName === "SECTION" ? "Section" : "Box";
    var text = (isButton(el) ? el.textContent : heading ? heading.textContent : "").replace(/\s+/g, " ").trim().slice(0, 50);
    return { selector: w.selector, scope: w.scope, label: name + (text ? ": " + text : ""), bg: hex(cs.backgroundColor), fg: hex(cs.color),
             hasImage: cs.backgroundImage !== "none", everyPage: w.scope === "*", canGoUp: Boolean(parentBlock(el)) };
  }

  // ---- Selecting ---------------------------------------------------------------------------------
  function mark(el) {
    all(".srca-picked").forEach(function (x) { x.classList.remove("srca-picked"); });
    if (el) el.classList.add("srca-picked");
  }
  function linkOf(el) {
    var a = el.closest("a[href]");
    if (!a) return null;
    try {
      var u = new URL(a.getAttribute("href"), location.href);
      if (u.origin !== ORIGIN || /^\/(admin|field|img|css|js|files)(\/|$)/.test(u.pathname)) return null;
      if (u.pathname === location.pathname) return null;
      u.searchParams.set("edit", "1");
      return u.pathname + u.search + u.hash;
    } catch (err) { return null; }
  }
  function pick(el, blockOverride) {
    picked = el;
    block = blockOverride || blockOf(el);
    mark(el);
    var span = el.closest(".srca-edit");
    var img = el.tagName === "IMG" ? el : null;
    var ownText = Array.prototype.filter.call(el.childNodes, function (n) { return n.nodeType === 3; }).map(function (n) { return n.textContent; }).join(" ").replace(/\s+/g, " ").trim();
    var own = /[A-Za-z0-9]/.test(ownText);
    send({
      type: "srca-pick",
      key: span ? span.dataset.k : null,
      fixed: !span && !img && own ? ownText.slice(0, 140) : null,
      img: img ? { src: img.getAttribute("src"), alt: img.alt } : null,
      isBlock: el === block,
      block: describeBlock(block),
      link: linkOf(el),
    });
  }

  document.addEventListener("click", function (e) {
    if (!e.target || !e.target.closest) return;
    var target = e.target.closest(".srca-edit") || e.target;
    if (target.closest("svg") && !target.closest(".srca-edit")) target = target.closest("svg").parentElement;
    e.preventDefault(); e.stopPropagation();
    if (target === document.body || target === document.documentElement) return;
    pick(target);
  }, true);
  document.addEventListener("keydown", function (e) {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("srca-edit")) { e.preventDefault(); pick(e.target); }
  });
  document.addEventListener("submit", function (e) { e.preventDefault(); }, true);

  // ---- Color preview (constructed stylesheet: allowed by the site's Content Security Policy) ------
  var preview = {}, sheet = null;
  var TEXT = ":is(h1,h2,h3,h4,h5,h6,p,li,span,strong,em,small,figcaption,label,dt,dd,blockquote,.eyebrow,a:not(.btn)):not(.btn):not(.btn *)";
  function paint() {
    try {
      if (!sheet) { sheet = new CSSStyleSheet(); document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]); }
      sheet.replaceSync(Object.keys(preview).map(function (sel) {
        var p = preview[sel], out = "";
        if (p.bg) out += sel + " { background-color: " + p.bg + " !important; background-image: none !important; }\n";
        if (p.fg) out += sel + ", " + sel + " " + TEXT + " { color: " + p.fg + " !important; }\n";
        return out;
      }).join(""));
    } catch (err) { /* older browser: the saved colors still show after saving */ }
  }

  window.addEventListener("message", function (e) {
    if (e.origin !== ORIGIN || !e.data) return;
    var d = e.data;
    if (d.type === "srca-select-key") {
      var s = d.key && document.querySelector('.srca-edit[data-k="' + d.key.replace(/"/g, "") + '"]');
      if (s) pick(s); else mark(null);
    }
    if (d.type === "srca-select-selector") {
      var el = null;
      try { el = d.selector && document.querySelector(d.selector); } catch (err) { el = null; }
      if (el) pick(el, el);
    }
    if (d.type === "srca-clear") { picked = block = null; mark(null); }
    if (d.type === "srca-up" && block) { var up = parentBlock(block); if (up) pick(up, up); }
    if (d.type === "srca-block" && block) pick(block, block);
    if (d.type === "srca-preview") { preview[d.selector] = { bg: d.bg, fg: d.fg }; paint(); }
    if (d.type === "srca-reload") {
      try { sessionStorage.setItem("srca-scroll:" + location.pathname, String(window.scrollY)); } catch (err) { /* private mode */ }
      location.reload();
    }
    if (d.type === "srca-flash") {
      var hits = all(".srca-edit").filter(function (s) { return d.keys.indexOf(s.dataset.k) >= 0; });
      hits.forEach(function (s) { s.classList.remove("is-flash"); void s.offsetWidth; s.classList.add("is-flash"); });
      if (hits[0] && d.scroll) hits[0].scrollIntoView({ block: "center", behavior: "smooth" });
    }
  });

  try {
    var y = sessionStorage.getItem("srca-scroll:" + location.pathname);
    if (y) { sessionStorage.removeItem("srca-scroll:" + location.pathname); window.scrollTo(0, Number(y)); }
  } catch (err) { /* private mode */ }
  var keys = [], seen = {};
  all(".srca-edit").forEach(function (s) { if (!seen[s.dataset.k]) { seen[s.dataset.k] = 1; keys.push(s.dataset.k); } });
  // Areas the AI may recolor: the header, footer, banners, sections and buttons (up to 40).
  var areas = [], seenSel = {};
  all(".site-header, .site-footer, main section, main header, main aside, main article, main .btn, .site-header .btn").forEach(function (el) {
    if (areas.length >= 40 || !el.offsetParent && el.tagName !== "HEADER") return;
    var b = describeBlock(el);
    if (!b || seenSel[b.scope + b.selector]) return;
    seenSel[b.scope + b.selector] = 1;
    areas.push({ selector: b.selector, label: b.label, bg: b.bg, fg: b.fg, everyPage: b.everyPage });
  });
  send({ type: "srca-page", path: location.pathname + location.search.replace(/([?&])edit=1(&|$)/, "$1").replace(/[?&]$/, ""), title: document.title, keys: keys, areas: areas });
})();
