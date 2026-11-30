// One thing the user does (a key, a click on the toolbar), and a change
// from someone else somewhere else in the document, handed over at a chosen
// instant: in the task after the key is heard of, after the input, before
// the next frame is drawn. Whenever it comes, the document and the caret
// have to end up as they do when it comes a moment after everything has
// settled: the two changes do not touch, so the order they are heard in may
// not matter. (tests/moment.spec.js does this at random and counts
// characters; this compares the whole outcome, formats, blocks and caret,
// for each action.) TIMED_ALL=1 tries every event and instant, and more
// changes.
//
// Not tried: a change made inside the input event itself, before Trix has
// handled it (a listener of the app's can do that, a network cannot). Trix
// alone puts the typed character in the wrong place then; see the README.
import { test, expect } from '@playwright/test'
import { open, docJSON, consistent, rendered } from './helpers.js'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const HTML = '<div>Hello brave world</div><ul><li>one</li><li>two</li><li>three</li></ul><blockquote>quote text</blockquote><div>last <strong>bold</strong> end</div>'
// name, the selection (the word it is in, how far in, how long), the keys before, and the last one: the change is timed by that
const ACTIONS = [
  ['a letter', ['brave', 2, 0], [], 'x'],
  ['Enter in a line', ['brave', 2, 0], [], 'Enter'],
  ['Enter at the end of a list item', ['two', 3, 0], [], 'Enter'],
  ['Enter in an empty list item', ['two', 3, 0], ['Enter'], 'Enter'],
  ['Backspace at the start of a list item', ['two', 0, 0], [], 'Backspace'],
  ['Backspace at the start of a quote', ['quote', 0, 0], [], 'Backspace'],
  ['Delete at the end of a line', ['world', 5, 0], [], 'Delete'],
  ['bold for a selection', ['brave', 0, 5], [], mod + '+b'],
  ['bold and then a letter', ['brave', 2, 0], [mod + '+b'], 'x'],
  ['a letter over a selection', ['brave', 1, 3], [], 'x'],
  ['Tab in a list item', ['two', 1, 0], [], 'Tab'],
  // (one letter: two typed far enough apart, on a busy machine, are two steps)
  ['undo', ['brave', 2, 0], ['a'], mod + '+z'],
  ['redo', ['brave', 2, 0], ['a', mod + '+z'], mod + '+Shift+z'],
  ['an arrow key', ['brave', 2, 0], [], 'ArrowRight'],
  ['Shift and an arrow key', ['brave', 2, 0], ['Shift+ArrowRight'], 'Shift+ArrowRight'],
  ['Backspace over a selection', ['brave', 1, 3], [], 'Backspace'],
  ['Backspace over a selection across blocks', ['world', 2, 9], [], 'Backspace'],
  ['Shift+Enter', ['quote', 3, 0], [], 'Shift+Enter'],
  ['the heading button', ['brave', 2, 0], [], 'button:heading1'],
  ['the quote button', ['one', 1, 0], [], 'button:quote'],
  ['the bullet button', ['brave', 1, 0], [], 'button:bullet'],
  ['the code button', ['brave', 1, 0], [], 'button:code'],
  // (with an attachment in a line of its own words, "pic" before it and "after" behind: a
  // letter typed right behind one is, until Trix draws it, in a node with a
  // character that only holds the caret)
  ['a letter after an attachment', ['pic', 5, 0], [], 'x', 'attachment'],
  ['a second letter after an attachment', ['pic', 5, 0], ['y'], 'x', 'attachment'],
  ['a letter before an attachment', ['pic', 4, 0], [], 'x', 'attachment'],
  ['Backspace after an attachment', ['pic', 5, 0], [], 'Backspace', 'attachment'],
  ['Delete before an attachment', ['pic', 4, 0], [], 'Delete', 'attachment'],
  ['Enter after an attachment', ['pic', 5, 0], [], 'Enter', 'attachment'],
  ['an arrow key over an attachment', ['pic', 4, 0], [], 'ArrowRight', 'attachment'],
  ['a letter over a selected attachment', ['pic', 4, 0], ['Shift+ArrowRight'], 'x', 'attachment'],
  // (The arrow again after the change, the number of times at the end. In
  // the first line the up arrow goes to the line's start and in the last
  // the down arrow to its end: the column the binding keeps for the arrows
  // is not gone back to there.)
  ['the up arrow from a list item to the first line and on', ['two', 2, 0], [], 'ArrowUp', '', 3],
  ['the down arrow from a list item to the last line and on', ['three', 2, 0], [], 'ArrowDown', '', 3],
  ['the up arrow in the first line', ['brave', 2, 0], [], 'ArrowUp', '', 1],
  ['the down arrow past an attachment', ['world', 2, 0], [], 'ArrowDown', 'attachment', 2]
]
const all = !!process.env.TIMED_ALL
// (the last three are in the line the user is in for some of the actions: a
// line that is split, joined to the one before, nested or made something
// else under what someone is typing into it)
const REMOTES = all ? ['start', 'end', 'bold first', 'heading last', 'line start', 'delete hello', 'item in', 'in two', 'in quote', 'in world'] : ['start', 'heading last', 'in two']
const KEY_MOMENTS = all
  ? ['keydown', 'beforeinput', 'input', 'keyup', 'selectionchange'].flatMap((e) => ['task', 'frame'].map((p) => [e, p])).concat([['keydown', 'now'], ['keydown', 'microtask'], ['keyup', 'now'], ['keyup', 'microtask']])
  : [['keydown', 'task'], ['keydown', 'frame'], ['input', 'task'], ['input', 'frame'], ['keyup', 'task']]
const BUTTON_MOMENTS = all
  ? ['mousedown', 'mouseup', 'click'].flatMap((e) => ['now', 'microtask', 'task', 'frame'].map((p) => [e, p]))
  : [['mousedown', 'task'], ['click', 'task'], ['click', 'frame']]

for (const [name, where, before, last, attachment, more] of ACTIONS) {
  test(`trix: ${name}, and a change from someone else at an instant around it, ends as it does when the change comes later`, async ({ page }) => {
    test.setTimeout(all ? 600000 : 120000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)))
    await open(page)
    await docJSON(page, 0)
    const moments = [['late', 'late']].concat(last.startsWith('button:') ? BUTTON_MOMENTS : KEY_MOMENTS)
    const wrong = []
    for (const remote of REMOTES) {
      // (a walk with the arrows goes another way when lines on it are added or changed)
      if (all && more && !['start', 'heading last', 'in two'].includes(remote)) continue
      // (the selection that is deleted takes in what the change is found by)
      if (name === 'Backspace over a selection across blocks' && (remote === 'in two' || remote === 'in world')) continue
      const results = {}
      for (const [event, phase] of moments) {
        await page.evaluate(async ({ HTML, where, remote, event, phase, attachment }) => {
          const [a, b] = window.ytDemo.peers
          a.element.focus()
          a.editor.loadHTML(attachment ? HTML.replace('</div>', '</div><div>pic after</div>') : HTML)
          if (attachment) {
            const p = a.editor.getDocument().toString().indexOf('pic ') + 4
            a.editor.setSelectedRange([p, p])
            a.editor.insertAttachment(new window.Trix.Attachment({ content: '<b>@m</b>', contentType: 'mention' }))
          }
          window.ytDemo.syncAll()
          await new Promise((resolve) => setTimeout(resolve, 30))
          const at = a.editor.getDocument().toString().indexOf(where[0]) + where[1]
          const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
          for (let tries = 0; tries < 10; tries++) {
            a.editor.setSelectedRange([at, at + where[2]])
            await frame()
            const r = a.editor.getSelectedRange()
            if (r[0] === at && r[1] === at + where[2]) break
          }
          // (Trix hears of the selection a moment later, and an undo step ends there)
          await new Promise((resolve) => setTimeout(resolve, 60))
          a.binding.undoManager.clear()
          b.binding.undoManager.clear()
          window.injected = false
          window.inject = () => {
            if (window.injected) return
            window.injected = true
            // (found by words the user's action leaves alone, whether or not it has been heard of here)
            // (a character for an attachment, as Y counts)
            const y = b.doc.getText('trix'); const u = y.toDelta().map((op) => typeof op.insert === 'string' ? op.insert : '\uFFFC').join('')
            b.doc.transact(() => {
              if (remote === 'start') y.insert(u.indexOf('Hello'), 'RR')
              if (remote === 'end') y.insert(u.indexOf(' end') + 4, 'RR')
              if (remote === 'bold first') y.format(u.indexOf('Hello'), 5, { bold: true })
              if (remote === 'heading last') y.format(u.indexOf(' end') + 4, 1, { block: ['heading1'] })
              if (remote === 'line start') y.insert(0, 'RR\n', { blockBreak: true })
              if (remote === 'delete hello') y.delete(u.indexOf('Hello'), 6)
              if (remote === 'item in') y.insert(u.indexOf('three'), 'RR')
              if (remote === 'in two') y.insert(u.indexOf('two') + 2, 'RR')
              if (remote === 'in quote') y.insert(u.indexOf('text') + 2, 'RR')
              if (remote === 'in world') y.insert(u.indexOf('world') + 3, 'RR')
            }, 'a peer')
            window.ytDemo.syncAll()
          }
          window.arm = () => {
            if (event === 'late') return
            const heard = () => {
              document.removeEventListener(event, heard, true)
              if (phase === 'now') window.inject()
              if (phase === 'microtask') Promise.resolve().then(window.inject)
              if (phase === 'task') setTimeout(window.inject, 0)
              if (phase === 'frame') requestAnimationFrame(window.inject)
            }
            document.addEventListener(event, heard, true)
          }
        }, { HTML, where, remote, event, phase, attachment: !!attachment })
        for (const key of before) { await page.keyboard.press(key); await page.waitForTimeout(40) }
        await page.evaluate(() => window.arm())
        if (last.startsWith('button:')) await page.locator(`trix-toolbar [data-trix-attribute=${last.slice(7)}]`).first().click()
        else await page.keyboard.press(last)
        await page.waitForTimeout(120)
        for (let k = 0; k < (more || 0); k++) { await page.keyboard.press(last); await page.waitForTimeout(60) }
        await page.evaluate(() => window.inject())
        await page.waitForTimeout(60)
        // (a letter where the caret has ended up)
        await page.keyboard.type('Z')
        await page.evaluate(() => window.ytDemo.syncAll())
        await page.waitForTimeout(60)
        const docs = [await docJSON(page, 0), await docJSON(page, 1)]
        const sel = await page.evaluate(() => JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()))
        const key = `${remote}, ${phase} after ${event}`
        if (docs[0] !== docs[1]) wrong.push(key + ': the two editors differ')
        if ((await consistent(page)).includes(false)) wrong.push(key + ': an editor does not show what is in Y')
        if ((await rendered(page)).includes(false)) wrong.push(key + ': an editor has not drawn its document')
        results[key] = docs[0] + ' ' + sel
      }
      const late = results[`${remote}, late after late`]
      for (const key in results) if (results[key] !== late) wrong.push(`${key}:\n   got  ${results[key].slice(0, 400)}\n   late ${late.slice(0, 400)}`)
    }
    expect(wrong).toEqual([])
    expect(errors).toEqual([])
  })
}
