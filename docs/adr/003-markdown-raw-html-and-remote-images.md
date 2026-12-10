# 003. Markdown 原始 HTML 白名单与远程图片手动加载

- **状态**：Accepted（由用户 PM + 架构师确认，2026-12-09）
- **日期**：2026-12-09
- **O'Reilly 知识底座参考**：未检索（本次会话无法接入 `digital-knowledge`）。决策依据是 GitHub 对 README 原始 HTML 的处理方式、邮件客户端"默认不加载远程图片"的通行做法，以及本仓库 EPUB 清洗器（`omniview-viewer-epub/src/sanitize.rs`）已验证的 `ammonia` 用法。知识底座可用后应补检索。

---

## 背景与约束

切片 D 之前，Markdown 渲染器丢弃全部原始 HTML，远程图片原样输出 `src="https://…"`，但 CSP 的 `img-src` 不允许 https，于是显示为破图标。README 常见的居中 logo、徽章、`<details>` 折叠块、`<kbd>` 都无法正常显示。

约束：

1. 文档内容不可信：不得执行文档脚本，不得让文档样式覆盖应用界面，不得在用户不知情时向外网发请求（零遥测、隐私底线）。
2. 不新增 crate，安装包 `< 15 MB`。
3. 普通文档（不含原始 HTML）的渲染结果和性能不变。

---

## 决策内容

### 决策 1：渲染后整篇清洗，且只在含原始 HTML 时进行

- 原始 HTML 的开始和结束标签常隔着多个 Markdown 块（`<details>` … Markdown … `</details>`），逐片段清洗会拆坏结构，所以渲染完成后用 `ammonia` 对整篇 HTML 清洗一次。
- 文档没有原始 HTML 时跳过清洗：渲染器自身输出的 HTML 本来就安全，输出逐字节不变。
- 白名单：标签、属性、URL 协议均显式列出（`Builder::empty()` 起步）。`class` 只保留渲染器自己写的 `ov-md-*` 与 `language-*`，防止作者借用应用的样式类（如 `fixed inset-0`）覆盖界面；作者的 `id` 与 `<a name>` 加前缀 `ov-md-user-`，不与渲染器 id 或应用 id 冲突，阅读器解析 `#片段` 时会补上该前缀；`style` 只允许表格单元格的 `text-align`。
- 依赖：`omniview-viewer-text` 引用工作区已有的 `ammonia`（已被 EPUB、Office 链接进安装包），不新增 crate。

### 决策 2：远程图片永不自带 `src`，用户手动加载

- Rust 把远程图片的地址写进 `data-md-remote-src`，不写 `src`。Markdown 图片在渲染时直接这样输出；原始 HTML 图片在清洗后把 `src` 改名为 `data-md-remote-src`（清洗器的序列化格式保证属性值内不会出现未转义的 `"`，所以只会改到真正的 `<img>` 标签）。
- 阅读器为每张远程图片显示占位，并提示"已拦截 N 张远程图片"。用户点击"加载远程图片"后，只对本次打开的这个文档生效（文档 id 在一次运行内不复用），不持久化；只加载 `https:` 图片，`http:` 图片保持拦截并标为不安全。
- CSP 的 `img-src` 增加 `https:`。影响面审计：EPUB 清洗器剥离远程 `img src` 与 CSS 中的远程 `url()`；Office 生成的 `<img>` 只有 `data-ov-media`，没有 `src`。因此实际只有 Markdown 阅读器会加载远程图片，且只在用户同意之后。

| 方案 | 结论 |
| :--- | :--- |
| 默认拦截 + 手动加载（本决策） | 采用：隐私默认安全，README 徽章等可按需查看 |
| 只显示占位、永不加载（不改 CSP） | 放弃：用户无法查看在线图片 |
| Rust 代为下载并缓存远程图片 | 放弃：需引入 HTTP 客户端依赖，体积与攻击面都增大 |

### 决策 3：裸网址自动链接在 Rust 内实现

`pulldown-cmark` 0.12 不支持 GFM 扩展自动链接。渲染器在事件流中把连续文本合并后识别 `http(s)://`、`www.` 与邮箱，规则遵循 GFM（尾部标点、括号配对、域名校验），另在中文/全角标点处截断；代码、已有链接、原始 `<a>` / `<code>` 内不转换。不引入新库。

---

## 后果

- README 类文档的常见写法可以正常显示；恶意文档中的脚本、事件、样式覆盖、嵌入与表单全部失效。
- 含原始 HTML 的文档渲染变慢：2,400 行约 8 ms、16,800 行约 60 ms（Release，本机），不含原始 HTML 的文档不受影响。大文件预览本就限制在 2,000 行。
- 原始 HTML 块没有 `data-source-line`，阅读位置按相邻 Markdown 块记录。
- `../` 上级目录的图片当时仍被拒绝（`ResourceUri::resolve_relative` 的契约）；已由 [ADR-004](004-markdown-parent-directory-images.md) 放开。
