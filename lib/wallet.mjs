// Wallet verification with a signed message (EIP-4361 "Sign-In with Ethereum" text, signed with personal_sign / EIP-191).
// The server keeps a one-time nonce per challenge, rebuilds the exact message, recovers the signer from the signature
// and accepts the wallet only when the signer is the address the member asked to verify.
// Verified wallets live on the member row (members.wallet), so later checks, such as holding a threelabx genesis NFT,
// can read them with verifiedWallet() without asking the member again.
import { randomBytes } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';

export const CHALLENGE_MINUTES = 10;
export const validAddress = x => /^0x[0-9a-fA-F]{40}$/.test(String(x ?? ''));

const hex = bytes => Buffer.from(bytes).toString('hex');
const keccakHex = data => hex(keccak_256(typeof data === 'string' ? Buffer.from(data, 'utf8') : data));

// EIP-55 mixed-case checksum address. Wallets show this form, and EIP-4361 requires it in the message.
export function checksumAddress(address) {
  if (!validAddress(address)) throw new Error('invalid address');
  const lower = address.slice(2).toLowerCase(), hash = keccakHex(lower);
  return '0x' + [...lower].map((c, i) => parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c).join('');
}

// EIP-191 hash used by personal_sign: keccak256("\x19Ethereum Signed Message:\n" + byte length + message).
export function personalMessageHash(message) {
  const body = Buffer.from(message, 'utf8');
  return keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`, 'utf8'), body]));
}

// Returns the checksum address that produced a 65-byte personal_sign signature over `message`, or null.
export function recoverSigner(message, signature) {
  const s = String(signature ?? '').trim();
  if (!/^0x[0-9a-fA-F]{130}$/.test(s)) return null;
  const bytes = Buffer.from(s.slice(2), 'hex');
  let v = bytes[64]; if (v >= 27) v -= 27;
  if (v !== 0 && v !== 1) return null;
  try {
    const point = secp256k1.Signature.fromBytes(bytes.subarray(0, 64), 'compact').addRecoveryBit(v).recoverPublicKey(personalMessageHash(message));
    const publicKey = point.toBytes(false).subarray(1); // drop the 0x04 prefix
    return checksumAddress('0x' + keccakHex(publicKey).slice(-40));
  } catch { return null; }
}

export function buildMessage({ domain, uri, address, nonce, issuedAt, expiresAt }) {
  return `${domain} wants you to sign in with your Ethereum account:\n${checksumAddress(address)}\n\nVerify this wallet for my ThreeLabs member account. Signing is free and does not send a transaction.\n\nURI: ${uri}\nVersion: 1\nChain ID: 1\nNonce: ${nonce}\nIssued At: ${issuedAt}\nExpiration Time: ${expiresAt}`;
}

export function schema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS wallet_challenges(nonce TEXT PRIMARY KEY, member_id TEXT NOT NULL, address TEXT NOT NULL, issued_at TEXT NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS members_wallet ON members(wallet) WHERE wallet<>'';`);
}

export function createChallenge(db, { memberId, address, origin, now = new Date() }) {
  const nonce = randomBytes(12).toString('hex');
  const issuedAt = now.toISOString(), expiresAt = new Date(now.getTime() + CHALLENGE_MINUTES * 60000).toISOString();
  db.prepare('DELETE FROM wallet_challenges WHERE member_id=? OR expires_at<?').run(memberId, issuedAt);
  db.prepare('INSERT INTO wallet_challenges(nonce,member_id,address,issued_at,expires_at) VALUES(?,?,?,?,?)').run(nonce, memberId, checksumAddress(address), issuedAt, expiresAt);
  return { nonce, message: messageFor({ address, nonce, issuedAt, expiresAt }, origin) };
}

const messageFor = (c, origin) => buildMessage({ domain: new URL(origin).host, uri: origin, address: c.address, nonce: c.nonce, issuedAt: c.issued_at ?? c.issuedAt, expiresAt: c.expires_at ?? c.expiresAt });

export const openChallenge = (db, memberId, nonce, origin, now = new Date()) => {
  const c = db.prepare('SELECT * FROM wallet_challenges WHERE nonce=? AND member_id=? AND used=0 AND expires_at>?').get(String(nonce ?? ''), memberId, now.toISOString());
  return c ? { ...c, message: messageFor(c, origin) } : null;
};

// Checks a signature for a member's challenge. Returns { ok: true, address } or { ok: false, reason }.
export function verifyChallenge(db, { memberId, nonce, signature, origin, now = new Date() }) {
  const c = openChallenge(db, memberId, nonce, origin, now);
  if (!c) return { ok: false, reason: 'expired' };
  const signer = recoverSigner(c.message, signature);
  if (!signer || signer !== c.address) return { ok: false, reason: 'mismatch' };
  db.prepare('UPDATE wallet_challenges SET used=1 WHERE nonce=?').run(c.nonce);
  const owner = db.prepare('SELECT id FROM members WHERE wallet=? AND id<>?').get(c.address, memberId);
  if (owner) return { ok: false, reason: 'taken' };
  return { ok: true, address: c.address };
}

export const verifiedWallet = (db, memberId) => db.prepare("SELECT wallet FROM members WHERE id=? AND wallet<>''").get(memberId)?.wallet || '';
