// Photo and PDF pickers in the admin. Choosing a file uploads it straight away:
//   photos are shrunk in the browser first (longest side 1600px, JPEG), so a 6 MB phone
//   photo becomes about 300 KB, which matters on slow connections in the Solomon Islands;
//   PDFs are sent as they are.
// The saved file name goes into the hidden input named in data-target, and the form's own
// Save button then attaches it (with the consent answers) to the story, page or document.
(function () {
  var MAX_SIDE = 1600;

  function csrfFor(el) {
    var form = el.closest("form");
    var t = form && form.querySelector("input[name=_csrf]");
    return t ? t.value : "";
  }

  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        var w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
        var c = document.createElement("canvas");
        c.width = w; c.height = h;
        var ctx = c.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // transparent PNGs get a white background
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { b ? resolve(b) : reject(new Error("Couldn't read that photo.")); }, "image/jpeg", 0.85);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("That file isn't a photo this browser can open.")); };
      img.src = url;
    });
  }

  function upload(kind, blob, name, input) {
    return fetch("/admin/files/" + kind, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/octet-stream", "X-CSRF-Token": csrfFor(input), "X-File-Name": encodeURIComponent(name) },
      body: blob,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || !d.name) throw new Error(d.error || "The upload didn't save. Try again.");
        return d;
      });
    });
  }

  document.querySelectorAll("input[type=file][data-upload]").forEach(function (input) {
    var kind = input.getAttribute("data-upload");
    var box = input.closest("[data-upload-box]") || input.parentNode;
    var target = box.querySelector("input[name='" + input.getAttribute("data-target") + "']");
    var status = box.querySelector("[data-upload-status]");
    var preview = box.querySelector("[data-upload-preview]");
    var more = box.querySelector("[data-upload-more]");
    function say(text, bad) { if (status) { status.textContent = text; status.classList.toggle("is-error", !!bad); } }

    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      if (!file) return;
      if (target) target.value = "";
      say(kind === "photo" ? "Shrinking and uploading…" : "Uploading…");
      var go = kind === "photo" ? shrink(file).then(function (b) { return upload("photo", b, file.name, input); })
                                : (file.size > 15000000 ? Promise.reject(new Error("That PDF is over 15 MB.")) : upload("document", file, file.name, input));
      go.then(function (d) {
        if (target) target.value = d.name;
        say(kind === "photo" ? "Uploaded. Answer the questions below, then save." : "Uploaded: " + file.name + ". Save to keep it.");
        if (preview && kind === "photo") { preview.src = d.url; preview.hidden = false; }
        if (more) more.hidden = false;
      }).catch(function (err) { say(err.message, true); input.value = ""; });
    });
  });

  // "Does it show anyone under 18?" shows the guardian questions only when needed.
  document.querySelectorAll("[data-children-q]").forEach(function (group) {
    var extra = group.parentNode.querySelector("[data-guardian]");
    function sync() { var yes = group.querySelector("input[value=yes]:checked"); if (extra) extra.hidden = !yes; }
    group.addEventListener("change", sync); sync();
  });

  // Choosing an existing photo shows it.
  document.querySelectorAll("select[data-photo-select]").forEach(function (sel) {
    var img = document.getElementById(sel.getAttribute("data-photo-select"));
    function sync() { if (!img) return; img.hidden = !sel.value; if (sel.value) img.src = "/img/photos/" + sel.value; }
    sel.addEventListener("change", sync); sync();
  });
})();
