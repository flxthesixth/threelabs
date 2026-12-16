import { readFileSync } from 'node:fs';
import { escape, form, input, send, redirect } from '../lib/http.mjs';
import { audit } from '../lib/db.mjs';
import { t } from '../lib/i18n.mjs';
import { schema as walletSchema, validAddress, createChallenge, verifyChallenge, verifiedWallet, CHALLENGE_MINUTES } from '../lib/wallet.mjs';

export const client = readFileSync(new URL('../public/wallet.js', import.meta.url), 'utf8');
const safeNext = x => /^\/raffles\/\d+$/.test(x || '') ? x : '/mine';
const script = '<script src="/wallet.js" defer></script>';
export const hidden = (name, value) => `<input type="hidden" name="${name}" value="${escape(value)}">`;

// The two steps of a wallet check, shared by /wallet (members) and /access/wallet (genesis NFT holders who are not members yet).
// public/wallet.js finds its buttons and fields by these ids.
export const addressStep = (action, extra = '') => form(action, extra + input('address', t('Wallet address (0x...)'), { required: true }).replace('<input ', '<input id="address" ') + `<button type="button" class="button secondary" id="connect-wallet" data-needs-wallet hidden>${t('Connect browser wallet')}</button>`, t('Get message to sign'));
// The status line that public/wallet.js writes into. Its messages come from data attributes, so they are translated here.
export const statusLine = (text = '', cls = '') => `<p id="wallet-status"${cls ? ` class="${cls}"` : ''} data-no-wallet="${escape(t("No browser wallet found. On a phone, open this page in your wallet app's browser, or paste a signature below."))}" data-connect-failed="${escape(t('Wallet did not connect:'))}" data-sign-failed="${escape(t('Signing was cancelled or failed:'))}">${text}</p>`;
export const signStep = (action, { nonce, message, extra = '' }) => {
  const signer = message.split('\n')[1];
  return `<p>${t('Sign this exact message with {address} within {minutes} minutes.', { address: `<code>${escape(signer)}</code>`, minutes: CHALLENGE_MINUTES })}</p><pre id="message">${escape(message)}</pre>`
    + form(action, hidden('nonce', nonce) + extra + `<button type="button" class="button secondary" id="sign-message" data-address="${escape(signer)}" data-needs-wallet hidden>${t('Sign with browser wallet')}</button>` + `<label>${t('Signature (0x..., from your wallet)')}<textarea id="signature" name="signature" required></textarea></label>`, t('Verify wallet'))
    + `${statusLine()}${script}`;
};
export const walletScript = script;
export const reasons = {
  expired: () => t('This signing request expired or was already used. Start again.'),
  mismatch: () => t('The signature does not match that wallet and message. Sign the exact message with the same wallet.'),
  taken: () => t('That wallet is already verified by another member.'),
};

export const schema = walletSchema;

// Open entries in raffles that need a wallet follow the member's current verified wallet.
const openWalletEntries = "SELECT e.raffle_id FROM raffle_entries e JOIN raffles r ON r.id=e.raffle_id WHERE e.member_id=? AND r.needs_wallet=1 AND r.status='open' AND r.closes_at>?";

export async function handle({ res, path, post, data, user, db, view, url, origin }) {
  if (path === '/wallet.js' && !post) {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(client); return true;
  }
  if (path === '/wallet' && !post) {
    const current = verifiedWallet(db, user), next = safeNext(url.searchParams.get('next'));
    const verifiedAt = current ? db.prepare('SELECT wallet_verified_at FROM members WHERE id=?').get(user).wallet_verified_at : '';
    const viaNft = db.prepare('SELECT source FROM members WHERE id=?').get(user)?.source === 'nft';
    const nftNote = viaNft ? `<div class="panel"><p>${t('You get in through the genesis NFT in your verified wallet. If you remove that wallet, or switch to one without the NFT, and you do not have the member role in Discord, your access ends at the next daily check.')}</p></div>` : '';
    const body = nftNote + (current
      ? `<p class="meta">${t('Verified since {date}', { date: escape(verifiedAt.slice(0, 10)) })}</p><p><code>${escape(current)}</code></p><div class="actions">${form('/wallet/remove', '', t('Remove wallet')).replace('<form ', '<form class="quiet" ')}</div><p class="fine">${t('Removing it also takes you out of open raffles that need a wallet.')}</p><h2>${t('Use a different wallet')}</h2>`
      : `<p>${t('Prove you own an EVM wallet by signing a short message. Signing is free, sends no transaction, and gives the site no access to your funds. Raffles that pay out to a wallet use this verified wallet.')}</p>`)
      + addressStep('/wallet/challenge', hidden('next', next))
      + `${statusLine(t('One wallet per member, and each wallet can belong to one member.'), 'fine')}${script}`;
    send(res, 200, view(t('Wallet'), body), { scripts: true }); return true;
  }
  if (path === '/wallet/challenge' && post) {
    const address = (data.address || '').trim();
    if (!validAddress(address)) return send(res, 400, view(t('Invalid wallet'), `<p>${t('Enter an EVM address that starts with 0x and has 40 hex characters.')}</p><p><a href="/wallet">${t('Back')}</a></p>`)), true;
    const { nonce, message } = createChallenge(db, { memberId: user, address, origin });
    send(res, 200, view(t('Sign to verify'), signStep('/wallet/verify', { nonce, message, extra: hidden('next', safeNext(data.next)) })), { scripts: true }); return true;
  }
  if (path === '/wallet/verify' && post) {
    const result = verifyChallenge(db, { memberId: user, nonce: data.nonce, signature: data.signature, origin });
    if (!result.ok) return send(res, result.reason === 'taken' ? 409 : 400, view(t('Wallet not verified'), `<p>${reasons[result.reason]()}</p><p><a href="/wallet">${t('Back to wallet')}</a></p>`)), true;
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE'); try {
      db.prepare('UPDATE members SET wallet=?, wallet_verified_at=? WHERE id=?').run(result.address, now, user);
      for (const { raffle_id } of db.prepare(openWalletEntries).all(user, now)) db.prepare('UPDATE raffle_entries SET wallet=?, wallet_verified=1 WHERE raffle_id=? AND member_id=?').run(result.address, raffle_id, user);
      audit(db, user, 'wallet_verify', result.address);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    redirect(res, safeNext(data.next)); return true;
  }
  if (path === '/wallet/remove' && post) {
    const current = verifiedWallet(db, user);
    if (!current) return redirect(res, '/wallet'), true;
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE'); try {
      for (const { raffle_id } of db.prepare(openWalletEntries).all(user, now)) db.prepare('DELETE FROM raffle_entries WHERE raffle_id=? AND member_id=?').run(raffle_id, user);
      db.prepare("UPDATE members SET wallet='', wallet_verified_at='' WHERE id=?").run(user);
      audit(db, user, 'wallet_remove', current);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    redirect(res, '/wallet'); return true;
  }
  return false;
}
