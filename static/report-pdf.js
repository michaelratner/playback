import {createPlaybackPdfCanvas} from "./pdf-download.js";
import {drawShareCard} from "./share-card.js";

// Also embedded verbatim in the downloadable viewer. Keep its layout helpers inside.
export async function renderReportPdf(article, addPage, options = {}) {
  const W = 612, H = 792, margin = 32, bottom = H - 44, width = W - 2 * margin;
  const wrapped = options.format === "wrapped" || article.classList.contains("wrapped-format");
  const theme = wrapped
    ? {paper:"#16131b", panel:"#26212d", ink:"#fcf8ff", soft:"#cdc6d3", line:"#443d4b", accent:"#d2fc5c", second:"#ba9bfa", selected:"#37334a"}
    : {paper:"#fffdfa", panel:"#f4efeb", ink:"#201c20", soft:"#625b63", line:"#e2dadb", accent:"#9e3519", second:"#a63672", selected:"#f9e5df"};
  const family = 'system-ui, -apple-system, "Helvetica Neue", sans-serif';
  const $ = (el, selector) => el?.querySelector(selector);
  const content = (el, selector) => $(el, selector)?.textContent.trim() || "";
  const viewer = options.viewer || content(article, ".wrapped-cover-copy h2,.replay-heading p");
  const brand = options.brand || content(article, ".wrapped-brand,.replay-heading h2") || options.title || "Playback";
  const period = options.period || content(article, ".wrapped-period,.replay-cover-copy p");
  const pause = () => new Promise(resolve => setTimeout(resolve, 0));
  let canvas, ctx, y, page = 0;
  let headings = [];

  function font(size, weight = 400) {
    ctx.font = weight + " " + size + "px " + family;
    ctx.textBaseline = "top";
  }
  function rounded(x, top, w, h, radius, fill) {
    if (w <= 0 || h <= 0) return;
    ctx.beginPath();
    ctx.roundRect(x, top, w, h, Math.min(radius, w / 2, h / 2));
    ctx.fillStyle = fill;
    ctx.fill();
  }
  function gradient(x, top, w, h, ...colors) {
    const g = ctx.createLinearGradient(x, top, x + w, top + h);
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
    return g;
  }
  function lines(value, allowed, size, weight = 400) {
    font(size, weight);
    const result = [];
    for (const paragraph of String(value ?? "").split(/\n/)) {
      let current = "";
      for (const word of paragraph.trim().split(/\s+/).filter(Boolean)) {
        const candidate = current ? current + " " + word : word;
        if (ctx.measureText(candidate).width <= allowed) { current = candidate; continue; }
        if (current) result.push(current);
        current = "";
        for (const char of word) {
          if (current && ctx.measureText(current + char).width > allowed) {
            result.push(current);
            current = "";
          }
          current += char;
        }
      }
      if (current) result.push(current);
    }
    return result;
  }
  function write(values, x, top, size, gap, weight = 400, color = theme.ink) {
    font(size, weight);
    ctx.fillStyle = color;
    for (const value of values) {
      ctx.fillText(value, x, top);
      top += gap;
    }
    return top;
  }
  function rule(x, top, w) {
    ctx.fillStyle = theme.line;
    ctx.fillRect(x, top, w, 0.7);
  }
  function startPage() {
    canvas = createPlaybackPdfCanvas(W * 2, H * 2);
    ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    ctx.fillStyle = theme.paper;
    ctx.fillRect(0, 0, W, H);
    y = margin;
    page++;
  }
  function finishPage() {
    rule(margin, H - 29, width);
    write(lines(brand, width - 66, 8, 650).slice(0, 1), margin, H - 23, 8, 10, 650, theme.soft);
    const number = String(page);
    font(8, 650);
    write([number], W - margin - ctx.measureText(number).width, H - 23, 8, 10, 650, theme.soft);
    addPage(canvas, W, H);
    // Release the backing store now, especially on iOS where canvas memory is limited.
    canvas.width = canvas.height = 1;
  }
  async function nextPage() {
    finishPage();
    await pause();
    startPage();
  }
  function heading(title, sub = false) {
    if (!title) return;
    const size = sub ? 13 : 19, gap = size * 1.22;
    const words = lines(title, width, size, 740);
    headings.push({words, size, gap, height:words.length * gap + (sub ? 9 : 12)});
  }
  // Delay headings until there's room for the first row/card beneath them.
  async function space(h) {
    const extra = headings.reduce((n, item) => n + item.height, 0);
    if (y > margin && y + extra + h > bottom) await nextPage();
    for (const item of headings) {
      write(item.words, margin, y, item.size, item.gap, 740);
      y += item.height;
    }
    headings = [];
  }
  async function paragraph(value, {size=10, color=theme.soft, weight=400, indent=0, bullet=false} = {}) {
    const list = lines(value, width - indent, size, weight);
    if (!list.length) return;
    const height = size * 1.45;
    await space(Math.min(2, list.length) * height);
    for (let i = 0; i < list.length; i++) {
      if (y + height > bottom) await nextPage();
      if (i === 0 && bullet) rounded(margin, y + 3.5, 5, 5, 2.5, theme.accent);
      write([list[i]], margin + indent, y, size, height, weight, color);
      y += height;
    }
    y += 5;
  }
  function visibleText(node) {
    if (node.nodeType === 3) return node.nodeValue || "";
    if (node.nodeType !== 1 || node.matches("[hidden],[aria-hidden=true],svg,script,style,.request-field-label")) return "";
    if (node.matches("input[type=checkbox]")) return node.checked ? "Marked" : "Unmarked";
    const text = Array.from(node.childNodes, visibleText).join("");
    return /^(BR|SMALL|P|DIV|BUTTON|STRONG|B|SPAN)$/.test(node.tagName) ? " " + text + " " : text;
  }
  const label = el => visibleText(el).replace(/\s+/g, " ").trim();
  const css = options.posterCss || "";
  const posterStyles = new Map();
  if (typeof css === "string") {
    for (const match of css.matchAll(/(--poster-[\w-]+)\s*:\s*(url\([^)]*\))/g)) posterStyles.set(match[1], match[2]);
  }
  async function artwork(card) {
    const el = $(card, ".recap-poster-image");
    if (!el) return null;
    const variable = el.style.backgroundImage.match(/var\(\s*(--[\w-]+)/)?.[1];
    const bg = (variable && posterStyles.get(variable)) || getComputedStyle(el).backgroundImage;
    const match = /^url\(\s*['"]?(.+?)['"]?\s*\)$/i.exec(bg);
    if (!match) return null;
    const src = match[1];
    const controller = new AbortController();
    let timer;
    try {
      // Never request a remote poster from a recipient's PDF export. The admin's
      // explicit artwork lookup can already have embedded the image as a data URL.
      const load = async () => {
        let url = src;
        if (!/^data:image\/(?:jpeg|png|gif|webp|avif);base64,/i.test(src)) {
          const u = new URL(src, document.baseURI);
          if (!/^https?:$/.test(u.protocol) || u.origin !== location.origin || !u.pathname.endsWith("/api/poster")) return null;
          const response = await fetch(u, {signal:controller.signal, redirect:"error", credentials:"same-origin"});
          if (!response.ok || !/^image\/(jpeg|png|webp|gif|avif)\b/i.test(response.headers.get("Content-Type") || "")) return null;
          // The live dashboard's image policy allows data: and same-origin URLs.
          const blob = await response.blob();
          url = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = reject;
            reader.onload = () => resolve(reader.result);
            reader.readAsDataURL(blob);
          });
        }
        const image = new Image();
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = reject;
          image.src = url;
        });
        return image.naturalWidth && image.naturalHeight ? image : null;
      };
      return await Promise.race([load(), new Promise(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(null); }, 6000);
      })]);
    } catch { return null; }
    finally { clearTimeout(timer); }
  }
  function crop(image, x, top, w, h) {
    const scale = Math.max(w/image.naturalWidth, h/image.naturalHeight);
    const sw = w/scale, sh = h/scale;
    ctx.drawImage(image, (image.naturalWidth-sw)/2, (image.naturalHeight-sh)/2, sw, sh, x, top, w, h);
  }
  async function cover(el) {
    const storage = el.matches(".report-cover");
    const title = storage ? content(el, "h2") : viewer;
    const overline = storage ? content(el, ".eyebrow") : brand;
    const date = storage ? content(el, "p") : period;
    const duration = storage ? "" : content(article, "[data-cover-time]");
    const stack = [...el.querySelectorAll(".wrapped-poster-stack li")].slice(0, 3);
    const imgs = await Promise.all(stack.map(artwork));
    const withArt = imgs.some(Boolean);
    const tw = width - (withArt ? 164 : 46);
    const over = lines(overline, tw, 12, 650), who = lines(title, tw, 30, 770);
    const dates = lines(date, tw, 11), time = lines(duration, tw, 19, 720);
    const h = Math.max(145, 49 + over.length*16 + who.length*35 + dates.length*15 + time.length*24);
    await space(h);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(margin, y, width, h, 14);
    ctx.clip();
    ctx.fillStyle = wrapped ? "#24142d" : "#792849";
    ctx.fillRect(margin, y, width, h);
    ctx.fillStyle = wrapped ? gradient(margin,y,width,h,"#130f20","#43276c","#8b579d") :
      gradient(margin,y,width,h,"#53224f","#a62656","#df641a");
    ctx.fillRect(margin, y, width, h);
    ctx.save();
    ctx.translate(W-margin-18, y+h/2);
    ctx.rotate(-0.39);
    for (let i=0; i<4; i++) {
      ctx.strokeStyle = wrapped ? ["#a0cd49","#bd8af0","#dbb7ff","#dbf0ac"][i] : ["#ffbf71","#ff8468","#fca7b5","#ffded4"][i];
      ctx.lineWidth = 9;
      ctx.beginPath(); ctx.ellipse(0, 0, 38+i*18, h*.9+i*10, 0, 0, Math.PI*2); ctx.stroke();
    }
    ctx.restore();
    if (withArt) {
      imgs.forEach((img,i) => {
        if (!img) return;
        ctx.save();
        ctx.translate(W-margin-66-i*12, y+h/2+i*3);
        ctx.rotate((i-1)*0.10);
        crop(img, -34, -51, 68, 102);
        ctx.restore();
      });
    }
    ctx.fillStyle = gradient(margin,y,tw,0,"rgba(20,6,28,.7)","rgba(20,6,28,.18)");
    ctx.fillRect(margin,y,tw+12,h);
    let top = write(over, margin+19,y+17,12,16,650,"#f8dce4")+5;
    top = write(who,margin+19,top,30,35,770,wrapped?"#dcff78":"#ffffff")+4;
    top = write(dates,margin+19,top,11,15,400,"#fff6f5")+7;
    write(time,margin+19,top,19,24,720,"#ffffff");
    ctx.restore();
    y += h + 18;
  }
  async function shelf(el) {
    const all = [...el.children], n = 3, gap = 9, cw = (width-(n-1)*gap)/n;
    for (let start = 0; start < all.length; start += n) {
      const cards = await Promise.all(all.slice(start,start+n).map(async (item,index) => ({
        title:lines(content(item,".replay-poster-caption strong"),cw-18,12,760),
        detail:lines(content(item,".replay-poster-caption small"),cw-18,9,500),
        rank:content(item,".replay-place") || String(start+index+1),
        hue:parseFloat(item.style.getPropertyValue("--poster-hue")) || 0,
        image:await artwork(item)
      })));
      const h = 112 + Math.max(...cards.map(card => card.title.length*15+card.detail.length*12));
      await space(h);
      cards.forEach((card,index) => {
        const x = margin + index*(cw+gap);
        ctx.save();
        ctx.beginPath(); ctx.roundRect(x,y,cw,h,8); ctx.clip();
        ctx.fillStyle = gradient(x,y,cw,h,"hsl("+card.hue+" 50% 46%)","hsl("+card.hue+" 40% 18%)");
        ctx.fillRect(x,y,cw,h);
        if (card.image) crop(card.image,x,y,cw,h);
        const scrim = ctx.createLinearGradient(x,y,x,y+h);
        scrim.addColorStop(0,"rgba(0,0,0,.20)"); scrim.addColorStop(.36,"rgba(0,0,0,.04)"); scrim.addColorStop(.72,"rgba(0,0,0,.76)"); scrim.addColorStop(1,"rgba(0,0,0,.96)");
        ctx.fillStyle=scrim; ctx.fillRect(x,y,cw,h);
        write([card.rank],x+9,y+5,24,27,800,"#fff");
        const top = y+h-9-card.detail.length*12-card.title.length*15;
        write(card.title,x+9,top,12,15,760,"#fff");
        write(card.detail,x+9,top+card.title.length*15+1,9,12,500,"#faf7fa");
        ctx.restore();
      });
      y += h + gap;
    }
    y += 5;
  }
  function trophy(x, top, color) {
    ctx.save();
    ctx.translate(x, top); ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(2,2); ctx.lineTo(10,2); ctx.quadraticCurveTo(10,8,6,8);
    ctx.quadraticCurveTo(2,8,2,2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(2,3); ctx.quadraticCurveTo(-2,2,1,6); ctx.lineTo(4,7);
    ctx.moveTo(10,3); ctx.quadraticCurveTo(14,2,11,6); ctx.lineTo(8,7);
    ctx.moveTo(6,8); ctx.lineTo(6,11); ctx.moveTo(3,11); ctx.lineTo(9,11); ctx.stroke();
    ctx.restore();
  }
  function icon(svg,x,top,tint) {
    rounded(x,top,22,22,6,tint);
    if (!svg) return;
    ctx.save();
    ctx.translate(x+4,top+4); ctx.scale(14/24,14/24);
    ctx.strokeStyle="#33283d"; ctx.lineWidth=1.85; ctx.lineJoin=ctx.lineCap="round";
    for (const shape of svg.children) {
      const num = name => Number(shape.getAttribute(name));
      ctx.beginPath();
      if (shape.localName === "path") ctx.stroke(new Path2D(shape.getAttribute("d")));
      else if (shape.localName === "rect") {
        ctx.roundRect(num("x"),num("y"),num("width"),num("height"),num("rx")); ctx.stroke();
      } else if (shape.localName === "circle") {
        ctx.arc(num("cx"),num("cy"),num("r"),0,Math.PI*2); ctx.stroke();
      }
    }
    ctx.restore();
  }
  async function metrics(el) {
    const cards = [...el.querySelectorAll(".metric")], n=3, gap=8, cw=(width-(n-1)*gap)/n;
    const colors=["#a9d8f5","#fae1a4","#dcc9fa","#b0e5ce","#f9c8dd","#edd6a1"];
    for (let start=0; start<cards.length; start+=n) {
      const row=cards.slice(start,start+n).map(card => {
        const rank=$(card,".metric-rank"), hasCup=!!$(rank,".rank-cup");
        const rankLines=lines(rank?.textContent.trim(),cw-50-(hasCup?15:0),8,650);
        const name=lines(content(card,".metric-name"),cw-20,10,650);
        const value=lines(content(card,".metric-value"),cw-20,18,750);
        const details=[...card.querySelectorAll(".metric-line")].map(detail => {
          const val=content(detail,"b"), name=content(detail,"span");
          return lines(name+"   "+val,cw-20,9,500);
        });
        const topSpace=Math.max(22,rankLines.length*10)+8;
        return {svg:$(card,"svg"),rankLines,hasCup,place:rank?.dataset.place,name,value,details,topSpace,
          h:24+topSpace+name.length*13+value.length*21+details.reduce((sum,d)=>sum+d.length*12,0)};
      });
      const h=Math.max(...row.map(c=>c.h));
      await space(h);
      row.forEach((card,index)=>{
        const x=margin+index*(cw+gap), top=y+10;
        rounded(x,y,cw,h,9,theme.panel);
        icon(card.svg,x+10,top,colors[(start+index)%colors.length]);
        if (card.hasCup) trophy(x+39,top+4,wrapped?"#ffdc8b":"#8b5d0d");
        write(card.rankLines,x+39+(card.hasCup?15:0),top+4,8,10,650,theme.soft);
        let pos=write(card.name,x+10,top+card.topSpace,10,13,650,theme.soft);
        pos=write(card.value,x+10,pos,18,21,750)+3;
        card.details.forEach(detail=>{pos=write(detail,x+10,pos,9,12,500);});
      });
      y+=h+gap;
    }
    y+=6;
  }
  function bar(track) {
    const fill=track?.firstElementChild;
    const fraction=Math.min(1,Math.max(0,(parseFloat(fill?.style.width)||0)/100));
    rounded(margin,y,width,5,2.5,theme.line);
    let color=fill ? getComputedStyle(fill).backgroundColor : "";
    if (!color || color==="rgba(0, 0, 0, 0)" || color==="transparent") color=fill?.classList.contains("bar-1") ? theme.second : wrapped ? theme.accent : "#ed672b";
    rounded(margin,y,width*fraction,5,2.5,color);
    y+=12;
  }
  async function comparison(el) {
    heading(content(el,"h3"),true);
    for (const row of el.querySelectorAll(".bar-label")) {
      const names=lines(content(row,"span"),width*.67,10,520);
      const values=lines(content(row,"strong"),width*.30,10,700);
      const h=Math.max(names.length,values.length)*13;
      await space(h+16);
      write(names,margin,y,10,13,520);
      values.forEach((v,i)=>{
        font(10,700);
        write([v],W-margin-ctx.measureText(v).width,y+i*13,10,13,700);
      });
      y+=h+3;
      bar(row.nextElementSibling);
    }
    y+=5;
  }
  async function ranking(el) {
    const leaderboard=el.matches(".leaderboard");
    if (leaderboard) {
      heading(content(el,"h3"),true);
      const badge=content(el,".my-rank");
      if (badge) await paragraph(badge,{weight:700,color:theme.accent});
    }
    const items=el.querySelectorAll("li");
    if (!items.length) return paragraph(content(el,".empty"));
    for (const item of items) {
      const [place,name,value]=[...item.children].map(child=>child.textContent.trim());
      const cup=!!$(item,".rank-cup"), mine=item.classList.contains("my-rank-row");
      const n=lines(name,width*.50,10,mine?750:600), v=lines(value,width*.31,10,650);
      const h=10+Math.max(n.length,v.length,1)*13;
      await space(h);
      if (mine) rounded(margin,y,width,h,5,theme.selected);
      const tint=wrapped?"#ffdd89":"#7a5315";
      if (cup) trophy(margin+4,y+5,tint);
      write([place||""],margin+(cup?21:5),y+5,9,12,680,cup?tint:theme.soft);
      write(n,margin+51,y+5,10,13,mine?750:600);
      v.forEach((line,i)=>{
        font(10,650);
        write([line],W-margin-6-ctx.measureText(line).width,y+5+i*13,10,13,650);
      });
      y+=h;
      rule(margin,y,width);
    }
    y+=12;
  }
  async function table(el) {
    const caption=el.caption?.textContent.trim();
    if (caption) heading(caption,true);
    const headers=[...(el.tHead?.rows[0]?.cells || [])].map(label);
    const body=el.tBodies;
    const cols=el.rows[0]?.cells.length || 0;
    if (!cols) return;
    let ratios=Array(cols).fill(1/cols);
    if (el.matches(".episode-table") && cols===4) ratios=[.45,.14,.15,.26];
    if (el.matches(".request-table") && cols===4) ratios=[.36,.18,.32,.14];
    if (el.matches(".selection-table") && cols===3) ratios=[.14,.70,.16];
    const left=ratios.map((_,i)=>margin+width*ratios.slice(0,i).reduce((a,b)=>a+b,0));
    const headLines=headers.map((v,i)=>lines(v,width*ratios[i]-12,9,700));
    const hh=headLines.length ? Math.max(1,...headLines.map(h=>h.length))*12+10 : 0;
    function tableHeader() {
      if (!hh) return;
      rounded(margin,y,width,hh,4,theme.panel);
      headLines.forEach((words,i)=>write(words,left[i]+6,y+5,9,12,700,theme.soft));
      y+=hh;
    }
    await space(hh+30);
    tableHeader();
    for (const tbody of body) for (const row of tbody.rows) {
      const cells=[...row.cells].slice(0,cols).map((cell,i)=>{
        const body=label(cell), bold=i===0 || (i===1 && el.matches(".selection-table"));
        const w=bold?650:460;
        const watched=cell.querySelector(".watch-status") && /^Watched\b/.test(body);
        return {v:lines(body,width*ratios[i]-12,9.4,w),w,color:watched?(wrapped?"#9bdcae":"#19673c"):theme.ink};
      });
      const len=Math.max(1,...cells.map(cell=>cell.v.length)), lineH=13;
      const freshRoom=bottom-margin-hh;
      const h=len*lineH+10;
      if (y+h>bottom && h<=freshRoom) { await nextPage(); tableHeader(); }
      for (let offset=0; offset<len;) {
        if (bottom-y<lineH+10) { await nextPage(); tableHeader(); }
        const count=Math.min(len-offset, Math.max(1,Math.floor((bottom-y-10)/lineH)));
        cells.forEach((cell,i)=>write(cell.v.slice(offset,offset+count),left[i]+6,y+5,9.4,lineH,cell.w,cell.color));
        y+=count*lineH+10;
        rule(margin,y,width);
        offset+=count;
      }
    }
    y+=12;
  }
  async function card(el) {
    const data=JSON.parse(el.getAttribute("data-card"));
    const bitmap=createPlaybackPdfCanvas(1080,1440);
    drawShareCard(bitmap,data);
    const h=Math.min(565,bottom-margin-60);
    const w=h*bitmap.width/bitmap.height;
    await space(h);
    ctx.drawImage(bitmap,margin+(width-w)/2,y,w,h);
    bitmap.width=bitmap.height=1;
    y+=h+10;
  }
  async function render(el) {
    if (el.matches("[hidden],script,style,nav,dialog,template,noscript,.recap-end-actions,.request-order,.replay-contents,.replay-cover,.wrapped-preview,.replay-preview")) return;
    if (el.matches(".wrapped-cover,.replay-heading,.report-cover")) return cover(el);
    if (el.matches(".replay-shelf")) return shelf(el);
    if (el.matches(".metrics")) return metrics(el);
    if (el.matches(".comparison-metric")) return comparison(el);
    if (el.matches(".leaderboard,ol.rank")) return ranking(el);
    if (el.matches("table")) return table(el);
    if (el.matches("playback-share-card")) return card(el);
    if (el.matches(".bar-track")) { await space(12); bar(el); return; }
    if (el.matches("h1,h2,h3,h4")) {
      heading(label(el),el.matches("h4") || !!el.closest(".replay-popular .comparison-grid,.storage-summary"));
      return;
    }
    if (el.matches("ul,ol")) {
      for (const item of el.children) await paragraph(label(item),{indent:12,bullet:true,color:theme.ink});
      y+=6;
      return;
    }
    if (el.matches("p,small")) return paragraph(label(el),{size:el.matches("small")?8.5:10});
    if (el.matches("button,input,select,label,a,summary,details,footer:not(.storage-summary)")) return;
    if (el.children.length) {
      for (const child of el.children) await render(child);
      if (el.matches(".recap-section,.storage-summary")) y+=6;
    } else if (label(el)) await paragraph(label(el));
  }
  startPage();
  for (const child of article.children) await render(child);
  if (headings.length) await space(0);
  finishPage();
}
