INSERT INTO watchdog_state (id, first_tick_at, run_requested_at)
SELECT 1, requested_at, requested_at
FROM (SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS requested_at)
WHERE true
ON CONFLICT(id) DO UPDATE SET run_requested_at = excluded.run_requested_at
WHERE watchdog_state.run_requested_at IS NULL;
