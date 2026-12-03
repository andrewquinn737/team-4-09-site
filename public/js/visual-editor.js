// Admin > Pages & stories > Visual editor (views/partials/visual-editor.ejs). The public site runs
// in the frame in edit mode (public/js/visual-frame.js). Clicking anything there selects it; the
// panel above the frame shows its wording (to edit) and the colors of the area it's in. The AI
// chat proposes wording changes for the page; nothing is saved until staff press Apply.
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
  var page = { path: "/", title: "", keys: [] }, current = null, block = null, pending = null, quiet = false;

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
    if (r.top < 0 || r.top > window.innerHeight - 120) panel.scrollIntoView({ block: "start", behavior: "smooth" });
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
      fillInfo(d.block.label, "Change this area's colors on the right.");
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
  function drawSwatches() { swatches($("vcol-bg"), BG, "Background"); swatches($("vcol-fg"), FG, "Text"); }
  function choose(which, value) {
    chosen[which] = value;
    drawSwatches();
    if (block) tell({ type: "srca-preview", selector: block.selector, bg: chosen.bg, fg: finalFg() });
    colStatus.textContent = "Preview only. Press Save colors to keep it.";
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
      page = { path: d.path || "/", title: d.title || "", keys: d.keys || [] };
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
  function proposal(changes) {
    var wrap = document.createElement("div");
    wrap.className = "visual-proposal";
    changes.forEach(function (c, i) {
      var row = document.createElement("label");
      row.className = "visual-change";
      var cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = true; cb.dataset.i = i;
      var txt = document.createElement("span");
      var k = document.createElement("strong"); k.textContent = c.kind || "Text";
      var was = document.createElement("span"); was.className = "visual-was"; was.textContent = c.was;
      var now = document.createElement("span"); now.className = "visual-now"; now.textContent = c.hide ? "(hide this)" : c.value;
      txt.appendChild(k); txt.appendChild(was); txt.appendChild(now);
      row.appendChild(cb); row.appendChild(txt);
      row.addEventListener("mouseenter", function () { tell({ type: "srca-flash", keys: [c.key], scroll: true }); });
      wrap.appendChild(row);
    });
    var actions = document.createElement("div"); actions.className = "visual-actions";
    var apply = document.createElement("button"); apply.type = "button"; apply.className = "btn btn-small"; apply.textContent = "Apply selected";
    var skip = document.createElement("button"); skip.type = "button"; skip.className = "btn btn-ghost btn-small"; skip.textContent = "Dismiss";
    actions.appendChild(apply); actions.appendChild(skip); wrap.appendChild(actions);
    var done = function (text) { actions.textContent = ""; var p = document.createElement("p"); p.className = "muted m0"; p.textContent = text; actions.appendChild(p); wrap.querySelectorAll("input").forEach(function (x) { x.disabled = true; }); };
    skip.addEventListener("click", function () { done("Dismissed. Nothing was changed."); });
    apply.addEventListener("click", function () {
      var picked = changes.filter(function (c, i) { return wrap.querySelector('input[data-i="' + i + '"]').checked; });
      if (!picked.length) return;
      apply.disabled = true; apply.textContent = "Saving…";
      post("/admin/content/visual/save", { via: "ai", changes: picked.map(function (c) { return { key: c.key, value: c.value, hide: c.hide }; }) }).then(function (d) {
        if (d.error) { apply.disabled = false; apply.textContent = "Apply selected"; bubble("is-error", d.error); return; }
        done("Applied " + d.changed + " change" + (d.changed === 1 ? "" : "s") + ". Earlier versions are kept in the list editor if you need them back.");
        history.push({ role: "assistant", text: "(Staff applied " + picked.length + " of the changes.)" });
        reloadFrame({ key: current && current.key, flash: picked.map(function (c) { return c.key; }) });
      });
    });
    log.appendChild(wrap); log.scrollTop = log.scrollHeight;
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    if (!page.keys.length) { bubble("is-error", "There's no editable wording on this page."); return; }
    bubble("is-me", text);
    input.value = ""; sendBtn.disabled = true;
    var wait = bubble("is-ai is-busy", "Thinking… (about 10–30 seconds)");
    post("/admin/content/visual/ai", { instruction: text, keys: page.keys, title: page.title, history: history }).then(function (d) {
      sendBtn.disabled = false; wait.remove();
      if (d.error) { bubble("is-error", d.error); return; }
      bubble("is-ai", d.reply);
      history.push({ role: "user", text: text }, { role: "assistant", text: d.reply });
      if (d.changes && d.changes.length) proposal(d.changes);
    });
  });
})();
