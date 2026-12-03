// A change from someone else in the task right after a cut or a paste:
// between the event and anything an editor might do about it a moment
// later. (Trix does it all at once; an editor that does not gets the place
// wrong.)
import { test, expect } from '@playwright/test'
import { open, converge, consistent, rendered, text } from './helpers.js'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
for (const action of ['cut', 'paste plain', 'paste html', 'paste real']) for (const what of ['nothing', 'heading', 'bold', 'types before', 'types at caret']) {
  test(`trix: ${action} with a change from someone else (${what}) in the instant after it`, async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'the clipboard answers to the keys in Chromium only')
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await open(page)
    await page.evaluate(() => { const { editor, element } = window.ytDemo.peers[0]; element.focus(); editor.loadHTML('<div>Hello brave world of text</div><div>Second paragraph here</div>') })
    await converge(page)
    await page.evaluate(() => navigator.clipboard.writeText('PASTED'))
    await page.evaluate(({ action, what }) => {
      const { editor, element } = window.ytDemo.peers[0]
      const remote = () => {
        const p = window.ytDemo.peers[1]; const y = p.doc.getText('trix'); const u = y.toString()
        p.doc.transact(() => {
          if (what === 'heading') y.format(u.lastIndexOf('\n'), 1, { block: ['heading1'] })
          if (what === 'bold') y.format(u.indexOf('Second') + 3, 9, { bold: true })
          if (what === 'types before') y.insert(u.indexOf('Second'), 'AAA')
          if (what === 'types at caret') y.insert(u.indexOf('Second') + 6, 'AAA')
        }, 'a peer')
        window.ytDemo.syncAll()
      }
      const at = editor.getDocument().toString().indexOf('Second')
      if (action === 'cut') editor.setSelectedRange([at, at + 6]); else editor.setSelectedRange([at + 6, at + 6])
      for (const type of ['cut', 'paste', 'beforeinput']) element.addEventListener(type, () => { if (!window.did) { window.did = true; setTimeout(remote, 0) } }, { capture: true })
    }, { action, what })
    await page.waitForTimeout(250)
    if (action === 'cut') await page.keyboard.press(`${mod}+x`)
    else if (action === 'paste real') await page.keyboard.press(`${mod}+v`)
    else await page.evaluate((action) => {
      const el = window.ytDemo.peers[0].element
      const d = new DataTransfer()
      d.setData('text/plain', 'PASTED')
      if (action === 'paste html') d.setData('text/html', '<em>PASTED</em>')
      if (el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }))) {
        const input = new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: d, bubbles: true, cancelable: true })
        if (!input.dataTransfer) Object.defineProperty(input, 'dataTransfer', { value: d })
        el.dispatchEvent(input)
      }
    }, action)
    await page.waitForTimeout(400)
    await converge(page)
    const line = (await text(page, 0)).split('\n')[1]
    if (action === 'cut') {
      expect(line.replace('AAA', '')).toBe(' paragraph here')
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Second')
    } else expect(line).toMatch(/^(AAA)?Second(AAA)?PASTED(AAA)? paragraph here$/)
    expect(line.split('AAA').length - 1).toBe(what.startsWith('types') ? 1 : 0)
    expect(await consistent(page)).toEqual([true, true])
    await expect.poll(() => rendered(page)).toEqual([true, true])
    expect(page.debugFailures).toEqual([])
  })
}

// A letter typed, a selection made and left again, all before the next
// frame, and then someone else's change: Trix draws a letter typed at the
// next frame, and until then the binding did not tell it that the selection
// had moved (the page is not what Trix's document says while a letter waits
// to be drawn). But the key for bold draws at once, and after it the page is
// what the document says: the arrow key that left the selection was not
// heard of, the change put the selection back, and the next letter typed
// replaced the line. (Frames are held here to make that instant last, and
// the same keys without the change say what Trix does by itself.)
for (const how of ['bold key', 'bold button', 'no format']) {
  test(`trix: a selection left with an arrow key in the frame a typed letter is drawn in stays left after a change from someone else (${how})`, async ({ page }) => {
    const run = async (change) => {
      await open(page)
      await page.evaluate(() => { const { editor, element } = window.ytDemo.peers[0]; element.focus(); editor.loadHTML('<div>First line</div><div>Second paragraph here</div>') })
      await converge(page)
      await page.evaluate((change) => {
        const { editor, element } = window.ytDemo.peers[0]
        const end = editor.getDocument().toString().indexOf('here') + 4
        editor.setSelectedRange([end, end])
        // someone else types in the first line, the moment the arrow key is let go
        element.addEventListener('keyup', (event) => {
          if (event.key !== 'ArrowLeft' || event.shiftKey || window.did) return
          window.did = true
          if (!change) return
          const p = window.ytDemo.peers[1]
          p.doc.transact(() => p.doc.getText('trix').insert(2, 'AAA'), 'a peer')
          window.ytDemo.syncAll()
        }, { capture: true })
      }, change)
      await page.waitForTimeout(250)
      // no frame is drawn from here on
      await page.evaluate(() => {
        const real = window.requestAnimationFrame
        const held = []
        let id = 1e9
        window.requestAnimationFrame = (fn) => { held.push(fn); return id++ }
        window.frames = () => { window.requestAnimationFrame = real; for (const fn of held) real(fn) }
      })
      await page.keyboard.type('x')
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+ArrowLeft' : 'Shift+Home')
      // (Each key once Trix has heard of the one before, as with a hand: Chromium says that the selection moved at its own
      // next frame, and keys pressed faster than that are keys Trix alone gets wrong. Only the change comes at once.)
      await expect.poll(() => page.evaluate(() => { const r = window.ytDemo.peers[0].editor.getSelectedRange(); return r[1] - r[0] }), { intervals: [20] }).toBeGreaterThan(0)
      if (how === 'bold key') await page.keyboard.press(`${mod}+b`)
      if (how === 'bold button') await page.locator('trix-toolbar [data-trix-attribute=bold]').first().click()
      await page.keyboard.press('ArrowLeft')
      expect(await page.evaluate(() => window.did)).toBe(true)
      await page.waitForTimeout(100)
      await page.keyboard.type('Z')
      await page.evaluate(() => window.frames())
      await converge(page)
      expect(await consistent(page)).toEqual([true, true])
      expect(await rendered(page)).toEqual([true, true])
      return text(page, 0)
    }
    const alone = await run(false)
    expect(alone).toContain('Second paragraph here')
    expect((await run(true)).replace('AAA', '')).toBe(alone)
  })
}
