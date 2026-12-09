-- The points in users came from the old EtherPhunks-era Points contract (0x24d6…6cfd). Mingo Mart's
-- own Points contract (0x2Acc…50A6, deployed 2026-12-05) started from zero, and none of these
-- holders have points on it (all 509 read on-chain 2026-12-09). Start the leaderboard from zero:
-- the indexer sets a user's points to the new contract's value whenever it awards them some.
-- The old numbers are kept outside the database, in
-- supabase/remote_backup/2026-12-09-etherphunks-points/ (users-points.csv, undo.sql).

UPDATE public.users SET points = 0 WHERE points > 0;

-- Only holders with points: an empty leaderboard hides the menu's leaderboard button
CREATE OR REPLACE FUNCTION public.fetch_leaderboard()
 RETURNS TABLE(address text, points bigint, sales bigint)
 LANGUAGE plpgsql
AS $function$
BEGIN
    RETURN QUERY
    SELECT u.address, u.points, COUNT(e.from) as sales
    FROM users u
    LEFT JOIN events e ON u.address = e.from AND e.type = 'HashBought'
    WHERE u.points > 0
    GROUP BY u.address
    ORDER BY u.points DESC
    LIMIT 20;
END;
$function$;
