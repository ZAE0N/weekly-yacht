import { useCallback, useEffect, useRef, useState } from "react";
import { reactions, type Reaction } from "./avatarReactions";
import { points } from "./game";

export type AvatarEvent = {
  reaction: Reaction;
  category?: string;
  score?: number;
  total?: number;
};

export function rollReaction(dice: number[], rollsLeft: number, scores: ReadonlyMap<number, number>): Reaction {
  const most = Math.max(...dice.map((face) => dice.filter((other) => other === face).length));
  if (most === 5) return scores.has(11) ? "yachtUsed" : "yacht";
  if (most === 4) return rollsLeft ? "fourMore" : "fourFinal";
  if (points(dice, 10)) return "largeStraight";
  if (points(dice, 8)) return "fullHouse";
  if (points(dice, 9)) return "smallStraight";
  if (most === 3) return "triple";
  if (!rollsLeft) return "recordWait";
  return most === 2 ? "pair" : "normal";
}

export function DiceMascot({ event, external, rolling }: {
  event: AvatarEvent;
  external?: Reaction;
  rolling: boolean;
}) {
  const awaitingNextRoll = external === "preparing" || external === "approval";
  const status = rolling || (awaitingNextRoll && event.score !== undefined) ? undefined : external;
  const active = status ?? event.reaction;
  const automaticEvent = status ? undefined : event;
  const variants = useRef(new Map<Reaction, number>());
  const [message, setMessage] = useState<{ line: string; id: number }>();
  const yacht = active === "yacht" || active === "yachtUsed";
  const speak = useCallback((reaction: Reaction, context?: AvatarEvent) => {
    const [playful, polite] = reactions[reaction][1];
    const lines = [...polite, ...playful];
    const next = variants.current.get(reaction) ?? 0;
    variants.current.set(reaction, (next + 1) % lines.length);
    const line = lines[next]
      .replace("{category}", context?.category ?? "")
      .replace("{score}", String(context?.score ?? ""))
      .replace("{total}", String(context?.total ?? ""));
    setMessage((previous) => ({ line, id: (previous?.id ?? 0) + 1 }));
  }, []);

  useEffect(() => speak(active, automaticEvent), [active, automaticEvent, speak]);

  return <div className="dice-mascot" data-reaction={active} data-yacht={yacht}>
    <div className="mascot-speech" role="status">{message && <p key={message.id}>{message.line}</p>}</div>
    <button type="button" aria-label="주사위 캐릭터에게 말 걸기" onClick={() => speak(rolling ? "rolling" : active, event)}>
      <img src={`${import.meta.env.BASE_URL}avatars/dice-mascot.webp`} width="192" height="192" alt="" />
    </button>
  </div>;
}
