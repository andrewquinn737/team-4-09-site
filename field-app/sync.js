// Sync engine, shared by the page and the service worker (Background Sync).
// Order: 1) send new/edited entries  2) upload photos in chunks (resuming)
//        3) fetch review status and conflicts  4) refresh the project list.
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

  async function pushEntries(token, report) {
    var all = await FieldDB.all("entries");
    var pending = all.filter(function (e) { return e.sync_state === "pending"; });
    for (var i = 0; i < pending.length; i += 20) {
      var batch = pending.slice(i, i + 20);
      var out = await api("/entries/sync", { method: "POST", json: { entries: batch.map(function (e) {
        return { client_uuid: e.client_uuid, base_version: e.base_version || 0, data: e.data };
      }) } }, token);
      for (var j = 0; j < out.results.length; j++) {
        var r = out.results[j];
        var e = await FieldDB.get("entries", r.client_uuid);
        if (!e) continue;
        if (r.status === "created" || r.status === "updated" || r.status === "unchanged") {
          e.sync_state = "synced"; e.base_version = r.version; e.review_status = r.review_status; e.last_error = null;
          report.entries++;
        } else if (r.status === "conflict") {
          e.sync_state = "conflict"; e.conflict_id = r.conflict_id; e.base_version = e.base_version || 0;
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
  async function pushPhotos(token, report, onProgress) {
    var photos = (await FieldDB.all("photos")).filter(function (p) { return !p.complete && !p.failed; });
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

  async function pullStatus(token) {
    var out = await api("/entries", {}, token);
    for (var i = 0; i < out.entries.length; i++) {
      var s = out.entries[i];
      var e = await FieldDB.get("entries", s.client_uuid);
      if (!e || e.sync_state === "pending") continue; // don't overwrite unsent edits
      e.review_status = s.review_status;
      e.review_note = s.review_note;
      if (s.conflict_id) {
        e.sync_state = "conflict"; e.conflict_id = s.conflict_id; e.conflict = { server: s.server_data, mine: s.incoming_data };
      } else if (e.sync_state === "conflict") {
        e.sync_state = "synced"; e.conflict_id = null; e.conflict = null;
      }
      if (e.sync_state === "synced") e.base_version = s.version;
      await FieldDB.put("entries", e);
    }
  }

  async function run(opts) {
    if (running) return running;
    running = (async function () {
      var report = { entries: 0, photos: 0, photoErrors: 0, retryLater: false, error: null };
      var token = await FieldDB.get("kv", "token");
      if (!token) return report;
      if (typeof navigator !== "undefined" && navigator.onLine === false) { report.error = "offline"; return report; }
      try {
        await pushEntries(token, report);
        await pushPhotos(token, report, opts && opts.onProgress);
        await pullStatus(token);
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

  root.FieldSync = { run: run, api: api };
})(self);
