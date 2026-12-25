"use strict";

/**
 * 文档预览 — 插件主进程
 *
 * 负责：
 *  1. onRendererCall("openPreview")：接收渲染层（含任务总览插件的跨插件事件）请求，
 *     在右侧工作面板打开本插件的「文档预览」视图（views/preview.html）。
 *  2. onPanelInvoke(...)：为预览视图提供工作区文档的只读数据：
 *     - 工作区可预览文件列表（ovsPreview.list，视图内直接浏览、点击即预览）
 *     - 元信息、文本、图片、表格分页解析（xlsx/csv/tsv，解析器移植自 agy-powertools，MIT）
 *     - 文件字节分块（给 PDF.js / docx-preview）
 *     - 可选：本机安装了 LibreOffice 时，把 Word 等文档后台转成临时 PDF（按文件版本缓存，不改原文件），
 *       失败/未安装时视图回退 docx-preview
 *
 * 所有工作区文件读取都经由宿主 pi.fs.*（受 manifest.fs 的 read scope 约束）；临时 PDF 只写入系统临时目录。
 */

const { execFile, execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const office = require("./lib/office-parse.cjs");

const PREVIEW_VIEW_ID = "document-preview";
const CHUNK_BYTES = 512 * 1024;
const MAX_OFFICE_FILE_BYTES = office.MAX_OFFICE_FILE_BYTES;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_LIST_FILES = 400;
const LIST_CACHE_TTL_MS = 4000;
const LIST_CACHE_MAX = 4;
const listCache = new Map();
const listInflight = new Map();

async function revealOwnView(viewId, location = "", sessionId) {
  const api = host();
  if (typeof api.ui?.revealView !== "function") {
    throw codeError("VIEW_UNAVAILABLE", "当前宿主版本不支持工作面板视图");
  }
  const input = { viewId };
  if (typeof sessionId === "string" && sessionId) input.sessionId = sessionId;
  if (typeof location === "string" && location) input.location = location;
  await api.ui.revealView(input);
}

const SPREADSHEET_EXTS = new Set(["xlsx", "csv", "tsv"]);
const DOCX_EXTS = new Set(["docx"]);
const LO_DOC_EXTS = new Set(["doc", "odt", "rtf", "pptx"]);
const TEXT_EXTS = new Set([
  "md", "markdown", "txt", "json", "log", "xml", "yaml", "yml", "toml", "ini",
  "html", "htm", "js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "scss", "less",
  "py", "java", "c", "h", "cpp", "hpp", "cs", "go", "rs", "rb", "php", "sh",
  "ps1", "bat", "sql", "csv",
]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"]);
const PREVIEW_EXTS = new Set([
  "pdf", ...DOCX_EXTS, ...SPREADSHEET_EXTS, ...LO_DOC_EXTS, ...TEXT_EXTS, ...IMAGE_EXTS,
]);

const MIME_BY_EXT = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
};

function host() {
  const api = globalThis.pi;
  if (!api) throw new Error("PLUGIN_HOST_UNAVAILABLE");
  return api;
}

function extOf(p) {
  const m = /\.([a-z0-9]+)$/i.exec(String(p || "").trim());
  return m ? m[1].toLowerCase() : "";
}

function baseName(p) {
  const parts = String(p || "").replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || String(p || "");
}

function normalizeRelPath(input) {
  let p = String(input ?? "").trim();
  if (!p) throw codeError("INVALID_PATH", "缺少文件路径");
  if (p.length > 4096 || p.includes("\0")) throw codeError("INVALID_PATH", "文件路径无效");
  p = p.replace(/\\/g, "/").replace(/^\.\//, "");
  // 宿主的 fs 规则只接受工作区相对路径；绝对路径和 .. 逃逸会被拒绝，这里提前拦截。
  if (/^[a-zA-Z]:\//.test(p) || p.startsWith("/") || p.startsWith("//")) {
    throw codeError("PATH_NOT_RELATIVE", "只支持工作区内的相对路径");
  }
  const segs = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!segs.length) throw codeError("PATH_OUTSIDE_WORKSPACE", "路径超出工作区范围");
      segs.pop();
      continue;
    }
    segs.push(seg);
  }
  if (!segs.length) throw codeError("INVALID_PATH", "文件路径无效");
  return segs.join("/");
}

function codeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function kindOf(ext) {
  if (ext === "pdf") return "pdf";
  if (DOCX_EXTS.has(ext)) return "docx";
  if (LO_DOC_EXTS.has(ext)) return "lodoc";
  if (SPREADSHEET_EXTS.has(ext)) return "spreadsheet";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (TEXT_EXTS.has(ext)) return "text";
  if (IMAGE_EXTS.has(ext)) return "image";
  return "unsupported";
}

function fileInfo(relPath, st) {
  const ext = extOf(relPath);
  return {
    path: relPath,
    name: baseName(relPath),
    dir: relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : "",
    ext,
    kind: kindOf(ext),
    size: Number(st?.size ?? 0),
    mtimeMs: Number(st?.mtimeMs ?? 0),
  };
}

// ── 工作区文件读取（全部经由宿主 pi.fs） ─────────────────────────────────────

async function readRange(relPath, offset, length) {
  const api = host();
  const start = Math.max(0, Math.trunc(Number(offset) || 0));
  const len = Math.max(1, Math.min(CHUNK_BYTES, Math.trunc(Number(length) || CHUNK_BYTES)));
  const range = await api.fs.readRange(relPath, start, len);
  const bytes = range?.bytes;
  if (!bytes) throw codeError("READ_FAILED", "读取文件失败");
  const buf = Buffer.from(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes);
  return { buffer: buf, totalSize: Number(range.totalSize ?? buf.length) };
}

async function readAll(relPath, maxBytes = MAX_OFFICE_FILE_BYTES) {
  const api = host();
  let st;
  try {
    st = await api.fs.stat(relPath);
  } catch (e) {
    throw codeError("FILE_UNAVAILABLE", "无法访问文件：" + shortMessage(e));
  }
  const total = Number(st?.size ?? 0);
  if (!Number.isFinite(total) || total < 0) throw codeError("FILE_UNAVAILABLE", "无法读取文件大小");
  if (total > maxBytes) {
    throw codeError("FILE_TOO_LARGE", `文件超过预览上限（${Math.round(maxBytes / 1024 / 1024)} MB）`);
  }
  const chunks = [];
  let offset = 0;
  for (let guard = 0; guard < 2000 && offset < total; guard++) {
    const { buffer, totalSize } = await readRange(relPath, offset, Math.min(CHUNK_BYTES, total - offset));
    if (!buffer.length) break;
    chunks.push(buffer);
    offset += buffer.length;
    if (Number.isFinite(totalSize) && totalSize > 0 && offset >= totalSize) break;
  }
  const out = Buffer.concat(chunks);
  if (out.length > maxBytes) throw codeError("FILE_TOO_LARGE", "文件超过预览上限");
  return { buffer: out, stat: st, size: out.length };
}

async function readPrefix(relPath, maxBytes) {
  const api = host();
  const st = await api.fs.stat(relPath);
  const total = Number(st?.size ?? 0);
  const toRead = Math.min(total, maxBytes);
  const chunks = [];
  let offset = 0;
  for (let guard = 0; guard < 2000 && offset < toRead; guard++) {
    const { buffer } = await readRange(relPath, offset, Math.min(CHUNK_BYTES, toRead - offset));
    if (!buffer.length) break;
    chunks.push(buffer);
    offset += buffer.length;
  }
  const buffer = Buffer.concat(chunks).subarray(0, maxBytes);
  return { buffer, stat: st, size: total, truncated: total > buffer.length };
}

// ── LibreOffice Headless：Word 等文档 → 临时 PDF（带版本缓存） ────────────────

let loCache = { at: 0, bin: undefined };

function findLibreOffice() {
  const now = Date.now();
  if (loCache.bin !== undefined && now - loCache.at < 30_000) return loCache.bin;
  const candidates = [];
  const envPath = String(process.env.LIBREOFFICE_PATH || "").trim();
  if (envPath) candidates.push(envPath);
  if (process.platform === "win32") {
    const bases = [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
      "C:\\Program Files",
      "C:\\Program Files (x86)",
    ].filter(Boolean);
    for (const base of bases) candidates.push(path.join(base, "LibreOffice", "program", "soffice.exe"));
    try {
      const out = execFileSync("where", ["soffice.exe"], {
        encoding: "utf8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of String(out).split(/\r?\n/)) if (line.trim()) candidates.push(line.trim());
    } catch {
      // ignore
    }
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/LibreOffice.app/Contents/MacOS/soffice");
    candidates.push("/opt/homebrew/bin/soffice");
  } else {
    candidates.push("/usr/bin/soffice", "/usr/local/bin/soffice", "/usr/bin/libreoffice", "/snap/bin/libreoffice", "/opt/libreoffice/program/soffice");
    try {
      const out = execFileSync("which", ["soffice"], { encoding: "utf8", timeout: 1500 });
      for (const line of String(out).split(/\r?\n/)) if (line.trim()) candidates.push(line.trim());
    } catch {
      // ignore
    }
  }
  let found = null;
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) {
        found = c;
        break;
      }
    } catch {
      // ignore
    }
  }
  loCache = { at: now, bin: found };
  return found;
}

function previewCacheDir() {
  const dir = path.join(os.tmpdir(), "pi-document-preview");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cacheKeyFor(relPath, st) {
  return crypto
    .createHash("sha256")
    .update(`v1|${relPath}|${Number(st?.size ?? 0)}|${Number(st?.mtimeMs ?? 0)}`)
    .digest("hex");
}

function execFileP(bin, args, options) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, options, (err, stdout, stderr) => {
      if (err) {
        err.stdout = String(stdout || "");
        err.stderr = String(stderr || "");
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function ensureConvertedPdf(relPath) {
  const api = host();
  const bin = findLibreOffice();
  if (!bin) return { ok: false, code: "NO_LIBREOFFICE", message: "未检测到 LibreOffice" };
  const ext = extOf(relPath);
  if (!DOCX_EXTS.has(ext) && !LO_DOC_EXTS.has(ext)) {
    return { ok: false, code: "UNSUPPORTED", message: "该格式不支持转换" };
  }
  let ws;
  try {
    ws = await api.workspace.get();
  } catch {
    ws = null;
  }
  if (!ws || ws.remote || !ws.path) return { ok: false, code: "NO_LOCAL_WORKSPACE", message: "当前不是本地工作区" };
  let st;
  try {
    st = await api.fs.stat(relPath);
  } catch (e) {
    return { ok: false, code: "FILE_UNAVAILABLE", message: "无法访问文件：" + shortMessage(e) };
  }
  const abs = path.resolve(ws.path, relPath);
  if (!isInside(path.resolve(ws.path), abs)) {
    return { ok: false, code: "PATH_OUTSIDE_WORKSPACE", message: "路径超出工作区范围" };
  }
  const key = cacheKeyFor(relPath, st);
  const cacheFile = path.join(previewCacheDir(), `${key}.pdf`);
  try {
    if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 0) {
      return { ok: true, cached: true, totalSize: fs.statSync(cacheFile).size, key };
    }
  } catch {
    // ignore
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-doc-preview-lo-"));
  try {
    const profileDir = path.join(tmpDir, "profile");
    const outDir = path.join(tmpDir, "out");
    fs.mkdirSync(outDir, { recursive: true });
    const args = [
      "--headless",
      "--norestore",
      "--nologo",
      "--nodefault",
      "--nolockcheck",
      `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
      "--convert-to",
      "pdf",
      "--outdir",
      outDir,
      abs,
    ];
    await execFileP(bin, args, { timeout: 90_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    const produced = path.join(outDir, baseName(abs).replace(/\.[^.]+$/, "") + ".pdf");
    if (!fs.existsSync(produced) || fs.statSync(produced).size === 0) {
      return { ok: false, code: "CONVERT_FAILED", message: "LibreOffice 没有生成 PDF" };
    }
    const tmpOut = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
    fs.copyFileSync(produced, tmpOut);
    fs.renameSync(tmpOut, cacheFile);
    pruneCache();
    return { ok: true, cached: false, totalSize: fs.statSync(cacheFile).size, key };
  } catch (e) {
    return { ok: false, code: "CONVERT_FAILED", message: "转换失败：" + shortMessage(e) };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

function pruneCache() {
  try {
    const dir = previewCacheDir();
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".pdf"))
      .map((f) => {
        const p = path.join(dir, f);
        try {
          return { p, mtime: fs.statSync(p).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
    for (const f of files.slice(20)) {
      try {
        fs.rmSync(f.p, { force: true });
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

async function readConvertedChunk(relPath, offset, length) {
  const api = host();
  const st = await api.fs.stat(relPath);
  const key = cacheKeyFor(relPath, st);
  const cacheFile = path.join(previewCacheDir(), `${key}.pdf`);
  if (!fs.existsSync(cacheFile)) throw codeError("NOT_CONVERTED", "转换结果不存在，请重新打开");
  const totalSize = fs.statSync(cacheFile).size;
  const start = Math.max(0, Math.trunc(Number(offset) || 0));
  const len = Math.max(1, Math.min(CHUNK_BYTES, Math.trunc(Number(length) || CHUNK_BYTES)));
  const fd = fs.openSync(cacheFile, "r");
  try {
    const buf = Buffer.alloc(Math.min(len, Math.max(0, totalSize - start)));
    const read = buf.length ? fs.readSync(fd, buf, 0, buf.length, start) : 0;
    return { base64: buf.subarray(0, read).toString("base64"), totalSize, offset: start };
  } finally {
    fs.closeSync(fd);
  }
}

// ── 面板引用（供「文档预览」视图调用） ───────────────────────────────────────

async function listWorkspaceFiles() {
  const api = host();
  const found = new Set();
  const add = (p) => {
    if (typeof p !== "string") return;
    const cleaned = p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    if (!cleaned) return;
    const ext = extOf(cleaned);
    if (!PREVIEW_EXTS.has(ext)) return;
    const lower = cleaned.toLowerCase();
    if (/(^|\/)(node_modules|\.git|dist|build|out|target|\.next|\.cache|\.venv|venv|__pycache__)\//.test(lower)) return;
    found.add(cleaned);
  };
  let listed = false;
  try {
    const list = await api.fs.glob("**/*");
    if (Array.isArray(list)) {
      listed = true;
      for (const p of list) add(p);
    }
  } catch {
    // ignore
  }
  if (!listed || !found.size) {
    try {
      const list = await api.fs.glob("*");
      if (Array.isArray(list)) for (const p of list) add(p);
    } catch {
      // ignore
    }
  }
  const paths = [...found];
  if (!paths.length) return [];
  const files = [];
  let cursor = 0;
  const workerCount = Math.min(6, paths.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < paths.length) {
      const p = paths[cursor++];
      try {
        const st = await api.fs.stat(p);
        if (st && Number(st.size) >= 0) files.push(fileInfo(p, st));
      } catch {
        // ignore unreadable
      }
    }
  });
  await Promise.all(workers);
  files.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  return files.slice(0, MAX_LIST_FILES);
}

function listCacheKey(ws) {
  return `${ws?.path || ""}|${ws?.name || ""}|${ws?.remote ? 1 : 0}`;
}

function pruneListCache(now) {
  for (const [key, entry] of listCache) {
    if (now - entry.at > LIST_CACHE_TTL_MS) listCache.delete(key);
  }
  while (listCache.size > LIST_CACHE_MAX) {
    const oldest = listCache.keys().next().value;
    listCache.delete(oldest);
  }
}

async function getWorkspaceListing(force) {
  const api = host();
  let ws = null;
  try {
    ws = await api.workspace.get();
  } catch {
    ws = null;
  }
  pruneListCache(Date.now());
  const key = listCacheKey(ws);
  if (!force) {
    const hit = listCache.get(key);
    if (hit) return { files: hit.files, workspace: hit.workspace, cached: true };
  }
  const flightKey = force ? `${key}|force` : key;
  const inflight = listInflight.get(flightKey);
  if (inflight) return await inflight;
  const task = (async () => {
    const files = await listWorkspaceFiles();
    const workspace = ws ? { name: ws.name || "", remote: !!ws.remote } : null;
    listCache.delete(key);
    listCache.set(key, { at: Date.now(), files, workspace });
    pruneListCache(Date.now());
    return { files, workspace, cached: false };
  })();
  listInflight.set(flightKey, task);
  try {
    return await task;
  } finally {
    listInflight.delete(flightKey);
  }
}

// All directory and linked asset access stays within the local workspace, and
// actual bytes are read exclusively through PI's existing fs.read permission.
async function localWorkspaceEntry(rel, directory = false) {
  const api = host();
  const ws = await api.workspace.get();
  if (!ws?.path || ws.remote) throw codeError("NO_LOCAL_WORKSPACE", "Local workspace required");
  const root = path.resolve(ws.path);
  const realRoot = fs.realpathSync(root);
  const absolute = rel ? path.resolve(root, rel) : root;
  if (!isInside(root, absolute)) throw codeError("PATH_OUTSIDE_WORKSPACE", "Path outside workspace");
  const actual = fs.realpathSync(absolute);
  if (!isInside(realRoot, actual)) throw codeError("PATH_OUTSIDE_WORKSPACE", "Path outside workspace");
  const stat = fs.statSync(actual);
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw codeError("INVALID_PATH", "Unexpected file type");
  if (rel && !directory) await api.fs.stat(rel);
  const current = await api.workspace.get();
  if (current?.remote || path.resolve(current?.path || ".") !== root) throw codeError("WORKSPACE_CHANGED", "Workspace changed");
  return { api, ws, root };
}

async function listPreviewDirectory(input) {
  const rel = input.path ? normalizeRelPath(input.path) : "";
  const { api, ws } = await localWorkspaceEntry(rel, true);
  if (typeof api.fs.list !== "function") throw codeError("UNSUPPORTED", "Directory listing is unavailable");
  const entries = await api.fs.list(rel, { workspacePath: ws.path });
  return {
    workspace: { name: ws.name || baseName(ws.path) },
    files: (Array.isArray(entries) ? entries : []).slice(0, 1000)
      .filter(e => e && typeof e.path === "string" && typeof e.name === "string")
      .map(e => ({ ...fileInfo(normalizeRelPath(e.path), e), directory: e.isDirectory === true })),
    limited: Array.isArray(entries) && entries.length >= 1000,
  };
}

async function resolveMarkdownReference(input, image = false) {
  const source = normalizeRelPath(input.path);
  if (!["md", "markdown"].includes(extOf(source))) throw codeError("INVALID_PATH", "Markdown source required");
  let ref = typeof input.ref === "string" ? input.ref.trim() : "";
  try { ref = decodeURIComponent(ref); } catch { throw codeError("INVALID_PATH", "Invalid reference"); }
  if (!ref || ref.length > 4096 || /[\u0000-\u001f?#:]/.test(ref) ||
      /^(?:[\\/]|[a-zA-Z][a-zA-Z0-9+.-]*:|~|@)/.test(ref))
    throw codeError("INVALID_PATH", "Only relative workspace references");
  const rel = normalizeRelPath((source.includes("/") ? source.slice(0,source.lastIndexOf("/")+1) : "") + ref);
  const raster = new Set(["png","jpg","jpeg","gif","webp","bmp","ico"]);
  if (image ? !raster.has(extOf(rel)) : !PREVIEW_EXTS.has(extOf(rel))) throw codeError("UNSUPPORTED", "Unsupported reference");
  const origin = await localWorkspaceEntry(source);
  const target = await localWorkspaceEntry(rel);
  if (origin.root !== target.root) throw codeError("WORKSPACE_CHANGED", "Workspace changed");
  if (!image) return { path: rel };
  const { buffer } = await readAll(rel, 4 * 1024 * 1024);
  return { dataUrl: `data:${MIME_BY_EXT[extOf(rel)]};base64,${buffer.toString("base64")}` };
}

async function handlePanelInvoke(channel, payload) {
  const input = payload && typeof payload === "object" ? payload : {};
  switch (channel) {
    case "ovsPreview.detect": {
      const bin = findLibreOffice();
      return { libreOffice: !!bin, libreOfficePath: bin || "" };
    }
    case "ovsPreview.appearance": {
      try {
        const app = await host().app.getAppearance();
        return { base: app?.base === "light" ? "light" : "dark", locale: app?.locale || "" };
      } catch {
        return { base: "dark", locale: "" };
      }
    }
    case "ovsPreview.list": {
      return await getWorkspaceListing(!!input.force);
    }
    case "ovsPreview.meta": {
      const relPath = normalizeRelPath(input.path);
      const ws = await host().workspace.get();
      if (ws?.path && !ws.remote) await localWorkspaceEntry(relPath);
      const api = host();
      const st = await api.fs.stat(relPath);
      const info = fileInfo(relPath, st);
      if (!PREVIEW_EXTS.has(info.ext)) {
        throw codeError("UNSUPPORTED", `暂不支持预览 .${info.ext || "?"} 文件`);
      }
      return info;
    }
    case "ovsPreview.readChunk": {
      const relPath = normalizeRelPath(input.path);
      const { buffer, totalSize } = await readRange(relPath, input.offset, input.length);
      return { base64: buffer.toString("base64"), totalSize, offset: Math.max(0, Math.trunc(Number(input.offset) || 0)) };
    }
    case "ovsPreview.readConvertedChunk": {
      const relPath = normalizeRelPath(input.path);
      return await readConvertedChunk(relPath, input.offset, input.length);
    }
    case "ovsPreview.convertToPdf": {
      const relPath = normalizeRelPath(input.path);
      return await ensureConvertedPdf(relPath);
    }
    case "ovsPreview.spreadsheet": {
      const relPath = normalizeRelPath(input.path);
      const ext = extOf(relPath);
      if (!SPREADSHEET_EXTS.has(ext)) throw codeError("UNSUPPORTED", "不是支持的表格文件");
      const api = host();
      const st = await api.fs.stat(relPath);
      const info = fileInfo(relPath, st);
      const { buffer } = await readAll(relPath, office.MAX_OFFICE_FILE_BYTES);
      const sheetIndex = Math.max(0, Math.trunc(Number(input.sheetIndex) || 0));
      const rowOffset = Math.max(0, Math.trunc(Number(input.rowOffset) || 0));
      const rowLimit = Math.min(office.MAX_PAGE_ROWS, Math.max(1, Math.trunc(Number(input.rowLimit) || office.DEFAULT_PAGE_ROWS)));
      const query = String(input.query ?? "");
      const parsed =
        ext === "xlsx"
          ? office.parseXlsxBuffer(buffer, { sheetIndex, rowOffset, rowLimit, query })
          : office.parseDelimitedBuffer(buffer, { ext: `.${ext}`, rowOffset, rowLimit, query });
      return { ...parsed, ...info };
    }
    case "ovsPreview.listDirectory": return listPreviewDirectory(input);
    case "ovsPreview.markdownLink": return resolveMarkdownReference(input);
    case "ovsPreview.markdownImage": return resolveMarkdownReference(input, true);
    case "ovsPreview.text": {
      const relPath = normalizeRelPath(input.path);
      const api = host();
      const st = await api.fs.stat(relPath);
      const info = fileInfo(relPath, st);
      const pref = await readPrefix(relPath, MAX_TEXT_BYTES);
      const text = decodeText(pref.buffer);
      return { ...info, text, truncated: pref.truncated };
    }
    case "ovsPreview.image": {
      const relPath = normalizeRelPath(input.path);
      const api = host();
      const st = await api.fs.stat(relPath);
      const info = fileInfo(relPath, st);
      if (info.kind !== "image") throw codeError("UNSUPPORTED", "不是图片文件");
      const { buffer } = await readAll(relPath, MAX_IMAGE_BYTES);
      const mime = MIME_BY_EXT[info.ext] || "application/octet-stream";
      return { ...info, dataUrl: `data:${mime};base64,${buffer.toString("base64")}` };
    }
    case "ovsPreview.reveal": {
      const relPath = normalizeRelPath(input.path);
      await host().fs.reveal(relPath);
      return { ok: true };
    }
    case "ovsPreview.openDefault": {
      const relPath = normalizeRelPath(input.path);
      await host().fs.openDefault(relPath);
      return { ok: true };
    }
    default:
      throw codeError("UNSUPPORTED", `未知的预览通道：${channel}`);
  }
}

function decodeText(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buffer);
    } catch {
      return buffer.toString("utf8");
    }
  }
}

function shortMessage(err) {
  const msg = err && typeof err === "object" && typeof err.message === "string" ? err.message : String(err ?? "");
  return msg.replace(/^Error:\s*/i, "").slice(0, 240) || "未知错误";
}

// ── 生命周期与回调（PI-Desktop 插件入口） ────────────────────────────────────

async function onLoad() {
  loCache = { at: 0, bin: undefined };
  listCache.clear();
  listInflight.clear();
}

async function onUnload() {
  loCache = { at: 0, bin: undefined };
  listCache.clear();
  listInflight.clear();
}


// Only files in the currently selected local workspace may be routed from chat.
// This is intentionally more restrictive than native file manager resolution:
// ambiguous links, scratch/outside links, and remote projects fall back to PI.
let linkRequestSerial = 0;
async function openChatLink(input) {
  const request = ++linkRequestSerial;
  const api = host();
  const supported = PREVIEW_EXTS;
  try {
    const raw = typeof input.path === "string" ? input.path.trim().replace(/\\/g, "/") : "";
    if (!raw || raw.length > 4096 || /[\u0000-\u001f?#]/.test(raw) ||
        /^(?:\/\/|~|@)/.test(raw) || raw.split("/").includes("..") ||
        !supported.has(extOf(raw))) return { ok: false };
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) && !/^[A-Za-z]:\//.test(raw)) return { ok: false };
    const ws = await api.workspace.get();
    if (!ws?.path || ws.remote) return { ok: false };
    const root = path.resolve(ws.path);
    const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    if (!isInside(root, candidate) || candidate === root) return { ok: false };
    const location = normalizeRelPath(path.relative(root, candidate));
    // Host scope check plus realpath containment (no symlink escape).
    await api.fs.stat(location);
    const realRoot = fs.realpathSync(root);
    const realFile = fs.realpathSync(candidate);
    if (!isInside(realRoot, realFile) || !fs.statSync(realFile).isFile()) return { ok: false };
    const current = await api.workspace.get();
    if (request !== linkRequestSerial || current?.remote ||
        !current?.path || path.resolve(current.path) !== root) return { ok: false };
    const sessionId = typeof input.sessionId === "string" && input.sessionId.length <= 256 &&
      !/^(?:remote:|native-pi:)/.test(input.sessionId) ? input.sessionId : undefined;
    await revealOwnView(PREVIEW_VIEW_ID, location, sessionId);
    return { ok: true, path: location };
  } catch {
    return { ok: false };
  }
}

async function onRendererCall(method, args) {
  const input = args && typeof args === "object" ? args : {};
  if (method === "openPreview") {
    if (input.source === "chat-link") return openChatLink(input);
    let location = "";
    if (typeof input.path === "string" && input.path.trim()) {
      try {
        location = normalizeRelPath(input.path);
      } catch {
        location = "";
      }
    }
    await revealOwnView(PREVIEW_VIEW_ID, location || "__pi_document_tree__");
    return { ok: true, path: location };
  }
  throw codeError("UNKNOWN_METHOD", `未知方法：${method}`);
}

async function onPanelInvoke(channel, payload) {
  return await handlePanelInvoke(channel, payload);
}

module.exports = { onLoad, onUnload, onRendererCall, onPanelInvoke };
