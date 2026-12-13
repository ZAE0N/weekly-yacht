import assert from "node:assert/strict";
import { beforeEach, describe, it } from "mocha";
import { network } from "hardhat";
import { allHeld, newTurn, parseTurn, playTurn, points, scorecard } from "../src/game.ts";
import { isWeeklyYacht } from "../src/verifyContract.ts";

const duration = 7 * 24 * 60 * 60;
const cutoff = 3600;
const fee = 1_000_000_000_000_000n;
const reward = 5n * fee;
const moves = Array.from({ length: 12 }, (_, category) => [allHeld, allHeld, category]).flat();

describe("WeeklyYacht", function () {
  const fixture = async () => {
    const connection = await network.create();
    const { ethers, networkHelpers } = connection;
    const [alice, bob, carol] = await ethers.getSigners();
    const yacht = await ethers.deployContract("WeeklyYacht", [duration, cutoff]);
    await yacht.waitForDeployment();
    return { yacht, alice, bob, carol, ethers, networkHelpers, connection };
  };
  let setup: Awaited<ReturnType<typeof fixture>>;

  beforeEach(async function () {
    await setup?.connection.close();
    setup = await fixture();
  });

  it("recognizes the deployed runtime and rejects a different or missing contract", async function () {
    const { yacht, ethers } = setup;
    const runtime = await ethers.provider.getCode(await yacht.getAddress());
    assert.equal(isWeeklyYacht(runtime), true);
    assert.equal(isWeeklyYacht("0x"), false);
    assert.equal(isWeeklyYacht(`0x00${runtime.slice(4)}`), false);
  });

  it("restores supported saved turns and rejects malformed or repeated score entries", function () {
    const saved = { masks: [3], held: 3, moves: [31, 31, 5] };
    assert.deepEqual(parseTurn(saved), { ...saved, started: true });
    assert.deepEqual(parseTurn({ ...saved, masks: [32] }), newTurn);
    assert.deepEqual(parseTurn({ ...saved, moves: [31, 31, 5, 0, 1, 5] }), newTurn);
  });

  it("charges the exact entry fee after the first start and replaces the pending game", async function () {
    const { yacht, alice, bob } = setup;
    await (await yacht.fundReserve({ value: 2n * reward })).wait();
    await assert.rejects(yacht.startGame({ value: fee }), /IncorrectFee/);
    await (await yacht.startGame()).wait();
    await assert.rejects(yacht.gameSeed(alice.address), /SeedPending/);
    await assert.rejects(yacht.startGame(), /IncorrectFee/);
    await (await yacht.startGame({ value: fee })).wait();
    await (await yacht.connect(bob).startGame()).wait();
    assert.equal((await yacht.games(alice.address)).number, 2n);
    assert.equal((await yacht.weekInfo(0)).pool, reward + fee);
    assert.equal(await yacht.reserve(), reward);
  });

  it("checks masks and categories and matches the UI scorecard", async function () {
    const { yacht, alice, networkHelpers } = setup;
    await (await yacht.startGame()).wait();
    await networkHelpers.mine(2);
    const seed = await yacht.gameSeed(alice.address);
    const duplicate = [...moves];
    duplicate[5] = 0;
    const badMask = [...moves];
    badMask[0] = 32;
    const badCategory = [...moves];
    badCategory[2] = 12;
    for (const invalid of [duplicate, badMask, badCategory]) {
      await assert.rejects(yacht.submitGame(invalid), /InvalidTurn/);
    }
    const mixedMoves = moves.map((move, i) => (i % 3 === 2 ? move : (i * 7) % 32));
    const expected = BigInt(scorecard(seed, mixedMoves).total);
    await (await yacht.submitGame(mixedMoves)).wait();
    assert.equal((await yacht.weekInfo(0)).bestScore, expected);
    const [leader] = await yacht.getTop(0, 10);
    assert.equal(leader.player, alice.address);
    assert.equal(leader.score, expected);
    await assert.rejects(yacht.submitGame(mixedMoves), /NoActiveGame/);
  });

  it("rejects an expired seed and a submission in a later week", async function () {
    const { yacht, alice, networkHelpers } = setup;
    await (await yacht.startGame()).wait();
    await networkHelpers.mine(257);
    assert.match(await yacht.gameSeed(alice.address), /^0x[0-9a-f]{64}$/);
    await assert.rejects(yacht.submitGame(moves), /GameExpired/);
    await (await yacht.startGame({ value: fee })).wait();
    await networkHelpers.time.increaseTo(await yacht.weekEndsAt(0));
    await assert.rejects(yacht.submitGame(moves), /GameExpired/);
  });

  it("does not consume a free entry at the cutoff and rolls a scoreless pool across idle weeks", async function () {
    const { yacht, alice, bob, networkHelpers } = setup;
    await (await yacht.fundReserve({ value: reward })).wait();
    await (await yacht.startGame()).wait();
    const end = await yacht.weekEndsAt(0);
    await networkHelpers.time.setNextBlockTimestamp(end - BigInt(cutoff));
    await assert.rejects(yacht.connect(bob).startGame(), /StartClosed/);
    assert.equal(await yacht.freeUsed(0, bob.address), false);
    assert.equal(await yacht.freeUsed(0, alice.address), true);
    await networkHelpers.time.increaseTo(end + 3n * BigInt(duration) + 2n);
    await (await yacht.connect(bob).startGame()).wait();
    assert.equal((await yacht.weekInfo(4)).pool, reward);
    assert.equal(await yacht.claimable(0, alice.address), 0n);
  });

  it("splits a tie, keeps the order of submission and rolls only the remainder before claims", async function () {
    const { yacht, alice, bob, carol, networkHelpers, ethers } = setup;
    await (await yacht.fundReserve({ value: 5n })).wait();
    await (await yacht.startGame()).wait();
    await (await yacht.connect(bob).startGame()).wait();
    await networkHelpers.mine(2);
    const seedA = await yacht.gameSeed(alice.address);
    const seedB = await yacht.gameSeed(bob.address);
    const [movesA, movesB] = tiedMoves(seedA, seedB);

    await (await yacht.submitGame(movesA)).wait();
    await (await yacht.connect(bob).submitGame(movesB)).wait();
    assert.equal((await yacht.weekInfo(0)).winnerCount, 2n);
    assert.deepEqual((await yacht.getTop(0, 10)).map((leader) => leader.player), [alice.address, bob.address]);
    await assert.rejects(yacht.claim(0), /WeekOpen/);

    await networkHelpers.time.increaseTo(await yacht.weekEndsAt(0));
    await (await yacht.connect(carol).startGame()).wait();
    assert.equal((await yacht.weekInfo(1)).pool, 1n);
    assert.equal(await yacht.claimable(0, alice.address), 2n);
    assert.equal(await yacht.claimable(0, bob.address), 2n);
    await assert.rejects(yacht.connect(carol).claim(0), /NothingToClaim/);
    await (await yacht.claim(0)).wait();
    await assert.rejects(yacht.claim(0), /NothingToClaim/);
    await (await yacht.connect(bob).claim(0)).wait();
    assert.equal(await ethers.provider.getBalance(await yacht.getAddress()), 1n);
  });

  it("does not count the same player twice after resubmitting their highest score", async function () {
    const { yacht, alice, networkHelpers } = setup;
    await (await yacht.startGame()).wait();
    await networkHelpers.mine(2);
    const seedA = await yacht.gameSeed(alice.address);
    await (await yacht.submitGame(movesWithScore(seedA, 30))).wait();
    await (await yacht.startGame({ value: fee })).wait();
    await networkHelpers.mine(2);
    const seedB = await yacht.gameSeed(alice.address);
    await (await yacht.submitGame(movesWithScore(seedB, 30))).wait();
    assert.equal((await yacht.weekInfo(0)).bestScore, 30n);
    assert.equal((await yacht.weekInfo(0)).winnerCount, 1n);
  });
});

function tiedMoves(seedA: string, seedB: string): [number[], number[]] {
  return [movesWithScore(seedA, 30), movesWithScore(seedB, 30)];
}

function movesWithScore(seed: string, target: number): number[] {
  let candidates = new Map<number, number[]>([[0, []]]);
  for (let category = 0; category < 12; ++category) {
    const next = new Map<number, number[]>();
    for (const [first, second] of [[31, 31], [0, 31], [0, 0], [5, 10], [10, 5]]) {
      const score = points(playTurn(seed, category, [first, second]), category);
      for (const [subtotal, choices] of candidates) {
        if (subtotal + score <= target) next.set(subtotal + score, [...choices, first, second, category]);
      }
    }
    candidates = next;
  }
  const result = candidates.get(target);
  assert.ok(result, `Could not construct a ${target}-point scorecard`);
  return result;
}
