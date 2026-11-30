// What the system does to an editor without a key: a spelling correction
// picked from the menu (the browser names the word to replace, Trix puts the
// correction in), and a tab left in the background, where no frame is drawn
// until the user comes back.
import { test, expect } from '@playwright/test'
import { open, docJSON, text, consistent, rendered, caret, converge } from './helpers.js'

const replace = (page, word, by) => page.evaluate(({ word, by }) => {
  const { element } = window.ytDemo.peers[0]
  const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const at = walk.currentNode.data.indexOf(word)
    if (at < 0) continue
    const range = new StaticRange({ startContainer: walk.currentNode, startOffset: at, endContainer: walk.currentNode, endOffset: at + word.length })
    const d = new DataTransfer(); d.setData('text/plain', by)
    const ev = new InputEvent('beforeinput', { inputType: 'insertReplacementText', dataTransfer: d, bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'dataTransfer', { value: d })
    Object.defineProperty(ev, 'getTargetRanges', { value: () => [range] })
    element.dispatchEvent(ev)
    return true
  }
  return false
}, { word, by })

for (const when of ['before the menu', 'while the menu is open', 'while the button is down']) {
  test(`trix: a spelling correction picked from the menu, someone else typing ${when}`, async ({ page }) => {
    await open(page)
    await page.evaluate(() => window.ytDemo.peers[0].editor.loadHTML('<div>The <strong>quick brwn fox</strong> jumps.</div><div>Second.</div>'))
    await docJSON(page, 0)
    await caret(page, 0, 2)
    const other = () => page.evaluate(() => { const p = window.ytDemo.peers[1]; p.doc.transact(() => { p.doc.getText('trix').insert(4, 'XX', { bold: true }); p.doc.getText('trix').insert(0, 'Y') }, 'a peer') })
    const box = await page.evaluate(() => { const r = window.ytDemo.peers[0].editor.getClientRectAtPosition(12); return { x: r.left + 2, y: r.top + r.height / 2 } })
    if (when === 'before the menu') await other()
    await page.mouse.move(box.x, box.y)
    await page.mouse.down({ button: 'right' })
    if (when === 'while the button is down') await other()
    await page.mouse.up({ button: 'right' })
    if (when === 'while the menu is open') await other()
    await page.waitForTimeout(100)
    expect(await replace(page, 'brwn', 'brown')).toBe(true)
    await page.waitForTimeout(200)
    expect(await text(page, 0)).toBe('YThe XXquick brown fox jumps.\nSecond.\n')
    expect(await docJSON(page, 1)).toBe(await docJSON(page, 0))
    expect(await consistent(page)).toEqual([true, true])
    expect(await rendered(page)).toEqual([true, true])
    await page.keyboard.press('Escape')
  })
}

test('trix: changes that arrive in a tab in the background, where no frame is drawn', async ({ page }) => {
  await open(page)
  await caret(page, 0, 3)
  await page.keyboard.type('ab')
  await page.evaluate(() => {
    window.heldFrames = []
    window.realRAF = window.requestAnimationFrame
    window.requestAnimationFrame = (fn) => { window.heldFrames.push(fn); return 100000 + window.heldFrames.length }
  })
  for (let k = 0; k < 6; k++) {
    await page.evaluate((k) => { const p = window.ytDemo.peers[1]; const t = p.doc.getText('trix'); p.doc.transact(() => { t.insert(k * 2, 'Z' + k, k % 2 ? { bold: true } : {}); if (k === 3) t.insert(5, '\n', { blockBreak: true }); if (k === 4) t.delete(8, 2) }, 'a peer') }, k)
    await page.waitForTimeout(50)
  }
  expect(await docJSON(page, 1)).toBe(await docJSON(page, 0))
  expect(await consistent(page)).toEqual([true, true])
  expect(await rendered(page)).toEqual([true, true])
  await page.evaluate(() => { window.requestAnimationFrame = window.realRAF; for (const fn of window.heldFrames.splice(0)) window.realRAF.call(window, fn) })
  await page.waitForTimeout(100)
  await page.keyboard.type('cd')
  await page.waitForTimeout(100)
  expect(await text(page, 0)).toContain('abcd')
  expect(await docJSON(page, 1)).toBe(await docJSON(page, 0))
  expect(await consistent(page)).toEqual([true, true])
  expect(await rendered(page)).toEqual([true, true])
})

test('trix: what the user does is a local change of the shared document, typed through an input method too', async ({ page }) => {
  await open(page)
  await page.evaluate(() => { window.seen = []; window.ytDemo.peers[0].doc.getText('trix').observe((e, tr) => window.seen.push(tr.local ? 'local' : 'remote')) })
  const seen = async () => { await page.waitForTimeout(200); return page.evaluate(() => Array.from(new Set(window.seen.splice(0))).join()) }
  await caret(page, 0, 3)
  await page.keyboard.type('a')
  expect(await seen()).toBe('local')
  await page.evaluate(() => { const p = window.ytDemo.peers[1]; p.doc.transact(() => p.doc.getText('trix').insert(0, 'R'), 'a peer') })
  expect(await seen()).toBe('remote')
  await page.evaluate(() => window.ytDemo.peers[0].editor.undo())
  expect(await seen()).toBe('local')
  // (while a word is being composed the editor writes to a copy of the document, and from there to the document)
  await page.locator('trix-editor').first().dispatchEvent('compositionstart')
  await page.keyboard.type('b')
  expect(await page.evaluate(() => window.ytDemo.peers[0].binding.held)).toBe(true)
  expect(await seen()).toBe('local')
  await page.locator('trix-editor').first().dispatchEvent('compositionend')
  await converge(page)
})

// The keyboard somewhere else on the page (a file chooser, a picker for an
// emoji or a name, any button): Trix remembers where the selection was, and
// what is chosen there is put at that place.
const elsewhere = {
  'types before it': [(t) => t.insert(0, 'AAAAA'), 'AAAAAHello world.'],
  'deletes before it': [(t) => t.delete(0, 3), 'lo world.'],
  'splits the line before it': [(t) => t.insert(5, '\n', { blockBreak: true }), 'Hello\n world.'],
  'makes text around it bold': [(t) => t.format(10, 6, { bold: true }), 'Hello world.']
}
for (const [what, [change, before]] of Object.entries(elsewhere)) {
  for (const selected of [false, true]) {
    for (const put of ['a file', 'text']) {
      test(`trix: ${put} put in while the keyboard is elsewhere goes ${selected ? 'over what was selected' : 'where the caret was'}, after someone else ${what}`, async ({ page }) => {
        await open(page)
        await caret(page, 0, 12)
        if (selected) { await page.evaluate(() => window.ytDemo.peers[0].editor.setSelectedRange([13, 17])); await page.waitForTimeout(100) }
        await page.evaluate(() => { const field = document.createElement('input'); document.body.appendChild(field); field.focus() })
        await page.waitForTimeout(100)
        await page.evaluate((fn) => {
          const p = window.ytDemo.peers[1]
          p.doc.transact(() => new Function('t', 'return (' + fn + ')(t)')(p.doc.getText('trix')), 'a peer')
          window.ytDemo.syncAll()
        }, change.toString())
        await page.waitForTimeout(200)
        if (put === 'a file') await page.evaluate(() => window.ytDemo.peers[0].editor.insertFile(new File(['x'], 'f.txt', { type: 'text/plain' })))
        else await page.evaluate(() => window.ytDemo.peers[0].editor.insertString('|'))
        const mark = put === 'a file' ? '\ufffc' : '|'
        // ("Edit" was selected, or the caret was after "world.")
        expect((await converge(page)).split('\nSecond')[0]).toBe(before + (selected ? ' ' + mark : mark + ' Edit') + ' me in either editor.')
        expect(await consistent(page)).toEqual([true, true])
        expect(page.debugFailures).toEqual([])
      })
    }
  }
}

for (const selected of [false, true]) {
  test(`trix: a file chosen with the toolbar's button goes ${selected ? 'over what was selected' : 'where the caret was'}, after someone else typed while the chooser was open`, async ({ page }) => {
    await open(page)
    await caret(page, 0, 12)
    if (selected) { await page.evaluate(() => window.ytDemo.peers[0].editor.setSelectedRange([13, 17])); await page.waitForTimeout(100) }
    const opened = page.waitForEvent('filechooser')
    await page.locator('trix-toolbar').first().locator('[data-trix-action=attachFiles]').click()
    const chooser = await opened
    await page.evaluate(() => { const p = window.ytDemo.peers[1]; p.doc.transact(() => p.doc.getText('trix').insert(0, 'AAAAA'), 'a peer'); window.ytDemo.syncAll() })
    await page.waitForTimeout(300)
    await chooser.setFiles({ name: 'f.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
    await page.waitForTimeout(400)
    expect((await converge(page)).split('\nSecond')[0]).toBe('AAAAAHello world.' + (selected ? ' \ufffc' : '\ufffc Edit') + ' me in either editor.')
    expect(await consistent(page)).toEqual([true, true])
  })
}

// The app's own code changing the document in answer to a change.
for (const held of [false, true]) {
  test(`trix: what an app's handler changes in answer to someone else's change is this editor's edit, and is shared${held ? ' (their change having waited for a word being composed)' : ''}`, async ({ page }) => {
    const warnings = []
    page.on('console', (m) => { if (m.text().includes('did not show what Y holds')) warnings.push(m.text().slice(0, 100)) })
    await open(page)
    await caret(page, 0, 12)
    // (in the first editor only: a handler in every editor would make the change once each, see the README)
    await page.evaluate(() => {
      const p = window.ytDemo.peers[0]
      p.element.addEventListener('trix-change', () => {
        const at = p.editor.getDocument().toString().indexOf('TODO')
        if (at < 0) return
        const range = p.editor.getSelectedRange()
        p.editor.setSelectedRange([at, at + 4])
        p.editor.insertString('DONE')
        if (range) p.editor.setSelectedRange(range)
      })
    })
    if (held) await page.locator('trix-editor').first().dispatchEvent('compositionstart')
    await page.evaluate(() => { const q = window.ytDemo.peers[1]; q.doc.transact(() => q.doc.getText('trix').insert(5, ' TODO'), 'a peer'); window.ytDemo.syncAll() })
    await page.waitForTimeout(200)
    if (held) {
      expect(await text(page, 0)).not.toContain('TODO')
      await page.locator('trix-editor').first().dispatchEvent('compositionend')
    }
    await expect.poll(() => text(page, 0)).toContain('Hello DONE world')
    expect(await converge(page)).toContain('Hello DONE world')
    expect(await consistent(page)).toEqual([true, true])
    // (and the editor keeps to the shared document from then on)
    await page.waitForTimeout(1200)
    expect(warnings).toEqual([])
    await page.keyboard.type('Z')
    expect(await converge(page)).toContain('Hello DONE world.Z')
    expect(await consistent(page)).toEqual([true, true])
  })
}

for (const who of ['every editor', 'the first editor only']) {
  test(`trix: an attachment that a handler in ${who} refuses when it arrives from someone else is taken out for everyone, and the caret stays where it was`, async ({ page }) => {
    const warnings = []
    page.on('console', (m) => { if (m.text().includes('did not show what Y holds')) warnings.push(m.text().slice(0, 100)) })
    await open(page)
    await caret(page, 0, 12)
    await page.evaluate((who) => {
      window.ytDemo.peers.forEach((p, i) => {
        if (who === 'the first editor only' && i > 0) return
        p.element.addEventListener('trix-attachment-add', (e) => { if (e.attachment.getAttribute('contentType') === 'application/pdf') e.attachment.remove() })
      })
    }, who)
    await page.evaluate(() => { const q = window.ytDemo.peers[1]; q.doc.transact(() => q.doc.getText('trix').insertEmbed(5, { attachment: { contentType: 'application/pdf', filename: 'a.pdf', filesize: 10, url: '/a.pdf' } }), 'a peer'); window.ytDemo.syncAll() })
    await expect.poll(() => page.evaluate(() => window.ytDemo.peers.map((p) => p.doc.getText('trix').toDelta().filter((op) => typeof op.insert !== 'string').length))).toEqual([0, 0])
    await page.waitForTimeout(1200)
    expect(warnings).toEqual([])
    await page.keyboard.type('Z')
    expect(await converge(page)).toContain('Hello world.Z Edit')
    expect(await consistent(page)).toEqual([true, true])
  })
}

for (const how of ['undoes', 'writes to the shared text']) {
  test(`trix: a handler that ${how} in answer to someone else's change leaves the editors showing the shared document`, async ({ page }) => {
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)))
    await open(page)
    await caret(page, 0, 5)
    await page.keyboard.type('ab')
    await page.waitForTimeout(700)
    // (a length limit, as an app might write one: over the limit, the last step is undone, or the text cut)
    const max = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getLength() + 3)
    await page.evaluate(({ max, how }) => {
      window.ytDemo.peers.forEach((p) => {
        let busy = false
        let calls = 0
        p.element.addEventListener('trix-change', () => {
          if (busy || p.editor.getDocument().getLength() <= max || ++calls > 20) return
          busy = true
          try {
            if (how === 'undoes') p.editor.undo()
            else { const t = p.doc.getText('trix'); if (t.length > max) t.delete(max - 1, t.length - max) }
          } finally { busy = false }
        })
      })
    }, { max, how })
    await page.evaluate(() => { const q = window.ytDemo.peers[1]; q.doc.transact(() => q.doc.getText('trix').insert(2, '123456789'), 'a peer'); window.ytDemo.syncAll() })
    await page.waitForTimeout(1000)
    const out = await converge(page)
    // (their text is there once: put in a second time, it grew with every round)
    expect(out.split('123456789').length - 1).toBe(1)
    expect(out.length).toBeLessThan(max + 12)
    expect(await consistent(page)).toEqual([true, true])
    expect(errors).toEqual([])
  })
}

for (const then of ['the mouse moves', 'a key is pressed', 'the correction is picked']) {
  test(`trix: someone else's changes wait while a menu is open on the editor, until ${then}`, async ({ page }) => {
    await open(page)
    await page.evaluate(() => window.ytDemo.peers[0].editor.loadHTML('<div>The quick brwn fox jumps.</div><div>Second.</div>'))
    await docJSON(page, 0)
    await caret(page, 0, 2)
    const at = await page.evaluate(() => { const r = window.ytDemo.peers[0].editor.getClientRectAtPosition(12); return { x: r.left + 2, y: r.top + r.height / 2 } })
    await page.mouse.click(at.x, at.y, { button: 'right' })
    await page.evaluate(() => { const q = window.ytDemo.peers[1]; q.doc.transact(() => q.doc.getText('trix').insert(0, 'YY'), 'a peer'); window.ytDemo.syncAll() })
    await page.waitForTimeout(300)
    expect(await text(page, 0)).toBe('The quick brwn fox jumps.\nSecond.\n')
    if (then === 'the mouse moves') await page.mouse.move(at.x + 30, at.y + 30)
    if (then === 'a key is pressed') await page.keyboard.press('Escape')
    if (then === 'the correction is picked') expect(await replace(page, 'brwn', 'brown')).toBe(true)
    await expect.poll(() => text(page, 0)).toBe(then === 'the correction is picked' ? 'YYThe quick brown fox jumps.\nSecond.\n' : 'YYThe quick brwn fox jumps.\nSecond.\n')
    expect(await docJSON(page, 1)).toBe(await docJSON(page, 0))
    expect(await consistent(page)).toEqual([true, true])
  })
}
