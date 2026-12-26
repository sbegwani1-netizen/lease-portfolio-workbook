/* Menu, footer year and scroll animations for the public pages. */
(() => {
  const nav = document.getElementById("nav"), btn = document.getElementById("menu-btn");
  if (btn) {
    const setOpen = open => { nav.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open)); };
    btn.addEventListener("click", () => setOpen(!nav.classList.contains("open")));
    nav.querySelectorAll('a[href^="#"]').forEach(a => a.addEventListener("click", () => setOpen(false)));
  }

  const year = document.getElementById("year");
  if (year) year.textContent = new Date().getFullYear();

  const header = document.querySelector(".header");
  const onScroll = () => header.classList.toggle("is-scrolled", window.scrollY > 8);
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  document.querySelectorAll(".stagger").forEach(group =>
    [...group.children].forEach((child, i) => child.style.setProperty("--i", i)));

  const targets = document.querySelectorAll(".reveal, .stagger");
  if (!("IntersectionObserver" in window)) { targets.forEach(el => el.classList.add("in")); return; }
  const io = new IntersectionObserver(entries => entries.forEach(entry => {
    if (entry.isIntersecting) { entry.target.classList.add("in"); io.unobserve(entry.target); }
  }), { threshold: 0.08 });
  targets.forEach(el => io.observe(el));
})();
