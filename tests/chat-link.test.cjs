const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const main = require("../main.js");

test("document link parser recognizes only supported local document paths", async () => {
  const { parseDocumentHref } = await import("../renderer/preview.mjs");
  assert.equal(parseDocumentHref("preview-test-files/02-季度报告.docx"), "preview-test-files/02-季度报告.docx");
  const windows = "D:\\project2026\\18_pi插件\\preview-test-files\\02-季度报告.docx";
  assert.equal(parseDocumentHref(encodeURIComponent(windows)), windows.replace(/\\/g, "/"));
  assert.equal(parseDocumentHref("file:///D:/project2026/Example%20Report.docx"), "D:/project2026/Example Report.docx");
  for (const bad of ["https://example.com/a.docx", "javascript:evil.pdf", "//host/a.docx",
    "\\\\host\\a.docx", "../x.docx", "a/../x.pdf", "x.docx#frag", "x.pdf?query",
    "renderer/source.js", "README.md", "file://server/a.docx", "bad%00.pdf"]) {
    assert.equal(parseDocumentHref(bad), null, bad);
  }
});

test("chat preview validates the selected local workspace and opens the original session", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "pi-doc-link-regression-"));
  t.after(async () => {
    const p = path.resolve(temp), base = path.resolve(os.tmpdir());
    assert(p.startsWith(base + path.sep + "pi-doc-link-regression-"));
    await fs.rm(p, { recursive: true, force: true });
    delete globalThis.pi;
  });
  const root = path.join(temp, "workspace");
  const outside = path.join(temp, "outside");
  await fs.mkdir(root);
  await fs.mkdir(outside);
  const filename = "季度报告.docx";
  await fs.writeFile(path.join(root, filename), "test");
  await fs.writeFile(path.join(outside, filename), "outside");
  let ws = { path: root, remote: false };
  const revealed = [];
  globalThis.pi = {
    workspace: { get: async () => ws },
    fs: { stat: async p => {
      assert(!path.isAbsolute(p));
      const st = await fs.stat(path.join(root, p));
      return { size: st.size };
    }},
    ui: { revealView: async input => { revealed.push(input); }}
  };
  const open = p => main.onRendererCall("openPreview", { source: "chat-link", path: p, sessionId: "s1" });
  assert.deepEqual(await open(filename), { ok: true, path: filename });
  assert.equal(revealed[0].sessionId, "s1");
  assert.equal(revealed[0].viewId, "document-preview");
  assert.deepEqual(await open(path.join(root, filename)), { ok: true, path: filename });
  assert.deepEqual(await open(path.join(outside, filename)), { ok: false });
  assert.deepEqual(await open("../outside/" + filename), { ok: false });
  assert.deepEqual(await open("not-found.docx"), { ok: false });
  assert.deepEqual(await open("https://example.com/a.docx"), { ok: false });
  assert.deepEqual(await open("a.exe"), { ok: false });
  // Directory junction/symlink into an existing outside directory must not resolve.
  const link = path.join(root, "link");
  try {
    await fs.symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
    assert.deepEqual(await open("link/" + filename), { ok: false });
  } catch (err) {
    if (!["EPERM", "EACCES", "ENOSYS"].includes(err.code)) throw err;
  }
  ws = { path: root, remote: true };
  assert.deepEqual(await open(filename), { ok: false });
  assert.equal(revealed.length, 2);
});
