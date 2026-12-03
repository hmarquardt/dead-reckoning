-- Phase 5.2 (cont.): probe detail needed to judge the two collection strategies.
-- `shape` records the response envelope of the candidate method verbatim (keys only),
-- because an unsupported method and an empty result are otherwise indistinguishable.
-- `pages` records how many signature pages were needed to cross the probe window.

ALTER TABLE indep_coverage_probes ADD COLUMN shape TEXT NOT NULL DEFAULT '';
ALTER TABLE indep_coverage_probes ADD COLUMN pages INTEGER NOT NULL DEFAULT 0;
ALTER TABLE indep_coverage_probes ADD COLUMN scanned INTEGER NOT NULL DEFAULT 0;
