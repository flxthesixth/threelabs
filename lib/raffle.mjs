import { createHash, createHmac, randomBytes } from 'node:crypto';

// Commit-reveal raffle. When a raffle is created we pick a secret seed and publish only its SHA-256 hash.
// At the draw the seed is revealed, so anyone can check (1) the hash matches the seed published before entries
// closed and (2) the winners follow from the seed and the entrant list with the steps below.
export const newSeed = () => randomBytes(32).toString('hex');
export const seedHash = seed => createHash('sha256').update(seed).digest('hex');

// Steps: sort entrant Discord IDs as text; for pick k (0, 1, 2, ...) take HMAC-SHA256(key = seed bytes, message = "pick:k"),
// read it as a big number, and the winner is the entrant at that number modulo the number of entrants still in the pool.
// That entrant leaves the pool before the next pick.
export function drawWinners(seed, entrantIds, count) {
  const pool = [...new Set(entrantIds)].sort();
  const winners = [];
  for (let k = 0; k < count && pool.length; k++) {
    const digest = createHmac('sha256', Buffer.from(seed, 'hex')).update(`pick:${k}`).digest('hex');
    const i = Number(BigInt(`0x${digest}`) % BigInt(pool.length));
    winners.push(pool.splice(i, 1)[0]);
  }
  return winners;
}

export const validWallet = x => /^0x[0-9a-fA-F]{40}$/.test(x || '');
