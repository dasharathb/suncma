-- Corrections typed into a report. They change that report only: wallets, slips and the drawer keep what the ledger says.
-- Each row adds to (or takes from) a figure, so what is posted afterwards still counts.
CREATE TABLE report_edits (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id       integer NOT NULL REFERENCES stores,
  period_id      integer NOT NULL REFERENCES periods,
  kind           text NOT NULL CHECK (kind IN ('bookkeeping', 'dailies')),
  machine_id     integer NOT NULL REFERENCES machines,
  -- 'linked_replay' is money played on for_machine_id by remote in. It stands in for the ledger's replay figure of machine_id.
  field          text NOT NULL CHECK (field IN ('remote_in', 'lottery', 'gift_card', 'replay', 'linked_replay')),
  for_machine_id integer REFERENCES machines,
  amount_cents   integer NOT NULL CHECK (amount_cents <> 0),
  at             timestamptz NOT NULL, -- where it falls in the report's time range
  created_by     integer NOT NULL REFERENCES staff,
  created_at     timestamptz NOT NULL,
  CHECK ((field = 'linked_replay') = (for_machine_id IS NOT NULL))
);
CREATE INDEX ON report_edits (store_id, at);
CREATE TRIGGER report_edits_append_only BEFORE UPDATE OR DELETE ON report_edits
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
