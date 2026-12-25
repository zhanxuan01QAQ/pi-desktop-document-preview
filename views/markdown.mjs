import { marked } from "./vendor/marked.mjs";

// Parse with Marked's lexer and construct only a fixed DOM vocabulary.
// Never pass parser HTML, raw document markup or an unchecked URL to the DOM.
const node = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
function entities(text) {
  // A textarea decodes named entities. Literal angle brackets are escaped first;
  // no document-supplied tag can ever become either live or detached markup.
  const e = document.createElement("textarea");
  e.innerHTML = String(text ?? "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return e.value;
}
const slug = text => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu,"").replace(/\s+/g,"-");
export function createMarkdownView(text, info, hooks) {
  const outer = node("div","pv-md-layout");
  const bar = node("div","pv-md-bar");
  const scroll = node("div","pv-md-scroll");
  const page = node("article","pv-md-page");
  const source = node("pre","pv-md-source",text);
  source.hidden = true;
  const previewBtn = node("button","pv-md-mode","预览");
  const sourceBtn = node("button","pv-md-mode","源码");
  const outlineBtn = node("button","pv-md-mode","目录");
  for (const b of [previewBtn,sourceBtn,outlineBtn]) b.type = "button";
  const toc = node("nav","pv-md-toc"); toc.hidden = true;
  const heads = [], images = [], counts = new Map();
  const data = { outer, scroll, page, mode:"preview", setMode };
  function setMode(mode) {
    data.mode = mode === "source" ? "source" : "preview";
    page.hidden = data.mode === "source";
    source.hidden = !page.hidden;
    previewBtn.dataset.active = String(!page.hidden);
    sourceBtn.dataset.active = String(page.hidden);
    outlineBtn.hidden = page.hidden || heads.length < 3;
    if (page.hidden) toc.hidden = true;
  }
  previewBtn.onclick = () => setMode("preview");
  sourceBtn.onclick = () => setMode("source");
  outlineBtn.onclick = () => { toc.hidden = !toc.hidden; outlineBtn.setAttribute("aria-expanded", String(!toc.hidden)); };
  bar.append(previewBtn,sourceBtn,outlineBtn);
  outer.append(bar,toc,scroll);
  scroll.append(page,source);
  function append(parent,tokens,depth=0) {
    if (depth > 32 || !tokens) return;
    for (const t of tokens) {
      if (!t || t.type === "space") continue;
      let n;
      const children = () => append(n,t.tokens,depth+1);
      switch (t.type) {
        case "heading": {
          const level = Math.max(1,Math.min(6,Number(t.depth)||1));
          n=node("h"+level); children();
          const base = slug(n.textContent)||"heading", idx = counts.get(base)||0;
          counts.set(base,idx+1); n.id = idx ? base+"-"+idx : base;
          heads.push({n,level}); break;
        }
        case "paragraph": n=node("p"); children(); break;
        case "blockquote": n=node("blockquote"); children(); break;
        case "strong": n=node("strong"); children(); break;
        case "em": n=node("em"); children(); break;
        case "del": n=node("s"); children(); break;
        case "codespan": n=node("code","",entities(t.text)); break;
        case "code": {
          n=node("div","pv-md-code");
          const lang=String(t.lang||"").trim().split(/\s/)[0];
          if(lang) n.append(node("div","pv-md-code-lang",lang.slice(0,40)));
          const pre=node("pre"); pre.append(node("code","",t.text||"")); n.append(pre); break;
        }
        case "hr": n=node("hr"); break;
        case "br": n=node("br"); break;
        case "list": {
          n=node(t.ordered?"ol":"ul");
          if(t.ordered && Number.isSafeInteger(Number(t.start))) n.start=Number(t.start);
          for(const item of t.items||[]) {
            const li=node("li");
            if(item.task){const box=node("input");box.type="checkbox";box.checked=!!item.checked;box.disabled=true;li.append(box);}
            append(li,item.tokens,depth+1); n.append(li);
          } break;
        }
        case "table": {
          n=node("div","pv-md-table");const table=node("table"),head=node("thead"),body=node("tbody");
          const row=(cells,tag)=>{const tr=node("tr");for(const c of cells||[]){const cell=node(tag);if(["left","right","center"].includes(c.align))cell.style.textAlign=c.align;append(cell,c.tokens,depth+1);tr.append(cell);}return tr;};
          head.append(row(t.header,"th"));for(const r of t.rows||[])body.append(row(r,"td"));table.append(head,body);n.append(table);break;
        }
        case "link": {
          const ref=String(t.href||""); const local = ref.startsWith("#") || (!/^(?:[a-z][a-z0-9+.-]*:|[\\/]|~|@)/i.test(ref) && !/[?#]/.test(ref));
          n=node(local?"button":"span",local?"pv-md-link":"pv-md-external");
          n.title=ref;children();
          if(local){n.type="button";n.onclick=async()=>{if(!hooks.active())return;if(ref.startsWith("#")){let key=ref.slice(1);try{key=decodeURIComponent(key)}catch{};const h=heads.find(x=>x.n.id===key||x.n.id===slug(key));h?.n.scrollIntoView({block:"start"});return;}await hooks.openLink(ref);};}
          break;
        }
        case "image": {
          n=node("span","pv-md-image-placeholder","[图片: "+entities(t.text||t.href)+"]");
          const ref=String(t.href||"");
          if (images.length < 12 && !/^(?:[a-z][a-z0-9+.-]*:|[\\/]|~|@)/i.test(ref) && !/[?#]/.test(ref)) images.push({n,ref,alt:entities(t.text)});
          break;
        }
        case "html": n=node("span","pv-md-raw",t.raw||t.text); break;
        case "text": case "escape":
          if(t.tokens?.length){append(parent,t.tokens,depth+1);continue;}
          n=document.createTextNode(entities(t.text)); break;
        default: n=document.createTextNode(t.text||"");
      }
      if(n) parent.append(n);
    }
  }
  try { append(page,marked.lexer(String(text),{gfm:true,breaks:false})); }
  catch { page.append(node("pre","",text)); }
  for(const h of heads) {
    const b=node("button","pv-md-toc-item",h.n.textContent);b.type="button";b.style.paddingInlineStart=(h.level-1)*11+"px";
    b.onclick=()=>{h.n.scrollIntoView({block:"start"});toc.hidden=true;outlineBtn.setAttribute("aria-expanded","false");};toc.append(b);
  }
  setMode("preview");
  // Sequential, bounded raster-only loads. Never set a remote URL or raw SVG.
  data.loadImages = async () => {
    for(const item of images) {
      if(!hooks.active()) return;
      try {
        const url=await hooks.image(item.ref);
        if(!hooks.active()) return;
        if(typeof url!=="string"||!/^data:image\/(?:png|jpeg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);base64,[a-zA-Z0-9+/=]+$/.test(url)) continue;
        const img=node("img","pv-md-image");img.alt=item.alt;img.loading="lazy";img.src=url;item.n.replaceWith(img);
      } catch {}
    }
  };
  return data;
}
