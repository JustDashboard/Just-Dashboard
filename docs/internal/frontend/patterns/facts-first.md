# Identity and facts first

A page opens on what it is about and then its facts (D2).

The identity line says what the page is about (D1). Under it stands what the page is opened for: the
readings, the list, the table. Nothing draws what is connected to what. On 13 Dec 2026 the operator
settled *No illustrations* (issue #721): every diagram of boxes joined by lines goes, and two stay,
the project Overview's chain (`components/deploy/project-wiring.tsx`) and the sign-in card's art
(`components/onboarding/product-orbit.tsx`). A page about a thing with a face (a deployed site) may
show the thing itself.

## Where a picture's facts go

A diagram usually repeated a list under it. Where it said something nothing else on the page did,
say it where it is read:

| The diagram said | Say it as |
| --- | --- |
| Where requests reach, how a thing is reached | a sentence under the section's title ("Requests reach web-live", "`app.example.com` · forwarded through 127.0.0.1:41022 to :3000") |
| What it keeps, mounts or takes | a clause on each row ("mounted at /data in web"), or a list of rows (a backup job's *What it takes*) |
| What reads it, what it needs, what it gives | a short list of rows, each a mark, a name and one line (a database's *Read by*, a process's *Above it* and *Below and around it*, `Neighbours`) |
| What a setting decides | one line under the section's title, read from the draft (General's automatic deployment) |
| A chain of fixed hops | a ruled list, one row a hop (Configuration's `StackFacts`) |
| Who is left out | one line under the list ("Not copied: api-production") |

The row keeps its mark (`WireMark`, `WireHost`, a `ProductLogo`): a mark is not a diagram. The
words keep D14: few, no paragraph under a title.

## The rules

1. **Not a row of bare figures first.** A reading is a sentence or a `ReadingLine` (D4).
2. **It waits at its loaded shape.** A line that lands with its read holds a line's height while it
   loads, and a list holds its rows ([`page-holds-still.md`](page-holds-still.md)).
3. **Once.** A fact said in a list is not said again in a sentence above it.

## Held by

The page specs assert `[data-slot=wire-flow]` has a count of 0 and read the words that replaced it.
Whether a page needs a sentence is a review question.

## Related

[`identity-line.md`](identity-line.md), [`readings-in-words.md`](readings-in-words.md),
[`../components/wiring.md`](../components/wiring.md) (the marks, and the chain that stays),
[`../recipes/reading-page.md`](../recipes/reading-page.md).
