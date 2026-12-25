# 文档预览 · Document Preview

PI-Desktop 的只读文档预览插件，提供右侧工作面板里的独立 `文档预览` 视图。

- 插件 ID：`io.github.zhanxuan01qaq.document-preview`
- 版本：`0.1.0`
- 仓库：<https://github.com/zhanxuan01QAQ/pi-desktop-document-preview>
- 拆分自：[pi-desktop-overview-sidebar](https://github.com/zhanxuan01QAQ/pi-desktop-overview-sidebar) 0.3.0（原「会话概览侧栏 / 任务总览」中的 `preview` 视图与解析代码）
- 配套插件：`任务总览`（`io.github.zhanxuan01qaq.overview-sidebar`，仓库 `pi-desktop-overview-sidebar`）负责触发打开文档；本插件可以独立安装，也能从右侧工作面板的标签启动器直接打开空视图

![文档预览](docs/preview.jpg)

![表格预览](docs/preview-docs.jpg)

## 功能

- **独立工作面板视图**：`contributes.views` 注册 `preview`（`views/preview.html`），由 PI-Desktop 工作面板提供标签栏、拖动宽度、主题和开关；不再自带文件列表，避免和宿主内置文件管理器 `pi.file-manager` 重复。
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
- **顶部工具条**：文件名 / 扩展名 / 大小徽标、`LO → PDF` 徽标、搜索与命中信息、翻页、缩放、大纲开关、系统默认程序打开、在文件管理器中显示。
- **空状态**：显示「打开文件管理器」按钮；路径传入后自动加载。

## 与「任务总览」的协作方式

文档预览的视图是隔离页面，自己不扫描工作区、不提供文件列表。文档路径的常见来源：

1. **任务总览插件**（推荐一起安装）：
   - 用户在任务总览里点击快捷入口「文档预览」，或点击「会话上下文」里的文档文件名（`.pdf/.docx/.doc/.xlsx/.csv/.tsv/.md/.txt/.odt/.rtf/.pptx` 等）；
   - 任务总览视图调用主进程 `ovsTasks.openPreview`，主进程把命令排队回渲染层；
   - 任务总览渲染层派发窗口事件 `pi-document-preview:open`，`detail` 为 `{ path }`（工作区相对路径，可为空）；
   - 本插件的渲染层 `renderer/preview.mjs` 监听该事件，调用自己的 `plugin.call("openPreview", { path })`；
   - 本插件主进程 `onRendererCall("openPreview")` 调用 `pi.ui.revealView({ viewId: "preview", location: path })`，打开或复用「文档预览」标签并把路径传入视图（视图侧从 URL `piViewOpen` 或 `view:open` 事件接收，支持 `requestId` 去重）。
2. **工作面板标签启动器**：即使没有安装任务总览，也可以直接打开「文档预览」空视图；此时可通过视图里的「打开文件管理器」按钮切到宿主的文件管理器标签。
3. 注意：宿主内置文件管理器 `pi.file-manager` 使用自己的预览器，不会自动调用本插件；从文件管理器双击文件不会在这里打开。请在任务总览里点击文件名，或由其他插件派发 `pi-document-preview:open` 事件。

### 「打开文件管理器」按钮

视图调用本插件主进程 `ovsPreview.openFileManager` → 主进程把 `{ type: "openFileManager" }` 放入命令队列 → 本插件渲染层每 450ms 轮询 `pollCommands`，在宿主窗口中切到已打开的「文件 / 文件管理器」标签；若没有该标签，则点击 `.work-panel-new-tab` 并在 `.work-panel-launcher-row` 里匹配“文件 / File Manager”。

## 安装

1. 在 PI-Desktop 打开插件页，选择「安装插件包」，安装 Release 里的 `io.github.zhanxuan01qaq.document-preview-0.1.0.piplug`（或在本地用 `PluginPack` 打包后安装 `dist/` 里的包）。
2. 授权以下权限：
   - `renderer.extension`：注入轻量渲染层，监听跨插件打开事件并执行「打开文件管理器」命令；
   - `ui.view`：提供右侧工作面板的「文档预览」视图；
   - `fs.read`（`**/*`）：只读读取当前工作区的文档；不申请写 / 删除权限。
3. 推荐同时安装 **任务总览 0.3.0+**（`io.github.zhanxuan01qaq.overview-sidebar`）。如果之前装过内置预览的 `overview-sidebar 0.2.0`，升级到 0.3.0 即可移除旧的内置 `preview` 视图，再安装本插件。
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
| `renderer.extension` | 渲染层监听窗口事件 `pi-document-preview:open`，调用本插件 `openPreview`；每 450ms 轮询命令队列，仅执行 `openFileManager` 并操作宿主工作面板标签 |
| `ui.view` | 注册右侧工作面板视图 `preview`（`views/preview.html`） |
| `fs.read`，Manifest `fs.read.scope: ["**/*"]` | 主进程通过 `pi.fs.stat` / `pi.fs.readRange` / `pi.fs.reveal` / `pi.fs.openDefault` 只读访问工作区文件与显示 / 打开原文件 |

- 不联网、不读取供应商密钥、不发模型请求；PDF.js、docx-preview、CMaps、标准字体全部随插件本地打包（`views/vendor/`），无 CDN 请求。
- 视图是隔离页面（无 Node），只通过 `window.pluginBridge` 调用本插件 `ovsPreview.*` 通道；主进程对路径做规范化，拒绝空路径、绝对路径、`..` 越界、NUL 与超过 4096 字符的路径。
- 预览文件上限：xlsx / docx 等压缩文档 32 MB，图片 16 MB，文本前 512 KB；PDF / 视图按 512 KB 分块读取，不会一次性把超大二进制读进渲染层。
- 渲染层不读取宿主会话 DOM 内容；`pi-document-preview:open` 的事件载荷只含工作区相对路径（由任务总览或用户安装的其他可信插件派发，任何能运行在宿主窗口的渲染层都能派发同名事件——只影响要预览哪个工作区文件，不能扩大本插件权限）。
- 卸载时：`onUnload` 移除事件监听、轮询、注入的 `data-pi-document-preview-ready` 标记；主进程清空命令队列与 LibreOffice 缓存检测结果。

## 文件结构

```text
document-preview/
├─ manifest.json                 插件清单（0.1.0）
├─ main.js                       主进程：openPreview / ovsPreview.* / 命令队列 / LibreOffice 转换与缓存
├─ renderer/preview.mjs          渲染层：接收跨插件事件、轮询 openFileManager 命令
├─ lib/office-parse.cjs          xlsx / csv / tsv 纯计算解析器（agy-powertools，MIT）
├─ views/
│  ├─ preview.html               工作面板视图
│  ├─ preview.css                视图样式（跟随宿主亮 / 暗主题）
│  ├─ preview.js                 视图逻辑：PDF.js / docx-preview / 表格 / 文本 / 图片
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

- `pi.ui.revealView({ viewId: "preview", location })`：只打开本插件自己的工作面板视图；`location` 会经宿主传入视图（`piViewOpen` / `view:open`）。
- `pi.fs.stat(path)` / `pi.fs.readRange(path, offset, length)` / `pi.fs.reveal(path)` / `pi.fs.openDefault(path)`、`pi.workspace.get()`、`pi.app.getAppearance()`。
- `window.pluginBridge.invoke("ovsPreview.*", payload)` / `window.pluginBridge.on("view:open" | "appearance:changed", ...)`。
- 渲染层窗口事件：监听 `pi-document-preview:open`，detail 为 `{ path }` 或字符串；在 `document.documentElement` 上设置 `data-pi-document-preview-ready="1"`，供任务总览判断插件已就绪。
- 工作面板选择器：`.work-panel-tab-button`、`.work-panel-tab-label`、`.work-panel-new-tab`、`.work-panel-launcher-row`。

## 已知边界

- 只支持工作区内的相对路径；工作区外绝对路径会被拒绝（宿主 `pi.fs` 约束）。
- 不自带文件列表；没有任务总览时只能从工作面板标签启动器打开空视图 / 文件管理器，不能从文件管理器双击自动路由到本插件。
- 表格仅支持 `.xlsx`（不支持旧版 `.xls`）；`.pptx` 只走 LibreOffice 转 PDF，无原生演示预览。
- PDF 搜索是按页查找并跳到命中页（不是逐字高亮）；docx-preview 回退与文本预览支持逐字 `<mark>` 高亮。
- 本机当前没有安装 LibreOffice（`soffice.exe` 不存在），LibreOffice 转换路径已按宿主接口实现并通过单元测试中的无 LO 分支；真实转换需安装后验证。docx-preview 回退与 PDF / 表格 / 文本 / 图片已在模拟宿主验证。
- 尚未在真实 PI-Desktop 宿主中验证 `0.1.0` 的安装与完整链路（模拟宿主已通过双插件端到端测试）。

## 第三方与致谢

- [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)（MIT）：表格解析器、docx-preview 本地打包入口及部分界面思路；
- [PDF.js](https://github.com/mozilla/pdf.js)（Apache-2.0）：PDF 渲染与文本层；
- [docx-preview](https://github.com/VolodymyrBaydalka/docxjs)（Apache-2.0）：Word HTML 回退渲染；
- 许可全文见 `views/vendor/licenses/` 与各依赖自带声明。

## 更新记录

### 0.1.0

- 从「会话概览侧栏 / 任务总览」插件 0.3.0 拆分为独立仓库与独立插件 `io.github.zhanxuan01qaq.document-preview`；
- 保留 PDF.js、LibreOffice Headless → 临时 PDF（按文件版本缓存、最多 20 份、不改原文件）+ docx-preview 回退、原生表格、文本与图片预览；
- 不再注册自建文件列表，由任务总览通过跨插件窗口事件 `pi-document-preview:open` 传入工作区相对路径；
- 新增轻量渲染层 `renderer/preview.mjs`：接收跨插件事件调用 `openPreview`，并处理预览视图「打开文件管理器」按钮；
- 权限仅保留 `renderer.extension`、`ui.view`、`fs.read`（`**/*` 只读），不联网、不写工作区。
