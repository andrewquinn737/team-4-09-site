// Admin > Pages & stories > Visual editor (views/admin/site-visual.ejs). The public site runs in
// the frame in edit mode (public/js/visual-frame.js); clicking its wording opens the edit box
// here. The AI chat proposes changes to the page's wording; nothing is saved until staff press Apply.
(function () {
  var root = document.getElementById("visual");
  if (!root) return;
  var CSRF = root.dataset.csrf, canEdit = root.dataset.canEdit === "1";
  var frame = document.getElementById("visual-frame");
  var $ = function (id) { return document.getElementById(id); };
  var pick = $("visual-page"), openLink = $("visual-open");
  var box = $("visual-edit"), hint = $("visual-hint");
  var kindEl = $("ve-kind"), whereEl = $("ve-where"), valueEl = $("ve-value"), hideEl = $("ve-hide"), origEl = $("ve-orig");
  var saveBtn = $("ve-save"), resetBtn = $("ve-reset"), statusEl = $("ve-status");
  var page = { path: "/", title: "", keys: [] }, current = null, pendingFlash = null, pendingSelect = null;

  function post(url, body) {
    return fetch(url, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "x-csrf-token": CSRF },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return { error: r.status === 403 ? "Your session expired. Refresh this page and try again." : "Something went wrong. Try again." }; });
    }, function () { return { error: "Couldn't reach the server. Check your connection and try again." }; });
  }
  function tell(msg) { frame.contentWindow && frame.contentWindow.postMessage(msg, location.origin); }
  function reloadFrame(select, flash) { pendingSelect = select || null; pendingFlash = flash || null; tell({ type: "srca-reload" }); }
  function go(path) { frame.src = path + (path.indexOf("?") >= 0 ? "&" : "?") + "edit=1"; closeBox(); }

  // ---- Edit box ---------------------------------------------------------------------------------
  function closeBox() { box.hidden = true; hint.hidden = false; current = null; tell({ type: "srca-select", key: null }); }
  function fill(f) {
    current = f;
    kindEl.textContent = f.kind || "Text";
    whereEl.textContent = f.page + (f.changed ? " · changed from the original" : "");
    valueEl.value = f.value;
    hideEl.checked = f.hidden;
    valueEl.disabled = f.hidden || !canEdit;
    hideEl.disabled = saveBtn.disabled = !canEdit;
    resetBtn.hidden = !f.changed || !canEdit;
    origEl.hidden = !f.changed;
    origEl.textContent = f.changed ? "Original: " + f.fallback : "";
    statusEl.textContent = "";
    box.hidden = false; hint.hidden = true;
    if (canEdit && !f.hidden) { valueEl.focus(); valueEl.setSelectionRange(valueEl.value.length, valueEl.value.length); }
  }
  hideEl.addEventListener("change", function () { valueEl.disabled = hideEl.checked; });
  $("ve-close").addEventListener("click", closeBox);
  function save(change, msg) {
    saveBtn.disabled = true; statusEl.textContent = "Saving…";
    post("/admin/content/visual/save", { changes: [change] }).then(function (d) {
      saveBtn.disabled = false;
      if (d.error) { statusEl.textContent = d.error; return; }
      statusEl.textContent = d.changed ? msg : "Nothing changed.";
      if (d.fields && d.fields[0]) { var keep = statusEl.textContent; fill(d.fields[0]); statusEl.textContent = keep; }
      if (d.changed) reloadFrame(change.key, [change.key]);
    });
  }
  saveBtn.addEventListener("click", function () {
    if (!current) return;
    save({ key: current.key, value: valueEl.value, hide: hideEl.checked }, "Saved. It shows on the live site now.");
  });
  resetBtn.addEventListener("click", function () {
    if (!current || !window.confirm("Put back the original wording for this text?")) return;
    save({ key: current.key, reset: true }, "Put back the original wording.");
  });
  valueEl.addEventListener("keydown", function (e) { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveBtn.click(); });

  // ---- Messages from the frame ------------------------------------------------------------------
  window.addEventListener("message", function (e) {
    if (e.origin !== location.origin || e.source !== frame.contentWindow || !e.data) return;
    var d = e.data;
    if (d.type === "srca-page") {
      page = { path: d.path || "/", title: d.title || "", keys: d.keys || [] };
      openLink.href = page.path;
      var match = Array.prototype.filter.call(pick.options, function (o) { return o.value === page.path.split("?")[0]; })[0];
      if (match) pick.value = match.value;
      if (current && page.keys.indexOf(current.key) < 0) closeBox();
      if (pendingSelect) tell({ type: "srca-select", key: pendingSelect });
      if (pendingFlash) tell({ type: "srca-flash", keys: pendingFlash, scroll: pendingFlash.length > 1 });
      pendingSelect = pendingFlash = null;
    }
    if (d.type === "srca-edit") {
      post("/admin/content/visual/field", { key: d.key }).then(function (f) {
        if (f.error) { box.hidden = true; hint.hidden = false; hint.querySelector("strong").textContent = f.error; return; }
        fill(f);
      });
    }
    if (d.type === "srca-note") { statusEl.textContent = d.text; if (box.hidden) hint.querySelector("strong").textContent = d.text; }
  });
  pick.addEventListener("change", function () { go(pick.value); });

  // ---- AI chat ----------------------------------------------------------------------------------
  var form = $("vc-form");
  if (!form) return;
  var input = $("vc-input"), send = $("vc-send"), log = $("vc-log");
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
      var body = document.createElement("span");
      var k = document.createElement("strong"); k.textContent = c.kind || "Text";
      var was = document.createElement("span"); was.className = "visual-was"; was.textContent = c.was;
      var now = document.createElement("span"); now.className = "visual-now"; now.textContent = c.hide ? "(hide this)" : c.value;
      body.appendChild(k); body.appendChild(was); body.appendChild(now);
      row.appendChild(cb); row.appendChild(body);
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
      var chosen = changes.filter(function (c, i) { return wrap.querySelector('input[data-i="' + i + '"]').checked; });
      if (!chosen.length) return;
      apply.disabled = true; apply.textContent = "Saving…";
      post("/admin/content/visual/save", { via: "ai", changes: chosen.map(function (c) { return { key: c.key, value: c.value, hide: c.hide }; }) }).then(function (d) {
        if (d.error) { apply.disabled = false; apply.textContent = "Apply selected"; bubble("is-error", d.error); return; }
        done("Applied " + d.changed + " change" + (d.changed === 1 ? "" : "s") + ". Earlier versions are kept in the list editor if you need them back.");
        history.push({ role: "assistant", text: "(Staff applied " + chosen.length + " of the changes.)" });
        reloadFrame(current && current.key, chosen.map(function (c) { return c.key; }));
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
    input.value = ""; send.disabled = true;
    var wait = bubble("is-ai is-busy", "Thinking… (about 10–30 seconds)");
    post("/admin/content/visual/ai", { instruction: text, keys: page.keys, title: page.title, history: history }).then(function (d) {
      send.disabled = false; wait.remove();
      if (d.error) { bubble("is-error", d.error); return; }
      bubble("is-ai", d.reply);
      history.push({ role: "user", text: text }, { role: "assistant", text: d.reply });
      if (d.changes && d.changes.length) proposal(d.changes);
    });
  });
})();
