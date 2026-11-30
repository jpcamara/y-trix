// What a peer puts in the Y doc is untrusted. None of it may run script in
// this browser or stop the binding.
import { test, expect } from '@playwright/test'
import { open, caret, converge, docJSON, consistent, rendered } from './helpers.js'

test('trix: hostile and malformed content from a peer does not run and does not stop sync', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => { errors.push('dialog: ' + d.message()); d.dismiss() })
  await open(page)
  const res = await page.evaluate(async () => {
    const { peers } = window.ytDemo
    const b = peers[1]
    window.pwned = []
    const t = b.doc.getText('trix')
    const threw = []
    const attempt = (label, fn) => { try { b.doc.transact(fn, 'a peer') } catch (e) { threw.push(label + ': ' + e.message) } }
    attempt('content attachment', () => t.insertEmbed(0, { attachment: { content: '<img src=x: onerror="pwned.push(\'content onerror\')"><script>pwned.push("content script")</script><a href="javascript:pwned.push(1)">x</a>', contentType: 'mention' } }))
    attempt('image attachment', () => t.insertEmbed(0, { attachment: { url: 'javascript:pwned.push("img url")', href: ' JavaScript:pwned.push("att href")', contentType: 'image/png', filename: 'x.png', width: 10, height: 10 } }))
    attempt('file attachment', () => t.insertEmbed(0, { attachment: { href: 'javascript:pwned.push("file href")', contentType: 'application/pdf', filename: '<img src=x: onerror=pwned.push("filename")>.pdf', filesize: 100 } }, { caption: '<img src=x: onerror=pwned.push("caption")>' }))
    attempt('javascript href', () => t.insert(0, 'click me', { href: 'java\tscript:pwned.push("href")' }))
    attempt('data href', () => t.insert(0, 'click me too', { href: 'data:text/html,<script>top.pwned.push("data")</script>' }))
    attempt('odd text attributes', () => t.insert(0, 'weird', { 'on click': 'x', onclick: 'pwned.push("onclick")', bold: { nested: [1, 2] }, italic: 'yes', unknownAttr: '<script>', href: 7 }))
    attempt('block attribute as a string', () => t.insert(0, '\n', { blockBreak: true, block: 'quote' }))
    attempt('unknown block attributes', () => t.insert(0, '\n', { blockBreak: true, block: ['nope', '<script>', 5, null, { a: 1 }, 'default', 'constructor'] }))
    attempt('block html attributes', () => t.insert(0, '\n', { blockBreak: 'yes', block: ['quote'], html: { onclick: 'pwned.push("html attr")', style: 'position:fixed', 'x y': 'z' } }))
    attempt('block html not an object', () => t.insert(0, '\n', { blockBreak: true, html: 'onclick=1' }))
    attempt('list item without its list', () => t.insert(0, 'orphan\n', { blockBreak: true, block: ['bullet', 'number', 'bulletList', 'heading1', 'code', 'quote', 'bullet'] }))
    attempt('embed without an attachment', () => { t.insertEmbed(0, { attachment: null }); t.insertEmbed(0, { somethingElse: [1, 2, 3] }); t.insertEmbed(0, { attachment: 'str' }); t.insertEmbed(0, 7) })
    attempt('attachment with odd values', () => t.insertEmbed(0, { attachment: { content: { toString: 1 }, contentType: 5, filename: {}, filesize: 'big', width: 'wide', previewable: 'yes', url: {} } }))
    attempt('text after the last break', () => t.insert(t.length, 'tail without break'))
    attempt('only newlines', () => t.insert(0, '\n\n\n'))
    attempt('object replacement character', () => t.insert(0, 'x￼y'))
    attempt('control characters', () => t.insert(0, 'a\u0000b\u0008c d e\r\nf\rg'))
    await new Promise((resolve) => setTimeout(resolve, 800))
    document.querySelectorAll('trix-editor *').forEach((n) => { try { n.click() } catch (e) {} })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const risky = (el) => Array.from(el.querySelectorAll('*')).flatMap((n) => Array.from(n.attributes).filter((x) => /^on/i.test(x.name) || (/script:|^data:text/i.test(x.value.replace(/\s/g, '')) && !/^data-trix-/.test(x.name))).map((x) => `${n.nodeName} ${x.name}=${x.value.slice(0, 80)}`))
    return { threw, pwned: window.pwned, risky: peers.map((p) => risky(p.element)), scripts: document.querySelectorAll('trix-editor script').length, lengths: peers.map((p) => p.doc.getText('trix').length + (p.binding.missingBreak ? 1 : 0) - p.editor.getDocument().getLength()) }
  })
  expect(res.threw).toEqual([])
  expect(res.pwned).toEqual([])
  expect(errors).toEqual([])
  expect(res.risky).toEqual([[], []])
  expect(res.scripts).toBe(0)
  expect(res.lengths).toEqual([0, 0]) // positions still line up with Y
  // editing goes on, on both sides
  await converge(page)
  await caret(page, 0, 'end')
  await page.keyboard.type(' A still types.')
  await caret(page, 1, 0)
  await page.keyboard.type('B too. ')
  const out = await converge(page)
  expect(out).toContain('A still types.')
  expect(out).toContain('B too. ')
  expect(errors).toEqual([])
})

test('trix: hostile awareness state from a peer does not break or restyle the editor', async ({ page }) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await open(page)
  const res = await page.evaluate(async () => {
    const { Y, peers } = window.ytDemo
    const [a, b] = peers
    const rel = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(b.doc.getText('trix'), 2))
    const cursor = { anchor: rel, head: rel }
    const states = [
      { cursor: 'nope' }, { cursor: { anchor: null, head: null } }, { cursor: { anchor: 5, head: {} } },
      { cursor: { anchor: { type: { client: 999999, clock: 5 } }, head: { type: { client: 999999, clock: 5 } } } },
      { cursor, user: 'not an object' },
      { cursor, user: { name: '<img src=x: onerror=window.pwned=1>', color: 'red;position:fixed;inset:0;width:100vw;height:100vh;opacity:1;pointer-events:auto' } },
      { cursor, user: { name: { toString: null }, color: 7 } },
      { cursor, user: { name: 'x'.repeat(100000), color: 'url(https://example.invalid/track)' } }
    ]
    const seen = []
    for (const st of states) {
      b.awareness.setLocalState({ user: { name: 'B', color: '#00f' }, ...st })
      await new Promise((resolve) => setTimeout(resolve, 40))
      const overlay = document.querySelector('[data-y-trix-overlay]')
      for (const n of overlay.querySelectorAll('*')) {
        const style = n.getAttribute('style') || ''
        if (/fixed|inset|pointer-events|url\(/.test(style) || n.textContent.length > 60 || n.getBoundingClientRect().width > 200 || n.children.length > 1) seen.push(style.slice(0, 120) + ' / ' + n.textContent.slice(0, 20))
      }
    }
    for (const st of [null, 7, 'str']) { b.awareness.setLocalState(st); await new Promise((resolve) => setTimeout(resolve, 20)) }
    // a well formed state is still drawn afterwards
    b.awareness.setLocalState({ user: { name: 'B', color: '#00f' }, cursor })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const drawn = document.querySelector('[data-y-trix-overlay]').querySelectorAll('[data-y-caret]').length
    b.element.remove()
    a.editor.insertString('typed after the other editor was removed')
    a.binding.destroy()
    a.binding.destroy()
    await new Promise((resolve) => setTimeout(resolve, 200))
    return { seen, drawn, pwned: window.pwned }
  })
  expect(res.seen).toEqual([])
  expect(res.drawn).toBe(1)
  expect(res.pwned).toBeUndefined()
  expect(errors).toEqual([])
})

test('trix: several editors repairing the same foreign text do not each add to it', async ({ page }) => {
  await open(page)
  await page.evaluate(() => window.ytDemo.addPeer())
  await page.evaluate(() => window.ytDemo.addPeer())
  await page.fill('#delay', '30')
  // another client writes "\r\n", a bare "\r", and text after the final block break
  await page.evaluate(() => {
    const { Y, peers } = window.ytDemo
    const d = new Y.Doc()
    Y.applyUpdate(d, Y.encodeStateAsUpdate(peers[0].doc))
    const t = d.getText('trix')
    t.insert(t.length, 'tail')
    t.insert(5, 'a\r\nb\rc')
    const update = Y.encodeStateAsUpdate(d, Y.encodeStateVector(peers[0].doc))
    for (const p of peers) setTimeout(() => Y.applyUpdate(p.doc, update, 'remote'), Math.random() * 20)
  })
  await page.waitForTimeout(600)
  expect(await converge(page, 4)).toBe('Helloa\nb\nc world. Edit me in either editor.\nSecond paragraph.\ntail\n')
  // nothing was added to Y: one "\r" deleted, and the final break still missing
  expect(await page.evaluate(() => window.ytDemo.peers.map((p) => p.doc.getText('trix').toString()))).toEqual(new Array(4).fill('Helloa\nb\rc world. Edit me in either editor.\nSecond paragraph.\ntail'))
  // the first editor to make a change writes the break, once
  await caret(page, 2, 0)
  await page.keyboard.type('X')
  expect(await converge(page, 4)).toBe('XHelloa\nb\nc world. Edit me in either editor.\nSecond paragraph.\ntail\n')
  expect(await page.evaluate(() => window.ytDemo.peers[0].doc.getText('trix').toString())).toBe('XHelloa\nb\rc world. Edit me in either editor.\nSecond paragraph.\ntail\n')
})

// GARBAGE_SEEDS=1,2,3: more runs
for (const seed0 of (process.env.GARBAGE_SEEDS || '1,2').split(',').map(Number)) test(`trix: text, formats, blocks and attachments of no sense written at random by a peer do not break the editors or set them writing without end (seed ${seed0})`, async ({ page }) => {
  test.setTimeout(120000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
  await open(page)
  await docJSON(page, 0)
  let seed = seed0 * 7919 + 1
  const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
  await page.evaluate(() => { window.updates = [0, 0]; window.ytDemo.peers.forEach((p, i) => p.doc.on('update', (u, origin) => { if (origin === p.binding || (origin && origin.constructor && origin.constructor.name !== 'String' && typeof origin !== 'string')) window.updates[i]++ })) })
  await caret(page, 0, 5)
  for (let step = 0; step < 50; step++) {
    const r = [rand(1000), rand(1000), rand(1000), rand(1000), rand(1000), rand(1000)]
    await page.evaluate((r) => {
      const { Y, peers } = window.ytDemo
      const raw = window.rawDoc || (window.rawDoc = new Y.Doc())
      Y.applyUpdate(raw, Y.encodeStateAsUpdate(peers[0].doc))
      const t = raw.getText('trix')
      const vals = [true, false, null, 'x', '', 0, 7, ['quote'], ['bullet', 'bulletList'], ['bulletList'], ['bullet'], ['heading1', 'quote'], ['code'], [], [['quote']], { a: 1 }, 'javascript:1', 'https://a.b/', ['numberList', 'number', 'bulletList', 'bullet'], ['quote', 'quote'], ['attachmentGallery'], ['default'], '__proto__']
      const keys = ['bold', 'italic', 'strike', 'href', 'blockBreak', 'block', 'html', 'frozen', 'caption', 'presentation', 'x', '__proto__', 'constructor', 'blockAttributes', 'attachment']
      const strs = ['a', '\n', '\n\n', 'word ', '￼', '\ud83d', '\ude00', '​', '\t', ' ', '\r']
      const attrs = () => { const o = {}; for (let k = 0; k < r[1] % 4; k++) o[keys[(r[2] + k * 7) % keys.length]] = vals[(r[3] + k * 5) % vals.length]; return o }
      const at = t.length ? r[4] % (t.length + 1) : 0
      const kind = r[0] % 6
      try {
        raw.transact(() => {
          if (kind === 0) t.insert(at, strs[r[5] % strs.length], attrs())
          else if (kind === 1 && t.length) t.format(at % t.length, 1 + r[5] % 5, attrs())
          else if (kind === 2 && t.length) t.delete(at % t.length, Math.min(1 + r[5] % 4, t.length - at % t.length))
          else if (kind === 3) t.insertEmbed(at, [{ attachment: { contentType: 'image/png', url: 'x.png', width: 'a' } }, { attachment: [] }, { other: 1 }, 5, { attachment: { content: '<b>c</b>' } }][r[5] % 5], attrs())
          else if (kind === 4) t.insert(at, '\n', { blockBreak: vals[r[3] % vals.length], block: vals[r[5] % vals.length], html: vals[r[2] % vals.length] })
          else t.insert(at, strs[r[5] % strs.length])
        })
      } catch (e) { console.log('RAW THREW ' + e.message) }
      const u = Y.encodeStateAsUpdate(raw)
      Y.applyUpdate(peers[r[1] % 2].doc, u, 'net')
      if (r[2] % 3 === 0) window.ytDemo.syncAll()
    }, r)
    if (rand(3) === 0) await page.keyboard.type('k', { delay: 10 })
    if (rand(9) === 0) await page.keyboard.press(['Enter', 'Backspace', 'ArrowRight'][rand(3)])
  }
  await page.evaluate(() => window.ytDemo.syncAll()); await page.waitForTimeout(500)
  await page.evaluate(() => window.ytDemo.syncAll()); await page.waitForTimeout(300)
  const u1 = await page.evaluate(() => window.updates.slice())
  await page.evaluate(() => window.ytDemo.syncAll()); await page.waitForTimeout(600)
  const u2 = await page.evaluate(() => { window.ytDemo.syncAll(); return window.updates.slice() })
  const c = await consistent(page); const rn = await rendered(page); const same = (await docJSON(page, 0)) === (await docJSON(page, 1))
  expect(errors).toEqual([])
  expect(c).toEqual([true, true])
  expect(rn).toEqual([true, true])
  expect(same).toBe(true)
  // (nobody goes on writing once everything has been heard of)
  expect(u2).toEqual(u1)
})
