(() => {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (motion.matches || !("IntersectionObserver" in window)) return;

  const format = new Intl.NumberFormat("en-US");

  function countUp(stat) {
    const value = Number(stat.dataset.count);
    if (!Number.isFinite(value) || value === 0) return;

    // Keep the original value in flow and exposed to assistive technology.
    const counter = document.createElement("span");
    counter.className = "home-count-current";
    counter.setAttribute("aria-hidden", "true");
    counter.textContent = "0";
    stat.append(counter);
    stat.classList.add("is-counting");

    let start;
    function frame(now) {
      start ??= now;
      const progress = Math.min((now - start) / 950, 1);
      if (progress === 1 || motion.matches) {
        stat.classList.remove("is-counting");
        counter.remove();
        return;
      }
      counter.textContent = format.format(Math.round(value * progress * (2 - progress)));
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
        target.classList.add("home-scroll-enter");
      }
    }
  });

  document.querySelectorAll(
    ".home-pillars .pcard, .home-impact [data-count], .home-update-card, .home-involved-intro, .home-involved-cta"
  ).forEach((target) => observer.observe(target));
})();
