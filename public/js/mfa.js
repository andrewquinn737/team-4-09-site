// Passkeys on the sign-in step (/admin/login/verify) and on Sign-in security (/admin/security).
// Uses the SimpleWebAuthn browser bundle, served from /vendor/simplewebauthn.
(function () {
  var W = window.SimpleWebAuthnBrowser;
  var supported = !!(W && W.browserSupportsWebAuthn && W.browserSupportsWebAuthn());

  function post(url, body) {
    return fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (data) { if (!r.ok) throw new Error(data.error || "Something went wrong. Try again."); return data; }); });
  }
  function showError(el, err) {
    if (!el) return;
    // The person closed the fingerprint/passkey prompt: not an error worth shouting about.
    var cancelled = err && (err.name === "NotAllowedError" || err.name === "AbortError");
    el.textContent = cancelled ? "The passkey prompt was closed. Try again when you're ready." : (err && err.message) || "Something went wrong. Try again.";
    el.hidden = false;
  }

  // Sign in with a passkey.
  var loginBtn = document.getElementById("passkey-login");
  if (loginBtn) {
    var loginErr = document.getElementById("passkey-error");
    if (!supported) { loginBtn.disabled = true; showError(loginErr, { message: "This browser can't use passkeys. Use another way below." }); }
    loginBtn.addEventListener("click", function () {
      var csrf = loginBtn.getAttribute("data-csrf");
      loginErr.hidden = true; loginBtn.disabled = true;
      post("/admin/login/verify/passkey-options", { _csrf: csrf })
        .then(function (options) { return W.startAuthentication({ optionsJSON: options }); })
        .then(function (response) { return post("/admin/login/verify/passkey", { _csrf: csrf, response: response }); })
        .then(function (res) { window.location.href = res.redirect || "/admin"; })
        .catch(function (err) { loginBtn.disabled = false; showError(loginErr, err); });
    });
  }

  // Add a passkey.
  var addForm = document.getElementById("passkey-add");
  if (addForm) {
    var addErr = document.getElementById("passkey-error");
    if (!supported) {
      document.getElementById("passkey-unsupported").hidden = false;
      addForm.querySelector("button").disabled = true;
    }
    var nameInput = addForm.querySelector("[name=name]");
    if (!nameInput.value) {
      var ua = navigator.userAgent;
      nameInput.value = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : "";
    }
    addForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var csrf = addForm.getAttribute("data-csrf");
      var btn = addForm.querySelector("button");
      addErr.hidden = true; btn.disabled = true;
      post("/admin/security/passkey/options", { _csrf: csrf })
        .then(function (options) { return W.startRegistration({ optionsJSON: options }); })
        .then(function (response) { return post("/admin/security/passkey", { _csrf: csrf, response: response, name: nameInput.value }); })
        .then(function (res) { window.location.href = res.redirect || "/admin/security"; })
        .catch(function (err) {
          btn.disabled = false;
          if (err && err.name === "InvalidStateError") err = { message: "This device already has a passkey for your account." };
          showError(addErr, err);
        });
    });
  }

  // Recovery codes: copy / print. Confirm before removing things.
  document.querySelectorAll("[data-copy-codes]").forEach(function (b) {
    b.addEventListener("click", function () {
      navigator.clipboard.writeText(b.getAttribute("data-copy-codes")).then(function () { b.textContent = "Copied"; });
    });
  });
  document.querySelectorAll("[data-print]").forEach(function (b) { b.addEventListener("click", function () { window.print(); }); });
  document.querySelectorAll("form[data-confirm]").forEach(function (f) {
    f.addEventListener("submit", function (e) { if (!window.confirm(f.getAttribute("data-confirm"))) e.preventDefault(); });
  });
  // A single button that asks first (e.g. "Remove" on a page block).
  document.querySelectorAll("button[data-confirm]").forEach(function (b) {
    b.addEventListener("click", function (e) { if (!window.confirm(b.getAttribute("data-confirm"))) e.preventDefault(); });
  });
})();
