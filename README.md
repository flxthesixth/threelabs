# THREELABX

The members-only site for the threelabx community. Members log in with Discord and get:

- **Mint schedule** (`/mints`): every mint phase (GTD, WL, FCFS, Public) with times in WITA, price, supply, chain and link, plus an "Add to calendar" file.
- **Raffles** (`/raffles`): join with one click. A raffle can ask for a verified wallet, a minimum number of points and/or a Discord role. Winners are drawn from a seed whose SHA-256 hash is shown from the start and revealed after the draw; anyone can check a result with `node verify-raffle.mjs raffle-N.json`.
- **Project info and updates** (`/projects`, `/updates`): description, chain and links per project, an update feed posted by admins, upcoming mints, and the admin review history.
- **Discord reminders**: posts 24 hours and 1 hour before each mint and raffle close, and when a raffle is drawn.
- **Opportunities**: members submit airdrop, NFT and testnet links; admins review them before they appear.
- **Wallet verification** (`/wallet`): members prove they own an EVM wallet by signing a message. Raffles that need a wallet use this verified wallet, never a typed address.
- **Mine** (`/mine`): the member's verified wallet, points and their history, raffle entries and results, wins, the next mints, and their submissions.
- **Watchlist** (`/watchlist`): members follow projects from a project or mint page and get a Discord DM 24 hours and 1 hour before each mint of the projects they follow.
- **Genesis NFT access**: holders of the threelabx genesis NFT get in by verifying the wallet that holds it, next to the Discord member role (off until configured, see below).
- **Points** (`/points`, admins): members get points when an opportunity they submitted is approved; admins can add or take away points with a reason.
- **English or Indonesian, light or dark**: a globe menu in the header switches the language, and a moon/sun button switches between dark and light mode (see Language and dark mode below).

Admins add mints, raffles, projects and updates from the same pages, and manage access on `/members`.

Live site: https://threelabs.flx.my.id/

## Recent changes

- `8bd415b` (16 Dec 2026): rebrand to THREELABX (display text only — service, domain, repo name unchanged for now); admin "view as member" toggle (`/admin/view-as`, `tl_viewas` cookie, session-only, never changes stored role); "Mine" label -> "Foto Profile Discord"; times now show in the visitor's device timezone via `public/tz.js` (WITA is the no-JS fallback); CSP `script-src 'self'` now applies site-wide (was wallet-page only).
- Branch `feature/live-fixes-admin-bot-i18n` (18 Dec 2026): removed the gap before commas and full stops (the font's tabular figures were on for all text), fixed the doubled home tab title, quiet `/favicon.ico`, phone header fits when signed in; review queue, members and member usage pages in the new style (`routes/admin.mjs`); watchlist DMs follow each member's saved language, channel posts in both languages; times show the visitor's zone name.
- Pending, needs Felix's DNS/Discord-portal steps before it can happen: move domain to `threelabx.flx.my.id`, then rename `threelabs.service` and the GitHub repo to match.

## Who gets in

Members log in with Discord. With `DISCORD_GUILD_ID` set, login also asks Discord for permission to read the person's membership in that one server (scope `guilds.members.read`), and anyone in the threelabx server who holds one of the roles in `DISCORD_MEMBER_ROLE_IDS` gets in automatically. Leave `DISCORD_MEMBER_ROLE_IDS` empty to let every server member in.

- Access is re-checked at least every 24 hours. When the check is due, the member goes back through Discord login (without the consent screen), and someone who left the server or lost the role is removed.
- Admins (`ADMIN_DISCORD_IDS` or made admin on the Members page) and members added by hand on the Members page always get in, with or without the role.
- Block on the Members page keeps someone out at once, even if they still hold the role. Remove only lasts until a Discord member logs in again.
- Without `DISCORD_GUILD_ID`, the site behaves as before: only members added by hand get in.
- With the genesis NFT check configured, someone without the role can also get in by verifying a wallet that holds a genesis NFT (next section).

To copy the IDs, turn on Developer Mode in Discord (User Settings > Advanced), then right-click the server name > Copy Server ID, and right-click the role in Server Settings > Roles > Copy Role ID. The OAuth redirect URI stays `ORIGIN/callback`.

## Wallet verification

On `/wallet` a member enters or connects a wallet and gets a short message to sign (the standard "Sign-In with Ethereum" text, EIP-4361, signed with `personal_sign`). Signing is free and sends no transaction. The server checks the signature against a one-time nonce that expires after 10 minutes, then stores the wallet on the member (`members.wallet`, EIP-55 checksum form).

- The page has a **Connect browser wallet** / **Sign with browser wallet** button for MetaMask, Rabby, OKX and other injected wallets. On a phone, open the site in the wallet app's own browser. Without a browser wallet, a signature made elsewhere can be pasted in.
- One wallet per member, and a wallet can belong to only one member. Verifying a new wallet moves the member's entries in open wallet raffles to it; removing the wallet takes them out of those raffles.
- Every page loads the site's own `/tz.js` (rewrites server-rendered WITA times to the visitor's device timezone); the wallet pages also load `/wallet.js`. Content-Security-Policy allows only `script-src 'self'` (no inline, no third-party).
- Raffle entries made before this change keep their typed wallet; the winners CSV has a `wallet_verified` column to tell them apart.

## Genesis NFT access

Holding a threelabx genesis NFT is a second way in, next to the Discord member role. It is off until these are set on the server (there are no defaults):

| Variable | What it is |
| --- | --- |
| `GENESIS_NFT_CONTRACT` | The genesis NFT contract address (0x...). |
| `GENESIS_NFT_CHAIN_ID` | The chain ID the contract is on, as a number (1 = Ethereum, 8453 = Base, and so on). The site checks that the RPC is on this chain. |
| `GENESIS_NFT_RPC_URL` | An https JSON-RPC URL for that chain. If the provider puts a key in the URL, treat the URL as a secret. |
| `GENESIS_NFT_TOKEN_ID` | Only for an ERC-1155 contract: the token ID. Leave it empty for ERC-721. |
| `GENESIS_NFT_NAME` | Optional name shown to people, default "threelabx genesis NFT". |

Setting only some of the first three stops the site at start with a message naming what is missing.

- Someone who logs in with Discord without the member role sees "Access pending" with a link to **Verify the wallet that holds it** (`/access/wallet`). They sign the same one-time message as on `/wallet`. The site then reads `balanceOf` from the contract with an `eth_call`; if the wallet holds at least one, they become a member (shown as "via genesis NFT" on the Members page) and the wallet becomes their verified wallet.
- NFT members are re-checked at least every 24 hours, like role members. Either the role or the NFT keeps them in: a role member who loses the role but holds the NFT stays, and an NFT member who gets the role moves back to "via Discord role". Someone with neither is removed at the check.
- If the chain cannot be read (RPC down, wrong chain, wrong contract), nobody is let in or removed on the NFT's account; the person is asked to try again.
- Blocked people stay out whatever they hold. Each wallet still belongs to one member.

## Points and raffle requirements

Every points change is a row in the `points` table with a reason, so totals can be explained. An approved submission gives its submitter 10 points (once per submission); set `POINTS_PER_APPROVED_SUBMISSION` to change that, or `0` to turn it off. Admins add or take away points for anything else on `/points`.

When creating a raffle, admins can set a minimum number of points and a required Discord role (role ID, plus an optional name to show members). Both are checked when a member joins and again at the draw; entrants who no longer meet them are skipped, and the verification file lists only the entrants who were drawn from. Roles are read from Discord at each login (and at the daily re-check for members who got in by role), including for admins and manual members when `DISCORD_GUILD_ID` is set, so a member who just got a role should log out and back in.

## Raffle winner exports

After a draw, admins see two downloads on the raffle page:

- **Winners list (CSV)**: rank, Discord ID, username, wallet and whether the wallet was verified.
- **Winner wallets only (CSV)**: one `wallet` column, one address per winner in winner order, with no Discord IDs or names. This is the file to send to a project team. The page says how many winners have no wallet and how many wallets were typed in before wallet verification existed.

## Look and feel

All pages share one stylesheet, `theme.css`, inlined into each page. The design is a schedule: a light ground, dark slate text, cobalt links, and a yellow highlighter mark kept for what is live, joined or won. Mints and raffles are listed as rows led by their date (in WITA); details sit beside the date as label and value pairs, and ledgers are plain tables.

The header is one sticky row: the site name, the member sections, an Admin menu for admins, then the language globe, the dark/light button, Submit, Log out and a dark "Foto Profile Discord" button (shortened to "Profile" on narrow phones). Below 1060px wide the sections fold into a menu button. Both menus use `<details>`, so they work without scripts. The member home is a dashboard: points, wallet and raffle entries at the top, a "Right now" list when a mint is live or a raffle closes within a day, then the mint schedule beside open raffles and the latest updates.

The typeface is Schibsted Grotesk, served by the site itself from `public/fonts/` (SIL Open Font License, text in `public/fonts/OFL.txt`), so pages load no outside resources and the content security policy only adds `font-src 'self'`.

## Language and dark mode

Every page, the admin pages included, comes in English (the default) and Indonesian. The globe button in the header opens a menu with both languages; the button beside it switches between dark and light mode. Both are small forms that post to `/prefs/lang` and `/prefs/theme`, so they work without scripts and also before logging in. The choice is kept for a year in the cookies `tl_lang` (`en` or `id`) and `tl_theme` (`light` or `dark`), and the visitor comes back to the page they were on. Until someone picks a mode, the site follows the device's light/dark setting.

Text is written in English in the code as `t('English text', { name })`. The Indonesian text lives in `lib/i18n-id.mjs`, keyed by that English text; edit a value there to change a translation. When you add or change an English text, add its Indonesian text too: `npm test` fails if one is missing or if its `{placeholders}` or links differ from the English. A word that needs a different translation in one place goes in as `'context: Text'` and is looked up with `tIn('context', 'Text')` (a raffle's state "Open" is "Dibuka", an "Open" link is "Buka"). Values stored in the database (mint phases, statuses, categories, roles) stay in English and are translated when shown, as are the automatic point reasons. What admins and members type is shown as typed.

Dark mode uses the same colour variables at the top of `theme.css`, with a dark value for each; the dark block appears twice (for a saved choice and for the system setting) and a test keeps the two identical. The yellow mark stays for what is live or won.

The site also saves a logged-in member's language in `members.lang` when they pick one (or visit with the `tl_lang` cookie set). Watchlist DMs from `reminders.mjs` use that language, and English when none is saved. Channel posts go to everyone, so they come in both languages: English first, Indonesian below.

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

Each reminder goes out once. If a run is late, only the nearest reminder is posted. To see what would be posted without sending anything or changing the database, run `REMINDERS_DRY_RUN=1 node reminders.mjs`.

### Watchlist DMs

With `DISCORD_BOT_TOKEN` set, the same run also sends each member who follows a project a direct message 24 hours and 1 hour before each of its mints. `DISCORD_WEBHOOK_URL` and `DISCORD_BOT_TOKEN` can each be used alone or together.

1. In the Discord Developer Portal, open the application used for login (or a new one), go to **Bot**, and copy its token (Discord shows it once; use Reset Token if you no longer have it). Put it only in the server's environment as `DISCORD_BOT_TOKEN`. Never commit it, paste it into chat, or put it in the database.
2. Invite the bot to the threelabx server (OAuth2 > URL Generator, scope `bot`, no permissions needed). It needs no privileged intents.
3. Discord only delivers a DM to someone who shares a server with the bot and allows direct messages from server members. When Discord refuses, that reminder is logged as refused and not retried, and the member's watchlist page tells them how to turn DMs on.

The bot opens one DM channel per member and reuses it, waits between messages, and waits out a rate limit once before leaving the rest for the next run. `REMINDERS_DRY_RUN=1` also prints the DMs it would send when `DISCORD_BOT_TOKEN` is set, without calling Discord.

URL checks validate format and selected hosts, not project identity or safety. Review labels record an administrator's judgment, not a safety guarantee. Paid API data and automated X account-history checks are not included. Local tests do not verify production OAuth, webhook delivery, or public reachability.
