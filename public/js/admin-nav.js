// Admin sidebar on phones: folds into the "Menu" button in the top bar. On wider screens the
// sidebar is always shown and the button is hidden by CSS. Without JS the sidebar stays open.
(function () {
  var shell = document.querySelector(".admin-shell");
  var btn = document.querySelector(".admin-menu-btn");
  if (!shell || !btn) return;
  btn.hidden = false;
  shell.classList.add("nav-closed");
  btn.addEventListener("click", function () {
    var open = shell.classList.toggle("nav-closed") === false;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) { var a = shell.querySelector(".admin-nav a"); if (a) a.focus(); }
  });
})();
