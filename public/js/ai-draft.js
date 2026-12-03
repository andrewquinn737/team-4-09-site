// "Draft with AI" boxes (views/partials/ai-draft.ejs): asks the server for a draft and puts it
// into the form's subject and message fields. Nothing is sent until the person presses Send.
(function () {
  document.querySelectorAll(".ai-box").forEach(function (box) {
    var btn = box.querySelector(".ai-go"), status = box.querySelector(".ai-status"), guide = box.querySelector(".ai-guide");
    var form = box.closest("form");
    var subject = document.getElementById(box.dataset.aiSubject), body = document.getElementById(box.dataset.aiBody);
    var flag = form && form.querySelector("input[name=ai_drafted]");
    function go() {
      if (body.value.trim() && !window.confirm("Replace what's in the message box with a new AI draft?")) return;
      var token = form ? form.querySelector("input[name=_csrf]").value : "";
      btn.disabled = true; box.classList.add("is-busy");
      status.textContent = "Writing a draft… (this takes about 10–30 seconds)";
      fetch(box.dataset.aiUrl, {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "x-csrf-token": token },
        body: JSON.stringify({ guidance: guide ? guide.value : "" }),
      }).then(function (r) {
        return r.json().catch(function () { return { error: "Something went wrong. Try again." }; });
      }).then(function (d) {
        if (d.error || !d.body) { status.textContent = d.error || "No draft came back. Try again."; return; }
        if (subject && d.subject) subject.value = d.subject;
        body.value = d.body;
        if (flag) flag.value = "1";
        body.dispatchEvent(new Event("input", { bubbles: true }));
        var gaps = (d.body.match(/\[[^\]\n]{2,80}\]/g) || []).length;
        status.textContent = "Draft ready. Read it and change anything that isn't right." + (gaps ? " Fill in the " + gaps + " part" + (gaps === 1 ? "" : "s") + " in [square brackets] before sending." : "");
        body.focus();
      }).catch(function () {
        status.textContent = "Couldn't reach the server. Check your connection and try again.";
      }).then(function () { btn.disabled = false; box.classList.remove("is-busy"); });
    }
    btn.addEventListener("click", go);
    if (guide) guide.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); go(); } });
  });
})();
