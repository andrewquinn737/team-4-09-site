// Contact form: show only the questions that apply to the chosen inquiry type and country.
// Without JavaScript every question is shown and the server still checks everything.
(function () {
  var form = document.querySelector("[data-inquiry-form]");
  if (!form) return;
  var type = form.querySelector("#inquiry_type");
  var country = form.querySelector("#country");
  var needsOrg = ["funder", "university", "business"];

  function update() {
    var t = type.value;
    form.querySelectorAll("[data-show-for]").forEach(function (el) {
      // Before a type is chosen, show everything so nothing seems missing.
      el.hidden = t !== "" && el.getAttribute("data-show-for").split(" ").indexOf(t) === -1;
    });
    var hint = form.querySelector("[data-org-hint]");
    if (hint) hint.textContent = needsOrg.indexOf(t) !== -1 ? "(required)" : t ? "(optional)" : "(required for funders, universities, and businesses)";
    form.querySelectorAll("[data-show-when-country]").forEach(function (el) {
      el.hidden = country.value !== el.getAttribute("data-show-when-country");
    });
  }
  type.addEventListener("change", update);
  country.addEventListener("change", update);
  update();

  // After a failed submit, move focus to the list of problems so screen readers announce it.
  var summary = document.getElementById("error-summary");
  if (summary) summary.focus();

  // Stop double-clicks from sending twice.
  form.addEventListener("submit", function () {
    var btn = form.querySelector("button[type=submit]");
    if (btn) { setTimeout(function () { btn.disabled = true; }, 0); }
  });
})();
