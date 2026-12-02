// The up and down arrows, with and without Shift, in lines of different
// lengths and sizes, and a change from someone else between two of them.
// The browser keeps the column the user set out in and forgets it when the
// editor is drawn again; the binding gives it back (see walkFrom in
// src/y-trix.js). The other person types two letters and takes them away
// again, so the document is the same and the caret has to be where it is
// without that: each walk is done with the change after everything, with
// it in the middle, and after everything again, and one whose first and
// third differ is left out. COLUMN_SEEDS=1,2,3 COLUMN_ROUNDS=30 pick the
// walks; COLUMN_WIDE=1 has Shift and the left and right arrows among the
// keys as well, and COLUMN_WIDE=2 the keys that go by words, lines and
// paragraphs.
import { test, expect } from '@playwright/test'
import { open, docJSON } from './helpers.js'
const HTML = '<div>Alpha beta gamma delta epsilon zeta eta theta iota</div><div>ii</div><div>WWWW mmmm llll iiii jjjj tttt ffff</div><ul><li>one item that is long enough</li><li>two</li><li>three is here too, quite long</li></ul><blockquote>quote text that goes on for a while</blockquote><div>middle <strong>line bold</strong> here <em>and italic words</em> end</div><div>x</div><div>last line of the user part, a long one again</div><h1>Heading</h1><div>the last words</div>'
// (COLUMN_WIDE=2: the keys that go by words, lines, paragraphs and to the document's ends too, and on a Mac Ctrl and N and Ctrl and P, which are the down and the up arrow there; each with and without Shift)
const ALL_KEYS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Alt+ArrowLeft', 'Alt+ArrowRight', 'Alt+ArrowUp', 'Alt+ArrowDown', 'Meta+ArrowLeft', 'Meta+ArrowRight'].concat(process.platform === 'darwin' ? ['Control+n', 'Control+p'] : []).flatMap((k) => [k, 'Shift+' + k]).concat(['ArrowDown', 'ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowUp'])
// (without COLUMN_SEEDS: two walks of the up and down arrows, and one with all the keys)
const WALKS = process.env.COLUMN_SEEDS ? process.env.COLUMN_SEEDS.split(',').map((n) => [Number(n), process.env.COLUMN_WIDE]) : [[1, process.env.COLUMN_WIDE], [2, process.env.COLUMN_WIDE], [3, '2']]
for (const [seed0, wide] of WALKS) {
  test(`trix: the arrows up and down keep their column through someone else's change (seed ${seed0}${wide === '2' ? ', all the keys' : ''})`, async ({ page }) => {
    test.setTimeout(600000)
    await open(page)
    await docJSON(page, 0)
    let seed = seed0 * 7919 + 1
    const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
    const wrong = []
    for (let round = 0; round < Number(process.env.COLUMN_ROUNDS || 12); round++) {
      const start = rand(300)
      const keys = Array.from({ length: 2 + rand(5) }, () => wide === '2' ? ALL_KEYS[rand(ALL_KEYS.length)] : wide ? ['ArrowDown', 'ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowUp', 'Shift+ArrowRight', 'Shift+ArrowLeft', 'ArrowDown', 'ArrowUp'][rand(8)] : ['ArrowDown', 'ArrowDown', 'ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowUp'][rand(round % 3 === 0 ? 5 : 3)])
      const at = 1 + rand(keys.length - 1)
      const results = []
      for (const timed of [false, true, false]) {
        await page.evaluate(async ({ HTML, start }) => {
          const [a, b] = window.ytDemo.peers
          a.element.focus()
          a.editor.loadHTML(HTML)
          window.ytDemo.syncAll()
          await new Promise((resolve) => setTimeout(resolve, 30))
          const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
          const p = Math.min(start, a.editor.getDocument().getLength() - 1)
          for (let tries = 0; tries < 10; tries++) { a.editor.setSelectedRange([p, p]); await frame(); const r = a.editor.getSelectedRange(); if (r[0] === p && r[1] === p) break }
          await new Promise((resolve) => setTimeout(resolve, 60))
          window.inject = () => {
            const y = b.doc.getText('trix')
            y.insert(3, 'RR')
            window.ytDemo.syncAll()
            y.delete(3, 2)
            window.ytDemo.syncAll()
          }
        }, { HTML, start })
        // (the browser's own column of the walk before is forgotten at a key that moves sideways)
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('ArrowLeft')
        await page.waitForTimeout(40)
        const trail = []
        for (let k = 0; k < keys.length; k++) {
          if (timed && k === at) { await page.evaluate(() => window.inject()); await page.waitForTimeout(40) }
          await page.keyboard.press(keys[k])
          await page.waitForTimeout(40)
          trail.push(await page.evaluate(() => {
            // (where the moving end is drawn: as the binding finds it, which also knows a place between two elements)
            const c = window.ytDemo.peers[0].binding.caretRect()
            return JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()) + '@' + (c ? Math.round(c.left) : '?')
          }))
        }
        results.push(trail.join(' '))
      }
      if (results[0] !== results[2]) continue
      if (results[0] !== results[1]) wrong.push(`seed ${seed0} round ${round} from ${start}: ${keys.map((key, k) => k === at ? '[change] ' + key : key).join(', ')}\n   got  ${results[1]}\n   late ${results[0]}`)
    }
    expect(wrong).toEqual([])
  })
}

// A selection made with the mouse (dragged, clicked and Shift-clicked, or
// picked with a double or a triple click) has no end that moves yet, on a Mac:
// Shift and the up arrow take its start up and Shift and the down arrow
// its end down, whichever way it was dragged, and an arrow without Shift
// sets out from its start or its end in a column that Chromium takes from
// where the drag ended. The binding went by the end the drag ended at.
// Each list of keys is run without a change, and with one before its
// last key, the one before that, and the first.
const DRAGGED = [['Shift+ArrowUp', 'Shift+ArrowUp'], ['Shift+ArrowDown', 'Shift+ArrowDown'], ['Shift+ArrowUp', 'Shift+ArrowDown'], ['Shift+ArrowDown', 'Shift+ArrowUp'], ['ArrowUp', 'ArrowUp'], ['ArrowDown', 'ArrowDown'], ['Shift+ArrowUp', 'ArrowDown'], ['Shift+ArrowDown', 'ArrowUp'], ['Shift+ArrowUp', 'Shift+ArrowUp', 'Shift+ArrowDown'], ['Shift+ArrowDown', 'Shift+ArrowDown', 'Shift+ArrowUp'], ['Shift+ArrowLeft', 'Shift+ArrowUp'], ['Shift+ArrowRight', 'Shift+ArrowDown'], ['Shift+ArrowUp', 'Shift+ArrowLeft'], ['Shift+ArrowDown', 'Shift+ArrowRight']]
// (COLUMN_ALL=1: a click and Shift and a click, and a triple click, as well)
for (const way of ['dragged forwards', 'dragged backwards', 'made with a double click'].concat(process.env.COLUMN_ALL ? ['made forwards with a click and Shift and a click', 'made backwards with a click and Shift and a click', 'made with a triple click'] : [])) {
  test(`trix: the arrows after a selection ${way} go the same after someone else's change as without it`, async ({ page, browserName }) => {
    test.setTimeout(600000)
    await open(page)
    const wrong = []
    // (COLUMN_ALL=1: a second pair of words, in other lines)
    for (const [a, b] of process.env.COLUMN_ALL ? [['here', 'italic'], ['WWWW', 'llll']] : [['WWWW', 'llll']]) for (const keys of DRAGGED) {
      const results = []
      for (const timed of [0, 1, 2, 3]) {
        if (timed > keys.length) continue
        const at = await page.evaluate(async ({ HTML, a, b }) => {
          const [p] = window.ytDemo.peers
          p.element.focus()
          p.editor.loadHTML(HTML)
          window.ytDemo.syncAll()
          await new Promise((resolve) => setTimeout(resolve, 60))
          const text = p.editor.getDocument().toString()
          const point = (index) => { p.editor.setSelectedRange([index, index]); const r = window.getSelection().getRangeAt(0).getClientRects()[0] || p.binding.caretRect(); return { x: r.left, y: r.top + r.height / 2 } }
          const from = point(text.indexOf(a) + 1)
          const to = point(text.indexOf(b) + b.length - 1)
          p.editor.setSelectedRange([0, 0])
          return { from, to }
        }, { HTML, a, b })
        const [from, to] = / forwards/.test(way) ? [at.from, at.to] : [at.to, at.from]
        if (/^dragged/.test(way)) {
          await page.mouse.move(from.x, from.y)
          await page.mouse.down()
          await page.mouse.move((from.x + to.x) / 2, to.y, { steps: 3 })
          await page.mouse.move(to.x, to.y, { steps: 3 })
          await page.mouse.up()
        } else if (/Shift/.test(way)) {
          await page.mouse.click(from.x, from.y)
          await page.waitForTimeout(450)
          await page.keyboard.down('Shift')
          await page.mouse.click(to.x, to.y)
          await page.keyboard.up('Shift')
        } else await page.mouse.click(at.from.x, at.from.y, { clickCount: /double/.test(way) ? 2 : 3 })
        await page.waitForTimeout(250)
        const trail = [await page.evaluate(() => JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()))]
        for (let k = 0; k < keys.length; k++) {
          if (timed && k === keys.length - timed) {
            await page.evaluate(() => { const y = window.ytDemo.peers[1].doc.getText('trix'); y.insert(3, 'RR'); window.ytDemo.syncAll(); y.delete(3, 2); window.ytDemo.syncAll() })
            await page.waitForTimeout(80)
          }
          await page.keyboard.press(keys[k])
          await page.waitForTimeout(70)
          trail.push(await page.evaluate(() => { const s = window.getSelection(); const r = document.createRange(); r.setStart(s.focusNode, s.focusOffset); r.setEnd(s.anchorNode, s.anchorOffset); return JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()) + (r.collapsed ? '' : '<') }))
        }
        await page.keyboard.type('Z')
        await page.waitForTimeout(70)
        trail.push(await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('Z')))
        results[timed] = trail.join(' ')
      }
      // (the mouse selected something)
      expect(/^\[(\d+),\1\]/.test(results[0])).toBe(false)
      // (Left out in Firefox: after a triple click and Shift and the up
      // arrow, only the break before the paragraph is selected. Once a
      // script has set that selection again, as after someone else's
      // change, Firefox alone takes Shift and the up arrow from it but
      // no longer Shift and the down arrow after that.)
      if (browserName === 'firefox' && /triple/.test(way) && keys.join(',') === 'Shift+ArrowUp,Shift+ArrowUp,Shift+ArrowDown') continue
      // (Left out in WebKit off the Mac, after a double click: the same
      // keys end with only the break before the paragraph selected, and
      // with the change before the last of them the binding has it
      // selected from the paragraph's first letter, where WebKit alone
      // has it from the paragraph itself. What is typed next lands in
      // the same place.)
      if (browserName === 'webkit' && process.platform !== 'darwin' && /double/.test(way) && keys.join(',') === 'Shift+ArrowUp,Shift+ArrowUp,Shift+ArrowDown') continue
      for (const t of [1, 2, 3]) if (results[t] !== undefined && results[0] !== results[t]) wrong.push(`${a}-${b} ${keys.join(',')} (${t})\n   got  ${results[t]}\n   late ${results[0]}`)
    }
    expect(wrong).toEqual([])
  })
}
