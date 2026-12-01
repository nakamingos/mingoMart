import { Injectable } from '@angular/core';

import { INode, stringify } from 'svgson';
import tinycolor from 'tinycolor2';
import * as UPNG from 'upng-js';

import { ColorService } from './color.service';

@Injectable({
  providedIn: 'root'
})
export class PixelArtService {

  constructor(private colorSvc: ColorService) {}

  /**
   * Processes a pixel art image and converts it to a 2D array of colors
   * @param buffer ArrayBuffer of the image
   * @returns Promise resolving to a 2D array of colors
   */
  public async processPixelArtImage(buffer: ArrayBuffer): Promise<string[][]> {
    try {
      // Decode PNG using UPNG (browser-compatible)
      const png = UPNG.decode(buffer);

      // Convert UPNG data to our format
      const pixelArtData = this.convertUpngToPixelArtFormat(png);
      return pixelArtData;
    } catch (error) {
      throw new Error(`PNG processing failed: ${error}`);
    }
  }

  /**
   * Converts UPNG data directly to a 2D array of colors (no canvas involved)
   * @param png PNG data from UPNG
   * @returns 2D array of colors
   */
  private convertUpngToPixelArtFormat(png: any): string[][] {
    const { width, height } = png;
    const pixelArtData: string[][] = [];

    const rgbaData = this.toRgba(png);

    for (let y = 0; y < height; y++) {
      const row: string[] = [];
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const r = rgbaData[index];
        const g = rgbaData[index + 1];
        const b = rgbaData[index + 2];
        const a = rgbaData[index + 3];

        const colorCode = this.colorSvc.rgbaToHex(r, g, b, a);
        row.push(colorCode);
      }
      pixelArtData.push(row);
    }

    return pixelArtData;
  }

  /**
   * Converts a decoded PNG to RGBA. Only includes the first frame.
   *
   * Every fully transparent pixel becomes #00000000, which isn't drawn. Some have other colors, like
   * the data hidden in some Misprint Mingos, and would be drawn as solid.
   *
   * A grayscale PNG (color type 0) can make one shade transparent. UPNG ignores it if it's 0
   * (black), because it checks whether the value is truthy, so those pixels would be solid black.
   */
  private toRgba(png: any): Uint8Array {
    const rgba = new Uint8Array(UPNG.toRGBA8(png)[0]);

    const isBlackTransparent = png.ctype === 0 && png.tabs.tRNS === 0;

    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 0 || (isBlackTransparent && rgba[i] === 0)) rgba.fill(0, i, i + 4);
    }

    return rgba;
  }

  /**
   * Strips colors from a SVG node based on predefined filters
   * @param node SVG node to process
   * @returns Processed SVG node with colors stripped
   */
  stripColors(node: INode, slug: string): INode {
    const colorMap: Record<string, number> = {};

    // Get image dimensions from viewBox attribute
    const viewBox = node.attributes?.viewBox?.split(' ') || [];
    const width = parseInt(viewBox[2]) || 0;
    const height = parseInt(viewBox[3]) || 0;

    // Background edge detection is intentionally disabled now that splash previews
    // prefer pre-cut transparent assets. Keeping this here documents the old
    // heuristic without letting it remove foreground colors by accident.
    // const backgroundColors = node.children.filter((child) => child.attributes.x === '0');
    const backgroundColors: string[] = [];
    const filters = this.getStripFilters(
      backgroundColors,
      node.children.map((child) => child.attributes.fill),
      slug
    );
    // console.log({width, height, filters});

    for (const child of node.children) {
      if (child.name === 'rect' && child.attributes?.fill) {
        const color = tinycolor(child.attributes.fill);
        const brightness = tinycolor(color).getBrightness();
        const alpha = (brightness / 255);
        const opaque = tinycolor({ r: 0, g: 0, b: 0, a: (1 - alpha) });

        colorMap[child.attributes.fill] = (colorMap[child.attributes.fill] || 0) + 1;

        // Remove Skin Tone
        if (filters.indexOf(child.attributes.fill) > -1) child.attributes.fill = '#00000000';
        // Remove Transparent
        else if (child.attributes.fill === '#000000ff') continue;
        else child.attributes.fill = opaque.toString('hex8');
      }
    }

    // console.log(colorMap);
    return node;

    // // Display colors with visual styling
    // removable.forEach(color => {
    //   console.log(`%c${color}`, `background-color: ${color}; color: black; padding: 2px 8px; border-radius: 4px;`);
    // });

    // Or display all at once (simpler approach)
    // console.log('Removable colors:');
    // removable.forEach(color => {
    //   console.log(`%c ${color} `, `background-color: ${color}; color: black; padding: 2px 8px; border-radius: 4px; margin: 2px; display: inline-block;`);
    // });
  }

  stripColorsToPngDataUri(buffer: ArrayBuffer, slug: string): string {
    const png = UPNG.decode(buffer);
    const { width, height } = png;
    const rgbaData = this.toRgba(png);
    const outputData = new Uint8Array(rgbaData.length);
    const allFills: string[] = [];
    // See stripColors(): this used to collect left-edge/background fills, but
    // transparent splash assets should not need automatic background removal.
    // const backgroundFills: string[] = [];
    const backgroundFills: string[] = [];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const fill = this.rgbaDataToFill(rgbaData, index);
        if (fill === '#00000000') continue;

        allFills.push(fill);
        // if (x === 0) backgroundFills.push(fill);
      }
    }

    const filters = this.getStripFilters(backgroundFills, allFills, slug);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const fill = this.rgbaDataToFill(rgbaData, index);

        if (fill === '#00000000' || filters.includes(fill)) {
          outputData[index] = 0;
          outputData[index + 1] = 0;
          outputData[index + 2] = 0;
          outputData[index + 3] = 0;
          continue;
        }

        if (fill === '#000000ff') {
          outputData[index] = 0;
          outputData[index + 1] = 0;
          outputData[index + 2] = 0;
          outputData[index + 3] = 255;
          continue;
        }

        const brightness = tinycolor(fill).getBrightness();
        const alpha = 1 - (brightness / 255);
        outputData[index] = 0;
        outputData[index + 1] = 0;
        outputData[index + 2] = 0;
        outputData[index + 3] = Math.round(alpha * 255);
      }
    }

    const strippedPng = UPNG.encode([outputData.buffer], width, height, 0);
    return `data:image/png;base64,${this.arrayBufferToBase64(strippedPng)}`;
  }

  private rgbaDataToFill(rgbaData: Uint8Array, index: number): string {
    const r = rgbaData[index];
    const g = rgbaData[index + 1];
    const b = rgbaData[index + 2];
    const a = rgbaData[index + 3];
    return `#${this.colorSvc.rgbaToHex(r, g, b, a)}`;
  }

  private getStripFilters(backgroundFills: string[], allFills: string[], slug: string): string[] {
    let removable: string[] = [];
    if (slug === 'unpunks') {
      removable = [...new Set(allFills
        .filter((fill) => fill.startsWith('#c') || fill.startsWith('#bb') || fill.startsWith('#ba') || fill.startsWith('#bd') || fill.startsWith('#be') || fill.startsWith('#bc') || fill.startsWith('#bf')))];
    }

    return [
      ...new Set(backgroundFills),
      ...[
        // Phunks
        '#ffffffff', // White
        '#ead9d9ff', // Albino Skin Tone
        '#dbb180ff', // Light Skin Tone
        '#ae8b61ff', // Mid Skin Tone
        '#713f1dff', // Dark Skin Tone
        '#7da269ff', // Zombie Skin Tone
        '#352410ff', // Ape Skin Tone
        '#c8fbfbff', // Alien Skin Tone

        // Dystophunks
        '#dbb180ff', // Light Skin Tone
        '#ead9d9ff', // Pink
        '#73aa57ff', // Zombie Skin Tone
        '#cba68cff', // Skin Tone
        '#c3ff01ff', // Yellow/Green

        // Mingos
        '#79a4f9ff', // Mingos background
        '#78a4f9ff', // Mingos background
        '#78a4f8ff', // Mingos background
        '#79a5f8ff', // Mingos background
        '#78a5f9ff', // Mingos background
        '#78a5f8ff', // Mingos background
        '#79a4f8ff', // Mingos background
        '#79a5f9ff', // Mingos background
        '#648596ff', // Mingos background

        // Unpunks
        ...removable,
      ]
    ];
  }

  /**
   * Converts a 2D array of colors to an SVG node
   * @param arr 2D array of colors
   * @returns SVG node
   */
  convertToSvg(arr: string[][]): INode {
    const width = arr[0].length;
    const height = arr.length;

    const svg: INode = {
      name: 'svg',
      type: 'element',
      attributes: {
        xmlns: 'http://www.w3.org/2000/svg',
        viewBox: `0 0 ${width} ${height}`,
        width: `${width}`,
        height: `${height}`,
      },
      children: [],
      value: ''
    };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const color = arr[y][x];
        if (color === '00000000') continue;

        // console.log({x, y, width, height, color});
        const rect: INode = {
          name: 'rect',
          type: 'element',
          attributes: {
            x: `${x}`,
            y: `${y}`,
            width: '1',
            height: '1',
            fill: `#${color}`,
            'shape-rendering': 'crispEdges',
          },
          children: [],
          value: ''
        };
        svg.children.push(rect);
      }
    }

    return svg;
  }

  /**
   * Converts an SVG node to a Base64 string
   * @param node SVG node
   * @returns Base64 string
   */
  convertToBase64(node: INode): string {
    const string = stringify(node);
    const base64 = btoa(string);
    return `data:image/svg+xml;base64,${base64}`;
  }

  /**
   * Converts an ArrayBuffer to a base64 string
   * @param buffer ArrayBuffer to convert
   * @returns Base64 string
   */
  arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
}
