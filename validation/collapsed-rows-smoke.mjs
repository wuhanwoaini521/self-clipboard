import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 380, height: 760 }, deviceScaleFactor: 1 })
  page.setDefaultTimeout(8_000)
  await page.goto('http://127.0.0.1:1420/', { waitUntil: 'load' })
  await page.getByText('self-clip', { exact: true }).waitFor()

  async function addPinned(note) {
    await page.getByRole('button', { name: '新增', exact: true }).click()
    await page.getByRole('textbox', { name: '实际值' }).fill(`value-${note}`)
    await page.locator('#item-note').fill(note)
    await page.getByRole('button', { name: '保存条目' }).click()
    const historyCard = page.locator('.history-list .clip-card').filter({ hasText: note })
    await historyCard.getByRole('button', { name: '条目操作' }).click()
    await page.getByRole('menuitem', { name: '固定到常用' }).click()
    await historyCard.waitFor({ state: 'detached' })
  }

  async function metrics() {
    return page.locator('.pinned-list').evaluate((list) => {
      const children = [...list.children]
      const style = getComputedStyle(list)
      const gap = Number.parseFloat(style.rowGap || style.gap)
      const listRect = list.getBoundingClientRect()
      const paddingTop = Number.parseFloat(style.paddingTop) || 0
      const paddingBottom = Number.parseFloat(style.paddingBottom) || 0
      return {
        clientHeight: list.clientHeight,
        contentHeight: list.clientHeight - paddingTop - paddingBottom,
        gap,
        heights: children.map((element) => element.getBoundingClientRect().height),
        bottoms: children.map((element) => element.getBoundingClientRect().bottom),
        listBottom: listRect.bottom,
        listTop: listRect.top,
        paddingTop,
        paddingBottom,
        classes: children.map((element) => element.className),
      }
    })
  }

  function expectedHeight(heights, gap, count) {
    const rows = heights.slice(0, count)
    return Math.ceil(rows.reduce((sum, height) => sum + height, 0) + gap * Math.max(rows.length - 1, 0))
  }

  async function assertThreeRows() {
    const measured = await metrics()
    const expected = expectedHeight(measured.heights, measured.gap, 3)
    assert.ok(Math.abs(measured.contentHeight - expected) <= 1, `三行高度应为 ${expected}，实际 ${measured.contentHeight}`)
    const thirdBottom = measured.bottoms[2]
    const contentBottom = measured.listTop + measured.paddingTop + measured.contentHeight
    assert.ok(thirdBottom <= contentBottom + 1, `第三行下沿 ${thirdBottom} 应落在内容区 ${contentBottom} 内`)
    assert.ok(measured.bottoms[3] > measured.listBottom + 1, '第 4 行应留在可视区之外')
  }

  for (const note of ['row-1', 'row-2', 'row-3', 'row-4']) await addPinned(note)
  await page.getByRole('button', { name: '收起面板' }).click()
  await page.getByText('最近复制', { exact: true }).waitFor({ state: 'hidden' })
  await assertThreeRows()

  const readWindowTarget = () => page.evaluate(() => {
    const shell = document.querySelector('.app-shell')
    const list = document.querySelector('.pinned-list')
    const section = document.querySelector('.pinned-section')
    const footer = document.querySelector('.status-footer')
    if (!(shell instanceof HTMLElement) || !(list instanceof HTMLElement) || !(section instanceof HTMLElement) || !(footer instanceof HTMLElement)) {
      return null
    }
    const finite = (value) => Number.isFinite(value) && value > 0 ? value : 0
    const above = list.getBoundingClientRect().top - shell.getBoundingClientRect().top
    const sectionPaddingBottom = Number.parseFloat(getComputedStyle(section).paddingBottom)
    const footerHeight = footer.getBoundingClientRect().height
    const shellBorderBottom = Number.parseFloat(getComputedStyle(shell).borderBottomWidth)
    const chrome = Math.ceil(finite(above) + finite(sectionPaddingBottom) + finite(footerHeight) + finite(shellBorderBottom))
    const windowHeight = Math.max(160, Math.ceil(chrome + list.clientHeight))
    return { windowHeight, actual: shell.getAttribute('data-collapsed-window-height'), listHeight: list.clientHeight }
  })

  const beforePause = await readWindowTarget()
  assert.ok(beforePause, '收起后应能量到窗口目标')
  assert.equal(beforePause.actual, String(beforePause.windowHeight))
  await page.getByRole('button', { name: '暂停剪贴板监听' }).click()
  await assertThreeRows()
  const duringPause = await readWindowTarget()
  assert.ok(duringPause)
  assert.ok(Number(duringPause.actual) >= Number(beforePause.actual) + 30, '暂停条应把窗口目标至少增高 30')
  await page.getByRole('button', { name: '恢复剪贴板监听' }).click()

  await page.getByRole('textbox', { name: '搜索备注或内容' }).fill('row-4')
  const searched = await metrics()
  assert.equal(searched.heights.length, 1, '搜索后应只剩一个可视区域')
  assert.ok(Math.abs(searched.contentHeight - expectedHeight(searched.heights, searched.gap, 1)) <= 1, '搜索到一条时高度应等于这一行')
  await page.getByRole('textbox', { name: '搜索备注或内容' }).fill('')
  await assertThreeRows()

  await page.getByRole('button', { name: '拖动调整窗口大小' }).dispatchEvent('pointerdown', { button: 0 })
  const unlocked = await metrics()
  assert.ok(unlocked.bottoms[3] <= unlocked.listBottom + 1, '接管后第 4 行应进入可视区')
  assert.equal(await page.locator('.app-shell').getAttribute('data-collapsed-window-height'), null)
  await page.getByRole('button', { name: '展开面板' }).click()
  await page.getByText('最近复制', { exact: true }).waitFor()
  await page.getByRole('button', { name: '收起面板' }).click()
  await assertThreeRows()

  const pinnedCards = page.locator('.pinned-list .clip-card')
  const pinnedCount = await pinnedCards.count()
  for (let index = 0; index < pinnedCount; index += 1) {
    await page.locator('.pinned-list .clip-card').first().getByRole('button', { name: '条目操作' }).click()
    await page.getByRole('menuitem', { name: '取消固定' }).click()
  }
  const empty = page.locator('.pinned-list .section-empty')
  await empty.waitFor()
  const emptyBox = await empty.boundingBox()
  const emptyMetrics = await metrics()
  assert.ok(emptyBox && Math.abs(emptyMetrics.contentHeight - emptyBox.height) <= 1, '空状态应完整占住列表可视高度')

  await page.getByRole('button', { name: '展开面板' }).click()
  for (const note of ['row-1', 'row-2', 'row-3', 'row-4']) await addPinned(note)
  await page.getByRole('button', { name: '收起面板' }).click()
  await page.locator('.pinned-list .clip-card').nth(0).getByRole('button', { name: '条目操作' }).click()
  await page.getByRole('menuitem', { name: '选择为并排左侧' }).click()
  await page.locator('.pinned-list .clip-card').nth(1).getByRole('button', { name: '条目操作' }).click()
  await page.getByRole('menuitem', { name: '放在右侧' }).click()
  const paired = await metrics()
  assert.match(paired.classes[0], /paired-row/)
  assert.ok(Math.abs(paired.contentHeight - expectedHeight(paired.heights, paired.gap, 3)) <= 1, '并排行只算一个可视区域')
} finally {
  await browser.close()
}
