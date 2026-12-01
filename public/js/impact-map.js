// Impact map: projects (teal) and businesses (gold) across the Solomon Islands.
// Data comes from the page (data-points attribute), drawn with Leaflet + OpenStreetMap tiles.
(function () {
  var el = document.getElementById("map");
  if (!el || !window.L) return;
  var points = JSON.parse(el.getAttribute("data-points") || "[]");
  var map = L.map(el, { scrollWheelZoom: false }).setView([-8.9, 159.6], 6);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 12,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);
  function esc(s) { var d = document.createElement("div"); d.textContent = s == null ? "" : String(s); return d.innerHTML; }
  points.forEach(function (p) {
    var color = p.kind === "business" ? "#F2A541" : "#0A6665";
    L.circleMarker([p.lat, p.lng], { radius: 9, color: "#0B3954", weight: 2, fillColor: color, fillOpacity: 0.95 })
      .addTo(map)
      .bindPopup("<strong>" + esc(p.name) + "</strong><br><em>" + esc(p.label) + "</em><br>" + esc(p.summary));
  });
})();
