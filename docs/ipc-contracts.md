# IPC 契约样板：Rust 类型来源、生成与回归

决策见 [ADR-005](adr/005-rust-owned-ipc-contracts.md)，接口与分层以 [architecture.md](architecture.md) §3.1 为准。

## 当前范围与代码组织

- 通用 DTO：`omniview-core` 的锚点、文档能力、元数据、错误；`omniview-engine` 的 `DocOpenArgs`、`DocInvokeArgs`、`DocOpenResponse`。
- 文本 DTO：`omniview-viewer-text` 的 `ReadViewportArgs`、`TextLineSlice`、`TextViewportResponse`。`ReadViewportArgs::ACTION` 同时用于生产分发和生成动作映射。
- 生成与测试服务：`crates/omniview-wiring/examples/ipc_contract.rs`。仅在 `ipc-contract` feature 开启时编译，提供 `--write`、只读的 `--check` 及测试用 `--serve` JSON-lines 传输。
- 生成产物：`apps/desktop/src/generated/core.ts`、`text.ts`、`fixtures.ts`；仅前两者用于客户端，fixtures 由 Rust 真实 serde 序列化并作为 TypeScript `satisfies` 样例检查。
- 客户端：`docClient.docOpen` 使用生成的命令名和请求／响应类型；`textClient.textReadViewport` 经 `contractClient.invokeDocumentAction` 从 action 推断载荷与返回类型。
- 回归：`ipcContract.test.ts` 使用真实客户端和真实无头引擎，只替换 Tauri 的运输入口。测试用 Node 子进程通信放在 support 的 `.mjs` 中，其小型 `.d.mts` 声明仅描述进程桥，不复制 IPC DTO。

其他格式动作保持原有客户端，本样板通过后再按切片推广；普通前端界面状态不交给生成器。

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
- wire DTO 的 `view_state` 是任意 JSON。客户端显式将非对象（包括数组）归为无阅读状态，前端模型由生成类型派生；不通过修改 DTO 或断言伪装为对象。
- `u64` 等保持现有 JSON number 协议。样例验证 `Number.MAX_SAFE_INTEGER`，另明确验证更大整数在 JS 中可能舍入；生成 TypeScript 类型不能消除该协议限制。
- 编译期反例放在 `support/ipcContractTypes.ts`：若 action／字段／响应约束意外放宽，`@ts-expect-error` 将失效并使 typecheck 失败。
- live 测试覆盖真正的打开、Unicode 文本读取及字节偏移、分页上限、默认参数、列宽下限、错误参数与结构化错误；锚点样例覆盖每种枚举及 nullable 字段。
- 该测试桥不启动 WebView，不验证 Tauri 的命令注册与宏参数提取；桌面打开／滚动的人工验收仍需执行。

## 依赖预算

批准使用 `ts-rs = 12.0.1`，关闭默认 features，仅开 `serde-compat`、`serde-json-impl`。新增传递依赖为 `ts-rs-macros`、`termcolor`，其余复用现有依赖。生成工具仅通过可选 feature 启用，发布构建不得开启 `ipc-contract`。CI 检查桌面默认依赖树不含 ts-rs。
