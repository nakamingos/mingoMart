import { expect } from "chai";
import hre from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type {
  MingoMartAuctionHouse,
  MockPoints,
  Points,
  ToggleRejectEtherAuctionParticipant,
} from "../../typechain-types/index.js";

const connection = await hre.network.create();
const { ethers } = connection;

const POINTS = "contracts/V1MingoMart/Points.sol:Points";

describe("MingoMartAuctionHouse", function () {
  let house: MingoMartAuctionHouse;
  let houseAddress: string;
  let points: MockPoints;
  let owner: HardhatEthersSigner;
  let alice: HardhatEthersSigner; // seller
  let bob: HardhatEthersSigner; // bidder
  let charlie: HardhatEthersSigner; // bidder
  let dave: HardhatEthersSigner; // fee recipient / bystander

  const itemA = ethers.id("mingomart-auction-item-A");
  const itemB = ethers.id("mingomart-auction-item-B");
  const SIGNATURE = ethers.id("DEPOSIT_AND_AUCTION_SIGNATURE");

  const HOUR = 3600n;
  const DAY = 24n * HOUR;
  const DEFAULT_DURATION = DAY;
  const DEFAULT_INCREMENT = 10n;
  const DEFAULT_TIME_BUFFER = 15n * 60n;
  const feeBps = 250n;

  const word = (value: bigint) => ethers.zeroPadValue(ethers.toBeHex(value), 32);

  /** hashId, the signature, then the optional duration / increment / time buffer / reserve words. */
  function auctionCalldata(
    hashId: string,
    optional: bigint[] = [],
    signature = SIGNATURE
  ) {
    return ethers.concat([hashId, signature, ...optional.map(word)]);
  }

  async function depositAndAuction(
    signer: HardhatEthersSigner,
    hashId: string,
    optional: bigint[] = []
  ) {
    return signer.sendTransaction({
      to: houseAddress,
      data: auctionCalldata(hashId, optional),
    });
  }

  async function latestTimestamp() {
    return BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
  }

  async function blockTimestampOf(tx: { hash: string }) {
    const receipt = await ethers.provider.getTransactionReceipt(tx.hash);
    return BigInt((await ethers.provider.getBlock(receipt!.blockNumber))!.timestamp);
  }

  /** Mine a block at exactly `timestamp`; the next transaction lands at least a second later. */
  async function mineAt(timestamp: bigint) {
    await ethers.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
    await ethers.provider.send("evm_mine", []);
  }

  async function mineBlocks(count: number) {
    for (let i = 0; i < count; i++) {
      await ethers.provider.send("evm_mine", []);
    }
  }

  /** Move past the auction's end, and past the 5-block escrow cooldown. */
  async function endAuction(seller: string, hashId: string) {
    await mineBlocks(5);
    const auction = await house.getAuction(seller, hashId);
    const now = await latestTimestamp();
    if (now < auction.endTime) await mineAt(auction.endTime);
  }

  async function deployRejectingParticipant() {
    const factory = await ethers.getContractFactory("ToggleRejectEtherAuctionParticipant");
    return (await factory.deploy()) as ToggleRejectEtherAuctionParticipant;
  }

  async function enableFees(recipient = dave.address, bps = feeBps) {
    await house.setMarketplaceFeeRecipient(recipient);
    await house.setMarketplaceFeeBps(bps);
  }

  beforeEach(async function () {
    [owner, alice, bob, charlie, dave] = await ethers.getSigners();

    const pointsFactory = await ethers.getContractFactory("MockPoints");
    points = (await pointsFactory.deploy()) as MockPoints;

    const houseFactory = await ethers.getContractFactory("MingoMartAuctionHouse");
    house = (await houseFactory.deploy(await points.getAddress())) as MingoMartAuctionHouse;
    houseAddress = await house.getAddress();
  });

  describe("deployment and admin", function () {
    it("starts with the points address, the deployer as owner, and no fee", async function () {
      expect(await house.pointsAddress()).to.equal(await points.getAddress());
      expect(await house.owner()).to.equal(owner.address);
      expect(await house.auctionId()).to.equal(0);
      expect(await house.marketplaceFeeBps()).to.equal(0);
      expect(await house.marketplaceFeeRecipient()).to.equal(ethers.ZeroAddress);
      expect(await house.auctionPointsFeeUnit()).to.equal(ethers.parseEther("0.00001"));
      expect(await house.paused()).to.equal(false);
      expect(await house.DEFAULT_AUCTION_DURATION()).to.equal(DEFAULT_DURATION);
      expect(await house.DEFAULT_MIN_BID_INCREMENT_PERCENTAGE()).to.equal(DEFAULT_INCREMENT);
      expect(await house.DEFAULT_TIME_BUFFER()).to.equal(DEFAULT_TIME_BUFFER);
      expect(await house.DEFAULT_RESERVE_PRICE()).to.equal(0);
      expect(await house.MAX_MARKETPLACE_FEE_BPS()).to.equal(500);
    });

    it("rejects a zero points address at deployment", async function () {
      const houseFactory = await ethers.getContractFactory("MingoMartAuctionHouse");
      await expect(houseFactory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        house,
        "InvalidPointsAddress"
      );
    });

    it("lets the owner update the points address, but not to zero", async function () {
      const previous = await points.getAddress();
      await expect(house.setPointsAddress(dave.address))
        .to.emit(house, "PointsAddressUpdated")
        .withArgs(previous, dave.address);
      expect(await house.pointsAddress()).to.equal(dave.address);

      await expect(house.setPointsAddress(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        house,
        "InvalidPointsAddress"
      );
    });

    it("lets the owner update the points fee unit, but not to zero", async function () {
      const unit = ethers.parseEther("0.001");
      await expect(house.setAuctionPointsFeeUnit(unit))
        .to.emit(house, "AuctionPointsFeeUnitUpdated")
        .withArgs(unit);
      expect(await house.auctionPointsFeeUnit()).to.equal(unit);

      await expect(house.setAuctionPointsFeeUnit(0))
        .to.be.revertedWithCustomError(house, "InvalidAuctionPointsFeeUnit")
        .withArgs(0);
    });

    it("lets the owner set the fee recipient, but not to zero", async function () {
      await expect(house.setMarketplaceFeeRecipient(dave.address))
        .to.emit(house, "MarketplaceFeeRecipientUpdated")
        .withArgs(dave.address);
      expect(await house.marketplaceFeeRecipient()).to.equal(dave.address);

      await expect(house.setMarketplaceFeeRecipient(ethers.ZeroAddress))
        .to.be.revertedWithCustomError(house, "InvalidMarketplaceFeeRecipient")
        .withArgs(ethers.ZeroAddress);
    });

    it("caps the fee at 5% and requires a recipient before a nonzero fee", async function () {
      await expect(house.setMarketplaceFeeBps(feeBps))
        .to.be.revertedWithCustomError(house, "InvalidMarketplaceFeeRecipient")
        .withArgs(ethers.ZeroAddress);
      // Zero needs no recipient
      await expect(house.setMarketplaceFeeBps(0)).to.emit(house, "MarketplaceFeeBpsUpdated").withArgs(0);

      await house.setMarketplaceFeeRecipient(dave.address);
      await expect(house.setMarketplaceFeeBps(500)).to.emit(house, "MarketplaceFeeBpsUpdated").withArgs(500);
      await expect(house.setMarketplaceFeeBps(501))
        .to.be.revertedWithCustomError(house, "InvalidMarketplaceFeeBps")
        .withArgs(501);
      expect(await house.marketplaceFeeBps()).to.equal(500);
    });

    it("restricts admin functions to the owner", async function () {
      const calls = [
        () => house.connect(alice).pause(),
        () => house.connect(alice).unpause(),
        () => house.connect(alice).setPointsAddress(alice.address),
        () => house.connect(alice).setAuctionPointsFeeUnit(1),
        () => house.connect(alice).setMarketplaceFeeBps(0),
        () => house.connect(alice).setMarketplaceFeeRecipient(alice.address),
        () => house.connect(alice).transferOwnership(alice.address),
      ];
      for (const call of calls) {
        await expect(call())
          .to.be.revertedWithCustomError(house, "OwnableUnauthorizedAccount")
          .withArgs(alice.address);
      }
    });

    it("hands every admin function to a new owner (the deploy gives it to the Safe)", async function () {
      await house.transferOwnership(dave.address);
      expect(await house.owner()).to.equal(dave.address);

      await expect(house.setMarketplaceFeeRecipient(dave.address))
        .to.be.revertedWithCustomError(house, "OwnableUnauthorizedAccount")
        .withArgs(owner.address);
      await house.connect(dave).setMarketplaceFeeRecipient(dave.address);
      await house.connect(dave).pause();
      expect(await house.paused()).to.equal(true);
    });
  });

  describe("starting an auction (deposit and auction in one transaction)", function () {
    it("starts an auction with the default settings", async function () {
      const tx = await depositAndAuction(alice, itemA);
      const startTime = await blockTimestampOf(tx);
      const endTime = startTime + DEFAULT_DURATION;

      await expect(tx)
        .to.emit(house, "AuctionCreated")
        .withArgs(
          itemA,
          alice.address,
          1,
          startTime,
          endTime,
          DEFAULT_DURATION,
          DEFAULT_INCREMENT,
          DEFAULT_TIME_BUFFER,
          0
        );

      const auction = await house.getAuction(alice.address, itemA);
      expect(auction.hashId).to.equal(itemA);
      expect(auction.owner).to.equal(alice.address);
      expect(auction.amount).to.equal(0);
      expect(auction.startTime).to.equal(startTime);
      expect(auction.endTime).to.equal(endTime);
      expect(auction.bidder).to.equal(ethers.ZeroAddress);
      expect(auction.settled).to.equal(false);
      expect(auction.auctionId).to.equal(1);
      expect(auction.reservePrice).to.equal(0);

      expect(await house.auctionId()).to.equal(1);
      expect(await house.userEthscriptionPossiblyStored(alice.address, itemA)).to.equal(true);
    });

    it("starts an auction with custom settings", async function () {
      const duration = 3n * DAY;
      const increment = 25n;
      const timeBuffer = 30n * 60n;
      const reserve = ethers.parseEther("0.5");

      const tx = await depositAndAuction(alice, itemA, [duration, increment, timeBuffer, reserve]);
      const startTime = await blockTimestampOf(tx);

      await expect(tx)
        .to.emit(house, "AuctionCreated")
        .withArgs(itemA, alice.address, 1, startTime, startTime + duration, duration, increment, timeBuffer, reserve);

      const auction = await house.getAuction(alice.address, itemA);
      expect(auction.duration).to.equal(duration);
      expect(auction.minBidIncrementPercentage).to.equal(increment);
      expect(auction.timeBuffer).to.equal(timeBuffer);
      expect(auction.reservePrice).to.equal(reserve);
    });

    it("uses defaults for any settings left off the end", async function () {
      const duration = 2n * HOUR;
      await depositAndAuction(alice, itemA, [duration]);

      const auction = await house.getAuction(alice.address, itemA);
      expect(auction.duration).to.equal(duration);
      expect(auction.minBidIncrementPercentage).to.equal(DEFAULT_INCREMENT);
      expect(auction.timeBuffer).to.equal(DEFAULT_TIME_BUFFER);
      expect(auction.reservePrice).to.equal(0);
    });

    it("numbers auctions in order across sellers", async function () {
      await depositAndAuction(alice, itemA);
      await depositAndAuction(bob, itemB);
      expect((await house.getAuction(alice.address, itemA)).auctionId).to.equal(1);
      expect((await house.getAuction(bob.address, itemB)).auctionId).to.equal(2);
      expect(await house.auctionId()).to.equal(2);
    });

    it("rejects a plain deposit with no auction signature", async function () {
      // There is no plain escrow here: every deposit must start an auction.
      await expect(alice.sendTransaction({ to: houseAddress, data: itemA })).to.be.revertedWithCustomError(
        house,
        "DataTooShort"
      );
    });

    it("rejects calldata that isn't 2 to 6 whole words", async function () {
      const sevenWords = auctionCalldata(itemA, [DAY, 10n, 900n, 0n, 0n]);
      const partialWord = ethers.concat([auctionCalldata(itemA), "0x01"]);

      for (const data of [sevenWords, partialWord]) {
        await expect(alice.sendTransaction({ to: houseAddress, data })).to.be.revertedWithCustomError(
          house,
          "InvalidDataLength"
        );
      }
    });

    it("rejects the wrong signature", async function () {
      await expect(
        alice.sendTransaction({
          to: houseAddress,
          data: auctionCalldata(itemA, [], ethers.id("DEPOSIT_AND_LIST_SIGNATURE")),
        })
      ).to.be.revertedWithCustomError(house, "InvalidAuctionSignature");
    });

    it("rejects a zero hash", async function () {
      await expect(depositAndAuction(alice, ethers.ZeroHash)).to.be.revertedWithCustomError(house, "InvalidHashId");
    });

    it("accepts durations from 1 hour to 30 days only", async function () {
      await expect(depositAndAuction(alice, itemA, [HOUR - 1n])).to.be.revertedWithCustomError(house, "InvalidDuration");
      await expect(depositAndAuction(alice, itemA, [30n * DAY + 1n])).to.be.revertedWithCustomError(
        house,
        "InvalidDuration"
      );

      await depositAndAuction(alice, itemA, [HOUR]);
      await depositAndAuction(alice, itemB, [30n * DAY]);
    });

    it("accepts bid increments from 1% to 100% only", async function () {
      for (const increment of [0n, 101n, 256n]) {
        await expect(depositAndAuction(alice, itemA, [DAY, increment])).to.be.revertedWithCustomError(
          house,
          "InvalidBidIncrement"
        );
      }

      await depositAndAuction(alice, itemA, [DAY, 1n]);
      await depositAndAuction(alice, itemB, [DAY, 100n]);
    });

    it("accepts time buffers from 5 minutes to 1 hour only", async function () {
      await expect(depositAndAuction(alice, itemA, [DAY, 10n, 5n * 60n - 1n])).to.be.revertedWithCustomError(
        house,
        "InvalidTimeBuffer"
      );
      await expect(depositAndAuction(alice, itemA, [DAY, 10n, HOUR + 1n])).to.be.revertedWithCustomError(
        house,
        "InvalidTimeBuffer"
      );

      await depositAndAuction(alice, itemA, [DAY, 10n, 5n * 60n]);
      await depositAndAuction(alice, itemB, [DAY, 10n, HOUR]);
    });

    it("rejects a second auction of the same hash by the same seller while one is open", async function () {
      await depositAndAuction(alice, itemA);
      await expect(depositAndAuction(alice, itemA)).to.be.revertedWithCustomError(house, "AuctionAlreadyExists");

      // Still rejected after it ends, until someone settles it
      await endAuction(alice.address, itemA);
      await expect(depositAndAuction(alice, itemA)).to.be.revertedWithCustomError(house, "AuctionAlreadyExists");
    });

    it("lets two sellers each open an auction for the same hash (the indexer must reject the non-owner)", async function () {
      // The contract can't check ethscription ownership, so auctions are keyed by seller.
      await depositAndAuction(alice, itemA);
      await depositAndAuction(bob, itemA);

      expect((await house.getAuction(alice.address, itemA)).auctionId).to.equal(1);
      expect((await house.getAuction(bob.address, itemA)).auctionId).to.equal(2);
    });

    it("rejects contract sellers", async function () {
      const participant = await deployRejectingParticipant();
      await expect(
        participant.depositAndAuction(houseAddress, itemA, SIGNATURE, DAY, 10, DEFAULT_TIME_BUFFER)
      ).to.be.revertedWithCustomError(house, "SellersMustBeEOAs");
    });

    it("rejects a contract starting an auction from its constructor (it has no code yet)", async function () {
      const factory = await ethers.getContractFactory("ConstructingAuctionSeller");
      await expect(factory.deploy(houseAddress, auctionCalldata(itemA))).to.be.revertedWithCustomError(
        house,
        "SellersMustBeEOAs"
      );
      expect(await house.auctionId()).to.equal(0);
    });

    /** A fresh wallet with 1 ETH that has turned on an EIP-7702 smart-account delegation. */
    async function smartAccountWallet() {
      const forwarder = await (await ethers.getContractFactory("CallForwarder")).deploy();
      const wallet = ethers.Wallet.createRandom().connect(ethers.provider);
      await owner.sendTransaction({ to: wallet.address, value: ethers.parseEther("1") });

      const authorization = await wallet.authorize({
        address: await forwarder.getAddress(),
        nonce: (await wallet.getNonce()) + 1,
      });
      await (
        await wallet.sendTransaction({ type: 4, to: owner.address, authorizationList: [authorization] })
      ).wait();
      expect(await ethers.provider.getCode(wallet.address)).to.match(/^0xef0100/);

      return { wallet, account: forwarder.attach(wallet.address) as typeof forwarder };
    }

    it("lets an EIP-7702 smart-account wallet sell when it sends the transaction itself", async function () {
      const { wallet } = await smartAccountWallet();

      await expect(wallet.sendTransaction({ to: houseAddress, data: auctionCalldata(itemA) }))
        .to.emit(house, "AuctionCreated");
      expect((await house.getAuction(wallet.address, itemA)).owner).to.equal(wallet.address);
    });

    it("rejects a smart-account wallet's auction sent by someone else (a relayer)", async function () {
      const { wallet, account } = await smartAccountWallet();

      // The relayer calls the wallet's smart-account code, which calls the auction house as the wallet
      await expect(
        account.connect(bob).forward(houseAddress, auctionCalldata(itemA))
      ).to.be.revertedWithCustomError(house, "SellersMustBeEOAs");
      expect((await house.getAuction(wallet.address, itemA)).startTime).to.equal(0);
    });

    it("does not accept plain ether or ether sent with a deposit", async function () {
      await expect(alice.sendTransaction({ to: houseAddress, value: 1n })).to.be.revert(ethers);
      await expect(
        alice.sendTransaction({ to: houseAddress, data: auctionCalldata(itemA), value: 1n })
      ).to.be.revert(ethers);
    });

    it("rejects new auctions while paused", async function () {
      await house.pause();
      await expect(depositAndAuction(alice, itemA)).to.be.revertedWithCustomError(house, "ContractPaused");

      await house.unpause();
      await depositAndAuction(alice, itemA);
    });
  });

  describe("bidding", function () {
    beforeEach(async function () {
      await depositAndAuction(alice, itemA);
    });

    it("takes a first bid of at least 1 wei when there is no reserve", async function () {
      await expect(house.connect(bob).createBid(itemA, alice.address, { value: 0 })).to.be.revertedWithCustomError(
        house,
        "InsufficientBidAmount"
      );

      const tx = house.connect(bob).createBid(itemA, alice.address, { value: 1n });
      await expect(tx).to.emit(house, "AuctionBid").withArgs(itemA, 1, bob.address, 1n, false);
      await expect(tx).to.changeEtherBalances(ethers, [house, bob], [1n, -1n]);
    });

    it("requires the first bid to meet the reserve price", async function () {
      const reserve = ethers.parseEther("1");
      await depositAndAuction(alice, itemB, [DAY, 10n, DEFAULT_TIME_BUFFER, reserve]);

      await expect(
        house.connect(bob).createBid(itemB, alice.address, { value: reserve - 1n })
      ).to.be.revertedWithCustomError(house, "InsufficientBidAmount");

      await house.connect(bob).createBid(itemB, alice.address, { value: reserve });
      const auction = await house.getAuction(alice.address, itemB);
      expect(auction.amount).to.equal(reserve);
      expect(auction.bidder).to.equal(bob.address);
    });

    it("refunds the previous bidder right away when outbid", async function () {
      const first = ethers.parseEther("1");
      const second = ethers.parseEther("1.1"); // exactly +10%

      await house.connect(bob).createBid(itemA, alice.address, { value: first });

      const tx = house.connect(charlie).createBid(itemA, alice.address, { value: second });
      await expect(tx).to.emit(house, "AuctionBid").withArgs(itemA, 1, charlie.address, second, false);
      await expect(tx).to.changeEtherBalances(
        ethers,
        [house, bob, charlie],
        [second - first, first, -second]
      );

      const auction = await house.getAuction(alice.address, itemA);
      expect(auction.amount).to.equal(second);
      expect(auction.bidder).to.equal(charlie.address);
      expect(await house.pendingWithdrawals(bob.address)).to.equal(0);
    });

    it("requires each new bid to beat the last by the minimum increment", async function () {
      const first = ethers.parseEther("1");
      await house.connect(bob).createBid(itemA, alice.address, { value: first });

      await expect(
        house.connect(charlie).createBid(itemA, alice.address, { value: ethers.parseEther("1.1") - 1n })
      ).to.be.revertedWithCustomError(house, "InsufficientBidAmount");
    });

    it("requires at least 1 wei more when the percentage rounds to zero", async function () {
      await house.connect(bob).createBid(itemA, alice.address, { value: 5n }); // 10% of 5 wei = 0

      await expect(
        house.connect(charlie).createBid(itemA, alice.address, { value: 5n })
      ).to.be.revertedWithCustomError(house, "InsufficientBidAmount");
      await house.connect(charlie).createBid(itemA, alice.address, { value: 6n });
    });

    it("doesn't let the seller bid on their own auction", async function () {
      await expect(
        house.connect(alice).createBid(itemA, alice.address, { value: 1n })
      ).to.be.revertedWithCustomError(house, "OwnerCannotBid");
    });

    describe("the top bidder raising their own bid", function () {
      const first = ethers.parseEther("1");
      const topUp = ethers.parseEther("0.1"); // exactly the 10% minimum raise
      const total = first + topUp;

      beforeEach(async function () {
        await house.connect(bob).createBid(itemA, alice.address, { value: first });
      });

      it("adds what they send to their bid, without refunding anything", async function () {
        const tx = house.connect(bob).createBid(itemA, alice.address, { value: topUp });

        // The event reports the bid's total, like any other bid
        await expect(tx).to.emit(house, "AuctionBid").withArgs(itemA, 1, bob.address, total, false);
        await expect(tx).to.changeEtherBalances(ethers, [house, bob], [topUp, -topUp]);

        const auction = await house.getAuction(alice.address, itemA);
        expect(auction.amount).to.equal(total);
        expect(auction.bidder).to.equal(bob.address);
        expect(await house.pendingWithdrawals(bob.address)).to.equal(0);
        expect(await ethers.provider.getBalance(houseAddress)).to.equal(total);
      });

      it("needs the same minimum raise as anyone else's bid", async function () {
        await expect(
          house.connect(bob).createBid(itemA, alice.address, { value: topUp - 1n })
        ).to.be.revertedWithCustomError(house, "InsufficientBidAmount");
        await expect(
          house.connect(bob).createBid(itemA, alice.address, { value: 0 })
        ).to.be.revertedWithCustomError(house, "InsufficientBidAmount");
      });

      it("can raise again, each time by the minimum over the new total", async function () {
        await house.connect(bob).createBid(itemA, alice.address, { value: topUp });
        const nextMinimum = total / 10n; // 10% of 1.1 ETH

        await expect(
          house.connect(bob).createBid(itemA, alice.address, { value: nextMinimum - 1n })
        ).to.be.revertedWithCustomError(house, "InsufficientBidAmount");
        await house.connect(bob).createBid(itemA, alice.address, { value: nextMinimum });

        expect((await house.getAuction(alice.address, itemA)).amount).to.equal(total + nextMinimum);
      });

      it("extends the auction like any bid when it lands within the time buffer", async function () {
        const auction = await house.getAuction(alice.address, itemA);
        await mineAt(auction.endTime - 60n);

        const tx = await house.connect(bob).createBid(itemA, alice.address, { value: topUp });
        const newEnd = (await blockTimestampOf(tx)) + DEFAULT_TIME_BUFFER;

        await expect(tx).to.emit(house, "AuctionBid").withArgs(itemA, 1, bob.address, total, true);
        await expect(tx).to.emit(house, "AuctionExtended").withArgs(itemA, 1, newEnd);
        expect((await house.getAuction(alice.address, itemA)).endTime).to.equal(newEnd);
      });

      it("is refunded in full, top-up included, when someone outbids it", async function () {
        await house.connect(bob).createBid(itemA, alice.address, { value: topUp });
        const outbid = total + total / 10n;

        const tx = house.connect(charlie).createBid(itemA, alice.address, { value: outbid });
        await expect(tx).to.changeEtherBalances(ethers, [house, bob, charlie], [outbid - total, total, -outbid]);
        expect((await house.getAuction(alice.address, itemA)).bidder).to.equal(charlie.address);
      });

      it("pays the seller the whole topped-up bid when it wins", async function () {
        await house.connect(bob).createBid(itemA, alice.address, { value: topUp });
        await endAuction(alice.address, itemA);

        const tx = house.settleAuction(itemA, alice.address);
        await expect(tx).to.emit(house, "AuctionSettled").withArgs(itemA, 1, alice.address, bob.address, total);
        await expect(tx).to.changeEtherBalances(ethers, [house, alice], [-total, total]);
      });
    });

    it("rejects bids on auctions that don't exist, including the wrong seller", async function () {
      await expect(
        house.connect(bob).createBid(itemB, alice.address, { value: 1n })
      ).to.be.revertedWithCustomError(house, "AuctionDoesNotExist");
      await expect(
        house.connect(bob).createBid(itemA, charlie.address, { value: 1n })
      ).to.be.revertedWithCustomError(house, "AuctionDoesNotExist");
    });

    it("rejects bids once the auction has ended", async function () {
      const auction = await house.getAuction(alice.address, itemA);
      await mineAt(auction.endTime);
      await expect(
        house.connect(bob).createBid(itemA, alice.address, { value: 1n })
      ).to.be.revertedWithCustomError(house, "AuctionExpired");
    });

    it("extends the auction when a bid lands within the time buffer", async function () {
      const before = await house.getAuction(alice.address, itemA);
      await mineAt(before.endTime - 61n);

      const tx = await house.connect(bob).createBid(itemA, alice.address, { value: 1n });
      const bidTime = await blockTimestampOf(tx);
      const newEnd = bidTime + DEFAULT_TIME_BUFFER;

      await expect(tx).to.emit(house, "AuctionBid").withArgs(itemA, 1, bob.address, 1n, true);
      await expect(tx).to.emit(house, "AuctionExtended").withArgs(itemA, 1, newEnd);
      expect((await house.getAuction(alice.address, itemA)).endTime).to.equal(newEnd);
    });

    it("doesn't extend the auction for a bid outside the time buffer", async function () {
      const before = await house.getAuction(alice.address, itemA);
      const tx = house.connect(bob).createBid(itemA, alice.address, { value: 1n });
      await expect(tx).not.to.emit(house, "AuctionExtended");
      expect((await house.getAuction(alice.address, itemA)).endTime).to.equal(before.endTime);
    });

    it("blocks bids while paused", async function () {
      await house.pause();
      await expect(
        house.connect(bob).createBid(itemA, alice.address, { value: 1n })
      ).to.be.revertedWithCustomError(house, "EnforcedPause");

      await house.unpause();
      await house.connect(bob).createBid(itemA, alice.address, { value: 1n });
    });

    it("credits an outbid bidder that can't receive ether, without blocking the new bid", async function () {
      const participant = await deployRejectingParticipant();
      const first = ethers.parseEther("1");
      const second = ethers.parseEther("2");

      await participant.bid(houseAddress, itemA, alice.address, { value: first });

      const tx = house.connect(charlie).createBid(itemA, alice.address, { value: second });
      await expect(tx).to.changeEtherBalances(ethers, [house, participant], [second, 0n]);
      expect(await house.pendingWithdrawals(await participant.getAddress())).to.equal(first);

      // It can take the refund once it accepts ether
      await participant.setRejectEther(false);
      await expect(participant.withdrawPayments(houseAddress))
        .to.emit(house, "Withdrawal")
        .withArgs(await participant.getAddress(), first);
      expect(await house.pendingWithdrawals(await participant.getAddress())).to.equal(0);
    });
  });

  describe("settling", function () {
    const winningBid = ethers.parseEther("1");

    beforeEach(async function () {
      await depositAndAuction(alice, itemA);
    });

    it("can't settle before the auction ends", async function () {
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await mineBlocks(5);
      const auction = await house.getAuction(alice.address, itemA);
      await mineAt(auction.endTime - 10n);

      await expect(house.settleAuction(itemA, alice.address)).to.be.revertedWithCustomError(
        house,
        "AuctionNotCompleted"
      );
    });

    it("can't settle an auction that doesn't exist", async function () {
      await expect(house.settleAuction(itemB, alice.address)).to.be.revertedWithCustomError(
        house,
        "AuctionDoesNotExist"
      );
    });

    it("pays the seller, transfers the item to the winner, and gives no points without a fee", async function () {
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await endAuction(alice.address, itemA);

      // Anyone can settle
      const tx = house.connect(dave).settleAuction(itemA, alice.address);
      await expect(tx)
        .to.emit(house, "ethscriptions_protocol_TransferEthscriptionForPreviousOwner")
        .withArgs(alice.address, bob.address, itemA);
      await expect(tx)
        .to.emit(house, "AuctionSettled")
        .withArgs(itemA, 1, alice.address, bob.address, winningBid);
      await expect(tx).to.changeEtherBalances(ethers, [house, alice], [-winningBid, winningBid]);

      const auction = await house.getAuction(alice.address, itemA);
      expect(auction.settled).to.equal(true);
      expect(await house.userEthscriptionDefinitelyNotStored(alice.address, itemA)).to.equal(true);
      expect(await points.points(alice.address)).to.equal(0);
      expect(await points.points(bob.address)).to.equal(0);
      expect(await ethers.provider.getBalance(houseAddress)).to.equal(0);
    });

    it("returns the item to the seller when there were no bids", async function () {
      await endAuction(alice.address, itemA);

      const tx = house.settleAuction(itemA, alice.address);
      await expect(tx)
        .to.emit(house, "ethscriptions_protocol_TransferEthscriptionForPreviousOwner")
        .withArgs(alice.address, alice.address, itemA);
      await expect(tx)
        .to.emit(house, "AuctionSettled")
        .withArgs(itemA, 1, alice.address, ethers.ZeroAddress, 0);
      await expect(tx).to.changeEtherBalances(ethers, [house, alice], [0n, 0n]);
    });

    it("can't settle twice", async function () {
      await endAuction(alice.address, itemA);
      await house.settleAuction(itemA, alice.address);
      await expect(house.settleAuction(itemA, alice.address)).to.be.revertedWithCustomError(
        house,
        "AuctionAlreadySettled"
      );
    });

    it("waits for the 5-block escrow cooldown", async function () {
      // On mainnet an auction lasts at least an hour (about 300 blocks), so this only shows up in tests.
      const auction = await house.getAuction(alice.address, itemA);
      await mineAt(auction.endTime);
      await expect(house.settleAuction(itemA, alice.address)).to.be.revertedWithCustomError(
        house,
        "AdditionalCooldownRequired"
      );

      await mineBlocks(5);
      await house.settleAuction(itemA, alice.address);
    });

    it("still settles while paused", async function () {
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await endAuction(alice.address, itemA);
      await house.pause();

      await expect(house.settleAuction(itemA, alice.address))
        .to.emit(house, "AuctionSettled")
        .withArgs(itemA, 1, alice.address, bob.address, winningBid);
    });

    it("pays the fee to the recipient and splits fee-based points between seller and winner", async function () {
      await enableFees();
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await endAuction(alice.address, itemA);

      const fee = (winningBid * feeBps) / 10_000n;
      const totalPoints = fee / (await house.auctionPointsFeeUnit());
      const sellerPoints = totalPoints / 2n;

      await expect(house.settleAuction(itemA, alice.address)).to.changeEtherBalances(
        ethers,
        [house, alice, dave],
        [-winningBid, winningBid - fee, fee]
      );
      expect(await points.points(alice.address)).to.equal(sellerPoints);
      expect(await points.points(bob.address)).to.equal(totalPoints - sellerPoints);
    });

    it("applies the fee in effect at settlement, not the one when the auction started", async function () {
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await enableFees(dave.address, 500n); // raised mid-auction
      await endAuction(alice.address, itemA);

      const fee = (winningBid * 500n) / 10_000n;
      await expect(house.settleAuction(itemA, alice.address)).to.changeEtherBalances(
        ethers,
        [alice, dave],
        [winningBid - fee, fee]
      );
    });

    it("gives no points when the fee is too small for one point", async function () {
      await enableFees();
      await house.connect(bob).createBid(itemA, alice.address, { value: 1000n });
      await endAuction(alice.address, itemA);

      await house.settleAuction(itemA, alice.address);
      expect(await points.points(alice.address)).to.equal(0);
      expect(await points.points(bob.address)).to.equal(0);
    });

    it("can't settle with a fee while the points contract refuses points", async function () {
      await enableFees();
      await points.setRejectAdds(true);
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await endAuction(alice.address, itemA);

      await expect(house.settleAuction(itemA, alice.address)).to.be.revertedWith("Points rejected");

      // Turning the fee off lets it settle again
      await house.setMarketplaceFeeBps(0);
      await house.settleAuction(itemA, alice.address);
    });

    it("credits a fee recipient that can't receive ether", async function () {
      const participant = await deployRejectingParticipant();
      await enableFees(await participant.getAddress());
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await endAuction(alice.address, itemA);

      const fee = (winningBid * feeBps) / 10_000n;
      await house.settleAuction(itemA, alice.address);
      expect(await house.pendingWithdrawals(await participant.getAddress())).to.equal(fee);
      expect(await ethers.provider.getBalance(houseAddress)).to.equal(fee);
    });

    it("lets the seller auction the item again after it comes back unsold", async function () {
      await endAuction(alice.address, itemA);
      await house.settleAuction(itemA, alice.address);

      await depositAndAuction(alice, itemA);
      const auction = await house.getAuction(alice.address, itemA);
      expect(auction.auctionId).to.equal(2);
      expect(auction.settled).to.equal(false);
    });

    it("lets the winner auction the item they won", async function () {
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await endAuction(alice.address, itemA);
      await house.settleAuction(itemA, alice.address);

      await depositAndAuction(bob, itemA);
      expect((await house.getAuction(bob.address, itemA)).auctionId).to.equal(2);
    });

    it("also lets the former seller open a new auction after selling (the indexer must reject it)", async function () {
      await house.connect(bob).createBid(itemA, alice.address, { value: winningBid });
      await endAuction(alice.address, itemA);
      await house.settleAuction(itemA, alice.address);

      // Alice no longer owns it, but the contract can't know that.
      await depositAndAuction(alice, itemA);
      expect((await house.getAuction(alice.address, itemA)).settled).to.equal(false);
    });
  });

  describe("withdrawing credited ether", function () {
    it("rejects a withdrawal when nothing is owed", async function () {
      await expect(house.connect(bob).withdraw()).to.be.revertedWithCustomError(house, "NoPendingWithdrawals");
    });

    it("still allows withdrawals while paused", async function () {
      const participant = await deployRejectingParticipant();
      await depositAndAuction(alice, itemA);
      await participant.bid(houseAddress, itemA, alice.address, { value: 100n });
      await house.connect(bob).createBid(itemA, alice.address, { value: 200n });

      await house.pause();
      await participant.setRejectEther(false);
      await expect(participant.withdrawPayments(houseAddress)).to.changeEtherBalances(
        ethers,
        [house, participant],
        [-100n, 100n]
      );
    });
  });

  describe("ether accounting", function () {
    it("holds exactly the open top bids plus credited ether", async function () {
      const participant = await deployRejectingParticipant();
      await depositAndAuction(alice, itemA);
      await depositAndAuction(bob, itemB);

      await participant.bid(houseAddress, itemA, alice.address, { value: ethers.parseEther("1") });
      await house.connect(charlie).createBid(itemA, alice.address, { value: ethers.parseEther("2") }); // participant credited
      await house.connect(dave).createBid(itemA, alice.address, { value: ethers.parseEther("3") }); // charlie refunded
      await house.connect(charlie).createBid(itemB, bob.address, { value: ethers.parseEther("0.5") });

      const credited = ethers.parseEther("1");
      expect(await ethers.provider.getBalance(houseAddress)).to.equal(
        ethers.parseEther("3") + ethers.parseEther("0.5") + credited
      );

      await enableFees();
      await endAuction(alice.address, itemA);
      await endAuction(bob.address, itemB);
      await house.settleAuction(itemA, alice.address);
      await house.settleAuction(itemB, bob.address);

      // Everything left is owed to someone
      expect(await ethers.provider.getBalance(houseAddress)).to.equal(
        await house.pendingWithdrawals(await participant.getAddress())
      );
    });
  });

  describe("with the real Points contract", function () {
    let realPoints: Points;

    beforeEach(async function () {
      const pointsFactory = await ethers.getContractFactory(POINTS);
      realPoints = (await pointsFactory.deploy()) as Points;
      await house.setPointsAddress(await realPoints.getAddress());
      await depositAndAuction(alice, itemA);
      await house.connect(bob).createBid(itemA, alice.address, { value: ethers.parseEther("1") });
      await endAuction(alice.address, itemA);
    });

    it("settles without the points role while the fee is 0%", async function () {
      await house.settleAuction(itemA, alice.address);
      expect(await realPoints.points(alice.address)).to.equal(0);
    });

    it("can't settle with a fee until the auction house is a points manager", async function () {
      await enableFees();
      await expect(house.settleAuction(itemA, alice.address)).to.be.revertedWithCustomError(
        realPoints,
        "AccessControlUnauthorizedAccount"
      );

      await realPoints.grantManager(houseAddress);
      await house.settleAuction(itemA, alice.address);
      expect(await realPoints.points(alice.address)).to.be.greaterThan(0);
      expect(await realPoints.points(bob.address)).to.be.greaterThan(0);
    });

    it("can't settle with a fee while Points is paused", async function () {
      await realPoints.grantManager(houseAddress);
      await enableFees();
      await realPoints.pause();

      await expect(house.settleAuction(itemA, alice.address)).to.be.revertedWithCustomError(
        realPoints,
        "EnforcedPause"
      );
    });
  });
});
