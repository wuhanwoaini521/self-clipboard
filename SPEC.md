# self-clip 规格

本文是架构与约定的合同。实现、补丁和验收都对照本文；行为与本文冲突时先改规格，再改代码。

面向测试人员的 Windows 桌面剪贴板面板：监听系统复制、整理最近历史与常用条目，支持搜索、备注、敏感遮挡、复制和纯文本拖放。平台限定 Windows 10 22H2 / Windows 11 x64。

## 1. 分层

```
React 面板 (src/)                 Tauri 宿主 (src-tauri/src/)
  App.tsx  界面与会话状态            lib.rs         命令、托盘、退出、Acrylic
  clip-utils.ts  纯函数规则          clipboard.rs   WM_CLIPBOARDUPDATE
  types.ts 前后端共享形状            storage.rs     DPAPI 条目 + settings.json
  styles.css 主题与可读性            edge_hide.rs   贴边隐藏 / 展开
```

依赖方向：前端只通过 `invoke` 与事件接触 Rust；Rust 不渲染界面。`clip-utils.ts` 不得依赖 Tauri。存储与剪贴板监听不得依赖 React。

开发预览页 `src/validation.tsx` 与 `validation/` 不进入生产 `dist/`。

## 2. 文件职责

| 文件 | 允许改动的范围 | 不允许 |
| --- | --- | --- |
| `src/types.ts` | `ClipItem`、`AppSettings`、`AppTheme`、窗口几何的 TypeScript 形状 | 业务逻辑、样式 |
| `src/lib/clip-utils.ts` | 历史去重/限长、并排、搜索、遮挡、拖放载荷 | I/O、Tauri |
| `src/App.tsx` | 会话状态、对话框文案、命令调用、拖放手势 | DPAPI、贴边几何计算 |
| `src/styles.css` | 主题变量、对比度、最小宽度、布局 | 行为逻辑 |
| `src-tauri/src/storage.rs` | 落盘格式、校验、DPAPI、设置字段 | 窗口动画、剪贴板监听 |
| `src-tauri/src/clipboard.rs` | 系统剪贴板监听与自复制抑制 | 条目列表规则 |
| `src-tauri/src/edge_hide.rs` | 贴边判定、隐藏/展开、展开时重施 Acrylic | 主题、条目存储 |
| `src-tauri/src/lib.rs` | 命令注册、托盘、退出、启动时 Acrylic | 条目校验细节 |
| `src-tauri/tauri.conf.json` | 窗口能力、Acrylic、`dragDropEnabled: false`、最小尺寸 | 业务文案 |
| `validation/smoke.mjs` | Playwright 对照当前可见文案与菜单 | 改产品行为 |
| `README.md` / `VALIDATION.md` | 对外说明与验收记录 | 偷偷改约定 |

一条实现任务最多改上表中的 1～2 个文件。跨层需求拆成按依赖排列的多步。

## 3. 数据

### 3.1 条目

```ts
interface ClipItem {
  id: string
  value: string
  note: string
  sensitive: boolean
  pairId: string | null
  pairSide: 'left' | 'right' | null
  createdAt: string
  updatedAt: string
}
```

- `value`：1～100,000 个 UTF-16 code unit，禁止空串。
- `html`：可选。Windows `HTML Format` 原文，最多 500,000 字节，必须包含 `StartHTML:`，禁止空字符。缺省为无。界面不渲染这段 HTML。正文被修改、标为敏感，或之后以相同纯文本再次复制且没有 HTML 时，清空该字段。
- `note`：最多 500 个 UTF-16 code unit。
- `id`：非空，长度 ≤ 64。
- 并排必须成对：同一 `pairId` 恰好两条，且左右侧各一；残缺对在读写时拆成独立条目。
- 历史最多 100 条，常用最多 200 条。
- 按 `value` 精确去重：历史里相同内容只留一条，再次复制则移到顶部。已在常用中的 `value` 不得再出现在历史。
- 拖放与复制传递 `value`，不传递 `note`。普通拖放仍只有 `text/plain`。从面板复制，以及直接拖动粘贴发出的 Ctrl+V，在条目带有 `html` 且未标敏感时，同时写回 Unicode 文本和 `HTML Format`。
- 敏感遮挡只影响显示（`••••••••••••`），存储、复制、拖放仍用原文。应用不自动识别密码。

### 3.2 设置

```ts
type AppTheme = 'dark' | 'light'
interface AppSettings {
  alwaysOnTop: boolean
  theme: AppTheme
  geometry: WindowGeometry | null
}
```

- 文件：应用数据目录下的 `settings.json`（明文）。`theme` 缺省为 `dark`，必须能读无该字段的旧文件。
- `geometry.width` 合法范围 340～10_000，`height` 160～10_000，与 `tauri.conf.json` 的 `minWidth` / `minHeight` 以及 CSS `min-width` 一致。
- 损坏或版本不支持时：保留原文件，返回默认设置并带警告，不得覆盖坏文件。

### 3.3 加密落盘

- `history.dat`、`pinned.dat`：Windows 当前用户 DPAPI。密文中不得出现明文 `value`。
- 写入必须先写临时文件再 `rename` 替换。读失败不得用新数据覆盖旧文件。
- 历史由前端在变更后排队写入；退出前必须等待该队列完成，并再写一次当前历史。常用条目在每次变更时立即写入。

## 4. 命令与事件

前端可调用的命令：`load_pinned_items` / `save_pinned_items`、`load_history_items` / `save_history_items`、`load_app_settings`、`save_always_on_top`、`save_theme`、`save_window_geometry`、`enable_edge_hide`、`set_edge_hide_blocked`、`take_pending_clipboard`、`copy_text`、`exit_app`。

事件：

| 事件 | 方向 | 约定 |
| --- | --- | --- |
| `clipboard-text` | Rust → 前端 | 外部复制：`{ text, html }`。`html` 为 `HTML Format`，没有则为空 |
| `clipboard-error` / `runtime-error` | Rust → 前端 | 用户可见错误 |
| `close-to-tray` | 关窗按钮 → 前端 | 弹出收起确认，不直接退出 |
| `request-exit` | 托盘「退出」→ 前端 | 前端刷盘后调 `exit_app` |

托盘「退出」：先保存展开位置，再发 `request-exit`；若 2 秒内进程仍在，强制 `exit(0)`。前端必须在初始化最早阶段监听该事件，避免监听尚未挂上就退不干净。

`copy_text`：敏感条目用 `write_secret`，只写纯文本。普通条目写 Unicode 文本；带有可用 `html` 时同时写 `HTML Format`。写入前登记自复制，5 秒内相同文本不进入历史。

## 5. 剪贴板监听

- 使用 `WM_CLIPBOARDUPDATE`，禁止高频轮询。
- 读取 Unicode 文本，并在同一次打开剪贴板时读取 `HTML Format`。没有 HTML 或 HTML 超限时仍收录纯文本。超长文本报错，不入库。
- 前端未就绪时，外部文本和 HTML 一起进 pending；`take_pending_clipboard` 只取一次，并标记前端已就绪。
- 暂停监听时丢弃新文本，不排队。

## 6. 窗口、贴边、毛玻璃

### 6.1 窗口

- 无边框、透明、Acrylic、`skipTaskbar`、默认置顶。
- `dragDropEnabled` 必须为 `false`，否则 WebView2 吃掉 HTML5 拖放。
- 关闭按钮走收起确认，不结束进程。收起前立即写入几何，不能只靠 450ms 防抖。
- 启动时先按保存的展开位置显示完整面板，再启用贴边。

### 6.2 贴边隐藏

- 拖到当前显示器工作区的左、右或上边缘，距离 ≤ 12 逻辑像素；底边不隐藏。
- 松开且指针离开窗口约 600ms 后，窗口移到该边外侧，只留 4 逻辑像素窄边（按显示器缩放换算，至少 2 物理像素）。
- 多显示器内部接缝不隐藏，避免滑进另一块屏。
- 阻塞贴边：窗口拖动/缩放、条目拖出、顶栏菜单、**卡片操作菜单**、任意对话框、鼠标按键按下。
- 窄边悬停、托盘「显示面板」、显示器丢失恢复、隐藏后窗口被挪走：都必须回到展开位置，并重新施加 Acrylic。
- 持久化的位置永远是展开位置，不是藏起来的窄边坐标。

### 6.3 毛玻璃与可读性

Windows 11 Acrylic 不能可靠染色。可读性由 CSS 不透明层承担，Acrylic 只提供边缘层次。

- `html` / `body` / `#root` 保持透明，着色只在 `.app-shell`、顶栏、卡片。
- 深色 `--glass` 不透明度 ≥ 0.82，浅色 ≥ 0.88。`--glass-card` 不得更透。
- 最差背景：深色主题叠纯白桌面、浅色主题叠纯黑桌面。此时 `--text` 对比度 ≥ 4.5:1，`--text-muted` ≥ 3:1。
- 不得为了「更透」把正文衬在未着色的系统灰雾上。用户必须不靠猜测就能读标题、卡片正文和按钮标签。

## 7. 界面约定

- 语言：简体中文。禁止夹杂繁体（例如不得出现「內容不能為空」）。
- 主题：`document.documentElement.dataset.theme` 为 `dark` | `light`，切换后写入 `save_theme`，下次启动恢复。
- 卡片操作用右上角「条目操作」菜单，不在卡片上平铺六个按钮。菜单项文案固定为：复制实际值、固定到常用 / 取消固定、选择为并排左侧 / 放在右侧 / 取消并排显示、临时显示 8 秒 / 立即遮挡、编辑、删除。
- 退出与收起确认必须写明：**普通历史和常用条目都会保留**。禁止再写「退出即清除历史」。
- 帮助文案与上述存储、主题、贴边行为一致。
- 最小可视宽度 340px；该宽度下并排卡片不得横向溢出。

## 8. 拖放

- 面板内：调整顺序、并排、交换左右。
- 拖出面板：`text/plain` + `effectAllowed=copy`，先 `clearData`，禁止文件/URI。
- 目标网页是否把文本写入控件由对方决定。本项目不宣称全站兼容。跨进程拖填以真实鼠标手势为准；合成鼠标只能证明载荷到达，不能当作字段已填入。

## 9. 安全

- 条目与 Windows 用户绑定；换用户无法解密。
- 截图与测试只用虚构文本。
- 不读写无关用户文件，不上传网络。

## 10. 验证

最低命令：

```powershell
pnpm typecheck
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build
```

`pnpm verify:ui` 必须先有 `http://127.0.0.1:1420`，并走「条目操作」菜单，而不是已移除的卡片平铺按钮。

贴边、Acrylic、主题持久化、退出落盘必须在 `pnpm tauri dev` 的真实窗口上做；纯浏览器预览不能代替。

## 11. 非目标

- 非 Windows、图片/文件剪贴板、云同步、自动识别密码、保证任意网页输入框都接受拖放。
