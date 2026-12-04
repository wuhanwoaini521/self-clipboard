# 验证记录

## 2026-12-03：收起后保留常用条目

- 收起时仅隐藏历史区域，保留搜索、常用条目、条目操作和状态栏。常用列表默认显示前三个可视区域，并排行算一个区域，不足三行不留空位，其余条目在列表内滚动。桌面窗口高度为固定区域加该列表高度，且不小于 160；展开恢复收起前的高度。
- 生产构建、TypeScript 检查及 `git diff --check` 通过。Playwright **1.62.0** 使用虚构数据验证 7 条常用内容、并排显示、滚动、搜索、详情、编辑、空状态、深浅主题，以及 340px 宽度和 176px 高度下的列表可用性。
- 早先的 Tauri IPC 模拟曾用 125% 缩放检查从 620 收到固定高度再展开回 620。当前收起高度改为前三个可视区域对应的窗口高度。该轮未运行真实桌面窗口尺寸测试。检查脚本、结果及截图位于 `output/playwright/collapsed-*`。

## 2026-12-03：紧凑单行条目

- 常用与历史条目统一为单行：有非空备注时仅显示备注，无备注时显示值；敏感值仍遮挡。移除卡片拖动图标，“条目操作”菜单与文字同行。普通与并排卡片均为 30 个逻辑像素高，菜单保留 24×24 的点击区域。
- Playwright **1.62.0** 检查了备注优先、无备注值回退、多行值不换行、敏感值遮挡、单击详情，以及显示备注时仍拖出真实值。7 个常用条目的并排布局在 340/380px 下通过单行、文字与菜单对齐、无重叠及无横向溢出检查，深浅主题截图在 `output/playwright/compact-cards-*.png`。本轮截图仅使用虚构数据。
- 单行布局下 `verify:compatibility-drag` 全部通过，覆盖实际填入四类输入区域、内部排序/并排/交换、取消和剪贴板不变、开关持久化及关闭后的 Alt 兼容模式。验证辅助程序在每次合成拖动前激活测试窗口，避免其他置顶窗口遮挡或焦点保护取消影响结果。

## 2026-12-03：默认开启直接拖动粘贴

- “更多选项”新增“直接拖动粘贴”复选开关，默认开启，选择保存到设置文件。旧配置缺少该字段时默认开启，已有置顶和窗口位置保留。
- 开启后从备注或内容预览拖出面板，松手即点击目标位置并发送 Ctrl+V，无需 Alt。面板内的排序、并排和交换沿用原有逻辑，不写剪贴板；不会先做原生拖放再自动重试粘贴。关闭后恢复原生 `text/plain` 拖放，Alt 拖动仍可使用。
- 5 项前端单元测试及 12 项 Rust 测试通过；新增设置兼容测试覆盖旧配置默认值和显式关闭后的往返序列化。生产前端构建通过。
- Playwright **1.62.0** 配合真实 Tauri WebView2 及 Windows 合成鼠标：不按 Alt 拖入 Edge 的多行框、密码框、React 受控框（包括 state）、contenteditable 均填入预期内容。
- 不按 Alt 在面板内排序、并排、交换左右，以及 Esc 取消交换均通过；剪贴板未改变。无移动单击仍打开详情，Esc 和拖回源卡片不对外输入。
- 关闭开关后重载界面，选择保持关闭；无 Alt 普通拖放导出精确 `text/plain` 且不写剪贴板，Alt 兼容粘贴仍通过。测试结束恢复开启。

使用 `pnpm verify:compatibility-drag` 复验，测试条件及输出位置同下文。Zed 的无 Alt 测试记录另见本轮 `output/playwright/zed-compatibility-results.json`。

## 2026-12-03：拖动起点与 Alt 兼容粘贴

- 修复内容预览按钮禁止启动拖动的问题；备注及内容预览均能拖动，单击预览仍打开详情。真实指针回归同时发现浏览器会把操作按钮上的拖动重定向到卡片，现按 pointerdown 的起点排除菜单按钮。
- 本机 Zed 1.30.2（`610ea4b8de1c6e887f03563f067278002f41256e`）的 [Windows 拖放实现](https://github.com/zed-industries/zed/blob/610ea4b8de1c6e887f03563f067278002f41256e/crates/gpui_windows/src/window.rs) 只查询 `CF_HDROP`，拒绝外部纯文本。普通拖放无法通过添加文本格式改变这一限制。
- 新增显式 Alt 拖动粘贴：6 个物理像素的移动阈值，松手后等待修饰键释放，点击目标后写入剪贴板并发送 Ctrl+V。不会自动重试普通拖放，不会创建临时文本文件。Esc、拖回本进程面板、Alt 单击、超时或焦点/鼠标位置变化会取消。
- 生产前端构建、5 项前端测试、11 项 Rust 测试及 `git diff --check` 通过。
- 使用 Playwright **1.62.0**、Node 22 和真实 Tauri WebView2，配合 Windows 合成鼠标/键盘输入。Edge 的多行框、React 受控框（包含 state 更新）、密码框、contenteditable 均实际填入中文、emoji 和特殊字符；单行框原生粘贴将换行转换为空格。
- Esc、Alt 单击、拖回面板三项检查确认目标字段及系统剪贴板不变；Alt 手势没有启动普通 OLE 拖放。从预览区普通拖动仍只携带精确的 `text/plain`，面板内排序正常，菜单按钮不启动拖动，单击预览仍打开详情。
- 在使用独立用户目录的 **Zed 1.30.2** 中，将遮挡显示的虚构敏感条目 Alt 拖入编辑区，保存到 `output/drag-validation/selfclip-compat-validation.txt` 后核对，中文、emoji、多行内容完整一致。只操作本轮测试文件，不操作原有 Zed 文档。

回归命令：`pnpm verify:compatibility-drag`（Node 20+，固定 Playwright 1.62.0）。默认连接端口 9222 的 Tauri 验证窗口，原生窗口标题为 `self-clip-validation`，可通过 `SELF_CLIP_WINDOW` 指定。开发服务器使用端口 1420。应使用独立的应用数据目录运行测试，避免改动日常历史。报告在 `output/playwright/compatibility-drag-results.json`；本轮 Zed 核对报告在 `output/playwright/zed-compatibility-results.json`。测试会用虚构文本更新系统剪贴板。

以上为合成输入的端到端结果，不能保证所有应用、重映射的快捷键、只读控件或高权限进程均兼容；仍需真实鼠标体验验收。成功提示仅确认输入已发送。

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
