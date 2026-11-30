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
