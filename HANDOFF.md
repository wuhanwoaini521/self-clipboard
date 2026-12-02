# HANDOFF

下次接手先读 [SPEC.md](./SPEC.md)、[PLAN.md](./PLAN.md)，再读本文。一次只做 PLAN 里的下一个未勾选任务，最多改 1～2 个文件。

## 进度

| 任务 | 状态 | 文件 |
| --- | --- | --- |
| **0.1 前端设置类型带上主题** | 已完成并验证通过（2026-12-02） | `src/types.ts` |
| **0.2 设置落盘：主题缺省、几何下限 340** | 已完成，用户确认验证通过（2026-12-02） | `src-tauri/src/storage.rs` |
| **1.1 注册 `save_theme`，托盘退出改为请求前端刷盘** | 下一步，未勾选 | `src-tauri/src/lib.rs` |

0.1 验证：`Select-String -Path src/types.ts -Pattern "theme: AppTheme"` 命中；`pnpm typecheck` 通过。

0.2 验证：`cargo test --manifest-path src-tauri/Cargo.toml settings_read_legacy_files_without_theme` 与 `geometry_matches_window_minimum_size` 均为 ok；旧 JSON 无 `theme` → `Dark`；`width: 339` 非法。用户已确认通过。

## 当前文件结构

```
self-clipboard/
├── SPEC.md                 架构与约定（合同）
├── PLAN.md                 按依赖排列的勾选清单
├── HANDOFF.md              本文
├── README.md               产品说明
├── VALIDATION.md           本机验收记录
├── package.json            前端脚本：typecheck / test / verify:* / tauri
├── src/
│   ├── types.ts            ClipItem / AppSettings / AppTheme（0.1 已落地）
│   ├── App.tsx             界面与会话（后续 2.x，现在不要改）
│   ├── styles.css          主题与对比度（后续 3.1，现在不要改）
│   ├── main.tsx
│   ├── validation.tsx      仅开发预览，不进 dist
│   └── lib/
│       ├── clip-utils.ts
│       └── clip-utils.test.ts
├── src-tauri/
│   ├── tauri.conf.json     minWidth 340、acrylic、dragDropEnabled=false
│   ├── capabilities/main.json
│   └── src/
│       ├── lib.rs          命令、托盘、退出（下一步 1.1，现在只改这个）
│       ├── storage.rs      设置/DPAPI（0.2 已落地）
│       ├── clipboard.rs
│       ├── edge_hide.rs    贴边（后续 1.2）
│       └── main.rs
└── validation/
    └── smoke.mjs           UI smoke（后续 4.1）
```

## 0.1 关键改动

`src/types.ts` 相对 `origin/main` 只加了主题形状，与 SPEC §3.2 一致：

```ts
export type AppTheme = 'dark' | 'light'

export interface AppSettings {
  alwaysOnTop: boolean
  theme: AppTheme          // 必填
  geometry: WindowGeometry | null
}
```

未改业务逻辑、样式或 Rust。

## 0.2 关键改动

`src-tauri/src/storage.rs` 已符合 SPEC §3.2，未整段重写：

- `AppTheme`：`#[default] Dark`，camelCase `dark` / `light`
- `AppSettings.theme`、`SettingsStore.theme`：`#[serde(default)]`
- `valid_geometry` 宽度 340..=10_000
- 测试覆盖旧 `settings.json` 缺 `theme`、宽度 339 非法
- 同文件已有 `save_theme`，供 1.1 的 `lib.rs` 调用；0.2 未改 `lib.rs`

## 工作区注意

相对 `origin/main` 还有**未提交、超出 0.1/0.2 范围**的草稿：`lib.rs`、`edge_hide.rs`、`App.tsx`、`styles.css`、`validation/smoke.mjs`、`README.md`、`VALIDATION.md`。

这些可能已经部分实现后面的 PLAN 项。执行某项时：先对照 SPEC 看该任务那 1～2 个文件的 diff；已符合则只补验证并勾选，不要整段重写，也不要顺手改其他文件。

`SPEC.md`、`PLAN.md`、`HANDOFF.md` 目前是未跟踪文件。

## 下一步起点：1.1

只改 **`src-tauri/src/lib.rs`**。依赖 0.2 已满足。

要做（见 PLAN 1.1 / SPEC §4）：

- 新增 `save_theme` 命令并加入 `generate_handler`（调用 `storage::save_theme`）
- 托盘 `quit`：先 `persist_window_geometry`，再 `emit("request-exit")`；2 秒后若仍存活则 `exit(0)`；`emit` 失败则立即退出

验证：

```powershell
Select-String -Path src-tauri/src/lib.rs -Pattern "save_theme|request-exit|from_millis\(2_000\)"
cargo test --manifest-path src-tauri/Cargo.toml
```

三处模式都要命中；`cargo test` 全绿。不要开始 1.2 或 `App.tsx`。

当前工作区里的 `lib.rs` 草稿可能已包含上述内容。1.1 应先对照 SPEC 检查 diff 并跑验证；通过则勾选，不要重写。
