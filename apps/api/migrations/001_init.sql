-- All money is integer cents. Balances and drawer totals are derived from, or checked against, the ledger.

CREATE TABLE stores (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL,
  receipt_name  text NOT NULL,
  timezone      text NOT NULL DEFAULT 'America/New_York',
  currency      text NOT NULL DEFAULT 'USD',
  is_demo       boolean NOT NULL DEFAULT false,
  next_receipt  integer NOT NULL DEFAULT 1,
  next_card     integer NOT NULL DEFAULT 1001
);

CREATE TABLE staff (
  id               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id         integer NOT NULL REFERENCES stores,
  username         text NOT NULL UNIQUE,
  first_name       text NOT NULL,
  last_name        text NOT NULL,
  role             text NOT NULL CHECK (role IN ('cashier', 'manager')),
  password_hash    text NOT NULL,
  pin_hash         text NOT NULL,
  pin_failures     integer NOT NULL DEFAULT 0,
  pin_locked_until timestamptz,
  active           boolean NOT NULL DEFAULT true
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  staff_id   integer NOT NULL REFERENCES staff,
  expires_at timestamptz NOT NULL
);

CREATE TABLE periods (
  id                       integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id                 integer NOT NULL REFERENCES stores,
  number                   integer NOT NULL,
  opened_at                timestamptz NOT NULL,
  opened_by                integer NOT NULL REFERENCES staff,
  opening_float_cents      integer NOT NULL CHECK (opening_float_cents >= 0),
  closed_at                timestamptz,
  closed_by                integer REFERENCES staff,
  -- Snapshot taken at close
  expected_cents           integer,
  counted_cents            integer CHECK (counted_cents >= 0),
  previous_liability_cents integer,
  current_liability_cents  integer,
  close_note               text,
  UNIQUE (store_id, number),
  CHECK ((closed_at IS NULL) = (counted_cents IS NULL))
);
CREATE UNIQUE INDEX one_open_period_per_store ON periods (store_id) WHERE closed_at IS NULL;

CREATE TABLE players (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id      integer NOT NULL REFERENCES stores,
  card_number   text NOT NULL,
  first_name    text NOT NULL,
  last_name     text NOT NULL,
  phone         text NOT NULL,          -- digits only
  email         text,
  password_hash text,
  photo         text,                   -- small data: URL
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  balance_cents integer NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, card_number),
  UNIQUE (store_id, phone)
);

CREATE TABLE machines (
  id                   integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id             integer NOT NULL REFERENCES stores,
  number               integer NOT NULL,
  name                 text NOT NULL,
  checked_in           boolean NOT NULL DEFAULT false,
  checked_in_player_id integer REFERENCES players,   -- null while checked in means a guest
  checked_in_at        timestamptz,
  UNIQUE (store_id, number)
);

CREATE TABLE win_slips (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id     integer NOT NULL REFERENCES stores,
  period_id    integer NOT NULL REFERENCES periods,
  machine_id   integer NOT NULL REFERENCES machines,
  slip_number  text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  status       text NOT NULL DEFAULT 'unassigned' CHECK (status IN ('unassigned', 'credited', 'voided')),
  player_id    integer REFERENCES players,
  void_reason  text,
  scanned_at   timestamptz NOT NULL,
  scanned_by   integer NOT NULL REFERENCES staff,
  CHECK ((status = 'credited') = (player_id IS NOT NULL))
);
-- A voided slip number may be entered again.
CREATE UNIQUE INDEX one_live_slip_per_number ON win_slips (store_id, slip_number) WHERE status <> 'voided';
CREATE INDEX ON win_slips (period_id);

CREATE TABLE wallet_transactions (
  id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id            integer NOT NULL REFERENCES stores,
  period_id           integer NOT NULL REFERENCES periods,
  receipt_no          integer NOT NULL,
  player_id           integer NOT NULL REFERENCES players,
  kind                text NOT NULL CHECK (kind IN ('credit', 'debit', 'reversal')),
  source              text CHECK (source IN ('win_slip', 'promotion', 'correction')),
  amount_cents        integer NOT NULL CHECK (amount_cents <> 0),   -- signed effect on the wallet
  balance_after_cents integer NOT NULL CHECK (balance_after_cents >= 0),
  slip_id             integer REFERENCES win_slips,
  reverses_id         integer UNIQUE REFERENCES wallet_transactions, -- a transaction reverses at most once
  note                text,
  created_by          integer NOT NULL REFERENCES staff,
  pin_approved        boolean NOT NULL DEFAULT false,
  idempotency_key     uuid NOT NULL,
  created_at          timestamptz NOT NULL,
  UNIQUE (store_id, receipt_no),
  UNIQUE (store_id, idempotency_key),
  CHECK ((kind = 'credit') = (source IS NOT NULL)),
  CHECK ((kind = 'reversal') = (reverses_id IS NOT NULL)),
  CHECK (kind <> 'credit' OR amount_cents > 0),
  CHECK (kind <> 'debit' OR amount_cents < 0)
);
CREATE INDEX ON wallet_transactions (player_id, id DESC);
CREATE INDEX ON wallet_transactions (period_id);
CREATE INDEX ON wallet_transactions (slip_id);

-- Which credit each cent of a debit was drawn from, and what it was redeemed as.
-- This is what lets reports attribute redemptions to a slip and its machine.
-- Reversing a debit writes the same rows back with negative amounts.
CREATE TABLE redemption_allocations (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tx_id        integer NOT NULL REFERENCES wallet_transactions,
  credit_tx_id integer NOT NULL REFERENCES wallet_transactions,
  category     text NOT NULL CHECK (category IN ('lottery', 'gift_card', 'in_store', 'replay', 'credit_reversal')),
  amount_cents integer NOT NULL CHECK (amount_cents <> 0)
);
CREATE INDEX ON redemption_allocations (tx_id);
CREATE INDEX ON redemption_allocations (credit_tx_id);

CREATE TABLE drawer_adjustments (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id        integer NOT NULL REFERENCES stores,
  period_id       integer NOT NULL REFERENCES periods,
  receipt_no      integer NOT NULL,
  amount_cents    integer NOT NULL CHECK (amount_cents <> 0),
  reason          text NOT NULL,
  created_by      integer NOT NULL REFERENCES staff,
  idempotency_key uuid NOT NULL,
  created_at      timestamptz NOT NULL,
  UNIQUE (store_id, idempotency_key)
);
CREATE INDEX ON drawer_adjustments (period_id);

CREATE TABLE scans (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id    integer NOT NULL REFERENCES stores,
  period_id   integer REFERENCES periods,
  reference   text,
  kind        text NOT NULL CHECK (kind IN ('bookkeeping', 'dailies')),
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'saved')),
  reported_at timestamptz,
  detected    jsonb NOT NULL,           -- what OCR read, kept for audit
  image       bytea,
  image_type  text,
  created_by  integer NOT NULL REFERENCES staff,
  created_at  timestamptz NOT NULL
);
CREATE INDEX ON scans (period_id) WHERE status = 'saved';

CREATE TABLE machine_readings (
  scan_id          integer NOT NULL REFERENCES scans ON DELETE CASCADE,
  machine_id       integer NOT NULL REFERENCES machines,
  cash_in_cents    integer NOT NULL DEFAULT 0 CHECK (cash_in_cents >= 0),
  match_cents      integer NOT NULL DEFAULT 0 CHECK (match_cents >= 0),
  remote_in_cents  integer NOT NULL DEFAULT 0 CHECK (remote_in_cents >= 0),
  total_out_cents  integer NOT NULL DEFAULT 0 CHECK (total_out_cents >= 0),
  remote_out_cents integer NOT NULL DEFAULT 0 CHECK (remote_out_cents >= 0),
  PRIMARY KEY (scan_id, machine_id)
);

-- The ledger is append-only: corrections are new rows, never edits.
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER wallet_transactions_append_only BEFORE UPDATE OR DELETE ON wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER redemption_allocations_append_only BEFORE UPDATE OR DELETE ON redemption_allocations
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER drawer_adjustments_append_only BEFORE UPDATE OR DELETE ON drawer_adjustments
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- What is left of every wallet credit. origin_period is the period the money was won in,
-- which for a win slip is when it was scanned, not when it was credited.
CREATE VIEW credit_lots AS
SELECT t.id AS credit_tx_id, t.store_id, t.player_id, t.slip_id, t.created_at,
       COALESCE(s.period_id, t.period_id) AS origin_period_id,
       s.machine_id,
       t.amount_cents,
       t.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM redemption_allocations a
                                  WHERE a.credit_tx_id = t.id), 0)::integer AS remaining_cents
FROM wallet_transactions t
LEFT JOIN win_slips s ON s.id = t.slip_id
WHERE t.kind = 'credit';

-- Everything the store still owes: wallet money plus slips not yet assigned to a player.
CREATE VIEW outstanding AS
SELECT store_id, origin_period_id AS period_id, machine_id, slip_id, remaining_cents AS amount_cents
FROM credit_lots WHERE remaining_cents > 0
UNION ALL
SELECT store_id, period_id, machine_id, id, amount_cents
FROM win_slips WHERE status = 'unassigned';
