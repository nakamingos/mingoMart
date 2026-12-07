-- Lighter Recent Activity requests when the database is cold. Prod's database has little memory, so a request
-- often finds its data pushed out and pays for every page it reads; switching collections showed
-- Recent Activity loading for seconds.
--
-- fetch_events(_sepolia): collections of up to 2000 items go straight to item by item; bigger ones
-- look in the newest 500 events before 5,000 (it always read 5,000).

CREATE OR REPLACE FUNCTION public.fetch_events(p_limit integer, p_type text DEFAULT NULL::text, p_collection_slug text DEFAULT 'ethereum-phunks'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text)
 LANGUAGE plpgsql
 STABLE
AS $function$
-- Recent Activity, newest first. Within a block, the later transaction first; within a
-- transaction, item by item (one transaction can buy several), each item's transfer before its
-- sale, so read oldest to newest it's bought, then transferred.
--
-- Events don't carry their collection, so it reads as little as it can (the database has little
-- memory, and every page it reads cold costs time):
-- - a collection of up to 2000 items goes item by item (24px: 6 lookups);
-- - a bigger one looks in the newest 500 events (of the type), then 5,000, ties at the edge
--   included, and answers from there if the collection has enough;
-- - otherwise item by item.
-- Queries are built per call (EXECUTE) so they're planned for this collection.
DECLARE
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_type_filter text := CASE WHEN p_type IS NULL THEN '' ELSE ' AND e.type = $1' END;
    v_items bigint;
    v_window integer;
    v_cutoff timestamp with time zone;
    v_found integer;
BEGIN
    IF v_needed = 0 THEN
        RETURN;
    END IF;

    SELECT NULLIF(c.supply, 0) INTO v_items FROM public.collections c WHERE c.slug = p_collection_slug;

    IF v_items IS NULL OR v_items > 2000 THEN
        FOREACH v_window IN ARRAY ARRAY[500, 5000] LOOP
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
            USING p_type, v_window - 1;

            IF v_cutoff IS NULL THEN
                -- Fewer events than the window: answer from all of them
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
                USING p_type, p_collection_slug, NULL::timestamp with time zone, p_limit, p_offset;
                RETURN;
            END IF;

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

            IF v_found >= v_needed THEN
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
                RETURN;
            END IF;
        END LOOP;
    END IF;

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
-- Events don't carry their collection, so it reads as little as it can (the database has little
-- memory, and every page it reads cold costs time):
-- - a collection of up to 2000 items goes item by item (24px: 6 lookups);
-- - a bigger one looks in the newest 500 events (of the type), then 5,000, ties at the edge
--   included, and answers from there if the collection has enough;
-- - otherwise item by item.
-- Queries are built per call (EXECUTE) so they're planned for this collection.
DECLARE
    v_needed integer := GREATEST(COALESCE(p_offset, 0), 0) + GREATEST(COALESCE(p_limit, 0), 0);
    v_type_filter text := CASE WHEN p_type IS NULL THEN '' ELSE ' AND e.type = $1' END;
    v_items bigint;
    v_window integer;
    v_cutoff timestamp with time zone;
    v_found integer;
BEGIN
    IF v_needed = 0 THEN
        RETURN;
    END IF;

    SELECT NULLIF(c.supply, 0) INTO v_items FROM public.collections_sepolia c WHERE c.slug = p_collection_slug;

    IF v_items IS NULL OR v_items > 2000 THEN
        FOREACH v_window IN ARRAY ARRAY[500, 5000] LOOP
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
            USING p_type, v_window - 1;

            IF v_cutoff IS NULL THEN
                -- Fewer events than the window: answer from all of them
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
                USING p_type, p_collection_slug, NULL::timestamp with time zone, p_limit, p_offset;
                RETURN;
            END IF;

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

            IF v_found >= v_needed THEN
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
                RETURN;
            END IF;
        END LOOP;
    END IF;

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
END;
$function$;
