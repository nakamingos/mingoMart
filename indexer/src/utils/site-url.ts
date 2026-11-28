/**
 * Public URL of the Mingo Mart site for a chain, used in links the indexer sends out (share
 * cards, notifications). Reads CHAIN_ID_L1 when no chain is given, so it is only correct once the
 * network env has been loaded.
 */
const SITE_URLS: Record<number, string> = {
  1: 'https://mingomart.nakamingos.io',
  11155111: 'https://sepolia.mingomart.nakamingos.io',
};

export function siteUrl(chainId: number = Number(process.env.CHAIN_ID_L1)): string {
  return SITE_URLS[chainId] ?? SITE_URLS[1];
}

/** Host and path as printed on share-card images (no scheme). */
export function siteHost(chainId?: number): string {
  return siteUrl(chainId).replace(/^https?:\/\//, '');
}
