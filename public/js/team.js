(function () {
  'use strict';
  const { $, inr, short, esc, store, clock } = Culah;
  const TOKEN_KEY = 'culah_team_token';

  let token = store.get(TOKEN_KEY);
  let me = null;
  let state = null;
  let prevHighestTeam = null;
  let prevHighestAmt = null;
  let prevResultKey = null;
  let sending = false;

  const socket = io({ auth: (cb) => cb({ token }) });
  Culah.watchConnection(socket);

  function showJoin() {
    $('#join-view').hidden = false;
    $('#main-view').hidden = true;
    setTimeout(() => $('#team-name').focus(), 50);
  }
  function showMain() {
    $('#join-view').hidden = true;
    $('#main-view').hidden = false;
    $('#my-name').textContent = me.name;
  }

  if (!token) showJoin();

  socket.on('me', ({ team }) => { me = team; showMain(); render(); });
  socket.on('kicked', ({ reason }) => {
    token = null; me = null;
    store.del(TOKEN_KEY);
    showJoin();
    if (reason) $('#join-err').textContent = reason;
  });
  socket.on('state', (s) => { clock.sync(s.serverNow); state = s; render(); });
  socket.on('connect', () => socket.emit('sync'));

  $('#join-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#join-err');
    const btn = e.submitter || $('#join-form button');
    err.textContent = '';
    btn.disabled = true;
    try {
      const res = await fetch('/api/team/join', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: $('#team-name').value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { err.textContent = data.error || 'Could not join.'; return; }
      token = data.team.token;
      store.set(TOKEN_KEY, token);
      me = { id: data.team.id, name: data.team.name };
      showMain();
      socket.disconnect().connect(); // reconnect with the new token
      render();
    } catch {
      err.textContent = 'No connection to the auction server. Check the Wi-Fi.';
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- bidding ----------
  const amountInput = $('#bid-amount');
  const msg = (text, kind) => { const el = $('#bid-msg'); el.textContent = text || ''; el.className = 'msg ' + (kind || ''); };

  function myTeam() { return state && me ? state.teams.find((t) => t.id === me.id) : null; }

  function updatePreview() {
    const v = Number(amountInput.value);
    $('#bid-preview').textContent = v > 0 ? `= ${inr(v)}  (${short(v)})` : '';
    updateBidButton();
  }
  amountInput.addEventListener('input', updatePreview);

  function setAmount(v) { amountInput.value = String(v); updatePreview(); }
  $('#q-min').addEventListener('click', () => { if (state && state.minNextBid) setAmount(state.minNextBid); });
  const bump = (steps) => {
    if (!state) return;
    const cur = Number(amountInput.value);
    const base = cur >= (state.minNextBid || 0) ? cur : (state.minNextBid || 0) - state.increment;
    setAmount(Math.max(base + state.increment * steps, state.minNextBid || 0));
  };
  $('#q-inc1').addEventListener('click', () => bump(1));
  $('#q-inc5').addEventListener('click', () => bump(5));

  function canBid() {
    if (!state || !me || state.phase !== 'open' || sending) return false;
    if (state.highest && state.highest.teamId === me.id) return false;
    return true;
  }
  function updateBidButton() {
    const btn = $('#bid-btn');
    const v = Number(amountInput.value);
    btn.disabled = !canBid() || !(v > 0);
    const quickOff = !state || state.phase !== 'open';
    ['#q-min', '#q-inc1', '#q-inc5'].forEach((id) => { $(id).disabled = quickOff; });
  }

  function sendBid() {
    if (!canBid()) return;
    const amount = Number(amountInput.value);
    if (!Number.isInteger(amount) || amount <= 0) { msg('Enter a whole number amount.', 'error'); return; }
    const t = myTeam();
    if (t && amount > t.balance) { msg(`Not enough money. Your wallet has ${inr(t.balance)}.`, 'error'); return; }
    if (state.minNextBid && amount < state.minNextBid) { msg(`Bid at least ${inr(state.minNextBid)}.`, 'error'); return; }
    sending = true; updateBidButton(); msg('Sending…');
    let done = false;
    const timeout = setTimeout(() => {
      if (done) return;
      done = true; sending = false; updateBidButton();
      msg('No reply from the server. Check your connection and try again.', 'error');
    }, 5000);
    socket.emit('bid', { amount }, (res) => {
      if (done) return;
      done = true; clearTimeout(timeout); sending = false;
      if (res && res.ok) {
        msg(`Bid placed: ${inr(res.amount)}`, 'ok');
        amountInput.value = ''; updatePreview();
        if (navigator.vibrate) navigator.vibrate(40);
      } else {
        msg((res && res.error) || 'Bid rejected.', 'error');
      }
      updateBidButton();
    });
  }
  $('#bid-btn').addEventListener('click', sendBid);
  amountInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendBid(); });

  // ---------- rendering ----------
  function renderTimer() {
    if (!state) return;
    const el = $('#timer');
    const bar = $('#timer-bar');
    const ms = Culah.remainingMs(state);
    if (ms === null) { el.textContent = ''; bar.style.width = '0'; return; }
    const sec = Math.ceil(ms / 1000);
    el.textContent = sec + 's';
    el.classList.toggle('low', sec <= 5 && state.phase === 'open');
    bar.style.width = Math.min(100, (ms / (state.timerSeconds * 1000)) * 100) + '%';
  }
  setInterval(renderTimer, 200);

  function render() {
    if (!state) return;
    const pill = $('#phase-pill');
    pill.className = 'pill ' + state.phase;
    $('#phase-text').textContent = Culah.phaseLabel(state.phase);
    if (!me) return;

    const t = myTeam();
    $('#my-wallet').textContent = t ? inr(t.balance) : '—';
    $('#my-wallet-short').textContent = t ? `${short(t.balance)} left of ${short(t.wallet)}` : '';

    const p = state.player;
    $('#player-label').textContent = ({ idle: 'Up next', open: 'Now bidding', paused: 'Now bidding (paused)', closed: 'Bidding closed', result: 'Result' })[state.phase] || '';
    $('#player-name').textContent = p ? p.name : (state.phase === 'finished' ? 'Auction complete' : 'Waiting for the auction to start');
    $('#player-meta').textContent = p ? [p.role, p.country, `Base ${inr(p.basePrice)}`].filter(Boolean).join(' · ') : '';
    $('#player-count').textContent = p ? `#${p.index} of ${p.total}` : '';

    const h = state.highest;
    const box = $('#high-box');
    const mine = !!(h && h.teamId === me.id);
    box.classList.toggle('mine', mine);
    $('#high-label').textContent = state.phase === 'closed' ? 'Highest bid (pending moderator)' : 'Highest bid';
    $('#high-amt').textContent = h ? inr(h.amount) : (p ? 'No bids yet' : '—');
    $('#high-by').innerHTML = h ? (mine ? '<span style="color:#86efac">You are the highest bidder</span>' : `by ${esc(h.teamName)}`) : '';
    if (h && (h.amount !== prevHighestAmt)) Culah.flash($('#high-amt'));
    if (prevHighestTeam === me.id && h && h.teamId !== me.id) {
      Culah.toast(`Outbid by ${h.teamName}!`, 'error');
      msg('');
      if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
    }
    prevHighestTeam = h ? h.teamId : null;
    prevHighestAmt = h ? h.amount : null;
    box.hidden = !p || state.phase === 'result';

    const r = state.lastResult;
    const banner = $('#result-banner');
    if (state.phase === 'result' && r) {
      banner.hidden = false;
      if (r.type === 'sold') {
        const won = r.teamId === me.id;
        banner.className = 'banner sold';
        banner.innerHTML = won ? `🎉 You bought ${esc(r.playerName)} for ${inr(r.price)}!` : `SOLD to ${esc(r.teamName)} for ${inr(r.price)}`;
        const key = `sold:${r.playerId}:${r.price}`;
        if (won && prevResultKey !== key && navigator.vibrate) navigator.vibrate([100, 50, 100, 50, 200]);
        prevResultKey = key;
      } else {
        banner.className = 'banner unsold';
        banner.textContent = `${r.playerName} is UNSOLD`;
      }
    } else {
      banner.hidden = true;
    }

    $('#bid-card').hidden = !p || state.phase === 'result' || state.phase === 'finished';
    if (state.phase !== 'open' && !sending && $('#bid-msg').className.includes('ok')) msg('');
    updateBidButton();

    const squad = state.sold.filter((s) => s.teamId === me.id);
    $('#squad').innerHTML = squad.map((s) => `<li><span>${esc(s.playerName)}${s.role ? ` <span class="muted">· ${esc(s.role)}</span>` : ''}</span><span class="gold num">${inr(s.price)}</span></li>`).join('');
    $('#squad-empty').hidden = squad.length > 0;
    $('#squad-count').textContent = squad.length ? `${squad.length} player${squad.length > 1 ? 's' : ''}` : '';
    renderTimer();
  }
})();
