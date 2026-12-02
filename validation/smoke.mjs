import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const outputDirectory = new URL('../output/playwright/', import.meta.url)
await mkdir(outputDirectory, { recursive: true })

const browser = await chromium.launch({ headless: true })
try {
  const context = await browser.newContext({ viewport: { width: 380, height: 760 }, deviceScaleFactor: 1 })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:1420' })
  const page = await context.newPage()
  page.setDefaultTimeout(5_000)
  page.setDefaultNavigationTimeout(30_000)
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto('http://127.0.0.1:1420/', { waitUntil: 'load' })
  await assert.doesNotReject(() => page.getByText('self-clip', { exact: true }).waitFor())
  await page.getByRole('button', { name: '拖动调整窗口大小' }).waitFor()
  await page.getByRole('button', { name: '新增', exact: true }).click()
  const editorFields = await page.locator('input,textarea').evaluateAll((elements) => elements.map((element) => ({ tag: element.tagName, id: element.id, disabled: element.hasAttribute('disabled') })))
  assert.ok(editorFields.some((field) => field.id === 'item-note'), `备注输入框应已挂载：${JSON.stringify(editorFields)}`)
  await page.getByRole('textbox', { name: '实际值' }).fill('虚构测试账号\norder #A-2048')
  await page.locator('#item-note').fill('演示敏感账号')
  await page.getByLabel('敏感内容，默认遮挡显示').check()
  await page.getByRole('button', { name: '保存条目' }).click()

  async function clickCardMenuItem(card, name) {
    await card.getByRole('button', { name: '条目操作' }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }

  const historyCard = page.locator('.history-list .clip-card').first()
  await historyCard.waitFor()
  assert.equal(await historyCard.getByText('••••••••••••').count(), 1, '敏感值应默认遮挡')
  assert.equal(await historyCard.getByText('虚构测试账号\norder #A-2048').count(), 0, '敏感值不应直接显示')

  await clickCardMenuItem(historyCard, '临时显示 8 秒')
  assert.equal(await historyCard.locator('.card-preview').textContent(), '虚构测试账号\norder #A-2048', '临时显示应呈现真实值')
  await clickCardMenuItem(historyCard, '立即遮挡')
  assert.equal(await historyCard.getByText('••••••••••••').count(), 1, '手动遮挡应立即生效')
  await historyCard.locator('.card-preview').click()
  assert.equal(await page.locator('.detail-value').textContent(), '••••••••••••', '详情窗口也应默认遮挡')
  await page.getByRole('button', { name: '显示 8 秒' }).click()
  assert.equal(await page.locator('.detail-value').textContent(), '虚构测试账号\norder #A-2048', '详情窗口应短暂显示实际值')
  await page.getByRole('button', { name: '关闭对话框' }).click()

  const dragResult = await historyCard.evaluate((element) => {
    const dataTransfer = new DataTransfer()
    element.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    const result = { types: [...dataTransfer.types], text: dataTransfer.getData('text/plain'), files: dataTransfer.files.length }
    element.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }))
    return result
  })
  assert.deepEqual(dragResult, {
    types: ['text/plain'],
    text: '虚构测试账号\norder #A-2048',
    files: 0,
  }, '拖放必须只带实际 text/plain 值且使用复制语义')

  await clickCardMenuItem(historyCard, '复制实际值')
  const copiedValue = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copiedValue.replaceAll('\r\n', '\n'), '虚构测试账号\norder #A-2048', '复制应写入实际值；浏览器剪贴板可能按 Windows 规范化换行')
  assert.equal(await page.locator('.history-list .clip-card').count(), 1, '自身复制不得重复收集')

  await clickCardMenuItem(historyCard, '固定到常用')
  assert.equal(await page.locator('.pinned-list .clip-card').count(), 1, '固定条目应移动到独立区域')
  await page.getByRole('button', { name: '新增', exact: true }).click()
  await page.getByRole('textbox', { name: '实际值' }).fill('普通历史演示文本')
  await page.locator('#item-note').fill('普通历史')
  await page.getByRole('button', { name: '保存条目' }).click()
  await page.getByRole('button', { name: '新增', exact: true }).click()
  await page.getByRole('textbox', { name: '实际值' }).fill('Fake-Only-Password-42!')
  await page.locator('#item-note').fill('测试密码')
  await page.getByLabel('敏感内容，默认遮挡显示').check()
  await page.getByRole('button', { name: '保存条目' }).click()
  await page.getByRole('button', { name: '新增', exact: true }).click()
  await page.getByRole('textbox', { name: '实际值' }).fill('qa-account@example.test')
  await page.locator('#item-note').fill('测试账号')
  await page.getByRole('button', { name: '保存条目' }).click()

  const accountCard = page.locator('.history-list .clip-card').filter({ hasText: '测试账号' })
  const passwordCard = page.locator('.history-list .clip-card').filter({ hasText: '测试密码' })
  await clickCardMenuItem(accountCard, '选择为并排左侧')
  await page.getByText('已选左侧条目；选择同一分区的另一项放在右侧。').waitFor()
  await clickCardMenuItem(passwordCard, '放在右侧')
  const pairedRow = page.locator('.history-list .paired-row')
  assert.equal(await pairedRow.locator('.clip-card').count(), 2, '两项应在同一行并排显示')
  assert.deepEqual(await pairedRow.locator('.card-note').allTextContents(), ['测试账号', '测试密码'], '先选条目在左，后选条目在右')
  const pairPositions = await pairedRow.locator('.clip-card').evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().x))
  assert.ok(pairPositions[0] < pairPositions[1], '账号卡片应位于密码卡片左侧')
  assert.equal(await page.getByText('Fake-Only-Password-42!', { exact: true }).count(), 0, '敏感值在并排视图中仍须遮挡')
  await page.setViewportSize({ width: 340, height: 620 })
  await pairedRow.hover()
  const overflow = await pairedRow.locator('.clip-card').evaluateAll((cards) => cards.some((card) => card.scrollWidth > card.clientWidth))
  assert.equal(overflow, false, '340px 窗口中的并排卡片操作应完整容纳')
  await page.screenshot({ path: fileURLToPath(new URL('paired-ui.png', outputDirectory)) })
  await clickCardMenuItem(pairedRow.locator('.clip-card').first(), '取消并排显示')
  assert.equal(await page.locator('.history-list .paired-row').count(), 0, '解除并排后两项应恢复为独立条目')

  await page.getByRole('button', { name: '更多选项' }).click()
  await page.getByRole('menuitem', { name: '切换到浅色主题' }).click()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light', '浅色主题开关应生效')
  await page.getByRole('button', { name: '更多选项' }).click()
  await page.getByRole('menuitem', { name: '切换到深色主题' }).click()

  await page.setViewportSize({ width: 340, height: 620 })
  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
  assert.equal(hasHorizontalOverflow, false, '最小宽度不应出现横向溢出')
  await page.locator('.toast').waitFor({ state: 'detached' })
  await page.locator('.history-list .clip-card').first().hover()
  await page.screenshot({ path: fileURLToPath(new URL('self-clip-smoke.png', outputDirectory)), fullPage: false })

  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.getByRole('button', { name: '清空历史' }).click()
  assert.equal(await page.locator('.history-list .clip-card').count(), 0, '清空只删除普通历史')
  assert.equal(await page.locator('.pinned-list .clip-card').count(), 1, '清空不得删除固定条目')

  await page.goto('http://127.0.0.1:1420/validation/drag-target.html', { waitUntil: 'load' })
  await page.getByRole('heading', { name: '跨应用文本拖放检查' }).waitFor()
  await page.getByRole('textbox', { name: 'React 受控输入框' }).fill('React 状态验证')
  await page.getByText('React state：React 状态验证', { exact: true }).waitFor()
  assert.deepEqual(pageErrors, [], '页面运行中不应出现未处理错误')
  await context.close()
} finally {
  await browser.close()
}

process.stdout.write('Playwright 1.62 UI smoke passed: create/edit, masking, text/plain payload, copy, pin, manual left/right pairing, unpair, clear scope, theme, width, and validation page.\n')
