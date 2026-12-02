# self-clip 实现清单

按依赖顺序执行。对照 [SPEC.md](./SPEC.md)。每个子任务只改 1～2 个文件；做完立刻跑该条的验证，通过再往下。

工作区相对 `origin/main` 可能已有未提交草稿。执行某项时先看这两个文件的 diff：已符合 SPEC 则只补验证并勾选，不要整段重写。

## 0. 契约

- [x] **0.1 前端设置类型带上主题**
  - 文件：`src/types.ts`
  - 做：增加 `AppTheme = 'dark' | 'light'`；`AppSettings` 增加必填 `theme`。
  - 验证：`pnpm typecheck` 应能指出 `App.tsx` 里未处理 `theme` 的位置（在 0.1 单独完成时允许暂时失败；1.3 完成后必须通过）。`Select-String -Path src/types.ts -Pattern "theme: AppTheme"` 能命中。

- [x] **0.2 设置落盘：主题缺省、几何下限 340**
  - 文件：`src-tauri/src/storage.rs`
  - 做：`AppTheme` / `AppSettings.theme`（`#[serde(default)]` → Dark）；`valid_geometry` 宽度下限改为 340；补测试 `settings_read_legacy_files_without_theme`、`geometry_matches_window_minimum_size`。
  - 验证：`cargo test --manifest-path src-tauri/Cargo.toml settings_read_legacy_files_without_theme -- --nocapture` 与 `cargo test --manifest-path src-tauri/Cargo.toml geometry_matches_window_minimum_size` 均通过。用 JSON `{ "version": 1, "alwaysOnTop": false, "geometry": null }` 反序列化后 `theme == Dark`。`width: 339` 必须非法。

## 1. 后端命令与窗口

依赖 0.2。

- [ ] **1.1 注册 `save_theme`，托盘退出改为请求前端刷盘**
  - 文件：`src-tauri/src/lib.rs`
  - 做：新增 `save_theme` 并加入 `generate_handler`；托盘 `quit` 先 `persist_window_geometry`，再 `emit("request-exit")`，2 秒后若仍存活则 `exit(0)`。`emit` 失败则立即退出。
  - 验证：`Select-String -Path src-tauri/src/lib.rs -Pattern "save_theme|request-exit|from_millis\(2_000\)"` 三处都在。`cargo test --manifest-path src-tauri/Cargo.toml` 全绿（本文件无单测，回归存储/剪贴板/贴边测试）。

- [ ] **1.2 贴边展开路径重施 Acrylic**
  - 文件：`src-tauri/src/edge_hide.rs`
  - 做：抽出「移回展开位置 + `apply_acrylic_glass`」。`reveal`、窄边悬停展开、显示器丢失恢复、隐藏后窗口被挪走，四条路径都要重施。
  - 验证：`cargo test --manifest-path src-tauri/Cargo.toml --lib edge_hide` 通过。`Select-String -Path src-tauri/src/edge_hide.rs -Pattern "apply_acrylic_glass"` 至少 3 处（reveal / 显示器丢失 / 位置被挪走；悬停展开若走同一 helper 也算）。手工：`pnpm tauri dev`，贴到右缘隐藏后再移到窄边，展开后面板不是灰雾一块、文字可读。

## 2. 前端行为

依赖 0.1、1.1。均只改 `src/App.tsx`。一次只做一项。

- [ ] **2.1 启动读取主题，切换时 `save_theme`**
  - 文件：`src/App.tsx`
  - 做：`load_app_settings` 后 `setTheme(light|dark)`；顶栏主题按钮走 `toggleTheme` → `invoke('save_theme')`；失败 toast「主题已切换，但未能保存到下次启动。」帮助里写明主题会记住。
  - 验证：`pnpm typecheck`。浏览器预览：切到浅色，`<html>` 有 `data-theme="light"`。桌面：`pnpm tauri dev` 切浅色 → 关进程再开，仍是浅色。旧 `settings.json` 无 `theme` 时启动为深色。

- [ ] **2.2 退出前刷历史，并尽早监听 `request-exit`**
  - 文件：`src/App.tsx`
  - 做：`flushAndExit` 等待 `historySaveQueueRef`，若 `historyLoaded` 再写一次历史，然后 `exit_app`。`initializeDesktop` 在加载条目**之前** `listen('request-exit')`。收起到托盘的确认成功路径里立刻 `save_window_geometry`。
  - 验证：`Select-String -Path src/App.tsx -Pattern "flushAndExit|request-exit|historyLoaded"`。`pnpm typecheck`。桌面：新增一条历史后马上用托盘「退出 self-clip」，再启动，该条仍在；2 秒内窗口应关掉。

- [ ] **2.3 退出/收起文案不再声称会清历史**
  - 文件：`src/App.tsx`
  - 做：收起确认、退出确认、帮助段落都写「普通历史和固定条目都会保留」。全文不得出现「清除普通历史」「退出后普通历史将清除」。
  - 验证：`Select-String -Path src/App.tsx -Pattern "清除普通历史|退出后普通历史将清除"` 无匹配。浏览器打开收起确认和退出确认，描述含「都会保留」。

- [ ] **2.4 卡片菜单打开时禁止贴边隐藏**
  - 文件：`src/App.tsx`
  - 做：`cardMenuOpen` 状态；`ClipCard` 用 `onMenuOpenChange` 上报；`set_edge_hide_blocked` 在 `dialog || menuOpen || isDragging || cardMenuOpen` 时为 true。
  - 验证：`pnpm typecheck`。桌面：窗口贴在右缘，打开某张卡片「条目操作」，保持菜单约 2 秒，窗口不得缩成窄边；关掉菜单并移开指针后才允许隐藏。

- [ ] **2.5 空内容 toast 用简体**
  - 文件：`src/App.tsx`
  - 做：空 `value` 保存失败文案改为「内容不能为空。」
  - 验证：`Select-String -Path src/App.tsx -Pattern "內容不能為空"` 无匹配；`内容不能为空` 有匹配。浏览器：新增条目不填实际值点保存，toast 为简体。

## 3. 视觉

依赖 2.1（主题 class 已挂上）。可与 2.x 后半并行，但不要早于 0.2 的 340 约定。

- [ ] **3.1 毛玻璃衬底对比度与最小宽度**
  - 文件：`src/styles.css`
  - 做：深色 `--glass` α ≥ 0.82、`--glass-card` 不得更透；浅色 `--glass` α ≥ 0.88。`html, body, #root` 与 `.app-shell` 的 `min-width: 340px`。正文必须压在着色层上，不能只靠系统 Acrylic。
  - 验证：`Select-String -Path src/styles.css -Pattern "min-width: 340px"`。计算或目测：深色主题叠浅色桌面、浅色主题叠深色桌面，标题、卡片正文、按钮标签可直接读出。`pnpm tauri dev` 下不得再现「整块发灰、字看不清」。浏览器 `http://127.0.0.1:1420/` 两种 `data-theme` 切换后对比度仍成立。

## 4. 自动化与文档

依赖 2.3、2.4、3.1。

- [ ] **4.1 UI smoke 走卡片菜单**
  - 文件：`validation/smoke.mjs`
  - 做：先点「条目操作」，再点「临时显示 8 秒」「立即遮挡」「复制实际值」「固定到常用」「选择为并排左侧」「放在右侧」「取消并排显示」。不要再找已移除的平铺按钮。
  - 验证：先 `pnpm dev`（或 `pnpm tauri dev`）使 `http://127.0.0.1:1420` 可访问，再 `pnpm verify:ui` 退出码 0。

- [ ] **4.2 README 与实现一致**
  - 文件：`README.md`
  - 做：写明主题跨启动保持；贴边阻塞包含顶栏菜单、卡片菜单和对话框。
  - 验证：`Select-String -Path README.md -Pattern "深浅主题会记住|卡片菜单"`。通读「功能」「贴边隐藏」两节，无「退出清除历史」。

- [ ] **4.3 更新验收记录**
  - 文件：`VALIDATION.md`
  - 做：记下退出文案与刷盘、展开重施 Acrylic、卡片菜单屏蔽贴边、主题持久化、几何 340、smoke 改走菜单。Rust 测试数量与当前 `cargo test` 一致。卡片操作按菜单描述，不再写「六个操作两行」。
  - 验证：`Select-String -Path VALIDATION.md -Pattern "六个操作按两行"` 无匹配。文中 Rust 测试数等于 `cargo test --manifest-path src-tauri/Cargo.toml` 输出的 `test result: ok` 项数。

## 5. 桌面总验收

不写新业务代码。未通过则回到对应序号，不要在本步顺手改无关文件。

- [ ] **5.1 主题、退出、贴边、可读性**
  - 文件：无（只跑应用）；若记录结果可写 `VALIDATION.md`
  - 做：`pnpm tauri dev`
    1. 深色/浅色各贴一次浅色与深色桌面，正文可读，Acrylic 边缘仍在。
    2. 切浅色 → 退出 → 再开仍是浅色。
    3. 复制一条新文本 → 托盘退出 → 再开历史含该条。
    4. 右缘隐藏 → 悬停展开 → 毛玻璃仍在。
    5. 打开卡片菜单时不隐藏。
    6. 收起/退出对话框文案含「都会保留」。
  - 验证：以上 6 条全部当场成立。`pnpm typecheck`、`pnpm test`、`cargo test --manifest-path src-tauri/Cargo.toml`、`pnpm build` 全绿。

- [ ] **5.2 跨应用拖放（真实鼠标，不阻塞前面项）**
  - 文件：`VALIDATION.md`（只记结果）
  - 做：按该文件「手动复验步骤」，用真实鼠标把虚构条目拖到 Chrome/Edge 的 `validation/drag-target.html` 五类控件。合成鼠标结果不得标为通过。
  - 验证：记录每类控件字段是否更新。本项失败只更新文档判定，不回改拖放实现，除非载荷类型不再是单纯 `text/plain`。
