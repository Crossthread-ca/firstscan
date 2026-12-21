# Contributing

Bug reports, missing language features and new ideas are all welcome. The most useful bug report is a
piece of Structured Text that behaves differently in TwinCAT than in FirstScan, with what TwinCAT does.

## Working on the code

```sh
npm install
npm run dev          # playground on http://localhost:5190
npm test             # unit tests (fast: run them often)
npm run typecheck
```

Before opening a pull request, `npm test` and `npm run typecheck` must pass.

A click-through test of the playground runs in a headless browser. It needs the dev server running and
a Chrome or Chromium:

```sh
CHROME_PATH=/path/to/chrome npm run e2e /tmp/firstscan-shots
```

The same for the editor on a folder (`firstscan ide`), which needs no dev server:

```sh
npm run build:cli && npm run build:ide
CHROME_PATH=/path/to/chrome node scripts/e2e-ide.mjs /tmp/firstscan-shots
```

To test the parser and compiler against real TwinCAT projects, fetch the corpus (public repositories,
not part of this one) and run the tally scripts:

```sh
scripts/fetch-corpus.sh
npx tsx scripts/corpus-parse.ts corpus      # how many objects parse
npx tsx scripts/corpus-compile.ts corpus    # compile whole projects, list the most common errors
npx tsx scripts/corpus-missing.ts corpus    # the names projects use that FirstScan does not know
npx tsx scripts/corpus-save.ts corpus       # save an edit into every declaration and body of every file
npx tsx scripts/corpus-save-fuzz.ts corpus  # save random edits: refused, or every character kept
```

`corpus-compile` and `corpus-missing` are the best guide to what to build next: they show which missing features and
library blocks real code runs into most.

## Ground rules

- **Behave like TwinCAT.** When in doubt about what a construct does, find out what TwinCAT does and
  write a test for it. Where FirstScan differs on purpose, the README says so.
- **Never lose somebody's code.** What writes into TwinCAT files (`src/engine/tcsave.ts`, `tcsplit.ts`,
  `src/ide/`) refuses rather than guesses. A change there has to pass both `corpus-save` scripts.
- **Every change to the engine comes with a test** in `tests/`.
- **Every example must work.** An example with a machine has to reach all of its goals in
  `tests/examples.test.ts`.
- **Messages are written for people.** An error says what is wrong and how to fix it, in plain words.
  "Cannot convert REAL to INT. Use REAL_TO_INT(…) to round it" is the standard to match.
- **Library code is written in Structured Text** where possible (`src/engine/prelude.ts`,
  `src/engine/libs/`), so it runs through the same engine as everything else.
- **Library blocks are our own.** Take the interface (names, order, types, defaults) from Beckhoff's
  public documentation and write the rest yourself. No Beckhoff code or text goes into this
  repository.
- After changing an example, run `npx tsx scripts/make-samples.ts` to refresh `samples/`.

## Adding a library function

The blocks nearly every program uses (timers, counters, string functions) are always there: simple
functions in `src/engine/builtins.ts`, function blocks in `src/engine/prelude.ts` as Structured Text.
Everything else goes in a library in `src/engine/libs/`, which is only compiled into the projects that
use it; [docs/LIBRARIES.md](docs/LIBRARIES.md) says how. Add a test that pins the behaviour, including
the edge cases (zero, negative, overflow), and add the block to the list in that document.

## Adding a machine

A machine is a model plus a view in `src/scenes/`. The model holds the physics and must run without a
browser; the view draws it. Declare the inputs and outputs as an I/O list, write an example program that
solves it, and add a test that runs the two together until every goal is reached.
