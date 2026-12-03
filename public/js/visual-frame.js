// Runs inside the visual editor's frame (the public site at ?edit=1, staff only). Clicking an
// editable piece of wording tells the admin page (public/js/visual-editor.js), which opens the
// edit box. Links keep edit mode on; forms don't send.
(function () {
  if (window.parent === window) return;
  var ORIGIN = location.origin;
  var send = function (msg) { window.parent.postMessage(msg, ORIGIN); };
  document.documentElement.classList.add("srca-editing");
  var spans = function () { return Array.prototype.slice.call(document.querySelectorAll(".srca-edit")); };
  spans().forEach(function (s) { s.setAttribute("tabindex", "0"); s.setAttribute("role", "button"); });

  function select(key) {
    spans().forEach(function (s) { s.classList.toggle("is-selected", s.dataset.k === key); });
  }
  function pick(el) {
    select(el.dataset.k);
    send({ type: "srca-edit", key: el.dataset.k });
  }
  function keyList() {
    var seen = {}, out = [];
    spans().forEach(function (s) { if (!seen[s.dataset.k]) { seen[s.dataset.k] = 1; out.push(s.dataset.k); } });
    return out;
  }
  function withEdit(href) {
    var u = new URL(href, location.href);
    u.searchParams.set("edit", "1");
    return u.pathname + u.search + u.hash;
  }

  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest(".srca-edit");
    if (el) { e.preventDefault(); e.stopPropagation(); pick(el); return; }
    var a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    var u;
    try { u = new URL(a.getAttribute("href"), location.href); } catch (err) { return; }
    if (u.origin === ORIGIN && u.pathname === location.pathname && u.hash) return; // same-page anchor
    e.preventDefault();
    if (u.origin !== ORIGIN || /^\/(admin|field)(\/|$)/.test(u.pathname) || /^\/(img|css|js|files)\//.test(u.pathname)) {
      send({ type: "srca-note", text: "That link leaves the editable site, so it isn't followed here." });
      return;
    }
    location.href = withEdit(u.href);
  }, true);
  document.addEventListener("keydown", function (e) {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("srca-edit")) { e.preventDefault(); pick(e.target); }
  });
  document.addEventListener("submit", function (e) {
    e.preventDefault();
    send({ type: "srca-note", text: "Forms don't send in the editor. Click a label or button text to change its wording." });
  }, true);

  window.addEventListener("message", function (e) {
    if (e.origin !== ORIGIN || !e.data) return;
    var d = e.data;
    if (d.type === "srca-select") select(d.key);
    if (d.type === "srca-reload") {
      try { sessionStorage.setItem("srca-scroll:" + location.pathname, String(window.scrollY)); } catch (err) { /* private mode */ }
      location.reload();
    }
    if (d.type === "srca-flash") {
      spans().forEach(function (s) {
        if (d.keys.indexOf(s.dataset.k) >= 0) { s.classList.remove("is-flash"); void s.offsetWidth; s.classList.add("is-flash"); }
      });
      var first = spans().filter(function (s) { return d.keys.indexOf(s.dataset.k) >= 0; })[0];
      if (first && d.scroll) first.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  });

  try {
    var y = sessionStorage.getItem("srca-scroll:" + location.pathname);
    if (y) { sessionStorage.removeItem("srca-scroll:" + location.pathname); window.scrollTo(0, Number(y)); }
  } catch (err) { /* private mode */ }
  send({ type: "srca-page", path: location.pathname + location.search.replace(/([?&])edit=1(&|$)/, "$1").replace(/[?&]$/, ""), title: document.title, keys: keyList() });
})();
