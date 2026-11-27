'use strict';
/*
 * End-to-end check: starts its own server on a spare port with a throwaway
 * database, runs a 3-team auction over real HTTP + Socket.IO, kills and
 * restarts the server, and prints PASS/FAIL for every acceptance check.
 * Your real data/auction.db is never touched.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..');
const PORT = 3917;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `culah-sim-${process.pid}-${Date.now()}.db`);
const MOD = { id: 'sim-moderator', password: 'sim-password-123' };
const ENV = { ...process.env, PORT: String(PORT), DB_PATH: DB, MODERATOR_ID: MOD.id, MODERATOR_PASSWORD: MOD.password };

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');

// ---------- server process ----------
let child = null;
async function startServer() {
  child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let errOut = '';
  child.stderr.on('data', (d) => { errOut += d; });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(BASE + '/'); if (r.ok) return; } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error('Server exited: ' + errOut);
    await sleep(100);
  }
  throw new Error('Server did not start in 10s. ' + errOut);
}
function killServer() {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill('SIGKILL'); // hard kill: no graceful shutdown
  });
}

// ---------- HTTP with a cookie jar for the moderator ----------
let cookie = '';
async function http(method, p, body, { auth = true } = {}) {
  const headers = {};
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  if (auth && cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + p, { method, headers, body: payload });
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  if (auth && set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  return res;
}
const json = async (res) => res.json().catch(() => ({}));
async function modAction(type, body = {}) {
  const res = await http('POST', '/api/mod/action/' + type, body);
  const data = await json(res);
  if (!res.ok) throw new Error(`${type}: ${data.error || res.status}`);
  return data;
}
async function modState() { return json(await http('GET', '/api/mod/state')); }
async function login() {
  const res = await http('POST', '/api/mod/login', MOD);
  return res.status;
}

// ---------- socket clients ----------
function client(token) {
  const c = { state: null, me: null, listeners: new Set() };
  c.socket = io(BASE, { auth: token ? { token } : {}, transports: ['websocket'], reconnectionDelay: 300, reconnectionDelayMax: 1000 });
  const notify = () => c.listeners.forEach((fn) => fn());
  c.socket.on('state', (s) => { c.state = s; notify(); });
  c.socket.on('me', (m) => { c.me = m.team; notify(); });
  return c;
}
function waitFor(c, pred, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const test = () => { try { return pred(c); } catch { return false; } };
    if (test()) return resolve(c.state);
    const fn = () => { if (test()) { clearTimeout(t); c.listeners.delete(fn); resolve(c.state); } };
    const t = setTimeout(() => { c.listeners.delete(fn); reject(new Error('timeout')); }, timeout);
    c.listeners.add(fn);
  });
}
function bid(c, amount) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ ok: false, error: 'no ack' }), 3000);
    c.socket.emit('bid', { amount }, (r) => { clearTimeout(t); resolve(r); });
  });
}
const teamOf = (s, name) => s.teams.find((t) => t.name === name);

async function main() {
  console.log(`\nCulah IPL Auction · simulation (temp DB: ${DB})\n`);
  await startServer();

  // 1. Views load
  const pages = await Promise.all(['/', '/team', '/screen', '/moderator'].map(async (p) => {
    const r = await fetch(BASE + p);
    return r.ok && (await r.text()).includes('<html');
  }));
  check('Server starts and /, /team, /screen, /moderator all load', pages.every(Boolean));

  // 2. Moderator auth
  const noSession = await http('GET', '/api/mod/state', undefined, { auth: false });
  const noSessionAction = await http('POST', '/api/mod/action/start', {}, { auth: false });
  const wrong = await http('POST', '/api/mod/login', { id: MOD.id, password: 'nope' }, { auth: false });
  check('Moderator APIs return 401 without a session', noSession.status === 401 && noSessionAction.status === 401,
    `state=${noSession.status}, action=${noSessionAction.status}`);
  check('Wrong moderator credentials are rejected', wrong.status === 401, `status=${wrong.status}`);
  check('Correct moderator credentials log in', (await login()) === 200);

  // 3. Excel upload keeps order
  const sampleBuf = fs.readFileSync(path.join(ROOT, 'players.xlsx'));
  const sampleRows = XLSX.utils.sheet_to_json(XLSX.read(sampleBuf).Sheets.Players);
  const sampleNames = sampleRows.map((r) => r['Player Name']);
  const fd = new FormData();
  fd.append('file', new Blob([sampleBuf]), 'players.xlsx');
  const prev = await json(await http('POST', '/api/mod/players/preview', fd));
  await http('POST', '/api/mod/players/confirm', {});
  let ms = await modState();
  const names = ms.players.map((p) => p.name);
  check('Sample players.xlsx uploads with players in the same order',
    prev.players && prev.players.length === 10 && JSON.stringify(names) === JSON.stringify(sampleNames),
    `${names.length} players, first "${names[0]}", last "${names[names.length - 1]}"`);

  // 4. Teams
  await modAction('settings', { settings: { timer_seconds: 30, min_increment: 500000, default_wallet: 1000000000, reset_timer_on_bid: false } });
  const join = async (name) => json(await http('POST', '/api/team/join', { name }, { auth: false }));
  const A = (await join('Alpha XI')).team;
  const B = (await join('Bravo Kings')).team;
  const C = (await join('Charlie Riders')).team;
  const dup = await http('POST', '/api/team/join', { name: 'alpha xi' }, { auth: false });
  check('Duplicate team name (different case) is rejected', dup.status === 400);
  await modAction('team.update', { id: C.id, wallet: 25000000 }); // ₹2.5 Cr, for the over-wallet test

  const ca = client(A.token); const cb = client(B.token); const cc = client(C.token); const screen = client(null);
  const all = [ca, cb, cc, screen];
  await Promise.all([ca, cb, cc].map((c) => waitFor(c, (x) => x.me && x.state)));
  await waitFor(screen, (x) => x.state);

  // 5. Live bid propagates everywhere within 1s
  await modAction('start');
  await Promise.all(all.map((c) => waitFor(c, (x) => x.state.phase === 'open')));
  const t0 = Date.now();
  const firstBid = await bid(ca, 20000000);
  const seen = await Promise.all(all.map((c) => waitFor(c, (x) => x.state.highest && x.state.highest.amount === 20000000 && x.state.highest.teamName === 'Alpha XI', 1000).then(() => Date.now() - t0).catch(() => null)));
  check('A bid appears on all 3 team clients and /screen within 1 second',
    firstBid.ok && seen.every((v) => v !== null && v <= 1000), `latency ms: ${seen.join(', ')}`);

  // 6. Server-side rejections
  const low = await bid(cb, 20200000);
  check('Below-increment bid is rejected', !low.ok && /low/i.test(low.error), low.error);
  const over = await bid(cc, 30000000);
  check('Over-wallet bid is rejected', !over.ok && /enough/i.test(over.error), over.error);
  const self = await bid(ca, 25000000);
  check('A team cannot outbid its own highest bid', !self.ok, self.error);
  const ok2 = await bid(cb, 20500000);
  check('Valid outbid (current + increment) is accepted', ok2.ok, ok2.error);

  await modAction('stop');
  await waitFor(screen, (x) => x.state.phase === 'closed');
  const late = await bid(ca, 30000000);
  check('Bid after bidding closes is rejected', !late.ok && /closed/i.test(late.error), late.error);

  // 7. Sale deducts only from the winner
  ms = await modState();
  const before = Object.fromEntries(ms.teams.map((t) => [t.name, t.balance]));
  await modAction('confirm');
  ms = await modState();
  const after = Object.fromEntries(ms.teams.map((t) => [t.name, t.balance]));
  check('After a sale only the winner\'s balance drops, by exactly the price',
    before['Bravo Kings'] - after['Bravo Kings'] === 20500000 &&
    after['Alpha XI'] === before['Alpha XI'] && after['Charlie Riders'] === before['Charlie Riders'],
    `Bravo ${inr(before['Bravo Kings'])} → ${inr(after['Bravo Kings'])}`);

  // 8. Undo
  const undo = await modAction('undo');
  ms = await modState();
  const virat = ms.players.find((p) => p.name === sampleNames[0]);
  check('Undo last sale restores the balance and the player',
    teamOf(ms, 'Bravo Kings').balance === 1000000000 && virat.status === 'pending' && ms.player && ms.player.id === virat.id && ms.phase === 'idle',
    `refunded ${inr(undo.result.price)}, current player "${ms.player && ms.player.name}"`);

  // Re-auction player 1: Alpha wins at base.
  await modAction('start');
  await waitFor(ca, (x) => x.state.phase === 'open' && !x.state.highest);
  await bid(ca, 20000000);
  await modAction('stop');
  await modAction('confirm');
  await modAction('next');

  // 9. Server-owned timer closes bidding by itself
  await modAction('settings', { settings: { timer_seconds: 5 } });
  await modAction('start');
  await waitFor(cc, (x) => x.state.phase === 'open');
  await bid(cc, 20000000);
  let autoClosed = false;
  try { await waitFor(screen, (x) => x.state.phase === 'closed', 8000); autoClosed = true; } catch { /* stays false */ }
  check('Timer reaching zero closes bidding on the server', autoClosed);
  await modAction('confirm');
  await modAction('next');

  // Player 3: no bids -> unsold
  await modAction('start');
  await modAction('stop');
  await modAction('unsold');
  await modAction('next');
  ms = await modState();
  check('Player with no bids is marked UNSOLD', ms.players[2].status === 'unsold');

  // 10. Kill + restart mid-bidding keeps everything
  await modAction('settings', { settings: { timer_seconds: 120 } });
  await modAction('start');
  await waitFor(ca, (x) => x.state.phase === 'open' && x.state.player.index === 4);
  await bid(ca, 15000000);
  await waitFor(screen, (x) => x.state.highest && x.state.highest.amount === 15000000);
  const snap = await modState();
  await killServer();
  await startServer();
  await login();
  const back = await modState();
  const pick = (s) => JSON.stringify({
    phase: s.phase, player: s.player && s.player.id, highest: s.highest, endsAt: s.endsAt,
    teams: s.teams.map((t) => [t.id, t.name, t.wallet, t.spent, t.balance]),
    players: s.players.map((p) => [p.id, p.position, p.status, p.soldTo, p.soldPrice]),
    settings: s.settings, log: s.log.length,
  });
  check('Killing and restarting the server keeps all state', pick(snap) === pick(back),
    `phase ${back.phase}, highest ${back.highest && inr(back.highest.amount)} by ${back.highest && back.highest.teamName}`);
  let rejoined = false;
  try {
    await waitFor(ca, (x) => x.socket.connected && x.state && x.state.serverNow > Date.now() - 3000 && x.me, 10000);
    rejoined = true;
  } catch { /* stays false */ }
  check('Phones auto-reconnect into the same team after a restart', rejoined && ca.me.name === 'Alpha XI');

  await modAction('stop');
  await modAction('confirm');

  // 11. Export
  const exp = await http('GET', '/api/mod/export');
  const wb = XLSX.read(Buffer.from(await exp.arrayBuffer()));
  const pRows = XLSX.utils.sheet_to_json(wb.Sheets.Players);
  const tRows = XLSX.utils.sheet_to_json(wb.Sheets.Teams);
  const row = (n) => pRows.find((r) => r.Player === n);
  const trow = (n) => tRows.find((r) => r.Team === n);
  const expOk =
    row(sampleNames[0]).Status === 'SOLD' && row(sampleNames[0])['Sold To'] === 'Alpha XI' && row(sampleNames[0])['Price (₹)'] === 20000000 &&
    row(sampleNames[1])['Sold To'] === 'Charlie Riders' && row(sampleNames[1])['Price (₹)'] === 20000000 &&
    row(sampleNames[2]).Status === 'UNSOLD' &&
    row(sampleNames[3])['Sold To'] === 'Alpha XI' && row(sampleNames[3])['Price (₹)'] === 15000000 &&
    trow('Alpha XI')['Spent (₹)'] === 35000000 && trow('Alpha XI')['Remaining (₹)'] === 965000000 &&
    trow('Charlie Riders')['Remaining (₹)'] === 5000000 && trow('Bravo Kings')['Remaining (₹)'] === 1000000000;
  check('Excel export opens with the correct numbers', exp.ok && expOk,
    `Alpha spent ${inr(trow('Alpha XI')['Spent (₹)'])}, left ${inr(trow('Alpha XI')['Remaining (₹)'])}`);

  // 12. Extra guards
  const anon = client(null);
  await waitFor(anon, (x) => x.state);
  const anonBid = await bid(anon, 99999999);
  const badReset = await http('POST', '/api/mod/action/reset', { confirm: 'nope' });
  check('Bids without a team, and Reset without typing RESET, are rejected', !anonBid.ok && badReset.status === 400);

  [...all, anon].forEach((c) => c.socket.close());
}

main()
  .catch((e) => { console.error('\nSimulation crashed:', e); results.push({ name: 'simulation ran to the end', ok: false }); })
  .finally(async () => {
    await killServer();
    for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ''}.\n`);
    process.exit(failed ? 1 : 0);
  });
