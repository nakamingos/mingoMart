import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { createCanvas, Image, registerFont } from 'canvas';
import type { CanvasRenderingContext2D } from 'canvas';

import { Collection, Ethscription } from '@/modules/storage/models/db';
import { optimizePng, PNG_OPTIMIZE_FAST } from '@/utils/png-optimize';
import { readFile } from 'fs/promises';
import path from 'path';
import { siteHost } from '@/utils/site-url';

const PUBLIC_SUPABASE_URL = 'https://oafirqjkcmgmjononxiy.supabase.co';

/** Where the item card's logo sits (the art keeps clear of it) */
const CARD_LOGO = { x: 35, width: 296 };

/**
 * Draws art as large as fits in the box without stretching it: centred across or at the left, and
 * at the bottom of the box (standing on the card's bottom bar) or in the middle.
 */
function drawFitted(
  ctx: CanvasRenderingContext2D,
  img: Image,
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

  async generateSocialShareImage(data: {
    ethscription: Ethscription,
    collection: Collection,
    attributes: {
      k: string,
      v: string,
      rarity: number,
    }[],
  }): Promise<Buffer> {
    const canvasWidth = 1200;
    const canvasHeight = 630;

    const colors = {
      base: '#FF008C',
      green: '#00FF73',
      purple: '#5B28FF',
    };

    const canvas = createCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = colors.base;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    const bottomBarHeight = 200;
    const bottomBarPos = canvasHeight - bottomBarHeight;

    const topBarHeight = 20;
    ctx.fillStyle = colors.green;
    ctx.fillRect(0, 0, canvasWidth, topBarHeight);

    ctx.fillStyle = colors.green;
    ctx.fillRect(0, bottomBarPos, canvasWidth, bottomBarHeight);

    ctx.fillStyle = colors.base;
    ctx.font = '400 48px Pizzascript';
    ctx.fillText(cardText(data.collection.singleName), 34, bottomBarPos + 65);

    ctx.fillStyle = colors.base;
    ctx.font = '400 137px Pizzascript';
    ctx.fillText(`${data.ethscription.tokenId}`, 30, canvasHeight - 40);

    const rightPadding = 60;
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

    ctx.fillStyle = colors.base;
    ctx.fillText(oneOfText, oneOfTextX, rarityLineY);

    ctx.fillStyle = colors.purple;
    ctx.fillText(rarityNumberText, rarityNumberX, rarityLineY);

    if (shouldStackTrait) {
      ctx.fillText(traitLines[0], canvasWidth - rightPadding - firstTraitLineWidth, rarityLineY);
    }

    const traitText = shouldStackTrait ? traitLines[1] : traitLines[0];
    const traitTextWidth = ctx.measureText(traitText).width;
    ctx.fillText(traitText, canvasWidth - rightPadding - traitTextWidth, traitLineY);

    ctx.fillStyle = colors.base;
    ctx.font = '400 45px Pizzascript';
    const text3 = cardText(data.collection.pluralName || `${data.collection.singleName}s`);
    const text3Width = ctx.measureText(text3).width;
    ctx.fillText(text3, canvasWidth - rightPadding - text3Width, collectionLineY);

    const baseImageUrl = `${PUBLIC_SUPABASE_URL}/storage/v1/object/public/static/images`;
    let image: ArrayBuffer | null = null;
    try {
      const response = await fetch(`${baseImageUrl}/${data.ethscription.sha}${data.collection.hasTransparents ? '_transparent' : ''}`);
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      image = await response.arrayBuffer();
    } catch (err) {
      Logger.error('Failed to load inscription image:', err);
      image = null;
    }

    if (image) {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => {
          const imageSize = 400;
          const x = canvasWidth / 2 - imageSize / 2;
          const y = bottomBarPos - imageSize;
          if (img.width > img.height) {
            // Wide art stays as tall as square art and grows to the right, up to the same strip of
            // pink at the card's edge as above the art; wider still, it also grows left, up to that
            // strip beside the logo, and only then gets smaller
            const strip = y - topBarHeight;
            const right = canvasWidth - strip;
            const leftmost = CARD_LOGO.x + CARD_LOGO.width + strip;
            const fullWidth = Math.round(img.width * imageSize / img.height);
            const left = Math.max(leftmost, Math.min(x, right - fullWidth));
            drawFitted(ctx, img, left, y, right - left, imageSize, 'bottom', 'left');
          } else {
            drawFitted(ctx, img, x, y, imageSize, imageSize, 'bottom');
          }
          resolve();
        };
        img.onerror = reject;
        img.src = Buffer.from(image);
      });
    }

    try {
      const logo = new Image();
      const logoSrc = path.join(__dirname, '../../../_static/mmlogo.png');
      await new Promise<void>(async (resolve, reject) => {
        logo.onload = () => {
          ctx.drawImage(
            logo,
            CARD_LOGO.x,
            topBarHeight + 35,
            CARD_LOGO.width,
            60
          );
          resolve();
        };
        logo.onerror = reject;
        logo.src = Buffer.from(await readFile(logoSrc));
      }).catch(() => {
        Logger.error('Failed to load logo');
      });
    } catch (err) {
      Logger.error('Failed to load logo:', err);
    }

    return this.encodeCard(canvas.toBuffer('image/png'));
  }

  async generateCollectionSocialImage(
    collection: Collection,
    previewItems: Ethscription[] = []
  ): Promise<Buffer> {
    const canvasWidth = 1200;
    const canvasHeight = 630;

    console.log(collection);

    const colors = {
      base: '#FF008C',
      green: '#00FF73',
      blue: '#00FFC9',
    };

    const canvas = createCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = colors.base;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    const bottomBarHeight = 140;
    const bottomBarPos = canvasHeight - bottomBarHeight;

    const topBarHeight = 20;
    ctx.fillStyle = colors.green;
    ctx.fillRect(0, 0, canvasWidth, topBarHeight);

    ctx.fillStyle = colors.green;
    ctx.fillRect(0, bottomBarPos, canvasWidth, bottomBarHeight);

    const logoSize = 80;
    const logoY = bottomBarPos + (bottomBarHeight - logoSize) / 2;
    const logoX = 34;

    if (collection.image) {
      const logoBackgroundColor = `#${collection.defaultBackground ?? 'FF03B4'}`;
      ctx.fillStyle = logoBackgroundColor;
      ctx.fillRect(logoX, logoY, logoSize, logoSize);

      try {
        const collectionImage = new Image();
        await new Promise<void>((resolve, reject) => {
          collectionImage.onload = () => {
            drawFitted(ctx, collectionImage, logoX, logoY, logoSize, logoSize, 'center');
            resolve();
          };
          collectionImage.onerror = () => {
            Logger.error('Failed to load collection image');
            resolve();
          };
          if (collection.image.startsWith('data:')) {
            const base64Data = collection.image.split(',')[1];
            collectionImage.src = Buffer.from(base64Data, 'base64');
          } else {
            collectionImage.src = collection.image;
          }
        });
      } catch (err) {
        Logger.error('Failed to load collection image:', err);
      }
    }

    ctx.fillStyle = colors.base;
    ctx.font = '400 48px Pizzascript';
    const collectionNameX = collection.image ? logoX + logoSize + 15 : logoX;
    ctx.fillText(cardText(collection.name), collectionNameX, bottomBarPos + 65);

    ctx.fillStyle = colors.base;
    ctx.font = '400 39px Pizzascript';
    const urlText = cardText(`${siteHost()}/${collection.slug}`);
    ctx.fillText(urlText, collectionNameX, bottomBarPos + 105);

    const baseImageUrl = `${PUBLIC_SUPABASE_URL}/storage/v1/object/public/static/images`;

    if (previewItems.length > 0) {
      const gridSize = Math.min(4, previewItems.length);
      const itemSize = 340;
      const spacing = 0;
      const totalWidth = (itemSize * gridSize) + (spacing * (gridSize - 1));
      const startX = canvasWidth / 2 - totalWidth / 2;
      const startY = bottomBarPos - itemSize;

      for (let i = 0; i < gridSize; i++) {
        const item = previewItems[i];
        const x = startX + (i * (itemSize + spacing));

        try {
          const response = await fetch(`${baseImageUrl}/${item.sha}${collection.hasTransparents ? '_transparent' : ''}`);
          if (response.ok) {
            const imageBuffer = await response.arrayBuffer();
            const img = new Image();
            await new Promise<void>((resolve, reject) => {
              img.onload = () => {
                drawFitted(ctx, img, x, startY, itemSize, itemSize, 'bottom');
                resolve();
              };
              img.onerror = reject;
              img.src = Buffer.from(imageBuffer);
            }).catch(() => {
              ctx.fillStyle = 'rgba(0,0,0,0.2)';
              ctx.fillRect(x, startY, itemSize, itemSize);
            });
          }
        } catch (err) {
          ctx.fillStyle = 'rgba(0,0,0,0.2)';
          ctx.fillRect(x, startY, itemSize, itemSize);
        }
      }
    }

    try {
      const logo = new Image();
      const logoSrc = path.join(__dirname, '../../../_static/mmlogo.png');
      await new Promise<void>(async (resolve, reject) => {
        logo.onload = () => {
          ctx.drawImage(
            logo,
            35,
            topBarHeight + 35,
            400,
            100
          );
          resolve();
        };
        logo.onerror = reject;
        logo.src = Buffer.from(await readFile(logoSrc));
      }).catch(() => {
        Logger.error('Failed to load logo');
      });
    } catch (err) {
      Logger.error('Failed to load logo:', err);
    }

    return this.encodeCard(canvas.toBuffer('image/png'));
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
