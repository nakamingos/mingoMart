import { Pipe, PipeTransform } from '@angular/core';

import { MarketItem } from '@/models/db';
import { SortOption } from '@/models/sorts.model';
import { MarketType } from '@/models/market.state';

@Pipe({
  standalone: true,
  name: 'sort'
})
export class SortPipe implements PipeTransform {

  /**
   * Sort an array of market items based on the sort option and market type
   * @param value - The array of market items to sort
   * @param args - The sort option and market type
   * @returns The sorted array of market items
   */
  transform(
    value: MarketItem[] | null,
    ...args: [SortOption, MarketType]
  ): MarketItem[] | null {
    if (!value?.length) return null;
    if (!args) return value;

    const sort = args[0];
    const marketType = args[1];

    if (marketType === 'all') return value;

    let sorted = [...value];

    if (sort === SortOption.PRICE_LOW || sort === SortOption.PRICE_HIGH) {
      const isLowToHigh = sort === SortOption.PRICE_LOW;

      sorted = sorted.sort((a, b) =>
        marketType === 'owned'
          ? this.ownedComparison(a, b, isLowToHigh)
          : this.priceComparison(a, b, isLowToHigh)
      );
    }

    if (sort === SortOption.RECENTLY_LISTED) {
      sorted = sorted.sort((a, b) => this.dateToNumber((b.listing ?? b.externalListing)?.createdAt) - this.dateToNumber((a.listing ?? a.externalListing)?.createdAt));
    }

    if (sort === SortOption.RANK_HIGH) {
      // the rank is in the attributes
      sorted = sorted.sort((a, b) => {
        const aRankAttr = a.attributes?.find((attr) => attr.k === 'Rank')?.v;
        const bRankAttr = b.attributes?.find((attr) => attr.k === 'Rank')?.v;

        // Handle missing rank attributes - items without rank go to end
        if (aRankAttr === undefined && bRankAttr === undefined) return 0;
        if (aRankAttr === undefined) return 1; // a has no rank, goes after b
        if (bRankAttr === undefined) return -1; // b has no rank, goes after a

        const aRank = Number(aRankAttr);
        const bRank = Number(bRankAttr);
        return aRank - bRank; // Lower rank numbers first (rank 1 before rank 2)
      });
    }

    if (sort === SortOption.RANK_LOW) {
      sorted = sorted.sort((a, b) => {
        const aRankAttr = a.attributes?.find((attr) => attr.k === 'Rank')?.v;
        const bRankAttr = b.attributes?.find((attr) => attr.k === 'Rank')?.v;

        // Handle missing rank attributes - items without rank go to end
        if (aRankAttr === undefined && bRankAttr === undefined) return 0;
        if (aRankAttr === undefined) return 1; // a has no rank, goes after b
        if (bRankAttr === undefined) return -1; // b has no rank, goes after a

        const aRank = Number(aRankAttr);
        const bRank = Number(bRankAttr);
        return bRank - aRank; // Higher rank numbers first (rank 10000 before rank 1)
      });
    }

    if (sort === SortOption.ID) {
      sorted = sorted.sort((a, b) => a.tokenId - b.tokenId);
    }

    if (sort === SortOption.RECENTLY_RECEIVED || sort === SortOption.OLDEST_RECEIVED) {
      const newestFirst = sort === SortOption.RECENTLY_RECEIVED;
      sorted = sorted.sort((a, b) => this.dateComparison(a.receivedAt, b.receivedAt, newestFirst));
    }

    if (sort === SortOption.RECENTLY_CREATED) {
      sorted = sorted.sort((a, b) => this.dateComparison(a.createdAt, b.createdAt, true));
    }

    if (sort === SortOption.COST_HIGH || sort === SortOption.COST_LOW) {
      // Never bought (minted, sent to them): last
      const isLowToHigh = sort === SortOption.COST_LOW;
      sorted = sorted.sort((a, b) => this.weiComparison(a.cost, b.cost, isLowToHigh));
    }

    if (sort === SortOption.LAST_SALE_HIGH || sort === SortOption.LAST_SALE_LOW) {
      // Never sold: last
      const isLowToHigh = sort === SortOption.LAST_SALE_LOW;
      sorted = sorted.sort((a, b) => this.weiComparison(a.lastSale, b.lastSale, isLowToHigh));
    }

    if (sort === SortOption.OLDEST) {
      sorted = sorted.sort((a, b) => this.dateComparison(a.createdAt, b.createdAt, false));
    }

    if (sort === SortOption.RECENTLY_SOLD) {
      sorted = sorted.sort((a, b) => this.dateComparison(a.lastSoldAt, b.lastSoldAt, true));
    }

    if (sort === SortOption.RECENTLY_TRANSFERRED) {
      sorted = sorted.sort((a, b) => this.dateComparison(a.lastTransferredAt, b.lastTransferredAt, true));
    }

    if (sort === SortOption.FLOOR_LOW || sort === SortOption.FLOOR_HIGH) {
      const isLowToHigh = sort === SortOption.FLOOR_LOW;
      // By collection: collections without a floor last, a tie by name, then by token ID
      sorted = sorted.sort((a, b) =>
        this.floorComparison(a, b, isLowToHigh) || a.slug.localeCompare(b.slug) || a.tokenId - b.tokenId
      );
    }

    return sorted;
  }

  /**
   * Convert a date string to a number
   * @param date - The date string to convert
   * @returns The number of milliseconds since the Unix epoch
   */
  private dateToNumber = (date: string | undefined): number => {
    if (!date) return 0;
    return new Date(date).getTime();
  };

  /**
   * The Owned grid, by price: items held by other markets first (they need the owner to act), then
   * live auctions ending soonest, then listings by price, then the rest by token ID.
   */
  private ownedComparison = (a: MarketItem, b: MarketItem, isLowToHigh: boolean) => {
    const group = (item: MarketItem) => item.escrowVenue ? 0 : item.auction ? 1 : 2;
    const groupDiff = group(a) - group(b);
    if (groupDiff) return groupDiff;

    if (a.auction && b.auction) {
      return this.dateToNumber(a.auction.endTime ?? undefined) - this.dateToNumber(b.auction.endTime ?? undefined);
    }
    return this.priceComparison(a, b, isLowToHigh) || a.tokenId - b.tokenId;
  };

  /** Compare two dates; missing ones go last */
  private dateComparison = (a: string | null | undefined, b: string | null | undefined, newestFirst: boolean) => {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    const diff = this.dateToNumber(a) - this.dateToNumber(b);
    return newestFirst ? -diff : diff;
  };

  /** Compare two amounts in wei; missing (and zero) ones go last */
  private weiComparison = (a: string | null | undefined, b: string | null | undefined, isLowToHigh: boolean) => {
    const aValue = Number(a || '0');
    const bValue = Number(b || '0');
    if (!aValue && !bValue) return 0;
    if (!aValue) return 1;
    if (!bValue) return -1;
    return isLowToHigh ? aValue - bValue : bValue - aValue;
  };

  /** The wallet page: compare two items by their collections' floors; no floor goes last */
  private floorComparison = (a: MarketItem, b: MarketItem, isLowToHigh: boolean) => {
    const aFloor = Number(a.collectionFloor || '0');
    const bFloor = Number(b.collectionFloor || '0');
    if (!aFloor && !bFloor) return 0;
    if (!aFloor) return 1;
    if (!bFloor) return -1;
    return isLowToHigh ? aFloor - bFloor : bFloor - aFloor;
  };

  /**
   * Compare two market items based on their price, here or on the market that holds them
   * @param a - The first MarketItem
   * @param b - The second MarketItem
   * @param isLowToHigh - Whether to sort in low-to-high order
   * @returns A number indicating the order of the two market items
   */
  private priceComparison = (a: MarketItem, b: MarketItem, isLowToHigh: boolean) => {
    const aPrice = Number((a.listing ?? a.externalListing)?.minValue || '0');
    const bPrice = Number((b.listing ?? b.externalListing)?.minValue || '0');

    // Items without prices should always be last
    if (!aPrice && !bPrice) return 0; // Both have no price, maintain order
    if (!aPrice) return 1; // a has no price, should come after b
    if (!bPrice) return -1; // b has no price, should come after a

    // Both have prices, sort normally
    return isLowToHigh ? aPrice - bPrice : bPrice - aPrice;
  };
}
