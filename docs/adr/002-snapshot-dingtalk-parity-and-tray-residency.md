# 002. 截图功能对齐钉钉：壳层平台能力、无头算法 crate 与托盘常驻

- **状态**：Accepted（由用户 PM + 架构师确认，2026-12-08）
- **日期**：2026-12-08
- **O'Reilly 知识底座参考**：未检索。本次会话无法接入 `digital-knowledge`，下列决策的依据是对钉钉截图的实测（[`snapshot-dingtalk-reference.md`](../snapshot-dingtalk-reference.md)）和 Windows 系统接口的行为。知识底座可用后应补检索，并在此补记书目与章节。

---

## 背景与约束

OmniView 已有一套截图功能（Snapshot Studio：全局热键、冻结光标所在屏、框选、6 种标注、复制与保存），但它从未写入 `architecture.md`、`phase1-design.md` 或任何 ADR。用户要求把它按本机钉钉截图（阿里钉 8.3.15，`ScreenTool.exe`）尽量 1:1 改造，不做 OCR 和录屏。范围、界面取舍与各切片验收标准见 [`snapshot-dingtalk-parity-plan.md`](../snapshot-dingtalk-parity-plan.md)，本文只记录架构层面的决定。

约束：

1. 红线不变：安装包 `< 15 MB`（评估时 7.11 MiB）、冷启动 `< 300 ms`、空载 RSS `< 70 MB`。钉钉截图依赖 Qt 5 与 OpenCV，仅 OpenCV 的 DLL 就有 12.5 MB，这条路线不能照搬。
2. `crates/*` 不得依赖 `tauri` 或任何系统界面库，外壳要保持极薄。
3. 零硬编码文案；壳层目前没有读取词典的代码。
4. 钉钉默认占用 `Ctrl+Shift+A`，与 OmniView 原默认热键相同。两者同时运行时，本机实测由钉钉响应。
5. 钉钉靠常驻进程做到按下热键 249～414 ms 出遮罩。OmniView 原先关窗即退出，热键随之失效。

---

## 决策内容

### 决策 1：三层划分，截图不经过引擎

```text
前端 apps/desktop/src/components/snapshot/   界面与交互：阶段状态、标注模型、绘制与导出合成
壳层 apps/desktop/src-tauri/src/             平台能力：截屏、窗口枚举、遮罩与贴图窗口、滚轮注入、剪贴板、托盘、热键
无头 crates/omniview-snapshot                纯算法：长图拼接、缩放插值、位图载荷、PNG 编码
```

- 截图不涉及文档、VFS 和存储，因此不经过 `omniview-engine`，也不进入 `omniview-ffi`。唯一的交集是偏好读写，复用现有的 `prefs_get` / `prefs_set`。
- 新增无头 crate `omniview-snapshot`，只依赖 `omniview-core`（错误类型）与工作区已有的 `image`。它不是查看器，由桌面壳直接依赖，不经 `omniview-wiring`；和其他 `crates/*` 一样受 `check_architecture.py` 的依赖守卫约束。该 crate 在首个需要它的切片创建，`image` 依赖随滚动截图切片加入。
- 位图一律走原始字节（`tauri::ipc::Response` 与原始请求体），不用 Base64。

### 决策 2：关键实现路线

| 主题 | 选定方案 | 放弃的备选与理由 |
| :--- | :--- | :--- |
| 截屏 | GDI `BitBlt`，范围从光标所在屏扩到整个虚拟桌面 | Desktop Duplication、Windows.Graphics.Capture：现有代码不可复用；钉钉用的也是 `BitBlt` |
| 遮罩 | 单个 WebView 窗口覆盖全部屏幕，可跨屏框选 | 每块屏一个遮罩：不能跨屏框选。它是单窗口方案验证不过时的退路 |
| 窗口识别 | 截屏时壳层一次性枚举窗口树，随帧交给前端做命中判断；矩形取可见边框（DWM frame bounds） | 鼠标每动一次询问壳层：遮罩盖住屏幕后，无法再向系统查询光标下是哪个窗口 |
| 标注引擎 | 自写对象模型，沿用 Canvas + SVG + DOM 混合绘制 | fabric.js、konva：压缩前 150～300 KB，违背“不引入重型库” |
| 贴到屏幕 | 壳层创建原生分层窗口，自绘描边与关闭按钮 | 每个贴图一个 WebView 窗口：预估每个多占几十 MB 内存，出现也慢 |
| 滚动截图 | 遮罩开洞，壳层定时发滚轮并截取选区，Rust 侧逐行指纹比对拼接；长图不回传前端 | 特征点匹配（钉钉用 OpenCV）：滚动是纯纵向平移，不需要 |

两项尚未验证的假设各有退路：单窗口遮罩横跨缩放比例不同的两块屏（S2 开头验证，退路见上表）；在 WebView 遮罩上用窗口区域开洞（S6 开头验证，退路是隐藏遮罩、另建小窗口放工具栏与预览）。

### 决策 3：默认热键改为 `Alt+Shift+S`

- 新默认值避开钉钉。已保存过热键的用户不受影响：偏好 `snapshot_global_hotkey` 优先于默认值。
- 应用内的按键监听、按钮提示和命令面板文案不再写死组合键，一律跟随当前设置；全局热键关闭时，应用内仍可用默认组合键。
- 仍用预设列表选择，不做自定义录入。

### 决策 4：托盘常驻

- 启用 `tauri` 的 `tray-icon` feature。点关闭按钮默认隐藏到托盘，偏好 `close_to_tray`（默认 `true`）可关闭此行为。托盘菜单三项：打开 OmniView、截图、退出；左键单击图标打开主窗口。不做开机自启。
- **托盘文案由前端下发**。前端用当前语言渲染好菜单文字与提示，经 `tray_set_labels` 交给壳层；首次调用时创建托盘，切换语言时重设。壳层不读词典，不含任何自然语言文本。
  - 这与 AGENTS.md 第 2 节“Rust 侧读取同源词典处理系统托盘/原生菜单”的表述不同。词典仍是唯一来源；放弃 Rust 侧读取，是因为那需要把词典打进壳层，并在 Rust 里再实现一套 ICU MessageFormat。
- 没有托盘时（创建失败，或运行环境没有托盘），关闭按钮回退为真正退出，避免留下一个找不回来的隐藏窗口。
- 退出走握手：托盘“退出”先通知前端保存阅读状态，再由前端调用 `window_close`。壳层设 2 秒看门狗，前端无响应时直接退出。
- 再次启动程序时，把已有实例的主窗口显示出来，包括它隐藏在托盘的情况。

| 维度 | 方案 A（采纳）：`tauri` 的 `tray-icon` feature | 方案 B：壳层手写 Win32 托盘 |
| :--- | :--- | :--- |
| 新增依赖 | `tray-icon` 一个 crate；它在 Windows 上用到的其余依赖都已在依赖图内 | 无 |
| 代码量与风险 | 约 150 行安全代码 | 约 250 行不安全代码，要自己处理消息循环与资源管理器重启后的图标重建 |
| 跨平台 | Windows、macOS、Linux 同一套接口 | 只支持 Windows |

### 决策 5：依赖变更

| 依赖 | 切片 | 归属 | 最小化 |
| :--- | :--- | :--- | :--- |
| `tauri` 的 `tray-icon` feature | S1 | 核心安装包 | 只开这一个 feature；图标复用已打包的应用图标，不开图片解码 feature |
| `omniview-snapshot` 引用 `image` | S6 | 核心安装包 | 工作区已有依赖，只用 PNG 编码 |

其余切片不新增依赖。全部切片合计，安装包增量预算为 0.3 MiB，每个切片交付时实测。

### 决策 6：分 6 个切片交付

S1 热键与托盘 → S2 取景与选区 → S3 工具栏与基础标注 → S4 效果类工具 → S5 贴到屏幕 → S6 滚动截图。每个切片单独过 Gate 3，未经验收不开下一个。

---

## 影响与回滚

- **影响范围**：
  - 壳层 `apps/desktop/src-tauri`：新增 `tray.rs`；`snapshot.rs` 自 S2 起按职责拆分。
  - 前端 `apps/desktop/src`：`components/snapshot/` 取代 `SnapshotStudioOverlay.tsx` 与 `snapshotCanvas.ts`，不保留两套实现。
  - 新增 `crates/omniview-snapshot`。
  - 契约：`architecture.md` 第 3.2 节记录桌面壳的窗口、托盘与截图命令、事件和偏好键，随切片增补。
  - 词典：7 个语种同步增加词条。
  - 存储：无数据库迁移。偏好键新增 `close_to_tray`，后续切片新增 `snapshot_tool_settings`。
- **不受影响**：`omniview-core`、`omniview-engine`、`omniview-ffi`、各查看器与存储 Schema。
- **回滚**：每个切片独立交付，可单独回退。
  - 托盘：把 `close_to_tray` 的默认值改为 `false`，即恢复“关闭即退出”；去掉 `tray-icon` feature 与 `tray.rs`，即完全移除。
  - 默认热键：改回常量即可。用户已保存的值不受这两个方向的变更影响。
  - 单窗口遮罩与遮罩开洞：退路见决策 2。
