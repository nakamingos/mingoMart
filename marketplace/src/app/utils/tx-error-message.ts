import { decodeErrorResult, type Hex } from 'viem';

import { MingoMartMarketABI } from '@/abi/MingoMartMarket';
import { auctionHouseL1 } from '@/abi/AuctionHouseL1';

/** Blocks are about 12 seconds apart */
const SECONDS_PER_BLOCK = 12;

/** Plain-English messages for the market's and auction house's errors that people can run into */
const CONTRACT_ERROR_MESSAGES: Record<string, (args: readonly unknown[]) => string> = {
  AdditionalCooldownRequired: ([blocks]) =>
    `This item was deposited less than a minute ago. Try again in about ${Number(blocks) * SECONDS_PER_BLOCK} seconds.`,
  NotEthscriptionOwner: () => 'This item isn\'t in escrow from your wallet.',
  EthscriptionNotDeposited: () => 'This item isn\'t in escrow.',
  EthscriptionAlreadyReceivedFromSender: () => 'The contract already has this item on record from your wallet.',
  HashNotListedForSale: () => 'This item isn\'t listed for sale anymore.',
  CannotBuyOwnListing: () => 'You can\'t buy your own listing.',
  OfferBuyerNotAuthorized: () => 'This listing is reserved for a different buyer.',
  PriceMismatch: () => 'The price changed. Refresh and try again.',
  IncorrectEtherValue: () => 'The amount sent doesn\'t match the price. Refresh and try again.',
  AuctionDoesNotExist: () => 'This auction doesn\'t exist.',
  AuctionAlreadyExists: () => 'This item already has an auction running.',
  AuctionExpired: () => 'This auction has ended.',
  AuctionNotCompleted: () => 'This auction hasn\'t ended yet.',
  AuctionAlreadySettled: () => 'This auction has already been settled.',
  InsufficientBidAmount: () => 'Your bid is too low. Refresh to see the current minimum.',
  OwnerCannotBid: () => 'You can\'t bid on your own auction.',
  SellersMustBeEOAs: () => 'Auctions have to be started by a wallet, not a contract.',
  NothingToWithdraw: () => 'There\'s nothing to withdraw.',
  NoPendingWithdrawals: () => 'There\'s nothing to withdraw.',
  EnforcedPause: () => 'Trading is paused right now.',
  ContractPaused: () => 'Auctions are paused right now.',
};

const ABIS = [MingoMartMarketABI, auctionHouseL1] as const;

/**
 * The contract error inside `err`, if there is one: decoded by viem, or decoded here from raw
 * revert data (a plain transaction to a contract's fallback only carries the raw data).
 */
function findContractError(err: any): { name: string; args: readonly unknown[] } | null {
  // Matched by name rather than instanceof, in case a library brings its own copy of viem
  const reverted = err.walk((e: any) => e?.name === 'ContractFunctionRevertedError') as any;
  if (reverted?.data?.errorName) return { name: reverted.data.errorName, args: reverted.data.args ?? [] };

  const withData = err.walk((e: any) => typeof e?.data === 'string' && e.data.startsWith('0x') && e.data.length >= 10) as any;
  if (!withData) return null;

  for (const abi of ABIS) {
    try {
      const decoded = decodeErrorResult({ abi, data: withData.data as Hex });
      return { name: decoded.errorName, args: decoded.args ?? [] };
    } catch {
      // Not one of this contract's errors
    }
  }
  return null;
}

/**
 * What to tell someone about a failed transaction. Contract errors become plain English where we
 * know them: otherwise the RPC's own "execution reverted" would hide the reason.
 */
export function txErrorMessage(err: any): string {
  if (!err) return 'Something went wrong';

  if (typeof err.walk === 'function') { // a viem error
    const contractError = findContractError(err);
    if (contractError) {
      const message = CONTRACT_ERROR_MESSAGES[contractError.name];
      return message ? message(contractError.args) : `The contract refused this (${contractError.name}).`;
    }
  }

  return err.details || err.metaMessages?.[0] || err.shortMessage || err.message || String(err);
}
