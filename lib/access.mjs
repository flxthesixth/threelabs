// Who gets in:
// - blocked rows never get in, whatever Discord says;
// - admins and manually added members always get in (admin override);
// - everyone else gets in while they are in the Discord server and hold one of the member roles
//   (or any role, when no member roles are configured);
// - with the genesis NFT check on, everyone else whose verified wallet holds a threelabx genesis NFT gets in too.
// Members who got in by role or by NFT are re-checked at least every 24 hours, and either one keeps them in.
export const RECHECK_MS = 24 * 60 * 60 * 1000;

export const AUTO_SOURCES = ['discord', 'nft'];
export const needsRecheck = (member, now = Date.now()) => AUTO_SOURCES.includes(member?.source) && !(now - Date.parse(member.checked_at) < RECHECK_MS);

export function memberRow(db, id) {
  return db.prepare('SELECT id, role, source, blocked, checked_at, username, wallet, lang FROM members WHERE id=?').get(id);
}

export const overrides = row => Boolean(row && !row.blocked && (row.role === 'admin' || row.source === 'manual'));

export const eligible = (guildMember, memberRoleIds) => Boolean(guildMember && (memberRoleIds.length === 0 || guildMember.roles.some(r => memberRoleIds.includes(r))));

// Applies a fresh Discord check to the members table. Returns 'blocked', 'granted' or 'denied'.
// holdsGenesis is true when the member's verified wallet was just seen holding a genesis NFT; then a member
// without the role stays in (source 'nft'). Leave it undefined when the NFT was not checked.
export function applyDiscordCheck(db, { profile, row, guildMember, memberRoleIds, holdsGenesis, now = new Date() }) {
  if (row?.blocked) return 'blocked';
  const checkedAt = now.toISOString();
  if (overrides(row)) {
    db.prepare('UPDATE members SET username=?, checked_at=? WHERE id=?').run(profile.username, checkedAt, profile.id);
    // undefined = the server could not be checked: keep the roles seen last time.
    if (guildMember !== undefined) db.prepare('UPDATE members SET roles=? WHERE id=?').run(JSON.stringify(guildMember?.roles || []), profile.id);
    return 'granted';
  }
  if (eligible(guildMember, memberRoleIds)) {
    db.prepare("INSERT INTO members(id,role,source,username,checked_at,roles) VALUES(?,'member','discord',?,?,?) ON CONFLICT(id) DO UPDATE SET source='discord', username=excluded.username, checked_at=excluded.checked_at, roles=excluded.roles").run(profile.id, profile.username, checkedAt, JSON.stringify(guildMember.roles));
    if (!row) db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run('discord', 'member_auto_join', profile.id);
    return 'granted';
  }
  if (row && holdsGenesis === true && row.wallet) {
    db.prepare("UPDATE members SET source='nft', username=?, checked_at=?, roles=? WHERE id=?").run(profile.username, checkedAt, JSON.stringify(guildMember?.roles || []), profile.id);
    if (row.source !== 'nft') db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run('genesis', 'member_access_nft', profile.id);
    return 'granted';
  }
  if (row) {
    db.prepare("DELETE FROM members WHERE id=? AND source IN ('discord','nft') AND blocked=0").run(profile.id);
    db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run('discord', 'member_auto_revoke', profile.id);
  }
  return 'denied';
}
