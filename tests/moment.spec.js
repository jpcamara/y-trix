// Someone else's change at the worst moment. The user types, moves, clicks,
// selects and formats with the real keyboard and mouse, and somebody else's
// edits are handed to the user's document at chosen instants and not when
// a network would happen to bring them: just before a key, a mouse button
// or a move of the selection is heard of, in the very next task after it,
// and before the next frame is drawn. That is where an editor still holds
// something it has not been told is out of date (Trix hears that the
// selection moved a moment after the key that moved it, and draws what a
// key did a frame later). MOMENT_SEEDS=1,2,3 MOMENT_STEPS=120 pick the
// runs. Every character has a code of its own: in the first kind of run
// nothing deletes and every character typed, by either, has to be there
// exactly once; in the second (Backspace, undo, typing over a selection,
// a cut) the editors have to show the same document with no character
// twice. The user also pastes (plain text, formats, blocks) and, in
// Chromium, types through an input method.
import { test, expect } from '@playwright/test'
import { open, text, converge } from './helpers.js'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

// The keys of a Mac that move, select and delete by word and by line, the
// ones that come from Emacs (Control+K cuts to the end of the line,
// Control+T swaps two letters, Control+O opens a line) among them.
const mac = process.platform === 'darwin'
const MORE_MOVES = mac ? ['Alt+ArrowLeft', 'Alt+ArrowRight', 'Meta+ArrowLeft', 'Meta+ArrowRight', 'Control+a', 'Control+e', 'Control+f', 'Control+b', 'Control+n', 'Control+p', 'PageUp', 'PageDown', 'Control+o'] : ['Control+ArrowLeft', 'Control+ArrowRight', 'PageUp', 'PageDown']
const MORE_SELECTS = mac ? ['Alt+Shift+ArrowLeft', 'Alt+Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Meta+Shift+ArrowLeft', 'Meta+Shift+ArrowRight'] : ['Control+Shift+ArrowLeft', 'Control+Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+Home', 'Shift+End']
const MORE_DELETES = mac ? ['Alt+Backspace', 'Alt+Delete', 'Meta+Backspace', 'Control+k', 'Control+t', 'Control+h', 'Control+d'] : ['Control+Backspace', 'Control+Delete']

for (const wild of [false, true]) {
  for (const seed0 of (process.env.MOMENT_SEEDS || '1,2').split(',').map(Number)) {
    test(`trix: someone else's change at the worst moment, ${wild ? 'anything goes' : 'every character typed is kept'} (seed ${seed0})`, async ({ page, browserName, context }) => {
      if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      test.setTimeout(180000)
      let seed = seed0 * 6007 + (wild ? 17 : 0) + 1
      const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
      const pick = (list) => list[rand(list.length)]
      await open(page)
      // (nothing travels by itself: the test hands the changes over)
      await page.uncheck('#online')
      await page.evaluate(({ s, wild, trace }) => {
        const [mine, other] = window.ytDemo.peers
        const Y = window.ytDemo.Y
        let seed = s
        const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
        let next = 0x6e00
        window.theirs = []
        window.moments = {}
        // (MOMENT_TRACE: the last things that happened, for the report of a character gone)
        window.rec = []
        const held = new Set()
        const note = (what) => {
          const sel = window.getSelection()
          const at = (node, offset) => node ? `${node.nodeType === 3 ? JSON.stringify(node.data.slice(0, 12)) : node.nodeName}@${offset}` : '-'
          window.rec.push(`${Math.round(performance.now())} ${what} | editor ${mine.editor.getDocument().getLength()} y ${mine.doc.getText('trix').length} sel ${at(sel.anchorNode, sel.anchorOffset)}..${at(sel.focusNode, sel.focusOffset)}`)
          // (a character of the user's that the editor held and holds no more)
          if (window.goneAt === undefined) {
            const now = mine.editor.getDocument().toString()
            for (const ch of held) if (!now.includes(ch)) { window.goneAt = window.rec.length - 1; window.goneChar = ch }
            for (const ch of now) if (ch >= '\u4e00' && ch < '\u6e00') held.add(ch)
          }
        }
        // the other person does something, in their own document
        const edit = () => {
          const t = other.doc.getText('trix')
          const units = t.toDelta().map((op) => (typeof op.insert === 'string' ? op.insert : '￼')).join('')
          const pos = rand(Math.max(1, units.length))
          const r = rand(10)
          other.doc.transact(() => {
            if (r < 6) { const ch = String.fromCharCode(next++); window.theirs.push(ch); t.insert(pos, ch, {}) } else if (r < 7) t.insert(pos, '\n', { blockBreak: true })
            else if (r < 8) { const n = Math.min(1 + rand(6), units.length - pos); if (n > 0) t.format(pos, n, { bold: rand(2) === 0 ? true : null }) } else if (r < 9) {
              // (the block the place is in becomes a heading, a quote or plain)
              const end = units.indexOf('\n', pos)
              if (end >= 0) t.format(end, 1, { block: [['heading1'], ['quote'], null][rand(3)] })
            } else if (wild) { if (units[pos] !== undefined && units[pos] !== '\n' && units[pos] !== '￼') t.delete(pos, 1) }
          }, 'a peer')
        }
        const hand = (name) => {
          if (trace) note('HAND ' + name)
          edit()
          window.moments[name] = (window.moments[name] || 0) + 1
          Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(mine.doc)), 'remote')
        }
        const later = (fn) => { const c = new MessageChannel(); c.port1.onmessage = fn; c.port2.postMessage(0) }
        for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup', 'selectionchange', 'input', 'beforeinput', 'paste', 'compositionstart', 'compositionupdate', 'compositionend']) {
          document.addEventListener(type, (event) => {
            if (type !== 'selectionchange' && !mine.element.contains(event.target)) return
            if (window.momentsOff) return
            if (trace) note(`${type} ${event.key || event.inputType || ''} ${event.data || ''}`)
            const r = rand(12)
            // (not inside an input event itself: no network brings a change in the middle of the browser's own handling of a key)
            if (r === 0 && ['keydown', 'keyup', 'mousedown', 'mouseup', 'selectionchange'].includes(type)) hand('before ' + type)
            else if (r === 1) later(() => hand('task after ' + type))
            else if (r === 2) window.requestAnimationFrame(() => hand('frame after ' + type))
            else if (r === 3) setTimeout(() => hand('soon after ' + type), rand(30))
          }, true)
        }
      }, { s: 1 + rand(2147483000), wild, trace: !!(process.env.MOMENT_TRACE || process.env.MOMENT_REC) })
      const typed = []
      let next = 0x4e00
      const log = []
      // (an input method, through the DevTools protocol: Chromium only)
      const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
      const focus = () => page.evaluate(() => { const el = window.ytDemo.peers[0].element; if (document.activeElement !== el) el.focus() })
      await focus()
      for (let step = 0; step < Number(process.env.MOMENT_STEPS || 120); step++) {
        await focus()
        const r = rand(100)
        if (r < 44) {
          const n = 1 + rand(4)
          let str = ''
          for (let k = 0; k < n; k++) { const ch = String.fromCharCode(next++); typed.push(ch); str += ch }
          if (rand(4) === 0) str += ' '
          log.push(`type ${str}`)
          await page.keyboard.type(str, { delay: 15 + rand(40) })
        } else if (r < 52) {
          log.push('Enter')
          await page.keyboard.press(rand(4) === 0 ? 'Shift+Enter' : 'Enter')
        } else if (r < 66) {
          const key = pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].concat(MORE_MOVES))
          const n = key.startsWith('Arrow') ? 1 + rand(6) : 1
          log.push(`${key} x${n}`)
          for (let k = 0; k < n; k++) await page.keyboard.press(key)
        } else if (r < 76) {
          const dir = pick(['Shift+ArrowLeft', 'Shift+ArrowRight'].concat(MORE_SELECTS))
          const n = dir.includes('Arrow') && !dir.includes('Alt') ? 1 + rand(8) : 1
          const then = pick([`${mod}+b`, `${mod}+i`])
          log.push(`${dir} x${n} then ${then}`)
          for (let k = 0; k < n; k++) await page.keyboard.press(dir)
          await page.keyboard.press(then)
          await page.keyboard.press(/Left|Up|Home/.test(dir) ? 'ArrowLeft' : 'ArrowRight')
        } else if (r < 82) {
          const name = pick(['bullet', 'number', 'quote', 'heading1', 'code', 'increaseNestingLevel', 'decreaseNestingLevel', 'bold', 'italic', 'strike'])
          log.push(name)
          await page.locator(`trix-toolbar [data-trix-attribute=${name}], trix-toolbar [data-trix-action=${name}]`).first().click({ timeout: 600 }).catch(() => {})
        } else if (r < 85 && browserName === 'chromium' && rand(2) === 0) {
          // a few characters cut with the real keys and pasted somewhere else (the clipboard answers to the keys in Chromium only)
          const n = 1 + rand(5)
          const key = pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
          const m = 1 + rand(4)
          log.push(`cut x${n}, ${key} x${m}, paste`)
          for (let k = 0; k < n; k++) await page.keyboard.press('Shift+ArrowLeft')
          // (asked once Trix has heard of the selection: it hears a moment after the key)
          await page.waitForTimeout(60)
          const had = await page.evaluate(() => { const r = window.ytDemo.peers[0].editor.getSelectedRange(); return r[1] - r[0] })
          if (had === 0) await page.keyboard.press('ArrowLeft')
          if (had > 0) {
            // (the clipboard is read and written a moment after the key: a key pressed sooner than a hand can press it comes before
            // the cut or the paste it should come after, in Trix alone too)
            // (Emptied first: when the other person takes the selected text away in that instant, the cut takes
            // nothing, and what was cut the time before would be pasted a second time.)
            await page.evaluate(() => navigator.clipboard.writeText('')).catch(() => {})
            await page.keyboard.press(`${mod}+x`)
            await page.waitForTimeout(120)
            // (a cut that took nothing, the selection having gone meanwhile, leaves the clipboard with what was cut before: not to be pasted again)
            if (await page.evaluate(() => { const r = window.ytDemo.peers[0].editor.getSelectedRange(); return r[1] === r[0] })) {
              for (let k = 0; k < m; k++) await page.keyboard.press(key)
              await page.keyboard.press(`${mod}+v`)
              await page.waitForTimeout(150)
            } else await page.keyboard.press('ArrowLeft')
          }
        } else if (r < 85 && browserName !== 'firefox') {
          // a paste, plain or with formats and blocks (Firefox does not hand a paste event made by a script to Trix)
          const a = String.fromCharCode(next++); const b = String.fromCharCode(next++)
          typed.push(a, b)
          const kind = rand(3)
          log.push(`paste ${a}${b} (${kind})`)
          // (The key of a paste by hand is held: after a click Trix looks
          // at where the selection is again only at the next key or move of
          // the mouse, and what is pasted without one goes over what was
          // selected before the click.)
          await page.keyboard.down(mod)
          await page.evaluate(async ({ a, b, kind }) => {
            // (a paste made by a script can come before the browser has told anyone that the key before it moved the selection, which a
            // paste by hand does not: Trix by itself then pastes over what was selected before that key)
            await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
            const d = new DataTransfer()
            d.setData('text/plain', kind === 2 ? a + '\n' + b : a + b)
            if (kind === 1) d.setData('text/html', `<strong>${a}</strong><em>${b}</em>`)
            if (kind === 2) d.setData('text/html', `<h1>${a}</h1><ul><li>${b}</li></ul>`)
            // (as the browser does it: the paste event, and when Trix leaves that one alone, the input event that carries what is pasted)
            const el = window.ytDemo.peers[0].element
            if (el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }))) {
              const input = new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: d, bubbles: true, cancelable: true })
              // (WebKit leaves what is pasted off an input event made by a script)
              if (!input.dataTransfer) Object.defineProperty(input, 'dataTransfer', { value: d })
              el.dispatchEvent(input)
            }
          }, { a, b, kind })
          await page.keyboard.up(mod)
        } else if (r < 88 && cdp) {
          // a word through an input method, with a pause between its steps for others' changes to land in
          const a = String.fromCharCode(next++); const b = String.fromCharCode(next++)
          typed.push(a, b)
          log.push(`compose ${a}${b}`)
          await cdp.send('Input.imeSetComposition', { text: 'n', selectionStart: 1, selectionEnd: 1 })
          await page.waitForTimeout(rand(40))
          await cdp.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 })
          await page.waitForTimeout(rand(40))
          await cdp.send('Input.insertText', { text: a + b })
        } else if (r < 92) {
          const at = rand(1000)
          const p = await page.evaluate((at) => {
            const { editor } = window.ytDemo.peers[0]
            const rect = editor.getClientRectAtPosition(at % Math.max(1, editor.getDocument().getLength()))
            return rect ? { x: rect.left + 1, y: rect.top + rect.height / 2 } : null
          }, at)
          log.push('click')
          if (p && p.y > 0 && p.y < 700) await page.mouse.click(p.x, p.y)
        } else if (wild) {
          if (r < 93) {
            const n = 1 + rand(4)
            log.push(`cut x${n}`)
            for (let k = 0; k < n; k++) await page.keyboard.press('Shift+ArrowLeft')
            await page.keyboard.press(`${mod}+x`)
          } else if (r < 95) {
            const n = 1 + rand(3)
            const key = pick(['Backspace', 'Backspace', 'Delete'].concat(MORE_DELETES))
            log.push(`${key} x${n}`)
            for (let k = 0; k < n; k++) await page.keyboard.press(key)
          } else if (r < 98) {
            const key = pick([`${mod}+z`, `${mod}+z`, `${mod}+Shift+z`])
            log.push(key)
            await page.keyboard.press(key)
          } else {
            const n = 1 + rand(5)
            const ch = String.fromCharCode(next++)
            typed.push(ch)
            log.push(`select x${n} and type ${ch}`)
            for (let k = 0; k < n; k++) await page.keyboard.press('Shift+ArrowRight')
            await page.keyboard.type(ch)
          }
        } else {
          await page.waitForTimeout(rand(80))
        }
        // MOMENT_TRACE=1: the first step after which a character the user's editor held is gone from it
        if (process.env.MOMENT_TRACE && !wild) {
          const now = await text(page, 0)
          const gone = typed.filter((ch) => !now.includes(ch))
          if (gone.length > 0) { console.log('GONE', seed0, 'after step', step, JSON.stringify(log.slice(-4)), gone.join(''), JSON.stringify(await page.evaluate(() => window.moments)), '| now', JSON.stringify(now.slice(0, 300)), '\n' + (await page.evaluate(() => window.rec.join('\n') + '\nBINDING\n' + window.ytDemo.peers[0].binding.trace.join('\n')))); break }
        }
      }
      await page.waitForTimeout(150)
      await page.evaluate(() => { window.momentsOff = true })
      await page.check('#online')
      await converge(page)
      const shown = await text(page, 0)
      const theirs = await page.evaluate(() => window.theirs)
      const count = (ch) => shown.split(ch).length - 1
      expect(typed.concat(theirs).filter((ch) => count(ch) > 1), 'characters there more than once').toEqual([])
      if (!wild) {
        const lost = typed.concat(theirs).filter((ch) => count(ch) === 0)
        if (lost.length > 0) console.log('MOMENT', seed0, 'lost', lost.join(''), JSON.stringify(await page.evaluate(() => window.moments)), JSON.stringify(log))
        if (lost.length > 0 && process.env.MOMENT_REC) {
          console.log(await page.evaluate((lost) => {
            const rec = window.rec
            let k = window.goneAt !== undefined ? window.goneAt : rec.findIndex((line) => line.includes('keydown ' + lost[0]))
            return `REC gone at ${window.goneAt} (${window.goneChar}), around ${k}\n` + rec.slice(Math.max(0, k - 70), k + 30).join('\n') + '\nBINDING\n' + window.ytDemo.peers[0].binding.trace.join('\n')
          }, lost))
        }
        expect(lost, 'characters typed that are gone').toEqual([])
      }
      // (the test is only worth something if changes did come at those moments)
      const moments = await page.evaluate(() => window.moments)
      expect(Object.values(moments).reduce((a, b) => a + b, 0)).toBeGreaterThan(10)
      expect(page.debugFailures).toEqual([])
    })
  }
}
