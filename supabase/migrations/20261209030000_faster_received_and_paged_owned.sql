-- Big wallets (shitcorn.eth: 2,262 Scribed Bricks) timed out on prod and were cut at the API's
-- 2,000 rows (supabase/config.toml api.max_rows).
-- 1. ethscription_received_at(_sepolia): one lookup per event type on the type-first index instead
--    of walking all of an item's events: 70 ms instead of 1.1 s for those 2,262 (warm, prod). Same
--    results as in 20261209000000_owned_across_collections.sql.
-- 2. The owned and wallet functions order their rows, so the site can fetch them 2,000 at a time.
--    Otherwise as in 20261209000000.

CREATE OR REPLACE FUNCTION public.ethscription_received_at(hash_id text, address text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    -- The newest of one lookup per event type on events (type, "hashId", "blockTimestamp" DESC).
    -- Only a transfer can be a withdrawal: one out of an escrow contract back to whoever deposited it.
    SELECT GREATEST(
        (SELECT e."blockTimestamp" FROM public.events e
         WHERE e.type = 'created' AND e."hashId" = ethscription_received_at.hash_id
           AND e."to" = ethscription_received_at.address
         ORDER BY e."blockTimestamp" DESC LIMIT 1),
        (SELECT e."blockTimestamp" FROM public.events e
         WHERE e.type = 'HashBought' AND e."hashId" = ethscription_received_at.hash_id
           AND e."to" = ethscription_received_at.address
         ORDER BY e."blockTimestamp" DESC LIMIT 1),
        (SELECT e."blockTimestamp" FROM public.events e
         WHERE e.type = 'wrapped' AND e."hashId" = ethscription_received_at.hash_id
           AND e."to" = ethscription_received_at.address
         ORDER BY e."blockTimestamp" DESC LIMIT 1),
        (SELECT e."blockTimestamp" FROM public.events e
         WHERE e.type = 'transfer' AND e."hashId" = ethscription_received_at.hash_id
           AND e."to" = ethscription_received_at.address
           AND NOT EXISTS (
             SELECT 1 FROM public.escrow_contracts c
             WHERE c.address = e."from"
               -- (qualified: escrow_contracts has an address column too)
               AND ethscription_received_at.address = (
                 SELECT d."from" FROM public.events d
                 WHERE d.type = 'transfer' AND d."hashId" = e."hashId" AND d."to" = e."from"
                   AND d."blockTimestamp" <= e."blockTimestamp" AND d."txId" <> e."txId"
                 ORDER BY d."blockTimestamp" DESC
                 LIMIT 1
               )
           )
         ORDER BY e."blockTimestamp" DESC LIMIT 1)
    );
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_received_at_sepolia(hash_id text, address text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    -- The newest of one lookup per event type on events (type, "hashId", "blockTimestamp" DESC).
    -- Only a transfer can be a withdrawal: one out of an escrow contract back to whoever deposited it.
    SELECT GREATEST(
        (SELECT e."blockTimestamp" FROM public.events_sepolia e
         WHERE e.type = 'created' AND e."hashId" = ethscription_received_at_sepolia.hash_id
           AND e."to" = ethscription_received_at_sepolia.address
         ORDER BY e."blockTimestamp" DESC LIMIT 1),
        (SELECT e."blockTimestamp" FROM public.events_sepolia e
         WHERE e.type = 'HashBought' AND e."hashId" = ethscription_received_at_sepolia.hash_id
           AND e."to" = ethscription_received_at_sepolia.address
         ORDER BY e."blockTimestamp" DESC LIMIT 1),
        (SELECT e."blockTimestamp" FROM public.events_sepolia e
         WHERE e.type = 'wrapped' AND e."hashId" = ethscription_received_at_sepolia.hash_id
           AND e."to" = ethscription_received_at_sepolia.address
         ORDER BY e."blockTimestamp" DESC LIMIT 1),
        (SELECT e."blockTimestamp" FROM public.events_sepolia e
         WHERE e.type = 'transfer' AND e."hashId" = ethscription_received_at_sepolia.hash_id
           AND e."to" = ethscription_received_at_sepolia.address
           AND NOT EXISTS (
             SELECT 1 FROM public.escrow_contracts_sepolia c
             WHERE c.address = e."from"
               -- (qualified: escrow_contracts has an address column too)
               AND ethscription_received_at_sepolia.address = (
                 SELECT d."from" FROM public.events_sepolia d
                 WHERE d.type = 'transfer' AND d."hashId" = e."hashId" AND d."to" = e."from"
                   AND d."blockTimestamp" <= e."blockTimestamp" AND d."txId" <> e."txId"
                 ORDER BY d."blockTimestamp" DESC
                 LIMIT 1
               )
           )
         ORDER BY e."blockTimestamp" DESC LIMIT 1)
    );
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_owned_with_listings_and_bids(address text, collection_slug text DEFAULT 'ethereum-phunks'::text)
 RETURNS TABLE(ethscription json)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT json_build_object(
        'ethscription', json_strip_nulls(json_build_object(
            'hashId', p."hashId",
            'tokenId', p."tokenId",
            'owner', p.owner,
            'prevOwner', p."prevOwner",
            'slug', p.slug,
            'sha', p.sha,
            'createdAt', p."createdAt"
        )),
        'escrow', CASE WHEN c.address IS NOT NULL THEN json_build_object('venue', c.venue, 'address', c.address) END,
        'receivedAt', public.ethscription_received_at(p."hashId", fetch_ethscriptions_owned_with_listings_and_bids.address),
        'cost', public.ethscription_cost(p."hashId", fetch_ethscriptions_owned_with_listings_and_bids.address),
        'lastSale', public.ethscription_last_sale(p."hashId"),
        'wrap', CASE WHEN w."hashId" IS NOT NULL THEN json_build_object(
            'venue', w."wrapperVenue",
            'owner', w."wrappedOwner",
            'vaultAddress', w."vaultAddress",
            'tokenId', w."wrapperTokenId",
            'bundleSize', public.wrapped_bundle_size(w."wrapperContract", w."wrapperTokenId")
        ) END,
        'listing', (
            SELECT json_agg(json_strip_nulls(json_build_object(
                'createdAt', l."createdAt",
                'minValue', l."minValue",
                'venue', l.venue
            )))
            FROM public.listings l
            WHERE l."hashId" = p."hashId"
              AND l."toAddress" = '0x0000000000000000000000000000000000000000'
              AND (
                (l.venue = c.venue AND l."listedBy" = p."prevOwner")
                OR (w."hashId" IS NOT NULL AND l.venue = 'opensea' AND l."listedBy" = w."wrappedOwner")
              )
        ),
        'auction', (
            SELECT json_build_object(
            'auctionId', au."auctionId",
            'prevOwner', au."prevOwner",
            'amount', au.amount,
            'startTime', au."startTime",
            'endTime', au."endTime",
            'bidder', au.bidder,
            'settled', au.settled,
            'duration', au.duration,
            'minBidIncrementPercentage', au."minBidIncrementPercentage",
            'timeBuffer', au."timeBuffer",
            'reservePrice', au."reservePrice"
        )
            FROM public.auctions au
            WHERE au."hashId" = p."hashId" AND au."prevOwner" = p."prevOwner" AND au.settled = false
              AND c.venue = 'mingomart-auction'
            ORDER BY au."auctionId" DESC
            LIMIT 1
        )
    )
    FROM public.ethscriptions p
    LEFT JOIN public.escrow_contracts c ON c.address = p.owner
    -- Wrapped (e.g. in an Emblem vault) while the item is still at its vault's address
    LEFT JOIN public.wrapped_ethscriptions w
      ON w."hashId" = p."hashId" AND w.active AND w."vaultAddress" = p.owner
    WHERE p.slug = collection_slug
      AND (
        (p.owner = fetch_ethscriptions_owned_with_listings_and_bids.address AND c.address IS NULL AND w."hashId" IS NULL)
        -- A wrapped item belongs to whoever holds the wrapper
        OR (w."wrappedOwner" = fetch_ethscriptions_owned_with_listings_and_bids.address)
        OR (c.address IS NOT NULL AND p."prevOwner" = fetch_ethscriptions_owned_with_listings_and_bids.address)
      )
    -- A stable order, so the rows can be fetched in pages
    ORDER BY p."hashId";
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_owned_with_listings_and_bids_sepolia(address text, collection_slug text DEFAULT 'ethereum-phunks'::text)
 RETURNS TABLE(ethscription json)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT json_build_object(
        'ethscription', json_strip_nulls(json_build_object(
            'hashId', p."hashId",
            'tokenId', p."tokenId",
            'owner', p.owner,
            'prevOwner', p."prevOwner",
            'slug', p.slug,
            'sha', p.sha,
            'createdAt', p."createdAt"
        )),
        'escrow', CASE WHEN c.address IS NOT NULL THEN json_build_object('venue', c.venue, 'address', c.address) END,
        'receivedAt', public.ethscription_received_at_sepolia(p."hashId", fetch_ethscriptions_owned_with_listings_and_bids_sepolia.address),
        'cost', public.ethscription_cost_sepolia(p."hashId", fetch_ethscriptions_owned_with_listings_and_bids_sepolia.address),
        'lastSale', public.ethscription_last_sale_sepolia(p."hashId"),
        'wrap', CASE WHEN w."hashId" IS NOT NULL THEN json_build_object(
            'venue', w."wrapperVenue",
            'owner', w."wrappedOwner",
            'vaultAddress', w."vaultAddress",
            'tokenId', w."wrapperTokenId",
            'bundleSize', public.wrapped_bundle_size_sepolia(w."wrapperContract", w."wrapperTokenId")
        ) END,
        'listing', (
            SELECT json_agg(json_strip_nulls(json_build_object(
                'createdAt', l."createdAt",
                'minValue', l."minValue",
                'venue', l.venue
            )))
            FROM public.listings_sepolia l
            WHERE l."hashId" = p."hashId"
              AND l."toAddress" = '0x0000000000000000000000000000000000000000'
              AND (
                (l.venue = c.venue AND l."listedBy" = p."prevOwner")
                OR (w."hashId" IS NOT NULL AND l.venue = 'opensea' AND l."listedBy" = w."wrappedOwner")
              )
        ),
        'auction', (
            SELECT json_build_object(
            'auctionId', au."auctionId",
            'prevOwner', au."prevOwner",
            'amount', au.amount,
            'startTime', au."startTime",
            'endTime', au."endTime",
            'bidder', au.bidder,
            'settled', au.settled,
            'duration', au.duration,
            'minBidIncrementPercentage', au."minBidIncrementPercentage",
            'timeBuffer', au."timeBuffer",
            'reservePrice', au."reservePrice"
        )
            FROM public.auctions_sepolia au
            WHERE au."hashId" = p."hashId" AND au."prevOwner" = p."prevOwner" AND au.settled = false
              AND c.venue = 'mingomart-auction'
            ORDER BY au."auctionId" DESC
            LIMIT 1
        )
    )
    FROM public.ethscriptions_sepolia p
    LEFT JOIN public.escrow_contracts_sepolia c ON c.address = p.owner
    -- Wrapped (e.g. in an Emblem vault) while the item is still at its vault's address
    LEFT JOIN public.wrapped_ethscriptions_sepolia w
      ON w."hashId" = p."hashId" AND w.active AND w."vaultAddress" = p.owner
    WHERE p.slug = collection_slug
      AND (
        (p.owner = fetch_ethscriptions_owned_with_listings_and_bids_sepolia.address AND c.address IS NULL AND w."hashId" IS NULL)
        -- A wrapped item belongs to whoever holds the wrapper
        OR (w."wrappedOwner" = fetch_ethscriptions_owned_with_listings_and_bids_sepolia.address)
        OR (c.address IS NOT NULL AND p."prevOwner" = fetch_ethscriptions_owned_with_listings_and_bids_sepolia.address)
        OR (p.owner = '0x1565f60d2469f18bbcc96b2c29220412f2fe98bd' AND p."prevOwner" = fetch_ethscriptions_owned_with_listings_and_bids_sepolia.address)
      )
    -- A stable order, so the rows can be fetched in pages
    ORDER BY p."hashId";
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_owned_all_collections(address text)
 RETURNS TABLE(ethscription json)
 LANGUAGE sql
 STABLE
AS $function$
    -- Each collection's floor (wei), for the Lowest/Highest Floor sorts: its For Sale grid's lowest
    -- price, Mingo Mart's listings and the other markets' it can buy from (BUYABLE_VENUES, as in
    -- fetch_ethscriptions_with_listings_and_bids)
    WITH floors AS (
        SELECT p.slug, min(l."minValue"::numeric)::text AS floor
        FROM public.listings l
        JOIN public.ethscriptions p ON p."hashId" = l."hashId"
        LEFT JOIN public.escrow_contracts e ON e.address = p.owner AND e.venue = l.venue
        WHERE l."toAddress" = '0x0000000000000000000000000000000000000000'
          AND l."minValue"::numeric > 0
          AND (
            l.venue = 'mingomart-market'
            OR (l.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
                AND e.address IS NOT NULL AND l."listedBy" = p."prevOwner")
          )
        GROUP BY p.slug
    )
    SELECT (f.ethscription::jsonb || jsonb_build_object('collectionFloor', fl.floor))::json
    FROM public.collections c
    LEFT JOIN floors fl ON fl.slug = c.slug
    CROSS JOIN LATERAL public.fetch_ethscriptions_owned_with_listings_and_bids(
        fetch_ethscriptions_owned_all_collections.address, c.slug
    ) f
    WHERE c.active
    -- A stable order, so the rows can be fetched in pages
    ORDER BY c.slug, f.ethscription -> 'ethscription' ->> 'hashId';
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_owned_all_collections_sepolia(address text)
 RETURNS TABLE(ethscription json)
 LANGUAGE sql
 STABLE
AS $function$
    -- Each collection's floor (wei), for the Lowest/Highest Floor sorts: its For Sale grid's lowest
    -- price, Mingo Mart's listings and the other markets' it can buy from (BUYABLE_VENUES, as in
    -- fetch_ethscriptions_with_listings_and_bids_sepolia)
    WITH floors AS (
        SELECT p.slug, min(l."minValue"::numeric)::text AS floor
        FROM public.listings_sepolia l
        JOIN public.ethscriptions_sepolia p ON p."hashId" = l."hashId"
        LEFT JOIN public.escrow_contracts_sepolia e ON e.address = p.owner AND e.venue = l.venue
        WHERE l."toAddress" = '0x0000000000000000000000000000000000000000'
          AND l."minValue"::numeric > 0
          AND (
            l.venue = 'mingomart-market'
            OR (l.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
                AND e.address IS NOT NULL AND l."listedBy" = p."prevOwner")
          )
        GROUP BY p.slug
    )
    SELECT (f.ethscription::jsonb || jsonb_build_object('collectionFloor', fl.floor))::json
    FROM public.collections_sepolia c
    LEFT JOIN floors fl ON fl.slug = c.slug
    CROSS JOIN LATERAL public.fetch_ethscriptions_owned_with_listings_and_bids_sepolia(
        fetch_ethscriptions_owned_all_collections_sepolia.address, c.slug
    ) f
    WHERE c.active
    -- A stable order, so the rows can be fetched in pages
    ORDER BY c.slug, f.ethscription -> 'ethscription' ->> 'hashId';
$function$;
