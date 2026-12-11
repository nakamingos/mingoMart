import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { Canvas, createCanvas, Image, loadImage, registerFont } from 'canvas';
import type { CanvasRenderingContext2D } from 'canvas';

import { Collection, Ethscription } from '@/modules/storage/models/db';
import { optimizePng, PNG_OPTIMIZE_FAST } from '@/utils/png-optimize';
import { readFile } from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { siteHost } from '@/utils/site-url';

const PUBLIC_SUPABASE_URL = 'https://oafirqjkcmgmjononxiy.supabase.co';

/** Where the item card's logo sits (the art keeps clear of it) */
/**
 * Cards come in three versions (the site's Pages function picks one by the link-preview bot):
 * - default: what Discord, Telegram and the rest show, whole
 * - x: for X, which draws the page title over the bottom-left of the image (so the collection and
 *   number there are left out) and in its mobile chat cuts about 50px off each side (so text and
 *   logos keep 80px from the sides; art may still run closer)
 * - xchat: for X chat (its previews ask as "WhatsApp/2"), which cuts the sides the same way but
 *   shows the title under the image, so the collection and number stay
 */
export type CardVariant = 'default' | 'x' | 'xchat';

interface CardLayout {
  /** Where the Mingo Mart logo starts */
  logoX: number;
  /** Where the bottom-left text (and the collection card's icon) starts */
  labelX: number;
  /** Where the big number starts (the large font's digits start a little right of it) */
  numberX: number;
  /** How far the right-hand text ends from the right side */
  rightEdge: number;
  /** Whether item cards show the collection and number at the bottom left */
  showNumber: boolean;
}

const CARD_LAYOUTS: Record<CardVariant, CardLayout> = {
  default: { logoX: 35, labelX: 34, numberX: 30, rightEdge: 60, showNumber: true },
  // X's timeline doesn't crop cards, but draws the page's title as a label over the bottom-left
  // corner (it can't be turned off: X shows the domain instead), so X's card leaves that corner empty
  x: { logoX: 35, labelX: 34, numberX: 30, rightEdge: 60, showNumber: false },
  // X chat (WhatsApp/2) crops the sides
  xchat: { logoX: 80, labelX: 80, numberX: 76, rightEdge: 80, showNumber: true },
};

const CARD_LOGO_WIDTH = 296;

/** The collection card's preview items: square, standing on the bottom bar */
const COLLECTION_PREVIEW_SIZE = 340;

/** A banner narrower or shorter than this (px) is a placeholder (Darknezz's is one pixel): the card shows the site's poster */
const TINY_BANNER = 8;

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;
const BOTTOM_BAR_HEIGHT = 200;
const CARD_COLORS = { base: '#FF008C', green: '#00FF73', purple: '#5B28FF' };

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** "JUL 1 2023" (UTC) */
function cardDate(date: Date): string {
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()} ${date.getUTCFullYear()}`;
}

/**
 * Art as an image the card can draw. Canvas reads PNG, JPEG, GIF and SVG; anything else sharp can
 * read (WebP, AVIF, TIFF, ...) is turned into a PNG first. Null if neither can read it.
 */
async function loadArt(content: Buffer): Promise<Image | null> {
  try {
    return await loadImage(content);
  } catch {
    try {
      const png = await sharp(content, { animated: false, limitInputPixels: 50_000_000 }).png().toBuffer();
      return await loadImage(png);
    } catch {
      return null;
    }
  }
}

/** An image's frames (one for a still image), each as a canvas, and how long each shows (ms) */
interface Frames {
  frames: Canvas[];
  delays: number[];
  width: number;
  height: number;
}

/** Frames of a PNG, GIF, WebP, ... Null if sharp can't read it. */
async function loadFrames(content: Buffer | null): Promise<Frames | null> {
  if (!content) return null;
  try {
    const image = sharp(content, { animated: true, limitInputPixels: 50_000_000 });
    const meta = await image.metadata();
    const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const count = meta.pages ?? 1;
    const width = info.width;
    const height = count > 1 ? (meta.pageHeight ?? info.height / count) : info.height;
    const frames = Array.from({ length: count }, (_, i) => {
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d');
      const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset + i * width * height * 4, width * height * 4);
      const frame = ctx.createImageData(width, height);
      frame.data.set(pixels);
      ctx.putImageData(frame, 0, 0);
      return canvas;
    });
    // Browsers show very short GIF delays (under 20 ms) as 100 ms
    const delays = frames.map((_, i) => {
      const delay = meta.delay?.[i] ?? 100;
      return delay < 20 ? 100 : delay;
    });
    return { frames, delays, width, height };
  } catch {
    return null;
  }
}

/** An image's content from a data URI or a URL */
async function imageSource(src: string): Promise<Buffer | null> {
  try {
    if (src.startsWith('data:')) return Buffer.from(src.split(',')[1], 'base64');
    const response = await fetch(src);
    return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** Longest a card animation runs before it loops */
const MAX_ANIMATION_MS = 20_000;

/**
 * An animated card's frames: the lead image's frames, repeated until the other animations have
 * each played through at least once (if that fits in MAX_ANIMATION_MS). An image whose loop
 * doesn't fit evenly holds its last frame until the card loops.
 */
function animationSteps(lead: number[], others: number[][]): { at: number; delay: number; leadFrame: number; total: number }[] {
  const sum = (delays: number[]) => delays.reduce((a, b) => a + b, 0);
  const leadLoop = sum(lead);
  const longest = Math.max(leadLoop, ...others.map(sum));
  let loops = Math.ceil(longest / leadLoop);
  if (loops * leadLoop > MAX_ANIMATION_MS) loops = Math.max(1, Math.floor(MAX_ANIMATION_MS / leadLoop));
  const total = loops * leadLoop;
  const steps: { at: number; delay: number; leadFrame: number; total: number }[] = [];
  let at = 0;
  for (let loop = 0; loop < loops; loop++) {
    lead.forEach((delay, leadFrame) => {
      steps.push({ at, delay, leadFrame, total });
      at += delay;
    });
  }
  return steps;
}

/**
 * Which frame an animation is on at a time (ms), holding its last frame after its last full loop
 * (one longer than the whole card is cut off instead)
 */
function frameAt(delays: number[], at: number, total: number): number {
  const loop = delays.reduce((a, b) => a + b, 0);
  const fullLoops = Math.floor(total / loop) * loop;
  if (fullLoops > 0 && at >= fullLoops) return delays.length - 1;
  let rest = at % loop;
  for (let i = 0; i < delays.length; i++) {
    if (rest < delays[i]) return i;
    rest -= delays[i];
  }
  return delays.length - 1;
}

/** A short name for a content type: PNG, GIF, SVG, JPG, TEXT, JSON, HTML, ... */
function formatName(mimetype: string): string {
  const [type, subtype = ''] = mimetype.split(';')[0].trim().split('/');
  if (!type) return 'DATA';
  if (subtype === 'jpeg') return 'JPG';
  if (subtype.startsWith('svg')) return 'SVG';
  if (type === 'text' && (subtype === 'plain' || !subtype)) return 'TEXT';
  return (subtype || type).split('+')[0].toUpperCase().slice(0, 10);
}

/** A word split into pieces that each fit the width (text without spaces, like JSON) */
function breakWord(ctx: CanvasRenderingContext2D, word: string, width: number): string[] {
  if (ctx.measureText(word).width <= width) return [word];
  const pieces: string[] = [];
  let piece = '';
  for (const char of Array.from(word)) {
    if (piece && ctx.measureText(piece + char).width > width) {
      pieces.push(piece);
      piece = '';
    }
    piece += char;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/**
 * Writes short text as large as fits in the box, centred, in the card's green (for text
 * ethscriptions, in place of art). Text too long to fit at a readable size is left out (false).
 */
function drawCardText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, height: number): boolean {
  const words = text.replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (!words.length) return false;

  for (const size of [160, 128, 96, 80, 64, 48, 40, 32]) {
    ctx.font = `400 ${size}px Pizzascript`;
    const lineHeight = Math.round(size * 1.1);
    const wrapped: string[] = [];
    for (const word of words.flatMap((w) => breakWord(ctx, w, width))) {
      const current = wrapped[wrapped.length - 1];
      if (current !== undefined && ctx.measureText(`${current} ${word}`).width <= width) {
        wrapped[wrapped.length - 1] = `${current} ${word}`;
      } else {
        wrapped.push(word);
      }
    }
    if (wrapped.length * lineHeight > height) continue;

    ctx.fillStyle = CARD_COLORS.green;
    const top = y + (height - wrapped.length * lineHeight) / 2;
    wrapped.forEach((line, i) => {
      ctx.fillText(line, x + (width - ctx.measureText(line).width) / 2, top + (i + 0.8) * lineHeight);
    });
    return true;
  }
  return false;
}

/**
 * Draws art as large as fits in the box without stretching it: centred across or at the left, and
 * at the bottom of the box (standing on the card's bottom bar) or in the middle.
 */
function drawFitted(
  ctx: CanvasRenderingContext2D,
  img: Image | Canvas,
  x: number,
  y: number,
  width: number,
  height: number,
  place: 'bottom' | 'center',
  across: 'center' | 'left' = 'center',
) {
  if (!img.width || !img.height) {
    ctx.drawImage(img, x, y, width, height);
    return;
  }
  const scale = Math.min(width / img.width, height / img.height);
  const drawnWidth = Math.round(img.width * scale);
  const drawnHeight = Math.round(img.height * scale);
  const left = across === 'left' ? x : x + Math.round((width - drawnWidth) / 2);
  const top = place === 'bottom' ? y + height - drawnHeight : y + Math.round((height - drawnHeight) / 2);
  ctx.drawImage(img, left, top, drawnWidth, drawnHeight);
}
const RARITY_TRAIT_MAX_WIDTH_RATIO = 0.6;

function splitRarityTraitText(value: string, ctx: CanvasRenderingContext2D, maxWidth: number): string[] {
  const normalized = value.replace(/\s+/g, ' ').trim().toUpperCase();

  if (!normalized || ctx.measureText(normalized).width <= maxWidth) {
    return [normalized];
  }

  const words = normalized.split(' ');
  if (words.length < 2) {
    return [normalized];
  }

  let secondLine = words[words.length - 1];
  let splitIndex = words.length - 1;

  while (splitIndex > 1) {
    const candidate = `${words[splitIndex - 1]} ${secondLine}`;
    if (ctx.measureText(candidate).width > maxWidth) {
      break;
    }

    secondLine = candidate;
    splitIndex--;
  }

  return [
    words.slice(0, splitIndex).join(' '),
    secondLine,
  ].filter(Boolean);
}

function cardText(value: string | number): string {
  return `${value}`.toUpperCase();
}

@Injectable()
export class ImageService implements OnModuleInit {

  onModuleInit() {
    registerFont(path.join(__dirname, '../../../_static/Pizzascript10px-Regular.otf'), { family: 'Pizzascript' });
  }

  /** The share card for an item in one of our collections: its number and rarest trait */
  async generateSocialShareImage(data: {
    ethscription: Ethscription,
    collection: Collection,
    attributes: {
      k: string,
      v: string,
      rarity: number,
    }[],
  }, variant: CardVariant = 'default'): Promise<Buffer> {
    const layout = CARD_LAYOUTS[variant];
    let art: Image | null = null;
    try {
      const url = `${PUBLIC_SUPABASE_URL}/storage/v1/object/public/static/images/${data.ethscription.sha}${data.collection.hasTransparents ? '_transparent' : ''}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      art = await loadArt(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      Logger.error('Failed to load inscription image:', err);
    }

    return this.renderItemCard({
      layout,
      label: cardText(data.collection.singleName),
      number: `${data.ethscription.tokenId}`,
      art,
      drawDetails: (ctx) => {
        const canvasWidth = CARD_WIDTH;
        const bottomBarPos = CARD_HEIGHT - BOTTOM_BAR_HEIGHT;
        const rightPadding = layout.rightEdge;
        const rarityLineY = bottomBarPos + 65;
        const traitLineY = bottomBarPos + 110;
        const collectionLineY = bottomBarPos + 155;
        const oneOfText = 'ONE OF';
        const rarityNumberText = `${data.attributes[0].rarity}`;
        ctx.font = '400 45px Pizzascript';
        const traitLines = splitRarityTraitText(
          `${data.attributes[0].v}`,
          ctx,
          canvasWidth * RARITY_TRAIT_MAX_WIDTH_RATIO,
        );
        const shouldStackTrait = traitLines.length > 1;
        const rarityNumberWidth = ctx.measureText(rarityNumberText).width;
        const oneOfTextWidth = ctx.measureText(oneOfText).width;
        const firstTraitLineWidth = shouldStackTrait ? ctx.measureText(traitLines[0]).width : 0;
        const rarityNumberX = canvasWidth - rightPadding - rarityNumberWidth - (shouldStackTrait ? firstTraitLineWidth + 15 : 0);
        const oneOfTextX = rarityNumberX - oneOfTextWidth - 15;

        ctx.fillStyle = CARD_COLORS.base;
        ctx.fillText(oneOfText, oneOfTextX, rarityLineY);

        ctx.fillStyle = CARD_COLORS.purple;
        ctx.fillText(rarityNumberText, rarityNumberX, rarityLineY);

        if (shouldStackTrait) {
          ctx.fillText(traitLines[0], canvasWidth - rightPadding - firstTraitLineWidth, rarityLineY);
        }

        const traitText = shouldStackTrait ? traitLines[1] : traitLines[0];
        const traitTextWidth = ctx.measureText(traitText).width;
        ctx.fillText(traitText, canvasWidth - rightPadding - traitTextWidth, traitLineY);

        ctx.fillStyle = CARD_COLORS.base;
        // The collection's full name: several share a plural ("Comrades")
        const text3 = cardText(data.collection.name || data.collection.pluralName || `${data.collection.singleName}s`);
        const text3Width = ctx.measureText(text3).width;
        ctx.fillText(text3, canvasWidth - rightPadding - text3Width, collectionLineY);
      },
    });
  }

  /**
   * The share card for any other ethscription: "ETHSCRIPTION", its ethscription number, and when it
   * was inscribed, its size and format. An image is drawn as art; plain text is written in its
   * place, and anything else that can't be drawn (HTML, video, ...) shows its format there.
   */
  async generateEthscriptionShareImage(data: {
    ethscriptionNumber: string | number;
    /** For an item in a collection Floored knows: the collection's name and the item's number */
    collection?: { name: string; itemNumber: string | number | null } | null;
    inscribedAt: Date | null;
    mimetype: string | null;
    content: Buffer | null;
  }, variant: CardVariant = 'default'): Promise<Buffer> {
    const layout = CARD_LAYOUTS[variant];
    const mimetype = (data.mimetype ?? '').toLowerCase();
    let art: Image | null = null;
    if (data.content && mimetype.startsWith('image/')) {
      art = await loadArt(data.content);
    }
    const text = !art && data.content && mimetype.startsWith('text/plain')
      ? data.content.toString('utf8').trim()
      : null;

    const format = formatName(mimetype);
    const details = [
      { text: 'INSCRIBED', color: CARD_COLORS.base },
      { text: data.inscribedAt ? cardDate(data.inscribedAt) : '', color: CARD_COLORS.purple },
      { text: art?.width && art?.height ? `${art.width}X${art.height} ${format}` : format, color: CARD_COLORS.base },
    ];

    return this.renderItemCard({
      layout,
      label: data.collection ? cardText(data.collection.name) : 'ETHSCRIPTION',
      number: `#${data.collection?.itemNumber ?? data.ethscriptionNumber}`,
      art,
      text,
      placeholder: format,
      drawDetails: (ctx) => {
        const bottomBarPos = CARD_HEIGHT - BOTTOM_BAR_HEIGHT;
        ctx.font = '400 45px Pizzascript';
        details.forEach((line, i) => {
          if (!line.text) return;
          ctx.fillStyle = line.color;
          ctx.fillText(line.text, CARD_WIDTH - layout.rightEdge - ctx.measureText(line.text).width, bottomBarPos + 65 + i * 45);
        });
      },
    });
  }

  /** An item card: logo, art (or text) above the bottom bar, label and number on the left */
  private async renderItemCard(card: {
    label: string;
    number: string;
    art: Image | null;
    text?: string | null;
    /** Written in place of art when there's no art, and no text or too much of it */
    placeholder?: string;
    layout: CardLayout;
    drawDetails: (ctx: CanvasRenderingContext2D) => void;
  }): Promise<Buffer> {
    const layout = card.layout;
    const canvasWidth = CARD_WIDTH;
    const canvasHeight = CARD_HEIGHT;

    const canvas = createCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = CARD_COLORS.base;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    const bottomBarPos = canvasHeight - BOTTOM_BAR_HEIGHT;
    const topBarHeight = 20;
    ctx.fillStyle = CARD_COLORS.green;
    ctx.fillRect(0, 0, canvasWidth, topBarHeight);
    ctx.fillRect(0, bottomBarPos, canvasWidth, BOTTOM_BAR_HEIGHT);

    if (layout.showNumber) {
      ctx.fillStyle = CARD_COLORS.base;
      ctx.font = '400 48px Pizzascript';
      ctx.fillText(card.label, layout.labelX, bottomBarPos + 65);

      ctx.fillStyle = CARD_COLORS.base;
      ctx.font = '400 137px Pizzascript';
      ctx.fillText(card.number, layout.numberX, canvasHeight - 40);
    }

    card.drawDetails(ctx);

    const imageSize = 400;
    const x = canvasWidth / 2 - imageSize / 2;
    const y = bottomBarPos - imageSize;
    // The same strip of pink above the art, at the card's right edge and beside the logo
    const strip = y - topBarHeight;
    const right = canvasWidth - strip;
    const leftmost = layout.logoX + CARD_LOGO_WIDTH + strip;

    const img = card.art;
    if (img) {
      if (img.width > img.height) {
        // Wide art stays as tall as square art and grows to the right, up to the strip at the
        // card's edge; wider still, it also grows left, up to the strip beside the logo, and only
        // then gets smaller
        const fullWidth = Math.round(img.width * imageSize / img.height);
        const left = Math.max(leftmost, Math.min(x, right - fullWidth));
        drawFitted(ctx, img, left, y, right - left, imageSize, 'bottom', 'left');
      } else {
        drawFitted(ctx, img, x, y, imageSize, imageSize, 'bottom');
      }
    } else {
      const wrote = !!card.text && drawCardText(ctx, card.text, leftmost, y, right - leftmost, imageSize);
      if (!wrote && card.placeholder) drawCardText(ctx, card.placeholder, leftmost, y, right - leftmost, imageSize);
    }

    try {
      const logo = await loadImage(await readFile(path.join(__dirname, '../../../_static/mmlogo.png')));
      ctx.drawImage(logo, layout.logoX, topBarHeight + 35, CARD_LOGO_WIDTH, 60);
    } catch (err) {
      Logger.error('Failed to load logo:', err);
    }

    return this.encodeCard(canvas.toBuffer('image/png'));
  }

  /**
   * The share card for a collection: its banner (or a few of its items) standing on the bottom bar,
   * the Mingo Mart logo above, and the collection's icon, name and link in the bar. When the banner
   * or icon is animated, the card is an animated GIF (X's version too).
   * @param banner The banner's content (the collection's posterHashId), or null to show items
   */
  async generateCollectionSocialImage(
    collection: Collection,
    previewItems: Ethscription[] = [],
    variant: CardVariant = 'default',
    banner: Buffer | null = null,
  ): Promise<{ buffer: Buffer; extension: 'png' | 'gif' }> {
    const layout = CARD_LAYOUTS[variant];
    const bannerFrames = banner ? await loadFrames(banner) : null;
    // A placeholder banner (Darknezz's is one pixel): the site's poster fills the card above the bar
    const placeholder = !!bannerFrames && (bannerFrames.width < TINY_BANNER || bannerFrames.height < TINY_BANNER);
    const hasBanner = !!bannerFrames && !placeholder;
    let poster: Image | null = null;
    if (placeholder) {
      try {
        poster = await loadImage(await readFile(path.join(__dirname, '../../../_static/poster.png')));
      } catch (err) {
        Logger.error('Failed to load poster:', err);
      }
    }
    const iconFrames = collection.image ? await loadFrames(await imageSource(collection.image)) : null;
    const previews = hasBanner || poster ? [] : await this.loadPreviews(collection, previewItems.slice(0, 4));

    let logo: Image | null = null;
    try {
      logo = await loadImage(await readFile(path.join(__dirname, '../../../_static/mmlogo.png')));
    } catch (err) {
      Logger.error('Failed to load logo:', err);
    }

    const draw = (ctx: CanvasRenderingContext2D, icon: Canvas | null, bannerImage: Canvas | null) => {
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = CARD_COLORS.base;
      ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

      const bottomBarHeight = 140;
      const bottomBarPos = CARD_HEIGHT - bottomBarHeight;
      const topBarHeight = 20;
      ctx.fillStyle = CARD_COLORS.green;
      ctx.fillRect(0, 0, CARD_WIDTH, topBarHeight);
      ctx.fillRect(0, bottomBarPos, CARD_WIDTH, bottomBarHeight);

      const logoSize = 80;
      const logoY = bottomBarPos + (bottomBarHeight - logoSize) / 2;
      const nameText = cardText(collection.name);
      const urlText = cardText(`${siteHost()}/${collection.slug}`);

      // The collection's icon, name and link at the bottom left
      const iconX = layout.labelX;

      if (icon) {
        // Stored with or without its #
        ctx.fillStyle = `#${(collection.defaultBackground ?? 'FF03B4').replace(/^#/, '')}`;
        ctx.fillRect(iconX, logoY, logoSize, logoSize);
        drawFitted(ctx, icon, iconX, logoY, logoSize, logoSize, 'center');
      }

      const textX = icon ? iconX + logoSize + 15 : iconX;
      ctx.fillStyle = CARD_COLORS.base;
      ctx.font = '400 48px Pizzascript';
      ctx.fillText(nameText, textX, bottomBarPos + 65);
      ctx.font = '400 39px Pizzascript';
      ctx.fillText(urlText, textX, bottomBarPos + 105);

      const rowTop = bottomBarPos - COLLECTION_PREVIEW_SIZE;
      if (bannerImage) {
        // As large as fits in the preview row, the default card's logo distance from the sides (the
        // same on X, where a wide one may lose a little at the edges)
        const scale = Math.min((CARD_WIDTH - 2 * CARD_LAYOUTS.default.logoX) / bannerImage.width, COLLECTION_PREVIEW_SIZE / bannerImage.height);
        const width = Math.round(bannerImage.width * scale);
        const height = Math.round(bannerImage.height * scale);
        // Big banners are photos or detailed art: smooth them when shrinking
        ctx.imageSmoothingEnabled = scale < 1;
        ctx.drawImage(bannerImage, Math.round((CARD_WIDTH - width) / 2), bottomBarPos - height, width, height);
        ctx.imageSmoothingEnabled = false;
      } else if (previews.length > 0) {
        const startX = CARD_WIDTH / 2 - (COLLECTION_PREVIEW_SIZE * previews.length) / 2;
        previews.forEach((img, i) => {
          const x = startX + i * COLLECTION_PREVIEW_SIZE;
          if (img) {
            drawFitted(ctx, img, x, rowTop, COLLECTION_PREVIEW_SIZE, COLLECTION_PREVIEW_SIZE, 'bottom');
          } else {
            ctx.fillStyle = 'rgba(0,0,0,0.2)';
            ctx.fillRect(x, rowTop, COLLECTION_PREVIEW_SIZE, COLLECTION_PREVIEW_SIZE);
          }
        });
      }

      if (poster) {
        // Covering everything between the top bar and the bottom bar (its logo is the card's logo)
        const scale = Math.max(CARD_WIDTH / poster.width, (bottomBarPos - topBarHeight) / poster.height);
        const width = Math.round(poster.width * scale);
        const height = Math.round(poster.height * scale);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, topBarHeight, CARD_WIDTH, bottomBarPos - topBarHeight);
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(poster, Math.round((CARD_WIDTH - width) / 2), Math.round(topBarHeight + (bottomBarPos - topBarHeight - height) / 2), width, height);
        ctx.restore();
        ctx.imageSmoothingEnabled = false;
      } else if (logo) {
        // At its own proportions, centred in the pink band above the banner or previews
        const bandBottom = bannerImage || previews.length > 0 ? rowTop : bottomBarPos;
        const height = 80;
        const width = Math.round(height * logo.width / logo.height);
        ctx.drawImage(logo, layout.logoX, Math.round(topBarHeight + (bandBottom - topBarHeight - height) / 2), width, height);
      }
    };

    const bannerAnim = hasBanner ? bannerFrames : null;
    const animated = (bannerAnim?.frames.length ?? 1) > 1 || (iconFrames?.frames.length ?? 1) > 1;
    if (!animated) {
      const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
      draw(canvas.getContext('2d'), iconFrames?.frames[0] ?? null, bannerAnim?.frames[0] ?? null);
      // The poster's grain takes the optimizer seconds for a few percent, so it's skipped there
      const png = canvas.toBuffer('image/png');
      return { buffer: poster ? png : await this.encodeCard(png), extension: 'png' };
    }

    // The banner sets the pace when both move; the icon shows whatever frame it's on
    const lead = bannerAnim && bannerAnim.frames.length > 1 ? bannerAnim : iconFrames;
    const others = [bannerAnim, iconFrames].filter((f) => f && f !== lead && f.frames.length > 1);
    const steps = animationSteps(lead.delays, others.map((f) => f.delays));

    const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
    const ctx = canvas.getContext('2d');
    const frames: Buffer[] = [];
    for (const step of steps) {
      const at = (f: Frames | null) => !f ? null : f === lead ? f.frames[step.leadFrame] : f.frames[frameAt(f.delays, step.at, step.total)];
      draw(ctx, at(iconFrames), at(bannerAnim));
      frames.push(Buffer.from(ctx.getImageData(0, 0, CARD_WIDTH, CARD_HEIGHT).data));
    }
    const buffer = await sharp(Buffer.concat(frames), {
      raw: { width: CARD_WIDTH, height: CARD_HEIGHT * frames.length, channels: 4, pageHeight: CARD_HEIGHT },
    }).gif({ delay: steps.map((s) => s.delay), loop: 0, dither: 0, effort: 7, interFrameMaxError: 0 }).toBuffer();
    return { buffer, extension: 'gif' };
  }

  /** The collection's preview items' images (null where one couldn't be loaded) */
  private async loadPreviews(collection: Collection, items: Ethscription[]): Promise<(Image | null)[]> {
    const baseImageUrl = `${PUBLIC_SUPABASE_URL}/storage/v1/object/public/static/images`;
    return Promise.all(items.map(async (item) => {
      try {
        const response = await fetch(`${baseImageUrl}/${item.sha}${collection.hasTransparents ? '_transparent' : ''}`);
        if (!response.ok) return null;
        return await loadArt(Buffer.from(await response.arrayBuffer()));
      } catch {
        return null;
      }
    }));
  }

  /**
   * Lossless re-encode of a rendered card (pixel-identical, typically ~30% smaller).
   * Uses the fast search so request-time card generation stays quick (~250 ms).
   */
  private async encodeCard(png: Buffer): Promise<Buffer> {
    const result = await optimizePng(png, PNG_OPTIMIZE_FAST);
    return result.buffer;
  }
}
