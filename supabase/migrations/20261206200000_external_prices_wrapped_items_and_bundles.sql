-- External venues' prices in the grids, wrapped items on their holder's profile, and vaults
-- that hold more than one item (bundles).
--
-- 1. wrapped_ethscriptions(_sepolia): one row per item in a wrapper token, not one per token. An
--    Emblem vault can hold several items; until now only the first was recorded. The primary key
--    gains "hashId". wrapped_bundle_size(_sepolia)(contract, token) counts what a token holds now.
-- 2. fetch_all_with_pagination(_sepolia): each item also returns "externalListing", its price at
--    another market: the one holding it in escrow for its prevOwner (EtherPhunks, Floored, ...),
--    or OpenSea for an Emblem-wrapped item still in its vault, listed by the wrapper's holder, with
--    "bundleSize" (how many items that listing sells together). The For Sale grid, the price sorts
--    and "listing" stay Mingo Mart only.
-- 3. fetch_ethscriptions_owned_with_listings_and_bids(_sepolia): a wrapped item (active wrap, item
--    still at the vault's address) belongs to whoever holds the wrapper NFT, so it shows on their
--    profile, not the vault's. It returns "wrap" (with bundleSize) and its OpenSea listing by that
--    holder (if any).
--
-- 4. fetch_events(_sepolia), Recent Activity: events at the same time are ordered by transaction
--    (later first) and, within a transaction, item by item with each item's sale after the
--    transfer it caused, so read oldest to newest it's bought, then transferred. It also returns
--    "txHash" and "txId", so a bundle's events in one transaction can share a card.
--
-- 5. Event IDs: the live indexer wrote some log positions as hex ("...-log-000x42-...") and others
--    as decimal ("...-log-000066-..."), so reprocessing a transaction could save an event twice.
--    The indexer now always writes decimal; existing hex IDs are rewritten, and a hex copy of an
--    event that already has its decimal ID is removed.
--
-- OpenSea listings are synced into listings (venue 'opensea') by the indexer's
-- OpenSeaListingsService. Function bodies are prod's definitions as of 2026-12-06 with only these
-- additions.

ALTER TABLE public.wrapped_ethscriptions DROP CONSTRAINT wrapped_ethscriptions_pkey;
ALTER TABLE public.wrapped_ethscriptions ADD CONSTRAINT wrapped_ethscriptions_pkey
  PRIMARY KEY ("wrapperVenue", "wrapperContract", "wrapperTokenId", "hashId");
CREATE INDEX IF NOT EXISTS wrapped_ethscriptions_wrapper_token_idx ON public.wrapped_ethscriptions ("wrapperContract", "wrapperTokenId");

CREATE OR REPLACE FUNCTION public.wrapped_bundle_size(p_wrapper_contract text, p_wrapper_token_id text)
 RETURNS integer
 LANGUAGE sql
 STABLE
AS $function$
    -- Items a wrapper token holds right now: its active wraps whose item is still at the vault
    SELECT count(*)::integer
    FROM public.wrapped_ethscriptions w
    JOIN public.ethscriptions e ON e."hashId" = w."hashId" AND e.owner = w."vaultAddress"
    WHERE w.active
      AND w."wrapperContract" = p_wrapper_contract
      AND w."wrapperTokenId" = p_wrapper_token_id;
$function$;

ALTER TABLE public.wrapped_ethscriptions_sepolia DROP CONSTRAINT wrapped_ethscriptions_sepolia_pkey;
ALTER TABLE public.wrapped_ethscriptions_sepolia ADD CONSTRAINT wrapped_ethscriptions_sepolia_pkey
  PRIMARY KEY ("wrapperVenue", "wrapperContract", "wrapperTokenId", "hashId");
CREATE INDEX IF NOT EXISTS wrapped_ethscriptions_sepolia_wrapper_token_idx ON public.wrapped_ethscriptions_sepolia ("wrapperContract", "wrapperTokenId");

CREATE OR REPLACE FUNCTION public.wrapped_bundle_size_sepolia(p_wrapper_contract text, p_wrapper_token_id text)
 RETURNS integer
 LANGUAGE sql
 STABLE
AS $function$
    -- Items a wrapper token holds right now: its active wraps whose item is still at the vault
    SELECT count(*)::integer
    FROM public.wrapped_ethscriptions_sepolia w
    JOIN public.ethscriptions_sepolia e ON e."hashId" = w."hashId" AND e.owner = w."vaultAddress"
    WHERE w.active
      AND w."wrapperContract" = p_wrapper_contract
      AND w."wrapperTokenId" = p_wrapper_token_id;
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
            -- The item's price at another market: the one holding it in escrow for prevOwner, or
            -- OpenSea for a wrapped item still in its vault, listed by whoever holds the wrapper.
            -- bundleSize: how many items that OpenSea listing sells together (a vault can hold several).
            (
                SELECT jsonb_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', CASE WHEN x.venue = 'opensea'
                        THEN public.wrapped_bundle_size(wx."wrapperContract", wx."wrapperTokenId") END
                )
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
            ) as "externalListing"
        FROM ethscriptions e
        LEFT JOIN attributes a ON e.sha = a.sha
        LEFT JOIN listings l ON e."hashId" = l."hashId" AND l.venue = 'mingomart-market'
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
        ORDER BY
            CASE
                WHEN p_sort_by = 'price-low' THEN COALESCE(l."minValue"::numeric, 999999999999)
                WHEN p_sort_by = 'price-high' THEN -COALESCE(l."minValue"::numeric, -1)
                WHEN p_sort_by = 'rank-low' THEN -COALESCE((a.values ->> 'Rank')::numeric, -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE((a.values ->> 'Rank')::numeric, 999999)
                WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", '1970-01-01'::timestamp))
                ELSE e."tokenId"::numeric
            END,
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
            -- The item's price at another market: the one holding it in escrow for prevOwner, or
            -- OpenSea for a wrapped item still in its vault, listed by whoever holds the wrapper.
            -- bundleSize: how many items that OpenSea listing sells together (a vault can hold several).
            (
                SELECT jsonb_build_object(
                    'venue', x.venue,
                    'minValue', x."minValue",
                    'listedBy', x."listedBy",
                    'createdAt', x."createdAt",
                    'bundleSize', CASE WHEN x.venue = 'opensea'
                        THEN public.wrapped_bundle_size_sepolia(wx."wrapperContract", wx."wrapperTokenId") END
                )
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
            ) as "externalListing"
        FROM ethscriptions_sepolia e
        LEFT JOIN attributes a ON e.sha = a.sha
        LEFT JOIN listings_sepolia l ON e."hashId" = l."hashId" AND l.venue = 'mingomart-market'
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
        ORDER BY
            CASE
                WHEN p_sort_by = 'price-low' THEN COALESCE(l."minValue"::numeric, 999999999999)
                WHEN p_sort_by = 'price-high' THEN -COALESCE(l."minValue"::numeric, -1)
                WHEN p_sort_by = 'rank-low' THEN -COALESCE((a.values ->> 'Rank')::numeric, -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE((a.values ->> 'Rank')::numeric, 999999)
                WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", '1970-01-01'::timestamp))
                ELSE e."tokenId"::numeric
            END,
            e."tokenId"
        LIMIT p_to_num - p_from_num + 1
        OFFSET p_from_num
    ) t;

    RETURN result_json;
END;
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
            'sha', p.sha
        )),
        'escrow', CASE WHEN c.address IS NOT NULL THEN json_build_object('venue', c.venue, 'address', c.address) END,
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
            'sha', p.sha
        )),
        'escrow', CASE WHEN c.address IS NOT NULL THEN json_build_object('venue', c.venue, 'address', c.address) END,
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

-- Its columns change, so it's dropped and created again
DROP FUNCTION IF EXISTS public.fetch_events(integer, text, text, integer);
CREATE FUNCTION public.fetch_events(p_limit integer, p_type text DEFAULT NULL::text, p_collection_slug text DEFAULT 'ethereum-phunks'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT
        e."hashId",
        e."from",
        e."to",
        eg."tokenId",
        e."blockTimestamp",
        e.type,
        e.value,
        e.venue,
        eg.slug,
        eg.sha,
        e."txHash",
        e."txId"
    FROM public.events e
    INNER JOIN public.ethscriptions eg ON e."hashId" = eg."hashId"
    WHERE e.type <> 'HashNoLongerForSale'
      AND e."to" <> ''
      AND e."from" <> ''
      AND eg.slug = p_collection_slug
      AND (p_type IS NULL OR e.type = p_type)
      AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts c WHERE c.address = e."to")
    -- Newest first. Within a block, the later transaction first; within a transaction, item by
    -- item (one transaction can buy several), each item's transfer before its sale, so read
    -- oldest to newest it's bought, then transferred (the order of their logs differs between
    -- markets).
    ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
    LIMIT p_limit
    OFFSET p_offset;
$function$;

ALTER FUNCTION public.fetch_events(integer, text, text, integer) OWNER TO postgres;
GRANT ALL ON FUNCTION public.fetch_events(integer, text, text, integer) TO anon;
GRANT ALL ON FUNCTION public.fetch_events(integer, text, text, integer) TO authenticated;
GRANT ALL ON FUNCTION public.fetch_events(integer, text, text, integer) TO service_role;

-- Its columns change, so it's dropped and created again
DROP FUNCTION IF EXISTS public.fetch_events_sepolia(integer, text, text, integer);
CREATE FUNCTION public.fetch_events_sepolia(p_limit integer, p_type text DEFAULT NULL::text, p_collection_slug text DEFAULT 'ethereum-phunks'::text, p_offset integer DEFAULT 0)
 RETURNS TABLE("hashId" text, "from" text, "to" text, "tokenId" bigint, "blockTimestamp" timestamp with time zone, type text, value text, venue text, slug text, sha text, "txHash" text, "txId" text)
 LANGUAGE sql
 STABLE
AS $function$
    SELECT
        e."hashId",
        e."from",
        e."to",
        eg."tokenId",
        e."blockTimestamp",
        e.type,
        e.value,
        e.venue,
        eg.slug,
        eg.sha,
        e."txHash",
        e."txId"
    FROM public.events_sepolia e
    INNER JOIN public.ethscriptions_sepolia eg ON e."hashId" = eg."hashId"
    WHERE e.type <> 'HashNoLongerForSale'
      AND e."to" <> ''
      AND e."from" <> ''
      AND eg.slug = p_collection_slug
      AND (p_type IS NULL OR e.type = p_type)
      AND e."to" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'
      AND e."from" <> '0xc6a824d8cce7c946a3f35879694b9261a36fc823'
      AND NOT EXISTS (SELECT 1 FROM public.escrow_contracts_sepolia c WHERE c.address = e."to")
    -- Newest first. Within a block, the later transaction first; within a transaction, item by
    -- item (one transaction can buy several), each item's transfer before its sale, so read
    -- oldest to newest it's bought, then transferred (the order of their logs differs between
    -- markets).
    ORDER BY e."blockTimestamp" DESC, e."txIndex" DESC, e."hashId", (e.type = 'HashBought') ASC, e."txId" ASC
    LIMIT p_limit
    OFFSET p_offset;
$function$;

ALTER FUNCTION public.fetch_events_sepolia(integer, text, text, integer) OWNER TO postgres;
GRANT ALL ON FUNCTION public.fetch_events_sepolia(integer, text, text, integer) TO anon;
GRANT ALL ON FUNCTION public.fetch_events_sepolia(integer, text, text, integer) TO authenticated;
GRANT ALL ON FUNCTION public.fetch_events_sepolia(integer, text, text, integer) TO service_role;

-- 5. Event IDs with a hex log position, rewritten to the decimal form the indexer now writes
CREATE FUNCTION pg_temp.decimal_log_event_id(id text) RETURNS text
 LANGUAGE sql IMMUTABLE
AS $function$
    SELECT regexp_replace(
        id,
        '-log-0*x[0-9a-f]+-',
        '-log-' || lpad(
            (('x' || lpad(substring(id FROM '-log-0*x([0-9a-f]+)-'), 16, '0'))::bit(64)::bigint)::text,
            6, '0'
        ) || '-'
    );
$function$;

DELETE FROM public.events h
WHERE h."txId" ~ '-log-0*x[0-9a-f]+-'
  AND EXISTS (SELECT 1 FROM public.events d WHERE d."txId" = pg_temp.decimal_log_event_id(h."txId"));
UPDATE public.events SET "txId" = pg_temp.decimal_log_event_id("txId") WHERE "txId" ~ '-log-0*x[0-9a-f]+-';

DELETE FROM public.events_sepolia h
WHERE h."txId" ~ '-log-0*x[0-9a-f]+-'
  AND EXISTS (SELECT 1 FROM public.events_sepolia d WHERE d."txId" = pg_temp.decimal_log_event_id(h."txId"));
UPDATE public.events_sepolia SET "txId" = pg_temp.decimal_log_event_id("txId") WHERE "txId" ~ '-log-0*x[0-9a-f]+-';
