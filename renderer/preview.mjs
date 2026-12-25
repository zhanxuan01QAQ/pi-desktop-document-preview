/**
 * 文档预览 — 渲染层模块
 *
 * 独立拆库后只做两件事：
 *  1. 监听窗口事件 `pi-document-preview:open`（由「任务总览」渲染层在用户点击文件名 /
 *     文档预览快捷入口时派发），显式调用本插件主进程 `plugin.call("openPreview", { path })`，
 *     从而打开本插件自己的「文档预览」工作面板视图。
 *  2. 轮询本插件主进程的命令队列（`plugin.call("pollCommands")`），仅用于执行预览视图里的
 *     「打开文件管理器」按钮：在宿主窗口中切到已有「文件 / 文件管理器」标签，或打开工作面板启动器。
 *
 * 不读取宿主会话 DOM 内容、不读取文件、不联网、不发模型请求。
 */

const OPEN_EVENT = "pi-document-preview:open";
const READY_ATTR = "data-pi-document-preview-ready";
const POLL_MS = 450;

let disposed = true;
let hostApi = null;
let pollTimer = null;
let pollingCommands = false;
let onOpenEvent = null;
let onVisibility = null;

function requestOpenPreview(path) {
  if (!hostApi || typeof hostApi.dispatch !== "function") return;
  const args = typeof path === "string" && path.trim() ? { path: path.trim() } : {};
  void hostApi
    .dispatch("plugin.call", { method: "openPreview", args })
    .catch((err) => console.warn("[document-preview] openPreview failed", err));
}

function findWorkTab(re) {
  const tabs = [...document.querySelectorAll(".work-panel-tab-button")];
  return (
    tabs.find((btn) => {
      const label = btn.querySelector(".work-panel-tab-label")?.textContent || btn.textContent || "";
      return re.test(label) || re.test(btn.title || "");
    }) || null
  );
}

function openFileManagerTab() {
  const re = /文件|files?|file manager/i;
  const existing = findWorkTab(re);
  if (existing) {
    existing.click();
    return;
  }
  const tryLaunch = (tries = 0) => {
    const newTab = document.querySelector(".work-panel-new-tab");
    if (!newTab) {
      if (tries === 0) {
        const toggle = [...document.querySelectorAll("button")].find((b) =>
          /toggle side panel|work panel|工作面板|侧边面板/i.test(
            `${b.getAttribute("aria-label") || ""} ${b.title || ""}`,
          ),
        );
        if (toggle) {
          toggle.click();
          setTimeout(() => tryLaunch(1), 260);
        }
      }
      return;
    }
    newTab.click();
    setTimeout(() => {
      const rows = [...document.querySelectorAll(".work-panel-launcher-row")];
      const row = rows.find((r) => re.test(r.textContent || ""));
      if (row) {
        row.click();
      } else {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      }
    }, 140);
  };
  tryLaunch();
}

async function pollCommands() {
  if (disposed || pollingCommands || !hostApi || typeof hostApi.dispatch !== "function") return;
  if (document.hidden) return;
  pollingCommands = true;
  try {
    const res = await hostApi.dispatch("plugin.call", { method: "pollCommands", args: {} });
    const commands = Array.isArray(res?.commands) ? res.commands : [];
    for (const cmd of commands) {
      if (cmd && typeof cmd === "object" && cmd.type === "openFileManager") {
        openFileManagerTab();
      }
    }
  } catch {
    // 主进程暂不可用时静默，下次轮询重试
  } finally {
    pollingCommands = false;
  }
}

export async function onLoad(api) {
  hostApi = api || null;
  disposed = false;
  document.documentElement?.setAttribute(READY_ATTR, "1");

  onOpenEvent = (ev) => {
    const detail = ev?.detail;
    const path = typeof detail === "string" ? detail : detail && typeof detail === "object" ? detail.path : "";
    requestOpenPreview(typeof path === "string" ? path : "");
  };
  window.addEventListener(OPEN_EVENT, onOpenEvent);

  onVisibility = () => {
    if (!document.hidden) void pollCommands();
  };
  document.addEventListener("visibilitychange", onVisibility);

  pollTimer = setInterval(() => void pollCommands(), POLL_MS);
  void pollCommands();
}

export async function onUnload() {
  disposed = true;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (onOpenEvent) {
    window.removeEventListener(OPEN_EVENT, onOpenEvent);
    onOpenEvent = null;
  }
  if (onVisibility) {
    document.removeEventListener("visibilitychange", onVisibility);
    onVisibility = null;
  }
  document.documentElement?.removeAttribute(READY_ATTR);
  hostApi = null;
  pollingCommands = false;
}
