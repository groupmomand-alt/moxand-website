(function () {
  var f = document.querySelector("form.quote");
  if (!f) return;
  f.addEventListener("submit", function (e) {
    e.preventDefault();
    var ok = f.querySelector(".form-msg:not(.error)");
    var err = f.querySelector(".form-msg.error");
    var b = f.querySelector("button[type=submit]");
    var t = b ? b.textContent : "";
    if (ok) ok.classList.remove("show");
    if (err) err.classList.remove("show");
    if (!f.checkValidity()) {
      f.reportValidity();
      return;
    }
    var data = {};
    new FormData(f).forEach(function (v, k) {
      if (v === "") return;
      data[k] = data[k] ? data[k] + ", " + v : v;
    });
    var subject = f.getAttribute("data-subject") || "New quote - MOXAND";
    data._subject = subject;
    data._template = "table";
    var lead = {};
    Object.keys(data).forEach(function (k) {
      lead[k] = data[k];
    });
    try {
      lead.page = location.pathname;
    } catch (ignore) {}
    if (b) {
      b.disabled = true;
      b.textContent = "Sending...";
    }
    // CRM and the dashboard are extra. FormSubmit still decides the message the visitor sees.
    fetch("/api/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(lead),
      keepalive: true,
    }).catch(function () {});
    fetch("https://formsubmit.co/ajax/info@moxand.com", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(data),
    })
      .then(function (r) {
        if (!r.ok) throw 0;
        return r.json();
      })
      .then(function () {
        f.reset();
        if (ok) ok.classList.add("show");
        if (window.gtag) gtag("event", "generate_lead", { form: subject });
      })
      .catch(function () {
        if (err) err.classList.add("show");
      })
      .finally(function () {
        if (!b) return;
        b.disabled = false;
        b.textContent = t;
      });
  });
})();
