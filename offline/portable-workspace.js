// Portable files contain projected report records, never the source SQLite bytes.
// Import and export use the same field allowlists, including for older browser caches.
let pendingViewerSettings=[];
const workspaceBackupFormat="playback-workspace";
function backupCheck(ok) {
  if (!ok) throw Error("This file has missing or invalid Playback backup data.");
}
function backupObject(v) { return v!==null && typeof v==="object" && !Array.isArray(v); }
function backupList(v) { backupCheck(Array.isArray(v)); return v; }
function backupText(v,fallback="",limit=500) {
  if (v==null) return fallback;
  backupCheck(typeof v==="string");
  if (/\S+@\S+|:\/\/|^(?:\/|[A-Za-z]:[\\/]|~\/)|[\x00-\x08\x0b-\x1f]/.test(v)) return fallback;
  return v.slice(0,limit);
}
const portableTables={
  tautulli:{people:"id name username",plays:"id owner title group type rating parentRating season episode artworkId seriesYear episodeTitle airDate year device streamKbps runtime at stopped offsetSeconds seconds"},
  seerr:{people:"id plexId names username name",requests:"id mediaId requestedById status createdAt type is4k serverId",media:"id tmdbId mediaType tvdbId status status4k ratingKey ratingKey4k serviceId serviceId4k title name year releaseDate firstAirDate release_date first_air_date",seasons:"requestId seasonNumber"},
  radarr:{movies:"Id MovieFileId Title Year TmdbId MovieMetadataId poster",files:"Id Size"},
  sonarr:{series:"Id TvdbId Title Year TmdbId Added Tags Seasons poster",tags:"Id Label",episodes:"SeriesId EpisodeFileId SeasonNumber EpisodeNumber Title AirDateUtc AirDate IsSpecial IsExtra EpisodeType",files:"Id Size runtime DateAdded"}
};
const portableNumberFields=new Set("id Id plexId season episode seriesYear year streamKbps runtime at stopped offsetSeconds seconds mediaId requestedById status status4k is4k serverId tmdbId tvdbId serviceId serviceId4k requestId seasonNumber MovieFileId Year TmdbId MovieMetadataId TvdbId Size SeriesId EpisodeFileId SeasonNumber EpisodeNumber IsSpecial IsExtra".split(" "));
function portableTableRow(row,fields,table) {
  backupCheck(backupObject(row));
  const result={};
  for (const key of fields) {
    const value=row[key];
    if (value==null) continue;
    if (key==="id" && table==="people") {
      backupCheck(/^\d{1,20}$/.test(value)); result.id=String(value);
    } else if (key==="owner") {
      backupCheck(/^plex:\d{1,20}$/.test(value)); result.owner=value;
    } else if (key==="poster") {
      const poster=playbackArtwork.storedImage(value);
      if (poster) result.poster=poster;
    } else if (key==="names") {
      result.names=backupList(value).map(v=>backupText(v)).filter(Boolean);
    } else if (key==="Tags" || key==="Seasons") {
      // Sonarr season objects and tags can contain unrelated metadata.
      let items;
      try {items=JSON.parse(value);} catch {}
      if (!Array.isArray(items)) {result[key]="null"; continue;}
      if (key==="Tags") result.Tags=JSON.stringify(items.filter(Number.isSafeInteger));
      else result.Seasons=JSON.stringify(items.map(s=>({seasonNumber:Number.isSafeInteger(s?.seasonNumber ?? s?.SeasonNumber) ? s.seasonNumber ?? s.SeasonNumber : null})));
    } else if (key==="runtime" && table==="files") {
      if (typeof value==="string" && /^\d+:[0-5]\d:[0-5]\d(?:\.\d+)?$/.test(value)) result[key]=value;
    } else if (portableNumberFields.has(key)) {
      backupCheck(typeof value==="number" || typeof value==="boolean" || typeof value==="string" && /^-?\d+(?:\.\d+)?$/.test(value));
      const n=Number(value); backupCheck(Number.isFinite(n)); result[key]=n;
    } else if (key==="ratingKey" || key==="ratingKey4k" || key==="rating" || key==="parentRating") {
      result[key]=/^\d{1,20}$/.test(value) ? String(value) : "";
    } else if (key==="EpisodeType" && Number.isSafeInteger(value)) {
      result[key]=value;
    } else if (key==="artworkId") {
      if (/^(?:(?:tmdb|tvdb):\d+|imdb:tt\d+)$/.test(value)) result[key]=value;
    } else {
      result[key]=backupText(value);
    }
  }
  const identifiers={people:"id",plays:"id",media:"id",requests:"id",movies:"Id",series:"Id",files:"Id",tags:"Id",seasons:"requestId",episodes:"SeriesId"};
  const identifier=result[identifiers[table]];
  backupCheck(table==="people" ? typeof identifier==="string" : Number.isSafeInteger(identifier));
  if (table==="files") backupCheck(Number.isSafeInteger(result.Size) && result.Size>=0);
  if (table==="requests") backupCheck(Number.isSafeInteger(result.mediaId) && Number.isSafeInteger(result.requestedById));
  if (table==="people") result.name ||= "Viewer "+result.id;
  if (table==="plays") {
    backupCheck(result.owner && typeof result.at==="number" && typeof result.seconds==="number" && typeof result.type==="string");
    result.title ||= "Untitled"; result.group ||= result.title;
  }
  return result;
}
function portableSources(sources,readingFile) {
  backupCheck(backupObject(sources) && Object.keys(sources).length>0);
  const clean={};
  for (const [id,data] of Object.entries(sources)) {
    backupCheck(Object.hasOwn(portableTables,id) && backupObject(data));
    const source={instance:String(data.instance ?? "0")};
    backupCheck(/^\d+$/.test(source.instance));
    for (const [table,columns] of Object.entries(portableTables[id])) {
      const raw=data[table] ?? (!readingFile && table==="tags" ? [] : undefined);
      const input=raw instanceof Map ? [...raw.values()] : backupList(raw);
      const fields=columns.split(" ");
      // The only tag labels used by Playback identify a requester.
      const selected=table==="tags" ? input.filter(row=>/^\d+-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row?.Label)) : input;
      const records=selected.map(row=>portableTableRow(row,fields,table));
      const mapKey=table==="media" ? "id" : table==="files" || table==="tags" ? "Id" : "";
      source[table]=readingFile && mapKey ? byId(records,mapKey) : records;
      if (readingFile && mapKey) backupCheck(records.length===source[table].size);
    }
    if (id==="tautulli") {
      const names=data.missingSeriesNames instanceof Set ? [...data.missingSeriesNames] : backupList(data.missingSeriesNames ?? (!readingFile ? [] : undefined));
      const safe=names.map(v=>backupText(v,"Untitled"));
      source.missingSeriesNames=readingFile ? new Set(safe) : safe;
      if (Number.isSafeInteger(data.sourceBytes) && data.sourceBytes>0) source.sourceBytes=data.sourceBytes;
    }
    clean[id]=source;
  }
  return clean;
}
function audienceRecords(sources) {
  return [["plex",sources.tautulli],["seerr",sources.seerr]].flatMap(([prefix,source])=>
    (source?.people || []).map(person=>({key:prefix+":"+person.id,name:person.name,username:person.username || "",plexId:prefix==="seerr" && person.plexId!=null ? String(person.plexId) : ""})));
}
const audienceFlags={hidden:"visibility",skipRecap:"recap-exclusions",skipStats:"global-exclusions"};
function cleanViewerSetting(row) {
  backupCheck(backupObject(row) && /^(plex|seerr):\d+$/.test(row.key));
  const p={key:row.key,name:backupText(row.name),username:backupText(row.username),alias:backupText(row.alias,"",80),
    parent:row.parent || "",plexId:row.plexId || "",mapping:row.mapping || ""};
  backupCheck(typeof p.parent==="string" && typeof p.plexId==="string" && typeof p.mapping==="string");
  backupCheck(!p.parent || /^plex:\d+$/.test(p.parent) && p.parent!==p.key);
  backupCheck(!p.plexId || /^\d+$/.test(p.plexId));
  backupCheck(!p.mapping || row.key.startsWith("seerr:") && /^(none|\d+)$/.test(p.mapping));
  for (const flag of Object.keys(audienceFlags)) {backupCheck(typeof row[flag]==="boolean");p[flag]=row[flag];}
  return p;
}
function exportViewerSettings() {
  const rows=new Map(pendingViewerSettings.map(person=>[person.key,person]));
  for (const user of audienceRecords(backups)) {
    const profile=workspacePrefs.profiles[user.key];
    const row={...user,alias:profile?.alias || "",parent:profile?.parent || "",
      mapping:user.key.startsWith("seerr:") ? offlineReview.mappings[user.key.slice(6)] || "" : ""};
    for (const [flag,pref] of Object.entries(audienceFlags)) row[flag]=workspacePrefs[pref].includes(user.key);
    rows.set(row.key,cleanViewerSetting(row));
  }
  return [...rows.values()];
}
function matchViewerSettings(rows,sources,replace=false) {
  const people=audienceRecords(sources), keys=new Map(people.map(p=>[p.key,p]));
  const byName=new Map();
  for (const person of people.filter(p=>p.key.startsWith("seerr:"))) {
    for (const name of new Set([person.username,person.name].filter(Boolean).map(s=>s.toLowerCase()))) {
      byName.set(name,byName.has(name)?null:person);
    }
  }
  const prefs=replace ? {profiles:{},visibility:[],"recap-exclusions":[],"global-exclusions":[]} : structuredClone(workspacePrefs);
  const mappings=replace ? {} : {...offlineReview.mappings}, pending=[];
  const matches=rows.map(row=>{
    if (row.key.startsWith("plex:")) {
      const direct=keys.get(row.key);
      // Some older databases reuse local IDs such as zero for the server owner.
      if (direct && row.username && direct.username && row.username.toLowerCase()!==direct.username.toLowerCase()) return null;
      return direct;
    }
    const direct=keys.get(row.key);
    if (direct && !(row.plexId && direct.plexId && row.plexId!==direct.plexId) && ((row.plexId && row.plexId===direct.plexId) || (row.username && row.username.toLowerCase()===direct.username.toLowerCase()) ||
      (!row.username && row.name && row.name===direct.name))) return direct;
    const candidate=byName.get((row.username || row.name).toLowerCase());
    return candidate && !(row.plexId && candidate.plexId && row.plexId!==candidate.plexId) ? candidate : null;
  });
  const counts=new Map();
  for (const user of matches) if (user) counts.set(user.key,(counts.get(user.key) || 0)+1);
  rows.forEach((row,index)=>{
    const user=matches[index];
    if (!user || counts.get(user.key)>1) {pending.push(row);return;}
    const key=user.key;
    if (row.alias || row.parent) prefs.profiles[key]={alias:row.alias,parent:row.parent};
    else delete prefs.profiles[key];
    for (const [flag,pref] of Object.entries(audienceFlags)) {
      const set=new Set(prefs[pref]);
      if (row[flag]) set.add(key); else set.delete(key);
      prefs[pref]=[...set];
    }
    if (key.startsWith("seerr:")) {
      if (row.mapping) mappings[key.slice(6)]=row.mapping; else delete mappings[key.slice(6)];
    }
  });
  return {prefs,mappings,pending};
}
function applyViewerTemplate(projected) {
  Object.assign(workspacePrefs,projected.prefs);
  offlineReview.mappings=projected.mappings;
  pendingViewerSettings=projected.pending;
  hidden=new Set(workspacePrefs.visibility);
}
function cleanBackupSettings(s) {
  backupCheck(backupObject(s) && backupObject(s.branding) && backupObject(s.completion) && backupObject(s.comparison));
  const brand={serverName:backupText(s.branding.serverName,"",100),reportName:backupText(s.branding.reportName,"",100),configured:s.branding.configured===true};
  backupCheck(brand.serverName && brand.reportName && ["wrapped","replay"].includes(s.format));
  backupCheck(validThreshold(s.completion.movie) && validThreshold(s.completion.episode) && typeof s.artwork==="boolean");
  const comparison={};
  for (const key of Object.keys(comparisonOptions)) {backupCheck(typeof s.comparison[key]==="boolean");comparison[key]=s.comparison[key];}
  const seen=new Set();
  const rows=backupList(s.layout).map(row=>{
    backupCheck(backupObject(row) && sections.has(row.id) && !seen.has(row.id) && typeof row.enabled==="boolean");
    seen.add(row.id);
    const l=row.limit;
    backupCheck(sections.get(row.id).limit===null ? l===null : l==="" || Number.isSafeInteger(l) && l>=1);
    return {id:row.id,enabled:row.enabled,limit:l};
  });
  const people=backupList(s.viewers).map(cleanViewerSetting), ids=new Set(people.map(p=>p.key));
  backupCheck(ids.size===people.length);
  return {branding:brand,format:s.format,completion:{movie:s.completion.movie,episode:s.completion.episode},
    comparison,layout:[...rows,...layout.filter(row=>!seen.has(row.id))],viewers:people,artwork:s.artwork};
}
function applyReportSettings(s) {
  branding=s.branding;reportFormat=s.format;layout=s.layout;
  Object.assign(completion,s.completion);Object.assign(comparisonOptions,s.comparison);
  playbackArtwork.setEnabled(s.artwork);
  $("overview-format").innerHTML=formatPicker(reportFormat);
  try {
    localStorage.setItem(brandKey,JSON.stringify(branding)); localStorage.setItem(formatKey,reportFormat);
    localStorage.setItem(thresholdKey,JSON.stringify(completion)); localStorage.setItem("playback-report-layout",JSON.stringify(layout));
    localStorage.setItem("playback-comparison",JSON.stringify(comparisonOptions));
  } catch {}
}
function portableRequestReview(value) {
  backupCheck(backupObject(value));
  const out={};
  for (const [key,choice] of Object.entries(value)) {
    backupCheck(/^(\d+|sonarr:\d+:\d+:\d+)$/.test(key) && ["fulfilled","unfulfilled"].includes(choice));
    out[key]=choice;
  }
  return out;
}
function makeWorkspaceBackup(kind) {
  const settings=cleanBackupSettings({branding,format:reportFormat,completion,comparison:comparisonOptions,layout,viewers:exportViewerSettings(),artwork:playbackArtwork.enabled});
  const file={format:workspaceBackupFormat,version:1,kind,settings};
  if (kind==="workspace") {
    file.sources=portableSources(backups,false);
    file.importedAt=importedAt;
    file.requestReview=portableRequestReview(offlineReview.requests);
    file.playbackReview=exportPlaybackReview();
    file.posterChoices=playbackArtwork.cleanChoices(playbackArtwork.getChoices());
  }
  return file;
}
function parseWorkspaceBackup(file) {
  if (file?.format!==workspaceBackupFormat) throw Error("Select a Playback settings or workspace backup (.playback.json).");
  if (file.version!==1) throw Error("This Playback backup version is unsupported.");
  backupCheck(["settings","workspace"].includes(file.kind));
  const stage={kind:file.kind,settings:cleanBackupSettings(file.settings)};
  if (file.kind==="workspace") {
    stage.sources=portableSources(file.sources,true);
    stage.requests=offlineRequests(stage.sources);
    stage.episodes=offlineRegularEpisodes(stage.sources.sonarr);
    backupCheck(typeof file.importedAt==="string" && Number.isFinite(Date.parse(file.importedAt)));
    stage.importedAt=new Date(file.importedAt).toISOString();
    stage.requestReview=portableRequestReview(file.requestReview);
    stage.playbackReview=validatePlaybackReview(file.playbackReview);
    stage.choices=playbackArtwork.cleanChoices(backupList(file.posterChoices));
  }
  return stage;
}

async function restorePortableWorkspace(stage,remember) {
  const full=stage.kind==="workspace", sources=full ? stage.sources : {...backups};
  const audience=matchViewerSettings(stage.settings.viewers,sources,full);
  const reviews={requests:full ? stage.requestReview : offlineReview.requests,mappings:audience.mappings};
  const review=full ? stage.playbackReview : exportPlaybackReview();
  const choices=full ? stage.choices : playbackArtwork.getChoices();
  const time=full ? stage.importedAt : importedAt;
  // Commit the complete replacement atomically before changing the current tab.
  await cacheWrites;
  const sizes=Object.fromEntries(Object.entries(sources).map(([id,data])=>[id,estimateReportBytes(data)]));
  const saved=new Date().toISOString();
  if (remember) {
    requestRetention();
    await savedWorkspaceStore.write({prefs:audience.prefs,review:reviews,playbackReview:review,
      pendingViewers:audience.pending,artwork:stage.settings.artwork,choices,services:Object.keys(sources),
      sizes,importedAt:time,savedAt:saved,settingsOnly:!Object.keys(sources).length},sources);
  } else if (savedAt || recoverableCache) {
    await savedWorkspaceStore.write(null);
  }
  rememberWorkspace=remember; recoverableCache=remember; savedAt=remember ? saved : "";
  savedSizes=remember ? sizes : {};savedSources=remember ? {...sources} : {};storageError="";
  applyViewerTemplate(audience);
  applyReportSettings(stage.settings);
  if (remember) $("discard-import").hidden=false;
  if (full) {
    offlineReview.requests=reviews.requests;
    dataset=null;ranking=null;audit=null;
    for (const set of [excluded.plays,excluded.requests,shortExclusions,marked]) set.clear();
    importPlaybackReview(review);
    installBackups(sources,time,stage.requests,stage.episodes);
    playbackArtwork.restoreChoices(choices);
  }
  // Recompute any open recap using the restored audience and report preferences.
  dataset=null;ranking=null;audit=null;
  if (full && backups.tautulli) await openImportedRecaps(); else await live();
  updateStorageMessage();
}
function workspaceBackupPanel() {
  return `<section class="panel"><div class="panel-head"><div><h2>Back up workspace</h2>
    <p>Download a private file to reuse your viewer choices, aliases and report settings. A full workspace also includes viewing history for all imported users, request and library records, and your review choices. Keep it with your private backups.</p></div></div>
    <div class="connection-actions"><button type="button" class="secondary" data-download-workspace="settings">Export settings only</button>
    <button type="button" class="secondary" data-download-workspace="workspace" ${Object.keys(backups).length?"":"disabled"}>Export settings + recap data</button>
    <button type="button" class="ghost" data-restore-workspace>Restore backup</button></div></section>`;
}
function openWorkspaceRestore() {
  if (document.getElementById("workspace-restore") || importing || discarding) return;
  const dialog=document.createElement("dialog");
  dialog.id="workspace-restore";dialog.setAttribute("aria-labelledby","workspace-restore-title");
  dialog.innerHTML=`<form><div class="dialog-head"><h2 id="workspace-restore-title">Restore backup</h2>
    <button class="ghost" type="button" data-cancel aria-label="Close">✕</button></div>
    <div class="viewer-setup-body"><label>Playback backup file<input type="file" accept=".json,application/json" required></label>
    <p data-summary aria-live="polite">Choose a .playback.json file to preview what will be restored.</p>
    <label><input type="checkbox" data-remember ${rememberWorkspace?"checked":""}> Remember this workspace on this device</label>
    <p data-error role="alert"></p></div><div class="viewer-setup-actions"><button type="button" class="ghost" data-cancel>Cancel</button>
    <button type="submit" class="primary" disabled>Restore</button></div></form>`;
  document.body.append(dialog);
  const input=dialog.querySelector('[type="file"]'), button=dialog.querySelector('[type="submit"]');
  const summary=dialog.querySelector("[data-summary]"), error=dialog.querySelector("[data-error]");
  let stage,reading=0,working=false,startedOutside=false;
  function outside(event) {
    if (event.target!==dialog) return false;
    const box=dialog.getBoundingClientRect();
    return event.clientX<box.left || event.clientY<box.top || event.clientX>=box.right || event.clientY>=box.bottom;
  }
  dialog.addEventListener("pointerdown",event=>{startedOutside=outside(event);});
  dialog.addEventListener("click",event=>{
    if (working) return;
    if (event.target.closest("[data-cancel]") || (startedOutside && outside(event))) dialog.close();
  });
  dialog.addEventListener("cancel",event=>{if (working) event.preventDefault();});
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  input.addEventListener("change",async()=>{
    const generation=++reading;stage=null;button.disabled=true;error.textContent="";
    const file=input.files[0];
    if (!file) {summary.textContent="Choose a Playback backup.";return;}
    summary.textContent="Checking your backup on this device…";
    try {
      let parsed;
      try {parsed=JSON.parse(await file.text());} catch {throw Error("Choose a valid Playback JSON backup.");}
      if (generation!==reading || !dialog.open) return;
      const validated=parseWorkspaceBackup(parsed), full=validated.kind==="workspace";
      const counts=full ? Object.keys(validated.sources).map(k=>k==="seerr"?"Seerr":k[0].toUpperCase()+k.slice(1)).join(", ") : "";
      const viewers=countLabel(validated.settings.viewers.length,"account");
      summary.textContent=full
        ? "Replace the current workspace and its review choices with "+counts+" data and settings for "+viewers+"? This backup contains "+countLabel(validated.sources.tautulli?.plays.length || 0,"viewing session")+"."
        : "Apply report settings and choices for "+viewers+"? Matching accounts receive their saved choices. You can open a database after restoring settings.";
      button.textContent=full ? "Replace workspace" : "Apply settings";stage=validated;button.disabled=false;
    } catch (e) {if (generation===reading) {summary.textContent="";error.textContent=e.message;}}
  });
  dialog.querySelector("form").addEventListener("submit",async event=>{
    event.preventDefault();
    if (!stage || working || importing || discarding) return;
    working=true;importing=true;input.disabled=true;button.disabled=true;error.textContent="";
    try {
      await restorePortableWorkspace(stage,dialog.querySelector("[data-remember]").checked);
      dialog.close();
      tell(stage.kind==="settings" && !backups.tautulli ? "Settings restored. Open a Tautulli database to use them." : "Backup restored.");
    } catch (e) {error.textContent=e.message || "Playback couldn’t restore this backup.";}
    finally {working=false;importing=false;input.disabled=false;button.disabled=false;}
  });
  dialog.showModal();
}
document.addEventListener("click",event=>{
  if (event.target.closest("[data-restore-workspace]")) {openWorkspaceRestore();return;}
  const action=event.target.closest("[data-download-workspace]");
  if (!action || importing || discarding) return;
  try {
    const kind=action.dataset.downloadWorkspace, backup=makeWorkspaceBackup(kind);
    const blob=new Blob([JSON.stringify(backup)],{type:"application/json"});
    const url=URL.createObjectURL(blob), link=document.createElement("a");
    link.href=url;link.download="Playback-"+kind+"-"+new Date().toISOString().slice(0,10)+".playback.json";
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
    tell(kind==="workspace" ? "Workspace downloaded. Keep this private file with your backups." : "Settings downloaded.");
  } catch (e) {tell(e.message);}
});
