/*
 * 文档预览 — 工作面板视图
 *
 * 数据来自插件主进程（main.js）的 onPanelInvoke 通道：ovsPreview.*
 *  - 文件名由「任务总览」跨插件事件传入（主进程 revealView 的 location，视图侧表现为 URL 参数 piViewOpen
 *    或 view:open 事件，payload 为字符串或 { path, requestId }）；视图内置工作区文件列表（ovsPreview.list），
 *    点击文件直接预览，不依赖宿主内置文件管理器。
 *  - PDF：PDF.js（分页 / 缩放 / 搜索跳页 / 文本选择）
 *  - Word (.docx)：本机有 LibreOffice 时先转缓存 PDF 用 PDF.js 阅读（高保真）；
 *                  未安装或转换失败时回退 docx-preview（HTML 渲染，可搜索 / 大纲 / 缩放）
 *  - .doc/.odt/.rtf/.pptx：仅 LibreOffice → PDF
 *  - .xlsx/.csv/.tsv：原生解析（agy-powertools 解析器移植），支持工作表切换 / 搜索 / 分页
 *  - 文本 / 代码 / 图片：只读展示，文本支持搜索高亮
 */

const $ = (id) => document.getElementById(id);
const CHUNK_BYTES = 512 * 1024;
const ROW_PAGE = 200;
const PDF_KEEP_MARGIN = 360;
const MAX_TEXT_CACHE = 120;

// ── 元素引用 ─────────────────────────────────────────────────────────────────

const els = {
  documentTabs: $("documentTabs"),
  filesToggle: $("filesToggle"),
  filesBar: $("filesBar"),
  fileFilter: $("fileFilter"),
  fileCount: $("fileCount"),
  filesWorkspace: $("filesWorkspace"),
  filesRefresh: $("filesRefresh"),
  fileList: $("fileList"),
  docName: $("docName"),
  docBadge: $("docBadge"),
  docSize: $("docSize"),
  loBadge: $("loBadge"),
  searchWrap: $("searchWrap"),
  searchInput: $("searchInput"),
  searchInfo: $("searchInfo"),
  searchClear: $("searchClear"),
  pagePrev: $("pagePrev"),
  pageInfo: $("pageInfo"),
  pageNext: $("pageNext"),
  zoomPill: $("zoomPill"),
  zoomOut: $("zoomOut"),
  zoomReset: $("zoomReset"),
  zoomIn: $("zoomIn"),
  outlineBtn: $("outlineBtn"),
  externalBtn: $("externalBtn"),
  revealBtn: $("revealBtn"),
  stage: $("stage"),
  stateView: $("stateView"),
  sheetFooter: $("sheetFooter"),
  sheetTabs: $("sheetTabs"),
  columnsInfo: $("columnsInfo"),
  rowsInfo: $("rowsInfo"),
  rowsPrev: $("rowsPrev"),
  rowsNext: $("rowsNext"),
  toast: $("toast"),
};

const state = {
  files: [],
  workspace: null,
  fileFilter: "",
  filesBarOpen: false,
  filesLoaded: false,
  directoryCache: new Map(),
  expandedDirs: new Set(),
  directoryRequests: new Map(),
  treeGeneration: 0,
  current: null,
  tabs: [],
  activeTab: null,
  lastRequestId: "",
  token: 0,
  loAvailable: null,
  pdf: null,
  pdfLoadingTask: null,
  pdfjs: null,
  pdfjsPromise: null,
  docx: null,
  sheet: null,
  text: null,
  markdown: null,
  searchTimer: 0,
  scrollRaf: 0,
  resizeObserver: null,
  resizeWidth: 0,
  toastTimer: 0,
  unsubs: [],
};

// ── 通用工具 ─────────────────────────────────────────────────────────────────

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function formatSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function errorText(err) {
  if (!err) return "未知错误";
  if (typeof err === "string") return err;
  const msg = typeof err.message === "string" && err.message ? err.message : String(err);
  return msg.replace(/^Error:\s*/i, "").slice(0, 300) || "未知错误";
}

async function invoke(channel, payload = {}) {
  if (!window.pluginBridge || typeof window.pluginBridge.invoke !== "function") {
    throw new Error("pluginBridge 不可用：请从 PI-Desktop 工作面板打开此视图");
  }
  return await window.pluginBridge.invoke(channel, payload);
}

function toast(text, ms = 2600) {
  els.toast.textContent = String(text);
  els.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, ms);
}

function setTheme(base) {
  if (base === "light" || base === "dark") {
    document.documentElement.dataset.theme = base;
  }
}

// ── 视图状态 / 提示 ──────────────────────────────────────────────────────────

const ICON_BOOK =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5v-15z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 20.5z"/><path d="M8 7h8M8 10.5h5"/></svg>';
const ICON_ALERT =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4M12 17h.01"/></svg>';

function showStageEmpty(iconHtml, title, desc, actions = []) {
  els.stateView.replaceChildren();
  els.stateView.hidden = false;
  const icon = el("div", "pv-state-icon");
  icon.innerHTML = iconHtml || ICON_BOOK;
  const t = el("div", "pv-state-title", title);
  const d = el("div", "pv-state-desc", desc || "");
  d.hidden = !desc;
  els.stateView.append(icon, t, d);
  if (actions.length) {
    const row = el("div", "pv-state-actions");
    for (const a of actions) {
      const b = el("button", `pv-btn${a.primary ? " pv-btn-primary" : ""}`, a.label);
      b.type = "button";
      b.addEventListener("click", a.onClick);
      row.append(b);
    }
    els.stateView.append(row);
  }
  els.stage.querySelectorAll(":scope > :not(#stateView)").forEach((n) => n.remove());
}

function showLoading(text, progressText) {
  els.stateView.replaceChildren();
  els.stateView.hidden = false;
  const sp = el("div", "pv-spinner");
  const t = el("div", "pv-state-title", text || "加载中…");
  const p = el("div", "pv-progress-text", progressText || "");
  p.hidden = !progressText;
  p.id = "progressText";
  els.stateView.append(sp, t, p);
  els.stage.querySelectorAll(":scope > :not(#stateView)").forEach((n) => n.remove());
}

function setLoadingProgress(text) {
  const p = $("progressText");
  if (p) p.textContent = text;
  const t = els.stateView.querySelector(".pv-state-title");
  if (t && text) t.textContent = text;
}

function hideStateView() {
  els.stateView.hidden = true;
  els.stateView.replaceChildren();
}

function renderErrorState(err, info) {
  const msg = errorText(err);
  const actions = [];
  if (info?.path) {
    actions.push({ label: "用默认程序打开", onClick: () => openExternal(info) });
    actions.push({ label: "在文件夹中显示", onClick: () => revealFile(info) });
  }
  if (state.filesBarOpen === false) {
    actions.push({ label: "选择其他文档", primary: true, onClick: () => setFilesBarOpen(true) });
  }
  showStageEmpty(ICON_ALERT, "无法预览", msg, actions);
}

// ── 工具栏 / 搜索框管理 ──────────────────────────────────────────────────────

function resetToolbar(info) {
  els.docName.textContent = info?.name || "文档预览";
  els.docName.title = info?.path || "";
  if (info?.ext) {
    els.docBadge.textContent = info.ext.toUpperCase();
    els.docBadge.hidden = false;
  } else {
    els.docBadge.hidden = true;
  }
  if (info?.size !== undefined) {
    els.docSize.textContent = formatSize(info.size);
    els.docSize.hidden = !els.docSize.textContent;
  } else {
    els.docSize.hidden = true;
  }
  els.loBadge.hidden = true;
  els.searchWrap.hidden = true;
  els.searchInfo.textContent = "";
  els.searchInput.value = "";
  els.pagePrev.hidden = true;
  els.pageNext.hidden = true;
  els.pageInfo.hidden = true;
  els.zoomPill.hidden = true;
  els.zoomReset.textContent = "100%";
  els.outlineBtn.hidden = true;
  els.outlineBtn.setAttribute("aria-pressed", "false");
  els.sheetFooter.hidden = true;
  els.externalBtn.disabled = !info?.path;
  els.revealBtn.disabled = !info?.path;
}

function enableSearch(placeholder) {
  els.searchWrap.hidden = false;
  els.searchInput.placeholder = placeholder || "搜索…";
}

function showPdfNav() {
  els.pagePrev.hidden = false;
  els.pageNext.hidden = false;
  els.pageInfo.hidden = false;
  els.zoomPill.hidden = false;
}

function updatePageInfo(cur, total) {
  els.pageInfo.textContent = `${cur} / ${total}`;
  els.pagePrev.disabled = cur <= 1;
  els.pageNext.disabled = cur >= total;
}

// ── 重置视图 ─────────────────────────────────────────────────────────────────

function releaseWrapCanvas(wrap) {
  if (!wrap) return;
  for (const canvas of wrap.querySelectorAll("canvas")) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function clearPdfPage(p, n, placeholder = true) {
  cancelPdfPage(p, n);
  const wrap = p.wrappers[n - 1];
  if (!wrap) return;
  releaseWrapCanvas(wrap);
  if (placeholder) wrap.replaceChildren(el("div", "pv-pdf-placeholder", `第 ${n} 页`));
  p.rendered.delete(n);
}

function evictDistantPdfPages(p, keepPages) {
  if (state.pdf !== p || !p.wrappers.length) return false;
  const keep = keepPages || new Set(visiblePageNumbers(p, PDF_KEEP_MARGIN));
  let changed = false;
  for (const n of [...p.rendered]) {
    if (keep.has(n)) continue;
    clearPdfPage(p, n, true);
    changed = true;
  }
  for (const n of [...p.tasks.keys()]) {
    if (keep.has(n)) continue;
    cancelPdfPage(p, n);
    changed = true;
  }
  return changed;
}

function destroyPdf() {
  const loading = state.pdfLoadingTask;
  state.pdfLoadingTask = null;
  if (loading) void loading.destroy().catch(() => {});
  const p = state.pdf;
  state.pdf = null;
  if (state.scrollRaf) {
    cancelAnimationFrame(state.scrollRaf);
    state.scrollRaf = 0;
  }
  if (!p) return;
  try {
    if (p.layoutRaf) {
      cancelAnimationFrame(p.layoutRaf);
      p.layoutRaf = 0;
    }
    if (p.scroller) p.scroller.removeEventListener("scroll", p.onScroll);
    if (p.resizeObserver) p.resizeObserver.disconnect();
    const owned = new Set([...p.tasks.keys(), ...p.textLayers.keys()]);
    for (const n of owned) cancelPdfPage(p, n);
    p.tasks.clear();
    p.textLayers.clear();
    for (const wrap of p.wrappers) {
      releaseWrapCanvas(wrap);
      wrap.replaceChildren();
    }
    p.wrappers.length = 0;
    p.dims.length = 0;
    p.rendered.clear();
    if (p.textCache) p.textCache.clear();
    if (p.scroller) p.scroller.replaceChildren();
    const doc = p.doc;
    p.doc = null;
    p.lib = null;
    p.scroller = null;
    if (doc) {
      try {
        void doc.destroy().catch(() => {});
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function destroyState() {
  destroyPdf();
  if (state.docx) {
    state.docx.resizeObserver?.disconnect();
    for (const img of state.docx.paper?.querySelectorAll("img") || []) img.src = "";
  }
  if (state.image) {
    const img = els.stage.querySelector(".pv-image-wrap img");
    if (img) {
      img.onerror = null;
      img.src = "";
    }
  }
  state.image = null;
  state.sheet = null;
  state.docx = null;
  state.text = null;
  if (state.markdown) for (const img of state.markdown.page.querySelectorAll("img")) img.removeAttribute("src");
  state.markdown = null;
  destroySearchMarks();
}

function destroySearchMarks() {
  document.querySelectorAll("mark.pv-hit").forEach((m) => {
    const parent = m.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(m.textContent || ""), m);
    parent.normalize();
  });
}

function clearSearch() {
  clearTimeout(state.searchTimer);
  state.searchTimer = 0;
  els.searchInput.value = "";
  els.searchInfo.textContent = "";
  destroySearchMarks();
  if (state.pdf) {
    for (const w of state.pdf.wrappers) w.removeAttribute("data-searching");
    state.pdf.matches = [];
    state.pdf.matchIndex = 0;
  }
  if (state.sheet) {
    if (state.sheet.query !== "" || state.sheet.rowOffset !== 0) {
      state.sheet.query = "";
      state.sheet.rowOffset = 0;
      void fetchSheetPage();
    } else {
      renderSheetTable();
    }
  }
  if (state.text) renderTextContent();
}

// ── 工作区文件列表 ───────────────────────────────────────────────────────────

async function loadDirectory(dir = "", force = false) {
  if (!force && state.directoryCache.has(dir)) return;
  if (state.directoryRequests.has(dir)) return state.directoryRequests.get(dir);
  const generation = state.treeGeneration;
  const work = (async () => {
    try {
      const res = await invoke("ovsPreview.listDirectory", { path: dir });
      if (generation !== state.treeGeneration) return;
      const files = Array.isArray(res?.files) ? res.files : [];
      state.directoryCache.set(dir, { files, limited: !!res?.limited });
      if (!dir) { state.files = files; state.workspace = res.workspace || null; state.filesLoaded = true; }
    } catch (err) {
      if (generation !== state.treeGeneration) return;
      state.directoryCache.set(dir, { files: [], error: errorText(err) });
      if (!dir) { state.files = []; state.workspace = null; state.filesLoaded = false; }
    } finally {
      if (generation === state.treeGeneration) { state.directoryRequests.delete(dir); renderFileList(); }
    }
  })();
  state.directoryRequests.set(dir,work); renderFileList();
  return work;
}
async function loadFiles(force=false) {
  if (force) { state.treeGeneration++; state.directoryCache.clear();state.directoryRequests.clear();state.expandedDirs.clear();state.filesLoaded=false; }
  await loadDirectory("",force);
}
function renderFileList() {
  const q = state.fileFilter.trim().toLowerCase();
  els.fileCount.textContent = String(state.files.length);
  els.filesWorkspace.textContent = state.workspace?.name || "工作区";
  els.filesWorkspace.hidden = false;
  const frag = document.createDocumentFragment();
  function renderDir(dir, depth) {
    if (depth > 24) return;
    const entry = state.directoryCache.get(dir);
    if (state.directoryRequests.has(dir) || !entry) {
      frag.append(el("div","pv-file-empty","加载中…")); return;
    }
    if (entry.error) { frag.append(el("div","pv-file-empty",entry.error)); return; }
    const items = entry.files.filter(f => !q || f.directory || f.path.toLowerCase().includes(q));
    const sorted = [...items].sort((a,b) => Number(!!b.directory)-Number(!!a.directory) || a.name.localeCompare(b.name,undefined,{numeric:true}));
    for(const f of sorted) {
      const btn=el("button","pv-file-item pv-tree-row");
      btn.type="button";btn.title=f.path;btn.style.paddingInlineStart=(8+depth*14)+"px";
      const active=state.current?.path===f.path;
      btn.dataset.active=String(active);
      btn.setAttribute("aria-selected",String(active));
      if(f.directory) {
        const expanded=state.expandedDirs.has(f.path);
        btn.setAttribute("aria-expanded",String(expanded));
        btn.append(el("span","pv-tree-chevron",expanded?"▾":"▸"),el("span","pv-tree-folder","▱"),el("span","pv-tree-name",f.name));
        btn.addEventListener("click",()=>{if(state.expandedDirs.has(f.path))state.expandedDirs.delete(f.path);else{state.expandedDirs.add(f.path);void loadDirectory(f.path);}renderFileList();});
      }else{
        const ext=el("span","pv-file-ext",(f.ext||"FILE").toUpperCase().slice(0,5));ext.dataset.kind=f.kind||"text";
        btn.append(ext,el("span","pv-tree-name",f.name));
        if(f.kind==="unsupported")btn.append(el("span","pv-tree-hint","不支持"));
        btn.addEventListener("click",()=>void openPath(f.path));
      }
      frag.append(btn);
      if(f.directory&&state.expandedDirs.has(f.path))renderDir(f.path,depth+1);
    }
    if(!sorted.length)frag.append(el("div","pv-file-empty",q?"没有匹配文件":"空目录"));
    if(entry.limited)frag.append(el("div","pv-file-empty","目录较大，仅显示前 1000 项"));
  }
  renderDir("",0);
  els.fileList.replaceChildren(frag);
}
function setFilesBarOpen(open) {
  state.filesBarOpen = !!open;
  els.filesBar.hidden = !state.filesBarOpen;
  els.filesToggle.dataset.active = state.filesBarOpen ? "true" : "false";
  els.filesToggle.setAttribute("aria-pressed", state.filesBarOpen ? "true" : "false");
  if (state.filesBarOpen && !state.filesLoaded) void loadFiles().then(() => { if (!state.activeTab && state.filesBarOpen) showChooseDocument(); });
}

function showStartState() {
  if (state.files.length) {
    showStageEmpty(
      ICON_BOOK,
      "选择一个文档开始预览",
      "点击上方工作区文件即可直接打开；也支持从「任务总览」的会话上下文点击文档名。支持 PDF、Word、Excel / CSV / TSV、文本代码与图片。",
    );
    return;
  }
  if (!state.workspace) {
    showStageEmpty(
      ICON_BOOK,
      "尚未打开工作区",
      "请在 PI-Desktop 里打开一个项目，然后点击上方刷新按钮重新扫描工作区。",
      [{ label: "刷新", primary: true, onClick: () => void refreshFiles() }],
    );
    return;
  }
  showStageEmpty(
    ICON_BOOK,
    "没有可预览的文档",
    "当前工作区里没有 PDF、Word、Excel / CSV / TSV、文本或图片文件；放入文件后点击上方刷新。",
    [{ label: "刷新", primary: true, onClick: () => void refreshFiles() }],
  );
}

async function refreshFiles() {
  await loadFiles(true);
  if (!state.activeTab) showChooseDocument();
}

// ── 打开文档 ─────────────────────────────────────────────────────────────────

function normalizePath(p) {
  return String(p || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

// A tab owns path and scalar reading position only. Switching always destroys the old renderer.
function currentScroller() {
  return state.pdf?.scroller || state.docx?.scroll || state.markdown?.scroll ||
    els.stage.querySelector(".pv-sheet-wrap, .pv-text-scroll, .pv-image-wrap");
}

function saveTabPosition() {
  const tab = state.activeTab;
  if (!tab || !state.current) return;
  const scroller = currentScroller();
  const p = state.pdf, d = state.docx, sheet = state.sheet;
  if (!scroller) return;
  tab.position = {
    top: scroller?.scrollTop || 0,
    left: scroller?.scrollLeft || 0,
    ...(p ? { kind: "pdf", fit: p.fitWidth, zoom: p.zoom, page: p.currentPage,
      pageOffset: (scroller?.scrollTop || 0) - pdfPageTop(p, p.currentPage) }
      : d ? { kind: "docx", fit: d.fitWidth, zoom: d.zoom }
      : state.markdown ? { kind: "markdown", mode: state.markdown.mode }
      : sheet ? { kind: "sheet", sheetIndex: sheet.sheetIndex, rowOffset: sheet.rowOffset }
      : {}),
  };
}

async function restoreTabPosition(tab, token) {
  const pos = tab.position;
  if (!pos || token !== state.token) return;
  const p = state.pdf, d = state.docx, sheet = state.sheet;
  if (pos.kind === "pdf" && p && !pos.fit) setPdfZoom(pos.zoom);
  if (pos.kind === "docx" && d && !pos.fit) setDocxZoom(pos.zoom);
  if (pos.kind === "markdown" && state.markdown) state.markdown.setMode(pos.mode);
  if (pos.kind === "sheet" && sheet && (pos.sheetIndex || pos.rowOffset)) {
    sheet.sheetIndex = pos.sheetIndex;
    sheet.rowOffset = pos.rowOffset;
    await fetchSheetPage();
  }
  if (token !== state.token) return;
  const scroller = currentScroller();
  if (!scroller) return;
  scroller.scrollTop = p && pos.kind === "pdf"
    ? pdfPageTop(p, Math.max(1, Math.min(p.pageCount, pos.page))) + pos.pageOffset
    : pos.top;
  scroller.scrollLeft = pos.left;
  if (p) { updateCurrentPageFromScroll(p); renderVisiblePdfPages(p); }
}

function renderDocumentTabs() {
  els.documentTabs.hidden = state.tabs.length === 0;
  const frag = document.createDocumentFragment();
  let selected;
  for (const tab of state.tabs) {
    const active = tab === state.activeTab;
    const row = el("div", "pv-document-tab");
    row.dataset.active = String(active);
    const btn = el("button", "pv-document-tab-label");
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(active));
    btn.title = tab.path;
    const type = el("span", "pv-document-type", tab.path.split(".").pop().toUpperCase().slice(0, 4));
    type.setAttribute("aria-hidden", "true");
    btn.append(type, el("span", "", tab.path.split("/").pop()));
    btn.addEventListener("click", () => void activateDocumentTab(tab));
    const close = el("button", "pv-document-tab-close", "\u00d7");
    close.type = "button";
    close.title = "\u5173\u95ed " + tab.path.split("/").pop();
    close.setAttribute("aria-label", close.title);
    close.addEventListener("click", () => void closeDocumentTab(tab));
    row.append(btn, close);
    frag.append(row);
    if (active) selected = row;
  }
  els.documentTabs.replaceChildren(frag);
  selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function showChooseDocument() {
  showStageEmpty(ICON_BOOK, "\u9009\u62e9\u6587\u6863", "\u4ece\u5de5\u4f5c\u533a\u4e2d\u9009\u62e9\u6587\u6863\u9884\u89c8\u3002", [
    { label: "\u9009\u62e9\u6587\u6863", primary: true, onClick: () => setFilesBarOpen(true) },
  ]);
}

async function closeDocumentTab(tab) {
  const index = state.tabs.indexOf(tab);
  if (index < 0) return;
  state.tabs.splice(index, 1);
  if (state.activeTab !== tab) { renderDocumentTabs(); return; }
  state.activeTab = null;
  if (state.tabs.length) {
    await activateDocumentTab(state.tabs[Math.min(index, state.tabs.length - 1)]);
    return;
  }
  ++state.token;
  clearTimeout(state.searchTimer);
  destroyState();
  state.current = null;
  resetToolbar(null);
  renderDocumentTabs();
  renderFileList();
  showChooseDocument();
}

async function openPath(rawPath) {
  const p = normalizePath(rawPath);
  if (!p) return;
  if (p === "__pi_document_tree__") { setFilesBarOpen(true); if (!state.activeTab) showChooseDocument(); return; }
  let tab = state.tabs.find(t => t.path === p);
  if (!tab) {
    tab = { path: p, position: null };
    state.tabs.push(tab);
  }
  await activateDocumentTab(tab);
}

async function activateDocumentTab(tab) {
  if (state.activeTab === tab) {
    setFilesBarOpen(false);
    return;
  }
  saveTabPosition();
  state.activeTab = tab;
  const p = tab.path;
  const token = ++state.token;
  setFilesBarOpen(false);
  clearTimeout(state.searchTimer);
  state.searchTimer = 0;
  destroyState();
  state.current = null;
  renderDocumentTabs();
  resetToolbar({ name: p.split("/").pop(), path: p });
  els.searchWrap.hidden = true;
  showLoading("\u6b63\u5728\u8bfb\u53d6\u6587\u6863\u2026");
  try {
    const info = await invoke("ovsPreview.meta", { path: p });
    if (token !== state.token) return;
    state.current = info;
    resetToolbar(info);
    renderFileList();
    await renderByKind(info, token);
    await restoreTabPosition(tab, token);
  } catch (err) {
    if (token !== state.token) return;
    state.current = null;
    renderFileList();
    renderErrorState(err, { path: p });
  }
}

async function renderByKind(info, token) {
  switch (info.kind) {
    case "pdf":
      await openPdf(info, token, false);
      return;
    case "docx":
      await openDocx(info, token);
      return;
    case "lodoc":
      await openLoDoc(info, token);
      return;
    case "spreadsheet":
      await openSpreadsheet(info, token);
      return;
    case "markdown":
      await openMarkdown(info, token);
      return;
    case "text":
      await openText(info, token);
      return;
    case "image":
      await openImage(info, token);
      return;
    default:
      renderErrorState(new Error(`暂不支持预览 .${info.ext || "?"} 文件`), info);
  }
}

async function detectLibreOffice() {
  try {
    const res = await invoke("ovsPreview.detect", {});
    state.loAvailable = !!res?.libreOffice;
  } catch {
    state.loAvailable = false;
  }
  return state.loAvailable;
}

// ── PDF 数据读取 + PDF.js ────────────────────────────────────────────────────

async function readBytesChunked(info, converted, token, onProgress) {
  const channel = converted ? "ovsPreview.readConvertedChunk" : "ovsPreview.readChunk";
  const chunks = [];
  let offset = 0;
  let total = 0;
  for (let guard = 0; guard < 2000; guard++) {
    if (token !== state.token) throw new Error("已取消");
    const res = await invoke(channel, { path: info.path, offset, length: CHUNK_BYTES });
    if (token !== state.token) throw new Error("Preview cancelled");
    const bytes = base64ToBytes(res.base64);
    total = Number(res.totalSize || offset + bytes.length);
    if (!bytes.length) break;
    chunks.push(bytes);
    offset += bytes.length;
    if (onProgress) onProgress(offset, total);
    if (offset >= total) break;
  }
  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

async function loadPdfJs() {
  if (state.pdfjs) return state.pdfjs;
  if (!state.pdfjsPromise) {
    state.pdfjsPromise = import("./vendor/pdf/pdf.min.mjs").then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf/pdf.worker.min.mjs", import.meta.url).href;
      state.pdfjs = lib;
      return lib;
    });
  }
  return await state.pdfjsPromise;
}

async function openPdf(info, token, converted) {
  showLoading("正在加载 PDF…");
  const bytes = await readBytesChunked(info, converted, token, (done, total) => {
    if (total > 0) setLoadingProgress(`正在读取 PDF… ${Math.min(100, Math.round((done / total) * 100))}%`);
  });
  if (token !== state.token) return;
  await setupPdf(bytes, info, token, converted, null);
}

async function setupPdf(bytes, info, token, converted, extraBadge) {
  let lib;
  try {
    lib = await loadPdfJs();
  } catch (err) {
    if (token !== state.token) return;
    renderErrorState(new Error("加载 PDF.js 失败：" + errorText(err)), info);
    return;
  }
  if (token !== state.token) return;
  showLoading("正在解析 PDF…");
  let doc, task;
  try {
    const baseUrl = new URL("./vendor/pdf/", import.meta.url).href;
    task = lib.getDocument({
      data: bytes,
      cMapUrl: baseUrl + "cmaps/",
      cMapPacked: true,
      standardFontDataUrl: baseUrl + "standard_fonts/",
      isEvalSupported: false,
    });
    state.pdfLoadingTask = task;
    doc = await task.promise;
  } catch (err) {
    if (token !== state.token) return;
    renderErrorState(new Error("无法解析 PDF：" + errorText(err)), info);
    return;
  } finally {
    if (state.pdfLoadingTask === task) state.pdfLoadingTask = null;
  }
  if (token !== state.token) {
    void doc.destroy().catch(() => {});
    return;
  }
  const p = {
    lib,
    doc,
    info,
    token,
    converted,
    pageCount: doc.numPages || 1,
    dims: [],
    wrappers: [],
    rendered: new Set(),
    tasks: new Map(),
    textLayers: new Map(),
    zoom: 1,
    fitWidth: true,
    scale: 1,
    baseWidth: 595,
    scroller: null,
    currentPage: 1,
    onScroll: null,
    resizeObserver: null,
    layoutRaf: 0,
    matches: [],
    matchIndex: 0,
    textCache: new Map(),
  };
  state.pdf = p;
  // 预取每页原始尺寸（用于占位与缩放布局）
  const dimLimit = Math.min(p.pageCount, 400);
  for (let n = 1; n <= dimLimit; n++) {
    try {
      const pg = await doc.getPage(n);
      const vp = pg.getViewport({ scale: 1 });
      p.dims[n - 1] = { w: vp.width, h: vp.height };
    } catch {
      p.dims[n - 1] = { w: 595, h: 842 };
    }
    if (token !== state.token) return;
  }
  for (let n = dimLimit; n < p.pageCount; n++) p.dims[n] = { w: 595, h: 842 };
  p.baseWidth = Math.max(...p.dims.map((d) => d.w || 595), 200);

  // 构建滚动容器
  const scroller = el("div", "pv-pdf-scroll");
  scroller.tabIndex = 0;
  const frag = document.createDocumentFragment();
  for (let n = 1; n <= p.pageCount; n++) {
    const wrap = el("div", "pv-pdf-page");
    wrap.dataset.page = String(n);
    const ph = el("div", "pv-pdf-placeholder", `第 ${n} 页`);
    wrap.append(ph);
    p.wrappers.push(wrap);
    frag.append(wrap);
  }
  scroller.append(frag);
  els.stage.querySelectorAll(":scope > :not(#stateView)").forEach((n) => n.remove());
  hideStateView();
  els.stage.append(scroller);
  p.scroller = scroller;

  showPdfNav();
  enableSearch("搜索 PDF…");
  if (extraBadge) {
    els.loBadge.textContent = extraBadge;
    els.loBadge.hidden = false;
  } else if (converted) {
    els.loBadge.textContent = "LO → PDF";
    els.loBadge.hidden = false;
  }
  els.zoomReset.textContent = "100%";

  layoutPdfPages(p);
  renderVisiblePdfPages(p);
  updatePageInfo(1, p.pageCount);

  p.onScroll = () => {
    if (state.pdf !== p || document.hidden) return;
    if (state.scrollRaf) return;
    state.scrollRaf = requestAnimationFrame(() => {
      state.scrollRaf = 0;
      if (state.pdf !== p || document.hidden) return;
      renderVisiblePdfPages(p);
    });
  };
  scroller.addEventListener("scroll", p.onScroll, { passive: true });

  try {
    p.resizeObserver = new ResizeObserver(() => {
      if (state.pdf !== p || document.hidden || p.layoutRaf) return;
      p.layoutRaf = requestAnimationFrame(() => {
        p.layoutRaf = 0;
        if (state.pdf !== p || document.hidden) return;
        const w = p.scroller?.clientWidth || 0;
        if (Math.abs(w - p.lastWidth) < 6) return;
        layoutPdfPages(p);
        renderVisiblePdfPages(p);
      });
    });
    p.resizeObserver.observe(scroller);
  } catch {
    // ignore
  }
  els.pagePrev.disabled = true;
  els.pageNext.disabled = p.pageCount <= 1;
}

function pdfScale(p) {
  const avail = Math.max(200, (p.scroller?.clientWidth || 720) - 28);
  const normal = 96 / 72;
  return p.fitWidth ? Math.min(normal, avail / p.baseWidth) : normal * p.zoom;
}

function layoutPdfPages(p) {
  const scale = pdfScale(p);
  p.scale = scale;
  p.zoom = scale / (96 / 72);
  els.zoomReset.textContent = Math.round(p.zoom * 100) + "%";
  p.lastWidth = p.scroller?.clientWidth || 0;
  const owned = new Set([...p.rendered, ...p.tasks.keys(), ...p.textLayers.keys()]);
  for (const n of owned) {
    const wrap = p.wrappers[n - 1];
    cancelPdfPage(p, n);
    if (wrap) {
      releaseWrapCanvas(wrap);
      wrap.replaceChildren(el("div", "pv-pdf-placeholder", `第 ${n} 页`));
    }
    p.rendered.delete(n);
  }
  for (let i = 0; i < p.wrappers.length; i++) {
    const dim = p.dims[i] || { w: 595, h: 842 };
    const w = Math.max(120, Math.round(dim.w * scale));
    const h = Math.max(160, Math.round(dim.h * scale));
    const wrap = p.wrappers[i];
    wrap.style.width = `${w}px`;
    wrap.style.height = `${h}px`;
  }
}

function cancelPdfPage(p, n) {
  const task = p.tasks.get(n);
  if (task) {
    try {
      task.cancel();
    } catch {
      // ignore
    }
    p.tasks.delete(n);
  }
  const layer = p.textLayers.get(n);
  if (layer) {
    try {
      layer.cancel();
    } catch {
      // ignore
    }
    p.textLayers.delete(n);
  }
}

function firstPageAtOrAfter(p, y) {
  let lo = 0;
  let hi = p.wrappers.length - 1;
  let ans = p.wrappers.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = p.wrappers[mid].getBoundingClientRect();
    if (r.bottom >= y) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans;
}

function lastPageAtOrBefore(p, y) {
  let lo = 0;
  let hi = p.wrappers.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = p.wrappers[mid].getBoundingClientRect();
    if (r.top <= y) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function visiblePageNumbers(p, margin = 360) {
  const scroller = p.scroller;
  if (!scroller || !p.wrappers.length) return [1];
  const sr = scroller.getBoundingClientRect();
  const first = firstPageAtOrAfter(p, sr.top - margin);
  const last = lastPageAtOrBefore(p, sr.bottom + margin);
  const out = [];
  for (let i = Math.max(0, first); i <= last; i++) out.push(i + 1);
  return out.length ? out : [1];
}

function updateCurrentPageFromScroll(p) {
  const scroller = p.scroller;
  if (!scroller || !p.wrappers.length) return;
  const sr = scroller.getBoundingClientRect();
  const limit = sr.top + Math.min(120, Math.max(0, sr.height) * 0.35);
  const idx = lastPageAtOrBefore(p, limit);
  const cur = Math.max(1, Math.min(p.pageCount, idx >= 0 ? idx + 1 : 1));
  if (cur !== p.currentPage) {
    p.currentPage = cur;
    updatePageInfo(cur, p.pageCount);
  }
}

function renderVisiblePdfPages(p) {
  if (state.pdf !== p || document.hidden) return;
  updateCurrentPageFromScroll(p);
  const visible = visiblePageNumbers(p);
  evictDistantPdfPages(p, new Set(visible));
  for (const n of visible) {
    if (!p.rendered.has(n) && !p.tasks.has(n)) void renderPdfPage(p, n);
  }
}

async function renderPdfPage(p, n) {
  if (state.pdf !== p || n < 1 || n > p.pageCount || document.hidden) return;
  let page;
  try {
    page = await p.doc.getPage(n);
  } catch {
    return;
  }
  if (state.pdf !== p || !p.scroller || document.hidden) return;
  if (p.rendered.has(n) || p.tasks.has(n)) return;
  const scale = pdfScale(p);
  const viewport = page.getViewport({ scale });
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
  canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const renderTask = page.render({
    canvasContext: ctx,
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
  });
  p.tasks.set(n, renderTask);
  try {
    await renderTask.promise;
  } catch (err) {
    if (err && err.name !== "RenderingCancelledException") console.warn("[preview] render PDF page failed", err);
    if (p.tasks.get(n) === renderTask) p.tasks.delete(n);
    canvas.width = 0;
    canvas.height = 0;
    return;
  }
  if (state.pdf !== p || document.hidden) {
    canvas.width = 0;
    canvas.height = 0;
    return;
  }
  p.tasks.delete(n);
  const wrap = p.wrappers[n - 1];
  if (!wrap) {
    canvas.width = 0;
    canvas.height = 0;
    return;
  }
  wrap.style.width = `${Math.round(viewport.width)}px`;
  wrap.style.height = `${Math.round(viewport.height)}px`;
  releaseWrapCanvas(wrap);
  wrap.replaceChildren(canvas);
  p.rendered.add(n);
  evictDistantPdfPages(p);
  if (!p.rendered.has(n)) return;

  // 文本层（文本选择 + 搜索跳页用）
  try {
    if (typeof p.lib.TextLayer === "function") {
      const textDiv = el("div", "textLayer");
      textDiv.style.setProperty("--scale-factor", String(scale));
      wrap.append(textDiv);
      const layer = new p.lib.TextLayer({
        textContentSource: page.streamTextContent(),
        container: textDiv,
        viewport,
      });
      p.textLayers.set(n, layer);
      await layer.render();
      if (state.pdf !== p || document.hidden || !wrap.contains(textDiv)) return;
    }
  } catch (err) {
    // 文本层失败不影响画布阅读
    try {
      wrap.querySelector(".textLayer")?.remove();
    } catch {
      // ignore
    }
  }
}

function pdfPageTop(p, n) {
  const wrap = p.wrappers[n - 1];
  const scroller = p.scroller;
  if (!wrap || !scroller) return 0;
  return Math.max(0, wrap.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12);
}

function setPdfZoom(zoom) {
  const p = state.pdf;
  if (!p) return;
  const next = Math.max(0.4, Math.min(4, Math.round(zoom * 100) / 100));
  if (next === p.zoom && !p.fitWidth) return;
  p.fitWidth = false;
  const anchor = visiblePageNumbers(p, 0)[0] || p.currentPage;
  p.zoom = next;
  els.zoomReset.textContent = `${Math.round(p.zoom * 100)}%`;
  layoutPdfPages(p);
  renderVisiblePdfPages(p);
  if (p.wrappers[anchor - 1] && p.scroller) p.scroller.scrollTop = pdfPageTop(p, anchor);
}

function goPdfPage(delta) {
  const p = state.pdf;
  if (!p || !p.scroller) return;
  const target = Math.max(1, Math.min(p.pageCount, p.currentPage + delta));
  const wrap = p.wrappers[target - 1];
  if (!wrap) return;
  p.scroller.scrollTo({ top: pdfPageTop(p, target), behavior: "auto" });
  p.currentPage = target;
  updatePageInfo(target, p.pageCount);
}

async function pdfPageText(p, n) {
  if (p.textCache.has(n)) return p.textCache.get(n);
  let text = "";
  try {
    const page = await p.doc.getPage(n);
    const content = await page.getTextContent();
    text = content.items.map((it) => (typeof it.str === "string" ? it.str : "")).join(" ");
  } catch {
    text = "";
  }
  p.textCache.set(n, text);
  if (p.textCache.size > MAX_TEXT_CACHE) {
    const oldest = p.textCache.keys().next().value;
    p.textCache.delete(oldest);
  }
  return text;
}

async function searchPdf(query) {
  const p = state.pdf;
  if (!p) return;
  const q = query.trim().toLowerCase();
  for (const w of p.wrappers) w.removeAttribute("data-searching");
  if (!q) {
    p.matches = [];
    p.matchIndex = 0;
    els.searchInfo.textContent = "";
    return;
  }
  const token = state.token;
  els.searchInfo.textContent = "…";
  const matches = [];
  for (let n = 1; n <= p.pageCount; n++) {
    if (token !== state.token || state.pdf !== p) return;
    const text = (await pdfPageText(p, n)).toLowerCase();
    if (text.includes(q)) matches.push(n);
  }
  if (token !== state.token || state.pdf !== p) return;
  p.matches = matches;
  p.matchIndex = 0;
  if (!matches.length) {
    els.searchInfo.textContent = "0 页";
    return;
  }
  els.searchInfo.textContent = `第 1/${matches.length} 页`;
  jumpToPdfMatch(p);
}

function jumpToPdfMatch(p) {
  const n = p.matches[p.matchIndex];
  if (!n) return;
  for (const w of p.wrappers) w.removeAttribute("data-searching");
  const wrap = p.wrappers[n - 1];
  if (wrap) {
    wrap.dataset.searching = "true";
    p.scroller.scrollTo({ top: pdfPageTop(p, n), behavior: "auto" });
    p.currentPage = n;
    updatePageInfo(n, p.pageCount);
  }
  els.searchInfo.textContent = `第 ${p.matchIndex + 1}/${p.matches.length} 页`;
}

function nextPdfMatch() {
  const p = state.pdf;
  if (!p || !p.matches.length) return;
  p.matchIndex = (p.matchIndex + 1) % p.matches.length;
  jumpToPdfMatch(p);
}

// ── Word (.docx) ─────────────────────────────────────────────────────────────

async function openDocx(info, token) {
  const lo = await detectLibreOffice();
  if (token !== state.token) return;
  if (lo) {
    if (token !== state.token) return;
    showLoading("正在用 LibreOffice 转换 Word…", "首次打开需要几秒，之后会直接使用缓存");
    let conv = null;
    try {
      conv = await invoke("ovsPreview.convertToPdf", { path: info.path });
    } catch (err) {
      conv = { ok: false, message: errorText(err) };
    }
    if (token !== state.token) return;
    if (conv?.ok) {
      await openPdf(info, token, true);
      return;
    }
    if (token !== state.token) return;
    const reason = conv?.code === "NO_LIBREOFFICE" ? "" : conv?.message || "转换失败";
    if (reason) toast(`LibreOffice 转换不可用（${reason}），已回退 HTML 渲染`);
  }
  await renderDocxHtml(info, token);
}

async function openLoDoc(info, token) {
  const lo = await detectLibreOffice();
  if (token !== state.token) return;
  if (!lo) {
    showStageEmpty(
      ICON_ALERT,
      `预览 .${info.ext} 需要 LibreOffice`,
      `高保真预览 .${info.ext} 依赖本机安装 LibreOffice（Headless 转成临时 PDF）。安装后重新打开即可，或先用系统默认程序查看。`,
      [
        { label: "用默认程序打开", primary: true, onClick: () => openExternal(info) },
        { label: "在文件夹中显示", onClick: () => revealFile(info) },
      ],
    );
    return;
  }
  showLoading("正在用 LibreOffice 转换文档…", "首次打开需要几秒，之后会直接使用缓存");
  let conv;
  try {
    conv = await invoke("ovsPreview.convertToPdf", { path: info.path });
  } catch (err) {
    conv = { ok: false, message: errorText(err) };
  }
  if (token !== state.token) return;
  if (!conv?.ok) {
    renderErrorState(new Error(conv?.message || "LibreOffice 转换失败"), info);
    return;
  }
  await openPdf(info, token, true);
}

async function renderDocxHtml(info, token) {
  showLoading("正在读取 Word 文档…");
  let bytes;
  try {
    bytes = await readBytesChunked(info, false, token, (done, total) => {
      if (total > 0) setLoadingProgress(`正在读取 Word 文档… ${Math.min(100, Math.round((done / total) * 100))}%`);
    });
  } catch (err) {
    if (token !== state.token) return;
    renderErrorState(err, info);
    return;
  }
  if (token !== state.token) return;
  const vendor = globalThis.__agyLoadOfficeVendor?.();
  if (!vendor || typeof vendor.renderDocx !== "function") {
    renderErrorState(new Error("Word 渲染组件（docx-preview）未加载"), info);
    return;
  }
  showLoading("正在渲染 Word 文档…");
  const layout = el("div", "pv-docx-layout");
  const outline = el("aside", "pv-docx-outline");
  outline.hidden = true;
  const scroll = el("div", "pv-docx-scroll");
  const zoomStage = el("div", "pv-docx-zoom-stage");
  const paper = el("div", "pv-docx-paper");
  zoomStage.append(paper);
  scroll.append(zoomStage);
  layout.append(outline, scroll);
  try {
    const mounted = await vendor.renderDocx(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      paper,
      null,
      { shouldMount: () => token === state.token },
    );
    if (!mounted || token !== state.token) return;
  } catch (err) {
    if (token !== state.token) return;
    renderErrorState(new Error("Word 渲染失败：" + errorText(err)), info);
    return;
  }
  hideStateView();
  els.stage.querySelectorAll(":scope > :not(#stateView)").forEach((n) => n.remove());
  els.stage.append(layout);
  state.docx = { info, zoom: 100, fitWidth: true, showOutline: false, outline, scroll, zoomStage, paper, hits: [], hitIndex: 0, query: "" };
  const d = state.docx;
  d.baseWidth = Math.max(1, ...Array.from(paper.querySelectorAll("section.agy-docx"), page => page.getBoundingClientRect().width));
  d.resizeObserver = new ResizeObserver(() => { if (state.docx === d && d.fitWidth && !document.hidden) fitDocxWidth(d); });
  d.resizeObserver.observe(scroll);

  enableSearch("搜索 Word 文档…");
  els.zoomPill.hidden = false;
  fitDocxWidth(d);
  els.outlineBtn.hidden = false;
  els.outlineBtn.setAttribute("aria-pressed", "false");

  // 大纲
  const getLevel = (hd) => {
    const tag = String(hd.tagName || "").toUpperCase();
    const tm = /^H([1-6])$/.exec(tag);
    if (tm) return Math.min(4, Number(tm[1]));
    const cm = /(?:heading|标题|title)[^0-9]*([1-6])/i.exec(String(hd.className || ""));
    return cm ? Math.min(4, Number(cm[1])) : 1;
  };
  const headings = Array.from(
    paper.querySelectorAll('h1,h2,h3,h4,h5,h6,p[class*="heading" i],p[class*="title" i],p[class*="标题" i]'),
  )
    .map((hd) => ({ hd, text: (hd.textContent || "").trim(), level: getLevel(hd) }))
    .filter((item) => item.text && item.text.length <= 140)
    .slice(0, 120);
  outline.replaceChildren();
  if (!headings.length) {
    outline.append(el("div", "pv-docx-outline-empty", "没有标题大纲"));
  } else {
    for (const { hd, text, level } of headings) {
      const item = el("button", "pv-docx-outline-item", text);
      item.type = "button";
      item.title = text;
      item.style.paddingLeft = `${8 + (level - 1) * 10}px`;
      item.addEventListener("click", () => hd.scrollIntoView({ behavior: "smooth", block: "start" }));
      outline.append(item);
    }
  }
}

function fitDocxWidth(d) {
  if (!d || d !== state.docx) return;
  d.fitWidth = true;
  d.zoom = Math.max(25, Math.min(100, Math.floor((d.scroll.clientWidth - 28) / d.baseWidth * 100)));
  d.zoomStage.style.zoom = String(d.zoom / 100);
  els.zoomReset.textContent = d.zoom + "%";
}

function setDocxZoom(zoom) {
  const d = state.docx;
  if (!d) return;
  d.fitWidth = false;
  d.zoom = Math.max(25, Math.min(200, Math.round(zoom)));
  d.zoomStage.style.zoom = String(d.zoom / 100);
  els.zoomReset.textContent = `${d.zoom}%`;
}

function searchDocx(query) {
  const d = state.docx;
  if (!d) return;
  destroySearchMarks();
  const q = query.trim();
  d.hits = [];
  d.hitIndex = 0;
  if (!q) {
    els.searchInfo.textContent = "";
    return;
  }
  // 遍历文本节点，把匹配包进 mark.pv-hit
  const re = new RegExp(escapeRegExp(q), "gi");
  const walker = document.createTreeWalker(d.paper, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE") return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  for (const node of nodes) {
    const text = node.nodeValue;
    if (!re.test(text)) {
      re.lastIndex = 0;
      continue;
    }
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.append(document.createTextNode(text.slice(last, m.index)));
      const mark = el("mark", "pv-hit", m[0]);
      frag.append(mark);
      d.hits.push(mark);
      last = m.index + m[0].length;
      if (m[0].length === 0) re.lastIndex++;
    }
    if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }
  els.searchInfo.textContent = d.hits.length ? `1/${d.hits.length}` : "0";
  if (d.hits.length) {
    d.hits[0].scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function nextDocxMatch() {
  const d = state.docx;
  if (!d || !d.hits.length) return;
  d.hitIndex = (d.hitIndex + 1) % d.hits.length;
  d.hits[d.hitIndex].scrollIntoView({ behavior: "smooth", block: "center" });
  els.searchInfo.textContent = `${d.hitIndex + 1}/${d.hits.length}`;
}

// ── 表格 (xlsx / csv / tsv) ──────────────────────────────────────────────────

async function openSpreadsheet(info, token) {
  state.sheet = { info, token, sheetIndex: 0, rowOffset: 0, rowLimit: ROW_PAGE, query: "", data: null };
  enableSearch("搜索表格内容…");
  els.sheetFooter.hidden = false;
  await fetchSheetPage();
}

async function fetchSheetPage() {
  const s = state.sheet;
  if (!s) return;
  const token = s.token;
  const req = (s.reqId = (s.reqId || 0) + 1);
  const first = !s.data;
  if (first) showLoading("正在解析表格…");
  let data;
  try {
    data = await invoke("ovsPreview.spreadsheet", {
      path: s.info.path,
      sheetIndex: s.sheetIndex,
      rowOffset: s.rowOffset,
      rowLimit: s.rowLimit,
      query: s.query,
    });
  } catch (err) {
    if (token !== state.token || s.reqId !== req) return;
    renderErrorState(err, s.info);
    return;
  }
  if (token !== state.token || state.sheet !== s || s.reqId !== req) return;
  s.data = data;
  renderSheetTable();
  renderSheetFooter();
}

function renderSheetTable() {
  const s = state.sheet;
  if (!s || !s.data) return;
  const data = s.data;
  let wrap = els.stage.querySelector(".pv-sheet-wrap");
  if (!wrap) {
    hideStateView();
    els.stage.querySelectorAll(":scope > :not(#stateView)").forEach((n) => n.remove());
    wrap = el("div", "pv-sheet-wrap");
    els.stage.append(wrap);
  }
  wrap.replaceChildren();
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const cols = Math.max(1, Number(data.previewCols ?? data.totalCols ?? 1));
  if (!rows.length) {
    wrap.append(el("div", "pv-sheet-empty", s.query.trim() ? "没有匹配的行" : "这张工作表是空的"));
    return;
  }
  const table = el("table", "pv-sheet-table");
  const thead = el("thead");
  const headRow = el("tr");
  const corner = el("th", "pv-row-num");
  corner.textContent = "#";
  headRow.append(corner);
  for (let c = 0; c < cols; c++) {
    const th = el("th", "", columnName(c));
    if (c < (data.frozenCols || 0)) th.dataset.frozen = "true";
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);
  const tbody = el("tbody");
  const q = s.query.trim();
  const qLower = q.toLowerCase();
  for (const row of rows) {
    const tr = el("tr");
    const idx = el("td", "pv-row-num", String(Number(row.index) + 1));
    if (Number(row.index) < (data.frozenRows || 0)) tr.dataset.frozenRow = "true";
    tr.append(idx);
    const cells = Array.isArray(row.cells) ? row.cells : [];
    for (let c = 0; c < cols; c++) {
      const cell = cells[c];
      const td = el("td");
      if (cell && cell.t === "number") td.dataset.type = "number";
      if (cell && cell.v !== undefined && cell.v !== null) {
        const text = String(cell.v);
        td.title = text;
        if (qLower && text.toLowerCase().includes(qLower)) {
          const re = new RegExp(escapeRegExp(q), "gi");
          let last = 0;
          let m;
          let matched = false;
          while ((m = re.exec(text))) {
            matched = true;
            if (m.index > last) td.append(document.createTextNode(text.slice(last, m.index)));
            td.append(el("mark", "", m[0]));
            last = m.index + m[0].length;
            if (m[0].length === 0) re.lastIndex++;
          }
          if (last < text.length) td.append(document.createTextNode(text.slice(last)));
          if (matched) td.classList.add("pv-cell-hit");
        } else {
          td.textContent = text;
        }
      }
      if (c < (data.frozenCols || 0)) td.dataset.frozen = "true";
      tr.append(td);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
}

function columnName(index) {
  let n = index;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function renderSheetFooter() {
  const s = state.sheet;
  if (!s || !s.data) return;
  const data = s.data;
  els.sheetFooter.hidden = false;
  // sheet tabs
  els.sheetTabs.replaceChildren();
  const sheets = Array.isArray(data.sheets) ? data.sheets : [];
  for (const sh of sheets) {
    const btn = el("button", "pv-sheet-tab", sh.name || `Sheet ${Number(sh.index) + 1}`);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.dataset.active = Number(sh.index) === Number(data.activeSheetIndex) ? "true" : "false";
    btn.disabled = !!sh.hidden;
    btn.addEventListener("click", () => {
      if (s.sheetIndex === Number(sh.index)) return;
      s.sheetIndex = Number(sh.index);
      s.rowOffset = 0;
      void fetchSheetPage();
    });
    els.sheetTabs.append(btn);
  }
  // rows / cols info
  const totalCols = Number(data.totalCols ?? 0);
  const previewCols = data.previewCols;
  if (previewCols !== undefined && Number(previewCols) < totalCols) {
    els.columnsInfo.textContent = `显示前 ${previewCols} 列，共 ${totalCols} 列`;
    els.columnsInfo.hidden = false;
  } else {
    els.columnsInfo.hidden = true;
  }
  const matched = Number(data.matchedRows ?? 0);
  const totalRows = Number(data.totalRows ?? 0);
  const offset = Number(data.rowOffset ?? 0);
  const shown = Array.isArray(data.rows) ? data.rows.length : 0;
  const range = shown ? `${offset + 1}-${offset + shown}` : "0";
  els.rowsInfo.textContent =
    matched < totalRows
      ? `匹配 ${matched} 行（共 ${totalRows} 行）· ${range}`
      : `共 ${totalRows} 行 · ${range}`;
  const hasPages = matched > Number(data.rowLimit ?? s.rowLimit);
  els.rowsPrev.hidden = !hasPages;
  els.rowsNext.hidden = !hasPages;
  els.rowsPrev.disabled = offset <= 0;
  els.rowsNext.disabled = offset + Number(data.rowLimit ?? s.rowLimit) >= matched;
}

// ── 文本 / 代码 ──────────────────────────────────────────────────────────────

async function openMarkdown(info, token) {
  showLoading("Loading Markdown…");
  const [data, module] = await Promise.all([invoke("ovsPreview.text", { path: info.path }), import("./markdown.mjs")]);
  if (token !== state.token) return;
  const markdown = module.createMarkdownView(data.text || "", info, {
    active: () => token === state.token,
    openLink: async ref => {
      try {
        const target = await invoke("ovsPreview.markdownLink", { path: info.path, ref });
        if (token === state.token && target?.path) void openPath(target.path);
      } catch (err) { if (token === state.token) toast(errorText(err)); }
    },
    image: async ref => (await invoke("ovsPreview.markdownImage", { path: info.path, ref }))?.dataUrl,
  });
  state.markdown = markdown;
  hideStateView();
  els.stage.querySelectorAll(":scope > :not(#stateView)").forEach(n => n.remove());
  els.stage.append(markdown.outer);
  if (data.truncated) markdown.page.prepend(el("div","pv-md-notice","文档较大，仅预览前 512 KiB"));
  void markdown.loadImages();
}

async function openText(info, token) {
  showLoading("正在读取文本…");
  let data;
  try {
    data = await invoke("ovsPreview.text", { path: info.path });
  } catch (err) {
    if (token !== state.token) return;
    renderErrorState(err, info);
    return;
  }
  if (token !== state.token) return;
  state.text = { info, text: data.text || "", truncated: !!data.truncated };
  enableSearch("搜索文本…");
  hideStateView();
  els.stage.querySelectorAll(":scope > :not(#stateView)").forEach((n) => n.remove());
  const wrap = el("div", "pv-text-scroll");
  wrap.id = "textScroll";
  els.stage.append(wrap);
  renderTextContent();
}

function renderTextContent() {
  const s = state.text;
  const wrap = $("textScroll");
  if (!s || !wrap) return;
  wrap.replaceChildren();
  const pre = el("pre", "pv-text");
  const q = els.searchInput.value.trim();
  if (q) {
    const re = new RegExp(escapeRegExp(q), "gi");
    let count = 0;
    const html = escapeHtml(s.text).replace(re, (m) => {
      count++;
      return `<mark>${m}</mark>`;
    });
    pre.innerHTML = html;
    els.searchInfo.textContent = String(count);
  } else {
    pre.textContent = s.text;
    els.searchInfo.textContent = "";
  }
  wrap.append(pre);
  if (s.truncated) {
    wrap.append(el("div", "pv-text-truncated", "文件较大，仅显示前 512 KB 内容（用外部程序可查看完整文件）"));
  }
}

// ── 图片 ─────────────────────────────────────────────────────────────────────

async function openImage(info, token) {
  showLoading("正在读取图片…");
  let data;
  try {
    data = await invoke("ovsPreview.image", { path: info.path });
  } catch (err) {
    if (token !== state.token) return;
    renderErrorState(err, info);
    return;
  }
  if (token !== state.token) return;
  hideStateView();
  els.stage.querySelectorAll(":scope > :not(#stateView)").forEach((n) => n.remove());
  const wrap = el("div", "pv-image-wrap");
  const img = document.createElement("img");
  img.src = data.dataUrl;
  img.alt = info.name;
  img.addEventListener("error", () => token === state.token && renderErrorState(new Error("图片解码失败"), info), { once: true });
  wrap.append(img);
  els.stage.append(wrap);
  state.image = { info };
}

// ── 外部操作 ─────────────────────────────────────────────────────────────────

async function openExternal(info) {
  const target = info || state.current;
  if (!target?.path) return;
  try {
    await invoke("ovsPreview.openDefault", { path: target.path });
  } catch (err) {
    toast("打开失败：" + errorText(err));
  }
}

async function revealFile(info) {
  const target = info || state.current;
  if (!target?.path) return;
  try {
    await invoke("ovsPreview.reveal", { path: target.path });
  } catch (err) {
    toast("定位失败：" + errorText(err));
  }
}

// ── 搜索输入处理 ─────────────────────────────────────────────────────────────

function onSearchInput() {
  clearTimeout(state.searchTimer);
  const q = els.searchInput.value;
  state.searchTimer = setTimeout(() => {
    state.searchTimer = 0;
    if (state.pdf) {
      void searchPdf(q);
      return;
    }
    if (state.docx) {
      searchDocx(q);
      return;
    }
    if (state.sheet) {
      if (state.sheet.query === q.trim()) return;
      state.sheet.query = q.trim();
      state.sheet.rowOffset = 0;
      void fetchSheetPage();
      return;
    }
    if (state.text) {
      renderTextContent();
    }
  }, 240);
}

function onSearchEnter() {
  if (state.pdf) {
    nextPdfMatch();
  } else if (state.docx) {
    nextDocxMatch();
  } else if (state.sheet) {
    clearTimeout(state.searchTimer);
    if (state.sheet.query !== els.searchInput.value.trim()) {
      state.sheet.query = els.searchInput.value.trim();
      state.sheet.rowOffset = 0;
      void fetchSheetPage();
    }
  }
}

// ── 事件绑定 ─────────────────────────────────────────────────────────────────

function pausePdfForHidden() {
  const p = state.pdf;
  if (!p) return;
  if (state.scrollRaf) {
    cancelAnimationFrame(state.scrollRaf);
    state.scrollRaf = 0;
  }
  if (p.layoutRaf) {
    cancelAnimationFrame(p.layoutRaf);
    p.layoutRaf = 0;
  }
  for (const n of [...p.tasks.keys()]) cancelPdfPage(p, n);
}

function onVisibilityChange() {
  const hidden = document.hidden;
  document.documentElement?.toggleAttribute("data-pv-hidden", hidden);
  if (hidden) pausePdfForHidden();
  else if (state.pdf) renderVisiblePdfPages(state.pdf);
  else if (state.docx?.fitWidth) fitDocxWidth(state.docx);
}

function bindEvents() {
  els.filesToggle.addEventListener("click", () => setFilesBarOpen(!state.filesBarOpen));
  els.filesRefresh.addEventListener("click", () => void refreshFiles());
  els.fileFilter.addEventListener("input", () => {
    state.fileFilter = els.fileFilter.value || "";
    renderFileList();
  });
  els.externalBtn.addEventListener("click", () => void openExternal());
  els.revealBtn.addEventListener("click", () => void revealFile());
  els.searchInput.addEventListener("input", onSearchInput);
  els.searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      onSearchEnter();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      clearSearch();
      els.searchInput.blur();
    }
  });
  els.searchClear.addEventListener("click", () => {
    clearSearch();
    els.searchInput.focus();
  });

  els.pagePrev.addEventListener("click", () => goPdfPage(-1));
  els.pageNext.addEventListener("click", () => goPdfPage(1));
  els.zoomOut.addEventListener("click", () => {
    if (state.pdf) setPdfZoom(state.pdf.zoom - 0.15);
    else if (state.docx) setDocxZoom(state.docx.zoom - 15);
  });
  els.zoomIn.addEventListener("click", () => {
    if (state.pdf) setPdfZoom(state.pdf.zoom + 0.15);
    else if (state.docx) setDocxZoom(state.docx.zoom + 15);
  });
  els.zoomReset.addEventListener("click", () => {
    if (state.pdf) {
      const p = state.pdf; const anchor = p.currentPage;
      p.fitWidth = true; layoutPdfPages(p); renderVisiblePdfPages(p);
      if (p.scroller) p.scroller.scrollTop = pdfPageTop(p, anchor);
    } else if (state.docx) fitDocxWidth(state.docx);
  });
  els.outlineBtn.addEventListener("click", () => {
    const d = state.docx;
    if (!d) return;
    d.showOutline = !d.showOutline;
    d.outline.hidden = !d.showOutline;
    els.outlineBtn.setAttribute("aria-pressed", d.showOutline ? "true" : "false");
    els.outlineBtn.dataset.active = d.showOutline ? "true" : "false";
  });

  els.rowsPrev.addEventListener("click", () => {
    const s = state.sheet;
    if (!s) return;
    s.rowOffset = Math.max(0, s.rowOffset - s.rowLimit);
    void fetchSheetPage();
  });
  els.rowsNext.addEventListener("click", () => {
    const s = state.sheet;
    if (!s || !s.data) return;
    s.rowOffset += s.rowLimit;
    void fetchSheetPage();
  });

  const onKey = (ev) => {
    if (ev.key === "Escape" && document.activeElement === els.searchInput) {
      clearSearch();
    }
  };
  window.addEventListener("keydown", onKey);
  state.onVisibility = onVisibilityChange;
  document.addEventListener("visibilitychange", onVisibilityChange);

  try {
    if (window.pluginBridge && typeof window.pluginBridge.on === "function") {
      const offOpen = window.pluginBridge.on("view:open", (payload) => {
        if (typeof payload === "string") {
          if (payload.trim()) void openPath(payload);
          return;
        }
        if (!payload || typeof payload !== "object") return;
        const p = payload.path ?? payload.piViewOpen ?? "";
        if (typeof p !== "string" || !p.trim()) return;
        const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
        if (requestId && requestId === state.lastRequestId) return;
        if (requestId) state.lastRequestId = requestId;
        void openPath(p);
      });
      if (typeof offOpen === "function") state.unsubs.push(offOpen);
      const offAppearance = window.pluginBridge.on("appearance:changed", (appearance) => {
        if (appearance && typeof appearance.base === "string") setTheme(appearance.base);
      });
      if (typeof offAppearance === "function") state.unsubs.push(offAppearance);
    }
  } catch {
    // ignore
  }
}

function initialSubject() {
  const pick = (qs) => {
    try {
      return qs.get("piViewOpen") || "";
    } catch {
      return "";
    }
  };
  let value = "";
  try {
    value = pick(new URLSearchParams(location.search));
  } catch {
    // ignore
  }
  if (!value && location.hash.includes("?")) {
    try {
      value = new URLSearchParams(location.hash.slice(location.hash.indexOf("?") + 1)).get("piViewOpen") || "";
    } catch {
      // ignore
    }
  }
  return normalizePath(value);
}

async function init() {
  bindEvents();
  document.documentElement?.toggleAttribute("data-pv-hidden", document.hidden);

  // 主题
  try {
    const app = await invoke("ovsPreview.appearance", {});
    if (app && typeof app.base === "string") setTheme(app.base);
  } catch {
    // 使用 prefers-color-scheme 兜底
  }

  const initial = initialSubject();
  // A standby view can receive view:open before its appearance promise resolves.
  if (state.activeTab) return;
  setFilesBarOpen(false);
  if (initial) await openPath(initial);
  else { setFilesBarOpen(true); showStageEmpty(ICON_BOOK, "\u9009\u62e9\u6587\u6863", "\u4ece\u5de5\u4f5c\u533a\u4e2d\u9009\u62e9\u6587\u6863\u9884\u89c8\u3002", [{ label: "\u9009\u62e9\u6587\u6863", primary: true, onClick: () => setFilesBarOpen(true) }]); }
}

window.addEventListener("hashchange", () => {
  const p = initialSubject();
  if (p) void openPath(p);
});
window.addEventListener("beforeunload", () => {
  for (const off of state.unsubs) {
    try {
      off();
    } catch {
      // ignore
    }
  }
  if (state.onVisibility) {
    document.removeEventListener("visibilitychange", state.onVisibility);
    state.onVisibility = null;
  }
  destroyState();
});

init().catch((err) => {
  renderErrorState(err, null);
});
