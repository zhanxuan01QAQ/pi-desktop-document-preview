/**
 * Document Preview renderer: cooperate with native Markdown links.
 * No polling, message content scanning, filesystem access, or network calls.
 */
const OPEN_EVENT = "pi-document-preview:open";
const READY_ATTR = "data-pi-document-preview-ready";
const DOC_EXT = /\.(?:pdf|docx|doc|odt|rtf|pptx|xlsx|csv|tsv|md|markdown|txt|json|log|xml|yaml|yml|toml|ini|html|htm|js|mjs|cjs|ts|tsx|jsx|css|scss|less|py|java|c|h|cpp|hpp|cs|go|rs|rb|php|sh|ps1|bat|sql|png|jpg|jpeg|gif|webp|bmp|ico|svg)$/i;
let disposed = true;
let hostApi = null;
let onOpenEvent = null;
let onChatClick = null;
let serial = 0;
const nativeFallback = new WeakSet();

export function parseDocumentHref(href) {
  if (typeof href !== "string" || !href.trim() || href.length > 4096) return null;
  let candidate = href.trim();
  try { candidate = decodeURIComponent(candidate); } catch { return null; }
  if (/^file:/i.test(candidate)) {
    try {
      // Use the original URL for accurate file URL parsing and percent decoding.
      const url = new URL(/^file:/i.test(href) ? href : candidate);
      if (url.hostname && url.hostname !== "localhost" || url.search || url.hash) return null;
      candidate = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:\//.test(candidate)) candidate = candidate.slice(1);
    } catch { return null; }
  }
  if (!candidate || /[\u0000-\u001f?#]/.test(candidate)) return null;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(candidate) && !/^[A-Za-z]:[\\/]/.test(candidate)) return null;
  if (/^(?:\\\\|\/\/|~|@)/.test(candidate)) return null;
  const p = candidate.replace(/\\/g, "/");
  if (p.split("/").includes("..") || !DOC_EXT.test(p)) return null;
  return p;
}

function requestOpenPreview(path) {
  if (!hostApi || typeof hostApi.dispatch !== "function") return;
  const args = typeof path === "string" && path.trim() ? { path: path.trim() } : {};
  void hostApi.dispatch("plugin.call", { method: "openPreview", args })
    .catch(err => console.warn("[document-preview] openPreview failed", err));
}

function onNativeMarkdownClick(ev) {
  if (disposed || !hostApi || typeof hostApi.dispatch !== "function" ||
      !ev.isTrusted || ev.defaultPrevented || ev.button !== 0 ||
      ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
  const anchor = ev.target?.closest?.(".prose-chat a[href]");
  if (!anchor || nativeFallback.has(anchor) || anchor.hasAttribute("download")) return;
  const pane = anchor.closest('.session-pane[data-visible="true"]');
  if (!pane) return;
  const sessionId = pane.getAttribute("data-session-pane");
  if (!sessionId || /^(?:remote:|native-pi:)/.test(sessionId)) return;
  const path = parseDocumentHref(anchor.getAttribute("href"));
  if (!path) return;
  const request = ++serial;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  // Dispatch during the trusted gesture. If the file is outside the selected
  // workspace, missing, unavailable, or ambiguous, use the original host link.
  const fallback = () => {
    if (disposed || request !== serial || !anchor.isConnected ||
        pane.getAttribute("data-visible") !== "true" ||
        pane.getAttribute("data-session-pane") !== sessionId) return;
    nativeFallback.add(anchor);
    try { anchor.click(); } finally { nativeFallback.delete(anchor); }
  };
  try {
    Promise.resolve(hostApi.dispatch("plugin.call", {
      method: "openPreview", args: { path, source: "chat-link", sessionId }
    })).then(result => {
      if (!result?.ok) fallback();
    }, fallback);
  } catch { fallback(); }
}

export async function onLoad(api) {
  hostApi = api || null;
  disposed = false;
  document.documentElement?.setAttribute(READY_ATTR, "1");
  onOpenEvent = ev => {
    if (disposed) return;
    const detail = ev?.detail;
    const path = typeof detail === "string" ? detail : detail && typeof detail === "object" ? detail.path : "";
    requestOpenPreview(typeof path === "string" ? path : "");
  };
  onChatClick = onNativeMarkdownClick;
  window.addEventListener(OPEN_EVENT, onOpenEvent);
  window.addEventListener("click", onChatClick, true);
}

export async function onUnload() {
  disposed = true;
  serial++;
  if (onOpenEvent) window.removeEventListener(OPEN_EVENT, onOpenEvent);
  if (onChatClick) window.removeEventListener("click", onChatClick, true);
  onOpenEvent = null;
  onChatClick = null;
  document.documentElement?.removeAttribute(READY_ATTR);
  hostApi = null;
}
