import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { network } from "hardhat";
import { points } from "../src/game.ts";
import { verifyWeeklyYacht } from "../src/verifyContract.ts";

async function fixture(duration = 3600) {
  const connection = await network.create();
  const { ethers, networkHelpers } = connection;
  const [alice, bob, carol] = await ethers.getSigners();
  const coordinator = await ethers.deployContract("LocalVrfCoordinator");
  const yacht = await ethers.deployContract("WeeklyYachtVrf", [
    duration, 60, [await coordinator.getAddress(), ethers.ZeroHash, 1n, 3, 170000, true, 1, 45], [alice.address, bob.address],
  ]);
  return { connection, ethers, networkHelpers, alice, bob, carol, coordinator, yacht };
}

function faces(dice: bigint) {
  return Array.from({ length: 5 }, (_, index) => Number((dice >> BigInt(index * 3)) & 7n));
}

async function settleRejectedFreeGame({ alice, coordinator, yacht, networkHelpers }: Awaited<ReturnType<typeof fixture>>) {
  await (await yacht.startGame()).wait();
  await networkHelpers.mine(3);
  await (await coordinator.fulfill((await yacht.roundState(alice.address)).requestId, 19n)).wait();
  await (await coordinator.setRejecting(true)).wait();
  await (await yacht.reroll(1, 0, 1, 0)).wait();
  await (await coordinator.setRejecting(false)).wait();
  await networkHelpers.time.increaseTo((await yacht.roundState(alice.address)).responseBy);
  await (await yacht.settleGame(1)).wait();
}

describe("WeeklyYacht VRF", function () {
  it("preserves entry rights and the reserve when the first request is rejected", async function () {
    const { connection, alice, coordinator, yacht } = await fixture();
    try {
      const reward = await yacht.BASE_REWARD();
      await (await yacht.fundReserve({ value: reward })).wait();
      await (await coordinator.setRejecting(true)).wait();
      await assert.rejects(yacht.startGame(), /InitialRollUnavailable/);
      assert.equal(await yacht.freeUsed(0, alice.address), false);
      assert.equal(await yacht.gamesStarted(0), 0n);
      assert.equal((await yacht.games(alice.address)).active, false);
      assert.equal(await yacht.reserve(), reward);
      assert.equal((await yacht.weekInfo(0)).pool, 0n);
      await (await coordinator.setRejecting(false)).wait();
      await (await yacht.startGame()).wait();
      assert.equal(await yacht.freeUsed(0, alice.address), true);
    } finally {
      await connection.close();
    }
  });

  it("applies the original accepted response after its target time and before the week closes", async function () {
    const { connection, alice, coordinator, yacht, networkHelpers } = await fixture();
    try {
      await (await yacht.startGame()).wait();
      const request = await yacht.roundState(alice.address);
      await networkHelpers.mine(3);
      await networkHelpers.time.increaseTo(request.responseBy);
      await assert.rejects(yacht.settleGame(1), /SettlementUnavailable/);
      await assert.rejects(yacht.retryRoll(1, 0, 0), /RetryUnavailable/);
      await (await coordinator.fulfill(request.requestId, 29n)).wait();
      assert.equal((await yacht.roundState(alice.address)).rolls, 1n);
      await (await yacht.recordScore(1, 0, 1, 6)).wait();
      assert.equal((await yacht.roundState(alice.address)).turn, 1n);
    } finally {
      await connection.close();
    }
  });

  it("locks each action to its request and preserves the dice kept by that action", async function () {
    const { connection, ethers, networkHelpers, alice, bob, coordinator, yacht } = await fixture();
    try {
      const coordinatorAddress = await coordinator.getAddress();
      await verifyWeeklyYacht(ethers.provider, await yacht.getAddress(), coordinatorAddress);
      await assert.rejects(verifyWeeklyYacht(ethers.provider, await yacht.getAddress(), bob.address));
      await (await yacht.startGame()).wait();
      const first = await yacht.roundState(alice.address);
      assert.equal(first.rolls, 0n);
      assert.equal(first.dice, 0n);
      assert(first.requestId > 0n);
      await assert.rejects(yacht.startGame({ value: await yacht.ENTRY_FEE() }), /RoundInProgress/);
      await assert.rejects(yacht.reroll(1, 0, 0, 1), /RandomnessPending/);
      await assert.rejects(yacht.recordScore(1, 0, 0, 8), /RandomnessPending/);
      await assert.rejects(yacht.gameSeed(alice.address), /UseRoundActions/);
      await assert.rejects(yacht.rawFulfillRandomWords(first.requestId, [33n]), /UnauthorizedCoordinator/);
      await assert.rejects(coordinator.connect(bob).fulfill(first.requestId, 33n), /Unauthorized/);
      await assert.rejects(coordinator.fulfill(first.requestId, 33n), /NotReady/);
      await networkHelpers.mine(3);
      await (await coordinator.fulfill(first.requestId, 33n)).wait();
      const before = await yacht.roundState(alice.address);
      await assert.rejects(yacht.reroll(1, 0, 1, 31), /InvalidRoll/);
      await (await yacht.reroll(1, 0, 1, 5)).wait();
      const pending = await yacht.roundState(alice.address);
      assert.equal(pending.dice, before.dice);
      assert.equal(pending.held, 5n);
      await assert.rejects(yacht.reroll(1, 0, 1, 0), /RandomnessPending/);
      await networkHelpers.mine(3);
      await (await coordinator.fulfill(pending.requestId, 44n)).wait();
      await assert.rejects(coordinator.fulfill(pending.requestId, 45n), /NotReady/);
      const after = await yacht.roundState(alice.address);
      const locked = faces(before.dice);
      const rolled = faces(after.dice);
      assert.equal(rolled[0], locked[0]);
      assert.equal(rolled[2], locked[2]);
      assert.equal(after.rolls, 2n);
      await assert.rejects(yacht.recordScore(1, 0, 1, 6), /StaleAction/);
      await (await yacht.recordScore(1, 0, 2, 6)).wait();
      const next = await yacht.roundState(alice.address);
      assert.equal(next.scores[6], BigInt(points(rolled, 6)));
      assert.equal(next.turn, 1n);
      assert.equal(next.dice, 0n);
      assert(next.requestId !== 0n && next.requestId !== pending.requestId);
      await networkHelpers.mine(3);
      await (await coordinator.fulfill(next.requestId, 55n)).wait();
      await assert.rejects(yacht.recordScore(1, 1, 1, 6), /InvalidTurn/);
      await (await yacht.reroll(1, 1, 1, 0)).wait();
      await networkHelpers.mine(3);
      await (await coordinator.fulfill((await yacht.roundState(alice.address)).requestId, 66n)).wait();
      await (await yacht.reroll(1, 1, 2, 0)).wait();
      await networkHelpers.mine(3);
      await (await coordinator.fulfill((await yacht.roundState(alice.address)).requestId, 77n)).wait();
      await assert.rejects(yacht.reroll(1, 1, 3, 0), /InvalidRoll/);
    } finally {
      await connection.close();
    }
  });

  it("associates delayed callbacks with the original game and bounds sponsored play", async function () {
    const { connection, alice, bob, carol, coordinator, yacht, networkHelpers } = await fixture();
    try {
      await (await yacht.startGame()).wait();
      const old = (await yacht.roundState(alice.address)).requestId;
      await (await yacht.connect(bob).startGame()).wait();
      const other = (await yacht.roundState(bob.address)).requestId;
      await assert.rejects(yacht.connect(carol).startGame(), /PlayerNotRegistered/);
      await networkHelpers.mine(3);
      await (await coordinator.fulfill(other, 77n)).wait();
      assert.equal((await yacht.roundState(alice.address)).requestId, old);
      assert.equal((await yacht.roundState(bob.address)).rolls, 1n);
      await networkHelpers.time.increaseTo(await yacht.weekEndsAt(0));
      await assert.rejects(yacht.recordScore(1, 0, 0, 6), /GameExpired/);
      await (await yacht.startGame()).wait();
      const current = (await yacht.roundState(alice.address)).requestId;
      await (await coordinator.fulfill(old, 93n)).wait();
      assert.equal((await yacht.roundState(alice.address)).requestId, current);
      assert.equal((await yacht.roundState(alice.address)).dice, 0n);
    } finally {
      await connection.close();
    }
  });

  it("keeps the recorded score when the next request is rejected and allows retry only before acceptance", async function () {
    const { connection, alice, coordinator, yacht, networkHelpers } = await fixture();
    try {
      await (await yacht.startGame()).wait();
      await networkHelpers.mine(3);
      await (await coordinator.fulfill((await yacht.roundState(alice.address)).requestId, 19n)).wait();
      const dice = faces((await yacht.roundState(alice.address)).dice);
      await (await coordinator.setRejecting(true)).wait();
      await (await yacht.recordScore(1, 0, 1, 6)).wait();
      const rejected = await yacht.roundState(alice.address);
      assert.equal(rejected.scores[6], BigInt(points(dice, 6)));
      assert.equal(rejected.turn, 1n);
      assert.equal(rejected.requestId, 0n);
      assert.equal(rejected.requestFailed, true);
      await (await yacht.retryRoll(1, 1, 0)).wait();
      assert.equal((await yacht.roundState(alice.address)).responseBy, rejected.responseBy);
      await (await coordinator.setRejecting(false)).wait();
      await (await yacht.retryRoll(1, 1, 0)).wait();
      const accepted = await yacht.roundState(alice.address);
      assert(accepted.requestId > 0n);
      assert.equal(accepted.requestFailed, false);
      await assert.rejects(yacht.retryRoll(1, 1, 0), /RetryUnavailable/);
      await networkHelpers.mine(3);
      await (await coordinator.fulfill(accepted.requestId, 23n)).wait();
      assert.equal((await yacht.roundState(alice.address)).responseBy, 0n);
    } finally {
      await connection.close();
    }
  });

  it("reserves free entries and refunds an expired paid request without touching the prize pool", async function () {
    const setup = await fixture();
    const { connection, ethers, alice, bob, carol, coordinator, yacht, networkHelpers } = setup;
    try {
      const fee = await yacht.ENTRY_FEE();
      await settleRejectedFreeGame(setup);
      assert.equal(await yacht.refunds(alice.address), 0n);
      await (await coordinator.setRejecting(true)).wait();
      await assert.rejects(yacht.startGame({ value: fee }), /InitialRollUnavailable/);
      assert.equal(await yacht.canBuy(0, alice.address), true);
      assert.equal(await yacht.paidGamesStarted(0), 0n);
      await (await coordinator.setRejecting(false)).wait();
      await (await yacht.startGame({ value: fee })).wait();
      const paid = await yacht.roundState(alice.address);
      assert.equal((await yacht.weekInfo(0)).pool, 0n);
      assert.equal(await yacht.canBuy(0, bob.address), false);
      await (await yacht.connect(bob).startGame()).wait();
      assert.equal(await yacht.gamesStarted(0), 3n);
      await assert.rejects(yacht.settleGame(2), /SettlementUnavailable/);
      await networkHelpers.mine(3);
      await networkHelpers.time.setNextBlockTimestamp(await yacht.weekEndsAt(0));
      await (await coordinator.fulfill(paid.requestId, 29n, { gasLimit: 250000 })).wait();
      assert.equal((await yacht.roundState(alice.address)).dice, 0n);
      await (await yacht.settleGame(2)).wait();
      assert.equal((await yacht.roundState(alice.address)).outage, true);
      assert.equal(await yacht.refunds(alice.address), fee);
      assert.equal(await yacht.canBuy(0, alice.address), false);
      await assert.rejects(yacht.refundTo(ethers.ZeroAddress), /InvalidRecipient/);
      assert.equal(await yacht.refunds(alice.address), fee);
      const balance = await ethers.provider.getBalance(carol.address);
      await (await yacht.refundTo(carol.address)).wait();
      assert.equal(await ethers.provider.getBalance(carol.address), balance + fee);
      assert.equal(await yacht.refunds(alice.address), 0n);
      await assert.rejects(yacht.refundTo(carol.address), /NothingToRefund/);
      assert.equal((await yacht.weekInfo(0)).pool, 0n);
    } finally {
      await connection.close();
    }
  });

  it("keeps the final scoring window separate from new requests and settles abandoned fees to reserve", async function () {
    const setup = await fixture(300);
    const { connection, alice, bob, coordinator, yacht, networkHelpers } = setup;
    try {
      await settleRejectedFreeGame(setup);
      const fee = await yacht.ENTRY_FEE();
      await (await yacht.startGame({ value: fee })).wait();
      await networkHelpers.mine(3);
      await (await coordinator.fulfill((await yacht.roundState(alice.address)).requestId, 31n)).wait();
      const ends = await yacht.weekEndsAt(0);
      await networkHelpers.time.increaseTo(ends - 60n);
      await assert.rejects(yacht.connect(bob).startGame(), /StartClosed/);
      assert.equal(await yacht.freeUsed(0, bob.address), false);
      await networkHelpers.time.increaseTo(ends - 20n);
      await assert.rejects(yacht.reroll(2, 0, 1, 0), /RollWindowClosed/);
      await (await yacht.recordScore(2, 0, 1, 6)).wait();
      const last = await yacht.roundState(alice.address);
      assert.equal(last.turn, 1n);
      assert.equal(last.responseBy, 0n);
      await networkHelpers.time.increaseTo(ends);
      await (await yacht.settleGame(2)).wait();
      assert.equal(await yacht.refunds(alice.address), 0n);
      assert.equal(await yacht.reserve(), fee);
    } finally {
      await connection.close();
    }
  });

  for (const count of [1, 3]) {
    it(`finishes and measures a 12-turn game at ${count} roll(s) per turn`, async function () {
      const setup = await fixture();
      const { connection, ethers, alice, bob, coordinator, yacht, networkHelpers } = setup;
      try {
        const reward = await yacht.BASE_REWARD();
        await (await yacht.fundReserve({ value: reward })).wait();
        const fee = count === 3 ? await yacht.ENTRY_FEE() : 0n;
        if (fee !== 0n) await settleRejectedFreeGame(setup);
        const start = await (await yacht.startGame({ value: fee })).wait();
        const { number } = await yacht.games(alice.address);
        assert.equal((await yacht.weekInfo(0)).pool, reward);
        let playerGas = start!.gasUsed;
        let callbackGas = 0n;
        let total = 0;
        let upper = 0;
        for (let turn = 0; turn < 12; turn++) {
          for (let roll = 1; roll <= count; roll++) {
            const pending = await yacht.roundState(alice.address);
            assert(pending.requestId > 0n);
            await networkHelpers.mine(3);
            callbackGas += (await (await coordinator.fulfill(pending.requestId, pending.requestId * 37219n)).wait())!.gasUsed;
            if (roll < count) playerGas += (await (await yacht.reroll(number, turn, roll, 3)).wait())!.gasUsed;
          }
          const result = await yacht.roundState(alice.address);
          const score = points(faces(result.dice), turn);
          total += score;
          if (turn < 6) upper += score;
          playerGas += (await (await yacht.recordScore(number, turn, count, turn)).wait())!.gasUsed;
        }
        total += upper >= 63 ? 35 : 0;
        assert.equal((await yacht.roundState(alice.address)).turn, 12n);
        assert.equal((await yacht.games(alice.address)).active, false);
        assert.equal((await yacht.weekInfo(0)).bestScore, BigInt(total));
        assert.equal((await yacht.weekInfo(0)).pool, reward + fee);
        const before = await ethers.provider.getBalance(bob.address);
        await networkHelpers.time.increaseTo(await yacht.weekEndsAt(0));
        await (await yacht.claimTo(0, bob.address)).wait();
        assert.equal(await ethers.provider.getBalance(bob.address), before + reward + fee);
        assert.equal(await yacht.claimable(0, alice.address), 0n);
        console.log(`    VRF ${count} roll(s)/turn: player ${playerGas} gas, mock responses ${callbackGas} gas`);
      } finally {
        await connection.close();
      }
    });
  }
});
