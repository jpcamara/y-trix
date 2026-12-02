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
// keys as well.
import { test, expect } from '@playwright/test'
import { open, docJSON } from './helpers.js'
const HTML = '<div>Alpha beta gamma delta epsilon zeta eta theta iota</div><div>ii</div><div>WWWW mmmm llll iiii jjjj tttt ffff</div><ul><li>one item that is long enough</li><li>two</li><li>three is here too, quite long</li></ul><blockquote>quote text that goes on for a while</blockquote><div>middle <strong>line bold</strong> here <em>and italic words</em> end</div><div>x</div><div>last line of the user part, a long one again</div><h1>Heading</h1><div>the last words</div>'
for (const seed0 of (process.env.COLUMN_SEEDS || '1,2').split(',').map(Number)) {
  test(`trix: the arrows up and down keep their column through someone else's change (seed ${seed0})`, async ({ page }) => {
    test.setTimeout(600000)
    await open(page)
    await docJSON(page, 0)
    let seed = seed0 * 7919 + 1
    const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
    const wrong = []
    for (let round = 0; round < Number(process.env.COLUMN_ROUNDS || 12); round++) {
      const start = rand(300)
      const keys = Array.from({ length: 2 + rand(5) }, () => process.env.COLUMN_WIDE ? ['ArrowDown', 'ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowUp', 'Shift+ArrowRight', 'Shift+ArrowLeft', 'ArrowDown', 'ArrowUp'][rand(8)] : ['ArrowDown', 'ArrowDown', 'ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowUp'][rand(round % 3 === 0 ? 5 : 3)])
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
