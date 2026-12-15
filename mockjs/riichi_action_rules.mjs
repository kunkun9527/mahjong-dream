// Pure action legality and precedence. The engine still owns windows, state and wire effects.
import { decodeId } from './tiles.mjs';
import { PlayAction } from './proto_enum.mjs';

const kindOf = id => {
  const { suit, rank } = decodeId(id);
  return suit * 10 + rank;
};

export function offeredClaims({ ron, ponCopies = 0, kanCount = 4, remain = 0, chi = false }) {
  const actions = [];
  if (ron) actions.push(PlayAction.Hu);
  if (ponCopies >= 3 && kanCount < 4 && remain > 1) actions.push(PlayAction.MingGang);
  if (ponCopies >= 2 && remain > 0) actions.push(PlayAction.Peng);
  if (chi) actions.push(PlayAction.Chi);
  if (actions.length) actions.push(PlayAction.Guo);
  return actions;
}

export function kuikaeKinds(action, meldTiles, claimed) {
  const out = new Set();
  if (claimed == null || (action !== PlayAction.Chi && action !== PlayAction.Peng)) return out;
  out.add(kindOf(claimed));
  if (action !== PlayAction.Chi || meldTiles.length !== 3) return out;
  const { suit, rank } = decodeId(claimed);
  const ranks = meldTiles.map(tile => decodeId(tile).rank).sort((left, right) => left - right);
  if (ranks[2] - ranks[0] !== 2) return out;
  if (rank === ranks[0] && ranks[2] < 9) out.add(suit * 10 + ranks[2] + 1);
  if (rank === ranks[2] && ranks[0] > 1) out.add(suit * 10 + ranks[0] - 1);
  return out;
}

export function canDiscardAfterCall(hand, action, card, used) {
  const forbidden = kuikaeKinds(action, [...used, card], card);
  return hand.some(tile => !used.includes(tile) && !forbidden.has(kindOf(tile)));
}

export function chiChoices(hand, card) {
  const { suit, rank } = decodeId(card);
  if (suit === 4) return [];
  const options = [];
  for (const [leftRank, rightRank] of [[rank - 2, rank - 1], [rank - 1, rank + 1], [rank + 1, rank + 2]]) {
    if (leftRank < 1 || leftRank > 9 || rightRank < 1 || rightRank > 9) continue;
    const left = hand.find(tile => {
      const decoded = decodeId(tile);
      return decoded.suit === suit && decoded.rank === leftRank;
    });
    if (left == null) continue;
    const right = hand.find(tile => {
      const decoded = decodeId(tile);
      return tile !== left && decoded.suit === suit && decoded.rank === rightRank;
    });
    if (right != null && canDiscardAfterCall(hand, PlayAction.Chi, card, [left, right])) options.push([left, right]);
  }
  return options;
}

export const clockwiseDistance = (seat, from, players) => (seat - from + players) % players;
const priority = claim => claim.action === PlayAction.Hu ? 4 : claim.action === PlayAction.MingGang ? 3
  : claim.action === PlayAction.Peng ? 2 : 1;

export function compareDiscardClaims(left, right, from, players) {
  return priority(right) - priority(left)
    || clockwiseDistance(left.seat, from, players) - clockwiseDistance(right.seat, from, players);
}

export function fourKanAbort(kanCount, players) {
  return kanCount === 4
    && !players.some(p => p.melds.filter(meld => meld.type === 'kan' || meld.type === 'ankan').length === 4);
}

export function fourFirstWinds(firstGoAround, n, players) {
  if (!firstGoAround || n !== 4) return false;
  const firsts = players.map(p => p.discards[0]);
  if (firsts.some(t => t == null)) return false;
  if (players.some(p => p.discards.length !== 1 || p.melds.length)) return false;
  const kinds = firsts.map(kindOf);
  return kinds.every(k => k >= 41 && k <= 44 && k === kinds[0]);
}
