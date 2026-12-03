(() => {
  const message = document.currentScript.dataset.message;
  const celebration = document.querySelector("[data-celebration]");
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

  celebration.hidden = false;
  // Give the live region time to register before adding the message.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    celebration.querySelector('[role="status"]').textContent = message;
  }));

  const remove = () => celebration.remove();
  celebration.querySelector(".celebration__water").addEventListener("animationend", (event) => {
    if (event.animationName === "celebration-tide") remove();
  });
  // Also dismiss the static message and clear the overlay before history restoration.
  setTimeout(remove, celebration.classList.contains("celebration--donation") ? 7600 : 6700);
  window.addEventListener("pagehide", remove, { once: true });
})();
