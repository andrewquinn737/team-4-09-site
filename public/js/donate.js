// Give online form: shows the "other amount" box only when it's chosen, and keeps the
// card-fee note and the button label in step with the chosen gift. The form works without it.
(function () {
  var form = document.querySelector("#donate-form, #give-selection");
  if (!form) return;
  var custom = document.getElementById("custom");
  var customWrap = document.getElementById("custom-wrap");
  var cover = document.getElementById("cover");
  var coverLabel = document.getElementById("cover-label");
  var submit = document.getElementById("donate-submit");
  var submitText = document.getElementById("submit-text");
  var summary = document.getElementById("gift-summary");
  var canPay = submit && !submit.disabled;
  var demo = form.hasAttribute("data-demo");

  function money(cents) {
    return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
  }
  // Same formula as lib/payments.js feeCover(): Stripe's 2.9% + 30c.
  function fee(cents) { return Math.ceil((cents + 30) / (1 - 0.029)) - cents; }

  // ---- The current goal: progress bar, its steps, and what this gift adds ---------------------
  var goalBox = document.getElementById("goal-box");
  var goalCount = document.getElementById("goal-count");
  var goalYou = document.getElementById("goal-you");
  function usd(d) { return "$" + Math.round(d).toLocaleString("en-US"); }
  function showGoal(cents, monthly) {
    if (!goalBox) return;
    var goal = Number(goalBox.dataset.goal), raised = Number(goalBox.dataset.raised);
    var steps = []; try { steps = JSON.parse(goalBox.dataset.steps || "[]"); } catch (err) { steps = []; }
    var pct = function (d) { return Math.max(0, Math.min(100, 100 * d / goal)); };
    var counting = goalCount ? goalCount.checked : false;
    var gift = counting ? cents / 100 : 0; // the gift itself; extra for card fees isn't counted
    var after = raised + gift;
    goalBox.querySelector("[data-goal-fill]").style.width = pct(raised) + "%";
    var giftBar = goalBox.querySelector("[data-goal-gift]");
    giftBar.style.left = pct(raised) + "%";
    giftBar.style.width = Math.max(0, pct(after) - pct(raised)) + "%";
    goalBox.querySelectorAll("[data-goal-mark]").forEach(function (m) {
      var a = Number(m.getAttribute("data-goal-mark"));
      m.style.left = pct(a) + "%";
      m.classList.toggle("is-yours", a > raised && a <= after);
    });
    goalBox.querySelectorAll("[data-goal-step]").forEach(function (li) {
      var a = Number(li.getAttribute("data-goal-step"));
      li.classList.toggle("is-yours", a > raised && a <= after);
    });
    if (!goalYou) return;
    if (!counting) { goalYou.textContent = "Your gift goes where it's needed most, not toward this goal."; return; }
    if (!gift) { goalYou.textContent = "Choose an amount to see what it adds to the goal."; return; }
    var parts = ["Your " + usd(gift) + (monthly ? " this month" : "") + " brings the goal to " + usd(Math.min(after, goal)) + " of " + usd(goal) + " (" + Math.round(pct(after)) + "%)."];
    var hit = steps.filter(function (s) { return s[0] > raised && s[0] <= after; });
    var next = steps.filter(function (s) { return s[0] > after; })[0];
    if (after >= goal && raised < goal) parts.push("That completes the goal!");
    else if (hit.length) parts.push("It reaches the step: " + hit[hit.length - 1][1] + ".");
    if (next && after < goal) parts.push(usd(next[0] - after) + " more reaches the next step: " + next[1] + ".");
    else if (!next && after < goal) parts.push(usd(goal - after) + " still to go.");
    goalYou.textContent = parts.join(" ");
  }
  if (goalCount) goalCount.addEventListener("change", function () { update(); });

  function chosen(name) {
    var el = form.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : "";
  }

  function update() {
    var amount = chosen("amount");
    var other = amount === "other";
    customWrap.hidden = !other;
    var raw = other ? custom.value.trim() : amount;
    var dollars = Number(raw.replace(/[$,]/g, ""));
    var cents = /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw) ? Math.round(dollars * 100) : 0;
    var monthly = chosen("frequency") === "monthly";
    if (summary) {
      custom.required = other;
      var validAmount = cents >= Number(form.dataset.min) * 100 && cents <= Number(form.dataset.max) * 100;
      custom.setCustomValidity(other && raw && !validAmount ? "Enter a valid donation amount within the displayed range." : "");
      var designation = form.querySelector('input[name="designation"]:checked');
      var message = [validAmount ? money(cents) : "Enter a custom amount",
        monthly ? summary.dataset.monthly : summary.dataset.oneTime,
        designation && designation.dataset.label].filter(Boolean).join(" · ");
      if (summary.textContent !== message) summary.textContent = message;
      return;
    }
    showGoal(cents, monthly);
    if (cents) {
      var f = fee(cents);
      coverLabel.textContent = "Add " + money(f) + " to cover card fees, so SR&C receives your whole " + money(cents) + ".";
      if (canPay && !demo) {
        var total = cents + (cover.checked ? f : 0);
        submitText.textContent = "Give " + money(total) + (monthly ? " monthly" : "");
      }
    } else {
      coverLabel.textContent = "Add about 3% to cover card fees, so SR&C receives your whole gift.";
      if (canPay && !demo) submitText.textContent = "Continue to secure payment";
    }
  }

  form.addEventListener("change", update);
  custom.addEventListener("input", update);
  custom.addEventListener("focus", function () {
    var otherRadio = form.querySelector('input[name="amount"][value="other"]');
    if (otherRadio && !otherRadio.checked) { otherRadio.checked = true; update(); }
  });
  if (summary) {
    window.addEventListener("pageshow", update);
    update();
    return;
  }
  var preview = document.querySelector("#pay[data-preview]");
  form.addEventListener("submit", function (e) {
    if (demo) return; // Both demo actions use native submission to their own routes.
    if (preview) { e.preventDefault(); showClosed(); return; } // payments not switched on yet
    if (canPay) {
      submit.disabled = true;
      submitText.textContent = "Opening secure payment";
    }
  });

  // ---- Payment details (design preview until Stripe is switched on) -------------------------
  // The card boxes belong to no form and have no name, so what's typed never leaves the page.
  // Its buttons need nothing filled in: they play the thank-you animation, then say online
  // giving isn't switched on yet. Once Stripe is connected this preview isn't on the page.
  var closed = document.getElementById("pay-closed");
  var playing = false;
  function note() {
    if (!closed) return;
    closed.hidden = false;
    closed.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function showClosed(e) {
    if (e) e.preventDefault();
    if (playing) return;
    if (closed) closed.hidden = true;
    if (typeof window.srcaCelebrate !== "function") return note();
    playing = true;
    window.srcaCelebrate(null, function () { playing = false; note(); });
  }
  if (preview) {
    var panels = preview.querySelectorAll("[data-pay]");
    preview.addEventListener("change", function (e) {
      if (e.target.name !== "pay_method_preview") return;
      var m = e.target.value;
      panels.forEach(function (p) { p.hidden = p.getAttribute("data-pay") !== m; });
      submit.hidden = m !== "card"; // Apple Pay and Google Pay have their own buttons
      if (closed) closed.hidden = true;
    });
    document.querySelectorAll("[data-pay-confirm]").forEach(function (b) { b.addEventListener("click", showClosed); });

    var num = document.getElementById("cc-number");
    var brands = preview.querySelectorAll(".pay-brand");
    num.addEventListener("input", function () {
      var d = num.value.replace(/\D/g, "").slice(0, 19);
      var amex = /^3[47]/.test(d);
      num.value = amex ? d.replace(/^(\d{0,4})(\d{0,6})(\d{0,5}).*/, function (_, a, b, c) { return [a, b, c].filter(Boolean).join(" "); })
                       : d.replace(/(\d{4})(?=\d)/g, "$1 ");
      var brand = /^4/.test(d) ? "visa" : /^(5[1-5]|2[2-7])/.test(d) ? "mastercard" : amex ? "amex" : "";
      brands.forEach(function (b) { b.classList.toggle("is-dim", Boolean(brand) && b.getAttribute("data-brand") !== brand); });
    });
    var exp = document.getElementById("cc-exp");
    exp.addEventListener("input", function (e) {
      var d = exp.value.replace(/\D/g, "").slice(0, 4);
      if (d.length === 1 && Number(d) > 1) d = "0" + d;
      exp.value = d.length > 2 || (d.length === 2 && e.inputType !== "deleteContentBackward") ? d.slice(0, 2) + " / " + d.slice(2) : d;
    });
    var cvc = document.getElementById("cc-cvc");
    cvc.addEventListener("input", function () { cvc.value = cvc.value.replace(/\D/g, "").slice(0, 4); });
  }
  // Returning with the back button: re-enable the button.
  window.addEventListener("pageshow", function () { if (canPay) submit.disabled = false; update(); });
  update();
})();
