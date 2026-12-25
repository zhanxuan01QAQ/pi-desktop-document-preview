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
  assert.equal(parseDocumentHref("docs/README.md"), "docs/README.md");
  assert.equal(parseDocumentHref("renderer/source.js"), "renderer/source.js");
  for (const bad of ["https://example.com/a.docx", "javascript:evil.pdf", "//host/a.docx",
    "\\\\host\\a.docx", "../x.docx", "a/../x.pdf", "x.docx#frag", "x.pdf?query",
    "installer.exe", "archive.zip", "file://server/a.docx", "bad%00.pdf"]) {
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
  await fs.writeFile(path.join(root, "README.md"), "# Heading");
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
  assert.deepEqual(await open("README.md"), { ok: true, path: "README.md" });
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
  assert.equal(revealed.length, 3);
});

test("directory tree and Markdown local asset APIs stay inside the workspace", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),"pi-md-tree-test-"));
  t.after(async()=>{assert(path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep+"pi-md-tree-test-"));await fs.rm(temp,{recursive:true,force:true});delete globalThis.pi;});
  const root=path.join(temp,"root"), outside=path.join(temp,"outside");await fs.mkdir(root);await fs.mkdir(outside);await fs.mkdir(path.join(root,"docs"));
  await fs.writeFile(path.join(root,"docs","README.md"),"# Test");
  await fs.writeFile(path.join(root,"report.pdf"),"pdf");
  await fs.writeFile(path.join(root,"image.png"),"png");
  await fs.writeFile(path.join(root,"binary.zip"),"zip");
  await fs.writeFile(path.join(outside,"escape.png"),"outside");
  let remote=false;const listCalls=[],readCalls=[],revealed=[];
  globalThis.pi={
    workspace:{get:async()=>({path:root,remote})},
    ui:{revealView:async args=>revealed.push(args)},
    fs:{
      stat:async rel=>({size:(await fs.stat(path.join(root,rel))).size}),
      list:async(rel,opts)=>{assert.equal(opts.workspacePath,root);listCalls.push(rel);let rows=await fs.readdir(path.join(root,rel),{withFileTypes:true});return rows.map(e=>({name:e.name,path:[rel,e.name].filter(Boolean).join("/"),isDirectory:e.isDirectory()}));},
      readRange:async(rel,offset,len)=>{readCalls.push(rel);const bytes=await fs.readFile(path.join(root,rel));return {bytes:bytes.subarray(offset,offset+len),totalSize:bytes.length}},
    }
  };
  const invoke=(method,args)=>main.onPanelInvoke("ovsPreview."+method,args);
  let tree=await invoke("listDirectory",{path:""});
  assert(tree.files.some(f=>f.path==="docs"&&f.directory));assert(tree.files.some(f=>f.path==="binary.zip"&&f.kind==="unsupported"));
  assert.deepEqual(listCalls,[""]);
  assert.equal((await invoke("listDirectory",{path:"docs"})).files[0].kind,"markdown");
  assert.deepEqual(listCalls,["","docs"]);
  assert.deepEqual(await invoke("markdownLink",{path:"docs/README.md",ref:"../report.pdf"}),{path:"report.pdf"});
  assert.equal((await invoke("markdownImage",{path:"docs/README.md",ref:"../image.png"})).dataUrl,"data:image/png;base64,cG5n");
  for(const ref of ["https://example.org/a.png","//server/a.png","../../outside/escape.png","../%2e%2e/outside/escape.png","../report.pdf","../evil.svg","javascript:evil.png"]){
    await assert.rejects(invoke("markdownImage",{path:"docs/README.md",ref}));
  }
  try{
    await fs.symlink(outside,path.join(root,"link"),process.platform==="win32"?"junction":"dir");
    await assert.rejects(invoke("listDirectory",{path:"link"}));
    await assert.rejects(invoke("markdownImage",{path:"docs/README.md",ref:"../link/escape.png"}));
  }catch(e){if(!["EPERM","EACCES","ENOSYS"].includes(e.code))throw e;}
  await assert.rejects(invoke("listDirectory",{path:"../outside"}));
  assert.deepEqual(readCalls,["image.png"]);
  await main.onRendererCall("openPreview",{});
  assert.equal(revealed.at(-1).location,"__pi_document_tree__");
  remote=true;await assert.rejects(invoke("listDirectory",{path:""}));
});
