-- Auctions are numbered by the auction house that runs them, starting from 1. The auction house
-- isn't upgradeable, so a change to it means deploying a new one, whose numbers start again from 1.
-- Identify an auction by its auction house and its number, not the number alone: otherwise the new
-- house's auctions clash with the old one's and are skipped as duplicates.
--
-- 1. auctions(_sepolia)."auctionHouse" and "auctionBids(_sepolia)"."auctionHouse": the auction
--    house's address, lowercase.
-- 2. auctions are keyed by ("auctionHouse", "auctionId"); bids point at that pair.
--
-- Rows from before this migration have to be given their auction house first (there were none on
-- prod when this was written). It stops with an error if any are missing one.

-- Mainnet --------------------------------------------------------------------------------------

ALTER TABLE public.auctions ADD COLUMN IF NOT EXISTS "auctionHouse" text;
ALTER TABLE public."auctionBids" ADD COLUMN IF NOT EXISTS "auctionHouse" text;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.auctions WHERE "auctionHouse" IS NULL)
     OR EXISTS (SELECT 1 FROM public."auctionBids" WHERE "auctionHouse" IS NULL) THEN
    RAISE EXCEPTION 'Give every auction and bid its auctionHouse before running this migration';
  END IF;
END $$;

ALTER TABLE public.auctions ALTER COLUMN "auctionHouse" SET NOT NULL;
ALTER TABLE public.auctions ADD CONSTRAINT "auctions_auctionHouse_check" CHECK ("auctionHouse" ~ '^0x[0-9a-f]{40}$');
ALTER TABLE public."auctionBids" ALTER COLUMN "auctionHouse" SET NOT NULL;

ALTER TABLE public."auctionBids" DROP CONSTRAINT "auctionBids_auctionId_fkey";
ALTER TABLE public.auctions DROP CONSTRAINT auctions_pkey;
ALTER TABLE public.auctions ADD CONSTRAINT auctions_pkey PRIMARY KEY ("auctionHouse", "auctionId");
ALTER TABLE public."auctionBids"
  ADD CONSTRAINT "auctionBids_auction_fkey" FOREIGN KEY ("auctionHouse", "auctionId")
  REFERENCES public.auctions ("auctionHouse", "auctionId");

DROP INDEX IF EXISTS public."auctionBids_auctionId_idx";
CREATE INDEX "auctionBids_auction_idx" ON public."auctionBids" ("auctionHouse", "auctionId");

COMMENT ON COLUMN public.auctions."auctionHouse" IS 'The auction house running this auction (its auctionId numbering is its own)';
COMMENT ON COLUMN public."auctionBids"."auctionHouse" IS 'The auction house of the auction this bid is on';

-- Sepolia --------------------------------------------------------------------------------------

ALTER TABLE public.auctions_sepolia ADD COLUMN IF NOT EXISTS "auctionHouse" text;
ALTER TABLE public."auctionBids_sepolia" ADD COLUMN IF NOT EXISTS "auctionHouse" text;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.auctions_sepolia WHERE "auctionHouse" IS NULL)
     OR EXISTS (SELECT 1 FROM public."auctionBids_sepolia" WHERE "auctionHouse" IS NULL) THEN
    RAISE EXCEPTION 'Give every Sepolia auction and bid its auctionHouse before running this migration';
  END IF;
END $$;

ALTER TABLE public.auctions_sepolia ALTER COLUMN "auctionHouse" SET NOT NULL;
ALTER TABLE public.auctions_sepolia ADD CONSTRAINT "auctions_sepolia_auctionHouse_check" CHECK ("auctionHouse" ~ '^0x[0-9a-f]{40}$');
ALTER TABLE public."auctionBids_sepolia" ALTER COLUMN "auctionHouse" SET NOT NULL;

ALTER TABLE public."auctionBids_sepolia" DROP CONSTRAINT "auctionBids_sepolia_auctionId_fkey";
ALTER TABLE public.auctions_sepolia DROP CONSTRAINT auctions_sepolia_pkey;
ALTER TABLE public.auctions_sepolia ADD CONSTRAINT auctions_sepolia_pkey PRIMARY KEY ("auctionHouse", "auctionId");
ALTER TABLE public."auctionBids_sepolia"
  ADD CONSTRAINT "auctionBids_sepolia_auction_fkey" FOREIGN KEY ("auctionHouse", "auctionId")
  REFERENCES public.auctions_sepolia ("auctionHouse", "auctionId");

DROP INDEX IF EXISTS public."auctionBids_sepolia_auctionId_idx";
CREATE INDEX "auctionBids_sepolia_auction_idx" ON public."auctionBids_sepolia" ("auctionHouse", "auctionId");

COMMENT ON COLUMN public.auctions_sepolia."auctionHouse" IS 'The auction house running this auction (its auctionId numbering is its own)';
COMMENT ON COLUMN public."auctionBids_sepolia"."auctionHouse" IS 'The auction house of the auction this bid is on';
