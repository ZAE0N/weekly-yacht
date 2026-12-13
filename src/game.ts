import { solidityPackedKeccak256 } from "ethers";

export const categories = [
  "1의 눈", "2의 눈", "3의 눈", "4의 눈", "5의 눈", "6의 눈",
  "초이스", "포카드", "풀하우스", "스몰 스트레이트", "라지 스트레이트", "야추",
];
export const allHeld = 31;
export const categoryRules = [
  "1의 눈만 합산합니다.",
  "2의 눈만 합산합니다.",
  "3의 눈만 합산합니다.",
  "4의 눈만 합산합니다.",
  "5의 눈만 합산합니다.",
  "6의 눈만 합산합니다.",
  "주사위 다섯 개의 눈을 모두 합산합니다.",
  "같은 눈이 넷 이상이면 다섯 눈의 합입니다.",
  "같은 눈 셋과 다른 눈 둘, 또는 모두 같은 눈이면 다섯 눈의 합입니다.",
  "서로 다른 네 눈이 연속되면 15점입니다.",
  "다섯 눈이 모두 연속되면 30점입니다.",
  "다섯 눈이 모두 같으면 50점입니다.",
];
export const categoryExamples = [
  [1, 1, 1, 3, 6], [2, 2, 2, 2, 5], [3, 3, 3, 4, 6],
  [2, 4, 4, 4, 4], [3, 4, 5, 5, 5], [2, 3, 4, 6, 6],
  [1, 2, 3, 4, 6], [4, 4, 4, 4, 2], [3, 3, 3, 5, 5],
  [1, 2, 3, 4, 6], [2, 3, 4, 5, 6], [6, 6, 6, 6, 6],
];

export function diceFor(seed: string, turn: number, roll: number, previous: number[] = [], held = 0) {
  return Array.from({ length: 5 }, (_, die) => {
    if (held & (1 << die)) return previous[die];
    const hash = solidityPackedKeccak256(["bytes32", "uint8", "uint8", "uint8"], [seed, turn, roll, die]);
    return Number(BigInt(hash) % 6n) + 1;
  });
}

export function points(dice: number[], category: number) {
  const counts = Array.from({ length: 6 }, (_, i) => dice.filter((face) => face === i + 1).length);
  if (category < 6) return (category + 1) * counts[category];

  const sum = dice.reduce((total, face) => total + face, 0);
  const most = Math.max(...counts);
  const longest = Math.max(...counts.map((count) => Number(count > 0)).join("").split("0").map((run) => run.length));
  switch (category) {
    case 6: return sum;
    case 7: return most >= 4 ? sum : 0;
    case 8: return most === 5 || (most === 3 && counts.includes(2)) ? sum : 0;
    case 9: return longest >= 4 ? 15 : 0;
    case 10: return longest === 5 ? 30 : 0;
    case 11: return most === 5 ? 50 : 0;
    default: throw new RangeError("점수 칸 범위 오류");
  }
}

export type Turn = { masks: number[]; held: number; moves: number[]; started: boolean };
export const newTurn: Turn = { masks: [], held: 0, moves: [], started: false };

export function parseTurn(value: unknown): Turn {
  if (!value || typeof value !== "object") return newTurn;
  const { masks, held, moves, started } = value as Partial<Turn>;
  const isMask = (mask: unknown): mask is number =>
    typeof mask === "number" && Number.isInteger(mask) && mask >= 0 && mask <= allHeld;
  if (!Array.isArray(masks) || masks.length > 2 || !masks.every(isMask) || !isMask(held)) return newTurn;
  if (!Array.isArray(moves) || moves.length > 36 || moves.length % 3 !== 0) return newTurn;
  const used = new Set<number>();
  for (let i = 0; i < moves.length; i += 3) {
    const [first, second, category] = moves.slice(i, i + 3);
    if (!isMask(first) || !isMask(second) || !Number.isInteger(category) || category < 0 ||
      category >= categories.length || used.has(category)) return newTurn;
    used.add(category);
  }
  // Earlier saves opened each turn with its first roll already visible.
  const hasRolled = typeof started === "boolean" ? started : moves.length < 36;
  if ((!hasRolled || moves.length === 36) && (masks.length > 0 || held !== 0)) return newTurn;
  return { masks, held, moves, started: hasRolled && moves.length < 36 };
}

export function playTurn(seed: string, turn: number, masks: number[]) {
  return masks.reduce(
    (dice, mask, i) => diceFor(seed, turn, i + 1, dice, mask),
    diceFor(seed, turn, 0),
  );
}

export function scorecard(seed: string, moves: number[]) {
  const scores = new Map<number, number>();
  for (let i = 0; i < moves.length; i += 3) {
    const category = moves[i + 2];
    scores.set(category, points(playTurn(seed, i / 3, moves.slice(i, i + 2)), category));
  }
  const upper = [...scores].reduce((total, [category, score]) => total + (category < 6 ? score : 0), 0);
  const bonus = upper >= 63 ? 35 : 0;
  const total = [...scores.values()].reduce((sum, score) => sum + score, bonus);
  return { scores, upper, bonus, total };
}
