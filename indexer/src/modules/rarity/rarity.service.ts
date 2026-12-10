import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { AppConfigService } from '@/config/config.service';
import { StorageService } from '@/modules/storage/storage.service';

import { applyRanksToFile, RarityCollection, rarityFingerprint, resolveRanks } from './collection-ranks';

/**
 * How often to check for collections whose ranks need working out again. The check reads every
 * collection's traits, and they rarely change (the check after each start catches deploys).
 */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const FIRST_CHECK_AFTER_MS = 60 * 1000;

/**
 * Keeps each collection's item ranks up to date (collections."rarity": metadata, OpenRarity, or
 * none). Ranks go to attributes."rank", which the grids sort by, and to the site's attributes file
 * as each item's "Rank". Shortly after start and once a day it compares a fingerprint of each
 * collection's traits and settings with the last one, and only works out ranks again when it
 * changed: a new or edited collection, a changed setting, or a replaced attributes file.
 *
 * Mainnet only: Sepolia shares the attributes table and files.
 */
@Injectable()
export class RarityService implements OnModuleInit, OnModuleDestroy {

  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
  ) {}

  onModuleInit() {
    if (this.configSvc.chain.chainIdL1 !== 1) return;
    setTimeout(() => this.syncAll(), FIRST_CHECK_AFTER_MS);
    this.timer = setInterval(() => this.syncAll(), CHECK_EVERY_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async syncAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const collection of await this.storageSvc.getRarityCollections()) {
        try {
          await this.syncCollection(collection);
        } catch (error: any) {
          Logger.error(`Ranks for ${collection.slug} failed: ${error?.message || error}`, 'RarityService');
        }
      }
    } catch (error: any) {
      Logger.error(`Rank check failed: ${error?.message || error}`, 'RarityService');
    } finally {
      this.running = false;
    }
  }

  /** Works out one collection's ranks again if its traits, setting or attributes file changed */
  async syncCollection(collection: RarityCollection & { rarityFingerprint?: string | null }): Promise<void> {
    const { slug } = collection;
    const traitsFingerprint = await this.storageSvc.getAttributesFingerprint(slug);
    let fileTag = await this.storageSvc.getAttributesFileTag(slug);
    if (rarityFingerprint(collection, traitsFingerprint, fileTag) === collection.rarityFingerprint) return;

    const rows = await this.storageSvc.getCollectionAttributes(slug);
    if (!rows.length) return;
    const ranks = resolveRanks(collection, rows);

    const changedRows = rows.filter((row) => (row.rank ?? null) !== (ranks.get(row.sha) ?? null));
    const savedRanks = changedRows.length
      ? await this.storageSvc.setAttributeRanks(changedRows.map((row) => ({ sha: row.sha, rank: ranks.get(row.sha) ?? null })))
      : 0;

    let attributesUpdatedAt: Date | undefined;
    if (fileTag) {
      const { file, changed } = applyRanksToFile(await this.storageSvc.downloadAttributesFile(slug), collection, rows, ranks);
      if (changed) {
        await this.storageSvc.replaceAttributesFile(slug, file);
        attributesUpdatedAt = new Date();
        fileTag = await this.storageSvc.getAttributesFileTag(slug);
      }
    }

    await this.storageSvc.updateCollectionRarityState(slug, rarityFingerprint(collection, traitsFingerprint, fileTag), attributesUpdatedAt);
    const ranked = [...ranks.values()].filter((rank) => rank !== null).length;
    Logger.log(
      `Ranks for ${slug} (${collection.rarity}): ${ranked} of ${rows.length} items ranked, ${savedRanks} saved${attributesUpdatedAt ? ', attributes file updated' : ''}`,
      'RarityService',
    );
  }
}
