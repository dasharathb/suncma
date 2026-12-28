# SunCMA

Cash desk app for a store with amusement machines: player wallets, win slips, split redemptions, drawer and period close, receipt scanning and bookkeeping. One React codebase runs in the browser, installs as a web app, and builds as Android and iOS apps.

## Run it

You need Node 24 and Docker (or your own PostgreSQL 16 or newer).

```sh
npm install
cp .env.example .env
npm run db:up       # PostgreSQL in Docker
npm run db:reset    # creates the tables and the demo store; erases what was there
npm run dev         # API on :3000, app on http://localhost:5173
```

Demo sign-in: `jd` / `suncma-demo`, PIN `2468` (manager). `sam` has the same password and PIN and is a cashier.

To run the built app and database together, with no dev server: `docker compose up --build`, then
`docker compose exec app node apps/api/dist/cli.js seed` for the demo data. It serves on http://localhost:3000.

### Set up a real store

Use an empty database, not the demo one.

```sh
npm run db:migrate
MANAGER_PASSWORD='…' MANAGER_PIN='….' npm run create-store -w @suncma/api -- \
  --name "Your Store" --username you --first-name First --last-name Last \
  --timezone America/New_York --machines "Atlas,Nova,Orbit"
```

### Put it online

[DEPLOY.md](DEPLOY.md) has the steps for Render, using the settings in `render.yaml`.

On any other host: put HTTPS in front, set your own database password, and back the database up.

## Android and iOS

```sh
npm run android -w @suncma/app   # needs Android Studio
npm run ios -w @suncma/app       # needs a Mac with Xcode
```

The installed app asks for the server address when signing in. It must be `https://`. Browsers also allow the live camera only on `https://` or `localhost`; uploading a photo works either way.
Installed apps share receipts and reports instead of printing, because they have no print dialog.

## Layout

| Folder            | What is in it                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`        | Node.js, Fastify, PostgreSQL. `src/ledger.ts` holds every write that moves money; `src/queries.ts` builds what screens show; `src/ocr.ts` and `src/receipt.ts` read receipts |
| `apps/app`        | React, Vite, TanStack Query, Capacitor (`android/`, `ios/`)                                                                                                                  |
| `packages/shared` | Request validation (zod), response types and money formatting used by both                                                                                                   |
| `e2e`             | Playwright tests that click through every flow                                                                                                                               |

## How the money works

These rules were worked out from the figures in the screen designs.

- **Drawer** = opening float + adjustments − in-store redemptions. Lottery, gift card and replay don't touch the drawer.
- **Liability** = money in player wallets + win slips nobody has claimed. "Previous" was won before this period, "current" during it. **Anticipated drawer** is the drawer minus both.
- **A debit uses the newest win first**, so a redemption shows up against the slip just handed over and that slip's machine.
- **Nothing is edited.** Mistakes are reversed with a new entry, and the database refuses changes to posted rows. A credit can only be reversed while none of it has been spent.
- **Posting twice is safe.** Each posting carries a key, so a retry after a dropped connection returns the first result.
- **A saved bookkeeping scan sets a machine's totals for the period** and replaces earlier scans of that machine. This assumes the master unit is cleared when a period closes. Dailies are kept as a separate report.
- **Report corrections stay in the report.** Managers can type over remote in, lottery, gift cards and replay. Wallets, the drawer and the dashboard don't change, and each correction is kept with who made it. A remote in linked to a machine becomes that machine's replay for the period, in place of the wallet's figure, because it is the same money.
- **PIN approval** is the signed-in person's own PIN. Five wrong tries lock it for five minutes. Debits and credits without a slip need it.
- **Managers only:** closing and opening periods, reversals, voiding slips, blocking cards.

## Tests

```sh
createdb suncma_test       # once; the tests erase this database
npm test                   # API, ledger rules and receipt reading
npm run build && npx playwright install chromium && npm run test:e2e
```

Set `TEST_DATABASE_URL` and `E2E_DATABASE_URL` if your test database is not `postgres://suncma:suncma@localhost:5432/suncma_test`.

## Not built yet

- Screens to manage staff accounts and rename machines.
- A sign-in for players. Their optional password is stored (hashed) but nothing uses it yet.
- Win slip photos are read on a best-effort basis, because there was no sample slip to tune against.
