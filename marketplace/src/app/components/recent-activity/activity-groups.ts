import { Event } from '@/models/db';

/** One item in an activity card */
export interface ActivityItem {
  hashId: string;
  tokenId?: number | null;
  sha: string;
}

/**
 * One card in Recent Activity: usually one event, or for a bundle (several items in one Emblem
 * vault), what all of its items did together in one transaction or OpenSea listing.
 */
export interface ActivityGroup {
  key: string;
  /** The event the card describes (its type, venue, addresses, value and time) */
  event: Event;
  /** Lowest number first */
  items: ActivityItem[];
  /** Events that move together across "View More": a bundle's cards from one transaction */
  unit: string;
  /** Where each of the card's events is in the feed */
  indices: number[];
}

/**
 * Cards for the feed, newest first. A bundle's items share their cards: within one transaction
 * (or one OpenSea listing), the bundle's events of the same kind become one card listing every
 * item. A bundle sale is recorded once, on one item, with the others' vault transfers beside it,
 * so its "Bought" card lists every item of the bundle that moved in that transaction.
 *
 * Events need `wrapTokens` (see DataService.fetchEvents) to be recognized as a bundle's.
 */
export function groupActivity(events: Event[]): ActivityGroup[] {
  const groups: ActivityGroup[] = [];

  for (let start = 0; start < events.length;) {
    let end = start + 1;
    while (end < events.length && sameTransaction(events[start], events[end])) end++;
    groups.push(...groupTransaction(events, start, end));
    start = end;
  }

  // A bundle sale's other items, when their transfers aren't in the feed (the Sold filter)
  for (const group of groups) {
    for (const extra of group.event.bundleItems ?? []) {
      if (!group.items.some((existing) => existing.hashId === extra.hashId)) group.items.push(extra);
    }
    group.items.sort((a, b) => (a.tokenId ?? Infinity) - (b.tokenId ?? Infinity));
  }
  return groups;
}

function sameTransaction(a: Event, b: Event): boolean {
  return !!a.txHash && a.txHash === b.txHash && a.blockTimestamp === b.blockTimestamp;
}

/** Cards for events[start, end), which are all one transaction's */
function groupTransaction(events: Event[], start: number, end: number): ActivityGroup[] {
  const single = (index: number): ActivityGroup => ({
    key: events[index].txId,
    event: events[index],
    items: [item(events[index])],
    unit: events[index].txId,
    indices: [index],
  });
  if (end - start === 1) return [single(start)];

  // A wrapper token holding two or more of this transaction's items is a bundle
  const itemsByToken = new Map<string, Set<string>>();
  for (let i = start; i < end; i++) {
    for (const token of events[i].wrapTokens ?? []) {
      itemsByToken.set(token, (itemsByToken.get(token) ?? new Set()).add(events[i].hashId));
    }
  }
  const bundleOf = (event: Event) => event.wrapTokens?.find((token) => (itemsByToken.get(token)?.size ?? 0) > 1) ?? null;

  const groups: ActivityGroup[] = [];
  const byKey = new Map<string, ActivityGroup>();
  const salesByBundle = new Map<string, ActivityGroup>();

  for (let i = start; i < end; i++) {
    const event = events[i];
    const bundle = bundleOf(event);
    if (!bundle) {
      groups.push(single(i));
      continue;
    }

    const unit = `${event.txHash}-${bundle}`;
    const key = [unit, event.type, event.venue, event.from, event.to, event.value].join('|');
    let group = byKey.get(key);
    if (!group) {
      group = { key, event, items: [], unit, indices: [] };
      byKey.set(key, group);
      groups.push(group);
      if (event.type === 'HashBought') salesByBundle.set(unit, group);
    }
    addItem(group, event, i);
  }

  // A bundle sale's other items: their vault transfers in the same transaction
  for (const [unit, sale] of salesByBundle) {
    for (let i = start; i < end; i++) {
      if (events[i].type === 'transfer' && `${events[i].txHash}-${bundleOf(events[i])}` === unit) addItem(sale, events[i], i);
    }
  }

  for (const group of groups) group.items.sort((a, b) => (a.tokenId ?? Infinity) - (b.tokenId ?? Infinity));
  return groups;
}

function item(event: Event): ActivityItem {
  return { hashId: event.hashId, tokenId: event.tokenId, sha: event.sha };
}

function addItem(group: ActivityGroup, event: Event, index: number) {
  if (group.items.some((existing) => existing.hashId === event.hashId)) return;
  group.items.push(item(event));
  group.indices.push(index);
}

/**
 * The cards to show when `shown` events are loaded and `lookahead` more are known past them.
 * A bundle's cards cut off by the end of the loaded events go wherever most of their events are:
 * shown in full now (using the lookahead), or all after "View More".
 */
export function visibleActivity(shown: Event[], lookahead: Event[]): ActivityGroup[] {
  const groups = groupActivity([...shown, ...lookahead]);
  const boundary = shown.length;

  const indicesByUnit = new Map<string, Set<number>>();
  for (const group of groups) {
    const indices = indicesByUnit.get(group.unit) ?? new Set<number>();
    for (const index of group.indices) indices.add(index);
    indicesByUnit.set(group.unit, indices);
  }

  return groups.filter((group) => {
    const indices = [...indicesByUnit.get(group.unit)!];
    const before = indices.filter((index) => index < boundary).length;
    return before > 0 && before >= indices.length - before;
  });
}
