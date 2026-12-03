// ERD page: click a table to highlight its relationships, double-click to open its rows,
// zoom, and download the diagram as SVG or PNG (with its styles folded in).
(function () {
  var wrap = document.querySelector("[data-erd]");
  if (!wrap) return;
  var svg = wrap.querySelector("svg");
  var baseW = Number(svg.getAttribute("width")), baseH = Number(svg.getAttribute("height"));
  var scale = 1;

  function setScale(s) {
    scale = Math.max(0.25, Math.min(2, s));
    svg.setAttribute("width", Math.round(baseW * scale));
    svg.setAttribute("height", Math.round(baseH * scale));
  }
  function fit() { setScale(Math.min(1, (wrap.clientWidth - 4) / baseW)); }
  fit();
  document.querySelectorAll("[data-erd-zoom]").forEach(function (b) {
    b.addEventListener("click", function () {
      var dir = Number(b.getAttribute("data-erd-zoom"));
      if (dir === 0) fit(); else setScale(scale * (dir > 0 ? 1.25 : 0.8));
    });
  });

  // Highlight one table, its relationships, and the tables at the other end.
  var active = null;
  function highlight(name) {
    active = active === name ? null : name;
    var linked = new Set(active ? [active] : []);
    svg.querySelectorAll(".erd-rel").forEach(function (r) {
      var hot = active && (r.getAttribute("data-from") === active || r.getAttribute("data-to") === active);
      r.classList.toggle("is-hot", !!hot);
      r.classList.toggle("erd-dim", !!active && !hot);
      if (hot) { linked.add(r.getAttribute("data-from")); linked.add(r.getAttribute("data-to")); }
    });
    svg.querySelectorAll(".erd-table").forEach(function (t) {
      var n = t.getAttribute("data-table");
      t.classList.toggle("is-hot", n === active);
      t.classList.toggle("erd-dim", !!active && !linked.has(n));
    });
  }
  svg.querySelectorAll(".erd-table").forEach(function (t) {
    var name = t.getAttribute("data-table");
    t.addEventListener("click", function () { highlight(name); });
    t.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); highlight(name); } });
    if (!t.hasAttribute("data-hidden")) t.addEventListener("dblclick", function () { location.href = "/admin/db/t/" + encodeURIComponent(name); });
  });

  // Download: a clean copy at full size, with the stylesheet embedded.
  async function standalone() {
    var css = await fetch("/admin/db/erd.css").then(function (r) { return r.text(); });
    var copy = svg.cloneNode(true);
    copy.setAttribute("width", baseW); copy.setAttribute("height", baseH);
    copy.querySelectorAll(".erd-dim,.is-hot").forEach(function (el) { el.classList.remove("erd-dim", "is-hot"); });
    var style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = css;
    copy.insertBefore(style, copy.firstChild);
    return new XMLSerializer().serializeToString(copy);
  }
  function save(blob, name) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  document.querySelectorAll("[data-erd-download]").forEach(function (b) {
    b.addEventListener("click", async function () {
      var text = await standalone();
      var svgBlob = new Blob([text], { type: "image/svg+xml" });
      if (b.getAttribute("data-erd-download") === "svg") return save(svgBlob, "srca-database-erd.svg");
      var img = new Image();
      img.onload = function () {
        var c = document.createElement("canvas");
        c.width = baseW * 2; c.height = baseH * 2; // 2x for a sharp image in documents
        var g = c.getContext("2d"); g.scale(2, 2); g.drawImage(img, 0, 0);
        c.toBlob(function (png) { save(png, "srca-database-erd.png"); }, "image/png");
      };
      img.src = URL.createObjectURL(svgBlob);
    });
  });
})();
