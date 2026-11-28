# self-clip

面向测试人员的 Windows 桌面剪贴板面板。复制的文字会进入最近历史；条目可搜索、编辑、固定、遮挡敏感值，并拖到目标页面。目前面向 Windows 10 22H2 及 Windows 11。

## 功能

- 系统剪贴板通过 Windows `WM_CLIPBOARDUPDATE` 事件监听，不进行高频轮询。
- 最近复制历史会跨重启保留，最多保存最近 100 条；超出后自动移除较旧的条目。同样内容只保留一条，重复复制会将已有历史项移到顶部；已在常用条目中的内容不会重复加入历史。历史和固定条目都使用当前 Windows 用户的 DPAPI 加密保存。
- 同一分区的条目可拖动排序：拖到目标卡片上方或下方换序，拖到中部左侧或右侧并排。已并排的条目拖到另一张卡片上即可交换左右位置。也可用并排按钮组合，先选择的在左、后选择的在右。历史和固定区的顺序、备注及并排关系都会随各自条目加密保存。
- 条目卡片仅显示一行预览，点按可查看完整内容；复制、固定、并排、编辑和删除操作收在卡片右上角的竖三点菜单中。
- 条目可分别复制或拖出。拖放清空旧格式后只设置 `text/plain`，使用 copy 语义，备注不会进入载荷。
- 顶栏支持置顶、暂停监听、收起、主题和托盘操作；关闭时会先说明收起到托盘的行为。
- 窗口可从右下角抓手拖动调整大小；拖动标题区移动窗口，条目区域单独用于文本拖放。

Windows WebView2 的 HTML5 拖放要求在 Tauri 配置中关闭 `dragDropEnabled`；Tauri 配置已设为 `false`。这会让前端 HTML5 拖放处理生效。目标网页可以限制或接管 drop，因此不保证每个网站、控件或受控组件都会填入文字。参考 [Tauri 配置](https://v2.tauri.app/reference/config/) 和 [WebView2 拖放说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/overview-features-apis?tabs=dotnetcsharp)。

## 界面预览

以下图片来自当前代码的本地浏览器预览。渐变底图用于展示透明面板；Windows 桌面窗口中的系统级背景模糊以实际运行效果为准。

![self-clip 主面板预览](docs/images/self-clip-preview.png)

![并排条目的紧凑卡片预览](docs/images/paired-card-actions-preview.png)

![卡片右上角竖三点操作菜单预览](docs/images/card-actions-menu-preview.png)

![收起到托盘与直接关闭确认框预览](docs/images/tray-confirmation-preview.png)

## Windows 开发环境

- Windows 10 22H2 或 Windows 11 x64。
- Node.js 18 或更高版本、Corepack、pnpm 9 或更高版本。
- Rust stable 的 MSVC 工具链，以及 Visual Studio Build Tools 的 C++ 桌面开发组件。
- Microsoft Edge WebView2 Evergreen Runtime。

安装依赖并启动桌面应用：

```powershell
corepack enable
pnpm install
pnpm tauri dev
```

生产构建会生成 NSIS 安装器和 MSI 安装包：

```powershell
pnpm tauri build
```

安装器位于 `src-tauri/target/release/bundle/`。开发依赖和安装环境的官方说明见 [Tauri Windows 先决条件](https://v2.tauri.app/start/prerequisites/)。

## 检查命令

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm verify:ui
pnpm verify:targets
```

`verify:targets` 使用 Playwright 1.62 检查本机 Chrome 和 Edge 的目标验证页；Playwright 1.62 需要 Node.js 20 或更高版本。可用 Node 22 运行。Windows 原生拖放诊断见 `VALIDATION.md`；该诊断使用合成鼠标输入，不能代替人工手持鼠标验收。

`verify:ui` 和 `verify:targets` 需要先运行 `pnpm tauri dev`，使开发页面可在 `http://127.0.0.1:1420` 访问。Playwright 会启动本机浏览器。

## 目录

- `src/`：React 界面、剪贴板条目逻辑和开发验证页。
- `src-tauri/src/`：Win32 剪贴板事件监听、DPAPI、原子持久化、托盘和命令。
- `validation/`：仅用于开发的目标页面和自动化检查；不会进入生产构建。
- `VALIDATION.md`：本机环境、检查结果和仍待人工验证的行为。

## 数据和隐私

应用不会自动判断密码。用户需要手动标记敏感内容；遮挡只影响显示，不改变复制或拖出的实际值。最近 100 条普通历史和固定条目的内容、备注及并排关系均使用 Windows 用户级 DPAPI 加密后保存。加密文件与 Windows 用户账户绑定。项目不包含真实账号、密码或客户数据。

历史和固定条目使用 Windows 用户级 DPAPI，不自行实现加密算法；加密文件与 Windows 用户账户绑定。设置文件仅保存窗口位置、尺寸和置顶状态，不保存条目内容。
