// Checks a raffle result downloaded from the site (Raffle page > "Verification data").
// Usage: node verify-raffle.mjs raffle-12.json
import { readFileSync } from 'node:fs';
import { seedHash, drawWinners } from './lib/raffle.mjs';

const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const hashOk = seedHash(data.seed) === data.seed_hash;
const expected = drawWinners(data.seed, data.entrants, data.winner_count);
const winnersOk = JSON.stringify(expected) === JSON.stringify(data.winners);
console.log(`Seed matches the hash published at creation: ${hashOk ? 'yes' : 'NO'}`);
console.log(`Winners follow from the seed and entrant list: ${winnersOk ? 'yes' : 'NO'}`);
process.exitCode = hashOk && winnersOk ? 0 : 1;
