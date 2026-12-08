// Serialized into standalone viewer files. Keep the renderer and its drawing helpers together.
export function drawShareCard(canvas, card) {
  canvas.width = 1080;
  canvas.height = 1440;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser could not draw the recap image.");
  const replay = card.format === "replay";
  const background = replay ? "#fffbf5" : "#141218";
  const foreground = replay ? "#271b1a" : "#faf7ed";
  const primary = replay ? "#ad331a" : "#d3ff57";
  const secondary = replay ? "#9d245e" : "#c4a7ff";
  const rule = replay ? "#dbcfc7" : "#49424e";
  const left = 68, width = canvas.width - left * 2;
  const family = 'system-ui, -apple-system, "Helvetica Neue", sans-serif';
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;
  const graphemes = value => segmenter ? Array.from(segmenter.segment(value), part => part.segment) : Array.from(value);

  function font(weight, size) {
    ctx.font = weight + " " + size + "px " + family;
  }

  // Prefer whole-word breaks. Fall back to grapheme boundaries for long usernames and titles.
  function linesFor(value, maxWidth, maxLines) {
    let remaining = String(value).trim().replace(/\s+/gu, " ");
    const lines = [];
    while (remaining && lines.length < maxLines) {
      if (ctx.measureText(remaining).width <= maxWidth) {
        lines.push(remaining);
        remaining = "";
        break;
      }
      const chars = graphemes(remaining);
      const lastLine = lines.length === maxLines - 1;
      const suffix = lastLine ? "…" : "";
      let low = 1, high = chars.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (ctx.measureText(chars.slice(0, mid).join("") + suffix).width <= maxWidth) low = mid;
        else high = mid - 1;
      }
      const space = chars.lastIndexOf(" ", low);
      const cut = !lastLine && space >= 1 ? space : low;
      lines.push(chars.slice(0, cut).join("").trimEnd() + suffix);
      remaining = chars.slice(cut).join("").trimStart();
    }
    return {lines, truncated: Boolean(remaining)};
  }

  function text(value, x, y, maxWidth, {size, minSize=size, weight=650, color=foreground, maxLines=1, leading=1.06, halo=false}) {
    let fitted;
    for (let trial = size; trial >= minSize; trial = Math.max(minSize, trial - 3)) {
      font(weight, trial);
      fitted = linesFor(value, maxWidth, maxLines);
      if (!fitted.truncated || trial === minSize) {
        ctx.save();
        if (halo) {
          ctx.shadowColor = background;
          ctx.shadowBlur = 8;
        }
        ctx.fillStyle = color;
        fitted.lines.forEach((line, i) => ctx.fillText(line, x, y + trial * leading * i));
        ctx.restore();
        return trial * leading * fitted.lines.length;
      }
    }
  }

  function ribbon(x, y, xScale, yScale, angle) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(xScale, yScale);
    // The two off-center ellipses pinch together at the edge of each fold.
    const silk = ctx.createRadialGradient(-.22, -.17, .16, 0, 0, 1);
    const colors = replay ? [
      [0, "transparent"], [.32, "transparent"], [.44, "#fb9970"], [.56, "#ffcc85"],
      [.65, "#ffb175"], [.73, "#ff6e42"], [.83, "#f24c75"], [.9, "#ffa1b0"], [1, "transparent"]
    ] : [
      [0, "transparent"], [.27, "transparent"], [.34, "#48355c"], [.405, "#906adc"],
      [.465, "#b6d2ff"], [.51, "#7ee7db"], [.58, "#428a66"], [.62, "#253434"],
      [.66, "#623e43"], [.71, "#fd9477"], [.76, "#e3a6ec"], [.8, "#bfc6ff"],
      [.855, "#d4ff84"], [.9, "#89985e"], [.945, "#48474a"], [1, "transparent"]
    ];
    for (const [at, color] of colors) silk.addColorStop(at, color === "transparent" ? background + "00" : color);
    ctx.fillStyle = silk;
    ctx.fillRect(-1.05, -1.05, 2.1, 2.1);
    ctx.restore();
  }

  const shows = card.showTitles ? (card.shows || []).filter(item => item?.title).slice(0, 5) : [];
  const movies = card.showTitles ? (card.movies || []).filter(item => item?.title).slice(0, 5) : [];
  const lists = [["Top shows", shows, primary], ["Top movies", movies, secondary]].filter(([, rows]) => rows.length);
  const hasLists = lists.length > 0;
  const hasWatchTime = card.watchTime != null && card.watchTime !== "";
  ctx.textBaseline = "top";
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ribbon(1000, -144, 566, 444, -.67);
  ribbon(1142, 370, 418, 174, -.95);
  if (!hasLists) ribbon(916, 1130, 686, 225, -.45);
  const shade = ctx.createLinearGradient(170, 0, 1050, 0);
  shade.addColorStop(0, background);
  shade.addColorStop(.52, background + "b8");
  shade.addColorStop(.78, background + "3b");
  shade.addColorStop(1, background + "00");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // A waveform sits beside the server's own report branding.
  ctx.fillStyle = primary;
  [18, 36, 52, 31, 42, 19].forEach((height, i) => ctx.fillRect(left + i * 9, 99 - height / 2, 6, height));
  text(card.brand, left + 70, 74, width - 70, {size:38, minSize:27, weight:750, halo:true});
  const heroTop = hasLists ? 202 : 342;
  const nameHeight = text(card.user, left - 3, heroTop, width, {
    size:142, minSize:72, weight:replay ? 740 : 900, color:primary, maxLines:2, leading:1.03, halo:true
  });
  if (hasWatchTime) {
    const labelY = heroTop + nameHeight + (hasLists ? 47 : 78);
    text("WATCH TIME", left, labelY, width, {size:28, weight:760});
    text(card.watchTime, left - 2, labelY + 41, width - 4, {
      size:hasLists ? 78 : 96, minSize:42, weight:replay ? 700 : 830, color:secondary, maxLines:hasLists ? 1 : 2, halo:true
    });
  }

  function ranking(label, rows, accent, x, columnWidth, y, rowHeight) {
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, 73, 6);
    ctx.fillStyle = rule;
    ctx.fillRect(x + 73, y + 2, columnWidth - 73, 2);
    text(label, x, y + 27, columnWidth, {size:46, weight:810, color:accent});
    rows.forEach((item, index) => {
      const top = y + 108 + index * rowHeight;
      text(String(index + 1).padStart(2, "0"), x, top + 4, 53, {size:29, weight:730, color:accent});
      text(item.title, x + 64, top, columnWidth - 64, {
        size:38, minSize:32, weight:690, maxLines:2, leading:1.08
      });
      ctx.fillStyle = rule;
      ctx.fillRect(x, top + rowHeight - 12, columnWidth, 1);
    });
  }

  if (hasLists) {
    const split = lists.length === 2;
    const columnWidth = split ? (width - 48) / 2 : width;
    const top = hasWatchTime ? 673 : 583;
    lists.forEach(([label, rows, accent], index) => ranking(label, rows, accent,
      left + index * (columnWidth + 48), columnWidth, top, hasWatchTime ? 101 : 114));
  } else if (card.showTitles) {
    text("No ranked titles in this period.", left, 988, width, {size:36, minSize:30, maxLines:2});
  }
  ctx.fillStyle = rule;
  ctx.fillRect(left, 1321, width, 2);
  text(card.period, left, 1350, width, {size:33, minSize:24, weight:630, maxLines:2});
}

export function describeShareCard(card) {
  const parts=[card.user,card.brand,card.period];
  if (card.watchTime) parts.push("Total watch time: "+card.watchTime);
  for (const [label,rows] of [["Top shows",card.shows],["Top movies",card.movies]]) {
    if (rows.length) parts.push(label+": "+rows.map((row,i)=>(i+1)+". "+row.title).join(", "));
  }
  return parts.join(". ");
}

// The same image and actions are used in the scrolling report and the last story frame.
export function registerShareCard() {
  if (!window.customElements || customElements.get("playback-share-card")) return;
  customElements.define("playback-share-card",class extends HTMLElement {
    connectedCallback() {
      if (this.hasChildNodes()) return;
      if (!window.IntersectionObserver) { this.render(); return; }
      this.observer=new IntersectionObserver(entries=>{
        if (entries.some(entry=>entry.isIntersecting) && this.isConnected) {
          this.observer.disconnect();
          this.render();
        }
      },{rootMargin:"120px"});
      this.observer.observe(this);
    }
    disconnectedCallback() { this.observer?.disconnect(); }
    async render() {
      const status=document.createElement("p");
      status.className="share-card-status";
      status.setAttribute("role","status");
      status.textContent="Preparing image…";
      this.replaceChildren(status);
      try {
        const card=JSON.parse(this.dataset.card);
        const canvas=document.createElement("canvas");
        drawShareCard(canvas,card);
        const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>{
          if (value) resolve(value); else reject(new Error("Could not encode PNG."));
        },"image/png"));
        const url=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);
          reader.onerror=()=>reject(reader.error);
          reader.readAsDataURL(blob);
        });
        const picture=document.createElement("img");
        picture.src=url;
        picture.width=canvas.width;
        picture.height=canvas.height;
        picture.alt=describeShareCard(card);
        const actions=document.createElement("div");
        actions.dataset.shareActions="";
        const save=document.createElement("a");
        save.textContent="Save image";
        const name=[card.user,card.brand,card.period].join(" - ").replace(/[^\p{L}\p{N} ._-]/gu," ").slice(0,170).trim();
        save.download=(name || "Viewing recap")+".png";
        save.href=url;
        actions.append(save);
        status.textContent="";
        this.replaceChildren(picture,actions,status);
        if (!navigator.share || !navigator.canShare || typeof File!=="function") return;
        const file=new File([blob],save.download,{type:"image/png"});
        const payload={files:[file]};
        if (!navigator.canShare(payload)) return;
        const share=document.createElement("button");
        share.type="button";
        share.textContent="Share image";
        actions.append(share);
        share.addEventListener("click",async ()=>{
          share.disabled=true;
          status.textContent="";
          try { await navigator.share(payload); }
          catch (error) {
            if (error.name!=="AbortError") status.textContent="Use Save image to download the PNG.";
          } finally { share.disabled=false; }
        });
      } catch {
        status.textContent=this.querySelector("img") ? "Use Save image to download the PNG." : "This browser could not prepare the share image.";
      }
    }
  });
}
