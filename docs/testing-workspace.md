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
- `TESTING_DB_HOST` – the host inside `DIRECT_URL`, typed on its own. The site refuses to start when they differ.
- `PRODUCTION_DB_HOST` – optional; the site refuses to start when this is its own database
- `PRODUCTION_APP_URL` – where Return to Production leads
- `TESTING_HANDOFF_SECRET`; `AUTH_SECRET` and `CRON_SECRET`, both different from production
- `TALLY_SYNC_ENABLED`, `TALLY_DAYBOOK_SYNC_ENABLED`, `TALLY_SALES_SYNC_ENABLED` = `true`; `TALLY_EXPECTED_DB_HOST` = host inside `DATABASE_URL`
- `SCHEME_PLANNING_ENABLED`, `PARTY_PLANNING_ENABLED` = `true`
- Build command: `npx prisma migrate deploy && npm run build`, so each deployment brings the testing database up to date.
  Production's migrations stay a separate step.

Keep the testing project's function region next to its database, and both where production has them: building the
company makes many small database calls, and distance multiplies them.

Until `main` contains this feature, production has no menu entry. `npm run testing:open` opens the testing site instead:
it asks for the address and the shared secret and makes the same one-time note.

`vercel.json` skips `staging` in the production project and `main` in the testing project.

## How the copies stay apart

- Before the first connection the site compares `DATABASE_URL` and `DIRECT_URL` with `TESTING_DB_HOST`.
- Every testing operation also needs the mark `testing.identity` in the database. It is written once, by the first
  visit, and only into a database without users and dealers, so an existing database can never receive it.
- The menu entry sends a signed note that lasts two minutes and works once. It carries no name or password.
- Every page and API of the testing site needs the owner's session. There is no password sign-in.
- The office connector's addresses answer 404 on the testing site. The simulator calls the connector's functions inside
  the server and opens no network connection.

## The dummy company

`src/features/testing/company` builds it in steps, one request each, through the app's own planning, approval, Daily
Work and Tally functions. `clock.server.ts` runs a step at a past moment and moves the times the database wrote itself.
The word `default` always gives the same company, with its dates moved to the day of the reset.

`targets.ts` and `company.ts` hold the people, dealers, products and figures. A new feature gets its data by adding a step to
`steps.server.ts`; it appears after the next reset. Deploying never changes existing test data.

## Changing the app

Develop → push to `staging` → test → approval → merge into `main` → apply production migrations → production deploys.
