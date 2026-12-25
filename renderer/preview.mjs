/**
 * 文档预览 — 渲染层模块
 *
 * 只做一件事：监听窗口事件 `pi-document-preview:open`（由「任务总览」渲染层在用户点击文件名 /
 * 文档预览快捷入口时派发），显式调用本插件主进程 `plugin.call("openPreview", { path })`，
 * 从而打开本插件自己的「文档预览」工作面板视图并把路径传进去。
 *
 * 文件浏览完全在「文档预览」视图内部完成（ovsPreview.list），不依赖宿主的文件管理器插件。
 * 不读取宿主会话 DOM 内容、不读取文件、不联网、不发模型请求。
 */

const OPEN_EVENT = "pi-document-preview:open";
const READY_ATTR = "data-pi-document-preview-ready";

let disposed = true;
let hostApi = null;
let onOpenEvent = null;

function requestOpenPreview(path) {
  if (!hostApi || typeof hostApi.dispatch !== "function") return;
  const args = typeof path === "string" && path.trim() ? { path: path.trim() } : {};
  void hostApi
    .dispatch("plugin.call", { method: "openPreview", args })
    .catch((err) => console.warn("[document-preview] openPreview failed", err));
}

export async function onLoad(api) {
  hostApi = api || null;
  disposed = false;
  document.documentElement?.setAttribute(READY_ATTR, "1");

  onOpenEvent = (ev) => {
    if (disposed) return;
    const detail = ev?.detail;
    const path = typeof detail === "string" ? detail : detail && typeof detail === "object" ? detail.path : "";
    requestOpenPreview(typeof path === "string" ? path : "");
  };
  window.addEventListener(OPEN_EVENT, onOpenEvent);
}

export async function onUnload() {
  disposed = true;
  if (onOpenEvent) {
    window.removeEventListener(OPEN_EVENT, onOpenEvent);
    onOpenEvent = null;
  }
  document.documentElement?.removeAttribute(READY_ATTR);
  hostApi = null;
}
