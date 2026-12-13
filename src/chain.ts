import { BrowserProvider, Contract, JsonRpcProvider, isAddress, isError, type Eip1193Provider, type TransactionResponse } from "ethers";
import { sepoliaCoordinator, verifyWeeklyYacht } from "./verifyContract";

type Wallet = Eip1193Provider & {
  on?: (event: string, listener: () => void) => void;
  removeListener?: (event: string, listener: () => void) => void;
};

export const chainId = import.meta.env.DEV && import.meta.env.VITE_CHAIN_ID === "31337" ? 31337n : 11155111n;
export const local = chainId === 31337n;
const vrfCoordinator = local ? import.meta.env.VITE_VRF_COORDINATOR ?? "" : sepoliaCoordinator;
export const networkName = local ? "Hardhat 로컬" : "Sepolia";

export const address = import.meta.env.VITE_CONTRACT_ADDRESS || "";
export const configured = isAddress(address) && isAddress(vrfCoordinator);
const rpcUrl = import.meta.env.VITE_RPC_URL || (local ? "http://127.0.0.1:8545" : "");
const localhost = window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";
export const localDemoWallet = import.meta.env.DEV && local && localhost
  && import.meta.env.VITE_LOCAL_DEMO_WALLET === "1";
const demoWallet: Wallet | undefined = localDemoWallet ? {
  async request({ method, params }) {
    const response = await fetch("http://127.0.0.1:8545", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method === "eth_requestAccounts" ? "eth_accounts" : method, params }),
    });
    const payload = await response.json();
    if (payload.error) throw new Error(payload.error.message);
    return payload.result;
  },
} : undefined;
export const wallet = demoWallet ?? (window as Window & { ethereum?: Wallet }).ethereum;
const walletProvider = wallet ? new BrowserProvider(wallet, "any") : undefined;
const rpcProvider = rpcUrl ? new JsonRpcProvider(rpcUrl, undefined, { polling: true }) : undefined;
export const reader = rpcProvider ?? walletProvider;

const abi = [
  "function currentWeek() view returns (uint256)",
  "function weekEndsAt(uint256) view returns (uint256)",
  "function weekInfo(uint256) view returns (uint256 pool,uint16 bestScore,uint256 winnerCount)",
  "function reserve() view returns (uint256)",
  "function BASE_REWARD() view returns (uint256)",
  "function ENTRY_FEE() view returns (uint256)",
  "function startCutoff() view returns (uint256)",
  "function freeUsed(uint256,address) view returns (bool)",
  "function games(address) view returns (uint256 number,uint256 week,uint256 seedBlock,bool active)",
  "function getTop(uint256,uint256) view returns (tuple(address player,uint16 score)[])",
  "function registered(address) view returns (bool)",
  "function canBuy(uint256,address) view returns (bool)",
  "function refunds(address) view returns (uint256)",
  "function vrfSettings() view returns (tuple(address coordinator,bytes32 keyHash,uint256 subscription,uint16 confirmations,uint32 callbackGas,bool payNative,uint16 paidGamesPerWeek,uint32 responseTimeout))",
  "function claimable(uint256,address) view returns (uint256)",
  "function startGame() payable",
  "function roundState(address) view returns (tuple(uint256 requestId,uint16 dice,uint16 used,uint16 upper,uint16 total,uint8 turn,uint8 rolls,uint8 held,uint8[12] scores,uint256 responseBy,bool requestFailed,bool outage,uint256 entryFee))",
  "function reroll(uint256 game,uint8 turn,uint8 roll,uint8 held)",
  "function recordScore(uint256 game,uint8 turn,uint8 roll,uint8 category)",
  "function retryRoll(uint256 game,uint8 turn,uint8 roll)",
  "function settleGame(uint256 game)",
  "function refundTo(address recipient)",
  "function claimTo(uint256 week,address recipient)",
  "function fundReserve() payable",
  "event GameStarted(address indexed player,uint256 indexed week,uint256 game,uint256 seedBlock)",
  "event ScoreSubmitted(address indexed player,uint256 indexed week,uint16 score)",
  "event Claimed(address indexed player,uint256 indexed week,uint256 amount)",
  "event ReserveFunded(address indexed contributor,uint256 amount)",
  "event RollRequested(address indexed player,uint256 indexed requestId,uint8 turn,uint8 roll,uint8 held)",
  "event RollReady(address indexed player,uint256 indexed requestId,uint16 dice)",
  "error StartClosed()",
  "error IncorrectFee(uint256 expected)",
  "error GameExpired()",
  "error NoActiveGame()",
  "error InvalidTurn(uint256 turn)",
  "error NothingToClaim()",
  "error WeekOpen()",
  "error EmptyDeposit()",
  "error RoundInProgress()",
  "error RandomnessPending()",
  "error InvalidRoll()",
  "error StaleAction()",
  "error PlayerNotRegistered()",
  "error PaidEntryUnavailable()",
  "error RollWindowClosed()",
  "error InitialRollUnavailable()",
  "error RetryUnavailable()",
  "error SettlementUnavailable()",
  "error NothingToRefund()",
  "error InvalidRecipient()",
  "error TransferFailed()",
];

export const yacht = configured && reader ? new Contract(address, abi, reader) : undefined;
let readVerification: Promise<void> | undefined;

export function verifyReader() {
  if (!reader || !configured) return;
  readVerification ??= verifyWeeklyYacht(reader, address, vrfCoordinator).catch((error: unknown) => {
    readVerification = undefined;
    throw error;
  });
  return readVerification;
}

export async function walletState() {
  if (!wallet) return { account: "", correctChain: false };
  const [accounts, id] = await Promise.all([
    wallet.request({ method: "eth_accounts" }) as Promise<string[]>,
    wallet.request({ method: "eth_chainId" }) as Promise<string>,
  ]);
  return { account: accounts[0] ?? "", correctChain: BigInt(id) === chainId };
}

export async function connectWallet() {
  if (!wallet) throw new Error("MetaMask를 설치한 뒤 이 화면을 다시 열어 주세요.");
  await wallet.request({ method: "eth_requestAccounts" });
  if ((await walletState()).correctChain) return;
  const hex = `0x${chainId.toString(16)}`;
  try {
    await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902 || !rpcUrl) throw error;
    await wallet.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: hex, chainName: networkName, rpcUrls: [rpcUrl], nativeCurrency: {
        name: "Ether", symbol: "ETH", decimals: 18,
      } }],
    });
    await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  }
}

export async function writableYacht(account: string) {
  if (!wallet || !configured) throw new Error("지갑과 계약 주소를 확인해 주세요.");
  const provider = new BrowserProvider(wallet, chainId);
  await verifyWalletAccount(account);
  await verifyWeeklyYacht(provider, address, vrfCoordinator);
  const signer = await provider.getSigner(account);
  await verifyWalletAccount(account);
  return new Contract(address, abi, signer);
}

export async function walletSigner(account: string) {
  if (!wallet) throw new Error("지갑을 연결해 주세요.");
  await verifyWalletAccount(account);
  const signer = await new BrowserProvider(wallet, chainId).getSigner(account);
  await verifyWalletAccount(account);
  return signer;
}

async function verifyWalletAccount(account: string) {
  const state = await walletState();
  if (!state.correctChain) throw new Error(`${networkName} 네트워크로 전환해 주세요.`);
  if (state.account.toLowerCase() !== account.toLowerCase()) throw new Error("MetaMask에서 선택한 계정이 바뀌었습니다.");
}

export function errorMessage(error: unknown) {
  const details = (error ?? {}) as { code?: string | number; revert?: { name?: string }; shortMessage?: string };
  if (details.code === 4001 || details.code === "ACTION_REJECTED") return "지갑에서 요청을 취소했습니다.";
  if (details.code === 4902) return `${networkName} 네트워크를 지갑에서 활성화해 주세요.`;
  if (details.code === -32002) return "지갑에 열린 요청을 확인해 주세요.";
  if (details.code === "INSUFFICIENT_FUNDS") return "참가비와 가스비를 낼 ETH가 부족합니다.";
  if (details.code === "TIMEOUT") return "거래 확인이 지연되고 있습니다. 지갑 활동 내역을 확인해 주세요.";
  if (details.code === "TRANSACTION_REPLACED") return "지갑에서 원래 거래를 취소하거나 다른 거래로 바꿨습니다.";
  const messages: Record<string, string> = {
    StartClosed: "마감 전 시작 금지 시간입니다.",
    IncorrectFee: "참가비가 바뀌었습니다. 이번 주 현황을 확인해 주세요.",
    GameExpired: "이 판의 제출 기한이 지났습니다.",
    NoActiveGame: "제출할 수 있는 판이 없습니다.",
    NothingToClaim: "수령할 보상이 없습니다.",
    WeekOpen: "해당 주가 끝난 뒤 보상을 수령할 수 있습니다.",
    InvalidTurn: "점수표의 칸과 주사위 선택을 확인해 주세요.",
    RoundInProgress: "진행 중인 판을 계속 플레이해 주세요.",
    RandomnessPending: "주사위 결과가 도착할 때까지 기다려 주세요.",
    InvalidRoll: "남은 굴림과 유지할 주사위를 확인해 주세요.",
    StaleAction: "판 상태가 바뀌었습니다. 현재 결과를 확인해 주세요.",
    PlayerNotRegistered: "대회 참가 명단에 등록된 지갑으로 연결해 주세요.",
    PaidEntryUnavailable: "이번 대회의 추가 참가 자리가 없습니다.",
    RollWindowClosed: "마감까지 새 주사위 결과를 받을 시간이 부족합니다.",
    InitialRollUnavailable: "첫 주사위 요청이 접수되지 않았습니다. 참가권은 그대로입니다.",
    RetryUnavailable: "이미 접수되었거나 요청 대기 기한이 끝났습니다.",
    SettlementUnavailable: "아직 판을 정산할 수 없습니다.",
    NothingToRefund: "수령할 참가비 환급액이 없습니다.",
    EmptyDeposit: "0 ETH보다 큰 금액을 입력해 주세요.",
    InvalidRecipient: "ETH를 받을 지갑 주소를 확인해 주세요.",
    TransferFailed: "이 지갑이 ETH를 받지 못했습니다. 다른 수령 주소를 입력해 주세요.",
  };
  return messages[details.revert?.name ?? ""] ?? details.shortMessage ??
    (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");
}

export async function waitForWalletTransaction(transaction: TransactionResponse) {
  try {
    const receipt = await transaction.wait(1, 45_000);
    if (!receipt) throw new Error("거래 영수증을 확인할 수 없습니다.");
    return receipt;
  } catch (error) {
    if (isError(error, "TRANSACTION_REPLACED")) {
      if (error.reason === "repriced" && error.receipt.status === 1) return error.receipt;
    }
    throw error;
  }
}
