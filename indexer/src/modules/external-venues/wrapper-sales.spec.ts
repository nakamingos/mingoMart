import { zeroAddress } from 'viem';
import { getWrapperSales, WrapperOrder } from './wrapper-sales';

const SELLER = '0x000000000000000000000000000000000000000a';
const BUYER = '0x000000000000000000000000000000000000000b';
const ROUTER = '0x000000000000000000000000000000000000000c';
const OTHER = '0x000000000000000000000000000000000000000d';

const transfer = (from: string, to: string, logIndex: number) => ({ from, to, logIndex });

const order = (side: WrapperOrder['side'], maker: string, price: number, logIndex: number): WrapperOrder => ({
  venue: 'opensea', side, maker, price: BigInt(price), logIndex,
});

const blurOrder = (maker: string, price: number, logIndex: number): WrapperOrder => ({
  venue: 'blur', side: 'seller', maker, price: BigInt(price), logIndex,
});

describe('getWrapperSales', () => {
  it('finds the sale of a listing', () => {
    expect(getWrapperSales([transfer(SELLER, BUYER, 1)], [order('seller', SELLER, 100, 2)], ROUTER))
      .toEqual([{ venue: 'opensea', from: SELLER, to: BUYER, price: BigInt(100), logIndex: 2 }]);
  });

  it.each([
    ['buyer first', [order('buyer', BUYER, 200, 2), order('seller', SELLER, 190, 3)], 2],
    ['seller first', [order('seller', SELLER, 190, 2), order('buyer', BUYER, 200, 3)], 3],
  ])("counts an accepted offer once, at the buyer's price (%s)", (_name, orders, logIndex) => {
    expect(getWrapperSales([transfer(SELLER, BUYER, 1)], orders, ROUTER))
      .toEqual([{ venue: 'opensea', from: SELLER, to: BUYER, price: BigInt(200), logIndex }]);
  });

  it('counts a purchase through the called contract once', () => {
    const transfers = [transfer(SELLER, ROUTER, 1), transfer(ROUTER, BUYER, 5)];

    expect(getWrapperSales(transfers, [blurOrder(SELLER, 100, 2)], ROUTER.toUpperCase().replace('0X', '0x')))
      .toEqual([{ venue: 'blur', from: SELLER, to: BUYER, price: BigInt(100), logIndex: 2 }]);
  });

  it('counts an offer accepted through the called contract once', () => {
    const transfers = [transfer(SELLER, ROUTER, 1), transfer(ROUTER, BUYER, 5)];

    expect(getWrapperSales(transfers, [order('buyer', BUYER, 100, 6)], ROUTER))
      .toEqual([{ venue: 'opensea', from: SELLER, to: BUYER, price: BigInt(100), logIndex: 6 }]);
  });

  it('keeps both sales when the called contract resells the token', () => {
    const transfers = [transfer(SELLER, ROUTER, 1), transfer(ROUTER, BUYER, 5)];
    const orders = [order('seller', SELLER, 100, 2), order('buyer', BUYER, 200, 6), order('seller', ROUTER, 190, 7)];

    expect(getWrapperSales(transfers, orders, ROUTER)).toEqual([
      { venue: 'opensea', from: SELLER, to: ROUTER, price: BigInt(100), logIndex: 2 },
      { venue: 'opensea', from: ROUTER, to: BUYER, price: BigInt(200), logIndex: 6 },
    ]);
  });

  it('keeps both sales when a token is bought on Blur and resold on OpenSea', () => {
    const transfers = [transfer(SELLER, ROUTER, 1), transfer(ROUTER, BUYER, 5)];

    expect(getWrapperSales(transfers, [blurOrder(SELLER, 100, 2), order('buyer', BUYER, 200, 6)], ROUTER))
      .toMatchObject([
        { venue: 'blur', from: SELLER, to: ROUTER },
        { venue: 'opensea', from: ROUTER, to: BUYER },
      ]);
  });

  it("doesn't skip someone who isn't the called contract", () => {
    const transfers = [transfer(SELLER, OTHER, 1), transfer(OTHER, BUYER, 5)];

    expect(getWrapperSales(transfers, [order('seller', SELLER, 100, 2)], ROUTER))
      .toMatchObject([{ from: SELLER, to: OTHER }]);
  });

  it("still finds the sale if the order's maker isn't part of the transfer", () => {
    expect(getWrapperSales([transfer(SELLER, BUYER, 1)], [order('buyer', OTHER, 100, 2)], ROUTER))
      .toMatchObject([{ from: SELLER, to: BUYER, price: BigInt(100) }]);
  });

  it("doesn't count wraps, unwraps or plain transfers as sales", () => {
    expect(getWrapperSales([transfer(zeroAddress, BUYER, 1)], [order('seller', SELLER, 100, 2)], ROUTER)).toEqual([]);
    expect(getWrapperSales([transfer(SELLER, zeroAddress, 1)], [order('seller', SELLER, 100, 2)], ROUTER)).toEqual([]);
    expect(getWrapperSales([transfer(SELLER, BUYER, 1)], [], ROUTER)).toEqual([]);
  });
});
