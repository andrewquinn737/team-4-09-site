// Enable a Back link only when the previous page is a verified same-site page from
// this tab. This avoids sending a visitor to an unrelated site or leaving a deep link
// with no useful history; the normal link destination remains the fallback.
(function () {
  var safe = document.currentScript.dataset.backSafe === "true";
  var navigation = window.navigation;
  var referrer = localUrl(document.referrer);
  var storageKey = "srca-back-source";
  var traversing = false;

  function localUrl(value) {
    if (!value) return null;
    var url = new URL(value);
    if (url.origin !== location.origin) return null;
    url.hash = "";
    return url.href;
  }

  function markEntry() {
    if (navigation && navigation.currentEntry) {
      function markCurrentEntry() {
        navigation.updateCurrentEntry({
          state: { ...navigation.currentEntry.getState(), srcaBackSafe: safe }
        });
      }
      markCurrentEntry();
      navigation.addEventListener("currententrychange", function (event) {
        if ((event.navigationType === "push" || event.navigationType === "replace") &&
            localUrl(event.from.url) === localUrl(location.href)) {
          markCurrentEntry();
        }
      });
      return;
    }

    // Older browsers hide the previous entry. Require both a same-tab handoff
    // and a matching referrer before trusting a single step back.
    try {
      var source = JSON.parse(sessionStorage.getItem(storageKey));
      sessionStorage.removeItem(storageKey);
      var load = performance.getEntriesByType("navigation")[0];
      if (load && load.type === "navigate") {
        history.replaceState({
          ...history.state,
          srcaBack: Boolean(source && source.safe && referrer && referrer === source.url &&
            referrer !== localUrl(location.href) && history.length === source.length + 1)
        }, "");
      }

      window.addEventListener("pagehide", function () {
        try {
          sessionStorage.setItem(storageKey, JSON.stringify({
            safe: safe, url: localUrl(location.href), length: history.length
          }));
        } catch { /* Storage can be disabled. */ }
      });
    } catch { /* The link still works when history or storage is unavailable. */ }
  }

  function previousEntry() {
    var current = navigation.currentEntry;
    if (!current || !referrer) return null;
    var entries = navigation.entries();
    var index = current.index - 1;
    var currentUrl = localUrl(current.url);
    // Anchor jumps within this document should not consume the page-level Back action.
    while (index >= 0 && entries[index].sameDocument && localUrl(entries[index].url) === currentUrl) {
      index--;
    }
    var previous = entries[index];
    return previous && localUrl(previous.url) && previous.getState()?.srcaBackSafe === true ? previous : null;
  }

  markEntry();
  window.addEventListener("pageshow", function () { traversing = false; });

  document.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey) return;
    var link = event.target.closest("a[data-back-link]");
    if (!link) return;

    if (navigation && navigation.currentEntry) {
      var previous = previousEntry();
      if (!previous) return;
      event.preventDefault();
      if (traversing) return;
      traversing = true;
      navigation.traverseTo(previous.key).committed.catch(function () {
        location.assign(link.href);
      });
    } else if (history.state?.srcaBack === true) {
      event.preventDefault();
      if (traversing) return;
      traversing = true;
      history.back();
    }
  });
})();
