// Mobile menu: the "Menu" button shows and hides the navigation on small screens.
(function () {
  var btn = document.querySelector(".menu-toggle");
  var nav = document.getElementById("site-nav");
  if (!btn || !nav) return;
  var header = document.querySelector(".site-header");
  // While the menu is open, the menu scrolls and the page behind it stays put.
  function fit() {
    var bottom = header ? header.getBoundingClientRect().bottom : 0;
    nav.style.setProperty("--menu-top", Math.max(0, bottom) + "px");
  }
  function setOpen(open) {
    nav.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", String(open));
    document.documentElement.classList.toggle("menu-open", open && getComputedStyle(btn).display !== "none");
    if (open) fit();
  }
  btn.addEventListener("click", function () { setOpen(!nav.classList.contains("open")); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && nav.classList.contains("open")) { setOpen(false); btn.focus(); } });
  window.addEventListener("resize", function () {
    if (!nav.classList.contains("open")) return;
    if (getComputedStyle(btn).display === "none") setOpen(false); else fit();
  });
})();

// Use the card's icon if a published photograph can no longer be loaded.
document.querySelectorAll(".pillar-project-photo img").forEach(function (img) {
  function showIcon() {
    var photo = img.parentElement;
    var card = photo.parentElement;
    var fallback = card.querySelector(".pillar-project-fallback");
    photo.replaceWith(fallback.content);
    fallback.remove();
    card.classList.replace("pillar-project-with-photo", "pillar-project-with-icon");
  }
  if (img.complete && img.naturalWidth === 0) showIcon();
  else img.addEventListener("error", showIcon, { once: true });
});
