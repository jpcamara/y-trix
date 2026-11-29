// Words dragged with the real mouse to another place while somebody else
// edits: before the word, between it and where it goes, after that, and in
// the dragged word itself. The word must end up in the document once, where
// it was let go of, and nothing of the other person's may be lost.
import { test, expect } from '@playwright/test'
import { open, text, converge, consistent, rendered } from './helpers.js'

const FIG = '<figure data-trix-attachment="{&quot;contentType&quot;:&quot;image/gif&quot;,&quot;filename&quot;:&quot;a.gif&quot;,&quot;filesize&quot;:43,&quot;height&quot;:20,&quot;url&quot;:&quot;data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7&quot;,&quot;width&quot;:20}" data-trix-content-type="image/gif" class="attachment attachment--preview"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="20" height="20"></figure>'
const at = (page, pos) => page.evaluate((pos) => {
  const rect = window.ytDemo.peers[0].editor.getClientRectAtPosition(pos)
  return rect ? { x: rect.left, y: rect.top + rect.height / 2 } : { x: 0, y: -1 }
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

// The same at random (DRAG_SEEDS=1,2,3): a run of text somewhere is selected
// and dragged somewhere else, and at random moments of the drag the other
// person types, deletes, formats and breaks blocks. Every character of the
// document has a code of its own: what nobody deleted is there once, what
// the other person deleted is there once (it was in what was dragged) or
// not at all, and nothing is there twice.
for (const seed0 of (process.env.DRAG_SEEDS || '1,2,3').split(',').filter(Boolean).map(Number)) {
  test(`trix: text dragged at random while someone else edits at random (seed ${seed0})`, async ({ page, browserName }) => {
    test.skip(browserName === 'webkit', 'a drag by the test\'s mouse moves nothing in WebKit, in Trix alone either')
    test.setTimeout(120000)
    let seed = seed0 * 7919 + 1
    const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
    await open(page)
    // four blocks of characters that are each there once
    let code = 0x4e00
    const blocks = [0, 1, 2, 3].map(() => { let str = ''; for (let k = 0; k < 24; k++) str += String.fromCharCode(code++) + (k % 6 === 5 ? ' ' : ''); return str.trim() })
    await page.evaluate((blocks) => window.ytDemo.peers[0].editor.loadHTML(blocks.map((b, i) => i === 1 ? `<h1>${b}</h1>` : i === 2 ? `<ul><li>${b}</li></ul>` : `<div>${b}</div>`).join('')), blocks)
    await converge(page)
    await page.evaluate((s) => {
      const p = window.ytDemo.peers[1]
      let seed = s
      const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
      let next = 0x6e00
      window.theirs = []
      window.deleted = []
      window.theirEdit = () => {
        const t = p.doc.getText('trix')
        const units = t.toDelta().map((op) => (typeof op.insert === 'string' ? op.insert : '￼')).join('')
        const pos = rand(Math.max(1, units.length - 1))
        const r = rand(10)
        p.doc.transact(() => {
          if (r < 4) { const ch = String.fromCharCode(next++); window.theirs.push(ch); t.insert(pos, ch, {}) } else if (r < 6) {
            const n = Math.min(1 + rand(5), units.length - 1 - pos)
            if (n > 0 && !units.slice(pos, pos + n).includes('\n')) { for (const ch of units.slice(pos, pos + n)) window.deleted.push(ch); t.delete(pos, n) }
          } else if (r < 8) { const n = Math.min(1 + rand(6), units.length - 1 - pos); if (n > 0) t.format(pos, n, { bold: rand(2) === 0 ? true : null }) } else if (r < 9) t.insert(pos, '\n', { blockBreak: true })
          else { const end = units.indexOf('\n', pos); if (end >= 0) t.format(end, 1, { block: [['heading1'], ['quote'], null][rand(3)] }) }
        }, 'a peer')
      }
    }, 1 + rand(2147483000))
    await page.evaluate(() => { window.ytDemo.peers[0].element.focus(); window.drops = 0; document.addEventListener('drop', () => { window.dropped = true; window.drops++ }, true) })
    for (let round = 0; round < 6; round++) {
      const len = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getLength())
      const from = rand(len - 8)
      const n = 2 + rand(5)
      let to = rand(len - 1)
      if (to >= from - 1 && to <= from + n + 1) to = (from + n + 9) % (len - 1)
      // (not straight after the key before: Trix draws what a key did a moment later, and puts the caret back where the key left it)
      await page.waitForTimeout(150)
      await page.evaluate(([a, b]) => window.ytDemo.peers[0].editor.setSelectedRange([a, b]), [from, from + n])
      await page.waitForTimeout(300)
      const grab = await at(page, from + 1)
      const drop = await at(page, to)
      if (grab.y < 5 || grab.y > 690 || drop.y < 5 || drop.y > 690) continue
      const maybe = async () => { const k = rand(4); for (let j = 0; j < k; j++) await page.evaluate(() => window.theirEdit()); if (k > 0) await page.waitForTimeout(rand(60)) }
      await page.mouse.move(grab.x + 3, grab.y)
      await page.mouse.down()
      await page.waitForTimeout(450)
      await maybe()
      for (let k = 1; k <= 5; k++) {
        await page.mouse.move(grab.x + 3 + (drop.x - grab.x - 3) * k / 5, grab.y + (drop.y - grab.y) * k / 5)
        await page.waitForTimeout(25)
        if (rand(3) === 0) await maybe()
      }
      await page.mouse.move(drop.x + 1, drop.y)
      await page.waitForTimeout(25)
      await page.mouse.up()
      if (rand(2) === 0) await maybe()
      await page.waitForTimeout(150 + rand(150))
      // (and the user goes on typing, where the drop left the caret)
      // (where the press took nothing along, the mouse made a selection and no drag: that is not to be typed over)
      if (!(await page.evaluate(() => { const was = window.dropped; window.dropped = false; return was }))) await page.keyboard.press('ArrowRight')
      const ch = String.fromCharCode(0x5e00 + round)
      blocks.push(ch)
      await page.keyboard.type(ch)
    }
    const out = await converge(page)
    const { theirs, deleted } = await page.evaluate(() => ({ theirs: window.theirs, deleted: window.deleted }))
    const count = (ch) => out.split(ch).length - 1
    const all = Array.from(blocks.join('').replace(/ /g, '')).concat(theirs)
    expect(all.filter((ch) => count(ch) > 1), 'there twice: ' + JSON.stringify(out)).toEqual([])
    expect(all.filter((ch) => count(ch) === 0 && !deleted.includes(ch)), 'gone: ' + JSON.stringify(out)).toEqual([])
    expect(await consistent(page)).toEqual([true, true])
    await expect.poll(() => rendered(page)).toEqual([true, true])
    expect(page.debugFailures).toEqual([])
  })
}

// A picture is moved by Trix itself, from where it noted the picture to be
// when the drag began.
for (const when of ['never', 'while the button is down', 'during the drag', 'just before the button comes up']) {
  test(`trix: a picture dragged somewhere else, with changes from someone else ${when}`, async ({ page }) => {
    await open(page)
    await page.evaluate((FIG) => { const { editor, element } = window.ytDemo.peers[0]; element.focus(); editor.loadHTML('<div>Hello ' + FIG + ' world. Edit me.</div><div>Second paragraph.</div>') }, FIG)
    await page.waitForTimeout(200)
    const edits = when === 'never' ? [] : [['Hello', 'AAA'], ['Edit', 'BBB'], ['paragraph', 'CCC']]
    const edit = async () => { for (const e of edits) await theirs(page, ...e); await page.waitForTimeout(80) }
    const box = await page.locator('trix-editor').first().locator('figure img').boundingBox()
    const pic = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.click(pic.x, pic.y)
    await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())).toEqual([6, 7])
    await page.waitForTimeout(350)
    await page.mouse.move(pic.x, pic.y)
    await page.mouse.down()
    await page.waitForTimeout(500)
    if (when === 'while the button is down') await edit()
    const target = await at(page, 30)
    for (let k = 1; k <= 6; k++) {
      await page.mouse.move(pic.x + (target.x - pic.x) * k / 6, pic.y + (target.y - pic.y) * k / 6)
      await page.waitForTimeout(30)
      if (k === 3 && when === 'during the drag') await edit()
    }
    if (when === 'just before the button comes up') await edit()
    const now = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf(' paragraph'))
    const drop = await at(page, now)
    await page.mouse.move(drop.x, drop.y)
    await page.waitForTimeout(30)
    await page.mouse.up()
    await page.waitForTimeout(300)
    const out = await converge(page)
    for (const e of edits) expect(out.split(e[1]).length - 1, e[1]).toBe(1)
    // (let go of on " paragraph" as it was drawn then: before or after what the other person wrote there)
    expect(out.replace(/AAA|BBB|CCC/g, ''), out).toBe('Hello  world. Edit me.\nSecond\ufffc paragraph.\n')
    expect(await consistent(page)).toEqual([true, true])
    await expect.poll(() => rendered(page)).toEqual([true, true])
    expect(page.debugFailures).toEqual([])
  })
}

test('trix: a drag is one step to undo, and undoing it leaves what someone else wrote meanwhile and the caret where the word was let go of', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'a drag by the test\'s mouse moves nothing in WebKit, in Trix alone either')
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await open(page)
  await page.evaluate(() => window.ytDemo.peers[0].element.focus())
  const word = await at(page, 8)
  await page.mouse.dblclick(word.x + 2, word.y)
  await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())).toEqual([6, 11])
  await page.waitForTimeout(350)
  await page.mouse.move(word.x + 4, word.y)
  await page.mouse.down()
  await page.waitForTimeout(500)
  const target = await at(page, 45)
  for (let k = 1; k <= 6; k++) {
    await page.mouse.move(word.x + 4 + (target.x - word.x - 4) * k / 6, word.y + (target.y - word.y) * k / 6)
    await page.waitForTimeout(30)
    if (k === 3) { await theirs(page, 'Hello', 'AAA'); await theirs(page, 'Edit', 'BBB'); await theirs(page, 'paragraph', 'CCC') }
  }
  await page.mouse.up()
  await page.waitForTimeout(300)
  expect(await converge(page)).toBe('AAAHello . BBBEdit me in either editor.\nSecondworld CCCparagraph.\n')
  await page.keyboard.press(`${mod}+z`)
  await page.waitForTimeout(200)
  expect(await converge(page)).toBe('AAAHello world. BBBEdit me in either editor.\nSecond CCCparagraph.\n')
  // (The step was made while the others' changes waited, and its caret was
  // counted in a document that had them already: it came back at the start
  // of the line. "Second" and "world" end in the same letter, so the end
  // of either is right.)
  const caret = await page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())
  expect([50, 51]).toContain(caret[0])
  expect(caret[1]).toBe(caret[0])
  await page.keyboard.press(`${mod}+Shift+z`)
  await page.waitForTimeout(200)
  expect(await converge(page)).toBe('AAAHello . BBBEdit me in either editor.\nSecondworld CCCparagraph.\n')
  expect(await consistent(page)).toEqual([true, true])
  await expect.poll(() => rendered(page)).toEqual([true, true])
  expect(page.debugFailures).toEqual([])
})
