-- The site checks for sales to or from the connected wallet on every block (fetchMissedEvents:
-- type = 'HashBought' AND "blockNumber" >= last seen block AND from/to = wallet). With only a
-- type index, each check read every sale (~19k rows, ~1,700 table pages) to find the newest few;
-- on the free tier that was mostly disk reads. This lets it jump to the blocks it asks about.
-- Prod got it with CREATE INDEX CONCURRENTLY beforehand, so this is a no-op there.
CREATE INDEX IF NOT EXISTS events_type_block_number_idx ON public.events (type, "blockNumber");
CREATE INDEX IF NOT EXISTS events_sepolia_type_block_number_idx ON public.events_sepolia (type, "blockNumber");
