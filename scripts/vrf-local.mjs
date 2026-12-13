import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { Contract, ContractFactory, JsonRpcProvider, formatEther, hexlify, ZeroHash } from "ethers";

const rpc = new JsonRpcProvider("http://127.0.0.1:8545", undefined, { polling: true, pollingInterval: 250 });
const artifact = async (name, location) => {
  const path = new URL(`../artifacts/contracts/${location}/${name}.json`, import.meta.url);
  return JSON.parse(await readFile(path, "utf8"));
};
const yachtArtifact = await artifact("WeeklyYachtVrf", "WeeklyYachtVrf.sol");
const coordinatorArtifact = await artifact("LocalVrfCoordinator", "test/LocalVrfCoordinator.sol");
const confirmations = 3;
if ((await rpc.getNetwork()).chainId !== 31337n) throw new Error("Expected local chain 31337");

if (process.argv[2] === "benchmark") {
  const address = process.argv[3];
  if (!address) throw new Error("Usage: vrf-local.mjs benchmark <local contract address>");
  async function play(rollsPerTurn) {
    const signer = await rpc.getSigner(rollsPerTurn);
    const player = await signer.getAddress();
    const yacht = new Contract(address, yachtArtifact.abi, signer);
    const started = performance.now();
    let gas = 0n;
    let fee = 0n;
    const waits = [];
    async function act(promise) {
      const tx = await promise;
      const receipt = await tx.wait();
      gas += receipt.gasUsed;
      fee += receipt.fee;
      return performance.now();
    }
    let confirmed = await act(yacht.startGame());
    const { number } = await yacht.games(player);
    for (let turn = 0; turn < 12; turn++) {
      for (let roll = 1; roll <= rollsPerTurn; roll++) {
        const deadline = performance.now() + 25000;
        while (true) {
          const round = await yacht.roundState(player);
          if (round.turn === BigInt(turn) && round.rolls === BigInt(roll) && round.requestId === 0n) break;
          if (performance.now() >= deadline) throw new Error(`Timed out waiting for turn ${turn + 1}, roll ${roll}`);
          await wait(200);
        }
        waits.push((performance.now() - confirmed) / 1000);
        if (roll < rollsPerTurn) confirmed = await act(yacht.reroll(number, turn, roll, 3));
      }
      confirmed = await act(yacht.recordScore(number, turn, rollsPerTurn, turn));
    }
    const round = await yacht.roundState(player);
    if (round.turn !== 12n || (await yacht.games(player)).active) throw new Error("Game did not finish");
    const mean = waits.reduce((sum, seconds) => sum + seconds, 0) / waits.length;
    console.log(JSON.stringify({
      rollsPerTurn, actions: waits.length + 1, requests: waits.length, gas: String(gas), feeETH: formatEther(fee),
      meanWaitSeconds: mean.toFixed(2), minWaitSeconds: Math.min(...waits).toFixed(2), maxWaitSeconds: Math.max(...waits).toFixed(2),
      fullGameSeconds: ((performance.now() - started) / 1000).toFixed(2),
    }));
  }
  await Promise.all([play(1), play(3)]);
  rpc.destroy();
} else {
  const operator = await rpc.getSigner(9);
  const mock = await new ContractFactory(coordinatorArtifact.abi, coordinatorArtifact.bytecode, operator).deploy();
  await mock.waitForDeployment();
  const coordinator = await mock.getAddress();
  const participants = await Promise.all([0, 1, 2, 3].map(async (index) => (await rpc.getSigner(index)).getAddress()));
  const manual = process.argv[2] === "manual";
  const yacht = await new ContractFactory(yachtArtifact.abi, yachtArtifact.bytecode, operator).deploy(
    3600, 60, [coordinator, ZeroHash, 1n, confirmations, 170000, true, manual ? 1 : 0, 45], participants,
  );
  await yacht.waitForDeployment();
  console.log(JSON.stringify({ address: await yacht.getAddress(), coordinator, confirmations }));
  if (manual) {
    rpc.destroy();
    process.exit(0);
  }

  let nextBlock = (await yacht.deploymentTransaction().wait()).blockNumber;
  const requests = new Map();
  for (;;) {
    const height = await rpc.getBlockNumber();
    if (nextBlock <= height) {
      const batch = await yacht.queryFilter(yacht.filters.RollRequested(), nextBlock, height);
      for (const event of batch) requests.set(event.args.requestId, event.blockNumber + confirmations);
      nextBlock = height + 1;
    }
    const transactions = [];
    for (const [id, eligible] of requests) {
      if (height < eligible) continue;
      const tx = await mock.fulfill(id, BigInt(hexlify(randomBytes(32))), { gasLimit: 250000 });
      requests.delete(id);
      transactions.push(tx.wait());
    }
    await Promise.all(transactions);
    await wait(150);
  }
}
