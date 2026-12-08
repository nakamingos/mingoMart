-- The for-sale grid also shows listings on other markets that Mingo Mart can buy from
-- (EtherPhunks, for now), as 'externalListing'. Like the item page, a listing counts only if that
-- market's escrow contract holds the item for the seller (listedBy = prevOwner), and only public
-- listings. Keep BUYABLE_VENUES in step with canBuy in the site's constants/escrow-venues.ts.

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
            'prevOwner', p."prevOwner"
        )),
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
              AND x.venue = ANY(ARRAY['etherphunks-market'])  -- BUYABLE_VENUES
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
                  AND x2.venue = ANY(ARRAY['etherphunks-market'])  -- BUYABLE_VENUES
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
            'prevOwner', p."prevOwner"
        )),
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
              AND x.venue = ANY(ARRAY['etherphunks-market'])  -- BUYABLE_VENUES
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
                  AND x2.venue = ANY(ARRAY['etherphunks-market'])  -- BUYABLE_VENUES
             ))
    GROUP BY p."hashId";
END;
$function$;

