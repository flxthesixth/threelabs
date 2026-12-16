# ThreeLabs

The members-only site for the threelabx community. Members log in with Discord and get:

- **Mint schedule** (`/mints`): every mint phase (GTD, WL, FCFS, Public) with times in WITA, price, supply, chain and link, plus an "Add to calendar" file.
- **Raffles** (`/raffles`): join with one click. A raffle can ask for a verified wallet, a minimum number of points and/or a Discord role. Winners are drawn from a seed whose SHA-256 hash is shown from the start and revealed after the draw; anyone can check a result with `node verify-raffle.mjs raffle-N.json`.
- **Project info and updates** (`/projects`, `/updates`): description, chain and links per project, an update feed posted by admins, upcoming mints, and the admin review history.
- **Discord reminders**: posts 24 hours and 1 hour before each mint and raffle close, and when a raffle is drawn.
- **Opportunities**: members submit airdrop, NFT and testnet links; admins review them before they appear.
- **Wallet verification** (`/wallet`): members prove they own an EVM wallet by signing a message. Raffles that need a wallet use this verified wallet, never a typed address.
- **Mine** (`/mine`): the member's verified wallet, points and their history, raffle entries and results, wins, the next mints, and their submissions.
- **Points** (`/points`, admins): members get points when an opportunity they submitted is approved; admins can add or take away points with a reason.

Admins add mints, raffles, projects and updates from the same pages, and manage access on `/members`.

Live site: https://threelabs.flx.my.id/

## Who gets in

Members log in with Discord. With `DISCORD_GUILD_ID` set, login also asks Discord for permission to read the person's membership in that one server (scope `guilds.members.read`), and anyone in the threelabx server who holds one of the roles in `DISCORD_MEMBER_ROLE_IDS` gets in automatically. Leave `DISCORD_MEMBER_ROLE_IDS` empty to let every server member in.

- Access is re-checked at least every 24 hours. When the check is due, the member goes back through Discord login (without the consent screen), and someone who left the server or lost the role is removed.
- Admins (`ADMIN_DISCORD_IDS` or made admin on the Members page) and members added by hand on the Members page always get in, with or without the role.
- Block on the Members page keeps someone out at once, even if they still hold the role. Remove only lasts until a Discord member logs in again.
- Without `DISCORD_GUILD_ID`, the site behaves as before: only members added by hand get in.

To copy the IDs, turn on Developer Mode in Discord (User Settings > Advanced), then right-click the server name > Copy Server ID, and right-click the role in Server Settings > Roles > Copy Role ID. The OAuth redirect URI stays `ORIGIN/callback`.

## Wallet verification

On `/wallet` a member enters or connects a wallet and gets a short message to sign (the standard "Sign-In with Ethereum" text, EIP-4361, signed with `personal_sign`). Signing is free and sends no transaction. The server checks the signature against a one-time nonce that expires after 10 minutes, then stores the wallet on the member (`members.wallet`, EIP-55 checksum form).

- The page has a **Connect browser wallet** / **Sign with browser wallet** button for MetaMask, Rabby, OKX and other injected wallets. On a phone, open the site in the wallet app's own browser. Without a browser wallet, a signature made elsewhere can be pasted in.
- One wallet per member, and a wallet can belong to only one member. Verifying a new wallet moves the member's entries in open wallet raffles to it; removing the wallet takes them out of those raffles.
- The wallet page is the only page that loads a script, and only the site's own `/wallet.js` (its Content-Security-Policy adds `script-src 'self'`).
- Later, access or raffles can be tied to holding a threelabx genesis NFT by reading `verifiedWallet(db, memberId)` from `lib/wallet.mjs`; that check is not built yet.
- Raffle entries made before this change keep their typed wallet; the winners CSV has a `wallet_verified` column to tell them apart.

## Points and raffle requirements

Every points change is a row in the `points` table with a reason, so totals can be explained. An approved submission gives its submitter 10 points (once per submission); set `POINTS_PER_APPROVED_SUBMISSION` to change that, or `0` to turn it off. Admins add or take away points for anything else on `/points`.

When creating a raffle, admins can set a minimum number of points and a required Discord role (role ID, plus an optional name to show members). Both are checked when a member joins and again at the draw; entrants who no longer meet them are skipped, and the verification file lists only the entrants who were drawn from. Roles are read from Discord at each login (and at the daily re-check for members who got in by role), including for admins and manual members when `DISCORD_GUILD_ID` is set, so a member who just got a role should log out and back in.

## Look and feel

All pages share one stylesheet, `theme.css`, inlined into each page. The design is a schedule: a light ground, dark slate text, cobalt links, and a yellow highlighter mark kept for what is live, joined or won. Mints and raffles are listed as rows led by their date (in WITA); details sit beside the date as label and value pairs, and ledgers are plain tables.

The header is one sticky row: the site name, the member sections, an Admin menu for admins, then Submit, Log out and a dark Mine button. Below 1060px wide the sections fold into a menu button. Both menus use `<details>`, so they work without scripts. The member home is a dashboard: points, wallet and raffle entries at the top, a "Right now" list when a mint is live or a raffle closes within a day, then the mint schedule beside open raffles and the latest updates.

The typeface is Schibsted Grotesk, served by the site itself from `public/fonts/` (SIL Open Font License, text in `public/fonts/OFL.txt`), so pages load no outside resources and the content security policy only adds `font-src 'self'`.

## Run locally

Requires Node.js 22+ for built-in SQLite. Run `npm ci` once to install the two signature libraries (`@noble/curves` and `@noble/hashes`, pinned in `package-lock.json`). Set `SESSION_SECRET`, `ORIGIN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `ADMIN_DISCORD_IDS` in your environment, plus `DISCORD_GUILD_ID` and `DISCORD_MEMBER_ROLE_IDS` (comma-separated) for automatic access. Set `DB_PATH` and `PORT` to override their defaults. Register `ORIGIN/callback` as a Discord OAuth redirect URI and serve the app behind HTTPS. Never commit environment values or the SQLite database. Existing databases are upgraded in place on start: whitelisted members are kept as manual members.

```sh
npm ci
npm test
node app.mjs
```

## Reminders

`node reminders.mjs` posts to one Discord channel through a webhook. It needs `DISCORD_WEBHOOK_URL`, `ORIGIN` (for links back to the site) and the same `DB_PATH` as the site. Set `DISCORD_REMINDER_ROLE_ID` to ping one role (for example a "Mint alerts" role); nobody else is ever pinged. Run it every 10 minutes, for example with cron:

```sh
*/10 * * * * cd /path/to/threelabs && node reminders.mjs >> reminders.log 2>&1
```

Each reminder goes out once. If a run is late, only the nearest reminder is posted. To see what would be posted without sending anything or changing the database, run `REMINDERS_DRY_RUN=1 node reminders.mjs`. It does not send direct messages.

URL checks validate format and selected hosts, not project identity or safety. Review labels record an administrator's judgment, not a safety guarantee. Paid API data and automated X account-history checks are not included. Local tests do not verify production OAuth, webhook delivery, or public reachability.
