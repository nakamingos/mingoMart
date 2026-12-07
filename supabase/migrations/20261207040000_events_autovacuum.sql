-- Keep events vacuumed as it grows. By default autovacuum waits for new rows equal to 20% of the
-- table (about 35,000 events), and until then Postgres can't tell which pages hold only settled
-- rows, so Recent Activity's index-only reads also read the table (2026-12-07: 5,000 table reads
-- for one window lookup before a manual vacuum, none after). Vacuum and analyze after 2% instead.

ALTER TABLE public.events SET (
  autovacuum_vacuum_insert_scale_factor = 0.02,
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.02
);
