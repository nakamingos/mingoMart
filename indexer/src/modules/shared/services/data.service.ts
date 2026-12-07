import { Injectable, Logger } from '@nestjs/common';

import { AppConfigService } from '@/config/config.service';

/**
 * Ethscriptions indexer APIs, tried in this order:
 * 1. api.ethscriptions.com
 * 2. Floored's API (api.floored.app), when there's a key (FLOORED_API_KEY). Its own field names;
 *    it also knows which collection an item is in.
 * 3. Floored's older keyless API (ethscriptions-api.flooredape.io): the same open-source API as
 *    api.ethscriptions.com on a separate server.
 * api-v2.ethscriptions.com is left out: it's another address for api.ethscriptions.com.
 * Mainnet only: none of them has a working Sepolia instance (Dec 2026).
 */
const ETHSCRIPTIONS_COM = 'https://api.ethscriptions.com/v2';
const FLOORED = 'https://api.floored.app/v1';
const FLOORED_KEYLESS = 'https://ethscriptions-api.flooredape.io';

const DEFAULT_TIMEOUT_MS = 5000;

/** An ethscription as api.ethscriptions.com returns it (the fields we use) */
export interface ApiEthscription {
  transaction_hash: string;
  ethscription_number?: string | number;
  block_number?: string | number;
  /** Unix seconds */
  block_timestamp?: string | number;
  creator?: string;
  initial_owner?: string;
  current_owner?: string;
  previous_owner?: string;
  content_sha?: string;
  content_uri?: string;
  b64_content?: string;
  mimetype?: string;
  ethscription_transfers?: {
    transaction_hash: string;
    from_address: string;
    to_address: string;
    block_number: string | number;
    block_timestamp?: string | number;
    transaction_index?: string | number;
    transfer_index?: string | number;
  }[];
  /** From Floored's API only: the collection Floored has the item in */
  collection_item?: FlooredCollectionItem | null;
}

export interface FlooredCollectionItem {
  slug: string;
  collectionName: string;
  /** The item's name in the collection, if it has one */
  name: string | null;
  /** Its number in the collection */
  index: number | null;
  totalSupply: number | null;
}

/** Stops the lookup: the ethscription doesn't exist, so the next API would say the same */
const NOT_FOUND = Symbol('not found');

type Step<T> = () => Promise<T | typeof NOT_FOUND>;

/** Lookups of ethscriptions outside what this indexer stores (the chain itself is read over RPC) */
@Injectable()
export class DataService {

  constructor(private readonly configSvc: AppConfigService) {}

  /**
   * An ethscription by its transaction hash. Null if it isn't one, or no API answered.
   * - withTransfers: it needs ethscription_transfers (Floored's API doesn't list them, so it's
   *   skipped)
   * - flooredFirst: ask Floored's API first, for the collection it has the item in
   */
  async getEthscriptionByHashId(
    hashId: string,
    options: { timeoutMs?: number; withTransfers?: boolean; flooredFirst?: boolean } = {},
  ): Promise<ApiEthscription | null> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const ethscriptionsApi = (base: string): Step<ApiEthscription> => async () =>
      (await this.getJson(`${base}/ethscriptions/${hashId}`, timeoutMs))?.result ?? NOT_FOUND;
    const floored: Step<ApiEthscription> = async () => {
      const body = await this.getJson(`${FLOORED}/ethscriptions/${hashId}`, timeoutMs, true);
      return body?.data ? fromFloored(body.data) : NOT_FOUND;
    };

    const useFloored = !!this.flooredKey && !options.withTransfers;
    const steps = options.flooredFirst && useFloored
      ? [floored, ethscriptionsApi(ETHSCRIPTIONS_COM), ethscriptionsApi(FLOORED_KEYLESS)]
      : [ethscriptionsApi(ETHSCRIPTIONS_COM), ...(useFloored ? [floored] : []), ethscriptionsApi(FLOORED_KEYLESS)];
    return this.firstAnswer(steps);
  }

  /**
   * Whether anything has been inscribed with this content (sha with or without 0x). Null if no API
   * answered, so callers can tell "no" from "don't know".
   */
  async getEthscriptionBySha(sha: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<boolean | null> {
    const contentSha = `0x${sha.replace(/^0x/, '')}`;
    const ethscriptionsApi = (base: string): Step<boolean> => async () =>
      !!(await this.getJson(`${base}/ethscriptions/exists/${contentSha}`, timeoutMs))?.result?.exists;
    const floored: Step<boolean> = async () =>
      !!(await this.getJson(`${FLOORED}/ethscriptions/exists?contentSha=${contentSha}`, timeoutMs, true))?.data?.exists;

    return this.firstAnswer([
      ethscriptionsApi(ETHSCRIPTIONS_COM),
      ...(this.flooredKey ? [floored] : []),
      ethscriptionsApi(FLOORED_KEYLESS),
    ]);
  }

  private get flooredKey(): string | null {
    return this.configSvc.floored?.apiKey || null;
  }

  /** The first step's answer; a step that fails moves on to the next, NOT_FOUND stops at null */
  private async firstAnswer<T>(steps: Step<T>[]): Promise<T | null> {
    if (this.configSvc.chain.chainIdL1 !== 1) return null;
    for (const step of steps) {
      try {
        const answer = await step();
        return answer === NOT_FOUND ? null : answer;
      } catch (error) {
        Logger.warn(error instanceof Error ? error.message : String(error), 'Ethscriptions API');
      }
    }
    return null;
  }

  /** JSON from an API; null for a 404; throws for errors, timeouts and other statuses */
  private async getJson(url: string, timeoutMs: number, floored = false): Promise<any | null> {
    const response = await fetch(url, {
      headers: floored ? { 'X-API-Key': this.flooredKey! } : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.json();
  }
}

/** Floored's ethscription (PublicEthscriptionDto) in api.ethscriptions.com's shape */
function fromFloored(data: any): ApiEthscription {
  const item = data.collectionItem;
  return {
    transaction_hash: data.transactionHash,
    ethscription_number: data.ethscriptionNumber,
    block_number: data.blockNumber,
    block_timestamp: unixSeconds(data.blockTimestamp),
    creator: data.creator,
    initial_owner: data.initialOwner,
    current_owner: data.currentOwner,
    previous_owner: data.previousOwner,
    content_sha: data.contentSha,
    content_uri: data.contentUri,
    mimetype: data.mimetype,
    collection_item: item?.collectionSlug ? {
      slug: item.collectionSlug,
      collectionName: item.collection?.name ?? item.collectionSlug,
      name: item.name ?? null,
      index: typeof item.index === 'number' ? item.index : null,
      totalSupply: typeof item.collection?.totalSupply === 'number' ? item.collection.totalSupply : null,
    } : null,
  };
}

/** Unix seconds from either seconds or an ISO date */
function unixSeconds(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (/^\d+$/.test(String(value))) return String(value);
  const ms = Date.parse(String(value));
  return Number.isNaN(ms) ? undefined : String(Math.floor(ms / 1000));
}
