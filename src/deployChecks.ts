import { Contract, ZeroAddress, formatEther, getCreateAddress, isHexString, type Provider, type TransactionResponse } from "ethers";
import { sepoliaCoordinator } from "./verifyContract";

export type DeploymentRecord = { hash: string; nonce: number; block: number };

export function readDeploymentRecord(value: string | null): DeploymentRecord | undefined {
  if (!value) return;
  const record = JSON.parse(value) as Partial<DeploymentRecord> | null;
  if (!record || typeof record.hash !== "string" || !isHexString(record.hash, 32)
    || typeof record.nonce !== "number" || !Number.isSafeInteger(record.nonce) || record.nonce < 0
    || typeof record.block !== "number" || !Number.isSafeInteger(record.block) || record.block < 0) {
    throw new Error("저장된 배포 기록에 문제가 있습니다. MetaMask에서 이전 배포 거래를 확인해 주세요.");
  }
  return { hash: record.hash, nonce: record.nonce, block: record.block };
}

export function matchesDeployment(tx: TransactionResponse | null, account: string, data: string) {
  return tx?.from.toLowerCase() === account.toLowerCase() && tx.to === null && tx.value === 0n
    && tx.data.toLowerCase() === data.toLowerCase();
}

export async function replacementDeployment(provider: Pick<Provider, "getBlock" | "getTransactionCount" | "getCode">,
  account: string, record: DeploymentRecord, latest: number) {
  const address = getCreateAddress({ from: account, nonce: record.nonce });
  if (await provider.getCode(address, latest) === "0x") return null;

  let first = Math.min(record.block, latest);
  if (first > 0 && await provider.getTransactionCount(account, first - 1) > record.nonce) first = 0;
  let last = latest;
  while (first < last) {
    const mid = Math.floor((first + last) / 2);
    if (await provider.getTransactionCount(account, mid) > record.nonce) last = mid;
    else first = mid + 1;
  }
  const block = await provider.getBlock(first, true);
  const replacement = block?.prefetchedTransactions.find((tx) =>
    tx.from.toLowerCase() === account.toLowerCase() && tx.nonce === record.nonce);
  if (!replacement) throw new Error("해당 거래 순번의 계약은 확인됐지만 배포 거래를 조회하지 못했습니다. MetaMask에서 확인해 주세요.");
  return replacement;
}

export const demoRollRequests = 12;
export const callbackGas = 170000;
export const confirmations = 3;

export function demoVrfCost(gasPrice: bigint, premium: bigint, flatFeePpm: bigint, weiPerLink?: bigint) {
  // Chainlink uses 200,000 gas for the verification estimate.
  const gasWei = gasPrice * (200000n + BigInt(callbackGas));
  const totalWei = (gasWei * (100n + premium) + 99n) / 100n + flatFeePpm * 10n ** 12n;
  const perRequest = weiPerLink === undefined ? totalWei : (totalWei * 10n ** 18n + weiPerLink - 1n) / weiPerLink;
  return BigInt(demoRollRequests) * perRequest;
}

export async function checkVrfBudget(provider: Provider, id: bigint, payment: "ETH" | "LINK", minimum: bigint, keyHash: string) {
  const coordinator = new Contract(sepoliaCoordinator, [
    "function getSubscription(uint256) view returns (uint96 balance,uint96 nativeBalance,uint64 reqCount,address owner,address[] consumers)",
    "function s_config() view returns (uint16 minimumRequestConfirmations,uint32 maxGasLimit,bool reentrancyLock,uint32 stalenessSeconds,uint32 gasAfterPaymentCalculation,uint32 fulfillmentFlatFeeNativePPM,uint32 fulfillmentFlatFeeLinkDiscountPPM,uint8 nativePremiumPercentage,uint8 linkPremiumPercentage)",
    "function s_provingKeys(bytes32) view returns (bool exists,uint64 maxGas)",
    "function LINK_NATIVE_FEED() view returns (address)",
    "function s_fallbackWeiPerUnitLink() view returns (int256)",
  ], provider);
  const block = await provider.getBlock("latest");
  if (!block) throw new Error("난수 구독 잔액을 조회할 블록을 확인할 수 없습니다.");
  const at = { blockTag: block.number };
  const [subscription, config, lane] = await Promise.all([
    coordinator.getSubscription(id, at), coordinator.s_config(at), coordinator.s_provingKeys(keyHash, at),
  ]);
  if (subscription.owner === ZeroAddress) throw new Error("Sepolia 난수 구독 번호와 소유자를 확인해 주세요.");
  if (!lane.exists || lane.maxGas <= 0n || config.maxGasLimit < BigInt(callbackGas)
    || config.minimumRequestConfirmations > BigInt(confirmations)) {
    throw new Error("난수 서비스의 가스 한도와 블록 확인 설정이 배포 설정과 맞지 않습니다.");
  }
  const native = payment === "ETH";
  const flatFee = (native ? config.fulfillmentFlatFeeNativePPM
    : config.fulfillmentFlatFeeNativePPM - config.fulfillmentFlatFeeLinkDiscountPPM) as bigint;
  const premium: bigint = native ? config.nativePremiumPercentage : config.linkPremiumPercentage;
  let rate: bigint | undefined;
  if (!native) {
    const [feedAddress, fallbackRate] = await Promise.all([
      coordinator.LINK_NATIVE_FEED(at), coordinator.s_fallbackWeiPerUnitLink(at) as Promise<bigint>,
    ]);
    const feed = new Contract(feedAddress, [
      "function latestRoundData() view returns (uint80 roundId,int256 answer,uint256 startedAt,uint256 updatedAt,uint80 answeredInRound)",
    ], provider);
    const { answer, updatedAt } = await feed.latestRoundData(at) as { answer: bigint; updatedAt: bigint };
    const chainTime = BigInt(block.timestamp);
    if (updatedAt > chainTime) throw new Error("LINK 환율의 갱신 시간을 확인할 수 없습니다.");
    const stale = config.stalenessSeconds > 0n && chainTime - updatedAt > config.stalenessSeconds;
    rate = stale ? fallbackRate : answer;
    if (rate <= 0n || (!stale && updatedAt === 0n) || flatFee < 0n) throw new Error("난수 요청에 적용되는 LINK 환율과 수수료를 확인할 수 없습니다.");
    if (config.stalenessSeconds > 0n && fallbackRate > 0n && fallbackRate < rate) rate = fallbackRate;
  }
  const cost = demoVrfCost(lane.maxGas, premium, flatFee, rate);
  const required = cost > minimum ? cost : minimum;
  const balance: bigint = native ? subscription.nativeBalance : subscription.balance;
  if (balance < required) {
    throw new Error(`주사위 ${demoRollRequests}회 굴림에 필요한 잔액이 부족합니다. 필요 ${formatEther(required)} ${payment}, 현재 ${formatEther(balance)} ${payment}.`);
  }
  return required;
}
