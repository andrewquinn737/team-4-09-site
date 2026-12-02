// Give online form: shows the "other amount" box only when it's chosen, and keeps the
// card-fee note and the button label in step with the chosen gift. The form works without it.
(function () {
  var form = document.getElementById("donate-form");
  if (!form) return;
  var custom = document.getElementById("custom");
  var customWrap = document.getElementById("custom-wrap");
  var cover = document.getElementById("cover");
  var coverLabel = document.getElementById("cover-label");
  var submit = document.getElementById("donate-submit");
  var submitText = document.getElementById("submit-text");
  var canPay = submit && !submit.disabled;

  function money(cents) {
    return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
  }
  // Same formula as lib/payments.js feeCover(): Stripe's 2.9% + 30c.
  function fee(cents) { return Math.ceil((cents + 30) / (1 - 0.029)) - cents; }

  function chosen(name) {
    var el = form.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : "";
  }

  function update() {
    var amount = chosen("amount");
    var other = amount === "other";
    customWrap.hidden = !other;
    var dollars = Number(other ? custom.value.replace(/[$,\s]/g, "") : amount);
    var cents = isFinite(dollars) && dollars > 0 ? Math.round(dollars * 100) : 0;
    var monthly = chosen("frequency") === "monthly";
    if (cents) {
      var f = fee(cents);
      coverLabel.textContent = "Add " + money(f) + " to cover card fees, so SRCA receives your whole " + money(cents) + ".";
      if (canPay) {
        var total = cents + (cover.checked ? f : 0);
        submitText.textContent = "Give " + money(total) + (monthly ? " monthly" : "");
      }
    } else if (canPay) {
      submitText.textContent = "Continue to secure payment";
    }
  }

  form.addEventListener("change", update);
  custom.addEventListener("input", update);
  custom.addEventListener("focus", function () {
    var otherRadio = form.querySelector('input[name="amount"][value="other"]');
    if (otherRadio && !otherRadio.checked) { otherRadio.checked = true; update(); }
  });
  form.addEventListener("submit", function () {
    if (canPay) { submit.disabled = true; submitText.textContent = "Opening secure payment…"; }
  });
  // Returning with the back button: re-enable the button.
  window.addEventListener("pageshow", function () { if (canPay) submit.disabled = false; update(); });
  update();
})();
