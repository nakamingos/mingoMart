import { zeroAddress } from 'viem';

/** A transfer of a wrapped item's token. Addresses are lowercase. */
export interface WrapperTransfer {
  from: string;
  to: string;
  logIndex: number;
}

/** A filled OpenSea or Blur order for a wrapped item's token. Addresses are lowercase. */
export interface WrapperOrder {
  venue: 'opensea' | 'blur';
  /** Whether this is the seller's order (a listing) or the buyer's (an offer). */
  side: 'seller' | 'buyer';
  maker: string;
  price: bigint;
  logIndex: number;
}

export interface WrapperSale {
  venue: WrapperOrder['venue'];
  from: string;
  to: string;
  price: bigint;
  logIndex: number;
}

/**
 * Gets one token's sales in a transaction: one for each transfer that filled an order.
 *
 * - An accepted offer can fill both the buyer's order and a matching one from the seller. That's
 *   one sale, at the buyer's price. The seller's price doesn't include fees.
 * - A sale can go through the contract that was called (like a marketplace's router), which passes
 *   the token on without an order. That's one sale, between the real seller and buyer. If both
 *   transfers filled orders, the token was resold, so it's two sales.
 *
 * @param tokenTransfers - The token's transfers
 * @param orders - The token's filled orders
 * @param calledContract - The address the transaction was sent to
 */
export function getWrapperSales(
  tokenTransfers: WrapperTransfer[],
  orders: WrapperOrder[],
  calledContract?: string | null,
): WrapperSale[] {
  // Wrapping and unwrapping aren't sales
  const transfers = tokenTransfers
    .filter(({ from, to }) => from !== zeroAddress && to !== zeroAddress)
    .sort((a, b) => a.logIndex - b.logIndex);
  if (!transfers.length) return [];

  const ordersByTransfer = transfers.map((): WrapperOrder[] => []);
  for (const order of orders) {
    const isSeller = order.side === 'seller';
    const match = transfers.findIndex(({ from, to }) => (isSeller ? from : to) === order.maker);
    const fallback = isSeller ? 0 : transfers.length - 1;
    ordersByTransfer[match === -1 ? fallback : match].push(order);
  }

  const router = calledContract?.toLowerCase();
  const passedOn = (index: number) => !!transfers[index] && !ordersByTransfer[index].length;

  return transfers.flatMap(({ from, to }, i) => {
    const filled = ordersByTransfer[i];
    if (!filled.length) return [];

    if (from === router && passedOn(i - 1) && transfers[i - 1].to === router) from = transfers[i - 1].from;
    if (to === router && passedOn(i + 1) && transfers[i + 1].from === router) to = transfers[i + 1].to;

    const { venue, price, logIndex } = filled.find(({ side }) => side === 'buyer') ?? filled[0];
    return [{ venue, from, to, price, logIndex }];
  });
}
