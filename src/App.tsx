import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, FormEvent, JSX, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { listen } from '@tauri-apps/api/event'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { availableMonitors, getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window'
import { LogicalSize, PhysicalPosition, PhysicalSize } from '@tauri-apps/api/dpi'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  Columns2,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  HelpCircle,
  LockKeyhole,
  Moon,
  MoreHorizontal,
  MoreVertical,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  Search,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import type { ClipboardCapture, ClipItem, SettingsLoad } from './types'
import { COLLAPSED_FALLBACK_GAP, collapsedChromeHeight, collapsedListHeight, collapsedSizeRequestIsCurrent, collapsedWindowHeight } from './lib/collapsed-layout'
import {
  collectClipboardText,
  clearItemPair,
  limitHistoryItems,
  makeClipItem,
  maskSensitiveValue,
  matchesSearch,
  MAX_ITEM_CHARS,
  pairItems,
  setPlainTextDragPayload,
} from './lib/clip-utils'

type DialogState =
  | { kind: 'edit'; itemId?: string }
  | { kind: 'details'; itemId: string }
  | { kind: 'clear' }
  | { kind: 'hide' }
  | { kind: 'help' }
  | { kind: 'exit' }
  | null

type PairSection = 'pinned' | 'history'
interface PairSelection {
  itemId: string
  section: PairSection
}

type DropPosition = 'before' | 'left' | 'right' | 'after' | 'swap'
type CardDragPoint = Pick<DragEvent<HTMLElement>, 'currentTarget' | 'clientX' | 'clientY' | 'preventDefault'>
type PointerDragResult = { kind: 'cancelled' | 'pasted' } | { kind: 'inside'; x: number; y: number }

interface CardDropTarget {
  itemId: string
  section: PairSection
  position: DropPosition
}

interface Draft {
  value: string
  note: string
  sensitive: boolean
}

const EMPTY_DRAFT: Draft = { value: '', note: '', sensitive: false }
const MAX_PINNED_ITEMS = 200

function blocksCardDrag(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('button:not(.card-preview),[data-no-drag]'))
}

function keepWindowOnScreen(): Promise<void> {
  return (async () => {
    const appWindow = getCurrentWindow()
    const [position, size, monitors] = await Promise.all([
      appWindow.outerPosition(),
      appWindow.outerSize(),
      availableMonitors(),
    ])
    if (monitors.length === 0) return

    const area = monitors.find((monitor) => {
      const work = monitor.workArea
      const overlapWidth = Math.max(0, Math.min(position.x + size.width, work.position.x + work.size.width) - Math.max(position.x, work.position.x))
      const overlapHeight = Math.max(0, Math.min(position.y + size.height, work.position.y + work.size.height) - Math.max(position.y, work.position.y))
      return overlapWidth * overlapHeight >= 8_000
    })
    if (area) return

    const fallback = await primaryMonitor() ?? monitors[0]
    if (!fallback) return
    const work = fallback.workArea
    const width = Math.min(size.width, Math.max(340, work.size.width - 32))
    const height = Math.min(size.height, Math.max(180, work.size.height - 32))
    const x = Math.max(work.position.x + 16, work.position.x + work.size.width - width - 16)
    const y = work.position.y + 16
    if (width !== size.width || height !== size.height) {
      await appWindow.setSize(new PhysicalSize(width, height))
    }
    await appWindow.setPosition(new PhysicalPosition(x, y))
  })()
}

function getDropPosition(event: CardDragPoint): DropPosition {
  const bounds = event.currentTarget.getBoundingClientRect()
  const vertical = (event.clientY - bounds.top) / Math.max(bounds.height, 1)
  if (vertical < 0.28) return 'before'
  if (vertical > 0.72) return 'after'
  return getHorizontalDropPosition(event)
}

function getHorizontalDropPosition(event: CardDragPoint): 'left' | 'right' {
  const bounds = event.currentTarget.getBoundingClientRect()
  return event.clientX < bounds.left + bounds.width / 2 ? 'left' : 'right'
}

function reorderClipItems(items: ClipItem[], draggedId: string, targetId: string, position: 'before' | 'after'): ClipItem[] {
  const groups: ClipItem[][] = []
  const consumed = new Set<string>()
  for (const item of items) {
    if (consumed.has(item.id)) continue
    const partner = item.pairId ? items.find((candidate) => candidate.id !== item.id && candidate.pairId === item.pairId) : undefined
    const group = partner ? [item, partner] : [item]
    group.forEach((entry) => consumed.add(entry.id))
    groups.push(group)
  }

  const sourceIndex = groups.findIndex((group) => group.some((item) => item.id === draggedId))
  const targetIndex = groups.findIndex((group) => group.some((item) => item.id === targetId))
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return items
  if ((position === 'before' && sourceIndex + 1 === targetIndex) || (position === 'after' && targetIndex + 1 === sourceIndex)) return items

  const source = groups.splice(sourceIndex, 1)[0]
  if (!source) return items
  const nextTargetIndex = groups.findIndex((group) => group.some((item) => item.id === targetId))
  groups.splice(nextTargetIndex + (position === 'after' ? 1 : 0), 0, source)
  return groups.flat()
}

function pairClipItemsByDrop(items: ClipItem[], draggedId: string, targetId: string, draggedSide: 'left' | 'right'): ClipItem[] {
  const pairId = crypto.randomUUID()
  return draggedSide === 'left'
    ? pairItems(items, draggedId, targetId, pairId)
    : pairItems(items, targetId, draggedId, pairId)
}

function swapPairSides(items: ClipItem[], firstId: string, secondId: string): ClipItem[] {
  const first = items.find((item) => item.id === firstId)
  const second = items.find((item) => item.id === secondId)
  if (!first?.pairId || first.pairId !== second?.pairId) return items
  const firstSide = first.pairSide ?? 'left'
  const secondSide = second.pairSide ?? 'right'
  return items.map((item) => item.id === firstId
    ? { ...item, pairSide: secondSide }
    : item.id === secondId
      ? { ...item, pairSide: firstSide }
      : item)
}

function App(): JSX.Element {
  const desktop = useMemo(() => isTauri(), [])
  const [history, setHistoryState] = useState<ClipItem[]>([])
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [pinned, setPinnedState] = useState<ClipItem[]>([])
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  const [alwaysOnTop, setAlwaysOnTop] = useState(true)
  const [directDragPaste, setDirectDragPaste] = useState(true)
  const [savingDragPreference, setSavingDragPreference] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')
  const [collapsed, setCollapsed] = useState(false)
  const [search, setSearch] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [detailVisible, setDetailVisible] = useState(false)
  const [toast, setToast] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [storageWarning, setStorageWarning] = useState('')
  const [dropTarget, setDropTarget] = useState<CardDropTarget | null>(null)
  const [pairingTarget, setPairingTarget] = useState<PairSelection | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [cardMenuOpen, setCardMenuOpen] = useState(false)
  const draggingIdRef = useRef<string | null>(null)
  const draggingSectionRef = useRef<PairSection | null>(null)
  const pointerInternalRef = useRef(false)
  const pinnedRef = useRef<ClipItem[]>([])
  const historyRef = useRef<ClipItem[]>([])
  const historySaveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const quitAppRef = useRef<() => Promise<void>>(async () => {})
  const searchRef = useRef<HTMLInputElement>(null)
  const expandedHeightRef = useRef(760)
  const pinnedListRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const collapsedUserSizedRef = useRef(false)
  const collapsedSizeGenerationRef = useRef(0)
  const collapsedRef = useRef(false)
  collapsedRef.current = collapsed
  const appliedCollapsedWindowHeightRef = useRef<number | null>(null)
  const [collapsedUserSized, setCollapsedUserSized] = useState(false)
  const toastTimerRef = useRef<number | undefined>(undefined)
  const detailRevealTimerRef = useRef<number | undefined>(undefined)
  const revealTimersRef = useRef<Record<string, number>>({})
  historyRef.current = history

  function setHistory(nextItems: ClipItem[] | ((current: ClipItem[]) => ClipItem[])): void {
    setHistoryState((current) => {
      const items = typeof nextItems === 'function' ? nextItems(current) : nextItems
      const pinnedValues = new Set(pinnedRef.current.map((item) => item.value))
      const normalized = limitHistoryItems(items.filter((item) => !pinnedValues.has(item.value)))
      return normalized.length === current.length && normalized.every((item, index) => item === current[index])
        ? current
        : normalized
    })
  }

  function setPinned(items: ClipItem[]): void {
    pinnedRef.current = items
    setPinnedState(items)
    setHistory((current) => current)
  }

  function showToast(message: string): void {
    setToast(message)
    if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(''), 2800)
  }

  function startWindowResize(event: PointerEvent<HTMLButtonElement>): void {
    if (collapsed && event.button === 0) {
      collapsedSizeGenerationRef.current += 1
      collapsedUserSizedRef.current = true
      appliedCollapsedWindowHeightRef.current = null
      setCollapsedUserSized(true)
      if (pinnedListRef.current) pinnedListRef.current.style.maxHeight = ''
    }
    if (!desktop || event.button !== 0) return
    event.preventDefault()
    void getCurrentWindow().startResizeDragging('SouthEast').catch(() => showToast('窗口大小调整失败。'))
  }

  function receiveClipboardText(capture: ClipboardCapture): void {
    const value = capture.text
    if (pausedRef.current || value.length === 0) return
    if (value.length > MAX_ITEM_CHARS) {
      showToast('这段文字超过单条 10 万字符限制，未加入历史。')
      return
    }
    setHistory((current) => collectClipboardText(current, value, new Date().toISOString(), capture.html))
  }

  async function savePinned(items: ClipItem[]): Promise<void> {
    if (!desktop) return
    try {
      await invoke('save_pinned_items', { items })
      setStorageWarning('')
    } catch (error) {
      const message = typeof error === 'string' ? error : '固定条目未能写入磁盘。'
      setStorageWarning(message)
      showToast(`固定条目已留在当前会话，但保存失败：${message}`)
    }
  }

  async function saveHistory(items: ClipItem[]): Promise<void> {
    if (!desktop) return
    try {
      await invoke('save_history_items', { items })
      setStorageWarning('')
    } catch (error) {
      const message = typeof error === 'string' ? error : '剪贴板历史未能写入磁盘。'
      setStorageWarning(message)
      showToast(`剪贴板历史已留在当前会话，但保存失败：${message}`)
    }
  }

  async function flushAndExit(): Promise<void> {
    try {
      await historySaveQueueRef.current.catch(() => undefined)
      if (historyLoaded) await saveHistory(historyRef.current)
      await invoke('exit_app')
    } catch {
      showToast('退出应用失败。')
    }
  }
  quitAppRef.current = flushAndExit

  useEffect(() => {
    let disposed = false
    const cleanups: Array<() => void> = []
    let geometryTimer: number | undefined

    async function attach(promise: Promise<() => void>): Promise<void> {
      const unlisten = await promise
      if (disposed) unlisten()
      else cleanups.push(unlisten)
    }

    async function initializeDesktop(): Promise<void> {
      if (!desktop) return
      await attach(listen('request-exit', () => { void quitAppRef.current() }))

      const [pinResult, historyResult, settingsResult] = await Promise.allSettled([
        invoke<ClipItem[]>('load_pinned_items'),
        invoke<ClipItem[]>('load_history_items'),
        invoke<SettingsLoad>('load_app_settings'),
      ])
      if (disposed) return
      const warnings: string[] = []
      if (pinResult.status === 'fulfilled') setPinned(pinResult.value)
      else warnings.push(typeof pinResult.reason === 'string' ? pinResult.reason : '固定条目读取失败，原文件已保留。')
      if (historyResult.status === 'fulfilled') setHistory(limitHistoryItems(historyResult.value))
      else warnings.push(typeof historyResult.reason === 'string' ? historyResult.reason : '剪贴板历史读取失败，原文件已保留。')
      setHistoryLoaded(true)

      await attach(listen<ClipboardCapture>('clipboard-text', ({ payload }) => receiveClipboardText(payload)))
      await attach(listen<string>('clipboard-error', ({ payload }) => showToast(payload)))
      await attach(listen<string>('runtime-error', ({ payload }) => showToast(payload)))
      await attach(listen('close-to-tray', () => setDialog({ kind: 'hide' })))

      const settings = settingsResult.status === 'fulfilled'
        ? settingsResult.value
        : { settings: { alwaysOnTop: true, theme: 'dark', directDragPaste: true, geometry: null }, warning: typeof settingsResult.reason === 'string' ? settingsResult.reason : '应用设置读取失败。' }
      if (settings.warning) warnings.push(settings.warning)
      if (warnings.length > 0) {
        setStorageWarning(warnings.join(' '))
        showToast(warnings.join(' '))
      }
      setAlwaysOnTop(settings.settings.alwaysOnTop)
      setTheme(settings.settings.theme === 'light' ? 'light' : 'dark')
      setDirectDragPaste(settings.settings.directDragPaste)

      const appWindow = getCurrentWindow()
      if (settings.settings.geometry) {
        const geometry = settings.settings.geometry
        await appWindow.setSize(new PhysicalSize(geometry.width, geometry.height))
        await appWindow.setPosition(new PhysicalPosition(geometry.x, geometry.y))
      }
      await appWindow.setAlwaysOnTop(settings.settings.alwaysOnTop)
      await keepWindowOnScreen()

      await attach(appWindow.onMoved(scheduleSaveGeometry))
      await attach(appWindow.onResized(scheduleSaveGeometry))
      const pending = await invoke<ClipboardCapture | null>('take_pending_clipboard')
      if (pending !== null) receiveClipboardText(pending)
      if (!disposed) await appWindow.show()
      if (!disposed) await invoke('enable_edge_hide')
    }

    function scheduleSaveGeometry(): void {
      if (geometryTimer !== undefined) window.clearTimeout(geometryTimer)
      geometryTimer = window.setTimeout(async () => {
        try {
          await invoke('save_window_geometry')
        } catch {
          showToast('窗口位置未能保存；本次使用仍可继续。')
        }
      }, 450)
    }

    void initializeDesktop().catch((error: unknown) => {
      const message = typeof error === 'string' ? error : '桌面功能初始化失败，请重新启动应用。'
      showToast(message)
      if (desktop) void getCurrentWindow().show().catch(() => showToast('窗口无法显示，请从系统托盘重新打开。'))
    })

    return () => {
      disposed = true
      for (const cleanup of cleanups) cleanup()
      if (geometryTimer !== undefined) window.clearTimeout(geometryTimer)
      if (toastTimerRef.current !== undefined) window.clearTimeout(toastTimerRef.current)
      if (detailRevealTimerRef.current !== undefined) window.clearTimeout(detailRevealTimerRef.current)
      for (const timer of Object.values(revealTimersRef.current)) window.clearTimeout(timer)
    }
  }, [desktop])

  useEffect(() => {
    if (!desktop || !historyLoaded) return
    const itemsToSave = history
    historySaveQueueRef.current = historySaveQueueRef.current.then(
      () => saveHistory(itemsToSave),
      () => saveHistory(itemsToSave),
    )
  }, [desktop, history, historyLoaded])

  useEffect(() => {
    if (!desktop) return
    void invoke('set_edge_hide_blocked', { blocked: dialog !== null || menuOpen || isDragging || cardMenuOpen })
      .catch(() => showToast('贴边隐藏状态更新失败。'))
  }, [desktop, dialog, menuOpen, isDragging, cardMenuOpen])

  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme
  }, [theme])

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchRef.current?.focus()
      }
      if (event.key === 'Escape') {
        if (desktop && draggingIdRef.current) void invoke('cancel_compatibility_drag')
        setDialog(null)
        setMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [desktop])

  const visiblePinned = pinned.filter((item) => matchesSearch(item, search))
  const visibleHistory = history.filter((item) => matchesSearch(item, search))
  const dialogItem = dialog?.kind === 'edit' || dialog?.kind === 'details'
    ? [...pinned, ...history].find((item) => item.id === dialog.itemId)
    : undefined

  function openEditor(item?: ClipItem): void {
    setDraft(item ? { value: item.value, note: item.note, sensitive: item.sensitive } : EMPTY_DRAFT)
    setDialog({ kind: 'edit', itemId: item?.id })
  }

  function handleSaveItem(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (draft.value.length === 0) {
      showToast('内容不能为空。')
      return
    }
    if (draft.value.length > MAX_ITEM_CHARS) {
      showToast('单条内容不能超过 10 万字符。')
      return
    }
    if (draft.note.length > 500) {
      showToast('备注不能超过 500 个字符。')
      return
    }

    const now = new Date().toISOString()
    const isEditing = dialog?.kind === 'edit' && dialog.itemId !== undefined
    const existing = isEditing ? [...pinned, ...history].find((item) => item.id === dialog.itemId) : undefined
    const keepHtml = existing !== undefined && existing.value === draft.value && !draft.sensitive
    const nextItem: ClipItem = existing
      ? { ...existing, ...draft, html: keepHtml ? existing.html ?? null : null, updatedAt: now }
      : { ...makeClipItem(draft.value, now), note: draft.note, sensitive: draft.sensitive }

    if (isEditing && existing) {
      const nextPinned = pinned.map((item) => item.id === nextItem.id ? nextItem : item)
      const nextHistory = history.map((item) => item.id === nextItem.id ? nextItem : item)
      setPinned(nextPinned)
      setHistory(nextHistory)
      if (pinned.some((item) => item.id === nextItem.id)) void savePinned(nextPinned)
    } else {
      setHistory((current) => limitHistoryItems([nextItem, ...current]))
    }
    setDialog(null)
    showToast(isEditing ? '内容已更新。' : '条目已添加。')
  }

  function togglePinned(item: ClipItem): void {
    if (pinned.some((entry) => entry.id === item.id)) {
      const unpairedPinned = clearItemPair(pinned, item.id)
      const movedItem = unpairedPinned.find((entry) => entry.id === item.id) ?? item
      const nextPinned = unpairedPinned.filter((entry) => entry.id !== item.id)
      setPinned(nextPinned)
      setHistory((current) => limitHistoryItems([movedItem, ...current.filter((entry) => entry.id !== item.id)]))
      void savePinned(nextPinned)
      if (pairingTarget?.itemId === item.id) setPairingTarget(null)
      showToast('已取消固定，条目回到本次历史。')
      return
    }
    if (pinned.length >= MAX_PINNED_ITEMS) {
      showToast(`最多固定 ${MAX_PINNED_ITEMS} 条内容。`)
      return
    }
    const unpairedHistory = clearItemPair(history, item.id)
    const movedItem = unpairedHistory.find((entry) => entry.id === item.id) ?? item
    const nextPinned = [{ ...movedItem, pairId: null, pairSide: null }, ...pinned]
    setPinned(nextPinned)
    setHistory(unpairedHistory.filter((entry) => entry.id !== item.id))
    void savePinned(nextPinned)
    if (pairingTarget?.itemId === item.id) setPairingTarget(null)
    showToast('已固定到常用条目。')
  }

  function deleteItem(item: ClipItem): void {
    if (pinned.some((entry) => entry.id === item.id)) {
      const nextPinned = clearItemPair(pinned, item.id).filter((entry) => entry.id !== item.id)
      setPinned(nextPinned)
      void savePinned(nextPinned)
    } else {
      setHistory((current) => clearItemPair(current, item.id).filter((entry) => entry.id !== item.id))
    }
    if (pairingTarget?.itemId === item.id) setPairingTarget(null)
    if (dialog?.kind === 'details' && dialog.itemId === item.id) setDialog(null)
    showToast('条目已删除。')
  }

  function requestPair(item: ClipItem, section: PairSection): void {
    const collection = section === 'pinned' ? pinned : history
    if (item.pairId) {
      const next = clearItemPair(collection, item.id)
      if (section === 'pinned') {
        setPinned(next)
        void savePinned(next)
      } else {
        setHistory(next)
      }
      setPairingTarget(null)
      showToast('已取消并排显示。')
      return
    }

    if (!pairingTarget) {
      setPairingTarget({ itemId: item.id, section })
      showToast('已选为左侧；再选择同一分区的右侧条目。')
      return
    }
    if (pairingTarget.itemId === item.id) {
      setPairingTarget(null)
      showToast('已取消并排选择。')
      return
    }
    if (pairingTarget.section !== section) {
      showToast('请在同一分区内选择右侧条目。')
      return
    }

    const next = pairItems(collection, pairingTarget.itemId, item.id, crypto.randomUUID())
    if (section === 'pinned') {
      setPinned(next)
      void savePinned(next)
    } else {
      setHistory(next)
    }
    setPairingTarget(null)
    showToast('已并排显示：先选的在左，后选的在右。')
  }

  async function copyItem(item: ClipItem): Promise<void> {
    try {
      if (desktop) {
        await invoke('copy_text', { value: item.value, html: item.sensitive ? null : item.html ?? null, sensitive: item.sensitive })
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(item.value)
      } else {
        throw new Error('当前浏览器未授予剪贴板写入权限。')
      }
      setCopiedId(item.id)
      window.setTimeout(() => setCopiedId((current) => current === item.id ? null : current), 1300)
    } catch {
      showToast('复制失败，请检查剪贴板权限。')
    }
  }

  function startDrag(event: DragEvent<HTMLElement>, item: ClipItem, section: PairSection): void {
    if (blocksCardDrag(event.target)) {
      event.preventDefault()
      return
    }
    setPlainTextDragPayload(event.dataTransfer, item.value)
    draggingIdRef.current = item.id
    draggingSectionRef.current = section
    setIsDragging(true)
  }

  function dragOverCard(event: CardDragPoint, item: ClipItem, section: PairSection): void {
    const sourceId = draggingIdRef.current
    if (!sourceId) return
    event.preventDefault()
    if (draggingSectionRef.current !== section || sourceId === item.id) {
      setDropTarget(null)
      return
    }
    const collection = section === 'pinned' ? pinnedRef.current : historyRef.current
    const dragged = collection.find((entry) => entry.id === sourceId)
    const samePair = Boolean(dragged?.pairId && dragged.pairId === item.pairId)
    const position = samePair ? 'swap' : getDropPosition(event)
    setDropTarget((current) => current?.itemId === item.id && current.section === section && current.position === position
      ? current
      : { itemId: item.id, section, position })
  }

  function dropOnCard(event: CardDragPoint, item: ClipItem, section: PairSection): void {
    const sourceId = draggingIdRef.current
    if (!sourceId) return
    event.preventDefault()
    setDropTarget(null)
    if (sourceId === item.id) return

    const sourceSection = draggingSectionRef.current
    if (!sourceSection) return
    if (sourceSection !== section) {
      showToast('请在同一分区内调整顺序或并排显示。')
      return
    }

    const collection = section === 'pinned' ? pinnedRef.current : historyRef.current
    const dragged = collection.find((entry) => entry.id === sourceId)
    const samePair = Boolean(dragged?.pairId && dragged.pairId === item.pairId)
    const position = samePair ? 'swap' : getDropPosition(event)
    if (position === 'swap') {
      const next = swapPairSides(collection, sourceId, item.id)
      if (next === collection) return
      if (section === 'pinned') {
        setPinned(next)
        void savePinned(next)
      } else {
        setHistory(next)
      }
      setPairingTarget(null)
      return
    }
    if (position === 'left' || position === 'right') {
      const next = pairClipItemsByDrop(collection, sourceId, item.id, position)
      if (next === collection) return
      if (section === 'pinned') {
        setPinned(next)
        void savePinned(next)
      } else {
        setHistory(next)
      }
      setPairingTarget(null)
      showToast(samePair ? '已调整并排条目的左右位置。' : `已并排显示，拖动条目在${position === 'left' ? '左' : '右'}侧。`)
      return
    }

    const next = reorderClipItems(collection, sourceId, item.id, position)
    if (next === collection) return
    if (section === 'pinned') {
      setPinned(next)
      void savePinned(next)
    } else {
      setHistory(next)
    }
    setPairingTarget(null)
    showToast('条目顺序已调整。')
  }

  function finishDrag(): void {
    pointerInternalRef.current = false
    draggingIdRef.current = null
    draggingSectionRef.current = null
    setDropTarget(null)
    setIsDragging(false)
  }

  function cardAtPoint(x: number, y: number): { item: ClipItem; section: PairSection; event: CardDragPoint } | null {
    const card = document.elementFromPoint(x, y)?.closest<HTMLElement>('.clip-card')
    const section = card?.dataset['section']
    if (!card || section !== 'history' && section !== 'pinned') return null
    const item = (section === 'history' ? historyRef.current : pinnedRef.current).find((entry) => entry.id === card.dataset['clipId'])
    return item ? { item, section, event: { currentTarget: card, clientX: x, clientY: y, preventDefault() {} } } : null
  }

  function pointerDragMove(event: PointerEvent<HTMLElement>): void {
    if (!pointerInternalRef.current || !draggingIdRef.current) return
    const target = cardAtPoint(event.clientX, event.clientY)
    if (target) dragOverCard(target.event, target.item, target.section)
    else setDropTarget(null)
  }

  async function compatibilityDrag(item: ClipItem, section: PairSection, allowInternal: boolean): Promise<void> {
    if (!desktop) {
      showToast('Alt 拖动粘贴仅在 Windows 桌面版可用。')
      return
    }
    if (draggingIdRef.current) return
    draggingIdRef.current = item.id
    draggingSectionRef.current = section
    pointerInternalRef.current = allowInternal
    setIsDragging(true)
    if (!allowInternal) showToast('拖到目标输入位置，松手后松开 Alt；按 Esc 取消。')
    try {
      const result = await invoke<PointerDragResult>('compatibility_drag', { value: item.value, html: item.sensitive ? null : item.html ?? null, sensitive: item.sensitive, allowInternal })
      if (result.kind === 'pasted') showToast('已发送粘贴；系统剪贴板已更新。')
      if (result.kind === 'inside') {
        const target = cardAtPoint(result.x, result.y)
        if (target) dropOnCard(target.event, target.item, target.section)
      }
    } catch (error) {
      showToast(String(error))
    } finally {
      finishDrag()
    }
  }

  function closeDialog(): void {
    setDialog(null)
    setDetailVisible(false)
    if (detailRevealTimerRef.current !== undefined) window.clearTimeout(detailRevealTimerRef.current)
  }

  function quitApp(): void {
    if (desktop) void quitAppRef.current()
    else closeDialog()
  }

  function toggleDetailVisibility(): void {
    const next = !detailVisible
    setDetailVisible(next)
    if (detailRevealTimerRef.current !== undefined) window.clearTimeout(detailRevealTimerRef.current)
    if (next) {
      detailRevealTimerRef.current = window.setTimeout(() => {
        setDetailVisible(false)
        detailRevealTimerRef.current = undefined
      }, 8_000)
    }
  }

  async function toggleAlwaysOnTop(): Promise<void> {
    const next = !alwaysOnTop
    setAlwaysOnTop(next)
    if (!desktop) return
    try {
      await getCurrentWindow().setAlwaysOnTop(next)
      await invoke('save_always_on_top', { enabled: next })
    } catch {
      showToast('置顶状态已应用，但未能保存到下次启动。')
    }
  }

  async function toggleTheme(): Promise<void> {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    setMenuOpen(false)
    if (!desktop) return
    try {
      await invoke('save_theme', { theme: next })
    } catch {
      showToast('主题已切换，但未能保存到下次启动。')
    }
  }

  async function toggleDirectDragPaste(): Promise<void> {
    if (savingDragPreference) return
    const next = !directDragPaste
    setSavingDragPreference(true)
    try {
      if (desktop) await invoke('save_direct_drag_paste', { enabled: next })
      setDirectDragPaste(next)
      showToast(next ? '直接拖动粘贴已开启；拖出面板松手即可粘贴。' : '已恢复普通拖放；Alt 拖动仍可兼容粘贴。')
    } catch {
      showToast('拖动方式未能保存，请重试。')
    } finally {
      setSavingDragPreference(false)
    }
  }

  async function toggleCollapsed(): Promise<void> {
    const next = !collapsed
    if (next) expandedHeightRef.current = window.innerHeight
    else collapsedSizeGenerationRef.current += 1
    if (next && pairingTarget?.section === 'history') setPairingTarget(null)
    setCollapsed(next)
    if (!desktop || next) return
    try {
      await getCurrentWindow().setSize(new LogicalSize(Math.round(window.innerWidth), expandedHeightRef.current))
    } catch {
      showToast('窗口大小调整失败，请从右下角拖动边框调整。')
    }
  }

  function revealBriefly(itemId: string): void {
    const next = !revealed[itemId]
    const timer = revealTimersRef.current[itemId]
    if (timer !== undefined) window.clearTimeout(timer)
    setRevealed((current) => ({ ...current, [itemId]: next }))
    if (next) {
      revealTimersRef.current[itemId] = window.setTimeout(() => {
        setRevealed((current) => ({ ...current, [itemId]: false }))
        delete revealTimersRef.current[itemId]
      }, 8_000)
    } else {
      delete revealTimersRef.current[itemId]
    }
  }

  const filteredPinned = visiblePinned
  const filteredHistory = visibleHistory

  useLayoutEffect(() => {
    const list = pinnedListRef.current
    const shell = shellRef.current
    const clearWindowTarget = (): void => {
      appliedCollapsedWindowHeightRef.current = null
      shell?.removeAttribute('data-collapsed-window-height')
    }
    if (!collapsed) {
      collapsedUserSizedRef.current = false
      if (collapsedUserSized) setCollapsedUserSized(false)
      if (list) list.style.maxHeight = ''
      clearWindowTarget()
      return
    }
    if (collapsedUserSizedRef.current) {
      if (list) list.style.maxHeight = ''
      clearWindowTarget()
      return
    }
    if (!list || !shell) return
    const heights = [...list.querySelectorAll<HTMLElement>(':scope > *')].map((element) => element.getBoundingClientRect().height)
    const style = getComputedStyle(list)
    const parsedGap = Number.parseFloat(style.rowGap || style.gap)
    const gap = Number.isFinite(parsedGap) && parsedGap >= 0 ? parsedGap : COLLAPSED_FALLBACK_GAP
    const listHeight = collapsedListHeight(heights, gap)
    const paddingTop = Number.parseFloat(style.paddingTop)
    const paddingBottom = Number.parseFloat(style.paddingBottom)
    const verticalPadding = (Number.isFinite(paddingTop) && paddingTop > 0 ? paddingTop : 0)
      + (Number.isFinite(paddingBottom) && paddingBottom > 0 ? paddingBottom : 0)
    list.style.maxHeight = `${listHeight + verticalPadding}px`
    const section = shell.querySelector('.pinned-section')
    const footer = shell.querySelector('.status-footer')
    const above = list.getBoundingClientRect().top - shell.getBoundingClientRect().top
    const sectionPaddingBottom = section instanceof HTMLElement ? Number.parseFloat(getComputedStyle(section).paddingBottom) : 0
    const footerHeight = footer instanceof HTMLElement ? footer.getBoundingClientRect().height : 0
    const shellBorderBottom = Number.parseFloat(getComputedStyle(shell).borderBottomWidth)
    const windowHeight = collapsedWindowHeight(collapsedChromeHeight({
      above,
      sectionPaddingBottom,
      footerHeight,
      shellBorderBottom,
    }), list.clientHeight)
    shell.setAttribute('data-collapsed-window-height', String(windowHeight))
    if (!desktop || appliedCollapsedWindowHeightRef.current === windowHeight) return
    collapsedSizeGenerationRef.current += 1
    const generation = collapsedSizeGenerationRef.current
    appliedCollapsedWindowHeightRef.current = windowHeight
    void getCurrentWindow().setSize(new LogicalSize(Math.round(window.innerWidth), windowHeight)).then(() => {
      if (collapsedSizeRequestIsCurrent(generation, collapsedSizeGenerationRef.current, collapsedRef.current, collapsedUserSizedRef.current)) return
      if (!collapsedRef.current && !collapsedUserSizedRef.current) {
        return getCurrentWindow().setSize(new LogicalSize(Math.round(window.innerWidth), expandedHeightRef.current))
      }
      return undefined
    }).catch(() => {
      if (appliedCollapsedWindowHeightRef.current === windowHeight) appliedCollapsedWindowHeightRef.current = null
      showToast('窗口大小调整失败，请从右下角拖动边框调整。')
    })
  }, [collapsed, collapsedUserSized, filteredPinned, search, paused, storageWarning, desktop])
  const hasResults = filteredPinned.length + filteredHistory.length > 0

  function renderClipCard(item: ClipItem, pinnedSection: boolean): JSX.Element {
    const section: PairSection = pinnedSection ? 'pinned' : 'history'
    return <ClipCard
      key={item.id}
      item={item}
      pinned={pinnedSection}
      revealed={Boolean(revealed[item.id])}
      copied={copiedId === item.id}
      dropPosition={dropTarget?.itemId === item.id && dropTarget.section === section ? dropTarget.position : null}
      pairingTarget={pairingTarget?.itemId === item.id}
      pairingCandidate={Boolean(pairingTarget && pairingTarget.itemId !== item.id && pairingTarget.section === (pinnedSection ? 'pinned' : 'history'))}
      paired={Boolean(item.pairId)}
      section={section}
      directDragPaste={desktop && directDragPaste}
      onDragStart={(event, entry) => startDrag(event, entry, section)}
      onDragOver={(event) => dragOverCard(event, item, section)}
      onDrop={(event) => dropOnCard(event, item, section)}
      onDragEnd={finishDrag}
      onCompatibilityDrag={(entry, allowInternal) => compatibilityDrag(entry, section, allowInternal)}
      onPointerDragMove={pointerDragMove}
      onCopy={copyItem}
      onPin={togglePinned}
      onEdit={openEditor}
      onDelete={deleteItem}
      onReveal={revealBriefly}
      onPair={() => requestPair(item, pinnedSection ? 'pinned' : 'history')}
      onDetails={(entry) => { setDetailVisible(false); setDialog({ kind: 'details', itemId: entry.id }) }}
      onMenuOpenChange={setCardMenuOpen}
    />
  }

  function renderClipItems(items: ClipItem[], pinnedSection: boolean): ReactNode[] {
    const consumed = new Set<string>()
    return items.map((item) => {
      if (consumed.has(item.id)) return null
      const partner = item.pairId
        ? items.find((candidate) => candidate.id !== item.id && candidate.pairId === item.pairId)
        : undefined
      if (partner && item.pairId) {
        consumed.add(item.id)
        consumed.add(partner.id)
        const left = item.pairSide === 'left' ? item : partner
        const right = left.id === item.id ? partner : item
        return (
          <div className="paired-row" role="group" aria-label="并排条目" key={item.pairId}>
            {renderClipCard(left, pinnedSection)}
            {renderClipCard(right, pinnedSection)}
          </div>
        )
      }
      consumed.add(item.id)
      return renderClipCard(item, pinnedSection)
    })
  }

  return (
    <div className={`app-shell${collapsed ? ' is-collapsed' : ''}${collapsed && collapsedUserSized ? ' is-collapsed-fill' : ''}`} ref={shellRef}>
      <header className="topbar">
        <div className="brand-area">
          <div className="window-drag-handle" title="拖动此处移动窗口" aria-hidden="true">
            <GripVertical size={14} />
          </div>
          <div className="brand-copy">
            <strong>self-clip</strong>
          </div>
        </div>
        <nav className="toolbar" aria-label="窗口与监听设置">
          <button className={`icon-button ${alwaysOnTop ? 'is-active' : ''}`} onClick={() => void toggleAlwaysOnTop()} aria-label={alwaysOnTop ? '取消置顶' : '置顶窗口'} title={alwaysOnTop ? '取消置顶' : '置顶窗口'}>
            <Pin size={14} />
          </button>
          <button className={`icon-button ${paused ? 'is-warning' : ''}`} onClick={() => setPaused((value) => !value)} aria-label={paused ? '恢复剪贴板监听' : '暂停剪贴板监听'} title={paused ? '恢复监听' : '暂停监听'}>
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>
          <button className="icon-button" onClick={() => void toggleCollapsed()} aria-expanded={!collapsed} aria-label={collapsed ? '展开面板' : '收起面板'} title={collapsed ? '展开' : '收起'}>
            {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          <div className="menu-wrap">
            <button className="icon-button" onClick={() => setMenuOpen((value) => !value)} aria-label="更多选项" title="更多选项" aria-expanded={menuOpen}>
              <MoreHorizontal size={15} />
            </button>
            {menuOpen && (
              <div className="menu-popover" role="menu">
                <button role="menuitemcheckbox" aria-checked={directDragPaste} disabled={savingDragPreference} onClick={() => void toggleDirectDragPaste()} title="开启后拖出面板松手即粘贴，会更新系统剪贴板；面板内仍可排序和并排">
                  <Copy size={15} />直接拖动粘贴<span className="menu-check">{directDragPaste && <Check size={14} />}</span>
                </button>
                <button role="menuitem" onClick={() => { void toggleTheme() }}>
                  {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
                  切换到{theme === 'dark' ? '浅色' : '深色'}主题
                </button>
                <button role="menuitem" onClick={() => { setDialog({ kind: 'help' }); setMenuOpen(false) }}><HelpCircle size={15} />使用说明与限制</button>
                <button role="menuitem" className="menu-danger" onClick={() => { setDialog({ kind: 'exit' }); setMenuOpen(false) }}><X size={15} />退出 self-clip</button>
              </div>
            )}
          </div>
          <button className="icon-button close-button" onClick={() => setDialog({ kind: 'hide' })} aria-label="收起到系统托盘" title="收起到系统托盘">
            <X size={14} />
          </button>
        </nav>
      </header>

      {paused && <div className="paused-banner" role="status"><Pause size={13} />剪贴板监听已暂停</div>}
      {storageWarning && <div className="storage-banner" role="status"><AlertCircle size={14} /><span>{storageWarning}</span></div>}

      <section className="search-row" aria-label="搜索剪贴板条目">
        <Search size={16} aria-hidden="true" />
        <input ref={searchRef} value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder="搜索备注或内容" aria-label="搜索备注或内容" />
        <kbd>Ctrl K</kbd>
      </section>

      {pairingTarget && (
        <div className="pairing-banner" role="status">
          <Columns2 size={14} aria-hidden="true" />
          <span>已选左侧条目；选择同一分区的另一项放在右侧。</span>
          <button type="button" className="text-button" onClick={() => setPairingTarget(null)}>取消</button>
        </div>
      )}

      <section className="section-block pinned-section" aria-labelledby="pinned-heading">
        <SectionHeading id="pinned-heading" title="常用条目" count={filteredPinned.length} icon={<Pin size={14} />} action={<button className="text-button" onClick={() => openEditor()}><Plus size={15} />新增</button>} />
        <div className="item-list pinned-list" ref={pinnedListRef}>
          {renderClipItems(filteredPinned, true)}
          {filteredPinned.length === 0 && <div className="section-empty">{search ? '没有匹配的固定条目' : '固定的常用内容会显示在这里'}</div>}
        </div>
      </section>

      {!collapsed && (
        <>
          <section className="section-block history-section" aria-labelledby="history-heading">
            <SectionHeading id="history-heading" title="最近复制" count={filteredHistory.length} icon={<Clock3 size={14} />} action={history.length > 0 ? <button className="text-button muted-action" onClick={() => setDialog({ kind: 'clear' })}><Trash2 size={14} />清空</button> : null} />
            <div className="item-list history-list">
              {renderClipItems(filteredHistory, false)}
              {filteredHistory.length === 0 && <div className="empty-state">
                <div className="empty-icon"><Copy size={20} /></div>
                <strong>{search ? '没有匹配内容' : paused ? '监听已暂停' : '等待复制文字'}</strong>
                <span>{search ? '换个关键词试试。' : paused ? '恢复监听后，新复制的文本会出现在这里。' : '复制测试账号、地址或订单号，它会自动出现在这里。'}</span>
                {!search && <button className="text-button" onClick={() => openEditor()}><Plus size={15} />手动添加一条</button>}
              </div>}
            </div>
          </section>
          {!hasResults && search && <p className="no-results">没有找到匹配的条目。</p>}
        </>
      )}
      <footer className="status-footer">
        <span className={paused ? 'status-indicator is-paused' : 'status-indicator'} />
        <span>{paused ? '监听暂停' : desktop ? '监听中' : '开发预览'}</span>
        <span className="footer-divider" />
        <span>{collapsed ? `${history.length} 条历史已收起` : '历史加密保留 100 条'}</span>
        <span className="footer-spacer" />
        <button className="footer-add" onClick={() => openEditor()} aria-label="新增条目"><Plus size={15} /></button>
      </footer>

      {toast && <div className="toast" role="status"><Check size={15} /><span>{toast}</span></div>}

      <button className="resize-handle" type="button" aria-label="拖动调整窗口大小" title="拖动调整窗口大小" onPointerDown={startWindowResize} />

      {dialog?.kind === 'edit' && (
        <Modal title={dialog.itemId ? '编辑条目' : '新增条目'} onClose={closeDialog}>
          <form className="editor-form" onSubmit={handleSaveItem}>
            <label htmlFor="item-value">实际值</label>
            <textarea id="item-value" autoFocus maxLength={MAX_ITEM_CHARS} value={draft.value} onChange={(event) => { const value = event.currentTarget.value; setDraft((current) => ({ ...current, value })) }} placeholder="输入要拖放或复制的文本" rows={5} />
            <div className="field-hint">保留空格与换行；最多 100,000 个字符。</div>
            <label htmlFor="item-note">备注 <span className="optional-label">可选</span></label>
            <input id="item-note" maxLength={500} value={draft.note} onChange={(event) => { const note = event.currentTarget.value; setDraft((current) => ({ ...current, note })) }} placeholder="例如：测试账号 / 待付款订单" />
            <label className="check-row"><input type="checkbox" checked={draft.sensitive} onChange={(event) => { const sensitive = event.currentTarget.checked; setDraft((current) => ({ ...current, sensitive })) }} /><LockKeyhole size={15} /><span>敏感内容，默认遮挡显示</span></label>
            <div className="dialog-actions"><button type="button" className="button-secondary" onClick={closeDialog}>取消</button><button type="submit" className="button-primary">保存条目</button></div>
          </form>
        </Modal>
      )}

      {dialog?.kind === 'details' && dialogItem && (
        <Modal title={dialogItem.note || '完整内容'} onClose={closeDialog}>
          <div className="details-meta">
            {dialogItem.sensitive && <span className="sensitive-tag"><LockKeyhole size={12} />敏感内容</span>}
            <button className="text-button" onClick={toggleDetailVisibility}>{detailVisible ? <EyeOff size={14} /> : <Eye size={14} />}{detailVisible ? '8 秒后遮挡' : '显示 8 秒'}</button>
          </div>
          <pre className="detail-value">{dialogItem.sensitive && !detailVisible ? maskSensitiveValue(dialogItem.value) : dialogItem.value}</pre>
          <div className="dialog-actions">
            <button className="button-secondary" onClick={() => togglePinned(dialogItem)}><Pin size={15} />{pinned.some((item) => item.id === dialogItem.id) ? '取消固定' : '固定'}</button>
            <button className="button-primary" onClick={() => void copyItem(dialogItem)}><Copy size={15} />复制实际值</button>
          </div>
        </Modal>
      )}

      {dialog?.kind === 'clear' && (
        <ConfirmDialog title="清空普通历史？" description={`将删除 ${history.length} 条普通历史。常用固定条目不会改变。此操作无法撤销。`} cancelLabel="保留历史" confirmLabel="清空历史" onCancel={closeDialog} onConfirm={() => { setHistory([]); setPairingTarget((current) => current?.section === 'history' ? null : current); closeDialog(); showToast('普通历史已清空。') }} />
      )}
      {dialog?.kind === 'hide' && (
        <ConfirmDialog title="收起到系统托盘？" description="收起后 self-clip 会继续在后台运行。直接关闭会退出应用；普通历史和固定条目都会保留。" cancelLabel="继续使用" extraAction={{ label: '直接关闭', onClick: quitApp }} confirmLabel="收起到托盘" onCancel={closeDialog} onConfirm={() => { closeDialog(); if (desktop) void invoke('save_window_geometry').catch(() => showToast('窗口位置未能保存；本次使用仍可继续。')).finally(() => getCurrentWindow().hide().catch(() => showToast('收起失败，请从系统托盘重试。'))) }} />
      )}
      {dialog?.kind === 'exit' && (
        <ConfirmDialog title="退出 self-clip？" description="退出后普通历史和固定条目都会保留，下次打开仍可继续使用。" cancelLabel="继续使用" confirmLabel="退出应用" onCancel={closeDialog} onConfirm={quitApp} />
      )}
      {dialog?.kind === 'help' && (
        <Modal title="使用说明与限制" onClose={closeDialog}>
          <div className="help-content">
            <p>复制文字后会自动出现在“最近复制”。从面板再次复制或直接拖动粘贴时，会把原来的超链接一起写回；普通拖动仍然只发送纯文本。改过正文或标为敏感后，只保留纯文本。备注不会被拖出。敏感内容在界面遮挡，但复制和拖放仍使用实际值。</p>
            <p>最近 100 条普通历史和常用条目都会跨重启保存，并使用 Windows 用户级 DPAPI 加密。深浅主题也会记住。敏感遮挡只影响显示，不改变实际值。</p>
            <p>将窗口拖到屏幕左、右或上边缘，鼠标移开后自动隐藏；移到留下的窄边即可展开。拖离边缘可取消贴边隐藏，托盘菜单“显示面板”也可展开。多屏之间的接缝不自动隐藏。</p>
            <p>从备注或内容预览处均可拖动；单击内容预览可查看详情。普通拖动需要目标支持纯文本拖放，Zed 等应用可能只接受文件拖放。</p>
            <p>“更多选项”中的“直接拖动粘贴”默认开启：拖到面板外的可编辑位置，松手即粘贴，不需要 Alt；面板内仍可排序、并排和交换左右。关闭后恢复普通拖放，仍可按 Alt 拖动兼容粘贴。</p>
            <p>粘贴会点击松手位置并发送 Ctrl+V，更新系统剪贴板；使用条目实际值，点击可能改变原有选区。按 Esc 可取消；拖回面板不会对外粘贴。只读控件、拦截粘贴或以更高权限运行的应用仍可能无法输入。</p>
          </div>
          <div className="dialog-actions"><button className="button-primary" onClick={closeDialog}>知道了</button></div>
        </Modal>
      )}
    </div>
  )
}

interface SectionHeadingProps {
  id: string
  title: string
  count: number
  icon: ReactNode
  action: ReactNode
}

function SectionHeading({ id, title, count, icon, action }: SectionHeadingProps): JSX.Element {
  return <div className="section-heading">
    <div className="section-title" id={id}>{icon}<span>{title}</span><span className="count-pill">{count}</span></div>
    {action}
  </div>
}

interface ClipCardProps {
  item: ClipItem
  pinned: boolean
  revealed: boolean
  copied: boolean
  dropPosition: DropPosition | null
  pairingTarget: boolean
  pairingCandidate: boolean
  paired: boolean
  section: PairSection
  directDragPaste: boolean
  onDragStart: (event: DragEvent<HTMLElement>, item: ClipItem) => void
  onDragOver: (event: DragEvent<HTMLElement>) => void
  onDrop: (event: DragEvent<HTMLElement>) => void
  onDragEnd: () => void
  onCompatibilityDrag: (item: ClipItem, allowInternal: boolean) => Promise<void>
  onPointerDragMove: (event: PointerEvent<HTMLElement>) => void
  onCopy: (item: ClipItem) => Promise<void>
  onPin: (item: ClipItem) => void
  onEdit: (item: ClipItem) => void
  onDelete: (item: ClipItem) => void
  onReveal: (itemId: string) => void
  onPair: () => void
  onDetails: (item: ClipItem) => void
  onMenuOpenChange: (open: boolean) => void
}

function ClipCard({ item, pinned, revealed, copied, dropPosition, pairingTarget, pairingCandidate, paired, section, directDragPaste, onDragStart, onDragOver, onDrop, onDragEnd, onCompatibilityDrag, onPointerDragMove, onCopy, onPin, onEdit, onDelete, onReveal, onPair, onDetails, onMenuOpenChange }: ClipCardProps): JSX.Element {
  const [actionsOpen, setActionsOpen] = useState(false)
  const [menuPosition, setMenuPosition] = useState({ left: 8, top: 8, maxHeight: 210 })
  const actionMenuRef = useRef<HTMLDivElement>(null)
  const actionPopoverRef = useRef<HTMLDivElement>(null)
  const compatibilityGestureRef = useRef(false)
  const dragBlockedRef = useRef(false)
  const pointerStartRef = useRef({ x: 0, y: 0, moved: false, alt: false })
  const preview = item.sensitive && !revealed ? maskSensitiveValue(item.value) : item.value
  const hasNote = item.note.trim().length > 0
  const pairLabel = paired ? '取消并排显示' : pairingTarget ? '取消左侧选择' : pairingCandidate ? '放在右侧' : '选择为并排左侧'

  useEffect(() => {
    if (!actionsOpen) return
    onMenuOpenChange(true)
    return () => onMenuOpenChange(false)
  }, [actionsOpen, onMenuOpenChange])

  useEffect(() => {
    if (!actionsOpen) return
    function closeOutside(event: globalThis.PointerEvent): void {
      if (event.target instanceof Node && (actionMenuRef.current?.contains(event.target) || actionPopoverRef.current?.contains(event.target))) return
      setActionsOpen(false)
    }
    function closeOnViewportChange(event: Event): void {
      if (event.target instanceof Node && actionPopoverRef.current?.contains(event.target)) return
      setActionsOpen(false)
    }
    window.addEventListener('pointerdown', closeOutside)
    window.addEventListener('resize', closeOnViewportChange)
    window.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      window.removeEventListener('pointerdown', closeOutside)
      window.removeEventListener('resize', closeOnViewportChange)
      window.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [actionsOpen])

  function stopCardKey(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === ' ') event.stopPropagation()
  }

  function beginPointerGesture(event: PointerEvent<HTMLElement>): void {
    compatibilityGestureRef.current = false
    dragBlockedRef.current = blocksCardDrag(event.target)
    pointerStartRef.current = { x: event.clientX, y: event.clientY, moved: false, alt: event.altKey }
    if (event.button !== 0 || !(directDragPaste || event.altKey) || dragBlockedRef.current) return
    event.preventDefault()
    compatibilityGestureRef.current = true
    const captureTarget = (event.target instanceof Element ? event.target.closest<HTMLElement>('.card-preview') : null) ?? event.currentTarget
    captureTarget.setPointerCapture(event.pointerId)
    void onCompatibilityDrag(item, !event.altKey)
  }

  function movePointerGesture(event: PointerEvent<HTMLElement>): void {
    if (!compatibilityGestureRef.current || !(event.buttons & 1)) return
    const start = pointerStartRef.current
    start.moved ||= Math.max(Math.abs(event.clientX - start.x), Math.abs(event.clientY - start.y)) * window.devicePixelRatio >= 6
    if (start.moved) onPointerDragMove(event)
  }

  function beginDrag(event: DragEvent<HTMLElement>): void {
    if (dragBlockedRef.current || compatibilityGestureRef.current || event.altKey) {
      event.preventDefault()
      return
    }
    onDragStart(event, item)
  }

  function toggleActionMenu(event: MouseEvent<HTMLButtonElement>): void {
    if (actionsOpen) {
      setActionsOpen(false)
      return
    }
    const buttonBounds = event.currentTarget.getBoundingClientRect()
    const margin = 8
    const menuWidth = Math.min(164, window.innerWidth - margin * 2)
    const estimatedMenuHeight = item.sensitive ? 184 : 155
    const spaceAbove = Math.max(0, buttonBounds.top - margin)
    const spaceBelow = Math.max(0, window.innerHeight - buttonBounds.bottom - margin)
    const opensUp = spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow
    const availableSpace = opensUp ? spaceAbove : spaceBelow
    const maxHeight = Math.max(72, Math.min(210, availableSpace - 4, window.innerHeight - margin * 2))
    const top = opensUp
      ? Math.max(margin, buttonBounds.top - maxHeight - 4)
      : Math.min(window.innerHeight - maxHeight - margin, buttonBounds.bottom + 4)
    const left = Math.max(margin, Math.min(window.innerWidth - menuWidth - margin, buttonBounds.right - menuWidth))
    setMenuPosition({ left, top, maxHeight })
    setActionsOpen(true)
  }

  return (
    <>
    <article className={`clip-card${actionsOpen ? ' is-menu-open' : ''}${pairingTarget ? ' is-pairing-target' : ''}${dropPosition ? ` is-drop-${dropPosition}` : ''}`} data-clip-id={item.id} data-section={section} draggable onPointerDown={beginPointerGesture} onPointerMove={movePointerGesture} onPointerCancel={() => { if (compatibilityGestureRef.current) void invoke('cancel_compatibility_drag') }} onDragStart={beginDrag} onDragOver={onDragOver} onDrop={onDrop} onDragEnd={onDragEnd} title="拖到卡片上方或下方调整顺序；拖到中部左侧或右侧并排；拖到伙伴卡片交换左右；直接拖动粘贴开启时，拖出面板松手即粘贴" aria-label="可拖动条目：拖到上方或下方调整顺序，拖到中部左侧或右侧并排，拖到并排伙伴卡片交换左右位置">
      <button className="card-preview" draggable onClick={(event) => { if (!compatibilityGestureRef.current || !pointerStartRef.current.moved && !pointerStartRef.current.alt || event.detail === 0) onDetails(item) }} onKeyDown={stopCardKey} aria-label={hasNote ? `查看完整内容：${item.note}` : '查看完整内容'} title="单击查看详情；拖出面板按当前设置复制或粘贴">
        <span className={hasNote ? 'card-note' : 'card-value'}>{hasNote ? item.note : preview}</span>
      </button>
      {item.sensitive && <span className="sensitive-tag" title="敏感内容"><LockKeyhole size={12} /></span>}
      <div className="card-menu" ref={actionMenuRef}>
        <button className={`card-menu-toggle${actionsOpen ? ' is-open' : ''}`} type="button" onClick={toggleActionMenu} aria-label="条目操作" title="条目操作" aria-haspopup="menu" aria-expanded={actionsOpen} data-no-drag>
          <MoreVertical size={15} />
        </button>
      </div>
    </article>
    {actionsOpen && createPortal(
      <div ref={actionPopoverRef} className="card-actions" role="menu" aria-label="条目操作" style={{ left: menuPosition.left, top: menuPosition.top, maxHeight: menuPosition.maxHeight }}>
        <button className={`card-action ${copied ? 'is-success' : ''}`} type="button" role="menuitem" onClick={() => { setActionsOpen(false); void onCopy(item) }} title={copied ? '已复制' : '复制实际值'} data-no-drag>{copied ? <Check size={14} /> : <Copy size={14} />}<span>{copied ? '已复制' : '复制实际值'}</span></button>
        {item.sensitive && <button className="card-action" type="button" role="menuitem" onClick={() => { setActionsOpen(false); onReveal(item.id) }} title={revealed ? '立即遮挡' : '临时显示 8 秒'} data-no-drag>{revealed ? <EyeOff size={14} /> : <Eye size={14} />}<span>{revealed ? '立即遮挡' : '临时显示 8 秒'}</span></button>}
        <button className={`card-action ${pinned ? 'is-pinned' : ''}`} type="button" role="menuitem" onClick={() => { setActionsOpen(false); onPin(item) }} title={pinned ? '取消固定' : '固定到常用'} data-no-drag><Pin size={14} /><span>{pinned ? '取消固定' : '固定到常用'}</span></button>
        <button className={`card-action ${paired ? 'is-paired' : ''}${pairingTarget ? ' is-pairing-target' : ''}`} type="button" role="menuitem" onClick={() => { setActionsOpen(false); onPair() }} title={pairLabel} data-no-drag><Columns2 size={14} /><span>{pairLabel}</span></button>
        <button className="card-action" type="button" role="menuitem" onClick={() => { setActionsOpen(false); onEdit(item) }} title="编辑条目" data-no-drag><Pencil size={14} /><span>编辑条目</span></button>
        <button className="card-action is-danger" type="button" role="menuitem" onClick={() => { setActionsOpen(false); onDelete(item) }} title="删除条目" data-no-drag><Trash2 size={14} /><span>删除条目</span></button>
      </div>,
      document.body,
    )}
    </>
  )
}

interface ModalProps {
  title: string
  onClose: () => void
  children: ReactNode
}

function Modal({ title, onClose, children }: ModalProps): JSX.Element {
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <header className="modal-header"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="关闭对话框"><X size={17} /></button></header>
      {children}
    </section>
  </div>
}

interface ConfirmDialogProps {
  title: string
  description: string
  cancelLabel: string
  extraAction?: { label: string; onClick: () => void }
  confirmLabel: string
  onCancel: () => void
  onConfirm: () => void
}

function ConfirmDialog({ title, description, cancelLabel, extraAction, confirmLabel, onCancel, onConfirm }: ConfirmDialogProps): JSX.Element {
  return <Modal title={title} onClose={onCancel}>
    <div className="confirm-copy"><span className="confirm-icon"><AlertCircle size={18} /></span><p>{description}</p></div>
    <div className="dialog-actions"><button className="button-secondary" onClick={onCancel}>{cancelLabel}</button>{extraAction && <button className="button-danger" onClick={extraAction.onClick}>{extraAction.label}</button>}<button className="button-primary" onClick={onConfirm}>{confirmLabel}</button></div>
  </Modal>
}

export default App
