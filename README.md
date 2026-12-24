# MITOC ski reservations

Request, approve and manage reservations of MITOC's backcountry skis, splitboards and boots.

- **Renters** sign in with an emailed link, request gear for a weekend or a range of dates, browse what's available, and
  can swap approved gear for anything else that's free.
- **Admins** approve, deny or ask for more information. Approvals are recorded in the gear database
  (mitoc-gear.mit.edu), which remains the source of truth for gear and who has it when.

## Development

Needs Node 24.3 or newer.

```sh
npm install
npm run dev      # http://localhost:5173
npm test
npm run typecheck
```

`npm run dev` talks to fake versions of MITOC Trips and the gear database (`server/src/dev/fakeUpstream.ts`), never to
the real ones, because there is no test copy of those. Emails are printed to the console.

To get started, sign in as `charatan@mit.edu`, then enter `fake-trips-session` and `fake-geardb-session` under Admin ›
Connections. After that you can also sign in as `robin@example.com`, `sam@example.com` or `max@example.com`. The fakes
forget everything when restarted; delete `data/dev.db` to match.

To try it against the real sites, put this in `.env`, run `npm run build && npm start`, and open http://localhost:3000.
Emails still go to the console. **Approvals made this way are real.**

```sh
NODE_ENV=development
APP_URL=http://localhost:3000
APP_SECRET=   # openssl rand -base64 48
ADMIN_EMAILS=you@mit.edu
DATABASE_PATH=data/local.db
```

| Directory | Contents                                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared/` | Validation, unit parsing and date rules, used by both the browser and the server; API types                                                        |
| `server/` | API (Hono), SQLite database, email, and clients for the two MITOC sites. `src/worker` and `src/node` have what differs between Cloudflare and Node |
| `web/`    | React front end                                                                                                                                    |

The sign-in page shows a random photo from `web/src/assets/login`. To add one, save it there as a 960 × 640 WebP, without
its metadata: phone photos usually include where they were taken.

## Deployment

### On Cloudflare

`wrangler.jsonc` has all the settings except the secrets. It runs at [ski.mitoc.org](https://ski.mitoc.org) and
[mitocski.com](https://mitocski.com), which has to be
in the same Cloudflare account. You need:

- The Workers Paid plan (5 USD a month). On the free plan, Cloudflare only delivers email to addresses that you have
  verified yourself.
- The domain set up for sending under Compute › Email Service › Email Sending.
- A Turnstile widget with the site's hostname on it. See below.

Once:

```sh
npx wrangler login
openssl rand -base64 48 | npx wrangler secret put APP_SECRET
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Then, the first time and for every update:

```sh
npm run deploy
```

Afterwards sign in as an admin (admins can always sign in) and connect both sites under Admin › Connections.

The back end is a single [Durable Object](https://developers.cloudflare.com/durable-objects/), which includes the SQLite
database. Cloudflare can restore it to any moment in the last 30 days. Logs are in the dashboard under the Worker's
Observability tab, or `npx wrangler tail`. `npm run dev:worker` is like `npm run dev`, but runs the server in
Cloudflare's runtime instead of Node.

#### Addresses

The main address is [ski.mitoc.org](https://ski.mitoc.org); `mitocski.com` works too, and is what emails are sent from.
The DNS for `mitoc.org` isn't on Cloudflare, so
the main address is a [custom hostname](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/) of
`mitocski.com` (free for the first 100). To set it up:

1. In the DNS settings of `mitocski.com`, add an `AAAA` record named `origin` with the address `100::`, proxied. The
   address is a placeholder: the Worker answers instead.
2. Under SSL/TLS › Custom Hostnames of `mitocski.com`, turn on Cloudflare for SaaS and make `origin.mitocski.com` the
   fallback origin. Once that's active, add the custom hostname `ski.mitoc.org` with HTTP validation.
3. In the DNS of `mitoc.org`, add a `CNAME` record from `ski` to `origin.mitocski.com`. Keep it there: the certificate is
   renewed through it.
4. Add `ski.mitoc.org` to the hostnames of the Turnstile widget.
5. Deploy. `wrangler.jsonc` has a route for the address, and it's the `APP_URL`. `mitocski.com` is in `OTHER_URLS`.

Both addresses share everything except sign-ins. Sign-in links lead back to the address they were requested from; all
other emails link to `APP_URL`.

### On an ordinary server

Copy `.env.example` to `.env` and fill it in. Then either:

```sh
npm ci && npm run build && npm start
```

or

```sh
docker build -t bcski . && docker run --env-file .env -e DATABASE_PATH=/data/app.db -v bcski-data:/data -p 3000:3000 bcski
```

Put it behind a reverse proxy that provides HTTPS, and set `TRUST_PROXY=1` so that rate limits apply to visitors rather
than to the proxy. Run only one instance: the database is a SQLite file, and changes to
the gear database are serialized within the process so that nothing is double-booked. Back up the database file.

### Spam protection

Anybody can ask the sign-in page to send an email, so it's rate limited and can be protected with
[Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/). Create a widget in "Managed" mode, add this site's
hostname to it, and set `TURNSTILE_SITE_KEY` (in `wrangler.jsonc` or `.env`) and `TURNSTILE_SECRET_KEY`. Visitors only see it if Cloudflare wants them to
confirm something. To try it locally, use Cloudflare's
[test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/).

### Site tokens

Neither site offers personal API keys, so the server borrows an admin's browser session: the `sessionid` cookie. Tokens
are encrypted with `APP_SECRET` and never sent back to the browser. MITOC Trips sessions last about two weeks. The
server checks both tokens every 30 minutes and emails the admins when one stops working.

- **MITOC Trips** must be from a trip leader's account. Without it, only admins can sign in.
- **Gear database** must be from an account that can approve restricted gear. Approvals will carry that person's name.

## How reservations work

- A weekend request holds gear from Thursday (pickup) to Tuesday (return), because the gear database only allows
  checkouts on days an approval covers. See `WEEKEND_HOLD` in `shared/src/dates.ts`.
- Winter School weekends are labelled in the request form. Update `WINTER_SCHOOL` in the same file every year.
- Each member can rent [one set of gear at a time](https://mitoc.mit.edu/rentals), for themselves or for somebody else.
  Approving also checks for approvals made directly in the gear database.
- People are identified by their MITOC Trips ID, and by their gear database ID from their first approval on. If an email
  address moves to another account, reservations stay with the person who made them.
- People sign in with the primary email on their MITOC Trips account; trips can't be searched by other addresses. The
  addresses in `ADMIN_EMAILS` should be primary emails too.
- Skins are matched to skis by "For AS-XX-XX." in the skins' specification, and approved along with them. Admin ›
  Connections lists skis that don't have any.
- Once gear is approved, renters whose frequent flyer checks don't outlast the rental are told, on the site and in the
  approval email, to bring checks for the deposit. The requester's checks are the ones that count, even when the gear is
  for somebody else.
- Admin shows how much of the gear is reserved each day of the season (`SEASON_START` and `SEASON_END`). Approvals that
  weren't made here count too, and are marked "Manual".
- The gear database lists approvals 50 at a time, sorted by start date alone. Past the first page, some that start on the
  same day can be repeated while others are left out. The server fills in its own by looking up the renters. If others
  are still missing, it won't approve or swap gear, since it can't tell what's free. Sorting by ID as well in the gear
  database would fix this for good.
- The gear database can't edit approvals, so changing gear creates a new approval and then deletes the old one. If the
  deletion fails, it's retried every 30 minutes.
- Each approval's note ends in a reference like `[R12-1a2b3c4d]`, which is how the server recognizes its own approvals.
  It never deletes any others.
