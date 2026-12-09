/* Animated 3D auction-stage background.
   A canvas behind the page: perspective floor gliding toward the viewer, sweeping
   spotlights, gold dust drifting in depth, and an optional rotating light ring.
   Pages opt into extras with <body data-bg="ring">.
   window.StageBG.burst() throws a shower of gold (used on SOLD). */
(function () {
  'use strict';
  const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = document.createElement('canvas');
  canvas.className = 'stage-bg';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const opts = (document.body.dataset.bg || '').split(/\s+/);
  const withRing = opts.includes('ring');

  let W = 0, H = 0, DPR = 1, small = false;
  let dust = [], sparks = [];
  let mx = 0, my = 0, tx = 0, ty = 0;
  let last = performance.now(), running = true, raf = 0;

  // Pre-rendered glow sprites (much cheaper than gradients per particle).
  function sprite(rgb, size) {
    const s = document.createElement('canvas');
    s.width = s.height = size;
    const g = s.getContext('2d');
    const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gr.addColorStop(0, `rgba(${rgb},1)`);
    gr.addColorStop(0.18, `rgba(${rgb},.85)`);
    gr.addColorStop(0.45, `rgba(${rgb},.22)`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr;
    g.fillRect(0, 0, size, size);
    return s;
  }
  const GOLD = sprite('255,206,90', 64);
  const WARM = sprite('255,150,60', 64);
  const BLUE = sprite('130,170,255', 64);

  function newDust(far) {
    return {
      x: (Math.random() * 2 - 1) * 1.8,
      y: (Math.random() * 2 - 1) * 1.1 - 0.15,
      z: far ? 0.75 + Math.random() * 0.25 : 0.08 + Math.random() * 0.92,
      s: 0.6 + Math.random() * 1.6,
      img: Math.random() < 0.62 ? GOLD : (Math.random() < 0.5 ? BLUE : WARM),
      tw: Math.random() * Math.PI * 2,
    };
  }

  function resize() {
    small = Math.min(innerWidth, innerHeight) < 640;
    DPR = Math.min(window.devicePixelRatio || 1, small ? 1.25 : 1.75);
    W = innerWidth; H = innerHeight;
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const n = Math.round(Math.max(40, Math.min(small ? 70 : 190, (W * H) / 9000)));
    dust = Array.from({ length: n }, () => newDust(false));
    if (reduceMotion) draw(performance.now(), 0);
  }

  addEventListener('pointermove', (e) => { tx = e.clientX / W - 0.5; ty = e.clientY / H - 0.5; }, { passive: true });

  function draw(now, dt) {
    const t = now / 1000;
    mx += (tx - mx) * 0.035; my += (ty - my) * 0.035;
    // slow "camera drift" so even an untouched TV looks alive
    const cx = mx + Math.sin(t * 0.11) * 0.06;
    const cy = my + Math.sin(t * 0.07) * 0.03;

    ctx.globalCompositeOperation = 'source-over';
    // 1. arena gradient
    const base = ctx.createLinearGradient(0, 0, 0, H);
    base.addColorStop(0, '#060c2e');
    base.addColorStop(0.5, '#081242');
    base.addColorStop(0.68, '#050a2a');
    base.addColorStop(1, '#02030c');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, W, H);

    ctx.globalCompositeOperation = 'lighter';
    // 2. drifting colour washes (LED wall glow)
    const washes = [
      [0.22 + Math.sin(t * 0.05) * 0.08, 0.18, 0.55, '70,90,255', 0.28],
      [0.80 + Math.cos(t * 0.04) * 0.07, 0.22, 0.5, '140,70,255', 0.2],
      [0.5 + Math.sin(t * 0.03) * 0.1, 0.66, 0.45, '255,150,40', 0.13],
    ];
    for (const [x, y, r, rgb, a] of washes) {
      const g = ctx.createRadialGradient(x * W, y * H, 0, x * W, y * H, r * Math.max(W, H));
      g.addColorStop(0, `rgba(${rgb},${a})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    // 3. sweeping spotlights from the rig
    const beams = [
      [0.12, '170,195,255', 0.0, 0.10],
      [0.36, '255,214,130', 1.7, 0.08],
      [0.64, '255,214,130', 3.1, 0.08],
      [0.88, '170,195,255', 4.4, 0.10],
    ];
    const len = H * 1.25;
    for (const [bx, rgb, ph, a] of beams) {
      const ox = bx * W + cx * 60, oy = -H * 0.06;
      const ang = Math.sin(t * 0.32 + ph) * 0.32 + (0.5 - bx) * 0.5;
      const spread = 0.085;
      const ex1 = ox + Math.sin(ang - spread) * len, ey1 = oy + Math.cos(ang - spread) * len;
      const ex2 = ox + Math.sin(ang + spread) * len, ey2 = oy + Math.cos(ang + spread) * len;
      const g = ctx.createLinearGradient(ox, oy, ox + Math.sin(ang) * len, oy + Math.cos(ang) * len);
      g.addColorStop(0, `rgba(${rgb},${a * 1.6})`);
      g.addColorStop(0.45, `rgba(${rgb},${a * 0.45})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ex1, ey1); ctx.lineTo(ex2, ey2); ctx.closePath(); ctx.fill();
      // lamp flare
      ctx.drawImage(rgb.startsWith('255') ? GOLD : BLUE, ox - 26, oy + H * 0.04 - 26, 52, 52);
    }

    // 4. perspective floor
    const hz = H * (0.64 + cy * 0.05);       // horizon
    const vx = W * (0.5 - cx * 0.08);        // vanishing point
    const floorH = H - hz;
    ctx.lineWidth = 1;
    // radial lines
    const N = small ? 14 : 22;
    for (let i = -N; i <= N; i++) {
      const xb = vx + i * (W / N) * 1.6;
      const a = 0.16 * (1 - Math.abs(i) / (N + 1));
      const g = ctx.createLinearGradient(0, hz, 0, H);
      g.addColorStop(0, 'rgba(110,150,255,0)');
      g.addColorStop(1, `rgba(110,150,255,${a})`);
      ctx.strokeStyle = g;
      ctx.beginPath(); ctx.moveTo(vx + i * 6, hz); ctx.lineTo(xb, H); ctx.stroke();
    }
    // cross lines gliding toward the viewer
    const M = 16, speed = reduceMotion ? 0 : 0.09;
    for (let k = 0; k < M; k++) {
      const p = ((k / M) + t * speed) % 1;       // 0 far → 1 near
      const y = hz + floorH * Math.pow(p, 2.6);
      const a = Math.pow(p, 1.4) * 0.22;
      ctx.strokeStyle = `rgba(110,150,255,${a})`;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    // horizon glow line
    const hg = ctx.createLinearGradient(0, 0, W, 0);
    hg.addColorStop(0, 'rgba(255,190,70,0)');
    hg.addColorStop(0.5, 'rgba(255,190,70,.22)');
    hg.addColorStop(1, 'rgba(255,190,70,0)');
    ctx.fillStyle = hg;
    ctx.fillRect(0, hz - 0.5, W, 1);
    const hb = ctx.createRadialGradient(vx, hz, 0, vx, hz, W * 0.5);
    hb.addColorStop(0, 'rgba(255,170,60,.22)');
    hb.addColorStop(1, 'rgba(255,170,60,0)');
    ctx.fillStyle = hb;
    ctx.fillRect(0, hz - H * 0.3, W, H * 0.6);

    // 5. rotating light ring (stage arch) — big screen & home only
    if (withRing) {
      const rx = Math.min(W * 0.42, H * 0.9), ry = rx * 0.2;
      const rcx = vx, rcy = hz - H * 0.02;
      const SEG = 120;
      for (let i = 0; i < SEG; i++) {
        const a0 = (i / SEG) * Math.PI * 2 + t * 0.35;
        const a1 = a0 + (Math.PI * 2) / SEG + 0.004;
        const front = Math.sin(a0);                  // >0 = front of the ring
        const hl = Math.pow((Math.cos(a0 - t * 0.9) + 1) / 2, 6); // travelling highlight
        const alpha = (front > 0 ? 0.32 : 0.1) + hl * 0.55;
        ctx.strokeStyle = `rgba(255,200,90,${alpha})`;
        ctx.lineWidth = front > 0 ? 2.2 : 1.2;
        ctx.beginPath(); ctx.ellipse(rcx, rcy, rx, ry, 0, a0, a1); ctx.stroke();
      }
    }

    // 6. gold dust in depth
    for (const d of dust) {
      if (!reduceMotion) {
        d.z -= dt * 0.018;
        d.y -= dt * 0.006;
        if (d.z < 0.06) Object.assign(d, newDust(true));
      }
      const persp = 1 / (d.z * 1.15 + 0.12);
      const sx = W / 2 + (d.x - cx * (1.2 - d.z)) * W * 0.32 * persp;
      const sy = H * 0.45 + (d.y - cy * (1.2 - d.z)) * H * 0.4 * persp;
      if (sx < -40 || sx > W + 40 || sy < -40 || sy > H + 40) continue;
      const size = d.s * persp * (small ? 2.4 : 3);
      const tw = 0.55 + 0.45 * Math.sin(t * 2 + d.tw);
      ctx.globalAlpha = Math.min(1, (1 - d.z) * 1.1) * tw * 0.75;
      ctx.drawImage(d.img, sx - size, sy - size, size * 2, size * 2);
    }
    ctx.globalAlpha = 1;

    // 7. SOLD bursts
    if (sparks.length) {
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.life -= dt;
        if (s.life <= 0) { sparks.splice(i, 1); continue; }
        s.vy += 420 * dt; s.vx *= 0.99; s.x += s.vx * dt; s.y += s.vy * dt;
        const k = s.life / s.max;
        ctx.globalAlpha = Math.min(1, k * 1.5);
        const sz = s.size * (0.6 + k * 0.6);
        ctx.drawImage(s.img, s.x - sz, s.y - sz, sz * 2, sz * 2);
      }
      ctx.globalAlpha = 1;
    }

    // 8. vignette
    ctx.globalCompositeOperation = 'source-over';
    const v = ctx.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.3, W / 2, H * 0.5, Math.max(W, H) * 0.8);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,6,.6)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
  }

  function loop(now) {
    if (running) raf = requestAnimationFrame(loop);
    // phones: 30 fps is plenty for a background and saves battery
    if (small && now - last < 32) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    draw(now, dt);
  }

  function start() { if (reduceMotion || running && raf) return; running = true; last = performance.now(); raf = requestAnimationFrame(loop); }
  function stop() { running = false; cancelAnimationFrame(raf); raf = 0; }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  addEventListener('resize', resize);

  window.StageBG = {
    burst(x, y, n) {
      if (reduceMotion) return;
      x = x == null ? W / 2 : x; y = y == null ? H * 0.45 : y;
      n = n || (small ? 70 : 160);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, sp = 180 + Math.random() * 620;
        const max = 1.2 + Math.random() * 1.4;
        sparks.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 260, life: max, max, size: 4 + Math.random() * 9, img: Math.random() < 0.8 ? GOLD : WARM });
      }
      if (!running) start();
    },
  };

  resize();
  running = false; start();
})();
