import { EventVenue } from '@/models/global-state';

export const eventVenueLabels: Record<EventVenue, string> = {
  'native-ethscriptions': 'Ethscriptions',
  'mingomart-market': 'Mingo Mart',
  'mingomart-auction': 'Mingo Mart Auctions',
  'etherphunks-market': 'EtherPhunks',
  'floored-market': 'Floored',
  'ethscriptions-market': 'Ethscriptions.com',
  'etch-market': 'Etch',
  'ordex-market': 'Ordex',
  'emblem-vault': 'Emblem Vault',
  opensea: 'OpenSea',
  blur: 'Blur',
};

const eventVenueLogos: Partial<Record<EventVenue, string>> = {
  'native-ethscriptions': '/venues/ethscriptions.svg',
  'etherphunks-market': '/venues/etherphunks.svg',
  'floored-market': '/venues/floored.svg',
  'ethscriptions-market': '/venues/ethscriptions.svg',
  'etch-market': '/venues/etch.svg',
  'ordex-market': '/venues/ordex.svg',
  'emblem-vault': '/venues/emblem.svg',
  opensea: '/venues/opensea.svg',
  blur: '/venues/blur.svg',
};

export function getEventVenueLabel(venue?: EventVenue | null): string | null {
  if (!venue) return null;
  return eventVenueLabels[venue] || null;
}

export function getEventVenueLogo(venue?: EventVenue | null): string | null {
  if (!venue) return null;
  return eventVenueLogos[venue] || null;
}
