// Admin > Projects: pick a location on a satellite map. Clicking the map or dragging the pin
// fills the Latitude/Longitude fields; typing in them moves the pin.
(function () {
  var el = document.getElementById("pick-map");
  if (!el || !window.L) return;
  var latIn = document.getElementById("latitude");
  var lngIn = document.getElementById("longitude");
  var editable = !latIn.disabled && !latIn.closest("fieldset[disabled]");
  var lat = parseFloat(el.getAttribute("data-lat"));
  var lng = parseFloat(el.getAttribute("data-lng"));
  var has = isFinite(lat) && isFinite(lng);

  var map = L.map(el, { attributionControl: true, scrollWheelZoom: false }).setView(has ? [lat, lng] : [-8.9, 159.6], has ? 11 : 6);
  var ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
  L.tileLayer(ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 18, maxNativeZoom: 17, attribution: "Imagery &copy; Esri" }).addTo(map);
  L.tileLayer(ESRI + "Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 18, maxNativeZoom: 17 }).addTo(map);
  // Wheel zoom only after the map is clicked, so scrolling the page doesn't zoom it.
  map.on("focus click", function () { map.scrollWheelZoom.enable(); });
  map.on("blur mouseout", function () { map.scrollWheelZoom.disable(); });

  var pin = null;
  function round(x) { return Math.round(x * 1e6) / 1e6; }
  function place(p, fromInputs) {
    if (!pin) {
      pin = L.circleMarker(p, { radius: 9, color: "#fff", weight: 3, fillColor: "#E2563F", fillOpacity: 1 }).addTo(map);
    } else {
      pin.setLatLng(p);
    }
    if (!fromInputs) { latIn.value = round(p.lat); lngIn.value = round(p.lng); }
  }
  if (has) place(L.latLng(lat, lng), true);
  if (editable) {
    map.on("click", function (e) { place(e.latlng, false); });
    function fromInputs() {
      var a = parseFloat(latIn.value), b = parseFloat(lngIn.value);
      if (isFinite(a) && isFinite(b) && a >= -90 && a <= 90 && b >= -180 && b <= 180) { place(L.latLng(a, b), true); map.panTo([a, b]); }
    }
    latIn.addEventListener("change", fromInputs);
    lngIn.addEventListener("change", fromInputs);
    var clear = document.getElementById("pick-clear");
    if (clear) clear.addEventListener("click", function () {
      latIn.value = ""; lngIn.value = "";
      if (pin) { map.removeLayer(pin); pin = null; }
    });
  }
})();
