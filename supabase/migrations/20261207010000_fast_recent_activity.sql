-- Recent Activity (fetch_events) fast for every collection.
--
-- It joined every event to its item to find one collection's newest events, and as a plain SQL
-- function was planned once for all collections: for a small collection (24px has 6 events) it
-- scanned all 170,000 events and hit the 3-second limit for site requests (12 s when run alone);
-- busy collections with a filter, such as Nakamingos' sales, took 2-3 s. Now it looks in the
-- newest 5000 events first and goes item by item when the collection doesn't have enough there
-- (see the function's comment).
--
-- events(_sepolia)_type_recent_idx: the newest events of one type, for the filtered feeds.

CREATE INDEX IF NOT EXISTS events_type_recent_idx ON public.events (type, "blockTimestamp" DESC)
  WHERE type <> 'HashNoLongerForSale' AND "to" <> '' AND "from" <> '';
CREATE INDEX IF NOT EXISTS events_sepolia_type_recent_idx ON public.events_sepolia (type, "blockTimestamp" DESC)
  WHERE type <> 'HashNoLongerForSale' AND "to" <> '' AND "from" <> '';

CREATE OR REPLACE FUNCTION public.fetch_events(p_limit integer, p_type text DEFAULT NULL::text, p_collection_slug text DEFAULT 'ethereum-phunks'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text)
 LANGUAGE plpgsql
 STABLE
AS $function$
-- Recent Activity, newest first. Within a block, the later transaction first; within a
-- transaction, item by item (one transaction can buy several), each item's transfer before its
-- sale, so read oldest to newest it's bought, then transferred.
--
-- Events don't carry their collection, so one query can't be fast for every collection: a busy
-- collection's newest events are found by scanning everyone's newest events, a small (or rarely
-- active) one's by going through its items. So: look in the newest 5000 events (of the type),
-- ties at the edge included; if the collection has enough there, answer from them, otherwise go
-- item by item. Queries are built per call (EXECUTE) so they're planned for this collection.
DECLARE
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_type_filter text := CASE WHEN p_type IS NULL THEN '' ELSE ' AND e.type = $1' END;
    v_cutoff timestamp with time zone;
    v_found integer;
BEGIN
    IF v_needed = 0 THEN
        RETURN;
    END IF;

    EXECUTE format($q$
        SELECT e."blockTimestamp"
        FROM public.events e
        WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
        ORDER BY e."blockTimestamp" DESC
        OFFSET $2 LIMIT 1
    $q$, v_type_filter)
    INTO v_cutoff
    USING p_type, 5000 - 1;

    IF v_cutoff IS NOT NULL THEN
        EXECUTE format($q$
            SELECT count(*)
            FROM public.events e
            INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
            WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
              AND e."blockTimestamp" >= $3
              AND eg.slug = $2
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
        $q$, v_type_filter)
        INTO v_found
        USING p_type, p_collection_slug, v_cutoff;
    END IF;

    IF v_cutoff IS NULL OR v_found >= v_needed THEN
        -- From the newest events (all of them, when there are fewer than the window)
        RETURN QUERY EXECUTE format($q$
            SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId"
            FROM public.events e
            INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
            WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
              AND e."blockTimestamp" >= COALESCE($3, '-infinity'::timestamp with time zone)
              AND eg.slug = $2
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT $4 OFFSET $5
        $q$, v_type_filter)
        USING p_type, p_collection_slug, v_cutoff, p_limit, p_offset;
    ELSE
        -- Item by item: each item's newest events, then the newest of those
        RETURN QUERY EXECUTE format($q$
            SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId"
            FROM public.ethscriptions eg
            CROSS JOIN LATERAL (
                SELECT e."hashId", e."from", e."to", e."blockTimestamp", e."txIndex", e.type, e.value, e.venue, e."txHash", e."txId"
                FROM public.events e
                WHERE e."hashId" = eg."hashId"
                  AND e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''%s
                  AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
                ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, (e.type = 'HashBought') ASC, e."txId" ASC
                LIMIT $3
            ) e
            WHERE eg.slug = $2
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT $4 OFFSET $5
        $q$, v_type_filter)
        USING p_type, p_collection_slug, v_needed, p_limit, p_offset;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_events_sepolia(p_limit integer, p_type text DEFAULT NULL::text, p_collection_slug text DEFAULT 'ethereum-phunks'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text)
 LANGUAGE plpgsql
 STABLE
AS $function$
-- Recent Activity, newest first. Within a block, the later transaction first; within a
-- transaction, item by item (one transaction can buy several), each item's transfer before its
-- sale, so read oldest to newest it's bought, then transferred.
--
-- Events don't carry their collection, so one query can't be fast for every collection: a busy
-- collection's newest events are found by scanning everyone's newest events, a small (or rarely
-- active) one's by going through its items. So: look in the newest 5000 events (of the type),
-- ties at the edge included; if the collection has enough there, answer from them, otherwise go
-- item by item. Queries are built per call (EXECUTE) so they're planned for this collection.
DECLARE
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_type_filter text := CASE WHEN p_type IS NULL THEN '' ELSE ' AND e.type = $1' END;
    v_cutoff timestamp with time zone;
    v_found integer;
BEGIN
    IF v_needed = 0 THEN
        RETURN;
    END IF;

    EXECUTE format($q$
        SELECT e."blockTimestamp"
        FROM public.events_sepolia e
        WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''
          AND e."to" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'
          AND e."from" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'%s
        ORDER BY e."blockTimestamp" DESC
        OFFSET $2 LIMIT 1
    $q$, v_type_filter)
    INTO v_cutoff
    USING p_type, 5000 - 1;

    IF v_cutoff IS NOT NULL THEN
        EXECUTE format($q$
            SELECT count(*)
            FROM public.events_sepolia e
            INNER JOIN public.ethscriptions_sepolia eg ON e."hashId" = eg."hashId"
            WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''
          AND e."to" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'
          AND e."from" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'%s
              AND e."blockTimestamp" >= $3
              AND eg.slug = $2
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts_sepolia c WHERE c.address = e."to")
        $q$, v_type_filter)
        INTO v_found
        USING p_type, p_collection_slug, v_cutoff;
    END IF;

    IF v_cutoff IS NULL OR v_found >= v_needed THEN
        -- From the newest events (all of them, when there are fewer than the window)
        RETURN QUERY EXECUTE format($q$
            SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId"
            FROM public.events_sepolia e
            INNER JOIN public.ethscriptions_sepolia eg ON e."hashId" = eg."hashId"
            WHERE e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''
          AND e."to" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'
          AND e."from" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'%s
              AND e."blockTimestamp" >= COALESCE($3, '-infinity'::timestamp with time zone)
              AND eg.slug = $2
              AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts_sepolia c WHERE c.address = e."to")
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT $4 OFFSET $5
        $q$, v_type_filter)
        USING p_type, p_collection_slug, v_cutoff, p_limit, p_offset;
    ELSE
        -- Item by item: each item's newest events, then the newest of those
        RETURN QUERY EXECUTE format($q$
            SELECT e."hashId", e."from", e."to", eg."tokenId", e."blockTimestamp", e.type, e.value, e.venue, eg.slug, eg.sha, e."txHash", e."txId"
            FROM public.ethscriptions_sepolia eg
            CROSS JOIN LATERAL (
                SELECT e."hashId", e."from", e."to", e."blockTimestamp", e."txIndex", e.type, e.value, e.venue, e."txHash", e."txId"
                FROM public.events_sepolia e
                WHERE e."hashId" = eg."hashId"
                  AND e.type <> 'HashNoLongerForSale'
          AND e."to" <> ''
          AND e."from" <> ''
          AND e."to" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'
          AND e."from" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'%s
                  AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts_sepolia c WHERE c.address = e."to")
                ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, (e.type = 'HashBought') ASC, e."txId" ASC
                LIMIT $3
            ) e
            WHERE eg.slug = $2
            ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
            LIMIT $4 OFFSET $5
        $q$, v_type_filter)
        USING p_type, p_collection_slug, v_needed, p_limit, p_offset;
    END IF;
END;
$function$;
