// SRCA field app: record project visits, people served, business metrics, stories,
// photos with consent and GPS, with or without a signal. Plain JavaScript, no framework,
// so the whole app stays small enough for slow, expensive connections.
(function () {
  var app = document.getElementById("app");
  var state = { user: null, catalog: null, progress: {}, syncing: false, lastReport: null, filter: "all" };

  // ---------- helpers ----------
  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "class") el.className = attrs[k];
      else if (k === "text") el.textContent = attrs[k];
      else if (k.indexOf("on") === 0) el.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] === true) el.setAttribute(k, "");
      else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return el;
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var x = Array.from(b, function (v) { return v.toString(16).padStart(2, "0"); }).join("");
    return x.slice(0, 8) + "-" + x.slice(8, 12) + "-" + x.slice(12, 16) + "-" + x.slice(16, 20) + "-" + x.slice(20);
  }
  function today() { var d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function ago(iso) {
    if (!iso) return "never";
    var m = Math.round((Date.now() - new Date(iso)) / 60000);
    return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago";
  }
  var TYPES = { visit: "Project visit", people_served: "People served", business_metrics: "Business metrics", story: "Success story" };
  // Shown under the "Purpose of visit" tiles; changes with the tile picked.
  var TYPE_GUIDES = {
    visit: "For check-ins and progress updates. Note what you saw and add a photo if you can.",
    people_served: "Count everyone who benefited from this activity. This number goes into SRCA's impact totals.",
    business_metrics: "Enter this period's numbers for the business: employees, hours worked and monthly revenue.",
    story: "Write what happened in a few sentences, in the person's own words if you can. Approved stories can appear on the website.",
  };
  function nameFor(data, fallback) {
    var c = state.catalog || { projects: [], businesses: [] };
    var list = data.project_id ? c.projects : c.businesses;
    var id = data.project_id || data.business_id;
    var found = list.find(function (x) { return x.id === id; });
    return found ? found.name : fallback || (data.project_id ? "Project #" : "Business #") + id;
  }
  // Header lockup, the same as the main site's: logo, SR&C, and the full name.
  function lockup() {
    return h("span", { class: "lockup", "aria-label": "SR&C, Solomon Rise & Care Association" }, [
      h("img", { src: "/field/logo.png", alt: "", width: "142", height: "137" }),
      h("span", { class: "lockup-abbr", text: "SR&C" }),
      h("span", { class: "lockup-name", "aria-hidden": "true" }, [h("span", { text: "Solomon Rise &" }), h("span", { text: "Care Association" })]),
    ]);
  }
  // Navy page hero like the site's: diamonds down the edge, a short eyebrow, the headline, a wave into the page.
  function hero(cls, children) {
    return h("section", { class: "hero " + (cls || "") }, [
      h("div", { class: "hero-copy" }, [h("p", { class: "eyebrow", text: "Field app" })].concat(children)),
      h("img", { class: "hero-wave", src: "/field/wave.svg", alt: "", "aria-hidden": "true" }),
    ]);
  }
  // Pillar names for the label on each entry
  var PILLAR_NAMES = { edu: "Education", needs: "Basic Needs", jobs: "Job Creation" };
  // Which pillar an entry belongs to, for its colored edge. SRCA businesses are Job Creation.
  function pillarOf(data) {
    if (data.business_id) return "jobs";
    var c = state.catalog || { projects: [] };
    var p = c.projects.find(function (x) { return x.id === data.project_id; });
    var name = String(p && p.pillar || "").toLowerCase();
    return name.indexOf("educ") >= 0 ? "edu" : name.indexOf("basic") >= 0 ? "needs" : name.indexOf("job") >= 0 ? "jobs" : "none";
  }
  // "2026-12-03" -> "Thu 3 Dec" (and the year when it isn't this year)
  function niceDate(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || "");
    if (!m) return ymd || "";
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    var out = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
    return d.getFullYear() === new Date().getFullYear() ? out : out + " " + d.getFullYear();
  }
  function when(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }
  function toast(msg) {
    var t = h("div", { class: "toast", role: "status", text: msg });
    document.body.append(t);
    setTimeout(function () { t.remove(); }, 3000);
  }

  // ---------- sync ----------
  async function sync(manual) {
    if (state.syncing) return;
    state.syncing = true; renderStatus();
    var report = await FieldSync.run({ onProgress: function (entryUuid, frac) { state.progress[entryUuid] = frac; renderStatus(); } });
    state.syncing = false; state.progress = {}; state.lastReport = report;
    state.catalog = await FieldDB.get("kv", "catalog");
    if (report.error === "auth") return showLogin("Your sign-in has expired or was turned off. Please sign in again; your saved entries are kept.");
    if (report.photoErrors) toast(report.photoErrors + " photo" + (report.photoErrors === 1 ? "" : "s") + " couldn't upload. Open the entry marked “Photo problem” to see why.");
    else if (manual && report.error === "offline") toast("No connection. Entries are saved on this phone and will upload later.");
    else if (manual && report.error) toast("Couldn't finish syncing: " + report.error);
    else if (manual) toast("Up to date.");
    if (current === "home") showHome();
  }
  // Sync when the connection returns, when the app opens, and every 2 minutes while open.
  window.addEventListener("online", function () { sync(false); });
  window.addEventListener("offline", renderStatus);
  setInterval(function () { if (navigator.onLine) sync(false); }, 120000);
  function askBackgroundSync() {
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready.then(function (reg) { if (reg.sync) reg.sync.register("field-sync").catch(function () {}); });
    }
  }

  // ---------- screens ----------
  var current = null;
  var onLeave = null; // cleanup for the screen being left (the form's GPS watch)
  function screen(name, nodes) {
    if (onLeave) { onLeave(); onLeave = null; }
    current = name; app.dataset.screen = name; app.replaceChildren.apply(app, nodes); window.scrollTo(0, 0);
  }

  // After signing in (password, or an admin's hand-off from the admin site).
  async function signedIn(body) {
    var prev = await FieldDB.get("kv", "user");
    await claimUnowned(prev); // whatever is unsent belongs to whoever was signed in before
    if (prev && prev.id !== body.user.id) {
      await FieldDB.del("kv", "pull_since"); await FieldDB.del("kv", "pull_full_at"); // re-fetch "mine" for the new person
    }
    await FieldDB.put("kv", body.token, "token");
    await FieldDB.put("kv", body.user, "user");
    await FieldDB.put("kv", false, "auth_error");
    state.user = body.user;
    await sync(false);
    showHome();
  }

  function showLogin(message) {
    var err = h("p", { class: "error", role: "alert", hidden: !message, text: message || "" });
    var form = h("form", { class: "stack", onsubmit: async function (e) {
      e.preventDefault();
      err.hidden = true;
      if (!navigator.onLine) { err.textContent = "Signing in needs a connection the first time. After that the app works offline."; err.hidden = false; return; }
      var btn = form.querySelector("button"); btn.disabled = true; btn.textContent = "Signing in…";
      try {
        var res = await fetch("/field/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: form.email.value.trim(), password: form.password.value, label: navigator.userAgent.includes("Android") ? "Android phone" : "Phone" }) });
        var body = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(body.error || "Couldn't sign in.");
        await signedIn(body);
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false;
      } finally { btn.disabled = false; btn.textContent = "Sign in"; }
    } }, [
      h("label", { for: "email", text: "Email" }), h("input", { id: "email", name: "email", type: "email", inputmode: "email", autocapitalize: "none", autocorrect: "off", spellcheck: "false", autocomplete: "username", required: true }),
      h("label", { for: "password", text: "Password" }), h("input", { id: "password", name: "password", type: "password", autocomplete: "current-password", required: true }),
      err,
      h("button", { class: "btn", type: "submit", text: "Sign in" }),
    ]);
    screen("login", [
      h("header", { class: "welcome" }, [
        h("img", { class: "welcome-logo", src: "/field/logo.png", alt: "Solomon Rise & Care Association", width: "142", height: "137" }),
        h("h1", { text: "SR&C Field" }),
      ]),
      h("main", { class: "page" }, [h("div", { class: "card" }, [h("h2", { text: "Field staff sign in" }), h("p", { class: "muted", text: "Use the field account an SRCA admin made for you." }), form])]),
    ]);
  }

  var statusEl = null;
  async function renderStatus() {
    if (!statusEl) return;
    var entries = await FieldDB.all("entries");
    var photos = await FieldDB.all("photos");
    var waiting = entries.filter(function (e) { return e.sync_state === "pending" && !heldEntry(e); }).length;
    var photoWaiting = photos.filter(function (p) { return !p.complete && !p.failed && !heldPhoto(p); }).length;
    var photoFailed = photos.filter(function (p) { return p.failed; }).length;
    var last = await FieldDB.get("kv", "last_sync");
    var plural = function (n, one, many) { return n + " " + (n === 1 ? one : many); };
    var queued = [waiting ? plural(waiting, "entry", "entries") : null, photoWaiting ? plural(photoWaiting, "photo", "photos") : null].filter(Boolean).join(" and ");
    var title, lead = "Last synced " + ago(last) + ".";
    if (!navigator.onLine) {
      title = "You're offline.";
      lead = (queued ? queued + " saved on this phone. They upload when you have a signal. " : "Everything you record saves on this phone. ") + lead;
    } else if (state.syncing) title = "Uploading…";
    else if (photoFailed) { title = plural(photoFailed, "photo", "photos") + " couldn't upload."; lead = "Open the entry marked “Photo problem” to fix it. " + lead; }
    else if (queued) title = queued + " waiting to upload.";
    else title = "Everything is uploaded.";
    statusEl.replaceChildren(h("strong", { class: "status-title", text: title }), h("span", { class: "lead", text: lead }));
    var band = statusEl.closest(".status");
    if (band) band.dataset.state = !navigator.onLine ? "offline" : photoFailed ? "problem" : queued || state.syncing ? "waiting" : "online";
  }

  function failedPhoto(e, photos) {
    return photos.find(function (p) { return p.entry_uuid === e.client_uuid && p.failed; }) || null;
  }
  // ---------- shared phones ----------
  // A change made while one person was signed in uploads only when that person is signed in,
  // so the server credits whoever really did the work. Another person's unsent work is "held".
  function myId() { return state.user && state.user.id; }
  function firstName(n) { return String(n || "a teammate").split(" ")[0]; }
  function heldEntry(e) { return (e.sync_state === "pending" || e.sync_state === "conflict") && FieldSync.heldFrom(myId())(e); }
  function heldPhoto(p) { return !p.complete && FieldSync.heldFrom(myId())({ pending_by: p.added_by }); }
  // Unsent changes saved before this update have no owner yet: they belong to whoever was signed in.
  async function claimUnowned(user) {
    if (!user) return;
    var entries = await FieldDB.all("entries"), photos = await FieldDB.all("photos");
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if ((e.sync_state === "pending" || e.sync_state === "conflict") && !e.pending_by) { e.pending_by = user.id; e.pending_by_name = user.name; await FieldDB.put("entries", e); }
    }
    for (var j = 0; j < photos.length; j++) {
      var p = photos[j];
      if (!p.complete && !p.added_by) { p.added_by = user.id; p.added_by_name = user.name; await FieldDB.put("photos", p); }
    }
  }
  // Who has unsent work on this phone, other than the signed-in person: [{ name, count }]
  async function heldWork() {
    var by = {};
    (await FieldDB.all("entries")).filter(heldEntry).forEach(function (e) { by[e.pending_by_name] = (by[e.pending_by_name] || 0) + 1; });
    (await FieldDB.all("photos")).filter(heldPhoto).forEach(function (p) { by[p.added_by_name] = (by[p.added_by_name] || 0) + 1; });
    return Object.keys(by).map(function (n) { return { name: n, count: by[n] }; });
  }

  function badge(e, photos) {
    var mine = photos.filter(function (p) { return p.entry_uuid === e.client_uuid; });
    var unsent = mine.filter(function (p) { return !p.complete && !p.failed; }).length;
    if (heldEntry(e)) return h("span", { class: "badge warn", text: "Waiting for " + firstName(e.pending_by_name) });
    if (mine.some(function (p) { return p.failed; })) return h("span", { class: "badge warn", text: "Photo problem" });
    if (e.sync_state === "pending" || e.sync_state === "conflict") return h("span", { class: "badge", text: "Saved on phone" });
    if (e.sync_state === "proposed") return h("span", { class: "badge warn", text: "Your edit · waiting for reviewer" });
    if (state.progress[e.client_uuid] != null) return h("span", { class: "badge", text: "Uploading " + Math.round(state.progress[e.client_uuid] * 100) + "%" });
    if (unsent) return h("span", { class: "badge", text: unsent + " photo" + (unsent === 1 ? "" : "s") + " waiting" });
    if (e.review_status === "approved") return h("span", { class: "badge ok", text: "Approved" });
    if (e.review_status === "rejected") return h("span", { class: "badge bad", text: "Rejected" });
    return h("span", { class: "badge ok", text: "Synced · waiting for review" });
  }

  async function showHome() {
    // Newest first: by the date of the visit, then when it was recorded.
    function sortKey(e) { return String(e.entry_date || "") + "|" + String(e.created_at || e.changed_at || ""); }
    var everything = (await FieldDB.all("entries")).sort(function (a, b) { return sortKey(b).localeCompare(sortKey(a)); });
    var isMine = function (e) { // entries made on this phone are mine; the server says for the rest
      if (e.pending_by && !e.base_version) return e.pending_by === myId(); // made here, not uploaded yet: whoever made it
      return e.mine !== false;
    };
    var entries = state.filter === "mine" ? everything.filter(isMine) : everything;
    var photos = await FieldDB.all("photos");
    var held = await heldWork();
    statusEl = h("p", { class: "status-text", role: "status" });
    var OUTCOME = { applied: "Reviewer used your edit", dismissed: "Reviewer kept another version", superseded: "Replaced by your newer edit" };
    var list = h("ul", { class: "entries" }, entries.map(function (e) {
      var local = photos.filter(function (p) { return p.entry_uuid === e.client_uuid; }).length;
      var count = Math.max(local, e.server_photos || 0);
      var by = isMine(e) ? "You" : (e.recorded_by_name || (e.pending_by && !e.base_version ? e.pending_by_name : null) || "SRCA staff");
      var others = (e.pending_edits || 0) - (e.sync_state === "proposed" ? 1 : 0);
      return h("li", {}, [h("button", { class: "entry pillar-" + pillarOf(e.data), type: "button", onclick: function () {
        if (heldEntry(e)) return toast(e.pending_by_name + " has an unsent change to this entry. It will upload when " + firstName(e.pending_by_name) + " signs in on this phone.");
        showForm(e);
      } }, [
        h("span", { class: "entry-main" }, [
          PILLAR_NAMES[pillarOf(e.data)] ? h("span", { class: "entry-pillar", text: PILLAR_NAMES[pillarOf(e.data)] }) : null,
          h("strong", { text: nameFor(e.data, e.subject) }),
          h("small", { text: TYPES[e.data.entry_type] + " on " + niceDate(e.data.entry_date) + ", by " + (by === "You" ? "you" : by) }),
          count || (e.data.location_source && e.data.location_source !== "gps") ? h("small", { class: "entry-extra", text: [
            count ? count + " photo" + (count === 1 ? "" : "s") : null,
            e.data.location_source && e.data.location_source !== "gps" ? "no GPS" : null,
          ].filter(Boolean).join(", ") }) : null,
          e.updated_by_name && e.updated_by_name !== e.recorded_by_name ? h("small", { class: "muted", text: "Last changed by " + e.updated_by_name }) : null,
          others > 0 ? h("small", { class: "warn-text", text: others + " proposed edit" + (others === 1 ? "" : "s") + " from the team waiting for review" }) : null,
          e.outcome && OUTCOME[e.outcome.status] ? h("small", { class: e.outcome.status === "applied" ? "ok-text" : "muted", text: OUTCOME[e.outcome.status] + (e.outcome.status === "applied" && e.outcome.fields ? " (some of it)" : "") }) : null,
          e.review_status === "rejected" && e.review_note ? h("small", { class: "bad-text", text: "Reviewer: " + e.review_note }) : null,
          e.last_error ? h("small", { class: "bad-text", text: e.last_error }) : null,
          failedPhoto(e, photos) ? h("small", { class: "bad-text", text: "Photo couldn't upload: " + failedPhoto(e, photos).last_error }) : null,
        ]),
        badge(e, photos),
      ])]);
    }));
    function tab(key, label, n) {
      return h("button", { class: "tab" + (state.filter === key ? " is-active" : ""), type: "button", "aria-pressed": state.filter === key ? "true" : "false",
        text: label + " (" + n + ")", onclick: function () { state.filter = key; showHome(); } });
    }
    screen("home", [
      h("header", { class: "bar" }, [
        lockup(),
        h("button", { class: "header-btn", type: "button", text: "Sign out", onclick: signOut }),
      ]),
      hero("status", [
        statusEl,
        h("button", { class: "btn btn-sun btn-small", type: "button", text: "Sync now", onclick: function () { sync(true); } }),
      ]),
      h("main", { class: "page" }, [
        held.length ? h("p", { class: "note", role: "note", text: held.map(function (x) {
          return x.name + " has " + x.count + " unsent item" + (x.count === 1 ? "" : "s") + " on this phone. " +
            "They'll upload when " + firstName(x.name) + " signs in here, so they're credited to " + firstName(x.name) + ".";
        }).join(" ") }) : null,
        h("button", { class: "btn big", type: "button", text: "+ New entry", onclick: function () { showForm(null); } }),
        h("h2", { text: "Entries" }),
        h("div", { class: "tabs", role: "group", "aria-label": "Show entries" }, [tab("all", "Everyone", everything.length), tab("mine", "Mine", everything.filter(isMine).length)]),
        h("p", { class: "muted small", text: "Anyone on the team can open and edit any entry, even offline. Edits to an entry other people are working on go to a reviewer, who chooses what to keep." }),
        entries.length ? list : h("p", { class: "muted", text: state.filter === "mine" ? "You haven't recorded anything yet. Tap New entry to start. It works without a signal." : "Nothing recorded yet. Tap New entry to start. It works without a signal." }),
      ]),
    ]);
    renderStatus();
  }

  async function signOut() {
    var entries = await FieldDB.all("entries");
    var photos = await FieldDB.all("photos");
    var unsent = entries.filter(function (e) { return (e.sync_state === "pending" || e.sync_state === "conflict") && !heldEntry(e); }).length +
      photos.filter(function (p) { return !p.complete && !heldPhoto(p); }).length;
    if (unsent && !confirm(unsent + " item(s) haven't uploaded yet and will be lost if you sign out. Sign out anyway?")) return;
    var token = await FieldDB.get("kv", "token");
    if (navigator.onLine && token) FieldSync.api("/logout", { method: "POST", json: {} }, token).catch(function () {});
    // Clear this person's data, but keep teammates' unsent work for when they sign in.
    var keepPhotos = photos.filter(heldPhoto);
    var keepEntry = {};
    entries.filter(heldEntry).forEach(function (e) { keepEntry[e.client_uuid] = true; });
    keepPhotos.forEach(function (p) { keepEntry[p.entry_uuid] = true; });
    for (var i = 0; i < photos.length; i++) if (keepPhotos.indexOf(photos[i]) < 0) await FieldDB.del("photos", photos[i].uuid);
    for (var j = 0; j < entries.length; j++) if (!keepEntry[entries[j].client_uuid]) await FieldDB.del("entries", entries[j].client_uuid);
    var keys = ["token", "user", "auth_error", "last_sync", "pull_since", "pull_full_at"];
    for (var k = 0; k < keys.length; k++) await FieldDB.del("kv", keys[k]);
    state.user = null;
    showLogin();
  }

  // ---------- new / edit entry ----------
  async function showForm(existing) {
    var catalog = state.catalog || { projects: [], businesses: [] };
    var data = existing ? Object.assign({}, existing.data) : { entry_date: today(), entry_type: "visit" };
    var entryUuid = existing ? existing.client_uuid : uuid();
    var photos = existing ? await FieldDB.byEntry(entryUuid) : [];
    var newPhotos = [];
    var err = h("p", { class: "error", role: "alert", hidden: true });

    // What: project or business, and entry type.
    var what = h("select", { id: "what", required: true }, [h("option", { value: "", text: "Choose…" })].concat(
      catalog.projects.length ? [h("optgroup", { label: "Projects" }, catalog.projects.map(function (p) {
        return h("option", { value: "p" + p.id, text: p.name + " (" + p.province + ")", selected: data.project_id === p.id });
      }))] : [],
      catalog.businesses.length ? [h("optgroup", { label: "SRCA businesses" }, catalog.businesses.map(function (b) {
        return h("option", { value: "b" + b.id, text: b.name, selected: data.business_id === b.id });
      }))] : []));
    var typeBox = h("div", { class: "choices", role: "radiogroup", "aria-labelledby": "purpose-label" });
    var typeGuide = h("p", { class: "muted small type-guide", "aria-live": "polite" });
    var metrics = h("div", { class: "stack" });

    function isBusiness() { return what.value.charAt(0) === "b"; }
    function drawTypes() {
      var allowed = isBusiness() ? ["visit", "business_metrics", "story"] : ["visit", "people_served", "story"];
      if (allowed.indexOf(data.entry_type) < 0) data.entry_type = allowed[0];
      typeBox.replaceChildren.apply(typeBox, allowed.map(function (t) {
        return h("label", { class: "choice" }, [
          h("input", { type: "radio", name: "entry_type", value: t, checked: data.entry_type === t, onchange: function () { data.entry_type = t; drawMetrics(); } }),
          h("span", { class: "choice-title", text: TYPES[t] }),
        ]);
      }));
      drawMetrics();
    }
    function numField(key, label, hint) {
      return h("div", { class: "field" }, [
        h("label", { for: key, text: label }),
        h("input", { id: key, name: key, type: "number", inputmode: "decimal", min: "0", step: "any", value: data[key] != null ? data[key] : "" }),
        hint ? h("small", { class: "muted", text: hint }) : null,
      ]);
    }
    function drawMetrics() {
      var t = data.entry_type;
      typeGuide.textContent = TYPE_GUIDES[t] || "";
      var nodes = [];
      if (t === "visit" || t === "people_served") nodes.push(numField("people_served", "People served", t === "visit" ? "Optional for a visit." : null));
      if (t === "business_metrics") {
        nodes.push(numField("employees", "Employees"), numField("hours_worked", "Hours worked (this period)"), numField("monthly_revenue", "Monthly revenue (SBD)"));
      }
      metrics.replaceChildren.apply(metrics, nodes);
    }
    what.addEventListener("change", drawTypes);

    // Where: GPS, captured automatically (phone GPS works without a data connection).
    // The phone keeps listening the whole time the form is open and keeps the most accurate
    // reading. With no signal a first fix can take a minute or more, and indoors it may never
    // come, so if there's still no fix at Save the entry uses the chosen project's (or
    // business's) saved location instead, marked as "no GPS" for the reviewer.
    var gotGps = data.latitude != null && (!data.location_source || data.location_source === "gps");
    var gpsProblem = "";
    var watchId = null;
    var takeNext = false; // "Try again / update location": use the next reading even if less accurate (they may have moved)
    var gpsText = h("p", { class: "muted", role: "status" });
    function chosen() {
      if (!what.value) return null;
      var list = isBusiness() ? catalog.businesses : catalog.projects;
      return list.find(function (x) { return x.id === Number(what.value.slice(1)); }) || null;
    }
    function fallbackText() {
      var item = chosen();
      if (!item) return "If it doesn't come through, saving will use the project's saved location.";
      if (item.latitude === null) return item.name + " has no saved location, so this entry needs a GPS reading.";
      return "If it doesn't come through, saving will use " + item.name + "'s saved location (approximate).";
    }
    function showGps() {
      gpsText.className = "gps " + (gotGps ? "ok" : "wait");
      if (gotGps) {
        gpsText.textContent = "Location saved: " + Number(data.latitude).toFixed(5) + ", " + Number(data.longitude).toFixed(5) + (data.gps_accuracy_m != null ? " (±\u00a0" + Math.round(data.gps_accuracy_m) + "\u00a0m)" : "");
      } else {
        gpsText.textContent = (gpsProblem || "Getting your location… (outdoors works best; with no signal this can take a minute)") + " " + fallbackText();
      }
    }
    function stopGps() { if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }
    function getGps() {
      if (!navigator.geolocation) { gpsProblem = "This phone can't share its location."; showGps(); return; }
      stopGps();
      gpsProblem = "";
      showGps();
      watchId = navigator.geolocation.watchPosition(function (pos) {
        var acc = Math.round(pos.coords.accuracy * 10) / 10;
        if (!takeNext && gotGps && data.gps_accuracy_m != null && acc >= data.gps_accuracy_m) return; // keep the better reading
        takeNext = false;
        data.latitude = Number(pos.coords.latitude.toFixed(6)); data.longitude = Number(pos.coords.longitude.toFixed(6));
        data.gps_accuracy_m = acc; data.location_source = "gps";
        gotGps = true; gpsProblem = "";
        showGps();
        if (acc <= 15) stopGps(); // accurate enough: stop to save battery
      }, function (e) {
        if (gotGps) return;
        if (e.code === 1) { stopGps(); gpsProblem = "Location is blocked. Allow location for this app in the phone's settings, then tap Try again."; }
        else gpsProblem = "No GPS fix yet, still trying. Moving outdoors helps.";
        showGps();
      }, { enableHighAccuracy: true, timeout: 60000, maximumAge: 60000 });
    }
    what.addEventListener("change", showGps);

    // Photos with consent for each person shown.
    var photoList = h("div", { class: "stack" });
    function drawPhotos() {
      var cards = photos.map(function (p) { return photoCard(p, true); }).concat(newPhotos.map(function (p) { return photoCard(p, false); }));
      photoList.replaceChildren.apply(photoList, cards);
    }
    function photoCard(p, saved) {
      var img = h("img", { alt: "Photo " + (p.consents && p.consents.length ? "of " + p.consents.map(function (c) { return c.person_name; }).join(", ") : ""), width: "96", height: "72" });
      img.src = URL.createObjectURL(p.blob);
      if (saved && p.failed) {
        return h("div", { class: "photo" }, [img, h("div", { class: "stack grow" }, [
          h("span", { class: "bad-text", text: "Couldn't upload: " + (p.last_error || "the server refused it.") }),
          h("button", { class: "btn ghost small", type: "button", text: "Try again", onclick: async function () {
            p.failed = false; p.last_error = null;
            await FieldDB.put("photos", p);
            drawPhotos();
            if (!navigator.onLine) return toast("It will try again when you have a signal.");
            await sync(false);
            Object.assign(p, await FieldDB.get("photos", p.uuid)); // show how the retry went
            if (current === "form") drawPhotos();
            if (p.complete) toast("Photo uploaded.");
          } }),
          h("button", { class: "link", type: "button", text: "Remove photo", onclick: async function () {
            if (!confirm("Remove this photo from the phone? It hasn't been uploaded.")) return;
            await FieldDB.del("photos", p.uuid);
            photos.splice(photos.indexOf(p), 1);
            drawPhotos();
          } }),
        ])]);
      }
      if (saved) {
        return h("div", { class: "photo" }, [img, h("span", { class: "muted", text: (p.complete ? "Uploaded" : "Waiting to upload") + " · " + (p.consents.length ? p.consents.length + " person(s), consent recorded" : "No people shown") })]);
      }
      var people = h("div", { class: "stack" });
      function drawPeople() {
        people.replaceChildren.apply(people, p.consents.map(function (c, i) {
          var guardian = h("div", { class: "stack", hidden: !c.is_minor }, [
            h("label", { text: "Guardian's name" }),
            h("input", { value: c.guardian_name || "", oninput: function (e) { c.guardian_name = e.target.value; } }),
            h("label", { class: "check" }, [h("input", { type: "checkbox", checked: !!c.guardian_consent, onchange: function (e) { c.guardian_consent = e.target.checked; } }), "The guardian gave consent"]),
          ]);
          return h("fieldset", { class: "person" }, [
            h("legend", { text: "Person " + (i + 1) }),
            h("label", { text: "Name" }),
            h("input", { value: c.person_name || "", oninput: function (e) { c.person_name = e.target.value; } }),
            h("label", { class: "check" }, [h("input", { type: "checkbox", checked: !!c.consent_given, onchange: function (e) { c.consent_given = e.target.checked; } }), "Gave consent to be photographed and shown publicly"]),
            h("label", { class: "check" }, [h("input", { type: "checkbox", checked: !!c.is_minor, onchange: function (e) { c.is_minor = e.target.checked; guardian.hidden = !c.is_minor; } }), "This person is a child (under 18)"]),
            guardian,
            h("button", { class: "link", type: "button", text: "Remove person", onclick: function () { p.consents.splice(i, 1); drawPeople(); } }),
          ]);
        }));
      }
      drawPeople();
      var addBtn = h("button", { class: "btn ghost small", type: "button", text: "+ Add a person in this photo", hidden: !!p.no_people, onclick: function () { p.consents.push({}); drawPeople(); } });
      people.hidden = !!p.no_people;
      return h("div", { class: "photo new" }, [
        img,
        h("div", { class: "stack grow" }, [
          h("label", { class: "check" }, [h("input", { type: "checkbox", checked: !!p.no_people, onchange: function (e) { p.no_people = e.target.checked; addBtn.hidden = p.no_people; people.hidden = p.no_people; } }), "No people can be identified"]),
          people,
          addBtn,
          h("button", { class: "link", type: "button", text: "Remove photo", onclick: function () { newPhotos.splice(newPhotos.indexOf(p), 1); drawPhotos(); } }),
        ]),
      ]);
    }
    // Photos are shrunk on the phone (max 1280 px, at most ~250 KB) before saving, so they
    // upload quickly on slow 3G and keep public pages light. Busy scenes come out bigger, so
    // the quality steps down until the photo fits. Redrawing on a canvas also strips the
    // camera's hidden data, including the GPS location in the file.
    var PHOTO_MAX_BYTES = 250 * 1024;
    async function compress(file) {
      var bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      var scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
      var canvas = document.createElement("canvas");
      canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
      canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
      var toJpeg = function (q) { return new Promise(function (res) { canvas.toBlob(res, "image/jpeg", q); }); };
      var qualities = [0.72, 0.62, 0.52, 0.42], blob;
      for (var i = 0; i < qualities.length; i++) {
        blob = await toJpeg(qualities[i]);
        if (blob && blob.size <= PHOTO_MAX_BYTES) break;
      }
      if (blob && blob.size > PHOTO_MAX_BYTES) { // still too big (very busy scene): go smaller
        var small = document.createElement("canvas");
        small.width = Math.round(canvas.width * 0.75); small.height = Math.round(canvas.height * 0.75);
        small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
        blob = await new Promise(function (res) { small.toBlob(res, "image/jpeg", 0.5); });
      }
      return blob;
    }
    var fileInput = h("input", { type: "file", accept: "image/*", capture: "environment", class: "sr-only", id: "photo-input", onchange: async function (e) {
      var files = Array.from(e.target.files || []);
      for (var i = 0; i < files.length; i++) {
        try { newPhotos.push({ uuid: uuid(), entry_uuid: entryUuid, blob: await compress(files[i]), consents: [], no_people: false, complete: false }); }
        catch (ex) { toast("Couldn't read that photo."); }
      }
      e.target.value = "";
      drawPhotos();
    } });

    var note = h("textarea", { id: "note", rows: "4", maxlength: "2000" }, [data.note || ""]);
    var date = h("input", { id: "entry_date", type: "date", value: data.entry_date, max: today() });

    async function save(e) {
      e.preventDefault();
      err.hidden = true;
      var problems = [];
      if (!what.value) problems.push("Choose a project or business.");
      data.project_id = isBusiness() || !what.value ? null : Number(what.value.slice(1));
      data.business_id = isBusiness() ? Number(what.value.slice(1)) : null;
      data.entry_date = date.value;
      if (!data.entry_date) problems.push("Choose the date.");
      if (!gotGps) {
        var item = chosen();
        if (item && item.latitude === null) problems.push(item.name + " has no saved location, so this entry needs a GPS reading. Move outdoors and tap Try again.");
        // The server looks up the saved location itself; the copy here is just for this phone.
        data.location_source = "site";
        data.latitude = item && item.latitude != null ? item.latitude : null;
        data.longitude = item && item.longitude != null ? item.longitude : null;
        data.gps_accuracy_m = null;
      }
      ["people_served", "employees", "hours_worked", "monthly_revenue"].forEach(function (k) {
        var input = metrics.querySelector("#" + k);
        data[k] = input && input.value !== "" ? Number(input.value) : null;
        if (data[k] != null && (!(data[k] >= 0))) problems.push(k.replace("_", " ") + " must be zero or more.");
      });
      if (data.entry_type === "people_served" && data.people_served == null) problems.push("Enter how many people were served.");
      if (data.entry_type === "business_metrics" && data.employees == null && data.hours_worked == null && data.monthly_revenue == null) problems.push("Enter at least one business number.");
      data.note = note.value.trim() || null;
      if (data.entry_type === "story" && !data.note) problems.push("Write the story in the note.");
      newPhotos.forEach(function (p, i) {
        if (p.no_people) { p.consents = []; return; }
        if (!p.consents.length) problems.push("Photo " + (i + 1) + ": add each person shown, or tick “No people can be identified”.");
        p.consents.forEach(function (c) {
          if (!c.person_name || !c.person_name.trim()) problems.push("Photo " + (i + 1) + ": every person needs a name.");
          else if (!c.consent_given) problems.push("Photo " + (i + 1) + ": " + c.person_name + " must give consent, or remove the photo.");
          else if (c.is_minor && (!c.guardian_name || !c.guardian_consent)) problems.push("Photo " + (i + 1) + ": " + c.person_name + " is a child, so the guardian's name and consent are needed.");
        });
      });
      if (problems.length) { err.replaceChildren.apply(err, problems.map(function (p) { return h("span", { text: p }); })); err.hidden = false; err.scrollIntoView({ block: "center" }); return; }

      var record = existing ? Object.assign({}, existing) : { client_uuid: entryUuid, base_version: 0, created_at: new Date().toISOString(), mine: true };
      // Editing an entry that's already on the server starts a new edit (its own id), which
      // remembers the version it started from. Re-saving before it uploads keeps the same one.
      if (existing && existing.sync_state !== "pending" && existing.base_version) {
        record.edit_uuid = uuid();
        if (!record.base_data) record.base_data = Object.assign({}, existing.data);
      }
      record.data = Object.assign({}, data);
      record.sync_state = "pending";
      record.pending_by = state.user && state.user.id; record.pending_by_name = state.user && state.user.name;
      record.outcome = null;
      record.updated_at = new Date().toISOString();
      await FieldDB.put("entries", record);
      for (var i = 0; i < newPhotos.length; i++) {
        var p = newPhotos[i];
        await FieldDB.put("photos", { uuid: p.uuid, entry_uuid: entryUuid, added_by: state.user && state.user.id, added_by_name: state.user && state.user.name, blob: p.blob, consents: p.consents.map(function (c) {
          return { person_name: c.person_name.trim(), consent_given: true, is_minor: !!c.is_minor, guardian_name: c.is_minor ? c.guardian_name.trim() : null, guardian_consent: !!(c.is_minor && c.guardian_consent) };
        }), complete: false, created_at: new Date().toISOString() });
      }
      toast((navigator.onLine ? "Saved. Uploading…" : "Saved on this phone. It will upload when you have a signal.") + (gotGps ? "" : " (No GPS: used the saved location.)"));
      askBackgroundSync();
      showHome();
      if (navigator.onLine) sync(false);
    }

    screen("form", [
      h("header", { class: "bar" }, [
        h("button", { class: "link back-link", type: "button", text: "← Back", onclick: showHome }),
        h("strong", { text: existing ? "Edit entry" : "New entry" }),
      ]),
      h("main", { class: "page" }, [
        existing ? h("p", { class: "muted small", text: "Recorded by " + (existing.mine !== false ? "you" : existing.recorded_by_name || "SRCA staff") + (existing.updated_by_name ? " · last changed by " + existing.updated_by_name : "") + (existing.changed_at ? " · " + when(existing.changed_at) : "") }) : null,
        existing && existing.sync_state === "proposed" ? h("p", { class: "note", text: "Your edit to this entry is waiting for a reviewer. You're seeing your version. Saving again replaces your earlier edit." }) : null,
        existing && existing.base_version && (existing.mine === false || existing.review_status === "approved" || existing.pending_edits) && existing.sync_state !== "proposed"
          ? h("p", { class: "note", text: existing.mine === false
              ? "This is a teammate's entry. Your changes go to a reviewer as a proposed edit, next to anyone else's edits, and the reviewer chooses what to keep."
              : existing.review_status === "approved"
                ? "This entry is approved and public. Your changes go to a reviewer as a proposed edit; the public page keeps the current version until they decide."
                : "Teammates have edits waiting on this entry, so your changes go to a reviewer as a proposed edit too." }) : null,
        h("form", { class: "stack", onsubmit: save, novalidate: true }, [
          h("h2", { text: "What" }),
          h("label", { for: "what", text: "Project or business" }), what,
          h("span", { class: "group-label", id: "purpose-label", text: "Purpose of visit" }),
          typeBox,
          typeGuide,
          h("h2", { text: "When and where" }),
          h("label", { for: "entry_date", text: "Date" }), date,
          gpsText,
          h("button", { class: "btn ghost small", type: "button", text: "Try again / update location", onclick: function () { takeNext = true; getGps(); } }),
          h("h2", { text: "Numbers" }), metrics,
          h("h2", { text: "Photos" }),
          h("p", { class: "muted", text: "Record consent for every person shown. Children need their guardian's consent." }),
          existing && existing.server_photos > photos.filter(function (p) { return p.complete; }).length ? h("p", { class: "muted small", text: (existing.server_photos - photos.filter(function (p) { return p.complete; }).length) + " more photo(s) from teammates are on the server. Photos you add here are added alongside them." }) : null,
          photoList,
          fileInput,
          h("label", { for: "photo-input", class: "btn ghost", text: "+ Take or add a photo" }),
          h("h2", { text: "Note" }),
          h("label", { for: "note", class: "sr-only", text: "Note" }), note,
          err,
          h("button", { class: "btn big", type: "submit", text: "Save" }),
        ]),
      ]),
    ]);
    onLeave = stopGps;
    drawTypes();
    drawPhotos();
    if (gotGps) showGps(); else getGps();
  }

  // ---------- start ----------
  (async function start() {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/field/sw.js", { scope: "/field/" }).catch(function () {});
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); // ask the phone not to clear saved entries
    var token = await FieldDB.get("kv", "token");
    state.user = await FieldDB.get("kv", "user");
    await claimUnowned(state.user);
    state.catalog = await FieldDB.get("kv", "catalog");
    // Opened from the admin site: swap the one-time code in the address for a sign-in.
    var handoff = /^#handoff=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (handoff) {
      history.replaceState(null, "", location.pathname);
      try {
        var res = await fetch("/field/api/handoff", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: handoff[1] }) });
        var body = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(body.error || "Couldn't sign in from the admin site.");
        return await signedIn(body);
      } catch (ex) {
        if (!token) return showLogin(ex.message);
      }
    }
    if (!token || await FieldDB.get("kv", "auth_error")) return showLogin();
    showHome();
    sync(false);
  })();
})();
