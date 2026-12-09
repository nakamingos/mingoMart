-- The wallet page (/<address or ENS>): everything an address owns across the site's active
-- collections, mixed together; and more sorts on every grid they make sense for.
--
-- 1. Per item lookups, each one probe of events ("hashId", "blockTimestamp" DESC) or
--    (type, "hashId", "blockTimestamp" DESC):
--    - ethscription_received_at: when an address last got an item (minted, transferred, bought or
--      wrapped to it). Withdrawing it from a market doesn't count; depositing it doesn't either (it
--      isn't sent to the owner), so a listed item keeps the time its owner got it.
--    - ethscription_cost: what an address last paid for an item (its last purchase of it).
--    - ethscription_last_sale, ethscription_last_sold_at: the item's last sale (to anyone): its
--      price, its time.
--    - ethscription_last_transferred_at: the last time it changed hands.
-- 2. fetch_ethscriptions_owned_with_listings_and_bids: 'receivedAt', 'cost', 'lastSale', and the
--    item's 'createdAt'. Otherwise as in 20261206200000_external_prices_wrapped_items_and_bundles.sql.
-- 3. fetch_ethscriptions_with_listings_and_bids (For Sale, Auctions): 'lastSale', 'lastSoldAt',
--    'lastTransferredAt' and 'createdAt'.
--    Otherwise as in 20261208060000_for_sale_includes_floored.sql.
-- 4. fetch_all_with_pagination (All, sorted here): sorts 'recently-created', 'oldest',
--    'last-sale-high', 'last-sale-low', 'recently-sold' and 'recently-transferred'. Price sorts and
--    'recently-listed' include other markets' prices (the externalListing shown, now a lateral join
--    so it can be sorted on), and every sort puts missing values last. Otherwise as in
--    20261206230000_rarity_ranks.sql.
-- 5. fetch_ethscriptions_owned_all_collections: the wallet page. Each collection's rows are exactly
--    its Owned grid's, so the two always agree, plus 'collectionFloor' for its Lowest and Highest
--    Floor sorts.
-- All with _sepolia twins.

CREATE OR REPLACE FUNCTION public.ethscription_received_at(hash_id text, address text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e."blockTimestamp"
    FROM public.events e
    WHERE e."hashId" = ethscription_received_at.hash_id
      AND e."to" = ethscription_received_at.address
      AND e.type IN ('created', 'transfer', 'HashBought', 'wrapped')
      -- Withdrawing it from a market (or from an auction that didn't sell) isn't receiving it: a
      -- transfer out of an escrow contract back to whoever deposited it
      AND NOT EXISTS (
        SELECT 1 FROM public.escrow_contracts c
        WHERE c.address = e."from"
          -- (qualified: escrow_contracts has an address column too)
          AND ethscription_received_at.address = (
            SELECT d."from" FROM public.events d
            WHERE d."hashId" = ethscription_received_at.hash_id AND d."to" = e."from" AND d.type = 'transfer'
              AND d."blockTimestamp" <= e."blockTimestamp" AND d."txId" <> e."txId"
            ORDER BY d."blockTimestamp" DESC
            LIMIT 1
          )
      )
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_received_at_sepolia(hash_id text, address text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e."blockTimestamp"
    FROM public.events_sepolia e
    WHERE e."hashId" = ethscription_received_at_sepolia.hash_id
      AND e."to" = ethscription_received_at_sepolia.address
      AND e.type IN ('created', 'transfer', 'HashBought', 'wrapped')
      -- Withdrawing it from a market (or from an auction that didn't sell) isn't receiving it: a
      -- transfer out of an escrow contract back to whoever deposited it
      AND NOT EXISTS (
        SELECT 1 FROM public.escrow_contracts_sepolia c
        WHERE c.address = e."from"
          -- (qualified: escrow_contracts has an address column too)
          AND ethscription_received_at_sepolia.address = (
            SELECT d."from" FROM public.events_sepolia d
            WHERE d."hashId" = ethscription_received_at_sepolia.hash_id AND d."to" = e."from" AND d.type = 'transfer'
              AND d."blockTimestamp" <= e."blockTimestamp" AND d."txId" <> e."txId"
            ORDER BY d."blockTimestamp" DESC
            LIMIT 1
          )
      )
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_cost(hash_id text, address text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e.value
    FROM public.events e
    WHERE e.type = 'HashBought'
      AND e."hashId" = ethscription_cost.hash_id
      AND e."to" = ethscription_cost.address
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_last_sale(hash_id text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e.value
    FROM public.events e
    WHERE e.type = 'HashBought'
      AND e."hashId" = ethscription_last_sale.hash_id
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_cost_sepolia(hash_id text, address text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e.value
    FROM public.events_sepolia e
    WHERE e.type = 'HashBought'
      AND e."hashId" = ethscription_cost_sepolia.hash_id
      AND e."to" = ethscription_cost_sepolia.address
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_last_sale_sepolia(hash_id text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e.value
    FROM public.events_sepolia e
    WHERE e.type = 'HashBought'
      AND e."hashId" = ethscription_last_sale_sepolia.hash_id
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_last_sold_at(hash_id text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e."blockTimestamp"
    FROM public.events e
    WHERE e.type = 'HashBought'
      AND e."hashId" = ethscription_last_sold_at.hash_id
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

-- The last time it changed hands (any transfer, including into and out of markets)
CREATE OR REPLACE FUNCTION public.ethscription_last_transferred_at(hash_id text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e."blockTimestamp"
    FROM public.events e
    WHERE e.type IN ('transfer', 'HashBought')
      AND e."hashId" = ethscription_last_transferred_at.hash_id
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.ethscription_last_sold_at_sepolia(hash_id text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e."blockTimestamp"
    FROM public.events_sepolia e
    WHERE e.type = 'HashBought'
      AND e."hashId" = ethscription_last_sold_at_sepolia.hash_id
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
$function$;

-- The last time it changed hands (any transfer, including into and out of markets)
CREATE OR REPLACE FUNCTION public.ethscription_last_transferred_at_sepolia(hash_id text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
AS $function$
    SELECT e."blockTimestamp"
    FROM public.events_sepolia e
    WHERE e.type IN ('transfer', 'HashBought')
      AND e."hashId" = ethscription_last_transferred_at_sepolia.hash_id
    ORDER BY e."blockTimestamp" DESC
    LIMIT 1;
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
      );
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
      );
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_with_listings_and_bids(collection_slug text DEFAULT 'ethereum-phunks'::text)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$
BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'ethscription', json_strip_nulls(json_build_object(
            'hashId', p."hashId",
            'tokenId', p."tokenId",
            'slug', p."slug",
            'sha', p.sha,
            'owner', p.owner,
            'prevOwner', p."prevOwner",
            'createdAt', p."createdAt"
        )),
        'lastSale', public.ethscription_last_sale(p."hashId"),
        'lastSoldAt', public.ethscription_last_sold_at(p."hashId"),
        'lastTransferredAt', public.ethscription_last_transferred_at(p."hashId"),
        'listing', json_agg(json_strip_nulls(json_build_object(
            'createdAt', l."createdAt",
            'minValue', l."minValue",
            'listedBy', l."listedBy"
        ))) FILTER (WHERE l."hashId" IS NOT NULL),
        'bid', json_agg(json_strip_nulls(json_build_object(
            'createdAt', b."createdAt",
            'value', b.value,
            'fromAddress', b."fromAddress"
        ))) FILTER (WHERE b."hashId" IS NOT NULL),
        'auction', json_agg(json_strip_nulls(json_build_object(
            'auctionId', a."auctionId",
            'createdAt', a."createdAt",
            'prevOwner', a."prevOwner",
            'amount', a.amount,
            'startTime', a."startTime",
            'endTime', a."endTime",
            'bidder', a.bidder,
            'settled', a.settled,
            'duration', a.duration,
            'minBidIncrementPercentage', a."minBidIncrementPercentage",
            'timeBuffer', a."timeBuffer",
            'reservePrice', a."reservePrice"
        ))) FILTER (WHERE a."hashId" IS NOT NULL),
        'externalListing', (
            SELECT json_build_object(
                'venue', x.venue,
                'minValue', x."minValue",
                'listedBy', x."listedBy",
                'createdAt', x."createdAt"
            )
            FROM public.listings x
            JOIN public.escrow_contracts c ON c.address = p.owner AND c.venue = x.venue
            WHERE x."hashId" = p."hashId"
              AND x."listedBy" = p."prevOwner"
              AND x."toAddress" = '0x0000000000000000000000000000000000000000'
              AND x.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
            LIMIT 1
        )
    )
    FROM public.ethscriptions p
    LEFT JOIN public.listings l ON p."hashId" = l."hashId" AND l."toAddress" = '0x0000000000000000000000000000000000000000' AND l.venue = 'mingomart-market'
    LEFT JOIN public.bids b ON p."hashId" = b."hashId"
    LEFT JOIN public.auctions a ON p."hashId" = a."hashId" AND a."settled" = false
    WHERE
        p."slug" = collection_slug
        AND (EXISTS (SELECT 1 FROM public.listings l2 WHERE l2."hashId" = p."hashId" AND l2."toAddress" = '0x0000000000000000000000000000000000000000' AND l2.venue = 'mingomart-market')
             OR EXISTS (SELECT 1 FROM public.bids b2 WHERE b2."hashId" = p."hashId")
             OR EXISTS (SELECT 1 FROM public.auctions a2 WHERE a2."hashId" = p."hashId" AND a2."settled" = false)
             OR EXISTS (
                SELECT 1 FROM public.listings x2
                JOIN public.escrow_contracts c2 ON c2.address = p.owner AND c2.venue = x2.venue
                WHERE x2."hashId" = p."hashId"
                  AND x2."listedBy" = p."prevOwner"
                  AND x2."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND x2.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
             ))
    GROUP BY p."hashId";
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_ethscriptions_with_listings_and_bids_sepolia(collection_slug text DEFAULT 'ethereum-phunks'::text)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$
BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'ethscription', json_strip_nulls(json_build_object(
            'hashId', p."hashId",
            'tokenId', p."tokenId",
            'slug', p."slug",
            'sha', p.sha,
            'owner', p.owner,
            'prevOwner', p."prevOwner",
            'createdAt', p."createdAt"
        )),
        'lastSale', public.ethscription_last_sale_sepolia(p."hashId"),
        'lastSoldAt', public.ethscription_last_sold_at_sepolia(p."hashId"),
        'lastTransferredAt', public.ethscription_last_transferred_at_sepolia(p."hashId"),
        'listing', json_agg(json_strip_nulls(json_build_object(
            'createdAt', l."createdAt",
            'minValue', l."minValue",
            'listedBy', l."listedBy"
        ))) FILTER (WHERE l."hashId" IS NOT NULL),
        'bid', json_agg(json_strip_nulls(json_build_object(
            'createdAt', b."createdAt",
            'value', b.value,
            'fromAddress', b."fromAddress"
        ))) FILTER (WHERE b."hashId" IS NOT NULL),
        'auction', json_agg(json_strip_nulls(json_build_object(
            'auctionId', a."auctionId",
            'createdAt', a."createdAt",
            'prevOwner', a."prevOwner",
            'amount', a.amount,
            'startTime', a."startTime",
            'endTime', a."endTime",
            'bidder', a.bidder,
            'settled', a.settled,
            'duration', a.duration,
            'minBidIncrementPercentage', a."minBidIncrementPercentage",
            'timeBuffer', a."timeBuffer",
            'reservePrice', a."reservePrice"
        ))) FILTER (WHERE a."hashId" IS NOT NULL),
        'externalListing', (
            SELECT json_build_object(
                'venue', x.venue,
                'minValue', x."minValue",
                'listedBy', x."listedBy",
                'createdAt', x."createdAt"
            )
            FROM public.listings_sepolia x
            JOIN public.escrow_contracts_sepolia c ON c.address = p.owner AND c.venue = x.venue
            WHERE x."hashId" = p."hashId"
              AND x."listedBy" = p."prevOwner"
              AND x."toAddress" = '0x0000000000000000000000000000000000000000'
              AND x.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
            LIMIT 1
        )
    )
    FROM public.ethscriptions_sepolia p
    LEFT JOIN public.listings_sepolia l ON p."hashId" = l."hashId" AND l."toAddress" = '0x0000000000000000000000000000000000000000' AND l.venue = 'mingomart-market'
    LEFT JOIN public.bids_sepolia b ON p."hashId" = b."hashId"
    LEFT JOIN public.auctions_sepolia a ON p."hashId" = a."hashId" AND a."settled" = false
    WHERE
        p."slug" = collection_slug
        AND (EXISTS (SELECT 1 FROM public.listings_sepolia l2 WHERE l2."hashId" = p."hashId" AND l2."toAddress" = '0x0000000000000000000000000000000000000000' AND l2.venue = 'mingomart-market')
             OR EXISTS (SELECT 1 FROM public.bids_sepolia b2 WHERE b2."hashId" = p."hashId")
             OR EXISTS (SELECT 1 FROM public.auctions_sepolia a2 WHERE a2."hashId" = p."hashId" AND a2."settled" = false)
             OR EXISTS (
                SELECT 1 FROM public.listings_sepolia x2
                JOIN public.escrow_contracts_sepolia c2 ON c2.address = p.owner AND c2.venue = x2.venue
                WHERE x2."hashId" = p."hashId"
                  AND x2."listedBy" = p."prevOwner"
                  AND x2."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND x2.venue = ANY(ARRAY['etherphunks-market', 'floored-market'])  -- BUYABLE_VENUES
             ))
    GROUP BY p."hashId";
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_all_with_pagination(p_slug text, p_from_num integer, p_to_num integer, p_filters jsonb, p_sort_by text DEFAULT 'id'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
    result_json JSONB;
    total_count INTEGER;
    filter_count INTEGER;
    trait_count_filter TEXT;
    has_trait_count_filter BOOLEAN;
    collection_trait_exclusions TEXT[];
BEGIN
    SELECT ARRAY(
        SELECT jsonb_array_elements_text(c."ignoredTraitFiltersForCounts")
    )
    INTO collection_trait_exclusions
    FROM collections c
    WHERE c.slug = p_slug;

    SELECT p_filters ->> 'trait_count' INTO trait_count_filter;
    has_trait_count_filter := trait_count_filter IS NOT NULL;

    SELECT COUNT(*)
    INTO filter_count
    FROM jsonb_each(COALESCE(p_filters, '{}'::jsonb))
    WHERE key != 'trait_count';

    SELECT COUNT(*)
    INTO total_count
    FROM ethscriptions e
    LEFT JOIN attributes a ON e.sha = a.sha
    WHERE e.slug = p_slug
    AND (filter_count = 0 OR public.attributes_match_trait_filters(a.values, p_filters))
    AND (
        NOT has_trait_count_filter OR
        CASE
            WHEN trait_count_filter LIKE '%-%' AND trait_count_filter ~ '^[0-9]+-[0-9]+$' THEN
                (
                    SELECT COALESCE(SUM(
                        CASE
                            WHEN jsonb_typeof(a.values -> k) = 'array'
                            THEN jsonb_array_length(a.values -> k)
                            ELSE 1
                        END
                    ), 0)
                    FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                    WHERE k <> ALL(collection_trait_exclusions)
                ) BETWEEN
                    split_part(trait_count_filter, '-', 1)::INTEGER AND
                    split_part(trait_count_filter, '-', 2)::INTEGER
            ELSE
                (
                    SELECT COALESCE(SUM(
                        CASE
                            WHEN jsonb_typeof(a.values -> k) = 'array'
                            THEN jsonb_array_length(a.values -> k)
                            ELSE 1
                        END
                    ), 0)
                    FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                    WHERE k <> ALL(collection_trait_exclusions)
                ) = trait_count_filter::INTEGER
        END
    );

    SELECT
        jsonb_build_object(
            'data', COALESCE(jsonb_agg(t.*), '[]'::jsonb),
            'total_count', total_count
        )
    INTO result_json
    FROM (
        SELECT
            e."tokenId",
            e.slug,
            e."hashId",
            e.sha,
            CASE
                WHEN l."hashId" IS NOT NULL THEN
                    jsonb_build_object(
                        'listed', l.listed,
                        'toAddress', l."toAddress",
                        'minValue', l."minValue",
                        'listedBy', l."listedBy",
                        'txHash', l."txHash",
                        'l2', l.l2,
                        'createdAt', l."createdAt"
                    )
                ELSE NULL
            END as listing,
            (
                SELECT jsonb_build_object(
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
                WHERE au."hashId" = e."hashId" AND au."prevOwner" = e."prevOwner" AND au.settled = false
                ORDER BY au."auctionId" DESC
                LIMIT 1
            ) as auction,
            xl.listing as "externalListing"
        FROM ethscriptions e
        LEFT JOIN attributes a ON e.sha = a.sha
        LEFT JOIN listings l ON e."hashId" = l."hashId" AND l.venue = 'mingomart-market'
        -- The item's price at another market: the one holding it in escrow for prevOwner, or
        -- OpenSea for a wrapped item still in its vault, listed by whoever holds the wrapper.
        -- bundleSize: how many items that OpenSea listing sells together (a vault can hold several).
        LEFT JOIN LATERAL (
                SELECT jsonb_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', CASE WHEN x.venue = 'opensea'
                        THEN public.wrapped_bundle_size(wx."wrapperContract", wx."wrapperTokenId") END
                ) AS listing
                FROM public.listings x
                LEFT JOIN LATERAL (
                    SELECT w."wrapperContract", w."wrapperTokenId", w."wrappedOwner"
                    FROM public.wrapped_ethscriptions w
                    WHERE w."hashId" = e."hashId" AND w.active AND w."vaultAddress" = e.owner
                    LIMIT 1
                ) wx ON true
                WHERE x."hashId" = e."hashId"
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND (
                    (
                        x."listedBy" = e."prevOwner"
                        AND x.venue = (
                            SELECT c.venue FROM public.escrow_contracts c
                            WHERE c.address = e.owner AND c.venue NOT IN ('mingomart-market', 'mingomart-auction')
                        )
                    )
                    OR (x.venue = 'opensea' AND x."listedBy" = wx."wrappedOwner")
                  )
                LIMIT 1
        ) xl ON true
        -- For the sorts that need them (looked up only for those): the last sale, the last time it
        -- changed hands
        LEFT JOIN LATERAL (
            SELECT ev.value::numeric AS value, ev."blockTimestamp" AS at
            FROM public.events ev
            WHERE p_sort_by IN ('last-sale-high', 'last-sale-low', 'recently-sold')
              AND ev.type = 'HashBought' AND ev."hashId" = e."hashId"
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) sale ON true
        LEFT JOIN LATERAL (
            SELECT ev."blockTimestamp" AS at
            FROM public.events ev
            WHERE p_sort_by = 'recently-transferred'
              AND ev."hashId" = e."hashId" AND ev.type IN ('transfer', 'HashBought')
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) moved ON true
        WHERE e.slug = p_slug
        AND (filter_count = 0 OR public.attributes_match_trait_filters(a.values, p_filters))
        AND (
            NOT has_trait_count_filter OR
            CASE
                WHEN trait_count_filter LIKE '%-%' AND trait_count_filter ~ '^[0-9]+-[0-9]+$' THEN
                    (
                        SELECT COALESCE(SUM(
                            CASE
                                WHEN jsonb_typeof(a.values -> k) = 'array'
                                THEN jsonb_array_length(a.values -> k)
                                ELSE 1
                            END
                        ), 0)
                        FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                        WHERE k <> ALL(collection_trait_exclusions)
                    ) BETWEEN
                        split_part(trait_count_filter, '-', 1)::INTEGER AND
                        split_part(trait_count_filter, '-', 2)::INTEGER
                ELSE
                    (
                        SELECT COALESCE(SUM(
                            CASE
                                WHEN jsonb_typeof(a.values -> k) = 'array'
                                THEN jsonb_array_length(a.values -> k)
                                ELSE 1
                            END
                        ), 0)
                        FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                        WHERE k <> ALL(collection_trait_exclusions)
                    ) = trait_count_filter::INTEGER
            END
        )
        -- Missing values (unlisted, never sold) last; ties by token ID
        ORDER BY
            CASE
                WHEN p_sort_by = 'price-low' THEN NULLIF(COALESCE(l."minValue", xl.listing ->> 'minValue')::numeric, 0)
                WHEN p_sort_by = 'price-high' THEN -NULLIF(COALESCE(l."minValue", xl.listing ->> 'minValue')::numeric, 0)
                WHEN p_sort_by = 'rank-low' THEN -COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), 999999)
                WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", (xl.listing ->> 'createdAt')::timestamptz))
                WHEN p_sort_by = 'recently-created' THEN -EXTRACT(EPOCH FROM e."createdAt")
                WHEN p_sort_by = 'oldest' THEN EXTRACT(EPOCH FROM e."createdAt")
                WHEN p_sort_by = 'last-sale-high' THEN -NULLIF(sale.value, 0)
                WHEN p_sort_by = 'last-sale-low' THEN NULLIF(sale.value, 0)
                WHEN p_sort_by = 'recently-sold' THEN -EXTRACT(EPOCH FROM sale.at)
                WHEN p_sort_by = 'recently-transferred' THEN -EXTRACT(EPOCH FROM moved.at)
                ELSE e."tokenId"::numeric
            END NULLS LAST,
            e."tokenId"
        LIMIT p_to_num - p_from_num + 1
        OFFSET p_from_num
    ) t;

    RETURN result_json;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_all_with_pagination_sepolia(p_slug text, p_from_num integer, p_to_num integer, p_filters jsonb, p_sort_by text DEFAULT 'id'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
    result_json JSONB;
    total_count INTEGER;
    filter_count INTEGER;
    trait_count_filter TEXT;
    has_trait_count_filter BOOLEAN;
    collection_trait_exclusions TEXT[];
BEGIN
    SELECT ARRAY(
        SELECT jsonb_array_elements_text(c."ignoredTraitFiltersForCounts")
    )
    INTO collection_trait_exclusions
    FROM collections_sepolia c
    WHERE c.slug = p_slug;

    SELECT p_filters ->> 'trait_count' INTO trait_count_filter;
    has_trait_count_filter := trait_count_filter IS NOT NULL;

    SELECT COUNT(*)
    INTO filter_count
    FROM jsonb_each(COALESCE(p_filters, '{}'::jsonb))
    WHERE key != 'trait_count';

    SELECT COUNT(*)
    INTO total_count
    FROM ethscriptions_sepolia e
    LEFT JOIN attributes a ON e.sha = a.sha
    WHERE e.slug = p_slug
    AND (filter_count = 0 OR public.attributes_match_trait_filters(a.values, p_filters))
    AND (
        NOT has_trait_count_filter OR
        CASE
            WHEN trait_count_filter LIKE '%-%' AND trait_count_filter ~ '^[0-9]+-[0-9]+$' THEN
                (
                    SELECT COALESCE(SUM(
                        CASE
                            WHEN jsonb_typeof(a.values -> k) = 'array'
                            THEN jsonb_array_length(a.values -> k)
                            ELSE 1
                        END
                    ), 0)
                    FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                    WHERE k <> ALL(collection_trait_exclusions)
                ) BETWEEN
                    split_part(trait_count_filter, '-', 1)::INTEGER AND
                    split_part(trait_count_filter, '-', 2)::INTEGER
            ELSE
                (
                    SELECT COALESCE(SUM(
                        CASE
                            WHEN jsonb_typeof(a.values -> k) = 'array'
                            THEN jsonb_array_length(a.values -> k)
                            ELSE 1
                        END
                    ), 0)
                    FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                    WHERE k <> ALL(collection_trait_exclusions)
                ) = trait_count_filter::INTEGER
        END
    );

    SELECT
        jsonb_build_object(
            'data', COALESCE(jsonb_agg(t.*), '[]'::jsonb),
            'total_count', total_count
        )
    INTO result_json
    FROM (
        SELECT
            e."tokenId",
            e.slug,
            e."hashId",
            e.sha,
            CASE
                WHEN l."hashId" IS NOT NULL THEN
                    jsonb_build_object(
                        'listed', l.listed,
                        'toAddress', l."toAddress",
                        'minValue', l."minValue",
                        'listedBy', l."listedBy",
                        'txHash', l."txHash",
                        'l2', l.l2,
                        'createdAt', l."createdAt"
                    )
                ELSE NULL
            END as listing,
            (
                SELECT jsonb_build_object(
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
                WHERE au."hashId" = e."hashId" AND au."prevOwner" = e."prevOwner" AND au.settled = false
                ORDER BY au."auctionId" DESC
                LIMIT 1
            ) as auction,
            xl.listing as "externalListing"
        FROM ethscriptions_sepolia e
        LEFT JOIN attributes a ON e.sha = a.sha
        LEFT JOIN listings_sepolia l ON e."hashId" = l."hashId" AND l.venue = 'mingomart-market'
        -- The item's price at another market: the one holding it in escrow for prevOwner, or
        -- OpenSea for a wrapped item still in its vault, listed by whoever holds the wrapper.
        -- bundleSize: how many items that OpenSea listing sells together (a vault can hold several).
        LEFT JOIN LATERAL (
                SELECT jsonb_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', CASE WHEN x.venue = 'opensea'
                        THEN public.wrapped_bundle_size_sepolia(wx."wrapperContract", wx."wrapperTokenId") END
                ) AS listing
                FROM public.listings_sepolia x
                LEFT JOIN LATERAL (
                    SELECT w."wrapperContract", w."wrapperTokenId", w."wrappedOwner"
                    FROM public.wrapped_ethscriptions_sepolia w
                    WHERE w."hashId" = e."hashId" AND w.active AND w."vaultAddress" = e.owner
                    LIMIT 1
                ) wx ON true
                WHERE x."hashId" = e."hashId"
                  AND x."toAddress" = '0x0000000000000000000000000000000000000000'
                  AND (
                    (
                        x."listedBy" = e."prevOwner"
                        AND x.venue = (
                            SELECT c.venue FROM public.escrow_contracts_sepolia c
                            WHERE c.address = e.owner AND c.venue NOT IN ('mingomart-market', 'mingomart-auction')
                        )
                    )
                    OR (x.venue = 'opensea' AND x."listedBy" = wx."wrappedOwner")
                  )
                LIMIT 1
        ) xl ON true
        -- For the sorts that need them (looked up only for those): the last sale, the last time it
        -- changed hands
        LEFT JOIN LATERAL (
            SELECT ev.value::numeric AS value, ev."blockTimestamp" AS at
            FROM public.events_sepolia ev
            WHERE p_sort_by IN ('last-sale-high', 'last-sale-low', 'recently-sold')
              AND ev.type = 'HashBought' AND ev."hashId" = e."hashId"
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) sale ON true
        LEFT JOIN LATERAL (
            SELECT ev."blockTimestamp" AS at
            FROM public.events_sepolia ev
            WHERE p_sort_by = 'recently-transferred'
              AND ev."hashId" = e."hashId" AND ev.type IN ('transfer', 'HashBought')
            ORDER BY ev."blockTimestamp" DESC
            LIMIT 1
        ) moved ON true
        WHERE e.slug = p_slug
        AND (filter_count = 0 OR public.attributes_match_trait_filters(a.values, p_filters))
        AND (
            NOT has_trait_count_filter OR
            CASE
                WHEN trait_count_filter LIKE '%-%' AND trait_count_filter ~ '^[0-9]+-[0-9]+$' THEN
                    (
                        SELECT COALESCE(SUM(
                            CASE
                                WHEN jsonb_typeof(a.values -> k) = 'array'
                                THEN jsonb_array_length(a.values -> k)
                                ELSE 1
                            END
                        ), 0)
                        FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                        WHERE k <> ALL(collection_trait_exclusions)
                    ) BETWEEN
                        split_part(trait_count_filter, '-', 1)::INTEGER AND
                        split_part(trait_count_filter, '-', 2)::INTEGER
                ELSE
                    (
                        SELECT COALESCE(SUM(
                            CASE
                                WHEN jsonb_typeof(a.values -> k) = 'array'
                                THEN jsonb_array_length(a.values -> k)
                                ELSE 1
                            END
                        ), 0)
                        FROM jsonb_object_keys(COALESCE(a.values, '{}'::jsonb)) k
                        WHERE k <> ALL(collection_trait_exclusions)
                    ) = trait_count_filter::INTEGER
            END
        )
        -- Missing values (unlisted, never sold) last; ties by token ID
        ORDER BY
            CASE
                WHEN p_sort_by = 'price-low' THEN NULLIF(COALESCE(l."minValue", xl.listing ->> 'minValue')::numeric, 0)
                WHEN p_sort_by = 'price-high' THEN -NULLIF(COALESCE(l."minValue", xl.listing ->> 'minValue')::numeric, 0)
                WHEN p_sort_by = 'rank-low' THEN -COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), 999999)
                WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", (xl.listing ->> 'createdAt')::timestamptz))
                WHEN p_sort_by = 'recently-created' THEN -EXTRACT(EPOCH FROM e."createdAt")
                WHEN p_sort_by = 'oldest' THEN EXTRACT(EPOCH FROM e."createdAt")
                WHEN p_sort_by = 'last-sale-high' THEN -NULLIF(sale.value, 0)
                WHEN p_sort_by = 'last-sale-low' THEN NULLIF(sale.value, 0)
                WHEN p_sort_by = 'recently-sold' THEN -EXTRACT(EPOCH FROM sale.at)
                WHEN p_sort_by = 'recently-transferred' THEN -EXTRACT(EPOCH FROM moved.at)
                ELSE e."tokenId"::numeric
            END NULLS LAST,
            e."tokenId"
        LIMIT p_to_num - p_from_num + 1
        OFFSET p_from_num
    ) t;

    RETURN result_json;
END;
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
    WHERE c.active;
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
    WHERE c.active;
$function$;
