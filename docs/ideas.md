# Ideas for later

Things we've talked about and decided not to build yet. Nothing here is planned; it's a list to
come back to.

## Withdraw, then auction or transfer

Today the item page only shows **Send to auction** and **Transfer** while the item is in the
owner's wallet. For an item that's in escrow (listed or not), the owner has to withdraw it first,
then come back.

**Idea:** show both actions to the depositor and run them as two steps: withdraw from escrow
(`withdrawHash`), then the auction deposit or transfer. One notification card and one wallet
prompt at a time, the way the leftover-deposit clean-up already works
(`clearStaleDeposit` in the item actions). The form should say up front that it withdraws the item
first and cancels its listing.

**Things to handle:**
- On mainnet, the ownership check before sending compares our data with the Ethscriptions API. Right
  after the withdraw, our data still says the market holds the item, so the flow has to re-check the
  item once the withdraw lands.
- The market won't release a deposit until 5 blocks after it was made, so right after a listing the
  withdraw step has to wait out the cooldown first.

**Already in the code:** the depositor sees **Send to auction**, **Transfer** and (for other markets'
escrow) **Sell on Mingo Mart** greyed out, each saying "Withdraw it from … first".

## Wallet activity on the Owned page

A feed of one wallet's activity (what it bought, sold, listed, transferred) on its Owned page
(`/curated/<collection>/market/owned?address=…`), above the grid.

The site had one: `UserActivityComponent` (`app/components/user-activity/`). It was commented out,
then taken off the page in Aug 2025 when the market header replaced that section (`5708be2`). The
component is still in the code, unused, so bringing it back starts there.

**Things to handle:**
- Show a bundle's events (several items in one Emblem vault) together, like Recent Activity does
  (`groupActivity` in `app/components/recent-activity/activity-groups.ts`).
- Check its queries against today's events table (off-chain OpenSea events, venues) before reusing
  them.

## Collection stats

Trading stats for each collection, for example on the collection page or in the market header:
volume (all time, 30 days, 24 hours), number of sales, and top sales.

**Already in the code:**
- Database: `get_total_volume(start, end, slug)` (volume and sale count; escrow-market sales once,
  plus ETH sent along with a transfer) and `fetch_top_sales(slug, limit)`, each with a `_sepolia`
  version.
- Site: `DataService.fetchStats(slug, days)` returns `{ totalVolume, topSales }`.
  `StatsComponent` (`app/components/stats/`) is an unused stub that only prints them as JSON. The
  `Collection.stats` field is unused, and the effect that loaded stats per collection is commented
  out in `market-state.effects.ts`.

**Things to handle:**
- Time `get_total_volume` on prod first: it adds up over the events table, and the free plan's
  cold cache and 3s anon timeout made Recent Activity slow before (see `fetch_events`).
- Floor price, listed count and owner count would need new queries.

## Clean up the poster's grain

`marketplace/public/poster.png` (the site's link preview image, 1774×887) has a faint noise texture
over its pink background that isn't meant to be there. Because of it the file is 1.2 MB, and the
indexer's PNG optimizer takes about 7 seconds on any card that contains it, for an 8% saving.

**Already in the code:**
- A copy at `indexer/src/_static/poster.png` fills the collection card above the bar when a
  collection's banner is a placeholder (Darknezz's is one pixel). Those cards skip the optimizer, so
  they come out around 430 KB.

**Things to handle:**
- Replace both copies with a clean, flat version, then optimize poster cards again in
  `ImageService.generateCollectionSocialImage`.

## Check that withdrawing from other markets ends the listing

The item page no longer offers **Delist from EtherPhunks/Floored**, only **Withdraw**, which
nudges sellers to list on Mingo Mart afterwards. We expect both markets' withdraw functions
(`withdrawPhunk`, `withdrawHash` and their batch versions) to cancel the seller's listing too, but
haven't checked it: `scripts/fork-test-venue-escrows.ts` always delists before withdrawing.

**Idea:** add a case to that fork test that withdraws a listed item and reads the listing back. If
a listing survives the withdraw, it could come back to life when the seller deposits the item
into that market again.
