// Keep the visible page and its selectable text in the same coordinate system.
export function createPlaybackPdfCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const text = canvas.playbackPdfText = [];
  const fill = ctx.fillText.bind(ctx);
  ctx.fillText = (value, x, y, maxWidth) => {
    if (maxWidth === undefined) fill(value, x, y);
    else fill(value, x, y, maxWidth);
    const metrics = ctx.measureText(value);
    const size = Number(/([\d.]+)px/.exec(ctx.font)?.[1]) || 12;
    const length = Math.min(maxWidth ?? Infinity, metrics.width);
    if (!value || length <= 0) return;
    const rtl = ctx.direction === "rtl";
    if (ctx.textAlign === "center") x -= length / 2;
    if (ctx.textAlign === "right" || (ctx.textAlign === "end" && !rtl) || (ctx.textAlign === "start" && rtl)) x -= length;
    const baseline = metrics.alphabeticBaseline;
    if (Number.isFinite(baseline)) y -= baseline;
    else if (ctx.textBaseline === "top" || ctx.textBaseline === "hanging") y += size * 0.8;
    else if (ctx.textBaseline === "middle") y += size * 0.33;
    const m = ctx.getTransform();
    text.push({value:String(value), x:m.a*x + m.c*y + m.e, y:m.b*x + m.d*y + m.f,
      size:size*Math.hypot(m.c,m.d), width:length*Math.hypot(m.a,m.b)});
  };
  // A share card can also be painted into a page as a scaled canvas.
  const draw = ctx.drawImage.bind(ctx);
  ctx.drawImage = (image, ...args) => {
    draw(image, ...args);
    if (!image.playbackPdfText || (args.length !== 2 && args.length !== 4)) return;
    const [dx, dy, w=image.width, h=image.height] = args;
    const sx=w/image.width, sy=h/image.height, m=ctx.getTransform();
    for (const line of image.playbackPdfText) {
      const x=dx+sx*line.x, y=dy+sy*line.y;
      text.push({...line,x:m.a*x+m.c*y+m.e,y:m.b*x+m.d*y+m.f,
        size:line.size*sy*Math.hypot(m.c,m.d),width:line.width*sx*Math.hypot(m.a,m.b)});
    }
  };
  return canvas;
}

// All rendering happens in the current document, including inside offline HTML files.
export async function downloadPlaybackPdf(filename, render, button) {
  if (button?.getAttribute("aria-busy") === "true") return;
  const wasDisabled = button?.disabled;
  const children = button ? [...button.childNodes] : [];
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "Preparing PDF…";
  }
  const chunks = [], offsets = [0], pages = [];
  const utf8 = new TextEncoder();
  let length = 0, nextObject = 4;
  const unicodeGlyphs = new Map(), unicodeFonts = [];
  function append(value) {
    const bytes = typeof value === "string" ? utf8.encode(value) : value;
    length += bytes.byteLength;
    chunks.push(bytes);
  }
  function object(id, ...parts) {
    offsets[id] = length;
    append(id + " 0 obj\n");
    for (const part of parts) append(part);
    append("\nendobj\n");
  }
  function utf16Hex(value) {
    let hex = "";
    for (let i=0; i<value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4,"0");
    return hex;
  }
  const hexByte = byte => byte.toString(16).padStart(2,"0");
  function glyph(char) {
    const cp=char.codePointAt(0);
    if ((cp>=32 && cp<=126) || (cp>=160 && cp<=255)) return {font:"F1", byte:cp};
    const extra="€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ".indexOf(char);
    if (cp && extra>=0) return {font:"F1", byte:128+extra};
    if (!unicodeGlyphs.has(char)) {
      let font=unicodeFonts[unicodeFonts.length-1];
      // Use printable Courier codes of identical width. The ToUnicode CMap
      // carries the actual code points, including UTF-16 surrogate pairs.
      if (!font || font.chars.length===94) {
        font={name:"U"+(unicodeFonts.length+1),id:nextObject++,cmap:nextObject++,chars:[]};
        unicodeFonts.push(font);
      }
      unicodeGlyphs.set(char,{font:font.name,byte:33+font.chars.length,id:font.id});
      font.chars.push(char);
    }
    return unicodeGlyphs.get(char);
  }
  function saveUnicodeFont(font) {
    const pairs=font.chars.map((char,i)=>"<"+hexByte(i+33)+"> <"+utf16Hex(char)+">").join("\n");
    const cmap="/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"+
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n"+
      "/CMapName /Playback"+font.name+" def\n/CMapType 2 def\n"+
      "1 begincodespacerange\n<00> <FF>\nendcodespacerange\n"+
      font.chars.length+" beginbfchar\n"+pairs+"\nendbfchar\n"+
      "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
    object(font.cmap,"<< /Length "+cmap.length+" >>\nstream\n",cmap,"endstream");
    object(font.id,"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding /ToUnicode "+font.cmap+" 0 R >>");
  }
  function addPage(canvas, width, height) {
    if (![canvas.width,canvas.height,width,height].every(n => Number.isFinite(n) && n > 0)) throw Error("Invalid PDF page size.");
    const jpg = canvas.toDataURL("image/jpeg",0.92);
    if (!jpg.startsWith("data:image/jpeg;base64,")) throw Error("The browser could not render this PDF page.");
    const binary = atob(jpg.slice(jpg.indexOf(",")+1));
    const bytes = new Uint8Array(binary.length);
    for (let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const id = nextObject++, contentId = nextObject++, imageId = nextObject++;
    const fonts=new Map([["F1",3]]);
    let content = 'q '+width+' 0 0 '+height+' 0 0 cm /Art Do Q\n';
    const sx=width/canvas.width, sy=height/canvas.height;
    for (const line of canvas.playbackPdfText || []) {
      // ActualText preserves Unicode names and titles; the underlying symbols position selection.
      const size=(line.size*sy), x=line.x*sx, y=height-line.y*sy;
      const count=Array.from(line.value).length;
      if (!count || size<=0 || ![size,x,y,line.width].every(Number.isFinite)) continue;
      const scale=100*line.width*sx/(0.6*size*count);
      content += '/Span << /ActualText <FEFF'+utf16Hex(line.value)+'> >> BDC\nBT 3 Tr '+scale.toFixed(3)+' Tz 1 0 0 1 '+x.toFixed(3)+' '+y.toFixed(3)+' Tm ';
      let currentFont, codes="";
      for (const char of line.value) {
        const g=glyph(char);
        if (g.font!==currentFont) {
          if (codes) content+="<"+codes+"> Tj ";
          codes="";
          currentFont=g.font;
          if (g.id) fonts.set(g.font,g.id);
          content+="/"+g.font+" "+size.toFixed(3)+" Tf ";
        }
        codes+=hexByte(g.byte);
      }
      content+="<"+codes+"> Tj ET\nEMC\n";
    }
    const stream = utf8.encode(content);
    const fontResources=[...fonts].map(([name,ref])=>"/"+name+" "+ref+" 0 R").join(" ");
    object(id,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+width+' '+height+'] /Resources << /XObject << /Art '+imageId+' 0 R >> /Font << '+fontResources+' >> >> /Contents '+contentId+' 0 R >>');
    object(contentId,'<< /Length '+stream.length+' >>\nstream\n',stream,'endstream');
    object(imageId,'<< /Type /XObject /Subtype /Image /Width '+canvas.width+' /Height '+canvas.height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+bytes.length+' >>\nstream\n',bytes,'\nendstream');
    pages.push(id);
  }
  try {
    append("%PDF-1.4\n");
    append(new Uint8Array([37,226,227,207,211,10]));
    if (await render(addPage) === false) return;
    if (!pages.length) throw Error("There are no pages to download.");
    object(1,"<< /Type /Catalog /Pages 2 0 R >>");
    object(2,"<< /Type /Pages /Count "+pages.length+" /Kids ["+pages.map(n=>n+" 0 R").join(" ")+"] >>");
    object(3,"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
    for (const font of unicodeFonts) saveUnicodeFont(font);
    const xref = length;
    append("xref\n0 "+offsets.length+"\n0000000000 65535 f \n");
    for (const offset of offsets.slice(1)) append(String(offset).padStart(10,"0")+" 00000 n \n");
    append("trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n");
    const blob = new Blob(chunks,{type:"application/pdf"});
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = (String(filename || "Playback").replace(/\.pdf$/i,"").replace(/[^\p{L}\p{M}\p{N} ._()-]/gu,"_").trim().slice(0,180) || "Playback") + ".pdf";
    document.body.append(anchor);
    try { anchor.click(); }
    finally { anchor.remove(); setTimeout(()=>URL.revokeObjectURL(url),60000); }
    return blob;
  } finally {
    if (button) {
      button.disabled = wasDisabled;
      button.removeAttribute("aria-busy");
      button.replaceChildren(...children);
    }
  }
}
