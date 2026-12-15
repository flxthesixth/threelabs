// Discord OAuth helpers. `fetcher` is injectable so tests never call Discord.
const API = 'https://discord.com/api';
export const snowflake = x => /^\d{15,25}$/.test(String(x ?? ''));

export function authorizeUrl({ clientId, origin, state, guildId, prompt }) {
  const u = new URL('https://discord.com/oauth2/authorize');
  const params = { client_id: clientId, redirect_uri: `${origin}/callback`, response_type: 'code', scope: guildId ? 'identify guilds.members.read' : 'identify', state };
  if (prompt) params.prompt = prompt;
  u.search = new URLSearchParams(params).toString();
  return u.toString();
}

export async function exchangeCode({ code, clientId, clientSecret, origin, fetcher }) {
  const response = await fetcher(`${API}/oauth2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code, redirect_uri: `${origin}/callback` }) });
  if (!response.ok) return null;
  const token = await response.json();
  return typeof token.access_token === 'string' ? token.access_token : null;
}

export async function fetchProfile(accessToken, fetcher) {
  const response = await fetcher(`${API}/users/@me`, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!response.ok) return null;
  const profile = await response.json();
  return snowflake(profile.id) ? { id: profile.id, username: String(profile.username || '').slice(0, 64) } : null;
}

// Returns { roles } when the user is in the server, null when Discord says they are not, and throws on any other failure.
export async function fetchGuildMember(accessToken, guildId, fetcher) {
  const response = await fetcher(`${API}/users/@me/guilds/${guildId}/member`, { headers: { authorization: `Bearer ${accessToken}` } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Discord guild member check failed: HTTP ${response.status}`);
  const member = await response.json();
  return { roles: Array.isArray(member.roles) ? member.roles.filter(snowflake) : [] };
}
