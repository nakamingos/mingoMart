import { expect } from "chai";
import hre from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type { Points } from "../../typechain-types/index.js";

const connection = await hre.network.create();
const { ethers } = connection;

const POINTS = "contracts/V1MingoMart/Points.sol:Points";

describe("Points", function () {
  let points: Points;
  let admin: HardhatEthersSigner;
  let manager: HardhatEthersSigner; // stands in for the market / auction house
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;

  beforeEach(async function () {
    [admin, manager, alice, bob] = await ethers.getSigners();
    points = (await ethers.deployContract(POINTS)) as unknown as Points;
    await points.grantManager(manager.address);
  });

  it("starts with a multiplier of 1", async function () {
    expect(await points.multiplier()).to.equal(1);
    await points.connect(manager).addPoints(alice.address, 50);
    expect(await points.points(alice.address)).to.equal(50);
  });

  describe("multiplier", function () {
    it("multiplies awarded points, and the event shows what was actually awarded", async function () {
      await points.changeMultiplier(3);

      await expect(points.connect(manager).addPoints(alice.address, 50))
        .to.emit(points, "PointsAdded")
        .withArgs(alice.address, 150);
      expect(await points.points(alice.address)).to.equal(150);
    });

    it("does not multiply transfers, so moving points between wallets can't create more", async function () {
      // The original EtherPhunks Points ran transfers through the multiplier, so with a 2x
      // multiplier two wallets could double their points by sending them back and forth.
      await points.connect(manager).addPoints(alice.address, 100);
      await points.changeMultiplier(2);

      await expect(points.connect(alice).transferPoints(bob.address, 100))
        .to.emit(points, "PointsTransferred")
        .withArgs(alice.address, bob.address, 100);
      await points.connect(bob).transferPoints(alice.address, 100);

      expect(await points.points(alice.address)).to.equal(100);
      expect(await points.points(bob.address)).to.equal(0);
    });

    it("only applies to points awarded after it changes", async function () {
      await points.connect(manager).addPoints(alice.address, 10);
      await points.changeMultiplier(5);
      await points.connect(manager).addPoints(alice.address, 10);
      await points.changeMultiplier(1);
      await points.connect(manager).addPoints(alice.address, 10);

      expect(await points.points(alice.address)).to.equal(10 + 50 + 10);
    });

    it("can only be changed by the admin", async function () {
      await expect(points.connect(manager).changeMultiplier(2)).to.be.revertedWithCustomError(
        points,
        "AccessControlUnauthorizedAccount"
      );
      await expect(points.connect(alice).changeMultiplier(2)).to.be.revertedWithCustomError(
        points,
        "AccessControlUnauthorizedAccount"
      );
    });
  });

  describe("permissions", function () {
    it("only lets managers add points", async function () {
      await expect(points.connect(alice).addPoints(alice.address, 1)).to.be.revertedWithCustomError(
        points,
        "AccessControlUnauthorizedAccount"
      );
    });

    it("lets the admin remove and drain points", async function () {
      await points.connect(manager).addPoints(alice.address, 100);

      await expect(points.removePoints(alice.address, 30))
        .to.emit(points, "PointsRemoved")
        .withArgs(alice.address, 30);
      await expect(points.removePoints(alice.address, 71)).to.be.revertedWith("Insufficient points");

      await points.drainPoints(alice.address);
      expect(await points.points(alice.address)).to.equal(0);

      await expect(points.connect(manager).removePoints(alice.address, 0)).to.be.revertedWithCustomError(
        points,
        "AccessControlUnauthorizedAccount"
      );
    });

    it("can't transfer more points than a wallet has", async function () {
      await points.connect(manager).addPoints(alice.address, 5);
      await expect(points.connect(alice).transferPoints(bob.address, 6)).to.be.revertedWith("Insufficient points");
    });
  });

  describe("pause", function () {
    it("stops awards and transfers while paused (so fee-paying sales revert too)", async function () {
      await points.connect(manager).addPoints(alice.address, 5);
      await points.pause();

      await expect(points.connect(manager).addPoints(alice.address, 1)).to.be.revertedWithCustomError(
        points,
        "EnforcedPause"
      );
      await expect(points.connect(alice).transferPoints(bob.address, 1)).to.be.revertedWithCustomError(
        points,
        "EnforcedPause"
      );

      await points.unpause();
      await points.connect(manager).addPoints(alice.address, 1);
      expect(await points.points(alice.address)).to.equal(6);
    });

    it("can only be paused by the admin", async function () {
      await expect(points.connect(manager).pause()).to.be.revertedWithCustomError(
        points,
        "AccessControlUnauthorizedAccount"
      );
    });
  });
});
