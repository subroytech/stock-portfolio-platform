-- Contrarian Finder runs now record whether FMP fetches failed (2026-12-06 silent-failure fix):
-- a scan whose FMP calls timed out used to be saved as a normal run, with failed symbols
-- indistinguishable from "didn't pass the quality filter". status = 'Incomplete' once the
-- cumulative failed share of a run exceeds 10%; viewers' "last scan" and retention pruning only
-- consider 'Complete' runs. Existing rows backfill to 'Complete' via the column default.
ALTER TABLE tx_shared_contrarian_run ADD COLUMN status VARCHAR(12) NOT NULL DEFAULT 'Complete';
ALTER TABLE tx_shared_contrarian_run ADD COLUMN failed_count INT8 NOT NULL DEFAULT 0;
