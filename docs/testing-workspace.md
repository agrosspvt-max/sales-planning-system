# Testing Workspace

A second, private copy of the site with a dummy company in its own database. It runs the same code as production;
`APP_ENV=testing` on the testing project turns the testing parts on. Without that setting none of them exist.

| | Production | Testing |
|---|---|---|
| Branch | `main` | `staging` |
| Vercel project | existing | separate project, production branch `staging` |
| Neon project | existing | separate project `sales-planning-testing` |
| Sign-in | user name and password | only from the owner's profile menu in production |

## Settings

Production project:

- `TESTING_WORKSPACE_URL` – address of the testing site. Without it the menu entry does not appear.
- `TESTING_HANDOFF_SECRET` – 32 characters or more, the same on both sites. It is the only shared value.

Testing project (Production environment of that project):

- `APP_ENV=testing`
- `DATABASE_URL`, `DIRECT_URL` – pooled and direct address of the **testing** Neon project
- `TESTING_DB_HOST` – the host inside `DIRECT_URL`, typed on its own
- `TESTING_DB_NAME` – the name of the testing database
- `PRODUCTION_DB_HOST` – the host of the **production** database, only the host. Needed so it can be refused.
- `TESTING_VERCEL_PROJECT_ID` – the testing project's own ID, from its general settings
- `PRODUCTION_APP_URL` – where Return to Production leads
- `TESTING_HANDOFF_SECRET`; `AUTH_SECRET` and `CRON_SECRET`, both different from production
- `TALLY_SYNC_ENABLED`, `TALLY_DAYBOOK_SYNC_ENABLED`, `TALLY_SALES_SYNC_ENABLED` = `true`; `TALLY_EXPECTED_DB_HOST` = host inside `DATABASE_URL`
- `SCHEME_PLANNING_ENABLED`, `PARTY_PLANNING_ENABLED` = `true`
- Build command: `npm run build:testing`. It checks everything first, then migrates the testing database, puts its
  mark and safeguards in place, and builds. Production's migrations stay a separate step.
- Vercel's system environment variables must be available to the build (`VERCEL_PROJECT_ID`, `VERCEL_GIT_COMMIT_REF`).

`npm run testing:check` runs the checks alone and changes nothing.

Keep the testing project's function region next to its database, and both where production has them: building the
company makes many small database calls, and distance multiplies them.

Until `main` contains this feature, production has no menu entry. `npm run testing:open` opens the testing site instead:
it asks for the address and the shared secret and makes the same one-time note.

`vercel.json` skips `staging` in the production project and `main` in the testing project.

## How the copies stay apart

`scripts/testing-build.ts` stops the build before the first change to any database unless all of this holds:

1. every setting above is there, and both addresses name the testing host and database; the production host is refused
2. on Vercel, it is the testing project and the `staging` branch
3. both addresses answer, and it is the same database behind them, with the expected name
4. that database is either empty or carries the mark `testing.identity`; a database holding anything else is refused

The site repeats 1 and 2 before its first connection, and every testing operation needs the mark again. Safeguards in
the database itself (schema `testing_workspace`) keep the mark from being changed or removed, by General Settings, by
any API or by SQL sent through the app.

- The menu entry sends a signed note that lasts two minutes and works once. It carries no name or password.
- Every page and API of the testing site needs the owner's session. There is no password sign-in.
- The office connector's addresses answer 404 on the testing site. The simulator calls the connector's functions inside
  the server and opens no network connection.

## One operation at a time

`simulator.server.ts` runs every build, reset, daily and Tally operation. It holds a lock in the database for 90 seconds
and renews it while it works, so a second tab waits or is told so, and a crashed server's lock ends by itself.

An operation works in parts. While a part runs, the database notes the former value of each row the simulator writes
(only the simulator's connections, known by their name). A part that ends badly is taken back row by row: what you
typed in the meantime stays. The part and its progress are saved together, so repeating a request never adds anything twice.

Times are written by the database for the simulator's connections only; nothing is moved afterwards. While a company
is being deleted or built, every other write is refused and the pages say so.

## The simulated Tally

An open page asks every 15 seconds whether something is due (`POST /api/testing/connector`); the simulator then reads the
current month when 15 minutes have passed, and older months when Refresh asked for them. It uses the same validation,
matching and publication as the office connector. With no page open, nothing is read until one is opened again. To read
all the time, let an outside timer call `GET /api/testing/connector` with `Authorization: Bearer <CRON_SECRET>` of the
testing site. There is no 15-minute entry in `vercel.json`: both projects share that file, and a plan that allows
only daily jobs refuses to deploy with one.

`src/features/tally/company-year.ts` holds the approved company year. Production keeps 1 April 2026 – 31 March 2027 whatever
the date is; the testing site follows the calendar.

## The dummy company

`src/features/testing/company` builds it in steps, one request each, through the app's own planning, approval, Daily
Work and Tally functions. `clock.server.ts` runs a step at a past moment, for the code and for the times the database fills in.
The word `default` always gives the same company, with its dates moved to the day of the reset.

`targets.ts` and `company.ts` hold the people, dealers, products and figures. A new feature gets its data by adding a step to
`steps.server.ts`; it appears after the next reset. Deploying never changes existing test data.

## Day by day

`continue.server.ts` lists what the company does on a day: on the first of a month the new season's and month's plans,
on some days the Recovery weeks, every day the business in Tally and the officers' work. Missed days are caught up in
order, each part once. The daily job of `vercel.json` does it for the day before, and the settings page on request.

## Changing the app

Develop → push to `staging` → test → approval → merge into `main` → apply production migrations → production deploys.
