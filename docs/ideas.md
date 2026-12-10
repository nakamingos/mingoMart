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

**Simpler fallback:** a line under **Withdraw from escrow**: "To transfer or auction it, withdraw it
first."

## Warn smart-account wallets when they connect

MetaMask can upgrade a wallet to a smart account (EIP-7702). That cripples it for Ethscriptions:

- With MetaMask's **Added protection** ticked, MetaMask sends the transaction through its own
  contract. The transaction succeeds, but the item doesn't move, because Ethscriptions only counts a
  transfer sent straight from the owner to the recipient. The contract still records a deposit,
  which the site now detects and clears.
- Ethscriptions sent *to* a smart account can fail.

The list, auction and escrow forms already warn smart-account users, with a help box explaining
the problem and how to switch back.

**Idea:** also tell them as soon as they connect: a notification that their wallet is a smart
account, what that breaks for Ethscriptions, and how to switch back in MetaMask (account list → the
three dots next to the account → Account details → Smart account;
[MetaMask's guide](https://support.metamask.com/configure/accounts/switch-to-or-revert-from-a-smart-account/)).

`Web3Service.isSmartAccount()` already does the check: a smart account's code starts with
`0xef0100`, and the answer is cached per wallet.

## Grid display toggles

Two switches for the item grids (All, Listings, Auctions, Owned), remembered per browser:

- **Show prices:** hide or show the price line under each tile (listing price, current bid or
  reserve, and the USD value), for a cleaner view of just the art and item numbers.
- **Spaced layout:** put gaps between the tiles instead of the current edge-to-edge grid.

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
