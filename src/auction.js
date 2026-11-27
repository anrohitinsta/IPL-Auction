'use strict';

const crypto = require('crypto');
const EventEmitter = require('events');
const { formatINR: inr, parseAmount } = require('./money');

class AuctionError extends Error {}

const DEFAULT_SETTINGS = {
  default_wallet: 1000000000, // ₹100 Cr
  timer_seconds: 30,
  min_increment: 500000, // ₹5 L
  reset_timer_on_bid: false,
  registrations_locked: false,
  screen_mode: 'full', // 'full' | 'strip'
  show_wallet_panel: true,
};

// phase: idle -> open <-> paused -> closed -> result -> (next) idle
const DEFAULT_STATE = {
  phase: 'idle',
  started: false,
  currentPlayerId: null, // only meaningful outside 'idle'
  endsAt: null,
  remainingMs: null,
  lastResult: null,
};

const MAX_AMOUNT = 1e13;

function toInt(v, field, { min = 0, max = MAX_AMOUNT } = {}) {
  const n = typeof v === 'string' ? parseAmount(v) : Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n) || !Number.isInteger(n)) {
    throw new AuctionError(`${field} must be a whole number.`);
  }
  if (n < min || n > max) throw new AuctionError(`${field} must be between ${inr(min)} and ${inr(max)}.`);
  return n;
}

function cleanName(v, field, maxLen) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s) throw new AuctionError(`${field} cannot be empty.`);
  if (s.length > maxLen) throw new AuctionError(`${field} must be ${maxLen} characters or fewer.`);
  return s;
}

function cleanText(v, maxLen) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

class Auction extends EventEmitter {
  constructor(db) {
    super();
    this.db = db;
    this.timer = null;
    this.settings = { ...DEFAULT_SETTINGS, ...this._loadJSON('settings', {}) };
    this.state = { ...DEFAULT_STATE, ...this._loadJSON('state', {}) };
    this._restoreTimer();
  }

  // ---------- persistence helpers ----------
  _loadJSON(key, fallback) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row) return fallback;
    try { return JSON.parse(row.value); } catch { return fallback; }
  }
  _saveJSON(key, value) {
    this.db.prepare(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(key, JSON.stringify(value));
  }
  _saveState() { this._saveJSON('state', this.state); }
  _tx(fn) { return this.db.transaction(fn)(); }
  _changed() { this.emit('change'); }

  // ---------- queries ----------
  _team(id) { return this.db.prepare('SELECT * FROM teams WHERE id = ?').get(id); }
  teamByToken(token) {
    if (!token || typeof token !== 'string') return null;
    return this.db.prepare('SELECT id, name FROM teams WHERE token = ?').get(token) || null;
  }
  _spent(teamId) {
    return this.db.prepare('SELECT COALESCE(SUM(price), 0) AS s FROM sales WHERE team_id = ? AND undone = 0').get(teamId).s;
  }
  _balance(teamId) {
    const t = this._team(teamId);
    return t ? t.wallet - this._spent(teamId) : 0;
  }
  teams() {
    return this.db.prepare(`
      SELECT t.id, t.name, t.wallet,
             COALESCE(SUM(s.price), 0) AS spent,
             COUNT(s.id) AS players
      FROM teams t LEFT JOIN sales s ON s.team_id = t.id AND s.undone = 0
      GROUP BY t.id ORDER BY t.id
    `).all().map((t) => ({ ...t, balance: t.wallet - t.spent }));
  }
  _player(id) { return this.db.prepare('SELECT * FROM players WHERE id = ?').get(id); }
  _firstPending() {
    return this.db.prepare("SELECT * FROM players WHERE status = 'pending' ORDER BY position, id LIMIT 1").get();
  }
  allPlayers() {
    return this.db.prepare(`
      SELECT p.*, s.team_id AS sold_to, s.price AS sold_price, t.name AS sold_to_name
      FROM players p
      LEFT JOIN sales s ON s.player_id = p.id AND s.undone = 0
      LEFT JOIN teams t ON t.id = s.team_id
      ORDER BY p.position, p.id
    `).all();
  }
  currentPlayer() {
    if (this.state.phase === 'idle') return this._firstPending() || null;
    return this._player(this.state.currentPlayerId) || null;
  }
  _activeBids(playerId) {
    return this.db.prepare(`
      SELECT b.*, t.name AS team_name FROM bids b LEFT JOIN teams t ON t.id = b.team_id
      WHERE b.player_id = ? AND b.voided = 0 ORDER BY b.id DESC
    `).all(playerId);
  }
  _highest(playerId) {
    return this.db.prepare(`
      SELECT b.*, t.name AS team_name FROM bids b LEFT JOIN teams t ON t.id = b.team_id
      WHERE b.player_id = ? AND b.voided = 0 ORDER BY b.amount DESC, b.id ASC LIMIT 1
    `).get(playerId) || null;
  }
  _minNextBid(player, top) {
    if (!player) return null;
    return top ? top.amount + this.settings.min_increment : Math.max(player.base_price, 1);
  }
  _voidBids(playerId) {
    this.db.prepare('UPDATE bids SET voided = 1 WHERE player_id = ? AND voided = 0').run(playerId);
  }

  // ---------- timer ----------
  _clearTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
  _schedule() {
    this._clearTimer();
    if (this.state.phase !== 'open' || !this.state.endsAt) return;
    const delay = Math.max(0, this.state.endsAt - Date.now()) + 15;
    this.timer = setTimeout(() => this._onTimeout(), delay);
  }
  _onTimeout() {
    this.timer = null;
    if (this.state.phase !== 'open') return;
    if (Date.now() >= this.state.endsAt) this._close();
    else this._schedule();
  }
  _close() {
    this._clearTimer();
    this.state.phase = 'closed';
    this.state.endsAt = null;
    this.state.remainingMs = null;
    this._saveState();
    this._changed();
  }
  _restoreTimer() {
    if (this.state.phase === 'open') {
      if (!this.state.endsAt || this.state.endsAt <= Date.now()) {
        this.state.phase = 'closed';
        this.state.endsAt = null;
        this._saveState();
      } else {
        this._schedule();
      }
    }
  }
  shutdown() { this._clearTimer(); }

  // ---------- teams ----------
  joinTeam(rawName) {
    const name = cleanName(rawName, 'Team name', 30);
    if (this.settings.registrations_locked) throw new AuctionError('Registrations are closed. Ask the moderator.');
    if (this.db.prepare('SELECT 1 FROM teams WHERE name = ?').get(name)) {
      throw new AuctionError('That team name is already taken. Pick another.');
    }
    const token = crypto.randomBytes(24).toString('hex');
    const info = this.db.prepare('INSERT INTO teams(name, token, wallet, created_at) VALUES(?, ?, ?, ?)')
      .run(name, token, this.settings.default_wallet, Date.now());
    this._changed();
    return { id: Number(info.lastInsertRowid), name, token };
  }

  updateTeam(id, { name, wallet, balance } = {}) {
    const team = this._team(id);
    if (!team) throw new AuctionError('Team not found.');
    const spent = this._spent(id);
    let newName = team.name;
    let newWallet = team.wallet;
    if (name !== undefined) {
      newName = cleanName(name, 'Team name', 30);
      const clash = this.db.prepare('SELECT id FROM teams WHERE name = ? AND id != ?').get(newName, id);
      if (clash) throw new AuctionError('Another team already has that name.');
    }
    if (wallet !== undefined && wallet !== '') newWallet = toInt(wallet, 'Wallet');
    if (balance !== undefined && balance !== '') newWallet = toInt(balance, 'Balance') + spent;
    if (newWallet < spent) {
      throw new AuctionError(`Wallet can't be less than what ${team.name} has already spent (${inr(spent)}).`);
    }
    this.db.prepare('UPDATE teams SET name = ?, wallet = ? WHERE id = ?').run(newName, newWallet, id);
    this._changed();
  }

  removeTeam(id) {
    const team = this._team(id);
    if (!team) throw new AuctionError('Team not found.');
    const bought = this.db.prepare('SELECT COUNT(*) AS c FROM sales WHERE team_id = ? AND undone = 0').get(id).c;
    if (bought) throw new AuctionError(`${team.name} has bought ${bought} player(s). Undo those sales before removing the team.`);
    if (['open', 'paused', 'closed'].includes(this.state.phase)) {
      const active = this.db.prepare('SELECT 1 FROM bids WHERE team_id = ? AND player_id = ? AND voided = 0')
        .get(id, this.state.currentPlayerId);
      if (active) throw new AuctionError(`${team.name} has a live bid on the current player. Finish this player first.`);
    }
    this._tx(() => {
      this.db.prepare('DELETE FROM bids WHERE team_id = ?').run(id);
      this.db.prepare('DELETE FROM teams WHERE id = ?').run(id);
    });
    this._changed();
  }

  applyDefaultWalletToAll() {
    const w = this.settings.default_wallet;
    const over = this.teams().filter((t) => t.spent > w);
    if (over.length) {
      throw new AuctionError(`These teams have already spent more than ${inr(w)}: ${over.map((t) => t.name).join(', ')}.`);
    }
    this.db.prepare('UPDATE teams SET wallet = ?').run(w);
    this._changed();
  }

  // ---------- settings ----------
  setSettings(patch = {}) {
    const next = { ...this.settings };
    if ('timer_seconds' in patch) next.timer_seconds = toIntPlain(patch.timer_seconds, 'Timer', 5, 600);
    if ('min_increment' in patch) next.min_increment = toInt(patch.min_increment, 'Minimum increment', { min: 1 });
    if ('default_wallet' in patch) next.default_wallet = toInt(patch.default_wallet, 'Default wallet');
    if ('reset_timer_on_bid' in patch) next.reset_timer_on_bid = !!patch.reset_timer_on_bid;
    if ('registrations_locked' in patch) next.registrations_locked = !!patch.registrations_locked;
    if ('show_wallet_panel' in patch) next.show_wallet_panel = !!patch.show_wallet_panel;
    if ('screen_mode' in patch) {
      if (!['full', 'strip'].includes(patch.screen_mode)) throw new AuctionError('Screen mode must be full or strip.');
      next.screen_mode = patch.screen_mode;
    }
    this.settings = next;
    this._saveJSON('settings', next);
    this._changed();
  }

  // ---------- players ----------
  _playerFields(f, partial) {
    const out = {};
    if (!partial || f.name !== undefined) out.name = cleanName(f.name, 'Player name', 60);
    if (!partial || f.basePrice !== undefined) {
      out.base_price = f.basePrice === '' || f.basePrice === undefined ? 0 : toInt(f.basePrice, 'Base price');
    }
    if (!partial || f.role !== undefined) out.role = cleanText(f.role, 40);
    if (!partial || f.country !== undefined) out.country = cleanText(f.country, 40);
    return out;
  }

  _assertEditable(p) {
    if (!p) throw new AuctionError('Player not found.');
    if (p.status !== 'pending') throw new AuctionError('Only players not yet auctioned can be changed.');
    if (this.state.phase !== 'idle' && this.state.currentPlayerId === p.id) {
      throw new AuctionError('This player is on the block right now.');
    }
  }

  replacePlayers(list) {
    if (this.state.started) {
      throw new AuctionError('The auction has started, so re-upload is locked. Reset the auction first, or edit players one by one.');
    }
    if (!Array.isArray(list) || list.length === 0) throw new AuctionError('No players to import.');
    const rows = list.map((p) => this._playerFields(p, false));
    this._tx(() => {
      this.db.exec('DELETE FROM bids; DELETE FROM sales; DELETE FROM players;');
      const ins = this.db.prepare('INSERT INTO players(position, name, base_price, role, country) VALUES(?, ?, ?, ?, ?)');
      rows.forEach((r, i) => ins.run(i + 1, r.name, r.base_price, r.role, r.country));
      this.state = { ...DEFAULT_STATE };
      this._saveState();
    });
    this._clearTimer();
    this._changed();
    return rows.length;
  }

  addPlayer(fields) {
    const r = this._playerFields(fields, false);
    const pos = this.db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM players').get().p;
    this.db.prepare('INSERT INTO players(position, name, base_price, role, country) VALUES(?, ?, ?, ?, ?)')
      .run(pos, r.name, r.base_price, r.role, r.country);
    this._changed();
  }

  editPlayer(id, fields) {
    this._assertEditable(this._player(id));
    const r = this._playerFields(fields, true);
    const keys = Object.keys(r);
    if (!keys.length) return;
    this.db.prepare(`UPDATE players SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...r, id });
    this._changed();
  }

  movePlayer(id, dir) {
    const p = this._player(id);
    this._assertEditable(p);
    const pending = this.db.prepare("SELECT id, position FROM players WHERE status = 'pending' ORDER BY position, id").all();
    const idx = pending.findIndex((x) => x.id === id);
    const j = dir === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || j < 0 || j >= pending.length) return;
    const other = pending[j];
    if (this.state.phase !== 'idle' && this.state.currentPlayerId === other.id) {
      throw new AuctionError('Cannot swap with the player on the block.');
    }
    this._tx(() => {
      const upd = this.db.prepare('UPDATE players SET position = ? WHERE id = ?');
      upd.run(other.position, p.id);
      upd.run(p.position, other.id);
    });
    this._changed();
  }

  deletePlayer(id) {
    this._assertEditable(this._player(id));
    this._tx(() => {
      this.db.prepare('DELETE FROM bids WHERE player_id = ?').run(id);
      this.db.prepare('DELETE FROM players WHERE id = ?').run(id);
    });
    this._changed();
  }

  // ---------- bidding flow ----------
  startBidding() {
    if (this.state.phase !== 'idle') throw new AuctionError('Finish the current player first.');
    const player = this._firstPending();
    if (!player) throw new AuctionError('No players left to auction.');
    this._tx(() => {
      this._voidBids(player.id); // clean slate if this player is being re-auctioned
      this.state = {
        ...this.state,
        phase: 'open',
        started: true,
        currentPlayerId: player.id,
        endsAt: Date.now() + this.settings.timer_seconds * 1000,
        remainingMs: null,
        lastResult: null,
      };
      this._saveState();
    });
    this._schedule();
    this._changed();
  }

  stopBidding() {
    if (!['open', 'paused'].includes(this.state.phase)) throw new AuctionError('Bidding is not open.');
    this._close();
  }

  pause() {
    if (this.state.phase !== 'open') throw new AuctionError('Bidding is not running.');
    this._clearTimer();
    this.state.phase = 'paused';
    this.state.remainingMs = Math.max(0, this.state.endsAt - Date.now());
    this.state.endsAt = null;
    this._saveState();
    this._changed();
  }

  resume() {
    if (this.state.phase !== 'paused') throw new AuctionError('Bidding is not paused.');
    this.state.phase = 'open';
    this.state.endsAt = Date.now() + Math.max(1000, this.state.remainingMs || 0);
    this.state.remainingMs = null;
    this._saveState();
    this._schedule();
    this._changed();
  }

  placeBid(teamId, rawAmount) {
    const team = this._team(teamId);
    if (!team) throw new AuctionError('Your team no longer exists.');
    const s = this.state;
    if (s.phase === 'paused') throw new AuctionError('Bidding is paused.');
    if (s.phase !== 'open') throw new AuctionError('Bidding is closed for this player.');
    const now = Date.now();
    if (!s.endsAt || now >= s.endsAt) {
      this._close();
      throw new AuctionError('Time is up. Bidding has closed.');
    }
    const amount = toIntPlain(rawAmount, 'Bid amount', 1, MAX_AMOUNT);
    const player = this.currentPlayer();
    if (!player) throw new AuctionError('No player is on the block.');
    const top = this._highest(player.id);
    if (top && top.team_id === teamId) throw new AuctionError('You already hold the highest bid.');
    const min = this._minNextBid(player, top);
    if (amount < min) {
      throw new AuctionError(top
        ? `Too low. Bid at least ${inr(min)} (current ${inr(top.amount)} + increment ${inr(this.settings.min_increment)}).`
        : `Too low. The opening bid must be at least the base price, ${inr(min)}.`);
    }
    const balance = this._balance(teamId);
    if (amount > balance) throw new AuctionError(`Not enough money. Your wallet has ${inr(balance)}.`);

    this._tx(() => {
      this.db.prepare('INSERT INTO bids(player_id, team_id, amount, created_at) VALUES(?, ?, ?, ?)')
        .run(player.id, teamId, amount, now);
      if (this.settings.reset_timer_on_bid) {
        s.endsAt = now + this.settings.timer_seconds * 1000;
        this._saveState();
      }
    });
    if (this.settings.reset_timer_on_bid) this._schedule();
    this._changed();
    return { amount };
  }

  confirmSale() {
    if (this.state.phase !== 'closed') throw new AuctionError('Stop bidding first.');
    const player = this.currentPlayer();
    const top = player && this._highest(player.id);
    if (!top) throw new AuctionError('There are no bids. Mark this player Unsold instead.');
    const team = this._team(top.team_id);
    if (!team) throw new AuctionError('The winning team was removed.');
    const bal = this._balance(team.id);
    if (top.amount > bal) {
      throw new AuctionError(`${team.name} only has ${inr(bal)} left (their wallet was changed). Adjust it or mark unsold.`);
    }
    this._tx(() => {
      this.db.prepare('INSERT INTO sales(player_id, team_id, price, created_at) VALUES(?, ?, ?, ?)')
        .run(player.id, team.id, top.amount, Date.now());
      this.db.prepare("UPDATE players SET status = 'sold' WHERE id = ?").run(player.id);
      this.state.phase = 'result';
      this.state.lastResult = { type: 'sold', playerId: player.id, playerName: player.name, teamId: team.id, teamName: team.name, price: top.amount };
      this._saveState();
    });
    this._changed();
  }

  markUnsold() {
    if (this.state.phase !== 'closed') throw new AuctionError('Stop bidding first.');
    const player = this.currentPlayer();
    if (!player) throw new AuctionError('No player is on the block.');
    this._tx(() => {
      this.db.prepare("UPDATE players SET status = 'unsold' WHERE id = ?").run(player.id);
      this.state.phase = 'result';
      this.state.lastResult = { type: 'unsold', playerId: player.id, playerName: player.name };
      this._saveState();
    });
    this._changed();
  }

  nextPlayer() {
    if (this.state.phase !== 'result') throw new AuctionError('Confirm the sale or mark unsold first.');
    this.state = { ...this.state, phase: 'idle', currentPlayerId: null, endsAt: null, remainingMs: null, lastResult: null };
    this._saveState();
    this._changed();
  }

  skipPlayer() {
    if (!['idle', 'open', 'paused', 'closed'].includes(this.state.phase)) throw new AuctionError('Nothing to skip right now.');
    const player = this.currentPlayer();
    if (!player) throw new AuctionError('No player to skip.');
    this._clearTimer();
    this._tx(() => {
      this._voidBids(player.id);
      this.db.prepare("UPDATE players SET status = 'skipped' WHERE id = ?").run(player.id);
      this.state = { ...this.state, phase: 'idle', currentPlayerId: null, endsAt: null, remainingMs: null, lastResult: null };
      this._saveState();
    });
    this._changed();
  }

  undoLastSale() {
    if (!['idle', 'result'].includes(this.state.phase)) throw new AuctionError('Stop and settle the current player before undoing.');
    const sale = this.db.prepare('SELECT * FROM sales WHERE undone = 0 ORDER BY id DESC LIMIT 1').get();
    if (!sale) throw new AuctionError('There is no sale to undo.');
    const player = this._player(sale.player_id);
    this._tx(() => {
      this.db.prepare('UPDATE sales SET undone = 1 WHERE id = ?').run(sale.id);
      // Put the player back at the front of the queue so it becomes current.
      const minPos = this.db.prepare("SELECT MIN(position) AS m FROM players WHERE status = 'pending'").get().m;
      const pos = minPos === null ? player.position : Math.min(player.position, minPos - 1);
      this.db.prepare("UPDATE players SET status = 'pending', position = ? WHERE id = ?").run(pos, player.id);
      this._voidBids(player.id);
      this.state = { ...this.state, phase: 'idle', currentPlayerId: null, endsAt: null, remainingMs: null, lastResult: null };
      this._saveState();
    });
    this._changed();
    return { playerName: player.name, price: sale.price };
  }

  resetAuction({ wipe = false } = {}) {
    this._clearTimer();
    this._tx(() => {
      this.db.exec('DELETE FROM bids; DELETE FROM sales;');
      if (wipe) this.db.exec('DELETE FROM players; DELETE FROM teams;');
      else this.db.exec("UPDATE players SET status = 'pending'");
      this.state = { ...DEFAULT_STATE };
      this._saveState();
    });
    this._changed();
  }

  // ---------- snapshots sent to clients ----------
  publicState() {
    const s = this.state;
    const player = this.currentPlayer();
    const counts = { total: 0, pending: 0, sold: 0, unsold: 0, skipped: 0 };
    for (const r of this.db.prepare('SELECT status, COUNT(*) AS c FROM players GROUP BY status').all()) {
      counts[r.status] = r.c;
      counts.total += r.c;
    }
    let phase = s.phase;
    if (phase === 'idle' && !player) phase = counts.total ? 'finished' : 'empty';

    let top = null;
    let bids = [];
    let index = null;
    if (player) {
      top = this._highest(player.id);
      bids = this._activeBids(player.id).slice(0, 15)
        .map((b) => ({ teamId: b.team_id, teamName: b.team_name || '(removed)', amount: b.amount, at: b.created_at }));
      index = this.db.prepare('SELECT COUNT(*) AS c FROM players WHERE position < ? OR (position = ? AND id < ?)')
        .get(player.position, player.position, player.id).c + 1;
    }
    const sold = this.db.prepare(`
      SELECT s.player_id AS playerId, p.name AS playerName, p.role, s.team_id AS teamId, s.price
      FROM sales s JOIN players p ON p.id = s.player_id WHERE s.undone = 0 ORDER BY s.id
    `).all();

    return {
      phase,
      started: s.started,
      player: player && {
        id: player.id, name: player.name, role: player.role, country: player.country,
        basePrice: player.base_price, index, total: counts.total,
      },
      highest: top && { teamId: top.team_id, teamName: top.team_name || '(removed)', amount: top.amount },
      minNextBid: this._minNextBid(player, top),
      bids,
      endsAt: s.phase === 'open' ? s.endsAt : null,
      remainingMs: s.phase === 'paused' ? s.remainingMs : null,
      serverNow: Date.now(),
      timerSeconds: this.settings.timer_seconds,
      increment: this.settings.min_increment,
      screenMode: this.settings.screen_mode,
      showWalletPanel: this.settings.show_wallet_panel,
      registrationsLocked: this.settings.registrations_locked,
      teams: this.teams(),
      sold,
      lastResult: s.phase === 'result' ? s.lastResult : null,
      counts,
    };
  }

  modState() {
    const log = this.db.prepare(`
      SELECT b.id, b.amount, b.created_at AS at, b.voided, t.name AS teamName, p.name AS playerName
      FROM bids b LEFT JOIN teams t ON t.id = b.team_id LEFT JOIN players p ON p.id = b.player_id
      ORDER BY b.id DESC LIMIT 300
    `).all();
    return {
      ...this.publicState(),
      settings: { ...this.settings },
      players: this.allPlayers().map((p) => ({
        id: p.id, position: p.position, name: p.name, role: p.role, country: p.country,
        basePrice: p.base_price, status: p.status, soldTo: p.sold_to_name || null, soldPrice: p.sold_price ?? null,
      })),
      log: log.map((l) => ({ ...l, teamName: l.teamName || '(removed)', playerName: l.playerName || '(removed)' })),
      canUndo: !!this.db.prepare('SELECT 1 FROM sales WHERE undone = 0 LIMIT 1').get(),
    };
  }
}

function toIntPlain(v, field, min, max) {
  const n = typeof v === 'string' ? Number(v.replace(/[,\s₹]/g, '')) : Number(v);
  if (v === null || v === undefined || v === '' || !Number.isInteger(n)) throw new AuctionError(`${field} must be a whole number.`);
  if (n < min || n > max) throw new AuctionError(`${field} must be between ${min} and ${max}.`);
  return n;
}

module.exports = { Auction, AuctionError, DEFAULT_SETTINGS };
