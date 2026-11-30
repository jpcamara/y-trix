// Looking is not writing. The second person, who has written nothing,
// clicks on everything in the document and moves about with the keys: the
// shared document stays as it was and their undo history stays empty.
import { test, expect } from '@playwright/test'
import { open, converge } from './helpers.js'

const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const figure = (attrs) => `<figure data-trix-attachment="${JSON.stringify(attrs).replace(/"/g, '&quot;')}" data-trix-content-type="${attrs.contentType}"></figure>`
const docs = {
  'a picture': `<div>one ${figure({ contentType: 'image/gif', filename: 'a.gif', filesize: 43, url: GIF, width: 40, height: 40 })} two</div><div>end</div>`,
  'a picture with no size': `<div>one ${figure({ contentType: 'image/gif', filename: 'a.gif', filesize: 43, url: GIF + '#n' })} two</div><div>end</div>`,
  'a file': `<div>one ${figure({ contentType: 'application/pdf', filename: 'a.pdf', filesize: 1000, url: '/demo/none.pdf' })} two</div><div>end</div>`,
  'a mention': `<div>one ${figure({ contentType: 'mention', content: '<b>@m</b>' })} two</div><div>end</div>`,
  blocks: '<h1>Head</h1><blockquote>quote<br>more</blockquote><pre>code\n  two</pre><ul><li>one<ul><li>inner</li></ul></li><li>two</li></ul><ol><li>x</li></ol><div>end</div>',
  formats: '<div><strong>bold</strong> <em>italic</em> <del>struck</del> <a href="https://example.com/">link</a><br>after a break</div><div><br></div><div>end</div>'
}
for (const [name, html] of Object.entries(docs)) {
  test(`trix: someone who only clicks and moves about in ${name} writes nothing`, async ({ page }) => {
    await open(page)
    await page.evaluate((html) => window.ytDemo.peers[0].editor.loadHTML(html), html)
    await converge(page)
    await page.waitForTimeout(1200)
    await converge(page)
    const state = () => page.evaluate(() => { const p = window.ytDemo.peers[1]; return JSON.stringify([p.doc.getText('trix').toDelta(), p.binding.undoManager.undoStack.length]) })
    const before = await state()
    const els = page.locator('trix-editor').nth(1).locator('*')
    const n = await els.count()
    for (let i = 0; i < n; i++) {
      const box = await els.nth(i).boundingBox().catch(() => null)
      if (!box || box.width < 2 || box.height < 2) continue
      await page.mouse.click(box.x + Math.min(box.width / 2, 15), box.y + Math.min(box.height / 2, 10)).catch(() => {})
      await page.waitForTimeout(120)
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'Shift+ArrowRight', 'Escape']) await page.keyboard.press(key)
    }
    await page.waitForTimeout(1200)
    expect(await state()).toBe(before)
    expect(page.debugFailures).toEqual([])
  })
}

test('trix: the others\' carets are kept from screen readers', async ({ page }) => {
  await open(page)
  expect(await page.evaluate(() => window.ytDemo.peers.map((p) => p.binding.overlay.getAttribute('aria-hidden')))).toEqual(['true', 'true'])
})

test('trix: the browser is told not to translate a shared document', async ({ page }) => {
  await open(page)
  // (a translation would be written to the shared document, for everyone)
  const mark = () => page.evaluate(() => window.ytDemo.peers[0].element.getAttribute('translate'))
  expect(await mark()).toBe('no')
  expect(await page.evaluate(() => window.ytDemo.peers[0].element.value)).not.toContain('translate')
  await page.evaluate(() => window.ytDemo.peers[0].binding.destroy())
  expect(await mark()).toBe(null)
})
