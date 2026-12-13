import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { formatEther, hexlify, isAddress, isError, isHexString, parseEther, ZeroAddress, type Contract, type ContractTransactionResponse, type TransactionResponse } from "ethers";
import { address, chainId, configured, connectWallet, errorMessage, local, localDemoWallet, networkName, wallet, walletSigner, waitForWalletTransaction, writableYacht } from "./chain";
import { allHeld, categories, categoryExamples, categoryRules, newTurn, playTurn, points, scorecard, type Turn } from "./game";
import { useYacht, type Leader, type VrfRound } from "./useYacht";
import type { DiceRoll, DiceTransfer } from "./DiceTray";
import { DiceMascot, rollReaction, type AvatarEvent } from "./BoardAvatars";
import type { Reaction } from "./avatarReactions";
import "./style.css";

const DiceTray = lazy(() => import("./DiceTray"));
const shorten = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const ether = (value: bigint) => formatEther(value).replace(/\.0$/, "");
const displayWeek = (week: bigint) => String(week + 1n);
const scoreIcons = [
  "die-1", "die-2", "die-3", "die-4", "die-5", "die-6",
  "choice", "four-kind", "full-house", "small-straight", "large-straight", "yacht",
];
function ScoreIcon({ index }: { index: number }) {
  return <img className="icon-picture" src={`/score-icons/${scoreIcons[index]}.png`}
    width="192" height="192" alt="" draggable={false} />;
}

function Dice({ face, held = false, toggle, label, disabled, index }: {
  face: number;
  held?: boolean;
  toggle?: () => void;
  label?: string;
  disabled?: boolean;
  index?: number;
}) {
  const name = label ?? `주사위 ${face}`;
  const faceContent = <ScoreIcon index={face - 1} />;
  if (!toggle) return <span className="dice" aria-label={name}>{faceContent}</span>;
  return (
    <button type="button" className="dice" aria-label={`${name}, ${held ? "유지 해제" : "유지"}`} aria-pressed={held}
      data-face={face} data-die-index={index} disabled={disabled} onClick={toggle}>
      {faceContent}
    </button>
  );
}

function timeLeft(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (days) return `${days}일 ${hours}시간`;
  if (hours) return `${hours}시간 ${minutes}분`;
  return `${minutes}분 ${seconds % 60}초`;
}

type BoardTurn = Turn & { rack: number[] };
const newBoardTurn: BoardTurn = { ...newTurn, rack: [] };

function GameBoard({ seed, disabled, availability, rollClosed = false, initialReaction = "ready", externalReaction,
  chainRound, onChainRoll, onChainRecord }: {
  seed?: string;
  disabled: boolean;
  availability: string;
  rollClosed?: boolean;
  initialReaction?: Reaction;
  externalReaction?: Reaction;
  chainRound?: VrfRound;
  onChainRoll?: (held: number) => void;
  onChainRecord?: (category: number) => void;
}) {
  const [turn, setTurn] = useState(() => {
    if (!chainRound?.held) return newBoardTurn;
    const rack = Array.from({ length: 5 }, (_, index) => index).filter((index) => chainRound.held & (1 << index));
    return { ...newBoardTurn, held: chainRound.held, rack };
  });
  const [roll, setRoll] = useState<DiceRoll | null>(null);
  const [transfer, setTransfer] = useState<DiceTransfer | null>(null);
  const previousRoll = useRef<DiceRoll | null>(null);
  const chainPlay = Boolean(onChainRoll);
  const turnNumber = chainRound?.turn ?? turn.moves.length / 3;
  const complete = turnNumber === 12;
  const playable = Boolean((chainRound || seed) && !complete);
  const hasDice = playable && (chainPlay ? Boolean(chainRound?.rolls) : turn.started);
  const packed = chainRound?.dice;
  const dice = useMemo(
    () => !hasDice ? [] : packed !== undefined
      ? Array.from({ length: 5 }, (_, index) => (packed >> (index * 3)) & 7)
      : seed ? playTurn(seed, turnNumber, turn.masks) : [],
    [seed, hasDice, turnNumber, turn.masks, packed],
  );
  const card = useMemo(() => {
    if (chainRound) {
      const scores = new Map(chainRound.scores.flatMap((score, category) =>
        chainRound.used & (1 << category) ? [[category, score] as const] : []));
      const bonus = chainRound.upper >= 63 ? 35 : 0;
      return { scores, upper: chainRound.upper, bonus, total: chainRound.total + bonus };
    }
    return seed ? scorecard(seed, turn.moves) : { scores: new Map<number, number>(), upper: 0, bonus: 0, total: 0 };
  }, [chainRound, seed, turn.moves]);
  const rollsLeft = playable ? 3 - (chainRound?.rolls ?? (turn.started ? 1 + turn.masks.length : 0)) : 0;
  const [avatar, setAvatar] = useState<AvatarEvent>(() => complete ? { reaction: "complete", total: card.total }
    : { reaction: hasDice ? rollReaction(dice, rollsLeft, card.scores) : initialReaction });
  const canRoll = rollsLeft > 0 && !disabled && !rollClosed && !roll && !transfer && (!chainPlay || (hasDice && turn.held !== allHeld));
  const canRecord = hasDice && !disabled && !roll && !transfer;
  const previews = hasDice && !roll
    ? categories.map((_, category) => card.scores.has(category) ? undefined : points(dice, category))
    : [];
  const bestPreview = Math.max(...previews.map((score) => score ?? -Infinity));
  const previousRound = useRef(chainRound);
  useLayoutEffect(() => {
    const previous = previousRound.current;
    previousRound.current = chainRound;
    if (!previous || !chainRound) return;
    const recordedCategory = chainRound.turn === previous.turn + 1 && chainRound.turn < 12
      ? categories.findIndex((_, index) => Boolean(chainRound.used & ~previous.used & (1 << index)))
      : -1;
    if (previous.turn !== chainRound.turn) {
      setTurn(newBoardTurn);
      setTransfer(null);
      if (chainRound.turn === 12) setAvatar({ reaction: "complete", total: card.total });
      else if (recordedCategory >= 0) {
        const score = chainRound.scores[recordedCategory];
        const reaction = previous.upper < 63 && chainRound.upper >= 63 ? "bonus"
          : chainRound.turn === 11 ? "lastTurn" : score === 0 ? "zero" : "recorded";
        setAvatar({ reaction, category: categories[recordedCategory], score, total: card.total });
      }
    }
    if (!chainRound.rolls || chainRound.turn === 12
      || (previous.turn === chainRound.turn && previous.rolls === chainRound.rolls)) return;
    if (recordedCategory < 0) {
      setAvatar({ reaction: chainRound.rolls === 1 ? "rollFirst" : chainRound.rolls === 2 ? "rollAgain" : "rollLast" });
    }
    setRoll({ kept: chainRound.held, first: chainRound.rolls === 1 });
  }, [chainRound, card.total]);
  useEffect(() => {
    const wasRolling = previousRoll.current !== null;
    previousRoll.current = roll;
    if (!wasRolling || roll || dice.length !== 5) return;
    setAvatar({ reaction: rollReaction(dice, rollsLeft, card.scores) });
  }, [roll, dice, rollsLeft, card.scores]);
  const playSurface = useRef<HTMLElement>(null);
  const canvasLayer = useRef<HTMLDivElement>(null);
  const rackSlots = useRef<HTMLDivElement>(null);
  const focusDie = useRef<number | null>(null);
  const finishMotion = useCallback(() => {
    setRoll(null);
    setTransfer(null);
  }, []);
  useEffect(() => {
    if (transfer || focusDie.current === null) return;
    playSurface.current?.querySelector<HTMLElement>(`button[data-die-index="${focusDie.current}"]`)?.focus({ preventScroll: true });
    focusDie.current = null;
  }, [turn.held, transfer]);

  function record(category: number) {
    if (onChainRecord) {
      onChainRecord(category);
      return;
    }
    if (!seed) return;
    const masks = [...turn.masks, allHeld, allHeld].slice(0, 2);
    const moves = [...turn.moves, ...masks, category];
    const score = points(dice, category);
    const nextCard = scorecard(seed, moves);
    const reaction = moves.length === 36 ? "complete" : nextCard.bonus > card.bonus ? "bonus"
      : moves.length === 33 ? "lastTurn" : score === 0 ? "zero" : "recorded";
    setAvatar({ reaction, category: categories[category], score, total: nextCard.total });
    setTurn({ masks: [], held: 0, moves, started: false, rack: [] });
  }

  function throwDice() {
    if (onChainRoll) {
      onChainRoll(turn.held);
      return;
    }
    setAvatar({ reaction: rollsLeft === 3 ? "rollFirst" : rollsLeft === 2 ? "rollAgain" : "rollLast" });
    setRoll({ kept: turn.held, first: !turn.started });
    setTurn(turn.started ? { ...turn, masks: [...turn.masks, turn.held] } : { ...turn, started: true });
  }

  function dieButton(face: number, index: number, held: boolean) {
    return <Dice key={index} index={index} face={face} held={held} label={`${index + 1}번 주사위, 눈 ${face}`}
      disabled={disabled || Boolean(roll || transfer)} toggle={() => {
        const slot = held ? turn.rack.indexOf(index) : turn.rack.length;
        focusDie.current = index;
        setTransfer({ index, slot, toRack: !held });
        const rack = held ? turn.rack.filter((die) => die !== index) : [...turn.rack, index];
        setAvatar({ reaction: held ? "release" : rack.length === 5 ? "allHeld" : "hold" });
        setTurn({ ...turn, held: turn.held ^ (1 << index), rack });
      }} />;
  }

  const onTable = dice.map((face, index) => turn.held & (1 << index)
    ? <span key={index} hidden data-parked="true" />
    : dieButton(face, index, false));
  const onRack = (hasDice ? turn.rack : []).map((index, slot) => (
    <span className="rack-piece" key={index} style={{ "--rack-slot-index": slot } as CSSProperties}
      data-slot={slot} data-arriving={transfer?.index === index && transfer.toRack}>
      {dieButton(dice[index], index, true)}
    </span>
  ));
  const emptyTray = <div className="dice-tray empty-tray" aria-label="빈 주사위 판" />;

  return (
    <div className="play-layout">
      <section className="play-surface" aria-label="주사위 게임판" ref={playSurface}>
        <div className="tabletop">
          <div className="tabletop-meta">
            <div className="tabletop-progress">
              <span className="tabletop-status"><i /> {availability}</span>
              <span className="turn-badge">{complete ? "12턴 완료" : seed || chainRound ? `${turnNumber + 1} / 12 턴` : "12턴 · 최대 3번 굴림"}</span>
            </div>
            <DiceMascot event={avatar} external={externalReaction} rolling={Boolean(roll)} />
          </div>
          <div className="dice-field">
            {hasDice ? (
              <Suspense fallback={emptyTray}>
                <DiceTray faces={dice} held={turn.held} roll={roll} transfer={transfer} onSettled={finishMotion}
                  canvasLayer={canvasLayer} rackSlots={rackSlots}>{onTable}</DiceTray>
              </Suspense>
            ) : emptyTray}
            <div className="dice-rack" role="group" aria-label="유지한 주사위">
              <span>유지한 주사위</span>
              <div className="rack-dice" ref={rackSlots}>
                {Array.from({ length: 5 }, (_, index) => <span className="rack-slot" key={index} aria-hidden="true" />)}
                {onRack}
              </div>
            </div>
            <div className="dice-canvas-layer" ref={canvasLayer} />
          </div>
          <div className="tabletop-actions">
            <span className="play-hint">{complete ? chainPlay ? "최종 점수를 기록했어요." : "연습을 마쳤어요." : roll ? "주사위를 굴리는 중…"
              : externalReaction === "expired" ? "이 판의 제출 기한이 지났습니다."
              : chainRound?.requestFailed ? "같은 선택으로 난수 요청을 다시 보낼 수 있습니다."
              : chainRound?.requestId ? "난수 응답을 기다리는 중입니다."
              : !hasDice ? chainPlay ? "판을 시작하면 첫 굴림을 요청합니다." : "버튼을 누르면 주사위가 판으로 굴러옵니다."
              : rollsLeft > 0 ? "유지할 주사위를 누르거나 점수 칸에 기록하세요." : "점수를 기록할 칸을 선택하세요."}</span>
            <button className="button roll" disabled={!canRoll} onClick={throwDice}>
              {hasDice ? "다시 굴리기" : "주사위 굴리기"} <small>{rollsLeft}회</small>
            </button>
          </div>
        </div>
      </section>
      <section className="scorecard" aria-label="점수표">
        <div className="score-header">
          <h3>점수표</h3>
          <div className="score-header-actions">
            <span>{card.scores.size} / 12 칸 기록</span>
            <Rules />
          </div>
        </div>
        <table className="score-group" aria-label="항목별 예상 점수와 기록 점수">
          <colgroup><col /><col className="recorded-column" /></colgroup>
          <thead><tr><th scope="col">점수 칸</th><th scope="col">기록 점수</th></tr></thead>
          {[categories.slice(0, 6), categories.slice(6)].map((group, index) => (
            <tbody key={index}>
              <tr className="score-divider"><th scope="rowgroup" colSpan={2}>
                {index === 0 ? "상단 · 같은 눈 모으기" : "하단 · 주사위 조합"}
              </th></tr>
              {group.map((name, i) => {
                const category = i + index * 6;
                const recorded = card.scores.get(category);
                const preview = previews[category];
                const best = preview !== undefined && preview === bestPreview;
                const selectable = canRecord && preview !== undefined;
                return <tr key={name} data-recorded={recorded !== undefined} data-selectable={selectable}
                  onClick={selectable ? () => record(category) : undefined}>
                  <th scope="row"><ScoreIcon index={category} />{name}</th>
                  <td data-best-preview={best || undefined}>{recorded !== undefined ? <strong>{recorded}점</strong> : preview !== undefined ? (
                    <button type="button" className="score-choice" disabled={!selectable}
                      aria-label={`${name}에 ${preview}점 기록${best ? ", 최고 예상 점수" : ""}`}>
                      {preview}점
                    </button>
                  ) : "—"}</td>
                </tr>;
              })}
              {index === 0 && <tr className="score-bonus"><th scope="row">상단 보너스 <small>{card.upper} / 63</small></th>
                <td>+{card.bonus}점</td></tr>}
            </tbody>
          ))}
        </table>
        <div className="score-footer">
          <span>총점</span><strong>{card.total}<small>점</small></strong>
        </div>
      </section>
    </div>
  );
}

function Rules() {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className="help-button" aria-label="게임 규칙 도움말" aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}>?</button>
      <dialog ref={dialog} className="rules-dialog" aria-labelledby="rules-title" onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}>
        <div className="rules-panel">
          <div className="rules-header">
            <h2 id="rules-title">게임 규칙</h2>
            <button type="button" className="help-button" aria-label="도움말 닫기" autoFocus
              onClick={() => dialog.current?.close()}>×</button>
          </div>
          <div className="rules-body">
            <ol>
              <li>한 판은 12턴입니다. 턴마다 주사위 다섯 개를 최대 세 번 굴립니다.</li>
              <li>남길 주사위를 누르면 판 아래로 옮겨집니다. 판 아래에서 다시 누르면 유지가 풀립니다.</li>
              <li>굴림을 마치면 비어 있는 점수 칸 하나를 채웁니다. 조합이 맞지 않으면 0점을 기록할 수 있습니다.</li>
              <li>상단 여섯 칸의 합이 63점 이상이면 35점을 더 받습니다.</li>
            </ol>
            <table className="rules-examples" aria-label="점수 항목별 주사위 예시">
              <thead><tr><th scope="col">항목</th><th scope="col">계산 규칙</th><th scope="col">예시 점수</th></tr></thead>
              {[categories.slice(0, 6), categories.slice(6)].map((group, section) => (
                <tbody key={section}>
                  <tr className="score-divider"><th scope="rowgroup" colSpan={3}>
                    {section === 0 ? "상단 · 눈별 합계" : "하단 · 주사위 조합"}
                  </th></tr>
                  {group.map((name, i) => {
                    const index = section * 6 + i;
                    const example = categoryExamples[index];
                    return (
                      <tr key={name}>
                        <th scope="row">{name}</th>
                        <td>{categoryRules[index]}</td>
                        <td>
                          <div className="example-line">
                            <div className="example-dice" role="img" aria-label={example.join(", ")}>
                              {example.map((face, die) => <Dice key={die} face={face} />)}
                            </div>
                            <strong> = {points(example, index)}점</strong>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      </dialog>
    </>
  );
}

function CardTitle({ children, detail }: { children: ReactNode; detail?: ReactNode }) {
  return <div className="card-title"><h2>{children}</h2>{detail && <span>{detail}</span>}</div>;
}

function Leaderboard({ leaders, account }: { leaders: Leader[]; account: string }) {
  return (
    <>
      <CardTitle detail="상위 10명">이번 주 순위</CardTitle>
      <table className="leaderboard">
        <thead><tr><th scope="col">순위</th><th scope="col">플레이어</th><th scope="col">점수</th></tr></thead>
        <tbody>
          {leaders.length === 0 && <tr><td colSpan={3} className="no-scores">아직 제출된 점수가 없어요.</td></tr>}
          {leaders.map((leader, i) => {
            const me = leader.player.toLowerCase() === account.toLowerCase();
            return <tr key={leader.player} className={me ? "my-rank" : ""}>
              <td>{i + 1}</td>
              <td><span title={leader.player}>{shorten(leader.player)}</span>{me && <small>나</small>}</td>
              <td>{String(leader.score)}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </>
  );
}

function practiceSeed() {
  return hexlify(crypto.getRandomValues(new Uint8Array(32)));
}

function PracticeApp() {
  const [practice, setPractice] = useState(() => ({ seed: practiceSeed(), restarted: false }));
  return (
    <>
      <header className="topbar">
        <div className="top-inner">
          <a href="/" className="brand" aria-label="홈"><Dice face={5} /><span>홈</span></a>
        </div>
      </header>
      <main>
        <section className="hero" aria-labelledby="practice-title">
          <div>
            <h1 id="practice-title">무료 연습</h1>
            <p>지갑과 시간 제한 없이 12턴을 플레이하세요.</p>
          </div>
        </section>
        <div className="practice-layout">
          <section className="card game-card" aria-labelledby="practice-board">
            <div className="card-title practice-card-title">
              <h2 id="practice-board">게임판</h2>
              <button type="button" className="button secondary" onClick={() => setPractice({ seed: practiceSeed(), restarted: true })}>새 연습판</button>
            </div>
            <GameBoard key={practice.seed} seed={practice.seed} availability="연습 모드" disabled={false}
              initialReaction={practice.restarted ? "reset" : "ready"} />
          </section>
        </div>
      </main>
    </>
  );
}

function TournamentInfo({ children }: { children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1220px)").matches);

  useEffect(() => {
    const screen = window.matchMedia("(min-width: 1220px)");
    const update = () => setWide(screen.matches);
    screen.addEventListener("change", update);
    update();
    return () => screen.removeEventListener("change", update);
  }, []);

  if (wide) {
    return <aside className="tournament-info" aria-labelledby="tournament-info-title">
      <h2 id="tournament-info-title">대회 정보</h2>
      <div className="tournament-cards">{children}</div>
    </aside>;
  }

  return (
    <div className="tournament-menu">
      <button type="button" className="button secondary" aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}>대회 정보 <span aria-hidden="true">☰</span></button>
      <dialog ref={dialog} className="rules-dialog tournament-dialog" aria-labelledby="tournament-info-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}>
        <div>
          <div className="rules-header">
            <h2 id="tournament-info-title">대회 정보</h2>
            <button type="button" className="help-button" aria-label="대회 정보 닫기" autoFocus
              onClick={() => dialog.current?.close()}>×</button>
          </div>
          <div className="tournament-cards">{children}</div>
        </div>
      </dialog>
    </div>
  );
}

type PendingTransaction = { hash: string; nonce: number; block: number; success: string };

function storedTransaction(key: string): PendingTransaction | undefined {
  try {
    const item = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<PendingTransaction> | null;
    if (item && typeof item.hash === "string" && isHexString(item.hash, 32)
      && typeof item.nonce === "number" && Number.isSafeInteger(item.nonce) && item.nonce >= 0
      && typeof item.block === "number" && Number.isSafeInteger(item.block) && item.block >= 0
      && typeof item.success === "string") return item as PendingTransaction;
  } catch {
    // Some browsers disable persistent storage.
  }
}

function App() {
  const [weekInput, setWeekInput] = useState("");
  const pastWeek = /^\d{1,20}$/.test(weekInput) && BigInt(weekInput) > 0n ? String(BigInt(weekInput) - 1n) : "";
  const { account, correctChain, data, readError, refresh, syncWallet } = useYacht(pastWeek);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deposit, setDeposit] = useState("");
  const [rewardRecipient, setRewardRecipient] = useState("");
  const [refundRecipient, setRefundRecipient] = useState("");
  const [now, setNow] = useState(Date.now);
  const txKey = account && correctChain ? `yacht:tx:${chainId}:${address}:${account.toLowerCase()}` : "";
  const [stored, setStored] = useState<{ key: string; transaction?: PendingTransaction }>();
  const pendingTransaction = stored?.key === txKey ? stored.transaction : txKey ? storedTransaction(txKey) : undefined;
  const [missingTransaction, setMissingTransaction] = useState("");
  const actionInFlight = useRef(false);
  const currentKey = useRef(txKey);
  useLayoutEffect(() => { currentKey.current = txKey; }, [txKey]);
  useEffect(() => {
    setNotice("");
    setError("");
    setMissingTransaction("");
    setRewardRecipient("");
    setRefundRecipient("");
    const update = (event: StorageEvent) => {
      if (event.key === txKey) setStored({ key: txKey, transaction: storedTransaction(txKey) });
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [txKey]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const snapshotAge = data ? Math.max(0, now - data.observedAt) : 0;
  const estimatedChainTime = data ? data.chainTime + Math.floor(snapshotAge / 1000) : 0;
  const remaining = data ? Math.max(0, data.ends - estimatedChainTime) : 0;
  const stale = snapshotAge > 75_000;
  const canWrite = Boolean(data && txKey && !busy && !pendingTransaction && !readError && !stale);
  const running = Boolean(data?.game?.active && !data.expired);
  const gameKey = `vrf:${chainId}:${address}:${account}:${data?.game?.number ?? 0n}`;
  const startClosed = data ? remaining <= data.cutoff : false;
  const rollClosed = data ? remaining < data.responseTimeout : false;
  const fee = data?.freeUsed ? data.entryFee : 0n;
  const canEnter = data?.registered && (!data.freeUsed || data.canBuy);
  const selectedPrior = data && (pastWeek ? BigInt(pastWeek) : data.week - 1n);
  const validPast = weekInput === "" || pastWeek !== "";
  const prior = validPast && data?.prior?.week === selectedPrior ? data?.prior : undefined;

  async function run(action: () => Promise<void>) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      if (currentKey.current === txKey) setError(errorMessage(cause));
    } finally {
      refresh();
      actionInFlight.current = false;
      setBusy(false);
    }
  }

  function saveTransaction(transaction?: PendingTransaction) {
    if (currentKey.current === txKey) {
      setStored({ key: txKey, transaction });
      setMissingTransaction("");
    }
    try {
      if (transaction) localStorage.setItem(txKey, JSON.stringify(transaction));
      else localStorage.removeItem(txKey);
    } catch {
      // The current tab keeps its pending transaction.
    }
  }

  async function lockedTransaction(action: () => Promise<void>) {
    if (!navigator.locks) return action();
    return navigator.locks.request(txKey, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("다른 탭에 열린 거래를 먼저 확인해 주세요.");
      await action();
    });
  }

  async function confirmTransaction(saved: PendingTransaction, transaction: TransactionResponse) {
    try {
      await waitForWalletTransaction(transaction.replaceableTransaction(saved.block));
    } catch (cause) {
      if (isError(cause, "TRANSACTION_REPLACED") || isError(cause, "CALL_EXCEPTION")) saveTransaction();
      throw cause;
    }
    saveTransaction();
    if (currentKey.current === txKey) setNotice(saved.success);
  }

  async function transact(action: (contract: Contract) => Promise<ContractTransactionResponse>, success: string) {
    if (!canWrite || !data) return;
    await run(async () => {
      await lockedTransaction(async () => {
        if (storedTransaction(txKey) || pendingTransaction) throw new Error("앞선 거래의 상태를 먼저 확인해 주세요.");
        const contract = await writableYacht(account);
        const transaction = await action(contract);
        const saved = { hash: transaction.hash, nonce: transaction.nonce, block: data.blockNumber, success };
        saveTransaction(saved);
        await confirmTransaction(saved, transaction);
      });
    });
  }

  function checkTransaction() {
    if (!pendingTransaction || !txKey) return;
    void run(() => lockedTransaction(async () => {
      const { provider } = await walletSigner(account);
      const receipt = await provider.getTransactionReceipt(pendingTransaction.hash);
      if (receipt) {
        saveTransaction();
        if (receipt.status !== 1) throw new Error("거래가 체인에서 실패했습니다. 지갑에서 가스비를 확인해 주세요.");
        if (currentKey.current === txKey) setNotice(pendingTransaction.success);
        return;
      }
      const transaction = await provider.getTransaction(pendingTransaction.hash);
      if (transaction) return confirmTransaction(pendingTransaction, transaction);
      const nonce = await provider.getTransactionCount(account);
      if (nonce > pendingTransaction.nonce) {
        saveTransaction();
        throw new Error("지갑에서 교체한 거래가 확인됐습니다. 활동 내역과 새 판 상태를 확인해 주세요.");
      }
      if (nonce === pendingTransaction.nonce) {
        if (currentKey.current === txKey) setMissingTransaction(pendingTransaction.hash);
        throw new Error("거래가 지갑의 네트워크에서 조회되지 않습니다. 같은 순번의 취소 거래로 복구할 수 있습니다.");
      }
      throw new Error("이 거래보다 앞선 거래를 지갑에서 먼저 확인해 주세요.");
    }));
  }

  function cancelMissingTransaction() {
    if (!pendingTransaction || missingTransaction !== pendingTransaction.hash) return;
    void run(() => lockedTransaction(async () => {
      const signer = await walletSigner(account);
      const [transaction, nonce] = await Promise.all([
        signer.provider.getTransaction(pendingTransaction.hash),
        signer.provider.getTransactionCount(account),
      ]);
      if (nonce > pendingTransaction.nonce) {
        saveTransaction();
        throw new Error("이미 처리된 거래가 있습니다. 지갑 활동 내역을 확인해 주세요.");
      }
      if (transaction || nonce !== pendingTransaction.nonce) {
        setMissingTransaction("");
        throw new Error("거래 상태가 바뀌었습니다. 거래 상태를 다시 확인해 주세요.");
      }
      const cancellation = await signer.sendTransaction({ to: account, value: 0n, nonce, chainId });
      if (cancellation.nonce !== nonce) throw new Error("지갑이 다른 순번으로 전송했습니다. 기존 거래를 계속 확인해 주세요.");
      const saved = { ...pendingTransaction, hash: cancellation.hash, success: "대기 중이던 거래를 취소했습니다." };
      saveTransaction(saved);
      await confirmTransaction(saved, cancellation);
    }));
  }

  function fund(event: FormEvent) {
    event.preventDefault();
    const amount = deposit.trim();
    if (!/^(?:\d{1,12}(?:\.\d{1,18})?|\.\d{1,18})$/.test(amount) || parseEther(amount) <= 0n) {
      setError("예치액을 0보다 큰 숫자로 입력해 주세요. 소수점 아래는 18자리까지 가능합니다.");
      return;
    }
    void transact((contract) => contract.fundReserve({ value: parseEther(amount), chainId }), "상금 예치금을 충전했습니다.");
  }

  function recipient(value: string) {
    const result = value.trim() || account;
    if (isAddress(result) && result !== ZeroAddress && result.toLowerCase() !== address.toLowerCase()) return result;
    throw new Error("ETH를 받을 지갑 주소를 확인해 주세요.");
  }

  const chainRound = data?.round;
  const pending = Boolean(running && chainRound?.responseBy);
  const responseExpired = Boolean(chainRound?.responseBy && data && data.chainTime >= chainRound.responseBy);
  const canSettle = Boolean(data?.game?.active && (data.expired || (chainRound?.requestFailed && responseExpired)));
  const startLabel = startClosed ? "마감 전 시작 금지 시간입니다."
    : data && account && !data.registered ? "참가 명단에 등록된 지갑으로 연결해 주세요."
    : data?.freeUsed && !data.canBuy ? "이번 대회의 무료 참가를 사용했습니다."
    : "지갑에서 판 시작 거래를 승인하세요.";
  const boardStatus = canSettle ? data?.expired ? "대회가 마감됐습니다. 판을 정산해 주세요." : "난수 요청이 접수되지 않았습니다. 판을 정산해 주세요."
    : pending ? chainRound?.requestFailed ? "난수 요청이 접수되지 않았습니다. 같은 선택으로 다시 요청할 수 있습니다."
      : responseExpired ? "난수 응답이 지연되고 있습니다. 대회가 끝나기 전 응답이 오면 이어서 플레이할 수 있습니다."
        : "잠긴 선택의 주사위 결과를 기다리는 중입니다."
    : chainRound?.outage ? "난수 응답 실패로 판을 종료했습니다."
    : running ? rollClosed ? chainRound?.rolls ? "새로 굴릴 시간이 부족합니다. 남은 점수를 기록하세요."
      : "마감까지 다음 굴림을 시작할 시간이 부족합니다." : "진행 중인 판을 이어서 플레이하세요."
    : startLabel;
  function chainAction(method: "reroll" | "recordScore", value: number) {
    if (!data?.game || !chainRound || pending || !canWrite || !running || remaining === 0) return;
    const args = [data.game.number, chainRound.turn, chainRound.rolls, value, { chainId }] as const;
    const finishing = method === "recordScore" && chainRound.turn === 11;
    void transact((contract) => contract[method](...args), finishing ? "점수를 제출했습니다." : "");
  }

  const availability = canSettle ? "정산 대기" : pending ? "결과 확인 중" : running ? "진행 중" : "시작 대기";
  const externalReaction: Reaction | undefined = error ? "failed"
    : notice === "점수를 제출했습니다." ? "submitted"
    : busy ? "approval"
    : !account ? "wallet" : !correctChain ? "network"
    : canSettle || chainRound?.outage ? "expired" : pending ? "preparing"
    : startClosed && !running ? "closed" : undefined;

  return (
    <>
      <header className="topbar">
        <div className="top-inner">
          <a href="/" className="brand" aria-label="홈"><Dice face={5} /><span>홈</span></a>
        </div>
      </header>
      <main>
        <div className="overview">
          <section className="hero" aria-labelledby="hero-title">
            <div>
              {data && <p className="hero-week">{displayWeek(data.week)}주차 대회</p>}
              <h1 id="hero-title">이번 주 야추</h1>
              <p>12턴 동안 주간 최고점에 도전하세요.</p>
            </div>
            <a className="button hero-practice" href="?mode=practice">무료 연습하기</a>
          </section>
          <section className="week-stats" aria-label="이번 주 현황">
            <div><span>주간 상금</span><strong>{data ? ether(data.pool) : "—"} <small>ETH</small></strong></div>
            <div><span>남은 시간</span><strong>{data ? timeLeft(remaining) : "—"}</strong></div>
            <div><span>무료 참가</span><strong>{data && account && correctChain
              ? !data.registered ? "등록 필요" : data.freeUsed ? "사용 완료" : "1회 남음" : "—"}</strong></div>
          </section>
        </div>
        {(!configured || !wallet || readError || stale || error || notice || pendingTransaction || (account && !correctChain)) && (
          <div className={error || readError || stale ? "notice has-error" : "notice"} role="status">
            {!configured && <p>배포된 계약 주소를 설정하면 대회에 접속할 수 있습니다.</p>}
            {!wallet && <p>거래를 하려면 MetaMask 연결이 필요합니다.</p>}
            {account && !correctChain && <p>{networkName} 네트워크로 전환해 주세요.</p>}
            {stale && <p>최신 블록이 지연되고 있습니다. 새 블록을 확인하면 거래를 다시 할 수 있습니다.</p>}
            {readError && <p>{readError}</p>}{error && <p>{error}</p>}{notice && <p>{notice}</p>}
            {pendingTransaction && <p>거래 확인을 기다리는 중입니다. {!busy && <>
              <button className="button secondary" onClick={checkTransaction}>거래 상태 확인</button>
              {missingTransaction === pendingTransaction.hash && <button className="button secondary"
                onClick={cancelMissingTransaction}>거래 취소 요청</button>}
            </>}</p>}
          </div>
        )}
        <div className="tournament-layout">
          <section className="card game-card" id="game">
            <CardTitle detail={canEnter && !running ? `참가비 ${fee === 0n ? "무료" : ether(fee) + " ETH"}` : undefined}>게임판</CardTitle>
            <div className="start-row">
              <span role="status">{boardStatus}</span>
              <div className="start-actions">
                <button className="button wallet" disabled={busy} onClick={() => void run(async () => {
                  await connectWallet();
                  await syncWallet();
                })}>{account && correctChain ? shorten(account) : account ? "네트워크 전환" : localDemoWallet ? "로컬 지갑 연결" : "MetaMask 연결"}</button>
                {canSettle && data?.game ? <button className="button primary" disabled={!canWrite}
                  onClick={() => void transact((contract) => contract.settleGame(data.game!.number, { chainId }), "판을 정산했습니다.")}>판 정산</button>
                  : chainRound?.requestFailed && running && data?.game ? <button className="button primary" disabled={!canWrite || rollClosed}
                    onClick={() => void transact((contract) => contract.retryRoll(data.game!.number, chainRound.turn, chainRound.rolls, { chainId }), "")}>난수 다시 요청</button>
                  : <button className="button primary" disabled={!canWrite || !canEnter || startClosed || running}
                    onClick={() => void transact((contract) => contract.startGame({ value: fee, chainId }), "")}>판 시작</button>}
              </div>
            </div>
            <GameBoard key={gameKey} availability={availability} rollClosed={rollClosed}
              disabled={!canWrite || pending || !running || remaining === 0}
              externalReaction={externalReaction} chainRound={chainRound}
              onChainRoll={(mask) => chainAction("reroll", mask)} onChainRecord={(category) => chainAction("recordScore", category)} />
          </section>
          <TournamentInfo>
            <section className="card" id="ranking">
              <Leaderboard leaders={data?.leaders ?? []} account={account} />
            </section>
            <section className="card" id="rewards">
              <CardTitle>지난 주 결과와 보상</CardTitle>
              <div className="week-picker">
                <label htmlFor="past-week">주차 번호</label>
                <input id="past-week" inputMode="numeric" maxLength={20} value={weekInput}
                  placeholder={data && data.week > 0n ? displayWeek(data.week - 1n) : "지난 주"}
                  onChange={(event) => setWeekInput(event.target.value.replace(/[^0-9]/g, ""))} />
                {weekInput && <button className="button secondary" onClick={() => setWeekInput("")}>지난 주</button>}
              </div>
              {prior ? <>
                <dl className="reward-details">
                  <div><dt>{displayWeek(prior.week)}주차 최고점</dt><dd>{prior.winnerCount ? `${prior.bestScore}점` : "기록 없음"}</dd></div>
                  <div><dt>최고점 보유자</dt><dd>{String(prior.winnerCount)}명</dd></div>
                  <div><dt>내 수령 가능액</dt><dd>{ether(prior.claimable)} ETH</dd></div>
                </dl>
                {prior.claimable > 0n && <label className="week-picker">보상 수령 주소
                  <input autoComplete="off" spellCheck={false} maxLength={42} placeholder="연결된 지갑"
                    value={rewardRecipient} onChange={(event) => setRewardRecipient(event.target.value)} /></label>}
                <button className="button primary full" disabled={!canWrite || prior.claimable === 0n}
                  onClick={() => void transact((contract) => contract.claimTo(prior.week, recipient(rewardRecipient), { chainId }), "보상을 수령했습니다.")}>보상 수령</button>
              </> : <p className="hint">{weekInput ? "종료된 주차 번호를 입력해 주세요." : "지난 주 대회가 끝나면 결과를 확인할 수 있습니다."}</p>}
            </section>
            {data && data.refund > 0n && <section className="card" id="refund">
              <CardTitle>참가비 환급</CardTitle>
              <p>{ether(data.refund)} ETH를 돌려받을 수 있습니다.</p>
              <label className="week-picker">환급 수령 주소
                <input autoComplete="off" spellCheck={false} maxLength={42} placeholder="연결된 지갑"
                  value={refundRecipient} onChange={(event) => setRefundRecipient(event.target.value)} /></label>
              <button className="button primary full" disabled={!canWrite}
                onClick={() => void transact((contract) => contract.refundTo(recipient(refundRecipient), { chainId }), "참가비를 돌려받았습니다.")}>환급 수령</button>
            </section>}
            <section className="card reserve">
              <CardTitle>보상 예치금</CardTitle>
              <p className="reserve-value">{data ? `${ether(data.reserve)} ETH` : "—"}</p>
              {data && data.reserve < data.baseReward && <p className="reserve-warning">예치금이 주간 기본 보상 {ether(data.baseReward)} ETH보다 적습니다.</p>}
              <details>
                <summary>예치금 충전</summary>
                <p className="hint">예치한 ETH는 주간 상금에 사용되며 돌려받을 수 없습니다.</p>
                <form className="deposit-form" onSubmit={fund}>
                  <input aria-label="예치할 테스트 ETH" placeholder="0.005 ETH" required inputMode="decimal" maxLength={31}
                    value={deposit} onChange={(event) => setDeposit(event.target.value)} />
                  <button className="button secondary" disabled={!canWrite}>예치</button>
                </form>
              </details>
            </section>
          </TournamentInfo>
        </div>
      </main>
      <footer>야추채인 <span>·</span> {networkName}{configured && !local && (
        <a href={`https://sepolia.etherscan.io/address/${address}`} target="_blank" rel="noreferrer">Etherscan ↗</a>
      )}</footer>
    </>
  );
}

const practice = new URLSearchParams(window.location.search).get("mode") === "practice";
createRoot(document.getElementById("root")!).render(practice ? <PracticeApp /> : <App />);
