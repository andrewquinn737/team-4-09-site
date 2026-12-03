// Sync engine, shared by the page and the service worker (Background Sync).
// Order: 1) send new/edited entries  2) upload photos in chunks (resuming)
//        3) fetch the team's entries, review status and decisions  4) refresh the project list.
// Every step is safe to repeat: entries and photos are keyed by IDs made on the phone,
// so a retry after a dropped connection updates instead of duplicating.
(function (root) {
  var CHUNK = 256 * 1024;
  var running = null;

  function api(path, opts, token) {
    opts = opts || {};
    var headers = Object.assign({ Authorization: "Bearer " + token }, opts.json ? { "Content-Type": "application/json" } : {}, opts.headers || {});
    return fetch("/field/api" + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.json ? JSON.stringify(opts.json) : opts.body,
      cache: "no-store",
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.status === 401) { var e = new Error(body.error || "Please sign in again."); e.auth = true; throw e; }
        if (!res.ok) { var err = new Error(body.error || ("Server error " + res.status)); err.status = res.status; err.body = body; throw err; }
        return body;
      });
    });
  }

  function newId() {
    if (self.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var x = Array.from(b, function (v) { return v.toString(16).padStart(2, "0"); }).join("");
    return x.slice(0, 8) + "-" + x.slice(8, 12) + "-" + x.slice(12, 16) + "-" + x.slice(16, 20) + "-" + x.slice(20);
  }

  // Send entries made or edited on this phone. An edit to an existing entry carries the
  // version (and data) it started from, so the server can tell what this person changed.
  // Shared phones: an unsent change is uploaded only while the person who made it is signed
  // in, so the server credits the right person. pending_by / added_by are set when the change
  // is saved; records from before this have none and count as the signed-in person's.
  function heldFrom(uid) { return function (x) { return !!x.pending_by && x.pending_by !== uid; }; }

  async function pushEntries(token, report, uid) {
    var all = await FieldDB.all("entries");
    var pending = all.filter(function (e) { return (e.sync_state === "pending" || e.sync_state === "conflict") && !heldFrom(uid)(e); });
    for (var n = 0; n < pending.length; n++) {
      // Older app versions parked clashing edits as "conflict": send them as proposed edits now.
      var old = pending[n];
      if (old.sync_state === "conflict") { old.sync_state = "pending"; old.conflict = null; old.conflict_id = null; if (!old.edit_uuid && old.base_version) old.edit_uuid = newId(); await FieldDB.put("entries", old); }
    }
    for (var i = 0; i < pending.length; i += 20) {
      var batch = pending.slice(i, i + 20);
      var out = await api("/entries/sync", { method: "POST", json: { entries: batch.map(function (e) {
        return { client_uuid: e.client_uuid, edit_uuid: e.edit_uuid || null, base_version: e.base_version || 0,
                 base_data: e.base_data || null, edited_at: e.updated_at || null, data: e.data };
      }) } }, token);
      for (var j = 0; j < out.results.length; j++) {
        var r = out.results[j];
        var e = await FieldDB.get("entries", r.client_uuid);
        if (!e) continue;
        if (r.status === "created" || r.status === "updated" || r.status === "unchanged") {
          if (r.data) e.data = r.data;
          e.sync_state = "synced"; e.base_version = r.version; e.base_data = Object.assign({}, e.data); e.edit_uuid = null;
          e.review_status = r.review_status; e.last_error = null; e.outcome = null;
          if (r.status === "created") e.mine = true;
          report.entries++;
        } else if (r.status === "proposed") {
          // Sent as a proposed edit: a reviewer chooses. Kept here until they decide.
          e.sync_state = "proposed"; e.last_error = null; e.outcome = null;
          report.entries++;
        } else {
          e.last_error = r.error;
        }
        e.synced_at = new Date().toISOString();
        await FieldDB.put("entries", e);
      }
    }
  }

  // One photo's problem must never block the rest: each photo is tried on its own.
  //   - no connection or signed out: stop the whole sync (it'll run again later)
  //   - server busy or temporarily unable: skip this photo for now, carry on with the others
  //   - the server refused this photo (bad size, consent, someone else's entry...): mark it
  //     failed with the reason, stop retrying it, and let the worker retry or remove it
  function isPermanent(err) {
    var s = err.status;
    return s >= 400 && s < 500 && [404, 408, 409, 425, 429].indexOf(s) < 0;
  }
  async function pushPhotos(token, report, onProgress, uid) {
    var photos = (await FieldDB.all("photos")).filter(function (p) { return !p.complete && !p.failed && !(p.added_by && p.added_by !== uid); });
    for (var k = 0; k < photos.length; k++) {
      var p = photos[k];
      var entry = await FieldDB.get("entries", p.entry_uuid);
      if (!entry || !entry.base_version) continue; // the entry itself must reach the server first
      try {
        await pushPhoto(token, p, report, onProgress);
      } catch (err) {
        if (err.auth || !err.status) throw err;
        if (isPermanent(err)) {
          p.failed = true; p.last_error = err.message || "The server refused this photo.";
          await FieldDB.put("photos", p);
          report.photoErrors++;
        } else {
          report.retryLater = true;
        }
      }
    }
  }

  async function pushPhoto(token, p, report, onProgress) {
    var chunks = Math.max(1, Math.ceil(p.blob.size / CHUNK));
    var status = await api("/photos/init", { method: "POST", json: {
      client_uuid: p.uuid, entry_uuid: p.entry_uuid, mime: p.blob.type || "image/jpeg",
      size_bytes: p.blob.size, chunk_count: chunks, consents: p.consents || [],
    } }, token);
    if (!status.complete) {
      var have = new Set(status.received || []);
      for (var c = 0; c < chunks; c++) {
        if (have.has(c)) continue;               // already on the server: resume after it
        var piece = p.blob.slice(c * CHUNK, Math.min(p.blob.size, (c + 1) * CHUNK));
        try {
          var res = await api("/photos/" + p.uuid + "/chunks/" + c, { method: "PUT", body: piece, headers: { "Content-Type": "application/octet-stream" } }, token);
          if (res.complete) status.complete = true;
        } catch (err) {
          if (err.body && err.body.restart) { c = -1; have = new Set(); continue; } // damaged: send every chunk again
          throw err;
        }
        if (onProgress) onProgress(p.entry_uuid, (c + 1) / chunks);
      }
      if (!status.complete) status = await api("/photos/" + p.uuid, {}, token);
      // Every chunk is on the server but the photo isn't finished (storing it failed last
      // time): send the last chunk again, which makes the server retry putting it together.
      if (!status.complete && status.received && status.received.length >= chunks) {
        var last = p.blob.slice((chunks - 1) * CHUNK, p.blob.size);
        var again = await api("/photos/" + p.uuid + "/chunks/" + (chunks - 1), { method: "PUT", body: last, headers: { "Content-Type": "application/octet-stream" } }, token);
        if (again.complete) status.complete = true;
      }
    }
    if (status.complete) {
      p.complete = true; p.last_error = null;
      await FieldDB.put("photos", p);
      report.photos++;
    }
  }

  // Fetch the team's entries: every entry anyone recorded, so it can be opened and edited
  // with no signal. Only changes since the last fetch, plus a full refresh every 6 hours.
  async function pullEntries(token) {
    var since = await FieldDB.get("kv", "pull_since");
    var lastFull = await FieldDB.get("kv", "pull_full_at");
    var full = !since || !lastFull || Date.now() - new Date(lastFull).getTime() > 6 * 3600 * 1000;
    var out = await api("/entries" + (full ? "" : "?since=" + encodeURIComponent(since)), {}, token);
    var seen = {};
    for (var i = 0; i < out.entries.length; i++) {
      var s = out.entries[i];
      seen[s.client_uuid] = true;
      var e = await FieldDB.get("entries", s.client_uuid) || { client_uuid: s.client_uuid, created_at: s.created_at, sync_state: "synced" };
      e.review_status = s.review_status; e.review_note = s.review_note; e.mine = s.mine;
      e.recorded_by_name = s.recorded_by_name; e.updated_by_name = s.updated_by_name; e.subject = s.subject;
      e.server_photos = s.photos; e.pending_edits = s.pending_edits; e.server_version = s.version; e.changed_at = s.changed_at;
      if (e.sync_state === "proposed") {
        var mineEdit = s.my_edit;
        if (!mineEdit || mineEdit.uuid !== e.edit_uuid || mineEdit.status !== "pending") {
          // A reviewer decided on this person's edit: show the outcome and the entry as saved now.
          e.outcome = mineEdit && mineEdit.uuid === e.edit_uuid ? { status: mineEdit.status, fields: mineEdit.applied_fields } : null;
          e.sync_state = "synced"; e.edit_uuid = null;
        }
      }
      if (e.sync_state === "synced") {
        e.data = s.data; e.base_version = s.version; e.base_data = Object.assign({}, s.data);
      }
      await FieldDB.put("entries", e);
    }
    if (out.full) {
      // Gone from the server (or no longer among the newest): drop the copy, unless this phone still has something to send.
      var local = await FieldDB.all("entries");
      for (var k = 0; k < local.length; k++) {
        var x = local[k];
        if (seen[x.client_uuid] || x.sync_state !== "synced" || !x.base_version) continue;
        var ph = await FieldDB.byEntry(x.client_uuid);
        if (ph.some(function (p) { return !p.complete; })) continue;
        for (var m = 0; m < ph.length; m++) await FieldDB.del("photos", ph[m].uuid);
        await FieldDB.del("entries", x.client_uuid);
      }
      await FieldDB.put("kv", new Date().toISOString(), "pull_full_at");
    }
    await FieldDB.put("kv", out.server_time, "pull_since");
  }

  async function run(opts) {
    if (running) return running;
    running = (async function () {
      var report = { entries: 0, photos: 0, photoErrors: 0, retryLater: false, error: null };
      var token = await FieldDB.get("kv", "token");
      if (!token) return report;
      if (typeof navigator !== "undefined" && navigator.onLine === false) { report.error = "offline"; return report; }
      var me = await FieldDB.get("kv", "user");
      var uid = me && me.id;
      try {
        await pushEntries(token, report, uid);
        await pushPhotos(token, report, opts && opts.onProgress, uid);
        await pullEntries(token);
        var cat = await FieldDB.get("kv", "catalog");
        if (!cat || Date.now() - new Date(cat.at).getTime() > 6 * 3600 * 1000) {
          await FieldDB.put("kv", await api("/catalog", {}, token), "catalog");
        }
        await FieldDB.put("kv", new Date().toISOString(), "last_sync");
      } catch (err) {
        report.error = err.auth ? "auth" : (err.message || "network");
        if (err.auth) await FieldDB.put("kv", true, "auth_error");
      }
      return report;
    })();
    try { return await running; } finally { running = null; }
  }

  root.FieldSync = { run: run, api: api, heldFrom: heldFrom };
})(self);
