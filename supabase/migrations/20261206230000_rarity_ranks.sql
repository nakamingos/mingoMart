-- Rarity ranks for every collection that wants them.
--
-- 1. collections(_sepolia)."rarity": where an item's rank comes from.
--      'none'       no rank (unless the metadata has one)
--      'openrarity' computed by the indexer with OpenRarity
--      'metadata'   the metadata's "Rank", or OpenRarity's for items without one
--    "rarityFingerprint" lets the indexer skip collections whose traits haven't changed;
--    "attributesUpdatedAt" changes whenever the indexer rewrites a collection's attributes
--    file, so browsers fetch the new one instead of their cached copy.
-- 2. attributes."rank": the rank the indexer settled on (null for 'none'). The grids sort by
--    it, falling back to the metadata's "Rank".
-- 3. attributes_fingerprint(slug): a short hash of a collection's traits, computed in the
--    database so the indexer's hourly check doesn't download every trait.
-- 4. set_attribute_ranks(ranks): saves ranks in bulk, for the indexer only.
-- 5. Settings: metadata ranks where collections have them, OpenRarity for the rest, none for
--    24px and letterpunks. "Rank" doesn't count toward an item's trait count.

ALTER TABLE public.collections
  ADD COLUMN "rarity" text NOT NULL DEFAULT 'none' CHECK ("rarity" IN ('none', 'openrarity', 'metadata')),
  ADD COLUMN "rarityFingerprint" text,
  ADD COLUMN "attributesUpdatedAt" timestamp with time zone;
ALTER TABLE public.collections_sepolia
  ADD COLUMN "rarity" text NOT NULL DEFAULT 'none' CHECK ("rarity" IN ('none', 'openrarity', 'metadata')),
  ADD COLUMN "rarityFingerprint" text,
  ADD COLUMN "attributesUpdatedAt" timestamp with time zone;

ALTER TABLE public.attributes ADD COLUMN "rank" integer;

CREATE FUNCTION public.attributes_fingerprint(p_slug text) RETURNS text
 LANGUAGE sql STABLE
AS $function$
    SELECT md5(COALESCE(string_agg(
        a.sha || ':' || COALESCE(a."tokenId"::text, '') || ':' || COALESCE(a.values::text, ''),
        '|' ORDER BY a.sha
    ), ''))
    FROM public.attributes a
    WHERE a.slug = p_slug;
$function$;

CREATE FUNCTION public.set_attribute_ranks(p_ranks jsonb) RETURNS integer
 LANGUAGE sql
AS $function$
    WITH updated AS (
        UPDATE public.attributes a
        SET "rank" = r."rank"
        FROM jsonb_to_recordset(p_ranks) AS r(sha text, "rank" integer)
        WHERE a.sha = r.sha
          AND a."rank" IS DISTINCT FROM r."rank"
        RETURNING 1
    )
    SELECT count(*)::integer FROM updated;
$function$;

REVOKE ALL ON FUNCTION public.attributes_fingerprint(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_attribute_ranks(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attributes_fingerprint(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_attribute_ranks(jsonb) TO service_role;

UPDATE public.collections SET "rarity" = 'metadata'
  WHERE slug IN ('call-data-comrades', 'comrades-of-the-dead', 'misprint-mingos', 'nakamingos');
UPDATE public.collections SET "rarity" = 'openrarity'
  WHERE slug IN ('darknezz', 'ethereum-punks', 'moonbirds', 'nml-death-certificates', 'scribed-bricks');
UPDATE public.collections_sepolia SET "rarity" = 'metadata' WHERE slug = 'nakamingos';

UPDATE public.collections
  SET "ignoredTraitFiltersForCounts" = "ignoredTraitFiltersForCounts" || '["Rank"]'::jsonb
  WHERE "rarity" <> 'none' AND NOT "ignoredTraitFiltersForCounts" ? 'Rank';
UPDATE public.collections_sepolia
  SET "ignoredTraitFiltersForCounts" = "ignoredTraitFiltersForCounts" || '["Rank"]'::jsonb
  WHERE "rarity" <> 'none' AND NOT "ignoredTraitFiltersForCounts" ? 'Rank';

-- The grids sort by the settled rank, falling back to the metadata's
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
                WHEN p_sort_by = 'rank-low' THEN -COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), 999999)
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
                WHEN p_sort_by = 'rank-low' THEN -COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), -1)
                WHEN p_sort_by = 'rank-high' THEN COALESCE(COALESCE(a.rank, (a.values ->> 'Rank')::numeric), 999999)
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

-- Collections carry "attributesUpdatedAt" to the site
CREATE OR REPLACE FUNCTION public.fetch_collections_with_previews(preview_limit integer DEFAULT 25, show_inactive boolean DEFAULT false)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'id', c.id,
        'slug', c.slug,
        'name', c.name,
        'description', c.description,
        'singleName', c."singleName",
        'pluralName', COALESCE(c."pluralName", c."singleName" || 's'),
        'image', c.image,
        'supply', c.supply,
        'active', c.active,
        'mintEnabled', c."mintEnabled",
        'isMinting', c."isMinting",
        'hasBackgrounds', c."hasBackgrounds",
        'hasTransparentImages', c."hasTransparentImages",
        'createdAt', c."createdAt",
        'posterHashId', c."posterHashId",
        'website', c.website,
        'twitter', c.twitter,
        'discord', c.discord,
        'notifications', c.notifications,
        'defaultBackground', c."defaultBackground",
        'standalone', c.standalone,
        'adminAddress', c."adminAddress",
        'ignoredTraitFilters', c."ignoredTraitFilters",
        'ignoredTraitFiltersForCounts', c."ignoredTraitFiltersForCounts",
        'mainTraits', c."mainTraits",
        'attributeOrder', c."attributeOrder",
        'contractAddress', c."contractAddress",
        'type', c."type",
        'attributesUpdatedAt', c."attributesUpdatedAt",
        'previews', json_agg(json_build_object(
            'hashId', e."hashId",
            'tokenId', e."tokenId",
            'slug', c.slug,
            'sha', e.sha
        )) FILTER (WHERE e."hashId" IS NOT NULL)
    )
    FROM public.collections c
    LEFT JOIN LATERAL (
        SELECT e."hashId", e."tokenId", e.sha
        FROM public.ethscriptions e
        WHERE e.slug = c.slug
        ORDER BY RANDOM()
        LIMIT preview_limit
    ) e ON true
    WHERE
        (CASE
            WHEN show_inactive = TRUE THEN c.active = FALSE
            ELSE c.active = TRUE
        END)
    GROUP BY c.id, c.slug, c.name, c.image, c.description, c."singleName", c."pluralName", c.supply, c.active,
             c."mintEnabled", c."isMinting", c."hasBackgrounds", c."hasTransparentImages", c."createdAt", c."posterHashId",
             c.website, c.twitter, c.discord, c.notifications, c."defaultBackground", c.standalone,
             c."adminAddress", c."ignoredTraitFilters", c."ignoredTraitFiltersForCounts",
             c."mainTraits", c."attributeOrder", c."contractAddress", c."type";
END;$function$;

CREATE OR REPLACE FUNCTION public.fetch_collections_with_previews_sepolia(preview_limit integer DEFAULT 25, show_inactive boolean DEFAULT false)
 RETURNS TABLE(ethscription json)
 LANGUAGE plpgsql
AS $function$BEGIN
    RETURN QUERY
    SELECT json_build_object(
        'id', c.id,
        'slug', c.slug,
        'name', c.name,
        'description', c.description,
        'singleName', c."singleName",
        'pluralName', COALESCE(c."pluralName", c."singleName" || 's'),
        'image', c.image,
        'supply', c.supply,
        'active', c.active,
        'mintEnabled', c."mintEnabled",
        'isMinting', c."isMinting",
        'hasBackgrounds', c."hasBackgrounds",
        'hasTransparentImages', c."hasTransparentImages",
        'createdAt', c."createdAt",
        'posterHashId', c."posterHashId",
        'website', c.website,
        'twitter', c.twitter,
        'discord', c.discord,
        'notifications', c.notifications,
        'defaultBackground', c."defaultBackground",
        'standalone', c.standalone,
        'adminAddress', c."adminAddress",
        'ignoredTraitFilters', c."ignoredTraitFilters",
        'ignoredTraitFiltersForCounts', c."ignoredTraitFiltersForCounts",
        'mainTraits', c."mainTraits",
        'attributeOrder', c."attributeOrder",
        'contractAddress', c."contractAddress",
        'type', c."type",
        'attributesUpdatedAt', c."attributesUpdatedAt",
        'previews', json_agg(json_build_object(
            'hashId', e."hashId",
            'tokenId', e."tokenId",
            'slug', c.slug,
            'sha', e.sha
        )) FILTER (WHERE e."hashId" IS NOT NULL)
    )
    FROM public.collections_sepolia c
    LEFT JOIN LATERAL (
        SELECT e."hashId", e."tokenId", e.sha
        FROM public.ethscriptions_sepolia e
        WHERE e.slug = c.slug
        ORDER BY RANDOM()
        LIMIT preview_limit
    ) e ON true
    WHERE
        (CASE
            WHEN show_inactive = TRUE THEN c.active = FALSE
            ELSE c.active = TRUE
        END)
    GROUP BY c.id, c.slug, c.name, c.image, c.description, c."singleName", c."pluralName", c.supply, c.active,
             c."mintEnabled", c."isMinting", c."hasBackgrounds", c."hasTransparentImages", c."createdAt", c."posterHashId",
             c.website, c.twitter, c.discord, c.notifications, c."defaultBackground", c.standalone,
             c."adminAddress", c."ignoredTraitFilters", c."ignoredTraitFiltersForCounts",
             c."mainTraits", c."attributeOrder", c."contractAddress", c."type";
END;$function$;
