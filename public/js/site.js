// Mobile menu: the "Menu" button shows and hides the navigation on small screens.
(function () {
  var btn = document.querySelector(".menu-toggle");
  var nav = document.getElementById("site-nav");
  if (!btn || !nav) return;
  var header = document.querySelector(".site-header");
  // While the menu is open, the menu scrolls and the page behind it stays put.
  function fit() {
    var bottom = header ? header.getBoundingClientRect().bottom : 0;
    nav.style.setProperty("--menu-max", Math.max(200, window.innerHeight - bottom) + "px");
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
