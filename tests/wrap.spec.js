// The end of a line in a paragraph that goes on in the next line is the
// same place in the text as the start of that line, and the browser knows
// which of the two the caret (or the end of a selection) is at, and which
// column the up and down arrows keep from there. It forgets when the
// selection is put back after someone else's change. Each list of keys is
// run without a change, with one before its last key and with one before
// the key before that, and has to end up the same. WRAP_ALL=1 also begins
// in another place of the first line.
//
// Left out in Firefox: the up and down arrows after the caret was put
// back at a line's end (the binding has to ask the browser for the line's
// end there, and Firefox's column is then that end's and not the one it
// had, so the next line is entered a few letters to the left: which lists
// that shows in depends on where the lines break).
import { test, expect } from '@playwright/test'
import { open } from './helpers.js'
const LISTS = [['END', 'ArrowDown', 'END'], ['END', 'ArrowDown', 'ArrowDown', 'END'], ['END', 'ArrowDown', 'ArrowUp', 'END'], ['END', 'ArrowRight', 'ArrowLeft', 'END'], ['END', 'ArrowRight', 'ArrowLeft', 'ArrowDown'], ['ArrowDown', 'END', 'ArrowLeft', 'ArrowRight', 'END'], ['END', 'ArrowDown', 'x'], ['END', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown'], ['END', 'ArrowDown', 'ArrowDown', 'ArrowDown'], ['ArrowDown', 'END', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft'], ['END', 'Shift+ArrowDown', 'Shift+ArrowDown', 'Shift+ArrowUp'], ['Shift+END', 'Shift+ArrowDown', 'Shift+ArrowDown'],
  ['Shift+END', 'Shift+ArrowDown'], ['Shift+END', 'Shift+END'], ['Shift+END', 'Shift+ArrowUp'], ['Shift+END', 'ArrowRight', 'END'], ['Shift+END', 'Shift+ArrowRight', 'Shift+ArrowLeft', 'Shift+END'], ['END', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+END'], ['END', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'ArrowRight', 'END'], ['Shift+END', 'Shift+ArrowLeft', 'x'], ['ArrowDown', 'Shift+END', 'Shift+ArrowDown', 'Shift+ArrowDown'], ['END', 'Shift+HOME', 'ArrowRight', 'END'], ['END', 'Shift+HOME', 'Shift+ArrowDown'], ['ArrowDown', 'ArrowDown', 'Shift+HOME', 'Shift+ArrowUp', 'Shift+END'], ['END', 'Shift+ArrowDown', 'Shift+ArrowDown'], ['END', 'Shift+ArrowDown', 'ArrowRight', 'END'],
  // (Shift and an arrow stop at the place the selection began at, on a Mac; an arrow without Shift goes on in the column the browser has, from the selection's start or end)
  ['ArrowDown', 'END', 'Shift+ArrowUp', 'Shift+ArrowUp', 'ArrowDown', 'ArrowDown'], ['ArrowDown', 'END', 'Shift+ArrowUp', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowDown'], ['END', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowDown'], ['END', 'Shift+ArrowUp', 'ArrowDown'], ['ArrowDown', 'ArrowDown', 'END', 'ArrowUp', 'Shift+ArrowDown', 'ArrowDown'], ['ArrowDown', 'ArrowDown', 'END', 'ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowDown'], ['Shift+END', 'ArrowUp', 'Shift+ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown'],
  // (the column an arrow without Shift takes from a selection the left and right arrows made)
  ['Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowRight', 'ArrowDown', 'ArrowDown'], ['ArrowDown', 'ArrowDown', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowRight', 'ArrowUp', 'ArrowUp'], ['ArrowDown', 'ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'ArrowDown', 'ArrowDown'],
  // (a key that does nothing leaves the column, also when the change came before it)
  ['END', 'ArrowUp', 'ArrowUp', 'HOME', 'ArrowDown'], ['END', 'ArrowUp', 'Shift+ArrowUp', 'HOME', 'ArrowDown'], ['END', 'ArrowUp', 'Shift+ArrowUp', 'ArrowLeft', 'ArrowDown'],
  // (a key that leaves the selection as it is, the one that copies, leaves it its direction)
  ['Shift+ArrowDown', 'Shift+ArrowDown', 'COPY', 'Shift+ArrowUp'], ['ArrowDown', 'ArrowDown', 'Shift+ArrowUp', 'Shift+ArrowUp', 'COPY', 'Shift+ArrowDown'], ['Shift+ArrowRight', 'Shift+ArrowRight', 'Shift+ArrowRight', 'COPY', 'Shift+ArrowLeft'], ['ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'COPY', 'Shift+ArrowRight']]
// (Firefox: only a change before the last key, and not when that key is an arrow up or down)
const firefoxLeavesOut = (keys, t) => t !== 1 || /Arrow(Up|Down)$/.test(keys[keys.length - 1])
test('trix: the keys from the end of a line of a long paragraph go the same after someone else\'s change as without it', async ({ page, browserName }) => {
  test.setTimeout(600000)
  const mac = process.platform === 'darwin'
  await open(page)
  const wrong = []
  for (const keys of LISTS) for (const start of process.env.WRAP_ALL ? [5, 30] : [5]) {
    const results = []
    for (const timed of [0, 1, 2]) {
      await page.evaluate(async (start) => {
        const [a] = window.ytDemo.peers
        a.element.focus()
        a.editor.loadHTML('<div>one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven twentyeight twentynine thirty thirtyone thirtytwo thirtythree thirtyfour thirtyfive thirtysix thirtyseven thirtyeight thirtynine forty fortyone fortytwo fortythree fortyfour fortyfive fortysix fortyseven fortyeight fortynine fifty fiftyone fiftytwo</div><div>remote part word</div>')
        window.ytDemo.syncAll()
        await new Promise((resolve) => setTimeout(resolve, 60))
        a.editor.setSelectedRange([start, start])
        await new Promise((resolve) => setTimeout(resolve, 100))
      }, start)
      const trail = []
      for (let k = 0; k < keys.length; k++) {
        if (timed && k === keys.length - timed && k > 0) {
          await page.evaluate(() => { const y = window.ytDemo.peers[1].doc.getText('trix'); const at = y.toString().indexOf('remote pa') + 9; y.insert(at, 'RR'); window.ytDemo.syncAll(); y.delete(at, 2); window.ytDemo.syncAll() })
          await page.waitForTimeout(80)
        }
        await page.keyboard.press(keys[k].replace('END', mac ? 'Meta+ArrowRight' : 'End').replace('HOME', mac ? 'Meta+ArrowLeft' : 'Home').replace('COPY', mac ? 'Meta+c' : 'Control+c'))
        await page.waitForTimeout(70)
        trail.push(await page.evaluate(() => { const s = window.getSelection(); const r = document.createRange(); r.setStart(s.focusNode, s.focusOffset); r.setEnd(s.anchorNode, s.anchorOffset); return JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()) + (r.collapsed ? '' : '<') }))
      }
      await page.keyboard.type('Z')
      await page.waitForTimeout(70)
      trail.push(await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('Z')))
      results.push(trail.join(' '))
    }
    for (const t of [1, 2]) if (results[0] !== results[t] && !(browserName === 'firefox' && firefoxLeavesOut(keys, t))) wrong.push(`${start} ${keys.join(',')} (${t})\n   got  ${results[t]}\n   late ${results[0]}`)
  }
  expect(wrong).toEqual([])
})

// The same with keys picked at random (WRAP_SEEDS=1,2,3 WRAP_ROUNDS=40;
// WRAP_WIDE=1 has Shift and the left and right arrows and Shift and the
// key to the line's start among them).
// Not in Firefox, for what is left out above.
for (const seed0 of (process.env.WRAP_SEEDS || '1').split(',').map(Number)) test(`trix: keys at random in a long paragraph go the same after someone else's change as without it (seed ${seed0})`, async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'see above')
  let seed = seed0 * 7919 + 1
  const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
  // (Not Shift and the key to the line's end in Safari: pressed a second time, where it does nothing, it leaves Safari alone with another column and line for the arrows than the first did.)
  const POOL = ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'END', 'END', 'HOME', 'ArrowLeft', 'ArrowRight', 'Shift+ArrowDown', 'Shift+ArrowUp', browserName === 'webkit' ? 'ArrowDown' : 'Shift+END'].concat(process.env.WRAP_WIDE ? ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+HOME', 'Shift+ArrowLeft', 'Shift+ArrowRight'] : []).concat(process.env.WRAP_WIDE === '2' ? ['Alt+ArrowLeft', 'Alt+ArrowRight', 'Shift+Alt+ArrowLeft', 'Shift+Alt+ArrowRight', 'Shift+Alt+ArrowDown', 'Shift+Alt+ArrowUp', 'Control+n', 'Control+p', 'Shift+Control+n', 'Shift+Control+p'] : [])
  const LISTS = Array.from({ length: Number(process.env.WRAP_ROUNDS || 14) }, () => Array.from({ length: 3 + rand(5) }, () => POOL[rand(POOL.length)]))
  test.setTimeout(600000)
  const mac = process.platform === 'darwin'
  await open(page)
  const wrong = []
  for (const keys of LISTS) for (const start of [5 + rand(200)]) {
    const results = []
    for (const timed of [0, 1, 2]) {
      await page.evaluate(async (start) => {
        const [a] = window.ytDemo.peers
        a.element.focus()
        a.editor.loadHTML('<div>one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven twentyeight twentynine thirty thirtyone thirtytwo thirtythree thirtyfour thirtyfive thirtysix thirtyseven thirtyeight thirtynine forty fortyone fortytwo fortythree fortyfour fortyfive fortysix fortyseven fortyeight fortynine fifty fiftyone fiftytwo</div><div>remote part word</div>')
        window.ytDemo.syncAll()
        await new Promise((resolve) => setTimeout(resolve, 60))
        a.editor.setSelectedRange([start, start])
        await new Promise((resolve) => setTimeout(resolve, 100))
      }, start)
      const trail = []
      for (let k = 0; k < keys.length; k++) {
        if (timed && k === keys.length - timed && k > 0) {
          await page.evaluate(() => { const y = window.ytDemo.peers[1].doc.getText('trix'); const at = y.toString().indexOf('remote pa') + 9; y.insert(at, 'RR'); window.ytDemo.syncAll(); y.delete(at, 2); window.ytDemo.syncAll() })
          await page.waitForTimeout(80)
        }
        await page.keyboard.press(keys[k].replace('END', mac ? 'Meta+ArrowRight' : 'End').replace('HOME', mac ? 'Meta+ArrowLeft' : 'Home').replace('COPY', mac ? 'Meta+c' : 'Control+c'))
        await page.waitForTimeout(70)
        trail.push(await page.evaluate(() => { const s = window.getSelection(); const r = document.createRange(); r.setStart(s.focusNode, s.focusOffset); r.setEnd(s.anchorNode, s.anchorOffset); return JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()) + (r.collapsed ? '' : '<') }))
      }
      await page.keyboard.type('Z')
      await page.waitForTimeout(70)
      trail.push(await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('Z')))
      results.push(trail.join(' '))
    }
    for (const t of [1, 2]) if (results[0] !== results[t]) wrong.push(`${start} ${keys.join(',')} (${t})\n   got  ${results[t]}\n   late ${results[0]}`)
  }
  expect(wrong).toEqual([])
})
