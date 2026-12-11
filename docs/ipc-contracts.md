# IPC 契约：Rust 类型来源、存量迁移与回归

决策见 [ADR-005](adr/005-rust-owned-ipc-contracts.md)，接口与分层以 [architecture.md](architecture.md) §3.1 为准。

## 当前范围与代码组织

- 通用 DTO：`omniview-core` 的锚点、文档能力、元数据、错误、`EngineEvent`；`omniview-engine` 的 `DocOpenArgs`、`DocInvokeArgs`、`DocOpenResponse`。
- 文本 DTO：请求结构、`TextDocumentInfo`、`TextLineSlice`、`TextViewportResponse`、`TailPollKind`、`TextTailPollResponse` 均属于 `omniview-viewer-text`。各请求的 `ACTION` 及无参数动作的常量同时用于生产分发和生成映射；生成器通过生产处理方法的函数签名推断带参数动作的请求和响应，防止独立维护返回类型。
- 搜索参数、`FilterCombineMode` 与 `TextIndexCompleted` 仍属于文本查看器；过滤、时间分析、Minimap、JSON、摘录的请求及响应属于 `omniview-ext-text-insights`，复用已批准的默认关闭 `ipc-contract` feature，不将扩展类型移入 core。
- 生成与测试服务：`crates/omniview-wiring/examples/ipc_contract.rs`。仅在 `ipc-contract` feature 开启时编译，提供 `--write`、只读的 `--check` 及测试用 `--serve` JSON-lines 传输。
- 生成产物：`apps/desktop/src/generated/core.ts`、`text.ts`、`insights.ts`、`fixtures.ts`；前三者用于客户端，fixtures 由 Rust 真实 serde 序列化并作为 TypeScript `satisfies` 样例检查。
- 客户端：`docClient.docOpen` 使用生成的命令名和请求／响应类型；下表的文本基础客户端均经 `contractClient.invokeDocumentAction` 从 action 推断载荷与返回类型，对组件暴露的既有方法名与参数保持不变。
- 回归：`ipcContract.test.ts` 使用真实客户端和真实无头引擎，只替换 Tauri 的运输入口。测试用 Node 子进程通信放在 support 的 `.mjs` 中，其小型 `.d.mts` 声明仅描述进程桥，不复制 IPC DTO。
- `ipcInsightsContract.test.ts` 覆盖搜索与洞察。测试服务将实际 `EventSink` 事件暂存，通过测试专用 `contract.take_events` 排空，再经 Tauri 的事件运输 mock 送入真实 `systemClient.onEngineEvent`；用实际任务注册表判断搜索任务释放，不假设搜索具有完成事件。

### 迁移进度

| 已迁移动作 | 请求／响应要点 |
| --- | --- |
| `doc_open` | 通用 DTO；客户端显式归一化对象阅读状态 |
| `text.read_viewport` | 首个样板，视口行数据与 500 行上限 |
| `text.get_info` | 客户端发送 `null`；`detected_encoding` 必返 |
| `text.set_encoding` | `encoding_name`；返回完整信息，保留初次检测编码；非法编码返回结构化错误 |
| `text.read_context_lines` | `center_line` / `before` / `after`；最多 201 行 |
| `text.read_lines` | `line_numbers`；保留请求顺序与重复项，跳过越界行，最多 200 项；空数组客户端短路 |
| `text.read_full_line` | `line_number` / `max_bytes`；返回行或 `null`，默认预算 512 KiB，预算下限 4 KiB、上限 4 MiB |
| `text.poll_tail` | 客户端发送 `null`；`unchanged` / `appended` / `truncated` / `rotated`，过滤行数为 nullable |
| `text.find_next` | 查询、起始行、方向和大小写选项；返回行号（包含 0）或 `null`，支持回绕 |
| `text.search` | 正则、多条件包含／排除；响应仅为 null 确认，命中走 `SearchHitBatch`，按文档与请求 ID 关联 |
| `text.filter_apply` / `text.filter_status` | 渐进过滤、扫描状态、堆栈附带行、取消与后发请求替换 |
| `text.read_filtered_viewport` | 过滤结果分页；请求保留默认列范围 |
| `text.json_inspect_children` / `text.json_read_node` | 分页、字节区间、JSONL、preview_chars 缺省／null 及条件省略的 preview_truncated |
| `text.jump_timestamp` | 时间戳跳转及 nullable 匹配信息 |
| `text.get_minimap` / `text.get_time_histogram` | 统计、时间范围、活动过滤器、异常桶索引与请求取消 |
| `text.build_excerpt` | 摘录源枚举、脱敏、行数限制、可选 Markdown／书签参数 |

文本 `doc_invoke` 的 18 个动作现已迁移。待后续处理的是原生保存摘录等壳命令及其他格式接口；PDF 特有事件 payload 暂保留原适配，新增通用 JSON 对象检查。Markdown HTML 保持二进制资产通道。普通前端界面状态不交给生成器。

## 更新方式

在根目录执行：

```text
pnpm --dir apps/desktop ipc:generate
pnpm --dir apps/desktop ipc:check
pnpm --dir apps/desktop typecheck
pnpm --dir apps/desktop test
```

先修改 Rust DTO，再显式生成并审阅 `.ts` 差异；生成产物与代码一起提交。`ipc:check` 不修文件，发现缺失、变更或遗留 `.ts` 产物会返回非零。比较时仅规范化 CRLF/LF，避免 Windows 换行造成假差异。`pnpm test` 先执行此检查，CI 和发布工作流沿用该命令；直接执行 `vitest` 只运行测试，不代替生成检查。

生成器自身的 lint 和无写入／漂移检测测试：

```text
cargo clippy -p omniview-wiring --all-targets --features ipc-contract -- -D warnings
cargo test -p omniview-wiring --features ipc-contract --example ipc_contract
```

## 类型与运行时边界

- ts-rs 配置在生成器内显式设置，不读取 `TS_RS_*` 环境变量，避免不同开发机输出不同类型。
- 默认 `Option` 响应字段是“必定存在、允许 null”，不能替换成可选。已补齐旧前端测试数据中缺失的 `zoom_scale` 与 `view_state`。
- 生成的请求类型表示完整序列化形态；如 `col_start`、`max_cols` 的省略属于 serde 输入默认行为，另由真实请求测试验证。前端默认列宽 240 与 Rust 省略时默认 4096 是两个既有行为，不混为一谈。
  - 搜索／洞察请求进一步按输入语义生成：有 serde 默认值的非 Option 字段用开发期 `ts(as = "Option<_>", optional)` 标记可省略，但仍不能传 null；实际 Option 字段允许省略或 null。标记不改变 Rust 字段类型或序列化。响应中仅有 `serde(default)` 不代表可省略；只有真实 skip 规则才生成可选响应字段。
  - 上下文读取的客户端默认前后各 5 行，Rust 请求仍要求 `before` / `after`。批量读行的客户端默认列宽是 320。`read_lines`、`read_full_line`、`find_next` 在非 Tauri 环境的短路行为保留。
  - 无参数动作的客户端以 `null` 表示无请求数据；Rust 处理函数继续容忍其既有的未使用 payload，不额外收紧服务器行为。
- wire DTO 的 `view_state` 是任意 JSON。客户端显式将非对象（包括数组）归为无阅读状态，前端模型由生成类型派生；不通过修改 DTO 或断言伪装为对象。
- `u64` 等保持现有 JSON number 协议。样例验证 `Number.MAX_SAFE_INTEGER`，另明确验证更大整数在 JS 中可能舍入；生成 TypeScript 类型不能消除该协议限制。
- 编译期反例放在 `support/ipcContractTypes.ts`：若 action／字段／响应约束意外放宽，`@ts-expect-error` 将失效并使 typecheck 失败。
- live 测试覆盖真正的打开、Unicode 文本读取及字节偏移、分页上限、默认参数、列宽下限、错误参数与结构化错误；锚点样例覆盖每种枚举及 nullable 字段。
  - 文本基础迁移补充编码切换／恢复及原始检测编码、上下文／批量行读取上限、整行字节预算与 null、前后查找回绕／大小写／无命中，以及 Tail 四态。测试服务仅允许修改自身沙箱内固定的 Tail 样本，不接受任意路径；通过长度变化与内容连续性模拟外部追加、截断和替换，避免依赖文件时间戳精度或 sleep。
  - 搜索／洞察覆盖真实批次的文档与请求 ID、先于分发到达的取消、正则拒绝、过滤器替换、索引完成事件、时间／堆栈统计、JSON 条件字段与分页、摘录脱敏和 Markdown。过滤状态仍由客户端轮询；索引完成 payload 经文本客户端明确检查，错误类型不再被当作 0 行。未添加搜索完成事件或修改取消状态机。
- 该测试桥不启动 WebView，不验证 Tauri 的命令注册与宏参数提取；桌面打开／滚动的人工验收仍需执行。

## 依赖预算

批准使用 `ts-rs = 12.0.1`，关闭默认 features，仅开 `serde-compat`、`serde-json-impl`。新增传递依赖为 `ts-rs-macros`、`termcolor`，其余复用现有依赖。生成工具仅通过可选 feature 启用，发布构建不得开启 `ipc-contract`。CI 检查桌面默认依赖树不含 ts-rs。
