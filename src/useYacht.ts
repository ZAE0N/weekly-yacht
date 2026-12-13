import { useEffect, useRef, useState } from "react";
import { networkName, reader, verifyReader, wallet, walletState, yacht, chainId } from "./chain";

export type Leader = { player: string; score: bigint };
type Game = { number: bigint; week: bigint; seedBlock: bigint; active: boolean };
type RawRound = { requestId: bigint; dice: bigint; used: bigint; upper: bigint; total: bigint; turn: bigint; rolls: bigint; held: bigint; scores: bigint[]; responseBy: bigint; requestFailed: boolean; outage: boolean; entryFee: bigint };
export type VrfRound = {
  requestId: bigint;
  dice: number;
  used: number;
  upper: number;
  total: number;
  turn: number;
  rolls: number;
  held: number;
  scores: number[];
  responseBy: number;
  requestFailed: boolean;
  outage: boolean;
  entryFee: bigint;
};

export type Snapshot = {
  week: bigint;
  ends: number;
  pool: bigint;
  reserve: bigint;
  baseReward: bigint;
  entryFee: bigint;
  cutoff: number;
  responseTimeout: number;
  chainTime: number;
  observedAt: number;
  blockHash: string | null;
  blockNumber: number;
  account: string;
  freeUsed: boolean;
  registered: boolean;
  canBuy: boolean;
  refund: bigint;
  leaders: Leader[];
  game?: Game;
  round?: VrfRound;
  expired: boolean;
  prior?: { week: bigint; pool: bigint; bestScore: bigint; winnerCount: bigint; claimable: bigint };
};

async function loadSnapshot(account: string, selectedWeek: string): Promise<Snapshot | undefined> {
  if (!yacht || !reader) return;
  if ((await reader.getNetwork()).chainId !== chainId) throw new Error("다른 네트워크에 연결되어 있습니다.");
  await verifyReader();
  const block = await reader.getBlock("latest");
  if (!block) throw new Error("최신 블록을 읽을 수 없습니다.");
  const at = { blockTag: block.number };
  const week: bigint = await yacht.currentWeek(at);
  const [ends, weekInfo, reserve, baseReward, entryFee, cutoff, settings, leaders, freeUsed, game, registered, canBuy, refund] =
    await Promise.all([
      yacht.weekEndsAt(week, at), yacht.weekInfo(week, at), yacht.reserve(at), yacht.BASE_REWARD(at),
      yacht.ENTRY_FEE(at), yacht.startCutoff(at), yacht.vrfSettings(at), yacht.getTop(week, 10, at),
      account ? yacht.freeUsed(week, account, at) : false,
      account ? yacht.games(account, at) as Promise<Game> : undefined,
      account ? yacht.registered(account, at) : false,
      account ? yacht.canBuy(week, account, at) : false,
      account ? yacht.refunds(account, at) : 0n,
    ]);
  const expired = Boolean(game?.active && game.week !== week);

  const requested = selectedWeek === "" ? week - 1n : BigInt(selectedWeek);
  const canReadPrior = requested >= 0n && requested < week;
  const [past, claimable, rawRound] = await Promise.all([
    canReadPrior ? yacht.weekInfo(requested, at) : undefined,
    account && canReadPrior ? yacht.claimable(requested, account, at) : 0n,
    game && game.number > 0n ? yacht.roundState(account, at) as Promise<RawRound> : undefined,
  ]);
  const round = rawRound && {
    requestId: rawRound.requestId, dice: Number(rawRound.dice), used: Number(rawRound.used),
    upper: Number(rawRound.upper), total: Number(rawRound.total), turn: Number(rawRound.turn),
    rolls: Number(rawRound.rolls), held: Number(rawRound.held), scores: rawRound.scores.map(Number),
    responseBy: Number(rawRound.responseBy), requestFailed: rawRound.requestFailed, outage: rawRound.outage, entryFee: rawRound.entryFee,
  };
  if ((await reader.getNetwork()).chainId !== chainId) throw new Error("조회 중 네트워크가 바뀌었습니다.");
  return {
    week, ends: Number(ends), pool: weekInfo.pool, reserve, baseReward, entryFee, cutoff: Number(cutoff),
    responseTimeout: Number(settings.responseTimeout), chainTime: block.timestamp, observedAt: Date.now(), blockHash: block.hash, blockNumber: block.number,
    account, leaders, freeUsed, registered, canBuy, refund, game, expired, round,
    prior: past && { week: requested, pool: past.pool, bestScore: past.bestScore, winnerCount: past.winnerCount, claimable },
  };
}

export function useYacht(selectedWeek: string) {
  const [connection, setConnection] = useState({ account: "", correctChain: false });
  const [data, setData] = useState<Snapshot>();
  const [readError, setReadError] = useState("");
  const [revision, setRevision] = useState(0);
  const walletRevision = useRef(0);
  const refresh = () => setRevision((value) => value + 1);
  const syncWallet = async () => {
    const revision = ++walletRevision.current;
    try {
      const next = await walletState();
      if (walletRevision.current === revision) setConnection(next);
    } catch (error) {
      if (walletRevision.current === revision) setConnection({ account: "", correctChain: false });
      throw error;
    }
  };

  useEffect(() => {
    const sync = () => void syncWallet().catch(() => {});
    sync();
    wallet?.on?.("accountsChanged", sync);
    wallet?.on?.("chainChanged", sync);
    wallet?.on?.("disconnect", sync);
    return () => {
      ++walletRevision.current;
      wallet?.removeListener?.("accountsChanged", sync);
      wallet?.removeListener?.("chainChanged", sync);
      wallet?.removeListener?.("disconnect", sync);
    };
  }, []);

  const { account, correctChain } = connection;
  useEffect(() => {
    const contract = yacht;
    if (!contract) return;
    let active = true;
    let loading = false;
    const read = async () => {
      if (!active || loading) return;
      loading = true;
      try {
        const next = await loadSnapshot(correctChain ? account : "", selectedWeek);
        if (active) {
          setData((previous) => next && previous?.blockHash === next.blockHash
            ? { ...next, observedAt: previous.observedAt } : next);
          setReadError("");
        }
      } catch {
        if (active) {
          setReadError(`${networkName}에 연결하지 못했습니다. 연결이 복구되면 거래를 다시 할 수 있습니다.`);
        }
      } finally {
        loading = false;
      }
    };
    void read();
    const timer = window.setInterval(read, 3500);
    const events = ["GameStarted", "ScoreSubmitted", "Claimed", "ReserveFunded"];
    if (account && correctChain) events.push("RollRequested", "RollReady", "RollUnavailable", "GameSettled", "Refunded");
    for (const event of events) {
      void contract.on(event, read).then(() => {
        if (!active) return contract.off(event, read);
      }).catch(() => {});
    }
    return () => {
      active = false;
      window.clearInterval(timer);
      for (const event of events) void contract.off(event, read).catch(() => {});
    };
  }, [account, correctChain, selectedWeek, revision]);

  return { ...connection, data: data?.account === (correctChain ? account : "") ? data : undefined, readError, refresh, syncWallet };
}
