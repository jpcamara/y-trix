import { test, expect } from '@playwright/test'
import { open, html, text, caret, converge, docJSON, quiet, consistent } from './helpers.js'

const mod = 'ControlOrMeta'

test('trix: initial content reaches B', async ({ page }) => {
  await open(page)
  expect(await docJSON(page, 1)).toBe(await docJSON(page, 0))
  expect(await html(page, 1)).toContain('Hello <strong>world</strong>')
  await converge(page)
})

test('trix: typing in A appears in B', async ({ page }) => {
  await open(page)
  await caret(page, 0, 'end')
  await page.keyboard.type(' Typed by A.')
  await expect.poll(() => text(page, 1)).toContain('Second paragraph. Typed by A.')
  await converge(page)
})

test('trix: concurrent offline typing in one block converges', async ({ page }) => {
  await open(page)
  await page.uncheck('#online')
  await caret(page, 0, 6)
  await page.keyboard.type('AAA ')
  await caret(page, 1, 6)
  await page.keyboard.type('BBB ')
  await caret(page, 1, 'end')
  await page.keyboard.type(' b-end')
  await page.check('#online')
  const out = await converge(page)
  expect(out).toContain('AAA ')
  expect(out).toContain('BBB ')
  expect(out).toContain(' b-end')
})

test('trix: interleaved typing with network delay converges', async ({ page }) => {
  await open(page)
  await page.fill('#delay', '40')
  for (let k = 0; k < 6; k++) {
    await caret(page, 0, 5)
    await page.keyboard.type('a' + k)
    await caret(page, 1, 5)
    await page.keyboard.type('b' + k)
  }
  const out = await converge(page)
  for (let k = 0; k < 6; k++) { expect(out).toContain('a' + k); expect(out).toContain('b' + k) }
})

test('trix: formatting, headings, lists and quotes sync', async ({ page }) => {
  await open(page)
  await caret(page, 0, 'end')
  await page.keyboard.type(' plain ')
  await page.locator('#alice').locator('xpath=..').locator('[data-trix-attribute="bold"]').click()
  await page.keyboard.type('bolded')
  await page.locator('#alice').locator('xpath=..').locator('[data-trix-attribute="bold"]').click()
  await page.keyboard.type(' after')
  await caret(page, 0, 2)
  await page.locator('#alice').locator('xpath=..').locator('[data-trix-attribute="heading1"]').click()
  await caret(page, 0, 'end')
  await page.locator('#alice').locator('xpath=..').locator('[data-trix-attribute="bullet"]').click()
  await page.keyboard.press('Enter')
  await page.keyboard.type('item two')
  await page.locator('#alice').locator('xpath=..').locator('[data-trix-action="increaseNestingLevel"]').click()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('after list')
  await page.locator('#alice').locator('xpath=..').locator('[data-trix-attribute="quote"]').click()
  await converge(page)
  const b = await html(page, 1)
  expect(b).toContain('<strong>bolded</strong>')
  expect(b).toContain('<h1>')
  expect(b).toContain('<ul><li>')
  expect(b).toMatch(/<li>[^]*<ul><li><!--block-->item two/)
  expect(b).toContain('<blockquote>')
})

test('trix: a block split and typing next to it merge', async ({ page }) => {
  await open(page)
  await page.uncheck('#online')
  // A splits "Second paragraph." after "Second" (a heading so Enter breaks the block)
  await caret(page, 0, 'end')
  await page.evaluate(() => { const ed = window.ytDemo.peers[0].editor; ed.activateAttribute('heading1') })
  const start = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('Second'))
  await caret(page, 0, start + 6)
  await page.keyboard.press('Enter')
  // B types right where A split, and at the end
  await caret(page, 1, start + 6)
  await page.keyboard.type('-B')
  await caret(page, 1, 'end')
  await page.keyboard.type(' tail')
  await page.check('#online')
  const out = await converge(page)
  // both inserted at the same index; Yjs orders them by client id
  expect(out).toMatch(/Second-B\n paragraph\. tail|Second\n-B paragraph\. tail/)
  const blocks = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getBlocks().length)
  expect(blocks).toBe(3)
})

test('trix: backspace merging two blocks keeps concurrent text in both', async ({ page }) => {
  await open(page)
  await page.uncheck('#online')
  const start = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('Second'))
  await caret(page, 0, start)
  await page.keyboard.press('Backspace')
  await caret(page, 1, start - 1)
  await page.keyboard.type(' end-of-first')
  await caret(page, 1, 'end')
  await page.keyboard.type(' end-of-second')
  await page.check('#online')
  const out = await converge(page)
  expect(out).toContain('editor. end-of-firstSecond paragraph. end-of-second')
  expect(await page.evaluate(() => window.ytDemo.peers[1].editor.getDocument().getBlocks().length)).toBe(1)
})

test('trix: a key typed right after Enter lands after the line break', async ({ page }) => {
  await open(page)
  // at the end of the first block, and in the middle of the second
  for (const [pos, want] of [[38, 'Hello world. Edit me in either editor.\nNew\nSecond paragraph.\n'], [46, 'Hello world. Edit me in either editor.\nNew\nSec\nNewond paragraph.\n']]) {
    await caret(page, 0, pos)
    // no pause between the keys: Trix would render the Enter on the next frame
    await page.keyboard.press('Enter')
    await page.keyboard.type('New')
    expect(await converge(page)).toBe(want)
  }
})

test('trix: Enter and Shift+Enter do not make Trix read the document back from the page', async ({ page }) => {
  // (it did in Firefox after Shift+Enter, and what the page does not show as the document has it came back changed:
  // a line break that Trix had drawn as a newline character came back as a space)
  await open(page)
  await page.evaluate(() => {
    window.reparses = 0
    const controller = window.ytDemo.peers[0].element.editorController
    const reparse = controller.reparse.bind(controller)
    controller.reparse = () => { window.reparses++; return reparse() }
  })
  await caret(page, 0, 8)
  for (const key of ['Shift+Enter', 'a', 'Enter', 'b', 'Shift+Enter', 'Enter', 'c']) { await page.keyboard.press(key); await page.waitForTimeout(40) }
  await converge(page)
  expect(await page.evaluate(() => window.reparses)).toBe(0)
  expect(await text(page, 1)).toContain('Hello wo\na\nb\n\ncrld. Edit me')
})

test('trix: replacing an emoji with another keeps both whole', async ({ page }) => {
  await open(page)
  await caret(page, 0, 5)
  await page.keyboard.insertText('\u{1F600}')
  expect(await converge(page)).toContain('Hello\u{1F600} world')
  // Most emoji share their first UTF-16 half, so a minimal diff changes one half
  await caret(page, 0, 5)
  await page.evaluate(() => window.ytDemo.peers[0].editor.setSelectedRange([5, 7]))
  await page.waitForTimeout(50)
  await page.keyboard.insertText('\u{1F601}')
  expect(await converge(page)).toContain('Hello\u{1F601} world')
  // insert before an emoji, and a joined sequence between two
  await caret(page, 0, 5)
  await page.keyboard.insertText('\u{1F601}\u{1F600}')
  await converge(page)
  await caret(page, 0, 7)
  await page.keyboard.insertText('\u{1F469}\u200d\u{1F469}\u200d\u{1F467}')
  const want = 'Hello\u{1F601}\u{1F469}\u200d\u{1F469}\u200d\u{1F467}\u{1F600}\u{1F601} world'
  expect(await converge(page)).toContain(want)
  expect(await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').toString())).toContain(want)
  // delete the first of the emoji from the other side
  await caret(page, 1, 7)
  await page.keyboard.press('Backspace')
  expect(await converge(page)).toContain('Hello\u{1F469}\u200d\u{1F469}\u200d\u{1F467}\u{1F600}\u{1F601} world')
})

test('trix: an emoji split by an edit inside it is the same for everyone', async ({ page }) => {
  await open(page)
  await caret(page, 0, 5)
  await page.keyboard.insertText('\u{1F680}')
  await converge(page)
  // a caret cannot be put between the two halves, but the API can
  await page.evaluate(() => { const ed = window.ytDemo.peers[0].editor; ed.setSelectedRange([6, 6]); ed.insertString('x') })
  const out = await converge(page)
  expect(out).toContain('Hello\ufffdx\ufffd world')
  // and half of it made bold
  await page.evaluate(() => { const ed = window.ytDemo.peers[1].editor; ed.setSelectedRange([0, 0]); ed.insertString('\u{1F600}'); ed.setSelectedRange([0, 1]); ed.activateAttribute('bold') })
  expect(await converge(page)).toContain('\ufffd\ufffdHello')
})

test('trix: remote edits do not move the local caret', async ({ page }) => {
  await open(page)
  const start = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('paragraph'))
  await caret(page, 0, start)
  // B edits its model directly: Trix's selection APIs would move the page's
  // one DOM selection, which A owns.
  await page.evaluate(() => {
    const c = window.ytDemo.peers[1].editor.composition
    c.setDocument(c.document.insertTextAtRange(window.Trix.Text.textForStringWithAttributes('Remote text before. '), [0, 0]))
  })
  await expect.poll(() => text(page, 0)).toContain('Remote text before.')
  await page.keyboard.type('local ')
  const out = await converge(page)
  expect(out).toContain('Second local paragraph.')
  expect(out.startsWith('Remote text before. Hello')).toBe(true)
})

test('trix: a remote update does not take the page selection from the other editor', async ({ page }) => {
  await open(page)
  // B has been used, so Trix remembers a selection for it
  await caret(page, 1, 2)
  await page.keyboard.type('b')
  await expect.poll(() => text(page, 0)).toContain('Hebllo')
  await caret(page, 0, 4)
  for (const ch of 'QRS') {
    await page.keyboard.type(ch)
    await page.waitForTimeout(30) // let B render each remote change
  }
  const after = await page.evaluate(() => [document.activeElement.id, document.getElementById('alice').contains(getSelection().anchorNode)])
  expect(after).toEqual(['alice', true])
  const out = await converge(page)
  expect(out.slice(0, 12)).toBe('HeblQRSlo wo')
})

test('trix: undo in A does not remove B\'s edit', async ({ page }) => {
  await open(page)
  await caret(page, 0, 'end')
  await page.keyboard.type(' from-A')
  await page.waitForTimeout(600)
  await caret(page, 1, 0)
  await page.keyboard.type('from-B ')
  await expect.poll(() => text(page, 0)).toContain('from-B')
  // place the caret, not just focus: WebKit sends undo to the editor holding the selection
  await caret(page, 0, 'end')
  await page.keyboard.press(`${mod}+z`)
  let out = await converge(page)
  expect(out).not.toContain('from-A')
  expect(out).toContain('from-B')
  await page.keyboard.press(`${mod}+Shift+z`)
  out = await converge(page)
  expect(out).toContain('from-A')
  expect(out).toContain('from-B')
  // toolbar buttons follow the Y undo stack
  expect(await page.evaluate(() => window.ytDemo.peers[0].editor.canUndo())).toBe(true)
  expect(await page.evaluate(() => window.ytDemo.peers[1].editor.canUndo())).toBe(true)
})

test('trix: remote cursor is drawn as an overlay, not in content', async ({ page }) => {
  await open(page)
  await caret(page, 1, 4)
  await page.keyboard.type('b')
  await expect.poll(() => page.locator('[data-y-caret]').count()).toBeGreaterThan(0)
  expect(await html(page, 0)).not.toContain('data-y-caret')
  await converge(page)
})

test('trix: a late joiner gets the full document', async ({ page }) => {
  await open(page)
  await caret(page, 0, 'end')
  await page.keyboard.type(' before join')
  await page.evaluate(() => window.ytDemo.addPeer())
  await converge(page, 3)
  expect(await text(page, 2)).toContain('before join')
})

test('trix: attachments sync, keep their identity, and take attribute changes', async ({ page }) => {
  await open(page)
  await caret(page, 0, 'end')
  await page.evaluate(() => {
    const ed = window.ytDemo.peers[0].editor
    const att = new window.Trix.Attachment({ content: '<span class="mention">@carol</span>', contentType: 'mention' })
    ed.insertAttachment(att)
    ed.insertString(' and ')
    window.img = new window.Trix.Attachment({ url: '/demo/assets/none.png', contentType: 'image/png', filename: 'none.png', width: 10, height: 10 })
    ed.insertAttachment(window.img)
  })
  await converge(page)
  expect(await html(page, 1)).toContain('@carol')
  // B edits around the attachment; A's attachment objects survive the remote rebuild
  const ids = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getAttachments().map((a) => a.id).join())
  await caret(page, 1, 'end')
  await page.keyboard.type(' typed by B')
  await converge(page)
  expect(await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getAttachments().map((a) => a.id).join())).toBe(ids)
  // an upload finishing changes attributes in place
  await page.evaluate(() => window.img.setAttributes({ url: '/demo/assets/uploaded.png', href: '/demo/assets/uploaded.png' }))
  await converge(page)
  expect(await docJSON(page, 1)).toContain('uploaded.png')
})

test('trix: an image with no size is measured by every editor and is in the document once', async ({ page }) => {
  // Trix loads an image and gives its attachment the width and height it
  // finds, in every editor that shows it
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR42mP8z8BQzwAEjDAGACcSA4Fp1rDhAAAAAElFTkSuQmCC' // 2 by 3
  const redraws = []
  page.on('console', (m) => { if (m.text().includes('did not show what Y holds')) redraws.push(m.text()) })
  await open(page)
  await page.evaluate(() => window.ytDemo.addPeer())
  await page.fill('#delay', '60')
  const embeds = (i) => page.evaluate((i) => window.ytDemo.peers[i].doc.getText('trix').toDelta().filter((d) => typeof d.insert !== 'string').map((d) => d.insert.attachment), i)
  const sizes = () => page.evaluate(() => window.ytDemo.peers.map((p) => p.editor.getDocument().getAttachments().map((a) => [a.getAttribute('filename'), a.getWidth(), a.getHeight()])))
  // put in by an editor: that editor shares the size
  await caret(page, 0, 3)
  await page.evaluate((PNG) => window.ytDemo.peers[0].editor.insertAttachment(new window.Trix.Attachment({ url: PNG, contentType: 'image/png', filename: 'a.png' })), PNG)
  await expect.poll(() => sizes()).toEqual([[['a.png', 2, 3]], [['a.png', 2, 3]], [['a.png', 2, 3]]])
  await quiet(page, 600)
  await converge(page, 3)
  for (let i = 0; i < 3; i++) expect(await embeds(i)).toEqual([{ url: PNG, contentType: 'image/png', filename: 'a.png', width: 2, height: 3 }])
  // in the document without a size, as from a saved document: nobody writes it, everybody shows it
  await page.evaluate((PNG) => window.ytDemo.peers[0].doc.getText('trix').insertEmbed(1, { attachment: { url: PNG + '#b', contentType: 'image/png', filename: 'b.png' } }), PNG)
  await expect.poll(() => sizes()).toEqual([[['b.png', 2, 3], ['a.png', 2, 3]], [['b.png', 2, 3], ['a.png', 2, 3]], [['b.png', 2, 3], ['a.png', 2, 3]]])
  await quiet(page, 600)
  // typing next to it, a caption on it and a late joiner leave it as it is
  await caret(page, 1, 2)
  await page.keyboard.type('xy')
  await page.evaluate(() => { const ed = window.ytDemo.peers[2].editor; ed.setSelectedRange([1, 2]); ed.activateAttribute('caption', 'a caption') })
  await page.evaluate(() => window.ytDemo.addPeer())
  await expect.poll(() => sizes().then((all) => all[3])).toEqual([['b.png', 2, 3], ['a.png', 2, 3]])
  await quiet(page, 600)
  await converge(page, 4)
  for (let i = 0; i < 4; i++) expect((await embeds(i))[0]).toEqual({ url: PNG + '#b', contentType: 'image/png', filename: 'b.png' })
  expect(await html(page, 3)).toContain('a caption')
  expect(await html(page, 3)).toMatch(/<img[^>]*width="2" height="3"/)
  // an editor changes something else on it: written once, still without the size nobody wrote
  await page.evaluate(() => window.ytDemo.peers[1].editor.getDocument().getAttachments()[0].setAttributes({ href: 'https://example.com/b' }))
  await quiet(page, 600)
  await converge(page, 4)
  for (let i = 0; i < 4; i++) expect(await embeds(i)).toEqual([{ url: PNG + '#b', contentType: 'image/png', filename: 'b.png', href: 'https://example.com/b' }, { url: PNG, contentType: 'image/png', filename: 'a.png', width: 2, height: 3 }])
  expect(redraws).toEqual([])
  expect(page.debugFailures).toEqual([])
})

test('trix: two people each put an image next to the same image: that image is there once', async ({ page }) => {
  // Trix moves images that are next to each other into a block of their own
  await open(page)
  const image = (n) => `new window.Trix.Attachment({ url: "https://example.com/${n}.png", contentType: "image/png", filename: "${n}.png", filesize: 10, width: 4, height: 4 })`
  await caret(page, 0, 5)
  await page.evaluate(`window.ytDemo.peers[0].editor.insertAttachment(${image('first')})`)
  await converge(page)
  const at = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('￼'))
  await page.uncheck('#online')
  await caret(page, 0, at)
  await page.evaluate(`window.ytDemo.peers[0].editor.insertAttachment(${image('a')})`)
  await caret(page, 1, at + 1)
  await page.evaluate(`window.ytDemo.peers[1].editor.insertAttachment(${image('b')})`)
  await page.check('#online')
  await converge(page)
  const names = await page.evaluate(() => window.ytDemo.peers[1].editor.getDocument().getAttachments().map((a) => a.getAttribute('filename')).sort())
  expect(names).toEqual(['a.png', 'b.png', 'first.png'])
  expect(await text(page, 0)).toContain('Hello')
  expect((await text(page, 0)).replace(/[￼\s]/g, '')).toBe('Helloworld.Editmeineithereditor.Secondparagraph.')
})

test('trix: the selection held while the link dialog is open is not shared and stays with its words', async ({ page }) => {
  await open(page)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const toolbar = '#' + await page.evaluate(() => window.ytDemo.peers[0].element.toolbarElement.id)
  const y = (i) => page.evaluate((i) => JSON.stringify(window.ytDemo.peers[i].doc.getText('trix').toDelta()), i)
  const openDialog = async (from, to) => {
    await caret(page, 0, from)
    await page.evaluate((range) => window.ytDemo.peers[0].editor.setSelectedRange(range), [from, to])
    await page.locator(`${toolbar} [data-trix-attribute=href]`).first().click()
    await expect(page.locator(`${toolbar} input[name=href]`)).toBeVisible()
  }
  // A selects "world" and opens the dialog: Trix marks the words for itself only
  await openDialog(6, 11)
  expect(await html(page, 0)).toContain('highlight')
  await page.waitForTimeout(100)
  for (const i of [0, 1]) expect(await y(i)).not.toContain('frozen')
  expect(await html(page, 1)).not.toContain('highlight')
  expect(await page.evaluate(() => window.ytDemo.peers[0].editor.canUndo())).toBe(false)
  // B types before the words and inside them
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); t.insert(0, 'XX'); t.insert(10, 'yy') })
  await expect.poll(() => text(page, 0)).toContain('XXHello woyyrld')
  expect(await html(page, 0)).toMatch(/<strong style="background-color: highlight;">woyyrld<\/strong>/)
  await page.locator(`${toolbar} input[name=href]`).fill('https://example.com/')
  await page.locator(`${toolbar} input[name=href]`).press('Enter')
  await converge(page)
  for (const i of [0, 1]) expect(await html(page, i)).toContain('XXHello <a href="https://example.com/"><strong>woyyrld</strong></a>. Edit')
  for (const i of [0, 1]) expect(await y(i)).not.toContain('frozen')
  expect(await html(page, 0)).not.toContain('highlight')
  // the dialog closed without a link, after someone changed the paragraph: nothing is left marked
  const at = (await text(page, 0)).indexOf('Second')
  await openDialog(at, at + 6)
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); t.insert(t.toString().indexOf('Second'), 'The ') })
  await expect.poll(() => html(page, 0)).toMatch(/The <span style="background-color: highlight;">Second<\/span> paragraph/)
  await page.keyboard.press('Escape')
  await converge(page)
  expect(await html(page, 0)).not.toContain('highlight')
  expect(await page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())).toEqual([at + 4, at + 10])
  // the words deleted by someone while the dialog is open: the address is put in where they were, as Trix does with nothing selected
  await openDialog(at + 4, at + 10)
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); t.delete(t.toString().indexOf('The Second'), 14) })
  await expect.poll(() => text(page, 0)).not.toContain('Second')
  await page.locator(`${toolbar} input[name=href]`).fill('https://example.com/gone')
  await page.locator(`${toolbar} input[name=href]`).press('Enter')
  await caret(page, 0, 'end')
  await page.keyboard.type('!')
  await converge(page)
  expect(await text(page, 1)).toContain('\nhttps://example.com/goneagraph.!')
  expect(await html(page, 1)).toContain('<a href="https://example.com/gone">https://example.com/gone</a>agraph.!')
  for (const i of [0, 1]) expect(await y(i)).not.toContain('frozen')
  for (const i of [0, 1]) expect(await html(page, i)).not.toContain('highlight')
  expect(errors).toEqual([])
  expect(page.debugFailures).toEqual([])
})

test('trix: a click, a mouse selection and a format for what is typed next survive someone else\'s change', async ({ page }) => {
  await open(page)
  // where the character at `offset` of the last text node of the first block is on the page
  const point = (offset) => page.evaluate((offset) => {
    const node = window.ytDemo.peers[0].element.querySelector('div').lastChild
    const r = document.createRange()
    r.setStart(node, offset); r.setEnd(node, offset)
    const b = r.getBoundingClientRect()
    return { x: b.left, y: b.top + b.height / 2 }
  }, offset)
  const remote = (fn) => page.evaluate(`(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); ${fn} })()`)
  // a click, and a change from someone else before Trix has looked at the selection again
  // (it waits for the mouse to move, or a fifth of a second)
  await caret(page, 0, 2)
  let at = await point(10) // after ". Edit me "
  await page.mouse.move(at.x, at.y)
  await page.waitForTimeout(300)
  await page.mouse.down()
  await page.mouse.up()
  await remote(`t.insert(0, 'QQ')`)
  await expect.poll(() => text(page, 0)).toContain('QQHello')
  await page.keyboard.type('X')
  await converge(page)
  expect(await text(page, 1)).toContain('QQHello world. Edit me Xin either editor.')
  // a selection being made with the mouse when someone's change comes: it is shown when the button is up
  const from = await point(2)
  const to = await point(9) // "Edit me"
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 4 })
  await remote(`t.insert(0, 'RR'); t.insert(t.toString().indexOf('either'), 'ZZ ')`)
  await page.waitForTimeout(200)
  expect(await text(page, 0)).not.toContain('RR')
  await page.mouse.move(to.x, to.y, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => text(page, 0)).toContain('RRQQHello')
  expect(await page.evaluate(() => { const ed = window.ytDemo.peers[0].editor; const r = ed.getSelectedRange(); return ed.getDocument().toString().slice(r[0], r[1]) })).toBe('Edit me')
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('Edit me')
  await page.keyboard.type('Y')
  await converge(page)
  expect(await text(page, 1)).toContain('RRQQHello world. Y Xin ZZ either editor.')
  // italic switched on with nothing selected, then a change from someone else, then typing
  await caret(page, 0, 4)
  const toolbar = '#' + await page.evaluate(() => window.ytDemo.peers[0].element.toolbarElement.id)
  await page.locator(`${toolbar} [data-trix-attribute=italic]`).click()
  await remote(`t.insert(0, 'SS'); t.insert(t.toString().indexOf('either'), 'WW ')`)
  await expect.poll(() => text(page, 0)).toContain('SSRR')
  expect(await page.evaluate(() => window.ytDemo.peers[0].editor.attributeIsActive('italic'))).toBe(true)
  await expect(page.locator(`${toolbar} [data-trix-attribute=italic]`)).toHaveClass(/trix-active/)
  await page.keyboard.type('abc')
  await converge(page)
  expect(await html(page, 1)).toContain('SSRRQQ<em>abc</em>Hello')
  // and bold switched off inside bold text
  const bold = (await text(page, 0)).indexOf('world') + 2
  await caret(page, 0, bold)
  await page.locator(`${toolbar} [data-trix-attribute=bold]`).click()
  await remote(`t.insert(0, 'TT')`)
  await expect.poll(() => text(page, 0)).toContain('TTSS')
  await page.keyboard.type('def')
  await converge(page)
  expect(await html(page, 1)).toContain('<strong>wo</strong>def<strong>rld</strong>')
  expect(page.debugFailures).toEqual([])
})

test('trix: a caption being typed is kept when someone types before the attachment or changes it', async ({ page }) => {
  await open(page)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await caret(page, 0, 3)
  await page.evaluate(() => window.ytDemo.peers[0].editor.insertAttachment(new window.Trix.Attachment({ url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', contentType: 'image/gif', filename: 'a.gif', filesize: 35, width: 30, height: 30 })))
  await converge(page)
  // A selects the attachment and types in its caption field
  await page.locator('trix-editor').first().locator('figure').click()
  await page.evaluate(() => window.ytDemo.peers[0].element.querySelector('textarea').focus())
  await page.keyboard.type('my caption')
  // B types before the attachment (in Safari the field then no longer got the keys)
  await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').insert(0, 'QQ'))
  await page.waitForTimeout(300)
  await page.keyboard.type(' more')
  // B changes the attachment itself, as an upload that finishes does: A keeps the attachment it is editing
  const id = await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getAttachments()[0].id)
  await page.evaluate(() => window.ytDemo.peers[1].editor.getDocument().getAttachments()[0].setAttributes({ href: 'https://example.com/x' }))
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getAttachments()[0].id)).toBe(id)
  expect(await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getAttachments()[0].getAttribute('href'))).toBe('https://example.com/x')
  // and where the caret was in the field, it still is
  for (let k = 0; k < 15; k++) await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('>')
  await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').insert(0, 'RR'))
  await page.waitForTimeout(300)
  await page.keyboard.type('> ')
  for (let k = 0; k < 15; k++) await page.keyboard.press('ArrowRight')
  await page.keyboard.type(' end')
  await page.keyboard.press('Enter')
  await converge(page)
  const embeds = await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').toDelta().filter((d) => typeof d.insert !== 'string'))
  expect(embeds).toHaveLength(1)
  expect(embeds[0].attributes.caption).toBe('>> my caption more end')
  expect(embeds[0].insert.attachment.href).toBe('https://example.com/x')
  expect(await text(page, 1)).toContain('RRQQHel')
  expect(errors).toEqual([])
  expect(page.debugFailures).toEqual([])
})

test('trix: a selection made backwards with Shift and the arrow keys goes on backwards after someone else\'s change', async ({ page }) => {
  await open(page)
  await caret(page, 0, 10)
  for (let k = 0; k < 3; k++) await page.keyboard.press('Shift+ArrowLeft')
  const selected = () => page.evaluate(() => window.getSelection().toString())
  expect(await selected()).toBe('orl')
  // (the change is drawn by both editors of this page: the one the selection is in, and the other, which leaves the page's selection as it found it)
  await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').insert(0, 'QQ'))
  await expect.poll(() => text(page, 0)).toContain('QQHello')
  expect(await selected()).toBe('orl')
  expect(await page.evaluate(() => { const s = window.getSelection(); const r = document.createRange(); r.setStart(s.focusNode, s.focusOffset); r.setEnd(s.anchorNode, s.anchorOffset); return !r.collapsed })).toBe(true)
  await page.keyboard.press('Shift+ArrowLeft')
  expect(await selected()).toBe('worl')
  await page.keyboard.type('X')
  await converge(page)
  expect(await text(page, 1)).toContain('QQHello Xd. Edit')
})

// A selection made forwards with the keys has a direction as well: the
// next Shift and left arrow gives up its last letter. Put back as a bare
// range it had none, and on a Mac that key then took in a letter before
// the selection (Chromium and Safari), and what was typed next replaced it.
for (const how of ['forwards', 'backwards']) {
  test(`trix: a selection made ${how} with Shift and the arrow keys gets shorter by the other arrow after someone else's change`, async ({ page }) => {
    await open(page)
    await caret(page, 0, how === 'forwards' ? 7 : 10)
    for (let k = 0; k < 3; k++) await page.keyboard.press(how === 'forwards' ? 'Shift+ArrowRight' : 'Shift+ArrowLeft')
    const selected = () => page.evaluate(() => window.getSelection().toString())
    expect(await selected()).toBe('orl')
    await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').insert(0, 'QQ'))
    await expect.poll(() => text(page, 0)).toContain('QQHello')
    expect(await selected()).toBe('orl')
    await page.keyboard.press(how === 'forwards' ? 'Shift+ArrowLeft' : 'Shift+ArrowRight')
    expect(await selected()).toBe(how === 'forwards' ? 'or' : 'rl')
    await page.keyboard.type('X')
    await converge(page)
    expect(await text(page, 1)).toContain(how === 'forwards' ? 'QQHello wXld. Edit' : 'QQHello woXd. Edit')
  })
}

test('trix: a selection dragged backwards with the mouse takes in a letter at its end at Shift and the right arrow after someone else\'s change, as without it', async ({ page }) => {
  // (on a Mac it has no direction, and put back from its end to its start the key took a letter off its start)
  await open(page)
  const results = []
  for (const timed of [false, true]) {
    await page.evaluate(async () => {
      const [a] = window.ytDemo.peers
      a.element.focus()
      a.editor.loadHTML('<div>Alpha beta gamma delta epsilon zeta</div><div>remote part word</div>')
      window.ytDemo.syncAll()
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    const point = (word) => page.evaluate((word) => { const editor = window.ytDemo.peers[0].editor; const r = editor.getClientRectAtPosition(editor.getDocument().toString().indexOf(word) + 2); return { x: r.left, y: r.top + r.height / 2 } }, word)
    const from = await point('epsilon')
    const to = await point('gamma')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, to.y, { steps: 3 })
    await page.mouse.move(to.x, to.y, { steps: 3 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    if (timed) {
      await page.evaluate(() => { const y = window.ytDemo.peers[1].doc.getText('trix'); const at = y.toString().indexOf('remote pa') + 9; y.insert(at, 'RR'); window.ytDemo.syncAll(); y.delete(at, 2); window.ytDemo.syncAll() })
      await page.waitForTimeout(80)
    }
    const trail = []
    for (const key of ['Shift+ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowDown']) {
      await page.keyboard.press(key)
      await page.waitForTimeout(80)
      trail.push(await page.evaluate(() => JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange())))
    }
    results.push(trail.join(' '))
  }
  expect(results[1]).toBe(results[0])
})

// (The end of a line in a paragraph that goes on in the next line is the
// same place in the text as the start of that line, and the browser knows
// which of the two the caret is at. Put back by a script it was at the
// start of the next line.)
// (CLICK: a click to the right of the first line's last word)
for (const keys of [['END', 'END'], ['END', 'ArrowDown'], ['END', 'Shift+HOME'], ['END', 'ArrowUp'], ['END', 'ArrowLeft', 'ArrowRight'], ['ArrowDown', 'END', 'ArrowDown', 'x'], ['CLICK', 'END'], ['CLICK', 'ArrowDown'], ['CLICK', 'Shift+HOME']]) {
  test(`trix: the caret at the end of a line of a long paragraph is still at that line's end after someone else's change (${keys.join(', ')})`, async ({ page }) => {
    const mac = process.platform === 'darwin'
    await open(page)
    const results = []
    for (const timed of [false, true]) {
      await page.evaluate(async () => {
        const [a] = window.ytDemo.peers
        a.element.focus()
        a.editor.loadHTML('<div>one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour twentyfive twentysix twentyseven twentyeight twentynine thirty thirtyone thirtytwo thirtythree</div><div>remote part word</div>')
        window.ytDemo.syncAll()
        await new Promise((resolve) => setTimeout(resolve, 60))
        a.editor.setSelectedRange([5, 5])
        await new Promise((resolve) => setTimeout(resolve, 100))
      })
      const trail = []
      for (let k = 0; k < keys.length; k++) {
        if (timed && k === keys.length - 1) {
          await page.evaluate(() => { const y = window.ytDemo.peers[1].doc.getText('trix'); const at = y.toString().indexOf('remote pa') + 9; y.insert(at, 'RR'); window.ytDemo.syncAll(); y.delete(at, 2); window.ytDemo.syncAll() })
          await page.waitForTimeout(80)
        }
        if (keys[k] === 'CLICK') {
          const box = await page.evaluate(() => { const el = window.ytDemo.peers[0].element; const first = window.ytDemo.peers[0].editor.getClientRectAtPosition(5); const b = el.getBoundingClientRect(); return { x: b.right - 6, y: first.top + first.height / 2 } })
          await page.mouse.click(box.x, box.y)
          await page.waitForTimeout(300)
        } else await page.keyboard.press(keys[k].replace('END', mac ? 'Meta+ArrowRight' : 'End').replace('HOME', mac ? 'Meta+ArrowLeft' : 'Home'))
        await page.waitForTimeout(80)
        trail.push(await page.evaluate(() => JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange())))
      }
      await page.keyboard.type('Z')
      await page.waitForTimeout(80)
      trail.push(await page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().toString().indexOf('Z')))
      results.push(trail.join(' '))
    }
    // (the caret has moved from where it was put at the start)
    expect(results[0].startsWith('[5,5]')).toBe(false)
    expect(results[1]).toBe(results[0])
  })
}

for (const side of ['left', 'right']) {
  test(`trix: a caret inside the mark Trix puts ${side} of an attachment is still inside it after someone else's change`, async ({ page }) => {
    // (the keys leave it there, and in Firefox the next word-left depends on it)
    await open(page)
    await caret(page, 0, 5)
    await page.evaluate(() => window.ytDemo.peers[0].editor.insertAttachment(new window.Trix.Attachment({ content: '<b>@m</b>', contentType: 'mention' })))
    await converge(page)
    const where = () => page.evaluate(() => { const s = window.getSelection(); const el = s.anchorNode && s.anchorNode.parentElement; return [el && el.getAttribute('data-trix-cursor-target'), s.anchorOffset, JSON.stringify(window.ytDemo.peers[0].editor.getSelectedRange())].join(' ') })
    await page.evaluate((side) => { const mark = window.ytDemo.peers[0].element.querySelector(`[data-trix-cursor-target=${side}]`); window.getSelection().collapse(mark.firstChild, 1) }, side)
    await page.waitForTimeout(100)
    const was = await where()
    expect(was.split(' ')[0]).toBe(side)
    await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').insert(window.ytDemo.peers[1].doc.getText('trix').length - 1, 'QQ'))
    await expect.poll(() => text(page, 0)).toContain('QQ')
    expect(await where()).toBe(was)
  })
}

for (const boxed of [false, true]) {
  test(`trix: what a reader far down a long document is looking at stays in place when someone adds lines above (${boxed ? 'the editor scrolls' : 'the page scrolls'})`, async ({ page }) => {
    await open(page)
    await page.evaluate((boxed) => {
      const p = window.ytDemo.peers[0]
      p.editor.loadHTML(Array.from({ length: 120 }, (_, i) => `<div>Paragraph ${i} of the long document</div>`).join(''))
      if (boxed) { p.element.style.maxHeight = '300px'; p.element.style.overflowY = 'auto' }
      // (one editor on the page: two that show the same change would each scroll the page for it)
      window.ytDemo.peers[1].element.closest('.peer').style.display = 'none'
    }, boxed)
    await expect.poll(() => text(page, 1)).toContain('Paragraph 119')
    const paragraph = (n) => page.locator('trix-editor').first().locator('div', { hasText: new RegExp(`^Paragraph ${n} `) })
    const top = async (n) => Math.round((await paragraph(n).boundingBox()).y)
    const remote = (fn) => page.evaluate(`(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); ${fn} })()`)
    await paragraph(80).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(200)
    // reading: lines added at the top, one taken away, and a paragraph above that grows
    let before = await top(80)
    await remote(`for (let k = 0; k < 10; k++) t.insert(0, 'new line ' + k + '\\n', { blockBreak: true })`)
    await expect.poll(() => text(page, 0)).toContain('new line 9')
    expect(Math.abs(await top(80) - before)).toBeLessThanOrEqual(2)
    await remote(`t.delete(0, 'new line 9\\n'.length); t.insert(t.toString().indexOf('Paragraph 3 '), 'A much longer text. '.repeat(40))`)
    await expect.poll(() => text(page, 0)).toContain('A much longer text.')
    expect(Math.abs(await top(80) - before)).toBeLessThanOrEqual(2)
    // typing there: the line being typed in stays under the user's eyes
    // (Firefox puts the caret of the click that gives a Trix editor the focus at the start of the document, bound or not, so click again)
    await paragraph(80).click()
    await paragraph(80).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await paragraph(80).click()
    await page.keyboard.type('x')
    expect(await text(page, 0)).toMatch(/Paragraph 80 [^\n]*x[^\n]*\nParagraph 81/)
    before = await top(80)
    await remote(`for (let k = 0; k < 10; k++) t.insert(0, 'more ' + k + '\\n', { blockBreak: true })`)
    await expect.poll(() => text(page, 0)).toContain('more 9')
    expect(Math.abs(await top(80) - before)).toBeLessThanOrEqual(2)
    await page.keyboard.type('y')
    expect(Math.abs(await top(80) - before)).toBeLessThanOrEqual(2)
    // and the line itself changed by someone else, with lines added above in the same change
    const below = await top(81)
    await remote(`t.doc.transact(() => { t.insert(t.toString().indexOf('Paragraph 80 '), 'Changed '); t.insert(0, 'last\\n', { blockBreak: true }) })`)
    await expect.poll(() => text(page, 0)).toContain('Changed ')
    expect(Math.abs(await top(81) - below)).toBeLessThanOrEqual(2)
    await converge(page)
    // at the start of the document nothing is scrolled: the new lines are what the user sees
    await page.evaluate((boxed) => { if (boxed) window.ytDemo.peers[0].element.scrollTop = 0; else window.scrollTo(0, 0) }, boxed)
    const scrolled = () => page.evaluate(() => [window.scrollY, window.ytDemo.peers[0].element.scrollTop])
    const was = await scrolled()
    await remote(`t.insert(0, 'first\\n', { blockBreak: true })`)
    await expect.poll(() => text(page, 0)).toContain('first\n')
    expect(await scrolled()).toEqual(was)
  })
}

test('trix: an attachment the user has clicked stays selected through other people\'s changes', async ({ page }) => {
  await open(page)
  await caret(page, 0, 3)
  await page.evaluate(() => window.ytDemo.peers[0].editor.insertAttachment(new window.Trix.Attachment({ url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', contentType: 'image/gif', filename: 'a.gif', filesize: 35, width: 60, height: 60 })))
  await converge(page)
  const figure = page.locator('trix-editor').first().locator('figure')
  const state = () => page.evaluate(() => { const ed = window.ytDemo.peers[0].editor; return [!!ed.composition.editingAttachment, ed.getSelectedRange()] })
  await figure.locator('img').click()
  await expect.poll(() => state()).toEqual([true, [3, 4]])
  // someone types before it, then changes the attachment itself: both show, and it is still selected, with its controls
  await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').insert(0, 'QQ'))
  await expect.poll(() => html(page, 0)).toContain('QQHel')
  expect(await state()).toEqual([true, [5, 6]])
  await page.evaluate(() => window.ytDemo.peers[1].editor.getDocument().getAttachments()[0].setAttributes({ href: 'https://example.com/x' }))
  await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getAttachments()[0].getAttribute('href'))).toBe('https://example.com/x')
  expect(await state()).toEqual([true, [5, 6]])
  await expect(figure.locator('.attachment__toolbar')).toHaveCount(1)
  // a run of keys from someone, one change each: the screen shows them in order
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); for (const ch of 'Remote. ') t.insert(t.toString().indexOf('QQ'), ch) })
  await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].element.textContent)).toContain('Remote. QQHel')
  expect((await state())[0]).toBe(true)
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); t.delete(t.toString().indexOf('Remote. '), 8) })
  await expect.poll(() => state()).toEqual([true, [5, 6]])
  // so the user gets to its caption field
  await page.evaluate(() => window.ytDemo.peers[0].element.querySelector('textarea').focus())
  await page.keyboard.type('cap')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').toDelta().filter((d) => typeof d.insert !== 'string').map((d) => d.attributes.caption))).toEqual(['cap'])
  // and Backspace takes out the attachment that is selected, not something else
  await figure.locator('img').click()
  await expect.poll(() => state()).toEqual([true, [5, 6]])
  await page.evaluate(() => window.ytDemo.peers[1].doc.getText('trix').insert(0, 'RR'))
  await expect.poll(() => html(page, 0)).toContain('RRQQHel')
  await page.keyboard.press('Backspace')
  await converge(page)
  expect(await text(page, 1)).toBe('RRQQHello world. Edit me in either editor.\nSecond paragraph.\n')
  // someone deletes the attachment while it is selected: nothing is left selected, and nothing breaks
  await page.evaluate(() => window.ytDemo.peers[0].editor.undo())
  await converge(page)
  await figure.locator('img').click()
  await expect.poll(() => state().then((s) => s[0])).toBe(true)
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); t.delete(t.toString().length - t.toDelta().reduce((n, d) => n, 0) >= 0 ? t.toDelta().reduce((n, d) => (typeof d.insert === 'string' ? (n.found ? n : { at: n.at + d.insert.length, found: false }) : { at: n.at, found: true }), { at: 0, found: false }).at : 0, 1) })
  await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].editor.getDocument().getAttachments().length)).toBe(0)
  expect((await state())[0]).toBe(false)
  await page.keyboard.type('z')
  await converge(page)
  expect(page.debugFailures).toEqual([])
})

test('trix: an item far down a long list stays in place when lines are added above the list or inside it', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    window.ytDemo.peers[0].editor.loadHTML('<div>Intro</div><ul>' + Array.from({ length: 150 }, (_, i) => `<li>Item ${i} of the list</li>`).join('') + '</ul><div>Outro</div>')
    window.ytDemo.peers[1].element.closest('.peer').style.display = 'none'
  })
  await expect.poll(() => text(page, 1)).toContain('Item 149')
  const item = (n) => page.locator('trix-editor').first().locator('li', { hasText: new RegExp(`^Item ${n} `) })
  const top = async (n) => Math.round((await item(n).boundingBox()).y)
  await item(100).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(200)
  const before = await top(100)
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); for (let k = 0; k < 5; k++) t.insert(0, 'new ' + k + '\n', { blockBreak: true }) })
  await expect.poll(() => text(page, 0)).toContain('new 4')
  expect(Math.abs(await top(100) - before)).toBeLessThanOrEqual(2)
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); const at = t.toString().indexOf('Item 3 '); for (let k = 0; k < 5; k++) t.insert(at, 'extra ' + k + '\n', { blockBreak: true, block: ['bulletList', 'bullet'] }) })
  await expect.poll(() => text(page, 0)).toContain('extra 4')
  expect(Math.abs(await top(100) - before)).toBeLessThanOrEqual(2)
  // and items taken away above
  await page.evaluate(() => { const t = window.ytDemo.peers[1].doc.getText('trix'); const s = t.toString(); t.delete(s.indexOf('Item 10 '), s.indexOf('Item 20 ') - s.indexOf('Item 10 ')) })
  await expect.poll(() => text(page, 0)).not.toContain('Item 15 ')
  expect(Math.abs(await top(100) - before)).toBeLessThanOrEqual(2)
  await converge(page)
})

test('trix: undoing an attachment attribute change gives every editor the old attachment', async ({ page }) => {
  await open(page)
  await caret(page, 0, 'end')
  await page.evaluate(() => {
    const p = window.ytDemo.peers[0]
    window.att = new window.Trix.Attachment({ content: '<span class="mention">@carol</span>', contentType: 'mention' })
    p.editor.insertAttachment(window.att)
    p.binding.undoManager.stopCapturing()
  })
  await converge(page)
  // changed in place, as a link applied over the attachment does
  await page.evaluate(() => window.att.setAttributes({ href: 'https://example.com/carol' }))
  await converge(page)
  expect(await docJSON(page, 1)).toContain('example.com/carol')
  await page.evaluate(() => window.ytDemo.peers[0].editor.undo())
  await converge(page)
  expect(await docJSON(page, 0)).not.toContain('example.com/carol')
  expect(await docJSON(page, 0)).toContain('@carol')
  await page.evaluate(() => window.ytDemo.peers[0].editor.redo())
  await converge(page)
  expect(await docJSON(page, 0)).toContain('example.com/carol')
})

test('trix: a selected attachment does not hold remote changes back', async ({ page }) => {
  await open(page)
  await caret(page, 0, 5)
  await page.evaluate(() => window.ytDemo.peers[0].editor.insertAttachment(new window.Trix.Attachment({ content: '<b>@m</b>', contentType: 'mention' })))
  // Backspace after an attachment selects it; Trix then stops redrawing
  await page.keyboard.press('Backspace')
  expect(await page.evaluate(() => !!window.ytDemo.peers[0].editor.composition.editingAttachment)).toBe(true)
  await caret(page, 1, 0)
  await page.keyboard.type('Remote. ')
  await converge(page)
  // on screen, not only in the document
  await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].element.textContent)).toContain('Remote. Hello')
})

test('trix: applying remote changes does not echo updates', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    window.echo = 0
    const b = window.ytDemo.peers[1]
    b.doc.on('update', (u, origin) => { if (origin !== 'remote') window.echo++ })
  })
  await caret(page, 0, 'end')
  await page.keyboard.type(' no echo')
  await page.locator('#alice').locator('xpath=..').locator('[data-trix-attribute="quote"]').click()
  await converge(page)
  expect(await page.evaluate(() => window.echo)).toBe(0)
})

for (const seed0 of (process.env.FUZZ_SEEDS || '7').split(',').map(Number)) test(`trix: random command fuzz converges (seed ${seed0})`, async ({ page }) => {
  await open(page)
  await page.fill('#delay', process.env.FUZZ_DELAY || '15')
  const ops = ['type', 'type', 'type', 'enter', 'bold', 'backspace', 'bullet', 'heading', 'quote', ...(process.env.FUZZ_NO_UNDO ? [] : ['undo'])]
  let seed = seed0
  const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
  for (let k = 0; k < Number(process.env.FUZZ_OPS || 40); k++) {
    const peer = rand(2)
    const len = await page.evaluate((i) => window.ytDemo.peers[i].editor.getDocument().getLength(), peer)
    await caret(page, peer, rand(len))
    const op = ops[rand(ops.length)]
    if (op === 'type') await page.keyboard.type(['x', 'yy', 'zz z'][rand(3)])
    else if (op === 'enter') await page.keyboard.press('Enter')
    else if (op === 'backspace') await page.keyboard.press('Backspace')
    else if (op === 'bold') {
      await page.keyboard.press('Shift+ArrowLeft')
      await page.evaluate((i) => { const ed = window.ytDemo.peers[i].editor; ed.attributeIsActive('bold') ? ed.deactivateAttribute('bold') : ed.activateAttribute('bold') }, peer)
    }
    else if (op === 'undo') await page.keyboard.press(`${mod}+z`)
    else {
      await page.evaluate(({ i, name }) => {
        const ed = window.ytDemo.peers[i].editor
        if (ed.attributeIsActive(name)) ed.deactivateAttribute(name)
        else if (ed.canActivateAttribute(name)) ed.activateAttribute(name)
      }, { i: peer, name: op === 'heading' ? 'heading1' : op })
    }
  }
  await converge(page)
})

test('trix: an undo that throws in Yjs leaves the editor matching Y', async ({ page }) => {
  await open(page)
  await caret(page, 0, 'end')
  await page.keyboard.type(' typed')
  // Stand-in for yjs/yjs#809: change Y as the undo manager, then throw.
  const escaped = await page.evaluate(() => {
    const { binding, doc, editor } = window.ytDemo.peers[0]
    const um = binding.undoManager
    um.undo = () => {
      doc.transact(() => { doc.getText('trix').delete(0, 6) }, um)
      throw new Error('simulated Yjs failure')
    }
    try { editor.undo() } catch (e) { return e.message }
    return null
  })
  expect(escaped).toBe(null)
  const out = await converge(page)
  expect(out.startsWith('world.')).toBe(true)
})

// Yjs groups undo by time alone: everything within half a second of the
// change before it is one step. Trix makes a step of each kind of change.
test('trix: undo steps end where Trix\'s own would, however fast the user is', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'Firefox does not hand a paste event made by a script to Trix')
  await open(page)
  await caret(page, 0, 'end')
  await page.keyboard.type(' abc')
  await page.evaluate(() => { const el = window.ytDemo.peers[0].element; const d = new DataTransfer(); d.setData('text/plain', 'pasted'); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) })
  await page.waitForTimeout(50)
  await page.keyboard.type('def')
  expect(await converge(page)).toContain(' abcpasteddef')
  // undo until there is nothing left to undo, and look at each state on the way
  const states = []
  for (let n = 0; n < 12 && await page.evaluate(() => window.ytDemo.peers[0].editor.canUndo()); n++) {
    await page.keyboard.press(`${mod}+z`)
    states.push(await converge(page))
  }
  // what was typed after the paste, the paste, and what was typed before it are taken back one at a time
  expect(states.some((s) => s.includes(' abcpasted') && !s.includes('def'))).toBe(true)
  expect(states.some((s) => s.includes(' abc') && !s.includes('pasted'))).toBe(true)
  expect(states[states.length - 1]).toBe('Hello world. Edit me in either editor.\nSecond paragraph.\n')
})

test('trix: a block break selected with Shift and the right arrow is still selected after someone else\'s change', async ({ page }) => {
  // (Chromium's Trix calls that selection a caret, though the next key replaces the break)
  test.skip(!!test.info().project.metadata?.trix, 'Trix 2.1.15 keeps the break when a key is typed over a selection it knows of')
  await open(page)
  await caret(page, 0, 38)
  await page.keyboard.press('Shift+ArrowRight')
  for (const phase of [0, 1]) {
    await page.evaluate((phase) => { const p = window.ytDemo.peers[1]; const t = p.doc.getText('trix'); p.doc.transact(() => { if (phase === 0) t.insert(3, 'Q', {}); else t.delete(3, 1) }, 'elsewhere') }, phase)
    await page.waitForTimeout(80)
  }
  await page.keyboard.type('b')
  await converge(page)
  expect(await text(page, 1)).toBe('Hello world. Edit me in either editor.bSecond paragraph.\n')
})

test('trix: a selection the user has just left with an arrow key is not put back by someone else\'s change', async ({ page }) => {
  // (Trix hears of the move a moment after the key. A change that arrived in
  // between was drawn with the selection Trix still knew of, and the next key
  // typed replaced the words: tests/two.spec.js, TWO_SEEDS=4.)
  await open(page)
  await caret(page, 0, 13)
  for (let k = 0; k < 4; k++) await page.keyboard.press('Shift+ArrowRight')
  await page.waitForTimeout(100)
  // the caret moves as the right arrow moves it, and the change comes before the page has said so
  await page.evaluate(() => {
    window.getSelection().collapseToEnd()
    const [mine, other] = window.ytDemo.peers
    const Y = window.ytDemo.Y
    other.doc.transact(() => other.doc.getText('trix').insert(3, 'Q', {}), 'elsewhere')
    Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(other.doc), 'the network')
  })
  await page.waitForTimeout(100)
  await page.keyboard.type('b')
  await converge(page)
  expect(await text(page, 1)).toBe('HelQlo world. Editb me in either editor.\nSecond paragraph.\n')
})

test('trix: a selection made up to an empty last block still takes its break away after someone else\'s change', async ({ page, context }) => {
  // (Trix's range stops at the end of the block before, though the page has the break selected and the next key takes it away)
  test.skip(!!test.info().project.metadata?.trix, 'Trix 2.1.15 keeps the break when a key is typed over a selection it knows of')
  // The same keys in a page without the binding say what should come of it.
  const alone = await context.newPage()
  const got = []
  for (const p of [alone, page]) {
    await p.bringToFront()
    await open(p)
    if (p === alone) await p.evaluate(() => window.ytDemo.peers.forEach((peer) => peer.binding.destroy()))
    await caret(p, 0, 'end')
    await p.evaluate(() => window.ytDemo.peers[0].editor.activateAttribute('quote'))
    await p.keyboard.type('q', { delay: 40 })
    for (const key of ['Enter', 'Enter']) { await p.keyboard.press(key); await p.waitForTimeout(60) }
    // (from the very start of the last block's element back into the first paragraph, as Shift and End leave it on a Mac)
    await p.evaluate(() => {
      const el = window.ytDemo.peers[0].element
      const last = el.lastElementChild
      const walker = document.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */)
      let node
      while ((node = walker.nextNode()) && !node.data.includes('Edit me')) { /* the first paragraph's plain text */ }
      getSelection().setBaseAndExtent(last, 0, node, node.data.length - 1)
    })
    await p.waitForTimeout(100)
    if (p === page) {
      for (const phase of [0, 1]) {
        await p.evaluate((phase) => { const peer = window.ytDemo.peers[1]; const t = peer.doc.getText('trix'); peer.doc.transact(() => { if (phase === 0) t.insert(3, 'Q', {}); else t.delete(3, 1) }, 'elsewhere') }, phase)
        await p.waitForTimeout(80)
      }
    }
    await p.keyboard.type('b')
    await p.waitForTimeout(150)
    got.push(await text(p, 0))
  }
  await converge(page)
  expect(got[1]).toBe(got[0])
  expect(got[0]).toContain('editorb')
})

test('trix: a key typed after a space at a line break goes after the space when someone else\'s change drew the block again', async ({ page }) => {
  // (Trix draws that space plain, where the browser had a non-breaking one, and Chromium then types before it)
  await open(page)
  await caret(page, 0, 3)
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('ArrowLeft')
  const elsewhere = async () => {
    for (const phase of [0, 1]) {
      await page.evaluate((phase) => { const p = window.ytDemo.peers[1]; const t = p.doc.getText('trix'); p.doc.transact(() => t.format(30, 2, { italic: phase === 0 ? true : null }), 'elsewhere') }, phase)
      await page.waitForTimeout(80)
    }
  }
  await page.keyboard.type('b ', { delay: 40 })
  await elsewhere()
  await page.keyboard.type('c', { delay: 40 })
  await converge(page)
  expect((await text(page, 1)).slice(0, 10)).toBe('Helb c\nlo ')
})

test('trix: the caret left in the editor is still there when the user comes back with the keyboard after someone else\'s change', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'Safari puts the caret at the start when the editor is focused again, with the binding or without')
  await open(page)
  await caret(page, 0, 10)
  // (to a button of the page: the page's selection stays in the editor)
  await page.keyboard.press('Shift+Tab')
  expect(await page.evaluate(() => document.activeElement !== window.ytDemo.peers[0].element)).toBe(true)
  for (const phase of [0, 1]) {
    await page.evaluate((phase) => { const p = window.ytDemo.peers[1]; const t = p.doc.getText('trix'); p.doc.transact(() => { if (phase === 0) t.insert(3, 'ZZ', {}); else t.delete(3, 1) }, 'elsewhere') }, phase)
    await page.waitForTimeout(80)
  }
  // (and the keyboard is still where the user took it)
  expect(await page.evaluate(() => document.activeElement !== window.ytDemo.peers[0].element)).toBe(true)
  await page.evaluate(() => window.ytDemo.peers[0].element.focus())
  await page.keyboard.type('X')
  await converge(page)
  expect((await text(page, 1)).slice(0, 14)).toBe('HelZlo worlXd.')
})

test('trix: undo still works after something threw while Yjs was finishing a step', async ({ page }) => {
  // (Yjs keeps a note of the step it is undoing, and with the note left standing every later undo does nothing)
  await open(page)
  await caret(page, 0, 'end')
  // (each put in at once: typed letter by letter on a slow machine, a word can be more than one step)
  await page.evaluate(() => window.ytDemo.peers[0].editor.insertString(' one'))
  await page.waitForTimeout(700)
  await page.evaluate(() => window.ytDemo.peers[0].editor.insertString(' two'))
  await page.waitForTimeout(700)
  await page.evaluate(() => {
    const { binding, editor } = window.ytDemo.peers[0]
    const once = () => { binding.undoManager.off('stack-item-popped', once); throw new Error('a listener of the app that throws') }
    binding.undoManager.on('stack-item-popped', once)
    try { editor.undo() } catch (e) {}
  })
  expect(await converge(page)).not.toContain(' two')
  await page.evaluate(() => window.ytDemo.peers[0].editor.undo())
  expect(await converge(page)).not.toContain(' one')
})

// What someone else types right at the edges of a selection is theirs, not
// part of what the user selected: taken in at the start, it went with the
// user's next Backspace and with what they typed over the selection.
for (const how of ['forwards', 'backwards']) {
  test(`trix: text someone else types right before and right after a selection made ${how} stays out of it`, async ({ page }) => {
    await open(page)
    await caret(page, 0, how === 'forwards' ? 6 : 11)
    for (let k = 0; k < 5; k++) await page.keyboard.press(how === 'forwards' ? 'Shift+ArrowRight' : 'Shift+ArrowLeft')
    await expect.poll(() => page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())).toEqual([6, 11])
    await page.evaluate(() => { const p = window.ytDemo.peers[1]; const t = p.doc.getText('trix'); p.doc.transact(() => { t.insert(6, 'X'); t.insert(12, 'Y') }, 'a peer') })
    await expect.poll(() => text(page, 0)).toContain('Hello XworldY.')
    expect(await page.evaluate(() => window.ytDemo.peers[0].editor.getSelectedRange())).toEqual([7, 12])
    // (and the others are shown the same selection)
    await expect.poll(() => page.evaluate(() => { const p = window.ytDemo.peers[0]; const c = p.binding.awareness.getLocalState().cursor; const Y = window.ytDemo.Y; return c ? [c.anchor, c.head].map((rel) => Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(rel), p.doc).index).sort((a, b) => a - b) : null })).toEqual([7, 12])
    await page.keyboard.type('Z')
    expect(await converge(page)).toContain('Hello XZY. Edit')
    expect(page.debugFailures).toEqual([])
  })
}

test('trix: formats an app adds to Trix\'s configuration are shared like the others', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    window.Trix.config.textAttributes.underline = { tagName: 'u', inheritable: true, parser: (el) => el.tagName === 'U' }
    window.Trix.config.textAttributes.color = { styleProperty: 'color', inheritable: true }
    window.Trix.config.blockAttributes.heading2 = { tagName: 'h2', terminal: true, breakOnReturn: true, group: false }
    const { editor, element } = window.ytDemo.peers[0]
    element.focus()
    editor.setSelectedRange([0, 5]); editor.activateAttribute('underline')
    editor.setSelectedRange([6, 11]); editor.activateAttribute('color', 'rgb(255, 0, 0)')
    editor.setSelectedRange([45, 45]); editor.activateAttribute('heading2')
  })
  await converge(page)
  // the other person types inside each
  await caret(page, 1, 2); await page.keyboard.type('X')
  await caret(page, 1, 9); await page.keyboard.type('Y')
  await caret(page, 1, 50); await page.keyboard.type('Z')
  await converge(page)
  for (const i of [0, 1]) expect((await html(page, i)).replace(/<!--.*?-->/g, '')).toBe('<div><u>HeXllo</u> <strong style="color: rgb(255, 0, 0);">woYrld</strong>. Edit me in either editor.</div><h2>Second paZragraph.</h2>')
  expect(await consistent(page)).toEqual([true, true])
  expect(page.debugFailures).toEqual([])
})

// Trix takes the page's selection away whenever it draws, also when the
// selection is not in its editor. The binding put it back, which was enough
// for a selection that was there, but one being made with the mouse began
// anew at the pointer and came out as a caret (Chromium).
for (const where of ['the other editor', 'the page beside the editors']) {
  test(`trix: a selection being made with the mouse in ${where} is not broken by a change drawn in this editor`, async ({ page }) => {
    await open(page)
    const points = await page.evaluate((where) => {
      const [a] = window.ytDemo.peers
      a.editor.loadHTML('<div>Hello brave world</div><div>last end</div>')
      window.ytDemo.syncAll()
      // (in Firefox a selection dragged in a Trix editor that has not had the focus begins at the top, with Trix alone too)
      a.element.focus()
      let from, to
      if (where === 'the other editor') {
        from = a.editor.getClientRectAtPosition(7)
        to = a.editor.getClientRectAtPosition(11)
      } else {
        const p = document.createElement('p')
        p.id = 'beside'
        p.textContent = 'Some words of the page itself'
        document.body.insertBefore(p, document.body.firstChild)
        const range = document.createRange()
        range.setStart(p.firstChild, 5); range.setEnd(p.firstChild, 5)
        from = range.getBoundingClientRect()
        range.setStart(p.firstChild, 10); range.setEnd(p.firstChild, 10)
        to = range.getBoundingClientRect()
      }
      return [from, to].map((r) => ({ x: r.left, y: r.top + r.height / 2 }))
    }, where)
    await page.mouse.move(points[0].x, points[0].y)
    await page.mouse.down()
    // someone's change, before the mouse has moved, drawn in the second editor (and held back in the first while the button is down there)
    await page.evaluate(() => {
      const b = window.ytDemo.peers[1]
      const y = b.doc.getText('trix')
      b.doc.transact(() => y.insert(y.toString().indexOf('end'), 'RR'), 'a peer')
    })
    await expect.poll(() => text(page, 1)).toContain('RRend')
    await page.mouse.move((points[0].x + points[1].x) / 2, points[0].y, { steps: 2 })
    await page.mouse.move(points[1].x, points[1].y, { steps: 2 })
    await page.mouse.up()
    expect(await page.evaluate(() => window.getSelection().toString())).toBe(where === 'the other editor' ? 'rave' : 'words')
    await converge(page)
  })
}
