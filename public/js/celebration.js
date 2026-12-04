// Show accessible completion feedback after a form submission or donation. The
// browser-side history/storage guard prevents the same success screen replaying on
// refresh, while a manual mode lets the donation preview replay on demand.
(() => {
  const message = document.currentScript.dataset.message;
  const template = document.querySelector("[data-celebration]");
  if (!template) return;

  // On demand (the Give online preview): window.srcaCelebrate() plays a fresh copy each time.
  if (template.hasAttribute("data-manual")) {
    window.srcaCelebrate = (text, done) => {
      const copy = template.cloneNode(true);
      copy.removeAttribute("data-manual");
      template.after(copy);
      play(copy, text || message, done);
    };
    return;
  }
  const celebration = template;
  const id = celebration.dataset.celebration;

  // Inquiry confirmations are consumed by the server. Paid checkout URLs
  // stay valid, so remember each donation even if its URL is reopened.
  if (id) {
    if (history.state?.celebration === id) return;
    try {
      const key = `srca-celebrated-${id}`;
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      // History still covers refreshes when local storage is unavailable.
    }
    history.replaceState({ ...history.state, celebration: id }, "");
  }

  play(celebration, message);

  function play(celebration, text, done) {
    celebration.hidden = false;
    // Give the live region time to register before adding the message.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      celebration.querySelector('[role="status"]').textContent = text;
    }));

    let gone = false;
    const remove = () => {
      if (gone) return;
      gone = true;
      celebration.remove();
      if (done) done();
    };
    celebration.querySelector(".celebration__water").addEventListener("animationend", (event) => {
      if (event.animationName === "celebration-tide") remove();
    });
    // Also dismiss the static message and clear the overlay before history restoration.
    setTimeout(remove, celebration.classList.contains("celebration--donation") ? 7600 : 6700);
    window.addEventListener("pagehide", remove, { once: true });
  }
})();
