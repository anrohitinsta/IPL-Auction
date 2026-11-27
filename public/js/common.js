/* Shared helpers for all views. */
(function () {
  'use strict';

  const trim2 = (x) => String(parseFloat(x.toFixed(2)));

  const Culah = {
    inr(n) {
      if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
      return '₹' + Number(n).toLocaleString('en-IN');
    },
    short(n) {
      n = Number(n) || 0;
      if (n >= 1e7) return '₹' + trim2(n / 1e7) + ' Cr';
      if (n >= 1e5) return '₹' + trim2(n / 1e5) + ' L';
      if (n >= 1e3) return '₹' + trim2(n / 1e3) + ' K';
      return '₹' + n;
    },
    esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },
    $(sel, root) { return (root || document).querySelector(sel); },
    store: {
      get(k) { try { return localStorage.getItem(k); } catch { return null; } },
      set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
      del(k) { try { localStorage.removeItem(k); } catch { /* storage blocked */ } },
    },
    clock: {
      offset: 0,
      sync(serverNow) { if (serverNow) this.offset = serverNow - Date.now(); },
      now() { return Date.now() + this.offset; },
    },
    // Milliseconds left on the server's timer, or null when no timer applies.
    remainingMs(state) {
      if (!state) return null;
      if (state.phase === 'open' && state.endsAt) return Math.max(0, state.endsAt - Culah.clock.now());
      if (state.phase === 'paused') return state.remainingMs || 0;
      return null;
    },
    phaseLabel(phase) {
      return ({
        empty: 'Waiting for players', idle: 'Up next', open: 'Bidding open', paused: 'Paused',
        closed: 'Bidding closed', result: 'Result', finished: 'Auction complete',
      })[phase] || phase;
    },
    toast(msg, kind, ms) {
      let el = document.getElementById('toast');
      if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; document.body.appendChild(el); }
      el.textContent = msg;
      el.className = 'toast show ' + (kind || '');
      clearTimeout(el._t);
      el._t = setTimeout(() => { el.className = 'toast ' + (kind || ''); }, ms || 2800);
    },
    flash(el) {
      if (!el) return;
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    },
    // Shows a banner while the socket is disconnected.
    watchConnection(socket) {
      let bar = null;
      const show = () => {
        if (bar) return;
        bar = document.createElement('div');
        bar.className = 'conn';
        bar.textContent = 'Reconnecting to the auction server…';
        document.body.appendChild(bar);
      };
      const hide = () => { if (bar) { bar.remove(); bar = null; } };
      socket.on('disconnect', show);
      socket.on('connect_error', show);
      socket.on('connect', hide);
    },
  };

  window.Culah = Culah;
})();
