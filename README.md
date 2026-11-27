# Culah IPL Auction

A live player auction for the Commerce Association, Culah. Teams bid from their phones, the moderator runs the auction from a laptop, and the big screen shows the live bid next to your PowerPoint of player faces.

| Page | Who uses it | URL |
|---|---|---|
| Team | Every team, on their phone | `http://<laptop-ip>:3000/team` |
| Big screen | Projector | `http://<laptop-ip>:3000/screen` |
| Moderator | You, on the laptop | `http://localhost:3000/moderator` |

When the server starts, it prints the exact addresses. The moderator page also shows a QR code that teams can scan to join.

## Run it (Windows)

1. Install **Node.js 20 or newer** from <https://nodejs.org> (LTS). It is already installed on this laptop.
2. Open PowerShell in this folder (`culah-ipl-auction`).
3. First time only:
   ```powershell
   npm install
   ```
4. Set the moderator login. Copy `.env.example` to `.env`, then fill in `MODERATOR_ID` and `MODERATOR_PASSWORD`. A `.env` with the Commerce Association login is already in this folder.
5. Start:
   ```powershell
   npm start
   ```
6. The first time, Windows Firewall asks about Node.js. Tick **Private networks** and click **Allow**, or phones won't be able to connect.

To stop the server, press `Ctrl + C`. If you start it again, the auction carries on exactly where it stopped.

## Network tips

- The laptop and every phone must be on the **same Wi-Fi**.
- College Wi-Fi often blocks phones from reaching each other ("client isolation"). If phones can't open the team page, turn on a **mobile hotspot** (from a phone or the laptop) and put everyone on it.
- If the laptop's IP changes (new network), restart the server and use the new address it prints.
- If the QR code points at the wrong address (e.g. the laptop has a VPN or several adapters), or you host the app at a public URL, set `PUBLIC_URL` in `.env` (for example `PUBLIC_URL=http://192.168.43.10:3000`) and restart. The QR code and printed links then use that address.

## Using it with your PowerPoint

- **Two screens (best):** run the PPT in Presenter view, and open `/screen` on the projector in a browser window. Press `F11` for fullscreen.
- **One projector:** switch the big screen to **Strip mode** (the moderator's "Screen" button). Then open `/screen` in a separate small browser window and drag it along the bottom of the slide. You can also open `/screen?mode=strip` to force strip mode in just that window.
- The PPT shows the faces and the app shows names and bids. Keep the slide order the same as your Excel order.

## Before the event

1. Log in at `/moderator`.
2. **Players:** upload your Excel file (`.xlsx` or `.csv`). The columns are **Player Name** (required), **Base Price**, **Role** and **Team/Country**. Base prices can be plain numbers (`20000000`) or words like `2 Cr` or `50 L`. Check the preview, then click **Confirm & import**. Players are auctioned in the same order as the file. `players.xlsx` in this folder is a 10-player sample (`npm run sample` recreates it).
3. **Wallets:** set the default wallet before teams join. To give everyone a new amount later, click **Apply to all**. Use **Edit** on a team to change one team's wallet or remaining balance.
4. **Settings:** bid timer (seconds), minimum increment, and whether a new bid restarts the timer.
5. Show the QR code. Teams scan it and type their team name. When every team has joined, tick **Lock new team registrations**.

## Running a player

1. **Start bidding.** The timer starts, and phones can bid.
2. Teams type an amount, or tap **Min bid** / **+1 step** / **+5 steps**, then tap **BID**.
   The server rejects bids that are below base price, below current + increment, more than the team's wallet, from the team already winning, or sent after bidding closes.
3. Bidding closes when the timer runs out or you click **Stop bidding**.
4. Click **Confirm sale** to sell to the highest bidder. Only the winning team's wallet is charged. If nobody bid, or you don't want to sell, click **Mark unsold**.
5. Click **Next player**.

Other controls:
- **Pause/Resume** freezes the timer, and bids are blocked while paused.
- **Skip player** moves on without selling.
- **Undo last sale** refunds the team and puts that player back on the block.
- **Reset**, at the bottom, needs you to type `RESET`.

Keyboard shortcuts on the moderator page: `S` start, `X` stop, `C` confirm, `N` next.

**Export results (.xlsx)** downloads a Players sheet (sold/unsold, team, price) and a Teams sheet (wallet, spent, remaining, players bought).

## If something goes wrong

- **A phone refreshes, or the battery dies:** reopen `/team` on the same phone and it rejoins the same team automatically.
- **The laptop or server restarts:** run `npm start` again. Teams, wallets, sales and the current bid are all saved in `data/auction.db`. If bidding was open, it continues with the remaining time, or shows as closed if the time ran out. You'll need to log in to the moderator page again.
- **Start from scratch:** use Reset on the moderator page. Or stop the server and delete the `data` folder.

## Test

```powershell
npm run simulate
```

This starts a separate test server with a throwaway database (your real data is never touched). It runs a 3-team auction and prints PASS/FAIL for each check: login, upload order, live bids reaching every client within 1 second, bid rejections, wallet deduction, undo, timer close, kill-and-restart recovery, and the Excel export.

## Files

```
server.js              Express + Socket.IO server, routes, moderator auth
src/auction.js         Auction engine: rules, timer, wallets (all checks run here)
src/db.js              SQLite schema
src/excel.js           Excel/CSV import and results export
src/money.js           ₹ formatting and "2 Cr" / "50 L" parsing
public/team.html       Phone page        (public/js/team.js)
public/screen.html     Big screen        (public/js/screen.js)
public/moderator.html  Moderator page    (public/js/moderator.js)
scripts/simulate.js    End-to-end test
scripts/make-sample.js Creates players.xlsx
```
