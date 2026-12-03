-- The new Mingo Mart auction house (contracts/V1MingoMart/MingoMartAuctionHouse.sol).
--
-- 1. auctions(_sepolia): the settings each auction is started with. Sellers choose the duration,
--    the minimum raise between bids, the time buffer (a late bid extends the auction to this long
--    from the bid) and a reserve price (the lowest first bid, in wei).
-- 2. auctionBids(_sepolia)."txId": the bid's log, as events use (getLogEventId). Unique, so
--    processing a block again can't save a bid twice.
-- 3. The Sepolia tables pointed at the mainnet auctions and ethscriptions tables; they now point
--    at their Sepolia copies.
-- 4. The for-sale view returns each auction's settings, so the site can work out the next
--    minimum bid.
--
-- There were no auction rows when this was written (the auction house had not been deployed).

------------------------------------------------------------------------------------------------
-- 1. Auction settings
------------------------------------------------------------------------------------------------

ALTER TABLE public.auctions
  ADD COLUMN duration bigint,
  ADD COLUMN "minBidIncrementPercentage" smallint,
  ADD COLUMN "timeBuffer" bigint,
  ADD COLUMN "reservePrice" text NOT NULL DEFAULT '0';

ALTER TABLE public.auctions_sepolia
  ADD COLUMN duration bigint,
  ADD COLUMN "minBidIncrementPercentage" smallint,
  ADD COLUMN "timeBuffer" bigint,
  ADD COLUMN "reservePrice" text NOT NULL DEFAULT '0';

COMMENT ON COLUMN public.auctions.duration IS 'Auction length chosen by the seller, in seconds';
COMMENT ON COLUMN public.auctions."minBidIncrementPercentage" IS 'Each bid must beat the last by this percentage';
COMMENT ON COLUMN public.auctions."timeBuffer" IS 'A bid this close to the end (seconds) extends the auction to this long from the bid';
COMMENT ON COLUMN public.auctions."reservePrice" IS 'Lowest first bid, in wei';

------------------------------------------------------------------------------------------------
-- 2. One row per bid
------------------------------------------------------------------------------------------------

ALTER TABLE public."auctionBids" ADD COLUMN "txId" text;
ALTER TABLE public."auctionBids_sepolia" ADD COLUMN "txId" text;

ALTER TABLE public."auctionBids" ADD CONSTRAINT "auctionBids_txId_key" UNIQUE ("txId");
ALTER TABLE public."auctionBids_sepolia" ADD CONSTRAINT "auctionBids_sepolia_txId_key" UNIQUE ("txId");

COMMENT ON COLUMN public."auctionBids"."txId" IS 'The bid''s log (same format as events."txId")';

-- Bids are looked up by auction
CREATE INDEX IF NOT EXISTS "auctionBids_auctionId_idx" ON public."auctionBids" ("auctionId");
CREATE INDEX IF NOT EXISTS "auctionBids_sepolia_auctionId_idx" ON public."auctionBids_sepolia" ("auctionId");

------------------------------------------------------------------------------------------------
-- 3. Sepolia foreign keys
------------------------------------------------------------------------------------------------

ALTER TABLE public."auctionBids_sepolia" DROP CONSTRAINT IF EXISTS "public_auctionBids_sepolia_auctionId_fkey";
ALTER TABLE public."auctionBids_sepolia"
  ADD CONSTRAINT "auctionBids_sepolia_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES public.auctions_sepolia ("auctionId");

ALTER TABLE public.auctions_sepolia DROP CONSTRAINT IF EXISTS "public_auctions_sepolia_hashId_fkey";
ALTER TABLE public.auctions_sepolia
  ADD CONSTRAINT "auctions_sepolia_hashId_fkey" FOREIGN KEY ("hashId") REFERENCES public.ethscriptions_sepolia ("hashId");

------------------------------------------------------------------------------------------------
-- 4. For-sale view
------------------------------------------------------------------------------------------------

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
        ))) FILTER (WHERE a."hashId" IS NOT NULL)
    )
    FROM public.ethscriptions p
    LEFT JOIN public.listings l ON p."hashId" = l."hashId" AND l."toAddress" = '0x0000000000000000000000000000000000000000' AND l.venue = 'mingomart-market'
    LEFT JOIN public.bids b ON p."hashId" = b."hashId"
    LEFT JOIN public.auctions a ON p."hashId" = a."hashId" AND a."settled" = false
    WHERE
        p."slug" = collection_slug
        AND (EXISTS (SELECT 1 FROM public.listings l2 WHERE l2."hashId" = p."hashId" AND l2."toAddress" = '0x0000000000000000000000000000000000000000' AND l2.venue = 'mingomart-market')
             OR EXISTS (SELECT 1 FROM public.bids b2 WHERE b2."hashId" = p."hashId")
             OR EXISTS (SELECT 1 FROM public.auctions a2 WHERE a2."hashId" = p."hashId" AND a2."settled" = false))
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
        ))) FILTER (WHERE a."hashId" IS NOT NULL)
    )
    FROM public.ethscriptions_sepolia p
    LEFT JOIN public.listings_sepolia l ON p."hashId" = l."hashId" AND l."toAddress" = '0x0000000000000000000000000000000000000000' AND l.venue = 'mingomart-market'
    LEFT JOIN public.bids_sepolia b ON p."hashId" = b."hashId"
    LEFT JOIN public.auctions_sepolia a ON p."hashId" = a."hashId" AND a."settled" = false
    WHERE
        p."slug" = collection_slug
        AND (EXISTS (SELECT 1 FROM public.listings_sepolia l2 WHERE l2."hashId" = p."hashId" AND l2."toAddress" = '0x0000000000000000000000000000000000000000' AND l2.venue = 'mingomart-market')
             OR EXISTS (SELECT 1 FROM public.bids_sepolia b2 WHERE b2."hashId" = p."hashId")
             OR EXISTS (SELECT 1 FROM public.auctions_sepolia a2 WHERE a2."hashId" = p."hashId" AND a2."settled" = false))
    GROUP BY p."hashId";
END;
$function$;
