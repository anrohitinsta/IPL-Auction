/* Animated page background.
   Two styles:
     aurora (default) — calm navy with soft, slowly drifting blue and gold glow
     bokeh            — out-of-focus stadium floodlights drifting in depth
   Pick one with ?bg=bokeh in the address, or change DEFAULT below.
   window.StageBG.burst() throws a shower of gold (used on SOLD). */
(function () {
  'use strict';
  const DEFAULT = 'aurora';
  const params = new URLSearchParams(location.search);
  const MODE = ['aurora', 'bokeh'].includes(params.get('bg')) ? params.get('bg') : DEFAULT;
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Background canvas: drawn at low resolution and scaled up (soft + very cheap).
  const bg = document.createElement('canvas');
  bg.className = 'stage-bg';
  bg.setAttribute('aria-hidden', 'true');
  document.body.prepend(bg);
  const g = bg.getContext('2d');

  // Effects canvas for the SOLD burst.
  const fx = document.createElement('canvas');
  fx.className = 'stage-fx';
  document.body.appendChild(fx);
  const f = fx.getContext('2d');

  let W = 0, H = 0, small = false, SCALE = 0.25;
  let lights = [], sparks = [];
  let last = performance.now(), running = false, raf = 0;

  function sprite(rgb, size, hard) {
    const s = document.createElement('canvas');
    s.width = s.height = size;
    const c = s.getContext('2d');
    const r = size / 2;
    const gr = c.createRadialGradient(r, r, 0, r, r, r);
    if (hard) { // bokeh disc: flat centre, bright soft rim
      gr.addColorStop(0, `rgba(${rgb},.55)`);
      gr.addColorStop(0.72, `rgba(${rgb},.6)`);
      gr.addColorStop(0.86, `rgba(${rgb},.9)`);
      gr.addColorStop(1, `rgba(${rgb},0)`);
    } else {
      gr.addColorStop(0, `rgba(${rgb},1)`);
      gr.addColorStop(0.25, `rgba(${rgb},.7)`);
      gr.addColorStop(1, `rgba(${rgb},0)`);
    }
    c.fillStyle = gr;
    c.fillRect(0, 0, size, size);
    return s;
  }
  const SPARK = sprite('255,210,110', 48, false);

  // ---------- AURORA (clean) ----------
  // Deep navy with two or three very soft glows drifting slowly. Calm, not busy.
  const BLOBS = [
    { c: '40,72,230', a: 0.55, r: 0.75, x: 0.2, y: 0.05, ax: 0.1, ay: 0.06, s: 0.012, p: 0.0 },
    { c: '70,52,200', a: 0.28, r: 0.6, x: 0.85, y: 0.1, ax: 0.08, ay: 0.08, s: 0.009, p: 2.0 },
    { c: '235,165,50', a: 0.16, r: 0.55, x: 0.7, y: 1.05, ax: 0.12, ay: 0.04, s: 0.010, p: 4.0 },
  ];
  function drawAurora(t) {
    const w = bg.width, h = bg.height, m = Math.max(w, h);
    g.globalCompositeOperation = 'source-over';
    const base = g.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#071036');
    base.addColorStop(0.6, '#050a26');
    base.addColorStop(1, '#03051a');
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'lighter';
    for (const b of BLOBS) {
      const x = (b.x + Math.sin(t * b.s * 6.283 + b.p) * b.ax) * w;
      const y = (b.y + Math.cos(t * b.s * 0.8 * 6.283 + b.p) * b.ay) * h;
      const r = b.r * m;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(${b.c},${b.a})`);
      gr.addColorStop(0.55, `rgba(${b.c},${b.a * 0.25})`);
      gr.addColorStop(1, `rgba(${b.c},0)`);
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    }
    g.globalCompositeOperation = 'source-over';
  }

  // ---------- BOKEH ----------
  const DISCS = {
    gold: sprite('255,196,90', 128, true),
    white: sprite('225,232,255', 128, true),
    blue: sprite('90,130,255', 128, true),
  };
  function newLight(anyDepth) {
    const pick = Math.random();
    return {
      x: Math.random(), y: Math.random() * 0.95, z: anyDepth ? Math.random() : 0.98,
      r: 0.012 + Math.random() * 0.04,
      img: pick < 0.62 ? DISCS.gold : pick < 0.82 ? DISCS.white : DISCS.blue,
      vx: (Math.random() - 0.5) * 0.006, ph: Math.random() * 6.28, sp: 0.3 + Math.random() * 0.6,
    };
  }
  function drawBokeh(t, dt) {
    const w = bg.width, h = bg.height, m = Math.max(w, h);
    g.globalCompositeOperation = 'source-over';
    const base = g.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#0a1650');
    base.addColorStop(0.55, '#050b30');
    base.addColorStop(1, '#02030f');
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'lighter';
    // floodlight glow along the top, like a stadium roof
    for (let i = 0; i < 5; i++) {
      const x = (0.1 + i * 0.2) * w, y = -0.02 * h;
      const r = 0.32 * m * (0.9 + 0.1 * Math.sin(t * 0.5 + i));
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,230,180,.22)');
      gr.addColorStop(0.4, 'rgba(120,150,255,.12)');
      gr.addColorStop(1, 'rgba(120,150,255,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    }
    for (const L of lights) {
      if (!reduceMotion) {
        L.x += L.vx * dt;
        L.y -= 0.004 * dt * (1.2 - L.z);
        if (L.y < -0.15 || L.x < -0.15 || L.x > 1.15) Object.assign(L, newLight(false), { y: 1.05 });
      }
      const size = L.r * m * (0.5 + L.z * 1.2);
      const a = (0.1 + 0.28 * (1 - L.z)) * (0.6 + 0.4 * Math.sin(t * L.sp + L.ph));
      g.globalAlpha = a;
      g.drawImage(L.img, L.x * w - size, L.y * h - size, size * 2, size * 2);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    const v = g.createLinearGradient(0, 0, 0, h);
    v.addColorStop(0, 'rgba(2,3,16,0)');
    v.addColorStop(1, 'rgba(2,3,16,.55)');
    g.fillStyle = v;
    g.fillRect(0, 0, w, h);
  }

  function resize() {
    small = Math.min(innerWidth, innerHeight) < 640;
    W = innerWidth; H = innerHeight;
    SCALE = MODE === 'aurora' ? 0.22 : (small ? 0.5 : 0.6);
    bg.width = Math.max(64, Math.round(W * SCALE));
    bg.height = Math.max(64, Math.round(H * SCALE));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fx.width = Math.round(W * dpr); fx.height = Math.round(H * dpr);
    f.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (MODE === 'bokeh' && !lights.length) lights = Array.from({ length: small ? 18 : 30 }, () => newLight(true)).sort((a, b) => b.z - a.z);
    paint(performance.now(), 0);
  }

  function paint(now, dt) {
    const t = now / 1000;
    if (MODE === 'aurora') drawAurora(reduceMotion ? 12 : t); else drawBokeh(t, dt);
  }

  function drawSparks(dt) {
    f.clearRect(0, 0, W, H);
    if (!sparks.length) return;
    f.globalCompositeOperation = 'lighter';
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.life -= dt;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      s.vy += 520 * dt; s.vx *= 0.985; s.x += s.vx * dt; s.y += s.vy * dt;
      const k = s.life / s.max;
      f.globalAlpha = Math.min(1, k * 1.6);
      const sz = s.size * (0.5 + k * 0.7);
      f.drawImage(SPARK, s.x - sz, s.y - sz, sz * 2, sz * 2);
    }
    f.globalAlpha = 1;
  }

  function loop(now) {
    if (running) raf = requestAnimationFrame(loop);
    const minGap = sparks.length ? 0 : (MODE === 'aurora' ? 66 : (small ? 40 : 24)); // slow drift needs few frames
    if (now - last < minGap) return;
    const dt = Math.min(0.06, (now - last) / 1000);
    last = now;
    if (!reduceMotion) paint(now, dt);
    drawSparks(dt);
  }
  function start() { if (running) return; running = true; last = performance.now(); raf = requestAnimationFrame(loop); }
  function stop() { running = false; cancelAnimationFrame(raf); raf = 0; }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  addEventListener('resize', resize);

  window.StageBG = {
    mode: MODE,
    burst(x, y, n) {
      if (reduceMotion) return;
      x = x == null ? W / 2 : x; y = y == null ? H * 0.5 : y;
      n = n || (small ? 70 : 150);
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.3, sp = 300 + Math.random() * 700;
        const max = 1.3 + Math.random() * 1.3;
        sparks.push({ x: x + (Math.random() - 0.5) * 200, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: max, max, size: 3 + Math.random() * 7 });
      }
      start();
    },
  };

  resize();
  start();
})();
