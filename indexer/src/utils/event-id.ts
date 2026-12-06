type EventTransaction = { hash: string; transactionIndex: number | null };

/**
 * An event's ID: its transaction, its place in that transaction, and its item. It only uses what's
 * on-chain, so processing a block again gives the same event the same ID.
 */
function getEventId(txn: EventTransaction, position: string, hashId: string): string {
  return `${txn.hash}-${txn.transactionIndex}-${position}-${hashId}`.toLowerCase();
}

/**
 * The ID of an event from a log. One log can have events for several items. Logs read while
 * processing a block carry their index as hex text ("0x42"), parsed ones as a number (66): both
 * give the same ID.
 */
export function getLogEventId(txn: EventTransaction, logIndex: number | string | bigint, hashId: string): string {
  // Padded so a transaction's events sort in order
  return getEventId(txn, `log-${String(Number(logIndex)).padStart(6, '0')}`, hashId);
}

/** The ID of an event from the transaction's input data (a creation or transfer). */
export function getInputEventId(txn: EventTransaction, hashId: string): string {
  return getEventId(txn, 'input', hashId);
}

/**
 * Whether an ID is in the old format, which ended with the event's place in the list being saved.
 * That could change when a block was processed again, so old IDs can't be used to find an event.
 */
export function isLegacyEventId(txId: string): boolean {
  return /^0x[0-9a-f]{64}-\d+-\d+$/i.test(txId);
}

type EventIdentity = {
  txHash: string;
  hashId: string | null;
  type: string;
  venue?: string | null;
  from: string | null;
  to: string | null;
};

/** Identifies an event without its ID, to compare it with events that have old IDs. */
export function getEventKey(event: EventIdentity): string {
  const { txHash, hashId, type, venue, from, to } = event;
  return [txHash, hashId, type, venue ?? '', from, to].join('|').toLowerCase();
}
