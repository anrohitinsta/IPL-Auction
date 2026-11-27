'use strict';

const XLSX = require('xlsx');
const { parseAmount } = require('./money');

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');

const ALIASES = {
  name: ['playername', 'name', 'player', 'playersname'],
  basePrice: ['baseprice', 'base', 'baseprices', 'reserveprice', 'price'],
  role: ['role', 'type', 'speciality', 'specialty', 'category'],
  country: ['teamcountry', 'countryteam', 'team', 'country', 'nationality', 'iplteam'],
};

function findColumns(row) {
  const cols = {};
  const cells = row.map(norm);
  for (const [key, names] of Object.entries(ALIASES)) {
    for (const n of names) {
      const i = cells.indexOf(n);
      if (i !== -1 && !Object.values(cols).includes(i)) { cols[key] = i; break; }
    }
  }
  return cols;
}

// Returns { players: [{name, basePrice, role, country}], errors: [string] }
function parsePlayersFile(buffer) {
  let wb;
  try {
    wb = XLSX.read(buffer, { type: 'buffer', raw: false, dense: true });
  } catch {
    return { players: [], errors: ['Could not read the file. Upload a .xlsx or .csv file.'] };
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return { players: [], errors: ['The file has no sheets.'] };
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true, blankrows: false });

  let headerIdx = -1;
  let cols = {};
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const c = findColumns(rows[i]);
    if (c.name !== undefined) { headerIdx = i; cols = c; break; }
  }
  if (headerIdx === -1) {
    return { players: [], errors: ['No "Player Name" column found. The first row should have headers: Player Name, Base Price, Role, Team/Country.'] };
  }

  const players = [];
  const errors = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const cell = (k) => (cols[k] === undefined ? '' : r[cols[k]]);
    if (r.every((v) => String(v).trim() === '')) continue;
    const rowNo = i + 1;
    const name = String(cell('name')).replace(/\s+/g, ' ').trim();
    if (!name) { errors.push(`Row ${rowNo}: Player Name is empty, row skipped.`); continue; }
    if (name.length > 60) { errors.push(`Row ${rowNo}: Player Name is longer than 60 characters, row skipped.`); continue; }
    const base = parseAmount(cell('basePrice'));
    if (Number.isNaN(base) || base < 0) {
      errors.push(`Row ${rowNo}: Base Price "${cell('basePrice')}" is not a valid amount, row skipped.`);
      continue;
    }
    players.push({
      name,
      basePrice: base,
      role: String(cell('role')).trim().slice(0, 40),
      country: String(cell('country')).trim().slice(0, 40),
    });
  }
  if (!players.length && !errors.length) errors.push('The file has headers but no player rows.');
  return { players, errors };
}

// Excel custom format that shows Indian digit grouping (1,50,00,000).
const INDIAN_FORMAT = '[>=10000000]##\\,##\\,##\\,##0;[>=100000]##\\,##\\,##0;##,##0';

const STATUS_LABEL ={ sold: 'SOLD', unsold: 'UNSOLD', skipped: 'SKIPPED', pending: 'NOT AUCTIONED' };

function buildResultsWorkbook(auction) {
  const players = auction.allPlayers();
  const teams = auction.teams();

  const pRows = [['#', 'Player', 'Role', 'Team/Country', 'Base Price (₹)', 'Status', 'Sold To', 'Price (₹)']];
  players.forEach((p, i) => {
    pRows.push([i + 1, p.name, p.role, p.country, p.base_price, STATUS_LABEL[p.status] || p.status,
      p.sold_to_name || '', p.sold_price ?? '']);
  });

  const byTeam = new Map(teams.map((t) => [t.id, []]));
  for (const p of players) if (p.sold_to && byTeam.has(p.sold_to)) byTeam.get(p.sold_to).push(p.name);

  const tRows = [['Team', 'Wallet (₹)', 'Spent (₹)', 'Remaining (₹)', 'Players Bought', 'Players']];
  for (const t of teams) {
    tRows.push([t.name, t.wallet, t.spent, t.balance, t.players, byTeam.get(t.id).join(', ')]);
  }

  const wb = XLSX.utils.book_new();
  const ps = XLSX.utils.aoa_to_sheet(pRows);
  ps['!cols'] = [{ wch: 5 }, { wch: 28 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 15 }, { wch: 22 }, { wch: 16 }];
  const ts = XLSX.utils.aoa_to_sheet(tRows);
  ts['!cols'] = [{ wch: 24 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 15 }, { wch: 60 }];
  for (const [sheet, numCols] of [[ps, [4, 7]], [ts, [1, 2, 3]]]) {
    const range = XLSX.utils.decode_range(sheet['!ref']);
    for (let r = 1; r <= range.e.r; r++) {
      for (const c of numCols) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })];
        if (cell && cell.t === 'n') cell.z = INDIAN_FORMAT;
      }
    }
  }
  XLSX.utils.book_append_sheet(wb, ps, 'Players');
  XLSX.utils.book_append_sheet(wb, ts, 'Teams');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { parsePlayersFile, buildResultsWorkbook };
