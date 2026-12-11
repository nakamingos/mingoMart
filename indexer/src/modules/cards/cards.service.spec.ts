import { CardsService } from './cards.service';

const hashId = '0x' + 'ab'.repeat(32);
const imageUrl = `https://oafirqjkcmgmjononxiy.supabase.co/storage/v1/object/public/static/cards/details-${hashId}.png`;

const data = {
  ethscription: { hashId, slug: 'test', tokenId: 7, sha: 'sha' },
  collection: { singleName: 'Bird', name: 'Birds' },
  attributes: { values: { Eyes: 'Red' } },
};

// After CARD_DESIGN_SINCE: older stored cards count as outdated and are remade first
const MADE_AT = 'Thu, 10 Dec 2026 12:00:00 GMT';

function setup(stored: boolean, lastModified = MADE_AT) {
  let finishImage: (buffer: Buffer) => void = () => {};
  const imgSvc = {
    generateSocialShareImage: jest.fn(() => new Promise<Buffer>((resolve) => { finishImage = resolve; })),
  };
  const storageSvc = {
    getEthscriptionWithCollectionAndAttributes: jest.fn(async () => data),
    uploadCardImage: jest.fn(async () => {}),
  };
  const fetchMock = jest.fn(async () => ({ ok: stored, headers: new Headers({ 'last-modified': lastModified }) }));
  global.fetch = fetchMock as unknown as typeof fetch;

  const cards = new CardsService(imgSvc as any, storageSvc as any, {} as any);
  return { cards, imgSvc, storageSvc, fetchMock, finishImage: (buffer: Buffer) => finishImage(buffer) };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('CardsService link previews', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('uses a card image already in storage right away, and remakes it in the background', async () => {
    const { cards, imgSvc, storageSvc, finishImage } = setup(true);

    const html = await cards.generateEthscriptionCard(hashId);
    expect(html).toContain(`content="${imageUrl}?v=${Date.parse(MADE_AT)}"`);
    expect(html).toContain('<title>Bird #7 | Mingo Mart</title>');
    expect(imgSvc.generateSocialShareImage).toHaveBeenCalledTimes(1);
    expect(storageSvc.uploadCardImage).not.toHaveBeenCalled();

    finishImage(Buffer.from('png'));
    await settle();
    expect(storageSvc.uploadCardImage).toHaveBeenCalledWith(Buffer.from('png'), `details-${hashId}.png`, 'png');
  });

  it('waits for a card image that was never made', async () => {
    const { cards, storageSvc, finishImage } = setup(false);

    let done = false;
    const pending = cards.generateEthscriptionCard(hashId).then((html) => { done = true; return html; });
    await settle();
    expect(done).toBe(false);

    finishImage(Buffer.from('png'));
    expect(await pending).toMatch(new RegExp(`content="${imageUrl}\\?v=\\d+"`));
    expect(storageSvc.uploadCardImage).toHaveBeenCalledTimes(1);
  });

  it('waits for a new card image when the stored one is from an older design', async () => {
    const { cards, finishImage } = setup(true, 'Mon, 07 Dec 2026 05:00:00 GMT');

    let done = false;
    const pending = cards.generateEthscriptionCard(hashId).then((html) => { done = true; return html; });
    await settle();
    expect(done).toBe(false);

    finishImage(Buffer.from('png'));
    expect(await pending).not.toContain(`v=${Date.parse('Mon, 07 Dec 2026 05:00:00 GMT')}`);
  });

  it('reuses the page for an hour', async () => {
    const { cards, storageSvc, fetchMock, finishImage } = setup(true);

    await cards.generateEthscriptionCard(hashId);
    finishImage(Buffer.from('png'));
    await settle();
    await cards.generateEthscriptionCard(hashId);

    expect(storageSvc.getEthscriptionWithCollectionAndAttributes).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('makes a card for an ethscription outside our collections from the ethscriptions APIs', async () => {
    const imgSvc = { generateEthscriptionShareImage: jest.fn(async () => Buffer.from('png')) };
    const storageSvc = {
      getEthscriptionWithCollectionAndAttributes: jest.fn(async () => null),
      uploadCardImage: jest.fn(async () => {}),
    };
    const dataSvc = {
      getEthscriptionByHashId: jest.fn(async () => ({
        transaction_hash: hashId, ethscription_number: '1000', block_timestamp: '1686900000', mimetype: 'text/plain',
        content_uri: 'data:,hello%20world',
      })),
    };
    global.fetch = jest.fn(async () => ({ ok: false, headers: new Headers() })) as unknown as typeof fetch;

    const cards = new CardsService(imgSvc as any, storageSvc as any, dataSvc as any);
    const html = await cards.generateEthscriptionCard(hashId);

    expect(html).toContain('<title>Ethscription #1000 | Mingo Mart</title>');
    expect(imgSvc.generateEthscriptionShareImage).toHaveBeenCalledWith({
      ethscriptionNumber: '1000',
      collection: null,
      inscribedAt: new Date(1686900000 * 1000),
      mimetype: 'text/plain',
      content: Buffer.from('hello world'),
    }, 'default');
  });

  it('shows the collection Floored has an outside item in', async () => {
    const imgSvc = { generateEthscriptionShareImage: jest.fn(async () => Buffer.from('png')) };
    const storageSvc = { getEthscriptionWithCollectionAndAttributes: jest.fn(async () => null), uploadCardImage: jest.fn(async () => {}) };
    const dataSvc = {
      getEthscriptionByHashId: jest.fn(async () => ({
        transaction_hash: hashId, ethscription_number: '353416', block_timestamp: '1686900000', mimetype: 'image/png',
        collection_item: { slug: 'phunks', collectionName: 'Phunks', name: null, index: 7, totalSupply: 10000 },
      })),
    };
    global.fetch = jest.fn(async () => ({ ok: false, headers: new Headers() })) as unknown as typeof fetch;

    const html = await new CardsService(imgSvc as any, storageSvc as any, dataSvc as any).generateEthscriptionCard(hashId);

    expect(dataSvc.getEthscriptionByHashId).toHaveBeenCalledWith(hashId, expect.objectContaining({ flooredFirst: true }));
    expect(html).toContain('<title>Phunks #7 | Mingo Mart</title>');
    expect(imgSvc.generateEthscriptionShareImage).toHaveBeenCalledWith(expect.objectContaining({
      ethscriptionNumber: '353416',
      collection: { name: 'Phunks', itemNumber: 7 },
    }), 'default');
  });

  it("keeps X's and X chat's versions of a card in their own files, with the item's name as the title", async () => {
    for (const variant of ['x', 'xchat'] as const) {
      const { cards, imgSvc, finishImage } = setup(false);

      const pending = cards.generateEthscriptionCard(hashId, variant);
      await settle();
      finishImage(Buffer.from('png'));
      const html = await pending;

      expect(html).toMatch(new RegExp(`cards/details-${hashId}-${variant}\\.png\\?v=\\d+`));
      expect(html).toContain('<meta property="twitter:title" content="Bird #7">');
      expect(imgSvc.generateSocialShareImage).toHaveBeenCalledWith(expect.anything(), variant);
    }
  });

  it("remakes X's cards made before X's own design change, but not the others", async () => {
    const madeBetween = 'Thu, 10 Dec 2026 12:00:00 GMT'; // after CARD_DESIGN_SINCE, before X's
    const fresh = await setup(true, madeBetween).cards.generateEthscriptionCard(hashId, 'xchat');
    expect(fresh).toContain(`v=${Date.parse(madeBetween)}`);

    const { cards, imgSvc, finishImage } = setup(true, madeBetween);
    const pending = cards.generateEthscriptionCard(hashId, 'x');
    await settle();
    finishImage(Buffer.from('png'));
    expect(await pending).not.toContain(`v=${Date.parse(madeBetween)}`);
    expect(imgSvc.generateSocialShareImage).toHaveBeenCalledWith(expect.anything(), 'x');
  });

  it('escapes names', async () => {
    const { cards, storageSvc } = setup(true);
    storageSvc.getEthscriptionWithCollectionAndAttributes.mockResolvedValueOnce({
      ...data, attributes: { values: { Name: 'Say "hi" <b>' } },
    } as any);

    expect(await cards.generateEthscriptionCard(hashId)).toContain('content="Say &quot;hi&quot; &lt;b&gt;"');
  });
});
