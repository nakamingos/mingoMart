import { Injectable } from '@nestjs/common';

import { StorageService } from '@/modules/storage/storage.service';
import { ApiEthscription, DataService } from '@/modules/shared/services/data.service';
import { CardVariant, ImageService } from './services/image.service';
import { rarityData } from '@/modules/notifs/constants/rarity';
import { siteUrl } from '@/utils/site-url';

const PUBLIC_SUPABASE_URL = 'https://oafirqjkcmgmjononxiy.supabase.co';

/** How long a card page or image is reused before it's made again */
const CACHE_TTL_MS = 60 * 60 * 1000;

/** How long each ethscriptions API gets, for ethscriptions outside our collections */
const ETHSCRIPTIONS_API_TIMEOUT_MS = 2500;

/** How long to wait when checking whether a card image is already in storage */
const STORED_CHECK_TIMEOUT_MS = 2000;

/**
 * Card images made before this are out of date and made again before use. Move it forward after
 * changing how cards look (ImageService).
 */
const CARD_DESIGN_SINCE = Date.parse('2026-12-10T01:30:00Z');

/** How long fetching a collection's banner from the ethscriptions APIs gets */
const BANNER_TIMEOUT_MS = 10_000;

type CardImage = { buffer: Buffer; extension: string };

interface Cached {
  value: string;
  timestamp: number;
}

type EthscriptionData = Awaited<ReturnType<StorageService['getEthscriptionWithCollectionAndAttributes']>>;

/** An ethscription's content, from the API's base64 copy or its data URI */
function ethscriptionContent(item: ApiEthscription): Buffer | null {
  if (item.b64_content) return Buffer.from(item.b64_content, 'base64');
  const uri = item.content_uri ?? '';
  const comma = uri.indexOf(',');
  if (!uri.startsWith('data:') || comma < 0) return null;
  const payload = uri.slice(comma + 1);
  try {
    return uri.slice(0, comma).endsWith(';base64') ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Link preview pages for the site (served to Discord, X and other link-preview bots by the site's
 * Pages function, marketplace/functions/[[path]].ts). Bots give up after a few seconds, and making
 * a card image takes a few, so a card image already in storage is used right away and remade in
 * the background.
 */
@Injectable()
export class CardsService {

  private pages = new Map<string, Cached>();
  private images = new Map<string, Cached>();
  private imagesInProgress = new Map<string, Promise<string>>();
  /** Collection banners' content by hashId (ethscriptions never change) */
  private banners = new Map<string, Buffer>();

  constructor(
    private readonly imgSvc: ImageService,
    private readonly storageSvc: StorageService,
    private readonly dataSvc: DataService,
  ) {}

  /**
   * Link preview page for an item page
   * @param hashId The transaction hash ID
   * @param variant Which version of the card (X gets its own, see ImageService)
   * @returns HTML with the item's title and card image
   */
  async generateEthscriptionCard(hashId: string, variant: CardVariant = 'default'): Promise<string> {
    const key = `details-${hashId}${variantSuffix(variant)}`;
    const cached = this.fromCache(this.pages, key);
    if (cached) return cached;

    try {
      const data = await this.storageSvc.getEthscriptionWithCollectionAndAttributes(hashId);
      if (!data) return await this.generateOtherEthscriptionCard(hashId, variant);

      const { ethscription, collection, attributes } = data;
      const image = imageVariant(variant);
      const imageUrl = await this.cardImageUrl(`details-${hashId}${variantSuffix(image)}.png`, () => this.buildEthscriptionCardImage(data, image));

      // The item's name from its attributes, or the collection's name for one item and its number
      const nameAttr = attributes?.values?.['Name'] || attributes?.values?.['name'];
      const name = nameAttr
        ? (Array.isArray(nameAttr) ? nameAttr[0] : nameAttr)
        : `${collection?.singleName || 'Item'} #${ethscription.tokenId || hashId.slice(0, 8)}`;

      const html = this.generateSocialHtml({
        title: String(name),
        description: 'Mingo Mart 🦩 by NoMoreLabs',
        image: imageUrl,
        url: `/details/${hashId}`,
        siteName: 'Mingo Mart',
        variant,
      });
      this.toCache(this.pages, key, html);
      return html;
    } catch (error) {
      console.error('Error generating ethscription card:', error);
      return this.generateFallbackHtml('ethscription', { hashId });
    }
  }

  /**
   * Link preview page for an ethscription outside our collections, from the ethscriptions APIs:
   * "Ethscription #<number>", with a card of its art (or text), when it was inscribed and its format.
   * An item in a collection Floored knows shows the collection's name and its number in it.
   */
  private async generateOtherEthscriptionCard(hashId: string, variant: CardVariant): Promise<string> {
    const key = `details-${hashId}${variantSuffix(variant)}`;
    // Floored first: it knows which collection an item is in
    const ethscription = await this.dataSvc.getEthscriptionByHashId(hashId, {
      timeoutMs: ETHSCRIPTIONS_API_TIMEOUT_MS,
      flooredFirst: true,
    });
    if (!ethscription?.ethscription_number) return this.generateFallbackHtml('ethscription', { hashId });

    const item = ethscription.collection_item;
    const image = imageVariant(variant);
    const imageUrl = await this.cardImageUrl(`details-${hashId}${variantSuffix(image)}.png`, () => this.imgSvc.generateEthscriptionShareImage({
      ethscriptionNumber: ethscription.ethscription_number,
      collection: item ? { name: item.collectionName, itemNumber: item.index } : null,
      inscribedAt: ethscription.block_timestamp ? new Date(Number(ethscription.block_timestamp) * 1000) : null,
      mimetype: ethscription.mimetype ?? null,
      content: ethscriptionContent(ethscription),
    }, image));

    const title = item
      ? item.name || `${item.collectionName} #${item.index ?? ethscription.ethscription_number}`
      : `Ethscription #${ethscription.ethscription_number}`;
    const html = this.generateSocialHtml({
      title,
      description: 'Mingo Mart 🦩 by NoMoreLabs',
      image: imageUrl,
      url: `/details/${hashId}`,
      siteName: 'Mingo Mart',
      variant,
    });
    this.toCache(this.pages, key, html);
    return html;
  }

  /**
   * Link preview page for a collection page
   * @param slug The collection slug
   * @param variant Which version of the card (X gets its own, see ImageService)
   * @returns HTML with the collection's name and card image
   */
  async generateCollectionCard(slug: string, variant: CardVariant = 'default'): Promise<string> {
    const key = `collection-${slug}${variantSuffix(variant)}`;
    const cached = this.fromCache(this.pages, key);
    if (cached) return cached;

    try {
      const collection = await this.storageSvc.getCollectionBySlug(slug);
      if (!collection?.active) return this.generateFallbackHtml('collection', { slug });

      // An animated banner or icon makes the default card a GIF
      const image = imageVariant(variant);
      const imageUrl = await this.storedCardImageUrl(`collection-${slug}${variantSuffix(image)}`, ['png', 'gif'], async () => {
        // The card shows the collection's banner, or a few of its items
        const banner = await this.bannerContent(collection.posterHashId);
        const collections = await this.storageSvc.fetchCollectionsWithPreviews();
        const withPreviews = collections.find((c) => c.ethscription.slug === slug)?.ethscription;
        if (!withPreviews) throw new Error(`No previews for ${slug}`);
        return this.imgSvc.generateCollectionSocialImage(withPreviews, withPreviews.previews, image, banner);
      });

      const html = this.generateSocialHtml({
        title: collection.name,
        description: 'Mingo Mart 🦩 by NoMoreLabs',
        image: imageUrl,
        url: `/${slug}`,
        siteName: 'Mingo Mart',
        variant,
      });
      this.toCache(this.pages, key, html);
      return html;
    } catch (error) {
      console.error('Error generating collection card:', error);
      return this.generateFallbackHtml('collection', { slug });
    }
  }

  async generateEthscriptionCardImageUrl(hashId: string): Promise<string> {
    const data = await this.storageSvc.getEthscriptionWithCollectionAndAttributes(hashId);
    if (!data) return `${siteUrl()}/poster.png`;
    return this.cardImageUrl(`details-${hashId}.png`, () => this.buildEthscriptionCardImage(data));
  }

  /**
   * Renders the share card for an ethscription without uploading it (used for Discord
   * notifications, which attach the image directly).
   */
  async generateEthscriptionCardImage(hashId: string): Promise<Buffer | null> {
    try {
      const data = await this.storageSvc.getEthscriptionWithCollectionAndAttributes(hashId);
      if (!data) return null;
      return await this.buildEthscriptionCardImage(data);
    } catch (error) {
      console.error('Failed to render card image:', error);
      return null;
    }
  }

  /** A PNG card image's URL (see storedCardImageUrl) */
  private cardImageUrl(filename: string, build: () => Promise<Buffer>): Promise<string> {
    return this.storedCardImageUrl(filename.replace(/\.png$/, ''), ['png'], async () => ({ buffer: await build(), extension: 'png' }));
  }

  /**
   * The public URL of a card image in storage (static/cards/<name>.<extension>, whichever of the
   * extensions was made last), tagged with when it was made so link-preview sites fetch it again
   * after it changes. Made within the last hour: used as is. Made before: used right away, and made
   * again in the background. Never made, or made before the current design: made now (the site's
   * poster if that fails).
   */
  private async storedCardImageUrl(name: string, extensions: string[], build: () => Promise<CardImage>): Promise<string> {
    const cached = this.fromCache(this.images, name);
    if (cached) return cached;

    const making = this.makeCardImage(name, build);
    const stored = await Promise.all(extensions.map(async (extension) => {
      const url = this.getPublicStorageUrl(`static/cards/${name}.${extension}`);
      return { url, storedAt: await this.storedAt(url) };
    }));
    const newest = stored.filter((s) => s.storedAt !== null).sort((a, b) => b.storedAt - a.storedAt)[0];
    if (newest && newest.storedAt >= CARD_DESIGN_SINCE) return `${newest.url}?v=${newest.storedAt}`;
    return making;
  }

  /** Makes and uploads a card image, once at a time per card */
  private makeCardImage(name: string, build: () => Promise<CardImage>): Promise<string> {
    let making = this.imagesInProgress.get(name);
    if (making) return making;

    making = (async () => {
      try {
        const image = await build();
        await this.storageSvc.uploadCardImage(image.buffer, `${name}.${image.extension}`, image.extension);
        const versioned = `${this.getPublicStorageUrl(`static/cards/${name}.${image.extension}`)}?v=${Date.now()}`;
        this.toCache(this.images, name, versioned);
        return versioned;
      } catch (error) {
        console.error(`Failed to make card image ${name}:`, error);
        return `${siteUrl()}/poster.png`;
      } finally {
        this.imagesInProgress.delete(name);
      }
    })();
    this.imagesInProgress.set(name, making);
    return making;
  }

  /** A collection banner's content (its posterHashId), or null if it has none or none could be fetched */
  private async bannerContent(hashId: string | null | undefined): Promise<Buffer | null> {
    if (!hashId) return null;
    const known = this.banners.get(hashId);
    if (known) return known;
    const item = await this.dataSvc.getEthscriptionByHashId(hashId, { timeoutMs: BANNER_TIMEOUT_MS });
    const content = item ? ethscriptionContent(item) : null;
    if (content) this.banners.set(hashId, content);
    return content;
  }

  /** When the card image in storage was made (ms), or null if there isn't one */
  private async storedAt(url: string): Promise<number | null> {
    try {
      const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(STORED_CHECK_TIMEOUT_MS) });
      if (!response.ok) return null;
      const modified = Date.parse(response.headers.get('last-modified') ?? '');
      return Number.isNaN(modified) ? null : modified;
    } catch {
      return null;
    }
  }

  private fromCache(cache: Map<string, Cached>, key: string): string | null {
    const cached = cache.get(key);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) return cached.value;
    if (cached) cache.delete(key);
    return null;
  }

  private toCache(cache: Map<string, Cached>, key: string, value: string) {
    cache.set(key, { value, timestamp: Date.now() });
  }

  private async buildEthscriptionCardImage(data: EthscriptionData, variant: CardVariant = 'default'): Promise<Buffer> {
    const { ethscription, collection, attributes } = data;

    const transformedAttributes = Object.keys(attributes.values).map((attrKey: string) => {
      const v = Array.isArray(attributes.values[attrKey])
        ? attributes.values[attrKey][0]
        : attributes.values[attrKey];

      const rarity = rarityData[ethscription.slug]?.[v] || Infinity;

      return {
        k: attrKey,
        v,
        rarity
      };
    }).sort((a, b) => (a.rarity || Infinity) - (b.rarity || Infinity));

    return this.imgSvc.generateSocialShareImage({
      ethscription,
      collection,
      attributes: transformedAttributes
    }, variant);
  }

  private getPublicStorageUrl(path: string): string {
    return `${PUBLIC_SUPABASE_URL}/storage/v1/object/public/${path}`;
  }

  /** The link preview page: just the tags bots read */
  private generateSocialHtml(data: {
    title: string;
    description: string;
    image: string;
    url: string;
    siteName: string;
    variant?: CardVariant;
  }): string {
    // X shows the title as a label over the card's bottom-left corner, which the card already
    // fills with the item's name (a blank title shows the domain instead): X gets the flamingo only
    const title = data.variant === 'x' ? X_TITLE : escapeHtml(data.title);
    const description = escapeHtml(data.description);
    const siteName = escapeHtml(data.siteName);
    const url = escapeHtml(`${siteUrl()}${data.url}`);
    const image = escapeHtml(data.image);

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} | ${siteName}</title>

  <!-- Open Graph / Facebook -->
  <meta property="og:type" content="website">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:site_name" content="${siteName}">

  <!-- Twitter -->
  <meta property="twitter:card" content="summary_large_image">
  <meta property="twitter:url" content="${url}">
  <meta property="twitter:title" content="${title}">
  <meta property="twitter:description" content="${description}">
  <meta property="twitter:image" content="${image}">
  <meta property="twitter:site" content="@nomorelabs">

  <!-- Discord -->
  <meta name="theme-color" content="#FF03B4">
</head>
<body></body>
</html>`;
  }

  /**
   * Generate fallback HTML when data is not available
   */
  private generateFallbackHtml(type: 'ethscription' | 'collection', params: { hashId?: string; slug?: string }): string {
    let title = 'Mingo Mart';
    let description = 'Discover unique digital collectibles on Mingo Mart.';

    switch (type) {
      case 'ethscription':
        title = 'Digital Collectible';
        description = `Discover this unique digital collectible on Mingo Mart.`;
        break;
      case 'collection':
        title = `${params.slug} Collection`;
        description = `Explore the ${params.slug} collection on Mingo Mart.`;
        break;
    }

    return this.generateSocialHtml({
      title,
      description,
      image: `${siteUrl()}/poster.png`,
      url: '/',
      siteName: 'Mingo Mart',
    });
  }
}

/** X's title for every card: X shows it as a label over the card */
const X_TITLE = '🦩';

/** X's timeline uses the default card image (its own version only changes the title); X chat has its own */
function imageVariant(variant: CardVariant): CardVariant {
  return variant === 'x' ? 'default' : variant;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The X versions' files and cached pages end in -x or -xchat; the default version's have no suffix */
function variantSuffix(variant: CardVariant): string {
  return variant === 'default' ? '' : `-${variant}`;
}
