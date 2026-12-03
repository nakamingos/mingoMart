import { type ReadContractReturnType } from 'viem';
import { auctionHouseL1 } from '@/abi/AuctionHouseL1';
import { Auction } from './db';

// Get the exact return type from getAuction function
export type AuctionResult = ReadContractReturnType<
  typeof auctionHouseL1,
  'getAuction'
>;

export interface AuctionRequest {
  prevOwner: string; // address
  hashId: string; // bytes32
}

// Raw auction data as returned from contract (with bigints)
export interface RawAuction {
  hashId: string;
  owner: string;
  amount: bigint;
  startTime: bigint;
  endTime: bigint;
  bidder: string;
  settled: boolean;
  auctionId: bigint;
  duration: bigint;
  minBidIncrementPercentage: number; // uint8 is already a number
  timeBuffer: bigint;
  reservePrice: bigint;
}

// Type-safe conversion utility
export function formatAuction(auction: AuctionResult): Auction {
  return {
    hashId: auction.hashId,
    prevOwner: auction.owner,
    amount: auction.amount.toString(),
    startTime: new Date(Number(auction.startTime) * 1000).toISOString(),
    endTime: new Date(Number(auction.endTime) * 1000).toISOString(),
    bidder: auction.bidder,
    settled: auction.settled,
    auctionId: Number(auction.auctionId),
    duration: Number(auction.duration),
    minBidIncrementPercentage: Number(auction.minBidIncrementPercentage),
    timeBuffer: Number(auction.timeBuffer),
    reservePrice: auction.reservePrice.toString(),
  };
}

// Type guard to check if auction exists
export function isValidAuction(auction: Auction | null): auction is Auction {
  return auction !== null && auction.hashId !== '0x0000000000000000000000000000000000000000000000000000000000000000';
}

/**
 * The lowest bid the contract will accept (createBid), in wei. The first bid must be at least the
 * reserve price (or 1 wei with no reserve); each later bid must beat the current one by
 * minBidIncrementPercentage, and by at least 1 wei.
 */
export function getMinimumBid(auction: Pick<Auction, 'amount' | 'minBidIncrementPercentage' | 'reservePrice'>): bigint {
  const amount = BigInt(auction.amount || 0);
  if (amount > BigInt(0)) {
    let increment = (amount * BigInt(auction.minBidIncrementPercentage || 0)) / BigInt(100);
    if (increment === BigInt(0)) increment = BigInt(1);
    return amount + increment;
  }

  const reserve = BigInt(auction.reservePrice || 0);
  return reserve > BigInt(0) ? reserve : BigInt(1);
}
