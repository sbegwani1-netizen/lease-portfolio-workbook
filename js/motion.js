/* Motion shared by every public page. Content stays visible without it. */
(() => {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $$ = s => [...document.querySelectorAll(s)];

  // Reading progress line
  const bar = document.createElement("div");
  bar.className = "m-progress";
  document.body.appendChild(bar);
  const progress = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    bar.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
  };
  addEventListener("scroll", progress, { passive: true });
  progress();

  if (still || !("IntersectionObserver" in window)) return;

  const seen = (els, fn, threshold = 0.2) => {
    const io = new IntersectionObserver(list => list.forEach(e => {
      if (e.isIntersecting) { fn(e.target); io.unobserve(e.target); }
    }), { threshold });
    els.forEach(el => io.observe(el));
  };

  // Headlines arrive word by word
  $$("main h1, main h2").forEach(h => {
    let i = 0;
    const walk = node => [...node.childNodes].forEach(child => {
      if (child.nodeType === 3) {
        const frag = document.createDocumentFragment();
        child.textContent.split(/(\s+)/).forEach(word => {
          if (!word.trim()) { frag.append(word); return; }
          const span = document.createElement("span");
          span.className = "m-word";
          span.style.setProperty("--w", i++);
          span.textContent = word;
          frag.append(span);
        });
        child.replaceWith(frag);
      } else if (child.nodeName !== "BR") walk(child);
    });
    walk(h);
    h.classList.add("m-split");
  });
  seen($$(".m-split"), el => el.classList.add("m-in"), 0.1);

  // Reviewer's pencil strokes and margin notes
  seen($$(".mark, .thought"), el => el.classList.add("m-in"), 0.6);

  // Scroll reveal for pages that do not use site.css
  if (!document.querySelector('link[href="css/site.css"]')) {
    const extra = $$(".group-head, .engine, .governance .inner, .steps li, fieldset, .password-card, main.wrap > h2, main.wrap li, .table-scroll");
    extra.forEach(el => el.classList.add("m-rise"));
    seen(extra, el => el.classList.add("m-in"), 0.05);
  }

  // Cards lean towards the pointer and catch the light
  $$(".card, .tile, .engine, .calc").forEach(card => {
    card.classList.add("m-spot");
    card.addEventListener("pointermove", e => {
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - r.left}px`);
      card.style.setProperty("--my", `${e.clientY - r.top}px`);
    });
  });

  // The product window straightens as it scrolls into view
  const win = document.querySelector(".stage .window");
  if (win) {
    const tilt = () => {
      const top = win.getBoundingClientRect().top / innerHeight;
      const t = Math.min(Math.max((top - 0.2) / 0.8, 0), 1);
      win.style.transform = `perspective(1400px) rotateX(${t * 14}deg)`;
    };
    addEventListener("scroll", tilt, { passive: true });
    tilt();
  }
})();
