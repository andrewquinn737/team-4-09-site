// Admin > Pages & stories > Visual editor (views/partials/visual-editor.ejs). The public site runs
// in the frame in edit mode (public/js/visual-frame.js). Clicking anything there selects it; the
// panel below the frame shows its wording (to edit) and the colors of the area it's in (swatches,
// any-color picker and a color wheel). The AI chat proposes wording, colors, new sections for a
// page built in the admin, or a new draft page; nothing is saved until staff press Apply.
(function () {
  var root = document.getElementById("visual");
  if (!root) return;
  var CSRF = root.dataset.csrf, canEdit = root.dataset.canEdit === "1";
  var $ = function (id) { return document.getElementById(id); };
  var frame = $("visual-frame"), pickSel = $("visual-page"), openLink = $("visual-open");
  var panel = $("visual-panel"), empty = $("vp-empty"), body = $("vp-body");
  var kindEl = $("ve-kind"), whereEl = $("ve-where"), editBox = $("ve-edit"), valueEl = $("ve-value"), helpEl = $("ve-help");
  var hideRow = $("ve-hide-row"), hideEl = $("ve-hide"), origEl = $("ve-orig"), saveBtn = $("ve-save"), resetBtn = $("ve-reset");
  var adminLink = $("ve-admin"), infoEl = $("ve-info"), goLink = $("ve-go"), statusEl = $("ve-status");
  var page = { path: "/", title: "", keys: [], areas: [] }, current = null, block = null, pending = null, quiet = false;

  function post(url, data) {
    return fetch(url, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
      body: JSON.stringify(data),
    }).then(function (r) {
      return r.json().catch(function () { return { error: r.status === 403 ? "Your session expired, or your role can't do this. Refresh the page and try again." : "Something went wrong. Try again." }; });
    }, function () { return { error: "Couldn't reach the server. Check your connection and try again." }; });
  }
  function tell(msg) { if (frame.contentWindow) frame.contentWindow.postMessage(msg, location.origin); }
  function reloadFrame(after) { pending = after || null; tell({ type: "srca-reload" }); }
  function show(el, on) { el.hidden = !on; }
  function keepInView() {
    var r = panel.getBoundingClientRect();
    if (r.top > window.innerHeight - 140) panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // ---- The selection ------------------------------------------------------------------------------
  function clear() {
    current = block = null;
    show(body, false); show(empty, true);
    tell({ type: "srca-clear" });
  }
  $("ve-close").addEventListener("click", clear);

  function fillText(f) {
    current = f;
    kindEl.textContent = f.kind || "Text";
    whereEl.textContent = f.page || "";
    show(editBox, true); show(infoEl, false);
    valueEl.value = f.value;
    valueEl.rows = Math.min(8, Math.max(2, Math.ceil(f.value.length / 90)));
    show(hideRow, f.canHide); hideEl.checked = f.hidden;
    valueEl.disabled = f.hidden || !canEdit;
    hideEl.disabled = saveBtn.disabled = !canEdit;
    show(resetBtn, f.canReset && f.changed && canEdit);
    show(origEl, f.canReset && f.changed);
    origEl.textContent = f.changed ? "Original: " + f.fallback : "";
    helpEl.textContent = f.hint || (f.key.indexOf("db.") === 0 || f.key.indexOf("shared.") === 0 ? "Plain text." : "**bold** and [link text](/page) work.");
    show(adminLink, Boolean(f.admin)); if (f.admin) adminLink.href = f.admin;
  }
  function fillInfo(title, text) {
    current = null;
    kindEl.textContent = title;
    whereEl.textContent = "";
    show(editBox, false); show(infoEl, true);
    infoEl.textContent = text;
  }
  function onPick(d) {
    show(body, true); show(empty, false);
    // Re-selected after a save reloaded the preview: keep the "Saved" message and the panel as is.
    if (quiet) { quiet = false; show(goLink, Boolean(d.link)); if (d.link) goLink.href = d.link; return; }
    statusEl.textContent = ""; colStatus.textContent = "";
    show(goLink, Boolean(d.link)); if (d.link) goLink.href = d.link;
    if (d.key) {
      fillInfo("Loading…", "");
      post("/admin/content/visual/field", { key: d.key }).then(function (f) {
        if (f.error) fillInfo("Text", f.error); else fillText(f);
      });
    } else if (d.img) {
      fillInfo("Photo", "Photos are chosen and swapped under Photos (and in each story or page). " + (d.img.alt ? "Its description for screen readers: “" + d.img.alt + "”." : ""));
    } else if (d.fixed) {
      fillInfo("Filled in automatically", "“" + d.fixed + "” is worked out by the website (a number, date, list or label from the records), so it can't be typed over here. Its colors can still be changed.");
    } else if (d.isBlock && d.block) {
      fillInfo(d.block.label, "Change this area's colors with the swatches or the color wheel.");
    } else {
      fillInfo("This part of the page", "There's no wording to change here. You can still change the colors of the area it's in.");
    }
    setBlock(d.block);
    keepInView();
  }

  // ---- Saving wording ----------------------------------------------------------------------------
  hideEl.addEventListener("change", function () { valueEl.disabled = hideEl.checked; });
  function save(change, msg) {
    saveBtn.disabled = true; statusEl.textContent = "Saving…";
    post("/admin/content/visual/save", { changes: [change] }).then(function (d) {
      saveBtn.disabled = false;
      if (d.error) { statusEl.textContent = d.error; return; }
      if (d.fields && d.fields[0]) fillText(d.fields[0]);
      statusEl.textContent = d.changed ? msg : "Nothing changed.";
      if (d.changed) reloadFrame({ key: change.key, flash: [change.key] });
    });
  }
  saveBtn.addEventListener("click", function () {
    if (current) save({ key: current.key, value: valueEl.value, hide: hideEl.checked }, "Saved. It shows on the live site now.");
  });
  resetBtn.addEventListener("click", function () {
    if (current && window.confirm("Put back the original wording for this text?")) save({ key: current.key, reset: true }, "Put back the original wording.");
  });
  valueEl.addEventListener("keydown", function (e) { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveBtn.click(); });
  goLink.addEventListener("click", function (e) { e.preventDefault(); frame.src = goLink.getAttribute("href"); clear(); });

  // ---- Colors ------------------------------------------------------------------------------------
  var col = $("vcol"), colLabel = $("vcol-label"), colNote = $("vcol-note"), colStatus = $("vcol-status");
  var BG = [[null, "Original"], ["#102A43", "Navy"], ["#0051BA", "Blue"], ["#55C2FF", "Sky"], ["#FCD116", "Sun"], ["#C2412D", "Coral"],
            ["#007A3D", "Green"], ["#F9F5E8", "Sand"], ["#E8F3FC", "Light blue"], ["#FFFFFF", "White"], ["#1E2A36", "Ink"]];
  var FG = [[null, "Automatic"], ["#1E2A36", "Dark"], ["#FFFFFF", "White"], ["#102A43", "Navy"], ["#FCD116", "Sun"], ["#0051BA", "Blue"]];
  var chosen = { bg: null, fg: null };
  function lum(h) {
    var c = [1, 3, 5].map(function (i) { var v = parseInt(h.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function autoText(bg) { return bg ? (lum(bg) > 0.4 ? "#1E2A36" : "#FFFFFF") : null; }
  function finalFg() { return chosen.fg || autoText(chosen.bg); }
  function swatches(host, list, which) {
    host.textContent = "";
    list.forEach(function (s) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "vcol-swatch" + (s[0] ? "" : " vcol-none");
      b.title = s[1]; b.setAttribute("aria-label", which + ": " + s[1]);
      if (s[0]) b.style.background = s[0]; else b.textContent = which === "Text" ? "A" : "↺";
      b.setAttribute("aria-pressed", String(chosen[which === "Text" ? "fg" : "bg"] === s[0]));
      b.addEventListener("click", function () { choose(which === "Text" ? "fg" : "bg", s[0]); });
      host.appendChild(b);
    });
    var pickr = document.createElement("input");
    pickr.type = "color"; pickr.className = "vcol-custom"; pickr.title = "Any color"; pickr.setAttribute("aria-label", which + ": any color");
    pickr.value = chosen[which === "Text" ? "fg" : "bg"] || "#888888";
    pickr.addEventListener("input", function () { choose(which === "Text" ? "fg" : "bg", pickr.value.toUpperCase()); });
    host.appendChild(pickr);
  }
  function drawSwatches() { swatches($("vcol-bg"), BG, "Background"); swatches($("vcol-fg"), FG, "Text"); syncWheel(); }
  function choose(which, value) {
    chosen[which] = value;
    drawSwatches();
    if (block) tell({ type: "srca-preview", selector: block.selector, bg: chosen.bg, fg: finalFg() });
    colStatus.textContent = "Preview only. Press Save colors to keep it.";
  }
  // ---- Color wheel: hue around the circle, strength out from the middle, brightness slider -------
  var canvas = $("vw-canvas"), dot = $("vw-dot"), light = $("vw-light"), hexEl = $("vw-hex");
  var wheelFor = "bg", dragging = false, hsv = { h: 0, s: 0, v: 1 };
  function hsvHex(h, s, v) {
    var f = function (n) { var k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return "#" + [f(5), f(3), f(1)].map(function (x) { return ("0" + Math.round(x * 255).toString(16)).slice(-2); }).join("").toUpperCase();
  }
  function hexHsv(hx) {
    var r = parseInt(hx.substr(1, 2), 16) / 255, g = parseInt(hx.substr(3, 2), 16) / 255, b = parseInt(hx.substr(5, 2), 16) / 255;
    var max = Math.max(r, g, b), d = max - Math.min(r, g, b), h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
  }
  function drawWheel() {
    var ctx = canvas.getContext("2d"), n = canvas.width, c = n / 2, img = ctx.createImageData(n, n);
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      var dx = x - c, dy = y - c, r = Math.sqrt(dx * dx + dy * dy) / c, i = (y * n + x) * 4;
      if (r > 1) continue;
      var hx = hsvHex((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, r, hsv.v);
      img.data[i] = parseInt(hx.substr(1, 2), 16); img.data[i + 1] = parseInt(hx.substr(3, 2), 16); img.data[i + 2] = parseInt(hx.substr(5, 2), 16);
      img.data[i + 3] = r > 0.985 ? Math.round((1 - r) / 0.015 * 255) : 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  function placeDot(show) {
    var a = hsv.h * Math.PI / 180, size = canvas.getBoundingClientRect().width || 130, rad = size / 2;
    dot.style.left = (rad + Math.cos(a) * hsv.s * rad) + "px";
    dot.style.top = (rad + Math.sin(a) * hsv.s * rad) + "px";
    dot.style.background = hsvHex(hsv.h, hsv.s, hsv.v);
    dot.hidden = !show;
  }
  function syncWheel() {
    if (dragging || !canvas) return;
    var cur = wheelFor === "fg" ? finalFg() : chosen.bg;
    if (cur) {
      var was = hsv.v; hsv = hexHsv(cur);
      light.value = String(Math.round(hsv.v * 100));
      if (Math.abs(was - hsv.v) > 0.004) drawWheel();
      hexEl.textContent = cur;
    } else {
      hexEl.textContent = wheelFor === "fg" ? "Automatic" : "Original";
    }
    placeDot(Boolean(cur));
  }
  function fromWheel(e) {
    var r = canvas.getBoundingClientRect(), rad = r.width / 2;
    var dx = e.clientX - r.left - rad, dy = e.clientY - r.top - rad;
    hsv.h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
    hsv.s = Math.min(1, Math.sqrt(dx * dx + dy * dy) / rad);
    if (hsv.v < 0.05) { hsv.v = 1; light.value = "100"; drawWheel(); }
    pickFromWheel();
  }
  function pickFromWheel() {
    var hx = hsvHex(hsv.h, hsv.s, hsv.v);
    hexEl.textContent = hx; placeDot(true);
    choose(wheelFor, hx);
  }
  if (canvas) {
    drawWheel();
    canvas.addEventListener("pointerdown", function (e) {
      if (!block) return;
      dragging = true; canvas.setPointerCapture(e.pointerId); fromWheel(e);
    });
    canvas.addEventListener("pointermove", function (e) { if (dragging) fromWheel(e); });
    var stop = function () { if (dragging) { dragging = false; syncWheel(); } };
    canvas.addEventListener("pointerup", stop); canvas.addEventListener("pointercancel", stop);
    light.addEventListener("input", function () {
      hsv.v = Number(light.value) / 100; drawWheel();
      if (block && (wheelFor === "fg" ? chosen.fg : chosen.bg)) { dragging = true; pickFromWheel(); dragging = false; }
    });
    var target = function (which) {
      wheelFor = which;
      $("vw-bg").setAttribute("aria-pressed", String(which === "bg"));
      $("vw-fg").setAttribute("aria-pressed", String(which === "fg"));
      syncWheel();
    };
    $("vw-bg").addEventListener("click", function () { target("bg"); });
    $("vw-fg").addEventListener("click", function () { target("fg"); });
  }

  function setBlock(b) {
    block = b;
    show(col, Boolean(b));
    if (!b) return;
    colLabel.textContent = b.label;
    colNote.textContent = (b.everyPage ? "This is on every page, so the change shows everywhere. " : "Only on this page. ")
      + (b.hasImage ? "It has a background picture or pattern; a background color replaces it." : "");
    $("vcol-up").hidden = !b.canGoUp;
    $("vcol-save").disabled = $("vcol-reset").disabled = !canEdit;
    chosen = { bg: null, fg: null };
    drawSwatches();
    post("/admin/content/visual/style", { scope: b.scope, selector: b.selector }).then(function (s) {
      if (s.error || block !== b) return;
      chosen = { bg: s.bg || null, fg: s.fg && s.fg !== autoText(s.bg) ? s.fg : null };
      drawSwatches();
      if (s.bg || s.fg) colStatus.textContent = "This area has colors chosen here before.";
    });
  }
  function saveColors(bg, fg, msg) {
    if (!block) return;
    colStatus.textContent = "Saving…";
    post("/admin/content/visual/style/save", { scope: block.scope, selector: block.selector, label: block.label, bg: bg, fg: fg }).then(function (d) {
      if (d.error) { colStatus.textContent = d.error; return; }
      colStatus.textContent = msg;
      reloadFrame({ selector: block.selector, isBlock: true });
    });
  }
  $("vcol-save").addEventListener("click", function () { saveColors(chosen.bg, chosen.bg || chosen.fg ? finalFg() : null, "Saved. The new colors show on the live site now."); });
  $("vcol-reset").addEventListener("click", function () { chosen = { bg: null, fg: null }; drawSwatches(); saveColors(null, null, "Back to the original colors."); });
  $("vcol-up").addEventListener("click", function () { tell({ type: "srca-up" }); });

  // ---- Messages from the frame -------------------------------------------------------------------
  window.addEventListener("message", function (e) {
    if (e.origin !== location.origin || e.source !== frame.contentWindow || !e.data) return;
    var d = e.data;
    if (d.type === "srca-page") {
      page = { path: d.path || "/", title: d.title || "", keys: d.keys || [], areas: d.areas || [] };
      openLink.href = page.path;
      var match = Array.prototype.filter.call(pickSel.options, function (o) { return o.value === page.path.split("?")[0]; })[0];
      if (match) pickSel.value = match.value;
      if (pending) {
        if (pending.key || pending.selector) { quiet = true; setTimeout(function () { quiet = false; }, 1500); }
        if (pending.key) tell({ type: "srca-select-key", key: pending.key });
        if (pending.selector) tell({ type: "srca-select-selector", selector: pending.selector });
        if (pending.flash) tell({ type: "srca-flash", keys: pending.flash, scroll: pending.flash.length > 1 });
        pending = null;
      } else if (!body.hidden && !current) {
        clear();
      }
    }
    if (d.type === "srca-pick") onPick(d);
  });
  pickSel.addEventListener("change", function () { frame.src = pickSel.value + (pickSel.value.indexOf("?") >= 0 ? "&" : "?") + "edit=1"; clear(); });

  // ---- AI chat -----------------------------------------------------------------------------------
  var form = $("vc-form");
  if (!form) return;
  var input = $("vc-input"), sendBtn = $("vc-send"), log = $("vc-log");
  var history = [];
  function bubble(cls, text) {
    var p = document.createElement("div");
    p.className = "visual-msg " + cls;
    p.textContent = text;
    log.appendChild(p); log.scrollTop = log.scrollHeight;
    return p;
  }
  function el(tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function sw(color) { var x = el("span", "visual-sw"); if (color) x.style.background = color; else x.textContent = ""; return x; }
  function sectionList(pg) {
    var ul = el("ul", "visual-sections");
    (pg.blocks || []).slice(0, 12).forEach(function (b) {
      ul.appendChild(el("li", null, (BLOCK_NAMES[b.type] || "Section") + (b.heading || b.quote ? ": " + (b.heading || b.quote).slice(0, 60) : "")));
    });
    return ul;
  }
  var BLOCK_NAMES = { text: "Text", image_text: "Photo and text", cards: "Cards", quote: "Quote", photo: "Wide photo", button: "Button banner" };
  // One reply's proposals, each with a tick box: wording, colors, a built page's new content, a new page.
  function proposal(d) {
    var items = [];
    (d.changes || []).forEach(function (c) { items.push({ kind: "text", c: c }); });
    (d.styles || []).forEach(function (st) { items.push({ kind: "style", s: st }); });
    if (d.pageUpdate) items.push({ kind: "page", p: d.pageUpdate });
    if (d.newPage) items.push({ kind: "new", p: d.newPage });
    if (!items.length) return;
    var wrap = el("div", "visual-proposal"), previewed = false;
    items.forEach(function (it, i) {
      var row = el("label", "visual-change");
      var cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = true; cb.dataset.i = i;
      var txt = el("span");
      if (it.kind === "text") {
        txt.appendChild(el("strong", null, it.c.kind || "Text"));
        txt.appendChild(el("span", "visual-was", it.c.was));
        txt.appendChild(el("span", "visual-now", it.c.hide ? "(hide this)" : it.c.value));
        row.addEventListener("mouseenter", function () { tell({ type: "srca-flash", keys: [it.c.key], scroll: true }); });
      } else if (it.kind === "style") {
        var st = it.s;
        txt.appendChild(el("strong", null, "Colors" + (st.scope === "*" ? " (every page)" : "")));
        txt.appendChild(el("span", null, st.label));
        var line = el("span", "visual-now");
        line.appendChild(document.createTextNode("Background ")); line.appendChild(sw(st.bg || st.wasBg)); line.appendChild(document.createTextNode((st.bg || "original") + " · Text "));
        line.appendChild(sw(st.fg || st.wasFg)); line.appendChild(document.createTextNode(st.fg || "automatic"));
        txt.appendChild(line);
        row.addEventListener("mouseenter", function () {
          previewed = true;
          tell({ type: "srca-select-selector", selector: st.selector });
          tell({ type: "srca-preview", selector: st.selector, bg: st.bg, fg: st.fg || (st.bg ? autoText(st.bg) : null) });
        });
      } else {
        var pg = it.p, n = (pg.blocks || []).length;
        txt.appendChild(el("strong", null, it.kind === "page" ? "Rebuild this page" : "New draft page"));
        txt.appendChild(el("span", "visual-now", it.kind === "page"
          ? (pg.title + ": " + n + " section" + (n === 1 ? "" : "s") + " (now " + pg.was + ")")
          : (pg.title + " at /" + pg.slug + ", " + n + " section" + (n === 1 ? "" : "s") + ". Not published or in the menu until you choose.")));
        txt.appendChild(sectionList(pg));
      }
      row.appendChild(cb); row.appendChild(txt);
      wrap.appendChild(row);
    });
    var actions = el("div", "visual-actions");
    var apply = el("button", "btn btn-small", "Apply selected"); apply.type = "button";
    var skip = el("button", "btn btn-ghost btn-small", "Dismiss"); skip.type = "button";
    actions.appendChild(apply); actions.appendChild(skip); wrap.appendChild(actions);
    var done = function (text, extra) {
      actions.textContent = ""; actions.appendChild(el("p", "muted m0", text));
      if (extra) actions.appendChild(extra);
      wrap.querySelectorAll("input").forEach(function (x) { x.disabled = true; });
    };
    skip.addEventListener("click", function () { done("Dismissed. Nothing was changed."); if (previewed) reloadFrame(); });
    apply.addEventListener("click", function () {
      var on = items.filter(function (it, i) { return wrap.querySelector('input[data-i="' + i + '"]').checked; });
      if (!on.length) return;
      var texts = on.filter(function (it) { return it.kind === "text"; }).map(function (it) { return { key: it.c.key, value: it.c.value, hide: it.c.hide }; });
      var rest = {
        styles: on.filter(function (it) { return it.kind === "style"; }).map(function (it) { return { selector: it.s.selector, scope: it.s.scope, label: it.s.label, bg: it.s.bg, fg: it.s.fg || (it.s.bg ? autoText(it.s.bg) : null) }; }),
        pageUpdate: (on.filter(function (it) { return it.kind === "page"; })[0] || {}).p || null,
        newPage: (on.filter(function (it) { return it.kind === "new"; })[0] || {}).p || null,
      };
      var hasRest = rest.styles.length || rest.pageUpdate || rest.newPage;
      apply.disabled = true; apply.textContent = "Saving…";
      var fail = function (msg) { apply.disabled = false; apply.textContent = "Apply selected"; bubble("is-error", msg); };
      (texts.length ? post("/admin/content/visual/save", { via: "ai", changes: texts }) : Promise.resolve({ changed: 0 })).then(function (d1) {
        if (d1.error) return fail(d1.error);
        return (hasRest ? post("/admin/content/visual/apply", rest) : Promise.resolve({ done: [] })).then(function (d2) {
          if (d2.error) return fail((d1.changed ? "The wording was saved, but: " : "") + d2.error);
          var bits = [];
          if (d1.changed) bits.push(d1.changed + " wording change" + (d1.changed === 1 ? "" : "s"));
          if (rest.styles.length) bits.push("the colors");
          if (rest.pageUpdate) bits.push("the page's sections");
          var links = null;
          if (rest.newPage && d2.slug) {
            bits.push("a new draft page");
            links = el("div", "visual-done-links");
            var view = el("button", "btn btn-small", "Show it here"); view.type = "button";
            view.addEventListener("click", function () { frame.src = "/" + d2.slug + "?edit=1"; clear(); frame.scrollIntoView({ block: "start", behavior: "smooth" }); });
            var edit = el("a", "btn btn-ghost btn-small", "Open in the page builder ↗"); edit.href = "/admin/content/pages/" + d2.pageId; edit.target = "_blank"; edit.rel = "noopener";
            links.appendChild(view); links.appendChild(edit);
          }
          var said = bits.length > 1 ? bits.slice(0, -1).join(", ") + " and " + bits[bits.length - 1] : bits[0] || "nothing new";
          done("Applied " + said + ". Earlier versions are kept if you need them back.", links);
          history.push({ role: "assistant", text: "(Staff applied " + on.length + " of the proposals.)" });
          if (d1.changed || rest.styles.length || rest.pageUpdate) reloadFrame({ key: current && current.key, flash: texts.map(function (c) { return c.key; }) });
        });
      });
    });
    log.appendChild(wrap); log.scrollTop = log.scrollHeight;
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    bubble("is-me", text);
    input.value = ""; sendBtn.disabled = true;
    var wait = bubble("is-ai is-busy", "Thinking… (about 10–30 seconds)");
    post("/admin/content/visual/ai", { instruction: text, keys: page.keys, title: page.title, path: page.path, areas: page.areas, history: history }).then(function (d) {
      sendBtn.disabled = false; wait.remove();
      if (d.error) { bubble("is-error", d.error); return; }
      bubble("is-ai", d.reply);
      history.push({ role: "user", text: text }, { role: "assistant", text: d.reply });
      proposal(d);
    });
  });
})();
