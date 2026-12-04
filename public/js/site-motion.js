// Add subtle entrance and count-up effects only when the visitor has not requested
// reduced motion. IntersectionObserver keeps off-screen content idle until needed,
// and observing individual content avoids moving section backgrounds or page anchors.
(() => {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (motion.matches || !("IntersectionObserver" in window)) return;

  const format = new Intl.NumberFormat("en-US");

  function countUp(stat) {
    const group = stat.closest(".impact-stats");
    // A filter change gives the Impact map ownership of these totals.
    if (group?.hasAttribute("data-filtered")) return;

    const value = Number(stat.dataset.count);
    if (!Number.isFinite(value) || value === 0) return;

    const finalText = stat.textContent;
    let start;
    function frame(now) {
      if (group?.hasAttribute("data-filtered")) return;
      start ??= now;
      const progress = Math.min((now - start) / 950, 1);
      if (progress === 1 || motion.matches) {
        stat.textContent = finalText;
        return;
      }
      const text = format.format(Math.round(value * progress * (2 - progress)));
      if (stat.textContent !== text) stat.textContent = text;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      if (motion.matches) continue;

      if (target.hasAttribute("data-count")) {
        countUp(target);
      } else {
        target.classList.add("motion-enter");
      }
    }
  });

  const main = document.getElementById("main");
  if (!main) return;

  // Observe content within sections so their backgrounds, controls and anchors stay still.
  const individual = [
    ".section-heading", ".home-impact > .wrap > :not(.istats, .section-heading)", ".home-involved-intro",
    ".pillar-intro .pillar-split", ".pillar-updates h3", ".pillar-nav h2",
    ".pillar-projects .source-note", ".pillar-business-banner",
    ".center-items > :first-child", ".site-section > .wrap > .note",
    "[data-count]"
  ];
  main.querySelectorAll(individual.join(", ")).forEach((target) => observer.observe(target));

  const groups = [
    ".pcard", ".card", ".panel-card:not(.contact-form-card)",
    ".about-goal", ".prow", ".pillar-steps > li",
    ".gallery > figure", ".gallery-one", ".news-list > li",
    ".panel-card .link-list > li", ".pillar-project",
    ".site-section .list > li", ".pillar-nav li"
  ];
  for (const selector of groups) {
    const siblingCounts = new Map();
    main.querySelectorAll(selector).forEach((target) => {
      const index = siblingCounts.get(target.parentElement) ?? 0;
      siblingCounts.set(target.parentElement, index + 1);
      // Repeat the homepage's three beats so long, database-driven lists stay responsive.
      if (index % 3) target.classList.add(`motion-delay-${index % 3}`);
      observer.observe(target);
    });
  }

  main.querySelectorAll(".home-involved-cta").forEach((target) => {
    target.classList.add("motion-delay-1");
    observer.observe(target);
  });
})();
