'use strict';

const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const http = require('http');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const multer = require('multer');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const { openDb } = require('./src/db');
const { Auction, AuctionError } = require('./src/auction');
const { parsePlayersFile, buildResultsWorkbook } = require('./src/excel');

const PORT = Number(process.env.PORT) || 3000;
const MOD_ID = process.env.MODERATOR_ID;
const MOD_PASSWORD = process.env.MODERATOR_PASSWORD;
const DB_PATH = path.resolve(__dirname, process.env.DB_PATH || path.join('data', 'auction.db'));

if (!MOD_ID || !MOD_PASSWORD) {
  console.error('\n  MODERATOR_ID and MODERATOR_PASSWORD are not set.');
  console.error('  Copy .env.example to .env, fill in both values, then run npm start again.\n');
  process.exit(1);
}

const db = openDb(DB_PATH);
const auction = new Auction(db);

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const sessionMiddleware = session({
  name: 'culah.sid',
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 12 * 60 * 60 * 1000 },
});

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);

// ---------- helpers ----------
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address);
    }
  }
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}
// PUBLIC_URL (e.g. https://auction.example.com or http://192.168.43.10:3000) wins when set;
// otherwise fall back to the LAN addresses detected on this laptop.
function publicUrl() {
  const raw = (process.env.PUBLIC_URL || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    console.warn(`  Ignoring PUBLIC_URL="${raw}": it must be a full http:// or https:// address.`);
    return null;
  }
}
const PUBLIC_URL = publicUrl();

function baseUrls() {
  const ips = lanAddresses();
  const lan = (ips.length ? ips : ['localhost']).map((ip) => `http://${ip}:${PORT}`);
  return PUBLIC_URL ? [PUBLIC_URL, ...lan.filter((u) => u !== PUBLIC_URL)] : lan;
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function sendError(res, e) {
  if (e instanceof AuctionError) return res.status(400).json({ error: e.message });
  console.error(e);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}
function requireMod(req, res, next) {
  if (req.session && req.session.isMod) return next();
  return res.status(401).json({ error: 'Moderator login required.' });
}

// ---------- broadcasting ----------
let broadcastQueued = false;
function broadcast() {
  // Coalesce several changes made in the same tick into one push.
  if (broadcastQueued) return;
  broadcastQueued = true;
  process.nextTick(() => {
    broadcastQueued = false;
    io.emit('state', auction.publicState());
    io.to('mod').emit('modState', auction.modState());
    // Drop phones whose team was removed.
    for (const s of io.sockets.sockets.values()) {
      if (s.data.teamId && !db.prepare('SELECT 1 FROM teams WHERE id = ?').get(s.data.teamId)) {
        s.data.teamId = null;
        s.emit('kicked', { reason: 'Your team was removed by the moderator.' });
      }
    }
  });
}
auction.on('change', broadcast);

// ---------- pages ----------
const pub = path.join(__dirname, 'public');
app.get('/', (req, res) => res.sendFile(path.join(pub, 'index.html')));
app.get('/team', (req, res) => res.sendFile(path.join(pub, 'team.html')));
app.get('/screen', (req, res) => res.sendFile(path.join(pub, 'screen.html')));
app.get('/moderator', (req, res) => res.sendFile(path.join(pub, 'moderator.html')));
app.use(express.static(pub, { index: false }));

// ---------- team API ----------
app.post('/api/team/join', (req, res) => {
  try {
    const team = auction.joinTeam(req.body && req.body.name);
    res.json({ team });
  } catch (e) { sendError(res, e); }
});

// ---------- moderator auth ----------
const loginFails = new Map(); // ip -> { count, until }
app.post('/api/mod/login', (req, res) => {
  const ip = req.ip;
  const f = loginFails.get(ip);
  if (f && f.until > Date.now()) {
    return res.status(429).json({ error: `Too many attempts. Try again in ${Math.ceil((f.until - Date.now()) / 1000)}s.` });
  }
  const { id, password } = req.body || {};
  if (safeEqual(id ?? '', MOD_ID) && safeEqual(password ?? '', MOD_PASSWORD)) {
    loginFails.delete(ip);
    return req.session.regenerate((err) => {
      if (err) return sendError(res, err);
      req.session.isMod = true;
      res.json({ ok: true });
    });
  }
  const count = (f ? f.count : 0) + 1;
  loginFails.set(ip, { count, until: count >= 5 ? Date.now() + 30000 : 0 });
  return res.status(401).json({ error: 'Wrong login ID or password.' });
});

app.post('/api/mod/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('culah.sid');
    res.json({ ok: true });
  });
});

app.get('/api/mod/session', (req, res) => res.json({ loggedIn: !!(req.session && req.session.isMod) }));

// Everything below needs a moderator session.
app.use('/api/mod', requireMod);

app.get('/api/mod/state', (req, res) => res.json(auction.modState()));

app.get('/api/mod/info', async (req, res) => {
  try {
    const urls = baseUrls();
    const teamUrl = `${urls[0]}/team`;
    const qr = await QRCode.toDataURL(teamUrl, { margin: 1, width: 360, color: { dark: '#0b1533', light: '#ffffff' } });
    res.json({ urls, teamUrl, qr });
  } catch (e) { sendError(res, e); }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /\.(xlsx|xls|csv)$/i.test(file.originalname)),
});

app.post('/api/mod/players/preview', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a .xlsx or .csv file.' });
  const result = parsePlayersFile(req.file.buffer);
  req.session.pendingUpload = result.players;
  res.json(result);
});

app.post('/api/mod/players/confirm', (req, res) => {
  try {
    const list = req.session.pendingUpload;
    if (!list || !list.length) return res.status(400).json({ error: 'Upload and preview a file first.' });
    const count = auction.replacePlayers(list);
    req.session.pendingUpload = null;
    res.json({ ok: true, count });
  } catch (e) { sendError(res, e); }
});

const ACTIONS = {
  start: () => auction.startBidding(),
  stop: () => auction.stopBidding(),
  pause: () => auction.pause(),
  resume: () => auction.resume(),
  confirm: () => auction.confirmSale(),
  unsold: () => auction.markUnsold(),
  next: () => auction.nextPlayer(),
  skip: () => auction.skipPlayer(),
  undo: () => auction.undoLastSale(),
  reset: (p) => {
    if (p.confirm !== 'RESET') throw new AuctionError('Type RESET to confirm.');
    return auction.resetAuction({ wipe: !!p.wipe });
  },
  settings: (p) => auction.setSettings(p.settings || {}),
  'team.update': (p) => auction.updateTeam(Number(p.id), p),
  'team.remove': (p) => auction.removeTeam(Number(p.id)),
  'team.applyDefaultWallet': () => auction.applyDefaultWalletToAll(),
  'player.add': (p) => auction.addPlayer(p),
  'player.edit': (p) => auction.editPlayer(Number(p.id), p),
  'player.move': (p) => auction.movePlayer(Number(p.id), p.dir),
  'player.delete': (p) => auction.deletePlayer(Number(p.id)),
};

app.post('/api/mod/action/:type', (req, res) => {
  const fn = ACTIONS[req.params.type];
  if (!fn) return res.status(404).json({ error: 'Unknown action.' });
  try {
    const result = fn(req.body || {});
    res.json({ ok: true, result: result ?? null });
  } catch (e) { sendError(res, e); }
});

app.get('/api/mod/export', (req, res) => {
  try {
    const buf = buildResultsWorkbook(auction);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="culah-auction-results-${stamp}.xlsx"`);
    res.send(buf);
  } catch (e) { sendError(res, e); }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// ---------- sockets ----------
io.on('connection', (socket) => {
  const sess = socket.request.session;
  if (sess && sess.isMod) {
    socket.join('mod');
    socket.emit('modState', auction.modState());
  }

  const token = socket.handshake.auth && socket.handshake.auth.token;
  if (token) {
    const team = auction.teamByToken(token);
    if (team) {
      socket.data.teamId = team.id;
      socket.emit('me', { team });
    } else {
      socket.emit('kicked', { reason: 'Your team is no longer registered. Join again.' });
    }
  }

  socket.emit('state', auction.publicState());

  socket.on('bid', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    if (!socket.data.teamId) return reply({ ok: false, error: 'Join as a team first.' });
    try {
      const r = auction.placeBid(socket.data.teamId, payload && payload.amount);
      reply({ ok: true, amount: r.amount });
    } catch (e) {
      if (!(e instanceof AuctionError)) console.error(e);
      reply({ ok: false, error: e instanceof AuctionError ? e.message : 'Bid failed. Try again.' });
    }
  });

  socket.on('sync', () => {
    socket.emit('state', auction.publicState());
    if (socket.request.session && socket.request.session.isMod) socket.emit('modState', auction.modState());
  });
});

// ---------- start ----------
server.listen(PORT, '0.0.0.0', () => {
  const urls = baseUrls();
  console.log('\n  Culah IPL Auction is running\n');
  for (const u of urls) {
    console.log(`  Teams (phones):  ${u}/team`);
    console.log(`  Big screen:      ${u}/screen`);
    console.log(`  Moderator:       ${u}/moderator\n`);
  }
  console.log(`  On this laptop:  http://localhost:${PORT}/moderator`);
  console.log(`  Database:        ${DB_PATH}\n`);
});

function shutdown() {
  auction.shutdown();
  io.close();
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
