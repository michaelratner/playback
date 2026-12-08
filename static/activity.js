// Assign session ordinals once, before search, date filters or pagination.
export function indexActivitySessions(plays, viewers, identity, dayKey, floor, end) {
  const names=new Map(viewers.map(v=>[v.id,v.name]));
  const sorted=plays.slice().sort((a,b)=>Number(a.at)-Number(b.at) || Number(a.id)-Number(b.id));
  const titles=new Map(), entries=[];
  for (const row of sorted) {
    if (!names.has(row.owner) || !(row.at>0)) continue;
    const day=dayKey(new Date(row.at*1000));
    if (day<floor || day>end) continue;
    const key=JSON.stringify([row.owner,identity(row)]);
    if (!titles.has(key)) titles.set(key,[]);
    const sessions=titles.get(key);
    const user=names.get(row.owner);
    const number=n=>n==null || n==="" ? "?" : String(n).padStart(2,"0");
    const episode=row.type==="episode" ? "S"+number(row.season)+"E"+number(row.episode) : "";
    const title=row.episodeTitle || row.title || row.group || "Untitled";
    const media=episode ? [episode,row.group].filter(Boolean).join(" · ") : [row.type==="movie"?"Movie":row.type,row.year].filter(Boolean).join(" · ");
    const entry={row,user,title,media,day,sessions,ordinal:sessions.length+1,index:entries.length,
      search:[user,title,media,row.device].join(" ").toLocaleLowerCase()};
    sessions.push(entry);
    entries.push(entry);
  }
  return entries.reverse();
}

// Break runs on the chronological stream before applying text and date filters.
export function activitySessionGroups(entries, viewer, search, start, end, type="") {
  const words=search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const runs=[];
  let lastTitle, run;
  for (const entry of entries) {
    if (viewer && entry.row.owner!==viewer) continue;
    if (entry.sessions!==lastTitle) {
      run=[];
      lastTitle=entry.sessions;
    }
    if (entry.day<start || entry.day>end || (type && entry.row.type!==type) || !words.every(word=>entry.search.includes(word))) continue;
    if (!run.length) runs.push(run);
    run.push(entry);
  }
  return runs;
}

export function mountActivityReview(panel,plays,viewers,config) {
  const {escape,identity,dayKey,floor,today,formatDuration,getIncluded,setIncluded}=config;
  const endDay=dayKey(today);
  const entries=indexActivitySessions(plays,viewers,identity,dayKey,floor,endDay);
  const byIndex=new Map(entries.map(entry=>[entry.index,entry]));
  const expanded=new Set();
  const timestamp=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"});
  let runs=[], shownRuns=new Map(), page=0;
  const pageSize=40;

  panel.classList.add("activity-review");
  panel.innerHTML=`<div class="activity-filters"><label>User<select data-activity-user></select></label>
    <label>Media<select data-activity-type><option value="">Movies and TV</option><option value="movie">Movies</option><option value="episode">TV episodes</option></select></label>
    <label>Period<select data-activity-period></select></label>
    <label>From<input type="date" data-activity-start></label><label>Through<input type="date" data-activity-end></label>
    ${config.refresh ? '<button type="button" class="ghost" data-activity-refresh>Refresh viewing history</button>' : ""}</div>
    <div class="tools activity-tools"><input data-activity-search type="search" aria-label="Search viewing activity" placeholder="Search user, title or episode">
    <button type="button" class="ghost" data-activity-bulk="include">Include matches</button>
    <button type="button" class="ghost" data-activity-bulk="exclude">Exclude matches</button>
    <span class="count" role="status" data-activity-count></span></div>
    <div class="table-wrap"><table class="activity-table" aria-label="Playback sessions"><thead><tr>
    <th scope="col">Include</th><th scope="col">Title</th><th scope="col">User</th><th scope="col">Played</th><th scope="col">Device</th><th scope="col">Watch time</th>
    </tr></thead><tbody></tbody></table></div><p class="empty" data-activity-empty hidden></p>
    <div class="panel-head activity-pages" hidden><button type="button" class="ghost" data-activity-prev>Previous</button><span></span><button type="button" class="ghost" data-activity-next>Next</button></div>`;
  const find=s=>panel.querySelector(s);
  const user=find("[data-activity-user]"), type=find("[data-activity-type]"), preset=find("[data-activity-period]"), start=find("[data-activity-start]"), end=find("[data-activity-end]"), search=find("[data-activity-search]");
  user.add(new Option("All users",""));
  for (const viewer of viewers) user.add(new Option(viewer.name,viewer.id));
  for (const [value,label] of config.presets) preset.add(new Option(label,value));
  let rangeFloor=floor;
  function setDates() {
    rangeFloor=user.value ? config.viewerFloor(user.value,plays.filter(r=>r.owner===user.value),today) : floor;
    start.min=end.min=rangeFloor;
    start.max=end.max=endDay;
    for (const option of preset.options) option.disabled=option.value!=="custom" && !config.range(option.value,today,rangeFloor);
    if (preset.selectedOptions[0]?.disabled) preset.value="365";
    const dates=config.range(preset.value,today,rangeFloor);
    if (dates) { start.value=dates.start; end.value=dates.end>endDay ? endDay : dates.end; }
    else if (start.value && start.value<rangeFloor) start.value=rangeFloor;
  }
  if (config.filters) {
    user.value=config.filters.user;
    type.value=config.filters.type;
    preset.value=config.filters.period;
    search.value=config.filters.search;
    start.value=config.filters.start;
    end.value=config.filters.end;
  }
  setDates();
  function stamp(entry) {return timestamp.format(new Date(entry.row.at*1000))}
  function checkCell(entry,group=false,checked=false) {
    return `<td class="activity-check"><input type="checkbox" data-activity-check="${entry.index}" ${group?'data-run-check':""}
      aria-label="${escape("Include "+(group?"group of sessions for ":"session for ")+entry.title+", "+entry.user)}" ${checked?"checked":""}></td>`;
  }
  function sessionRow(entry,child=false) {
    const kept=getIncluded(entry.row);
    const repeat=entry.sessions.length>1 ? ` <button type="button" class="activity-ordinal" data-activity-title="${entry.index}" aria-label="${escape("Show all "+entry.sessions.length+" sessions for "+entry.title+" by "+entry.user)}">(${entry.ordinal} of ${entry.sessions.length})</button>` : "";
    return `<tr class="${kept?"":"excluded"} ${child?"activity-child":""}">${checkCell(entry,false,kept)}
      <td class="activity-title"><strong>${escape(entry.title)}</strong>${repeat}<small>${escape(entry.media)}</small>${entry.row.flag?`<small class="activity-flag">${escape(entry.row.flag)}</small>`:""}</td>
      <td data-label="User">${escape(entry.user)}</td><td data-label="Played">${escape(stamp(entry))}</td>
      <td data-label="Device">${escape(entry.row.device || "Unknown")}</td><td data-label="Watch time">${escape(formatDuration(entry.row.seconds))}</td></tr>`;
  }
  function runRow(run) {
    if (run.length===1) return sessionRow(run[0]);
    const first=run[0], last=run[run.length-1], open=expanded.has(first.index);
    const kept=run.filter(entry=>getIncluded(entry.row)).length;
    shownRuns.set(first.index,run);
    const devices=[...new Set(run.map(entry=>entry.row.device || "Unknown"))];
    const dateLabel=first.day===last.day ? stamp(first) : config.day(last.day)+" – "+config.day(first.day);
    const seconds=run.reduce((sum,entry)=>sum+(Number(entry.row.seconds)||0),0);
    return `<tr class="activity-run ${kept?"":"excluded"}" ${kept && kept<run.length?"data-mixed":""}>${checkCell(first,true,kept===run.length)}
      <td class="activity-title"><button type="button" class="activity-expand" data-activity-expand="${first.index}" aria-expanded="${open}">
      <span aria-hidden="true">${open?"▾":"▸"}</span> ${escape(first.title)} <span>(${run.length} sessions)</span></button><small>${escape(first.media)}</small></td>
      <td data-label="User">${escape(first.user)}</td><td data-label="Played">${escape(dateLabel)}</td>
      <td data-label="Device">${escape(devices.join(", "))}</td><td data-label="Watch time">${escape(formatDuration(seconds))}</td></tr>
      ${open?run.map(entry=>sessionRow(entry,true)).join(""):""}`;
  }
  function draw() {
    const valid=start.validity.valid && end.validity.valid && start.value && end.value && start.value<=end.value;
    runs=valid ? activitySessionGroups(entries,user.value,search.value,start.value,end.value,type.value) : [];
    const pages=Math.max(1,Math.ceil(runs.length/pageSize));
    page=Math.min(page,pages-1);
    shownRuns=new Map();
    find("tbody").innerHTML=runs.slice(page*pageSize,(page+1)*pageSize).map(runRow).join("");
    for (const input of panel.querySelectorAll("[data-mixed] [data-run-check]")) input.indeterminate=true;
    let count=0,kept=0;
    for (const run of runs) for (const entry of run) {count++; if (getIncluded(entry.row)) kept++;}
    find("[data-activity-count]").textContent=kept.toLocaleString()+" of "+count.toLocaleString()+" matching sessions included";
    const empty=find("[data-activity-empty]");
    empty.hidden=!!count; empty.textContent=valid?"No matching sessions.":"Choose valid start and end dates.";
    for (const button of panel.querySelectorAll("[data-activity-bulk]")) button.disabled=!count;
    find(".activity-pages").hidden=pages===1;
    find(".activity-pages span").textContent="Page "+(page+1)+" of "+pages;
    find("[data-activity-prev]").disabled=page===0;find("[data-activity-next]").disabled=page+1===pages;
  }
  function showSessions(entry,trigger) {
    const dialog=document.createElement("dialog");
    dialog.className="activity-dialog";
    dialog.setAttribute("aria-label","All viewing sessions for "+entry.title+" by "+entry.user);
    dialog.innerHTML=`<div class="dialog-head"><div><h2>${escape(entry.title)}</h2><p>${escape(entry.user)} · ${escape(entry.media)} · ${entry.sessions.length} sessions · All time</p></div>
      <button type="button" class="ghost" aria-label="Close session list">×</button></div>
      <div class="table-wrap"><table><thead><tr><th scope="col">Session</th><th scope="col">Played</th><th scope="col">Device</th><th scope="col">Watch time</th><th scope="col">Report</th></tr></thead>
      <tbody>${entry.sessions.slice().reverse().map(item=>`<tr><td>${item.ordinal} of ${item.sessions.length}</td><td>${escape(stamp(item))}</td>
        <td>${escape(item.row.device || "Unknown")}</td><td>${escape(formatDuration(item.row.seconds))}</td><td>${getIncluded(item.row)?"Included":"Excluded"}${item.row.flag?`<small>${escape(item.row.flag)}</small>`:""}</td></tr>`).join("")}</tbody></table></div>`;
    panel.append(dialog);
    dialog.querySelector("button").onclick=()=>dialog.close();
    dialog.addEventListener("click",event=>{
      if (event.target!==dialog) return;
      const b=dialog.getBoundingClientRect();
      if (event.clientX<b.left || event.clientX>b.right || event.clientY<b.top || event.clientY>b.bottom) dialog.close();
    });
    dialog.addEventListener("close",()=>{dialog.remove();if(trigger.isConnected)trigger.focus();},{once:true});
    dialog.showModal();
  }
  function include(entries,checked) {
    for (const entry of entries) setIncluded(entry.row,checked);
    config.reviewChanged();
    draw();
  }
  panel.addEventListener("change",event=>{
    const input=event.target;
    if (input.matches("[data-activity-check]")) {
      const i=Number(input.dataset.activityCheck), group=input.hasAttribute("data-run-check");
      include(group?shownRuns.get(i):[byIndex.get(i)],input.checked);
      panel.querySelector(`[data-activity-check="${i}"]${group?"[data-run-check]":":not([data-run-check])"}`)?.focus({preventScroll:true});
      return;
    }
    if (input===user || input===preset) setDates();
    else if (input===start || input===end) preset.value="custom";
    else if (input!==type) return;
    page=0;expanded.clear();draw();
  });
  search.oninput=()=>{page=0;expanded.clear();draw();};
  panel.addEventListener("click",event=>{
    const button=event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-activity-expand")) {
      const i=Number(button.dataset.activityExpand);
      if (expanded.has(i)) expanded.delete(i); else expanded.add(i);
      draw(); find('[data-activity-expand="'+i+'"]')?.focus({preventScroll:true});
    } else if (button.hasAttribute("data-activity-title")) showSessions(byIndex.get(Number(button.dataset.activityTitle)),button);
    else if (button.dataset.activityBulk) include(runs.flat(),button.dataset.activityBulk==="include");
    else if (button.hasAttribute("data-activity-prev")) {page--;draw();}
    else if (button.hasAttribute("data-activity-next")) {page++;draw();}
    else if (button.hasAttribute("data-activity-refresh")) config.refresh({user:user.value,type:type.value,period:preset.value,search:search.value,start:start.value,end:end.value},button);
  });
  draw();
}
