-- Row-level security is on for the auction tables, but only auctionBids (mainnet) had a policy
-- letting the site read it. Without one, the site's anon key gets no rows and no error: auctions
-- were missing from the grid (reserve, current bid) and bids from the bid history.
-- Read-only, like auctionBids: the indexer writes with the service role, which bypasses RLS.

create policy "Enable read access for all users" on public.auctions
  for select using (true);

create policy "Enable read access for all users" on public.auctions_sepolia
  for select using (true);

create policy "Enable read access for all users" on public."auctionBids_sepolia"
  for select using (true);
