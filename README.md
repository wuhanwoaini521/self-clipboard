# self-clip

面向测试人员的 Windows 桌面剪贴板面板。复制文本后可在浮动窗口中搜索、整理、复制或拖放；支持最近历史、常用条目、敏感值遮挡和黑白两种主题。

## 界面预览

<div align="center">
  <img src="docs/images/self-clip-dark-theme.png" width="49%" alt="self-clip 深色主题" />
  <img src="docs/images/self-clip-light-theme.png" width="49%" alt="self-clip 浅色主题" />
</div>

以上截图使用虚构示例内容，来自当前前端预览。背景渐变用于展示毛玻璃层次；Windows 桌面中的系统模糊效果以实际运行结果为准。

### 卡片与操作

![支持拖放并排的条目卡片](docs/images/paired-card-actions-preview.png)

![卡片右上角的操作菜单](docs/images/card-actions-menu-preview.png)

![收起到托盘和直接退出的确认框](docs/images/tray-confirmation-preview.png)

## 功能

- 通过 Windows `WM_CLIPBOARDUPDATE` 事件监听剪贴板，不使用高频轮询。
- 最近复制历史跨重启保存，最多保留 100 条；重复内容只保留一条，再次复制会将原条目移到顶部。已在常用条目中的内容不会重复出现在历史中。
- 历史和常用条目使用当前 Windows 用户的 DPAPI 加密保存。条目支持搜索、备注、敏感值遮挡和删除。
- 条目使用单行布局：有备注时只显示备注，无备注时显示值；敏感值保持遮挡，长文字显示省略号，单击可查看详情。操作菜单与文字同一行。
- 条目可拖出面板作为纯文本复制，也可以在同一区域内调整顺序、并排显示或交换并排位置。拖放只传递文本值，不传递备注。
- 备注和内容预览均可作为拖动起点，单击内容预览仍可查看详情。“直接拖动粘贴”默认开启，拖出面板松手即粘贴，无需 Alt；面板内仍可排序、并排及交换左右。
- 顶栏可置顶、暂停监听、折叠面板、切换深浅主题或收起到系统托盘；窗口支持移动和调整大小。深浅主题会记住，下次启动仍使用上次选择。
- 可从卡片菜单执行复制、固定、并排、编辑和删除操作。

## 贴边隐藏

将面板拖到屏幕左、右或上边缘（距离不超过 12 个逻辑像素），松开鼠标并移开约 0.6 秒后，面板会自动隐藏，只留下 4 个逻辑像素的窄边。鼠标移到窄边即可展开；拖离边缘可恢复普通悬浮窗口。托盘菜单“显示面板”同样可以展开窗口。

拖动、调整大小、拖出条目、打开顶栏菜单、卡片菜单或对话框期间不会自动隐藏。多显示器的内部接缝不隐藏，避免面板滑进另一块屏幕。退出时保存展开位置，重新启动时先显示完整面板。

## 安装和运行

### 开发环境

- Windows 10 22H2 或 Windows 11 x64。
- Node.js 18 或更高版本、Corepack、pnpm 9 或更高版本。
- Rust stable 的 MSVC 工具链，以及 Visual Studio Build Tools 的 C++ 桌面开发组件。
- Microsoft Edge WebView2 Evergreen Runtime。

安装依赖并启动桌面开发版：

```powershell
corepack enable
pnpm install
pnpm tauri dev
```

### 构建 Windows 安装包

在项目根目录执行：

```powershell
pnpm tauri build
```

构建会先运行 `pnpm build`，再编译 Windows 桌面程序。当前配置会生成：

- NSIS 安装器：`src-tauri/target/release/bundle/nsis/` 下的 `.exe` 文件。
- MSI 安装包：`src-tauri/target/release/bundle/msi/` 下的 `.msi` 文件。
- 应用程序本体：`src-tauri/target/release/self-clip.exe`。

发布给其他 Windows 用户时，建议分发 NSIS 或 MSI 安装包。用户还需要 Microsoft Edge WebView2 Runtime。

## 数据和隐私

历史和常用条目会保存内容、备注、敏感标记及并排关系，并通过 Windows 用户级 DPAPI 加密。加密数据与保存它的 Windows 用户账户绑定。应用不会自动识别密码；敏感值遮挡只影响屏幕显示，复制或拖放时仍使用原始值。

项目截图仅使用虚构示例文本，不包含真实账号、密码或客户数据。

## 检查命令

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm verify:ui
pnpm verify:targets
```

`verify:ui` 和 `verify:targets` 需要先启动 `pnpm tauri dev`，使页面可通过 `http://127.0.0.1:1420` 访问。`verify:targets` 使用本机 Chrome 和 Edge 检查示例目标页面。

Windows WebView2 的 HTML5 拖放要求 Tauri 配置关闭 `dragDropEnabled`；项目已设为 `false`。普通拖动需要目标支持纯文本拖放，部分原生应用只接受文件，网页也可能拦截 drop。

“更多选项”中的 **直接拖动粘贴** 默认开启并记住选择；旧版本设置升级后也默认开启。直接从条目备注或内容预览拖到 Zed 等目标应用的可编辑位置，松手即粘贴，无需 Alt。松手位置在面板内时只执行原有排序、并排和交换操作，不写系统剪贴板。

关闭开关后，恢复原生纯文本拖放；仍可按住 **Alt** 拖动兼容粘贴，先松鼠标再松 Alt。直接粘贴和 Alt 兼容粘贴均会点击松手位置、将实际值写入系统剪贴板并发送 Ctrl+V，不创建临时文本文件。点击可能改变原有选区，敏感值仍使用原文。按 Esc 或未达到拖动距离时取消，不改写剪贴板。松手后若仍按着修饰键，需在 3 秒内释放，期间不要移动鼠标或切换窗口。

兼容模式要求目标可编辑并接受 Ctrl+V。目标只读、拦截粘贴、重映射快捷键或以更高权限运行时仍可能无法输入；成功提示仅表示已发送粘贴指令。普通拖动失败时不会自动发送粘贴。

## 目录结构

- `src/`：React 界面、主题样式和剪贴板条目逻辑。
- `src-tauri/src/`：Windows 剪贴板事件监听、DPAPI 存储、系统托盘和 Tauri 命令。
- `docs/images/`：README 使用的深色、浅色和功能截图。
- `validation/`：开发与浏览器验证页面，不进入生产构建。
- `VALIDATION.md`：本机验证说明和待人工确认的行为。
