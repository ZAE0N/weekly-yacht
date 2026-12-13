import { BrowserProvider, ContractFactory, formatEther, getAddress, getCreateAddress, isError, isHexString, keccak256, parseEther, ZeroAddress, type Eip1193Provider, type JsonRpcSigner, type Provider, type TransactionResponse } from "ethers";
import { waitForWalletTransaction } from "./chain";
import { callbackGas, checkVrfBudget, confirmations, demoRollRequests, matchesDeployment, readDeploymentRecord, replacementDeployment, type DeploymentRecord } from "./deployChecks";
import { sepoliaCoordinator, verifyWeeklyYacht, vrfCreationHash } from "./verifyContract";

const chainId = 11155111n;
const keyHash = "0x787d74caea10b2b357790d5b5247c2f63d1d91572a9846f780606e4d953677ae";
const rollSeconds = (confirmations + 1) * 12;
const storageKey = "weekly-yacht-vrf-sepolia-deploy";
const explorerUrl = "https://sepolia.etherscan.io";
const config = import.meta.env;
const wallet = (window as Window & { ethereum?: Eip1193Provider }).ethereum;
const checkButton = document.querySelector<HTMLButtonElement>("#check")!;
const deployButton = document.querySelector<HTMLButtonElement>("#deploy")!;
const status = document.querySelector<HTMLOutputElement>("#status")!;
const details = document.querySelector<HTMLDetailsElement>("#details")!;
const txLink = document.querySelector<HTMLAnchorElement>("#transaction")!;
const contractLink = document.querySelector<HTMLAnchorElement>("#explorer")!;
const result = document.querySelector<HTMLElement>("#result")!;
const addressOutput = document.querySelector<HTMLElement>("#address")!;
let availableAction: { key: string; kind: "deploy" } | { key: string; kind: "cancel"; nonce: number } | undefined;
let working = false;

function setup() {
  const duration = Number(config.VITE_VRF_DURATION_SECONDS);
  const cutoff = Number(config.VITE_VRF_CUTOFF_SECONDS);
  const timeout = Number(config.VITE_VRF_RESPONSE_SECONDS);
  const subscription = String(config.VITE_VRF_SUBSCRIPTION_ID ?? "");
  const payment = config.VITE_VRF_PAYMENT;
  const minimum = String(config.VITE_VRF_MIN_BALANCE || "0");
  if (![duration, cutoff, timeout].every(Number.isSafeInteger) || timeout <= 0 || timeout > cutoff
    || cutoff >= duration || timeout > 0xffffffff || !/^\d{1,78}$/.test(subscription)
    || BigInt(subscription) <= 0n || BigInt(subscription) >= (1n << 256n)
    || (payment !== "ETH" && payment !== "LINK") || !/^\d{1,12}(\.\d{1,18})?$/.test(minimum)) {
    throw new Error("대회 시간, 난수 구독 번호, 결제 통화와 필요 잔액을 설정해 주세요.");
  }
  if (timeout < rollSeconds || cutoff < demoRollRequests * rollSeconds) {
    throw new Error(`Sepolia에서는 응답 기한을 ${rollSeconds}초 이상, 시작 제한을 마감 ${demoRollRequests * rollSeconds}초 전 이상으로 설정해 주세요.`);
  }
  const players = String(config.VITE_VRF_PLAYERS ?? "").split(",").map((value) => value.trim()).filter(Boolean).map(getAddress);
  if (!players.length || players.includes(ZeroAddress) || new Set(players).size !== players.length) {
    throw new Error("참가 지갑을 중복 없이 등록해 주세요.");
  }
  return { duration, cutoff, timeout, subscription: BigInt(subscription), payment, minimum: parseEther(minimum), players };
}

async function providerForSepolia() {
  if (!wallet) throw new Error("MetaMask가 설치된 브라우저에서 열어 주세요.");
  const id = "0xaa36a7";
  if (await wallet.request({ method: "eth_chainId" }) !== id) {
    await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: id }] });
  }
  const provider = new BrowserProvider(wallet, chainId);
  if ((await provider.getNetwork()).chainId !== chainId) throw new Error("MetaMask에서 Sepolia를 선택해 주세요.");
  return provider;
}

async function prepareTransaction(options: ReturnType<typeof setup>) {
  const response = await fetch("/artifacts/contracts/WeeklyYachtVrf.sol/WeeklyYachtVrf.json", { cache: "no-store" });
  if (!response.ok) throw new Error("대회 계약의 컴파일 결과를 찾을 수 없습니다.");
  const artifact = await response.json() as { bytecode?: unknown };
  if (typeof artifact.bytecode !== "string" || !isHexString(artifact.bytecode) || keccak256(artifact.bytecode) !== vrfCreationHash) {
    throw new Error("컴파일 결과가 승인된 대회 계약 코드와 다릅니다.");
  }
  const factory = new ContractFactory([
    "constructor(uint256 duration,uint256 cutoff,tuple(address coordinator,bytes32 keyHash,uint256 subscription,uint16 confirmations,uint32 callbackGas,bool payNative,uint16 paidGamesPerWeek,uint32 responseTimeout) config,address[] players)",
  ], artifact.bytecode);
  return factory.getDeployTransaction(options.duration, options.cutoff, [
    sepoliaCoordinator, keyHash, options.subscription, confirmations, callbackGas, options.payment === "ETH", 0, options.timeout,
  ], options.players);
}

function showHash(hash: string) {
  txLink.href = `${explorerUrl}/tx/${hash}`;
  txLink.hidden = false;
  details.hidden = false;
}

async function showDeployment(provider: Provider, transaction: TransactionResponse, account: string, data: string,
  subscription: bigint, key: string, record: DeploymentRecord) {
  const receipt = await provider.getTransactionReceipt(transaction.hash);
  const address = getCreateAddress({ from: account, nonce: record.nonce });
  if (!receipt || receipt.status !== 1 || receipt.contractAddress?.toLowerCase() !== address.toLowerCase()
    || transaction.nonce !== record.nonce || !matchesDeployment(transaction, account, data)) {
    throw new Error("배포 거래의 지갑, 거래 순번 또는 설정이 예상과 다릅니다.");
  }
  await verifyWeeklyYacht(provider, address, sepoliaCoordinator);
  showHash(receipt.hash);
  contractLink.href = `${explorerUrl}/address/${address}`;
  addressOutput.textContent = address;
  result.hidden = false;
  contractLink.hidden = false;
  localStorage.setItem(key, JSON.stringify({ ...record, hash: receipt.hash }));
  status.value = `대회 계약을 확인했습니다. 난수 구독 ${subscription}에 이 주소를 소비자로 등록한 뒤 대회에 연결해 주세요.`;
}

async function readOrMigrateDeployment(provider: BrowserProvider, key: string, account: string, data: string) {
  const stored = readDeploymentRecord(localStorage.getItem(key));
  if (stored) return { record: stored };
  const oldHash = localStorage.getItem(storageKey);
  if (!oldHash || !isHexString(oldHash, 32)) return {};
  const old = await provider.getTransaction(oldHash);
  if (!old) return { unverifiedLegacy: oldHash };
  if (!matchesDeployment(old, account, data)) return {};
  const record = { hash: old.hash, nonce: old.nonce, block: old.blockNumber ?? 0 };
  localStorage.setItem(key, JSON.stringify(record));
  localStorage.removeItem(storageKey);
  return { record };
}

async function checkDeployment(signer: JsonRpcSigner, key: string, data: string, subscription: bigint, record: DeploymentRecord) {
  const provider = signer.provider;
  const account = signer.address;
  showHash(record.hash);
  const receipt = await provider.getTransactionReceipt(record.hash);
  if (receipt?.status === 1) {
    const original = await provider.getTransaction(record.hash);
    if (!original) throw new Error("배포 영수증을 찾았습니다. 거래 정보가 조회되면 다시 확인해 주세요.");
    await showDeployment(provider, original, account, data, subscription, key, record);
    return "confirmed";
  }
  if (receipt?.status !== 0) {
    const latest = await provider.getBlockNumber();
    const nonce = await provider.getTransactionCount(account, latest);
    if (nonce <= record.nonce) {
      const [original, pendingNonce] = await Promise.all([
        provider.getTransaction(record.hash), provider.getTransactionCount(account, "pending"),
      ]);
      if (nonce === record.nonce && pendingNonce === nonce && !original) return "missing";
      status.value = "배포 또는 교체 거래가 대기 중입니다. MetaMask 활동 내역에서 확인해 주세요.";
      return "pending";
    }
    const replacement = await replacementDeployment(provider, account, record, latest);
    if (replacement && matchesDeployment(replacement, account, data)) {
      await showDeployment(provider, replacement, account, data, subscription, key, record);
      return "confirmed";
    }
  }
  localStorage.removeItem(key);
  return "closed";
}

function explain(error: unknown) {
  if (isError(error, "ACTION_REJECTED") || (error as { code?: number } | null)?.code === 4001) return "MetaMask에서 요청을 취소했습니다.";
  if (isError(error, "TRANSACTION_REPLACED")) return "지갑에서 배포 거래를 취소하거나 다른 거래로 교체했습니다.";
  if (isError(error, "INSUFFICIENT_FUNDS")) return "배포 가스비를 낼 Sepolia ETH가 부족합니다.";
  if (isError(error, "TIMEOUT")) return "배포 확인이 지연되고 있습니다. 거래 상태를 다시 확인해 주세요.";
  return error instanceof Error ? error.message : "배포 준비 상태를 확인하지 못했습니다.";
}

async function apply(send: boolean) {
  if (working) return;
  working = true;
  const requestedAction = availableAction;
  availableAction = undefined;
  checkButton.disabled = true;
  deployButton.disabled = true;
  details.hidden = txLink.hidden = result.hidden = contractLink.hidden = true;
  delete status.dataset.error;
  status.value = "배포 준비 상태를 확인하는 중입니다.";
  try {
    availableAction = await navigator.locks.request(storageKey, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("다른 탭에서 확인 중입니다.");
      const options = setup();
      const provider = await providerForSepolia();
      const signer = await provider.getSigner();
      const account = signer.address;
      const transaction = await prepareTransaction(options);
      const data = transaction.data!;
      const key = `${storageKey}:${chainId}:${account.toLowerCase()}:${keccak256(data)}`;
      if (send && requestedAction?.key !== key) throw new Error("지갑이나 설정이 바뀌었습니다. 배포 준비를 다시 확인해 주세요.");

      const { record, unverifiedLegacy } = await readOrMigrateDeployment(provider, key, account, data);
      if (unverifiedLegacy) showHash(unverifiedLegacy);
      if (record) {
        const recovered = await checkDeployment(signer, key, data, options.subscription, record);
        if (recovered === "confirmed" || recovered === "pending") return;
        if (recovered === "missing") {
          if (!send || requestedAction?.kind !== "cancel" || requestedAction.nonce !== record.nonce) {
            status.value = "배포 거래가 조회되지 않습니다. 같은 순번의 취소 거래로 배포 화면을 복구할 수 있습니다.";
            return { key, kind: "cancel", nonce: record.nonce } as const;
          }
          status.value = "MetaMask에서 같은 순번의 취소 거래 승인을 기다리는 중입니다.";
          const cancellation = await signer.sendTransaction({ to: account, value: 0n, nonce: record.nonce, chainId });
          if (cancellation.nonce !== record.nonce || cancellation.to?.toLowerCase() !== account.toLowerCase()
            || cancellation.from.toLowerCase() !== account.toLowerCase() || cancellation.value !== 0n || cancellation.data !== "0x") {
            throw new Error("취소 거래가 예상과 다릅니다. 기존 배포 거래를 다시 확인해 주세요.");
          }
          const receipt = await waitForWalletTransaction(cancellation);
          localStorage.removeItem(key);
          showHash(receipt.hash);
          status.value = "이전 배포 거래를 취소했습니다. 배포 준비를 다시 확인해 주세요.";
          return;
        }
        if (send) throw new Error("이전 배포 거래가 종료되었습니다. 배포 준비를 다시 확인해 주세요.");
      }
      if (send && requestedAction?.kind !== "deploy") throw new Error("이전 배포 거래가 종료되었습니다. 배포 준비를 다시 확인해 주세요.");
      const required = await checkVrfBudget(provider, options.subscription, options.payment, options.minimum, keyHash);
      if (await provider.getBalance(account) === 0n) throw new Error("배포 가스비를 낼 Sepolia ETH가 필요합니다.");
      await provider.estimateGas({ ...transaction, from: account, chainId });
      if (!send) {
        const legacy = unverifiedLegacy ? " 이전 방식의 배포 기록이 조회되지 않아 MetaMask 활동 내역을 확인해 주세요." : "";
        status.value = `참가 지갑 ${options.players.length}개, 지갑당 무료 1판. 주사위 ${demoRollRequests}회 굴림에 필요한 잔액 ${formatEther(required)} ${options.payment}를 확인했습니다.${legacy}`;
        return { key, kind: "deploy" } as const;
      }
      await provider.getNetwork();
      const block = await provider.getBlockNumber();
      status.value = "MetaMask에서 배포 거래 승인을 기다리는 중입니다.";
      const pending = await signer.sendTransaction({ ...transaction, chainId });
      showHash(pending.hash);
      const submitted = { hash: pending.hash, nonce: pending.nonce, block };
      localStorage.setItem(key, JSON.stringify(submitted));
      const receipt = await waitForWalletTransaction(pending.replaceableTransaction(block));
      const confirmed = await provider.getTransaction(receipt.hash);
      if (!confirmed) throw new Error("배포 영수증을 찾았습니다. 거래 정보가 조회되면 다시 확인해 주세요.");
      await showDeployment(provider, confirmed, account, data, options.subscription, key, submitted);
    });
  } catch (error) {
    status.dataset.error = "";
    status.value = explain(error);
  } finally {
    working = false;
    checkButton.disabled = false;
    deployButton.disabled = !availableAction;
    deployButton.textContent = availableAction?.kind === "cancel" ? "배포 거래 취소 요청" : "MetaMask로 배포";
  }
}

if (!import.meta.env.DEV || !["127.0.0.1", "localhost"].includes(window.location.hostname)) {
  status.value = "배포 준비 화면은 로컬에서 열어 주세요.";
} else {
  try {
    const options = setup();
    document.querySelector("#duration")!.textContent = `${options.duration}초`;
    document.querySelector("#cutoff")!.textContent = `마감 ${options.cutoff}초 전까지`;
    checkButton.disabled = false;
    checkButton.addEventListener("click", () => void apply(false));
    deployButton.addEventListener("click", () => { if (availableAction) void apply(true); });
    status.value = "Sepolia 지갑에서 난수 구독과 배포 준비 상태를 확인해 주세요.";
  } catch (error) {
    status.value = explain(error);
  }
}
