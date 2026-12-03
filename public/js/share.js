// "Copy" buttons (data-copy="text" or data-copy-from="#textarea-id") and the phone's own
// share sheet (data-native-share), used on the Give, result and admin draft pages.
(function () {
  function copy(text, btn) {
    var done = function () {
      var old = btn.getAttribute("data-label") || btn.innerHTML;
      btn.setAttribute("data-label", old);
      btn.textContent = btn.getAttribute("data-copied") || "Link copied";
      setTimeout(function () { btn.innerHTML = old; }, 1800);
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(text); done(); });
    } else { fallback(text); done(); }
  }
  function fallback(text) {
    var t = document.createElement("textarea");
    t.value = text; t.setAttribute("readonly", ""); t.className = "sr-only";
    document.body.appendChild(t); t.select();
    try { document.execCommand("copy"); } catch (e) { /* nothing else to try */ }
    document.body.removeChild(t);
  }
  document.addEventListener("click", function (ev) {
    var btn = ev.target.closest("[data-copy], [data-copy-from]");
    if (btn) {
      var from = btn.getAttribute("data-copy-from");
      var el = from && document.querySelector(from);
      copy(el ? el.value : btn.getAttribute("data-copy"), btn);
      return;
    }
    var share = ev.target.closest("[data-native-share]");
    if (share && navigator.share) {
      navigator.share({ url: share.getAttribute("data-url"), text: share.getAttribute("data-text") || "" }).catch(function () {});
    }
  });
  if (navigator.share) {
    document.querySelectorAll("[data-native-share]").forEach(function (b) { b.hidden = false; });
  }
})();
