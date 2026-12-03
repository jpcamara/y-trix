// y-trix: a Yjs binding for Trix.
//
// Data model. A Trix document is a list of blocks; each block is a list of
// pieces (attributed strings and attachments) that ends in a "\n" piece marked
// blockBreak. Trix positions count every piece character, block breaks
// included. The whole document is mirrored into one Y.Text with exactly that
// shape:
//
//   - a string piece is Y text with the piece's attributes (bold, href, ...)
//   - an attachment is a one-character embed { attachment: {...attributes} }
//     carrying the piece's attributes (caption, presentation)
//   - a block break is a "\n" formatted { blockBreak: true, block?: [...],
//     html?: {...} } holding the block's attributes and HTML attributes
//
// So a Trix position is a Y.Text index, a block split or merge is a single
// character insert or delete (no text moves between Y types, so concurrent
// edits next to the split are kept), and changing a block's attributes
// formats one character.
//
// Local changes are taken synchronously from Composition#setDocument. Trix
// documents are immutable and unchanged blocks keep their identity, so the
// diff only looks at the blocks that changed. Remote changes rebuild only the
// affected blocks and keep the rest, so Trix re-renders just those.

import * as Y from 'yjs'
import { textDiff } from './text-diff.js'


const SURROGATE = /[\ud800-\udfff]/
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

const stable = (v) => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'
  return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'
}
const equal = (a, b) => a === b || stable(a) === stable(b)

const isEmptyObject = (o) => !o || Object.keys(o).length === 0

// Trix measures an image when it has loaded, and gives an attachment that
// has no width and height the ones it found. Every editor showing the
// attachment does that. Only the editor the attachment was put in writes
// them to Y: an editor that got the attachment from Y keeps what it measured
// to itself, or the attachment would be written once more by each of them
// and be in the document that many times.
const fromY = new WeakSet() // attachments made from an embed in Y
const measured = new WeakMap() // such an attachment -> the { width, height } Trix found by loading it
/** An attachment's attributes as they are shared. */
const sharedAttrs = (attachment) => {
  const attrs = attachment.getAttributes()
  const own = measured.get(attachment)
  if (!own || attrs.width !== own.width || attrs.height !== own.height) return attrs
  const { width, height, ...rest } = attrs
  return rest
}

/** Whether an attachment that was a file on its way up (no address, no content of its own) has its address now. */
const uploadDone = (had, now) => had.url === undefined && had.href === undefined && had.content === undefined && typeof now.url === 'string'

// While a toolbar dialog is open (the link field) Trix holds the selection:
// it marks the selected text `frozen`, which shows it highlighted, and keeps
// the range as fixed positions. That is one editor's selection, not
// content: `frozen` is never written to Y and never taken from it.
const FROZEN = 'frozen'
// (Firefox, which goes its own way with the mouse and the arrows: see extendByWords and onGoalKey)
const GECKO = /\bGecko\/\d/
// Chromium and Safari on a Mac: a selection made with the mouse has no
// direction there (Shift and an arrow moves the end on the arrow's side),
// and an arrow without Shift sets out from the selection's start or end.
// Elsewhere a selection always has the end it was begun at.
const directionless = (view) => {
  try { return /Mac|iPhone|iPad/.test(view.navigator.platform || '') && !GECKO.test(view.navigator.userAgent) } catch (e) { return false }
}

// Elements that hold several blocks (see scrollAnchors).
const SCROLL_CONTAINERS = new Set(['UL', 'OL', 'LI', 'BLOCKQUOTE'])
const startOfText = (node) => node.nodeName + ' ' + (node.textContent || '').slice(0, 80)
/** A piece's attributes as they are shared. */
const sharedPieceAttrs = (piece) => {
  const attrs = piece.getAttributes()
  if (!(FROZEN in attrs)) return attrs
  const { [FROZEN]: _, ...rest } = attrs
  return rest
}

/**
 * Y attributes of a block's break character. Trix can leave text attributes
 * on the break piece (bold applied across a block boundary), so they are kept.
 */
const breakAttrs = (block, piece) => {
  const attrs = { ...sharedPieceAttrs(piece), blockBreak: true }
  delete attrs.block
  delete attrs.html
  if (block.attributes.length > 0) attrs.block = block.attributes.slice()
  if (!isEmptyObject(block.htmlAttributes)) attrs.html = { ...block.htmlAttributes }
  return attrs
}

/**
 * Flatten Trix blocks into runs: { str, attrs } or { embed, attrs, attachment }.
 * @param {any[]} blocks
 */
const trixRuns = (blocks) => {
  const runs = []
  for (const block of blocks) {
    for (const piece of block.text.getPieces()) {
      if (piece.attachment) {
        runs.push({ embed: { attachment: sharedAttrs(piece.attachment) }, attrs: sharedPieceAttrs(piece), attachment: piece.attachment })
      } else if (piece.isBlockBreak()) {
        runs.push({ str: '\n', attrs: breakAttrs(block, piece) })
      } else {
        runs.push({ str: piece.toString(), attrs: sharedPieceAttrs(piece) })
      }
    }
  }
  return runs
}

/**
 * Runs as a string to diff. Each different attachment is a character of its
 * own (from the private use area), so that the diff keeps an attachment that
 * is on both sides and does not take one for another.
 * @param {Map<string, string>} seen attachments met so far and their characters
 */
const runsString = (runs, seen) => runs.map((r) => {
  if (!r.embed) return r.str
  const key = stable(r.embed)
  if (!seen.has(key)) seen.set(key, String.fromCharCode(0xe000 + (seen.size % 6400)))
  return seen.get(key)
}).join('')

/** Per-character view of runs: [run, offsetInRun] for each character. */
const charIndex = (runs) => {
  const out = []
  for (const r of runs) {
    const n = r.embed ? 1 : r.str.length
    for (let i = 0; i < n; i++) out.push(r)
  }
  return out
}

/**
 * A string that is equal for blocks that hold the same thing, however Trix
 * happens to have cut the text into pieces.
 */
const blocksSig = (blocks) => stable(blocks.map((b) => {
  const runs = []
  for (const p of b.text.getPieces()) {
    const attrs = stable(sharedPieceAttrs(p))
    const last = runs[runs.length - 1]
    if (!p.attachment && last && typeof last[0] === 'string' && last[1] === attrs) last[0] += p.toString()
    else runs.push([p.attachment ? { att: sharedAttrs(p.attachment) } : p.toString(), attrs])
  }
  return [b.attributes, b.htmlAttributes || {}, runs]
}))
const docSig = (document) => blocksSig(document.getBlocks())

/** Y.Text delta ops as runs. */
const deltaRuns = (delta) => delta.map((op) =>
  typeof op.insert === 'string'
    ? { str: op.insert, attrs: op.attributes || {} }
    : { embed: op.insert, attrs: op.attributes || {} })

/** Slice runs to the character range [from, to). */
const sliceRuns = (runs, from, to) => {
  const out = []
  let pos = 0
  for (const r of runs) {
    const n = r.embed ? 1 : r.str.length
    const s = Math.max(from, pos)
    const e = Math.min(to, pos + n)
    if (s < e) out.push(r.embed ? r : { str: r.str.slice(s - pos, e - pos), attrs: r.attrs })
    pos += n
    if (pos >= to) break
  }
  return out
}

/** Attribute patch turning `from` into `to` (null removes). */
const attrPatch = (from, to) => {
  const patch = {}
  for (const k in from) if (!(k in to)) patch[k] = null
  for (const k in to) if (!equal(from[k], to[k])) patch[k] = to[k]
  return patch
}

const textAttrs = (attrs) => {
  const { blockBreak, block, html, ...rest } = attrs
  return rest
}

// ---- remote content is untrusted ---------------------------------------
// What a peer puts in the Y.Text becomes a Trix document in this browser.
// Trix expects documents made by its own parser, and throws while rendering
// one with a block attribute it does not know or an attachment whose
// filename is not a string. So what is read from Y is reduced to what Trix's
// configuration allows before a document is built from it.

// Attribute values that can run script when used as a URL. Browsers ignore
// whitespace and control characters inside the scheme.
const scriptUrl = (value) => {
  const v = String(value).replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, '').toLowerCase()
  if (/^(javascript|vbscript|livescript|mocha):/.test(v)) return true
  return v.startsWith('data:') && !/^data:(image\/(png|jpe?g|gif|webp|bmp|avif|x-icon)|audio\/|video\/)/.test(v)
}
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const ATTACHMENT_STRINGS = new Set(['content', 'contentType', 'filename', 'url', 'href', 'sgid', 'caption', 'presentation'])
const ATTACHMENT_NUMBERS = new Set(['filesize', 'width', 'height'])
const PIECE_STRINGS = new Set(['caption', 'presentation'])
/** Stands in for an embed that is not an attachment; keeps positions aligned. */
const BAD_EMBED = '\ufffd'

/** An attachment's attributes from an embed, or null if it is not one. */
const cleanAttachment = (embed) => {
  if (!isPlainObject(embed) || !isPlainObject(embed.attachment)) return null
  const out = {}
  for (const key of Object.keys(embed.attachment)) {
    const v = embed.attachment[key]
    if (ATTACHMENT_STRINGS.has(key)) {
      if (typeof v !== 'string') continue
      if ((key === 'url' || key === 'href') && scriptUrl(v)) continue
    } else if (ATTACHMENT_NUMBERS.has(key)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue
    } else if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue
    out[key] = v
  }
  return out
}

// Awareness state comes from peers too. The colour goes into a style
// declaration, so anything but a plain colour could add declarations of its
// own (a caret box that covers the page).
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|[a-z]{1,24}|(rgb|hsl)a?\([\d\s.,%/]{1,40}\))$/i
const cursorColor = (user) => (user && typeof user.color === 'string' && SAFE_COLOR.test(user.color) ? user.color : '#ffa500')
const cursorName = (user, clientID) => (user && typeof user.name === 'string' && user.name.length > 0 ? user.name.slice(0, 60) : String(clientID))

export class TrixBinding {
  /**
   * @param {Y.Text} ytext
   * @param {HTMLElement} element a <trix-editor>; one that Trix has not set
   *   up yet is bound when it fires trix-initialize (see `ready`)
   * @param {import('y-protocols/awareness').Awareness | null} [awareness]
   * @param {{ captureTimeout?: number, undoManager?: Y.UndoManager, cursors?: boolean, attachments?: boolean, Trix?: any, debug?: boolean }} [opts]
   *   undoManager: the app's own, in place of one made here.
   *   cursors: false leaves the other users' carets undrawn.
   *   attachments: false refuses files and shows attachments as U+FFFD.
   *   debug: after every step, compare the editor with Y and report the
   *   first step that leaves them different (slow; for tests)
   */
  constructor (ytext, element, awareness, opts = {}) {
    this.ytext = ytext
    this.doc = /** @type {Y.Doc} */ (ytext.doc)
    this.element = element
    this.awareness = awareness || null
    this.opts = opts
    this.destroyed = false
    this.attached = false
    /** Resolves with the binding once it is on the editor. */
    this.ready = new Promise((resolve) => { this.resolveReady = resolve })
    // Trix sets a <trix-editor> up when it is put in the page and says so
    // with trix-initialize. An element that is not set up yet (not in the
    // page, or Trix not loaded) is bound when it is.
    if (element.editorController) {
      this.attach()
    } else {
      this.onInitialize = () => { if (!this.destroyed && !this.attached) this.attach() }
      element.addEventListener('trix-initialize', this.onInitialize)
    }
  }

  attach () {
    const { ytext, element, opts } = this
    this.attached = true
    this.editor = element.editor
    this.controller = element.editorController
    this.composition = this.editor.composition
    const Trix = opts.Trix || globalThis.Trix
    this.T = Trix.models || Trix
    this.config = Trix.config
    // Before 2.1.4 Trix runs script found in an attachment's content, and
    // with this binding that content can come from any peer. 2.1.15 is the
    // oldest release without a published XSS advisory.
    const [major, minor, patch] = String(Trix.VERSION || '').split('.').map(Number)
    if (major === 2 && (minor < 1 || (minor === 1 && patch < 15))) {
      console.warn(`y-trix: Trix ${Trix.VERSION} has known XSS holes that a peer can reach through shared content; use 2.1.15 or later`)
    }
    /** Y embed object -> Trix Attachment, so rebuilt blocks keep their attachments. */
    this.attachments = new WeakMap()
    /** The origin of what is written for an attachment that changed in place: this binding's, and not a step to undo (see syncAttachment). */
    this.inPlace = { binding: this }
    /** Attachments that a remote change replaced in place: they are changed to what their new embed says (see adoptReplaced). */
    this.adopted = new WeakSet()
    this.applyingRemote = false

    // After every render Trix runs its editor filters, and the one it ships
    // moves attachments marked as a gallery into a block of their own,
    // adding block breaks. After a local change that is part of the user's
    // edit and is written to Y with it. After a remote change it must not
    // run: every editor would add the same breaks at once, or, as Trix runs
    // it inside the remote change, add them here without Y hearing of it,
    // and every position after them would be off. A merge can leave gallery
    // attachments inside a text block; they stay there until someone edits.
    this.remoteDoc = null
    this.verifyTimer = null
    this.debug = !!opts.debug
    this.trace = []
    this.debugFailed = false
    this.origFilters = this.editor.filters.slice()
    this.editor.filters.splice(0, this.editor.filters.length, ...this.origFilters.map((filter) => (snapshot) =>
      (this.composition.document === this.remoteDoc ? undefined : filter.call(this.editor, snapshot))))

    // Take local changes synchronously as Trix makes them.
    const composition = this.composition
    // (where Trix puts what comes next while the keyboard is elsewhere: see awayLocation)
    this.awayRange = null
    this.awayFrom = null
    const origGetLocationRange = composition.getLocationRange
    this.origGetLocationRange = (options) => origGetLocationRange.call(composition, options)
    composition.getLocationRange = (options) => this.awayLocation(options) || origGetLocationRange.call(composition, options)
    const origSetDocument = composition.setDocument
    this.origSetDocument = origSetDocument
    composition.setDocument = (document) => {
      if (this.applyingRemote) {
        // The app's own code can change the document in answer to a
        // change (a handler of trix-change that tidies what was typed),
        // and does so while the binding is still putting someone else's
        // change in. That is this user's editor editing: taken for part of
        // the change being put in, it was shown and never shared, and the
        // editor was drawn again from the shared document over and over.
        const appEdit = this.settingRemote && document !== this.remoteDoc && composition.document === this.remoteDoc
        if (!appEdit) return origSetDocument.call(composition, document)
        this.lastDoc = this.remoteDoc
        // (the selection the binding is about to put back was worked out
        // for the document without the app's edit: it is kept with the
        // text, to be read again after)
        if (this.remoteSel && !this.remoteSelRel) {
          const clamp = (i) => Math.max(0, Math.min(i, this.wtext.length))
          try { this.remoteSelRel = this.remoteSel.map((i, k) => Y.createRelativePositionFromTypeIndex(this.wtext, clamp(i), k === 0 && this.remoteSel[0] !== this.remoteSel[1] ? 0 : -1)) } catch (e) {}
        }
        this.applyingRemote = false
        try { return composition.setDocument(document) } finally { this.applyingRemote = true }
      }
      const range = this.safeSelectedRange()
      const before = composition.document.getLength()
      let result = origSetDocument.call(composition, document)
      // attachments: false. A file is refused when Trix asks (see
      // onFileAccept), but pasted HTML with an image in it, or the app's own
      // code, puts an attachment in without asking. It is taken out again
      // before anything is written, so this editor never adds one to the
      // shared document.
      if (this.noAttachments) {
        for (let n = 0; n < 1000; n++) {
          const attachment = composition.document.getAttachments()[0]
          if (!attachment) break
          const at = composition.document.getRangeOfAttachment(attachment)
          if (!at) break
          result = origSetDocument.call(composition, composition.document.removeTextAtRange(at))
        }
      }
      if (composition.document !== this.lastDoc) {
        const delta = composition.document.getLength() - before
        let hint
        if (range) hint = range[0] === range[1] ? range[0] + delta : range[0] + Math.max(0, delta)
        this.flushLocal(hint)
      }
      return result
    }

    // An attachment's attributes change in place (an upload finishing sets
    // url and href) without a new document.
    // (an attachment that changes while a remote change is applied is not the user's edit)
    this.onAttachmentEdit = (e) => { if (!this.applyingRemote) this.syncAttachment(e.attachment.attachment || e.attachment) }
    element.addEventListener('trix-attachment-edit', this.onAttachmentEdit)

    // Trix changes its document when Enter's beforeinput arrives, lets the
    // browser split the block in the DOM, and renders its own version on the
    // next animation frame. A key that arrives before that frame is read
    // against the browser's DOM and lands in the wrong place. Trix renders
    // at once for this on iOS only; do it everywhere, as soon as the browser
    // has finished its own change.
    this.onInput = (event) => {
      const input = this.controller.inputController
      if ((event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') && input && input.scheduledRender && input.render) {
        // What the browser did to the page for this key is still on its way
        // to Trix's mutation observer. Trix ignores it while a render is
        // waiting. Rendering now ends the wait, and in Firefox Trix then
        // took the browser's change for something unexpected and read the
        // whole document back from the page: a line break elsewhere could
        // come back as a space. So that news is dropped here, as Trix's own
        // render drops it.
        try {
          const observer = input.mutationObserver && input.mutationObserver.observer
          if (observer && observer.takeRecords) observer.takeRecords()
        } catch (e) {}
        input.render()
      }
    }
    element.addEventListener('input', this.onInput)

    // While an input method is composing (Japanese, Chinese, Korean, and
    // most typing on Android), the browser owns the DOM around the caret and
    // any render by Trix ends the composition and commits the half-typed
    // text. So remote changes are held back until the composition is over.
    // See hold() and release().
    this.missingBreak = false
    this.held = false
    this.splitPending = false
    this.composing = false
    this.shadow = null
    this.shadowText = null
    // A composition is one undo step, however long the user takes over it:
    // undo takes the committed text out, and never brings back what was
    // half-typed on the way. (Yjs would start a step after every pause.)
    this.composeStep = false
    const endComposeStep = () => {
      if (!this.composeStep) return
      this.composeStep = false
      this.undoManager.captureTimeout = this.capturePause
    }
    this.onCompositionStart = () => {
      this.composing = true
      this.hold()
      if (!this.composeStep) {
        this.undoManager.stopCapturing()
        this.composeStep = true
        this.undoManager.captureTimeout = Infinity
      }
    }
    this.onCompositionEnd = () => {
      this.composing = false
      // after Trix (and Safari's late insertFromComposition) have finished
      setTimeout(() => { if (!this.composing) { if (!this.pressed && !this.menu) this.release(); endComposeStep() } }, 0)
    }
    this.onBlur = () => {
      if (!this.composing) { this.pressed = false; this.menu = false; clearTimeout(this.menuTimer); this.release(); endComposeStep(); return }
      // (A composition does not outlive the focus. The browser says that it
      // ended, before the blur or right after it, except when the editor
      // was taken out of the page while a word was being composed: put back,
      // it went on holding the others' changes back for good.)
      setTimeout(() => { if (this.composing && !this.destroyed && !this.isFocused()) this.onCompositionEnd() }, 0)
    }
    element.addEventListener('compositionstart', this.onCompositionStart)
    element.addEventListener('compositionend', this.onCompositionEnd)
    element.addEventListener('blur', this.onBlur)

    // While the mouse button is down in the editor the browser is making a
    // selection from the nodes that are there. A render by Trix replaces
    // them, and the selection comes out wrong (in Firefox it then starts at
    // the top of the document). So remote changes wait until the button is
    // up, as they do during a composition. (After dragging text there is no
    // mouseup: the drag's end says it.)
    this.pressed = false
    this.onMouseDown = (event) => {
      if (event.button !== 0) return
      this.pressed = true
      this.hold()
    }
    this.onMouseUp = () => {
      if (!this.pressed) return
      this.pressed = false
      // (After Trix has seen the event too, and has drawn what it made of
      // it. A word dragged somewhere is moved by Trix when it is dropped,
      // and until Trix has drawn that, it says the word is selected at its
      // new place. Put back after the others' changes, that selection
      // stayed, and the next key typed over the word. A page that is not
      // being shown draws nothing, so the wait has an end.)
      let waited = 0
      const show = () => {
        if (this.pressed || this.composing || this.menu || this.destroyed) return
        const input = this.controller.inputController
        if (input && input.scheduledRender && waited++ < 10) { setTimeout(show, 20); return }
        this.release()
      }
      setTimeout(show, 0)
    }
    this.onMouseMove = (event) => { if (this.pressed && event.buttons === 0) this.onMouseUp() }
    // A word picked with a double click: Shift and a click after it go on
    // by whole words, from that word, which the browser remembers. It
    // forgets when the selection is put back after someone else's change,
    // and the Shift and click then stopped at the letter that was clicked.
    // The binding remembers the word too, and after such a change takes
    // the selection on to the end of the word that was clicked itself.
    this.picked = null
    this.onPick = (event) => {
      if (this.destroyed) return
      if (event.type === 'blur') { this.picked = null; return }
      if (event.type === 'keydown') {
        // (Firefox goes on from the word after the caret has been moved with the keys, too)
        const moves = /^(Arrow|Home|End|PageUp|PageDown)/.test(event.key || '') && GECKO.test(this.win.navigator.userAgent)
        if (event.key !== 'Shift' && event.key !== 'Control' && event.key !== 'Alt' && event.key !== 'Meta' && !moves) this.picked = null
        // (and with Shift, a key that goes a page on or to an end of the
        // document selects from the word, as a click does there: the keys
        // that go by letters, words and lines do not)
        const picked = this.picked
        if (moves && picked !== null && picked.base !== null && picked.lost && event.shiftKey) {
          const mac = /Mac|iP(hone|ad|od)/.test(this.win.navigator.platform || '')
          // (so does the up arrow in the first line and the down arrow in the last, which go to the document's end)
          const far = /^Page/.test(event.key) || (/^(Home|End)$/.test(event.key) ? mac || event.ctrlKey : /^Arrow(Up|Down)$/.test(event.key) && ((mac && event.metaKey) || this.inEdgeLine(event.key === 'ArrowUp')))
          if (far) {
            picked.was = this.selectionRuns()
            picked.from = this.safeSelectedRange()
            setTimeout(() => { if (this.picked === picked && !this.destroyed && this.isFocused()) this.extendByWords(picked, true) }, 0)
          }
        }
        return
      }
      if (event.button !== 0) return
      if (event.type === 'mousedown') {
        // (a triple click picks the paragraph, and Shift and a click then go on by paragraphs)
        if (!event.shiftKey) this.picked = event.detail === 2 || event.detail === 3 ? { base: null, lost: false, more: false, lines: event.detail === 3 } : null
        else if (this.picked !== null) { this.picked.more = true; this.picked.was = this.selectionRuns(); this.picked.from = this.safeSelectedRange() }
        return
      }
      const picked = this.picked
      if (picked === null) return
      if (picked.base === null) {
        const range = this.safeSelectedRange()
        picked.base = range && range[0] < range[1] ? this.selectionToRelative() : null
        if (picked.base === null) this.picked = null
      } else if (picked.more) {
        picked.more = false
        // (once the browser is done with the click: set inside it, Firefox began its next Shift and click at the top of the document)
        if (picked.lost) setTimeout(() => { if (this.picked === picked && !this.destroyed && this.isFocused()) this.extendByWords(picked) }, 0)
      }
    }
    element.addEventListener('mousedown', this.onPick, true)
    element.addEventListener('keydown', this.onPick, true)
    element.addEventListener('blur', this.onPick, true)
    element.ownerDocument.defaultView.addEventListener('mouseup', this.onPick, true)
    // A menu opened on the editor (the right button, a long press): the
    // browser's own menu offers its corrections for the word that was
    // clicked, which it has marked in the text that is there, and a render
    // by Trix replaces that text: the correction then picked does nothing.
    // So the others' changes wait while the menu is open. Nothing says
    // when it closes: the next thing the user does (the mouse moved, a key,
    // the correction itself arriving) is taken for that, and ten seconds
    // at the most.
    this.menu = false
    this.menuTimer = null
    const endMenu = () => {
      if (!this.menu) return
      this.menu = false
      clearTimeout(this.menuTimer)
      this.pressed = true
      this.onMouseUp()
    }
    this.onContextMenu = (event) => {
      if (this.destroyed || !event.target || !this.element.contains(event.target)) return
      this.pressed = false
      this.menu = true
      this.hold()
      clearTimeout(this.menuTimer)
      this.menuTimer = setTimeout(endMenu, 10000)
    }
    this.onMenuEnd = endMenu
    // Where the caret is in a text field that has the focus (see
    // setDocumentRemote), noted when the user does something in it: after a
    // render by Trix the field itself can say 0.
    this.fieldCaret = null
    this.onFieldEvent = (event) => {
      const field = event.target
      try {
        if (field && field !== element && (field.nodeName === 'TEXTAREA' || field.nodeName === 'INPUT') && typeof field.selectionStart === 'number') {
          this.fieldCaret = { element: field, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection }
        }
      } catch (e) {}
    }
    for (const type of ['input', 'keyup', 'mouseup', 'focusin']) element.ownerDocument.addEventListener(type, this.onFieldEvent, true)
    element.addEventListener('mousedown', this.onMouseDown)
    // The up and down arrows keep to a column: the browser remembers how
    // far across the caret was when the user set out, and goes back to it
    // after a short line. It forgets when the selection is set by a script,
    // which a render by Trix does, so after someone else's change (anywhere
    // in the document) the caret came down from a short line at that
    // line's end and not in its old column (Chromium and Safari). The
    // binding remembers the column too, and after such a change puts the
    // caret, once the browser has moved it a line, at that column of the
    // line.
    // Whether the selection was last moved with Shift and the keys, which
    // gives it a direction (see setDocumentRemote). One made with the mouse
    // has none on a Mac.
    this.keySelected = false
    // (and whether the last key was the one that goes to the end of the line: see atLineEnd)
    this.lineEndKey = false
    // (and whether it was the one before the last: see onGoalKey)
    this.lineEndWas = false
    // (and whether the end a selection began at is at a line's end: Firefox, see followLineEnd)
    this.lineEndBegan = false
    this.onDirectionKey = (event) => {
      // (Trix makes up a press on a toolbar button for a key that has
      // one. After the one for bold it draws the selection again, as a
      // range without a direction; after the undo key that undoes nothing
      // it leaves it as it is.)
      if (event.type !== 'keydown' && event.isTrusted === false && /^z$/i.test(this.lastKey || '')) return
      if (event.type === 'keydown') this.lastKey = event.key
      if (event.type !== 'keydown') { this.keySelected = false; this.lineEndKey = false; this.lineEndWas = false; this.lineEndBegan = false; this.draggedBack = false; this.draggedWas = false; return }
      if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') return
      // (a selection dragged backwards that was put back as a bare range after someone else's change: see setDocumentRemote)
      this.draggedWas = this.draggedBack
      this.draggedBack = false
      this.lineEndWas = this.lineEndKey
      // (and whether the selection this key finds was made with Shift and the keys: see onGoalKey)
      this.keyWas = this.keySelected
      // (A key that leaves the selection as it is, the one that copies
      // or the one for bold, leaves it its direction too.)
      if (event.shiftKey && (/^(Arrow|Home|End|PageUp|PageDown)/.test(event.key) || (event.ctrlKey && !event.metaKey && /^[npfbae]$/i.test(event.key || '') && /Mac|iPhone|iPad/.test(this.win.navigator.platform || '')))) this.keySelected = true
      else if (this.keySelected) {
        const place = () => { try { const l = this.controller.selectionManager.getLocationRange({ strict: false }); const r = l ? this.composition.document.rangeFromLocationRange(l) : null; return r ? r.join() : null } catch (e) { return null } }
        const was = place()
        setTimeout(() => { if (was === null || place() !== was) this.keySelected = false }, 0)
      }
      // (With Shift at the line's end the key before took the caret to, it does nothing, and in Safari the caret is still at that end. In Chromium it counts as the start of the lower line from then on.)
      this.lineEndKey = (!event.shiftKey || (this.lineEndKey && !/Chrom(e|ium)\//.test(this.win.navigator.userAgent))) && !event.altKey && (event.key === 'End' || (event.key === 'ArrowRight' && !!event.metaKey))
      if (GECKO.test(this.win.navigator.userAgent)) this.followLineEnd(event)
    }
    element.addEventListener('keydown', this.onDirectionKey, true)
    // (a click at the end of a line that goes on in the next puts the
    // caret at that line's end too, which is seen from where the click
    // was)
    this.onLineEndClick = (event) => {
      try {
        if (this.destroyed || event.button !== 0) return
        const selection = this.win.getSelection()
        if (!selection || selection.rangeCount === 0 || !selection.isCollapsed || !this.element.contains(selection.anchorNode)) return
        const wrap = this.atWrap(selection)
        if (wrap !== null && event.clientY < wrap.after.top) { this.lineEndKey = true; this.lineEndBegan = true }
      } catch (e) {}
    }
    element.addEventListener('mouseup', this.onLineEndClick)
    this.goal = null
    this.onGoalKey = (event) => {
      // (a modifier going down on its way to the next arrow is not another key)
      if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') return
      // (with Shift too, which takes the end of the selection up or down)
      // (On a Mac, with Shift and Alt, the two arrows take the end of
      // the selection a paragraph up or down in its column, as they take
      // it a line without Alt: the same keys to the binding. Without
      // Shift they go to a paragraph's start or end, and that is the
      // column from there on, as after any other move.)
      // (On a Mac, Ctrl and N and Ctrl and P are the down and the up arrow, with Shift too.)
      const emacs = !!event.ctrlKey && !event.altKey && !event.metaKey && /Mac|iPhone|iPad/.test(this.win.navigator.platform || '') ? (/^n$/i.test(event.key || '') ? 'ArrowDown' : /^p$/i.test(event.key || '') ? 'ArrowUp' : null) : null
      const key = emacs || event.key
      const para = (key === 'ArrowUp' || key === 'ArrowDown') && !!event.altKey && !!event.shiftKey && !event.metaKey && !event.ctrlKey && /Mac|iPhone|iPad/.test(this.win.navigator.platform || '')
      const vertical = para || emacs !== null || ((key === 'ArrowUp' || key === 'ArrowDown') && !event.altKey && !event.metaKey && !event.ctrlKey)
      if (this.composing || this.destroyed || GECKO.test(this.win.navigator.userAgent)) { this.goal = null; return }
      if (!vertical) {
        // (Another key ends the walk if it moves the caret or changes the
        // text. One that does nothing, the left arrow at the very start or
        // the key to the line's end at a line's end, leaves the browser
        // its column.)
        const goal = this.goal
        if (goal === null) return
        // (Chromium on a Mac does lose it at the key to the line's start
        // or end that does nothing, where that comes with Shift after a
        // key without, or without after one with.)
        const edge = event.key === 'Home' || event.key === 'End' || (event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
        if (edge && goal.shift !== !!event.shiftKey && directionless(this.win) && /Chrom(e|ium)\//.test(this.win.navigator.userAgent)) { this.goal = null; return }
        goal.shift = !!event.shiftKey
        try {
          // (by its place in the text: after someone else's change the
          // caret Trix has put back can be the same place under another
          // node than the one the browser's key leaves it under)
          const place = () => { const l = this.controller.selectionManager.getLocationRange({ strict: false }); const r = l ? this.composition.document.rangeFromLocationRange(l) : null; return r ? r.join() : null }
          // (and by where it is drawn: at the end of a block, Shift and
          // the right arrow take the end of the selection to the start of
          // the next, which Trix counts as the same place, and the
          // browser's column is gone)
          const drawn = () => { const r = this.caretRect(); return r === null ? null : Math.round(r.left) + ',' + Math.round(r.top) }
          const was = place()
          const rect = drawn()
          const text = this.composition.document
          setTimeout(() => {
            if (this.goal !== goal) return
            if (this.composition.document !== text || was === null || place() !== was || drawn() !== rect) this.goal = null
          }, 0)
        } catch (e) { this.goal = null }
        return
      }
      // (Without Shift and with something selected, the browser on a Mac
      // first puts the caret at the start of the selection, or for the
      // down arrow at its end, and goes a line from there: in the column it
      // has, if the selection was made with these keys. Elsewhere it goes
      // from the end that was last moved.)
      // (A column it has not, it takes from the selection: in Chromium
      // that of the end that was last moved, for either arrow, and in
      // Safari that of the selection's start. The walk begins at that end.)
      let end
      let across
      let dragged = false
      try {
        const selection = this.win.getSelection()
        if (!event.shiftKey && selection.rangeCount > 0 && !selection.isCollapsed) {
          if (directionless(this.win)) end = key === 'ArrowUp' ? 'start' : 'end'
          // (Safari's column is the start's off the Mac too)
          if (!/Chrom(e|ium)\//.test(this.win.navigator.userAgent)) across = 'start'
          // (A selection dragged backwards with the mouse was put back
          // after someone else's change without its direction, and
          // Chromium now takes the column from its end: the binding
          // takes it from the start, where the drag ended, and has the
          // walk put the caret there after the key.)
          else if (this.draggedWas && this.goal === null) { across = 'start'; dragged = true }
        }
      } catch (e) {}
      // (With Shift, on a Mac, a selection that was not made with Shift
      // and the keys, one dragged or double-clicked, has no end that
      // moves yet: the up arrow takes its start up and the down arrow its
      // end down, whichever way it was made, and the column is that
      // end's.)
      let loose
      try {
        const selection = this.win.getSelection()
        if (event.shiftKey && selection.rangeCount > 0 && !selection.isCollapsed && directionless(this.win) && !this.keyWas) loose = key === 'ArrowUp' ? 'start' : 'end'
      } catch (e) {}
      const here = this.caretRect(end || loose)
      if (here === null) { this.goal = null; return }
      let wrap = null
      if (loose !== undefined) this.goal = null
      if (this.goal === null) {
        // (Setting out from the end of a line that goes on in the next:
        // the column is that end's, and the walk has to begin there and
        // not at the start of the next line, which is the same place in
        // the text.)
        // (Known from the key or click that took the caret there: asking
        // the browser here changes where it takes the arrow.)
        try {
          const selection = this.win.getSelection()
          if (this.lineEndWas && selection.isCollapsed && typeof selection.modify === 'function') wrap = this.atWrap(selection)
        } catch (e) { wrap = null }
        const set = across === end ? here : this.caretRect(across)
        if (set === null) return
        this.goal = { x: wrap !== null ? wrap.before.right : set.left, broken: dragged, from: this.caretPlace(across || loose), fromEnd: wrap !== null }
      }
      const goal = this.goal
      goal.shift = !!event.shiftKey
      // (where the caret is drawn before the key: at the end of the line above, when it set out from there or an arrow took it there)
      let from = wrap !== null ? wrap.before : goal.line ? { left: here.left, right: here.right, top: goal.line.top, bottom: goal.line.bottom, height: goal.line.height } : here
      // (An arrow without Shift that sets out from the end of the
      // selection the keys did not move: that end's own line, and not the
      // one the other end was taken to. Where it is the selection's end,
      // at the end of a line that goes on in the next, the browser takes
      // it for the end of the upper line, whatever key or script put it
      // there. Safari does so with the end the keys moved as well;
      // Chromium leaves the caret there, at the start of the lower line.)
      if (end === undefined && !event.shiftKey && key === 'ArrowDown' && !/Chrom(e|ium)\//.test(this.win.navigator.userAgent)) {
        // (off the Mac, Safari's down arrow from the end the keys moved, where that is the selection's end)
        try {
          const selection = this.win.getSelection()
          if (selection.rangeCount > 0 && !selection.isCollapsed && this.selectionRuns() !== 'back') {
            const upper = this.atWrap(selection, true)
            if (upper !== null) from = upper.before
          }
        } catch (e) {}
      }
      if (end !== undefined) {
        try {
          const selection = this.win.getSelection()
          const back = this.selectionRuns() === 'back'
          const moved = end === 'start' ? back : !back
          if (!moved) from = here
          if (end === 'end' && (!moved || !/Chrom(e|ium)\//.test(this.win.navigator.userAgent))) {
            const upper = this.atWrap(selection, moved)
            if (upper !== null) from = upper.before
          }
        } catch (e) {}
      }
      const down = key === 'ArrowDown'
      // (where the selection began, if something is selected)
      let began = null
      // (and its two ends in the text, for a key pressed with Shift: see walkFrom)
      let prior = null
      try {
        const sel = this.win.getSelection()
        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
          began = [sel.anchorNode, sel.anchorOffset]
          const range = event.shiftKey ? this.safeSelectedRange() : null
          const back = loose !== undefined ? loose === 'start' : this.selectionRuns() === 'back'
          if (range && range[0] !== range[1]) prior = back ? { base: range[1], focus: range[0] } : { base: range[0], focus: range[1] }
          if (loose !== undefined) { const all = sel.getRangeAt(0); began = back ? [all.endContainer, all.endOffset] : [all.startContainer, all.startOffset] }
        }
      } catch (e) {}
      // (whether the end that moves is in the first paragraph, for the up arrow with Shift and Alt, or in the last, for the down arrow)
      let edgePara = false
      if (para) {
        try {
          const range = this.safeSelectedRange()
          const text = this.composition.document.toString()
          const at = !range ? null : this.selectionRuns() === 'back' ? range[0] : range[1]
          if (at === null) edgePara = true
          else if (down) { const next = text.indexOf('\n', at); edgePara = next < 0 || next >= text.length - 1 } else edgePara = text.lastIndexOf('\n', at - 1) < 0
        } catch (e) { edgePara = true }
      }
      // (The browser's column is gone after a change that came before this
      // key. One that comes after it, before the timer below, finds the
      // caret where the browser has put it with its own column.)
      const lost = goal.broken
      // (after the browser has moved the caret)
      setTimeout(() => {
        if (this.goal !== goal || this.destroyed || !this.isFocused()) return
        // (The editor moved the caret for this key itself, as into and out
        // of a table: the browser's column is where it put it, from here on.)
        if (event.defaultPrevented) {
          try { const now = this.caretRect(); if (now !== null) goal.x = now.left } catch (e) {}
          return
        }
        // (the line the browser took it to: see lineRect)
        let landed = null
        try { landed = this.lineRect(this.win.getSelection(), down, from.top); goal.line = landed } catch (e) {}
        // (Safari: the end of a selection that Shift and an arrow took
        // to the end of a line that goes on in the next counts as the
        // start of the lower line for the key that follows, whichever
        // way this one came)
        const lowerLine = () => {
          try {
            const sel = this.win.getSelection()
            if (!event.shiftKey || !sel || sel.isCollapsed || /Chrom(e|ium)\//.test(this.win.navigator.userAgent)) return
            const lower = this.atWrap(sel, true)
            if (lower !== null && goal.line) goal.line = { left: lower.after.left, top: lower.after.top, bottom: lower.after.bottom, height: lower.after.height }
          } catch (e) {}
        }
        // (Shift, Alt and the arrow in the first paragraph or the last
        // take the end of the selection to the document's start or end,
        // and that is where it belongs.)
        if (edgePara) return
        if (!lost) { lowerLine(); return }
        try {
          // (Shift and the arrow took the end of a selection to the place it began at: still a selection for the walk, from that place)
          const sel = this.win.getSelection()
          const met = !!event.shiftKey && began !== null && !!sel && sel.isCollapsed && sel.anchorNode === began[0] && sel.anchorOffset === began[1]
          if (this.keepColumn(goal.x, from, goal.from, goal.fromEnd, landed, met, prior)) goal.broken = false
          const end = this.caretRect()
          if (end !== null && landed !== null && goal.line !== null) goal.line = { left: end.left, top: landed.top, bottom: landed.bottom, height: landed.height }
          // (come to the place the selection began at: the lower line, where a line ends there. See walkFrom.)
          const after = this.win.getSelection()
          if (event.shiftKey && began !== null && after && after.isCollapsed && directionless(this.win)) {
            const lower = this.atWrap(after, true)
            if (lower !== null) goal.line = { left: lower.after.left, top: lower.after.top, bottom: lower.after.bottom, height: lower.after.height }
          }
          lowerLine()
        } catch (e) {}
      }, 0)
    }
    this.onGoalEnd = () => { this.goal = null }
    element.addEventListener('keydown', this.onGoalKey, true)
    for (const type of ['mousedown', 'beforeinput', 'blur']) element.addEventListener(type, this.onGoalEnd, true)
    // A key that was not followed by anything typed (an arrow key, the key
    // for bold) since Trix last changed its document for something typed:
    // the selection may have moved since. See hearSelection.
    this.movedSinceInput = false
    this.onMovedKey = (event) => {
      if (event.type !== 'keydown') this.movedSinceInput = false
      else if (!['Shift', 'Meta', 'Control', 'Alt', 'CapsLock'].includes(event.key)) this.movedSinceInput = true
    }
    for (const type of ['keydown', 'beforeinput', 'compositionstart']) element.addEventListener(type, this.onMovedKey, true)
    this.win = element.ownerDocument.defaultView
    // (and if the button came up where no mouseup says so: a menu opening, the next move without it, or the window losing the focus)
    for (const type of ['mouseup', 'dragend', 'drop', 'blur']) this.win.addEventListener(type, this.onMouseUp, true)
    this.win.addEventListener('contextmenu', this.onContextMenu, true)
    // (a click anywhere, a button of the toolbar too: Trix draws the selection again for what the button does, as a range without a direction)
    this.win.addEventListener('mousedown', this.onDirectionKey, true)
    for (const type of ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'beforeinput']) this.win.addEventListener(type, this.onMenuEnd, true)
    this.win.addEventListener('mousemove', this.onMouseMove, true)

    // opts.undoManager: the app's own Y.UndoManager (one for several
    // editors, say). It is told to track this binding, and is the app's to
    // destroy.
    this.ownsUndo = !opts.undoManager
    this.undoManager = opts.undoManager || new Y.UndoManager(ytext, {
      trackedOrigins: new Set([this]),
      captureTimeout: opts.captureTimeout ?? 500
    })
    if (!this.ownsUndo) this.undoManager.addTrackedOrigin(this)
    this.capturePause = this.undoManager.captureTimeout
    this.onStackAdded = (e) => {
      // (The selection as it was before the step, which Trix tells of just
      // before it changes anything: see recordUndoEntry. Read here, after
      // the change, Trix could still have the selection of before in a text
      // that had changed, and undoing a word deleted in Firefox selected the
      // six letters after it.)
      e.stackItem.meta.set('selection', this.undoSelection || this.selectionToRelative())
      this.undoSelection = null
      this.updateActions()
    }
    this.onStackPopped = (e) => {
      // (Nothing thrown here may reach Yjs: it calls this before it has
      // noted that the step is done with, and after an error every later
      // undo did nothing at all. See runUndo.)
      try {
        const sel = e.stackItem.meta.get('selection')
        // (After a redo the caret goes behind what the step put back, as
        // in Trix alone: left where it was when the step was undone, in
        // front of it, what was typed next came before the words that had
        // just come back.)
        // (the selection is put back as a range without a direction)
        this.keySelected = false
        const after = e.type === 'redo' ? this.endOfChange(e) : null
        if (after !== null && this.isFocused()) {
          try { this.editor.setSelectedRange([after, after]) } catch (err) {}
        } else if (sel && this.isFocused()) this.restoreSelection(sel)
        this.updateActions()
      } catch (err) { console.error('y-trix: the selection of an undo step could not be put back', err) }
    }
    this.undoManager.on('stack-item-added', this.onStackAdded)
    this.undoManager.on('stack-item-popped', this.onStackPopped)
    this.patchUndo()
    // A browser that translates the page rewrites the text in the editor,
    // Trix takes that for typing, and the translation would be written to
    // the shared document, for everyone. So the editor is marked as not to
    // be translated while it is bound.
    this.translate = element.getAttribute('translate')
    element.setAttribute('translate', 'no')

    // opts.attachments === false: this editor takes no files, and an
    // attachment in the shared document (anyone can put one there) is shown
    // as U+FFFD, like any other embed it does not show.
    this.noAttachments = opts.attachments === false
    this.onFileAccept = (event) => { if (this.noAttachments) event.preventDefault() }
    element.addEventListener('trix-file-accept', this.onFileAccept)

    this.onYChange = (event, tr) => {
      if (this.destroyed) return
      this.scheduleVerify()
      if (tr.origin === this || tr.origin === this.inPlace) return
      if (this.held) return // shown when the composition ends
      // (A change to the shared text made from inside Trix's notice of
      // another one: the app's code undoing something in a trix-change
      // handler. It is drawn when the first one is in.)
      if (this.settingRemote) { this.remoteAgain = true; return }
      const before = this.debug ? this.debugState() : ''
      try {
        this.applyRemote(event)
      } catch (e) {
        // Whatever a peer sent, keep going: show what Y holds.
        console.error('y-trix: applying a remote change failed', e)
        try { this.renderAll() } catch (e2) { console.error('y-trix: redraw failed', e2) }
      }
      if (this.debug) {
        // what the transaction added and deleted, read from the items themselves
        const items = []
        for (let item = /** @type {any} */ (ytext)._start; item !== null; item = item.right) {
          const added = item.id.clock >= (tr.beforeState.get(item.id.client) || 0)
          const deleted = Y.isDeleted(tr.deleteSet, item.id)
          if (added || deleted) items.push(`${added ? '+' : ''}${deleted ? '-' : ''}${item.deleted ? 'x' : ''}${item.id.client % 1000}:${item.id.clock}:${item.length}:${JSON.stringify(item.content.str ?? item.content.key ?? 'embed')}`)
        }
        this.check('remote', `${before} origin ${String(tr.origin && tr.origin.constructor ? tr.origin.constructor.name : tr.origin)}${tr.local ? ' local' : ''} delta ${JSON.stringify(event.delta).slice(0, 600)} items ${items.join(' ').slice(0, 600)}`)
      }
    }
    ytext.observe(this.onYChange)

    // Initial state: Y wins if it has content, otherwise Y takes the editor's.
    this.lastDoc = composition.document
    if (ytext.length > 0) {
      this.renderAll()
    } else if (!composition.document.isEmpty()) {
      this.flushLocal()
    }

    if (this.awareness) this.setupAwareness()
    this.resolveReady(this)
  }

  isFocused () {
    return this.element.ownerDocument.activeElement === this.element
  }

  /**
   * Trix hears that the selection moved a moment after the key or the
   * click that moved it. A remote change that arrives in between was drawn
   * with the selection Trix still knew of: the words the user had just left
   * with an arrow key were selected again, and the next key typed replaced
   * them. So Trix is told now, the way its own listener would tell it. Not
   * while it is in the middle of something of its own (a key it is
   * handling, a render it has put off, an input method at work): the page
   * is not what its document says then.
   * (A render put off is the letter just typed, drawn at the next frame,
   * and Trix has noted where the caret goes then. But a key that moves the
   * selection can come before that frame, an arrow key that leaves a
   * selection made after the letter: Trix's own listener hears of that
   * while the render waits, and so does this. Not told, Trix had the
   * selection the arrow key left, the change put it back on the page, and
   * the next letter replaced it.)
   */
  hearSelection () {
    try {
      const manager = this.controller.selectionManager
      const input = this.controller.inputController
      if (!manager || manager.paused || manager.lockedLocationRange || this.controller.handlingInput) return
      if (input && ((input.scheduledRender && !this.movedSinceInput) || (typeof input.isComposing === 'function' && input.isComposing()))) return
      if (this.composing || !this.isFocused()) return
      if (typeof manager.selectionDidChange === 'function') manager.selectionDidChange()
    } catch (e) {}
  }

  /** The selection as Trix has it, without what the binding keeps for it while the keyboard is elsewhere. */
  trixSelectedRange () {
    const location = this.origGetLocationRange ? this.origGetLocationRange() : this.composition.getLocationRange()
    return location ? this.composition.document.rangeFromLocationRange(location) : null
  }

  /**
   * Where Trix is to put what comes next, when the keyboard is elsewhere
   * and someone else has changed the document since: the place Trix
   * remembers, carried through their changes (see applyRemote). Null when
   * Trix's own answer stands: the editor has the keyboard, a dialog holds
   * the selection, or Trix has noted a selection of its own since.
   */
  awayLocation (options) {
    if (this.awayRange === null || this.destroyed || this.applyingRemote) return null
    try {
      const manager = this.controller.selectionManager
      if (this.composition.targetLocationRange || manager.lockedLocationRange || (options && options.strict === false)) return null
      if (this.awayFrom !== manager.currentLocationRange || this.isFocused()) { this.awayRange = null; return null }
      const document = this.composition.document
      const last = Math.max(0, document.getLength() - 1)
      return document.locationRangeFromRange([Math.min(this.awayRange[0], last), Math.min(this.awayRange[1], last)])
    } catch (e) { return null }
  }

  /** Where the caret is drawn (the end of the selection that moves, when something is selected), or null when it is not in the editor. */
  caretRect (end) {
    const selection = this.element.ownerDocument.defaultView.getSelection()
    if (!selection || selection.rangeCount === 0 || !this.element.contains(selection.focusNode) || !this.element.contains(selection.anchorNode)) return null
    const range = this.element.ownerDocument.createRange()
    // (WebKit can still say where the selection was in a text that has
    // since become shorter, a place the range does not take: no caret then)
    try {
      // (`end`: the start or the end of the selection, whichever way it was made)
      if (end === 'start' || end === 'end') {
        const all = selection.getRangeAt(0)
        if (end === 'start') range.setStart(all.startContainer, all.startOffset); else range.setStart(all.endContainer, all.endOffset)
      } else range.setStart(selection.focusNode, selection.focusOffset)
    } catch (e) { return null }
    range.collapse(true)
    let rect = range.getClientRects()[0]
    if (!rect) {
      // (The caret is in an element. At the start of a block, where Trix
      // puts it after a render, it is before the comment Trix marks the
      // block with: it is drawn at the first letter after that.)
      let node = range.startContainer.nodeType === 1 ? range.startContainer.childNodes[range.startOffset] || range.startContainer : range.startContainer.parentNode
      while (node && node.nodeType === 8 && node.nextSibling) node = node.nextSibling
      if (node && node.nodeType === 3 && node.length > 0) {
        range.setStart(node, 0)
        range.setEnd(node, 1)
        const letter = range.getClientRects()[0]
        if (letter) rect = { left: letter.left, right: letter.left, top: letter.top, bottom: letter.bottom, width: 0, height: letter.height }
      } else {
        // (an empty line: before a line break)
        rect = node && node.nodeType === 1 ? node.getBoundingClientRect() : null
      }
    }
    return rect && (rect.height > 0 || rect.width > 0) ? rect : null
  }

  /** Where the caret is in the shared text (the end of the selection that moves), as a place that stays with its text; or null. */
  caretPlace (end) {
    try {
      const range = this.safeSelectedRange()
      const selection = this.element.ownerDocument.defaultView.getSelection()
      if (!range || !selection || selection.rangeCount === 0) return null
      const order = this.element.ownerDocument.createRange()
      order.setStart(selection.focusNode, selection.focusOffset)
      order.setEnd(selection.anchorNode, selection.anchorOffset)
      const at = end === 'start' ? range[0] : end === 'end' ? range[1] : order.collapsed ? range[1] : range[0]
      return Y.createRelativePositionFromTypeIndex(this.wtext, Math.max(0, Math.min(at, this.wtext.length)), -1)
    } catch (e) { return null }
  }

  /**
   * Where the caret (the end of the selection that moves) is drawn after
   * it was taken a line down or up from the line at `top`. Where a line
   * ends and its paragraph goes on, the place in the text is in two
   * lines, and the page only tells of the lower one: it is the upper one
   * when that is the next line on the way.
   */
  lineRect (selection, down, top) {
    const rect = this.caretRect()
    if (rect === null) return null
    let wrap = null
    try { wrap = this.atWrap(selection, true) } catch (e) {}
    if (wrap === null) return rect
    const upper = down ? wrap.before.top > top + 1 : !(wrap.after.top < top - 1)
    const line = upper ? wrap.before : wrap.after
    return { left: upper ? wrap.before.right : rect.left, top: line.top, bottom: line.bottom, height: line.height }
  }

  /**
   * The browser's own way to the line the caret is in now, gone again from
   * where the user set out with the arrows (`from`, where the caret was
   * `x` across): the caret is put there and taken a line at a time, as the
   * keys took it, which leaves it where the browser would have with the
   * column it has forgotten, and gives the browser that column back for
   * the keys to come. False, with the selection as it was, when that place
   * is gone or has moved, or the line is not reached.
   */
  walkFrom (from, x, now, fromEnd = false, cameDown = false, extend = null, prior = null, single = false) {
    const selection = this.element.ownerDocument.defaultView.getSelection()
    if (!from || !selection || typeof selection.modify !== 'function' || selection.rangeCount === 0) return false
    const was = [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset]
    const view = this.element.ownerDocument.defaultView
    // (A selection whose end set out from a line's end: the walk is done
    // with a caret, and the selection made to where that came. Taken there
    // as the end of a selection, it goes astray in Safari when the walk
    // passes the place the selection began at, and in Chromium it has
    // another column than the caret the key to the line's end left there.)
    // (`extend`: the key was pressed with Shift. The selection can be a
    // caret all the same, where the browser took its end to the place it
    // began at, and is walked as a selection from there. Something
    // selected is never walked as a caret, whatever the key was: by now
    // it can be another selection than the key left.)
    const selecting = !selection.isCollapsed || extend === true
    const alone = selecting && (fromEnd || single)
    const caret = !selecting || alone
    // (the page is not to scroll to where the walk begins)
    const scroll = [view.scrollX, view.scrollY, this.element.scrollLeft, this.element.scrollTop]
    let reached = false
    // (the line the walk came to)
    let came = null
    try {
      const index = this.relativeToIndex(from)
      const document = this.composition.document
      const start = index === null ? null : this.controller.selectionManager.createDOMRangeFromLocationRange(document.locationRangeFromRange([index, index]))
      if (start) {
        // (Taken away first: set to what it already is, the selection
        // counts as unchanged, and the browser goes on with the column it
        // took for the key, which is the wrong one.)
        // (the caret at where the walk begins; set out from a line's end, at the end of the line before, which is the same place: a character back and on to the line's end)
        const place = () => { const l = this.controller.selectionManager.getLocationRange({ strict: false }); const r = l ? document.rangeFromLocationRange(l) : null; return r ? r.join() : null }
        let wrap = null
        const begin = () => {
          selection.removeAllRanges()
          if (caret) selection.setBaseAndExtent(start.startContainer, start.startOffset, start.startContainer, start.startOffset)
          else selection.setBaseAndExtent(was[0], was[1], start.startContainer, start.startOffset)
          if (!fromEnd) return true
          wrap = this.atWrap(selection, true)
          const want = place()
          if (wrap === null || want === null) return false
          // (a selection that begins at this very place is a caret for now)
          const how = caret || selection.isCollapsed ? 'move' : 'extend'
          selection.modify(how, 'backward', 'character')
          selection.modify(how, 'forward', 'lineboundary')
          return place() === want
        }
        const begun = begin()
        let at = !begun ? null : fromEnd ? { left: x, top: wrap.before.top, bottom: wrap.before.bottom, height: wrap.before.height } : this.caretRect()
        const origin = begun ? place() : null
        if (at !== null && Math.abs(at.left - x) < 1) {
          const down = now.top > at.top
          // (Back in the line the user set out from: a line away and
          // back, as the keys went. Safari does not come back to the very
          // place.)
          if (Math.abs(at.top - now.top) < 2) {
            // (and back the way the key came: the browser does not come to the same place from above as from below)
            for (const first of cameDown ? ['backward', 'forward'] : ['forward', 'backward']) {
              selection.modify(caret ? 'move' : 'extend', first, 'line')
              // (The end of the selection came to the place it began at,
              // and the browser's column is gone with that: the walk is
              // done over with a caret, and the selection made
              // afterwards.)
              if (!caret && selection.isCollapsed) {
                selection.setBaseAndExtent(was[0], was[1], was[2], was[3])
                return this.walkFrom(from, x, now, fromEnd, cameDown, extend, prior, true)
              }
              const away = this.lineRect(selection, first === 'forward', at.top)
              if (away === null) break
              if (Math.abs(away.top - at.top) < 2) continue
              selection.modify(caret ? 'move' : 'extend', first === 'forward' ? 'backward' : 'forward', 'line')
              const back = this.lineRect(selection, first !== 'forward', away.top)
              reached = back !== null && Math.abs(back.top - now.top) < 2
              break
            }
            // (Set out from a line's end, Safari does not come back to
            // it: it is put there again. Chromium comes back a letter
            // short of it, with the keys as well.)
            if (fromEnd && !/Chrom(e|ium)\//.test(view.navigator.userAgent) && (!reached || place() !== origin)) reached = begin()
            if (!reached) at = null
          }
          for (let lines = 0; lines < 80 && !reached && at !== null; lines++) {
            if (Math.abs(at.top - now.top) < 2) { reached = true; break }
            if (down ? at.top > now.top : at.top < now.top) break
            selection.modify(caret ? 'move' : 'extend', down ? 'forward' : 'backward', 'line')
            // (and so it is where the walk passes that place on its way)
            if (!caret && selection.isCollapsed) {
              selection.setBaseAndExtent(was[0], was[1], was[2], was[3])
              return this.walkFrom(from, x, now, fromEnd, cameDown, extend, prior, true)
            }
            const next = this.lineRect(selection, down, at.top)
            if (next === null || Math.abs(next.top - at.top) < 1) break
            at = next
          }
          came = at
        }
      }
    } catch (e) { reached = false }
    if (!reached) {
      try { selection.setBaseAndExtent(was[0], was[1], was[2], was[3]) } catch (e) {}
    } else if (alone) {
      try {
        selection.setBaseAndExtent(was[0], was[1], selection.focusNode, selection.focusOffset)
        // (The end of a selection that the browser's own key takes down
        // to the start of a block is before the block's first node, which
        // Trix counts as the end of the block before, without the break
        // between the two: the caret that was walked there is in the
        // block's text, and is put before it. So it is in Chromium;
        // Safari's key leaves it in the text.)
        if (/Chrom(e|ium)\//.test(view.navigator.userAgent) && !selection.isCollapsed && selection.focusNode && selection.focusNode.nodeType === 3 && selection.focusOffset === 0 && this.selectionRuns() !== 'back') {
          const text = selection.focusNode
          const block = text.parentElement ? text.parentElement.closest('li, blockquote, pre, h1, div') : null
          if (block && block !== this.element && this.element.contains(block)) {
            const first = this.element.ownerDocument.createTreeWalker(block, 4 /* NodeFilter.SHOW_TEXT */).nextNode()
            if (first === text) selection.setBaseAndExtent(was[0], was[1], block, 0)
          }
        }
        // (Off the Mac the end of a selection can come to the place it
        // began at with a key of its own, and where that is the end of
        // the line the walk came to, the caret is at that end.)
        if (selection.isCollapsed && came !== null && !directionless(view)) {
          const wrap = this.atWrap(selection, true)
          if (wrap !== null && Math.abs(came.top - wrap.before.top) < 2) this.moveToLineEnd(selection)
        }
      } catch (e) {}
    }
    // (On a Mac, Shift and an arrow never take the end of a selection past
    // the place it began at in one key: it stops there, as a caret, and
    // the next key goes on from it. The walk comes straight from where the
    // user set out and does not stop, so it is stopped here: `prior` is
    // the selection the key was pressed on.)
    // (And where the walk itself came to that place, the caret is at
    // the start of the lower line, where a line ends there, as the
    // browser's key leaves it.)
    let stopped = false
    if (reached && selecting && selection.isCollapsed && directionless(view)) {
      try { selection.removeAllRanges(); selection.collapse(was[0], was[1]); stopped = true } catch (e) {}
    }
    if (reached && selecting && prior !== null && directionless(view)) {
      try {
        // (asked of the page: Trix has not heard of the walk yet)
        const location = this.controller.selectionManager.getLocationRange({ strict: false })
        const range = location ? this.composition.document.rangeFromLocationRange(location) : null
        const to = !range ? null : range[0] === range[1] ? range[0] : this.selectionRuns() === 'back' ? range[0] : range[1]
        if (to !== null && (prior.focus < prior.base ? to > prior.base : to < prior.base)) {
          selection.collapse(was[0], was[1])
          stopped = true
        }
      } catch (e) {}
    }
    try {
      if (this.element.scrollLeft !== scroll[2] || this.element.scrollTop !== scroll[3]) { this.element.scrollLeft = scroll[2]; this.element.scrollTop = scroll[3] }
      if (view.scrollX !== scroll[0] || view.scrollY !== scroll[1]) view.scrollTo(scroll[0], scroll[1])
    } catch (e) {}
    // (the browser has its column back unless the selection was only put there)
    return reached && (alone || stopped) ? 'placed' : reached
  }

  /**
   * Puts the caret (or the moving end of the selection) at `x` across in
   * the line it is in, if it is not there (see onGoalKey). True if the
   * browser has its column back as well (see walkFrom).
   */
  keepColumn (x, before, from, fromEnd = false, landed = null, extend = null, prior = null) {
    const now = landed || this.caretRect()
    if (now === null) return false
    // (The browser has not gone to another line: in the first line and the
    // last it goes to the line's start or its end, and that is where the
    // caret belongs.)
    if (before && Math.abs(now.top - before.top) < 2 && Math.abs(now.bottom - before.bottom) < 2) return false
    const walked = this.walkFrom(from, x, now, fromEnd, !!before && now.top > before.top + 1, extend, prior)
    if (walked) return walked === true
    // (Failing that, the place in the line that is nearest the column,
    // which can be a letter away from the browser's: it rounds in a way of
    // its own.)
    if (Math.abs(now.left - x) < 2) return false
    const doc = this.element.ownerDocument
    const y = now.top + now.height / 2
    let node = null
    let offset = 0
    if (typeof doc.caretPositionFromPoint === 'function') {
      const at = doc.caretPositionFromPoint(x, y)
      if (at) { node = at.offsetNode; offset = at.offset }
    } else if (typeof doc.caretRangeFromPoint === 'function') {
      const at = doc.caretRangeFromPoint(x, y)
      if (at) { node = at.startContainer; offset = at.startOffset }
    }
    if (node === null || !this.element.contains(node)) return
    // (not into an attachment, which is not text to put a caret in)
    const el = node.nodeType === 1 ? node : node.parentNode
    if (!el || !el.isContentEditable || (typeof el.closest === 'function' && el.closest('[data-trix-attachment], [data-trix-cursor-target]'))) return
    const range = doc.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    // (and only where Trix knows a place)
    try { if (!this.controller.selectionManager.createLocationRangeFromDOMRange(range)) return } catch (e) { return }
    // (only within the line the browser went to)
    const there = range.getClientRects()[0]
    if (there && (there.bottom <= now.top || there.top >= now.bottom)) return
    // (and only to a place nearer the column than the one the browser chose)
    if (there && Math.abs(there.left - x) >= Math.abs(now.left - x)) return
    const selection = doc.defaultView.getSelection()
    if (selection.focusNode === node && selection.focusOffset === offset) return
    if (selection.isCollapsed && !extend) selection.setBaseAndExtent(node, offset, node, offset)
    else selection.setBaseAndExtent(selection.anchorNode, selection.anchorOffset, node, offset)
    return false
  }

  /**
   * After Shift and a click that followed a double click (see onPick),
   * what the browser would have selected had it not forgotten the double
   * click. Chromium and Safari take the end the click moved on to the edge
   * of the word it is in (a space between words counts as one); Firefox
   * goes by letters. Firefox, and the others off the Mac, keep the word
   * that was double clicked selected whichever side the click is on; on a
   * Mac the click moves the nearer end of the selection, which the browser
   * has done already.
   * @param {{base: {anchor: any, head: any}}} picked
   */
  extendByWords (picked, key = false) {
    try {
      const view = this.element.ownerDocument.defaultView
      const gecko = GECKO.test(view.navigator.userAgent)
      const words = !gecko && typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
      const keep = !directionless(view)
      const a = this.relativeToIndex(picked.base.anchor)
      const h = this.relativeToIndex(picked.base.head)
      // (after a key Trix has not read the selection yet)
      const manager = this.controller.selectionManager
      const read = key ? manager.getLocationRange({ strict: false }) : null
      const now = read ? this.composition.document.rangeFromLocationRange(read) : this.safeSelectedRange()
      if (a === null || h === null || !now) return
      const base = [Math.min(a, h), Math.max(a, h)]
      const string = this.composition.document.toString()
      // (the start and the end of the word `at` is in, or at the start of)
      const word = (at) => {
        const from = string.lastIndexOf('\n', at - 1) + 1
        let to = string.indexOf('\n', at)
        if (to < 0) to = string.length
        for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(string.slice(from, to))) {
          const start = from + part.index
          const end = start + part.segment.length
          if (start <= at && at < end) return [start, end]
        }
        return [at, at]
      }
      // (the end the click moved is the one the page's selection now ends at)
      const domSel = view.getSelection()
      if (domSel.rangeCount === 0 || !domSel.anchorNode || !domSel.focusNode) return
      const order = this.element.ownerDocument.createRange()
      order.setStart(domSel.focusNode, domSel.focusOffset)
      order.setEnd(domSel.anchorNode, domSel.anchorOffset)
      const back = !order.collapsed
      // (after a triple click: the paragraph it is in)
      const line = (at) => {
        const from = string.lastIndexOf('\n', at - 1) + 1
        const to = string.indexOf('\n', at)
        return [from, to < 0 ? string.length : to]
      }
      const part = picked.lines ? line : word
      const focus = back ? (words ? part(now[0])[0] : now[0]) : (words ? part(now[1])[1] : now[1])
      // (Safari, with a click inside a word before the one that was
      // picked: the end that was not clicked takes in the space or mark
      // after it as well, or at the end of a paragraph the break)
      // (so does WebKit off the Mac, where the word that was picked stays selected)
      const safari = words && !picked.lines && !/Chrom(e|ium)\//.test(view.navigator.userAgent) && back && focus !== now[0]
      const end = keep ? Math.max(base[1], now[1]) : now[1]
      const atBreak = safari && (end >= string.length || string[end] === '\n')
      const far = safari && !atBreak ? Math.max(end, word(end)[1]) : end
      // (kept: the double clicked word and from it to the click, wherever the browser began this time)
      // (Firefox from the word's start to a click inside it or after it, and from its end to one before it)
      // (Firefox only where the click or key went past the word's far end:
      // before its start with a selection that ran forwards or a caret,
      // after its end with one that ran backwards. Elsewhere it goes on
      // from where the selection began, as it has. A click inside the word
      // selects from the word's start.)
      const inside = base[0] <= focus && focus <= base[1]
      if (gecko && inside && key) return
      if (key && picked.from && picked.from[0] === now[0] && picked.from[1] === now[1]) return
      const past = inside || (focus < base[0] && picked.was !== 'back') || (focus > base[1] && picked.was === 'back')
      // (where the selection began before the click or key)
      const began = picked.from ? (picked.was === 'back' ? picked.from[1] : picked.from[0]) : base[0]
      const range = gecko ? (!past ? [Math.min(began, focus), Math.max(began, focus)] : focus < base[0] ? [focus, base[1]] : [base[0], focus]) : keep ? [Math.min(base[0], focus), back ? Math.max(far, focus) : Math.max(base[1], focus)] : back ? [focus, far] : [now[0], focus]
      if (range[0] === now[0] && range[1] === now[1] && !(gecko && !key) && !atBreak) return
      this.editor.setSelectedRange(range)
      // (From its end to its start where the browser goes by the end the
      // selection was begun at. On a Mac, Chromium and Safari have a
      // selection made with the mouse without a direction, as Trix has
      // just set it: the next Shift and arrow moves the end on its side.)
      if ((gecko ? focus === range[0] : keep && focus < base[0]) && domSel.rangeCount > 0 && !domSel.isCollapsed) {
        const r = domSel.getRangeAt(0)
        domSel.setBaseAndExtent(r.endContainer, r.endOffset, r.startContainer, r.startOffset)
      }
      // (a paragraph is picked with the break after it: see placeOverBreak)
      if (picked.lines && words) this.placeOverBreak(domSel, keep && focus < base[0] ? [true, false] : [false, true])
      else if (atBreak) this.placeOverBreak(domSel, keep && focus < base[0] ? [true, false] : [false, true])
    } catch (e) {}
  }

  /**
   * Whether the end of the selection the keys move is in the first line
   * of the document as it is drawn (or the last).
   */
  inEdgeLine (first) {
    try {
      const domSel = this.element.ownerDocument.defaultView.getSelection()
      if (!domSel || domSel.rangeCount === 0 || !this.element.contains(domSel.focusNode)) return false
      const at = this.element.ownerDocument.createRange()
      at.setStart(domSel.focusNode, domSel.focusOffset)
      const here = at.getClientRects()[0] || at.getBoundingClientRect()
      const edge = this.editor.getClientRectAtPosition(first ? 0 : Math.max(0, this.composition.document.getLength() - 1))
      if (!here || !edge || (!here.height && !here.top)) return false
      return Math.abs(here.top - edge.top) < Math.max(4, here.height / 2)
    } catch (e) { return false }
  }

  /**
   * Which way the page's selection runs: 'back' from its end to its start.
   */
  selectionRuns () {
    try {
      const domSel = this.element.ownerDocument.defaultView.getSelection()
      if (!domSel || domSel.rangeCount === 0 || domSel.isCollapsed) return 'on'
      const order = this.element.ownerDocument.createRange()
      order.setStart(domSel.focusNode, domSel.focusOffset)
      order.setEnd(domSel.anchorNode, domSel.anchorOffset)
      return order.collapsed ? 'on' : 'back'
    } catch (e) { return 'on' }
  }

  safeSelectedRange () {
    try {
      // After a mouse press Trix stops following the selection until the
      // mouse moves or a fifth of a second has passed. What it says then is
      // where the caret was before the click, so ask the page.
      const manager = this.controller.selectionManager
      if (manager && manager.paused && !manager.lockedLocationRange) {
        const now = manager.getLocationRange({ strict: false })
        if (now) return this.composition.document.rangeFromLocationRange(now)
      }
      // Trix has changed its document and not drawn it yet (a letter is
      // drawn at the next frame), and has noted where the caret is to go
      // when it has. What it reads from the page meanwhile can be wrong: a
      // letter typed right after an attachment is, until it is drawn, in
      // one node with a character that only stands there to hold the
      // caret, and Trix counts that one too. A change from someone else
      // that came before the frame left the caret a place too far on, and
      // what was typed next landed behind the following letter.
      const asked = this.controller.requestedLocationRange
      // (Not when a key that moves the selection came after: the caret is
      // no longer where Trix was going to put it.)
      if (asked && !this.movedSinceInput && this.controller.compositionRevisionWhenLocationRangeRequested === this.composition.revision && !(manager && manager.lockedLocationRange) && !this.composing) {
        const to = this.composition.document.rangeFromLocationRange(asked)
        if (to && typeof to[0] === 'number' && typeof to[1] === 'number') return to
      }
      const range = this.composition.getSelectedRange() || null
      // With the end of a block and the start of the next selected (Shift
      // and the right arrow at the end of a line), Chromium's Trix says the
      // selection is a caret, though the page has the block break selected
      // and the next key replaces it. Put back as a caret after a remote
      // change, the key no longer joined the two blocks.
      // (Only then. With more selected than the break, Trix's range can be
      // one short in the same way, but reading every selection that ends
      // at the start of a block as one longer made a selection drawn
      // backwards from the end of a line one longer than it was.)
      if (range && range[0] === range[1] && manager && !manager.lockedLocationRange) {
        const page = this.element.ownerDocument.defaultView.getSelection()
        if (page && page.rangeCount > 0 && !page.isCollapsed && this.element.contains(page.anchorNode) && this.element.contains(page.focusNode)) {
          // (the end of the selection is at the very start of the next
          // block's element, before the comment Trix marks a block with,
          // and Trix reads that as the end of the block before)
          const at = (node, offset) => {
            if (node.nodeType === 1 && offset === 0 && node.firstChild && node.firstChild.nodeType === 8 && node.firstChild.data === 'block') offset = 1
            return manager.locationMapper.findLocationFromContainerAndOffset(node, offset)
          }
          const a = at(page.anchorNode, page.anchorOffset)
          const b = at(page.focusNode, page.focusOffset)
          if (a && b) {
            const ends = [this.composition.document.positionFromLocation(a), this.composition.document.positionFromLocation(b)].sort((x, y) => x - y)
            if (ends[0] !== ends[1] && ends.every((n) => typeof n === 'number' && !isNaN(n))) return ends
          }
        }
      }
      return range
    } catch (e) { return null }
  }

  // ---- local Trix -> Yjs ----------------------------------------------------

  /**
   * Write the difference between the last synced document and the current
   * one into Yjs.
   * @param {number} [hint] caret position in the new document, used to place
   *   an ambiguous edit where the user made it
   */
  flushLocal (hint) {
    // (The document that differs from the last one written can be the one
    // the binding is just putting in for someone else's change, when the
    // app's code does something from inside Trix's notice of it: an undo
    // from a trix-change handler, say. Nothing of the user's is in it:
    // written as theirs, it put the other person's text in a second time.)
    if (this.settingRemote && this.composition.document === this.remoteDoc) { this.lastDoc = this.remoteDoc; return }
    if (!this.debug) { this.writeLocal(hint); this.frozenRange(); return }
    const before = this.debugState()
    this.writeLocal(hint)
    this.frozenRange()
    this.check('local', before + ' hint ' + hint)
  }

  debugState () {
    return `[y ${this.ytext.length} editor ${this.composition.document.getLength()} last ${this.lastDoc.getLength()}${this.missingBreak ? ' missingBreak' : ''}${this.held ? ' held' : ''}${this.controller.handlingInput ? ' input' : ''}${this.applyingRemote ? ' remote' : ''}]`
  }

  /** opts.debug: the editor has to show what Y holds after every step. */
  check (where, info) {
    this.trace.push(`${where} ${info} -> ${this.debugState()}`)
    if (this.trace.length > 30) this.trace.shift()
    if (this.debugFailed || this.destroyed || this.held || this.applyingRemote || this.composition.document !== this.lastDoc) return
    const want = new this.T.Document(this.runsToBlocks(deltaRuns(this.ytext.toDelta())))
    const a = docSig(want)
    const b = docSig(this.composition.document)
    if (a === b || (this.ytext.length === 0 && this.composition.document.isEmpty())) return
    this.debugFailed = true
    let k = 0
    while (k < a.length && a[k] === b[k]) k++
    console.error(`y-trix debug: after a ${where} step the editor does not show what Y holds\nY:      ${a.slice(Math.max(0, k - 100), k + 160)}\neditor: ${b.slice(Math.max(0, k - 100), k + 160)}\n${this.trace.join('\n')}`)
  }

  writeLocal (hint) {
    const next = this.composition.document
    const prev = this.lastDoc
    this.lastDoc = next
    // (Trix draws its own change too, and the browser then forgets the word a double click picked by itself: see onPick)
    if (next !== prev) this.picked = null
    if (this.missingBreak) {
      // The editor's final break is not in Y yet (see noteTrailingBreak).
      this.missingBreak = false
      const text = this.wtext
      this.wdoc.transact(() => text.insert(text.length, '\n', { blockBreak: true }), this)
    }
    const b = next.getBlocks()
    if (this.wtext.length === 0) {
      // Y holds nothing yet (an empty Trix document has one empty block).
      if (next.isEmpty()) return
      this.wdoc.transact(() => this.applyRuns(0, [], trixRuns(b), hint), this)
      return
    }
    if (prev === next) return
    const a = prev.getBlocks()
    const min = Math.min(a.length, b.length)
    let p = 0
    let base = 0
    while (p < min && a[p] === b[p]) base += a[p++].getLength()
    let s = 0
    while (s < min - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
    const aRuns = trixRuns(a.slice(p, a.length - s))
    const bRuns = trixRuns(b.slice(p, b.length - s))
    // Half of a surrogate pair on its own (an emoji split by an edit at a
    // position inside it, which the API allows) cannot be sent: Yjs would
    // give the other editors U+FFFD and keep the half here. Write U+FFFD to
    // begin with, and show it here too.
    let split = false
    for (const r of bRuns) {
      if (r.embed || !SURROGATE.test(r.str)) continue
      const fixed = r.str.replace(LONE_SURROGATE, '\ufffd')
      if (fixed !== r.str) { r.str = fixed; split = true }
    }
    this.wroteMore = false
    const clock = Y.getState(this.wdoc.store, this.wdoc.clientID)
    this.wdoc.transact(() => this.applyRuns(base, aRuns, bRuns, hint === undefined ? undefined : hint - base), this)
    // Text typed inside a run of one format is written as text and nothing
    // else, and lands as written. Anywhere else Yjs writes format markers
    // beside it (to keep what is there from applying to the new text), and
    // with other people's changes around, those can leave the neighbours
    // reading differently. So: did this write make a format marker?
    if (!this.wroteMore) {
      const mine = this.wdoc.store.clients.get(this.wdoc.clientID) || []
      for (let k = mine.length - 1; k >= 0 && mine[k].id.clock >= clock; k--) {
        if (mine[k].content instanceof Y.ContentFormat) { this.wroteMore = true; break }
      }
    }
    // Yjs does not always leave a format as it was written (a block
    // attribute taken off a break can still be there afterwards). The
    // editor has to show what Y holds, so read the changed blocks back.
    // (Not after typing that wrote text alone: reading Y costs time in a
    // long document.)
    if (!split && this.wroteMore) {
      const mine = b.slice(p, b.length - s)
      const len = mine.reduce((n, block) => n + block.getLength(), 0)
      const theirs = this.runsToBlocks(sliceRuns(deltaRuns(this.wtext.toDelta()), base, base + len))
      if (blocksSig(theirs) !== blocksSig(mine)) split = true
    }
    if (split) {
      // (not while an input method is composing: a render would end the
      // composition, so the editor shows it when the composition is over)
      if (this.held) this.splitPending = true
      else this.showSplit()
    }
  }

  /** Show what Y holds after a local change that it took differently. */
  showSplit () {
    this.splitPending = false
    this.hearSelection()
    const range = this.isFocused() ? this.safeSelectedRange() : null
    this.setDocumentRemote(new this.T.Document(this.runsToBlocks(deltaRuns(this.ytext.toDelta()))), range)
  }

  /**
   * Change the Y text at [base, base + |aRuns|), which holds aRuns, into bRuns.
   */
  applyRuns (base, aRuns, bRuns, cursor) {
    const ytext = this.wtext
    const seen = new Map()
    const aStr = runsString(aRuns, seen)
    const bStr = runsString(bRuns, seen)
    const aChars = charIndex(aRuns)
    const bChars = charIndex(bRuns)
    const ops = textDiff(aStr, bStr, cursor !== undefined && cursor >= 0 && cursor <= bStr.length ? cursor : undefined)
    // Characters kept by the diff: [aIndex, bIndex] pairs.
    const kept = []
    let ai = 0
    let bi = 0
    const withB = []
    for (const op of ops) {
      while (ai < op.index) kept.push([ai++, bi++])
      withB.push({ ...op, bIndex: bi })
      ai += op.remove
      bi += op.insert.length
    }
    while (ai < aStr.length) kept.push([ai++, bi++])

    // Text: right to left so earlier indices stay valid.
    for (let k = withB.length - 1; k >= 0; k--) {
      const { index, remove, insert, bIndex } = withB[k]
      if (remove > 0) { ytext.delete(base + index, remove); this.wroteMore = true }
      if (insert.length > 0) this.insertRuns(base + index, bRuns, bChars, bIndex, bIndex + insert.length)
    }

    // Attributes of kept characters. Index in the new text is the b index.
    let k = 0
    while (k < kept.length) {
      const [ak, bk] = kept[k]
      const ar = aChars[ak]
      const br = bChars[bk]
      if (!!ar.embed !== !!br.embed || (ar.embed && !equal(ar.embed, br.embed))) {
        ytext.delete(base + bk, 1)
        this.insertRuns(base + bk, bRuns, bChars, bk, bk + 1)
        this.wroteMore = true
        k++
        continue
      }
      const patch = attrPatch(ar.attrs, br.attrs)
      if (isEmptyObject(patch)) { k++; continue }
      // extend over following kept characters needing the same patch
      let n = 1
      while (k + n < kept.length && kept[k + n][1] === bk + n && !aChars[kept[k + n][0]].embed && !bChars[bk + n].embed &&
        equal(attrPatch(aChars[kept[k + n][0]].attrs, bChars[bk + n].attrs), patch)) n++
      ytext.format(base + bk, n, patch)
      this.wroteMore = true
      k += n
    }
  }

  /** Insert the characters [from, to) of bRuns at Y index `at`. */
  insertRuns (at, bRuns, bChars, from, to) {
    let i = from
    while (i < to) {
      const run = bChars[i]
      if (run.embed) {
        const embed = { attachment: { ...run.embed.attachment } }
        if (run.attachment) this.attachments.set(embed, run.attachment)
        this.wtext.insertEmbed(at, embed, { ...run.attrs })
        this.wroteMore = true
        at++; i++
        continue
      }
      let j = i
      while (j < to && bChars[j] === run) j++
      // offset of i inside its run
      let start = i
      while (start > 0 && bChars[start - 1] === run) start--
      const str = run.str.slice(i - start, j - start)
      this.wtext.insert(at, str, { ...run.attrs })
      // A line break is written with its own attributes next to others'
      // (a block break beside a soft one), and Yjs can leave the ones around
      // it reading differently. Y is read back after it (see writeLocal).
      if (str.includes('\n')) this.wroteMore = true
      at += str.length
      i = j
    }
  }

  syncAttachment (attachment) {
    if (!attachment) return
    this.release()
    const document = this.composition.document
    if (document !== this.lastDoc) this.flushLocal()
    let range
    try { range = document.getRangeOfAttachment(attachment) } catch (e) { return }
    if (!range) return
    const pos = range[0]
    const [op] = sliceRuns(deltaRuns(this.ytext.toDelta()), pos, pos + 1)
    if (!op || !op.embed) return
    const had = op.embed.attachment || {}
    const now = attachment.getAttributes()
    if (fromY.has(attachment) && had.width === undefined && had.height === undefined && now.width !== undefined && now.height !== undefined) {
      measured.set(attachment, { width: now.width, height: now.height })
    }
    const attrs = sharedAttrs(attachment)
    if (equal(op.embed.attachment, attrs)) return
    const piece = document.getAttachmentPieceForAttachment(attachment)
    // An attachment changes in place, when its upload is done or Trix has
    // measured its picture, and in Trix that is no step to undo. Written as
    // one, the first undo after an upload took the address off the picture
    // again and left it, broken, in everyone's document. So it is written
    // outside the undo history, and Yjs is told that the new embed is the
    // old one come back (as it notes for what an undo brings back), so that
    // undoing the step that put the attachment in takes this one out.
    // (What the user does to an attachment, a link put on it, is a step
    // like any other.)
    const quiet = uploadDone(had, attrs) || Object.keys({ ...had, ...attrs }).every((k) => k === 'width' || k === 'height' || equal(had[k], attrs[k]))
    const idAt = () => { try { return Y.createRelativePositionFromTypeIndex(this.ytext, pos, 0).item } catch (e) { return null } }
    const old = quiet ? idAt() : null
    this.doc.transact(() => {
      const embed = { attachment: { ...attrs } }
      this.attachments.set(embed, attachment)
      this.ytext.delete(pos, 1)
      this.ytext.insertEmbed(pos, embed, piece ? sharedPieceAttrs(piece) : op.attrs)
    }, quiet ? this.inPlace : this)
    if (!quiet) return
    try {
      const now = idAt()
      const item = old && now ? /** @type {any} */ (Y.getItem(/** @type {any} */ (this.doc).store, old)) : null
      if (item && item.deleted && (now.client !== old.client || now.clock !== old.clock)) item.redone = now
    } catch (e) {}
  }

  // ---- holding remote changes during a composition --------------------------

  /** Where local changes are written: the shadow while holding, else Y. */
  get wtext () { return this.held ? this.shadowText : this.ytext }
  get wdoc () { return this.held ? this.shadow : this.doc }

  /**
   * A second Y.Doc that always holds exactly what the editor shows. Outside a
   * composition it follows the real doc update by update. During one it
   * stops following, so the editor and the shadow behave like a peer that is
   * offline for a moment: local changes are written to the shadow, in the
   * editor's own positions, and sent on to the real doc, where Yjs merges
   * them with whatever arrived meanwhile.
   */
  ensureShadow () {
    if (this.shadow) return
    this.shadow = new Y.Doc({ gc: this.doc.gc })
    Y.applyUpdate(this.shadow, Y.encodeStateAsUpdate(this.doc), 'sync')
    const item = /** @type {any} */ (this.ytext)._item
    this.shadowText = item
      ? /** @type {any} */ (Y.getItem(/** @type {any} */ (this.shadow).store, item.id)).content.type
      : this.shadow.getText(Y.findRootTypeKey(this.ytext))
    this.onDocUpdate = (update) => { if (!this.held) Y.applyUpdate(this.shadow, update, 'sync') }
    this.doc.on('update', this.onDocUpdate)
    // (inside a transaction of this document's own, so that it counts as a
    // local change there like everything else the user does: an app that
    // saves on `transaction.local` took what was typed through an input
    // method for someone else's)
    this.shadow.on('update', (update, origin) => { if (origin === this) this.doc.transact((tr) => { Y.applyUpdate(this.doc, update, this); tr.local = true }, this) })
  }

  hold () {
    if (this.held) return
    if (this.composition.document !== this.lastDoc) this.flushLocal()
    try { this.ensureShadow() } catch (e) { console.error('y-trix: cannot hold remote changes', e); return }
    this.held = true
  }

  /** Show what arrived while holding. */
  release () {
    if (!this.held) return
    if (this.composition.document !== this.lastDoc) this.flushLocal()
    this.held = false
    let event = null
    // (the delta is worked out now: once the transaction is over Yjs has
    // thrown the deleted items away, and it would say nothing was deleted)
    const observe = (e) => { event = e; void e.delta }
    this.shadowText.observe(observe)
    try {
      Y.applyUpdate(this.shadow, Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.shadow)), 'sync')
    } finally {
      this.shadowText.unobserve(observe)
    }
    if (event) {
      try {
        // the event's delta is in the shadow's positions, which are the editor's
        this.applyRemote(event)
      } catch (e) {
        console.error('y-trix: applying held remote changes failed', e)
        try { this.renderAll() } catch (e2) { console.error('y-trix: redraw failed', e2) }
      }
    }
    if (this.splitPending) {
      try { this.showSplit() } catch (e) { console.error('y-trix: redraw failed', e) }
    }
    // (the caret was not published while holding: the others would go on
    // being shown it before the text that was just composed)
    if (this.onSelectionChange) this.onSelectionChange()
  }

  // ---- remote Yjs -> Trix ---------------------------------------------------

  /** Build Trix blocks from runs. Text without a closing block break becomes a block. */
  runsToBlocks (runs) {
    const { Block, Text, StringPiece, AttachmentPiece, Attachment } = this.T
    const blocks = []
    let pieces = []
    const close = (attrs) => {
      pieces.push(new StringPiece('\n', { ...this.cleanTextAttrs(attrs), blockBreak: true }))
      const block = this.cleanBlockAttrs(attrs.block)
      blocks.push(new Block(new Text(pieces), block, this.cleanHtmlAttrs(attrs.html, block)))
      pieces = []
    }
    // Adjacent string runs with equal attributes become one piece, as Trix
    // itself keeps them; Yjs may split them where a format marker sits.
    let text = ''
    let textAttrsOf = null
    const flushText = () => {
      if (text) pieces.push(new StringPiece(text, textAttrsOf))
      text = ''
      textAttrsOf = null
    }
    const addText = (str, attrs) => {
      if (text && !equal(attrs, textAttrsOf)) flushText()
      text += str
      textAttrsOf = attrs
    }
    for (const r of runs) {
      if (r.embed) {
        let attachment = this.noAttachments ? null : cleanAttachment(r.embed)
        if (attachment === null) { addText(BAD_EMBED, {}); continue }
        flushText()
        // Trix keeps a link on an attachment in the attachment itself: given
        // a piece with href, it moves the href over and says the attachment
        // was edited. Every editor would then write that edit, replacing the
        // embed, and the attachment would be there once per editor. So make
        // the attachment that way to begin with.
        const pieceAttrs = this.cleanTextAttrs(r.attrs, true)
        if (typeof pieceAttrs.href === 'string') {
          if (attachment.href === undefined) attachment = { ...attachment, href: pieceAttrs.href }
          delete pieceAttrs.href
        }
        let att = this.attachments.get(r.embed)
        if (att && this.adopted.has(att)) {
          this.adopted.delete(att)
          if (!equal(sharedAttrs(att), attachment)) this.changeAttachment(att, attachment)
        }
        // Attachments change in place, so a remembered one can be newer than
        // its embed: a file put in and undone while it was uploading, and
        // brought back by redo after the upload was done. The attachment is
        // the one the app holds and has given its address to, so it stays,
        // and the document is told what it is like now.
        // (Any other difference is an undo bringing an older embed back:
        // then one is made from the embed.)
        if (att && uploadDone(attachment, sharedAttrs(att))) {
          const newer = att
          setTimeout(() => { if (!this.destroyed) this.syncAttachment(newer) }, 0)
        } else if (!att || !equal(sharedAttrs(att), attachment)) {
          att = new Attachment(attachment)
          fromY.add(att)
          this.attachments.set(r.embed, att)
        }
        pieces.push(new AttachmentPiece(att, pieceAttrs))
        continue
      }
      // Block attributes belong on block breaks only. Concurrent edits (and
      // undo restoring format markers) can leave them on other characters;
      // those are ignored there.
      const plain = this.cleanTextAttrs(r.attrs)
      if (!r.attrs.blockBreak) { addText(r.str, plain); continue }
      for (const ch of r.str) {
        if (ch === '\n' || ch === '\r') { flushText(); close(r.attrs) } else addText(ch, plain)
      }
    }
    flushText()
    if (pieces.length > 0) blocks.push(new Block(new Text(pieces)))
    return blocks
  }

  /**
   * An attachment that someone replaced by another in the same place (that
   * is how a changed attribute travels: an upload finishing) stays the
   * object it is in this editor and is given the new attributes. With a new
   * object, a caption this user is typing on it would be lost when they
   * finish, and Trix throws there.
   * @param {any[]} delta a change from Y that the editor does not show yet
   */
  adoptReplaced (delta) {
    try {
      let at = 0 // in the document the editor shows
      for (let i = 0; i < delta.length; i++) {
        const op = delta[i]
        if (op.retain !== undefined) { at += op.retain; continue }
        if (op.delete === undefined) continue
        const put = [delta[i - 1], delta[i + 1]].find((o) => o && o.insert !== undefined && typeof o.insert !== 'string' && !this.attachments.has(o.insert))
        if (op.delete === 1 && put && at < this.lastDoc.getLength()) {
          const piece = this.lastDoc.getPieceAtPosition(at)
          if (piece && piece.attachment) {
            this.attachments.set(put.insert, piece.attachment)
            this.adopted.add(piece.attachment)
          }
        }
        at += op.delete
      }
    } catch (e) {}
  }

  /** Give an attachment the attributes of its embed, in place. */
  changeAttachment (att, attrs) {
    // (what this editor measured stays, if the embed still has no size)
    const own = measured.get(att)
    const want = own && attrs.width === undefined && attrs.height === undefined ? { ...attrs, ...own } : attrs
    const flag = this.applyingRemote
    this.applyingRemote = true
    try {
      att.setAttributes(want)
      // (an attribute that is gone: Trix has no call for that, so take it
      // out and tell Trix's views as setAttributes does)
      let hash = att.attributes
      for (const key of Object.keys(att.getAttributes())) if (!(key in want)) hash = hash.remove(key)
      if (hash !== att.attributes) {
        att.attributes = hash
        att.didChangeAttributes()
        if (att.previewDelegate && att.previewDelegate.attachmentDidChangeAttributes) att.previewDelegate.attachmentDidChangeAttributes(att)
        if (att.delegate && att.delegate.attachmentDidChangeAttributes) att.delegate.attachmentDidChangeAttributes(att)
      }
    } catch (e) {} finally {
      this.applyingRemote = flag
    }
  }

  /**
   * Text attributes from Y that Trix is configured for, with values of the
   * kind Trix stores: true, or a string or number (href). Block attributes
   * are dropped; they belong on block breaks only.
   */
  cleanTextAttrs (attrs, attachment = false) {
    const known = this.config.textAttributes
    const out = {}
    for (const key of Object.keys(attrs)) {
      if (key === 'blockBreak' || key === 'block' || key === 'html' || key === FROZEN) continue
      const v = attrs[key]
      if (attachment && PIECE_STRINGS.has(key)) { if (typeof v === 'string') out[key] = v; continue }
      if (!Object.prototype.hasOwnProperty.call(known, key)) continue
      if (v !== true && typeof v !== 'string' && typeof v !== 'number') continue
      if (key === 'href' && (typeof v !== 'string' || scriptUrl(v))) continue
      out[key] = v
    }
    return out
  }

  /** The block attributes Trix is configured for, in order. */
  cleanBlockAttrs (block) {
    if (!Array.isArray(block)) return []
    const known = this.config.blockAttributes
    return block.filter((name) => typeof name === 'string' && name !== 'default' && Object.prototype.hasOwnProperty.call(known, name))
  }

  /** HTML attributes that one of the block's attributes allows, as strings. */
  cleanHtmlAttrs (html, block) {
    const out = {}
    if (!isPlainObject(html)) return out
    const allowed = new Set(block.flatMap((name) => this.config.blockAttributes[name].htmlAttributes || []))
    for (const key of Object.keys(html)) {
      if (allowed.has(key) && (typeof html[key] === 'string' || typeof html[key] === 'number')) out[key] = String(html[key])
    }
    return out
  }

  /**
   * Two things another client can put in Y that this editor cannot show as
   * they are, mended in Y:
   *
   * Trix turns "\r\n" into "\n" in every string it stores, which would
   * leave its document shorter than the Y.Text. The "\r" of each pair is
   * deleted. Only deleting keeps this safe when every editor does it at
   * once. (A "\r" on its own becomes "\n" in Trix, the same length, and
   * stays.)
   *
   * Half of a surrogate pair on its own reaches every other Y.Doc as
   * U+FFFD, because updates travel as UTF-8, while the doc it was written
   * to keeps the half. Only that doc can see it, so only the editors on it
   * replace it with U+FFFD.
   * @return {boolean} whether Y changed
   */
  normalizeY () {
    const fixes = [] // [position, replacement or null, attributes]
    let pos = 0
    const delta = this.ytext.toDelta()
    delta.forEach((op, i) => {
      if (typeof op.insert !== 'string') { pos += 1; return }
      const str = op.insert
      if (str.includes('\r')) {
        for (let k = 0; k < str.length; k++) {
          if (str[k] !== '\r') continue
          const next = k + 1 < str.length ? str[k + 1] : (delta[i + 1] && typeof delta[i + 1].insert === 'string' ? delta[i + 1].insert[0] : '')
          if (next === '\n') fixes.push([pos + k, null])
        }
      }
      if (SURROGATE.test(str)) {
        LONE_SURROGATE.lastIndex = 0
        for (let m = LONE_SURROGATE.exec(str); m !== null; m = LONE_SURROGATE.exec(str)) fixes.push([pos + m.index, '\ufffd', op.attributes || {}])
      }
      pos += str.length
    })
    if (fixes.length === 0) return false
    fixes.sort((a, b) => b[0] - a[0])
    // (not a step of the user's to undo: as one, their next undo took the
    // mending back, it was mended again, and what they meant to undo stayed)
    this.doc.transact(() => {
      for (const [at, put, attrs] of fixes) {
        this.ytext.delete(at, 1)
        if (put !== null) this.ytext.insert(at, put, { ...attrs })
      }
    }, this.inPlace)
    return true
  }

  /**
   * Local changes are written and remote ones applied piece by piece, which
   * is fast and keeps the caret where it is. Whatever that leaves, the
   * editor has to end up showing what Y holds: a document one character
   * longer than Y puts every later edit in the wrong place. So once things
   * are quiet, compare the editor with Y read from scratch, and redraw if
   * they differ.
   */
  scheduleVerify () {
    if (this.verifyTimer) clearTimeout(this.verifyTimer)
    this.verifyTimer = setTimeout(() => {
      this.verifyTimer = null
      if (this.destroyed) return
      if (this.held || this.composing || this.applyingRemote || this.controller.handlingInput) { this.scheduleVerify(); return }
      if (this.composition.document !== this.lastDoc) this.flushLocal()
      if (this.ytext.length === 0) return
      const want = new this.T.Document(this.runsToBlocks(deltaRuns(this.ytext.toDelta())))
      const a = docSig(want)
      const b = docSig(this.composition.document)
      if (a === b) return
      let k = 0
      while (k < a.length && a[k] === b[k]) k++
      console.warn(`y-trix: the editor did not show what Y holds; redrawn (Y: ${a.slice(Math.max(0, k - 60), k + 60)} | editor: ${b.slice(Math.max(0, k - 60), k + 60)})`)
      const range = this.isFocused() ? this.safeSelectedRange() : null
      this.setDocumentRemote(want, range)
      this.noteTrailingBreak()
    }, 250)
  }

  renderAll () {
    if (this.held) {
      // everything is about to be shown
      this.held = false
      Y.applyUpdate(this.shadow, Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.shadow)), 'sync')
    }
    this.normalizeY()
    const blocks = this.runsToBlocks(deltaRuns(this.ytext.toDelta()))
    this.setDocumentRemote(new this.T.Document(blocks))
    this.noteTrailingBreak()
  }

  applyRemote (event) {
    if (this.composition.document !== this.lastDoc) {
      console.warn('y-trix: unsynced local change while applying a remote update')
    }
    // (a selection held for a toolbar dialog that has not been seen yet: where it is after this change)
    this.frozenRange(event.delta)
    if (this.composition.document === this.lastDoc) this.adoptReplaced(event.delta)
    // Changed range, in old and new coordinates.
    let oldPos = 0
    let newPos = 0
    let start = -1
    let oldEnd = 0
    let newEnd = 0
    if (this.normalizeY()) {
      // Y no longer matches the event; show all of it.
      this.renderAll()
      this.renderCursors()
      return
    }
    for (const op of event.delta) {
      if (op.retain !== undefined && !op.attributes) {
        oldPos += op.retain; newPos += op.retain
        continue
      }
      if (start < 0) start = newPos
      if (op.retain !== undefined) { oldPos += op.retain; newPos += op.retain } else if (op.delete !== undefined) oldPos += op.delete
      else newPos += typeof op.insert === 'string' ? op.insert.length : 1
      oldEnd = oldPos; newEnd = newPos
    }
    const newLen = this.ytext.length
    if (start < 0) {
      // Nothing changed, says Yjs. It leaves an embed that is not an object
      // (a number, which the API accepts) out of the delta, though, and a
      // format marker it deleted as redundant can change what a character
      // reads as. This is rare, so look at everything.
      const want = new this.T.Document(this.runsToBlocks(deltaRuns(this.ytext.toDelta())))
      if (docSig(want) === docSig(this.lastDoc)) return
      const same = newLen + (this.missingBreak ? 1 : 0) === this.lastDoc.getLength()
      this.setDocumentRemote(want, same && this.isFocused() ? this.safeSelectedRange() : null)
      this.noteTrailingBreak()
      this.renderCursors()
      return
    }
    const old = this.lastDoc
    const oldLen = newLen - (newEnd - start) + (oldEnd - start)
    const blocks = old.getBlocks()
    // The caret in old coordinates, carried through the change. A remote
    // insert at the caret goes after it, as with a live DOM range.
    // (Or where it was left: with the keyboard gone to a button of the
    // page, the page's selection is still in the editor, and coming back
    // with Tab finds the caret there.)
    this.hearSelection()
    const range = this.isFocused() || this.selectionInside() ? this.safeSelectedRange() : null
    // (what someone else writes right at the start of a selection is not
    // part of it: taken in, it went with the user's next Backspace or with
    // what they typed over the selection)
    const carry = (r) => {
      const to = r[0] === r[1] ? r.map((i) => mapIndex(event.delta, i)) : [mapIndexAfter(event.delta, r[0]), mapIndex(event.delta, r[1])]
      return to[0] > to[1] ? [to[1], to[1]] : to
    }
    let selAfter = range ? carry(range) : null
    // With the keyboard somewhere else on the page (a file chooser, a
    // picker for an emoji or a name, any button) and the page's selection
    // gone from the editor, Trix still remembers where the selection was,
    // as a place counted in the document, and that is where a file chosen
    // or a name picked is put. Left as it was, it pointed at other text
    // after someone else's change: the file landed in the middle of a word,
    // and with something selected, other characters were replaced. So what
    // Trix remembers is carried through the change too (a selection held
    // for a toolbar dialog has its own way: see frozenRange).
    // (Trix is not told: given a new place to remember, it takes the
    // page's selection into this editor the next time it draws. The place
    // is kept here and handed to Trix when it asks where to put something:
    // see awayLocation.)
    let away = null
    try {
      const manager = this.controller.selectionManager
      if (range === null && manager && !manager.lockedLocationRange && !this.composing && !this.composition.editingAttachment) {
        const kept = this.awayRange !== null && this.awayFrom === manager.currentLocationRange ? this.awayRange : this.trixSelectedRange()
        if (kept && typeof kept[0] === 'number' && typeof kept[1] === 'number') away = carry(kept)
      }
    } catch (e) {}
    let doc
    if (oldLen + (this.missingBreak ? 1 : 0) !== old.getLength() || blocks.length === 0) {
      // Y and the editor were not aligned (the first sync into an empty
      // editor): rebuild everything.
      doc = new this.T.Document(this.runsToBlocks(deltaRuns(this.ytext.toDelta())))
      selAfter = null
      away = null
    } else {
      // Blocks touching [start, oldEnd], the character at oldEnd included so
      // that deleting a break also rebuilds the block it merged into.
      let bi = 0
      let pos = 0
      while (bi < blocks.length - 1 && pos + blocks[bi].getLength() <= start) pos += blocks[bi++].getLength()
      const from = pos
      let bj = bi
      let end = pos + blocks[bj].getLength()
      while (bj < blocks.length - 1 && end <= oldEnd) end += blocks[++bj].getLength()
      const to = end + (newLen - oldLen)
      const runs = sliceRuns(deltaRuns(this.ytext.toDelta()), from, to)
      const rebuilt = this.runsToBlocks(runs)
      doc = new this.T.Document(blocks.slice(0, bi).concat(rebuilt, blocks.slice(bj + 1)))
    }
    this.setDocumentRemote(doc, selAfter)
    this.awayRange = away !== null && !this.isFocused() ? away : null
    try { this.awayFrom = this.awayRange !== null ? this.controller.selectionManager.currentLocationRange : null } catch (e) { this.awayRange = null }
    this.noteTrailingBreak()
    this.renderCursors()
  }

  /**
   * The range Trix holds as selected while a toolbar dialog is open, in Y
   * positions, or null. Trix keeps it as fixed positions; here it is kept as
   * Yjs positions from the first time it is seen, so that it stays with its
   * text through other people's changes (see setDocumentRemote).
   * @param {any[]} [delta] a change Y has had that the editor does not show yet
   */
  frozenRange (delta) {
    const manager = this.controller.selectionManager
    let locked = manager ? manager.lockedLocationRange : null
    // (Trix says the selection is held only after it has marked the text,
    // and it locks the selection for a moment whenever it renders)
    // (so look at the block the range starts in, and no further: this runs at every change)
    if (locked && !this.controller.selectionFrozen) {
      let marked = false
      try {
        const block = this.composition.document.getBlockAtIndex(locked[0].index)
        marked = !!block && block.text.getPieces().some((piece) => piece.getAttribute(FROZEN))
      } catch (e) {}
      if (!marked) locked = null
    }
    if (!locked || this.held) { this.frozen = null; return null }
    const clamp = (i) => Math.max(0, Math.min(i, this.ytext.length))
    if (!this.frozen || this.frozen.locked !== locked) {
      let range
      try { range = this.lastDoc.rangeFromLocationRange(locked) } catch (e) { return null }
      if (!range) return null
      if (delta) range = range[0] === range[1] ? range.map((i) => mapIndex(delta, i)) : [mapIndexAfter(delta, range[0]), mapIndex(delta, range[1])]
      // (the start stays after what is typed just before it, the end before what is typed just after)
      this.frozen = { locked, rel: [Y.createRelativePositionFromTypeIndex(this.ytext, clamp(range[0]), 0), Y.createRelativePositionFromTypeIndex(this.ytext, clamp(range[1]), -1)] }
    }
    const abs = this.frozen.rel.map((rel) => Y.createAbsolutePositionFromRelativePosition(rel, this.doc))
    if (abs.some((a) => a === null || a.type !== this.ytext)) return null
    return [abs[0].index, Math.max(abs[0].index, abs[1].index)]
  }

  /**
   * Show a document built from Y without treating it as a local change, and
   * without disturbing the page selection when this editor is not focused.
   * @param {any} document
   * @param {[number, number]|null} [sel] selection to set when focused
   */
  setDocumentRemote (document, sel) {
    const win = this.element.ownerDocument.defaultView
    const domSel = win.getSelection()
    const focused = this.isFocused()
    const saved = !focused && domSel.rangeCount > 0 ? domSel.getRangeAt(0).cloneRange() : null
    // (and which way it runs: a range alone would turn a selection made backwards around)
    const ends = saved ? [domSel.anchorNode, domSel.anchorOffset, domSel.focusNode, domSel.focusOffset] : null
    // (whether each end of the selection is in a text: see below, where it is put back)
    const inText = domSel.rangeCount > 0 ? [!!domSel.anchorNode && domSel.anchorNode.nodeType === 3, !!domSel.focusNode && domSel.focusNode.nodeType === 3] : [false, false]
    // (the selection is in this editor, though the keyboard is elsewhere)
    const left = !focused && this.selectionInside()
    // A selection made from its end to its start (Shift and the left arrow):
    // Trix sets a range, which runs forwards, and the next Shift and arrow
    // would then move the wrong end.
    let backwards = false
    try {
      if (focused && domSel.rangeCount > 0 && !domSel.isCollapsed && domSel.anchorNode && domSel.focusNode) {
        const order = domSel.anchorNode.ownerDocument.createRange()
        order.setStart(domSel.focusNode, domSel.focusOffset)
        order.setEnd(domSel.anchorNode, domSel.anchorOffset)
        backwards = !order.collapsed
      }
    } catch (e) {}
    // (made with Shift and the keys, and not backwards: see below)
    const forwards = focused && !backwards && this.keySelected && domSel.rangeCount > 0 && !domSel.isCollapsed
    // An end of the selection at the very start of a block's element,
    // before the comment Trix marks a block with (Shift and End, or Shift
    // and the down arrow, leave it there): the page has the break before
    // that block selected and the next key takes it away, though Trix's
    // range stops short of it. Trix's range would put that end at the end
    // of the block before, so it is put back where it was.
    const atStart = (node, offset) => !!node && node.nodeType === 1 && offset === 0 && !!node.firstChild && node.firstChild.nodeType === 8 && node.firstChild.data === 'block' && node !== this.element
    let overBreak = null
    try {
      if (focused && domSel.rangeCount > 0 && !domSel.isCollapsed) {
        overBreak = [atStart(domSel.anchorNode, domSel.anchorOffset), atStart(domSel.focusNode, domSel.focusOffset)]
        if (!overBreak[0] && !overBreak[1]) overBreak = null
      }
    } catch (e) {}
    // (With nothing but the break selected Trix calls the selection a
    // caret. safeSelectedRange says the break is selected, which is what
    // the others are shown, but put back as a range Trix would know of it,
    // and a paste then replaces the break where Trix alone pastes beside
    // it. So Trix gets its caret back, and the page its selection.)
    let caretWas = false
    try {
      const own = overBreak ? this.composition.getSelectedRange() : null
      caretWas = !!own && own[0] === own[1]
    } catch (e) {}
    // (The same in an empty line whose own break is what is selected, Shift
    // and the left arrow having gone back over it from the line below: the
    // page has only the line's placeholder selected, and what is typed goes
    // into the line. Put back as Trix's range, from this line into the
    // next, typing joined the two.)
    let emptyLine = false
    try {
      const node = domSel.anchorNode
      emptyLine = focused && domSel.rangeCount > 0 && !domSel.isCollapsed && node === domSel.focusNode && node.nodeType === 1 && node !== this.element && this.element.contains(node) && node.textContent === '' && !node.querySelector('[data-trix-attachment]')
    } catch (e) {}
    // The caret inside one of the two empty marks Trix puts around an
    // attachment (the arrow keys and the line-end keys leave it there).
    // Trix's own caret for that position is beside the mark, not in it, and
    // from there Firefox takes the next word-left a word further.
    let inMark = null
    try {
      const node = domSel.anchorNode
      const mark = focused && domSel.rangeCount > 0 && domSel.isCollapsed && node && node.nodeType === 3 ? node.parentElement : null
      const side = mark && this.element.contains(mark) ? mark.getAttribute('data-trix-cursor-target') : null
      if (side === 'left' || side === 'right') inMark = { side, offset: domSel.anchorOffset }
    } catch (e) {}
    // The caret at the end of a line of a paragraph that goes on in the
    // next (the End key in a long paragraph): that place and the start of
    // the next line are one place in the text, and the browser remembers
    // which of the two the caret is at. Set again by a script it is at the
    // start of the next line: End then went to the end of that line, the
    // down arrow two lines down, and what was typed next followed.
    let lineEnd = false
    try {
      // (Only where a line ends and the paragraph goes on, which is seen
      // from where the letters before and after the caret are drawn: see
      // atWrap. Asking the browser moves the selection for a moment, at
      // which Firefox forgets the column of the up and down arrows and
      // scrolls to the caret. There the key that goes to the end of a line
      // is what tells, if nothing was pressed since.)
      // (Firefox: the end of a selection the keys move as well)
      const gecko = GECKO.test(win.navigator.userAgent)
      if (focused && !this.composing && domSel.rangeCount > 0 && (domSel.isCollapsed || gecko) && typeof domSel.modify === 'function' && this.element.contains(domSel.anchorNode) && this.element.contains(domSel.focusNode)) lineEnd = this.atWrap(domSel, true) !== null && (gecko ? this.lineEndKey : this.atLineEnd(domSel))
      if (gecko && !domSel.isCollapsed) this.lineEndBegan = false
    } catch (e) {}
    const active = this.element.ownerDocument.activeElement
    // The focus in a text field (an attachment's caption, or a field
    // elsewhere on the page): its selection is the field's own, not a range
    // in the page. Putting a page range back takes the keyboard from the
    // field in Safari, and what is typed next goes nowhere.
    const field = this.fieldCaret && this.fieldCaret.element === active && !focused ? this.fieldCaret : null
    // Trix does not redraw while an attachment is selected for editing, so
    // nothing anyone else did would show until this user clicked away.
    // Deselect it, unless they are typing its caption, and select it again
    // afterwards: with someone else typing, the user would never get to its
    // caption field or its remove button otherwise.
    let editing = null
    if (this.composition.editingAttachment) {
      const field = this.element.ownerDocument.activeElement
      const inCaption = field !== null && field.nodeName === 'TEXTAREA' && this.element.contains(field)
      if (!inCaption) {
        // (again only in the editor the user is in)
        if (focused) editing = this.composition.editingAttachment
        this.composition.stopEditingAttachment()
      }
    }
    // What the user is looking at stays where it is on the screen (see scrollAnchors).
    const anchors = this.scrollAnchors()
    // A format switched on or off with nothing selected, for what is typed
    // next, is not in the document yet. Trix forgets it when the selection
    // is set again, so it is put back afterwards.
    const pending = this.pendingAttributes()
    // A selection held for a toolbar dialog goes where its text went, with
    // its highlight (blocks made from Y have none).
    const frozen = this.frozenRange()
    if (frozen) {
      const end = Math.min(frozen[1], document.getLength())
      try { if (end > frozen[0]) document = document.addAttributeAtRange(FROZEN, true, [frozen[0], end]) } catch (e) {}
    }
    const spaces = focused ? this.spacesAtBreaks() : null
    if (this.goal !== null) { this.goal.broken = true; this.goal.line = null }
    if (focused && this.picked && this.picked.base !== null) this.picked.lost = true
    this.applyingRemote = true
    // (noted first: Trix can render, and run its filters, inside setDocument)
    this.remoteDoc = document
    this.settingRemote = true
    this.remoteSel = sel
    this.remoteSelRel = null
    // The selection is somewhere else on the page (in another editor, in a
    // text beside this one) or nowhere: Trix takes the page's selection
    // away when it draws, whoever's it is. It was put back afterwards, but
    // a selection that was being made with the mouse there began anew at
    // the pointer then, and came out as a caret. So Trix's drawing leaves
    // the page's selection alone while it is not this editor's.
    const manager = this.controller.selectionManager
    const elsewhere = !focused && !left && !!manager && typeof manager.clearSelection === 'function' && typeof manager.setLocationRange === 'function'
    const own = elsewhere ? ['clearSelection', 'setLocationRange'].map((name) => [name, Object.prototype.hasOwnProperty.call(manager, name), manager[name]]) : []
    if (elsewhere) { manager.clearSelection = () => {}; manager.setLocationRange = () => {} }
    try {
      this.origSetDocument.call(this.composition, document)
    } finally {
      for (const [name, had, fn] of own) { if (had) manager[name] = fn; else delete manager[name] }
      this.applyingRemote = false
      this.settingRemote = false
    }
    if (this.remoteSelRel) {
      // (the app's own code changed the document meanwhile: see the hook on setDocument)
      try {
        const now = this.remoteSelRel.map((rel) => this.relativeToIndex(rel))
        if (now[0] !== null && now[1] !== null) sel = [Math.min(now[0], now[1]), Math.max(now[0], now[1])]
      } catch (e) {}
    }
    this.remoteSel = null
    this.remoteSelRel = null
    if (this.remoteAgain) {
      this.remoteAgain = false
      try { this.renderAll() } catch (e) { console.error('y-trix: redraw failed', e) }
      return
    }
    this.lastDoc = this.composition.document
    if (frozen && this.frozen) {
      try {
        const locked = this.lastDoc.locationRangeFromRange([Math.min(frozen[0], this.lastDoc.getLength()), Math.min(frozen[1], this.lastDoc.getLength())])
        this.controller.selectionManager.lockedLocationRange = locked
        this.frozen.locked = locked
      } catch (e) {}
    }
    // Trix skips rendering while it handles an input event and renders after
    // only if its own input code asked. Undo from the keyboard lands here
    // inside such an event, so render now, as Trix's own undo does.
    if (this.controller.handlingInput) this.controller.render()
    if (focused) this.keepSpacesBeforeBreaks(spaces)
    if (focused && sel) {
      try { this.editor.setSelectedRange(((overBreak && caretWas) || emptyLine) && sel[1] === sel[0] + 1 ? [sel[0], sel[0]] : sel) } catch (e) {}
      try {
        // (Not one dragged backwards with the mouse on a Mac, which has
        // no direction: put back from its end to its start, the next Shift
        // and right arrow took a letter off its start, where it should
        // have taken in one more at its end.)
        if (backwards && (this.keySelected || !directionless(win)) && domSel.rangeCount > 0 && !domSel.isCollapsed) {
          const range = domSel.getRangeAt(0)
          domSel.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset)
        } else if (backwards && domSel.rangeCount > 0 && !domSel.isCollapsed) {
          // (such a one is put back as a bare range: noted that it was
          // dragged to its start, which is where Chromium takes the
          // column of an arrow without Shift from. See onGoalKey.)
          this.draggedBack = true
        } else if (forwards && domSel.rangeCount > 0 && !domSel.isCollapsed) {
          // (A selection made forwards with Shift and the keys has a
          // direction too. As the bare range Trix sets it has none, and on
          // a Mac the next Shift and left arrow then took in a letter before
          // the selection, where it should have given up the last one.)
          const range = domSel.getRangeAt(0)
          domSel.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset)
        }
      } catch (e) {}
      // (its ends the other way round, if it was not put back from its end to its start)
      // (Firefox: an end of a selection that was in a text is in a text
      // again. Trix puts the start of a block before the block's text,
      // in the element, and typed over a selection that begins there,
      // Firefox leaves a space the block begins with where it is: a
      // selection made backwards to the block's start, with its end in
      // the text, lost that space when it was typed over, and after
      // someone else's change kept it.)
      try {
        if (GECKO.test(win.navigator.userAgent) && domSel.rangeCount > 0 && !domSel.isCollapsed && !overBreak) {
          const into = (node, offset, was) => {
            if (!was || !node || node.nodeType !== 1) return [node, offset]
            const next = node.childNodes[offset]
            if (next && next.nodeType === 3) return [next, 0]
            const last = node.childNodes[offset - 1]
            if (last && last.nodeType === 3) return [last, last.length]
            return [node, offset]
          }
          const a = into(domSel.anchorNode, domSel.anchorOffset, inText[0])
          const f = into(domSel.focusNode, domSel.focusOffset, inText[1])
          if (a[0] !== domSel.anchorNode || f[0] !== domSel.focusNode) domSel.setBaseAndExtent(a[0], a[1], f[0], f[1])
        }
      } catch (e) {}
      if (overBreak) this.placeOverBreak(domSel, backwards && !(this.keySelected || !directionless(win)) ? [overBreak[1], overBreak[0]] : overBreak)
      if (inMark && sel[0] === sel[1]) this.placeInMark(domSel, inMark, sel[0])
      if (lineEnd) this.placeAtLineEnd(domSel)
      // (the line the caret is in for the arrows: the upper one, at the end of a line. See lineRect.)
      if (lineEnd && this.goal !== null) {
        try { const wrap = domSel.rangeCount > 0 ? this.atWrap(domSel, true) : null; if (wrap !== null) this.goal.line = wrap.before } catch (e) {}
      }
    } else if (field && field.element === active && active.isConnected) {
      if (this.element.ownerDocument.activeElement !== active) active.focus({ preventScroll: true })
      try { active.setSelectionRange(Math.min(field.start, active.value.length), Math.min(field.end, active.value.length), field.direction || 'none') } catch (e) {}
    } else if (!focused && sel && saved && left && this.placeLeftSelection(sel, domSel, ends)) {
      // (the selection the user left in the editor is where its text went)
      if (active && this.element.ownerDocument.activeElement !== active && active.focus) active.focus({ preventScroll: true })
    } else if (!focused) {
      if (saved && (domSel.rangeCount === 0 || !rangesEqual(domSel.getRangeAt(0), saved))) {
        domSel.removeAllRanges()
        try {
          if (!ends[0].isConnected || !ends[2].isConnected) throw new Error('gone')
          domSel.setBaseAndExtent(ends[0], ends[1], ends[2], ends[3])
        } catch (e) {
          domSel.addRange(saved)
        }
      }
      if (active && this.element.ownerDocument.activeElement !== active && active.focus) active.focus({ preventScroll: true })
    }
    if (pending) {
      try {
        const range = this.composition.getSelectedRange()
        if (range && range[0] === range[1]) {
          const attrs = { ...this.composition.currentAttributes }
          for (const key of Object.keys(pending)) { if (pending[key] === null) delete attrs[key]; else attrs[key] = pending[key] }
          this.composition.currentAttributes = attrs
          this.composition.notifyDelegateOfCurrentAttributesChange()
        }
      } catch (e) {}
    }
    if (editing && !this.composition.editingAttachment) {
      try { if (this.composition.document.getRangeOfAttachment(editing)) this.composition.editAttachment(editing) } catch (e) {}
    }
    if (anchors) this.keepScroll(anchors)
    // (the caret can be at another place now, and nothing Trix said while this was going on was listened to)
    if (this.onSelectionChange) this.onSelectionChange()
    // Trix may adjust what it rendered (its attachment gallery filter); that
    // is a local change.
    if (this.composition.document !== this.lastDoc) this.flushLocal()
  }

  /**
   * Whether the caret is where a line ends and its paragraph goes on in
   * the next line: the letter before it is drawn on a line above the
   * letter after it. The two letters' places, or null.
   * @param {Selection} domSel
   */
  atWrap (domSel, focus = false) {
    const doc = this.element.ownerDocument
    const node = focus ? domSel.focusNode : domSel.anchorNode
    const offset = focus ? domSel.focusOffset : domSel.anchorOffset
    const blockOf = (n) => { const el = n.nodeType === 1 ? n : n.parentElement; return (el && el.closest('li, blockquote, pre, h1, div')) || null }
    const block = blockOf(node)
    // (in a block's own text: between two blocks there is no line to be at the end of)
    if (block === null || block === this.element || !this.element.contains(block)) return null
    // (the letter after the caret, or before it: in the caret's text, or the nearest text of the block on that side)
    const letter = (forwards) => {
      if (node.nodeType === 3 && (forwards ? offset < node.length : offset > 0)) return [node, forwards ? offset : offset - 1]
      const point = doc.createRange()
      point.setStart(node, offset)
      point.collapse(true)
      const walker = doc.createTreeWalker(block, 4 /* NodeFilter.SHOW_TEXT */)
      let found = null
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        if (n === node || n.length === 0) continue
        if (forwards) { if (point.comparePoint(n, 0) >= 0) return [n, 0] } else if (point.comparePoint(n, n.length) <= 0) found = [n, n.length - 1]
      }
      return found
    }
    const rect = (place, last) => {
      if (place === null) return null
      const range = doc.createRange()
      range.setStart(place[0], place[1])
      range.setEnd(place[0], place[1] + 1)
      const rects = range.getClientRects()
      return rects.length > 0 ? rects[last ? rects.length - 1 : 0] : null
    }
    // (the space a line was broken at is drawn at the end of the one line and, in Chromium, at the start of the next as well: its first place counts)
    const last = letter(false)
    const next = letter(true)
    if (last === null || next === null || blockOf(last[0]) !== block || blockOf(next[0]) !== block) return null
    const before = rect(last, false)
    const after = rect(next, true)
    return before !== null && after !== null && before.top + before.height / 2 < after.top ? { before, after } : null
  }

  /**
   * Whether the caret is at the end of the line it is drawn in: asked to
   * select from there to the line's end, the browser selects nothing. (Not
   * at the end, what it selected is given up again: the selection is about
   * to be set anew in any case.)
   * @param {Selection} domSel
   */
  atLineEnd (domSel) {
    const node = domSel.anchorNode
    const offset = domSel.anchorOffset
    try { domSel.modify('extend', 'forward', 'lineboundary') } catch (e) { return false }
    if (domSel.isCollapsed) return true
    try { domSel.collapse(node, offset) } catch (e) {}
    return false
  }

  /**
   * The caret was at the end of a line before the editor was drawn again
   * (see setDocumentRemote), and now stands at the same place in the text.
   * If that is the start of a line now, it is taken a character back and
   * to the end of the line from there, which is the same place, seen from
   * the line before.
   * @param {Selection} domSel
   */
  placeAtLineEnd (domSel) {
    // (the page is not to scroll to the caret for this)
    const view = this.element.ownerDocument.defaultView
    const scroll = [view.scrollX, view.scrollY, this.element.scrollLeft, this.element.scrollTop]
    try { this.moveToLineEnd(domSel) } catch (e) {}
    try {
      if (this.element.scrollLeft !== scroll[2] || this.element.scrollTop !== scroll[3]) { this.element.scrollLeft = scroll[2]; this.element.scrollTop = scroll[3] }
      if (view.scrollX !== scroll[0] || view.scrollY !== scroll[1]) view.scrollTo(scroll[0], scroll[1])
    } catch (e) {}
  }

  moveToLineEnd (domSel) {
    try {
      if (domSel.rangeCount === 0 || this.atWrap(domSel, true) === null) return
      const caret = domSel.isCollapsed
      if (caret && this.atLineEnd(domSel)) return
      const was = [domSel.anchorNode, domSel.anchorOffset, domSel.focusNode, domSel.focusOffset]
      const manager = this.controller.selectionManager
      const place = () => {
        const location = manager.createLocationRangeFromDOMRange(domSel.getRangeAt(0))
        const range = location ? this.composition.document.rangeFromLocationRange(location) : null
        return range && (range[0] === range[1]) === caret ? range.join() : null
      }
      const want = place()
      // (the end of a selection that the keys move, when it is not a caret)
      domSel.modify(caret ? 'move' : 'extend', 'backward', 'character')
      domSel.modify(caret ? 'move' : 'extend', 'forward', 'lineboundary')
      if (want === null || domSel.isCollapsed !== caret || place() !== want) domSel.setBaseAndExtent(was[0], was[1], was[2], was[3])
    } catch (e) {}
  }

  /**
   * Firefox: whether the caret (or the end of the selection the keys
   * move) is at the end of a line that goes on in the next, after this
   * key. The browser cannot be asked there (see setDocumentRemote), so it
   * is followed from key to key: the key to the line's end puts it there;
   * the up and down arrows do when the line they came to is the one that
   * ends here; the right arrow comes to a line's end before it goes on to
   * the start of the next, which is the same place in the text, and the
   * left arrow goes back from that start to the end.
   */
  followLineEnd (event) {
    try {
      const selection = this.win.getSelection()
      if (!selection || selection.rangeCount === 0 || !this.element.contains(selection.focusNode)) return
      const was = { end: this.lineEndWas, began: this.lineEndBegan, caret: selection.isCollapsed, node: selection.focusNode, offset: selection.focusOffset, back: this.selectionRuns() === 'back' }
      // (which line it is in now: where a line ends, the one before or the one after)
      const wrap = this.atWrap(selection, true)
      const rect = wrap !== null ? (was.end ? wrap.before : wrap.after) : this.caretRect()
      const y = rect ? rect.top : null
      setTimeout(() => {
        try {
          if (this.destroyed) return
          const now = this.win.getSelection()
          if (!now || now.rangeCount === 0 || !this.element.contains(now.focusNode)) { this.lineEndKey = false; this.lineEndBegan = false; return }
          const at = this.atWrap(now, true)
          const key = event.key
          const moved = now.focusNode !== was.node || now.focusOffset !== was.offset
          let end = false
          if (at !== null && !event.altKey && !event.ctrlKey) {
            if (key === 'End' || (key === 'ArrowRight' && event.metaKey)) end = true
            else if (event.metaKey) end = false
            else if (key === 'ArrowDown') end = y !== null && at.before.top > y + 2
            else if (key === 'ArrowUp') end = y !== null && Math.abs(at.after.top - y) < 3
            else if (key === 'ArrowRight' || key === 'ArrowLeft') {
              const right = key === 'ArrowRight'
              // (without Shift a selection becomes a caret at its end on that side)
              if (!event.shiftKey && !was.caret) end = right === !was.back ? was.end : was.began
              else end = right ? moved : !moved
            }
          }
          this.lineEndKey = end
          if (now.isCollapsed) this.lineEndBegan = end
        } catch (e) {}
      }, 0)
    } catch (e) {}
  }

  /**
   * Put the caret back inside the mark beside an attachment it was in
   * before the editor was drawn again (see setDocumentRemote).
   * @param {Selection} domSel
   * @param {{side: string, offset: number}} was
   * @param {number} at the caret's position in the document
   */
  placeInMark (domSel, was, at) {
    try {
      const document = this.composition.document
      const p = was.side === 'left' ? at : at - 1
      if (p < 0 || document.getStringAtRange([p, p + 1]) !== '\uFFFC') return
      // (the attachment's place among the attachments is its mark's among the marks)
      // (a block's pieces end with its break, so their lengths add up to the position)
      let nth = 0
      let position = 0
      count: for (const block of document.getBlocks()) {
        for (const piece of block.text.getPieces()) {
          if (position >= p) break count
          if (piece.attachment) nth++
          position += piece.getLength()
        }
      }
      if (position !== p) return
      const mark = this.element.querySelectorAll(`[data-trix-cursor-target=${was.side}]`)[nth]
      const text = mark ? mark.firstChild : null
      if (!text || text.nodeType !== 3) return
      domSel.collapse(text, Math.min(was.offset, text.length))
    } catch (e) {}
  }

  /**
   * What is at the top of the visible part of the editor, and where it is on
   * the screen. Trix makes all its nodes anew when it renders, so the
   * browser does not keep the reader's place by itself: lines someone adds
   * above push what the user is reading, or typing, down the screen. Null
   * when the start of the document is in view.
   *
   * Nodes do not live through a render, and asking Trix where a block is
   * walks the document, so an anchor is a child element by its place among
   * its siblings, counted from both ends, with the start of its text to
   * know it again by. Found by halving, in a list or quote that fills the
   * view in its children in turn.
   */
  scrollAnchors () {
    try {
      const el = this.element
      const first = el.firstElementChild
      if (!first) return null
      const box = el.getBoundingClientRect()
      const top = Math.max(0, box.top)
      const bottom = Math.min(el.ownerDocument.defaultView.innerHeight, box.bottom)
      if (bottom <= top || first.getBoundingClientRect().bottom > top) return null
      const levels = []
      let parent = el
      for (let depth = 0; depth < 4; depth++) {
        const kids = parent.children
        if (kids.length === 0) break
        let lo = 0
        let hi = kids.length - 1
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1
          if (kids[mid].getBoundingClientRect().top <= top + 4) lo = mid; else hi = mid - 1
        }
        // (and the two after it, in case it is the one that changes)
        const level = []
        for (let k = lo; k < Math.min(kids.length, lo + 3); k++) level.push({ fromStart: k, fromEnd: kids.length - 1 - k, text: startOfText(kids[k]), top: kids[k].getBoundingClientRect().top })
        levels.push(level)
        const node = kids[lo]
        if (!SCROLL_CONTAINERS.has(node.nodeName) || node.children.length < 2 || node.getBoundingClientRect().bottom <= bottom) break
        parent = node
      }
      return levels.length > 0 ? levels : null
    } catch (e) { return null }
  }

  /** Scroll so that what scrollAnchors() found is where it was. */
  keepScroll (levels) {
    try {
      const el = this.element
      let parent = el
      let moved = null
      for (const level of levels) {
        const kids = parent.children
        let node = null
        let was = 0
        for (const anchor of level) {
          const a = kids[anchor.fromStart]
          const b = kids[kids.length - 1 - anchor.fromEnd]
          const isA = !!a && startOfText(a) === anchor.text
          const isB = !!b && startOfText(b) === anchor.text
          // (both, with lines added or taken away somewhere: the one that stayed where it was, if one did)
          if (isA && isB && a !== b) node = Math.abs(a.getBoundingClientRect().top - anchor.top) < 1 ? a : b
          else node = isB ? b : isA ? a : null
          if (node) { was = anchor.top; break }
        }
        if (!node) break
        moved = node.getBoundingClientRect().top - was
        // (the levels below are those of the first anchor)
        if (level[0].text !== startOfText(node)) break
        parent = node
      }
      if (moved === null || Math.abs(moved) < 1) return
      const win = el.ownerDocument.defaultView
      // what scrolls: the editor, a box around it, or the page
      for (let box = el; box && box.nodeType === 1; box = box.parentElement) {
        if (box === el.ownerDocument.body || box === el.ownerDocument.documentElement) break
        const overflow = win.getComputedStyle(box).overflowY
        if ((overflow === 'auto' || overflow === 'scroll') && box.scrollHeight > box.clientHeight) { box.scrollTop += moved; return }
      }
      win.scrollBy(0, moved)
    } catch (e) {}
  }

  /** The page's selection is inside this editor (whether or not the editor has the keyboard). */
  selectionInside () {
    try {
      const sel = this.element.ownerDocument.defaultView.getSelection()
      return !!sel && sel.rangeCount > 0 && this.element.contains(sel.anchorNode) && this.element.contains(sel.focusNode)
    } catch (e) { return false }
  }

  /**
   * Put the page's selection at a range of the document without giving the
   * editor the keyboard: the user left the editor for a button of the
   * page, and what they left selected is drawn again. Without this the
   * selection was at the start of the editor, and that is where the caret
   * was when they came back with Tab.
   */
  placeLeftSelection (range, domSel, ends) {
    try {
      const doc = this.composition.document
      const len = doc.getLength()
      const at = [Math.max(0, Math.min(range[0], len - 1)), Math.max(0, Math.min(range[1], len - 1))]
      const dom = this.controller.selectionManager.createDOMRangeFromLocationRange(doc.locationRangeFromRange(at))
      if (!dom) return false
      // (the way it ran)
      let backwards = false
      try {
        if (ends && ends[0] !== null && ends[2] !== null && ends[0].isConnected && ends[2].isConnected) backwards = ends[0].compareDocumentPosition(ends[2]) & 2 /* Node.DOCUMENT_POSITION_PRECEDING */
      } catch (e) {}
      if (backwards) domSel.setBaseAndExtent(dom.endContainer, dom.endOffset, dom.startContainer, dom.startOffset)
      else domSel.setBaseAndExtent(dom.startContainer, dom.startOffset, dom.endContainer, dom.endOffset)
      return true
    } catch (e) { return false }
  }

  /**
   * Move an end of the page's selection from the end of a block to the very
   * start of the next block's element, where it was before the document was
   * drawn again (see setDocumentRemote). Only if Trix reads both places as
   * the same one, so its own range does not change.
   * @param {Selection} domSel
   * @param {boolean[]} which the anchor, the focus
   */
  placeOverBreak (domSel, which) {
    try {
      if (domSel.rangeCount === 0) return
      // (a caret, where only the break was selected: the end that was over the break is the later one)
      if (domSel.isCollapsed && which[0] === which[1]) return
      const mapper = this.controller.selectionManager.locationMapper
      const doc = this.composition.document
      const ends = [[domSel.anchorNode, domSel.anchorOffset], [domSel.focusNode, domSel.focusOffset]]
      let changed = false
      for (const k of [0, 1]) {
        if (!which[k]) continue
        const [node, offset] = ends[k]
        if (!this.element.contains(node)) continue
        const walker = this.element.ownerDocument.createTreeWalker(this.element, 1 /* NodeFilter.SHOW_ELEMENT */)
        walker.currentNode = node
        let next = null
        for (let n = walker.nextNode(), tries = 0; n && tries < 50; n = walker.nextNode(), tries++) {
          if (n.contains(node)) continue
          if (n.firstChild && n.firstChild.nodeType === 8 && n.firstChild.data === 'block' && (node.compareDocumentPosition(n) & 4 /* Node.DOCUMENT_POSITION_FOLLOWING */)) { next = n; break }
        }
        if (!next) continue
        const here = mapper.findLocationFromContainerAndOffset(node, offset)
        const there = mapper.findLocationFromContainerAndOffset(next, 0)
        if (!here || !there || doc.positionFromLocation(here) !== doc.positionFromLocation(there)) continue
        ends[k] = [next, 0]
        changed = true
      }
      if (!changed) return
      // (One made with the mouse, a paragraph picked with a triple click,
      // has no direction on a Mac: as a bare range, or the next Shift and
      // left arrow gave up the break at its end, where it should have
      // taken in a letter before its start.)
      if (!this.keySelected && directionless(this.element.ownerDocument.defaultView)) {
        const range = this.element.ownerDocument.createRange()
        range.setStart(ends[0][0], ends[0][1])
        range.setEnd(ends[1][0], ends[1][1])
        if (range.collapsed) { range.setStart(ends[1][0], ends[1][1]); range.setEnd(ends[0][0], ends[0][1]) }
        domSel.removeAllRanges()
        domSel.addRange(range)
      } else domSel.setBaseAndExtent(ends[0][0], ends[0][1], ends[1][0], ends[1][1])
    } catch (e) {}
  }

  /**
   * A space typed just before a line break (Shift+Enter), or standing right
   * after one, is a non-breaking space in the page: the browser puts that there so that it shows, and
   * Trix leaves it. When Trix draws the block again it draws a plain space,
   * which does not show at the end of a line, and in Chromium the next key
   * typed after it goes before it. So after a remote change is drawn, such
   * a space is made non-breaking in the page again. (The document is not
   * touched: both read as a space.)
   */
  /** For each line break in the page, whether the space before it and the one after it (if there is one) is a non-breaking one. */
  spacesAtBreaks () {
    try {
      return Array.from(this.element.querySelectorAll('br')).map((br) => {
        const before = br.previousSibling
        const after = br.nextSibling
        return [!!before && before.nodeType === 3 && before.data.endsWith('\u00a0'), !!after && after.nodeType === 3 && after.data.startsWith('\u00a0')]
      })
    } catch (e) { return null }
  }

  keepSpacesBeforeBreaks (were) {
    try {
      const input = this.controller.inputController
      const observer = input && input.mutationObserver && input.mutationObserver.observer
      let changed = false
      const breaks = Array.from(this.element.querySelectorAll('br'))
      // (Only where the page had one before: a space that was there when
      // the break was put in after it is a plain one, and the end of the
      // line, for the key that goes there, is before it. With the breaks
      // not the ones that were there, the change having added or removed
      // some, every such space is taken to have been one.)
      const known = Array.isArray(were) && were.length === breaks.length
      breaks.forEach((br, k) => {
        const before = br.previousSibling
        if (before && before.nodeType === 3 && before.data.endsWith(' ') && (!known || were[k][0])) {
          before.data = before.data.slice(0, -1) + '\u00a0'
          changed = true
        }
        // (and one at the start of the line after it, the same way)
        const after = br.nextSibling
        if (after && after.nodeType === 3 && after.data.startsWith(' ') && (!known || were[k][1])) {
          after.data = '\u00a0' + after.data.slice(1)
          changed = true
        }
      })
      // (Trix is not to take this for something typed)
      if (changed && observer && observer.takeRecords) observer.takeRecords()
    } catch (e) {}
  }

  /**
   * The text formats the user has switched on or off at the caret for what
   * they type next: how Trix's current attributes differ from those of the
   * text at the caret (null for one switched off). Null if there are none.
   */
  pendingAttributes () {
    try {
      // (Trix has changed its document and is about to move the caret, and
      // it takes the formats from the text at the new place then: a format
      // that was switched on and is gone with a Delete was put back after
      // someone else's change that came before the frame, and what was
      // typed next had it.)
      const asked = this.controller.requestedLocationRange
      if (asked && this.controller.compositionRevisionWhenLocationRangeRequested === this.composition.revision) return null
      const range = this.composition.getSelectedRange()
      if (!range || range[0] !== range[1]) return null
      // (The caret has gone somewhere else and Trix has not heard of it
      // yet, as for a fifth of a second after a click: the formats it has
      // are still those of the old place, and it drops what was switched
      // on there when it hears. Carried over a change from someone else
      // in that time, they were given to what was typed at the new place.)
      const manager = this.controller.selectionManager
      const page = manager && manager.paused ? this.safeSelectedRange() : null
      if (page && (page[0] !== range[0] || page[1] !== range[1])) return null
      const now = this.composition.currentAttributes || {}
      const there = this.composition.document.getCommonAttributesAtRange(range) || {}
      const known = this.config.textAttributes
      const pending = {}
      for (const key of Object.keys(known)) {
        if (key === FROZEN || equal(now[key], there[key])) continue
        pending[key] = now[key] === undefined ? null : now[key]
      }
      return isEmptyObject(pending) ? null : pending
    } catch (e) { return null }
  }

  /**
   * Concurrent edits (or another client) can leave text after the final block
   * break. Trix closes its last block with a break of its own, so its
   * document is then one longer than the Y.Text. That break is not written
   * here: every editor would add one. It is noted, and written by
   * flushLocal() when this editor next makes a change.
   */
  noteTrailingBreak () {
    const n = this.ytext.length
    if (n === 0) { this.missingBreak = false; return }
    const last = sliceRuns(deltaRuns(this.ytext.toDelta()), n - 1, n)[0]
    this.missingBreak = !(last && !last.embed && (last.str === '\n' || last.str === '\r') && last.attrs.blockBreak)
  }

  // ---- selection <-> relative positions -------------------------------------

  selectionToRelative () {
    const range = this.safeSelectedRange()
    if (!range) return null
    // (While others' changes are held back the editor's positions are the
    // shadow's, whose items are the document's too. Counted in the document,
    // which already had what the others wrote, the selection kept with an
    // undo step was somewhere else: after a word was dragged, or typed
    // through an input method, undo left the caret lines away.)
    const text = this.wtext
    const clamp = (i) => Math.max(0, Math.min(i, text.length))
    // A caret stays before what someone else types exactly there, which is
    // also where the editor keeps its own caret through a remote change
    // (see mapIndex): both of its ends, or the text typed there came out
    // between the two and was drawn as that person's selection over the
    // new text. The start of a selection stays after it, as the editor
    // keeps its own: what is typed right before a selection is not in it.
    return {
      anchor: Y.createRelativePositionFromTypeIndex(text, clamp(range[0]), range[0] === range[1] ? -1 : 0),
      head: Y.createRelativePositionFromTypeIndex(text, clamp(range[1]), -1)
    }
  }

  relativeToIndex (rel) {
    // (in what the editor shows: while others' changes are held back, the
    // shadow, where a place in text that is still waiting is no place yet)
    let abs = null
    try { abs = Y.createAbsolutePositionFromRelativePosition(rel, this.wdoc) } catch (e) {}
    if (!abs || abs.type !== this.wtext) return null
    return Math.min(abs.index, Math.max(0, this.composition.document.getLength() - 1))
  }

  /** Where the last thing an undo or redo step changed in the text ends: behind what it put in, or where it took something out. Null if it changed nothing there. */
  endOfChange (event) {
    try {
      const events = event.changedParentTypes && event.changedParentTypes.get(this.ytext)
      if (!events) return null
      let end = null
      for (const each of events) {
        if (each.target !== this.ytext) continue
        let index = 0
        for (const op of each.delta) {
          if (op.retain !== undefined) index += op.retain
          else if (op.insert !== undefined) { index += typeof op.insert === 'string' ? op.insert.length : 1; end = index } else if (op.delete !== undefined) end = index
        }
      }
      return end === null ? null : Math.min(end, Math.max(0, this.composition.document.getLength() - 1))
    } catch (e) { return null }
  }

  restoreSelection ({ anchor, head }) {
    const a = this.relativeToIndex(anchor)
    const h = this.relativeToIndex(head)
    if (a === null || h === null) return
    try { this.editor.setSelectedRange([Math.min(a, h), Math.max(a, h)]) } catch (e) {}
  }

  // ---- undo -----------------------------------------------------------------

  patchUndo () {
    const ed = this.editor
    this.origUndo = { undo: ed.undo, redo: ed.redo, canUndo: ed.canUndo, canRedo: ed.canRedo, recordUndoEntry: ed.recordUndoEntry }
    ed.undo = () => this.runUndo(() => this.undoManager.undo())
    ed.redo = () => this.runUndo(() => this.undoManager.redo())
    ed.canUndo = () => this.undoManager.undoStack.length > 0
    ed.canRedo = () => this.undoManager.redoStack.length > 0
    // Undo steps end where Trix's own would: Yjs alone goes by time, and
    // everything done less than captureTimeout after the change before it
    // is one step. Trix says before each change what kind it is, and makes
    // a new step unless it is more of the same (typing in the same block).
    this.lastUndoKey = null
    this.undoSelection = null
    ed.recordUndoEntry = (description, { context, consolidatable } = {}) => {
      let key = null
      if (consolidatable) { try { key = JSON.stringify([description, context]) } catch (e) {} }
      // (a composition is one step: see onCompositionStart)
      if (!this.composeStep && (key === null || key !== this.lastUndoKey)) this.undoManager.stopCapturing()
      this.lastUndoKey = key
      // (where the selection is before the change that follows at once)
      try {
        const before = this.selectionToRelative()
        this.undoSelection = before
        Promise.resolve().then(() => { if (this.undoSelection === before) this.undoSelection = null })
      } catch (e) {}
    }
  }

  runUndo (fn) {
    this.lastUndoKey = null
    this.release()
    if (this.composition.document !== this.lastDoc) this.flushLocal()
    // (the selection before the step, for the step that takes this one back: see onStackAdded)
    try { this.undoSelection = this.selectionToRelative() } catch (e) { this.undoSelection = null }
    try {
      fn()
    } catch (e) {
      // Known Yjs bug (yjs/yjs#809). Whatever the transaction did is in Y;
      // show exactly that.
      console.error('y-trix: undo failed', e)
      this.renderAll()
    } finally {
      // Yjs notes the step it is undoing and forgets it when it is done. If
      // something threw on the way, the note stays, and Yjs takes every
      // later undo and redo for one that is already under way: the buttons
      // are lit and do nothing. So forget it here.
      if (this.undoManager.currStackItem != null) this.undoManager.currStackItem = null
      this.undoSelection = null
    }
    this.updateActions()
  }

  updateActions () {
    if (this.controller && this.controller.updateCurrentActions) this.controller.updateCurrentActions()
  }

  // ---- awareness ------------------------------------------------------------

  setupAwareness () {
    const doc = this.element.ownerDocument
    // opts.cursors === false: this editor's selection is still published,
    // and the other users' are not drawn (the app draws them, or nobody).
    this.overlay = null
    if (this.opts.cursors !== false) {
      this.overlay = doc.createElement('div')
      this.overlay.className = 'y-trix-cursors'
      this.overlay.setAttribute('data-y-trix-overlay', '')
      // (not for a screen reader to come upon at the end of the page: names with no text around them)
      this.overlay.setAttribute('aria-hidden', 'true')
      this.overlay.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:10'
      doc.body.appendChild(this.overlay)
    }

    this.onSelectionChange = () => {
      if (this.applyingRemote) return
      const cur = this.awareness.getLocalState()
      if (!cur) return
      const sel = this.isFocused() ? this.selectionToRelative() : null
      const json = sel ? { anchor: Y.relativePositionToJSON(sel.anchor), head: Y.relativePositionToJSON(sel.head) } : (cur.cursor || null)
      if (stable(cur.cursor) !== stable(json)) this.awareness.setLocalStateField('cursor', json)
    }
    // (and after a render: a change can move the caret without Trix saying
    // that the selection changed. A block made a code block keeps the caret
    // at the same place in its block, which is another place in the document.)
    // (And when the focus comes back: a toolbar button takes it for a moment
    // in some browsers, and what the button did happened while it was away.)
    for (const type of ['trix-selection-change', 'trix-change', 'trix-render', 'focus']) this.element.addEventListener(type, this.onSelectionChange)
    // (And when the page's selection changes where Trix sees no change: a
    // selected block break, which Chromium's Trix takes for a caret.)
    this.onPageSelection = () => { if (this.isFocused()) this.onSelectionChange() }
    this.element.ownerDocument.addEventListener('selectionchange', this.onPageSelection)
    this.onRender = () => this.renderCursors()
    /** The last cursor of each of the others that had a place in the editor. */
    this.cursorsShown = new Map()
    this.awareness.on('change', this.onRender)
    this.element.addEventListener('trix-render', this.onRender)
    // (what is typed through an input method is not drawn by Trix: the
    // browser writes it, and the others' carets after it have to move too)
    this.element.addEventListener('trix-change', this.onRender)
    doc.defaultView.addEventListener('resize', this.onRender)
    doc.addEventListener('scroll', this.onRender, true)
  }

  /**
   * Draw the other users' carets, at the next animation frame. Finding
   * where a caret goes makes the browser lay the document out, which it
   * would otherwise do once per frame: drawn after every remote change, a
   * few keystrokes arriving together in a very long block cost a layout
   * each.
   */
  renderCursors () {
    if (!this.overlay || this.destroyed || this.cursorFrame) return
    const win = this.overlay.ownerDocument.defaultView
    const draw = () => {
      this.cursorFrame = 0
      if (!this.overlay || this.destroyed) return
      try {
        this.drawCursors()
      } catch (e) {
        // a peer's awareness state must not be able to break this editor
        console.error('y-trix: drawing remote carets failed', e)
      }
    }
    if (!win || typeof win.requestAnimationFrame !== 'function') { draw(); return }
    this.cursorFrame = win.requestAnimationFrame(draw)
  }

  drawCursors () {
    const doc = this.overlay.ownerDocument
    const win = doc.defaultView
    if (!win) return
    const sm = this.controller && this.controller.selectionManager
    this.overlay.textContent = ''
    const document = this.composition.document
    const max = document.getLength() - 1
    const domRange = (s, e) => {
      try {
        return sm.createDOMRangeFromLocationRange(document.locationRangeFromRange([s, e]))
      } catch (err) { return null }
    }
    const states = this.awareness.getStates()
    for (const id of Array.from(this.cursorsShown.keys())) if (!states.has(id)) this.cursorsShown.delete(id)
    states.forEach((state, clientID) => {
      if (clientID === this.awareness.clientID || !state || typeof state !== 'object' || !state.cursor || typeof state.cursor !== 'object') return
      const user = state.user
      const color = cursorColor(user)
      let a, h
      const place = (cursor) => {
        try {
          a = this.relativeToIndex(Y.createRelativePositionFromJSON(cursor.anchor))
          h = this.relativeToIndex(Y.createRelativePositionFromJSON(cursor.head))
        } catch (e) { a = h = null }
        return a !== null && h !== null
      }
      // (A caret in text that waits to be shown has no place in the editor
      // yet: it stays where it was last, with the text it was in then.)
      if (place(state.cursor)) this.cursorsShown.set(clientID, state.cursor)
      else if (!this.held || !this.cursorsShown.has(clientID) || !place(this.cursorsShown.get(clientID))) return
      a = Math.min(a, max); h = Math.min(h, max)
      const sx = win.scrollX
      const sy = win.scrollY
      if (a !== h) {
        const r = domRange(Math.min(a, h), Math.max(a, h))
        if (r) {
          for (const rect of Array.from(r.getClientRects())) {
            if (rect.width === 0) continue
            const box = doc.createElement('div')
            box.className = 'y-trix-selection'
            box.style.cssText = `position:absolute;left:${rect.left + sx}px;top:${rect.top + sy}px;width:${rect.width}px;height:${rect.height}px;background:${color};opacity:.25`
            box.style.setProperty('--y-trix-color', color)
            this.overlay.appendChild(box)
          }
        }
      }
      const caretRange = domRange(h, h)
      let rect = caretRange && caretRange.getClientRects()[0]
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        // Empty block or block start: measure the next character instead.
        const r = domRange(h, Math.min(h + 1, max + 1))
        const rects = r ? Array.from(r.getClientRects()) : []
        rect = rects[0] ? { left: rects[0].left, top: rects[0].top, height: rects[0].height } : null
      }
      if (!rect) return
      const caret = doc.createElement('div')
      caret.setAttribute('data-y-caret', String(clientID))
      caret.className = 'y-trix-caret'
      caret.style.cssText = `position:absolute;left:${rect.left + sx}px;top:${rect.top + sy}px;width:2px;height:${rect.height || 16}px;background:${color}`
      caret.style.setProperty('--y-trix-color', color)
      const label = doc.createElement('div')
      label.textContent = cursorName(user, clientID)
      label.className = 'y-trix-caret-label'
      label.style.cssText = `position:absolute;left:0;top:-14px;font:10px sans-serif;color:#fff;background:${color};padding:0 3px;white-space:nowrap;border-radius:2px;max-width:160px;overflow:hidden;text-overflow:ellipsis`
      caret.appendChild(label)
      this.overlay.appendChild(caret)
    })
  }

  // ---- teardown -------------------------------------------------------------

  destroy () {
    if (this.destroyed) return
    if (!this.attached) {
      // never got as far as the editor
      this.destroyed = true
      this.element.removeEventListener('trix-initialize', this.onInitialize)
      return
    }
    this.release()
    this.destroyed = true
    if (this.onInitialize) this.element.removeEventListener('trix-initialize', this.onInitialize)
    this.element.removeEventListener('trix-file-accept', this.onFileAccept)
    if (this.verifyTimer) clearTimeout(this.verifyTimer)
    for (const type of ['input', 'keyup', 'mouseup', 'focusin']) this.element.ownerDocument.removeEventListener(type, this.onFieldEvent, true)
    this.element.removeEventListener('mousedown', this.onMouseDown)
    this.element.removeEventListener('keydown', this.onGoalKey, true)
    for (const type of ['keydown', 'beforeinput', 'compositionstart']) this.element.removeEventListener(type, this.onMovedKey, true)
    for (const type of ['mousedown', 'keydown', 'blur']) this.element.removeEventListener(type, this.onPick, true)
    this.element.removeEventListener('mouseup', this.onLineEndClick)
    this.win.removeEventListener('mouseup', this.onPick, true)
    for (const type of ['mousedown', 'beforeinput', 'blur']) this.element.removeEventListener(type, this.onGoalEnd, true)
    this.win.removeEventListener('mousemove', this.onMouseMove, true)
    for (const type of ['mouseup', 'dragend', 'drop', 'blur']) this.win.removeEventListener(type, this.onMouseUp, true)
    this.win.removeEventListener('contextmenu', this.onContextMenu, true)
    this.element.removeEventListener('keydown', this.onDirectionKey, true)
    this.win.removeEventListener('mousedown', this.onDirectionKey, true)
    for (const type of ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'beforeinput']) this.win.removeEventListener(type, this.onMenuEnd, true)
    clearTimeout(this.menuTimer)
    this.element.removeEventListener('compositionstart', this.onCompositionStart)
    this.element.removeEventListener('compositionend', this.onCompositionEnd)
    this.element.removeEventListener('blur', this.onBlur)
    if (this.shadow) { this.doc.off('update', this.onDocUpdate); this.shadow.destroy() }
    this.ytext.unobserve(this.onYChange)
    this.composition.setDocument = this.origSetDocument
    if (this.translate === null) this.element.removeAttribute('translate')
    else this.element.setAttribute('translate', this.translate)
    delete this.composition.getLocationRange
    this.editor.filters.splice(0, this.editor.filters.length, ...this.origFilters)
    this.element.removeEventListener('trix-attachment-edit', this.onAttachmentEdit)
    this.element.removeEventListener('input', this.onInput)
    Object.assign(this.editor, this.origUndo)
    this.undoManager.off('stack-item-added', this.onStackAdded)
    this.undoManager.off('stack-item-popped', this.onStackPopped)
    if (this.ownsUndo) {
      this.undoManager.destroy()
    } else {
      this.undoManager.captureTimeout = this.capturePause
      this.undoManager.removeTrackedOrigin(this)
    }
    if (this.awareness) {
      const doc = this.element.ownerDocument
      for (const type of ['trix-selection-change', 'trix-change', 'trix-render', 'focus']) this.element.removeEventListener(type, this.onSelectionChange)
      this.element.ownerDocument.removeEventListener('selectionchange', this.onPageSelection)
      this.element.removeEventListener('trix-render', this.onRender)
      this.element.removeEventListener('trix-change', this.onRender)
      this.awareness.off('change', this.onRender)
      doc.defaultView.removeEventListener('resize', this.onRender)
      doc.removeEventListener('scroll', this.onRender, true)
      if (this.awareness.getLocalState() !== null) this.awareness.setLocalStateField('cursor', null)
      if (this.overlay) this.overlay.remove()
    }
  }
}

/** Carry an index through a Y.Text delta. Inserts at the index go after it. */
/** The same, with inserts at the index going before it: for the start of a selection. */
const mapIndexAfter = (delta, index) => {
  let pos = 0
  let rest = index
  for (const op of delta) {
    if (op.insert !== undefined) {
      pos += typeof op.insert === 'string' ? op.insert.length : 1
    } else if (op.delete !== undefined) {
      if (rest < op.delete) return pos
      rest -= op.delete
    } else {
      if (rest < op.retain) return pos + rest
      pos += op.retain
      rest -= op.retain
    }
  }
  return pos + rest
}

const mapIndex = (delta, index) => {
  let pos = 0 // position in the new text
  let rest = index // characters of the old text before index not yet passed
  for (const op of delta) {
    if (op.insert !== undefined) {
      const n = typeof op.insert === 'string' ? op.insert.length : 1
      if (rest === 0) return pos
      pos += n
    } else if (op.delete !== undefined) {
      if (rest <= op.delete) return pos
      rest -= op.delete
    } else {
      if (rest <= op.retain) return pos + rest
      pos += op.retain
      rest -= op.retain
    }
  }
  return pos + rest
}

const rangesEqual = (a, b) =>
  a.startContainer === b.startContainer && a.startOffset === b.startOffset &&
  a.endContainer === b.endContainer && a.endOffset === b.endOffset
