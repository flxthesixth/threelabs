// Joining with the threelabx genesis NFT. These pages are for people who logged in with Discord but are not
// members (no member role): they verify a wallet with a signed message, the site reads the chain, and a wallet
// that holds a genesis NFT makes them a member (members.source = 'nft'). Members verify wallets on /wallet instead.
import { escape, send, redirect } from '../lib/http.mjs';
import { audit } from '../lib/db.mjs';
import { validAddress, createChallenge, verifyChallenge } from '../lib/wallet.mjs';
import { client, addressStep, signStep, statusLine, reasons } from './wallet.mjs';
import { t } from '../lib/i18n.mjs';

export const PATHS = ['/wallet.js', '/access/wallet', '/access/wallet/challenge', '/access/wallet/verify'];

// The line shown to people who are waiting for access, when the NFT check is on.
export const offer = genesis => genesis ? `<p>${t('Hold a {name}? <a href="/access/wallet">Verify the wallet that holds it</a> to get in without the role.', { name: escape(genesis.config.name) })}</p>` : '';

const back = () => `<p><a href="/access/wallet">${t('Try again')}</a></p>`;

export async function handlePending({ res, path, post, data, user, username, db, view, origin, genesis }) {
  const name = escape(genesis.config.name);
  if (path === '/wallet.js' && !post) {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    return res.end(client);
  }
  if (path === '/access/wallet' && !post) {
    const body = `<p>${t('Members get in with the threelabx member role in Discord, or by holding a {name}. To use the NFT, prove you own the wallet that holds it by signing a short message. Signing is free, sends no transaction, and gives the site no access to your funds.', { name })}</p>`
      + addressStep('/access/wallet/challenge')
      + `${statusLine(t('The wallet becomes your verified wallet on the site. Each wallet can belong to one member. Holding is checked again at least once a day; if the NFT leaves the wallet and you do not have the member role, access ends at the next check.'), 'fine')}<script src="/wallet.js" defer></script>`;
    return send(res, 200, view(t('Join with the genesis NFT'), body), { scripts: true });
  }
  if (path === '/access/wallet/challenge' && post) {
    const address = (data.address || '').trim();
    if (!validAddress(address)) return send(res, 400, view(t('Invalid wallet'), `<p>${t('Enter an EVM address that starts with 0x and has 40 hex characters.')}</p>${back()}`));
    const { nonce, message } = createChallenge(db, { memberId: user, address, origin });
    return send(res, 200, view(t('Sign to verify'), signStep('/access/wallet/verify', { nonce, message })), { scripts: true });
  }
  if (path === '/access/wallet/verify' && post) {
    const result = verifyChallenge(db, { memberId: user, nonce: data.nonce, signature: data.signature, origin });
    if (!result.ok) return send(res, result.reason === 'taken' ? 409 : 400, view(t('Wallet not verified'), `<p>${reasons[result.reason]()}</p>${back()}`));
    let holds;
    try { holds = await genesis.holds(result.address); }
    catch (e) { console.error(e.message); return send(res, 502, view(t('Could not check the NFT'), `<p>${t('The site could not read the chain just now, so it could not check your wallet. Try again in a minute.')}</p>${back()}`)); }
    if (!holds) return send(res, 403, view(t('No genesis NFT found'), `<p>${t('The wallet {address} is yours, but it holds no {name} right now. If the NFT is in another wallet, verify that one instead.', { address: `<code>${escape(result.address)}</code>`, name })}</p>${back()}`));
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE'); try {
      const created = db.prepare("INSERT INTO members(id,role,source,username,checked_at,roles,wallet,wallet_verified_at) VALUES(?,'member','nft',?,?,'[]',?,?) ON CONFLICT(id) DO NOTHING").run(user, String(username || '').slice(0, 64), now, result.address, now);
      if (created.changes) { audit(db, user, 'wallet_verify', result.address); audit(db, 'genesis', 'member_nft_join', user); }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return redirect(res, '/');
  }
  return send(res, 404, view(t('Not found'), ''));
}
