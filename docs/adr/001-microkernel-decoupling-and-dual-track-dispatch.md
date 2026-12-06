# 001. 微内核彻底解耦、双轨命令分发与文本洞察扩展独立化

- **状态**：Accepted（由用户 PM + 架构师确认，2026-12-06）
- **日期**：2026-12-06
- **O'Reilly 知识底座参考**：
  - *Balancing Coupling in Software Design*（Ch.4 Coupling and Modularity, Ch.9 Volatility, Ch.10 Balancing Coupling：`Maintenance Effort = Strength × Distance × Volatility`）
  - *Software Architecture Patterns, Antipatterns, and Pitfalls*（O'Reilly 2026, Ch.28 Overcentralization Antipattern, Ch.31 Stamp Coupling Antipattern）
  - *Head First Software Architecture*（Ch.7 Modular Monoliths, Ch.8 Microkernel Architecture: Plugin Contracts）
  - *Clean Architecture*（Ch.17 Plugin Architecture）& *Get Your Hands Dirty on Clean Architecture*（Ch.3 Hexagonal / Ports & Adapters）
  - *Software Architecture: The Hard Parts*（Ch.5 Component-Based Decomposition, Ch.8 Reuse & Rate of Change）
  - *Building Evolutionary Architectures*（Ch.2/4 Fitness Functions）& *Software Architecture Metrics*（Ch.4 Well-Balanced Proportions, Ch.8 Coupling Fitness Functions）

---

## 背景与约束

Phase 1 只读 MVP 已完成核心功能闭环，但在面向 **Phase 2（精选编辑）→ Phase 3（标签/笔记/FTS5/磁盘管理/LAN-WAN 同步）→ Phase 4（本地 AI/RAG + 跨端原生壳 `omniview-ffi` + `worker_process` 重型插件）** 的深度架构评审中，暴露出四类结构性演化风险：

1. **假微内核与过度中心化**：`omniview-engine` 静态依赖全部 5 个 `omniview-viewer-*` crate，持有 PDF/Image 私有缓存字段，`OpenContext` 存在 Stamp Coupling，`omniview-core::DocumentProvider` 沦为死契约，全链路依赖 `into_any_arc().downcast::<ConcreteSession>()`，导致动态/独立进程插件无法落地且桌面壳已堆积 75 个手工转发命令。
2. **Phase 2 编辑契约类型死锁**：`EditableDocument` 方法签名使用 `&mut self`，与引擎会话池持有的跨线程共享 `Arc<dyn DocumentSession>` 冲突；`VfsProvider` 亦缺少原子写回（`VfsWriter`）与冲突校验契约。
3. **稳定内核被高易变格式细节反向污染**：`omniview-core::EngineEvent` 混入 `TextIndexCompleted` / `PdfSearchProgress`，`AssetRoute` 与 `AnchorCoordinate` 为封闭枚举，且缺乏进程内 `DomainEventBus` 解耦 Phase 3/4 下游消费者（FTS5 / Sync OpLog / AI 向量索引）。
4. **模块比例失衡**：`omniview-viewer-text/src/session.rs` 膨胀至 3,600+ 行，混杂基础文本引擎（分页/编码/基础搜索）与专业日志/结构化数据洞察（过滤、时间直方图、Minimap、大 JSON 树、脱敏摘录）。

核心性能与体积红线保持不变：Windows 安装包 `< 15 MB`、冷启动 `< 300 ms`、空载 RSS `< 70 MB`、100 MB 文本 `< 200 ms` 打开、热路径零不必要字节拷贝。

---

## 决策内容

### 决策 1：真微内核依赖倒置 + 能力 Trait + 双轨命令分发
- **内核零具体 Viewer 依赖**：`omniview-engine` 不再依赖任何 `omniview-viewer-*` crate，仅依赖 `omniview-core` 稳定契约与基础基础设施端口；各端启动入口（Composition Root，或独立的 `omniview-wiring` 装配 crate）负责构造具体 `DocumentProvider`（各自内聚私有缓存与依赖，消除 `OpenContext` Stamp Coupling）并通过 `EngineBuilder::register_provider(...)` 注入内核。
- **双轨 API 分层**：
  - **轨道 A（跨格式稳定核心契约 → 强类型 Trait 与稳定 API）**：生命周期（`doc_open` / `doc_close` / `request_cancel`）、统一资产流（`AssetProvider::read_asset` 返回 `Arc<[u8]>` 零拷贝）、书签/阅读状态、统一编辑（`EditableDocument` 改为 `&self` + 内部并发控制）、统一导出（`ExportableDocument`）、VFS（`VfsProvider` + `VfsWriter`）、插件/权益/同步核心接口。
  - **轨道 B（高易变格式专属动作 → 统一结构化分发 `doc_invoke`）**：在 `DocumentSession` 上定义 `invoke(&self, action: &str, payload: serde_json::Value, ctx: &InvokeContext) -> Result<serde_json::Value, AppError>`；Tauri 桌面壳与未来 `omniview-ffi` 暴露单一 `doc_invoke(doc_id, action, payload, request_id)` 命令即可透传所有内置/动态/独立进程插件动作；前端各 `*Client.ts` 继续维持严格 TypeScript 类型封装，不牺牲前端开发体验。
- **消除 `into_any_arc()` 强制向下转型**：内核不再依赖具体 Rust 类型 downcast；`EngineEvent` 用通用 `ViewerEvent { doc_id, viewer_kind, topic, request_id, payload }` 取代格式专属枚举变体；`AnchorCoordinate` 增加 `Custom { format, payload }` 支持插件开放扩展。

### 决策 2：前置执行 Wave A（先止血与微内核归位，再启动 Phase 2）
- 将整体重构拆分为 3 个低风险增量波次，避免大爆炸重写：
  - **Wave A（Phase 2 前置必做）**：修复 `TaskCancelRegistry` 泄漏（RAII `TaskGuard`）与 `StorageRepo::update_full_hash` `canonical_key` 唯一键合并归并；反转 `omniview-engine` 对 `omniview-viewer-*` 的依赖（经由 `omniview-wiring` 注册 `DocumentProvider`）；修正 `EditableDocument(&self)` 与 `VfsWriter` 契约；净化 `omniview-core::EngineEvent`；扩展 `check_architecture.py` 适应度函数守卫。
  - **Wave B（Phase 2 同期）**：落地 `AssetProvider` 统一资产路由与 `doc_invoke` 双轨命令迁移（兼容过渡期逐步收敛 `src-tauri` 75 个命令）；引入进程内 `DomainEventBus` 与有界 `WorkScheduler`；拆解超大文件与 `omniview-ext-text-insights` 独立扩展；升级桌面 `secure_store` 为 OS 原生加密存储（Windows DPAPI）。
  - **Wave C（Phase 3/4 前置）**：`StoragePort` 端口化 + SQLite WAL 读写分离连接池；`omniview-plugin-host` 去除 PDFium 硬编码并支持 `worker_process` 隔离通信；落地 `omniview-ffi`。

### 决策 3：日志与结构化数据洞察拆分为独立可插拔扩展 crate
- 将当前耦合在 `omniview-viewer-text` 中的专业日志与结构化数据能力（`analysis.rs`、`filter.rs`、`json_tree.rs` 及对应视图状态）拆分为独立 crate **`crates/omniview-ext-text-insights`**（实现核心扩展接口，如 `DocumentExtension` / `TextInsightExtension`，通过 `EngineBuilder` 或 `TextViewerProvider` 可选挂载）。
- `omniview-viewer-text` 回归精简高内聚定位：**大文件分层读取、编码探测与转码、稀疏行索引、虚拟视口分页、基础搜索、Markdown 渲染、Tail 追踪与 Phase 2 文本编辑**。
- 未来可按需裁剪（如极简移动端构型不编入日志分析扩展，或按权益/插件动态启用专业排障套件）。

---

## 替代方案对比

| 维度 | 方案 A：继续维持现状（平铺强类型命令 + `Any` downcast） | 方案 B（采纳）：真微内核 + 能力 Trait + 双轨 `doc_invoke` + 独立洞察扩展 |
| :--- | :--- | :--- |
| Phase 2~4 扩展成本 | 每增 1 动作改 4 层（viewer / engine / tauri+ffi / frontend），API 膨胀至 200+ | 核心命令数恒定；新格式或独立进程插件仅注册 Provider 即可生效 |
| 独立进程插件（OFD/mpv/AI） | 无法 downcast 为 Rust 具体类型，必须二次重构 | 原生兼容 `DocumentSession::invoke` 与 `AssetProvider` |
| 编译与模块解耦 | 改任一 Viewer 均触发 `omniview-engine` 全量重编 | `omniview-engine` 与各 Viewer 完全解耦，可并行独立编译测试 |
| 短期迁移风险 | 零短期改动，但 Phase 2 编辑 `&mut self` 仍必改 | 通过 Wave A→B→C 渐进演进，Wave A 保持 100% 既有测试绿灯 |

---

## 影响与回滚

- **影响范围**：
  - 契约层：`crates/omniview-core`（`DocumentProvider`、`DocumentSession`、`AssetProvider`、`EditableDocument`、`VfsWriter`、`EngineEvent`、`AnchorCoordinate`）
  - 内核与装配：`crates/omniview-engine`（去 viewer 依赖）、新增 `crates/omniview-wiring`（装配根，零外部新依赖）
  - 存储与门禁：`crates/omniview-storage`（`update_full_hash` 身份归并）、`tests/scripts/check_architecture.py`
  - Wave B 扩展拆分：新增 `crates/omniview-ext-text-insights`、`crates/omniview-viewer-text` 瘦身、`apps/desktop` 渐进切换 `doc_invoke`
- **回滚策略**：Wave A / B / C 均按独立 Git 提交与垂直切片推进；Wave B 迁移 `doc_invoke` 期间可保留旧 Tauri 命令作为薄兼容代理直至前端单测与 E2E 全绿后再下线，任一波次均可单提交无损回退。
