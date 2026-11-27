(function () {
  'use strict';
  const { $, inr, short, esc, clock, toast } = Culah;

  let state = null;
  let settingsLoaded = false;
  const socket = io({ autoConnect: false });
  Culah.watchConnection(socket);

  // Same rules as the server: 2500000, "25,00,000", "25 L", "2.5 Cr".
  function parseAmount(v) {
    let s = String(v ?? '').trim().toLowerCase();
    if (!s) return NaN;
    s = s.replace(/^(rs\.?|inr|₹)/, '').replace(/[₹,\s]/g, '');
    const m = s.match(/^(\d+(?:\.\d+)?)(cr|crore|crores|l|lakh|lakhs|lac|lacs|k)?$/);
    if (!m) return NaN;
    const unit = m[2] || '';
    const mult = unit.startsWith('c') ? 1e7 : unit.startsWith('l') ? 1e5 : unit === 'k' ? 1e3 : 1;
    return Math.round(parseFloat(m[1]) * mult);
  }
  function hintFor(input, hintEl) {
    const update = () => {
      const n = parseAmount(input.value);
      hintEl.textContent = input.value.trim() ? (Number.isNaN(n) ? 'Not a valid amount' : `= ${inr(n)} (${short(n)})`) : '';
    };
    input.addEventListener('input', update);
    return update;
  }

  // ---------- auth ----------
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error('Please log in again.'); }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }
  async function act(type, body) {
    try {
      const r = await api('/api/mod/action/' + type, { body: body || {} });
      return r;
    } catch (e) {
      toast(e.message, 'error', 4000);
      return null;
    }
  }

  function showLogin() {
    socket.disconnect();
    $('#app').hidden = true;
    $('#login-view').hidden = false;
    setTimeout(() => $('#login-id').focus(), 50);
  }
  async function showApp() {
    $('#login-view').hidden = true;
    $('#app').hidden = false;
    socket.disconnect().connect();
    try {
      const info = await api('/api/mod/info');
      $('#qr').src = info.qr;
      $('#team-url').textContent = info.teamUrl;
      $('#all-urls').innerHTML = info.urls.map((u) => `Screen: ${esc(u)}/screen`).slice(0, 1)
        .concat(info.urls.length > 1 ? [`Other addresses: ${info.urls.slice(1).map(esc).join(', ')}`] : []).join('<br>');
    } catch { /* shown via toast elsewhere */ }
  }

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#login-err').textContent = '';
    try {
      await api('/api/mod/login', { body: { id: $('#login-id').value.trim(), password: $('#login-pw').value } });
      $('#login-pw').value = '';
      showApp();
    } catch (err) {
      $('#login-err').textContent = err.message;
    }
  });
  $('#logout-btn').addEventListener('click', async () => {
    await fetch('/api/mod/logout', { method: 'POST' }).catch(() => {});
    settingsLoaded = false;
    showLogin();
  });

  fetch('/api/mod/session').then((r) => r.json()).then((d) => (d.loggedIn ? showApp() : showLogin())).catch(showLogin);

  socket.on('modState', (s) => { clock.sync(s.serverNow); state = s; render(); });
  socket.on('connect', () => socket.emit('sync'));

  // ---------- live controls ----------
  const confirmMsgs = {
    skip: () => `Skip ${state.player ? state.player.name : 'this player'}? Any bids on them are cancelled.`,
    undo: () => 'Undo the last sale? The money goes back to the team and the player is put back on the block.',
    unsold: () => (state.highest ? `There is a bid of ${inr(state.highest.amount)} by ${state.highest.teamName}. Mark UNSOLD anyway?` : null),
  };
  document.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      let type = btn.dataset.act;
      if (type === 'pause' && state && state.phase === 'paused') type = 'resume';
      const ask = confirmMsgs[type] && confirmMsgs[type]();
      if (ask && !confirm(ask)) return;
      btn.disabled = true;
      const r = await act(type);
      btn.disabled = false;
      if (r && type === 'undo' && r.result) toast(`Undone: ${r.result.playerName} (${inr(r.result.price)} refunded)`, 'ok');
      render();
    });
  });
  $('#mode-btn').addEventListener('click', () => {
    if (!state) return;
    act('settings', { settings: { screen_mode: state.settings.screen_mode === 'full' ? 'strip' : 'full' } });
  });
  // Keyboard shortcuts for the moderator laptop.
  document.addEventListener('keydown', (e) => {
    if (!state || $('#app').hidden || e.target.closest('input, select, textarea, dialog')) return;
    const map = { s: 'start', x: 'stop', c: 'confirm', n: 'next' };
    const t = map[e.key.toLowerCase()];
    if (!t) return;
    const btn = document.querySelector(`[data-act="${t}"]`);
    if (btn && !btn.disabled) btn.click();
  });

  // ---------- registrations / wallet / settings ----------
  $('#lock-reg').addEventListener('change', (e) => act('settings', { settings: { registrations_locked: e.target.checked } }));
  const dwHint = hintFor($('#default-wallet'), $('#default-wallet-hint'));
  const incHint = hintFor($('#s-inc'), $('#s-inc-hint'));
  $('#save-wallet-btn').addEventListener('click', async () => {
    const r = await act('settings', { settings: { default_wallet: $('#default-wallet').value } });
    if (r) toast('Default wallet saved.', 'ok');
  });
  $('#apply-wallet-btn').addEventListener('click', async () => {
    if (!state) return;
    if (!confirm(`Set every team's wallet to ${inr(state.settings.default_wallet)}? (Save a new default first if you changed it.)`)) return;
    const r = await act('team.applyDefaultWallet');
    if (r) toast('All wallets updated.', 'ok');
  });
  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await act('settings', {
      settings: {
        timer_seconds: Number($('#s-timer').value),
        min_increment: $('#s-inc').value,
        reset_timer_on_bid: $('#s-reset').checked,
        show_wallet_panel: $('#s-panel').checked,
      },
    });
    if (r) { toast('Settings saved.', 'ok'); settingsLoaded = false; render(); }
  });

  function fillSettings() {
    if (settingsLoaded || !state) return;
    const st = state.settings;
    $('#s-timer').value = st.timer_seconds;
    $('#s-inc').value = st.min_increment;
    $('#s-reset').checked = st.reset_timer_on_bid;
    $('#s-panel').checked = st.show_wallet_panel;
    $('#default-wallet').value = st.default_wallet;
    dwHint(); incHint();
    settingsLoaded = true;
  }

  // ---------- reset / export ----------
  $('#reset-btn').addEventListener('click', async () => {
    const wipe = $('#wipe-all').checked;
    const r = await act('reset', { confirm: $('#reset-confirm').value.trim(), wipe });
    if (r) { $('#reset-confirm').value = ''; $('#wipe-all').checked = false; toast('Auction reset.', 'ok'); }
  });
  $('#export-btn').addEventListener('click', () => { window.location.href = '/api/mod/export'; });

  // ---------- upload ----------
  let previewData = null;
  $('#preview-btn').addEventListener('click', async () => {
    const f = $('#file-input').files[0];
    if (!f) { toast('Choose a file first.', 'error'); return; }
    const fd = new FormData();
    fd.append('file', f);
    try {
      previewData = await api('/api/mod/players/preview', { method: 'POST', body: fd });
      renderPreview();
    } catch (e) { toast(e.message, 'error', 4000); }
  });
  function renderPreview() {
    const box = $('#preview-box');
    if (!previewData) { box.hidden = true; return; }
    const { players, errors } = previewData;
    const locked = state && state.started;
    box.hidden = false;
    box.innerHTML = `
      <strong>${players.length} player${players.length === 1 ? '' : 's'} found</strong>
      ${errors.map((e) => `<div class="warn">⚠ ${esc(e)}</div>`).join('')}
      ${locked ? '<div class="warn">The auction has started, so the list cannot be replaced. Reset the auction first.</div>' : ''}
      ${state && state.counts.total && !locked ? `<div class="warn">This will replace the current ${state.counts.total} players.</div>` : ''}
      <div class="scroll" style="max-height:260px;margin-top:8px"><table>
        <thead><tr><th>#</th><th>Player</th><th>Role</th><th>Team/Country</th><th class="r">Base</th></tr></thead>
        <tbody>${players.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td>${esc(p.role)}</td><td>${esc(p.country)}</td><td class="r num">${inr(p.basePrice)}</td></tr>`).join('')}</tbody>
      </table></div>
      <div style="display:flex;gap:8px;margin-top:10px">
        <button class="primary" id="confirm-upload" ${!players.length || locked ? 'disabled' : ''}>Confirm & import</button>
        <button class="ghost" id="cancel-upload">Cancel</button>
      </div>`;
    $('#confirm-upload').onclick = async () => {
      try {
        const r = await api('/api/mod/players/confirm', { body: {} });
        toast(`Imported ${r.count} players.`, 'ok');
        previewData = null; $('#file-input').value = ''; renderPreview();
      } catch (e) { toast(e.message, 'error', 4000); }
    };
    $('#cancel-upload').onclick = () => { previewData = null; $('#file-input').value = ''; renderPreview(); };
  }

  // ---------- dialog ----------
  const dlg = $('#edit-dialog');
  let dlgSubmit = null;
  function openDialog(title, fields, onSubmit) {
    $('#dlg-title').textContent = title;
    $('#dlg-err').textContent = '';
    $('#dlg-fields').innerHTML = fields.map((f) => `
      <div style="margin-bottom:12px">
        <label for="dlg-${f.name}">${esc(f.label)}</label>
        <input id="dlg-${f.name}" name="${f.name}" value="${esc(f.value ?? '')}" ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} ${f.money ? 'inputmode="numeric"' : ''}>
        ${f.money ? `<div class="hint" id="dlg-${f.name}-hint"></div>` : ''}
      </div>`).join('');
    fields.filter((f) => f.money).forEach((f) => hintFor($('#dlg-' + f.name), $(`#dlg-${f.name}-hint`))());
    dlgSubmit = onSubmit;
    dlg.showModal();
    const first = $('#dlg-fields input');
    if (first) first.focus();
  }
  $('#dlg-cancel').addEventListener('click', () => dlg.close());
  $('#dlg-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const values = {};
    $('#dlg-fields').querySelectorAll('input').forEach((i) => { values[i.name] = i.value; });
    try {
      await dlgSubmit(values);
      dlg.close();
    } catch (err) {
      $('#dlg-err').textContent = err.message;
    }
  });
  const call = async (type, body) => api('/api/mod/action/' + type, { body });

  // Team / player row buttons (event delegation).
  $('#teams-body').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !state) return;
    const t = state.teams.find((x) => x.id === Number(b.dataset.id));
    if (!t) return;
    if (b.dataset.do === 'edit') {
      openDialog(`Edit ${t.name}`, [
        { name: 'name', label: 'Team name', value: t.name },
        { name: 'wallet', label: `Total wallet (₹) · spent so far ${inr(t.spent)}`, value: t.wallet, money: true },
        { name: 'balance', label: 'Or set remaining balance (₹) directly', value: '', placeholder: `Currently ${t.balance}`, money: true },
      ], async (v) => {
        const body = { id: t.id, name: v.name };
        if (v.balance.trim()) body.balance = v.balance; else body.wallet = v.wallet;
        await call('team.update', body);
        toast('Team updated.', 'ok');
      });
    } else if (b.dataset.do === 'remove') {
      if (!confirm(`Remove team "${t.name}"? Their phone will be logged out.`)) return;
      act('team.remove', { id: t.id });
    }
  });

  const playerFields = (p) => [
    { name: 'name', label: 'Player name', value: p ? p.name : '' },
    { name: 'basePrice', label: 'Base price (₹)', value: p ? p.basePrice : '', placeholder: 'e.g. 2000000 or 20 L', money: true },
    { name: 'role', label: 'Role', value: p ? p.role : '', placeholder: 'Batter, Bowler, All-rounder, WK' },
    { name: 'country', label: 'Team / Country', value: p ? p.country : '' },
  ];
  $('#add-player-btn').addEventListener('click', () => {
    openDialog('Add player (added at the end)', playerFields(null), async (v) => {
      await call('player.add', v);
      toast('Player added.', 'ok');
    });
  });
  $('#players-body').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !state) return;
    const p = state.players.find((x) => x.id === Number(b.dataset.id));
    if (!p) return;
    const d = b.dataset.do;
    if (d === 'edit') {
      openDialog(`Edit ${p.name}`, playerFields(p), async (v) => {
        await call('player.edit', { id: p.id, ...v });
        toast('Player updated.', 'ok');
      });
    } else if (d === 'up' || d === 'down') {
      act('player.move', { id: p.id, dir: d });
    } else if (d === 'delete') {
      if (confirm(`Delete ${p.name} from the list?`)) act('player.delete', { id: p.id });
    }
  });

  // ---------- render ----------
  function tick() {
    if (!state) return;
    const ms = Culah.remainingMs(state);
    const el = $('#timer');
    if (ms === null) { el.textContent = ''; return; }
    const sec = Math.ceil(ms / 1000);
    el.textContent = sec + 's';
    el.classList.toggle('low', sec <= 5 && state.phase === 'open');
  }
  setInterval(tick, 200);

  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  function render() {
    if (!state) return;
    const s = state;
    const p = s.player;
    const ph = s.phase;
    fillSettings();

    $('#summary').textContent = `${s.teams.length} teams · ${s.counts.total} players · ${s.counts.sold} sold · ${s.counts.unsold + s.counts.skipped} unsold · ${s.counts.pending} left`;
    $('#phase-pill').className = 'pill ' + ph;
    $('#phase-text').textContent = Culah.phaseLabel(ph);

    $('#cur-label').textContent = ({ idle: 'Up next', open: 'On the block', paused: 'On the block (paused)', closed: 'Bidding closed', result: 'Result', finished: 'All players done', empty: 'No players yet' })[ph] || '';
    $('#cur-name').textContent = p ? p.name : (ph === 'empty' ? 'Upload a player list below' : 'Auction complete');
    $('#cur-meta').textContent = p ? [`#${p.index} of ${p.total}`, p.role, p.country, `Base ${inr(p.basePrice)}`].filter(Boolean).join(' · ') : '';

    const h = s.highest;
    $('#high-label').textContent = ph === 'closed' ? 'Highest bid (confirm or mark unsold)' : 'Highest bid';
    $('#high-amt').textContent = h ? inr(h.amount) : (p ? 'No bids' : '—');
    $('#high-team').textContent = h ? h.teamName : '';

    const en = (act, on) => { const b = document.querySelector(`[data-act="${act}"]`); if (b) b.disabled = !on; };
    en('start', ph === 'idle' && !!p);
    en('stop', ph === 'open' || ph === 'paused');
    en('pause', ph === 'open' || ph === 'paused');
    $('#pause-btn').textContent = ph === 'paused' ? '▶ Resume' : '⏸ Pause';
    en('confirm', ph === 'closed' && !!h);
    en('unsold', ph === 'closed');
    en('next', ph === 'result');
    en('skip', ['idle', 'open', 'paused', 'closed'].includes(ph) && !!p);
    en('undo', ['idle', 'result', 'finished', 'empty'].includes(ph) && s.canUndo);
    $('#mode-btn').textContent = `Screen: ${s.settings.screen_mode === 'full' ? 'full' : 'strip'} (switch)`;

    const rl = $('#result-line');
    const r = s.lastResult;
    if (ph === 'result' && r) {
      rl.hidden = false;
      rl.className = 'result-line ' + r.type;
      rl.textContent = r.type === 'sold' ? `SOLD: ${r.playerName} to ${r.teamName} for ${inr(r.price)}. Press Next player.` : `UNSOLD: ${r.playerName}. Press Next player.`;
    } else rl.hidden = true;

    // bid log
    $('#log-count').textContent = s.log.length ? `${s.log.length} bids` : '';
    $('#log-body').innerHTML = s.log.length
      ? s.log.map((l) => `<tr class="${l.voided ? 'voided' : ''}"><td class="num muted">${fmtTime(l.at)}</td><td>${esc(l.playerName)}</td><td>${esc(l.teamName)}</td><td class="r num gold">${inr(l.amount)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="muted">No bids yet.</td></tr>';

    // teams
    $('#lock-reg').checked = s.settings.registrations_locked;
    $('#team-count').textContent = `${s.teams.length} joined${s.settings.registrations_locked ? ' · registrations locked' : ''}`;
    $('#teams-body').innerHTML = s.teams.length
      ? s.teams.map((t) => `<tr>
          <td><strong>${esc(t.name)}</strong></td>
          <td class="r num" title="${inr(t.wallet)}">${short(t.wallet)}</td>
          <td class="r num" title="${inr(t.spent)}">${short(t.spent)}</td>
          <td class="r num gold" title="${inr(t.balance)}">${inr(t.balance)}</td>
          <td class="r num">${t.players}</td>
          <td><div class="row-actions">
            <button data-do="edit" data-id="${t.id}">Edit</button>
            <button data-do="remove" data-id="${t.id}" class="danger">✕</button>
          </div></td></tr>`).join('')
      : '<tr><td colspan="6" class="muted">No teams yet. Share the QR code.</td></tr>';

    // players
    $('#player-counts').textContent = s.counts.total ? `${s.counts.pending} left of ${s.counts.total}` : '';
    const onBlockId = ph !== 'idle' && p ? p.id : null;
    const nextId = ph === 'idle' && p ? p.id : null;
    $('#players-body').innerHTML = s.players.length
      ? s.players.map((pl, i) => {
        const editable = pl.status === 'pending' && pl.id !== onBlockId;
        const statusCls = pl.id === onBlockId ? 'live' : pl.status;
        const statusTxt = pl.id === onBlockId ? 'On block' : pl.id === nextId ? 'Next' : pl.status === 'pending' ? 'Waiting' : pl.status;
        const sold = pl.status === 'sold' ? `<div class="muted" style="font-size:12px">${esc(pl.soldTo)} · ${inr(pl.soldPrice)}</div>` : '';
        return `<tr class="${pl.id === onBlockId || pl.id === nextId ? 'current' : ''}">
          <td class="num muted">${i + 1}</td>
          <td><strong>${esc(pl.name)}</strong>${pl.country ? ` <span class="muted">· ${esc(pl.country)}</span>` : ''}${sold}</td>
          <td>${esc(pl.role)}</td>
          <td class="r num">${short(pl.basePrice)}</td>
          <td><span class="status ${statusCls}">${esc(statusTxt)}</span></td>
          <td><div class="row-actions">${editable ? `
            <button data-do="up" data-id="${pl.id}" title="Move up">↑</button>
            <button data-do="down" data-id="${pl.id}" title="Move down">↓</button>
            <button data-do="edit" data-id="${pl.id}">Edit</button>
            <button data-do="delete" data-id="${pl.id}" class="danger" title="Delete">✕</button>` : ''}</div></td></tr>`;
      }).join('')
      : '<tr><td colspan="6" class="muted">No players yet. Upload an Excel file above.</td></tr>';

    if (previewData) {
      const btn = $('#confirm-upload');
      if (btn) btn.disabled = !previewData.players.length || s.started;
    }
    tick();
  }
})();
