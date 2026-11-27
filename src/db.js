'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS teams (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
      token      TEXT NOT NULL UNIQUE,
      wallet     INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS players (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      position   INTEGER NOT NULL,
      name       TEXT NOT NULL,
      base_price INTEGER NOT NULL DEFAULT 0,
      role       TEXT NOT NULL DEFAULT '',
      country    TEXT NOT NULL DEFAULT '',
      status     TEXT NOT NULL DEFAULT 'pending'
    );
    CREATE TABLE IF NOT EXISTS bids (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      player_id  INTEGER NOT NULL,
      team_id    INTEGER NOT NULL,
      amount     INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      voided     INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sales (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      player_id  INTEGER NOT NULL,
      team_id    INTEGER NOT NULL,
      price      INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      undone     INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bids_player ON bids(player_id, voided);
    CREATE INDEX IF NOT EXISTS idx_sales_team ON sales(team_id, undone);
  `);
  return db;
}

module.exports = { openDb };
