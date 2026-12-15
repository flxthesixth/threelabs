# ThreeLabs

A members-only tracker for community opportunities. Members submit links and track tasks. Administrators review submissions, record evidence, and decide what appears to members. A separate reminder script can post deadlines to a Discord channel one day before they occur.

Live site: https://threelabs.flx.my.id/

## Who gets in

Members log in with Discord. With `DISCORD_GUILD_ID` set, login also asks Discord for permission to read the person's membership in that one server (scope `guilds.members.read`), and anyone in the threelabx server who holds one of the roles in `DISCORD_MEMBER_ROLE_IDS` gets in automatically. Leave `DISCORD_MEMBER_ROLE_IDS` empty to let every server member in.

- Access is re-checked at least every 24 hours. When the check is due, the member goes back through Discord login (without the consent screen), and someone who left the server or lost the role is removed.
- Admins (`ADMIN_DISCORD_IDS` or made admin on the Members page) and members added by hand on the Members page always get in, with or without the role.
- Block on the Members page keeps someone out at once, even if they still hold the role. Remove only lasts until a Discord member logs in again.
- Without `DISCORD_GUILD_ID`, the site behaves as before: only members added by hand get in.

To copy the IDs, turn on Developer Mode in Discord (User Settings > Advanced), then right-click the server name > Copy Server ID, and right-click the role in Server Settings > Roles > Copy Role ID. The OAuth redirect URI stays `ORIGIN/callback`.

## Run locally

Requires Node.js 22+ for built-in SQLite. Set `SESSION_SECRET`, `ORIGIN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `ADMIN_DISCORD_IDS` in your environment, plus `DISCORD_GUILD_ID` and `DISCORD_MEMBER_ROLE_IDS` (comma-separated) for automatic access. Set `DB_PATH` and `PORT` to override their defaults. Register `ORIGIN/callback` as a Discord OAuth redirect URI and serve the app behind HTTPS. Never commit environment values or the SQLite database. Existing databases are upgraded in place on start: whitelisted members are kept as manual members.

```sh
node --test test.mjs reminders.test.mjs access.test.mjs
node app.mjs
```

The reminder script requires `DISCORD_WEBHOOK_URL`. Schedule `node reminders.mjs` separately if channel reminders are needed. It does not send direct messages.

URL checks validate format and selected hosts, not project identity or safety. Review labels record an administrator's judgment, not a safety guarantee. Paid API data and automated X account-history checks are not included. Local tests do not verify production OAuth, webhook delivery, or public reachability.
