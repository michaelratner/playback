// This function and the renderer can also run inside a self-contained recipient recap.
export function prepareViewingHistory(plays, options={}) {
  const localDay = date => [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
  const rows = [];
  const titles = new Map();
  // History sources are normally newest first. Use timestamps (then a numeric
  // session id when available) to number repeat watches before any UI filters.
  const chronological = plays.map((play,index)=>({play,index})).sort((a,b)=>{
    const stamp = item => Number(item.at) || (Date.parse(item.day+"T00:00:00") || 0)/1000;
    return stamp(a.play)-stamp(b.play) || Number(a.play.id)-Number(b.play.id) || b.index-a.index;
  });
  for (const {play} of chronological) {
    const at = Number(play.at);
    const when = at>0 && Number.isFinite(at) ? new Date(at*1000) : null;
    const day = play.day || (when && localDay(when));
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day+"T00:00:00"))) continue;
    const episode = play.type==="episode";
    const group = String(play.group || "");
    const title = String(play.episodeTitle || play.title || group || "Untitled").replace(/^S[\d?]+E[\d?]+\s*·\s*/i,"");
    const numbered = episode && [play.season,play.episode].every(n=>n!=null && n!=="");
    const episodeLabel = numbered ? "S"+String(play.season).padStart(2,"0")+"E"+String(play.episode).padStart(2,"0") : "";
    const seconds = Math.max(0,Number(play.seconds) || 0);
    const runtime = Number(play.runtime);
    const fraction = runtime>0 ? seconds/runtime : null;
    const row = {day,type:String(play.type || "other"),title,seconds};
    if (when) row.at=at;
    if (episode) Object.assign(row,{series:group,episodeLabel});
    if (play.year && !episode) row.year=play.year;
    if (play.device && !String(play.device).includes("@")) row.device=String(play.device);
    if (fraction!==null) row.percent=Math.round(fraction*100);
    if (play.flag) row.flag=String(play.flag);
    if (options.admin) row.viewer=String(play.viewer ?? play.owner ?? "");
    rows.push(row);
    if (play.flag || !seconds || !fraction || fraction>1.5 || !["episode","movie"].includes(play.type)) continue;
    const identity = options.identity ? options.identity(play) : numbered
      ? [play.type,play.parentRating || group,play.season,play.episode] : [play.type,play.rating || [group,title,play.year]];
    const key = JSON.stringify([play.owner ?? null,identity]);
    if (!titles.has(key)) titles.set(key,[]);
    titles.get(key).push({row,play,fraction});
  }
  for (const group of titles.values()) {
    const limit = Math.min(100,Math.max(1,Number(options.thresholds?.[group[0].row.type]) || 97))/100;
    const completed = [];
    let pending = [], intervals = [], unlocated = 0;
    for (const {row,play,fraction} of group) {
      // A nearly full session stands on its own, even after an abandoned play.
      if (fraction+1e-9>=limit) {
        completed.push([row]);
        pending=[]; intervals=[]; unlocated=0;
        continue;
      }
      pending.push(row);
      const end = play.offsetSeconds!=null && play.offsetSeconds>0 && play.runtime>0 ? play.offsetSeconds/play.runtime :
        play.endPercent!=null && play.endPercent>0 ? Number(play.endPercent)/100 : null;
      if (end===null || !Number.isFinite(end)) unlocated+=fraction;
      else {
        // Replaying the same passage does not finish the rest of the title.
        const stop=Math.min(1,end);
        intervals.push([Math.max(0,stop-fraction),stop]);
        intervals.sort((a,b)=>a[0]-b[0]);
        const merged=[];
        for (const interval of intervals) {
          const prior=merged[merged.length-1];
          if (prior && interval[0]<=prior[1]) prior[1]=Math.max(prior[1],interval[1]);
          else merged.push(interval);
        }
        intervals=merged;
      }
      const covered=intervals.reduce((total,[a,b])=>total+b-a,unlocated);
      if (covered+1e-9>=limit) {
        completed.push(pending);
        pending=[]; intervals=[]; unlocated=0;
      }
    }
    if (completed.length>1) completed.forEach((watch,i)=>{
      for (const row of watch) Object.assign(row,{repeatIndex:i+1,repeatTotal:completed.length});
    });
  }
  return rows.reverse();
}

export const viewingHistoryCss = `
.viewing-history{font:inherit;color:inherit;min-width:0}
.history-tools{display:flex;flex-wrap:wrap;align-items:end;gap:10px 14px}
.history-tools label,.history-tools .history-field{display:grid;gap:4px;font-size:.85rem;font-weight:650}
.history-tools .history-search{flex:1 1 200px}
.viewing-history :is(input:not([type=checkbox]),select,button,summary){box-sizing:border-box;font:inherit;font-size:.94rem;color:inherit;background:transparent;border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 32%,transparent);border-radius:8px;padding:8px 10px;min-height:40px}
.viewing-history :is(button,summary,select){cursor:pointer}
.viewing-history option{color:CanvasText;background:Canvas}
.viewing-history input:focus-visible,.viewing-history button:focus-visible,.viewing-history summary:focus-visible,.viewing-history select:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.history-viewers{position:relative}.history-viewers summary{list-style-position:inside}
.history-viewer-list{position:absolute;z-index:3;background:var(--surface,Canvas);color:var(--text,CanvasText);box-shadow:0 8px 22px #0003;border-radius:8px;padding:.6rem;min-width:13rem;max-height:18rem;overflow:auto}
.history-viewer-list label{display:flex;align-items:center;gap:.5rem;padding:.33rem;cursor:pointer}
.history-viewer-list input{width:1rem;height:1rem}
.history-count{margin:1rem 0 .5rem;font-size:.9rem;color:inherit}
.history-scroll{max-width:100%;overflow-x:auto}
.viewing-history table{border-collapse:collapse;width:100%;font-size:.94rem}
.viewing-history :is(td,th){text-align:left;padding:.65rem .5rem;border:0;border-bottom:1px solid currentColor;border-color:color-mix(in srgb,currentColor 18%,transparent);white-space:normal;vertical-align:top}
.viewing-history td strong,.viewing-history td small{display:block;overflow-wrap:anywhere}
.viewing-history td small{font-size:.85em;color:inherit;opacity:.82}
.viewing-history :is(td,th):last-child{text-align:right}
.history-pages{display:flex;align-items:center;justify-content:end;gap:.7rem;margin-top:.8rem}
.viewing-history button:disabled{opacity:.4;cursor:default}
@media(max-width:680px){
.history-tools{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:end}.history-tools .history-search{grid-column:1/-1}.history-tools :is(input,select,summary){max-width:100%;width:100%}
.viewing-history table,.viewing-history tbody{display:block}.viewing-history thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}.viewing-history tbody tr{display:grid;grid-template-columns:1fr 1fr;gap:.2rem .6rem;padding:.75rem 0;border-bottom:1px solid #8886}
.viewing-history td,.viewing-history td:last-child{padding:0;border:0;text-align:left;min-width:0}.viewing-history td[data-label]::before{content:attr(data-label) " ";opacity:.7}.viewing-history td.history-title{grid-column:1/-1;grid-row:1;margin-bottom:.3rem}.viewing-history td.history-date{grid-column:1/-1}.history-viewer-list{max-width:calc(100vw - 5rem)}
}
`;

export function mountViewingHistory(container, rows, options={}) {
  const root=document.createElement("div");
  root.className="viewing-history";
  const admin=Array.isArray(options.viewers);
  root.innerHTML=`<div class="history-tools">
    <label class="history-search">Search<input data-key="search" type="search"></label>
    <div class="history-field" data-field="viewers"><span>Viewers</span><details class="history-viewers"><summary>All viewers</summary><div class="history-viewer-list"></div></details></div>
    <label>Media<select data-key="media"><option value="">All media</option><option value="movie">Movies</option><option value="episode">TV episodes</option></select></label>
    <label>From<input type="date" data-key="from"></label><label>Through<input type="date" data-key="through"></label>
    <button type="button" data-history-action="all">All time</button>
    <button type="button" data-history-action="recap">Recap dates</button>
    <label>Sort by<select data-key="sort"><option value="recent">Newest first</option><option value="old">Oldest first</option><option value="title">Title A–Z</option><option value="duration">Longest playback</option><option value="progress">Highest completion</option></select></label></div>
    <p class="history-count" role="status"></p><div class="history-scroll"><table aria-label="Viewing history"><thead><tr></tr></thead><tbody></tbody></table></div>
    <div class="history-pages"><button type="button" data-history-action="prev">Previous</button><span></span><button type="button" data-history-action="next">Next</button></div>`;
  container.replaceChildren(root);
  const find=selector=>root.querySelector(selector);
  const control=name=>find('[data-key="'+name+'"]');
  const action=name=>find('[data-history-action="'+name+'"]');
  const viewers=new Map((options.viewers || []).map(viewer=>[String(viewer.id),viewer]));
  const chosen=new Set(viewers.keys());
  const dated=Boolean(options.start && options.end);
  control("search").placeholder=admin ? "Viewer, show, movie or episode" : "Show, movie or episode";
  find('[data-field="viewers"]').hidden=!admin;
  action("recap").hidden=!dated;
  control("from").value=options.start || "";
  control("through").value=options.end || "";
  let allBox;
  if (admin) {
    const list=find(".history-viewer-list");
    function checkbox(name) {
      const label=document.createElement("label"), input=document.createElement("input");
      input.type="checkbox"; input.checked=true;
      label.append(input,document.createTextNode(name)); list.append(label);
      return input;
    }
    allBox=checkbox("All viewers");
    for (const [key,viewer] of viewers) checkbox(viewer.name).value=key;
  }
  const thRow=find("thead tr");
  for (const heading of ["Played",...(admin ? ["Viewer"] : []),"Title","Platform","Watch time","Session watched"]) {
    const th=document.createElement("th"); th.scope="col"; th.textContent=heading; thRow.append(th);
  }
  const lower=text=>String(text || "").toLocaleLowerCase();
  const searchable=rows.map(r=>{
    const v=admin && viewers.get(r.viewer);
    return lower([r.title,r.series,r.episodeLabel,r.year,v?.name,v?.username,r.device].filter(Boolean).join(" "));
  });
  const dateFormat=new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric"});
  const timeFormat=new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
  let page=0;
  function renderHistory() {
    const terms=lower(control("search").value).trim().split(/\s+/).filter(Boolean);
    const media=control("media").value, from=control("from").value, through=control("through").value, sort=control("sort").value;
    const filtered=rows.filter((r,i)=>(!admin || chosen.has(r.viewer)) && (!media || r.type===media) &&
      (!from || r.day>=from) && (!through || r.day<=through) && terms.every(term=>searchable[i].includes(term)));
    const chronological=(a,b)=>a.day.localeCompare(b.day) || (a.at || 0)-(b.at || 0);
    if (sort==="old") filtered.reverse();
    filtered.sort((a,b)=>{
      if (sort==="title") return (a.series || a.title).localeCompare(b.series || b.title) || a.episodeLabel?.localeCompare(b.episodeLabel || "") || a.title.localeCompare(b.title);
      if (sort==="duration") return b.seconds-a.seconds;
      if (sort==="progress") return (b.percent ?? -1)-(a.percent ?? -1);
      return sort==="old" ? chronological(a,b) : chronological(b,a);
    });
    const pages=Math.max(1,Math.ceil(filtered.length/50));
    page=Math.min(page,pages-1);
    const count=find(".history-count");
    count.textContent=from && through && from>through ? "The end date must be on or after the start date." :
      filtered.length ? filtered.length.toLocaleString()+(filtered.length===1?" session":" sessions") :
        rows.length ? "No sessions match these filters." : "No viewing sessions are available.";
    const tbody=find("tbody");
    tbody.replaceChildren();
    for (const r of filtered.slice(page*50,(page+1)*50)) {
      const tr=document.createElement("tr"); tbody.append(tr);
      function cell(text,label,cls) {
        const td=document.createElement("td"); if (text!=null) td.textContent=text;
        if (label) td.dataset.label=label;
        if (cls) td.className=cls;
        tr.append(td); return td;
      }
      const date=new Date(r.day+"T00:00:00");
      const at=r.at && new Date(r.at*1000);
      const sameDay=at && at.toDateString()===date.toDateString();
      cell(dateFormat.format(date)+(sameDay ? " · "+timeFormat.format(at) : ""),null,"history-date");
      if (admin) cell(viewers.get(r.viewer)?.name || "Unknown","Viewer");
      const title=cell(null,null,"history-title");
      const strong=document.createElement("strong");
      const repeat=r.repeatTotal ? " ("+r.repeatIndex+" of "+r.repeatTotal+")" : "";
      strong.textContent=(r.series || r.title)+(r.type==="episode" ? "" : repeat);
      title.append(strong);
      const sub=document.createElement("small");
      sub.textContent=r.type==="episode" ? ([r.episodeLabel,r.title!==r.series ? r.title : ""].filter(Boolean).join(" · ") || "TV episode")+repeat :
        [r.type==="movie" ? "Movie" : r.type,r.year].filter(Boolean).join(" · ");
      title.append(sub);
      if (r.flag) {const note=document.createElement("small"); note.textContent=r.flag; title.append(note);}
      cell(r.device || "—","Platform");
      const minutes=Math.floor(r.seconds/60);
      cell(minutes>=60 ? Math.floor(minutes/60)+"h "+minutes%60+"m" : minutes ? minutes+"m" : Math.floor(r.seconds)+"s","Watch time");
      cell(r.percent==null ? "—" : r.percent+"%","Session watched");
    }
    find(".history-pages").hidden=pages===1;
    find(".history-pages span").textContent=(page+1)+" of "+pages;
    action("prev").disabled=page===0; action("next").disabled=page+1>=pages;
    if (admin) {
      allBox.checked=chosen.size===viewers.size; allBox.indeterminate=chosen.size>0 && !allBox.checked;
      find("summary").textContent=allBox.checked ? "All viewers" : chosen.size===1 ? viewers.get([...chosen][0]).name : chosen.size+" viewers";
    }
  }
  root.addEventListener("input",event=>{
    const target=event.target;
    if (target.type==="checkbox") {
      if (target===allBox) {
        chosen.clear();
        for (const box of root.querySelectorAll(".history-viewer-list input")) {
          if (box===allBox) continue;
          box.checked=allBox.checked;
          if (box.checked) chosen.add(box.value);
        }
      } else if (target.checked) chosen.add(target.value); else chosen.delete(target.value);
    }
    page=0; renderHistory();
  });
  root.addEventListener("click",event=>{
    const name=event.target.closest("button")?.dataset.historyAction;
    if (!name) return;
    if (name==="next") page++;
    else if (name==="prev") page=Math.max(0,page-1);
    else {
      page=0; control("from").value=name==="recap" ? options.start : "";
      control("through").value=name==="recap" ? options.end : "";
    }
    renderHistory();
  });
  root.addEventListener("focusout",event=>{
    const details=find("details");
    if (details.open && event.relatedTarget && !details.contains(event.relatedTarget)) details.open=false;
  });
  renderHistory();
}
