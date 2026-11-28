import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const outputDir = new URL('../output/playwright/', import.meta.url)
await mkdir(outputDir, { recursive: true })

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
try {
  const pages = browser.contexts().flatMap((context) => context.pages())
  const page = pages.find((candidate) => candidate.url().startsWith('http://127.0.0.1:1420/'))
    ?? pages.find((candidate) => candidate.url().startsWith('http://tauri.localhost/'))
  if (!page) throw new Error('未找到运行中的 self-clip Tauri 窗口。')

  await page.waitForSelector('.app-shell')
  const state = await page.evaluate(() => ({
    title: document.title,
    hasTopbar: Boolean(document.querySelector('.topbar')),
    hasSearch: Boolean(document.querySelector('input[type="search"]')),
    hasHistory: Boolean(document.querySelector('.history-list')),
    hasResizeHandle: Boolean(document.querySelector('.resize-handle')),
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    overflowY: document.documentElement.scrollHeight > document.documentElement.clientHeight,
    dpr: window.devicePixelRatio,
    screenX: window.screenX,
    screenY: window.screenY,
    cards: Array.from(document.querySelectorAll('.clip-card')).flatMap((card) => {
      const note = card.querySelector('.card-note')?.textContent ?? ''
      if (!note.startsWith('DND-')) return []
      const rect = card.getBoundingClientRect()
      const handle = card.querySelector('.card-note')?.getBoundingClientRect()
      return [{ note, card: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, handle: handle ? { x: handle.x, y: handle.y, width: handle.width, height: handle.height } : null }]
    }),
  }))
  if (!state.hasTopbar || !state.hasHistory || !state.hasResizeHandle) throw new Error('Tauri 主界面未完整渲染。')
  if (state.overflowX || state.overflowY) throw new Error('Tauri 主界面发生视口溢出。')

  // 避免把用户当前剪贴板内容带入截图工件。
  await page.addStyleTag({ content: '.clip-card .card-preview { color: transparent !important; text-shadow: none !important; }' })
  await page.screenshot({ path: fileURLToPath(new URL('tauri-window.png', outputDir)), fullPage: true })
  console.log(`Tauri window smoke passed: title=${state.title}, dpr=${state.dpr}, screen=${state.screenX},${state.screenY}, testCards=${JSON.stringify(state.cards)}, viewport fits.`)
} finally {
  await browser.close()
}
