// Words dragged with the real mouse to another place while somebody else
// edits: before the word, between it and where it goes, after that, and in
// the dragged word itself. The word must end up in the document once, where
// it was let go of, and nothing of the other person's may be lost.
import { test, expect } from '@playwright/test'
import { open, text, converge, consistent, rendered } from './helpers.js'

const at = (page, pos) => page.evaluate((pos) => {
  const rect = window.ytDemo.peers[0].editor.getClientRectAtPosition(pos)
  return { x: rect.left, y: rect.top + rect.height / 2 }
}, pos)
const theirs = (page, find, str, after = false) => page.evaluate(({ find, str, after }) => {
  const p = window.ytDemo.peers[1]
  const t = p.doc.getText('trix')
  const i = t.toString().indexOf(find)
  if (i >= 0) p.doc.transact(() => t.insert(i + (after ? find.length : 0), str), 'a peer')
}, { find, str, after })

const cases = {
  nothing: [],
  'before the word': [['Hello', 'AAA']],
  'between the word and where it goes': [['Edit', 'BBB']],
  'after where it goes': [['paragraph', 'CCC']],
  'in the word': [['rld', 'DDD']],
  'right where it goes': [['Second', 'EEE', true]],
  everywhere: [['Hello', 'AAA'], ['Edit', 'BBB'], ['paragraph', 'CCC'], ['rld', 'DDD'], ['Second', 'EEE', true]]
}
for (const [where, edits] of Object.entries(cases)) {
  for (const when of ['while the button is down', 'during the drag', 'just before the button comes up']) {
    test(`trix: a word dragged somewhere else, with a change from someone else ${where}, ${when}`, async ({ page, browserName }) => {
      test.skip(where === 'nothing' && when !== 'during the drag', 'once is enough')
      test.skip(browserName === 'webkit', 'a drag by the test\'s mouse moves nothing in WebKit, in Trix alone either')
      await open(page)
      await page.evaluate(() => window.ytDemo.peers[0].element.focus())
      // select "world" by a double click
      const word = await at(page, 8)
      await page.mouse.dblclick(word.x + 2, word.y)
      await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())).toEqual([6, 11])
      await page.waitForTimeout(350)
      const edit = async () => { for (const e of edits) await theirs(page, ...e); await page.waitForTimeout(80) }
      await page.mouse.move(word.x + 4, word.y)
      await page.mouse.down()
      // (Chromium takes a move straight after the press for a new selection, not for a drag of the old one)
      await page.waitForTimeout(500)
      if (when === 'while the button is down') await edit()
      // to between "Second" and " paragraph"
      const target = await at(page, 45)
      for (let k = 1; k <= 6; k++) {
        await page.mouse.move(word.x + 4 + (target.x - word.x - 4) * k / 6, word.y + (target.y - word.y) * k / 6)
        await page.waitForTimeout(30)
        if (k === 3 && when === 'during the drag') await edit()
      }
      if (when === 'just before the button comes up') await edit()
      // (the place may have moved with what the other person wrote)
      const now = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf(' paragraph'))
      const drop = await at(page, now)
      await page.mouse.move(drop.x, drop.y)
      await page.waitForTimeout(30)
      await page.mouse.up()
      await page.waitForTimeout(200)
      const out = await converge(page)
      const plain = out.replace(/AAA|BBB|CCC|DDD|EEE/g, '')
      for (const e of edits) expect(out.split(e[1]).length - 1, e[1]).toBe(1)
      expect(plain, out).toBe('Hello . Edit me in either editor.\nSecondworld paragraph.\n')
      expect(await consistent(page)).toEqual([true, true])
      await expect.poll(() => rendered(page)).toEqual([true, true])
      expect(page.debugFailures).toEqual([])
    })
  }
}

// The other person takes the ground away under the drag: the dragged word,
// the place it is going to, or the line between them. What is right then is
// a matter of taste; what is not is two editors that differ, an editor that
// shows something else than its document, or text nobody touched going
// missing or showing twice.
const harder = {
  'deletes the dragged word': (t) => { const i = t.toString().indexOf('world'); t.delete(i, 5) },
  'deletes half the dragged word': (t) => { const i = t.toString().indexOf('world'); t.delete(i + 2, 3) },
  'deletes the block it is going to': (t) => { const i = t.toString().indexOf('Second'); t.delete(i, t.length - i - 1) },
  'breaks the block before the word': (t) => { t.insert(3, '\n', { blockBreak: true }) },
  'joins the two blocks': (t) => { const i = t.toString().indexOf('\n'); t.delete(i, 1) },
  'makes the word bold and the target a heading': (t) => { const i = t.toString().indexOf('world'); t.format(i, 5, { bold: true }); t.format(t.length - 1, 1, { block: ['heading1'] }) },
  'writes a lot before the word': (t) => { t.insert(0, 'lorem ipsum dolor sit amet '.repeat(8)) }
}
for (const [what, change] of Object.entries(harder)) {
  for (const when of ['while the button is down', 'during the drag', 'just before the button comes up']) {
    test(`trix: a word dragged somewhere else while someone else ${what}, ${when}`, async ({ page, browserName }) => {
      test.skip(browserName === 'webkit', 'a drag by the test\'s mouse moves nothing in WebKit, in Trix alone either')
      await open(page)
      await page.evaluate(() => window.ytDemo.peers[0].element.focus())
      const word = await at(page, 8)
      await page.mouse.dblclick(word.x + 2, word.y)
      await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())).toEqual([6, 11])
      await page.waitForTimeout(350)
      const edit = async () => {
        await page.evaluate((fn) => { const p = window.ytDemo.peers[1]; p.doc.transact(() => new Function('t', 'return (' + fn + ')(t)')(p.doc.getText('trix')), 'a peer') }, change.toString())
        await page.waitForTimeout(80)
      }
      await page.mouse.move(word.x + 4, word.y)
      await page.mouse.down()
      await page.waitForTimeout(500)
      if (when === 'while the button is down') await edit()
      const target = await at(page, 45)
      for (let k = 1; k <= 6; k++) {
        await page.mouse.move(word.x + 4 + (target.x - word.x - 4) * k / 6, word.y + (target.y - word.y) * k / 6)
        await page.waitForTimeout(30)
        if (k === 3 && when === 'during the drag') await edit()
      }
      if (when === 'just before the button comes up') await edit()
      await page.mouse.move(target.x + 1, target.y + 1)
      await page.waitForTimeout(30)
      await page.mouse.up()
      await page.waitForTimeout(200)
      // the user goes on typing
      await page.keyboard.type('Z')
      const out = await converge(page)
      const letters = (str) => str.replace(/[^a-zA-Z.]/g, '').split('').sort().join('')
      const gone = { 'deletes the dragged word': 'world', 'deletes half the dragged word': 'rld', 'deletes the block it is going to': 'Secondparagraph.' }[what] || ''
      const more = what === 'writes a lot before the word' ? 'lorem ipsum dolor sit amet '.repeat(8) : ''
      // (nothing but what the other person deleted is gone, and nothing is there twice)
      let want = 'Hello world. Edit me in either editor.Second paragraph.Z' + more
      for (const ch of gone) want = want.replace(ch, '')
      // (a word moved is a word written anew: where the other person deleted it at its old place, it may stay)
      const or = what.includes('dragged word') ? 'Hello world. Edit me in either editor.Second paragraph.Z' : want
      expect([letters(want), letters(or)], JSON.stringify(out)).toContain(letters(out))
      expect(await consistent(page)).toEqual([true, true])
      await expect.poll(() => rendered(page)).toEqual([true, true])
      expect(page.debugFailures).toEqual([])
    })
  }
}
