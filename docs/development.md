# Working on y-trix

```sh
npm install
npm test                     # builds demo/dist and runs Playwright
node demo/server.js          # http://localhost:5175/ (run `npm run build:demo` first)
```

The demo shows two editors with their own `Y.Doc`s connected in the page
(online toggle, delay, "add late joiner"). `?debug` turns the binding's
self-check on.

Tests run in Chromium, WebKit and Firefox; `BROWSERS=chromium,webkit` picks
engines. On macOS the config starts Firefox with a stand-in home folder,
because macOS 27 denies it its usual app-data folder. The `chromium-trix2.1.15`
project reruns the sync and security tests against the oldest supported
Trix (`?trix=2.1.15` on the demo page).

`.github/workflows/test.yml` runs the suite and the fuzzes below on every
pull request.

`tests/provider.spec.js` runs the binding through the real providers, one
editor per browser context: `y-websocket` (two browsers, offline edits and
reconnect, a late joiner after everyone left) and `y-indexeddb` (reload).
The y-websocket tests run against two servers: `@y/websocket-server` 0.1.1,
the last release on Yjs 13, with LevelDB persistence, and 0.1.5, the latest,
which runs Yjs 14 inside and speaks the same protocol. 0.1.5 needs
`@y/protocols` pinned to 1.0.6-1 (see `overrides` in package.json), or it
loads two copies of Yjs and fails on every update. Yjs 14 itself (`@y/y`)
is a release candidate with a different type API and is not supported.
The demo page is `?mode=yws&room=r&peer=0` (`&persist` adds y-indexeddb);
start a
server with `PORT=5185 node node_modules/y-websocket-server-13/src/server.js`.

`node demo/swarm.mjs` (see its header) runs four separate browsers, mixing
Chromium, WebKit and Firefox, that edit one document at random through
y-websocket with offline spells and undo, then checks that all of them and
a late joiner hold the same document.

`tests/wide.spec.js` is a wider fuzz with three editors: attachments,
pasted HTML, nesting, undo and redo, offline spells, and positions inside
emoji. `WIDE_SEEDS=1,2,3 WIDE_OPS=160 npx playwright test wide` picks runs.

`WIDE_KEYS=1` adds what only the keyboard and the clipboard do: cut, paste
and drop events with clipboard data, pasted files, Delete, Tab, word
delete, arrow keys, select-all and type. `WIDE_CHAOS=1` gives it a bad network: updates arrive
late and out of order, some twice, some never until the next full sync, and
some merged into one. `tests/ime.spec.js` drives real compositions through
the DevTools protocol (Chromium only) while remote changes arrive.
`tests/lifecycle.spec.js` covers the editor and the binding coming and
going: the element hidden, disabled, taken out of the page and put back, a
whole document loaded over everything, a binding destroyed and made again,
two editors on one `Y.Doc`.

Fuzzing: `FUZZ_SEEDS=1,2,3 FUZZ_OPS=150 npx playwright test -g fuzz`
(`FUZZ_NO_UNDO=1` drops undo from the op mix).

`tests/caret.spec.js` holds one user's caret (or selection) to staying with
its text while two others edit at random: after each of their edits it has
to be where a Yjs relative position taken beforehand says it is.

`tests/ui.spec.js` is about what a user is in the middle of: a click just
made, a selection being dragged with the mouse, a selection made backwards
with the keyboard, a format switched on for the next key, the link dialog
with words selected, an image clicked. Each round the user starts one of these with the real
mouse and keys, two others edit at random, and the user finishes; the
selection, the key or the link has to be where Yjs positions taken
beforehand say (`UI_SEEDS=1,2,3 UI_ROUNDS=40`).

`tests/alone.spec.js` gives two pages the same keys, toolbar buttons and
pastes at random, one with the binding and one with Trix alone, and holds
them to the same document and selection after every step
(`ALONE_SEEDS=1,2,3 ALONE_STEPS=120`). What the binding does to Trix
without meaning to shows up here: it made Firefox's Trix read the whole
document back from the page after Shift+Enter.

`tests/two.spec.js` gives each of two people a browser page of their own
(their own keyboard, focus and selection, which editors in one page cannot
have) with `y-websocket` between them. They type, press Enter, move,
select and format at random, now and then both at once, and one goes
offline for a while (`TWO_SEEDS=1,2,3 TWO_STEPS=100`; `TWO_TRACE=1` says
at which step a character went missing). Every character typed has a code
of its own: in one kind of run nothing deletes and every one has to be
there exactly once at the end, in the other (Backspace, undo, typing over
a selection) the two pages have to show the same document. It found a
change from the network that arrived just after an arrow key putting back
the selection the key had left.

`tests/moment.spec.js` hands somebody else's edits to the user's document
at chosen instants and not when a network would happen to bring them:
just before a key, a mouse button or a move of the selection is heard of,
in the very next task after it, and before the next frame is drawn, while
the user types, moves, clicks, selects and formats with the real keyboard
and mouse (`MOMENT_SEEDS=1,2,3 MOMENT_STEPS=120`, `MOMENT_TRACE=1`). The
same counting of characters as in `tests/two.spec.js` says whether one was
lost. `MOMENT_REC=1` keeps a record in the page of every event and every
change handed over, and prints the part of it around the instant a
character went missing: unlike `MOMENT_TRACE` it asks the page nothing
between the steps, and so leaves their timing alone (a loss seen once in
a few hundred runs was not seen at all with `MOMENT_TRACE`). Without `hearSelection` every run of it loses some. The user in it
also pastes (plain text, formats, blocks), cuts and, in Chromium, types
through an input method.

`tests/timed.spec.js` takes one thing the user does at a time (a letter,
Enter in and after a list item, Backspace at the start of a block, bold,
undo, the toolbar's buttons) with a change from someone else somewhere
else in the document, handed over at an instant around it, and holds the
whole outcome, formats, blocks and caret, to what it is when the change
comes a moment later (`TIMED_ALL=1` for every event and instant).

`tests/order.spec.js` does the same at random: a few things a user does
one after another, and one change from someone else in a far part of the
document at a random instant in the middle (`ORDER_SEEDS=1,2,3
ORDER_ROUNDS=8`). Each run is made with the change last, in the middle
and last again, and counts only when the first and third agree. It found
a selection made forwards with the keys growing at its start after
someone else's change, where the next Shift and left arrow should have
made it shorter.

`tests/column.spec.js` and `tests/pick.spec.js` compare in the same way
two things the browser remembers about a selection and forgets when the
editor is drawn again: the column of the up and down arrows
(`COLUMN_SEEDS=1,2,3 COLUMN_ROUNDS=30`; `COLUMN_WIDE=1` has Shift and
the left and right arrows among the keys, `COLUMN_ALL=1` every way of
selecting with the mouse before the arrows), and the word a double click
picked, which a Shift and click goes on from (`PICK_ALL=1` for every
pair of words). `tests/wrap.spec.js` does it for the end of a line in a
paragraph that goes on in the next: lists of keys from there, and keys
at random (`WRAP_SEEDS=1,2,3 WRAP_ROUNDS=40`, `WRAP_ALL=1`, `WRAP_WIDE=1`
or `2` for more keys that move, `WRAP_EDIT=1` for keys that delete, type,
undo and redo, where the text has to come out the same as well); its header
names what is left out and the seeds known to differ.

`tests/drag.spec.js` drags a word to another block with the real mouse
while somebody else types around it, in it and where it is going, or
deletes it, joins the blocks or deletes the block it is going to, at three
moments of the drag. (The button is held for half a second before the
mouse moves: Chromium takes a move straight after the press for a new
selection. WebKit is skipped: a drag by Playwright's mouse moves nothing
there, in Trix alone either.) The same file drags runs of text at random
while the other person types, deletes, formats and breaks blocks at random
moments of the drag (`DRAG_SEEDS=1,2,3`).

`tests/shown.spec.js` presses keys and toolbar buttons at random and holds
the caret the others are shown to being where the user's own editor has
it after each one (`SHOWN_SEEDS=1,2,3`).

`tests/undo.spec.js` has one user edit at random and then undo everything
while two others put in numbered words: every word has to be there
afterwards, and nothing the first user typed may be left.

`tests/keep.spec.js` has three users type and restructure the document
around each other, nobody deleting anything, on a bad network with offline
spells, and holds every character typed to being in the document exactly
once at the end (`KEEP_SEEDS=1,2,3 KEEP_OPS=150`). It also fails on any
write that puts in text or an attachment the document already had.

`tests/odd.spec.js` writes 56 odd things into Y one at a time
(values of the wrong type, names like `constructor`, control characters,
half an emoji) and types next to each.

`tests/break.spec.js` writes shapes Trix would never make straight into Y
from three editors while one of them types (`BREAK_SEEDS=1,2,3
BREAK_ROUNDS=40`).

`new TrixBinding(ytext, element, awareness, { debug: true })` makes the
binding compare its editor with Y after every step and log the first step
that leaves them different, with the steps before it (slow; for tests).
`DEBUG_SYNC=1` turns it on for every test and fails the test on a report;
`STRICT=1` also fails the two fuzzes if the settle check (see
[Limits of the approach](how-it-works.md#limits-of-the-approach)) ever has to redraw. `SLOW=6` slows Chromium's CPU six times.
