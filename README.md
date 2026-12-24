# WOSG Load Sheet Generator

Generates SAP Commerce (Hybris) ImpEx load sheets - the `.impex` script and its
matching CSV, zipped - for the recurring import scenarios WOSG runs, plus the
export-direction scripts. Uploading the zip into HAC stays a manual step.

Built to `docs/loadsheet-generator-spec.md`. The knowledge it works from is the
December-21 production export of 329 files, extracted to 109 script definitions
in `src/server/library/loadsheet-extraction-raw.json` and digested for humans in
`docs/load-sheet-template-library.md`.

## Where things are

```
src/shared/      types and pure functions both halves use, browser included
  impex.ts       reading and writing ImpEx column expressions
  library.ts     what a library record is
  spec.ts        the specification object both input modes produce
  fieldTypes.ts  what kind of value a column expects
  csv.ts         CSV reading and writing
  paste.ts       lining pasted rows up with the columns
src/server/
  auth/          passwords, and who is allowed through
  library/       the supplied extraction, and turning it into library records
  domain/        catalogue, template matching, house style, resolve, generate,
                 validate, export queries, package
  services/      the library store, and one request to one load sheet
  routes/        the HTTP API
  db/            schema, migrations, seeding
  integrations/  the model that turns a description into a specification
src/web/         signing in, the field picker (Mode B), the describe box (Mode A),
                 export selection, the query writer, the repository, history,
                 accounts
PROJECT_BRIEF.md the non-technical summary: the problem, the steps, the numbers
docs/
  loadsheet-generator-spec.md        what was asked for
  load-sheet-template-library.md     the house conventions, written up
  wosg-loadsheets/                   the 107 scripts WOSG have run - the reference
  wosg-flexisearch-queries.md        WOSG's own backoffice queries, for reference
  decisions.md                       every deliberate departure, and why
```

## The shape of it

    specification object -> resolve -> write .impex + CSV -> validate -> package

Both input modes produce a specification object and nothing else. The field
picker builds one from ticked fields; the natural-language mode resolves a
sentence into one - and its result lands in the field picker rather than going
straight to a download, so it can be checked and changed. Neither writes ImpEx
text: that happens once, in `domain/generate.ts`, from a specification whose
columns have been checked against the library. An attribute the library does not
have still generates, but it is marked unverified on screen, commented in the
script, and the download waits on an explicit confirmation.

Templates are reference knowledge, not output. Every sheet is composed on the
fly; the app never hands back a stored file. A sheet carries the fields that
were chosen and what identifies the record, and nothing else - the closest of
WOSG's scripts lends its CSV layout and offset, not its other columns, unless
the request is that script's own job.

An export carries a FlexibleSearch query, which finds the rows the column list
then writes out. Both, and the two lines that wrap them, are copied from the
34 export scripts in `docs/wosg-loadsheets/` rather than written from the ImpEx
documentation - `exportShape.test.ts` reproduces three of them line for line
from the generator.

A generated script never carries a PK or a filter nobody asked for: PKs
identify different rows in different environments, and an export that silently
drops rows produces a CSV that looks complete either way. See `CLAUDE.md` for
how these calls are made.

## What the app knows

Three bodies of knowledge, all of them WOSG's rather than invented:

- `src/server/library/loadsheet-extraction-raw.json` and
  `docs/wosg-loadsheets/` - the 107 scripts the team has run, which is where
  every column shape, CSV layout and `columnsOffset` comes from.
- `docs/wosg-flexisearch-queries.md` - 82 backoffice queries, parsed into the
  types, fields and joins the query writer works from.
- `src/shared/sites.ts` and `src/shared/catalogs.ts` - the fascias, their uids,
  their order-number prefixes, the click-and-collect rule, and every catalog
  with the versions it has. These had to be told to the app; they are not
  derivable from either of the others. Where a value is unknown it is absent
  and says so.

## Writing a query

The **Write a query** tab turns "all orders from the last week with the order
number and date" into FlexibleSearch. It works the same way as the
natural-language load sheet mode: the model returns a specification - types,
fields, joins, conditions - which is checked against a catalogue parsed from
`docs/wosg-flexisearch-queries.md`, and against the fields the load sheets know,
before any SQL is written.

It handles counts and grouping - "how many orders per store last week" - and
alternatives ("this or that", always written in brackets) as well as ordinary
selects, joins and conditions. Subselects, CASE and UNION are out of
scope and it says so rather than half-answering.

It only reads, so the checks are lighter than a load sheet's: an unknown field
warns and the query still appears. Three things are firmer - an export query
must select the PK and nothing else, an undeclared alias is an error, and a PK
written into a condition is flagged because it means a different row in every
environment.

## The repository

One store, two shelves. **Already run against production** is the scripts WOSG
had before this app - the extraction captured each one's header line, CSV
parameters and the CSV's heading row, but never the file, so those entries
describe rather than reopen. **Made here** is what has been saved since: those
carry the request that made them, so they open straight back into the picker
and download again.

Each shelf is a folder tree, built from the path in the record's name, so it
mirrors the loadsheets folder the scripts are kept in. Folders start closed and
carry a count; a search opens them all, because a match several folders down is
no use behind a closed door.

Saving puts a sheet on the shelf. Saying it *imported cleanly* additionally
makes it evidence: only then does it join the catalogue, and only then does an
attribute it carries stop being flagged as unverified.

The opposite is recorded too. A downloaded sheet can be reported as failing
from the History tab, with what SAP Commerce said, and anybody building a sheet
with the same fields on the same item type is shown that before they download
it - the one thing in the app that travels backwards.

## Running it

```
npm install --legacy-peer-deps
npm run seed          # creates the SQLite database and loads the 109 records
npm run dev           # the API on :3000 (it seeds itself on first boot)
npm run dev:web       # the UI on :5173, proxying /api to :3000
npm test
npm run build         # server to dist/, UI to dist-web/, then `npm start`
```

Defaults to SQLite at `data/loadsheets.db`. Set `DB_DRIVER=postgres` and
`DATABASE_URL` for a real database. `ANTHROPIC_API_KEY` switches on the
natural-language mode; it is read from the environment and never committed.

Everything behind `/api` needs a session, so set
`BOOTSTRAP_ADMIN_USERNAME` and `BOOTSTRAP_ADMIN_PASSWORD` to get the first
account - a database with nobody in it cannot be signed in to. Giving that
account a *new* password there resets it, which is the way back in when the
only administrator is locked out; the same values arriving again on a restart
change nothing, so a deploy does not sign the administrator out or undo a
password they changed in the app. Add everyone else in the app, under Accounts.
Anybody signed in can change their own password from the bar: it asks for the
current one again, and signs that account out everywhere else.
Running the built service over plain http locally also needs
`SESSION_COOKIE_SECURE=false`.

## Deploying

`render.yaml` is a Render blueprint: New -> Blueprint -> this repository, linked
to `main`. It creates the Postgres database and the web service and prompts for
the administrator username and password, which are the only two values you must
set. The service deploys from `main`, named in the blueprint. The existing
Blueprint was linked to the branch the app was built on, which has since been
deleted, so a change to `render.yaml` may also have to be made by hand in the
service's settings - see `CLAUDE.md`. Without `DB_DRIVER=postgres` the app falls
back to SQLite on the local disk, which Render wipes on every deploy - the
library re-seeds itself, but anything added since is gone.

## When something goes wrong

A request that fails is answered as JSON with a sentence the screen can show,
and the server carries on: every router is an `asyncRouter()` (`http.ts`), so a
handler that throws fails its own request rather than ending the process. The
two calls to Claude share one client (`integrations/client.ts`) with a ceiling
on how long somebody waits, and a failure there is said as what it was - a
refused key, a busy service, an answer cut off for length - because each wants
a different next move.

Every response carries a content security policy and cannot be framed. The
built assets are named after their contents and cached for good; the page that
points at them is not cached at all.

## After the download

The download is followed by what is true about the file you are holding: the
two names that have to stay as they are, the encoding and `columnsOffset` the
CSV was built for, and the tick that promotes the sheet to evidence. Read back
out of the generated script rather than written from an example.

It is deliberately not a walkthrough. The people using this import ImpEx for a
living - see `CLAUDE.md` for what that rules in and out.

## Audit

An administrator-only tab recording every action: load sheets described and
downloaded, saves and removals, queries written, sign-ins and the ones refused,
password changes and the ones refused, and every change to an account. Each kind is presented in its own shape rather
than as a row of JSON, grouped by day, filterable by action and by person.

It is separate from the history, which records what was built so it can be
built again. This one answers who did it. Recording never breaks the action it
records: a failed write is logged and swallowed.

## Keeping the documents current

`README.md`, `CLAUDE.md` and `docs/decisions.md` are updated in the same commit
as the change they describe, never afterwards. See the top of `CLAUDE.md` for
which belongs where.

## Before you say it works

- `npm run build` - typechecks both halves; the tests are left out of `dist/`
- `npx vitest run`
- For anything a user touches, actually drive it rather than trusting a
  typecheck. Report what you verified and what you did not.
