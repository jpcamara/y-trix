// Things a user does one after another, picked at random (letters, Enter,
// Backspace, moving and selecting with the keys, formats, the toolbar's
// buttons, clicks and double clicks), and one change from someone else in a far part of the
// document, handed over at a random instant in the middle of them (see
// tests/timed.spec.js). The two do not touch, so the document and the
// caret have to end up as they do when the change comes after everything:
// each run is done three times, with the change last, with it in the
// middle, and with it last again, and a run whose first and third differ
// (Trix does not always make the same of the same keys) is left out.
// ORDER_SEEDS=1,2,3 ORDER_ROUNDS=8 pick the runs.
//
// Left out: undo and redo (Trix alone ends its undo steps now here, now
// there, for the same keys), and Tab, which outside a list leaves the
// editor. Only with ORDER_MORE=1: Shift and a click, and the up and down
// arrows, which can walk into the part the other person changes. Known
// there, in Firefox: a word in the first line picked with a double click,
// then Shift and the up arrow, takes in the line from its start to the
// end of the word, and after someone else's change to the start of the
// word (`ORDER_MORE=1 ORDER_MANY=1 ORDER_SEEDS=953`).
import { test, expect } from '@playwright/test'
import { open, docJSON, consistent, rendered } from './helpers.js'
const mac = process.platform === 'darwin'
const mod = mac ? 'Meta' : 'Control'
const HTML = '<div>Alpha beta gamma delta</div><ul><li>one</li><li>two</li></ul><blockquote>quote text</blockquote><div>middle line here</div><div>pic  after</div><h1>GUARD</h1><div>remote part word</div>'
const STARTS = [['Alpha', 2], ['beta', 0], ['gamma', 5], ['delta', 5], ['one', 0], ['one', 3], ['two', 1], ['quote', 0], ['quote', 3], ['text', 4], ['middle', 0], ['line', 2]]
const ALL_KEYS = ['a', 'b', 'c', 'Space', 'Enter', 'Enter', 'Shift+Enter', 'Backspace', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowRight', mod + '+b', mod + '+i', mac ? 'Meta+ArrowLeft' : 'Home', mac ? 'Meta+ArrowRight' : 'End', mac ? 'Alt+ArrowLeft' : 'Control+ArrowLeft', mac ? 'Alt+Shift+ArrowRight' : 'Control+Shift+ArrowRight', mac ? 'Alt+Backspace' : 'Control+Backspace', 'button:bullet', 'button:quote', 'button:heading1', 'button:code', 'button:number', 'button:strike', 'button:increaseNestingLevel', 'button:decreaseNestingLevel', 'click:beta', 'click:gamma', 'click:one', 'click:quote', 'click:line', 'dblclick:gamma', 'dblclick:two', 'dblclick:text', 'click:pic']
// ORDER_NEAR=1: the change is in the lines the user is in, in the middle
// of a word. Where the caret happens to be at that very place, or the
// user's own keys take the word away, the two orders rightly differ.
// (ORDER_MANY=1: three changes, of kinds that do not depend on each other's order)
const REMOTES = process.env.ORDER_MANY ? ['insert', 'bold', 'heading', 'append'] : process.env.ORDER_NEAR ? ['near gamma', 'near one', 'near two', 'near quote', 'near line', 'near alpha'] : ['insert', 'bold', 'heading', 'append', 'delete', 'quote']
const NEAR = { 'near gamma': ['gamma', 3], 'near one': ['one', 1], 'near two': ['two', 2], 'near quote': ['text', 2], 'near line': ['line', 1], 'near alpha': ['Alpha', 4] }
// (with the change in the user's lines the clicks are left out: they find their place by a word, which the change may be in)
// (ORDER_MORE=1: Shift and a click too, which after a double click goes on from the word it picked, and the up and down arrows, which keep a column: see tests/pick.spec.js and tests/column.spec.js)
const KEYS = process.env.ORDER_NEAR ? ALL_KEYS.filter((key) => !key.includes('click:')) : process.env.ORDER_MORE ? ALL_KEYS.concat(['shiftclick:delta', 'shiftclick:two', 'shiftclick:line', 'shiftclick:Alpha', 'dblclick:beta', 'dblclick:quote', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'Shift+ArrowUp', 'Shift+ArrowDown']) : ALL_KEYS
const EVENTS = ['keydown', 'beforeinput', 'input', 'keyup', 'selectionchange', 'mousedown', 'click']
for (const seed0 of (process.env.ORDER_SEEDS || '1,2').split(',').map(Number)) {
  test(`trix: a change from someone else in the middle of what a user does, far from it, leaves the same as one that comes after (seed ${seed0})`, async ({ page }) => {
    test.setTimeout(600000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)))
    await open(page)
    await docJSON(page, 0)
    let seed = seed0 * 7919 + 1
    const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
    const wrong = []
    for (let round = 0; round < Number(process.env.ORDER_ROUNDS || 8); round++) {
      const start = STARTS[rand(STARTS.length)]
      const steps = Array.from({ length: 2 + rand(5) }, () => KEYS[rand(KEYS.length)])
      // (ORDER_MANY=1: three changes, each at a step and an instant of its own)
      const remote = REMOTES[rand(REMOTES.length)]
      const at = rand(steps.length)
      const more = process.env.ORDER_MANY && !process.env.ORDER_NEAR ? REMOTES.filter((r) => r !== remote).slice(rand(3), rand(3) + 2).map((r) => [r, rand(steps.length), EVENTS[rand(EVENTS.length)], ['task', 'frame'][rand(2)]]) : []
      const event = EVENTS[rand(EVENTS.length)]
      const phase = ['task', 'frame'][rand(2)]
      const results = []
      for (const timed of [false, true, false]) {
        await page.evaluate(async ({ HTML, start, first, near }) => {
          const [a, b] = window.ytDemo.peers
          a.element.focus()
          a.editor.loadHTML(HTML)
          { const p = a.editor.getDocument().toString().indexOf('pic ') + 4; a.editor.setSelectedRange([p, p]); a.editor.insertAttachment(new window.Trix.Attachment({ content: '<b>@m</b>', contentType: 'mention' })) }
          window.ytDemo.syncAll()
          await new Promise((resolve) => setTimeout(resolve, 30))
          const at = a.editor.getDocument().toString().indexOf(start[0]) + start[1]
          const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
          for (let tries = 0; tries < 10; tries++) { a.editor.setSelectedRange([at, at]); await frame(); const r = a.editor.getSelectedRange(); if (r[0] === at && r[1] === at) break }
          await new Promise((resolve) => setTimeout(resolve, 60))
          a.binding.undoManager.clear(); b.binding.undoManager.clear()
          if (near) {
            const y = b.doc.getText('trix')
            window.nearPlace = window.ytDemo.Y.createRelativePositionFromTypeIndex(y, y.toString().indexOf(near[0]) + near[1])
          }
          window.injected = {}
          window.inject = (remote = first) => {
            if (window.injected[remote]) return
            window.injected[remote] = true
            const y = b.doc.getText('trix'); const u = y.toDelta().map((op) => typeof op.insert === 'string' ? op.insert : '￼').join('')
            if (near) {
              // (the place as it was noted at the start, wherever the user's keys have left it)
              const at = window.ytDemo.Y.createAbsolutePositionFromRelativePosition(window.nearPlace, b.doc)
              if (at) { b.doc.transact(() => y.insert(at.index, 'RR'), 'a peer'); window.ytDemo.syncAll() }
              return
            }
            // (found by its first words, and its end by its last: one of the other changes may have been made already)
            const z = u.indexOf('remote pa')
            if (z < 0) return
            const end = u.indexOf('word', z) + 4
            b.doc.transact(() => {
              if (remote === 'insert') y.insert(z + 9, 'RR')
              if (remote === 'bold') y.format(z, 6, { bold: true })
              if (remote === 'heading') y.format(end, 1, { block: ['heading1'] })
              if (remote === 'quote') y.format(end, 1, { block: ['quote'] })
              if (remote === 'append') y.insert(end + 1, 'appended\n', { blockBreak: true })
              if (remote === 'delete') y.delete(z + 7, 5)
            }, 'a peer')
            window.ytDemo.syncAll()
          }
          window.arm = (event, phase, remote = first) => {
            const inject = () => window.inject(remote)
            const heard = () => {
              document.removeEventListener(event, heard, true)
              if (phase === 'task') setTimeout(inject, 0)
              if (phase === 'frame') requestAnimationFrame(inject)
            }
            document.addEventListener(event, heard, true)
          }
        }, { HTML, start, first: remote, near: NEAR[remote] || null })
        for (let k = 0; k < steps.length; k++) {
          if (timed && k === at) await page.evaluate(({ event, phase }) => window.arm(event, phase), { event, phase })
          for (const [r, where, e, ph] of more) if (timed && k === where) await page.evaluate(({ e, ph, r }) => window.arm(e, ph, r), { e, ph, r })
          const key = steps[k]
          if (/^(click|dblclick|shiftclick):/.test(key)) {
            const [how, word] = key.split(':')
            const p = await page.evaluate((word) => { const ed = window.ytDemo.peers[0].editor; const at = ed.getDocument().toString().indexOf(word); if (at < 0) return null; const r = ed.getClientRectAtPosition(at + 1); return r ? { x: r.left, y: r.top + r.height / 2 } : null }, word)
            if (p && p.y > 0 && p.y < 700) {
              if (how === 'shiftclick') await page.keyboard.down('Shift')
              if (how === 'dblclick') await page.mouse.dblclick(p.x, p.y); else await page.mouse.click(p.x, p.y)
              if (how === 'shiftclick') await page.keyboard.up('Shift')
              // (for a fifth of a second after a click Trix alone takes the next key for the place the caret was before)
              await page.waitForTimeout(260)
            }
          } else if (key.startsWith('button:')) await page.locator(`trix-toolbar [data-trix-attribute=${key.slice(7)}], trix-toolbar [data-trix-action=${key.slice(7)}]`).first().click({ timeout: 1000 }).catch(() => {}) // (a button that is switched off is not pressed)
          else await page.keyboard.press(key)
          await page.waitForTimeout(50)
          if (timed && k === at) { await page.waitForTimeout(40); await page.evaluate(() => window.inject()) }
          for (const [r, where] of more) if (timed && k === where) { await page.waitForTimeout(40); await page.evaluate((r) => window.inject(r), r) }
        }
        await page.waitForTimeout(80)
        await page.evaluate(() => window.inject())
        for (const [r] of more) await page.evaluate((r) => window.inject(r), r)
        await page.waitForTimeout(60)
        await page.keyboard.type('Z')
        await page.evaluate(() => window.ytDemo.syncAll())
        await page.waitForTimeout(60)
        const docs = [await docJSON(page, 0), await docJSON(page, 1)]
        const sel = await page.evaluate(() => JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()))
        const what = `seed ${seed0} round ${round} from ${start.join('+')}: ${steps.map((s, k) => k === at ? `[${s} <- ${remote}, ${phase} after ${event}]` : s).join(', ')}`
        if (docs[0] !== docs[1]) wrong.push(what + ': the two editors differ' + (timed ? '' : ' (late)'))
        if ((await consistent(page)).includes(false)) wrong.push(what + ': an editor does not show what is in Y' + (timed ? '' : ' (late)'))
        if ((await rendered(page)).includes(false)) wrong.push(what + ': an editor has not drawn its document' + (timed ? '' : ' (late)'))
        results.push(docs[0] + ' ' + sel)
        if (results.length === 3 && results[0] !== results[2]) continue
        if (results.length === 3 && results[0] !== results[1]) {
          let k = 0
          while (k < results[0].length && results[0][k] === results[1][k]) k++
          wrong.push(`${what}\n   got  ${results[1].slice(Math.max(0, k - 80), k + 120)} | ${results[1].slice(-12)}\n   late ${results[0].slice(Math.max(0, k - 80), k + 120)} | ${results[0].slice(-12)}`)
        }
      }
    }
    expect(wrong).toEqual([])
    expect(errors).toEqual([])
  })
}
