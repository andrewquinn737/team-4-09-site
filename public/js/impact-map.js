// Impact map: projects (colored by pillar) and SRCA businesses across the Solomon Islands.
// Data comes from the page (data-points attribute), drawn with Leaflet + OpenStreetMap tiles.
// Filtering happens in the browser, so switching filters costs no extra data on slow connections.
(function () {
  var el = document.getElementById("map");
  if (!el) return;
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

  // Mouse wheel / trackpad zoom on, a bit gentler than Leaflet's default step.
  var map = window.L && L.map(el, { attributionControl: false, scrollWheelZoom: true, wheelPxPerZoomLevel: 120, zoomSnap: 0.5 }).setView([-8.9, 159.6], 6);
  // Satellite imagery (Esri World Imagery, free with attribution) plus a transparent
  // layer of island and town names on top, so places are still easy to find.
  var ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
  if (map) {
    L.tileLayer(ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 14, maxNativeZoom: 17,
      attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics",
    }).addTo(map);
    L.tileLayer(ESRI + "Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 14, maxNativeZoom: 17, attribution: "Labels &copy; Esri",
    }).addTo(map);
  }

  // Escape text before it goes into popup HTML (summaries are typed by staff).
  function esc(s) { var d = document.createElement("div"); d.textContent = s == null ? "" : String(s); return d.innerHTML; }

  var markers = {};
  if (map) points.forEach(function (p) {
    var m = L.circleMarker([p.lat, p.lng], {
      radius: p.kind === "business" ? 11 : 9,   // businesses slightly larger
      color: "#FFFFFF", weight: 2, fillColor: colorFor(p.cat), fillOpacity: 0.95
    }).bindPopup(
      // The whole popup is a link to this place's newest row in the results table.
      '<a class="map-popup-link" href="#results" data-key="' + esc(p.id) + '">' +
      "<strong>" + esc(p.name) + "</strong><br><em>" + esc(p.label) + "</em>" +
      (p.detail ? "<br>" + esc(p.detail) : "") +
      "<br>" + esc(p.summary) +
      '<span class="map-popup-cta">See the latest results ↓</span></a>'
    );
    m.cat = p.cat;
    m.on("click", function () { revealResult(resultFor(p.id)); });
    m.addTo(map);
    markers[p.id] = m;
  });

  // Zoom to fit every pin.
  if (map && points.length) {
    map.fitBounds(points.map(function (p) { return [p.lat, p.lng]; }), { padding: [30, 30], maxZoom: 9 });
  }

  var note = document.getElementById("map-note");
  var noteSuffix = note ? note.textContent.replace(/^Showing \d+ locations/, "") : "";

  // Headline numbers: the server's totals for "All", otherwise added up from the pins shown.
  var statsGroup = document.querySelector(".impact-stats");
  var statEls = {};
  document.querySelectorAll("[data-stat]").forEach(function (s) { statEls[s.getAttribute("data-stat")] = s; s.setAttribute("data-all", s.textContent); });
  function fmt(n) { return Number(n).toLocaleString("en-US"); }
  function updateStats(cat) {
    if (statsGroup) statsGroup.setAttribute("data-filtered", "");
    if (cat === "all") {
      Object.keys(statEls).forEach(function (k) { setStat(statEls[k], statEls[k].getAttribute("data-all")); });
      return;
    }
    var shown = points.filter(function (p) { return p.cat === cat; });
    var sum = function (k) { return shown.reduce(function (t, p) { return t + (p[k] || 0); }, 0); };
    var values = { projects: shown.filter(function (p) { return p.kind === "project"; }).length, people: sum("people"), jobs: sum("jobs"), places: shown.length };
    Object.keys(statEls).forEach(function (k) { setStat(statEls[k], fmt(values[k])); });
  }

  function setStat(stat, text) {
    stat.parentElement.setAttribute("data-final", text);
    stat.textContent = text;
  }

  // Results stay in date order as the visible window grows.
  var table = document.getElementById("results-table");
  var pageSize = Number(table.getAttribute("data-limit"));
  var limit = pageSize;
  var selectedCategory = "all";
  var filterButtons = Array.from(document.querySelectorAll("[data-filter-btn]"));

  function saveResultsState() {
    try {
      history.replaceState({ ...history.state, impactResults: { category: selectedCategory, limit: limit } }, "");
    } catch { /* The current filter still works if history state is unavailable. */ }
  }
  var rows = Array.from(table.querySelectorAll(".r-row"));
  var matchingRows = rows;
  var empty = table.querySelector(".r-empty");
  var controls = document.getElementById("results-controls");
  var count = document.getElementById("results-count");
  var more = document.getElementById("results-more");
  var moreLabel = more.querySelector("span");
  var moreText = moreLabel.textContent;
  var total = document.getElementById("results-total");
  function linkOf(row) { return row.querySelector(".r-link"); }
  function updateTable(animate) {
    var shown = Math.min(limit, matchingRows.length);
    var visible = new Set(matchingRows.slice(0, shown));
    rows.forEach(function (row) {
      var show = visible.has(row);
      row.classList.toggle("r-reveal", Boolean(animate && show && row.hidden));
      row.hidden = !show;
    });
    empty.hidden = shown > 0;
    if (total) total.innerHTML = "<strong>" + fmt(matchingRows.length) + "</strong> " + (matchingRows.length === 1 ? "entry" : "entries");
    controls.hidden = matchingRows.length <= pageSize;
    count.textContent = controls.hidden ? "" : "Showing " + fmt(shown) + " of " + fmt(matchingRows.length) + " entries.";
    var complete = shown === matchingRows.length;
    moreLabel.textContent = complete ? "Show fewer results" : moreText;
    more.classList.toggle("is-complete", complete);
  }

  more.addEventListener("click", function () {
    var firstNew = matchingRows[limit];
    limit = firstNew ? limit + pageSize : pageSize;
    updateTable(true);
    saveResultsState();
    if (firstNew) linkOf(firstNew).focus({ preventScroll: true });
  });

  function resultFor(key) {
    return matchingRows.find(function (row) { return row.getAttribute("data-key") === key; });
  }

  function revealResult(row) {
    if (!row || !row.hidden) return;
    limit = matchingRows.indexOf(row) + 1;
    updateTable(true);
    saveResultsState();
  }

  // Each entry opens its own page (/impact/updates/:id). The project name is the real link
  // (keyboard, screen readers, open in new tab); a click anywhere else on the row follows it too.
  table.addEventListener("click", function (e) {
    var row = e.target.closest("tr.r-row");
    if (!row || e.target.closest("a")) return;
    var link = linkOf(row);
    if (e.metaKey || e.ctrlKey) window.open(link.href, "_blank");
    else window.location.href = link.href;
  });

  function applyFilter(cat) {
    selectedCategory = cat;
    var shown = 0;
    Object.keys(markers).forEach(function (id) {
      var m = markers[id];
      var show = cat === "all" || m.cat === cat;
      if (show) { shown++; if (!map.hasLayer(m)) m.addTo(map); }
      else if (map.hasLayer(m)) map.removeLayer(m);
    });
    var listShown = 0;
    document.querySelectorAll("#map-list li[data-cat]").forEach(function (li) {
      li.hidden = !(cat === "all" || li.getAttribute("data-cat") === cat);
      if (!li.hidden) listShown++;
    });
    var lc = document.getElementById("map-list-count");
    if (lc) lc.textContent = listShown;
    filterButtons.forEach(function (b) {
      var on = b.getAttribute("data-filter-btn") === cat;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    if (note && map) note.textContent = "Showing " + shown + " locations" + noteSuffix;
    limit = pageSize;
    matchingRows = rows.filter(function (row) { return cat === "all" || row.getAttribute("data-cat") === cat; });
    updateStats(cat);
    updateTable();
    saveResultsState();
  }

  var savedResults = history.state?.impactResults;
  if (savedResults && filterButtons.some(function (button) {
    return button.getAttribute("data-filter-btn") === savedResults.category;
  })) {
    if (savedResults.category !== "all") applyFilter(savedResults.category);
    limit = savedResults.limit;
    saveResultsState();
  }
  updateTable();
  window.addEventListener("pagehide", saveResultsState);

  // Clicking a popup jumps to that place's newest row in the table and highlights it.
  el.addEventListener("click", function (e) {
    var link = e.target.closest(".map-popup-link");
    if (!link) return;
    var row = resultFor(link.getAttribute("data-key"));
    if (!row) return; // fall back to the plain #results jump
    e.preventDefault();
    revealResult(row);
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("r-flash"); void row.offsetWidth; row.classList.add("r-flash");
    linkOf(row).focus({ preventScroll: true });
  });

  // The pillar bar above the numbers filters the numbers, the map and the results together.
  filterButtons.forEach(function (b) {
    b.addEventListener("click", function () { applyFilter(b.getAttribute("data-filter-btn")); });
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
