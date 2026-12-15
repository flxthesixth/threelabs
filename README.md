# ThreeLabs

The members-only site for the threelabx community. Members log in with Discord and get:

- **Mint schedule** (`/mints`): every mint phase (GTD, WL, FCFS, Public) with times in WITA, price, supply, chain and link, plus an "Add to calendar" file.
- **Raffles** (`/raffles`): join with one click (optionally with an EVM wallet). Winners are drawn from a seed whose SHA-256 hash is shown from the start and revealed after the draw; anyone can check a result with `node verify-raffle.mjs raffle-N.json`.
- **Project info and updates** (`/projects`, `/updates`): description, chain and links per project, an update feed posted by admins, upcoming mints, and the admin review history.
- **Discord reminders**: posts 24 hours and 1 hour before each mint and raffle close, and when a raffle is drawn.
- **Opportunities**: members submit airdrop, NFT and testnet links; admins review them before they appear.

Admins add mints, raffles, projects and updates from the same pages, and manage access on `/members`.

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
node --test test.mjs reminders.test.mjs access.test.mjs features.test.mjs
node app.mjs
```

## Reminders

`node reminders.mjs` posts to one Discord channel through a webhook. It needs `DISCORD_WEBHOOK_URL`, `ORIGIN` (for links back to the site) and the same `DB_PATH` as the site. Set `DISCORD_REMINDER_ROLE_ID` to ping one role (for example a "Mint alerts" role); nobody else is ever pinged. Run it every 10 minutes, for example with cron:

```sh
*/10 * * * * cd /path/to/threelabs && node reminders.mjs >> reminders.log 2>&1
```

Each reminder goes out once. If a run is late, only the nearest reminder is posted. To see what would be posted without sending anything or changing the database, run `REMINDERS_DRY_RUN=1 node reminders.mjs`. It does not send direct messages.

URL checks validate format and selected hosts, not project identity or safety. Review labels record an administrator's judgment, not a safety guarantee. Paid API data and automated X account-history checks are not included. Local tests do not verify production OAuth, webhook delivery, or public reachability.
