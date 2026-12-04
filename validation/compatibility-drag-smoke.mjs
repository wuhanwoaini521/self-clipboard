import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { chromium } from 'playwright'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
assert.equal(require('playwright/package.json').version, '1.62.0')
assert.equal(process.platform, 'win32')
const helper = fileURLToPath(new URL('./windows-pointer.ps1', import.meta.url))
const output = new URL('../output/playwright/', import.meta.url)
await mkdir(output, { recursive: true })
const title = process.env.SELF_CLIP_WINDOW || 'self-clip-validation'
const value = 'FAKE-兼容粘贴 中文 😀\nsecond line !@#'
const note = `COMPAT-FAKE-${Date.now()}`
const secondNote = `${note}-SECOND`
const results = []

function pointer(action, coordinates = [], flags = []) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', action]
  if (action === 'drag' || action === 'compatibility-drag') {
    for (const [index, name] of ['StartX', 'StartY', 'EndX', 'EndY'].entries()) args.push(`-${name}`, String(coordinates[index]))
  } else args.push('-WindowName', action === 'window-origin' ? coordinates[0] : title)
  const result = spawnSync('powershell.exe', [...args, ...flags], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return result.stdout.trim().split(',').map(Number)
}

const source = await chromium.connectOverCDP('http://127.0.0.1:9222')
const app = source.contexts().flatMap((context) => context.pages()).find((page) => page.url().startsWith('http://127.0.0.1:1420'))
assert.ok(app, '未找到隔离的 Tauri 验证窗口')
app.setDefaultTimeout(8_000)
let targetBrowser
async function setDirectMode(enabled) {
  await app.getByRole('button', { name: '更多选项' }).click()
  const checkbox = app.getByRole('menuitemcheckbox', { name: '直接拖动粘贴' })
  if (await checkbox.getAttribute('aria-checked') !== String(enabled)) await checkbox.click()
  await app.locator(`[role="menuitemcheckbox"][aria-checked="${enabled}"]`).waitFor()
  assert.equal(await checkbox.getAttribute('aria-checked'), String(enabled))
  await app.getByRole('button', { name: '更多选项' }).click()
  assert.equal(await app.evaluate(async () => (await window.__TAURI_INTERNALS__.invoke('load_app_settings')).settings.directDragPaste), enabled)
}
try {
  await setDirectMode(true)
  await app.getByRole('button', { name: '新增', exact: true }).click()
  await app.locator('#item-value').fill(value)
  await app.locator('#item-note').fill(note)
  await app.getByLabel('敏感内容，默认遮挡显示').check()
  await app.getByRole('button', { name: '保存条目' }).click()
  const card = app.locator('.clip-card').filter({ has: app.getByText(note, { exact: true }) })
  await card.waitFor()
  await app.evaluate(() => {
    window.__compatDragStarts = []
    document.addEventListener('dragstart', (event) => {
      window.__compatDragStarts.push({ prevented: event.defaultPrevented, types: [...event.dataTransfer.types], text: event.dataTransfer.getData('text/plain') })
    })
  })

  // A real pointer drag from the preview verifies browser initiation, not just a dispatched event.
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:1420')
    await page.getByRole('button', { name: '新增', exact: true }).click()
    await page.locator('#item-value').fill(value)
    await page.locator('#item-note').fill(note)
    await page.getByRole('button', { name: '保存条目' }).click()
    const preview = page.locator('.clip-card .card-preview').first()
    const box = await preview.boundingBox()
    await page.evaluate(() => {
      window.__drag = null
      document.addEventListener('dragstart', (event) => { window.__drag = { prevented: event.defaultPrevented, text: event.dataTransfer.getData('text/plain'), types: [...event.dataTransfer.types] } })
    })
    await page.mouse.move(box.x + 30, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 120, box.y + 80, { steps: 12 })
    await page.mouse.up()
    assert.deepEqual(await page.evaluate(() => window.__drag), { prevented: false, text: value, types: ['text/plain'] })
    assert.equal(await page.getByRole('dialog').count(), 0)
    await preview.click()
    await page.getByRole('dialog', { name: note }).waitFor()
    await page.getByRole('button', { name: '关闭对话框' }).click()
    await page.evaluate(() => { window.__drag = null })
    const menu = page.getByRole('button', { name: '条目操作' }).first()
    const menuBox = await menu.boundingBox()
    await page.mouse.move(menuBox.x + 5, menuBox.y + 5)
    await page.mouse.down()
    await page.mouse.move(menuBox.x + 100, menuBox.y + 80, { steps: 12 })
    await page.mouse.up()
    const menuDrag = await page.evaluate(() => window.__drag)
    assert.ok(!menuDrag || menuDrag.prevented)
    await page.getByRole('button', { name: '新增', exact: true }).click()
    await page.locator('#item-value').fill('FAKE-SECOND')
    await page.locator('#item-note').fill('COMPAT-SECOND')
    await page.getByRole('button', { name: '保存条目' }).click()
    await page.locator('.clip-card').filter({ hasText: note }).locator('.card-preview').dragTo(
      page.locator('.clip-card').filter({ hasText: 'COMPAT-SECOND' }), { targetPosition: { x: 30, y: 2 } },
    )
    assert.equal(await page.locator('.clip-card .card-note').first().textContent(), note, '普通拖动仍可在面板内排序')
    results.push({ target: 'preview pointer drag / click / menu exclusion / reorder', passed: true })
  } finally { await browser.close() }

  targetBrowser = await chromium.launch({ channel: 'msedge', headless: false, args: ['--window-position=600,40', '--window-size=1000,900'] })
  const target = await targetBrowser.newPage({ viewport: null })
  await targetBrowser.contexts()[0].grantPermissions(['clipboard-read'], { origin: 'http://127.0.0.1:1420' })
  await target.goto('http://127.0.0.1:1420/validation/drag-target.html')
  await target.evaluate(() => { document.title = 'SELFCLIP-COMPAT-TARGET' })
  const [tx, ty] = pointer('window-origin', ['SELFCLIP-COMPAT-TARGET'])
  pointer('place-app')
  const [sx, sy] = pointer('app-origin')
  const dpr = await app.evaluate(() => devicePixelRatio)
  const normalize = (text) => text.replaceAll('\r\n', '\n')

  async function gesture(field, flags = ['-NoAlt'], backToPanel = false) {
    await card.scrollIntoViewIfNeeded()
    const from = await card.locator('.card-preview').boundingBox()
    const to = await field.boundingBox()
    const metrics = await target.evaluate(() => {
      const border = (outerWidth - innerWidth) / 2
      return { dpr: devicePixelRatio, x: border, y: outerHeight - innerHeight - border }
    })
    const start = [Math.round(sx + (from.x + 40) * dpr), Math.round(sy + (from.y + from.height / 2) * dpr)]
    const end = backToPanel ? [start[0] + 40, start[1] + 5] : [Math.round(tx + (metrics.x + to.x + 45) * metrics.dpr), Math.round(ty + (metrics.y + to.y + to.height / 2) * metrics.dpr)]
    await target.bringToFront()
    pointer('place-app')
    pointer('compatibility-drag', [...start, ...end], flags)
  }

  for (const label of ['多行文本框', 'React 受控输入框', '密码框', '可编辑区域']) {
    const field = target.getByLabel(label, { exact: true })
    await field.fill('')
    await gesture(field)
    const actual = label === '可编辑区域' ? await field.innerText() : await field.inputValue()
    // Native Chromium paste converts line breaks to spaces in single-line controls.
    const expected = label === '密码框' || label === 'React 受控输入框' ? value.replaceAll('\n', ' ') : value
    assert.equal(normalize(actual), expected, `${label}: ${await app.locator('[role="status"]').allTextContents()}`)
    if (label === 'React 受控输入框') assert.ok((await target.locator('.readout').innerText()).includes(expected))
    results.push({ target: label, passed: true })
  }
  const field = target.getByLabel('多行文本框', { exact: true })
  const clipboardBeforeCancel = await target.evaluate(() => navigator.clipboard.readText())
  for (const [name, flags, back] of [['Esc cancellation', ['-NoAlt', '-Cancel'], false], ['click below threshold', ['-NoAlt', '-NoMovement'], false], ['drop back in panel', ['-NoAlt'], true]]) {
    await field.fill('KEEP-FAKE')
    await gesture(field, flags, back)
    assert.equal(await field.inputValue(), 'KEEP-FAKE', name)
    // A plain click opens details, while dragging never opens it.
    if (flags.includes('-NoMovement')) {
      await app.getByRole('dialog', { name: note }).waitFor()
      await app.getByRole('button', { name: '关闭对话框' }).click()
    } else assert.equal(await app.getByRole('dialog').count(), 0, name)
    assert.equal(await target.evaluate(() => navigator.clipboard.readText()), clipboardBeforeCancel, `${name}: clipboard unchanged`)
    results.push({ target: name, passed: true })
  }
  const starts = await app.evaluate(() => window.__compatDragStarts)
  assert.ok(starts.every((event) => event.prevented), 'direct gesture must not start an OLE drag')

  await app.getByRole('button', { name: '新增', exact: true }).click()
  await app.locator('#item-value').fill('FAKE-INTERNAL-SECOND')
  await app.locator('#item-note').fill(secondNote)
  await app.getByRole('button', { name: '保存条目' }).click()
  const second = app.locator('.clip-card').filter({ has: app.locator('.card-note', { hasText: secondNote }) })
  const first = app.locator('.clip-card').filter({ has: app.getByText(note, { exact: true }) })
  async function internalGesture(targetY, flags = ['-NoAlt']) {
    const from = await first.locator('.card-preview').boundingBox()
    const to = await second.boundingBox()
    const coordinates = [sx + (from.x + 30) * dpr, sy + (from.y + from.height / 2) * dpr, sx + (to.x + to.width / 4) * dpr, sy + (to.y + targetY * to.height) * dpr].map(Math.round)
    pointer('compatibility-drag', coordinates, flags)
  }
  const clipboardBeforeInternal = await target.evaluate(() => navigator.clipboard.readText())
  await internalGesture(0.05)
  assert.equal(await app.locator('.history-list .clip-card .card-note').first().textContent(), note, 'direct mode internal reorder')
  await internalGesture(0.5)
  assert.deepEqual(await app.locator('.paired-row .card-note').allTextContents(), [note, secondNote], 'direct mode pairing')
  await internalGesture(0.5)
  assert.deepEqual(await app.locator('.paired-row .card-note').allTextContents(), [secondNote, note], 'direct mode swap')
  await internalGesture(0.5, ['-NoAlt', '-Cancel'])
  assert.deepEqual(await app.locator('.paired-row .card-note').allTextContents(), [secondNote, note], 'Esc cancels internal swap')
  assert.equal(await target.evaluate(() => navigator.clipboard.readText()), clipboardBeforeInternal, 'internal gestures must never alter clipboard')
  results.push({ target: 'direct internal reorder / pair / swap / Esc / clipboard unchanged', passed: true })

  // Disabled preference survives a reload; ordinary dragging exports text without writing clipboard.
  await setDirectMode(false)
  await app.reload()
  await app.getByRole('button', { name: '新增', exact: true }).waitFor()
  await setDirectMode(false)
  await app.evaluate(() => { window.__disabledDrag = null; document.addEventListener('dragstart', (event) => { window.__disabledDrag = { prevented: event.defaultPrevented, types: [...event.dataTransfer.types], text: event.dataTransfer.getData('text/plain') } }) })
  await field.fill('')
  await gesture(field, ['-NoAlt'])
  const disabledDrag = await app.evaluate(() => window.__disabledDrag)
  assert.deepEqual(disabledDrag, { prevented: false, types: ['text/plain'], text: value })
  assert.equal(await target.evaluate(() => navigator.clipboard.readText()), clipboardBeforeInternal)
  await field.fill('')
  await gesture(field, [])
  assert.equal(normalize(await field.inputValue()), value, 'Alt still pastes with direct mode disabled')
  await setDirectMode(true)
  results.push({ target: 'switch persistence / disabled ordinary drag / Alt fallback', passed: true })
  console.log(JSON.stringify(results, null, 2))
} finally {
  await writeFile(new URL('compatibility-drag-results.json', output), JSON.stringify(results, null, 2) + '\n')
  for (const name of [secondNote, note]) {
    const card = app.locator('.clip-card').filter({ has: app.getByText(name, { exact: true }) })
    if (await card.count()) {
      await card.getByRole('button', { name: '条目操作' }).click()
      await app.getByRole('menuitem', { name: '删除条目' }).click()
    }
  }
  await targetBrowser?.close()
  await source.close()
}
