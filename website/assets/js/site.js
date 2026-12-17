// VLSI Hub site - shared behaviour. No dependencies.

(function () {
  "use strict";

  var doc = document;
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---- header state -------------------------------------------------------
  var header = doc.querySelector(".site-header");
  function onScroll() {
    if (!header) return;
    header.classList.toggle("is-scrolled", window.scrollY > 8);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // ---- mobile menu --------------------------------------------------------
  var nav = doc.querySelector(".nav");
  var menuBtn = doc.querySelector(".menu-btn");
  if (nav && menuBtn) {
    menuBtn.addEventListener("click", function () {
      var open = nav.classList.toggle("is-open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    nav.addEventListener("click", function (e) {
      if (e.target.closest("a")) {
        nav.classList.remove("is-open");
        menuBtn.setAttribute("aria-expanded", "false");
      }
    });
  }

  // ---- active nav ---------------------------------------------------------
  var here = window.location.pathname.split("/").pop() || "index.html";
  doc.querySelectorAll(".nav-links a").forEach(function (a) {
    var target = a.getAttribute("href") || "";
    if (target === here || (here === "index.html" && target === "index.html")) {
      a.setAttribute("aria-current", "page");
    }
  });

  // ---- bars: width from data-value / data-max ------------------------------
  doc.querySelectorAll(".bar-fill").forEach(function (bar) {
    var row = bar.closest(".bar-row");
    var track = bar.closest(".bar-track");
    if (!row || !track) return;
    var value = parseFloat(bar.getAttribute("data-value"));
    var max = parseFloat(bar.getAttribute("data-max"));
    if (isNaN(max)) max = 100;
    if (isNaN(value)) return;
    var pct = Math.max(0, Math.min(100, (value / max) * 100));
    bar.style.setProperty("--w", pct.toFixed(1) + "%");
  });

  // ---- chart line length for the draw-on animation ------------------------
  doc.querySelectorAll(".chart-svg .series").forEach(function (path) {
    try {
      var len = path.getTotalLength();
      path.style.setProperty("--len", Math.ceil(len) + "px");
    } catch (e) {
      // non-measurable path (display:none) - leave the default
    }
  });

  // ---- reveal on scroll ---------------------------------------------------
  var revealEls = Array.prototype.slice.call(doc.querySelectorAll(".reveal"));
  if (reduceMotion || !("IntersectionObserver" in window)) {
    revealEls.forEach(function (el) { el.classList.add("is-in"); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-in");
        io.unobserve(entry.target);
      });
    }, { threshold: 0.16, rootMargin: "0px 0px -6% 0px" });
    revealEls.forEach(function (el, i) {
      if (!el.style.getPropertyValue("--d")) {
        el.style.setProperty("--d", Math.min(i % 4, 3) * 70 + "ms");
      }
      io.observe(el);
    });
  }

  // ---- counters -----------------------------------------------------------
  var counters = Array.prototype.slice.call(doc.querySelectorAll("[data-count]"));
  function runCounter(el) {
    var end = parseFloat(el.getAttribute("data-count"));
    var dec = parseInt(el.getAttribute("data-decimals") || "0", 10);
    var prefix = el.getAttribute("data-prefix") || "";
    var suffix = el.getAttribute("data-suffix") || "";
    if (isNaN(end)) return;
    if (reduceMotion) {
      el.textContent = prefix + end.toFixed(dec) + suffix;
      return;
    }
    var start = performance.now();
    var dur = 1100;
    function tick(now) {
      var t = Math.min(1, (now - start) / dur);
      var eased = 1 - Math.pow(1 - t, 3);
      el.textContent = prefix + (end * eased).toFixed(dec) + suffix;
      if (t < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
  if ("IntersectionObserver" in window && !reduceMotion) {
    var cio = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        runCounter(entry.target);
        cio.unobserve(entry.target);
      });
    }, { threshold: 0.5 });
    counters.forEach(function (el) { cio.observe(el); });
  } else {
    counters.forEach(runCounter);
  }

  // ---- copy buttons -------------------------------------------------------
  doc.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var sel = btn.getAttribute("data-copy");
      var src = sel ? doc.querySelector(sel) : null;
      if (!src) return;
      var text = src.innerText;
      var done = function () {
        var old = btn.textContent;
        btn.textContent = "copied";
        setTimeout(function () { btn.textContent = old; }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, done);
      } else {
        var range = doc.createRange();
        range.selectNodeContents(src);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        try { doc.execCommand("copy"); } catch (e) { /* ignore */ }
        selection.removeAllRanges();
        done();
      }
    });
  });

  // ---- footer year --------------------------------------------------------
  var yearEl = doc.querySelector("[data-year]");
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());
})();
