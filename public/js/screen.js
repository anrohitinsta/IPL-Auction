(function () {
  'use strict';
  const { $, inr, short, esc, clock } = Culah;

  const params = new URLSearchParams(location.search);
  const forcedMode = ['full', 'strip'].includes(params.get('mode')) ? params.get('mode') : null;
  const RING = 276.46;

  let state = null;
  let prevAmt = null;
  let prevResultKey = null;

  const socket = io();
  Culah.watchConnection(socket);
  socket.on('state', (s) => { clock.sync(s.serverNow); state = s; render(); });

  if (!['localhost', '127.0.0.1'].includes(location.hostname)) {
    $('#f-join').textContent = `Teams join at ${location.host}/team`;
  }

  const GAVEL = '<svg class="gavel" viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-35 32 30)">'
    + '<rect x="16" y="9" width="30" height="14" rx="3"/><rect x="12" y="7" width="6" height="18" rx="2"/>'
    + '<rect x="44" y="7" width="6" height="18" rx="2"/><rect x="28.5" y="23" width="5" height="30" rx="2.5"/></g>'
    + '<rect x="8" y="53" width="40" height="7" rx="2"/></svg>';

  // "₹2.4 Cr" → big number + small unit, the way broadcast graphics show it.
  function bigAmt(n) {
    const t = short(n);
    const m = t.match(/^₹([\d.]+) (Cr|L|K)$/);
    if (!m) return esc(t);
    const unit = { Cr: 'CR', L: 'LAKH', K: 'K' }[m[2]];
    return `₹${m[1]}<span class="u">${unit}</span>`;
  }
  function initials(name) {
    const w = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!w.length) return '';
    return ((w[0][0] || '') + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase();
  }

  function mode() { return forcedMode || (state && state.screenMode) || 'full'; }

  function tick() {
    if (!state) return;
    const ms = Culah.remainingMs(state);
    const sec = ms === null ? null : Math.ceil(ms / 1000);
    const low = sec !== null && sec <= 5 && state.phase === 'open';
    if (mode() === 'full') {
      $('#f-timer').textContent = sec === null ? '' : sec;
      $('#f-timerbox').classList.toggle('low', low);
      const frac = ms === null ? 0 : Math.min(1, ms / (state.timerSeconds * 1000));
      $('#f-ring').style.strokeDashoffset = String(RING * (1 - frac));
      $('#f-timerbox').style.visibility = ms === null ? 'hidden' : 'visible';
    } else {
      $('#s-timer').textContent = sec === null ? '' : sec + 's';
      $('#s-timer').classList.toggle('low', low);
    }
  }
  setInterval(tick, 200);

  function render() {
    if (!state) return;
    const m = mode();
    $('#full').hidden = m !== 'full';
    $('#strip').hidden = m !== 'strip';
    if (m === 'full') renderFull(); else renderStrip();
    tick();
  }

  let prevPlayerKey;
  function renderFull() {
    const s = state;
    const p = s.player;
    // swing the player card in (3D) whenever a new player comes up
    const playerKey = p ? p.id : 'none:' + s.phase;
    if (playerKey !== prevPlayerKey) {
      const card = $('#f-player-block');
      card.classList.remove('enter'); void card.offsetWidth; card.classList.add('enter');
      prevPlayerKey = playerKey;
    }
    $('#f-pill').className = 'pill ' + s.phase;
    $('#f-phase').textContent = Culah.phaseLabel(s.phase);

    const showPanel = !!s.showWalletPanel && s.teams.length > 0;
    $('#f-panel').hidden = !showPanel;
    $('#full').classList.toggle('with-panel', showPanel);

    const stage = $('#stage');
    const waiting = !p;
    stage.classList.toggle('center-msg', waiting);
    $('#f-bidrow').hidden = waiting;
    $('#f-history').hidden = waiting;

    if (waiting) {
      $('#f-label').textContent = s.phase === 'finished' ? 'Thank you' : 'Welcome';
      $('#f-name').textContent = s.phase === 'finished' ? 'Auction complete' : 'Auction starting soon';
      $('#f-meta').innerHTML = s.phase === 'finished'
        ? `<span class="chip">${s.counts.sold} sold</span><span class="chip">${s.counts.unsold + s.counts.skipped} unsold</span>`
        : `<span class="chip">${s.teams.length} team${s.teams.length === 1 ? '' : 's'} registered</span>`;
      $('#f-lot').innerHTML = '';
    } else {
      $('#f-label').textContent = ({ idle: 'Up next', open: 'Now bidding', paused: 'Bidding paused', closed: 'Bidding closed', result: 'Result' })[s.phase] || '';
      $('#f-name').textContent = p.name;
      $('#f-initials').textContent = initials(p.name);
      $('#f-lot').innerHTML = `Lot <b>${p.index}</b> / ${s.counts.total}`;
      $('#f-meta').innerHTML = [
        p.role && `<span class="chip">${esc(p.role)}</span>`,
        p.country && `<span class="chip">${esc(p.country)}</span>`,
        `<span class="chip base">Base price <b>${short(p.basePrice)}</b></span>`,
      ].filter(Boolean).join('');

      const h = s.highest;
      $('#f-bid-k').textContent = s.phase === 'closed' ? 'Final bid (awaiting confirmation)' : (h ? 'Current bid' : 'Opening bid');
      const amt = h ? h.amount : p.basePrice;
      $('#f-amt').innerHTML = bigAmt(amt);
      $('#f-amt-full').textContent = inr(amt);
      $('#f-team').textContent = h ? h.teamName : (s.phase === 'open' ? 'Waiting for the first bid…' : '');
      $('#f-team').classList.toggle('waiting', !h);
      $('#f-team-k').style.visibility = h ? 'visible' : 'hidden';
      if (h && h.amount !== prevAmt) Culah.flash($('#f-amt'));
      prevAmt = h ? h.amount : null;

      $('#f-history').innerHTML = s.bids.slice(1, 6)
        .map((b) => `<span>${esc(b.teamName)} · ${short(b.amount)}</span>`).join('');
    }

    const overlay = $('#f-overlay');
    const r = s.lastResult;
    if (s.phase === 'result' && r) {
      const key = `${r.type}:${r.playerId}:${r.price || 0}`;
      if (key !== prevResultKey) {
        overlay.className = 'overlay ' + r.type;
        overlay.innerHTML = r.type === 'sold'
          ? `<div class="stamp sold">${GAVEL}<div class="big">SOLD</div><div class="small">to <b>${esc(r.teamName)}</b> for <b class="g">${short(r.price)}</b></div></div>`
          : `<div class="stamp unsold">${GAVEL}<div class="big">UNSOLD</div><div class="small">${esc(r.playerName)}</div></div>`;
        if (r.type === 'sold' && prevResultKey !== undefined && window.StageBG) {
          setTimeout(() => window.StageBG.burst(), 350); // gold shower as the gavel lands
        }
        prevResultKey = key;
      }
      overlay.hidden = false;
      $('#f-bidrow').style.opacity = '.12';
      $('#f-history').style.opacity = '.12';
      $('#f-player-block').style.opacity = '.12';
    } else {
      overlay.hidden = true;
      prevResultKey = null;
      $('#f-bidrow').style.opacity = '';
      $('#f-history').style.opacity = '';
      $('#f-player-block').style.opacity = '';
    }

    if (showPanel) {
      const leadId = s.highest ? s.highest.teamId : null;
      $('#f-teams').innerHTML = s.teams.slice().sort((a, b) => b.balance - a.balance).map((t) => `
        <li class="${t.id === leadId ? 'lead' : ''}">
          <div style="min-width:0"><div class="n">${esc(t.name)}</div><div class="c">${t.players} player${t.players === 1 ? '' : 's'}</div></div>
          <div class="b num">${short(t.balance)}</div>
        </li>`).join('');
    }

    $('#f-progress').textContent = s.counts.total
      ? `Player ${p ? p.index : s.counts.total} of ${s.counts.total} · ${s.counts.sold} sold · ${s.counts.unsold + s.counts.skipped} unsold`
      : '';
  }

  function renderStrip() {
    const s = state;
    const p = s.player;
    const h = s.highest;
    const r = s.lastResult;
    const strip = $('#strip');
    strip.classList.toggle('sold', s.phase === 'result' && r && r.type === 'sold');
    strip.classList.toggle('unsold', s.phase === 'result' && r && r.type === 'unsold');

    $('#s-label').textContent = s.phase === 'result' ? (r && r.type === 'sold' ? 'SOLD!' : 'UNSOLD') : Culah.phaseLabel(s.phase);
    $('#s-name').textContent = p ? p.name : (s.phase === 'finished' ? 'Auction complete' : 'Starting soon');
    if (s.phase === 'result' && r && r.type === 'sold') {
      $('#s-bid-k').textContent = 'Sold for';
      $('#s-amt').textContent = inr(r.price);
      $('#s-team').textContent = r.teamName;
    } else {
      $('#s-bid-k').textContent = h ? (s.phase === 'closed' ? 'Final bid' : 'Current bid') : 'Base price';
      $('#s-amt').textContent = p ? inr(h ? h.amount : p.basePrice) : '—';
      $('#s-team').textContent = h ? h.teamName : '—';
    }
    if (h && h.amount !== prevAmt) Culah.flash($('#s-amt'));
    prevAmt = h ? h.amount : null;
  }
})();
