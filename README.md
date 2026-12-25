# 文档预览（PI-Desktop 插件）

## 0.2.5

- 内置只读文件树，按需通过 PI 的 fs.list 逐目录加载；打开文件后自动收起树。无需原生文件管理器。
- Markdown 支持标题、列表、表格、代码、引用、预览/源码、目录、工作区内安全链接与有限本地图像。Markdown 采用离线 Marked 15.0.12（MIT），只构造固定安全 DOM 节点，不执行 HTML，不加载外链。

## 0.2.4

- 文档预览内部支持紧凑文件名标签：点击切换、独立关闭，同一路径不重复添加。切换时销毁上一份文档的渲染资源，仅保留阅读位置，返回时重新打开。
- 标签页限定在当前本地会话；PI Desktop 0.25.1 原生 API 只支持静态视图，每个文档不能创建独立的原生顶层标签。仍可使用原生工作面板最大化、恢复和关闭。


> **0.2.3 — 聊天文档链接联动**：当前本地项目中可预览的 Word、PDF、Excel、PPT 等文件链接直接打开独立文档预览。保留原生文件管理器内点击、外部链接及无法解析的路径的原有行为。右侧原生文件管理器是隔离视图，本插件不修改其内部标签。

PI-Desktop 的只读文档预览插件，提供右侧工作面板里的独立 `文档预览` 视图。

- 插件 ID：`io.github.zhanxuan01qaq.document-preview`
- 版本：`0.2.5`
- 仓库：<https://github.com/zhanxuan01QAQ/pi-desktop-document-preview>
- 拆分自：[pi-desktop-overview-sidebar](https://github.com/zhanxuan01QAQ/pi-desktop-overview-sidebar) 0.3.0（原「会话概览侧栏 / 任务总览」中的 `preview` 视图与解析代码）
- 配套插件：`任务总览`（`io.github.zhanxuan01qaq.overview-sidebar`，仓库 `pi-desktop-overview-sidebar`）负责从会话上下文触发打开文档；本插件也可以独立安装，直接从右侧工作面板的标签启动器打开，并在视图内浏览工作区文件。

![文档预览](docs/preview.jpg)

![表格预览](docs/preview-docs.jpg)

## 功能

- **内置工作区文件列表**：视图顶部有文件列表开关，列出当前工作区可预览文件（支持筛选、刷新、当前文件高亮），**点击文件名直接在视图里打开预览**。不需要先去宿主内置文件管理器，也不会再出现「请先打开一个项目」的文件管理器空状态。
- **PDF（PDF.js 4.10.38）**：连续滚动分页、按可见页惰性渲染（DPR ≤ 2）、适应宽度 + 缩放 0.4–4、文本层（可选中 / 复制）、搜索并跳到命中页（命中页边框高亮 + 页码提示）、上一页 / 下一页、大纲（仅 docx 回退）。
- **Word `.docx`**：
  - 优先：本机安装了 LibreOffice 时，主进程调用 `soffice --headless` 转成**临时 PDF**（缓存按 `相对路径 + 文件大小 + mtime` 的 SHA-256 版本键，最多保留 20 份；不改原文件），再交给 PDF.js 渲染，工具栏显示 `LO → PDF` 徽标。
  - 回退：未安装 LibreOffice 或转换失败时，用本地打包的 docx-preview 渲染 HTML（可搜索高亮、文档大纲、60–200% 缩放）。
- **`.doc` / `.odt` / `.rtf` / `.pptx`**：仅当安装 LibreOffice 时转临时 PDF 后预览；未安装时给出错误态与「用默认程序打开 / 在文件夹中显示」。
- **Excel / CSV / TSV**：
  - `.xlsx`、`.csv`、`.tsv` 原生解析（解析器移植自 [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) 的 MIT 纯计算表格解析代码，见 `lib/office-parse.cjs`）；
  - 工作表切换、表头列标（A/B/C…）+ 行号、冻结行列底色、搜索高亮与匹配行计数、分页（默认每页 200 行，最大 1000 行）、数字右对齐。
- **文本 / 代码**：只读等宽预览（前 512 KB，UTF-8，失败回退 gb18030），支持搜索高亮。
- **图片**：PNG / JPG / JPEG / GIF / WebP / BMP / ICO / SVG，以 data URL 只读展示（≤ 16 MB）。
- **顶部工具条**：文件列表开关、文件名 / 扩展名 / 大小徽标、`LO → PDF` 徽标、搜索与命中信息、翻页、缩放、大纲开关、系统默认程序打开、在系统文件管理器中显示。
- **空状态**：未打开项目时提示先打开项目并提供刷新；工作区没有可预览文档时提供刷新；不会再引导去宿主文件管理器。

## 文件浏览与「任务总览」协作

文档预览的视图（`views/preview.html`）自己扫描并展示当前工作区的可预览文件，不依赖宿主内置文件管理器，也不依赖任务总览：

1. **视图内文件列表（主要方式）**
   - 打开「文档预览」视图后，`init()` 调用 `ovsPreview.list` 扫描工作区（`pi.fs.glob` + `pi.fs.stat`，过滤 `node_modules/.git/dist/build/out/...`，最多 400 个）；
   - 文件按路径排序，支持输入关键词筛选、点击刷新按钮重新扫描；当前打开的文件高亮；
   - **点击文件列表中的任意一项** → `openPath(path)` → `ovsPreview.meta` → 按类型渲染（PDF / docx / 表格 / 文本 / 图片），不经过宿主文件管理器；
   - 没有打开文档时，文件列表默认展开；窄面板（宽度 < 620px）打开外部传入的文档时列表默认收起，可用左上角文件夹按钮展开。
2. **任务总览传入路径**
   - 用户在任务总览里点击快捷入口「文档预览」，或点击「会话上下文」里的文档文件名；
   - 任务总览渲染层派发窗口事件 `pi-document-preview:open`，`detail` 为 `{ path }`（工作区相对路径，可为空）；
   - 本插件渲染层 `renderer/preview.mjs` 监听该事件，调用 `plugin.call("openPreview", { path })`；
   - 主进程 `onRendererCall("openPreview")` 调用 `pi.ui.revealView({ viewId: "document-preview", location: path })`，打开或复用「文档预览」标签并把路径传入视图（视图侧从 URL `piViewOpen` 或 `view:open` 事件接收，支持 `requestId` 去重）；
   - 文件列表会随当前工作区一起扫描，因此即使传入的是外部路径，也可以继续在视图内切换别的文件。
3. **单独使用**：不安装任务总览时，也可从右侧工作面板的标签启动器直接打开「文档预览」，在视图内的文件列表里选择文档预览，或把文件外部拖入/用默认程序打开。

## 安装

1. 在 PI-Desktop 打开插件页，选择「安装插件包」，安装 Release 里的 `io.github.zhanxuan01qaq.document-preview-0.2.1.piplug`（或在本地用 `PluginPack` 打包后安装 `dist/` 里的包）。
2. 授权以下权限：
   - `renderer.extension`：注入轻量渲染层，监听跨插件打开事件；
   - `ui.view`：提供右侧工作面板的「文档预览」视图；
   - `fs.read`（`**/*`）：只读读取当前工作区的文档列表与内容；不申请写 / 删除权限。
3. 推荐同时安装 **任务总览 0.3.0+**（`io.github.zhanxuan01qaq.overview-sidebar`）。如果之前装过内置预览的 `overview-sidebar 0.2.0`，请升级到 0.3.0，避免旧版的 `preview` 视图与本插件混淆；本插件 0.2.0+ 的视图 id 为 `document-preview`。
4. 需要 Word 高保真版式、`.doc/.odt/.rtf/.pptx` 预览时，安装 [LibreOffice](https://www.libreoffice.org/download/)；PDF、xlsx/csv/tsv、文本、图片与 docx-preview 回退都不依赖 LibreOffice。

### LibreOffice 自动发现

主进程按以下顺序查找 `soffice`（结果缓存 30 秒）：

- 环境变量 `LIBREOFFICE_PATH`；
- Windows：`%ProgramFiles%\LibreOffice\program\soffice.exe`、`%ProgramFiles(x86)%\...`、`%LOCALAPPDATA%\Programs\LibreOffice\program\soffice.exe`、`C:\Program Files\LibreOffice\...`，以及 `where soffice.exe`；
- macOS：`/Applications/LibreOffice.app/Contents/MacOS/soffice`、`/opt/homebrew/bin/soffice`；
- Linux：`/usr/bin/soffice`、`/usr/local/bin/soffice`、`/usr/bin/libreoffice`、`/snap/bin/libreoffice`、`/opt/libreoffice/program/soffice`，以及 `which soffice`。

转换命令：

```text
soffice --headless --norestore --nologo --nodefault --nolockcheck \
  -env:UserInstallation=file:///<临时 profile> \
  --convert-to pdf --outdir <临时输出目录> <工作区内的绝对路径>
```

- 仅在当前工作区是本地工作区（`pi.workspace.get()` 返回 `ws.path`）且路径确实位于工作区内时执行；
- 临时 PDF 写入系统临时目录下的 `pi-document-preview/<sha256(path|size|mtime)>.pdf`，最多保留 20 份（按 mtime 清理），不修改原始文档；
- 转换超时 90 秒；失败或未安装时 `.docx` 自动回退 docx-preview，其余格式显示错误态。

## 权限与安全

| 权限 | 用途 |
| --- | --- |
| `renderer.extension` | 渲染层监听窗口事件 `pi-document-preview:open`，调用本插件 `openPreview`；不轮询命令队列，不操作宿主文件管理器 |
| `ui.view` | 注册右侧工作面板视图 `document-preview`（`views/preview.html`） |
| `fs.read`，Manifest `fs.read.scope: ["**/*"]` | 主进程通过 `pi.fs.glob` / `pi.fs.stat` 列出可预览文件，`pi.fs.stat` / `pi.fs.readRange` / `pi.fs.reveal` / `pi.fs.openDefault` 只读访问与显示 / 打开原文件 |

- 不联网、不读取供应商密钥、不发模型请求；PDF.js、docx-preview、CMaps、标准字体全部随插件本地打包（`views/vendor/`），无 CDN 请求。
- 视图是隔离页面（无 Node），只通过 `window.pluginBridge` 调用本插件 `ovsPreview.*` 通道；主进程对路径做规范化，拒绝空路径、绝对路径、`..` 越界、NUL 与超过 4096 字符的路径。
- 预览文件上限：xlsx / docx 等压缩文档 32 MB，图片 16 MB，文本前 512 KB；PDF / 视图按 512 KB 分块读取，不会一次性把超大二进制读进渲染层。
- 渲染层不读取宿主会话 DOM 内容；`pi-document-preview:open` 的事件载荷只含工作区相对路径（由任务总览或用户安装的其他可信插件派发，任何能运行在宿主窗口的渲染层都能派发同名事件——只影响要预览哪个工作区文件，不能扩大本插件权限）。
- 卸载时：`onUnload` 移除事件监听与注入的 `data-pi-document-preview-ready` 标记；主进程清空 LibreOffice 缓存检测结果。

## 性能与资源生命周期

- **事件驱动，无常驻轮询**：渲染层只监听 `pi-document-preview:open`；旧版 450ms 命令轮询已移除。实测空闲 / 隐藏 / 切换循环中 `setInterval` 始终为 0。
- **有界 PDF 页缓存**：只保留视口前后 360px 内的页面 Canvas / 文本层；滚出范围的页面释放 Canvas（`width=height=0`）与 TextLayer，回到视野时按需重渲染；缩放 / 尺寸变化用 rAF 合并并释放旧 Canvas。
- **隐藏暂停**：`visibilitychange` 时取消在途渲染任务与滚动 rAF、暂停加载旋转动画；恢复可见时补渲染当前视口，已渲染页面状态保留。
- **完整释放**：切换文档、关闭视图或 `beforeunload` 时取消渲染任务 / 文本层、断开 ResizeObserver、取消滚动 / 布局 rAF、清空 Canvas 与图片 `src`、销毁 PDF.js 文档与 Worker，并清空页面文本缓存（上限 120 页）。
- **列表扫描缓存**：`ovsPreview.list` 首次扫描只调用一次 `glob("**/*")`（失败 / 空时回退 `*`），6 路并发 `stat`；主进程缓存 4 秒、最多 4 个工作区条目并合并并发请求；点击刷新按钮强制重扫；插件卸载时清空。
- **实测（Chrome headless + 模拟宿主，60 页 PDF）**：
  - 滚动后 Canvas 像素 `115,750,800 → 1,929,180`（约 **-98.3%**，RGBA 后备缓冲约 441 MB → 7.4 MB），DOM 节点 `482 → 246`；
  - 隐藏标签页滚动 CPU `695.5 ms → 57.1 ms`（约 **-91.8%**），页面渲染数 `60 → 1`；
  - 全页滚动 CPU `919.7 ms → 753.2 ms`（约 **-18.1%**），滚动帧率保持约 60 fps；
  - 视图重载第 2/3 次宿主 `glob/stat` 调用 `2/10 → 0/1`（约 **-91.7%** host IPC）；空闲 CPU / rAF / IPC 保持 0；
  - 连续 12 次打开 / 关闭 PDF：Worker 创建 14 / 终止 14、Blob URL 0、Canvas 0、定时器 0，JS 堆最后 4 次循环仅增长约 8 KB（平台期）。
- 说明：以上为 Chrome headless 模拟宿主的主线程 CPU（CDP TaskDuration）、强制 GC 后 JS 堆、Canvas 像素计数与桥接 IPC 计数；未测量真实 PI-Desktop 进程 RSS / GPU 显存。

## 文件结构

```text
document-preview/
├─ manifest.json                 插件清单（0.2.1）
├─ main.js                       主进程：openPreview / ovsPreview.*（含 list 缓存）/ LibreOffice 转换与缓存
├─ renderer/preview.mjs          渲染层：接收跨插件打开事件并调用 openPreview
├─ lib/office-parse.cjs          xlsx / csv / tsv 纯计算解析器（agy-powertools，MIT）
├─ views/
│  ├─ preview.html               工作面板视图（工作区文件列表 + 预览舞台）
│  ├─ preview.css                视图样式（跟随宿主亮 / 暗主题）
│  ├─ preview.js                 视图逻辑：文件列表 / PDF.js / docx-preview / 表格 / 文本 / 图片
│  └─ vendor/
│     ├─ office-vendor.js        本地打包的 docx-preview 入口
│     ├─ pdf/                    PDF.js 4.10.38 legacy 构建 + cmaps + standard_fonts
│     └─ licenses/               第三方声明（AGY-POWERTOOLS / DOCX-PREVIEW / PDFJS）
├─ docs/                          README 截图
├─ README.md
├─ LICENSE
└─ .gitignore
```

## 宿主接口与依赖（针对 PI-Desktop 0.25.1 核对）

- `pi.ui.revealView({ viewId: "document-preview", location })`：只打开本插件自己的工作面板视图；`location` 会经宿主传入视图（`piViewOpen` / `view:open`）。
- `pi.fs.glob(pattern)` / `pi.fs.stat(path)` / `pi.fs.readRange(path, offset, length)` / `pi.fs.reveal(path)` / `pi.fs.openDefault(path)`、`pi.workspace.get()`、`pi.app.getAppearance()`。
- `window.pluginBridge.invoke("ovsPreview.*", payload)` / `window.pluginBridge.on("view:open" | "appearance:changed", ...)`。
- 渲染层窗口事件：监听 `pi-document-preview:open`，detail 为 `{ path }` 或字符串；在 `document.documentElement` 上设置 `data-pi-document-preview-ready="1"`，供任务总览判断插件已就绪。
- 视图内不再使用宿主工作面板选择器（不需要定位 / 点击宿主文件管理器标签）。

## 已知边界

- 只支持工作区内的相对路径；工作区外绝对路径会被拒绝（宿主 `pi.fs` 约束）。
- 宿主内置文件管理器 `pi.file-manager` 仍使用它自己的预览器，双击文件不会自动路由到本插件；请在「文档预览」视图内的文件列表里点击文件，或在任务总览的会话上下文里点击文档名。
- 表格仅支持 `.xlsx`（不支持旧版 `.xls`）；`.pptx` 只走 LibreOffice 转 PDF，无原生演示预览。
- PDF 搜索是按页查找并跳到命中页（不是逐字高亮）；docx-preview 回退与文本预览支持逐字 `<mark>` 高亮。
- 本机当前没有安装 LibreOffice（`soffice.exe` 不存在），LibreOffice 转换路径已按宿主接口实现并通过单元测试中的无 LO 分支；真实转换需安装后验证。docx-preview 回退与 PDF / 表格 / 文本 / 图片已在模拟宿主验证。
- 尚未在真实 PI-Desktop 宿主中验证 `0.2.1` 的安装与完整链路；模拟宿主已通过功能回归（文件列表、PDF / docx / xlsx / csv / 文本 / 图片、搜索跳页、缩放、快速切换）与上表性能测试。

## 第三方与致谢

- [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)（MIT）：表格解析器、docx-preview 本地打包入口及部分界面思路；
- [PDF.js](https://github.com/mozilla/pdf.js)（Apache-2.0）：PDF 渲染与文本层；
- [docx-preview](https://github.com/VolodymyrBaydalka/docxjs)（Apache-2.0）：Word HTML 回退渲染；
- 许可全文见 `views/vendor/licenses/` 与各依赖自带声明。

## 更新记录

### 0.2.1

- PDF 阅读器改为有界页面缓存：滚动时释放远处 Canvas（`width/height=0`）与文本层，可见页按需渲染；
- 隐藏标签页时取消在途渲染任务与滚动 rAF、暂停加载动画，恢复可见时补渲染；切换文档 / 关闭视图时释放任务、TextLayer、ResizeObserver、Canvas、图片资源、PDF.js 文档与 Worker；
- 页面可见区域 / 当前页定位改为二分查找，ResizeObserver 用 rAF 合并，页面文本缓存上限 120；
- `ovsPreview.list` 改为单次 glob（失败 / 空回退 `*`）+ 并发 stat，增加 4 秒 / 4 条目的主进程列表缓存与 single-flight，刷新强制重扫，卸载清空；
- 实测 60 页 PDF：滚动 Canvas 像素约 -98.3%，隐藏滚动 CPU 约 -91.8%，全页滚动 CPU 约 -18.1%，视图重载宿主 glob/stat 调用约 -91.7%；连续 12 次打开/关闭无 Worker / Blob / Canvas / 定时器残留，JS 堆进入平台期。

### 0.2.0

- 恢复内置工作区文件列表：视图内列出当前工作区可预览文件（筛选 / 刷新 / 当前文件高亮），点击文件名直接预览；
- 空状态不再引导去宿主文件管理器，移除「打开文件管理器」按钮与渲染层命令队列轮询，修复宿主文件管理器提示「请先打开一个项目」的问题；
- 新增只读通道 `ovsPreview.list`（`pi.fs.glob` + `pi.fs.stat`，过滤依赖 / 构建目录，最多 400 个文件）；
- 视图 id 改为 `document-preview`，避免与旧版会话概览侧栏 0.2.0 的 `preview` 视图冲突；
- 支持从任务总览跨插件事件 / URL `piViewOpen` 传入路径后自动打开，同时保留内置文件列表可继续切换文件。

### 0.1.0

- 从「会话概览侧栏 / 任务总览」插件 0.3.0 拆分为独立仓库与独立插件 `io.github.zhanxuan01qaq.document-preview`；
- 保留 PDF.js、LibreOffice Headless → 临时 PDF（按文件版本缓存、最多 20 份、不改原文件）+ docx-preview 回退、原生表格、文本与图片预览；
- 由任务总览通过跨插件窗口事件 `pi-document-preview:open` 传入工作区相对路径；
- 新增轻量渲染层 `renderer/preview.mjs`：接收跨插件事件调用 `openPreview`；
- 权限仅保留 `renderer.extension`、`ui.view`、`fs.read`（`**/*` 只读），不联网、不写工作区。

### 0.2.2
- Follow-up: native session/shortcut compatibility and document-first reading behavior (see manifest changelog).
