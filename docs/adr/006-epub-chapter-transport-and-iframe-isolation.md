# 006. EPUB 章节的协议传输与 iframe 隔离

- **状态**：Accepted（用户批准总体方向与 C2a，2026-12-11；C2b 实施前另行提交确认单）
- **范围**：`omniview-viewer-epub` 的章节传输、桌面壳 `omniview-epub` 协议处理、桌面 EPUB 阅读器的正文容器（主栏、固定版式对页、分屏、脚注弹窗、灯箱）。
- **依据**：
  - 本机 Edge 158（Chromium，与 WebView2 同源）用 DevTools 协议发送真实输入的实测结果，见下文"实测"。
  - EPUB 3.3 阅读系统对内容隔离与脚本的要求；Readium、Thorium、epub.js、foliate-js 都把每章放在独立 iframe 里。
  - 本次无法接入 `digital-knowledge` 知识底座，可用后应补检索。

## 背景

章节 HTML 目前直接插入应用页面，和工具栏、侧栏、弹窗共用一个文档、一套 CSS 和一套 id。由此产生的问题：

| # | 问题 | 证据 |
|---|---|---|
| a | 书里的 class 名命中应用自带的 Tailwind 工具类 | 构建产物里有 `.contents{display:contents}`、`.hidden`、`.grid`、`.table`、`.border` 等；清洗器保留书的 `class`。目录页的 `<div class="contents">` 会被设成 `display: contents` |
| b | 书的内容能越出阅读区 | `<a class="fixed inset-0 z-50 opacity-0" href="https://…">` 能通过清洗，铺满整个窗口，点任意位置都会打开外链（代码链路已核实，未在真机复现） |
| c | 主栏、分屏、对页、脚注弹窗之间串样式 | 它们共用作用域 `.ov-epub-publisher`，各自注入的 `<style>` 互相生效 |
| d | SVG 的 `url(#id)` / `<use>` 引用串到另一章 | 两章同时显示、id 重复时，引用会指向先出现的那个 |
| e | 书里的 `@font-face` / `@keyframes` 作用于整个应用 | 两者都是文档级的 |
| f | 没有第二道防线 | 应用 CSP 为 Markdown 远程图片放开了 `img-src https:`；清洗器一旦有漏洞，书就能发出远程请求 |

另外，章节 HTML 目前通过 JSON IPC（`epub.read_chapter`）传输，违反 AGENTS.md No-Go #4，也与 `phase1-design.md` §3.4 约定的协议加载不符。

## 实测（Edge 158，headless，真实输入）

| 假设 | 结果 |
|---|---|
| 父页面能读写 `sandbox="allow-same-origin"`（不含 `allow-scripts`）的 `about:blank` iframe，并用 `document.open/write/close` 写入文档 | 成立 |
| iframe 内的 `<script>` 与 `onerror` 不会执行 | 成立（控制台：sandboxed, 'allow-scripts' not set） |
| 父页面注册在 iframe 文档上的 click / mousedown 监听器能收到真实点击；`preventDefault` 后链接不跳转 | 成立 |
| iframe 文档内的 `<meta http-equiv="Content-Security-Policy">` 与继承的应用 CSP 叠加生效：`https:` 图片被拦，`data:` 图片可加载 | 成立 |
| keydown 不会到达父窗口；指针位于 iframe 上方时，wheel 只派发给 iframe 文档 | 成立，因此必须转发 |
| iframe 按内容撑开、自身不能滚动时，原生滚动传给父滚动容器 | 成立 |
| iframe 内 `@property`、`:has()`、多栏 `scrollWidth`、父页面的 `ResizeObserver`、iframe 选区 | 全部正常 |
| `contentWindow.print()` | 不加 `allow-modals` 会被忽略，加上后正常 |

## 决策

1. **传输（C2a）**
   - `epub.read_chapter` 只返回元数据：`spine_index`、`title`、`href`、`is_fixed_layout`、`linear`、`fixed_viewport`、`root`、`prev_index`、`next_index`。
   - 正文和出版社 CSS 改为二进制协议资源：
     - `omniview-epub://<doc_id>/<spine_href>?ov=body` → `text/html; charset=utf-8`，内容是清洗后的正文 HTML。
     - `omniview-epub://<doc_id>/<spine_href>?ov=css` → `text/css; charset=utf-8`，内容是作用域化后的出版社 CSS。
   - 路径必须是本书某个 spine 条目的 href，查询参数只认这两个值，其余返回 404。这两种响应都带 `Cache-Control: no-store`：重启后 `doc_id` 会复用，避免读到上一本书的缓存。
   - Rust 侧的章节缓存不变：正文和 CSS 仍然一起生成、一起缓存，两次请求只算一次。
   - 前端客户端 `epubReadChapter` 并行发起"元数据 IPC + 两次 fetch"，组装成原来的 `EpubChapterContent` 形状，所以查看器内部接口不变。
2. **隔离（C2b）**
   - 每个正在显示的章节文档（主栏、固定版式对页、分屏、脚注弹窗）各占一个 `<iframe sandbox="allow-same-origin allow-modals">`，不给 `allow-scripts`、`allow-popups`、`allow-top-navigation`、`allow-forms`。
   - 父页面用 `document.open/write/close` 写入前端组装的文档，依次包含：
     1. 书专用 CSP（`default-src 'none'`；`img-src`、`media-src`、`font-src` 只允许本书的协议源和 `data:`；`style-src 'unsafe-inline'` 加本书协议源）；
     2. 阅读器样式：原 `index.css` 中 EPUB 相关的规则加主题变量，拆成独立 CSS 文件，用 Vite `?inline` 嵌入；
     3. 出版社 CSS；
     4. 切片 B 的包装元素与正文。
   - 父页面通过同源访问直接操作 iframe 的 DOM，用于测量、搜索高亮、装饰、选区。iframe 内不运行任何脚本。
3. **事件桥**
   - keydown / keyup 转发到父 window，并把 `defaultPrevented` 回传给原事件，这样应用快捷键和阅读器按键在焦点位于正文时照常工作。
   - mousedown / pointerdown 以 iframe 元素为目标重新派发，供各处"点击外部关闭"逻辑使用。
   - click、contextmenu、mouseover、mouseout、wheel 由 iframe 上的监听器直接调用阅读器的处理函数，坐标换算到父视口。
   - 链接点击一律 `preventDefault`，外链交给系统浏览器（沿用 `openExternalUrl` 的白名单）。
4. **尺寸与坐标**
   - iframe 按内容撑开，内部不滚动；分页和滚动仍由父舞台负责，沿用现有逻辑。
   - 固定版式每页一个 iframe，用 `transform` 缩放；坐标换算考虑缩放比例。
   - 版式切换时保留同一个 iframe 和同一份正文 DOM，只改尺寸和属性。
5. **打印**：打印当前章节的 iframe（`allow-modals`），打印规则写在 iframe 样式里。
6. **灯箱**：书里的 SVG 以 `data:image/svg+xml` 的 `<img>` 显示，不再回注父文档。

## 后果

- **解决**：a–f 和 No-Go #4。
  - 书里 `fixed` 定位的元素最多铺满阅读区，盖不到应用界面。
  - 版式切换不再重建正文 DOM，这也顺带修复了此前推断的"切换后对比度修正和媒体提示丢失"。
- **成本**：
  - 前端要实现事件桥和坐标换算。
  - 视图测试要改成在 iframe 文档内查询，几何 mock 改到 iframe 所属的原型或元素实例上，断言内容不变。
  - jsdom 不做排版，这个限制和现在一样。
- **风险**：
  - 滚动传递、焦点和打印的行为依赖 Chromium。macOS 与 Linux（WebKit）需要单独验证。
  - iframe 里的 `fixed` 链接仍能覆盖阅读区，只是范围收窄了。
- **不变**：清洗器仍是第一道防线；不新增依赖；Rust Trait 与 `omniview-core` 不变；`epub.*` 尚未纳入 ADR-005 的生成类型，沿用现有客户端。

## 替代方案

| 方案 | 结论 |
|---|---|
| Shadow DOM | 解决不了 f；Chromium 不认 shadow 里的 `@font-face`；所有事件目标要改从事件路径取。否决 |
| 文档内加固（清洗器给 class、id、字体名加前缀） | 解决不了 f；`#`、`url(#)`、`aria-*`、`for` 等改写点多，容易漏，也会干扰标准 CFI。否决 |
| 协议 URL 直接作为 iframe 的 `src` | Windows 上应用源是 `http://tauri.localhost`，协议源是 `http://omniview-epub.localhost`，两者跨源，父页面无法访问 DOM，只能在 iframe 内运行脚本。否决 |
| 由 Rust 拼完整文档、一次请求返回 | 可行。但 CSP 源的写法（各平台的协议 URL 形式）、阅读器样式、主题都属于前端，放进 Rust 会把壳层的细节带进核心。未采用 |

## 实施与回滚

- **C2a（传输）**：Rust 协议路由、`epub.read_chapter` 精简、前端客户端组装。查看器和视图测试不变。
- **C2b（隔离）**：iframe 容器、阅读器样式拆分、事件桥、坐标换算、打印、分屏、脚注弹窗、灯箱，以及测试查询范围的调整。
- 两步各自独立提交，可以单独回退。不涉及数据库迁移。

## 验收

- **C2a**：
  - IPC 响应里不再有正文和 CSS。
  - 两个协议路由正确，越权路径和未知查询返回 404。
  - 查看器全部测试不改即通过。
- **C2b**：
  - 恶意样本：`fixed` / `inset-0` 盖不到工具栏；`class="contents hidden grid"` 不改变排版；远程图片被 CSP 拦下。
  - 主栏和分屏两章的样式互不影响。
  - 按键、滚轮、点击翻页、选区菜单、脚注、搜索、书签、打印在四种版式下与 C2b 之前一致。
  - 现有断言全部保留。
