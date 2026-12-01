// Impact map: projects (colored by pillar) and SRCA businesses across the Solomon Islands.
// Data comes from the page (data-points attribute), drawn with Leaflet + OpenStreetMap tiles.
// Filtering happens in the browser, so switching filters costs no extra data on slow connections.
(function () {
  var el = document.getElementById("map");
  if (!el || !window.L) return;
  var points = JSON.parse(el.getAttribute("data-points") || "[]");

  // Pin colors per category. They differ in lightness, not just hue, so they
  // stay distinguishable for color-blind visitors. Unknown pillars get a fallback.
  var COLORS = {
    "education": "#1B6E6E",     // teal (Education cards)
    "basic-needs": "#D24A35",   // coral (Basic Needs cards)
    "job-creation": "#3E7A31",  // green (Job Creation cards)
    "business": "#F2B544"       // gold (SRCA businesses), much lighter than the others
  };
  var FALLBACK = "#5A6472";
  function colorFor(cat) { return COLORS[cat] || FALLBACK; }

  // Color the legend dots on the filter buttons to match the pins.
  document.querySelectorAll(".map-dot").forEach(function (dot) {
    dot.style.background = colorFor(dot.getAttribute("data-cat"));
  });

  var map = L.map(el, { scrollWheelZoom: false }).setView([-8.9, 159.6], 6);
  // OpenStreetMap's current tile address (the old a/b/c subdomains are deprecated).
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 12,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);

  // Escape text before it goes into popup HTML (summaries are typed by staff).
  function esc(s) { var d = document.createElement("div"); d.textContent = s == null ? "" : String(s); return d.innerHTML; }

  var markers = {};
  points.forEach(function (p) {
    var m = L.circleMarker([p.lat, p.lng], {
      radius: p.kind === "business" ? 11 : 9,   // businesses slightly larger
      color: "#FFFFFF", weight: 2, fillColor: colorFor(p.cat), fillOpacity: 0.95
    }).bindPopup(
      "<strong>" + esc(p.name) + "</strong><br><em>" + esc(p.label) + "</em>" +
      (p.detail ? "<br>" + esc(p.detail) : "") +
      "<br>" + esc(p.summary)
    );
    m.cat = p.cat;
    m.addTo(map);
    markers[p.id] = m;
  });

  // Zoom to fit every pin.
  if (points.length) {
    map.fitBounds(points.map(function (p) { return [p.lat, p.lng]; }), { padding: [30, 30], maxZoom: 9 });
  }

  var note = document.getElementById("map-note");
  var noteSuffix = note ? note.textContent.replace(/^Showing \d+ locations/, "") : "";

  function applyFilter(cat) {
    var shown = 0;
    Object.keys(markers).forEach(function (id) {
      var m = markers[id];
      var show = cat === "all" || m.cat === cat;
      if (show) { shown++; if (!map.hasLayer(m)) m.addTo(map); }
      else if (map.hasLayer(m)) map.removeLayer(m);
    });
    document.querySelectorAll("#map-list li[data-cat]").forEach(function (li) {
      li.hidden = !(cat === "all" || li.getAttribute("data-cat") === cat);
    });
    document.querySelectorAll(".map-filter").forEach(function (btn) {
      var active = btn.getAttribute("data-cat") === cat;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    if (note) note.textContent = "Showing " + shown + " locations" + noteSuffix;
  }

  document.querySelectorAll(".map-filter").forEach(function (btn) {
    btn.addEventListener("click", function () { applyFilter(btn.getAttribute("data-cat")); });
  });

  // "Show on map" buttons in the list: zoom to that pin and open its popup.
  var list = document.getElementById("map-list");
  if (list) list.addEventListener("click", function (e) {
    var btn = e.target.closest(".map-show");
    if (!btn) return;
    var m = markers[btn.getAttribute("data-id")];
    if (!m) return;
    if (!map.hasLayer(m)) applyFilter("all");
    map.setView(m.getLatLng(), 9);
    m.openPopup();
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  });
})();
