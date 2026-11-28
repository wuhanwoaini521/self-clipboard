import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { chromium } from 'playwright'

if (process.platform !== 'win32') throw new Error('此脚本只在 Windows 上运行。')
if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Playwright 1.62 需要 Node.js 20 或更高版本。')

const outputDir = new URL('../output/playwright/', import.meta.url)
const helperPath = fileURLToPath(new URL('./windows-pointer.ps1', import.meta.url))
await mkdir(outputDir, { recursive: true })

const runTag = Date.now().toString()
const normalNote = 'DND-NORMAL-FAKE-' + runTag
const multilineNote = 'DND-MULTILINE-FAKE-' + runTag
const singleLine = 'FAKE-DROP 中文 qa+case@example.test / A-2048'
const multiline = '第一行 订单-2048\n第二行 ; & #\n第三行  空格'
const targetNames = ['普通文本框', '密码框', '多行文本框', 'React 受控输入框', '可编辑区域']
const channels = (process.env.SELF_CLIP_BROWSERS || 'chrome,msedge').split(',').filter(Boolean)
const selectedTargets = (process.env.SELF_CLIP_TARGETS || targetNames.join(',')).split(',').filter(Boolean)
const results = []

function pointer(action, ...coordinates) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helperPath, '-Action', action]
  if (action === 'drag') {
    args.push('-StartX', String(coordinates[0]), '-StartY', String(coordinates[1]), '-EndX', String(coordinates[2]), '-EndY', String(coordinates[3]))
  } else if (action === 'window-origin') {
    args.push('-WindowName', String(coordinates[0]))
  }
  const result = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true })
  if (result.status !== 0) throw new Error('Windows 指针验证辅助程序失败：' + (result.stderr || result.stdout))
  return result.stdout.trim()
}

function normalizeNewlines(value) {
  return value.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
}

const sourceBrowser = await chromium.connectOverCDP('http://127.0.0.1:9222')
const sourcePage = sourceBrowser.contexts().flatMap((context) => context.pages())
  .find((candidate) => candidate.url().startsWith('http://127.0.0.1:1420/') || candidate.url().startsWith('http://tauri.localhost/'))
if (!sourcePage) throw new Error('未找到 self-clip Tauri 窗口（请先以远程调试端口 9222 启动）。')

try {
  await sourcePage.evaluate(() => {
    window.__selfClipLastDrag = null
    document.addEventListener('dragstart', (event) => {
      const card = event.target instanceof Element ? event.target.closest('.clip-card') : null
      window.__selfClipLastDrag = {
        note: card?.querySelector('.card-note')?.textContent ?? '',
        text: event.dataTransfer?.getData('text/plain') ?? '',
      }
    })
  })
  pointer('place-app')
  const [originX, originY] = pointer('app-origin').split(',').map(Number)
  await sourcePage.waitForSelector('.app-shell')
  await sourcePage.getByRole('button', { name: '新增', exact: true }).click()
  await sourcePage.locator('#item-value').fill(singleLine)
  await sourcePage.locator('#item-note').fill(normalNote)
  await sourcePage.getByRole('button', { name: '保存条目' }).click()
  await sourcePage.getByRole('button', { name: '新增', exact: true }).click()
  await sourcePage.locator('#item-value').fill(multiline)
  await sourcePage.locator('#item-note').fill(multilineNote)
  await sourcePage.getByRole('button', { name: '保存条目' }).click()

  const singleCard = sourcePage.locator('.clip-card').filter({ hasText: normalNote }).first()
  const multilineCard = sourcePage.locator('.clip-card').filter({ hasText: multilineNote }).first()
  await singleCard.scrollIntoViewIfNeeded()
  await multilineCard.scrollIntoViewIfNeeded()
  const appMetrics = await sourcePage.evaluate(() => ({
    screenX: window.screenX,
    screenY: window.screenY,
    dpr: window.devicePixelRatio,
  }))

  for (const channel of channels) {
    const targetBrowser = await chromium.launch({
      channel,
      headless: false,
      args: ['--window-position=600,40', '--window-size=1000,900'],
    })
    try {
      const targetPage = await targetBrowser.newPage({ viewport: { width: 1000, height: 800 } })
      await targetPage.goto('http://127.0.0.1:1420/validation/native-target.html')
      await targetPage.waitForSelector('.grid')
      await targetPage.waitForFunction(() => document.title === 'SELFCLIP-DROP-SMOKE')
      const [targetOriginX, targetOriginY] = pointer('window-origin', 'SELFCLIP-DROP-SMOKE').split(',').map(Number)

      async function dragInto(label, value, card) {
        await card.scrollIntoViewIfNeeded()
        const locator = targetPage.getByLabel(label)
        await locator.scrollIntoViewIfNeeded()
        await locator.fill('')
        const sourceValue = normalizeNewlines(await card.locator('.card-preview').textContent() ?? '')
        const handleBox = await card.locator('.card-note').boundingBox()
        const targetBox = await locator.boundingBox()
        const browserMetrics = await targetPage.evaluate(() => {
          const border = (window.outerWidth - window.innerWidth) / 2
          return {
            screenX: window.screenX,
            screenY: window.screenY,
            dpr: window.devicePixelRatio,
            contentOffsetX: border,
            contentOffsetY: window.outerHeight - window.innerHeight - border,
          }
        })
        if (!handleBox || !targetBox) throw new Error(channel + ': ' + label + ' 未显示。')
        const startX = Math.round(originX + (handleBox.x + handleBox.width / 2) * appMetrics.dpr)
        const startY = Math.round(originY + (handleBox.y + handleBox.height / 2) * appMetrics.dpr)
        const endX = Math.round(targetOriginX + (browserMetrics.contentOffsetX + targetBox.x + Math.min(targetBox.width / 2, 90)) * browserMetrics.dpr)
        const endY = Math.round(targetOriginY + (browserMetrics.contentOffsetY + targetBox.y + targetBox.height / 2) * browserMetrics.dpr)
        await targetPage.bringToFront()
        await targetPage.evaluate(() => { window.__selfClipLastDrop = null })
        await sourcePage.evaluate(() => { window.__selfClipLastDrag = null })
        pointer('drag', startX, startY, endX, endY)
        await targetPage.waitForTimeout(180)

        const actual = label === '可编辑区域'
          ? await locator.textContent() ?? ''
          : await locator.inputValue()
        const drop = await targetPage.evaluate(() => window.__selfClipLastDrop ?? null)
        const sourceDrag = await sourcePage.evaluate(() => window.__selfClipLastDrag ?? null)
        const stateSynchronized = label !== 'React 受控输入框'
          || (await targetPage.locator('.readout').textContent() ?? '').includes('React state：' + value)
        const outcome = {
          browser: channel,
          target: label,
          sourceValueMatches: sourceValue === normalizeNewlines(value),
          dragStarted: sourceDrag !== null,
          dragPayloadMatches: normalizeNewlines(sourceDrag?.text ?? '') === normalizeNewlines(value),
          draggedTestNoteMatches: sourceDrag?.note === (label === '多行文本框' ? multilineNote : normalNote),
          draggedTestNote: sourceDrag?.note?.startsWith('DND-') ? sourceDrag.note : 'other',
          textMatches: normalizeNewlines(actual) === normalizeNewlines(value),
          payloadMatches: normalizeNewlines(drop?.text ?? '') === normalizeNewlines(value),
          payloadLength: drop?.text.length ?? 0,
          stateSynchronized,
          reportsTextPlain: Array.isArray(drop?.types) && drop.types.length === 1 && drop.types[0] === 'text/plain',
          reportsZeroFiles: drop?.fileCount === 0,
          dropEffect: drop?.dropEffect ?? 'none',
          effectAllowed: drop?.effectAllowed ?? 'none',
          dropTarget: drop?.target ?? 'none',
          defaultPrevented: drop?.defaultPrevented ?? null,
        }
        results.push(outcome)
        console.log(channel + ' / ' + label + ': source=' + (outcome.sourceValueMatches ? '正确' : '异常') +
          ', drag=' + (outcome.dragStarted ? '已启动' : '未启动') +
          ', dragPayload=' + (outcome.dragPayloadMatches ? '正确' : '异常') +
          ', dragNote=' + outcome.draggedTestNote +
          ', text=' + (outcome.textMatches ? '通过' : '未通过') +
          ', payload=' + (outcome.payloadMatches ? '一致' : '不一致') +
          ', payloadLength=' + outcome.payloadLength +
          ', state=' + (outcome.stateSynchronized ? '同步' : '未同步') +
          ', text/plain=' + (outcome.reportsTextPlain ? '有' : '无') +
          ', files=0:' + (outcome.reportsZeroFiles ? '是' : '否') +
          ', dropEffect=' + outcome.dropEffect + ', effectAllowed=' + outcome.effectAllowed +
          ', defaultPrevented=' + outcome.defaultPrevented)
      }

      for (const label of selectedTargets) {
        if (label === 'React 受控输入框' && !targetPage.url().endsWith('/validation/drag-target.html')) {
          await targetPage.goto('http://127.0.0.1:1420/validation/drag-target.html')
          await targetPage.waitForSelector('.target-grid')
          await targetPage.evaluate(() => { document.title = 'SELFCLIP-DROP-SMOKE' })
          await targetPage.waitForFunction(() => document.title === 'SELFCLIP-DROP-SMOKE')
        }
        await dragInto(label, label === '多行文本框' ? multiline : singleLine, label === '多行文本框' ? multilineCard : singleCard)
      }

      if (!targetPage.url().endsWith('/validation/native-target.html')) {
        await targetPage.goto('http://127.0.0.1:1420/validation/native-target.html')
        await targetPage.waitForSelector('.grid')
      }
      const selection = targetPage.getByLabel('选区测试框')
      await singleCard.scrollIntoViewIfNeeded()
      await selection.fill('before|after')
      await selection.evaluate((element) => {
        element.focus()
        element.setSelectionRange(6, 7)
      })
      const selectionBox = await selection.boundingBox()
      const selectionHandleBox = await singleCard.locator('.card-note').boundingBox()
      const browserMetrics = await targetPage.evaluate(() => {
        const border = (window.outerWidth - window.innerWidth) / 2
        return {
          screenX: window.screenX,
          screenY: window.screenY,
          dpr: window.devicePixelRatio,
          contentOffsetX: border,
          contentOffsetY: window.outerHeight - window.innerHeight - border,
        }
      })
      if (!selectionBox || !selectionHandleBox) throw new Error(channel + ': 选区控件未显示。')
      const startX = Math.round(originX + (selectionHandleBox.x + selectionHandleBox.width / 2) * appMetrics.dpr)
      const startY = Math.round(originY + (selectionHandleBox.y + selectionHandleBox.height / 2) * appMetrics.dpr)
      const endX = Math.round(targetOriginX + (browserMetrics.contentOffsetX + selectionBox.x + selectionBox.width * 0.54) * browserMetrics.dpr)
      const endY = Math.round(targetOriginY + (browserMetrics.contentOffsetY + selectionBox.y + selectionBox.height / 2) * browserMetrics.dpr)
      await targetPage.bringToFront()
      await targetPage.evaluate(() => { window.__selfClipLastDrop = null })
      await sourcePage.evaluate(() => { window.__selfClipLastDrag = null })
      pointer('drag', startX, startY, endX, endY)
      const selectedResult = await selection.inputValue()
      results.push({ browser: channel, target: '已有文字及选区', actual: selectedResult })
      console.log(channel + ' / 已有文字及选区: ' + selectedResult)
    } finally {
      await targetBrowser.close()
    }
  }
} finally {
  try {
    for (const note of [normalNote, multilineNote]) {
      const card = sourcePage.locator('.clip-card').filter({ hasText: note }).first()
      if (await card.count()) await card.locator('button[aria-label="删除条目"]').click()
    }
  } finally {
    await sourceBrowser.close()
    const resultPath = fileURLToPath(new URL('windows-drag-results.json', outputDir))
    await writeFile(resultPath, JSON.stringify(results, null, 2) + '\n', 'utf8')
  }
}
