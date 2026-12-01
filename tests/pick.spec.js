// A word selected with a double click, then Shift and a click somewhere
// else: the browser goes on from that word (Chromium and Safari by whole
// words, Firefox by letters), which it forgets when the selection is put
// back after someone else's change. The binding does it then (see onPick in
// src/y-trix.js). Each case is run with the change after everything and
// with it between the double click and the Shift and click, and has to
// select the same. PICK_ALL=1 runs every pair of words and place in them.
//
// Safari also takes in the space or mark after the word that was picked,
// or the break at the end of its paragraph, when the click is inside a
// word before it; the binding does too. After a click at the edge of a
// word Safari does that at the next Shift and arrow, which is left as it
// is and not compared for two of the pairs.
import { test, expect } from '@playwright/test'
import { open, docJSON } from './helpers.js'
const HTML = '<div>Alpha beta gamma delta epsilon zeta</div><div>second line, with words; more-words here</div><h1>GUARD</h1><div>remote part word</div>'
// [the word double clicked, the word clicked with Shift, the letter of it (from its start, 'last', or 'after' it), how far across that letter]
const PLACES = [[0, 0.2], [0, 0.8], [2, 0.5], [-1, 0.2], [-1, 0.8], ['last', 0.2], ['last', 0.8], ['after', 0.3], ['after', 0.8]]
const PAIRS = [['gamma', 'epsilon'], ['gamma', 'Alpha'], ['delta', 'words'], ['with', 'beta'], ['gamma', 'gamma'], ['beta', 'more'], ['here', 'words']]
const CASES = process.env.PICK_ALL
  ? PAIRS.flatMap(([from, to]) => PLACES.map(([letter, part]) => [from, to, to === 'Alpha' && letter === -1 ? 1 : letter, part]))
  : [['gamma', 'epsilon', 2, 0.5], ['gamma', 'epsilon', -1, 0.2], ['gamma', 'Alpha', 2, 0.5], ['delta', 'words', 'last', 0.8], ['with', 'beta', 0, 0.8], ['gamma', 'gamma', 2, 0.5]]
test('trix: Shift and a click after a double click select the same after someone else\'s change as without it', async ({ page, browserName }) => {
  test.setTimeout(600000)
  await open(page)
  await docJSON(page, 0)
  const wrong = []
  for (const [from, to, letter, part] of CASES) {
    const results = []
    for (const timed of [false, true]) {
      await page.evaluate(async ({ HTML }) => {
        const [a, b] = window.ytDemo.peers
        a.element.focus()
        a.editor.loadHTML(HTML)
        window.ytDemo.syncAll()
        await new Promise((resolve) => setTimeout(resolve, 60))
        window.inject = () => { const y = b.doc.getText('trix'); y.insert(y.toString().indexOf('remote pa') + 9, 'RR'); window.ytDemo.syncAll() }
      }, { HTML })
      const point = (word, letter, part) => page.evaluate(({ word, letter, part }) => {
        const editor = window.ytDemo.peers[0].editor
        const at = editor.getDocument().toString().indexOf(word) + (letter === 'last' ? word.length - 1 : letter === 'after' ? word.length : letter)
        const a = editor.getClientRectAtPosition(at)
        const b = editor.getClientRectAtPosition(at + 1)
        return { x: a.left + (b.left - a.left) * part, y: a.top + a.height / 2 }
      }, { word, letter, part })
      const shiftClick = async (p) => {
        await page.keyboard.down('Shift')
        await page.mouse.click(p.x, p.y)
        await page.keyboard.up('Shift')
        // (Trix does not follow the selection for a fifth of a second after a click)
        await page.waitForTimeout(300)
      }
      const selected = () => page.evaluate(() => JSON.stringify(window.getSelection().toString()) + ' ' + JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()))
      const first = await point(from, 1, 0.5)
      await page.mouse.dblclick(first.x, first.y)
      await page.waitForTimeout(300)
      if (timed) { await page.evaluate(() => window.inject()); await page.waitForTimeout(80) }
      await shiftClick(await point(to, letter, part))
      const one = await selected()
      // (and a second one, which goes on from the same word)
      if (browserName !== 'webkit') await shiftClick(await point('zeta', 1, 0.5))
      const two = await selected()
      // (and which end the keys then move)
      await page.keyboard.press(to === 'Alpha' || to === 'beta' ? 'Shift+ArrowDown' : 'Shift+ArrowLeft')
      await page.waitForTimeout(80)
      // (Safari, after a click at the edge of a word before the one picked: the Shift and arrow that follows is not compared, see above)
      const last = await selected()
      results.push(browserName === 'webkit' && ((from === 'gamma' && to === 'gamma') || (from === 'here' && to === 'words')) ? one : one + ' | ' + two + ' | ' + last)
    }
    if (results[0] !== results[1]) wrong.push(`${from} -> ${to} ${letter} ${part}\n   got  ${results[1]}\n   late ${results[0]}`)
  }
  expect(wrong).toEqual([])
})

// A paragraph picked with a triple click: Shift and a click then go on by
// paragraphs (Chromium and Safari; Firefox by letters), and on a Mac the
// selection has no direction for the Shift and arrow that follows. (Left
// out in Safari: a click before the paragraph or in it, where Safari also
// takes the other end a paragraph on.)
test('trix: Shift and a click or an arrow after a triple click select the same after someone else\'s change as without it', async ({ page, browserName }) => {
  test.setTimeout(600000)
  await open(page)
  await docJSON(page, 0)
  const wrong = []
  for (const then of [{ click: 'gamma' }, { click: 'third' }, { click: 'words' }, { keys: ['Shift+ArrowLeft'] }, { keys: ['Shift+ArrowRight'] }, { keys: ['Shift+ArrowDown'] }, { keys: ['Shift+ArrowUp'] }, { keys: ['ArrowRight', 'x'] }, { keys: ['ArrowLeft', 'x'] }, { keys: ['x'] }, { keys: ['Backspace', 'x'] }]) {
    if (browserName === 'webkit' && then.click && then.click !== 'third') continue
    const results = []
    for (const timed of [false, true]) {
      await page.evaluate(async () => {
        const [a, b] = window.ytDemo.peers
        a.element.focus()
        a.editor.loadHTML('<div>Alpha beta gamma delta epsilon zeta</div><div>second line, with words; more-words here</div><div>third line of text here</div><h1>GUARD</h1><div>remote part word</div>')
        window.ytDemo.syncAll()
        await new Promise((resolve) => setTimeout(resolve, 60))
        window.inject = () => { const y = b.doc.getText('trix'); const at = y.toString().indexOf('remote pa') + 9; y.insert(at, 'RR'); window.ytDemo.syncAll(); y.delete(at, 2); window.ytDemo.syncAll() }
      })
      const point = (word) => page.evaluate((word) => { const editor = window.ytDemo.peers[0].editor; const r = editor.getClientRectAtPosition(editor.getDocument().toString().indexOf(word) + 2); return { x: r.left + 1, y: r.top + r.height / 2 } }, word)
      const state = () => page.evaluate(() => JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()) + ' ' + JSON.stringify(window.getSelection().toString()))
      const first = await point('with')
      await page.mouse.click(first.x, first.y, { clickCount: 3 })
      await page.waitForTimeout(300)
      if (timed) { await page.evaluate(() => window.inject()); await page.waitForTimeout(80) }
      const trail = []
      if (then.click) {
        const p = await point(then.click)
        await page.keyboard.down('Shift')
        await page.mouse.click(p.x, p.y)
        await page.keyboard.up('Shift')
        await page.waitForTimeout(300)
        trail.push(await state())
      } else {
        for (const key of then.keys) { await page.keyboard.press(key); await page.waitForTimeout(80); trail.push(await state()) }
      }
      trail.push(await page.evaluate(() => JSON.stringify(window.ytDemo.peers[0].editor.getDocument().toString().slice(0, 100))))
      results.push(trail.join(' | '))
    }
    if (results[0] !== results[1]) wrong.push(`${JSON.stringify(then)}\n   got  ${results[1]}\n   late ${results[0]}`)
  }
  expect(wrong).toEqual([])
})

// The keys after a double click. Firefox selects from the word when a key
// with Shift goes a page on or to an end of the document (the up arrow in
// the first line does), as it does for a click, and not for the keys that
// go by letters, words or lines; the others have nothing of the kind.
const HTML3 = '<div>Alpha beta gamma delta epsilon zeta</div><div>second line, with words; more-words here</div><div>third line of text here</div><h1>GUARD</h1><div>remote part word</div>'
const KEYS = [['Shift+ArrowUp'], ['Shift+ArrowDown'], ['Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft'], ['Shift+Home'], ['Shift+End'], ['Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowDown'], ['Shift+Meta+ArrowLeft'], ['Shift+Meta+ArrowUp'], ['Shift+PageUp'], ['Shift+PageDown'], ['Shift+End', 'Shift+Home'], ['Shift+ArrowLeft', 'Shift+Home'], ['ArrowUp', 'Shift+Home'], ['ArrowUp', 'Shift+End'], ['ArrowDown', 'Shift+Meta+ArrowDown'], ['Shift+Home', 'Shift+ArrowRight', 'Shift+End'], ['Shift+Meta+ArrowRight']]
test('trix: Shift and the keys after a double click select the same after someone else\'s change as without it', async ({ page, browserName }) => {
  test.setTimeout(600000)
  await open(page)
  await docJSON(page, 0)
  const wrong = []
  for (const word of ['gamma', 'with', 'Alpha', 'zeta', 'here']) for (const keys of KEYS) {
    const results = []
    for (const timed of [false, true]) {
      await page.evaluate(async ({ HTML3 }) => {
        const [a, b] = window.ytDemo.peers
        a.element.focus()
        a.editor.loadHTML(HTML3)
        window.ytDemo.syncAll()
        await new Promise((resolve) => setTimeout(resolve, 60))
        window.inject = () => { const y = b.doc.getText('trix'); const at = y.toString().indexOf('remote pa') + 9; y.insert(at, 'RR'); window.ytDemo.syncAll(); y.delete(at, 2); window.ytDemo.syncAll() }
      }, { HTML3 })
      const p = await page.evaluate((word) => { const editor = window.ytDemo.peers[0].editor; const r = editor.getClientRectAtPosition(editor.getDocument().toString().indexOf(word) + 2); return { x: r.left + 1, y: r.top + r.height / 2 } }, word)
      const state = () => page.evaluate(() => { const s = window.getSelection(); const r = document.createRange(); r.setStart(s.focusNode, s.focusOffset); r.setEnd(s.anchorNode, s.anchorOffset); return JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange()) + (r.collapsed ? '>' : '<') })
      await page.mouse.dblclick(p.x, p.y)
      await page.waitForTimeout(300)
      if (timed) { await page.evaluate(() => window.inject()); await page.waitForTimeout(80) }
      const trail = []
      for (const key of keys) { await page.keyboard.press(key); await page.waitForTimeout(60); trail.push(await state()) }
      results.push(trail.join(' '))
    }
    if (results[0] !== results[1]) wrong.push(`${word} ${keys.join(',')}\n   got  ${results[1]}\n   late ${results[0]}`)
  }
  expect(wrong).toEqual([])
})
