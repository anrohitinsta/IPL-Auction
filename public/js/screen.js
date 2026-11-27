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

  function renderFull() {
    const s = state;
    const p = s.player;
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
      $('#f-meta').textContent = s.phase === 'finished'
        ? `${s.counts.sold} sold · ${s.counts.unsold + s.counts.skipped} unsold`
        : `${s.teams.length} team${s.teams.length === 1 ? '' : 's'} registered`;
    } else {
      $('#f-label').textContent = ({ idle: 'Up next', open: 'Now bidding', paused: 'Bidding paused', closed: 'Bidding closed', result: 'Result' })[s.phase] || '';
      $('#f-name').textContent = p.name;
      $('#f-meta').innerHTML = [
        p.role && esc(p.role),
        p.country && esc(p.country),
        `Base price <b>${inr(p.basePrice)}</b>`,
      ].filter(Boolean).join(' &nbsp;·&nbsp; ');

      const h = s.highest;
      $('#f-bid-k').textContent = s.phase === 'closed' ? 'Final bid (awaiting confirmation)' : (h ? 'Current bid' : 'Opening bid');
      $('#f-amt').textContent = h ? inr(h.amount) : inr(p.basePrice);
      $('#f-team').textContent = h ? h.teamName : (s.phase === 'open' ? 'Waiting for the first bid…' : '');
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
        overlay.innerHTML = r.type === 'sold'
          ? `<div class="stamp sold"><div class="big">SOLD!</div><div class="small">to ${esc(r.teamName)} for ${inr(r.price)}</div></div>`
          : `<div class="stamp unsold"><div class="big">UNSOLD</div><div class="small">${esc(r.playerName)}</div></div>`;
        prevResultKey = key;
      }
      overlay.hidden = false;
      $('#f-bidrow').style.opacity = '.15';
      $('#f-history').style.opacity = '.15';
    } else {
      overlay.hidden = true;
      prevResultKey = null;
      $('#f-bidrow').style.opacity = '';
      $('#f-history').style.opacity = '';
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
