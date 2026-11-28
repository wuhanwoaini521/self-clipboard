import { chromium } from 'playwright'

if (Number(process.versions.node.split('.')[0]) < 20) {
  throw new Error('Playwright 1.62 验证脚本需要 Node.js 20 或更高版本。')
}

const targetUrl = 'http://127.0.0.1:1420/validation/drag-target.html'
const fixtures = {
  plain: 'QA 中文 user+case@example.test / A-2048',
  secret: 'Fake-Only-Password-42!',
  multiline: '第一行 中文 & <tag>\n第二行  空格\n第三行',
  controlled: '受控更新：user@example.test / 订单 #T-2048',
  editable: 'contenteditable 接收：地址 A-2048',
}

for (const channel of ['chrome', 'msedge']) {
  const browser = await chromium.launch({ channel, headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(targetUrl)
    await page.getByLabel('普通文本框').fill(fixtures.plain)
    await page.getByLabel('密码框').fill(fixtures.secret)
    await page.getByLabel('多行文本框').fill(fixtures.multiline)
    await page.getByLabel('React 受控输入框').fill(fixtures.controlled)
    await page.getByLabel('可编辑区域').fill(fixtures.editable)
    await page.getByRole('button', { name: '选中“中段”' }).click()

    const assertions = await page.evaluate(() => {
      const input = document.querySelector('[aria-label="选区测试框"]')
      return {
        controlledState: document.querySelector('.readout')?.textContent?.includes('React state：受控更新：user@example.test / 订单 #T-2048') ?? false,
        selection: input instanceof HTMLInputElement ? [input.selectionStart, input.selectionEnd] : null,
      }
    })
    if (!assertions.controlledState) throw new Error(`${channel}: React 受控输入状态没有同步。`)
    if (JSON.stringify(assertions.selection) !== JSON.stringify([3, 5])) throw new Error(`${channel}: 选区行为不符合预期。`)
    for (const [label, value] of [
      ['普通文本框', fixtures.plain],
      ['密码框', fixtures.secret],
      ['多行文本框', fixtures.multiline],
      ['React 受控输入框', fixtures.controlled],
      ['可编辑区域', fixtures.editable],
    ]) {
      const actual = await page.getByLabel(label).inputValue().catch(async () => page.getByLabel(label).textContent())
      if (actual !== value) throw new Error(`${channel}: ${label} 内容未保留。`)
    }
    console.log(`${channel}: 验证页文本框、密码框、textarea、contenteditable、受控状态与选区检查通过（不代表真实跨应用拖放）。`)
  } finally {
    await browser.close()
  }
}
