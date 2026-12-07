/**
 * Motion layer for the VibeChat UI.
 *
 * Inspired by the high-energy explainer motion language:
 *  - kinetic entrances staggered on a beat
 *  - shape/orb continuity between sections
 *  - one signature celebration moment (confetti on match)
 *  - small magnetic/parallax micro-interactions
 *
 * Transform/opacity only. Everything is disabled for prefers-reduced-motion.
 */
(function () {
  'use strict';

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(pointer: fine)').matches;
  const cleanups = [];

  /* ---------------- scroll reveals ---------------- */

  function initReveal() {
    const items = Array.from(document.querySelectorAll('[data-reveal]'));
    if (!items.length) return;

    if (reduced || !('IntersectionObserver' in window)) {
      items.forEach((el) => el.classList.add('is-visible'));
      return;
    }

    items.forEach((el) => {
      el.classList.add('mg-reveal');
      const delay = Number(el.dataset.delay || 0);
      if (delay) el.style.setProperty('--mg-delay', `${delay}ms`);
    });

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        });
      },
      { threshold: 0.14, rootMargin: '0px 0px -8% 0px' }
    );

    items.forEach((el) => observer.observe(el));
    cleanups.push(() => observer.disconnect());
  }

  /* ---------------- pointer parallax on orbs ---------------- */

  function initParallax() {
    const layers = Array.from(document.querySelectorAll('[data-parallax]'));
    if (reduced || !finePointer || !layers.length) return;

    let raf = 0;
    let targetX = 0;
    let targetY = 0;

    function render() {
      raf = 0;
      layers.forEach((layer) => {
        const strength = Number(layer.dataset.parallax || 12);
        layer.style.transform = `translate3d(${targetX * strength}px, ${targetY * strength}px, 0)`;
      });
    }

    function onMove(event) {
      const x = event.clientX / window.innerWidth - 0.5;
      const y = event.clientY / window.innerHeight - 0.5;
      targetX = x;
      targetY = y;
      if (!raf) raf = requestAnimationFrame(render);
    }

    window.addEventListener('pointermove', onMove, { passive: true });
    cleanups.push(() => {
      window.removeEventListener('pointermove', onMove);
      if (raf) cancelAnimationFrame(raf);
    });
  }

  /* ---------------- magnetic buttons ---------------- */

  function initMagnetic() {
    if (reduced || !finePointer) return;

    document.querySelectorAll('[data-magnetic]').forEach((el) => {
      const strength = Number(el.dataset.magnetic || 5);

      function onMove(event) {
        const rect = el.getBoundingClientRect();
        const x = ((event.clientX - rect.left) / rect.width - 0.5) * strength * 2;
        const y = ((event.clientY - rect.top) / rect.height - 0.5) * strength * 2;
        el.style.setProperty('--mx', `${x.toFixed(2)}px`);
        el.style.setProperty('--my', `${y.toFixed(2)}px`);
      }

      function onLeave() {
        el.style.setProperty('--mx', '0px');
        el.style.setProperty('--my', '0px');
      }

      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerleave', onLeave);
      cleanups.push(() => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerleave', onLeave);
      });
    });
  }

  /* ---------------- confetti (signature match moment) ---------------- */

  let confettiCanvas = null;
  let confettiCtx = null;
  let confettiParticles = [];
  let confettiRaf = 0;

  function ensureConfettiCanvas() {
    if (confettiCanvas) return;
    confettiCanvas = document.createElement('canvas');
    confettiCanvas.id = 'mgConfetti';
    document.body.appendChild(confettiCanvas);
    confettiCtx = confettiCanvas.getContext('2d');

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      confettiCanvas.width = window.innerWidth * dpr;
      confettiCanvas.height = window.innerHeight * dpr;
      confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();
    window.addEventListener('resize', resize);
    cleanups.push(() => window.removeEventListener('resize', resize));
  }

  function launchConfetti(options) {
    if (reduced) return;
    ensureConfettiCanvas();

    const opts = options || {};
    const count = opts.count || 90;
    const colors = opts.colors || ['#4f46e5', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981'];
    const originX = opts.x == null ? window.innerWidth / 2 : opts.x;
    const originY = opts.y == null ? window.innerHeight * 0.3 : opts.y;

    for (let i = 0; i < count; i += 1) {
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const speed = 3 + Math.random() * 7;
      confettiParticles.push({
        x: originX,
        y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 3,
        size: 4 + Math.random() * 6,
        rotation: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.25,
        color: colors[(Math.random() * colors.length) | 0],
        life: 1,
        decay: 0.008 + Math.random() * 0.01,
        shape: Math.random() > 0.5 ? 'rect' : 'circle',
      });
    }

    if (!confettiRaf) confettiRaf = requestAnimationFrame(tickConfetti);
  }

  function tickConfetti() {
    confettiRaf = 0;
    const width = window.innerWidth;
    const height = window.innerHeight;

    confettiCtx.clearRect(0, 0, width, height);

    confettiParticles = confettiParticles.filter((p) => p.life > 0);

    confettiParticles.forEach((p) => {
      p.vx *= 0.99;
      p.vy = p.vy * 0.99 + 0.12;
      p.x += p.vx;
      p.y += p.vy;
      p.rotation += p.spin;
      p.life -= p.decay;

      confettiCtx.save();
      confettiCtx.globalAlpha = Math.max(0, p.life);
      confettiCtx.translate(p.x, p.y);
      confettiCtx.rotate(p.rotation);
      confettiCtx.fillStyle = p.color;

      if (p.shape === 'circle') {
        confettiCtx.beginPath();
        confettiCtx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
        confettiCtx.fill();
      } else {
        confettiCtx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.55);
      }

      confettiCtx.restore();
    });

    if (confettiParticles.length) {
      confettiRaf = requestAnimationFrame(tickConfetti);
    } else {
      confettiCtx.clearRect(0, 0, width, height);
    }
  }

  /* ---------------- public API ---------------- */

  window.VibeMotion = {
    confetti: launchConfetti,
    celebrateMatch: function () {
      launchConfetti({ count: 110, y: window.innerHeight * 0.35 });
    },
    destroy: function () {
      cleanups.forEach((fn) => fn());
      cleanups.length = 0;
      if (confettiRaf) cancelAnimationFrame(confettiRaf);
      confettiParticles = [];
    },
  };

  function boot() {
    initReveal();
    initParallax();
    initMagnetic();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
