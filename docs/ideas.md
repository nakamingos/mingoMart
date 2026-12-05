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
