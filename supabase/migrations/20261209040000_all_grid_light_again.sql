-- The All grid (fetch_all_with_pagination) timed out on prod for Nakamingos until a hard refresh:
-- 20261209000000 moved the externalListing lookup into a join so price sorts could use it, so every
-- page looked it up for all 15,000 items (~50,000 buffers, most of the database, slow when cold).
-- The externalListing shown is back to being looked up for the page's items only, as in
-- 20261206230000_rarity_ranks.sql; the price sorts and Recently Listed find other markets' prices
-- from the listings instead, only when picked. Sorts otherwise as in 20261209000000.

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
        -- For the sorts that need them (looked up only for those). Other markets' prices, for the
        -- price sorts and Recently Listed: the externalListing above, but for every item, so found
        -- from the (few) listings rather than per item: per item, a page read most of the database.
        LEFT JOIN (
            SELECT DISTINCT ON (x."hashId") x."hashId", x."minValue", x."createdAt"
            FROM public.listings x
            JOIN public.ethscriptions e2 ON e2."hashId" = x."hashId" AND e2.slug = p_slug
            LEFT JOIN public.escrow_contracts c2
              ON c2.address = e2.owner AND c2.venue NOT IN ('mingomart-market', 'mingomart-auction')
            LEFT JOIN public.wrapped_ethscriptions w2
              ON w2."hashId" = e2."hashId" AND w2.active AND w2."vaultAddress" = e2.owner
            WHERE p_sort_by IN ('price-low', 'price-high', 'recently-listed')
              AND x."toAddress" = '0x0000000000000000000000000000000000000000'
              AND (
                (x."listedBy" = e2."prevOwner" AND x.venue = c2.venue)
                OR (x.venue = 'opensea' AND x."listedBy" = w2."wrappedOwner")
              )
            ORDER BY x."hashId"
        ) xp ON xp."hashId" = e."hashId"
        -- The last sale, the last time it changed hands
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
                WHEN p_sort_by = 'price-low' THEN NULLIF(COALESCE(l."minValue", xp."minValue")::numeric, 0)
                WHEN p_sort_by = 'price-high' THEN -NULLIF(COALESCE(l."minValue", xp."minValue")::numeric, 0)
                WHEN p_sort_by = 'rank-low' THEN -COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), 999999)
                WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", xp."createdAt"))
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
        -- For the sorts that need them (looked up only for those). Other markets' prices, for the
        -- price sorts and Recently Listed: the externalListing above, but for every item, so found
        -- from the (few) listings rather than per item: per item, a page read most of the database.
        LEFT JOIN (
            SELECT DISTINCT ON (x."hashId") x."hashId", x."minValue", x."createdAt"
            FROM public.listings_sepolia x
            JOIN public.ethscriptions_sepolia e2 ON e2."hashId" = x."hashId" AND e2.slug = p_slug
            LEFT JOIN public.escrow_contracts_sepolia c2
              ON c2.address = e2.owner AND c2.venue NOT IN ('mingomart-market', 'mingomart-auction')
            LEFT JOIN public.wrapped_ethscriptions_sepolia w2
              ON w2."hashId" = e2."hashId" AND w2.active AND w2."vaultAddress" = e2.owner
            WHERE p_sort_by IN ('price-low', 'price-high', 'recently-listed')
              AND x."toAddress" = '0x0000000000000000000000000000000000000000'
              AND (
                (x."listedBy" = e2."prevOwner" AND x.venue = c2.venue)
                OR (x.venue = 'opensea' AND x."listedBy" = w2."wrappedOwner")
              )
            ORDER BY x."hashId"
        ) xp ON xp."hashId" = e."hashId"
        -- The last sale, the last time it changed hands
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
                WHEN p_sort_by = 'price-low' THEN NULLIF(COALESCE(l."minValue", xp."minValue")::numeric, 0)
                WHEN p_sort_by = 'price-high' THEN -NULLIF(COALESCE(l."minValue", xp."minValue")::numeric, 0)
                WHEN p_sort_by = 'rank-low' THEN -COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), 999999)
                WHEN p_sort_by = 'recently-listed' THEN -EXTRACT(EPOCH FROM COALESCE(l."createdAt", xp."createdAt"))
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
