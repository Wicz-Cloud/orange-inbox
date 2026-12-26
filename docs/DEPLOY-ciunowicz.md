# orange-inbox on ciunowicz.com — deployment notes

Fork of InventiveHQ/orange-inbox (`upstream` remote). Family webmail at
**https://mail.ciunowicz.com**, mail domain **ciunowicz.com**, Cloudflare
Workers Paid plan, login through Cloudflare Access with Authentik (OIDC).
No IMAP, no third-party mail provider.

## Architecture

| Piece | Name | Notes |
| --- | --- | --- |
| Web Worker | `orange-inbox-web` | Next.js via OpenNext. Custom domain `mail.ciunowicz.com` only; `workers.dev` and preview URLs are off. |
| Email Worker | `orange-inbox-email` | Receives Email Routing mail, runs a 1-minute cron. |
| D1 | `orange-inbox` (`62d0caa5-…`) | Shared by both Workers. |
| R2 | `orange-inbox-raw`, `orange-inbox-attachments` | Raw `.eml` and attachments. |
| KV | `DRAFTS` (`fbfae747…`) | Compose drafts. |
| Secrets | `INTERNAL_SECRET` (both), `VAPID_PRIVATE_KEY` (web), `ALERT_WEBHOOK_URL` (both) | Never in the repo. |

Sign-in: the web Worker accepts only a Cloudflare Access token that is signed by
your team (`ACCESS_TEAM_DOMAIN`) and issued for this application (`ACCESS_AUD`),
both in `web/wrangler.jsonc`. If either is empty nobody can sign in, so
`npm run deploy` refuses to run. The AUD tag changes if you delete and recreate
the Access application. `workers.dev` stays off as a second layer.

Outbound mail uses the default `send_email` binding. No other provider is
configured.

The app only lets a kid's mailbox email approved contacts and family addresses
(see "Kids' approved contacts"). With just Email Routing on the domain,
Cloudflare adds a second limit: it only delivers to verified destination
addresses, for everyone. Onboarding `ciunowicz.com` to Email _Sending_ lifts that
one, so adults can mail
[any recipient](https://developers.cloudflare.com/email-service/platform/limits/#verified-destination-addresses);
the kids stay limited by the app. Deploy the web Worker with that check before
onboarding.

## Fresh-account deploy order

`scripts/setup.sh` deploys the email Worker before the web Worker, but the email
Worker has a service binding to the web Worker, so the first run fails with
`Service binding 'WEB' references Worker 'orange-inbox-web' which was not found`.
Deploy web first (`cd web && npm run deploy`), then run `./scripts/setup.sh`.

Redeploys of web with the custom-domain route need a token that can edit Workers
Routes on the zone (see the token permissions below).

## Manual dashboard checklist

Tick each box; Phase 3 starts only after all are done.

### a. Authentik provider and application (https://sentinel.wicz.cloud)

- [ ] Applications → Providers → Create → **OAuth2/OpenID Provider**
  - Client type: **Confidential**
  - Redirect URIs (strict): `https://<TEAM>.cloudflareaccess.com/cdn-cgi/access/callback`
  - Scopes: `openid`, `email`, `profile`
  - Subject mode: **Based on the User's Email**
  - Signing key: any RSA key (RS256)
  - Note the client ID, client secret and the provider slug.
- [ ] Applications → Create → name `orange-inbox`, bind the provider above.
- [ ] Every family member's Authentik user has the right `@ciunowicz.com` email
      set (the Access allowlist matches on it).

### b. Zero Trust → Settings → Authentication → Login methods → Add → OpenID Connect

- [ ] Name `Authentik`
- [ ] App ID = Authentik client ID; Client secret = Authentik client secret
- [ ] Auth URL `https://sentinel.wicz.cloud/application/o/authorize/`
- [ ] Token URL `https://sentinel.wicz.cloud/application/o/token/`
- [ ] Certificate URL `https://sentinel.wicz.cloud/application/o/<slug>/jwks/`
- [ ] Enable **PKCE**; scopes `openid email profile`
- [ ] Do **not** enable One-time PIN anywhere (a kid's PIN would land in the
      inbox they are trying to open).

### c. Access application `orange-inbox`

- [ ] Self-hosted, destination `mail.ciunowicz.com/*`
- [ ] Identity providers: **Authentik only**; turn off "Accept all available identity providers"
- [ ] Policy: Allow, include **Emails** = your address plus each kid's `@ciunowicz.com` address
- [ ] Copy the AUD tag (Additional settings) and your team domain into `ACCESS_AUD`
      and `ACCESS_TEAM_DOMAIN` in `web/wrangler.jsonc`

### d. Access application `orange-inbox-public` (Bypass)

- [ ] Destinations on `mail.ciunowicz.com`: `/p/*`, `/_next/*`, `/sw.js`, `/manifest.webmanifest`, `/*.png`
- [ ] Policy: Action **Bypass**, include **Everyone**

### e. Email Routing on ciunowicz.com

- [ ] Email Routing is already enabled (MX, SPF and DKIM exist). Leave them as is.
- [ ] Routing rules → Catch-all → Action **Send to a Worker** → `orange-inbox-email` → enable.
- [ ] Set up DMARC, see "DMARC" below.

### f. Email Routing → Destination addresses

- [ ] Unless the domain is onboarded to Email Sending, add and verify each outside
      contact anyone here writes to. Cloudflare refuses mail to anyone else.

### Worker secrets still to set

- [ ] `ALERT_WEBHOOK_URL` (Discord webhook URL plus `/slack`) on both Workers, see README "Operational alerts".
- [ ] `APPROVAL_WEBHOOK_URL` (plain Discord webhook URL) on web: posts when a kid's
      email needs approval. No names, addresses or subjects are sent.

New-mail alerts need no secret: each person adds their own webhook in Settings →
Notifications. They cover mailboxes that person owns, except kid-safe ones.

## DMARC

Stops other people sending mail that claims to be from `@ciunowicz.com`. Email
Routing [rejects mail that fails the sender domain's policy](https://developers.cloudflare.com/email-service/reference/postmaster/#dmarc-enforcing),
so a strict policy also keeps forged family mail out of these inboxes.

1. Dashboard → `ciunowicz.com` → **Email → DMARC Management → Enable**. It adds a
   record if there is none, and collects the reports for you.
2. In **DNS → Records**, make sure there is exactly one TXT record on `_dmarc`,
   starting with `v=DMARC1; p=none;` followed by the `rua=` Cloudflare added.
3. After two weeks, check in DMARC Management that everything you really send
   passes (this app, and anything else that uses the domain, e.g. Authentik or
   home-lab alerts). Fix or stop what doesn't.
4. Change `p=none` to `p=quarantine`. Two quiet weeks later, `p=reject`.

To undo any step, set it back to `p=none`.

## Backup and restore

| Lost | Use |
| --- | --- |
| A bad migration, a mistaken delete, the last 30 days | D1 Time Travel, always on |
| The database, the account, or anything older; any file in R2 | `scripts/backup.sh` |

Time Travel covers only the database. A file deleted from R2 (raw mail,
attachments) is gone unless you have your own copy.

### Take a backup

Meant for a daily cron job on a machine at home. It needs Node 22, `sqlite3`
and [rclone](https://rclone.org/install/) 1.59 or newer, with
[an rclone remote named `r2`](https://developers.cloudflare.com/r2/examples/rclone/)
using a **read-only** R2 token for the two buckets (and `no_check_bucket = true`).
For D1, set `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with **D1 Edit**.

```bash
cd email-worker && npm ci
```

```bash
./scripts/backup.sh /path/to/backups
```

```
23 3 * * * cd /path/to/orange-inbox && ./scripts/backup.sh /path/to/backups
```

It checks that each database copy loads, keeps 30 days of them, and never deletes
mail files, including ones deleted in the app. The backup is every family
member's mail, **unencrypted**. Compose drafts (KV) are not included.

### Undo a recent mistake

This rolls the whole database back, so mail that arrived since is lost from the
app (the raw copies stay in R2). The command prints a bookmark for undoing it.

```bash
cd web && npx wrangler d1 time-travel restore orange-inbox --timestamp=2026-12-31T08:00:00Z
```

### Restore from a backup

D1 can't import the backup directly because of the search index, so rebuild into
a new database. CI runs these same scripts on every push.

1. Create the database, and put its ID in **both** `wrangler.jsonc` files:

   ```bash
   cd web && npx wrangler d1 create orange-inbox-restored
   ```

   Also set `database_name` to `orange-inbox-restored` in both.
2. Create the tables:

   ```bash
   cd web && npx wrangler d1 migrations apply orange-inbox-restored --remote
   ```

3. Load the data:

   ```bash
   ./scripts/restore-sql.sh /path/to/backups/d1/orange-inbox-TIME.sqlite restore.sql
   ```

   ```bash
   cd web && npx wrangler d1 execute orange-inbox-restored --remote --file ../restore.sql
   ```

4. If files were lost too, copy them back with a read-write R2 token:
   `rclone copy /path/to/backups/r2/orange-inbox-raw r2:orange-inbox-raw`, and the
   same for `orange-inbox-attachments`.
5. Deploy web, then the email Worker. Delete `restore.sql`.

Known limit: D1 rejects a statement over 100 KB, so a message with a body that
long makes step 3 fail and has to be loaded separately.

### Roll back a bad deploy

```bash
cd web && npx wrangler rollback
```

Use `cd email-worker` for the other Worker. This doesn't undo migrations.

## Kids' approved contacts

A mailbox marked kid-safe has one list of approved contacts that works both ways:

- **Out:** mail to anyone not on it, including Cc, Bcc and scheduled mail, waits
  for an admin (see below). Calendar invites and RSVPs, auto-replies and quick
  replies from a notification are refused instead. Family addresses
  (any domain in the app) are always allowed.
- **In:** mail from anyone not on it goes to `held@`, which only admins can read.

To change it: Settings → Mailbox access → the kid's mailbox → **Kid-safe**. Enter
exact addresses, or `@school.org` for everyone at that domain. Avoid public
providers such as `@gmail.com`: that approves every Gmail user. The limit belongs
to the mailbox, so it also applies when a parent sends from a kid's address.

When a kid writes to someone new, every admin gets a push notification and a
count on **Approvals** in the sidebar. **Approve and send** adds the address to
that list (so it works both ways from then on) and sends the message within about
a minute. **Don't send** leaves the kid's draft in place. The kid is told either
way and sees the request under **Scheduled**. Push needs turning on once per
device in Settings; on an iPhone, add the app to the Home Screen first.

To add a kid, add them to `family.json` with `"role": "kid"` and run
`node scripts/seed-family.mjs --remote`, then add their address to the Access
policy. Re-running the script only adds contacts, it never removes any.

## Spam filter

New mail is scored on arrival (`email-worker/src/spam.ts`). At 5 points or more
it goes to **Spam**: archived, no unread count, no push, no auto-reply, hidden
from search and every other view. Nothing is rejected at the door.

- Failing SPF, DKIM and DMARC together is enough on its own. Everything else
  (wording, links, sender tricks, attachments) has to add up.
- Mail the rules let through gets an AI opinion, see "AI sorting". AI alone can
  only convict a sender the mailbox has no earlier wanted mail from.
- Contacts, VIPs, a kid's allowlisted senders and anyone marked **Not spam** skip
  the filter, unless the message fails DMARC.
- Spam is **permanently deleted after 30 days**. Starred threads and threads
  someone replied in are never deleted.
- Tune with `SPAM_THRESHOLD` and `SPAM_RETENTION_DAYS` in
  `email-worker/wrangler.jsonc`; `"0"` turns either off.

Deploy in this order, because both Workers read the new columns:

```bash
cd web && npx wrangler d1 migrations apply orange-inbox --remote
```

```bash
cd web && npm run deploy
```

```bash
cd email-worker && npm run deploy
```

Then move the spam that is already in the inbox (optional, see the script header):

```bash
cd web && npx wrangler d1 execute orange-inbox --remote --file ../db/scripts/0004_backfill_spam.sql
```

To test, send yourself a message containing the
[GTUBE](https://spamassassin.apache.org/gtube/) string from an address that is
not in your contacts. It must land in Spam. Verdicts appear in
`npx wrangler tail orange-inbox-email` as `SPAM[reasons]`.

## AI sorting

New mail the spam rules let through is read once by a Workers AI model
(`email-worker/src/ai-classify.ts`). It gives an opinion on spam, picks the tab
(Primary, Promotions, …), says whether it needs action, and applies labels that
have **Auto** ticked in Settings → Labels. It goes by the label's name, so
"School" or "Bills" works better than "Misc". Mail that arrived earlier is not
re-sorted.

- **If AI fails** or takes over 10 seconds, the rules decide alone. No mail is
  lost.
- **Privacy**: sender, subject, attachment names and the first 3,000 characters
  go to Cloudflare's model. Cloudflare
  [doesn't keep or train on it](https://developers.cloudflare.com/workers-ai/platform/data-usage/).
  Approved mail to a kid-safe mailbox is not sent. Held mail is. The separate
  AI summary still runs when anyone, kids included, opens a long thread.
- **Cost**: capped at 250 AI calls a day for everything (sorting, summaries,
  "add to calendar"). A typical call is roughly 35 to 45 neurons (estimate), so
  that should stay near the
  [10,000 free per day](https://developers.cloudflare.com/workers-ai/platform/pricing/).
  Even a flood of long messages should stay under $0.50 a day. Past the cap, mail
  still arrives and the rules sort it, and new summaries wait until 00:00 UTC.
  Change `AI_DAILY_LIMIT` in both `wrangler.jsonc` files; keep them equal.
- **Turn it off** with `"AI_MODEL": ""` in `email-worker/wrangler.jsonc`.
- **Watch it** with `npx wrangler tail orange-inbox-email`: each message logs
  `AI[junk=… category …]`. Calls per day:

```bash
cd web && npx wrangler d1 execute orange-inbox --remote --command "SELECT * FROM ai_usage ORDER BY day DESC LIMIT 7"
```

Deploy with the same three commands as the spam filter, in the same order.

## API token permissions used so far

Account: Workers Scripts Edit, D1 Edit, Workers R2 Storage Edit, Workers KV
Storage Edit, Account Settings Read. User: User Details Read.
Needed for redeploying web with the custom-domain route: Zone → Workers Routes
Edit (and Zone → DNS Edit if the domain must be re-created) on ciunowicz.com.

