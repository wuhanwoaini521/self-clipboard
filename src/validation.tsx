import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'

declare global {
  interface Window {
    __selfClipLastDrop?: {
      types: string[]
      fileCount: number
      text: string
      dropEffect: string
      effectAllowed: string
      target: string
      defaultPrevented: boolean
    }
  }
}

function DragTargetPage(): React.JSX.Element {
  const [controlled, setControlled] = useState('React 受控输入框')
  const [state, setState] = useState('尚未接收内容')
  const [formats, setFormats] = useState('尚未触发 drop')

  function observeDrop(event: React.DragEvent<HTMLElement>): void {
    const types = Array.from(event.dataTransfer.types)
    const text = event.dataTransfer.getData('text/plain')
    const fileCount = event.dataTransfer.files.length
    window.__selfClipLastDrop = {
      types,
      fileCount,
      text,
      dropEffect: event.dataTransfer.dropEffect,
      effectAllowed: event.dataTransfer.effectAllowed,
      target: event.target instanceof HTMLElement ? event.target.getAttribute('aria-label') || event.target.tagName : 'unknown',
      defaultPrevented: event.defaultPrevented,
    }
    window.setTimeout(() => {
      setFormats('类型：' + (types.join(', ') || '无') + '；文件数：' + fileCount + '；文字长度：' + text.length)
    }, 0)
  }

  function acceptDrag(event: React.DragEvent<HTMLElement>): void {
    event.preventDefault()
  }

  return (
    <main className="validation">
      <header>
        <span className="eyebrow">仅开发验证 · 不进入正式安装包</span>
        <h1>跨应用文本拖放检查</h1>
        <p>将 self-clip 的条目拖入下方目标。检查格式应只有 text/plain，文件数应为 0。</p>
      </header>
      <section className="target-grid" onDragOver={acceptDrag} onDrop={observeDrop}>
        <label>普通文本框<input aria-label="普通文本框" defaultValue="普通输入" /></label>
        <label>密码框<input aria-label="密码框" type="password" defaultValue="演示密码" /></label>
        <label>多行文本框<textarea aria-label="多行文本框" defaultValue="第一行\n第二行" /></label>
        <label>React 受控输入框
          <input aria-label="React 受控输入框" value={controlled} onChange={(event) => setControlled(event.currentTarget.value)} />
        </label>
        <label>可编辑区域<div aria-label="可编辑区域" className="editable" contentEditable suppressContentEditableWarning>可编辑内容</div></label>
        <label>光标与选区测试
          <span className="selection-row">
            <input aria-label="选区测试框" defaultValue="左侧中段右侧" />
            <button type="button" onClick={() => {
              const field = document.querySelector<HTMLInputElement>('[aria-label="选区测试框"]')
              field?.focus()
              field?.setSelectionRange(3, 5)
            }}>选中“中段”</button>
          </span>
        </label>
      </section>
      <section className="readout" aria-live="polite">
        <h2>接收状态</h2>
        <p>{formats}</p>
        <p>React state：{controlled}</p>
        <button type="button" onClick={() => setState(`页面最后更新：${new Date().toLocaleTimeString()}`)}>更新页面状态</button>
        <p>{state}</p>
      </section>
    </main>
  )
}

const style = document.createElement('style')
style.textContent = `
  :root { color-scheme: light; font: 15px/1.5 "Segoe UI", "Microsoft YaHei", sans-serif; color: #1b252d; background: #f2f4f6; }
  * { box-sizing: border-box; }
  body { margin: 0; }
  .validation { width: min(920px, calc(100% - 36px)); margin: 36px auto; }
  header, .readout, .target-grid { background: white; border: 1px solid #dce2e7; border-radius: 12px; padding: 22px; }
  header { margin-bottom: 16px; }
  .eyebrow { color: #1b806e; font-size: 12px; font-weight: 700; }
  h1 { margin: 8px 0 4px; font-size: 26px; }
  p { margin: 8px 0; }
  .target-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
  label { display: flex; flex-direction: column; gap: 8px; font-weight: 600; }
  input, textarea, .editable { width: 100%; min-height: 42px; border: 1px solid #aebbc5; border-radius: 7px; padding: 9px 11px; font: inherit; background: #fff; color: #1b252d; }
  textarea { min-height: 78px; resize: vertical; }
  .editable { min-height: 78px; }
  .selection-row { display: flex; align-items: center; gap: 8px; }
  button { flex: none; border: 1px solid #aebbc5; border-radius: 7px; padding: 9px 11px; font: inherit; color: #1b252d; background: #eef2f4; cursor: pointer; }
  :focus-visible { outline: 3px solid #4ab89e; outline-offset: 2px; }
  .readout { margin-top: 16px; }
  @media(max-width: 680px) { .target-grid { grid-template-columns: 1fr; } }
`
document.head.append(style)
ReactDOM.createRoot(document.getElementById('root')!).render(<DragTargetPage />)
