# OmniView — 权威架构与契约规范 (`architecture.md`)

> 本文档定义 **OmniView** 的核心抽象、跨阶段数据结构、IPC 规范、本地 SQLite 演进 Schema、插件协议与权益状态机。Phase 1 只读查看器的详细实现方案见 [`phase1-design.md`](phase1-design.md)。所有代码实现必须严格遵循本文档契约；遵循 [`AGENTS.md`](../AGENTS.md) 第 8 节，一切契约变更与方案实施前须先经用户（PM + 架构师 + QA）确认。

---

## 1. 架构总览与模块依赖图

OmniView 采用 **无头 Rust 核心引擎 + 各端最适外壳 + 垂直切片插件 + Local-First 单 SQLite 底座** 架构：

```mermaid
flowchart TD
    Locales["locales/ (manifest.json + ICU 词典包 · 零硬编码)"]

    subgraph Shells["各端最适外壳层 (UI 渲染、系统交互 · 反向注入 PlatformHost)"]
        S1["apps/desktop (Windows 首发 · macOS/Linux · Tauri v2 + React)"]
        S2["apps/apple (预留 · iPadOS/iOS/macOS SwiftUI 原生壳)"]
        S3["apps/android (预留 · Kotlin / Jetpack Compose 原生壳)"]
        S4["其他 OS 壳 (预留 · C ABI / FFI 接入)"]
    end

    FFI["crates/omniview-ffi (预留 · C ABI / UniFFI 跨端桥接)"]
    Engine["crates/omniview-engine (无头统一业务门面 · 会话/任务取消编排 · 零 UI 依赖)"]
    Core["crates/omniview-core (PlatformHost · EventSink · CancelToken · ResourceUri · VfsProvider · DocumentProvider · AnchorCoordinate · AppError)"]
    Vfs["crates/omniview-vfs (URI 路由: file:// · disk:// · content:// · https:// · archive://)"]
    Storage["crates/omniview-storage (SQLite WAL · 迁移器 · FTS5 · 未来 sqlite-vec)"]
    Sync["crates/omniview-sync (预留 · HLC/OpLog · E2EE · LAN P2P / WAN BYOS-Relay)"]
    PluginHost["crates/omniview-plugin-host (Manifest · SHA-256 · 动态下载/静态编入/进程隔离)"]
    Entitlement["crates/omniview-entitlement (Ed25519 离线凭证 · 广告状态机)"]

    subgraph Viewers["独立格式垂直切片 (纯无头 Rust · 仅依赖 core)"]
        V1["viewer-text (分层安全读取 + ropey)"]
        V2["viewer-image (Tile + Rgba8 Buffer)"]
        V3["viewer-epub (zip + ammonia + CSS)"]
        V4["viewer-office (calamine + OOXML)"]
        V5["viewer-pdf (PDFium 动态/静态桥接)"]
    end

    Locales -.->|"词典驱动"| Shells
    Locales -.->|"ErrorCode/菜单映射"| Engine
    S1 <-->|"控制流: Tauri IPC (URI) / 媒体流: Custom Protocol"| Engine
    S2 & S3 & S4 <-->|"控制流: FFI / 媒体流: 零拷贝缓冲"| FFI
    FFI --> Engine
    Shells -.->|"反向注入 PlatformHost & EventSink"| Engine
    Engine -.->|"事件流: EventSink::emit"| Shells
    Engine --> Core
    Engine --> Vfs
    Engine --> Storage
    Engine --> Sync
    Engine --> PluginHost
    Engine --> Entitlement
    Engine --> Viewers
    Vfs --> Core
    Sync --> Core
    Sync --> Storage
    Viewers --> Core
    PluginHost --> Core
```

---

## 2. 核心 Trait 与统一跨端/资源/锚点协议 (`omniview-core`)

### 2.1 统一资源寻址 (`ResourceUri`) 与 VFS 契约

为兼容本地文件、未来**系统磁盘管理**、**网页查询**以及移动端受限沙箱（如 Android SAF `content://`、iPadOS Security-Scoped 资源），系统内部（Trait、IPC/FFI、UI、SQLite）严禁使用裸操作系统路径字符串，一切目录、卷与资源一律通过规范化 URI 寻址（如 `file:///D:/docs/a.pdf`、`disk://volumes`、`content://...`、`https://example.com`、`archive://...`）：

```rust
use serde::{Deserialize, Serialize};

/// 经 RFC 3986 / 8089 规范化校验的资源标识符（禁止裸 OS 路径）
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ResourceUri(String);

pub enum ResourceKind {
    File,
    Directory,
    Volume,
    WebPage,
}

pub struct VfsEntry {
    pub uri: ResourceUri,
    pub parent_uri: Option<ResourceUri>,
    pub name: String,
    pub kind: ResourceKind,
    pub size_bytes: Option<u64>,
    pub modified_at: Option<i64>,
}

pub trait ReadSeek: std::io::Read + std::io::Seek {}
impl<T: std::io::Read + std::io::Seek> ReadSeek for T {}

pub trait ResourceHandle: Send + Sync {
    fn uri(&self) -> &ResourceUri;
    /// 仅可直接内存映射的 file:// 本地文件返回 Some；Android content:// 或远端流返回 None
    fn try_local_path(&self) -> Option<&std::path::Path>;
    fn size_bytes(&self) -> Option<u64>;
    fn open_reader(&self) -> Result<Box<dyn std::io::Read + Send>, AppError>;
    /// 跨端大文件随机读取降级通道（当 try_local_path() 为 None 或需规避 Windows 占锁时使用）
    fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError>;
}

pub trait VfsProvider: Send + Sync {
    fn scheme(&self) -> &'static str;
    fn stat(&self, uri: &ResourceUri) -> Result<VfsEntry, AppError>;
    fn list_dir(&self, dir_uri: &ResourceUri) -> Result<Vec<VfsEntry>, AppError>;
    fn open_read(&self, uri: &ResourceUri) -> Result<Box<dyn ResourceHandle>, AppError>;
}
```

> **分层安全读取策略（防 Windows 占锁与外部截断崩溃）**：
> - `< 4 MB` 文件一次性读入内存并**立即关闭文件句柄**（Windows 下不阻塞外部编辑器保存或删除）。
> - `>= 4 MB` 大文件优先采用带共享读写权限的分块 `open_seekable_reader()` + LRU 页缓存；仅在明确只读大映射场景受控使用 `mmap`，且定期校验 `mtime/size` 变更并通知外壳提示重载。

### 2.2 平台宿主注入 (`PlatformHost`)、事件流 (`EventSink`) 与任务取消 (`CancelToken`)

核心逻辑不直接感知具体操作系统 API，由各端外壳启动时向 `OmniViewEngine` 注入 `PlatformHost` 与 `EventSink`：

```rust
use std::sync::{Arc, atomic::{AtomicBool, Ordering}};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlatformKind {
    Windows,
    MacOs,
    Linux,
    Android,
    Ios,
    IpadOs,
    Other(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FormFactor {
    Desktop,
    Tablet,
    Phone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginPolicy {
    DynamicDownload,  // Windows / macOS / Linux
    StaticBundled,    // iOS / iPadOS App Store 合规
    HostNativeBridge, // 宿主系统能力桥接（如系统原生 PDFKit / 媒体解码）
}

pub trait PlatformHost: Send + Sync {
    fn platform_kind(&self) -> PlatformKind;
    fn form_factor(&self) -> FormFactor;
    fn plugin_policy(&self) -> PluginPolicy;
    fn app_data_dir_uri(&self) -> Result<ResourceUri, AppError>;
    fn cache_dir_uri(&self) -> Result<ResourceUri, AppError>;
    fn plugin_dir_uri(&self) -> Result<ResourceUri, AppError>;
    fn log_dir_uri(&self) -> Result<ResourceUri, AppError>;
    fn system_locale(&self) -> Option<String>;
    fn secure_store_get(&self, key: &str) -> Result<Option<String>, AppError>;
    fn secure_store_set(&self, key: &str, value: &str) -> Result<(), AppError>;
    /// 允许各端外壳向内核注入平台专属 VFS（如 Android SAF content://、iPadOS FileProvider）
    fn register_platform_vfs_providers(&self) -> Vec<Box<dyn VfsProvider>>;
}

/// 零依赖轻量任务取消令牌（用于快滑取消旧 PDF 页渲染、中止长搜索或关标签页清理）
#[derive(Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);
impl CancelToken {
    pub fn cancel(&self) { self.0.store(true, Ordering::Relaxed); }
    pub fn is_cancelled(&self) -> bool { self.0.load(Ordering::Relaxed) }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum EngineEvent {
    SearchHitBatch { request_id: u64, doc_id: u64, anchors: Vec<AnchorCoordinate> },
    PluginDownloadProgress { plugin_id: String, received_bytes: u64, total_bytes: Option<u64> },
    HashComputed { file_id: String, canonical_key: String },
    SyncHandoffReceived { file_id: String, source_device: String },
    PluginCrashed { plugin_id: String, doc_id: u64 },
    DocumentExternalModified { doc_id: u64, uri: ResourceUri },
}

pub trait EventSink: Send + Sync {
    fn emit(&self, event: EngineEvent);
}

/// 平台无关的像素渲染输出：桌面 WebView2 / Apple CGImage-Metal / Android Bitmap 各自用最适方式上屏
pub struct RenderPixelBuffer {
    pub width: u32,
    pub height: u32,
    pub bytes_rgba8: Vec<u8>,
}
```

### 2.3 跨阶段统一锚点 (`AnchorCoordinate`)

Phase 1 阅读进度、Phase 2 PDF 批注、Phase 3 双链笔记与 Phase 4 AI RAG 溯源跳转**全部复用同一套坐标协议**：

```rust
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AnchorCoordinate {
    TextByteRange {
        start_byte: u64,
        end_byte: u64,
        line_hint: Option<u64>,
    },
    PdfPageRect {
        page_index: u32,
        /// 归一化坐标 [0.0, 1.0]，与 DPI/缩放无关
        x: f32,
        y: f32,
        w: f32,
        h: f32,
    },
    EpubCfi {
        spine_index: u32,
        cfi: String,
    },
    SpreadsheetCell {
        sheet: String,
        row: u32,
        col: u32,
    },
    OfficeParagraph {
        section_id: String,
        paragraph_index: u32,
    },
    /// 为后续音视频扩展预留
    MediaTimestamp {
        start_ms: u64,
        end_ms: Option<u64>,
    },
    /// 为后续网页查询与摘录预留
    WebSelection {
        css_selector: String,
        text_quote: String,
        url_fragment: Option<String>,
    },
}
```

### 2.4 文档能力矩阵、四级探测路由与提供者契约

- **格式探测优先级（防扩展名错配与 OOM）**：
  1. **Magic Bytes 魔数嗅探**（读取文件头部字节匹配 `%PDF-`、ZIP/OOXML/EPUB、`PNG`/`JPEG`/`WebP` 等）
  2. **扩展名匹配**（仅在无冲突魔数或纯文本类格式时采纳）
  3. **文本/编码启发式采样**（基于 `chardetng` 采样前 64KB 判断合法文本与编码）
  4. **拒绝未知二进制**：返回 `ErrorCode::UnsupportedFormat`，严禁对未知大二进制文件强行解码。

```rust
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct DocumentCapabilities {
    pub read: bool,
    pub search: bool,
    pub outline: bool,
    pub text_extract: bool,
    pub edit: bool,   // Phase 1 恒为 false
    pub export: bool, // Phase 1 恒为 false
}

pub trait DocumentProvider: Send + Sync {
    fn id(&self) -> &'static str;
    fn supported_extensions(&self) -> &'static [&'static str];
    fn sniff_magic(&self, header: &[u8]) -> bool;
    fn open(&self, resource: &dyn ResourceHandle) -> Result<Box<dyn DocumentSession>, AppError>;
}

pub trait DocumentSession: Send + Sync {
    fn capabilities(&self) -> DocumentCapabilities;
    fn metadata(&self) -> Result<DocumentMetadata, AppError>;
    fn outline(&self) -> Result<Vec<OutlineNode>, AppError>;
    /// 流式文本提取：服务于 Phase 1 搜索与 Phase 3/4 索引建库
    fn extract_text_stream(
        &self,
        sink: &mut dyn FnMut(TextChunk) -> Result<(), AppError>,
    ) -> Result<(), AppError>;
}

// Phase 2/3 扩展预留 Trait（Phase 1 仅定义接口，不写业务实现）
pub trait EditableDocument: DocumentSession {
    fn apply_patch(&mut self, patch_json: serde_json::Value) -> Result<(), AppError>;
    fn save(&mut self, target_uri: &ResourceUri) -> Result<(), AppError>;
}

pub trait ExportableDocument: DocumentSession {
    fn supported_targets(&self) -> &'static [&'static str];
    fn export_to(&self, target_ext: &str, out_uri: &ResourceUri) -> Result<(), AppError>;
}
```

### 2.5 统一错误信封 (`AppError`)

Rust 层绝不向外壳泄露原始 panic 或无结构字符串，所有错误映射为可 i18n 的错误码：

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    FileNotFound,
    PermissionDenied,
    InvalidResourceUri,
    UnsupportedUriScheme,
    UnsupportedFormat,
    CorruptedDocument,
    EncodingDetectionFailed,
    PluginNotInstalled,
    PluginVerificationFailed,
    EntitlementRequired,
    InternalError,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppError {
    pub code: ErrorCode,
    /// 各端外壳使用 `errors.{code}` 翻译，并传入 params 进行 ICU 插值
    pub params: serde_json::Value,
    pub recoverable: bool,
}
```

---

## 3. 无头引擎 API、IPC 与跨端桥接规范

### 3.1 单一核心门面 + 多壳映射原则

- 所有业务能力统一定义在 **`crates/omniview-engine::OmniViewEngine`** 上，使用扁平可序列化参数与不透明句柄 `DocHandle(u64)`：
  - `doc_open(uri)` → 返回 `doc_id`、`uri`、`viewer_kind`、`capabilities`、`metadata`、`last_anchor`
  - `doc_close(doc_id)`
  - `text_get_info(doc_id)` / `text_read_viewport(doc_id, start_line, line_count)` / `text_set_encoding(doc_id, encoding_name)` / `text_search(doc_id, query, request_id)` → 仅返回可视区行切片，搜索命中通过 `EventSink::SearchHitBatch` 流式推送
  - `pdf_get_page_metrics(doc_id, page_index)` / `pdf_render_page(doc_id, page_index, scale)` / `pdf_search(doc_id, query, request_id)`
  - `image_get_info(doc_id)` / `image_render_tile(doc_id, z, x, y)` / `image_list_siblings(doc_id)`
  - `epub_get_spine(doc_id)` / `epub_resolve_cfi(doc_id, cfi)`
  - `office_list_sheets(doc_id)` / `office_read_sheet_viewport(doc_id, sheet_idx, row_start, row_count, col_start, col_count)` / `office_get_slide_count(doc_id)`
  - `vfs_list_dir(uri)` / `vfs_stat(uri)` / `vfs_list_volumes()`（面向后续系统磁盘管理预留）
  - `web_fetch_preview(uri)`（面向后续网页查询预留）
  - `sync_status()` / `sync_pair_device(pairing_payload)` / `sync_trigger()` / `sync_pull_blob(file_id)`（面向后续跨设备接力同步预留）
  - `request_cancel(request_id)`（触发对应 `CancelToken`，异步进度、命中批次与接力通知通过 `EventSink` 单向推送）
  - `plugin_status(plugin_id)` / `plugin_install(plugin_id)`
  - `entitlement_status()` / `ad_slot_config()`
- **各端零复制映射方式**：
  - **桌面端 Tauri 壳 (`apps/desktop`)**：将上述方法 1:1 透传为 Tauri Commands；大位图、瓦片与内嵌资源严禁走 JSON Base64，强制通过 Tauri Custom Protocol（`omniview-asset://pdf/<doc_id>/page/<index>?scale=1.5`、`omniview-asset://image/<doc_id>/tile/<z>/<x>/<y>`、`omniview-asset://office/<doc_id>/media/<rel_id>`、`omniview-epub://<doc_id>/<internal_spine_path>`）或 `tauri::ipc::Response::new(bytes)` 传输。
  - **未来原生壳（Apple SwiftUI / Android Compose / 其他系统）**：通过 `omniview-ffi`（C ABI / UniFFI）直接调用同一套 `OmniViewEngine` 方法，直接接收 `RenderPixelBuffer` / 原始字节切片上屏，不经过 WebView 与 JSON 编解码。

---

## 4. 本地 SQLite 数据底座与四阶段 Schema 演进 (`omniview-storage`)

### 4.1 连接初始化与迁移铁律

- 存储位置：由各端外壳通过 `PlatformHost::app_data_dir_uri()` 注入（Windows 桌面壳映射至 `%LOCALAPPDATA%\OmniView\`，Apple/Android 壳映射至各自沙箱目录），内部存放 `omniview.db`。
- **每次建连**必须执行并断言以下 Pragma：
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  ```
- 迁移文件存放于 `crates/omniview-storage/migrations/V001__*.sql`，**只增不改**，由 `schema_migrations` 表跟踪版本号。

### 4.2 Phase 1 核心表结构 (`V001__init.sql`，已面向跨端同步解耦)

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    applied_at  INTEGER NOT NULL
);

-- 全局内容身份（两阶段指纹：打开瞬间写 fast_fingerprint 秒开，后台/同步时补齐 canonical_key 与 blake3_hash）
CREATE TABLE IF NOT EXISTS files (
    id               TEXT PRIMARY KEY,          -- UUID v7
    fast_fingerprint TEXT,                      -- 头64KB + 尾64KB + size 摘要（< 1ms 秒开用）
    canonical_key    TEXT UNIQUE,               -- 'blake3:<hex>' 或规范化 'https://...'（异步补齐后可同步）
    blake3_hash      TEXT,
    file_size        INTEGER,
    mime_or_ext      TEXT NOT NULL,
    display_name     TEXT NOT NULL,
    hlc_ts           TEXT NOT NULL,             -- 混合逻辑时钟 '<wall_ms>-<counter>-<device_id>'
    deleted_at_hlc   TEXT,                      -- 软删除墓碑，禁止物理 DELETE
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_fast_fp ON files(fast_fingerprint);
CREATE INDEX IF NOT EXISTS idx_files_hash ON files(blake3_hash);

-- 设备本地 URI 绑定表（仅留存本机，不同步至其他设备）
CREATE TABLE IF NOT EXISTS device_file_bindings (
    device_id       TEXT NOT NULL,
    file_id         TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    uri_scheme      TEXT NOT NULL,             -- 'file' | 'disk' | 'content' | 'https' | 'archive'
    local_uri       TEXT NOT NULL,             -- 规范化 ResourceUri，严禁裸 OS 路径
    last_seen_at    INTEGER NOT NULL,
    PRIMARY KEY (device_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_bindings_uri ON device_file_bindings(device_id, local_uri);
CREATE INDEX IF NOT EXISTS idx_bindings_scheme ON device_file_bindings(uri_scheme);

-- 阅读进度与视图状态按 (file_id, device_id) 记录：既保留本机完整现场，又支持“接力自 Windows/iPad”
CREATE TABLE IF NOT EXISTS reading_states (
    file_id          TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    device_id        TEXT NOT NULL,
    anchor_json      TEXT NOT NULL,             -- 序列化 AnchorCoordinate（图像类等无锚点格式可为空串）
    zoom_scale       REAL DEFAULT 1.0,
    view_state_json  TEXT,                      -- V002__reading_view_state.sql 新增：完整阅读/排障视图快照 JSON
    hlc_ts           TEXT NOT NULL,
    last_opened_at   INTEGER NOT NULL,
    PRIMARY KEY (file_id, device_id)
);

CREATE TABLE IF NOT EXISTS bookmarks (
    id              TEXT PRIMARY KEY,
    file_id         TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    device_id       TEXT NOT NULL,
    title           TEXT NOT NULL,
    anchor_json     TEXT NOT NULL,
    hlc_ts          TEXT NOT NULL,
    deleted_at_hlc  TEXT,
    created_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS preferences (
    key             TEXT PRIMARY KEY,
    scope           TEXT NOT NULL CHECK (scope IN ('device_local', 'global_sync')),
    device_id       TEXT NOT NULL,
    value_json      TEXT NOT NULL,
    hlc_ts          TEXT NOT NULL,
    updated_at      INTEGER NOT NULL
);
```

### 4.3 Phase 3 & Phase 4 演进预留表（不提前建表，仅锁定关联语义）

- **Phase 3 (`V003__tags_notes_fts_sync.sql`)**：
  - `tags(id, name, color, hlc_ts, deleted_at_hlc)`、`file_tags(file_id, tag_id, hlc_ts, deleted_at_hlc)`
  - `annotations(id, file_id, device_id, anchor_json, quote_text, note_markdown, hlc_ts, deleted_at_hlc, created_at, updated_at)`
  - `sync_peers(device_id, device_name, public_key_ed25519, last_sync_hlc, transport_kind)` 与 `sync_oplog(op_id, entity_kind, entity_id, payload_json, hlc_ts)`
  - `fts_documents`（`CREATE VIRTUAL TABLE fts_documents USING fts5(file_id UNINDEXED, title, content, tokenize='unicode61')` + CJK 分词预处理）
- **Phase 4 (`V004__ai_knowledge_vec.sql`)**：
  - `document_chunks(id, file_id, anchor_json, chunk_text, token_count, model_id)`
  - `vec_chunks`（基于 `sqlite-vec` 虚拟表存储向量），查询采用 **70% 向量相似度 + 30% FTS5 BM25 混合检索（Hybrid Search）**，命中切片直接携带 `anchor_json` 回跳文档精确位置。

---

## 5. 插件系统与崩溃隔离规范 (`omniview-plugin-host`)

### 5.1 插件目录与 Manifest 契约

- 插件根目录由 `PlatformHost::plugin_dir_uri()` 注入（Windows 桌面壳默认映射至 `%LOCALAPPDATA%\OmniView\plugins\<plugin-id>\<version>\`）。
- `manifest.json` 标准结构：

```json
{
  "id": "omniview.viewer.pdfium",
  "version": "1.0.0",
  "abi_version": 1,
  "platform": "windows-x86_64",
  "entry": "pdfium.dll",
  "sha256": "<64-hex-chars>",
  "min_app_version": "0.1.0",
  "isolation_mode": "in_process_ffi"
}
```

### 5.2 跨端加载策略与崩溃隔离规则

1. **默认内置与按需扩展分级**：
   - **PDFium（桌面端默认内置）**：为保障高频核心 PDF 格式开箱即用、`0 下载 / 0 弹窗`，桌面端随安装包附带轻量 `pdfium.dll`（压缩增量 ~2-3 MB，整包依然 `< 15 MB`）。`PluginManager` 按「用户目录已验证版本 -> 应用内置资源目录 (`bundled_resource_dir_uri`)」优先发现；仅在内置组件被意外删除或损坏时触发异常恢复提示与按需修复下载/本地导入。
   - **重型可选扩展（`PluginPolicy::DynamicDownload`）**：高保真 Office、OFD、音视频 (`mpv`/FFmpeg)、本地 AI 模型等按需下载，下载后强制校验 `sha256` 与 `abi_version` 才允许挂载。
2. **App Store / 移动端合规模式**：在 iOS / iPadOS 等禁止运行时下载可执行机器码的平台，通过 `PlatformHost::plugin_policy()` 自动切换为 `StaticBundled` 或 `HostNativeBridge`（例如复用系统原生 PDFKit / 媒体框架），核心查看接口保持不变。
3. **隔离模式分级**：
   - `in_process_ffi`（如桌面端 PDFium）：所有 FFI 调用包裹在 `catch_unwind` + 空指针检查中，严禁跨 FFI panic。
   - `worker_process`（未来桌面端复杂 Office 高保真、OFD、音视频 mpv/FFmpeg）：运行于独立受限子进程，通过管道/共享内存通信；插件崩溃仅关闭对应标签页并提示重启，**绝不拖垮主进程**。

---

## 6. 商业化权益与广告状态机 (`omniview-entitlement`)

### 6.1 订阅层级与离线签名凭证

- **层级枚举**：`Free` | `Pro` | `ProAiAddon`
- **离线令牌格式（Ed25519 签名 JSON Payload）**：
  - 字段：`sub`、`tier`、`issued_at`、`expires_at`、`grace_until`（过期后 `14~30` 天离线宽限期）、`features`、`signature`
  - 客户端内置只读公钥验证签名，断网期间只要 `now <= grace_until` 即可离线完整使用 Pro 功能。
  - `ProAiAddon` 单独计量托管大模型 Token 额度；自带 Key（BYOK）与本地模型（Ollama/llama.cpp）归属 `Pro` 权益，不消耗官方托管额度。

### 6.2 推广期广告可见性规则

```text
show_ad_slot =
    (entitlement.tier == Free)
    AND (current_view IN [HomeEmptyState, SidebarFooter])  // 阅读视口内恒为 false
    AND (app_first_frame_elapsed_ms >= 1500)
    AND (privacy_consent_ok)
    AND (remote_ad_payload_ready)                         // 超时/断网自动折叠为 0px
```

---

## 7. 跨设备同步架构与接力阅读协议 (`omniview-sync`)

### 7.1 双层分离同步模型

为同时支撑 **同局域网直连** 与 **跨网络异地同步**，并兼顾手机/iPad 的流量与存储空间，同步数据分为两层：

1. **状态增量层（KB 级，自动高频同步）**：
   - 包含 `files` 元数据、`reading_states`（`AnchorCoordinate` + `device_id`）、`bookmarks`、`tags`、`annotations`、`preferences`。
   - 冲突消解采用 **混合逻辑时钟（HLC：`wall_ms + counter + device_id`）+ 实体级 LWW / 追加日志（OpLog）+ 墓碑软删除（`deleted_at_hlc`）**，容忍设备离线与时钟偏移（参考 *Designing Data-Intensive Applications* Ch.10）。
2. **内容寻址大文件层（按需分块拉取）**：
   - 基于 `blake3_hash` 进行分块校验与断点续传，支持三种每设备/每文件夹策略：
     - `MetadataOnly`：仅同步阅读进度与笔记，打开时若本机无同哈希文件则提示按需拉取。
     - `LanAutoSync`：仅在同局域网 Wi-Fi/有线直连时自动缓存最近阅读文件。
     - `OnDemandPull`：点击接力卡片时按阅读页/片段优先级流式拉取原文件。

### 7.2 可插拔传输层 (`SyncTransport`) 与端到端加密 (E2EE)

```rust
pub struct HlcTimestamp {
    pub wall_ms: u64,
    pub counter: u16,
    pub device_id: String,
}

pub enum BlobPullPolicy {
    MetadataOnly,
    LanAutoSync,
    OnDemandPull,
}

pub struct SyncEnvelope {
    pub sender_device_id: String,
    pub hlc: HlcTimestamp,
    /// AEAD (XChaCha20-Poly1305 / AES-GCM) 加密后的状态/分块载荷，中继服务器零明文接触
    pub ciphertext: Vec<u8>,
}

pub trait SyncTransport: Send + Sync {
    fn transport_kind(&self) -> &'static str; // "lan_p2p" | "webdav" | "s3" | "e2ee_relay"
    fn push_envelopes(&self, envelopes: &[SyncEnvelope]) -> Result<(), AppError>;
    fn pull_envelopes(&self, since_hlc: &HlcTimestamp) -> Result<Vec<SyncEnvelope>, AppError>;
    fn fetch_blob_chunk(&self, blake3_hash: &str, offset: u64, len: u32) -> Result<Vec<u8>, AppError>;
}
```

- **同局域网直连（LAN P2P）**：mDNS/DNS-SD 局域网发现 + 扫码/配对码建立 Ed25519 设备互信 + TLS 1.3 直连传输，无需任何公网服务器即可毫秒级同步。
- **跨网络同步（WAN）**：
  - **BYOS（自带存储）**：支持 WebDAV、S3 兼容对象存储或系统网盘同步目录，写入加密后的增量包与分块。
  - **官方加密中继/云同步**：提供 NAT 穿透/加密信箱中继与可选云缓存，密钥仅保存在用户设备（`PlatformHost::secure_store_*`）与助记词/配对链路中，服务端只转发和存储密文。

### 7.3 端到端接力阅读流程 (Handoff)

```text
1. 用户在 Windows 阅读《某PDF》至第 42 页 → 写入本机 reading_states(file_id, win_id, PdfPageRect{42})
2. 状态增量层经 LAN P2P 或 WAN E2EE 同步至 iPad/手机（仅几百字节）
3. 用户打开 iPad OmniView 首页 → 卡片显示“继续阅读来自 Windows 的《某PDF》· 第 42 页”
4. 用户点击卡片：
   - 若 iPad 本地已有同 blake3_hash 文件 → 直接用本机 device_file_bindings 打开并精确定位第 42 页
   - 若 iPad 本地无此文件 → 触发 sync_pull_blob(file_id) 按需拉取加密分块并立即跳转第 42 页
```

---

## 8. 数据驱动国际化清单契约 (`locales/manifest.json`)

系统内部**不存在任何语言枚举或语种分支判断**，一切语种能力由 `locales/manifest.json` 声明驱动：

```json
{
  "default_locale": "en",
  "locales": [
    {
      "code": "zh-CN",
      "native_name": "简体中文",
      "direction": "ltr",
      "fallback_chain": ["en"],
      "font_stack": ["Microsoft YaHei UI", "Noto Sans SC", "sans-serif"]
    },
    {
      "code": "en",
      "native_name": "English",
      "direction": "ltr",
      "fallback_chain": [],
      "font_stack": ["Segoe UI", "Inter", "sans-serif"]
    }
  ]
}
```

- **零兜底硬编码**：找不到词条时按 `fallback_chain` → `default_locale` 词典查找；若仍缺失则在开发/CI 阶段直接报错阻断，绝不在代码中内联自然语言兜底文本。
- **运行时行为**：窗口切换语种时同步更新 `<html lang dir>`、`Intl.Collator`（用于系统磁盘目录排序）、`Intl.NumberFormat` / `Intl.DateTimeFormat` 与原生托盘菜单词典。

---

## 9. 分阶段验收清单 (Definition of Done)

| 阶段 | 客观验收标准 (DoD) |
| :--- | :--- |
| **Phase 0** | Windows x64 安装包 `< 15 MB`；已记录初始依赖清单与 Release 安装包体积基线；冷启动 `< 300 ms`；空载 RSS `< 70 MB`；`crates/*` 零 `tauri`/OS-UI 依赖且所有业务经由无头 `omniview-engine` + `PlatformHost`/`EventSink`/`CancelToken` 注入运行；所有文件/目录接口均采用 `ResourceUri`（`omniview-vfs` 外零裸 OS 路径）；`V001` Schema 含 `fast_fingerprint`、`preferences.scope`、`device_file_bindings` 与 `hlc_ts`/`deleted_at_hlc`；脱敏滚动诊断日志不泄露路径/正文；通过 `locales/manifest.json` 动态添加测试语种无需修改任何代码即可生效且 CI 词条校验通过；Python 测试数据构造器可确定性生成 100 MB 大文本与多编码测试文件（输出至 `tests/.generated/`）；100 MB 文本原型 `< 200 ms` 打开并 60fps 滚动且不占锁小文件。 |
| **Phase 1** | 文本/代码/MD/CSV、图片、PDF（按需插件）、EPUB（含竖排/CSP）、Office 基础只读全部基于 `ResourceHandle` + 四级探测路由流畅查看；`tests/generators/` 与 `tests/fixtures/` 回归集（多编码/大文件/合成与畸形 PDF/含脚本 EPUB/图片/Office OOXML）全绿；阅读状态跨重启恢复；Home/侧栏非侵入广告位按状态机正常显示与折叠。 |
| **Phase 2** | 文本/MD 支持撤销/重做与安全写回；PDF 支持批注/旋转/合并拆分；图片支持裁剪与基础标注；已有只读性能基线无回退。 |
| **Phase 3** | 标签管理、锚点高亮与双链笔记可用；MD/PDF/图片常用格式转换跑通；万级本地文档 SQLite FTS5 毫秒级检索（含 CJK）；`disk://` 卷与目录浏览基础能力跑通；同局域网 P2P 与 BYOS WebDAV/S3 跨设备阅读接力（`AnchorCoordinate` + 按需文件块拉取）可用。 |
| **Phase 4** | 离线索引队列不卡 UI；70/30 混合检索回答准确率与溯源跳转精确到页/行/CFI/网页选区；BYOK、本地模型与托管额度切换正常；跨网端到端加密中继同步与多端 AI 知识库协同稳定运行。 |

---

## 10. ADR 模板与变更纪律

在 `docs/adr/NNN-short-title.md` 记录重大架构决策（如引入新插件进程通信协议、更换分词器或向量维度）：

```markdown
# NNN. <决策标题>
- **状态**：Proposed | Accepted | Superseded
- **日期**：YYYY-MM-DD
- **O'Reilly 知识底座参考**：<如涉及 `digital-knowledge` 检索，记录书名与章节>
- **背景与约束**：为什么需要做此决策，受限于哪些性能/体积/安全红线？
- **决策内容**：最终选定方案与替代方案对比。
- **影响与回滚**：影响哪些 crate/表结构，以及最坏情况的回退方式。
```
