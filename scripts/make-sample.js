'use strict';
// Writes players.xlsx (10 sample players) next to package.json.
const path = require('path');
const XLSX = require('xlsx');

const rows = [
  ['Player Name', 'Base Price', 'Role', 'Team/Country'],
  ['Virat Kohli', 20000000, 'Batter', 'India'],
  ['Jasprit Bumrah', 20000000, 'Bowler', 'India'],
  ['Rashid Khan', 15000000, 'Bowler', 'Afghanistan'],
  ['Jos Buttler', 15000000, 'Wicket-keeper', 'England'],
  ['Hardik Pandya', 15000000, 'All-rounder', 'India'],
  ['Pat Cummins', 10000000, 'Bowler', 'Australia'],
  ['Shubman Gill', 10000000, 'Batter', 'India'],
  ['Andre Russell', 7500000, 'All-rounder', 'West Indies'],
  ['Kuldeep Yadav', 5000000, 'Bowler', 'India'],
  ['Tilak Varma', 3000000, 'Batter', 'India'],
];

const ws = XLSX.utils.aoa_to_sheet(rows);
ws['!cols'] = [{ wch: 22 }, { wch: 14 }, { wch: 16 }, { wch: 16 }];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, 'Players');
const out = path.join(__dirname, '..', 'players.xlsx');
XLSX.writeFile(wb, out);
console.log('Wrote', out);
