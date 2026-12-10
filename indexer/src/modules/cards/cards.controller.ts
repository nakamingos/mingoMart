import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { Response } from 'express';

import { CardsService } from './cards.service';
import { CardVariant } from './services/image.service';

/** ?for=x or ?for=xchat: X's or X chat's version of the card (the site's Pages function asks for them) */
const variantFor = (value?: string): CardVariant => (value === 'x' || value === 'xchat' ? value : 'default');

@Controller('cards')
export class CardsController {

  constructor(
    private readonly cardsSvc: CardsService
  ) {}

  /**
   * Generate social share HTML for an ethscription details page
   * @param hashId The transaction hash ID
   * @returns HTML with proper meta tags
   */
  @Get('ethscription/:hashId')
  async getEthscriptionCard(@Param('hashId') hashId: string, @Query('for') variant: string, @Res() res: Response): Promise<void> {
    const html = await this.cardsSvc.generateEthscriptionCard(hashId, variantFor(variant));
    res.setHeader('content-type', 'text/html');
    res.setHeader('cache-control', 'public, max-age=300'); // 5 minute cache
    res.send(html);
  }

  /**
   * Generate social share HTML for a collection page
   * @param slug The collection slug
   * @returns HTML with proper meta tags
   */
  @Get('collection/:slug')
  async getCollectionCard(@Param('slug') slug: string, @Query('for') variant: string, @Res() res: Response): Promise<void> {
    const html = await this.cardsSvc.generateCollectionCard(slug, variantFor(variant));
    res.setHeader('content-type', 'text/html');
    res.setHeader('cache-control', 'public, max-age=300'); // 5 minute cache
    res.send(html);
  }
}
