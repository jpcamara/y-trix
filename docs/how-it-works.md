# How y-trix works

This is for people who want to read the shared document somewhere else, or work on the binding. To use it, the [README](../README.md) is enough.

## The document format

One `Y.Text` for the whole document, in the shape of Trix's own model. Trix
documents are blocks of attributed pieces, each block ending in a `"\n"` piece
marked `blockBreak`, and Trix positions count every character, breaks
included. So:

- string pieces are Y text with their attributes (`bold`, `href`, ...),
- an attachment is a one-character embed `{ attachment: {...} }` with the
  piece's attributes (`caption`, `presentation`),
- a block break is a `"\n"` formatted `{ blockBreak: true, block?, html? }`
  with the block's attributes (`["quote", "bulletList", "bullet"]`) and HTML
  attributes. A `"\n"` without `blockBreak` is a soft line break.

Why not a `Y.Array` of blocks, each with its own `Y.Text`? A Trix position
is a Y index, so selections, relative positions and remote carets need no
mapping. Splitting a block (Enter) and merging two (Backspace) are
one-character inserts and deletes, so text never moves between Y types.
With per-block types a merge would move text between them and lose
concurrent edits. Changing a block's attributes formats one character.


This format is what other programs see when they read the `Y.Text`: a server that extracts the text, another client, a migration. It will not change in a patch or minor release without a note in the release and a way to read the old one.

## The binding

- Local changes: `Composition#setDocument` is wrapped, so every change
  reaches Yjs synchronously. Trix documents are immutable and unchanged blocks
  keep their identity, so only the changed blocks are diffed (a caret-hinted
  LCS text diff, then attribute runs). A format written to Y does not
  always land as written, so after a write that deleted, formatted or
  replaced an embed the binding reads those blocks back from Y and shows
  what Y says.
- Remote changes: only the blocks the Y event touches are rebuilt; other
  Block objects are reused, so Trix re-renders only those. The caret is
  carried through the delta. If this editor is not focused, the page selection
  and focus are put back after Trix renders, because Trix's render clears the
  window selection and can move it into this editor.
- Undo: `editor.undo/redo/canUndo/canRedo` use a `Y.UndoManager` that tracks
  only this binding; Trix's own undo entries are dropped. Steps end where
  Trix's own would (it says before each change whether it is more of the
  same typing or something new), and also after a pause of `captureTimeout`
  (500 ms). A composition is one step however long it takes: by the
  pause alone, undo after a slow one brought the half-typed text back.
- Enter: Trix renders an Enter on the next animation frame, and a key that
  arrives before that frame lands in the wrong place (plain Trix does this
  too; it renders at once only on iOS). The binding makes Trix render as soon
  as the browser has finished the Enter. What the browser did to the page
  for that key is still on its way to Trix's mutation observer then, and
  Trix ignores it only while a render is waiting, so the binding drops it
  first. (Left there, it made Firefox's Trix read the whole document back
  from the page after Shift+Enter, and a line break elsewhere that the
  page showed as a newline character came back as a space.)
- Input methods: while a composition is in progress (Japanese, Chinese,
  Korean, most Android typing) any render by Trix would end it and commit
  the half-typed text. The binding keeps a second `Y.Doc` that holds exactly
  what the editor shows. During a composition that shadow stops following
  the real doc, local changes are written to it and passed on, and remote
  changes are shown when the composition ends. The shadow is created at the
  first composition or the first mouse press in the editor (see the mouse,
  below), so it costs nothing in an editor that is only read.
- Emoji: positions are UTF-16 offsets, as in Trix, and the API allows an
  edit between the two halves of an emoji (a caret cannot get there). Yjs
  cannot send half a pair, so the binding writes U+FFFD for each half and
  shows that here too.
- Trix does not redraw while an attachment is selected for editing. When a
  remote change arrives the binding deselects it, unless the user is typing
  its caption, so that other people's changes show, and in the editor the
  user is in it selects the attachment again afterwards. (Left deselected,
  nobody could get to an attachment's caption field or its remove button
  while someone else was typing.)
- The mouse: while the button is down in the editor the browser is making
  a selection from the nodes that are there, and a render by Trix would
  replace them (the selection then came out short, or from the top of the
  document in Firefox). Remote changes wait until the button is up, the
  way they wait during a composition. After a press Trix also stops
  following the selection until the mouse moves or 200 ms have passed, so
  for that moment the binding reads the caret from the page: a change from
  someone else right after a click used to put the caret back where it was
  before the click.
  A drag of selected text ends with a drop and no mouseup. Trix moves the
  text at the drop and, until it has drawn that, says the moved text is
  selected at its new place; so the changes that waited are shown only
  after that render (a selection put back from before it stayed, and the
  next key typed over the word that was dragged).
- A menu open on the editor (the right button, a long press): the
  browser's menu offers corrections for the word that was clicked, which
  it has marked in the text that is there, and a render replaces that
  text. Remote changes wait from the `contextmenu` event until the next
  thing the user does (the mouse moved, a key, the correction arriving),
  ten seconds at the most. (The tests cannot open the browser's own menu:
  what they check is that changes wait and are shown again, and that a
  correction arriving as the browser sends it is applied.)
- Carets while changes wait (a composition, the mouse button down): the
  editor's places are then the shadow's. The user's own caret is sent from
  there, so the others see it follow a word being composed; the caret
  kept with an undo step is taken there too. The others' carets are placed
  in the shadow, and one that is inside text still waiting is drawn where
  it was last.
- The keyboard elsewhere on the page (a file chooser, a picker for an
  emoji or a name, any button): the page's selection has left the editor,
  and Trix remembers where it was as a place counted in the document. That
  is where a chosen file or a picked name is put, and after someone else's
  change it pointed at other text: the file landed in the middle of a
  word, and with something selected, other characters were replaced. The
  binding carries that place through remote changes. It does not give
  Trix the new place to remember, because Trix would take the page's
  selection into the editor at its next render; it answers for Trix when
  Trix asks where to put something (`composition.getLocationRange`), for
  as long as the editor is without the keyboard and Trix has noted no
  selection of its own since.
- The up and down arrows: the browser remembers the column the caret set
  out in and returns to it after a short line, and forgets it when a
  script sets the selection, which every render by Trix does. After
  someone else's change the caret came down from a short line at that
  line's end (Chromium and Safari; Firefox keeps its column, and is left
  alone). The binding remembers where the user set out, for as long as
  they go on pressing the two keys. At the first of them after a remote
  change, once the browser has taken the caret a line up or down, it
  puts the caret back where the user set out and has the browser go from
  there to that line, a line at a time (`walkFrom`). That leaves the
  caret where the browser would have put it, rounded its own way, and the
  browser has its column again for the keys that follow.
  Not where the browser has not left the line: in the first and the last
  line the caret goes to the line's start or end. If the place the user
  set out from is gone or has moved across, the caret is put at the
  nearest place to the column in its line, which can be a letter away
  from the browser's own choice. A walk that set out from the end of a
  line that goes on in the next begins at that end again and not at the
  start of the next line, and where a line ends the binding works out
  which of the two lines the caret is in from the line it came from
  (`lineRect`): the page only tells of the lower one. A key that moves
  nothing, the left arrow at the very start or End at a line's end,
  leaves the column as it is, as the browser does.
  With something selected, on a Mac: an arrow without Shift sets out from
  the selection's start (up) or its end (down), which counts as the end
  of the upper line where the line goes on, and in a column the browser
  takes from the selection if it has none yet, Chromium from the end
  that was last moved and Safari from the start; Shift and an arrow never
  take the end of a selection past the place it began at in one key, it
  stops there as a caret. The walk comes straight from where the user set
  out, so the binding stops it there itself. A selection whose end set
  out from a line's end is walked as a caret and made afterwards. In
  Safari the end of a selection that Shift and an arrow took to a line's
  end counts as the start of the lower line for the next key, so two
  such keys go three lines; the binding counts the same way. Chromium
  loses its column at the key to the line's start or end that does
  nothing, where it comes with Shift after a key without or the other
  way round, and so does the binding there. Off the Mac the end of a
  selection can pass the place it began at, and where it comes to rest
  on it at a line's end, the caret is at that end. A key counts as
  having done nothing only if the caret is drawn where it was: at a
  block's end Shift and the right arrow go to the start of the next
  block, which Trix counts as the same place. A selection dragged with
  the mouse, or double-clicked, has no end that moves yet on a Mac: Shift
  and the up arrow take its start up and Shift and the down arrow its
  end down, whichever way it was made, and the walk sets out from that
  end. Chromium takes the column of an arrow without Shift from where
  the drag ended; a selection dragged backwards is put back as a bare
  range after a change (see below), so the binding notes that and takes
  the column from its start. A selection made with Shift and the keys
  keeps its direction through a key that leaves it as it is (the one
  that copies, the one for bold): the binding had taken any other key
  for the end of it, and after a change the next Shift and arrow moved
  the wrong end. Trix makes up a press on a toolbar button for a key
  that has one: after the one for bold it draws the selection again
  without a direction, which the binding notes; after the undo key that
  undoes nothing the selection is as it was. On a Mac the binding takes
  for the two arrows as well:
  Ctrl and N and Ctrl and P, which are the down and the up arrow there,
  and with Shift and Alt the arrows themselves, which take the end of a
  selection a paragraph up or down in its column (in the first paragraph
  and the last, to the document's start or end, which is left as it is).
  A walk that would pass the place the selection began at is done with a
  caret, since the browser's column is gone when the two ends meet. In
  Chromium the end of a selection that such a walk brings down to the
  start of a block is put before the block, where Chromium's own key
  leaves it and Trix counts the break as not selected.
  `tests/column.spec.js` walks at random
  and compares with the same walk without the change. Known there:
  Safari, once in some hundreds of walks, has the break before a block
  selected where the binding leaves a caret (`COLUMN_SEEDS=23
  COLUMN_ROUNDS=30`).
- The end of a line in a paragraph that goes on in the next line (the
  End key in a long paragraph) is the same place in the text as the start
  of that line, and the browser remembers which of the two the caret is
  at. Set again by a script, the caret is at the start of the next line:
  End then went on to the end of that line, the down arrow two lines
  down, and what was typed next followed. Before a remote change is drawn,
  where the letters before and after the caret are drawn on two lines,
  the binding asks the browser whether the caret is at the end of its
  line (told to select from the caret to the line's end, it selects
  nothing there), and afterwards, if the caret is at the start of a line,
  takes it a character back and to the line's end from there (`atLineEnd`,
  `placeAtLineEnd`). In Firefox the asking itself loses the column of the
  up and down arrows, so there the line's end is followed from key to key
  (`followLineEnd`): End puts the caret there, as does a click beside the
  upper of the two lines; the up and down arrows do when the line they
  came to is the one that ends there; the right arrow comes to a line's
  end before it goes on to the start of the next, and the left arrow
  goes back from that start to the end. The moving end of a selection
  made with Shift and the keys is followed and put back the same way.
  Left as it is in Firefox: putting the caret back at a line's end makes
  the line's end its column, so after the arrows had come to a line's
  end that is short of their column, the next line is entered a few
  letters to the left. `tests/wrap.spec.js` runs lists of keys, and keys
  at random, with and without a change in the middle.
- A word selected with a double click, and Shift and a click after it:
  the browser goes on from the word that was clicked (Chromium and Safari
  by whole words, Firefox by letters with that word kept). It forgets
  that when the selection is put back after someone else's change, and
  the Shift and click then selected from the wrong end, up to the letter
  that was clicked. The binding remembers the word, and after such a
  change makes of the click what the browser would have (`extendByWords`;
  `tests/pick.spec.js` compares the two). In Safari, when the click is
  inside a word before the one that was picked, the end that was not
  clicked takes in the space or mark after that word too, or at the end
  of a paragraph the break, and what is typed or deleted next takes that
  away with the rest; the binding does the same. After a click at the
  very edge of a word Safari does it at the next Shift and arrow, which
  is left as it is. Off the Mac the rule is taken to be the one
  Firefox has there (the word stays selected), and is not tested.
  Firefox also selects from the word for a key with Shift that goes a
  page on or to an end of the document (the up arrow in the first line
  does), and for neither a click nor such a key when the caret was moved
  since and the click or key is on the side the selection already runs
  to; the binding does the same.
  A paragraph picked with a triple click is remembered the same way, and
  Shift and a click then go on by paragraphs (in Safari the other end can
  again come out short, by a paragraph).
  The word is forgotten, as the browser forgets it, at the user's next
  key or change (Firefox keeps it through keys that only move the caret).
- Undo and redo put the caret where Trix alone does: an undo where the
  selection was before the step (which Trix tells of just before it
  changes anything), a redo behind what it brought back.
- The app's own code can change the document in answer to a change (a
  `trix-change` handler that tidies what was typed), and Trix announces a
  remote change the same way, from inside the call that puts it in. What
  the handler then changes is this editor's edit: it is written to Y
  against the document as the remote change left it. (Taken for part of
  the remote change, it was shown and never shared, and the editor was
  drawn again from Y over and over.) A handler that runs in every editor
  makes its change once in each: see the README.
- The reader's place: Trix makes all its nodes anew at every render, so
  the browser does not keep what is on screen where it is, and lines that
  someone adds above pushed what the user was reading or typing down the
  screen. Before a remote change is shown the binding notes what is at
  the top of the visible part of the editor and where (a child element, by
  its place among its siblings and the start of its text; in a long list,
  the item), and afterwards scrolls whatever scrolls (the editor, a box
  around it, or the page) by as much as it moved. That measures the page
  after the render, which at 2,000 blocks takes about as long again as
  the render did. With the start of the document in view nothing is
  scrolled. Two editors on one page that show the same change each scroll
  the page for it.
- With the end of a block and the start of the next selected (Shift and
  the right arrow at the end of a line), Chromium's Trix says the
  selection is a caret, though the page has the block break selected and
  the next key replaces it. The binding reads the page then, so the others
  are shown the break selected. After a remote change Trix gets its caret
  back and the page its selection (`placeOverBreak`): put back as a caret
  alone, the key no longer joined the two blocks, and put back as a range
  Trix knew of, a paste replaced the break where Trix alone pastes beside
  it.
- Text that someone else types exactly at the user's caret goes after the
  caret. At the edges of a selection it stays outside: after the end, and
  before the start. (Taken in at the start, it went with the user's next
  Backspace or with what they typed over the selection.) The selection
  shown to the others follows the same rule.
- Trix hears that the selection moved a moment after the key or click
  that moved it (the browser's `selectionchange`), and until then it
  answers with the selection it knew. A remote change that arrived in
  between was drawn with that one: words the user had just left with an
  arrow key were selected again, and the next key typed replaced them. So
  before a remote change is drawn Trix is told of the page's selection
  the way its own listener would tell it (`hearSelection`), unless it is
  in the middle of a key, a render it has put off, or an input method's
  composition. A render put off is a letter typed that is drawn at the
  next frame, and Trix has noted where the caret goes then; that note is
  what the binding goes by. But once a key that types nothing has come
  after the letter (an arrow key that leaves a selection, all within
  that frame), the note is out of date: Trix is told of the page's
  selection then too, and the note is left aside.
- A selection made backwards (Shift and the left arrow) is put back
  backwards after a remote change, in this editor and when the selection
  is somewhere else on the page. A range alone runs forwards, and the next
  Shift and arrow then moved the wrong end (seen in Firefox).
  One made forwards with Shift and the keys is put back from its start
  to its end for the same reason. On a Mac, in Chromium and Safari, a
  selection made with the mouse has no direction at all, whichever way it
  was dragged: Shift and an arrow moves the end on the arrow's side. That
  one is left as the bare range Trix sets, which has none either.
- A format switched on or off with nothing selected (Italic, then type)
  lives in Trix's current attributes and not in the document. Trix drops
  it when the selection is set again, so the binding puts it back after a
  remote change.
- While a toolbar dialog is open (the link field) Trix holds the selection:
  it marks the selected text with a `frozen` attribute, which shows it
  highlighted, and keeps the range as fixed positions. Neither is content.
  `frozen` is never written to Y and never taken from it, and the binding
  keeps the range as Yjs positions and gives Trix the new one after each
  remote change. (Shared, the highlight showed in everyone's editor, the
  link went on whatever stood at the old positions after someone else's
  edit, and the highlight was left in the document.)
- Remote carets and selections are drawn in an overlay appended to
  `document.body`, at most once per animation frame.
- Attachments keep their Trix `Attachment` object across remote rebuilds.
  An attribute change made in place (an upload finishing) is shared as a
  new embed. An editor that gets such a replacement keeps the object it
  has and gives it the new attributes: with a new object, a caption its
  user was typing on the attachment was lost, and Trix threw when they
  finished.
  An upload finishing, and a picture getting the size Trix measured, are
  not steps to undo in Trix, so the new embed is written outside the undo
  history. (As a step, the first undo after an upload took the address off
  the picture and left it broken in everyone's document.) Yjs is told that
  the new embed is the old one come back, the way it notes what an undo
  restores, so undoing the step that put the file in removes it. A file
  undone while it uploads and redone afterwards comes back as the embed
  without an address; the editor still has the attachment the app gave
  the address to, keeps it, and writes the address then.
- The focus in a text field (an attachment's caption, a field elsewhere
  on the page) stays there through a remote change, with its caret. The
  binding notes the caret when the user does something in the field,
  because the field itself can say 0 after Trix has rendered, and puts it
  back. (Safari otherwise stopped sending the field the keys.)
- Trix measures an image when it has loaded and gives an attachment that
  has no `width` and `height` the ones it found. Every editor showing the
  image does that. Only the editor the attachment was put in shares them;
  an editor that got the attachment from the shared document keeps what it
  measured to itself. (When all of them wrote it, the image was in the
  document once per editor.)
- The diff gives each different attachment a character of its own and
  counts a kept character of text for more than a kept attachment or block
  break, so that what stays is not taken out and written again: two people
  doing that at the same moment would leave it in the document twice.
- Cost at 2,000 blocks: about 0.15 ms of binding work per local change.
  A remote change costs about what a local keystroke costs (about 18 ms,
  nearly all Trix's own render).

## Untrusted content

What a peer puts in the Y doc is shown in everyone else's editor, so the
binding treats it as untrusted. Before it builds a Trix document from Y it
keeps only the text and block attributes Trix is configured for, drops
`javascript:` and other script URLs from links and attachments, checks the
types of attachment attributes, shows an embed that is not an attachment as
`\ufffd`, and deletes the `"\r"` of a `"\r\n"` (Trix would drop it and its
positions would no longer match Y). A failure while applying a remote change
is logged and the editor is redrawn from Y.

Formats an app adds to `Trix.config` are shared like the built-in ones, as
long as every editor has them. An editor that does not (an older copy of
the page during a deploy) does not show them and leaves them in the
document: text formats stay through its edits, and a block keeps a format
that editor does not know until that editor changes the block's own
formats or splits it.

The HTML in a content attachment is sanitized by Trix itself, which older
releases did not do: Trix 2.0 runs script found there. That is why the peer
dependency is Trix 2.1.15 or later, and the binding warns on anything older.

## Limits of the approach

- Changes are applied piece by piece. As a backstop, a quarter of a second
  after the last change the binding compares the editor with Y read from
  scratch and redraws it if they differ, logging what differed. It used to
  fire about once in 100 runs of the wide fuzz. Both causes found are fixed
  (Yjs leaves an embed that is not an object out of its change events, and
  does not always leave a format as it was written). A third turned up
  later and is fixed too: a format marker that Yjs deletes as redundant
  changes what a character reads as, in a change event that says nothing
  changed. It has not fired in the fuzz runs since. If it does fire, that
  editor was wrong until then, and an edit made in that moment can have
  landed in the wrong place.
- Trix moves attachments marked as a gallery into a block of their own.
  The binding lets it do that only as part of a local edit. A merge can
  leave gallery attachments inside a text block, and they stay there, shown
  inline, until someone edits the document.
- Yjs itself: an insert, delete or format made through the Yjs API at a
  position inside an emoji (between the two halves of a surrogate pair) can
  leave two Y docs unequal. The binding never writes there, but another
  client of the same document could. (Half an emoji inserted as text
  is mended: the editors on that doc replace it with U+FFFD, which is what
  every other doc received.)
- Yjs formats a block break as a range around one character. Text inserted
  concurrently right after that range can pick up the block attributes,
  depending on client order, and undo can restore format markers. Both peers
  get the same result. The binding treats block attributes on anything but a
  block break as noise.
- An attachment whose attributes two people change at the same moment
  (not its caption, which is kept apart) is in the document twice
  afterwards, once with each change: a changed attachment is a new embed.
  Set attributes in one editor, as an upload does.
- An image that is in the shared document without `width` and `height`
  and was not put in by an editor that is still open (one seeded on a
  server, say) never gets them there. Each editor shows and saves it with
  the size it measured; the plain `Y.Text` has it without.
- A file attachment is shared before it is uploaded, without its file. Other
  peers see it once the app's upload handler sets `url`. Until then the
  editor that added it saves it with Trix's pending-upload marker and the
  others do not.
- Undo steps end where Trix's own would, with two differences. A pause
  of `captureTimeout` also ends one. And a step that changed nothing in
  the end (a space typed and deleted again) is skipped: Yjs goes on to the
  step before it, where Trix alone spends an undo on showing the same
  document. (`tests/alone.spec.js` with undo and redo added to its buttons
  shows both; one such difference looked at closely was the second.)
- A space next to a line break made with Shift+Enter is a non-breaking
  space in the page while it is typed (the browser makes it one so that it
  shows). When Trix draws the block again it can draw a plain space there,
  which does not show, and Chromium types the next key on the wrong side
  of it. After a remote change is drawn the binding makes such a space
  non-breaking in the page again (`keepSpacesBeforeBreaks`); the document
  is the same either way. Trix alone does this to itself now and then: at
  the end of a block, the End key and a letter can put the letter before a
  space that was typed there. With `ALONE_NOISE=1`, `tests/alone.spec.js`
  has someone else type a character and take it away again between the
  user's keys, and about one Chromium run in fifteen ends differently from
  Trix alone, most of them this way round: the binding has the letter
  after the space, Trix alone before it. One (`ALONE_SEEDS=5`, every
  browser) is Bold pressed with the caret right after a picture: Trix
  alone does not switch it on while the caret is where the Home key left
  it, in the marker Trix keeps beside an attachment; after a remote change
  the caret has been put back by Trix itself, next to the marker, and Bold
  works. One in WebKit (`ALONE_SEEDS=18`) is not looked into yet.
- The caret a user left in the editor when they took the keyboard to a
  button of the page stays where its text went while others type: the
  page's selection is still in the editor then, and it is put back after
  a remote change without giving the editor the keyboard
  (`placeLeftSelection`). Before, it was at the start of the editor, and
  that is where the caret was when they came back with Tab. In Safari the
  caret is at the start after coming back with or without the binding.
- With `ALONE_MORE=1` the comparison in `tests/alone.spec.js` also deletes
  and moves by word and selects lines. 120 runs agree with Trix alone; with
  `ALONE_NOISE=1` as well, 3 Chromium runs in 80 and 5 WebKit runs in 80
  differ (`ALONE_SEEDS=41` to `80` and `5000` to `5039`), each in a space
  next to a key as above: the same text, with a space at the end of a line
  or beside a line break on the other side of what was typed, or left
  outside a selection made to the end of the line.
- A selection of more than the break can end at the very start of the next
  block's element (Shift and End on a Mac, up to an empty last block). The
  page has the break selected and the next key takes it away, but Trix's
  range stops at the end of the block before, and put back from that range
  after a remote change the key left the empty block standing
  (`ALONE_MORE=1 ALONE_NOISE=1 ALONE_SEEDS=45`). That end is put back
  where it was in the page (`placeOverBreak`), and Trix's range is not
  changed. Reading every such selection as one longer was tried first and
  taken out again: it made a selection drawn backwards from the end of a
  line one longer than it was (`UI_SEEDS=9977` in `tests/ui.spec.js`).
- A picture that does not load (a dead link) makes Trix draw the whole
  document again on every key typed in its block, with or without the
  binding: the `<img>` it would draw is not the one it kept in the page.
- Yjs undo has two open bugs with nested types, yjs/yjs#823 (peers can
  diverge after undo) and yjs/yjs#809 (undo can throw). A single flat
  `Y.Text` does not seem to reach them: `node notes/yjs-undo-text.mjs` fuzzes
  this data model in plain Yjs with undo and gets 0 divergences and 0
  exceptions in 50,000 runs. The binding still catches an exception from
  undo or redo and redraws the editor from Y.
- Tested with Trix 2.1.19 in Chromium, WebKit and Firefox, and with Trix
  2.1.15 in Chromium.
