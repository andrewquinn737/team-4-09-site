// Field entries list: "Select all waiting entries" ticks every entry that can be approved in bulk.
(function () {
  var all = document.getElementById("bulk-all");
  if (!all) return;
  var picks = function () { return Array.prototype.slice.call(document.querySelectorAll(".bulk-pick")); };
  all.addEventListener("change", function () { picks().forEach(function (c) { c.checked = all.checked; }); });
  picks().forEach(function (c) {
    c.addEventListener("change", function () { all.checked = picks().every(function (x) { return x.checked; }); });
  });
})();
