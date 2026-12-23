# redBook

redBook is the redbtn CRM: clients, contacts, notes, and interactions, org
scoped. It is live at https://book.redbtn.io.

## Deploy source of truth

GitHub `main` on `redbtn-io/redbook` is the deploy source of truth, full stop.

- The redRun workspace `redbook` (id `6a7dd8ab61ada2d0fbc4afb9`) runs in git
  source mode from `redbtn-io/redbook` branch `main` with autoDeploy on and a
  GitHub webhook registered. A push to `main` is what ships.
- Do not push files into the workspace out of band (no MCP workspace file
  updates as a deploy path). Workspace files that diverge from git get
  reverted by the next git sync, and real work has been lost that way in this
  estate before. If you find workspace state that is not in git, reconcile it
  into git first, then let the normal deploy carry it.
- Local clones are working copies only. Commit and push; never treat a clone
  on any fleet host as the live source.

## Shape

- Next.js app, MongoDB database `redbook` (clients, contacts, notes,
  interactions, follow_ups collections, plus `org_pending_members`,
  `book_orgs`, and `seed_state`, the marker that an org has had its demo data).
- Pipeline stages, open stages, and nudge windows are config, read from
  `REDBOOK_PIPELINE_*` and `REDBOOK_*_NUDGE_DAYS` with defaults in
  `src/lib/pipeline.ts`. Do not hard code a stage key or a number of days.
- Schema changes to existing records run from `src/lib/migrations.ts` at boot.
  They have to be safe to run twice, and safe beside the previous container,
  which is still serving while a new one starts.
- Tenancy is `@redbtn/redorg` consumed as a library against the SHARED
  redOrg directory (database `redorg`, `REDORG_MONGODB_URI`), the same
  directory redSocial reads.
- The access boundary is the BOOK. An org owns one or more books. redOrg's
  item register (`app: "book"`) holds which books exist, whether each is
  private or open to its org, and who has been given access; ask it, never
  derive access here. Every CRM row carries `orgId` and `bookId`. An org's
  first book has the org's own id, so old links, cookies, and `x-org` headers
  still work. Get filters and stamps from `src/lib/authz.ts`.
- Books are private by default. `REDBOOK_MULTIPLE_BOOKS=true` lets people
  start a second book in an org. Leave it off while a release from before
  book ids could still be rolled back to: that code would show the second
  book's rows in the first.
- Orgs whose first book redBook manages are marked in `book_orgs`; only those
  get seeded starter data. The `org_` prefixed
  collections inside the `redbook` database are a frozen snapshot of the
  pre-integration silo (kept for restore) and are not read or written.
- Auth is redbtn accounts SSO (the shared `red_session` cookie) via
  `@redbtn/redauth`.
- Member emails that do not resolve to a directory user yet are parked
  in `org_pending_members` and convert to real memberships on first
  sign-in with that email. The members surface lives at `/members`, with
  API routes under `/api/orgs/[orgId]/members`.

## House rules

- No secrets in the repo, in commits, or in this file. Runtime configuration
  lives in the redRun workspace environment.
- Plain English in docs and commit messages, commas over dashes.
