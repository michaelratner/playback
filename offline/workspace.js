const backupNames={tautulli:"tautulli.db",seerr:"db.sqlite3",radarr:"radarr.db",sonarr:"sonarr.db"};
const backups={};
let importedRequests=[], importedRegularEpisodes=new Map(), importedSeriesInventories=new Map(), importedAt;
let importedSharedFiles=new Map();
const offlineReview={requests:{},mappings:{}};
const reviewedImports=()=>importedRequests.map(r=>({...r,review:offlineReview.requests[r.id] || ""}));
const workspacePrefs={profiles:{},visibility:[], "global-exclusions":[], "recap-exclusions":[]};
let rememberWorkspace=false,savedAt="",storageError="",savedSources={},savedSizes={};
let cacheWrites=Promise.resolve(),recoverableCache=false,discarding=false;
const reportByteEstimates=new WeakMap();

function importSizeLabel(bytes) {
  if (bytes<1000) return countLabel(bytes,"byte");
  if (bytes<1e6) return (bytes/1000).toLocaleString(undefined,{maximumFractionDigits:1})+" KB";
  return formatBytes(bytes);
}

function estimateReportBytes(data) {
  if (reportByteEstimates.has(data)) return reportByteEstimates.get(data);
  // Browser storage also has its own overhead. Measure the UTF-8 report payload.
  const jsonBytes=value=>new Blob([JSON.stringify(value,(_k,v)=>v instanceof Map || v instanceof Set ? [...v] : v)]).size;
  let bytes;
  if (data.plays?.length) {
    // Keep only one history chunk in a temporary JSON string.
    bytes=jsonBytes({...data,plays:[]});
    for (let i=0;i<data.plays.length;i+=1000) {
      bytes+=jsonBytes(data.plays.slice(i,i+1000))-2+(i>0 ? 1 : 0);
    }
  } else {
    bytes=jsonBytes(data);
  }
  reportByteEstimates.set(data,bytes);
  return bytes;
}

function tautulliSizeNote(data) {
  const original=data?.sourceBytes;
  if (!Number.isSafeInteger(original) || original<=0) return "";
  const retained=estimateReportBytes(data);
  const difference=original-retained;
  let change="the same size";
  if (difference!==0) {
    const percent=100*Math.abs(difference)/original;
    const label=percent<0.1 ? "less than 0.1%" : difference>0 && percent>99.9 ? "over 99.9%" :
      percent.toLocaleString(undefined,{maximumFractionDigits:1})+"%";
    change=label+(difference>0 ? " smaller" : " larger");
  }
  return `<p class="tautulli-import-size">Keeping only the fields used for recaps leaves about <strong>${importSizeLabel(retained)}</strong> of report data from your ${importSizeLabel(original)} database (<strong>${change}</strong>).</p>`;
}

function savedStorageMessage() {
  if (storageError) return storageError;
  if (savedAt) {
    const bytes=Object.values(savedSizes).reduce((sum,size)=>sum+size,0);
    return "Saved on this device · "+new Date(savedAt).toLocaleString()+" · about "+importSizeLabel(bytes)+" of report data.";
  }
  return rememberWorkspace ? "Your next import will be saved on this device." :
    "Closing the tab clears this import unless you remember it on this device.";
}
function updateStorageMessage() {
  const status=document.getElementById("backup-storage-status");
  if (status) status.textContent=savedStorageMessage();
  const remember=document.getElementById("remember-import");
  if (remember) remember.checked=rememberWorkspace;
  const forgetHelp=document.getElementById("forget-import-help");
  if (forgetHelp) forgetHelp.hidden=!rememberWorkspace;
}
function requestRetention() {
  // Browsers may grant or decline durable storage. A successful IndexedDB
  // transaction is still available across ordinary reloads either way.
  try { navigator.storage?.persist?.().catch(()=>{}); } catch {}
}
function saveWorkspace(wantRemember=rememberWorkspace) {
  if (discarding && wantRemember) return Promise.resolve(false);
  rememberWorkspace=wantRemember;
  const sources={...backups}, imported=importedAt;
  const preferences=wantRemember ? JSON.parse(JSON.stringify({
    prefs:workspacePrefs,review:offlineReview,artwork:playbackArtwork.enabled,choices:playbackArtwork.getChoices(),
    playbackReview:exportPlaybackReview(),pendingViewers:pendingViewerSettings
  })) : null;
  const operation=cacheWrites.then(async()=>{
    if (!wantRemember) {
      if (savedAt || recoverableCache) await savedWorkspaceStore.write(null);
      savedAt="";savedSizes={};savedSources={};recoverableCache=false;
    } else if (Object.keys(sources).length || pendingViewerSettings.length || savedAt) {
      const changed={},sizes={...savedSizes};
      for (const [id,data] of Object.entries(sources)) {
        if (savedSources[id]===data) continue;
        changed[id]=data;
        sizes[id]=estimateReportBytes(data);
      }
      const time=new Date().toISOString();
      await savedWorkspaceStore.write({...preferences,services:Object.keys(sources),sizes,importedAt:imported,savedAt:time,settingsOnly:!Object.keys(sources).length},changed);
      savedAt=time;savedSources=sources;savedSizes=sizes;recoverableCache=true;
    }
    storageError="";
  });
  cacheWrites=operation.catch(error=>{
    const detail=error?.name==="QuotaExceededError" ? "There is not enough free browser storage." :
      error?.message?.includes("another tab") ? error.message : "Browser storage is unavailable.";
    storageError=(wantRemember ? "Latest changes could not be saved. This import is available in this tab. " :
      "The saved import could not be removed. ")+detail;
  });
  return cacheWrites.then(()=>{updateStorageMessage();return !storageError;});
}
function installBackups(sources,time,requests,episodes) {
  for (const id of Object.keys(backups)) if (!Object.hasOwn(sources,id)) delete backups[id];
  Object.assign(backups,sources);
  importedAt=time;
  importedRequests=requests;
  importedRegularEpisodes=episodes;
  importedSharedFiles=offlineSharedFiles(sources.sonarr);
  importedSeriesInventories.clear();
  playbackArtwork.setSources(backups);
  $("discard-import").hidden=false;
}
async function restoreSavedWorkspace() {
  try {
    const stored=await savedWorkspaceStore.read();
    if (!stored) return;
    recoverableCache=true;
    const {head,sources}=stored;
    if (head.services.some(id=>!Object.hasOwn(backupNames,id) || !sources[id])) throw Error("Incomplete saved import");
    const requests=offlineRequests(sources), episodes=offlineRegularEpisodes(sources.sonarr);
    const savedReview=validatePlaybackReview(head.playbackReview || []);
    pendingViewerSettings=(head.pendingViewers || []).map(cleanViewerSetting);
    importPlaybackReview(savedReview);
    Object.assign(workspacePrefs,head.prefs);
    Object.assign(offlineReview,head.review);
    playbackArtwork.setEnabled(head.artwork!==false);
    if (head.services.length) installBackups(sources,head.importedAt,requests,episodes);
    else $("discard-import").hidden=false;
    playbackArtwork.restoreChoices(head.choices || []);
    rememberWorkspace=true;savedAt=head.savedAt;savedSizes=head.sizes || {};savedSources=sources;
    for (const [id,bytes] of Object.entries(savedSizes)) {
      if (sources[id] && Number.isSafeInteger(bytes) && bytes>0) reportByteEstimates.set(sources[id],bytes);
    }
  } catch {
    storageError="Playback couldn’t open saved browser data. You can open a backup for this session.";
    if (recoverableCache) $("discard-import").hidden=false;
  }
}
async function applyViewerPreferences(settings) {
  saveViewerSetup(settings);
  playbackArtwork.setEnabled(settings.artwork);
  if (settings.remember && !rememberWorkspace) requestRetention();
  const ok=await saveWorkspace(settings.remember);
  await live();
  tell(ok ? "Viewer choices saved." : storageError);
}
const backupCoverageCache=new WeakMap();
function backupCoverage(tautulli) {
  if (backupCoverageCache.has(tautulli)) return backupCoverageCache.get(tautulli);
  const active=new Set();
  let last=0, titlesPlayed=0, runtimes=0, bitrates=0;
  for (const play of tautulli.plays) {
    if (play.streamKbps>0) bitrates++;
    if (play.type==="episode" || play.type==="movie") {
      titlesPlayed++;
      if (play.runtime>0) runtimes++;
    }
    if (play.seconds>0) { active.add(play.owner); last=Math.max(last,play.at); }
  }
  const coverage={last, viewers:active.size, titlesPlayed, runtimes, bitrates, sessions:tautulli.plays.length};
  backupCoverageCache.set(tautulli,coverage);
  return coverage;
}

function backupPosterCoverage() {
  const artwork=globalThis.playbackArtwork;
  if (!artwork?.enabled) return "Online artwork is off.";
  const {matched,total,checked,pending}=artwork.summary(backups.tautulli.plays);
  return countLabel(matched,"poster")+" matched across "+countLabel(total,"title")+" in this backup. "+
    (pending ? "Finding artwork…" : checked ? "Recap titles are checked as needed." : "Generate a recap to look up its titles.");
}

// Coverage describes the imported library. A viewer's report applies its own dates and exclusions.
function readinessPanel() {
  const t=backups.tautulli;
  if (!t) return "";
  const {last,viewers,sessions,titlesPlayed,runtimes,bitrates}=backupCoverage(t);
  const n=count=>count.toLocaleString();
  const files=(type,source)=>{
    if (!backups.seerr || !backups[source]) {
      const needed=[!backups.seerr && "Seerr",!backups[source] && (source==="radarr"?"Radarr":"Sonarr")].filter(Boolean);
      return "Add "+needed.join(" and ")+" to measure storage for these requests.";
    }
    const rows=importedRequests.filter(row=>row.type===type);
    if (!rows.length) return "No "+(type==="Movie"?"movie":"TV")+" request records in these backups.";
    return n(rows.filter(row=>row.files!=null).length)+" of "+countLabel(rows.length,"request")+" linked to library file records.";
  };
  const row=(label,detail,attr="")=>`<tr><th scope="row">${label}</th><td${attr}>${detail}</td></tr>`;
  const picker=$("plex");
  const options=Array.from(picker.options).filter(option=>option.value);
  const ready=last>0 && options.length>0;
  const selected=picker.value;
  queueMicrotask(()=>globalThis.playbackArtwork?.renderChoices());
  const controls=view==="connections" && ready ? `<div class="recap-choices"><label>Viewer<select id="backup-viewer">${options.map(o=>`<option value="${escape(o.value)}" ${o.value===selected?"selected":""}>${escape(o.textContent)}</option>`).join("")}</select></label>
    <button class="primary" id="generate-recap" type="button" ${busy?"disabled":""}>Generate recap</button></div>` :
    view==="overview" ? '<a href="#/sources">Add a data source</a>' : "";
  return `<section class="panel backup-readiness" id="backup-readiness" aria-labelledby="recap-ready-heading">
    <div class="panel-head"><div><h2 id="recap-ready-heading">${view==="overview" ? "Recap coverage" : ready ? "Your viewing recap is ready" : "No viewing activity in this backup"}</h2>
    <p>${countLabel(sessions,"playback session")} · ${countLabel(viewers,"active viewer")}${last ? " · Latest stream "+escape(day(dateKey(new Date(last*1000)))) : ""}</p></div>${controls}</div>
    <div class="recap-artwork-option"><label><input type="checkbox" id="backup-artwork" aria-describedby="backup-artwork-note" ${globalThis.playbackArtwork?.enabled?"checked":""}> Include online artwork</label>
    <p id="backup-artwork-note">Poster lookups share title identifiers or search terms and your IP address with artwork providers. Your database, viewer names, and playback history stay on this device.</p></div>
    <div id="backup-artwork-matches" hidden></div>
    <details id="backup-coverage"><summary>What’s included?</summary>
    <table aria-label="Feature coverage across all imported records"><thead><tr><th scope="col">Feature</th><th scope="col">Coverage in these backups</th></tr></thead><tbody>
    ${row("Watch time and top titles",sessions ? "Session dates, active watch time, viewing platforms, and top titles come from Tautulli." : "No sessions recorded.")}
    ${row("Completion and repeat watches","Runtime recorded for "+n(runtimes)+" of "+countLabel(titlesPlayed,"movie or episode session")+".")}
    ${row("Viewer rankings and popular titles",viewers>1 ? countLabel(viewers,"viewer")+" with recorded watch time. Rankings use eligible viewers in the selected dates." : "Rankings need multiple viewers with watch time in the selected dates.")}
    ${row("Recap exports",ready ? "Ready for Wrapped, Replay, PDF, share cards, and offline viewer webpages." : "Import Tautulli viewing history to generate a recap.")}
    ${row("Poster artwork",backupPosterCoverage(),' data-coverage-artwork aria-live="polite"')}
    ${row("Whole-series and double-episode coverage",backups.sonarr ? "Sonarr’s episode catalog and file mappings are available for matched shows." : "Tautulli lists the episodes played. Add Sonarr for the full aired episode list and to recognize episodes stored together.")}
    ${row("Requests and viewing status",backups.seerr ? countLabel(backups.seerr.requests.length,"request record")+" in Seerr. Fulfilled requests can be matched with viewing history." : "Add Seerr (db.sqlite3) for who requested a title, the request date, and fulfillment status.")}
    ${row("Movie request storage",files("Movie","radarr"))}
    ${row("TV request storage",files("TV series","sonarr"))}
    ${row("Estimated streaming data","Bitrate recorded for "+n(bitrates)+" of "+countLabel(sessions,"session")+".")}
    </tbody></table></details></section>`;
}

document.addEventListener("artwork-progress",()=>{
  const cell=document.querySelector("[data-coverage-artwork]");
  if (cell && backups.tautulli) cell.textContent=backupPosterCoverage();
});
document.addEventListener("change",event=>{
  if (event.target.id==="backup-artwork") {
    playbackArtwork.setEnabled(event.target.checked);
    if (rememberWorkspace) saveWorkspace();
  }
  if (event.target.id==="remember-import") {
    if (event.target.checked) requestRetention();
    saveWorkspace(event.target.checked);
  }
});
document.addEventListener("artwork-choice-changed",()=>{if (rememberWorkspace) saveWorkspace();});
document.addEventListener("click",async event=>{
  if (!event.target.closest("#generate-recap") || busy || !backups.tautulli) return;
  const selected=$("backup-viewer").value;
  $("plex").value=selected;
  matchRequester();
  const backup=backups.tautulli;
  const previous=dataset;
  await update();
  if (dataset && dataset!==previous && dataset.plex===selected && view==="connections" && backups.tautulli===backup) preview("wrapped");
});
const backupLocations={
  tautulli:'Create a backup in <strong>Settings → Import &amp; Backups → Backup Database</strong>. Dated database files are in the configured backups folder. On macOS, check <code>~/Library/Application Support/Tautulli/</code>.',
  seerr:'Look in your Seerr config folder under <code>db/db.sqlite3</code>. In Docker, open the host folder mapped to <code>/app/config</code>, then <code>db</code>. A PostgreSQL install can use the local dashboard’s Seerr API connection.',
  radarr:'Choose <strong>System → Backup → Backup Now</strong>, download the ZIP and extract it. To find the original, check the AppData folder under <strong>System</strong>. On macOS, check <code>~/Library/Application Support/Radarr/</code> or <code>~/.config/Radarr/</code>.',
  sonarr:'Choose <strong>System → Backup → Backup Now</strong>, download the ZIP and extract it. To find the original, check the AppData folder under <strong>System</strong>. On macOS, check <code>~/.config/Sonarr/</code>.'
};
function backupRow(service) {
  const name=service[0].toUpperCase()+service.slice(1);
  const library=service==="radarr" || service==="sonarr";
  return `<div class="connection backup-source"><div class="backup-source-info"><strong>${name}</strong>
    <p id="file-help-${service}">Select <code>${backupNames[service]}</code>${service==="tautulli" ? " or a dated Tautulli database backup" : ""}, or the folder containing it.</p>
    ${backups[service] ? '<span class="configured">Imported</span>' : ""}
    <details class="backup-location"><summary>Where to find this file</summary><p>${backupLocations[service]}</p></details></div>
    <div class="backup-source-controls">
    <label class="backup-picker ${service==="tautulli" ? "primary" : "secondary"}">Open database file<input type="file" aria-label="Open database file for ${name}" aria-describedby="file-help-${service}" data-backup="${service}" data-single-file></label>
    <label class="backup-picker secondary">Choose backup folder<input type="file" webkitdirectory multiple aria-label="Choose backup folder for ${name}" aria-describedby="file-help-${service}" data-backup="${service}"></label>
    ${library ? `<label class="backup-instance">Seerr server ID <input type="number" min="0" step="1" id="instance-${service}" value="${escape(backups[service]?.instance ?? "0")}"></label>` : ""}
    </div></div>`;
}
function folderPanel() {
  return `<section class="panel import-panel"><div class="panel-head"><div><h2>Open a Tautulli backup</h2>
    <p>Playback keeps only the viewer, title, and playback details needed for recaps. It skips email addresses, account tokens, and server settings. Your original database stays on this device and opens read-only.</p>
    <label><input id="remember-import" type="checkbox" ${rememberWorkspace?"checked":""} aria-describedby="backup-storage-status"> Remember this import on this device</label>
    <p role="status" id="backup-storage-status">${escape(savedStorageMessage())}</p>
    <p id="forget-import-help" ${rememberWorkspace?"":"hidden"}>Turn off remembering to remove the saved copy. Choose <strong>Forget this import</strong> to clear both the saved copy and this tab.</p>
    <p><strong>Use a backup for a consistent snapshot.</strong> Playback opens files read-only. A running service can keep recent changes in a separate <code>-wal</code> file. Use the service’s backup feature, or stop it cleanly before copying the database. If a journal still has data, use a backup.</p></div></div>
    <div class="connection-list">${backupRow("tautulli")}
      ${backups.tautulli ? `<p>${countLabel(backups.tautulli.people.length,"viewer")} · ${countLabel(backups.tautulli.plays.length,"playback session")} imported</p>
      ${tautulliSizeNote(backups.tautulli)}
      <div class="setup-links"><a class="primary" href="#/recaps">Open Recaps</a><button class="secondary" type="button" data-edit-viewer-setup>Choose recap viewers</button></div>` : ""}
    </div>
    <div class="connection-actions"><a href="#/sample" target="_blank" rel="noopener" aria-describedby="sample-entry-help" class="sample-recap-link">Open sample recap</a>
      <small id="sample-entry-help">Explore a fictional viewer’s recap in a new tab.</small></div>
    <details class="optional-backups" ${location.hash==="#/sources/optional"?"open":""}><summary>Add Seerr, Radarr or Sonarr</summary><div class="panel-head"><p>Seerr identifies who requested each title and when. Radarr supplies movie sizes. Sonarr supplies TV storage and an aired episode list for series completion. For multiple server instances, enter the matching Seerr server ID before importing its database.</p></div>
    <div class="connection-list">${["seerr","radarr","sonarr"].map(backupRow).join("")}</div></details></section>`;
}

let importing=false;
document.addEventListener("change",async event=>{
  const input=event.target, service=input.dataset.backup;
  if(!Object.hasOwn(backupNames,service) || importing || !input.files?.length) return;
  const files=Array.from(input.files), name=backupNames[service];
  const single=input.hasAttribute("data-single-file");
  const serverId=$("instance-"+service);
  if (serverId && !serverId.reportValidity()) { input.value=""; return; }
  const instance=String(Number(serverId?.value || 0));
  try {
    const exact=single ? files : files.filter(f=>f.name.toLowerCase()===name);
    const matches=exact.length || service!=="tautulli" ? exact : files.filter(f=>/^tautulli[.-]backup[.-].*\.db$/i.test(f.name));
    if(matches.length!==1) throw Error("Choose a folder containing one "+name+", or use Open database file to select a specific backup.");
    const file=matches[0];
    if(!single && files.some(f=>f.size && ["-wal","-journal"].some(s=>f.webkitRelativePath===file.webkitRelativePath+s))) throw Error("Use a consistent database backup. This folder contains pending database changes.");
    importing=true;
    $("content").inert=true; tell("Reading "+name+" locally…");
    if (await file.slice(0,16).text()!=="SQLite format 3\0") throw Error("Choose the extracted SQLite database for "+service+" ("+name+").");
    const SQL=await initSqlJs();
    const db=new SQL.Database(new Uint8Array(await file.arrayBuffer()));
    let data;
    try {
      db.run("PRAGMA query_only=ON");
      data=readBackup(db,service);
    } finally { db.close(); }
    data.instance=instance;
    if (service==="tautulli") data.sourceBytes=file.size;
    const next={...backups,[service]:data};
    const requests=offlineRequests(next);
    const regularEpisodes=offlineRegularEpisodes(next.sonarr);
    let settings;
    if (discarding) return;
    const template=pendingViewerSettings.length ? matchViewerSettings(pendingViewerSettings,next) : null;
    if (service==="tautulli" && data.people.length) {
      settings=await chooseRecapViewers(data,template?.prefs);
      if (!settings) { tell("Import canceled."); return; }
    }
    if (template) applyViewerTemplate(template);
    if (settings) saveViewerSetup(settings);
    dataset=null; ranking=null; audit=null;
    if (settings) playbackArtwork.setEnabled(settings.artwork);
    installBackups(next,new Date().toISOString(),requests,regularEpisodes);
    for (const set of [excluded.plays,excluded.requests,shortExclusions,marked]) set.clear();
    if (settings?.remember && !rememberWorkspace) requestRetention();
    const remember=settings?.remember ?? rememberWorkspace;
    const ok=await saveWorkspace(remember);
    if (service==="tautulli" && location.hash!=="#/sources/optional") await openImportedRecaps();
    else await live();
    tell(ok ? "Imported "+name+(remember ? " and saved it on this device." : " into this tab.") : storageError);
  } catch(error) { tell(error.message); }
  finally { importing=false; $("content").inert=false; input.value=""; }
});

document.getElementById("discard-import").addEventListener("click",async()=>{
  if (discarding) return;
  discarding=true;
  if (!await saveWorkspace(false)) {discarding=false;tell(storageError);return;}
  importPlaybackReview([]);
  // Reload only after deletion commits, then release all in-memory records.
  history.replaceState(null,"","#/setup");
  location.reload();
});

function localReport(plex,seerr) {
  const all=plex==="all";
  const parent=k=>profiles[k]?.parent || k;
  const allow=k=>![k,parent(k)].some(id=>hidden.has(id) || (all && globalExclusions.has(id)));
  const plays=(backups.tautulli?.plays || []).filter(r=>allow(r.owner) && (all || parent(r.owner)===parent("plex:"+plex)))
    .map(r=>({...r,sourceOwner:r.owner,owner:all ? parent(r.owner) : undefined}));
  const owners=new Map(users.seerr.map(u=>[String(u.id),requesterKey(u)]));
  const viewers=backups.tautulli && all ? new Set(users.plex.map(u=>"plex:"+u.id)) : null;
  const requests=reviewedImports().filter(r=>{
    if (!all) return r.requester===seerr;
    const owner=owners.get(r.requester);
    // An unlinked requester has no viewer selection to authorize inclusion in server totals.
    return allow(owner) && (!viewers || viewers.has(owner));
  })
    .map(r=>({...r,owner:all ? parent(owners.get(r.requester)) : undefined}));
  return {plays,requests,requestsAvailable:!!backups.seerr && !!seerr,historyUpdated:backups.tautulli ? importedAt : null};
}
function attachOfflineSharedPlays(plays,matched) {
  for (const play of plays) {
    if (play.type!=="episode") continue;
    const series=matched.get(play.group);
    const group=series && importedSharedFiles.get(series.Id)?.get(play.season+":"+play.episode);
    if (group && play.at>=group.added && play.runtime>0 && Math.abs(play.runtime-group.runtime)<=1) play.fileEpisodes=group.slots;
  }
}
function localData(path,options={}) {
  const url=new URL(path,"http://localhost"), endpoint=url.pathname.slice(5), p=url.searchParams;
  const body=options.body && JSON.parse(options.body);
  if(endpoint==="review") {
    const entries=offlineReview[body.kind];
    if (!entries) throw Error("Unknown review setting.");
    if (body.value) entries[body.key]=body.value; else delete entries[body.key];
    if (rememberWorkspace) return saveWorkspace().then(()=>({saved:true}));
    return {saved:true};
  }
  if(endpoint==="profiles" || endpoint==="random-alias") {
    if(body) {
      const profile=workspacePrefs.profiles[body.key] || {};
      workspacePrefs.profiles[body.key]=endpoint==="random-alias" ? {...profile,alias:freshAlias(workspacePrefs.profiles)} : {parent:body.parent,alias:body.alias.trim() || freshAlias(workspacePrefs.profiles)};
    }
    if (body && rememberWorkspace) return saveWorkspace().then(()=>workspacePrefs.profiles);
    return workspacePrefs.profiles;
  }
  if(["visibility","global-exclusions","recap-exclusions"].includes(endpoint)) {
    const set=new Set(workspacePrefs[endpoint]);
    if(body) { if(body.visible) set.delete(body.key); else set.add(body.key); }
    workspacePrefs[endpoint]=[...set];
    if (body && rememberWorkspace) return saveWorkspace().then(()=>workspacePrefs[endpoint]);
    return workspacePrefs[endpoint];
  }
  if(endpoint==="config" || endpoint==="connection-details") return {};
  if(endpoint==="users") {
    const plex=backups.tautulli?.people || [], seerr=(backups.seerr?.people || []).map(r=>{
      const override=offlineReview.mappings[r.id] || "";
      const ids=plex.filter(u=>String(u.id)===String(r.plexId));
      const names=plex.filter(u=>r.username && u.username?.toLowerCase()===r.username.toLowerCase());
      const idMatch=ids.length===1 && (!names.length || (names.length===1 && names[0]===ids[0]));
      const nameMatch=r.plexId==null && names.length===1;
      const user=override ? plex.find(u=>String(u.id)===override) : idMatch ? ids[0] : nameMatch ? names[0] : null;
      return {...r,plexId:user?.id ?? null,mappingOverride:override,mapping:override ? user?"Manual mapping":"Unlinked" : idMatch?"Plex account ID":nameMatch?"Unique username":"Needs review"};
    });
    for(const u of plex) workspacePrefs.profiles["plex:"+u.id] ??= {alias:freshAlias(workspacePrefs.profiles)};
    return {plex,seerr,profiles:workspacePrefs.profiles};
  }
  if(endpoint==="viewing-history") {
    return {plays:(backups.tautulli?.plays || []).filter(r=>!hidden.has(r.owner) && !hidden.has(profiles[r.owner]?.parent))};
  }
  if(endpoint==="report") {
    const report=localReport(p.get("plex"),p.get("seerr"));
    const matched=offlineWatchedSeries(backups,report.plays);
    attachOfflineSharedPlays(report.plays,matched);
    report.episodeCatalog=[];
    for (const [title,show] of matched) {
      const episodes=importedRegularEpisodes.get(show.Id);
      if (episodes?.length) report.episodeCatalog.push({title,episodes});
    }
    const watched=Array.from(matched,([title,show])=>[title,"sonarr:"+backups.sonarr.instance+":"+show.Id]);
    const series=new Set(report.requests.map(r=>r.librarySeriesKey).filter(Boolean));
    for (const [,key] of watched) series.add(key);
    const missing=new Set([...series].filter(key=>!importedSeriesInventories.has(key)));
    const added=offlineSeriesInventories(backups.sonarr,missing,importedRegularEpisodes);
    for (const key of missing) importedSeriesInventories.set(key,added[key] || null);
    report.watchSeriesKeys=Object.fromEntries(watched.filter(([,key])=>importedSeriesInventories.get(key)));
    report.requestEpisodeCatalog=Object.fromEntries([...series].filter(key=>importedSeriesInventories.get(key))
      .map(key=>[key,importedSeriesInventories.get(key)]));
    return report;
  }
  if(endpoint==="comparison") {
    const report=localReport("all","all");
    attachOfflineSharedPlays(report.plays,offlineWatchedSeries(backups,report.plays));
    return {plays:report.plays,owners:users.plex.map(u=>"plex:"+u.id).filter(k=>!profiles[k]?.parent && !hidden.has(k) && !globalExclusions.has(k)),
      requests:p.get("requests")==="1" && report.requestsAvailable ? report.requests : undefined};
  }
  if(["storage-refresh","storage-totals"].includes(endpoint)) return {updated:importedAt,totals:Object.fromEntries(users.seerr.map(u=>[u.id,uniqueBytes(reviewedImports().filter(r=>r.review!=="unfulfilled" && r.requester===String(u.id)))]))};
  if(endpoint==="storage-issues") return {updated:importedAt,rows:reviewedImports().filter(r=>r.review || storageFinding(r)).map(r=>({...r,bytes:size(r),zeroFiles:r.files?.filter(f=>!f.bytes).length || 0}))};
  throw Error("Choose a new backup in Sources to refresh imported data.");
}
globalThis.playbackOffline={panel:folderPanel,readiness:readinessPanel,get:localData,restore:restoreSavedWorkspace,backupPanel:workspaceBackupPanel,openRestore:openWorkspaceRestore};
globalThis.playbackOffline.hasSources=()=>Object.keys(backups).length>0;
globalThis.playbackOffline.hasSource=service=>Object.hasOwn(backups,service);
