# 验证记录

## 环境

- Windows 11 x64，系统版本 `10.0.26300.0`。
- Chrome `158.0.8127.37`、Edge `158.0.4370.45`；Tauri WebView2 为 Edge `158.0.4370.45`。
- 测试显示缩放 125%（Tauri WebView2 `devicePixelRatio=1.25`）。
- Playwright 固定为 `1.62.0`；桌面构建环境使用 Node 18，浏览器自动化使用 Node 22。

## 检查结果

2026-12-01 修正退出文案与落盘、贴边展开重施 Acrylic、卡片菜单屏蔽贴边隐藏，并持久化主题。退出确认改为说明历史会保留；`exit_app` 前会等待并再写一次历史。贴边悬停展开、显示器丢失恢复、窗口被移出隐藏位时会重新施加毛玻璃。卡片操作菜单打开期间不会自动隐藏。`validation/smoke.mjs` 改为先打开「条目操作」再点菜单项（「临时显示 8 秒」「立即遮挡」等）。设置中的 `theme` 对旧 `settings.json` 缺省为深色。窗口几何校验与 `minWidth` 对齐为 340。

2026-11-30 新增贴边隐藏：Rust 10 项测试和前端 5 项测试通过，生产前端、Windows release、NSIS 和 MSI 构建通过。双屏（左屏 100%、主屏 125% 缩放）原生窗口测试已验证桌面外侧左、右、上边缘隐藏及悬停展开，拖离边缘后保持显示，隐藏时保存展开位置；内部屏幕接缝不隐藏。诊断使用 Playwright 1.62 连接实际 WebView2。自动化使用合成鼠标移动，日常手动拖动体验仍需人工确认。

2026-11-28 UI 调整后，生产前端构建及 Playwright 1.62 UI smoke 通过。卡片操作已收进右上角菜单；340px 下并排条目不应横向溢出。已检查并排截图。此次 UI 调整尚未重新生成 Windows 安装包。

### 工程与界面

- `pnpm typecheck`：通过。
- `pnpm test`：5 个前端单元测试通过。
- `cargo test --manifest-path src-tauri/Cargo.toml`：12 个 Windows Rust 测试通过，覆盖 DPAPI 往返、原子替换、限长、旧固定条目格式兼容、贴边位置计算、旧设置缺主题字段，以及窗口最小尺寸校验。
- `pnpm build`：生产前端构建通过；开发验证页不打入 `dist/`。
- `pnpm tauri build`：Windows release、NSIS 和 MSI 构建通过。
- Playwright UI smoke：添加、经卡片菜单的敏感值遮挡、复制/拖放载荷、固定、清空范围、主题、340px 宽度、缩放抓手和手动并排顺序检查通过。
- Tauri 桌面窗口已启动；125% 缩放下主界面在可视范围内，无横向或纵向溢出。

### Chrome / Edge 目标页面

`pnpm verify:targets` 分别在 Chrome 和 Edge 打开仅开发使用的 `validation/drag-target.html`，通过 Playwright 输入检查普通文本框、密码框、`textarea`、`contenteditable`、React 受控状态，以及输入选区位置。此项验证的是目标页面本身，不等于应用拖放已完成。

### 应用到浏览器的原生拖放

使用虚构账号/密码、多行文本和特殊字符，从 Tauri WebView2 条目启动真实 Windows 跨进程拖放，并在 Chrome/Edge 验证页读取 drop 事件。两个浏览器收到的载荷均与来源条目一致，类型只有 `text/plain`，`dropEffect=copy`、`effectAllowed=copy`，文件数为 0，未报告 URI 或文件类型。

但是，这轮是通过 Windows `SetCursorPos` / `mouse_event` 合成鼠标输入。Chrome 和 Edge 的验证页都触发了 drop 事件，`defaultPrevented=false`，但普通文本框、密码框、`textarea`、`contenteditable` 的值没有更新，React 受控状态也没有变化。因此这只证明文本载荷跨进程到达，不能作为真实用户手势下“松手后字段出现文字”的通过结果。

| 组合 | 载荷 | 字段/页面状态 | 判定 |
| --- | --- | --- | --- |
| Chrome 普通文本框 | 精确 `text/plain`，0 个文件 | 合成鼠标下未更新 | 需手动真实拖放复验 |
| Chrome 密码框 | 精确 `text/plain`，0 个文件 | 合成鼠标下未更新 | 需手动真实拖放复验 |
| Chrome `textarea` | 精确多行 `text/plain`，0 个文件 | 合成鼠标下未更新 | 需手动真实拖放复验 |
| Chrome `contenteditable` | 精确 `text/plain`，0 个文件 | 合成鼠标下未更新 | 需手动真实拖放复验 |
| Chrome React 受控输入框 | 精确 `text/plain`，0 个文件 | 值与 React state 均未更新 | 需手动真实拖放复验 |
| Edge 同上五类 | 精确 `text/plain`，0 个文件 | 合成鼠标下均未更新 | 需手动真实拖放复验 |

选区替换/插入位置与取消拖动尚未完成真实硬件输入复验。验证页能显示接收格式和文件数；浏览器不会展示条目内容之外的文件或路径。本项目不宣称所有网站输入框都兼容。

后续合成鼠标复测曾出现拖动未启动，release 专项复测被中断。跨应用拖填仍需完成真实鼠标验收，以上载荷记录仅对应此前成功收到 drop 事件的运行。

## 手动复验步骤

1. 使用 `pnpm tauri dev` 打开应用，再在 Chrome 或 Edge 访问 `http://127.0.0.1:1420/validation/drag-target.html`。
2. 新增虚构测试值，分别拖到普通框、密码框、textarea、contenteditable 和 React 受控框；确认字段值及 React state。
3. 在字段中先输入前后文本并选择中段，再把条目拖到选区上，观察替换/插入位置。
4. 在拖动途中按 Esc 取消；确认条目保留。
5. 检查接收状态只列出 `text/plain`、文件数为 0，且没有文件、附件、路径或下载行为。

运行 `pnpm verify:windows-drag` 可复现合成输入诊断；启动 Tauri dev 时将 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 设为 `--remote-debugging-port=9222`。诊断仅使用虚构数据，不读写系统剪贴板，会删除本轮新增的虚构条目。
