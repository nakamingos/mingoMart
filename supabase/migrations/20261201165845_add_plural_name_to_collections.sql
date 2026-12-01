-- The name for more than one of a collection's items, like "Comrades". Set it when adding an "s" to
-- "singleName" would be wrong. If it's empty, the plural is "singleName" plus an "s".

ALTER TABLE public.collections ADD COLUMN "pluralName" text CHECK ("pluralName" <> '');
ALTER TABLE public.collections_sepolia ADD COLUMN "pluralName" text CHECK ("pluralName" <> '');

UPDATE public.collections SET "singleName" = 'Darknezz' WHERE slug = 'darknezz';

-- Filled in for every current collection, so it's easy to change
UPDATE public.collections
SET "pluralName" = CASE WHEN slug IN ('24px', 'darknezz') THEN "singleName" ELSE "singleName" || 's' END;

-- Its "singleName" is already plural
UPDATE public.collections_sepolia SET "pluralName" = 'Nakamingos' WHERE slug = 'nakamingos';

-- Return it, or the default; nothing else in these functions changes.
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
