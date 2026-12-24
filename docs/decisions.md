# Decisions

Departures from, and answers to, the requirements spec
(`loadsheet-generator-spec.md`). The spec is not edited; this is the record of
what was settled and why.

## §9b Q1 — how the app judges a "genuine" new attribute

**Settled: generate it, flag it, and hold the download behind a tick.**

With no live SAP connection the app cannot tell a genuine new attribute from a
typo, so "genuine" can only mean the user asserted it. The sheet is generated
and shown - flagged on screen, and commented in the `.impex` - but the download
button stays disabled until the user confirms they have checked the attribute
exists in SAP Commerce. The server enforces the same thing: packaging refuses
with `unverified.unconfirmed` unless the request carries the confirmation, so
the gate is not a UI decoration.

Considered and rejected: a warning banner alone (nothing stops a typo becoming a
zip that fails at import) and a confirmation before generating (you would be
deciding without having seen what it produces). The gate sits at the download
because that is the step immediately before the file reaches HAC.

## The repository is a view over the library, not a second store

Asked for as "a hub of existing load sheets, plus the new ones, kept
separate". Both shelves are the same table: `origin: 'seed'` is the supplied
production export, `origin: 'user'` is what has been saved from the app. One
store, because they are the same knowledge - the library the generator reads -
and two shelves, because they are different kinds of thing. A supplied record
describes a script that was run before this app existed and cannot be
regenerated: the extraction never included the files. A saved record carries
the request that produced it, so it reopens.

Saving and "it imported cleanly" were separated at the same time. Saving keeps
a sheet for reuse; only the second makes it evidence the catalogue trusts. That
keeps the §9b Q1 gate honest - otherwise saving an unrun sheet would quietly
make its unverified attribute look known and lift the confirmation the download
waits on.

Removing is an administrator's job, and the supplied export cannot be removed
at all: it is the reference the whole app reads, and an empty library re-seeds
itself on the next boot, so deleting one would only look like it worked.

## §9b Q2 — offering a used attribute to the library

**Settled: a "it imported cleanly" button on a sheet with unverified columns.**

Saving stores the generated sheet as a library record with `origin: 'user'` and
`verified: true`, which makes the attribute known: it appears in the field
picker, the resolver may use it, and it stops being flagged. Only the user can
say the import worked, so nothing is saved automatically - the button appears
after the sheet has been downloaded.

## §9b Q3 — export output destination

**Settled: generating the script is the whole job.**

An export script writes its CSV inside SAP Commerce when it is run in HAC, and
with no live connection (§7) the app cannot reach it. So the app names the
target file in the script and in the summary - which is what somebody needs in
order to find it - and collecting it is the user's step, like the upload.

Taking the CSV back afterwards was considered and left out: it would mean
reading a CSV the app did not generate, which §8 puts out of scope for v1.

## The export query mechanics are not from a WOSG script

*The first paragraph is history: once the real export scripts arrived, the
mechanics were copied from them and `export.mechanicsUnverified` was removed -
see "The export is copied from exports that have run". The second paragraph
still holds.*

The supplied extraction captured every export script's header line but not its
`setTargetFile` / `exportItems` lines, so those are written from the ImpEx
documentation. Generated exports say so in their own comments and carry an
`export.mechanicsUnverified` finding, the same treatment an unknown attribute
gets. The column list and its order *are* WOSG's. Replace
`domain/exportQuery.ts` with their wording once a real export script is to
hand.

One thing that had to be got right rather than copied: the catalog version
restriction names the catalog and version as **values**, read out of the
script's own `$catalogVersion` macro. Writing `$catalogVersion` into the query
would have looked reasonable and been nonsense - ImpEx substitutes macros
everywhere in the file, so it would paste a column definition into the middle
of the SQL. The validator refuses any export whose query contains a macro
reference.

## Mode A resolves to a specification, never to script text

The model chooses an item type and attributes from the library's own catalogue.
There is no field in its schema for a modifier, a qualifier or a header line, and
everything it returns is checked against the catalogue before a specification is
built: an item type the library does not have is refused with a question, an
attribute it does not have is flagged unverified, and a column shape the library
has never written is dropped in favour of the one the closest sheet uses. This
is §6.1 read strictly - a hallucinated modifier should have nothing to travel
through.

## The app is written for somebody who reads ImpEx but should not have to

**Corrected.** This section first said the app was written for somebody who
does *not* read ImpEx, and several things were built on that: the script folded
away behind a disclosure, a four-step HAC walkthrough, an intention to add a
first-run tutorial. It was wrong. The people using this write load sheets and
ImpEx already; what they lack is the time to write another one by hand, not the
knowledge to read it.

So the standard is: **do the work for them, and show them everything.** Never
explain their own job back to them.

What that keeps, because it serves an expert just as well:

- The generated CSV rendered as a spreadsheet. A line of commas is not
  something anybody can check by eye, however well they know ImpEx.
- The repository entries leading with a sentence of what a sheet does. That is
  for scanning 109 of them, not for explaining what a load sheet is.
- The validator findings, and the confirmation on an unverified attribute. An
  expert wants a wrong column caught before HAC does, not after.

What it reversed:

- **The script is shown, not hidden.** It is the thing they are being asked to
  trust, and it was behind a click.
- **No walkthrough after the download.** What is left says only what is
  specific to the file in the zip: the names that have to stay, the encoding
  and offset it was built for, and the tick that promotes it to evidence.
- **No first-run tutorial**, and no plainer word for `columnsOffset`,
  `INSERT_UPDATE` or a macro. Those are the vocabulary, not jargon to be
  translated away.

The look is still meant to be warm rather than austere. Warm is not the same as
simplified — it is the difference between a tool that is pleasant to spend the
afternoon in and one that assumes you have never seen a header line.

## The repository is two scrolling panes, not one long page

109 sheets rendered as one page ran to about 17,000 pixels, and opening one
near the bottom put its explanation a screen and a half above the click. The
list now scrolls inside its own pane beside a detail panel that stays put, and
the entries sit under their folder - "Akamai", "C&C Restriction", "TrueFalse" -
because that is the name the team already uses for that work. Within a folder
the repeated prefix is dropped from each name, so the title carries the part
that distinguishes it.

The list resets to the top when the search or a filter changes; leaving it
where it was put the first match half under a sticky heading.

## A localized field in two languages is two columns

WOSG writes the UK and US text of a localized attribute as two columns side by
side — `description[lang=$lang]` then `description[lang=$lang2]`, with
`$lang=en` and `$lang2=en_US`. The resolver's guard against the model returning
the same field twice was keyed on the attribute name alone, so the second
language was dropped as a duplicate: a sheet asked for in UK and US English
came out with the UK column only, and a note saying it had left out a second
copy of description. The guard now keys on the attribute *and* the shape, which
is what makes two columns two columns. `columns.duplicate` in the validator is
still the backstop if two genuinely identical columns get through.

Three things followed from it:

- The picker offers a localized field's shapes as **checkboxes**, not radios,
  because "which languages?" is a different question from "append or
  overwrite?" — the first can have more than one answer and each answer is its
  own column.
- The chosen-columns list matched preview columns to ticked fields by attribute
  name, so with two `description` columns both rows pointed at the first and
  removing either removed both. It counts position among the ticked columns
  instead.
- A shape was described as "written per language (lang2)", which does not say
  which language you are getting. It resolves the macro now — "(en_US)".
  `catalogue.macros` holds one row per distinct definition, most-used first, and
  a handful of scripts define `$lang` as `en_US`, so the first row for a name is
  the one to take.

The generator needed no change: given the right specification it already wrote
both columns, declared both macros and gave them distinct CSV headings.

## A sheet is filled in as far as the request goes, and no further

"I want to add Goldsmiths to display on site for 10 SKUs" produced a perfect
ImpEx script and a CSV containing nothing but headings. The request does not
name the SKUs — nothing can invent those — but it names the value for every one
of the ten rows, and typing `Goldsmiths_UK` ten times by hand is the work the
app exists to remove.

The resolver now fills every cell the request gives it and leaves the rest
empty, returning as many rows as the request says (one, when it does not say,
so there is a shape to copy down). The rule it must not break is unchanged: a
cell is left empty rather than guessed at, and a code, SKU or value the request
does not contain is never invented.

An empty key column is normally an error that refuses the zip, and should be —
a sheet somebody believes is finished cannot match anything without it. So the
validator distinguishes the two cases: **every** key cell empty in **every**
row is a sheet waiting to be finished, and gets a warning naming the columns
still to fill in; a row that lost its key among rows that have one is the old
error, unchanged. That is worked out from the rows themselves rather than
carried on a flag, because the rows stay editable right up to the download —
pasting the SKUs in has to end it, and deleting one has to start it.

The warning says the filled values came from what was asked for rather than
from SAP Commerce. It has to: the app cannot check that `Goldsmiths_UK` is the
site uid, only that the request asked for Goldsmiths. That is the same bargain
the unverified attributes strike — generate it, show it, mark it — and it is
better than a blank column, which hides the same guess inside somebody's head
instead.

## The repository is a folder tree, not a list

Grouping 109 sheets by their top folder still left one group of 89, and the
answer to "where is the click-and-collect sheet" was still a scroll. Each shelf
is now the tree the scripts are actually kept in, built by splitting the
record's name on ` / ` — the name *is* the path in the loadsheets folder, so no
new information was needed to draw it. Folders start closed, so the page opens
on six rows rather than 109, and each carries a count of everything beneath it.
A search opens them all and closes them again afterwards, keeping whatever the
reader had opened by hand: a match three folders down is no use behind a closed
door.

## The worked examples have to name real fields

The describe box shipped offering "Set the isEditorsPick flag to true on
Product by SKU". No such attribute exists — not in the library, not in SAP
Commerce — so the app's one worked example of its headline feature was a
request it would itself have flagged as unverified and made the user tick a
box to clear. `describeBox.test.ts` now checks every attribute named in an
example against the catalogue.

## The export is copied from exports that have run

A generated export failed in HAC with no error. The reason was not one thing,
and none of it was guesswork that could have been reasoned out: the original
extraction captured each export's header line but not the file around it, so
the mechanics were written from the ImpEx documentation. Dale then sent the
loadsheets folder itself — 107 scripts, 34 of them exports — and
`docs/wosg-loadsheets/` now holds them.

Set against a working script, five things were wrong:

- **No `$catalogVersion` in the header line.** A Product is identified by its
  code *and* its catalog version, so a header declaring only
  `code[unique=true]` cannot identify the rows the query found. An export now
  always carries it, in front of the key, as theirs do.
- **No macros, and therefore no catalog restriction in the query.** The macros
  are only emitted for columns that reference them, so the missing
  `$catalogVersion` column silently took the restriction with it and the export
  ran across every catalog version at once.
- **An `enableCodeExecution` line.** None of their 34 exports has one.
- **No blank lines.** After a header line ImpEx reads what follows as that
  header's value lines, and the export call is a quoted field like any other —
  run up against the header it can be taken for data and never execute, which
  is an export that finishes having done nothing. 31 of their 34 separate them.
- **LF line endings.** All 107 of their scripts are CRLF. The CSV alongside
  always was; the script was the odd one out.

The query itself was rewritten to the form 17 of their exports share, down to
the mixed casing (`as p` beside `AS cv`) and the mixed `{p:catalogversion}` /
`{cv.pk}` reference styles. Copied rather than tidied: it is the form that has
run against production, which beats a neater one that has not. The catalog
restriction lives in the ON clauses so the WHERE carries only what was asked
for, and all three selections the app can produce — a code list, a code
wildcard, a wildcard on another attribute — have a counterpart among them.

The target file is `products.csv` in 28 of the 34, whatever the sheet is
called. It is collected from HAC straight after the run, so it is a scratch
name; naming it after the sheet was the app's own idea.

`exportShape.test.ts` reproduces three of their exports line for line from the
app's own generator, and the three reference scripts sit beside it. That is
what a test for this is worth: not that the output matches what I believed the
documentation said, but that it matches a file that has run.

With the mechanics copied rather than inferred, `export.mechanicsUnverified`
is gone. It said "compare this against a known-good export before relying on
it", and that comparison is now a test.

## A generated script carries no PK, and no silent filter

Two decisions taken under the standing authority to judge how scripts are
written (see `CLAUDE.md`), both about what a script has to survive after it
leaves the app.

**No PKs.** WOSG's console queries match on them freely —
`{p:approvalstatus} = 8796100493403`, with "Approved" written down beside it —
and for a query typed into Staging and read once that is fine. A generated
script is run somewhere else later, where the same row has a different PK, so
it returns nothing rather than failing: the worst shape a bug can take. The
generator names things by what they are, the way the catalog restriction names
`masterProductCatalog` and `Staged`, and `export.pkInQuery` warns when a
twelve-digit number reaches a query. Twelve because their PKs are thirteen
digits and a SKU is eight, so it cannot fire on a real product code. *(That last
part was wrong - their codes run to twelve digits. See "A long number is not a
PK by its length".)*

**No filter the user did not ask for.** Several of their product queries
restrict to approved products, and it would have been easy to read that as the
house default. It is not being copied. An export that drops rows without saying
so is worse than one that returns too many: both produce a CSV that looks
complete, and only the second can be checked by looking at it. If restricting
to approved becomes something people want, it belongs on the export panel as a
visible choice with the row count changing in front of them — not in the
generator as a default nobody sees.

## The sheet knows what it is setting; you only tell it which records

Two frictions were left after the app started part-filling rows, and Dale named
both: getting the SKUs into a part-filled sheet, and the handover to HAC.

The first is the shape of most of the work. "Add Goldsmiths to display on site
for 10 SKUs" leaves the app knowing the value for every row and none of the
records. Filling that in by hand meant typing `Goldsmiths_UK` down ten rows in
a textarea. So when every row has values and no key, the rows step offers a box
for a bare list of codes and puts them in beside the values already there. A
list longer than the rows carries the values on to all of them; a list shorter
than the rows drops the extras, because a row nobody named a record for cannot
import.

The second is `NextSteps`, shown when the zip is actually taken. It began as a
four-step HAC walkthrough and was cut to three facts once it was clear the
readers import ImpEx for a living: the two file names that have to stay as they
are, the encoding and `columnsOffset` this CSV was built for, and the tick that
promotes the sheet to evidence. Every one is read back out of the generated
script rather than remembered, because a note describing a different file is
worse than none.

## The Queries tab writes FlexibleSearch, and is checked more lightly on purpose

Same architecture as the load sheet side, one deliberate difference.

The architecture: the model returns a **specification** — types, aliases,
fields, joins, conditions, ordering — and never query text. There is no field
in its schema that holds SQL. Names are checked against a catalogue parsed from
`docs/wosg-flexisearch-queries.md`, and only then does `formatFlexQuery` write
the query. A hallucinated field reaches the screen with a warning beside it
rather than reaching the console unremarked.

The difference: **a query only reads.** A wrong load sheet writes wrong data to
production; a wrong query costs an error message. So an unknown field is a
warning and the query still appears, where an unverified attribute on a load
sheet holds the download until somebody ticks a box. What is not acceptable is
a query appearing with nothing said — one that runs and returns plausible but
wrong rows is how a bad decision gets made, and how a bad load sheet gets built
from its output.

Three checks are firmer than the rest:

- **An export query selects one column, the PK.** Selecting display columns
  instead is exactly the mistake that made a generated export run and write
  nothing, so it is an error rather than a warning.
- **An alias used but never declared** is a join the model forgot; the query
  would not parse.
- **A PK in a condition** is warned about. Their console queries are full of
  them, which is fine for something typed once; a query somebody keeps and runs
  in another environment silently returns nothing.

The shape of the specification was measured, not designed. Across their 82
queries: 43 select with labels, 32 join, 32 have a WHERE, 11 order, 10 are
DISTINCT — all covered. Counts and grouping were added after the fact, because
"how many orders per store" is what people ask by reflex and the app was
answering it with a question. `COUNT(*) as 'Count'` and `GROUP BY {o:code}` are
their forms, down to the `as` that an aggregated column takes and a plain one
does not. Subselects, CASE and UNION stay out, and a request needing one still
gets a question rather than a query that half does it.

The check that earns its place there is `flex.notGrouped`. A column selected
beside a count but not grouped by returns one row per record, each counted 1 —
SQL runs it happily, and it reads exactly like an answer. That is refused
rather than warned about.

Parsing their library taught two things worth keeping. Aliases must resolve
inside the query that declares them — resolved across the file, `{o:code}`
landed on PriceRow because another query aliased something else to `o`, and a
catalogue built that way calls good fields unknown and bad ones fine. And their
queries have blank lines *inside* them, so splitting the markdown on blank
lines gave 82 fragments that each began with SELECT and carried no FROM.

## Three things the first Queries deployment got wrong

**The tab was unreadable once tapped.** `button.tab:hover` is specificity
0-1-1 and the primary `button:hover:not(:disabled)` is 0-2-1, so hovering a tab
filled it navy and left the navy text on it. On a phone a tap leaves the
element hovered, so the tab somebody is on stayed unreadable rather than
flickering. The same specificity trap had already been fixed on the repository
card and I fixed that one in place rather than looking for its siblings; it is
in `CLAUDE.md` now.

**The tabs could not all be reached on a phone.** The top bar does not wrap and
the page scrolls vertically, so a fifth tab put Accounts past the edge with no
way to get to it. The nav scrolls sideways now, and under 640px the bar tightens
and the brand name gives up its space.

**The request died as "failed to fetch".** Two changes, because the cause could
not be established from the browser: `max_tokens` came down from 8000 to 3000,
since a query specification is a few hundred tokens and the ceiling was minutes
of possible generation on a request somebody is watching; and the route now logs
its timing and its errors, so the next failure leaves an account of itself in
the Render log. The client gives up at two minutes with a sentence saying so
rather than the browser's bare TypeError.

Also fixed while looking: `flexLibrary()` read its source from `docs/` through a
path that reaches outside `dist/`. That works locally and is a file-not-found on
a deployment - exactly what `copy-assets.mjs` exists to prevent, and it now
copies the query library beside the code that reads it.

## The sites are knowledge the app had to be told

Nothing about which fascias exist, what their order numbers look like, or how a
click-and-collect order differs from a direct one is derivable from the load
sheets or the query library. The app was inferring it. `Goldsmiths_UK` went
into a Display On Site sheet because the model spelled it from the word
"Goldsmiths" — right, and unverifiable. `src/shared/sites.ts` holds it now,
with the uids taken exactly off the Website list in backoffice, and both
prompts carry it: the query writer and the load sheet drafter.

It is a typed module rather than a parsed document. The query library is parsed
because it is 82 queries that would be miserable to retype; this is eleven rows
that want to be exact, and a hand-written markdown table would be one
mis-aligned pipe away from putting orders in the wrong fascia.

**The gaps stay gaps until they are filled by somebody who knows.** Hallmark's
prefix (`gbc`) and Betteridge's (`usb`, the `ubc` was a slip) came back within
the hour, so every transactional site now has one and the test asserts that.
What is still absent is absent on purpose: the Rolex boutiques take no orders
at all, so they have no prefix to know, and the prompt says "takes no orders"
rather than "prefix not known" — an order query should leave them out rather
than include them and return nothing.

The click-and-collect rule is the one that earns its place immediately: a
click-and-collect order is numbered from the store it is collected at — `S`,
then a three or four digit store number, then the order's digits — so it does
*not* carry its site's prefix. That makes "direct orders only, no click and
collects" answerable as "the code does not begin with S", which is exactly what
the first real query asked for and the app could not have known.

## The catalog versions had to be told to it too

`src/shared/catalogs.ts` is the same idea for the catalog versions. Every
generated sheet restricts itself to one, and the only one the app had ever seen
was `masterProductCatalog` / `Staged` copied out of the scripts — it could not
have answered "the same thing but for Mayors". Each fascia has a product and a
content catalog, both Staged and Online; the Rolex boutiques have content only.

Three things are recorded rather than tidied away. The Backoffice Configuration
Catalog is kept *because* it is marked "do not use" — dropping it would let the
name be invented back in as plausible. Five un-regioned content catalogs
(`Goldsmiths_ContentCatalog` beside `Goldsmiths_UK_ContentCatalog`) sit on the
list next to the regioned ones and nobody has said which is current, so they
carry that sentence rather than a guess. And the list was read from a scrolling
table, so the prompt is told that a version it cannot see may still exist —
absence of evidence, said out loud.

## How an order says it is a click and collect

Asked where an order declares itself, the query library gave two candidates and
settled neither: `{o:deliveryType}`, which their own note calls an enum
(*"'Sales Application' and 'Delivery Type' are enum types so they need
EnumerationValue"*), and `{o:deliveryMode}`, LEFT JOINed to `DeliveryMode` in
another query. What no query recorded was which **value** meant what — one
matches `{O:deliveryType} = "8796122218587"` with no note of what that is.

Rather than guess, the app carried the fields with empty values and a query
that would settle it, and refused to write a condition on either meanwhile: a
condition on a guessed enum returns a *plausible number of wrong rows*, which
is worse than the fallback. Dale ran it; `deliveryType` has exactly two values,
`ClickAndCollect` and `Delivery`.

So that is the filter now, and it is a better one than what it replaces: it is
what the system sets rather than a naming convention that happens to hold. It
is read through `EnumerationValue` and compared on `{ev:code}`, never on the
PK, which is the same rule that stopped the guess in the first place.

The order-code shape stays recorded, demoted to what it is: a click-and-collect
order is numbered from the store it is collected at, so it does not carry its
site's prefix. Useful when reading an order number off a screen; not how to
filter for one. `deliveryMode` stays unestablished rather than being filled in
to match, because nothing has established it.

The round trip is the point. The app was able to say precisely what it did not
know, hand over the one query that would answer it, and take the answer without
anything in between having been invented.

## Polish, for the people who are in it every day

Asked who "presentable" is for, the answer was the team who use it rather than
anyone being shown it. So no landing screen and no demo story — the effort goes
where the clicks are.

On the query tab, three things were costing time:

- **The examples were only in the placeholder.** They vanished the moment
  somebody typed, which is exactly when they are useful, and they could not be
  borrowed and edited. They are chips now: click one and it fills the box and
  focuses it.
- **Ctrl/Cmd+Enter runs it.** The shortcut anybody types in a box like that.
- **The button said "Working it out…" for the better part of a minute with
  nothing moving**, which reads as a hang. It counts seconds.

And the layout split the width evenly between one text box and a query with its
findings, which left the answer in half a screen and the other half empty. The
result column is the wider one.

## The audit log is separate from the history, and says who

`generation` already records what was built, so it can be built again. The
audit log answers the other question — who did what, and when. When something
is wrong with production data the first thing anybody wants is which sheet and
whose, and a working record is not that.

Three things shape it:

**Recording never breaks the thing it records.** A failed audit write is logged
and swallowed, and `record` is called without being awaited. It is the one
place in this codebase where an error is deliberately dropped: a row is worth
having, and it is not worth somebody losing a download over. A test asserts
that a broken database still lets the action through.

**Every action gets its own shape on screen.** A download shows the file, the
item type, the fields and the row count; a refused sign-in shows why; a written
query shows what was asked and the SQL that came back. Rendering them all as one
row of JSON would mean reading none of them — the point of a log anybody
actually looks at is that the unusual thing catches the eye, which is also why
the only colour on a row is its left rule.

**The summary is written when it happens, not derived on the screen.** An event
from six months ago reads the way it did then. A screen that re-words old
events quietly rewrites history, and the detail JSON is already versioned by
being whatever was there — the panel renders what it finds and copes when a
field it expects is missing.

Admin-only is enforced on the route, not by hiding the tab, and tested both
ways: a member gets 403 and somebody with no session gets 401. The refusal
reason recorded for a bad sign-in is `unknown` for both a wrong username and a
wrong password, because that is what the person at the screen was told — the
log does not know more than they do, and the password never goes near it.

## The build page has two routes, and they are not equal

Describing a sheet and picking the fields by hand reach the same
specification, and the page presented them as two cards of equal weight — a
"in a hurry?" box above a form, which reads as an aside rather than the way in.
In practice describing it is quicker and is what most people will use, so it
now takes the weight: a rule down its edge, a badge, room to breathe, and a
divider before the manual route rather than an identical card beside it.

Still one page rather than two tabs. The steps below *are* what the
description fills in, so hiding them behind a tab would hide the result of the
first route — and everything stays adjustable afterwards, which is the point.

## A question back is a next move, not a dead end

When the model asks something — "do you mean the UK sites or the US ones?" —
it appeared as a warning box with nowhere to go. The answer belongs on the end
of the description, so the whole request stays in one place and is read afresh
next time. It now says exactly that, and a button puts the cursor at the end of
the box ready for the answer.

## The steps say how far along you are, and never lock

Each step carries a tick once it is behind you, and ticking a first field
scrolls to the columns while a resolved description scrolls to the sheet it
produced. Two things it deliberately does not do:

- **It does not lock.** The order is real — you cannot name columns before
  choosing fields — but somebody who wants to go back and change the item type
  should not have to undo four steps. A tick is guidance; a lock is an
  obstruction to a person who knows what they are doing.
- **It does not tick what nobody has done.** "Name it" and "The rows" both have
  usable defaults and were ticked from the moment the page opened, which is the
  page claiming progress on the user's behalf. Everything after "which fields"
  now waits on a field being chosen: a name and a row source are only answers to
  a sheet that exists.

And it scrolls at two moments only — the description filling the form in, and
the first field being ticked — because a page that moves under somebody who is
working is worse than one that never moves.

## Failure teaches the app, not just success

Ticking "it imported cleanly" promoted a sheet to evidence. Nothing recorded
the other outcome, which is the more useful one: success only confirms what the
app already believed, where a failure is something it did not know.

A downloaded sheet can now be reported as failing, with what SAP Commerce
actually said. The message is kept whole rather than parsed — the format varies
by error and the part worth keeping is usually the part a guess would drop.

**It lives in the History tab, not beside the download button.** That is when
you find out: you take the zip, you go to HAC, and some time later it is
rejected. A control at download time would be asking a question nobody can yet
answer.

**It travels backwards.** Building a sheet with the same fields on the same
item type now shows the failure as a finding, before the download. Matched on
the *exact* set of attributes rather than an overlap, deliberately: a sheet
sharing one field with a failure is not that failure, and a warning that fires
on everything touching `code` is one nobody reads by the second week.

This is also the first thing in the app that produces real failures to work
from. Up to now a HAC rejection reached me as a screenshot in a chat, if at
all; now it is recorded next to the sheet that caused it.

## The review: what was found by reading everything, and what was left alone

A full read of the app, looking for what would go wrong rather than what to
add. Most of what it found was the same shape: something that works every time
it is tried by hand, and fails in a way nobody sees until it happens on the
deployment.

**A handler that threw ended the process.** Express 4 does not look at what an
async handler returns. The routes were all async, so an error from the model,
or a database connection dropping, was an unhandled rejection - and Node ends
the process on one. Render restarts it, so from outside it looked like a slow
request; in fact everybody's in-flight work went with it. Every router is now
an `asyncRouter`, with one error handler that answers in JSON. The PostgreSQL
pool had the same fault from the other side: an idle connection closed by the
database is an `error` event, and an `error` event nobody listens for is
thrown.

**Every deploy signed the administrator out.** The bootstrap account was reset
on each boot "so setting the variables again gets you back in" - but on a
deployment they are always set, so every restart put the password back to the
dashboard's and ended that account's sessions. It now remembers what it last
applied. *A different value* is the way back in; the same one does nothing.
The first boot after this change, on an installation with nothing remembered,
checks whether the account already has that password before touching it.

**Going to another tab threw the sheet away.** The build page was rendered only
while its tab was in front, so looking something up in the repository
unmounted it - fields, pasted rows, description and all - and coming back
re-applied whatever had last been opened from the history. It is now kept
mounted and hidden.

**A paste with commas in it was read as comma-separated.** The delimiter was
chosen by counting, and a two-column paste of code and description has one tab
and, in any real description, more commas than that. A tab on the first line
now settles it. The same data going the other way - rows the app writes into
the paste box - is now quoted where a cell holds a tab or a line break.

**`HAVING SUM(*)` is not SQL.** A condition on a total was written over `*`
whatever the aggregate. It is now written over the selected column with that
aggregate, and refused when there is none. The query prompt also still told
the model to ask a question rather than count - left over from before counting
was supported, and contradicting the instruction two lines above it.

**Names were written into scripts and queries as they stood.** A line break in
a sheet name started a new line of the script; a double quote in an export code
ended the line's quoting; a "field" in a query specification could carry a
fragment of query. None of these needed an attacker, only a bad paste, and the
repository and the history would have carried the result to the next person.
All are refused now rather than escaped, because ImpEx has nothing to escape
with and a cleaned-up value is a guess at what was meant.

Smaller, all in the same commit: the history list no longer sends every
entry's rows; a problem repeated down every row is said twenty times and then
counted; the zip is compressed; the session is one query rather than two and
is not looked up for stylesheets; expired sessions are cleared while the
service runs, not only when it starts; a lapsed session shows the sign-in form
instead of an error beside a button; signing in no longer accepts a 25MB body.

### Left alone, and why

- **The model.** Both describe boxes call `claude-opus-5`. `claude-opus-5-5`
  is the current one and costs less, but it is not a drop-in: its default
  effort is lower and thinking cannot be turned off. With no key in the
  environment this was reviewed in, the change could not be tried against the
  API, and a model change that has not been tried is not an optimisation.
- **Effort.** Lowering it would shorten the wait on both describe boxes. That
  is a trade against how well a vague request is read, and it wants measuring
  on real requests rather than deciding by eye.
- **Whose address the audit records.** It takes the first entry of
  `X-Forwarded-For`, which a caller can set. The correct entry depends on how
  many proxies sit in front of the service on Render, which cannot be seen
  from here. For the same reason there is no sign-in limit per address alone:
  if that address turned out to be shared, forty bad guesses would lock
  everybody out.
- **Ordering a query by its count.** "Stores by number of orders, most first"
  cannot be expressed: `orderBy` names a column. It is an addition to what the
  model returns, not a fix.

## The deploy branch is written down, not left to the dashboard

Work moved from the branch the app was built on to `main`. With no `branch:` on
the service, Render deploys from whatever branch the Blueprint is linked to,
which is a dashboard setting nobody reading the repository can see, and Render's
documentation does not say whether a branch changed on the service by hand
survives the next Blueprint sync. So `render.yaml` names `main`. That only takes
hold once the Blueprint itself reads from `main`, because a Blueprint reads
`render.yaml` from its own branch.

That second half could not be done. Render documents no way to change a
Blueprint's branch, its forum reports the branch sticking, and a second
Blueprint on `main` would create a second service and database beside the
first. So the old branch is fast-forwarded to `main` whenever `render.yaml`
changes, and the Blueprint reads the same file `main` has. It is a step
somebody has to remember, which is why it is in `CLAUDE.md`. The alternative,
never syncing the Blueprint, would have left every later change to
`render.yaml` to be made by hand in the dashboard.

Dale later deleted the old branch, wanting one branch rather than two to keep
in step. The service builds `main` either way, so nothing that deploys depends
on it. What the Blueprint does with a branch that is gone is not documented, so
the fallback is written in `CLAUDE.md`: a change to `render.yaml` is mentioned
to him and made by hand in the dashboard if the sync does not apply it, and the
branch can be recreated from its last commit, which is in `main`'s history.

The service itself builds `main`, and that was settled by what it served rather
than by what it reported. Render records each deploy on GitHub against the
Blueprint's branch and that branch's latest commit, whatever it actually built:
a commit pushed to `main` alone was recorded as a deploy of the old branch at
its older commit, while the site served exactly the assets a local build of the
new commit produces. For a while that record was read as the service ignoring
its branch setting. It was not.

## On a phone the tabs get a row of their own

The top bar put the logo, the tabs and the name with "sign out" on one line,
and on a phone that left room for two and a half tabs: "Repository" arrived as
"Re" and the bar looked broken rather than scrollable. Under 640px the tabs now
have the full width on a second row, and the edge with more tabs beyond it
fades, so a cut-off tab reads as "swipe for more". A tab chosen from past the
edge, or switched to by opening a sheet from the history, is brought fully into
view. The bar is taller for it - about 95px against 50 - which was judged a
fair price for navigation that can be read. *(Later widened beyond phones: see
"Changing your own password".)*

Checking it turned up a worse fault on the same screen. The build page laid out
591px wide on a 412px phone, because the one-column grid was `1fr`, which will
not go narrower than the longest unbreakable thing inside it, and
`clickAndCollectAvailableOnSite` is one word. Every collapsing grid is now
`minmax(0, 1fr)`, a field row wraps its attribute and badges onto a second line,
and the account row's actions wrap. Every tab was then measured at 360px and
412px with nothing wider than the screen.

The describe box also said "Nothing is generated until you have seen it" twice,
once in the card's lead and again beside the button. The lead keeps it.

## Changing your own password

Asked for by Dale. Until now a password could be replaced only at the first
sign-in with one an administrator had handed out; after that the only way was
to ask an administrator to reset it and go through the first sign-in again.

**A link beside "sign out", and a dialog rather than a page.** It is done once
in a while, from wherever somebody happens to be, and the sheet they were
building should still be underneath when it closes - the same reason the build
page stays mounted. The browser's own dialog element, because it keeps the
focus inside, closes on Escape and gives the focus back without any of that
being written here.

**It asks for the current password again, and a wrong one is counted.** A
session is not proof enough on its own: a laptop left unlocked would otherwise
be the means of locking its owner out. The route existed already, for the first
sign-in, and took any number of guesses - so a session somebody had got hold of
was an unlimited number of tries at the password itself. Wrong guesses now
count with the sign-in failures and are stopped by the same limit, and each is
written to the audit log as its own kind of event, for the reason refused
sign-ins are.

**A wrong current password is a 400, not a 401.** To the page a 401 means the
session has gone; see `CLAUDE.md`.

**The same password again is refused.** Accepting it meant somebody could keep
the password an administrator had given them by "changing" it to itself at the
first sign-in, while the app recorded that they had chosen their own.

**Changing it signs the account out everywhere else, and says so.** The server
already did that. The dialog now tells the person, because being signed out on
another machine with nothing said reads as a fault.

**The rule is said beside the field, from the source the server uses.**
`src/shared/passwordRules.ts` holds the minimum length and the sentence, so the
hint under "New password" cannot drift from what is enforced.

Two things changed around it. The extra link made the bar wider than a window
snapped to half a laptop screen, so the tabs now take a row of their own at the
width the page's columns already collapse at, not only on a phone; and the name
is what gives way when the bar is tight, never a tab or a link - measured from
320px to 1920px for an administrator and for a member with a long name. And on
a phone the dialog sits at the top of the screen rather than the middle, so its
buttons are not under the keyboard. That last one is reasoned from the layout,
not measured: a test browser has no on-screen keyboard to raise.

## A matched script lends its layout, not its columns

Found by rebuilding every one of the 107 real scripts through the generator and
comparing. A sheet for one Product field on its own came out with columns
nobody had chosen: for `clickAndCollectRestricted`, the header closed
`;$unit;$catalogVersion;$approved`, with
`$approved=approvalstatus(code)[default='unapproved']` declared above it and
not a word among the findings. A blank cell under a column with a default
writes the default. Imported as it stood, that sheet would have set every
product in it to unapproved.

The cause was a rule that looked like the house style and was not. The
generator copies the closing run of macro columns from the closest script, on
the reasoning that `$catalogVersion` closes every Product sheet. One field
alone is often closest to a master product load sheet, which contains nearly
every field and closes with `$unit` and `$approved` because its products are
new. That is exactly the borrowing `CLAUDE.md` warns against - copying
something across from a different context because it is the only example to
hand - and it had been written into the generator itself.

Thirteen of the sixty Product fields the picker offers did this on their own:
twelve from a master sheet, and one from WOSG's own sheet for that very field.

**The rule now.** What identifies the record always comes along: anything
marked unique, and any catalog version whether or not the script that declared
it marked it. Everything else in the closing run writes to the record, and is
copied only when the request is the same job as the matched script - the same
fields, no more and no fewer. So asking for "exclude from free text search" and
nothing else still gives WOSG's own sheet for it, category column and all, and
ticking every field of a master sheet still gives a master sheet. One field
more or fewer and the extra columns stay behind.

Measured afterwards: the round trip reproduces the same 56 scripts as before,
the four click-and-collect restriction imports no longer differ in their
columns, byte-identical header lines went from 82 to 88 of 130 blocks, and of
the sixty single-field sheets only the one that is WOSG's own still carries a
column beyond the key and the catalog version.

**What this leaves open.** `$supercategories`, `$unit` and `$approved` cannot
be chosen at all: the picker lists fields, and these are macro columns. So a
master product load sheet can be reproduced only by ticking every field of one,
and a sheet that adds products to a category cannot be built. Whether those are
wanted is a question for Dale, not something to decide from here.

Not established: what HAC does with such a sheet was reasoned from how ImpEx
treats a default, not run. No generated sheet has been imported yet.

`/healthz` now says which commit is running. This change touches only the
server, so the page's files keep their names and there was nothing else to see
from outside that it had gone live.

## What a spreadsheet does to a code on the way in

Measured by pasting damaged rows through the real code: every one of them went
into the CSV as it stood, with no finding and a zip offered. Two are now dealt
with, differently, because they are different kinds of damage.

**Spaces on the ends of a cell come off, and the page says how many.** An
ordinary space, the non-breaking one web pages and some exports leave, the
zero-width one nobody can see. None is ever part of a code, and ImpEx matches
the key exactly: `"17331268 "` finds nothing, and under INSERT_UPDATE a key
that finds nothing is a record to create. This is cleaning, which the app is
otherwise wary of, and it is allowed here for the reason the pasted heading row
is dropped: it can only be right, and it is reported rather than done quietly.
The validator still refuses a key with a space on it, for rows that arrive some
other way than the page.

**A number shortened to `1.73313E+07` is refused, not repaired.** A narrow
column shows a long number that way and copying copies what is shown, so the
digits are gone - there is nothing to clean it back to. On a key it stops the
zip; in any other column it is a warning, since a value that has lost its
digits is still worth a look.

**Not caught, on purpose, until the shape of a code is known.** A leading zero
a spreadsheet has dropped, and a heading row worded differently from the
columns, both come down to "this does not look like the other codes" - and
that needs to be told what a WOSG code looks like. Dale's own stock query has
twelve-digit codes beside the eight-digit ones, so "eight digits" would have
been a guess. Asked, not assumed.

## An export only restricts by catalog version where there is one

Every export was given a `$catalogVersion` column and a query joined to
`CatalogVersion` and `Catalog`, because that is what identifies a Product and
what the export that failed in HAC had been missing. Applied to everything, it
was wrong for most of the types the app offers: an export of orders asked for
`{o:catalogversion}`, an attribute an Order does not have, in the header and
again in the query.

Whether a type has a catalog version is read from the library, like everything
else: it does if any of WOSG's scripts for it names one. That is Product,
VariantProduct, Category and Media. For the rest the export is what theirs is -
`select {o.pk} from {Order as o}` under a header with no catalog version.

Found by the same round trip as the fault before it. Their two facet exports
now differ from the generated ones only in wording.

Not established: a type that does have a catalog version in SAP Commerce, but
whose scripts here never mention it, would be exported across Staged and Online
together. None of the thirteen types without one looks like that, but it is
judged from their scripts, not from the type system.

## A long number is not a PK by its length

The warning that a query matches on a PK went by length: twelve digits or more.
It rested on a belief written into this record - their PKs are thirteen digits
and a SKU is eight - and the second half was never checked. Dale's own stock
query lists codes like `408100178490` in `{p:code} in (...)`, so the app called
his product codes PKs, on the Queries tab and in an export by a list of codes.

It now goes by the field as well. A number matched against `code` is a code. A
number matched against a field the load sheets know as a plain value is an EAN
or the like. What is left - a field that points at another record, or one the
app knows nothing about - still warns, which is where their real PKs are:
`{p:approvalstatus} = 8796100493403`. In an export the check only applies when
the rows are picked on some other attribute; a list or a pattern of codes is
matched against `code` by construction.

The same second opinion mends a quieter fault. "Known" on the Queries tab meant
"WOSG have queried it", which is twelve fields on Product, while their load
sheets load sixty-two - so a field the app itself writes load sheets for was
reported as one they had never used, and three types it writes load sheets for
were not types at all. Both libraries are asked now. A field written with its
language, `name[en]`, is read as the field it is.

And a condition with nothing in it is said: `IN ()` is refused, because the
console will not run it, and a comparison with an empty value warns. Their own
saved queries leave gaps of that kind to paste a list into, so the gap is
legitimate; passing it without a word was not.

## What the model is shown about joins was mostly mislabelled

The query writer copies its joins from a list parsed out of Dale's saved
queries. Measured, that list was wrong in three ways.

**Every join was filed under the query's first type.** Most of their order
reports start `FROM { ORDERENTRY AS OE` and join everything else to the order,
so `JOIN ORDERSTATUS AS OS ON {O:STATUS}={OS:PK}` went down as "ORDERENTRY to
ORDERSTATUS". Of 106 entries, 58 named a pair the condition was not about. A
join is now named from its own condition, and one whose condition says nothing
about what it joins to is left out rather than guessed.

**A type was anything followed by AS.** `END AS total` in a select list made
END a type, twice. Types are read only from inside `FROM { }`, where they are
declared.

**The list was cut at forty**, of each: forty of fifty-nine types, forty of the
joins. What was left out is what nobody remembers how to write. All of it is
shown now; the text is cached, so the length is paid for once.

Keyed by pair alone, the corrected list lost something the wrong one had kept
by accident: an order joins an address two ways, delivery and payment, and
they had survived only because they were filed under different first types. A
join is therefore the pair and what its condition is about, with aliases read
as the types they stand for. That gives 83 joins over 57 types.

The model is also shown the fields the load sheets load, for the reason the
checks are: twelve Product fields have been queried and sixty-two are known.

Not established: none of this has been tried against the model. There is no
key in the environment it was written in, so what is tested is what the model
is given, not what it then writes.

## "This or that", as a label rather than a list inside a list

The query writer could only AND its conditions. Counting Dale's saved queries
showed six that use OR, and more usefully showed what happens without care:
two of them mix AND and OR with no brackets - cancellations between two dates
for either of two reasons, and orders between two dates for either of two US
stores - and so return every row for the second alternative whatever the dates
say. So alternatives are supported, and they are always bracketed.

**How the model says it.** Each condition can carry a label, `either`.
Conditions sharing a label are alternatives, written together in brackets and
ORed; everything else is ANDed around them. The obvious shape - a list of
alternatives inside a condition - was not used, for three reasons. What the
model returns is held to a schema the API compiles, and it refuses one that
compiles too large without saying where the line is; a label adds one field
where a nested list would have added an object and three more optional fields
in two places. A flat row means every existing check walks an alternative like
any other condition, with nothing new to forget. And the API's own guidance for
anything tree-shaped is a flat list in which each item names its group.

The label is used only to group. It is never written into the query, so there
is nothing in it to escape.

Where the alternatives are values of one field - Mayors or Watches Of
Switzerland US - the prompt asks for a single IN instead, which the
specification already carried and which reads more plainly.

**Not established.** This changes the schema the model is held to, and there is
no key in the environment it was written in. The schema was checked against the
API's published rules and grew by one field, but the first real request after
it deploys is the test. If the Queries tab answers every request with an error
about the schema, this commit is the one to revert.
