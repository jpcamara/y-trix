// Two people, each in a browser page of their own (their own keyboard,
// focus and selection, which two editors in one page cannot have), joined
// through y-websocket. They type, press Enter, move, click, select and
// format at random, now and then both at once, and one of them goes
// offline for a while (TWO_SEEDS=1,2,3 TWO_STEPS=100; TWO_TRACE=1 says at
// which step a character went missing). Every character has its own code,
// so at the end each one typed is looked for by name: in the first kind of
// run nothing deletes and every character must be there exactly once, in
// both pages; in the second (Backspace, undo, typing over a selection) the
// two must show the same document, with no character twice.
import { test, expect } from '@playwright/test'
import { docJSON, text, consistent, rendered } from './helpers.js'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const newRoom = () => 'two-' + Date.now() + '-' + Math.random().toString(36).slice(2)

async function openPeer (browser, room, peer) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  page.errors = []
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404') && !/WebSocket|connection to (the server at )?ws:/.test(m.text())) { page.errors.push(m.text().slice(0, 300)); console.log('[browser error]', m.text().slice(0, 600)) } })
  page.on('pageerror', (e) => { page.errors.push(String(e.message).slice(0, 300)); console.log('[pageerror]', e.message) })
  await page.goto(`/demo/index.html?mode=yws&room=${room}&peer=${peer}${process.env.DEBUG_SYNC ? '&debug' : ''}`)
  await page.waitForFunction(() => window.ytDemo && window.ytDemo.ready)
  await page.evaluate(() => window.ytDemo.ready)
  return page
}

// (the keys of a Mac that move and delete by word and line)
const mac = process.platform === 'darwin'
const MORE_MOVES = mac ? ['Alt+ArrowLeft', 'Alt+ArrowRight', 'Meta+ArrowLeft', 'Meta+ArrowRight', 'Control+a', 'Control+e'] : ['Control+ArrowLeft', 'Control+ArrowRight']
const MORE_DELETES = mac ? ['Alt+Backspace', 'Alt+Delete', 'Meta+Backspace', 'Control+k', 'Control+t'] : ['Control+Backspace', 'Control+Delete']

for (const wild of [false, true]) {
  for (const seed0 of (process.env.TWO_SEEDS || '1,2').split(',').map(Number)) {
    test(`trix: two people in two pages, ${wild ? 'anything goes' : 'every character typed is kept'} (seed ${seed0})`, async ({ browser, browserName }) => {
      test.setTimeout(180000)
      let seed = seed0 * 7919 + (wild ? 13 : 0) + 1
      const rand = (n) => { seed = (seed * 16807) % 2147483647; return seed % n }
      const pick = (list) => list[rand(list.length)]
      const room = newRoom()
      const pages = [await openPeer(browser, room, 0), await openPeer(browser, room, 1)]
      await pages[0].evaluate(() => window.ytDemo.peers[0].editor.loadHTML('<div>Hello <strong>world</strong>. Edit me.</div><ul><li>one</li><li>two</li></ul><div>Second paragraph.</div>'))
      await expect.poll(() => text(pages[1], 0)).toContain('Second paragraph.')
      for (const p of pages) await p.evaluate(() => { window.ytDemo.peers[0].element.focus(); window.ytDemo.peers[0].binding.undoManager.clear() })
      const typed = [[], []]
      const next = [0x4e00, 0x5e00]
      const offline = [0, 0]
      const log = []
      const seen = [null, null]
      const everHad = [new Set(), new Set()]
      const focus = (p) => p.evaluate(() => { const el = window.ytDemo.peers[0].element; if (document.activeElement !== el) el.focus() })
      const one = async (who) => {
        const page = pages[who]
        await focus(page)
        const r = rand(100)
        if (r < 44) {
          const n = 1 + rand(4)
          let str = ''
          for (let k = 0; k < n; k++) { const ch = String.fromCharCode(next[who]++); typed[who].push(ch); str += ch }
          if (rand(4) === 0) str += ' '
          log.push(`${who} type ${str}`)
          await page.keyboard.type(str, { delay: 15 + rand(40) })
        } else if (r < 52) {
          log.push(`${who} Enter`)
          await page.keyboard.press(rand(4) === 0 ? 'Shift+Enter' : 'Enter')
        } else if (r < 66) {
          const key = pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].concat(MORE_MOVES))
          const n = key.startsWith('Arrow') ? 1 + rand(6) : 1
          log.push(`${who} ${key} x${n}`)
          for (let k = 0; k < n; k++) await page.keyboard.press(key)
        } else if (r < 76) {
          const dir = pick(['Shift+ArrowLeft', 'Shift+ArrowRight'])
          const n = 1 + rand(8)
          const then = pick([`${mod}+b`, `${mod}+i`])
          log.push(`${who} ${dir} x${n} then ${then}`)
          for (let k = 0; k < n; k++) await page.keyboard.press(dir)
          await page.keyboard.press(then)
          await page.keyboard.press(dir.includes('Left') ? 'ArrowLeft' : 'ArrowRight')
        } else if (r < 83) {
          const name = pick(['bullet', 'number', 'quote', 'heading1', 'code', 'increaseNestingLevel', 'decreaseNestingLevel', 'bold', 'italic', 'strike'])
          log.push(`${who} ${name}`)
          await page.locator(`trix-toolbar [data-trix-attribute=${name}], trix-toolbar [data-trix-action=${name}]`).first().click({ timeout: 600 }).catch(() => {})
        } else if (r < 85 && browserName !== 'firefox') {
          // a paste, plain or with formats and blocks (Firefox does not hand a paste event made by a script to Trix)
          const a = String.fromCharCode(next[who]++); const b = String.fromCharCode(next[who]++)
          typed[who].push(a, b)
          const kind = rand(3)
          log.push(`${who} paste ${a}${b} (${kind})`)
          // (The key of a paste by hand is held: after a click Trix looks
          // at where the selection is again only at the next key or move of
          // the mouse, and what is pasted without one goes over what was
          // selected before the click.)
          await page.keyboard.down(mod)
          await page.evaluate(async ({ a, b, kind }) => {
            // (not before the browser has told Trix where the key before it left the selection)
            await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
            const d = new DataTransfer()
            d.setData('text/plain', kind === 2 ? a + '\n' + b : a + b)
            if (kind === 1) d.setData('text/html', `<strong>${a}</strong><em>${b}</em>`)
            if (kind === 2) d.setData('text/html', `<h1>${a}</h1><ul><li>${b}</li></ul>`)
            const el = window.ytDemo.peers[0].element
            if (el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }))) {
              const input = new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: d, bubbles: true, cancelable: true })
              if (!input.dataTransfer) Object.defineProperty(input, 'dataTransfer', { value: d })
              el.dispatchEvent(input)
            }
          }, { a, b, kind })
          await page.keyboard.up(mod)
          await page.waitForTimeout(60)
        } else if (r < 88) {
          if (offline[who] === 0) {
            offline[who] = 3 + rand(8)
            log.push(`${who} offline`)
            await page.evaluate(() => window.ytDemo.net.setOnline(false))
          }
        } else if (wild) {
          if (r < 93) {
            const n = 1 + rand(3)
            const key = pick(['Backspace', 'Backspace', 'Delete'].concat(MORE_DELETES))
            log.push(`${who} ${key} x${n}`)
            for (let k = 0; k < n; k++) await page.keyboard.press(key)
          } else if (r < 97) {
            const key = pick([`${mod}+z`, `${mod}+z`, `${mod}+Shift+z`])
            log.push(`${who} ${key}`)
            await page.keyboard.press(key)
          } else {
            const n = 1 + rand(5)
            const ch = String.fromCharCode(next[who]++)
            typed[who].push(ch)
            log.push(`${who} select x${n} and type ${ch}`)
            for (let k = 0; k < n; k++) await page.keyboard.press('Shift+ArrowRight')
            await page.keyboard.type(ch)
          }
        } else if (r < 95) {
          // a click somewhere in the text, and often a key straight after it
          const at = rand(1000)
          const p = await page.evaluate((at) => {
            const { editor } = window.ytDemo.peers[0]
            const rect = editor.getClientRectAtPosition(at % Math.max(1, editor.getDocument().getLength()))
            return rect ? { x: rect.left + 1, y: rect.top + rect.height / 2 } : null
          }, at)
          log.push(`${who} click`)
          if (p && p.y > 0 && p.y < 700) await page.mouse.click(p.x, p.y)
        } else {
          log.push(`${who} wait`)
          await page.waitForTimeout(rand(120))
        }
      }
      for (let step = 0; step < Number(process.env.TWO_STEPS || 100); step++) {
        // (both at once, now and then)
        if (rand(5) === 0) await Promise.all([one(0), one(1)])
        else await one(rand(2))
        // TWO_TRACE=1: the first step after which a character a page held is gone from it
        if (process.env.TWO_TRACE) {
          for (const k of [0, 1]) {
            const now = await text(pages[k], 0)
            seen[k] = seen[k] || new Set()
            const gone = Array.from(seen[k]).filter((ch) => !now.includes(ch))
            for (const ch of gone) seen[k].delete(ch)
            if (gone.length > 0) console.log('GONE', seed0, 'page', k, 'after step', step, JSON.stringify(log.slice(-5)), gone.join(''), '| now', JSON.stringify(now.slice(0, 400)))
            for (const ch of typed[0].concat(typed[1])) if (now.includes(ch)) seen[k].add(ch)
            const mine = typed[k].filter((ch) => !everHad[k].has(ch) && !now.includes(ch))
            if (mine.length > 0) console.log('NEVER', seed0, 'page', k, 'after step', step, JSON.stringify(log.slice(-5)), mine.join(''), '| now', JSON.stringify(now.slice(0, 400)))
            for (const ch of typed[k]) everHad[k].add(ch)
          }
        }
        for (const who of [0, 1]) {
          if (offline[who] > 0 && --offline[who] === 0) {
            log.push(`${who} online`)
            await pages[who].evaluate(() => window.ytDemo.net.setOnline(true))
          }
        }
        if (rand(3) === 0) await pages[0].waitForTimeout(rand(150))
      }
      for (const p of pages) await p.evaluate(() => window.ytDemo.net.setOnline(true))
      let all
      await expect.poll(async () => {
        all = await Promise.all(pages.map((p) => docJSON(p, 0)))
        return all[0] === all[1]
      }, { timeout: 15000 }).toBe(true).catch((e) => { console.log('TWO', seed0, wild, 'the two differ after', JSON.stringify(log.slice(-12)), '\n' + all.join('\n---\n')); throw e })
      for (const p of pages) {
        expect(await consistent(p)).toEqual([true])
        await expect.poll(() => rendered(p)).toEqual([true])
      }
      const shown = await text(pages[0], 0)
      const count = (ch) => shown.split(ch).length - 1
      const twice = typed[0].concat(typed[1]).filter((ch) => count(ch) > 1)
      expect(twice, 'characters there more than once').toEqual([])
      if (!wild) {
        const lost = typed[0].concat(typed[1]).filter((ch) => count(ch) === 0)
        if (lost.length > 0) console.log('TWO', seed0, 'lost', lost.join(''), JSON.stringify(log))
        expect(lost, 'characters typed that are gone').toEqual([])
      }
      expect(pages[0].errors.concat(pages[1].errors)).toEqual([])
      for (const p of pages) await p.context().close()
    })
  }
}
