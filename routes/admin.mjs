// The three admin list pages (Review queue, Members, Member usage), drawn with the same pieces as the rest of the
// site: rule-divided rows with facts, tables for counts, forms on a quiet inline row. The POST handlers stay in app.mjs.
import { escape, link, rows, facts, stateTag, externalLink } from '../lib/http.mjs';
import { dateWita } from '../lib/time.mjs';
import { t } from '../lib/i18n.mjs';

// The three automatic checks shown to the reviewer. Also used on the opportunity page.
export const ruleChecks = x => [t('Source provided (identity unverified)'), t('Identity: unverified'), x.tasks?.trim() && x.deadline ? t('Tasks and deadline provided') : t('Tasks or deadline unverified')];
const taskList = text => { const items = String(text || '').split('\n').map(s => s.trim()).filter(Boolean); return items.length ? `<ol class="task-list">${items.map(x => `<li>${escape(x)}</li>`).join('')}</ol>` : ''; };

export function reviewQueue(db) {
  const list = db.prepare("SELECT s.*, m.username FROM submissions s LEFT JOIN members m ON m.id=s.submitter WHERE s.status='pending' ORDER BY s.id DESC").all();
  const card = x => {
    const ext = [['X', x.x_url], ['Discord', x.discord_url], [t('Website'), x.website_url], [t('Marketplace'), x.marketplace_url]].map(([k, u]) => [k, externalLink(u, t('Open'))]);
    const decide = `<form class="decide" method="post" action="/reviews/${x.id}"><label>${t('Reason / evidence')} <small>${t('kept with the project')}</small><input name="reason" required maxlength="500"></label><div class="actions"><button name="decision" value="approve">${t('Approve')}</button><button class="secondary" name="decision" value="reject">${t('Reject')}</button></div></form>`;
    return `<li class="row plain review"><div><h3>${escape(x.title)} <span class="tag">${escape(t(x.category || 'Other'))}</span></h3>`
      + `<p class="meta">${t('Sent by {who}, {when}', { who: escape(x.username || x.submitter), when: dateWita(x.created_at) })}</p>`
      + facts([[t('Project'), escape(x.project)], [t('Deadline'), escape(x.deadline || t('Unknown'))], [t('Official source'), link(x.source)], ...ext])
      + `<p class="fine">${ruleChecks(x).map(escape).join('. ')}.</p>`
      + (taskList(x.tasks) ? `<h4>${t('Tasks')}</h4>${taskList(x.tasks)}` : '')
      + `${decide}</div></li>`;
  };
  return (list.length ? `<p class="lede">${t('{n} waiting for review. Approving publishes it as an opportunity and gives the sender points.', { n: list.length })}</p>` : '')
    + rows(list.map(card), t('Queue empty.'));
}

export function membersPage(db, { user, guildId, memberRoleIds, genesis }) {
  const how = (guildId ? `<p>${memberRoleIds.length ? t('Discord members with a member role get in automatically and are re-checked every 24 hours.') : t('Discord members with any role get in automatically and are re-checked every 24 hours.')} ${t('Manual members and admins stay even without the role. Removing a Discord member only lasts until they log in again; use Block to keep someone out.')}</p>` : `<p>${t('Discord server check is off (no DISCORD_GUILD_ID), so only manually added members get in.')}</p>`)
    + (genesis ? `<p>${t('Holders of the {name} (contract {contract}, chain {chain}) also get in after verifying the wallet that holds it, and are re-checked every 24 hours.', { name: escape(genesis.config.name), contract: `<code>${escape(genesis.config.contract)}</code>`, chain: genesis.config.chainId })}</p>` : `<p>${t('Genesis NFT access is off (GENESIS_NFT_CONTRACT, GENESIS_NFT_CHAIN_ID and GENESIS_NFT_RPC_URL are not set).')}</p>`);
  const list = db.prepare('SELECT * FROM members ORDER BY blocked DESC, role, username, id').all();
  const via = { discord: t('via Discord role'), nft: t('via genesis NFT'), manual: t('manual') };
  const counts = { members: list.filter(x => !x.blocked).length, admins: list.filter(x => !x.blocked && x.role === 'admin').length, blocked: list.filter(x => x.blocked).length };
  const actions = `<label>${t('Action')}<select name="role"><option value="member">${t('Keep as member (manual)')}</option><option value="admin">${t('Make admin')}</option><option value="block">${t('Block')}</option><option value="unblock">${t('Unblock')}</option><option value="remove">${t('Remove')}</option></select></label>`;
  const card = x => `<li class="row plain member"><div><h3>${escape(x.username || x.id)}${x.role === 'admin' ? ` <span class="tag">${escape(t('admin'))}</span>` : ''}</h3>`
    + (x.blocked ? `<p class="meta">${stateTag(t('Blocked'), 'off')}</p>` : '')
    + facts([[t('Discord ID'), `<code>${escape(x.id)}</code>`], [t('Access'), escape(via[x.source] || t('manual'))], [t('Last checked (UTC)'), x.checked_at ? escape(x.checked_at.slice(0, 16).replace('T', ' ')) : '']])
    + (x.id === user ? `<p class="fine">${t('This is you.')}</p>` : `<form class="inline-form" method="post" action="/members/${escape(x.id)}">${actions}<button class="secondary">${t('Apply')}</button></form>`)
    + '</div></li>';
  return facts([[t('Members'), counts.members], [t('Admins'), counts.admins], [t('Blocked'), counts.blocked]], true)
    + `<div class="panel"><h2>${t('Who gets in')}</h2>${how}</div>`
    + `<h2>${t('Add a member')}</h2><form class="inline-form" method="post" action="/members/add"><label>${t('Discord user ID')}<input name="id" required inputmode="numeric"></label><label class="narrow">${t('Role')}<select name="role"><option value="member">${t('member')}</option><option value="admin">${t('admin')}</option></select></label><button>${t('Add manually')}</button></form>`
    + `<h2>${t('Everyone ({n})', { n: list.length })}</h2>` + rows(list.map(card), t('No members yet.'));
}

export function usagePage(db) {
  const list = db.prepare(`SELECT m.id, m.username, COUNT(t.opportunity_id) tracked, SUM(CASE WHEN t.status='done' THEN 1 ELSE 0 END) done FROM members m LEFT JOIN task_progress t ON t.member_id=m.id WHERE m.role='member' GROUP BY m.id ORDER BY done DESC, tracked DESC, m.username, m.id`).all();
  const active = list.filter(x => x.tracked > 0).length;
  return `<p class="lede">${t('{active} of {total} members have used a task checklist.', { active, total: list.length })}</p><p class="fine">${t('Checklist activity is not proof of task completion or reward eligibility.')}</p>`
    + (list.length ? `<div class="table-wrap"><table><thead><tr><th>${t('Member')}</th><th>${t('Discord ID')}</th><th class="num">${t('Tasks tracked')}</th><th class="num">${t('Marked done')}</th></tr></thead><tbody>${list.map(x => `<tr><td>${escape(x.username || x.id)}</td><td>${escape(x.id)}</td><td class="num">${x.tracked}</td><td class="num">${x.done || 0} / ${x.tracked}</td></tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('No members yet.')}</p>`);
}
