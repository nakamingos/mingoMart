import { Injectable } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

import { fromHex } from 'viem';

import { MarketItem } from '@/models/db';
import { DecodedData, MIME_TYPE_MAP } from '@/models/ethscriptions';

import { environment } from '@environments/environment';

import { Web3Service } from './web3.service';
import { ImageService } from './image.service';

@Injectable({
  providedIn: 'root'
})
export class EthscriptionService {

  constructor(
    private web3Svc: Web3Service,
    private sanitizer: DomSanitizer,
    private imageSvc: ImageService
  ) {}

  /**
   * Processes an item's image data from the blockchain
   * @param item The item object containing the hash ID
   */
  async fetchImage(item: MarketItem | null, transparentVersion: boolean): Promise<DecodedData | null> {
    if (!item) return null;

    let imageData: string | null;
    if (item?.isSupported) {
      imageData = await this.fetchHostedImage(item, transparentVersion);
    } else {
      imageData = await this.fetchOnChainContent(item.hashId)
        ?? (item.imageUri?.startsWith('data:') ? item.imageUri : null)
        ?? await this.fetchApiContent(item.hashId);
    }

    // Shown as unsupported content rather than loading forever
    return this.decodeDataURI(imageData ?? '');
  }

  /**
   * An ethscription's content from its creation transaction. Null if the RPC node doesn't have the
   * transaction: public nodes drop their index of old transactions (ethscription #0 is from 2016).
   */
  private async fetchOnChainContent(hashId: string): Promise<string | null> {
    try {
      const inscriptionTx = await this.web3Svc.getTransactionL1(hashId);
      if (!inscriptionTx) return null;
      const txData = fromHex(inscriptionTx.input || inscriptionTx.data, 'string');
      return txData.replace(/\x00/g, '').replace(/^0x/, '') || null;
    } catch {
      return null;
    }
  }

  /** An ethscription's content as a data URI, from api.ethscriptions.com (mainnet) */
  private async fetchApiContent(hashId: string): Promise<string | null> {
    if (environment.chainId !== 1) return null;
    try {
      const response = await fetch(`https://api.ethscriptions.com/v2/ethscriptions/${hashId}`);
      if (!response.ok) return null;
      const { result } = await response.json();
      if (result?.content_uri) return result.content_uri;
      if (result?.b64_content) return `data:${result.mimetype || 'application/octet-stream'};base64,${result.b64_content}`;
      return null;
    } catch {
      return null;
    }
  }

  async fetchHostedImage(item: MarketItem | null, transparentVersion: boolean): Promise<string | null> {
    const image = await this.imageSvc.fetchSupportedImageBySha((`${item?.sha}${transparentVersion ? '_transparent' : ''}`) as string);

    // Convert ArrayBuffer to base64 string
    const uint8Array = new Uint8Array(image);
    const mimeType = this.detectImageFormat(image);
    const binaryString = uint8Array.reduce((str, byte) => str + String.fromCharCode(byte), '');
    const base64String = btoa(binaryString);

    // Create data URI (assuming it's a PNG - adjust content type if different)
    const dataUri = `data:${mimeType};base64,${base64String}`;

    return dataUri;
  }

  /**
   * Decodes a data URI string into content type, mime type and data
   * Handles base64 encoded data and various content types
   * @param dataURI The data URI string to decode
   * @returns DecodedData object containing type, mimeType and processed data
   */
  private decodeDataURI(dataURI: string): DecodedData {
    if (!dataURI) return { type: 'unsupported', mimeType: '', data: 'No Data URI' };
    if (dataURI.startsWith('https://')) return { type: 'url', mimeType: '', data: dataURI };

    const match = dataURI.match(/^data:([^;,]*)(;[^,]*)?,(.*)$/);
    if (!match) return { type: 'unsupported', mimeType: '', data: 'Invalid Data URI' };

    const mimeType = match[1] || '';
    const isBase64 = match[2]?.includes('base64');
    let data = match[3];

    const makeDataURI = (type: string, d: string, base64 = false) =>
      `data:${type}${base64 ? ';base64' : ''},${d}`;

    const mappedType = MIME_TYPE_MAP[mimeType] || 'unsupported';
    switch (mappedType) {
      case 'image':
        return { type: 'image', mimeType, data: makeDataURI(mimeType, data, isBase64) };
      case 'video':
        return { type: 'video', mimeType, data: makeDataURI(mimeType, data, isBase64) };
      case 'html':
        try {
          const decoded = isBase64 ? atob(data) : decodeURIComponent(data);
          // Inject responsive script and centering styles into the HTML
          const injectContent = `
            <style>
              html, body {
                margin: 0;
                padding: 0;
                display: flex;
                justify-content: center;
                align-items: center;
                min-height: 100vh;
                width: 100%;
                background: none;
              }
              body > * {
                margin: 0 auto;
                max-width: 100%;
              }
            </style>
          `;
          const enhancedHTML = decoded.includes('</head>')
            ? decoded.replace('</head>', `${injectContent}</head>`)
            : `<head>${injectContent}</head>${decoded}`;

          return { type: 'html', mimeType, data: this.sanitizer.bypassSecurityTrustHtml(enhancedHTML) as string };
        } catch (error) {
          console.error('Error processing HTML content:', error);
          return { type: 'unsupported', mimeType, data: 'Error processing HTML content' };
        }
      case 'json':
        try {
          const decoded = isBase64 ? atob(data) : decodeURIComponent(data);
          const json = JSON.parse(decoded);
          return { type: 'json', mimeType, data: JSON.stringify(json, null, 2) };
        } catch {
          return { type: 'unsupported', mimeType, data: 'Error parsing JSON' };
        }
      case 'text':
        try {
          const decoded = isBase64 ? atob(data) : decodeURIComponent(data);
          return { type: 'text', mimeType, data: decoded };
        } catch {
          return { type: 'unsupported', mimeType, data: 'Error decoding text' };
        }
      default:
        return { type: 'unsupported', mimeType, data: `Unsupported MIME type: ${mimeType}` };
    }
  }

  private detectImageFormat(buffer: ArrayBuffer): string {
    const uint8Array = new Uint8Array(buffer);

    // PNG: 89 50 4E 47
    if (uint8Array[0] === 0x89 && uint8Array[1] === 0x50 &&
        uint8Array[2] === 0x4E && uint8Array[3] === 0x47) {
      return 'image/png';
    }

    // JPEG: FF D8 FF
    if (uint8Array[0] === 0xFF && uint8Array[1] === 0xD8 && uint8Array[2] === 0xFF) {
      return 'image/jpeg';
    }

    // GIF: 47 49 46 38
    if (uint8Array[0] === 0x47 && uint8Array[1] === 0x49 &&
        uint8Array[2] === 0x46 && uint8Array[3] === 0x38) {
      return 'image/gif';
    }

    // WebP: starts with "RIFF" and contains "WEBP"
    if (uint8Array[0] === 0x52 && uint8Array[1] === 0x49 &&
        uint8Array[2] === 0x46 && uint8Array[3] === 0x46) {
      // Check for WEBP at offset 8
      if (uint8Array[8] === 0x57 && uint8Array[9] === 0x45 &&
          uint8Array[10] === 0x42 && uint8Array[11] === 0x50) {
        return 'image/webp';
      }
    }

    // Default fallback
    return 'image/png';
  }
}
