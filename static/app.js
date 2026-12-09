import {createPlaybackPdfCanvas, downloadPlaybackPdf} from "./pdf-download.js";
import {renderReportPdf} from "./report-pdf.js";
import {recordingFormat, recordRecap} from "./recap-video.js";
import {showReplayReel} from "./replay-reel.js";
import {createStoryLink,localStoryLinkMaker,playbackTabIcon} from "./story-link.js";
import {createHostedRecap,hostedRecapGeneratorSource} from "./hosted-recap.js";
import {drawShareCard, describeShareCard, registerShareCard} from "./share-card.js";
import {demoReport, demoUsers, demoPosterStyles} from "./demo.js";
import {prepareViewingHistory, mountViewingHistory, viewingHistoryCss} from "./history.js";
import {mountActivityReview} from "./activity.js";

const offline = globalThis.playbackOffline;
const samplePage = !!offline && location.hash === "#/sample";
const $ = id => document.getElementById(id);
const escape = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[char]);
const today = new Date();
const historyOrigin = "2024-12-14";
const allUsers = {id:"all", name:"All users"};
const dateKey = date => [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
const catalogAsOf = dateKey(today);
const day = shorthand => new Date(shorthand.slice(0,10) + "T00:00:00").toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
const playDay = stamp => new Date(stamp * 1000).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
const formatBytes = value => value === null ? "Unknown" : value === 0 ? "0 GB" :
  value < 1e9 ? (value / 1e6).toLocaleString(undefined,{maximumFractionDigits:2}) + " MB" :
    (value / (value >= 1e12 ? 1e12 : 1e9)).toLocaleString(undefined,{maximumFractionDigits:2}) + (value >= 1e12 ? " TB" : " GB");
function daysAndHours(seconds) {
  const wholeHours = Math.floor(seconds / 3600), days = Math.floor(wholeHours / 24), remainder = wholeHours % 24;
  return days.toLocaleString()+" day"+(days === 1 ? "" : "s")+", "+remainder+" hour"+(remainder === 1 ? "" : "s");
}
const countLabel = (n,unit) => n.toLocaleString()+" "+unit+(n===1 ? "" : "s");
const hourLabel = seconds => countLabel(Math.round(seconds/360)/10,"hour");
const hours = seconds => seconds >= 86400 ? daysAndHours(seconds) : hourLabel(seconds);
function coverWatchTime(seconds) {
  if (seconds>=86400) return daysAndHours(seconds);
  if (seconds>0 && seconds<3600) return "Less than 1 hour";
  return countLabel(Math.floor(seconds/3600),"hour");
}
const pages = {
  setup: ["Set up Playback","Choose how to start your workspace."],
  overview: ["Recaps","Review viewing highlights for the selected period."],
  repeats: ["Repeat viewing","Inspect individual sessions for each movie or episode in the selected period."],
  shortplays: ["Under 5% playback","Review movies and episodes with less than 5% of their runtime played across sessions in this report period."],
  activity: ["Viewing Activity","Review sessions and choose which plays count toward a recap."],
  history: ["Viewing history","Browse playback sessions across your visible Plex accounts."],
  requests: ["Requests & storage","Review each request and its currently matched media files."],
  issues: ["Unmatched requests & storage issues","Review all requesters for missing files, unmatched requests, and aired episodes missing from requested seasons."],
  users: ["Users","Inspect the selected Plex account’s all-time playback, Seerr requests, and Sonarr requester tags."],
  connections: ["Sources","Manage the data used for your recaps."],
};
const viewPaths={overview:"recaps",connections:"sources",repeats:"analysis/repeats",shortplays:"analysis/under-5",
  requests:"analysis/requests",issues:"analysis/unmatched"};
const analysisPages=["repeats","shortplays","requests","issues"];
function routeFromUrl() {
  const route = location.hash.slice(2);
  if (route==="analysis") return "repeats";
  if (["restore","sources/optional","sources/tautulli","sources/live"].includes(route)) return "connections";
  if (Object.hasOwn(pages,route)) return route;
  return Object.keys(viewPaths).find(key=>viewPaths[key]===route) || "overview";
}
let mode = "demo", connection = {}, view = routeFromUrl(), users = {plex:[],seerr:[]};
let demoSelected=false;
function hasSources() {
  return offline ? offline.hasSources() : Object.values(connection).some(Boolean);
}
function workspaceRoute() {
  const route=routeFromUrl();
  if (!hasSources() && !demoSelected && route!=="connections") {
    if (location.hash!=="#/setup") history.replaceState(null,"","#/setup");
    return "setup";
  }
  return route;
}
let ready = false;
let storageUpdated, ranking, rankVersion = 0, reportVersion = 0;
let dataset, query = "", periodOnly = false, page = 0, busy = false;
const excluded = {plays: new Set(), requests: new Set()};
const marked = new Set();
const pageSize = 40;

let urls = {}, testResults = {};
function flagSessions(rows) {
  const seen = new Set();
  for (const row of rows) {
    const signature = JSON.stringify([row.sourceOwner || row.owner,row.rating || row.title,row.at,row.seconds,row.device]);
    if (seen.has(signature)) row.flag = "Duplicate session";
    else if (row.seconds <= 0) row.flag = "Zero watch time";
    else if (row.runtime && row.seconds > row.runtime * 1.5) row.flag = "Over 150% of runtime";
    else if (row.stopped && (row.seconds > row.stopped - row.at + 60)) row.flag = "Duration exceeds elapsed time";
    seen.add(signature);
  }
}
// Review choices follow the original account and record across report scopes.
// Include the start time so a reused history ID cannot inherit an old choice.
const playbackReview = new Map();
const reportPlayIds = new Map();
let reviewSavePending=false;
function reviewKey(kind,row) {
  const owner=kind==="play" ? row.sourceOwner || row.owner :
    row.requester!=null ? "seerr:"+row.requester : row.sourceOwner || row.owner;
  return JSON.stringify([kind,owner,String(row.sourceId ?? row.id),kind==="play" ? Number(row.at) : 0]);
}
function exportPlaybackReview() {
  return Array.from(playbackReview,([key,state])=>[...JSON.parse(key),state])
    .filter(([,owner])=>owner && !owner.startsWith("demo:"));
}
function validatePlaybackReview(rows) {
  if (!Array.isArray(rows)) throw Error("Invalid playback review records.");
  const keys=new Set();
  return rows.map(row=>{
    if (!Array.isArray(row) || row.length!==5) throw Error("Invalid playback review record.");
    const [kind,owner,id,at,state]=row;
    const play=kind==="play";
    if (!["play","request","mark"].includes(kind) || typeof owner!=="string" ||
        !(play ? /^plex:[0-9]{1,24}$/ : /^seerr:[0-9]{1,24}$/).test(owner) ||
        typeof id!=="string" || !(play ? /^\d{1,24}$/ : /^(?:\d{1,24}|sonarr:\d{1,24}:\d{1,24}:\d{1,24})$/).test(id) ||
        !Number.isSafeInteger(at) || at<0 || (!play && at!==0) ||
        !(play ? ["include","exclude","short"] : kind==="request" ? ["exclude"] : ["mark"]).includes(state))
      throw Error("Invalid playback review record.");
    const key=JSON.stringify(row.slice(0,4));
    if (keys.has(key)) throw Error("Duplicate playback review record.");
    keys.add(key);
    return [kind,owner,id,at,state];
  });
}
function importPlaybackReview(rows) {
  const entries=validatePlaybackReview(rows).map(row=>[JSON.stringify(row.slice(0,4)),row[4]]);
  playbackReview.clear();
  for (const [key,state] of entries) playbackReview.set(key,state);
}
function recordReview(key,state) {
  if (state===playbackReview.get(key)) return;
  if (state) playbackReview.set(key,state); else playbackReview.delete(key);
  if (offline && rememberWorkspace && !reviewSavePending) {
    reviewSavePending=true;
    queueMicrotask(()=>{reviewSavePending=false; saveWorkspace();});
  }
}
function getActivityIncluded(row) {
  const choice=playbackReview.get(reviewKey("play",row));
  return choice ? choice==="include" : !row.flag;
}
function mirrorPlayReview(id,choice,flag) {
  if (choice==="short") shortExclusions.add(id); else shortExclusions.delete(id);
  if (choice==="exclude" || choice==="short" || (!choice && flag)) excluded.plays.add(id);
  else excluded.plays.delete(id);
}
function setActivityIncluded(row,include,short=false) {
  const key=reviewKey("play",row);
  const choice=include ? (row.flag ? "include" : undefined) : (short ? "short" : "exclude");
  recordReview(key,choice);
  const reportRow=reportPlayIds.get(key);
  if (reportRow) mirrorPlayReview(reportRow.id,choice,reportRow.flag);
}
function setRequestIncluded(row,include) {
  recordReview(reviewKey("request",row),include ? undefined : "exclude");
  if (include) excluded.requests.delete(row.id); else excluded.requests.add(row.id);
}
function restoreReportReview(report,selection) {
  for (const set of [excluded.plays,excluded.requests,marked,shortExclusions]) set.clear();
  reportPlayIds.clear();
  for (const row of report.plays) {
    row.sourceOwner ??= row.owner || plexKey(selection.plex);
    const key=reviewKey("play",row);
    reportPlayIds.set(key,row);
    mirrorPlayReview(row.id,playbackReview.get(key),row.flag);
  }
  for (const row of report.requests) {
    row.sourceOwner ??= row.owner || plexKey(selection.plex);
    if (playbackReview.has(reviewKey("request",row))) excluded.requests.add(row.id);
    if (playbackReview.has(reviewKey("mark",row))) marked.add(String(row.id));
  }
}
const periodPlay = row => {
  const date = dateKey(new Date(row.at * 1000));
  return date >= dataset.start && date <= dataset.end;
};
let branding={serverName:"Plex",reportName:"Plex Rewind",configured:false};
const brandKey="playback-report-branding-v1";
const formatKey="playback-report-format-v1";
let reportFormat="replay";
try { if (!samplePage && localStorage.getItem(formatKey)==="wrapped") reportFormat="wrapped"; } catch {}

function formatPicker(format) {
  const choices=[["replay","Replay"],["wrapped","Wrapped"]];
  return `<div class="recap-format-picker" role="group" aria-label="Presentation style"><span aria-hidden="true">Presentation</span>
    <div class="recap-format-options">${choices.map(([value,label])=>`<button type="button" data-report-format="${value}" aria-pressed="${value===format}"><i aria-hidden="true"></i>${label}</button>`).join("")}</div></div>`;
}

function bindReportFormat(root,select) {
  root.addEventListener("click",event=>{
    const button=event.target.closest("[data-report-format]");
    if (!button) return;
    const format=button.dataset.reportFormat;
    if ((format!=="replay" && format!=="wrapped") || format===reportFormat) return;
    select(format);
    for (const choice of root.querySelectorAll("[data-report-format]")) {
      choice.setAttribute("aria-pressed",String(choice.dataset.reportFormat===format));
    }
  });
}

$("overview-format").innerHTML=formatPicker(reportFormat);
if (!samplePage) bindReportFormat(document,format=>{
  reportFormat=format;
  try { localStorage.setItem(formatKey,format); } catch {}
  if (view==="overview" && dataset) render();
  if ($("preview").open && previewType==="wrapped") {
    viewerSharingRevision++;
    clearHostedRecapResult();
    resetVideo();
    $("video-output")?.replaceChildren();
    $("story-result")?.replaceChildren();
    $("preview-body").innerHTML=previewWrappedReport();
  }
});

async function loadBranding() {
  if (offline) {
    try {
      const saved=JSON.parse(localStorage.getItem(brandKey));
      if (saved?.reportName && saved?.serverName) branding=saved;
    } catch {}
  } else {
    branding=await get("/api/branding");
  }
}

function brandOptions(name) {
  const server=name.trim() || "Plex";
  return [["rewind",server+" Rewind"],["wrapped",server+" Wrapped"],["plex-rewind","Plex Rewind"],
    ["plex-wrapped","Plex Wrapped"],["year","Year in Review"],["custom","Custom name…"]];
}

function showBrandStyles(style) {
  const items=brandOptions($("brand-server").value);
  // Keep the selected option even when its label duplicates a suggestion.
  const choices=new Map();
  for (const [id,name] of items) {
    if (!choices.has(name) || id===style) choices.set(name,{id,name});
  }
  options($("brand-style"),[...choices.values()]);
  $("brand-style").value=style;
  $("brand-custom-field").hidden=style!=="custom";
  $("brand-custom").required=style==="custom";
}

function editBranding() {
  $("brand-server").value=branding.serverName;
  $("brand-custom").value=branding.reportName;
  const match=brandOptions(branding.serverName).find(([,name])=>name===branding.reportName);
  showBrandStyles(match?.[0] || "custom");
  $("brand-error").hidden=true;
  $("branding-dialog").showModal();
}

$("edit-branding").addEventListener("click",()=>{
  $("options-dialog").close();
  editBranding();
});
$("branding-close").addEventListener("click",()=>$("branding-dialog").close());
$("brand-server").addEventListener("input",()=>showBrandStyles($("brand-style").value));
$("brand-style").addEventListener("change",()=>{
  showBrandStyles($("brand-style").value);
  if ($("brand-style").value==="custom") $("brand-custom").focus();
});
$("branding-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const serverName=$("brand-server").value.trim();
  const reportName=$("brand-style").value==="custom" ? $("brand-custom").value.trim() : $("brand-style").selectedOptions[0].text;
  const submit=event.currentTarget.querySelector("button[type=submit]");
  submit.disabled=true;
  try {
    if (!serverName || !reportName) throw Error("Enter a server name and report name.");
    const next={serverName,reportName,configured:true};
    if (offline) {
      localStorage.setItem(brandKey,JSON.stringify(next));
      branding=next;
    } else {
      branding=await get("/api/branding",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(next)});
    }
    $("branding-dialog").close();
    render();
  } catch(error) {
    $("brand-error").textContent=error.message;
    $("brand-error").hidden=false;
  } finally { submit.disabled=false; }
});

const completion = {movie:97, episode:97};
const thresholdKey = "playback-completion-v1";
const validThreshold = n => Number.isInteger(n) && n >= 1 && n <= 100;
try {
  const saved = !samplePage && JSON.parse(localStorage.getItem(thresholdKey));
  for (const type of Object.keys(completion)) if (validThreshold(saved?.[type])) completion[type] = saved[type];
} catch {}
const threshold = type => (completion[type] ?? 97) / 100;

$("quick-options").addEventListener("click", () => {
  for (const type of Object.keys(completion)) $(type+"-threshold").value = completion[type];
  document.querySelectorAll("[data-compare]").forEach(input=>{input.checked=comparisonOptions[input.dataset.compare];});
  $("options-dialog").showModal();
});
$("options-close").addEventListener("click", () => $("options-dialog").close());
$("completion-options").addEventListener("submit", event => {
  event.preventDefault();
  const movie = $("movie-threshold").valueAsNumber, episode = $("episode-threshold").valueAsNumber;
  if (!validThreshold(movie) || !validThreshold(episode)) return;
  Object.assign(completion,{movie,episode});
  try { localStorage.setItem(thresholdKey,JSON.stringify(completion)); } catch {}
  document.querySelectorAll("[data-compare]").forEach(input=>{comparisonOptions[input.dataset.compare]=input.checked;});
  try { localStorage.setItem("playback-comparison",JSON.stringify(comparisonOptions)); } catch {}
  $("options-dialog").close();
  if(dataset) loadComparison(dataset);
  render();
});

function viewing(rows) {
  const titles = new Map();
  for (const row of rows) {
    const key = playKey(row);
    const item = titles.get(key) || {title:row.title, type:row.type, media:mediaIdentity(row),
      series:row.parentRating || row.group || row.title, fraction:0, sessions:0, unknown:false};
    item.sessions++;
    if (row.runtime > 0) item.fraction += row.seconds / row.runtime;
    else item.unknown = true;
    titles.set(key,item);
  }
  return [...titles.values()].map(item => ({...item,views:Math.floor(item.fraction + 1 - threshold(item.type) + 1e-9)}));
}
function matchesRequest(row,request,allSeasons=false) {
  const movie=request.type==="Movie";
  if (!request.plexKey && !request.files?.length && !(allSeasons && request.librarySeriesKey)) return false;
  if (request.owner && request.owner!==row.owner) return false;
  if (row.type!==(movie ? "movie" : "episode")) return false;
  const id=movie ? row.rating : row.parentRating;
  if (request.plexKey && id) {
    if (request.plexKey!==id) return false;
  } else {
    if (movie && request.year && row.year && Number(request.year)!==Number(row.year)) return false;
    if (row.group?.toLowerCase()!==request.title.toLowerCase()) return false;
  }
  if (movie || allSeasons || request.seriesTag || request.seasons.includes(Number(row.season))) return true;
  if (!request.hasSupplemental) return false;
  const slot=episodeNumberKey(row.season,row.episode);
  return !!slot && request.files.some(file=>file.episodes?.some(([s,e])=>episodeNumberKey(s,e)===slot));
}
function matchingPlays(request) {
  if (dataset.mode==="live" && !dataset.plex) return [];
  return included("plays").filter(row=>matchesRequest(row,request));
}
function partialProgress(item, prefix = "") {
  if (!item || item.views || item.unknown) return "";
  const percent = Math.floor(item.fraction*10000+1e-9)/100;
  const band = item.fraction > 0.5+1e-12 ? "partial-yellow" : "partial-red";
  const span = item.sessions === 1 ? "in 1 session" : `between ${item.sessions} sessions`;
  return `<strong class="${band}">${escape(prefix)}${percent}% complete ${span}</strong>`;
}
function viewingKnown(request) {
  if (dataset.mode==="live" && (!dataset.plex || !dataset.historyUpdated || request.owner?.startsWith("seerr:"))) return false;
  return Boolean(request.plexKey || (request.title && request.files?.length));
}
function watchLabel(request, matches) {
  const movie = request.type === "Movie";
  if (!matches.length) return viewingKnown(request) ? "Unwatched" : "Viewing unknown";
  const counts = movie ? viewing(matches) : creditedEpisodeTitles(episodeCredits(matches));
  const completed = counts.filter(item => item.views > 0);
  const repeats = counts.filter(item => item.views > 1);
  const partialText = counts.map(item => partialProgress(item,movie ? "" : item.title+" · ")).filter(Boolean).join("<br>");
  if (!completed.length) return partialText || "Played · runtime unknown";
  if (movie) {
    const total = completed.reduce((sum,item) => sum + item.views,0);
    return total > 1 ? `Rewatched · ${total} views` : "Watched · 1 view";
  }
  return `${completed.length} episode(s) watched` + (repeats.length ? ` · ${repeats.length} rewatched` : "") + (partialText ? "<br>"+partialText : "");
}
const shortExclusions = new Set();
function shortItems() {
  const rows=dataset.plays.filter(row=>periodPlay(row) && ["movie","episode"].includes(row.type));
  return groupRows(rows,playKey).map(sessions=>({sessions, estimate:viewing(sessions)[0]}))
    .filter(({estimate})=>!estimate.unknown && estimate.fraction < 0.05-1e-12)
    .sort((a,b)=>b.estimate.fraction-a.estimate.fraction || a.estimate.title.localeCompare(b.estimate.title));
}
function shortReview() {
  const items=shortItems();
  const sessions=items.flatMap(item=>item.sessions);
  const kept=sessions.filter(r=>!excluded.plays.has(r.id));
  return `<section class="panel"><div class="panel-head"><div><h2>${escape(dataset.user)} · ${items.length} titles</h2>
    <p>${escape(period())} · ${kept.length} included sessions · ${sessionDuration(kept.reduce((n,r)=>n+r.seconds,0))} toward Wrapped</p></div></div>
    <div class="tools"><button class="secondary" data-short-action="exclude" ${kept.length?"":"disabled"}>Exclude all from report</button>
    <button class="ghost" data-short-action="restore" ${sessions.some(r=>shortExclusions.has(r.id))?"":"disabled"}>Restore exclusions made here</button></div>
    ${items.length ? `<div class="table-wrap"><table><thead><tr><th>Title</th><th>Total playback</th><th>Watch time</th><th>Included sessions</th><th>Report</th></tr></thead><tbody>
    ${items.map(({sessions,estimate})=>{
      const count=sessions.filter(r=>!excluded.plays.has(r.id)).length;
      const restore=!count && sessions.some(r=>shortExclusions.has(r.id));
      return `<tr><td>${escape(estimate.title)}</td><td>${Math.floor(estimate.fraction*10000)/100}%</td>
      <td>${sessionDuration(sessions.reduce((n,r)=>n+r.seconds,0))}</td><td>${count} of ${sessions.length}</td>
      <td><button class="ghost" data-short-item="${escape(playKey(sessions[0]))}" data-short-action="${restore?"restore":"exclude"}" ${!restore&&!count?"disabled":""}>${restore?"Restore":count?"Exclude":"Excluded"}</button></td></tr>`;
    }).join("")}</tbody></table></div>` : '<p class="empty">No titles with known runtime fall below 5% in this period.</p>'}</section>`;
}

function sessionDuration(seconds) {
  if (seconds > 86400) return daysAndHours(seconds);
  const n = Math.round(seconds);
  return n >= 3600 ? `${Math.floor(n/3600)}h ${Math.floor(n%3600/60)}m ${n%60}s` : `${Math.floor(n/60)}m ${n%60}s`;
}

function analyzeSessions(rows) {
  const used = rows.filter(r => !excluded.plays.has(r.id));
  const estimate = viewing(used)[0];
  const full = used.filter(r => r.runtime > 0 && r.seconds >= r.runtime*threshold(r.type));
  let previousEnd = 0;
  const overlap = used.some(row => {
    const overlaps = row.at < previousEnd;
    previousEnd = Math.max(previousEnd, Number(row.stopped) || Number(row.at)+row.seconds);
    return overlaps;
  });
  let finding;
  if (!used.length) finding = "All sessions excluded";
  else if (overlap) finding = "Overlapping sessions · review timing";
  else if (full.length >= 2) finding = `${full.length} separate sessions each reached ${completion[used[0].type] ?? 97}% of runtime by watch time`;
  else if (estimate.unknown) finding = "Incomplete runtime data";
  else if (estimate.views >= 2) finding = "Multiple runtime equivalents · replay uncertain";
  else if (estimate.views === 1 && !full.length) finding = "Partial sessions add up to one estimated view";
  else if (estimate.views === 1) finding = "One full-length session";
  else finding = "Less than one completed view";
  return {finding, used, estimate};
}

function repeatAnalysis() {
  const groups = new Map();
  for (const row of dataset.plays.filter(periodPlay)) {
    const key = playKey(row);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  }
  const titles = [...groups.values()].filter(rows => rows.length > 1 && rows[0].title.toLowerCase().includes(query.toLowerCase()))
    .map(rows => {
      rows.sort((a,b) => a.at-b.at);
      return {rows,...analyzeSessions(rows)};
    }).sort((a,b) => (b.estimate?.views || 0)-(a.estimate?.views || 0) || b.rows.length-a.rows.length);
  const timestamp = at => new Date(Number(at)*1000).toLocaleString();
  return `<section class="panel"><div class="panel-head"><div><h2>${escape(dataset.user)} · ${titles.length} multi-session titles</h2>
    <p>${escape(period())} · Estimates use included watch time. Seeking or replaying a segment can change how much of the story was covered.</p></div></div>
    <div class="tools"><input id="search" type="search" placeholder="Search movie or episode" aria-label="Search multi-session titles" value="${escape(query)}"></div>
    ${titles.map(({rows,used,estimate,finding}) => `<details class="session-detail"><summary><strong>${escape(rows[0].title)}</strong> · ${rows.length} sessions<br><span>${escape(finding)}</span> ${partialProgress(estimate)}</summary>
    <p>${escape(sessionDuration(used.reduce((sum,r) => sum+r.seconds,0)))} included · ${estimate?.unknown ? "Known-runtime estimate" : "Estimated views"}: ${estimate?.views || 0}</p>
    <div class="table-wrap"><table><thead><tr><th>Started</th><th>Platform</th><th>Watch time / runtime</th><th>End position</th><th>Included</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${escape(timestamp(r.at))}</td><td>${escape(r.device)}</td><td>${sessionDuration(r.seconds)} / ${r.runtime ? sessionDuration(r.runtime) : "Unknown"}</td>
    <td>${r.endPercent != null && r.endPercent !== "" && Number.isFinite(Number(r.endPercent)) ? escape(r.endPercent)+"%" : "Unavailable"}</td>
    <td>${excluded.plays.has(r.id) ? "Excluded" : "Included"}${r.flag ? " · "+escape(r.flag) : ""}</td></tr>`).join("")}</tbody></table></div></details>`).join("") || '<p class="empty">No matching titles with multiple sessions in this period.</p>'}</section>`;
}

function tell(message = "") {
  $("message").textContent = message;
  $("message").hidden = !message;
}

async function get(path, options) {
  if (offline) return offline.get(path, options);
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not load the report.");
  return data;
}

function options(control, rows, first) {
  control.replaceChildren();
  if (first) control.add(new Option(first, ""));
  for (const row of rows) control.add(new Option(row.name, row.id));
}

let hidden = new Set(), globalExclusions = new Set(), recapExclusions = new Set();
let loadingUser = "";
let savingVisibility = false;

function requesterKey(requester) {
  if (mode === "demo") return "demo:"+requester.id;
  if (requester.plexId != null) return "plex:"+requester.plexId;
  if (requester.mapping) return "seerr:"+requester.id;
  const matches = users.plex.filter(p => requester.username && p.username?.toLowerCase() === requester.username.toLowerCase());
  return matches.length === 1 ? "plex:"+matches[0].id : "seerr:"+requester.id;
}

function plexRoster() {
  return mode === "demo" ? demoUsers.map((name,id) => ({name,id})) : users.plex;
}

function plexKey(id) { return (mode === "demo" ? "demo:" : "plex:")+id; }

let profiles = {};
const temporaryAliases=new Map();
function freshAlias(profileStore) {
  const used=new Set([...Object.values(profileStore).map(profile=>profile.alias),...temporaryAliases.values()]
    .filter(Boolean).map(name=>name.toLowerCase()));
  const adjectives="Amber Autumn Brisk Bronze Caramel Celestial Cobalt Copper Cosmic Crimson Dapper Daring Emerald Floating Frosty Golden Indigo Jade Jazzy Lilac Lunar Maple Midnight Mint Misty Neon Peppermint Quiet Radiant Ruby Silver Solar Starry Sunny Velvet Violet".split(" ");
  const nouns="Acorn Alpaca Badger Bear Beaver Bison Bobcat Comet Cricket Dolphin Dragon Dumpling Falcon Finch Firefly Fox Gecko Glider Goose Heron Koala Lantern Lark Lynx Magpie Meteor Moose Narwhal Otter Owl Panda Penguin Puffin Quokka Robin Sparrow Tiger Toucan Turtle Wombat".split(" ");
  const size=adjectives.length*nouns.length, start=Math.floor(Math.random()*size);
  for (let step=0;step<=used.size;step++) {
    const index=(start+step)%size;
    const base=adjectives[Math.floor(index/nouns.length)]+" "+nouns[index%nouns.length];
    const name=step<size ? base : base+" "+(1+Math.floor(step/size));
    if (!used.has(name.toLowerCase())) return name;
  }
}
function aliasFor(key) {
  const saved=profiles[key]?.alias?.trim();
  if (saved) return saved;
  if (!temporaryAliases.has(key)) temporaryAliases.set(key,freshAlias(profiles));
  return temporaryAliases.get(key);
}
function profileForm(key,account,accounts) {
  const parent = profiles[key]?.parent || "";
  const choices = [...accounts].filter(([other])=>other.startsWith("plex:") && other!==key && !profiles[other]?.parent);
  return `<form class="profile-form" data-profile="${escape(key)}"><label>Shared Wrapped alias <input name="alias" maxlength="80" value="${escape(aliasFor(key))}"></label>
  <button type="button" class="ghost" data-random-alias="${escape(key)}">Randomize alias</button>
  ${key.startsWith("plex:") ? `<label>Combine playback with <select name="parent"><option value="">Separate viewer</option>${choices.map(([id,a])=>`<option value="${escape(id)}" ${id===parent?"selected":""}>${escape(a.name)}</option>`).join("")}</select></label>` : ""}
  <button class="secondary" type="submit">Save profile</button></form>`;
}

function mappingPanel() {
  if (mode!=="live") return "";
  const unresolved=users.seerr.filter(u=>u.plexId==null).length;
  return `<details class="panel"><summary>Service user mappings · ${users.seerr.length-unresolved} of ${users.seerr.length} linked</summary>
  <p>Seerr owns the request. The linked Plex account supplies its Tautulli viewing history.</p>
  <div class="table-wrap"><table><thead><tr><th>Seerr requester</th><th>Plex / Tautulli viewer</th><th>Mapping</th></tr></thead><tbody>
  ${users.seerr.map(u=>`<tr><td>${escape(u.name)} · #${escape(u.id)}</td><td>${escape(users.plex.find(p=>String(p.id)===String(u.plexId))?.name || "Unlinked")}<small>${escape(u.mapping)}</small></td><td>
    <select data-review-kind="mappings" data-key="${escape(u.id)}" aria-label="Viewer mapping for ${escape(u.name)}"><option value="">Automatic</option><option value="none" ${u.mappingOverride==="none"?"selected":""}>Leave unlinked</option>
    ${users.plex.map(p=>`<option value="${escape(p.id)}" ${String(p.id)===u.mappingOverride?"selected":""}>${escape(p.name)} · #${escape(p.id)}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div></details>`;
}

function directory() {
  const accounts = new Map(plexRoster().map(p => [plexKey(p.id), {name:p.name,plex:p.id}]));
  for (const r of mode === "live" ? users.seerr : []) {
    const key = requesterKey(r);
    const account = accounts.get(key) || {name:r.name};
    account.requesters = [...(account.requesters || []),r.id];
    accounts.set(key,account);
  }
  const rows = [...accounts].sort((a,b) => a[1].name.localeCompare(b[1].name));
  const visibleRows=rows.filter(([key])=>!hidden.has(key));
  const hiddenRows=rows.filter(([key])=>hidden.has(key));
  const action=(key,a,visible)=>`<button class="ghost" data-show-user="${visible}" data-user-key="${escape(key)}" data-name="${escape(a.name)}" aria-label="${visible?"Show":"Hide"} ${escape(a.name)}" ${savingVisibility?"disabled":""}>${visible?"Show":"Hide"}</button>`;
  const setup=offline && users.plex?.length ? '<button class="secondary" type="button" data-edit-viewer-setup>Choose recap viewers</button>' : "";
  const importLink=offline && !users.plex?.length ? '<a href="#/sources">Open a Tautulli backup</a>' : "";
  return `${mappingPanel()}<section class="panel"><div class="panel-head"><div><h2>Visible users · ${visibleRows.length}</h2><p>${setup ? "Choose who can receive a recap and who contributes to server statistics." : "Visible users appear in report pickers and storage findings."}</p></div>${setup || importLink}</div>
  <div class="connection-list">${visibleRows.map(([key,a]) => `<div class="connection"><span><strong>${escape(a.name)}</strong><small> ${escape([a.plex != null && "Plex "+a.plex,a.requesters && "Seerr "+a.requesters.join(", ")].filter(Boolean).join(" · "))}</small></span>
  ${action(key,a,false)}<label><input type="checkbox" data-global="${escape(key)}" aria-label="Include ${escape(a.name)} in global stats" ${globalExclusions.has(key) ? "" : "checked"} ${savingVisibility ? "disabled" : ""}> Include in global stats</label>${profileForm(key,a,accounts)}</div>`).join("")}</div></section>
  ${dataset ? userInspection() : ""}
  <section class="panel hidden-users"><div class="panel-head"><h2>Hidden users · ${hiddenRows.length}</h2></div>
  <div class="connection-list">${hiddenRows.map(([key,a])=>`<div class="connection"><strong>${escape(a.name)}</strong>${action(key,a,true)}</div>`).join("") || "<p>No hidden users.</p>"}</div></section>`;
}

function populatePickers() {
  const prior = $("plex").value, priorRequester = $("seerr").value;
  const roots = plexRoster().filter(p => !hidden.has(plexKey(p.id)) && !profiles[plexKey(p.id)]?.parent);
  const roster=roots.filter(p=>!recapExclusions.has(plexKey(p.id)));
  const allowAggregate=!offline || roots.some(p=>!globalExclusions.has(plexKey(p.id)));
  options($("plex"), allowAggregate ? [...roster,allUsers] : roster);
  if ((prior === "all" && allowAggregate) || roster.some(p => String(p.id) === prior)) $("plex").value = prior;
  if (mode === "live") {
    const visible = users.seerr.filter(r => !hidden.has(requesterKey(r)));
    matchRequester();
    if ($("plex").value === prior && visible.some(r => String(r.id)===priorRequester)) $("seerr").value = priorRequester;
  }
}

function applyVisibility() {
  ++reportVersion;
  busy = false;
  $("scope").querySelector("button").disabled = false;
  populatePickers();
  const requester = users.seerr?.find(r => String(r.id)===dataset?.seerr);
  if (dataset && (hidden.has(plexKey(dataset.plex)) || (requester && hidden.has(requesterKey(requester))) ||
      (offline && !dataset.storage && !$("plex").value))) {
    dataset = null;
    $("preview").close();
    $("print").replaceChildren();
  }
  render();
  if (view === "requests") return loadRanking();
  if (view !== "issues" && view !== "connections" && (!dataset || dataset.plex === "all") && $("plex").value) return update();
}

async function loadRanking(refresh = false) {
  const prior = $("storage-user").value;
  const version = ++rankVersion;
  ranking = null;
  options($("storage-user"), [], refresh ? "Recalculating storage…" : "Loading stored totals…");
  $("scope").querySelector("button").disabled = true;
  render();
  try {
    const roster = mode === "demo" ? demoUsers.map((name,id) => ({name,id})) : users.seerr;
    const snapshot = mode === "demo" ? null : refresh
      ? await get("/api/storage-refresh", {method:"POST"})
      : await get("/api/storage-totals");
    const totals = snapshot?.totals ?? Object.fromEntries(roster.map(({id}) => [id,uniqueBytes(demoReport(id).requests)]));
    if (version !== rankVersion || view !== "requests") return;
    storageUpdated = snapshot?.updated;
    ranking = roster.filter(r => !hidden.has(requesterKey(r))).map(user => ({...user,bytes:totals[user.id] || 0}))
      .filter(user => user.bytes >= 20e9)
      .sort((a,b) => b.bytes-a.bytes || a.name.localeCompare(b.name));
    ranking.push(allUsers);
    options($("storage-user"), ranking.map(user => ({id:user.id,name:user.id === "all" ? user.name : user.name+" · "+formatBytes(user.bytes)})),
      ranking.length ? null : "No requester has 20 GB of matched files");
    if (ranking.some(row => String(row.id) === prior)) $("storage-user").value = prior;
    if (ranking.length) await update();
    else { tell(""); render(); }
  } catch(error) {
    if (version !== rankVersion || view !== "requests") return;
    options($("storage-user"), [], "Storage totals unavailable");
    tell(error.message);
    if (refresh) { await loadRanking(); tell(error.message); }
  } finally {
    if (version === rankVersion && !busy) $("scope").querySelector("button").disabled = false;
  }
}

function matchRequester() {
  if (mode !== "live") return;
  if ($("plex").value === "all") { options($("seerr"),[allUsers]); return; }
  options($("seerr"),users.seerr.filter(r => !hidden.has(requesterKey(r))),"Viewing history only");
  const user = users.plex.find(row => String(row.id) === $("plex").value);
  const linked = users.seerr.filter(row=>user && row.plexId!=null && String(row.plexId)===String(user.id));
  const match = linked.length===1 ? linked[0] : null;
  const names = user?.username ? users.seerr.filter(row => row.plexId == null &&
    !row.mapping && row.username?.toLowerCase() === user.username.toLowerCase()) : [];
  $("seerr").value = match?.id ?? (names.length === 1 ? names[0].id : "");
}

function demoAggregate() {
  const result = {plays:[], requests:[],owners:[]};
  for (const [id] of demoUsers.entries()) {
    const key = plexKey(id), owner = profiles[key]?.parent || key;
    if ([key,owner].some(k=>hidden.has(k) || globalExclusions.has(k))) continue;
    if (!result.owners.includes(owner)) result.owners.push(owner);
    const report = demoReport(id);
    for (const type of ["plays","requests"]) {
      for (const row of report[type]) result[type].push({...row,sourceId:row.id,sourceOwner:key,id:key+"/"+row.id,owner});
    }
  }
  result.plays.sort((a,b)=>b.at-a.at);
  return result;
}

function demo() {
  demoSelected=true;
  mode = "demo";
  dataset = null;
  populatePickers();
  render();
  $("seerr-field").hidden = true;
  $("mode-label").textContent = "Demo workspace";
  if (view === "history" || view === "activity") return;
  if (view === "requests") return loadRanking();
  if (view === "issues") return loadIssues();
  return update();
}

async function live() {
  try {
    const found = await get("/api/users");
    if (!offline && !found.plex.length) throw new Error("Tautulli returned no Plex users.");
    users = found;
    profiles = found.profiles || profiles;
    if (offline) {
      recapExclusions=new Set(await get("/api/recap-exclusions"));
      globalExclusions=new Set(await get("/api/global-exclusions"));
      ++reportVersion;
      busy=false;
      $("scope").querySelector("button").disabled=false;
    }
    mode = "live";
    demoSelected=false;
    historyRevision++;
    // Importing a different backup already resets the report. Editing audience
    // choices on the existing backup should preserve the viewer's manual review.
    if (!offline) dataset = null;
    populatePickers();
    if (offline && dataset && dataset.plex!==$("plex").value) dataset=null;
    render();
    $("seerr-field").hidden = !users.seerr.length;
    $("mode-label").textContent = offline ? "Offline backups" : "Local services";
    if (view === "history" || view === "activity") return true;
    if (view === "issues") await loadIssues();
    else if (view === "requests") await loadRanking();
    else if ($("plex").value && (!offline || view!=="connections" || dataset)) await update();
    return true;
  } catch (error) {
    tell(error.message);
    return false;
  }
}

async function update(refreshHistory = false, range = null) {
  const storage = view === "requests";
  const requester = storage && ranking?.find(row => String(row.id) === $("storage-user").value);
  if (storage && !requester) return;
  const start = range?.start ?? $("start").value, end = range?.end ?? $("end").value;
  if (!storage && (!start || !end || start>end)) return tell("Choose a valid date range.");
  const version = ++reportVersion;
  const selection = {rangePreset:range?.rangePreset ?? $("preset").value, plex: $("plex").value, seerr: mode === "live" ? $("seerr").value : "", start, end};
  if (storage) {
    const plexUser = mode === "live" && users.plex.find(row => requester.plexId != null
      ? String(row.id) === String(requester.plexId)
      : !requester.mapping && requester.username && row.username?.toLowerCase() === requester.username.toLowerCase());
    selection.plex = mode === "demo" ? String(requester.id) : String(plexUser?.id ?? "");
    selection.seerr = mode === "demo" ? "" : String(requester.id);
  }
  if (requester?.id === "all" || selection.plex === "all") Object.assign(selection,{plex:"all",seerr:"all"});
  if (storage && (!start || !end || start>end)) Object.assign(selection,presetDates("all",today));
  const user = storage ? requester.name : $("plex").selectedOptions[0]?.textContent;
  if (!user) return;
  loadingUser = user;
  busy = true;
  $("scope").querySelector("button").disabled = true;
  render();
  tell();
  try {
    if (refreshHistory === true && selection.plex && mode === "live") {
      tell("Refreshing viewing history…");
      await get("/api/history-refresh?" + new URLSearchParams({plex:selection.plex}), {method:"POST"});
    }
    const result = mode === "demo" ? (selection.plex === "all" ? demoAggregate() : demoReport(Number(selection.plex), start, end)) :
      await get("/api/report?" + new URLSearchParams(selection));
    if (version !== reportVersion) return;
    result.requests.forEach((row,index)=>{ if (row.type==="TV series") row.episodeDetailKey=index; });
    for (const row of result.plays) {
      if (row.type !== "episode") continue;
      const index = n => n == null || n === "" ? "?" : String(n).padStart(2,"0");
      row.title = `S${index(row.season)}E${index(row.episode)} · ${row.title}`;
    }
    flagSessions(result.plays);
    restoreReportReview(result,selection);
    const rangeFloor=viewerRangeFloor(selection.plex,result.plays,today);
    const dates=selection.rangePreset==="custom" ? clipReportDates(selection.start,selection.end,rangeFloor) : presetDates(selection.rangePreset,today,rangeFloor);
    // A calendar preset can be unavailable after switching to a newer viewer.
    if (dates) Object.assign(selection,dates);
    else Object.assign(selection,{rangePreset:"365"},presetDates("365",today,rangeFloor));
    if (!storage) {
      setPickerBounds($("preset"),$("start"),$("end"),rangeFloor,today);
      $("preset").value=selection.rangePreset;
      $("start").value=selection.start;
      $("end").value=selection.end;
    }
    dataset = {storage, ...result, ...selection, rangeFloor, user, mode};
    const report=dataset, comparison=loadComparison(report);
    query = "";
    page = 0;
    tell(mode === "live" && !selection.seerr && users.seerr.length ? "Choose a Seerr requester to load request storage." : "");
    if (range) return comparison.then(()=>report);
  } catch (error) {
    if (version !== reportVersion) return;
    if (range && dataset) {
      $("plex").value=dataset.plex;
      matchRequester();
      if (mode==="live") $("seerr").value=dataset.seerr;
    }
    tell(error.message + (dataset ? " The last loaded report is still shown." : ""));
  } finally {
    if (version !== reportVersion) return;
    busy = false;
    $("scope").querySelector("button").disabled = false;
    render();
  }
}

const included = type => dataset[type].filter(row => !excluded[type].has(row.id));
const requestDay = row => /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : dateKey(new Date(row.date));
const requestDateLabel = row => row.date ? day(requestDay(row)) + (row.dateEstimated ? " · estimated from Sonarr" : "") : "Date unknown";
const inRange = row => !row.date ? dataset.rangePreset === "all" : requestDay(row) >= dataset.start && requestDay(row) <= dataset.end;
const size = row => row.files === null ? null : row.files.reduce((total, file) => total + file.bytes, 0);
const defaultSorted = rows => [...rows].sort((a,b) => (size(b) ?? -1) - (size(a) ?? -1) || a.title.localeCompare(b.title));
const mediaTypes = new Set(["Movie","TV series"]);
let sortKey = "date", sortDirection = -1;
function sorted(rows) {
  if (sortKey === "size" && sortDirection === -1) return defaultSorted(rows);
  const times = sortKey === "last" ? new Map(rows.map(r=>[r,lastPlayback(matchingPlays(r))])) : null;
  return [...rows].sort((a,b) => {
    let diff;
    if (times) {
      const x=times.get(a), y=times.get(b);
      if (!x || !y) return Number(!x)-Number(!y);
      return (x-y)*sortDirection || a.title.localeCompare(b.title);
    }
    if (sortKey === "title") diff = a.title.localeCompare(b.title);
    else if (sortKey === "date") {
      if (!a.date || !b.date) return Number(!a.date)-Number(!b.date);
      diff = Date.parse(a.date)-Date.parse(b.date);
    }
    else {
      if (size(a) === null || size(b) === null) return Number(size(a) === null)-Number(size(b) === null);
      diff = size(a)-size(b);
    }
    return diff*sortDirection || a.title.localeCompare(b.title);
  });
}
function sortHeader(key,label) {
  const active = sortKey === key;
  return `<th aria-sort="${active ? (sortDirection===1 ? "ascending":"descending") : "none"}"><button class="sort" data-sort="${key}">${label} ${active ? (sortDirection===1 ? "↑":"↓") : "↕"}</button></th>`;
}
function monthsAgo(months, now = new Date()) {
  const lastDay = new Date(now.getFullYear(), now.getMonth()-months+1, 0).getDate();
  return dateKey(new Date(now.getFullYear(), now.getMonth()-months, Math.min(now.getDate(), lastDay)));
}
function ageClass(row) {
  if (!row.date) return "";
  const date = requestDay(row);
  return date < monthsAgo(12) ? "old-date" : date <= monthsAgo(6) ? "aging-date" : "";
}
function lastPlayback(matches) {
  return matches.reduce((max,p)=>Math.max(max,Number(p.stopped)||Number(p.at)||0),0);
}
function watchedDate(matches) {
  const latest = lastPlayback(matches);
  if (!latest) return '<span class="no-history">—</span>';
  const stale = dateKey(new Date(latest*1000)) < monthsAgo(3);
  return `<span class="${stale?"old-date":""}">${escape(playDay(latest))}${stale?" · Over 3 months ago":""}</span>`;
}
function seriesRecap(row,matches) {
  if (!matches.length && !viewingKnown(row)) return "Viewing unknown";
  if (!row.files || row.files.some(f=>!f.episodes?.length)) return matches.length ? watchLabel(row,matches)+" · Library episode count unavailable" : "Unwatched";
  const available=new Set(row.files.flatMap(f=>f.episodes.map(pair=>pair.join(":"))));
  const watchedSlots=new Set(), partialSlots=new Set(), unknownSlots=new Set();
  for (const credit of episodeCredits(matches)) {
    const key=episodeNumberKey(credit.season,credit.episode);
    if (!available.has(key)) continue;
    if (credit.views) watchedSlots.add(key);
    else if (credit.unknown) unknownSlots.add(key);
    else if (credit.fraction>0) partialSlots.add(key);
  }
  const watched=watchedSlots.size;
  const partial=[...partialSlots].filter(key=>!watchedSlots.has(key)).length;
  const unknown=[...unknownSlots].filter(key=>!watchedSlots.has(key) && !partialSlots.has(key)).length;
  const completed=watched===available.size && watched>0;
  const state=completed ? "Watched" : matches.length ? "In progress" : "Unwatched";
  return `${state}<span class="watch-detail"><span class="watch-divider"> · </span>${watched} of ${available.size} episodes watched${partial ? " · "+partial+" partially watched" : ""}${unknown ? " · "+unknown+" with unknown completion" : ""}</span>`;
}
function statusMarkup(row,compact=false, matches=matchingPlays(row)) {
  const label=compact && row.type==="TV series" ? seriesRecap(row,matches) : watchLabel(row,matches);
  const lastWatched=matches.length && !compact ? `<small>Last watched ${watchedDate(matches)}</small>` : "";
  return `<b class="watch-status ${!matches.length?"no-history":""}">${label}</b>${lastWatched}`;
}
function requestWatchStatus(row,matches) {
  const status=(text,tone="")=>`<b class="watch-status${tone ? " "+tone : ""}">${text}</b>`;
  const noPlayback=()=>viewingKnown(row) ? status("Unwatched","no-history") : status("Viewing unknown");
  const plays=matches.filter(p=>p.seconds>0);
  if (!plays.length) return noPlayback();

  const movie=row.type==="Movie";
  const parts=new Map();
  if (movie) parts.set("movie",{fraction:0,unknown:false});
  else {
    if (!row.files?.length) return status("Completion unknown");
    for (const file of row.files) {
      if (!file.episodes?.length) return status("Completion unknown");
      for (const [season,episode] of file.episodes) {
        const slot=episodeNumberKey(season,episode);
        if (!slot) return status("Completion unknown");
        parts.set(slot,{fraction:0,unknown:false});
      }
    }
  }
  const contributing=[];
  let unidentified=false;
  if (movie) {
    const part=parts.get("movie");
    for (const play of plays) {
      contributing.push(play);
      if (play.runtime>0) part.fraction+=play.seconds/play.runtime;
      else part.unknown=true;
    }
  } else {
    for (const credit of episodeCredits(plays)) {
      const slot=episodeNumberKey(credit.season,credit.episode);
      if (!slot) { unidentified=true; continue; }
      const part=parts.get(slot);
      if (!part) continue;
      for (const play of credit.rows) contributing.push(play);
      part.fraction=Math.max(part.fraction,credit.views ? 1 : credit.fraction);
      part.unknown ||= credit.unknown;
    }
  }
  const cutoff=threshold(movie ? "movie" : "episode");
  let credit=0, finished=0, unknown=unidentified;
  for (const part of parts.values()) {
    if (part.fraction+1e-9>=cutoff) {
      finished++;
      credit++;
    } else {
      credit+=part.fraction;
      unknown ||= part.unknown;
    }
  }
  if (finished===parts.size) return status("Watched","watched");
  if (unknown) return status("Completion unknown");
  if (!contributing.length) return noPlayback();

  const fraction=credit/parts.size;
  const percentage=fraction<.01 ? "&lt;1" : Math.min(99,Math.round(fraction*100));
  const latest=lastPlayback(contributing);
  let date="";
  if (latest>0) {
    const stale=dateKey(new Date(latest*1000))<monthsAgo(3);
    date=` on <span${stale ? ' class="old-date"' : ""}>${escape(playDay(latest))}</span>`;
  }
  return status(percentage+"% completed"+date,fraction>.5+1e-12 ? "partial-yellow" : "partial-red");
}
const uniqueBytes = rows => [...new Map(rows.flatMap(row => (row.files ?? []).map(file => [file.id,file.bytes]))).values()]
  .reduce((total, bytes) => total + bytes, 0);

function fulfilledRequest(row) {
  if (row.review) return row.review==="fulfilled";
  if (["Pending","Declined","Failed"].includes(row.status) || row.missingEpisodes?.length) return false;
  if (row.files == null) return !row.seriesTag && row.status === "Completed";
  return row.files.length > 0 && row.files.every(f=>f.bytes > 0);
}

// Called before date filtering so supplemental files follow their confirmed request date.
function recapRequestRows(rows,inventory=rows) {
  const key=row=>JSON.stringify([row.requester,row.librarySeriesKey]);
  const titleKey=row=>JSON.stringify([row.requester,row.title.trim().toLowerCase()]);
  const confirmed=new Map();
  const unresolved=new Set();
  for (const row of inventory) {
    if (row.type!=="TV series" || row.seriesTag || row.requester==null) continue;
    if (!row.librarySeriesKey) {
      // An older request without a verifiable series ID could be another candidate.
      unresolved.add(titleKey(row));
      continue;
    }
    const series=key(row);
    // A tag identifies a series and a requester, but cannot select between two requests.
    const previous=confirmed.get(series);
    confirmed.set(series,previous===undefined || previous===row.id ? row.id : null);
  }
  const extras=new Map();
  for (const row of rows) {
    if (!row.seriesTag || !row.librarySeriesKey || !row.files?.length || unresolved.has(titleKey(row))) continue;
    const id=confirmed.get(key(row));
    if (id==null) continue;
    if (!extras.has(id)) extras.set(id,[]);
    extras.get(id).push(row);
  }
  if (!extras.size) return rows;
  const consumed=new Set();
  const combined=rows.map(row=>{
    const additions=extras.get(row.id);
    if (!additions || !row.files?.length) return row;
    const files=new Map(row.files.map(f=>[f.id,f]));
    for (const extra of additions) {
      consumed.add(extra.id);
      for (const f of extra.files) if (!files.has(f.id)) files.set(f.id,f);
    }
    return {...row,files:[...files.values()],hasSupplemental:true};
  });
  return combined.filter(row=>!consumed.has(row.id));
}

function requestGB(bytes) {
  if (bytes==null) return "Unknown";
  return (bytes/1e9).toLocaleString(undefined,{minimumFractionDigits:1,maximumFractionDigits:1})+" GB";
}
function requestStorageSummary(rows, history, formatSize=formatBytes) {
  if (!rows.length) return "";
  const files = new Map();
  const historyAvailable = dataset.mode !== "live" || (dataset.plex && (!offline || dataset.historyUpdated));
  for (const row of rows) {
    const movie = row.type === "Movie";
    const fractions = new Map();
    for (const play of history.get(row)) {
      // Applying the file's played fraction to each share preserves its total bytes.
      const keys=movie ? ["movie"] : (play.fileEpisodes || [[play.season,play.episode]]).map(pair=>pair.join(":"));
      for (const key of keys) {
        const part = fractions.get(key) || {fraction:0,unknown:false};
        if (play.runtime > 0) part.fraction += Math.max(0,play.seconds) / play.runtime;
        else part.unknown = true;
        fractions.set(key,part);
      }
    }
    for (const file of row.files || []) {
      const entry = files.get(file.id) || {bytes:file.bytes,parts:new Map()};
      const keys = movie ? ["movie"] : (file.episodes || []).map(pair=>pair.join(":"));
      for (const key of keys) {
        const current = entry.parts.get(key) || {fraction:0,unknown:false};
        const part = fractions.get(key);
        current.fraction = Math.max(current.fraction,Math.min(1,part?.fraction || 0));
        current.unknown ||= !!part?.unknown || (!history.get(row).length && !viewingKnown(row));
        entry.parts.set(key,current);
      }
      files.set(file.id,entry);
    }
  }
  let watched = 0, unknown = 0;
  for (const {bytes,parts} of files.values()) {
    if (!parts.size || !historyAvailable) { unknown += bytes; continue; }
    const share = bytes / parts.size;
    for (const part of parts.values()) {
      watched += share * part.fraction;
      if (part.unknown) unknown += share * (1-part.fraction);
    }
  }
  const total = uniqueBytes(rows), missing = rows.filter(r=>r.files == null).length;
  if (missing===rows.length) return '<footer class="storage-summary"><h3>Requested storage &amp; viewing</h3><p>File sizes are unavailable for these requests.</p></footer>';
  const percent = total ? Math.round(100 * watched / total) : 0;
  return `<footer class="storage-summary"><h3>Requested storage &amp; viewing</h3><p><strong>${formatSize(total)}</strong> in matched files across ${countLabel(rows.length,"fulfilled request")}.</p>
    ${historyAvailable && total ? `<p><strong>${formatSize(watched)} (${percent}%)</strong> estimated watched equivalent</p><div class="bar-track"><i class="bar-1" style="width:${percent}%"></i></div>
    <small>Based on the share of each runtime played across saved history. Shared files count once, repeat plays are capped at one runtime, and multi-episode files are split evenly.</small>` : "<p>Viewing estimate unavailable.</p>"}
    ${unknown ? `<p>${formatSize(unknown)} with insufficient viewing or episode data.</p>` : ""}
    ${missing ? `<p>File sizes unavailable for ${missing} requests.</p>` : ""}</footer>`;
}

function storageSummaryFor(rows) {
  return requestStorageSummary(rows,new Map(rows.map(row=>[row,matchingPlays(row)])));
}

function requestSortTime(row) {
  if (!row.date) return null;
  const raw=/^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date+"T00:00:00" : row.date;
  const time=Date.parse(raw);
  return Number.isFinite(time) ? time : null;
}
function episodeDetailTitle(play) {
  const title=(play.title || "").replace(/^S[\d?]+E[\d?]+\s*·\s*/i,"");
  const prefix=play.group+" - ";
  return title.startsWith(prefix) ? title.slice(prefix.length) : title;
}
function episodeProgress(fraction,unknown) {
  if (fraction+1e-9>=threshold("episode")) return 100;
  return unknown ? null : fraction<.01 ? 0 : Math.min(99,Math.round(fraction*100));
}
function episodeStatus(progress,sharedWith="") {
  if (progress==="unconfirmed") return "Unconfirmed · partial combined file";
  if (sharedWith) return progress===100 ? "Watched with "+sharedWith : "Played with "+sharedWith+" · completion unknown";
  if (progress==null) return "Completion unknown";
  return progress===100 ? "Watched" : (progress===0 ? "<1" : progress)+"% completed";
}
function requestEpisodePlayback(row) {
  if (dataset.plex==="all" && !row.owner) return {known:false,episodes:[]};
  let known=viewingKnown(row);
  const slots=new Map();
  const related=dataset.requests.filter(r=>r.type==="TV series" && r.title.toLowerCase()===row.title.toLowerCase());
  const libraryKeys=new Set(related.map(r=>r.librarySeriesKey).filter(Boolean));
  const peerKeys=new Set(related.filter(r=>row.librarySeriesKey && r.librarySeriesKey===row.librarySeriesKey).map(r=>r.plexKey).filter(Boolean));
  const plexKey=row.plexKey || (peerKeys.size===1 ? [...peerKeys][0] : "");
  const series={...row,plexKey};
  const plays=included("plays").filter(p=>p.seconds>0 && matchesRequest(p,series,true));
  const parentKeys=new Set(plays.map(p=>p.parentRating).filter(Boolean));
  if (!plexKey && (libraryKeys.size>1 || parentKeys.size>1)) return {known:false,episodes:[]};
  const identified=plays.filter(p=>{
    if ((!plexKey || p.parentRating || libraryKeys.size<=1) && episodeNumberKey(p.season,p.episode)) return true;
    known=false;
    return false;
  });
  for (const p of identified) for (const [s,e] of p.fileEpisodes || []) {
    slots.set(episodeNumberKey(s,e),[s,e,"","unconfirmed",null]);
  }
  for (const item of episodeCredits(identified)) {
    const title=item.sharedWith ? "" : episodeDetailTitle(item.play);
    const progress=episodeProgress(item.fraction,item.unknown);
    const day=item.last ? dateKey(new Date(item.last*1000)) : null;
    const entry=[Number(item.season),Number(item.episode),title,progress,day];
    if (item.sharedWith) entry.push(item.sharedWith);
    slots.set(item.slot,entry);
  }
  return {known,episodes:[...slots.values()]};
}
function requestSeriesCompletion(catalog,playback) {
  const finished=new Set();
  for (const [season,episode,,progress] of playback?.episodes || []) {
    if (progress===100) finished.add(episodeNumberKey(season,episode));
  }
  return seriesCompletion(airedSeriesEpisodes(catalog,catalogAsOf),[finished]);
}
function openRequestEpisodes(button) {
  const key=Number(button.dataset.requestEpisodes);
  const row=recapRequestRows(included("requests").filter(fulfilledRequest),dataset.requests).find(r=>r.episodeDetailKey===key)
    || dataset.requests.find(r=>r.episodeDetailKey===key);
  if (!row) return;
  const catalog=dataset.requestEpisodeCatalog?.[row.librarySeriesKey];
  const playback=requestEpisodePlayback(row);
  const slots=new Map();
  function episode(s,e,title) {
    const id=episodeNumberKey(s,e);
    if (!id) return null;
    if (!slots.has(id)) slots.set(id,{season:Number(s),number:Number(e),title:"",status:playback.known ? "Unwatched" : "Viewing unknown",date:null});
    const slot=slots.get(id);
    if (!slot.title && title) slot.title=title;
    return slot;
  }
  for (const [s,e,title] of catalog?.episodes || []) episode(s,e,title);
  for (const file of row.files || []) for (const [s,e] of file.episodes || []) episode(s,e);
  for (const [s,e,title,progress,date,sharedWith] of playback.episodes) {
    const slot=episode(s,e,title);
    if (!slot) continue;
    slot.status=episodeStatus(progress,sharedWith);
    slot.date=date;
  }
  const result=requestSeriesCompletion(catalog,playback);
  showEpisodeDialog(button,row.title,slots.values(),catalog?.complete,result);
}
function openWatchedEpisodes(button) {
  const name=button.dataset.watchedEpisodes;
  const plays=included("plays").filter(p=>p.type==="episode" && p.seconds>0 && (p.group || p.title)===name);
  const inPeriod=plays.filter(periodPlay), current=episodeCounts(inPeriod).get(name);
  const regular=dataset.episodeCatalog?.find(s=>s.title===name);
  const catalog=watchedSeriesCatalog(name,regular?.episodes);
  const inventory=catalog?.episodes || [];
  const slots=new Map();
  for (const [s,e,title] of inventory) slots.set(episodeNumberKey(s,e),{season:s,number:e,title});
  for (const [s,e] of catalog?.regularEpisodes || []) {
    const slot=episodeNumberKey(s,e);
    if (!slots.has(slot)) slots.set(slot,{season:s,number:e,title:""});
  }
  const unseen="Unwatched in this period";
  const possible=new Set();
  for (const p of inPeriod) for (const [s,e] of p.fileEpisodes || []) {
    const slot=episodeNumberKey(s,e);
    possible.add(slot);
    if (!slots.has(slot)) slots.set(slot,{season:s,number:e,title:""});
  }
  const history=new Map();
  for (const p of plays) {
    const slot=episodeNumberKey(p.season,p.episode);
    const key=watchedEpisodeKey(p,name,slot);
    if (!key || history.has(key)) continue;
    const season=p.season!=null && /^\d+$/.test(String(p.season)) ? Number(p.season) : null;
    const number=p.episode!=null && /^\d+$/.test(String(p.episode)) ? Number(p.episode) : null;
    history.set(key,{season,number,title:slots.get(slot)?.title || episodeDetailTitle(p),status:possible.has(slot) ? episodeStatus("unconfirmed") : unseen,date:null,slot});
  }
  for (const [key,playback] of current?.played || []) {
    const {season,number,slot,sharedWith,last}=playback;
    const row=history.get(key) || {season,number,slot,title:slots.get(slot)?.title || ""};
    row.status=episodeStatus(episodeProgress(playback.fraction,current.unknown.has(key)),sharedWith);
    row.date=last ? typeof last==="string" ? last : dateKey(new Date(last*1000)) : null;
    // A playback session can extend past midnight on the final report day.
    if (row.date>dataset.end) row.date=dataset.end;
    history.set(key,row);
  }
  for (const item of history.values()) slots.delete(item.slot);
  const rows=[...history.values(),...[...slots].map(([slot,item])=>({...item,status:possible.has(slot) ? episodeStatus("unconfirmed") : unseen,date:null}))];
  const scope=period()+(dataset.plex==="all" ? " · Highest progress by an individual viewer" : "");
  const result=seriesCompletion(airedSeriesEpisodes(catalog,dataset.end),current?.finishedByViewer || new Map());
  showEpisodeDialog(button,name,rows,catalog?.complete,result,scope);
}
function showEpisodeDialog(button,title,rows,complete,result,scope="") {
  const seasons=new Map();
  const order=n=>n==null ? Infinity : n===0 ? Number.MAX_SAFE_INTEGER : n;
  for (const slot of [...rows].sort((a,b)=>order(a.season)-order(b.season) || (a.number??Infinity)-(b.number??Infinity))) {
    if (!seasons.has(slot.season)) seasons.set(slot.season,[]);
    seasons.get(slot.season).push(slot);
  }
  const dialog=document.createElement("dialog");
  dialog.className="request-episodes-dialog";
  dialog.dataset.theme=button.closest(".replay") && !button.closest(".wrapped-format") ? "light" : "dark";
  dialog.setAttribute("aria-labelledby","request-episodes-heading");
  const seasonLabel=n=>n==null ? "Season unknown" : n===0 ? "Specials" : "Season "+n;
  dialog.innerHTML=`<header><h2 id="request-episodes-heading">${escape(title)}</h2><button type="button" aria-label="Close episode list" autofocus>×</button></header>
    <div class="episode-dialog-body">${scope ? `<p>${escape(scope)}</p>` : ""}${result.completed ? seriesCompletedBadge() : ""}${!seasons.size ? "<p>Episode details are unavailable for this show.</p>" :
      (!complete ? "<p>The episode list is incomplete. Available episodes are shown below.</p>" : "")+
      [...seasons].map(([n,items],index)=>`<details data-season="${n??""}" ${index===0 ? "open" : ""}><summary><strong>${seasonLabel(n)}</strong><span>${countLabel(items.length,"episode")}</span></summary></details>`).join("")}</div>`;
  function fillSeason(details) {
    if (!details.open || details.querySelector("table")) return;
    const season=details.dataset.season==="" ? null : Number(details.dataset.season);
    const items=seasons.get(season);
    const pad=n=>n==null ? "?" : String(n).padStart(2,"0");
    const rows=items.map(item=>{
      const inferred=result.inferred.has(episodeNumberKey(item.season,item.number));
      const status=inferred ? "Watched (inferred from Part I)" : item.status;
      const tone=inferred || status.startsWith("Watched") ? "watched" : status.startsWith("Unwatched") ? "unwatched" : "";
      return `<tr><th scope="row"><small>S${pad(item.season)}E${pad(item.number)}</small>${escape(item.title || (item.number==null ? "Title unknown" : "Episode "+item.number))}</th>
        <td class="${tone}">${escape(status)}</td><td>${item.date ? escape(day(item.date)) : "—"}</td></tr>`;
    }).join("");
    details.insertAdjacentHTML("beforeend",`<table aria-label="${seasonLabel(season)} episodes"><thead><tr><th scope="col">Episode</th><th scope="col">Watch status</th><th scope="col">Date watched</th></tr></thead><tbody>${rows}</tbody></table>`);
  }
  for (const details of dialog.querySelectorAll("details")) {
    fillSeason(details);
    details.addEventListener("toggle",()=>fillSeason(details));
  }
  dialog.querySelector("header button").addEventListener("click",()=>dialog.close());
  const outside=event=>{
    const {left,right,top,bottom}=dialog.getBoundingClientRect();
    return event.target===dialog && (event.clientX<left || event.clientX>=right || event.clientY<top || event.clientY>=bottom);
  };
  let backdrop=false;
  dialog.addEventListener("pointerdown",event=>{ backdrop=outside(event); });
  dialog.addEventListener("click",event=>{ if (backdrop && outside(event)) dialog.close(); backdrop=false; });
  dialog.addEventListener("close",()=>{ dialog.remove(); if (button.isConnected) button.focus({preventScroll:true}); },{once:true});
  document.body.append(dialog);
  dialog.showModal();
}
function requestViewingRow(row,matches) {
  const year=Number(row.year)>0 ? String(row.year) : "Year unknown";
  const seasons=row.seasons || [];
  const seasonLabel=seasons.length ? (seasons.length===1 ? "Requested season " : "Requested seasons ")+seasons.join(", ") : "";
  const details=[seasonLabel,row.is4k && "4K"].filter(Boolean).join(" · ");
  const catalog=row.type==="TV series" && dataset.requestEpisodeCatalog?.[row.librarySeriesKey];
  const seriesDone=catalog?.regularEpisodes?.length && requestSeriesCompletion(catalog,requestEpisodePlayback(row)).completed;
  const date=row.date ? day(requestDay(row)) : "Unknown";
  const estimated=row.date && row.dateEstimated ? ' <small class="request-estimate" title="The original request date is unavailable. This is the date the series was added to the library.">estimated</small>' : "";
  const title=row.type==="TV series" && row.episodeDetailKey!=null
    ? `<button type="button" class="request-episode-link" data-request-episodes="${Number(row.episodeDetailKey)}" aria-haspopup="dialog" aria-label="${escape("View episodes of "+row.title)}"><strong>${escape(row.title)}</strong></button>`
    : `<strong>${escape(row.title)}</strong>`;
  return `<tr role="row" data-title="${escape(row.title)}" data-date="${requestSortTime(row)??""}" data-size="${size(row)??""}">
    <td role="cell" class="request-title">${title} <span class="request-year">${escape(year)}</span>${details ? `<small>${escape(details)}</small>` : ""}${seriesDone ? seriesCompletedBadge("Series completed") : ""}</td>
    <td role="cell" class="request-date"><span class="request-field-label" aria-hidden="true">Date requested</span>${escape(date)}${estimated}</td>
    <td role="cell" class="request-status">${requestWatchStatus(row,matches)}</td>
    <td role="cell" class="request-size">${escape(requestGB(size(row)))}</td></tr>`;
}
function requestViewingTable(rows, limit=Infinity) {
  if (!rows.length) return '<p class="empty">No fulfilled requests in this selection.</p>';
  const latest = [...rows].sort((a,b)=>(requestSortTime(b)??-Infinity)-(requestSortTime(a)??-Infinity) || a.title.localeCompare(b.title));
  const shown = latest.slice(0,limit);
  const history = new Map(rows.map(row=>[row,matchingPlays(row)]));
  const groups=[["TV series","TV shows"],["Movie","Movies"]].map(([type,label])=>({
    label,count:rows.filter(r=>r.type===type).length,items:shown.filter(r=>r.type===type)
  })).filter(group=>group.items.length).sort((a,b)=>b.count-a.count);
  return `<div class="request-list"><label class="request-order">Sort requests <select data-request-order>
    <option value="date-desc">Newest first</option><option value="date-asc">Oldest first</option>
    <option value="title-asc">Title A–Z</option><option value="title-desc">Title Z–A</option>
    <option value="size-desc">Largest first</option><option value="size-asc">Smallest first</option></select></label>
    ${shown.length<rows.length ? `<p>Showing the ${shown.length} newest of ${rows.length} requests.</p>` : ""}
    ${groups.map(({label,count,items})=>`<table class="request-table" role="table">
    <caption>${label} <span>${count.toLocaleString()}</span></caption>
    <colgroup><col class="request-title-col"><col class="request-date-col"><col class="request-status-col"><col class="request-size-col"></colgroup>
    <thead role="rowgroup"><tr role="row"><th scope="col">Title</th><th scope="col">Date requested</th><th scope="col">Viewing status</th><th scope="col">Storage</th></tr></thead>
    <tbody role="rowgroup">${items.map(r=>requestViewingRow(r,history.get(r))).join("")}</tbody></table>`).join("")}
    ${requestStorageSummary(rows,history,requestGB)}</div>`;
}

function reportSectionTitle(id) {
  if (id==="requests") return dataset?.plex==="all" ? "Viewer requests" : "My requests";
  if (id==="popular") return "Popular on "+branding.serverName;
  return sections.get(id).label;
}
function wrappedRequests(rows,limit) {
  if (dataset.requestsAvailable===false) return "";
  const undated=rows.filter(row=>!row.date).length;
  const all=dataset.rangePreset==="all";
  const note=!all && undated ? `<p>${undated} fulfilled request${undated===1?" has":"s have"} no recorded request date. Choose All time to include ${undated===1?"it":"them"}.</p>` : "";
  return `<h3>${reportSectionTitle("requests")}</h3><p>${all?"All request dates":"Requested during this period"} · viewing status across saved history</p>${note}${requestViewingTable(rows.filter(inRange),limit)}`;
}

function recapShareCard(data) {
  const titles=layout.find(section=>section.enabled && section.id==="titles");
  const showTime=layout.some(section=>section.enabled && (section.id==="metrics" || section.id==="highlights"));
  if (!data.watch || (!titles && !showTime)) return null;
  const limit=Math.min(5,titles?.limit || 5);
  const top=type=>titles ? data.top
    .filter(([title,seconds,kind])=>kind===type && title && seconds>0)
    .sort(([a,secondsA],[b,secondsB])=>secondsB-secondsA || (a<b ? -1 : a>b ? 1 : 0))
    .slice(0,limit).map(([title])=>({title})) : [];
  const shows=top("episode"), movies=top("movie");
  if (!showTime && !shows.length && !movies.length) return null;
  return {user:dataset.plex==="all" ? "All viewers" : dataset.user,brand:branding.reportName,period:period(),format:reportFormat,
    watchTime:showTime ? watchDuration(data.watch) : null,shows,movies,showTitles:!!titles};
}

function shareCardFooter(card,embedImage=false) {
  if (!card) return "";
  let still="";
  if (embedImage) {
    // Messages and other attachment previews may only display the initial HTML.
    try {
      const canvas=document.createElement("canvas");
      drawShareCard(canvas,card);
      still=`<noscript><img class="share-card-still" width="${canvas.width}" height="${canvas.height}" src="${canvas.toDataURL("image/png")}" alt="${escape(describeShareCard(card))}"></noscript>`;
    } catch { /* The generated report also includes the interactive card. */ }
  }
  return `<section class="recap-section recap-share-section"${still ? " data-initial-image" : ""} aria-label="Share card"><h3>Your share card</h3>
    <playback-share-card data-card="${escape(JSON.stringify(card))}"></playback-share-card>${still}</section>`;
}

function recapSlides(data,format,video=false) {
  const story=format==="wrapped";
  const highlightsEnabled=layout.some(section=>section.id==="highlights" && section.enabled);
  if (!story && !video && (!highlightsEnabled || !data.plays.length)) return [];
  const [topName,topSeconds,topType]=data.top[0] || [];
  const slides=[];
  for (const section of layout.filter(row=>row.enabled)) {
    if ((story || video) && section.id==="titles") {
      const titles=data.top.filter(([,seconds,type])=>seconds>0 && (type==="episode" || type==="movie"))
        .slice(0,Math.min(5,section.limit || 5))
        .map(([title,seconds,type])=>[title,hours(seconds),video ? "" : posterVariable(title,type)]);
      if (titles.length) slides.push(["By watch time","Top titles","",{kind:"ranked",titles}]);
    }
    if (section.id==="highlights" && data.plays.length) {
      const finished=countLabel(data.completed.movie,"movie")+" and "+countLabel(data.completed.episode,"episode")+" finished";
      slides.push(["Watch time",coverWatchTime(data.watch),finished]);
      if (topName && (section.limit || Infinity)>1) {
        const episodes=topType==="episode" ? " · "+countLabel(data.shows.get(topName).played.size,"different episode")+" played" : "";
        slides.push(["Most watch time",topName,hours(topSeconds)+" watched"+episodes]);
      }
    }
    if (video && section.id==="metrics" && data.plays.length) {
      if (!highlightsEnabled) slides.push(["Watch time",coverWatchTime(data.watch),period()]);
      slides.push(["Playback sessions",data.plays.length.toLocaleString(),"Movies · "+hours(data.watchByType.movie)+" / TV · "+hours(data.watchByType.episode)]);
      slides.push(["Completed views",String(data.completed.movie+data.completed.episode),countLabel(data.completed.movie,"movie")+" · "+countLabel(data.completed.episode,"episode")]);
    } else if (story && section.id==="metrics" && !highlightsEnabled && data.plays.length) {
      slides.push(["Watch time",coverWatchTime(data.watch),"Across "+countLabel(data.plays.length,"playback session")]);
    }
    if (section.id==="episodes") {
      const totals=episodeTotals(data.shows);
      if (totals.started) slides.push(["Episodes watched",countLabel(totals.started,"episode")+" started",episodeSummaryLine(totals,false)]);
    }
    if (section.id==="requests") {
      const rows=data.requestRows.filter(inRange);
      if (rows.length) slides.push([reportSectionTitle("requests"),...requestTile(rows)]);
    }
    if (section.id==="platforms" && data.devices.length) {
      const [device,count]=data.devices[0];
      slides.push(["Most-used platform",device,countLabel(count,"playback session")]);
    }
  }
  if (slides.length && (story || video)) slides.unshift([branding.reportName+(video && dataset.mode==="demo" ? " · Demo" : ""),dataset.plex==="all" ? "All viewers" : dataset.user,period(),{kind:"intro"}]);
  return slides;
}

function replayReelButton(data,card) {
  const story=reportFormat==="wrapped";
  const slides=recapSlides(data,reportFormat);
  if (card) slides.push(["","Your share card","",{kind:"share",card}]);
  if (!slides.length) return "";
  const label=card && slides.length===1 ? "View share card" : story ? "Play Wrapped story" : "Play highlight reel";
  return `<button type="button" data-replay-reel="${escape(JSON.stringify(slides))}" data-reel-format="${reportFormat}" aria-haspopup="dialog"><span aria-hidden="true">▶</span> ${label}</button>`;
}

function enableReportInteractions() {
  registerShareCard();
  document.documentElement.classList.add("interactive-report");
  document.addEventListener("click", event => {
    const show=event.target.closest("[data-request-episodes]");
    if (show) { openRequestEpisodes(show); return; }
    const watched=event.target.closest("[data-watched-episodes]");
    if (watched) { openWatchedEpisodes(watched); return; }
    const reel = event.target.closest("[data-replay-reel]");
    if (reel) {
      const report=reel.closest("article.report");
      reel.toggleAttribute("data-reel-pdf",!!report?.querySelector('[data-recap-action="pdf"]'));
      reel.toggleAttribute("data-reel-history",!!report?.querySelector('[data-recap-action="history"]'));
      showReplayReel(reel);
      return;
    }
    const button = event.target.closest("[data-section-target]");
    if (button) document.getElementById(button.dataset.sectionTarget)?.scrollIntoView({block:"start"});
  });
  document.addEventListener("change", event => {
    const select = event.target;
    if (!select.matches("[data-request-order]")) return;
    const [key,direction] = select.value.split("-");
    const order = direction === "asc" ? 1 : -1;
    for (const body of select.closest(".request-list").querySelectorAll("tbody")) {
      const rows = [...body.rows].sort((a,b)=>{
        const x=a.dataset[key], y=b.dataset[key];
        if (!x || !y) return Number(!x)-Number(!y) || a.dataset.title.localeCompare(b.dataset.title);
        const diff = key==="title" ? x.localeCompare(y) : Number(x)-Number(y);
        return diff*order || a.dataset.title.localeCompare(b.dataset.title);
      });
      body.append(...rows);
    }
  });
  if (!window.IntersectionObserver || !window.matchMedia("(prefers-reduced-motion: no-preference)").matches) return;
  const observer = new IntersectionObserver(entries=>{
    for (const entry of entries) if (entry.isIntersecting) {
      entry.target.classList.add("chart-entered");
      observer.unobserve(entry.target);
    }
  });
  function observeBars(root) {
    if (root.matches?.(".bar-track")) observer.observe(root);
    root.querySelectorAll?.(".bar-track").forEach(bar=>observer.observe(bar));
  }
  observeBars(document);
  new MutationObserver(records=>{
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (node.matches?.(".bar-track")) observer.unobserve(node);
        node.querySelectorAll?.(".bar-track").forEach(bar=>observer.unobserve(bar));
      }
      record.addedNodes.forEach(observeBars);
    }
  }).observe(document.body,{childList:true,subtree:true});
}
enableReportInteractions();

function creditedEpisodeTitles(credits) {
  const namesByShow=new Map();
  return credits.map(credit=>{
    const {play,season,episode,rows}=credit;
    const show=play.group || play.title, series=play.parentRating || show;
    let title=play.title;
    if (Number(season)!==Number(play.season) || Number(episode)!==Number(play.episode)) {
      if (!namesByShow.has(show)) {
        const catalog=dataset.requestEpisodeCatalog?.[dataset.watchSeriesKeys?.[show]];
        namesByShow.set(show,new Map((catalog?.episodes || []).map(([s,e,name])=>[episodeNumberKey(s,e),name])));
      }
      const name=namesByShow.get(show).get(episodeNumberKey(season,episode));
      const code="S"+String(season).padStart(2,"0")+"E"+String(episode).padStart(2,"0");
      title=[code,show,name].filter(Boolean).join(" · ");
    }
    return {...credit,type:"episode",title,show,series,media:mediaIdentity({...play,season,episode}),sessions:rows.length};
  });
}
function stats() {
  const plays = included("plays").filter(periodPlay);
  const requestRows = recapRequestRows(included("requests").filter(fulfilledRequest),dataset.requests);
  const watch = plays.reduce((sum, row) => sum + row.seconds, 0);
  const groups = new Map(), devices = new Map(), watchByType={movie:0,episode:0,other:0};
  for (const row of plays) {
    const name = row.group || row.title, key=JSON.stringify([row.type,name]);
    const item = groups.get(key) || [name,0,row.type];
    item[1]+=row.seconds;
    groups.set(key,item);
    watchByType[row.type==="movie" || row.type==="episode" ? row.type : "other"]+=row.seconds;
    devices.set(row.device, (devices.get(row.device) || 0) + 1);
  }
  const credits=episodeCredits(plays);
  const titles=[...viewing(plays.filter(r=>r.type==="movie")),...creditedEpisodeTitles(credits)];
  const completed={movie:0,episode:0};
  for(const item of titles) completed[item.type]+=item.views;
  return {
    plays,requestRows,watch,watchByType,titles,completed,
    shows:episodeCounts(plays,credits),
    top: [...groups.values()].sort((a,b) => b[1]-a[1]),
    devices: [...devices].sort((a,b) => b[1]-a[1]),
  };
}

const metric = (label,value,detail = "") => `<div class="metric"><span>${escape(label)}</span><strong>${escape(value)}</strong><small>${escape(detail)}</small></div>`;
const rank = (rows, empty) => rows.length ?
  `<ol class="rank">${rows.map(([label,value],i) => `<li><span>${i+1}</span><strong>${escape(label)}</strong><span>${escape(value)}</span></li>`).join("")}</ol>` :
  `<p class="empty">${escape(empty)}</p>`;
const period = () => (dataset.rangePreset==="all" ? "All time · " : "")+day(dataset.start)+" – "+day(dataset.end);
const fileMeta = row => [row.type, row.seriesTag && "Attributed by Sonarr tag", row.is4k && "4K", row.seasons.length && "Seasons " + row.seasons.join(", ")].filter(Boolean).join(" · ");

let comparisonVersion=0;
function summarizeViewers(report, source) {
  const rollup = viewerComparisonDays(report,source,true);
  return rangedComparison(rollup,report.start,report.end,report.rangePreset==="all");
}
async function comparisonSource(report, start, end, includeRequests=true) {
  let source;
  if (report.plex==="all") source={plays:report.plays,owners:plexRoster().map(u=>plexKey(u.id)).filter(k=>!profiles[k]?.parent && !hidden.has(k) && !globalExclusions.has(k))};
  else if (report.mode==="live") {
    const params=new URLSearchParams({plex:report.plex,from:start/1000,until:end/1000});
    if (includeRequests && report.requestsAvailable!==false) params.set("requests","1");
    source=await get("/api/comparison?"+params,
      {method:"POST",headers:{"Content-Type":"application/json"},body:"[]"});
  } else {
    source=demoAggregate();
    for (const r of source.plays) if(r.owner===plexKey(report.plex)) r.id=Number(String(r.id).split("/").pop());
  }
  return source;
}
// CSS variables let the same card markup use local artwork in the app and embedded artwork in a viewer file.
function posterVariable(title,type) {
  return "--poster-"+(type==="movie"?"m":"s")+"-"+Array.from(String(title),ch=>ch.codePointAt(0).toString(36)).join("-");
}
function posterMarkup(title,type) {
  if (type!=="episode" && type!=="movie") return "";
  return `<span aria-hidden="true" class="recap-poster-image" style="background-image:var(${posterVariable(title,type)},none)"></span>`;
}
// A title can survive in history after Plex gives its library entry a new key.
function posterCandidates(report, source, snapshot, exportCoverage) {
  const exporting=!!snapshot;
  const limits=new Map(layout.filter(section=>section.enabled).map(section=>[section.id,section.limit || Infinity]));
  const own=report.plays.filter(r=>!excluded.plays.has(r.id) && (!exporting || dateKey(new Date(r.at*1000))>=snapshot.dataset.rangeFloor));
  const byTitle=new Map();
  for (const rows of [own,source?.plays || []]) {
    for (const r of rows) {
      if (r.type!=="movie" && r.type!=="episode") continue;
      const title=r.group || r.title;
      if (!title || title==="Untitled") continue;
      const key=posterVariable(title,r.type);
      const item=byTitle.get(key) || {ids:new Set(),years:new Set(),artIds:new Set()};
      const id=r.type==="movie" ? r.rating : r.parentRating;
      if (/^[1-9]\d{0,15}$/.test(id)) item.ids.add(String(id));
      const year=r.type==="movie" ? r.year : offline ? r.seriesYear : null;
      if (/^\d{4}$/.test(year)) item.years.add(String(year));
      if (offline && r.artworkId) item.artIds.add(r.artworkId);
      byTitle.set(key,item);
    }
  }
  const result=new Map();
  function add(type,title) {
    const key=posterVariable(title,type);
    if (result.has(key)) return;
    const item=byTitle.get(key);
    if (!item || item.years.size>1 || item.artIds.size>1) return;
    if (offline) {
      result.set(key,{type,title,year:[...item.years][0],id:[...item.artIds][0]});
      return;
    }
    const params=new URLSearchParams({type,title});
    if (item.ids.size===1) params.set("id",[...item.ids][0]);
    if (item.years.size===1) params.set("year",[...item.years][0]);
    result.set(key,"/api/poster?"+params.toString());
  }
  function ownTitles(rows,limit) {
    if (exporting && !limits.has("titles")) return;
    const totals=new Map();
    for (const r of rows) {
      if (r.type!=="movie" && r.type!=="episode") continue;
      const key=JSON.stringify([r.type,r.group || r.title]);
      totals.set(key,(totals.get(key)||0)+r.seconds);
    }
    for (const [key] of [...totals].sort((a,b)=>b[1]-a[1]).slice(0,limit)) add(...JSON.parse(key));
  }
  function popular(lists,limit) {
    if (exporting && !limits.has("popular")) return;
    for (const type of ["episode","movie"]) {
      for (const item of (lists?.[type] || []).slice(0,limit)) add(type,item.title);
    }
  }
  const ownLimit=exporting ? limits.get("titles") : Math.max(8,limits.get("titles") || 0);
  const popularLimit=exporting ? limits.get("popular") : Math.max(10,limits.get("popular") || 0);
  ownTitles(own.filter(periodPlay),ownLimit);
  popular(report.comparison?.popular,popularLimit);
  if (snapshot) {
    const everyTitle=exportCoverage==="all";
    ownTitles(own,everyTitle ? Infinity : ownLimit);
    if (snapshot.comparisons && limits.has("popular"))
      popular(rangedComparison(snapshot.comparisons,"0000","9999").popular,everyTitle ? Infinity : popularLimit);
  }
  return result;
}
let posterView=0, pendingPreviewPosters=Promise.resolve();
function showReportPosters(report,source) {
  const version=++posterView;
  let style=document.getElementById("recap-posters");
  if (report.mode!=="demo" && (report.mode!=="live" || (offline && !globalThis.playbackArtwork.enabled))) { if (style) style.textContent=""; return; }
  if (!style) {
    style=document.createElement("style"); style.id="recap-posters"; document.head.append(style);
  }
  if (report.mode==="demo") { style.textContent=demoPosterStyles(posterVariable); return; }
  const candidates=posterCandidates(report,source,null);
  if (offline) {
    style.textContent=":root{}";
    const rule=style.sheet.cssRules[0];
    pendingPreviewPosters=Promise.allSettled([...candidates].map(([name,item])=>globalThis.playbackArtwork.lookup(item).then(image=>{
      if (image && version===posterView && dataset===report && globalThis.playbackArtwork.enabled)
        rule.style.setProperty(name,`url('${image.data}')`);
    })));
    return;
  }
  const rules=[...candidates].map(([name,url])=>`${name}:url('${url}')`);
  style.textContent=":root{"+rules.join(";")+"}";
}
async function embeddedPosterCss(report,source,snapshot,coverage,onProgress,stillOpen) {
  if (report.mode==="demo") return demoPosterStyles(posterVariable);
  if (report.mode!=="live" || (offline && !globalThis.playbackArtwork.enabled)) return "";
  const queue=[...posterCandidates(report,source,snapshot,coverage)];
  if (!queue.length) return "";
  const rules=[], total=queue.length;
  let processed=0;
  onProgress(0,total);
  const credits=new Map();
  async function worker() {
    while (queue.length && dataset===report && stillOpen()) {
      const [name,path]=queue.shift();
      if (offline) {
        const image=await globalThis.playbackArtwork.lookup(path);
        if (image) {
          rules.push(`${name}:url('${image.data}')`);
          credits.set(image.source,{source:image.source,label:path.title+" · "+image.credit});
        }
        onProgress(++processed,total);
        continue;
      }
      const abort=new AbortController();
      const timer=setTimeout(()=>abort.abort(),20000);
      try {
        const response=await fetch(path,{signal:abort.signal});
        if (!response.ok || response.headers.get("Content-Type")!=="image/jpeg") continue;
        const blob=await response.blob();
        if (blob.size>128*1024 || !blob.size) continue;
        const url=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);
          reader.onerror=()=>reject(reader.error);
          reader.readAsDataURL(blob);
        });
        rules.push(`${name}:url('${url}')`);
      } catch { /* Keep the gradient when the source has no usable image. */ }
      finally { clearTimeout(timer); onProgress(++processed,total); }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,total)},worker));
  if (offline && !globalThis.playbackArtwork.enabled) return "";
  if (credits.size) snapshot.artworkCredits=[...credits.values()].sort((a,b)=>a.label.localeCompare(b.label));
  return ":root{"+rules.join(";")+"}";
}

async function loadComparison(report) {
  showReportPosters(report);
  const version=++comparisonVersion;
  if (!report.plex) { report.comparison={count:0}; return; }
  report.comparison=null;
  const start=new Date(report.start+"T00:00:00"), end=new Date(report.end+"T00:00:00");
  end.setDate(end.getDate()+1);
  try {
    const source = await comparisonSource(report,start,end);
    if(version!==comparisonVersion || dataset!==report) return;
    report.comparison=summarizeViewers(report,source);
    showReportPosters(report,source);
  } catch { if(version!==comparisonVersion) return; report.comparison = {error:true}; }
  if (dataset === report && view === "overview" && !busy) render();
  if (dataset === report && $("preview").open && previewType === "wrapped" && previewViewerReady()) {
    $("preview-body").innerHTML = previewWrappedReport();
    $("preview-share").disabled=false;
    for (const button of $("preview-actions").querySelectorAll('[data-action="pdf"],[data-action="print"],[data-action="viewer-html"],[data-action="host-recap"]')) button.disabled=false;
  }
}

function episodeNumberKey(season,episode) {
  if (![season,episode].every(n=>n!=null && /^\d+$/.test(String(n)))) return null;
  return Number(season)+":"+Number(episode);
}
function watchedEpisodeKey(play,name,slot) {
  return slot ? JSON.stringify([play.parentRating || name,slot]) : play.rating || play.title;
}
function playbackLast(row) {
  return row.lastDay || row.day || Number(row.stopped) || Number(row.at) || 0;
}
function sharedFileCoverage(rows) {
  const cutoff=threshold("episode"), completed=[], reachedEnd=[];
  let intervals=[], pending=[];
  const ordered=[...rows].sort((a,b)=>{
    if (a.at && b.at) return a.at-b.at;
    return String(a.day || "").localeCompare(String(b.day || "")) || (a.fileOrder ?? 0)-(b.fileOrder ?? 0);
  });
  for (const row of ordered) {
    if (!(row.runtime>0 && row.seconds>0)) continue;
    const duration=Math.min(1,row.seconds/row.runtime);
    const exact=row.offsetSeconds!=null && row.offsetSeconds!=="" && Number.isFinite(Number(row.offsetSeconds));
    const percent=row.endPercent!=null && row.endPercent!=="" && Number.isFinite(Number(row.endPercent));
    const end=exact ? Number(row.offsetSeconds)/row.runtime : percent ? Number(row.endPercent)/100 : null;
    // An exact endpoint places playback in the last segment, even when its
    // boundary within the file is unknown. A rounded percentage cannot do that.
    if (exact && end>=1-1e-9) reachedEnd.push(row);
    const hi=end==null ? null : Math.max(0,Math.min(1,end));
    const span=hi==null ? duration : Math.min(duration,hi);
    if (span+1e-9>=cutoff) {
      completed.push({row,rows:[row]});
      continue;
    }
    // With no end position a short play may simply repeat the beginning.
    if (hi==null || span<=0) continue;
    intervals.push([hi-span,hi]);
    pending.push(row);
    intervals.sort((a,b)=>a[0]-b[0]);
    const merged=[];
    for (const interval of intervals) {
      const last=merged[merged.length-1];
      if (last && last[1]>=interval[0]) last[1]=Math.max(last[1],interval[1]);
      else merged.push(interval);
    }
    intervals=merged;
    const covered=intervals.reduce((n,[start,end])=>n+end-start,0);
    if (covered+1e-9>=cutoff) {
      completed.push({row,rows:pending});
      intervals=[]; pending=[];
    }
  }
  return {completed,reachedEnd};
}
function episodeCredits(plays) {
  const items=new Map(), files=new Map();
  function credit(row,season,episode) {
    const slot=episodeNumberKey(season,episode), name=row.group || row.title;
    const key=watchedEpisodeKey(row,name,slot);
    if (!key) return null;
    const ownerKey=JSON.stringify([row.owner,name,key]);
    if (!items.has(ownerKey)) items.set(ownerKey,{play:row,season,episode,key,slot,
      fraction:0,views:0,unknown:false,last:0,sharedWith:"",rows:new Set()});
    return items.get(ownerKey);
  }
  function seen(item,row,sharedWith="") {
    const last=playbackLast(row);
    if (!item.last || last>item.last || (last===item.last && !sharedWith)) {
      item.last=last; item.play=row; item.sharedWith=sharedWith;
    }
    item.rows.add(row);
  }
  for (const row of plays) {
    if (row.type!=="episode" || !(row.seconds>0)) continue;
    const item=credit(row,row.season,row.episode);
    if (!item) continue;
    seen(item,row);
    if (row.fileEpisodes?.length>1) {
      const group=JSON.stringify([row.owner,row.parentRating || row.group || row.title,row.fileEpisodes]);
      if (!files.has(group)) files.set(group,[]);
      files.get(group).push(row);
      // Without segment boundaries, the file's percent is not an episode percent.
      item.unknown=true;
    } else if (row.runtime>0) item.fraction+=row.seconds/row.runtime;
    else item.unknown=true;
  }
  for (const rows of files.values()) {
    const episodes=rows[0].fileEpisodes;
    const {completed,reachedEnd}=sharedFileCoverage(rows);
    function record(row,season,episode) {
      const item=credit(row,season,episode);
      const companion=episodeNumberKey(row.season,row.episode)!==item.slot;
      const source=companion ? "S"+String(row.season).padStart(2,"0")+"E"+String(row.episode).padStart(2,"0") : "";
      seen(item,row,source);
      return item;
    }
    for (const {row,rows:contributing} of completed) {
      for (const [season,episode] of episodes) {
        const item=record(row,season,episode);
        item.fraction++;
        for (const part of contributing) item.rows.add(part);
      }
    }
    const [lastSeason,lastNumber]=episodes[episodes.length-1];
    for (const row of reachedEnd) record(row,lastSeason,lastNumber).unknown=true;
  }
  for (const item of items.values()) {
    item.views=Math.floor(item.fraction+1-threshold("episode")+1e-9);
    item.rows=[...item.rows];
    if (item.views) item.unknown=false;
  }
  return [...items.values()];
}
function episodeCounts(plays,credits=episodeCredits(plays)) {
  const shows=new Map();
  for (const r of plays) {
    if (r.type!=="episode") continue;
    const name=r.group || r.title;
    const show=shows.get(name) || {seconds:0,played:new Map(),finished:new Set(),unknown:new Set(),numbered:new Set(),finishedByViewer:new Map()};
    shows.set(name,show);
    if (r.seconds>0) show.seconds+=r.seconds;
  }
  for (const item of credits) {
    const {play:r,key,slot}=item, name=r.group || r.title;
    const show=shows.get(name);
    if (slot) show.numbered.add(slot);
    const playback=show.played.get(key) || {fraction:0,last:0,season:item.season,number:item.episode,slot};
    // All users shows an individual's highest progress and the latest play date
    // independently. A later partial play cannot explain another viewer's finish.
    if (playback.sharedWith===undefined || item.fraction>playback.fraction || (item.fraction===playback.fraction && !item.sharedWith)) {
      playback.sharedWith=item.sharedWith;
    }
    if (!playback.last || item.last>playback.last) playback.last=item.last;
    playback.fraction=Math.max(playback.fraction,item.fraction);
    show.played.set(key,playback);
    if (item.views) {
      show.finished.add(key);
      show.unknown.delete(key);
      if (slot) {
        if (!show.finishedByViewer.has(r.owner)) show.finishedByViewer.set(r.owner,new Set());
        show.finishedByViewer.get(r.owner).add(slot);
      }
    } else if (item.unknown && !show.finished.has(key)) show.unknown.add(key);
  }
  return shows;
}
function episodeTotals(shows) {
  const totals={started:0,finished:0,unknown:0,seconds:0};
  for (const show of shows.values()) {
    totals.started+=show.played.size;
    totals.finished+=show.finished.size;
    totals.unknown+=show.unknown.size;
    totals.seconds+=show.seconds;
  }
  return totals;
}
function episodePlaybackTime(seconds) {
  if (seconds>=86400) return countLabel(Math.floor(seconds/86400),"day")+" and "+countLabel(Math.floor(seconds/3600)%24,"hour");
  if (seconds>=3600) return hourLabel(seconds);
  return seconds>0 && seconds<60 ? "less than a minute" : countLabel(Math.floor(seconds/60),"minute");
}
function episodeSummaryLine({started,finished,unknown,seconds},includeStarted=true) {
  const parts=includeStarted ? [countLabel(started,"episode")+" started"] : [];
  parts.push(finished.toLocaleString()+" finished",episodePlaybackTime(seconds)+" playback time");
  return parts.join(", ")+(unknown ? " · "+unknown.toLocaleString()+" with unknown completion" : "");
}
function regularCatalogEpisode([season,episode]) {
  return season>0 && episode>0;
}
function watchedSeriesCatalog(name,regularEpisodes) {
  const catalog=dataset.requestEpisodeCatalog?.[dataset.watchSeriesKeys?.[name]];
  if (catalog?.regularEpisodes || !regularEpisodes) return catalog;
  return {...catalog,regularEpisodes};
}
function airedSeriesEpisodes(catalog,end) {
  if (!catalog?.regularEpisodes?.length) return [];
  const titles=new Map((catalog.episodes || []).map(([s,e,title])=>[episodeNumberKey(s,e),title]));
  return catalog.regularEpisodes
    .filter(entry=>regularCatalogEpisode(entry) && entry[2] && entry[2]<=end)
    .map(([s,e,day])=>[s,e,day,titles.get(episodeNumberKey(s,e)) || ""]);
}
function seriesCompletedBadge(label="Completed") {
  return `<small class="series-complete-note" title="One viewer watched the first and last aired regular episodes and at least 96% of the series, including qualifying multipart episodes.">${label}</small>`;
}
function multipartEpisodePart(title) {
  if (typeof title!=="string") return null;
  const match=/^(.+?)\s*\(([1-9]\d*|[ivxlcdm]+)\)$/i.exec(title.normalize("NFKC").trim());
  if (!match) return null;
  const stem=match[1].trim().replace(/\s+/g," ").toLowerCase();
  if (!stem) return null;
  const suffix=match[2].toUpperCase();
  if (/^\d+$/.test(suffix)) {
    const number=Number(suffix);
    return Number.isSafeInteger(number) ? {stem,number} : null;
  }
  if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(suffix)) return null;
  const digits={I:1,V:5,X:10,L:50,C:100,D:500,M:1000};
  let number=0;
  for (let i=0;i<suffix.length;i++) {
    const value=digits[suffix[i]];
    number+=value<(digits[suffix[i+1]] || 0) ? -value : value;
  }
  return {stem,number};
}
// airedEpisodes contains [season, episode, air date, title] for eligible regular episodes.
// Each viewer's evidence consists only of slots that met the playback threshold.
function seriesCompletion(airedEpisodes,finishedByViewer) {
  const bySlot=new Map();
  for (const entry of airedEpisodes) {
    const slot=episodeNumberKey(entry[0],entry[1]);
    if (slot && regularCatalogEpisode(entry) && (!bySlot.has(slot) || !bySlot.get(slot)[3])) bySlot.set(slot,entry);
  }
  const ordered=[...bySlot.entries()].sort(([,a],[,b])=>a[0]-b[0] || a[1]-b[1]);
  const inferred=new Set();
  if (!ordered.length) return {completed:false,inferred};

  const continuations=new Map();
  let previous=null;
  for (const [slot,[season,episode,,title]] of ordered) {
    const part=multipartEpisodePart(title);
    const follows=part && previous && previous.season===Number(season) && previous.episode+1===Number(episode)
      && previous.stem===part.stem && previous.number+1===part.number;
    const first=part?.number===1 ? slot : follows ? previous.first : null;
    if (follows && first) continuations.get(first).push(slot);
    if (part?.number===1) continuations.set(first,[]);
    previous=first ? {...part,season:Number(season),episode:Number(episode),first} : null;
  }

  const recorded=new Set();
  let completed=false;
  for (const finished of finishedByViewer.values()) {
    const viewed=new Set();
    for (const slot of finished) {
      if (!bySlot.has(slot)) continue;
      viewed.add(slot);
      recorded.add(slot);
      for (const continuation of continuations.get(slot) || []) {
        viewed.add(continuation);
        inferred.add(continuation);
      }
    }
    if (viewed.has(ordered[0][0]) && viewed.has(ordered[ordered.length-1][0])
        && viewed.size*100>=ordered.length*96) completed=true;
  }
  for (const slot of recorded) inferred.delete(slot);
  return {completed,inferred};
}
function episodeSummary(shows,limit=Infinity) {
  const totals=episodeTotals(shows);
  const byTitle=new Map((dataset.episodeCatalog || []).map(s=>[s.title,s]));
  const rows=[...shows].filter(([,s])=>s.played.size).sort((a,b)=>b[1].seconds-a[1].seconds || a[0].localeCompare(b[0]));
  const tableRows=rows.slice(0,limit).map(([name,show])=>{
    const catalog=watchedSeriesCatalog(name,byTitle.get(name)?.episodes);
    const aired=airedSeriesEpisodes(catalog,dataset.end);
    const {completed}=seriesCompletion(aired,show.finishedByViewer);
    const airedSlots=new Set(aired.map(([season,episode])=>episodeNumberKey(season,episode)));
    let watched=0;
    for (const slot of airedSlots) if (show.numbered.has(slot)) watched++;
    const who=dataset.plex==="all" ? "Together, the included viewers played" : "This viewer played";
    let note="";
    if (watched>0 && watched===airedSlots.size) {
      note=`<small class="all-episodes-note" title="${who} at least part of every regular episode aired by the end of this period."><span aria-hidden="true">★</span>all episodes watched</small>`;
    } else if (watched*10>airedSlots.size*9) {
      note=`<small class="episode-coverage-note" title="${who} at least part of these aired regular episodes in this period.">Over 90% watched (${watched.toLocaleString()} of ${airedSlots.size.toLocaleString()})</small>`;
    }
    const unknown=show.unknown.size ? `<small class="episode-unknown" title="Completion is unknown because the runtime is missing.">${show.unknown.size.toLocaleString()} unknown</small>` : "";
    return `<tr><th scope="row"><button type="button" class="request-episode-link" data-watched-episodes="${escape(name)}" aria-haspopup="dialog" aria-label="${escape("View episodes of "+name)}">${escape(name)}</button>${completed ? seriesCompletedBadge() : ""}${note}</th><td>${show.played.size.toLocaleString()}</td><td>${show.finished.size.toLocaleString()}${unknown}</td><td>${escape(episodePlaybackTime(show.seconds))}</td></tr>`;
  }).join("");
  return `<section class="panel wrapped-section episode-summary"><h2>Episodes watched</h2>
    ${rows.length ? `<p>${escape(episodeSummaryLine(totals))}</p>
    <table class="episode-table" aria-label="Episodes watched by show">
      <colgroup><col class="episode-show-col"><col><col><col class="episode-time-col"></colgroup>
      <thead><tr><th scope="col">Show</th><th scope="col">Started</th><th scope="col">Finished</th><th scope="col" aria-sort="descending">Playback time</th></tr></thead>
      <tbody>${tableRows}</tbody></table>` : '<p>No episodes started in this period.</p>'}</section>`;
}

const comparisonOptions={movie:true,episode:true,seconds:true,sessions:false,average:true,leader:true};
try {
  const saved=!samplePage && JSON.parse(localStorage.getItem("playback-comparison"));
  if (typeof saved?.completed==="boolean") Object.assign(comparisonOptions,{movie:saved.completed,episode:saved.completed});
  for(const k of Object.keys(comparisonOptions)) if(typeof saved?.[k]==="boolean") comparisonOptions[k]=saved[k];
} catch {}
const metricChoices=[["movie","Movies completed",String],["episode","Episodes completed",String],["seconds","Viewing time",hours],["sessions","Playback sessions",String]];
const enabledMetrics=()=>metricChoices.filter(([key])=>comparisonOptions[key]);
const scoreName=s=>s.selected ? "Me" : s.label;
function comparisonChart() {
  if(dataset.plex==="all") return "";
  const c=dataset.comparison;
  const peers=c?.scores?.filter(s=>!s.selected) || [];
  const plays=included("plays").filter(periodPlay);
  const own={movie:0,episode:0,seconds:plays.reduce((n,r)=>n+r.seconds,0),sessions:plays.length};
  for (const item of viewing(plays.filter(p=>p.type==="movie"))) own.movie+=item.views;
  for (const item of episodeCredits(plays)) own.episode+=item.views;
  return `<section class="panel wrapped-section"><h2>Activity compared with peers</h2>${!peers.length ? "<p>"+(!c ? "Loading comparison…" : c.error ? "Comparison unavailable." : "No eligible peers.")+"</p>" :
    enabledMetrics().map(([key,title,format])=>{
      const top=[...c.scores].sort((a,b)=>b[key]-a[key] || scoreName(a).localeCompare(scoreName(b)))[0];
      const bars=[["Me",own[key]]];
      if(comparisonOptions.average) bars.push(["Peer average",peers.reduce((n,s)=>n+s[key],0)/peers.length]);
      if(comparisonOptions.leader) bars.push(["Top viewer · "+scoreName(top),top[key]]);
      const max=Math.max(1,...bars.map(b=>b[1]));
      return `<div class="comparison-metric"><h3>${title}</h3>${bars.map(([label,value],i)=>
        `<div class="bar-label"><span>${escape(label)}</span><strong>${escape(format(Math.round(value*10)/10))}</strong></div><div class="bar-track"><i class="bar-${i?1:0}" style="width:${value/max*100}%"></i></div>`).join("")}</div>`;
    }).join("")}</section>`;
}
function mediaIdentity(row) {
  if (row.type==="episode" && (row.parentRating || row.group) && [row.season,row.episode].every(n=>n!=null && n!==""))
    return JSON.stringify([row.type,row.parentRating || row.group,String(row.season),String(row.episode)]);
  return JSON.stringify([row.type,row.rating || [row.group,row.title,row.year ?? null]]);
}
const playKey = row => JSON.stringify([row.owner ?? null,mediaIdentity(row)]);
function groupRows(rows,key) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(row);
  }
  return [...groups.values()];
}
function watchDuration(seconds,compact=false) {
  const minutes=Math.floor(seconds/60), hours=Math.floor(minutes/60), days=Math.floor(hours/24);
  if (compact) return [days && days+"d",hours%24 && hours%24+"h",minutes%60+"m"].filter(Boolean).join(" ");
  return [countLabel(days,"day"),countLabel(hours%24,"hour"),countLabel(minutes%60,"minute")].join(", ");
}
function requestEstimate(rows) {
  const unknown = rows.filter(r=>r.files===null).length;
  if (unknown && unknown === rows.length) return "Size unknown";
  return requestGB(uniqueBytes(rows))+" matched"+(unknown ? " · "+unknown+" unknown" : "");
}
function requestBreakdown(rows) {
  const movies=rows.filter(r=>r.type==="Movie"), shows=rows.filter(r=>r.type==="TV series");
  const key=r=>r.reportTitleKey ?? JSON.stringify([r.title.trim().toLowerCase(),r.year || null]);
  const titles=list=>new Set(list.map(key)).size;
  const seasons=new Set();
  let incompleteSeasons=false, unassignedStorage=false;
  const seasonRows=shows.map(row=>{
    const requested=row.seasons || [];
    const known=new Set(requested.map(String));
    const files=row.files?.filter(file=>{
      const numbers=file.seasons ?? (file.episodes || []).map(pair=>pair[0]);
      for (const n of numbers) if (n!=null && n!=="") known.add(String(n));
      // Older files for an explicit season request can lack per-episode numbers.
      if (requested.length || numbers.length) return true;
      incompleteSeasons=true;
      unassignedStorage=true;
      return false;
    });
    if (!known.size) incompleteSeasons=true;
    for (const number of known) seasons.add(JSON.stringify([key(row),number]));
    return {files};
  });
  const storage=(list,partial=false)=>{
    const bytes=uniqueBytes(list);
    if (partial || list.some(r=>r.files==null)) return bytes ? "At least "+requestGB(bytes) : "Unknown";
    return requestGB(bytes);
  };
  return {
    shows:countLabel(titles(shows),"show"),movies:countLabel(titles(movies),"movie"),
    seasons:incompleteSeasons ? (seasons.size ? "At least "+countLabel(seasons.size,"season") : "Seasons unknown") : countLabel(seasons.size,"season"),
    tvSize:storage(shows),seasonSize:storage(seasonRows,unassignedStorage),movieSize:storage(movies),total:storage(rows)
  };
}
function requestStorageGroups(rows,inventory,from,through) {
  const files=new Map(), unknownDays=new Set();
  for (const row of recapRequestRows(rows.filter(fulfilledRequest),inventory)) {
    const day=row.date ? requestDay(row) : "";
    if (day && (day<from || day>through)) continue;
    if (row.files==null) unknownDays.add(day);
    for (const file of row.files || []) {
      if (!files.has(file.id)) files.set(file.id,new Map());
      const dated=files.get(file.id);
      // Preserve uniqueBytes' last matching size, even in an older inventory
      // where the same file ID was recorded with different sizes on two dates.
      dated.delete(day);
      dated.set(day,file.bytes);
    }
  }
  const groups=new Map();
  for (const dated of files.values()) {
    const dates=[...dated.keys()];
    let previous=0;
    dates.forEach((day,index)=>{
      const bytes=dated.get(day);
      if (bytes===previous) return;
      // A group contributes once if any of its request dates is selected.
      // A later size revision contributes just its difference on those dates.
      const days=dates.slice(index).sort(), key=JSON.stringify(days);
      if (!groups.has(key)) groups.set(key,{days,bytes:0});
      groups.get(key).bytes+=bytes-previous;
      previous=bytes;
    });
  }
  const result=[...groups.values()];
  if (unknownDays.size) result.push({days:[...unknownDays].sort(),bytes:null});
  return result;
}
function viewerRequestStorage(report,source,from,through) {
  if (!Array.isArray(source.requests) || report.requestsAvailable===false) return null;
  const eligible=new Set(source.owners);
  const owners=new Map(), rowsByOwner=new Map();
  if (report.mode==="demo") {
    for (const owner of eligible) rowsByOwner.set(owner,[]);
  } else {
    for (const user of users.seerr) {
      const key=requesterKey(user), owner=profiles[key]?.parent || key;
      if (!eligible.has(owner) || hidden.has(key) || globalExclusions.has(key)) continue;
      owners.set(String(user.id),owner);
      if (!rowsByOwner.has(owner)) rowsByOwner.set(owner,[]);
    }
  }
  for (const row of source.requests) {
    const owner=row.owner ?? owners.get(String(row.requester));
    rowsByOwner.get(owner)?.push(row);
  }
  const result=new Map();
  const selected=report.plex==="all" ? null : profiles[plexKey(report.plex)]?.parent || plexKey(report.plex);
  for (const [owner,rows] of rowsByOwner) {
    if (owner!==selected) result.set(owner,requestStorageGroups(rows,rows,from,through));
  }
  if (selected && (report.mode==="demo" || report.seerr)) {
    const included=report.requests.filter(row=>!excluded.requests.has(row.id));
    result.set(selected,requestStorageGroups(included,report.requests,from,through));
  }
  return result;
}
function rangedRequestStorage(groups,start,end,allTime) {
  if (!groups) return null;
  let total=0;
  for (const {days,bytes} of groups) {
    if (!days.some(day=>day ? day>=start && day<=end : allTime)) continue;
    if (bytes==null) return null;
    total+=bytes;
  }
  return total;
}
function requestTile(rows) {
  const r=requestBreakdown(rows);
  return [[r.shows,r.seasons,r.movies].join(" · "),r.total==="Unknown" ? "Storage unknown" : r.total+" of storage"];
}
const metricNames = {watch:"Watch time",movies:"Movies watched",shows:"Shows watched",episodes:"Episodes completed",plays:"Playback sessions",requests:"Requests"};
function metricIcon(key) {
  const shapes={
    watch:'<path d="M2 12s3.7-7 10-7 10 7 10 7-3.7 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    movies:'<path d="m3 8 17-4 1 4-17 4-1-4Zm1 4v8h16V9M7 7l3 3m3-5 3 3"/>',
    shows:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="m8 2 4 5 5-5"/>',
    episodes:'<path d="M8 3h12a1 1 0 0 1 1 1v12"/><rect x="3" y="7" width="14" height="14" rx="2"/><path d="m6.5 14 2.5 2.5 4.5-5"/>',
    plays:'<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4Z"/>',
    requests:'<path d="M3 10 6 4h12l3 6v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Zm0 1h5l2 3h4l2-3h5"/>'
  };
  return '<svg class="metric-icon icon-'+key+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+shapes[key]+'</svg>';
}
function metricRank(key,value) {
  if (!dataset.plex || dataset.plex==="all") return "";
  const scores=dataset.comparison?.tileScores;
  const field={watch:"seconds",movies:"moviesWatched",shows:"showsWatched",episodes:"episode",plays:"sessions",requests:"requestBytes"}[key];
  const selected=scores?.find(s=>s.selected);
  const state=label=>`<span class="metric-rank rank-state">${label}</span>`;
  if (!scores) return state(dataset.comparison===null ? "Ranking…" : "Rank unavailable");
  if (!selected) return state("Outside rankings");
  if (!Number.isFinite(value) || !Number.isFinite(selected[field])) return state("Rank unavailable");
  const peers=scores.filter(s=>!s.selected && Number.isFinite(s[field]));
  const place=1+peers.filter(s=>s[field]>value).length;
  const total=1+peers.length;
  const basis=key==="requests" ? "fulfilled request storage" : metricNames[key].toLowerCase();
  const description=`Rank ${place} of ${total} for ${basis} in this period.`+
    (total<scores.length ? ` ${countLabel(scores.length-total,"viewer")} with unavailable data excluded.` : "");
  const cup=place<=3 ? '<span class="rank-cup" aria-hidden="true"></span>' : "";
  return `<span class="metric-rank rank-place" data-place="${place}" title="${escape(description)}" aria-label="${escape(description)}">${cup}#${place} of ${total}</span>`;
}
function wrappedMetrics(data,standalone=false) {
  const cards=[];
  const add=(key,value,rankValue,lines=[],hint="")=>{
    const detail=lines.map(([name,v,sub])=>`<span class="metric-line${sub ? " metric-subline" : ""}"><span>${escape(name)}</span><b>${escape(v)}</b></span>`).join("");
    const face=`<span class="metric-topline">${metricIcon(key)}${metricRank(key,rankValue)}</span><span class="metric-name">${escape(metricNames[key])}</span><strong class="metric-value">${escape(value)}</strong>`+
      (detail ? `<span class="metric-details">${detail}</span>` : "");
    const attr=hint ? ` title="${escape(hint)}"` : "";
    cards.push(standalone ? `<div class="metric metric-${key}"${attr}>${face}</div>` :
      `<button type="button" class="metric metric-link metric-${key}" data-metric="${key}"${attr}>${face}</button>`);
  };
  const split=[["TV",watchDuration(data.watchByType.episode,true)],["Movies",watchDuration(data.watchByType.movie,true)]];
  if (data.watchByType.other) split.push(["Other",watchDuration(data.watchByType.other,true)]);
  add("watch",watchDuration(data.watch),data.watch,split);
  const movies=data.titles.filter(t=>t.type==="movie"), episodes=data.titles.filter(t=>t.type==="episode");
  const finished=t=>t.views>0;
  const distinct=(items,key)=>new Set(items.map(t=>t[key])).size;
  const movieCount=distinct(movies.filter(finished),"media"), showCount=distinct(episodes.filter(finished),"series");
  add("movies",movieCount.toLocaleString(),movieCount,[],"Each movie that reached the movie completion threshold counts once.");
  add("shows",showCount.toLocaleString(),showCount,[],"Each show with a completed episode counts once.");
  add("episodes",data.completed.episode.toLocaleString(),data.completed.episode,[],"Completed episode watches, including repeats.");
  const average=(items,type)=>items.length ? (data.plays.filter(p=>p.type===type).length/distinct(items,"media")).toLocaleString(undefined,{maximumFractionDigits:2}) : "—";
  add("plays",data.plays.length.toLocaleString(),data.plays.length,[["Avg per movie",average(movies,"movie")],["Avg per episode",average(episodes,"episode")]],
    "Included sessions per distinct movie or episode played, including partial plays.");
  if (dataset.requestsAvailable!==false) {
    const rows=data.requestRows.filter(inRange), r=requestBreakdown(rows);
    const bytes=rows.some(row=>row.files==null) ? null : uniqueBytes(rows);
    add("requests",r.total==="Unknown" ? "Storage unknown" : r.total+" total",bytes,[[r.shows,r.tvSize],[r.seasons,r.seasonSize,true],[r.movies,r.movieSize]],
      "Fulfilled requests. Season storage is part of show storage. The total counts each matched file once.");
  }
  return '<div class="metrics">'+cards.join("")+'</div>';
}
function sessionList(rows,status) {
  return `<ul class="drill-list">${rows.map(r=>{
    const label = status?.(r) || "";
    return `<li><strong>${escape(r.title)}</strong> · ${escape(sessionDuration(r.seconds))}
      <small>${escape(new Date(r.at*1000).toLocaleString())} · ${escape(r.device)}${label ? " · "+label : ""}</small></li>`;
  }).join("")}</ul>`;
}
function timeBranch(title, rows, body) {
  return `<details class="session-detail"><summary>${escape(title)} · ${sessionDuration(rows.reduce((n,r)=>n+r.seconds,0))}</summary>${body}</details>`;
}
function watchTree(plays) {
  return groupRows(plays,r=>JSON.stringify([r.type,r.type==="episode" ? r.parentRating || r.group : playKey(r)])).map(rows=>{
    const first = rows[0];
    if (first.type!=="episode") return timeBranch(first.title,rows,sessionList(rows));
    const seasons = groupRows(rows,r=>r.season).sort((a,b)=>Number(a[0].season)-Number(b[0].season));
    return timeBranch(first.group,rows,seasons.map(season=>{
      const episodes = groupRows(season,playKey).sort((a,b)=>Number(a[0].episode)-Number(b[0].episode));
      return timeBranch("Season "+(season[0].season ?? "?"),season,episodes.map(ep=>timeBranch(ep[0].title,ep,sessionList(ep))).join(""));
    }).join(""));
  }).join("");
}
function playBrowser(plays) {
  const types=[["episode","TV"],["movie","Movies"]];
  if(plays.some(r=>!["episode","movie"].includes(r.type))) types.push(["other","Other media"]);
  return `<div id="play-controls" class="tools">
    <label>View <select id="play-view"><option value="tree">Expandable list</option><option value="table">Table</option></select></label>
    ${types.map(([type,name])=>`<label><input type="checkbox" data-play-type value="${type}" checked> ${name}</label>`).join("")}
    <label><input type="checkbox" id="play-requested"> Requested by this viewer</label>
    <label id="play-group-field" hidden><input type="checkbox" id="play-group"> Group repeat plays</label>
    <label id="tree-order-field">Order <select id="play-order"><option value="group">Show and season</option><option value="asc">Completion · lowest first</option><option value="desc">Completion · highest first</option></select></label>
    <label id="table-order-field" hidden>Sort by <select id="play-table-sort">
      ${playColumns.flatMap(([key,label])=>["desc","asc"].map(dir=>`<option value="${key}-${dir}">${label} · ${key==="title" ? (dir==="asc"?"A–Z":"Z–A") : key==="date" ? (dir==="asc"?"oldest":"newest") : (dir==="asc"?"lowest":"highest")}</option>`)).join("")}
    </select></label></div>
    <p>Completion adds up included watch time in this period. Repeat watches can take a title above 100%.</p><div id="play-results"></div>`;
}

const playColumns=[["date","Last played"],["title","Title"],["fraction","Completion"],["seconds","Watch time"],["sessions","Plays"]];
let playTablePage=0;
function renderPlayResults(plays,types,order,table=false,group=true) {
  const visible=plays.filter(r=>types.has(["movie","episode"].includes(r.type) ? r.type : "other"));
  if(!visible.length) return "<p>No plays match these filters in this period.</p>";
  const selected=profiles[plexKey(dataset.plex)]?.parent || plexKey(dataset.plex);
  const groupsOfPlays=group ? groupRows(visible,r=>JSON.stringify([r.owner,r.type,r.rating || [r.group,r.year,r.season,r.episode,r.title]])) : visible.map(r=>[r]);
  const entries=groupsOfPlays.map(rows=>{
    rows.sort((a,b)=>b.at-a.at);
    const r=rows[0], used=rows.filter(s=>!excluded.plays.has(s.id));
    const known=used.filter(s=>s.runtime>0);
    const fraction=known.reduce((n,s)=>n+s.seconds/s.runtime,0);
    const exact=used.length>0 && known.length===used.length;
    const pct=(fraction*100).toLocaleString(undefined,{maximumFractionDigits:1,roundingMode:"floor"});
    const count=used.length+" included "+(used.length===1?"session":"sessions");
    let progress="Excluded from total", band="";
    if(used.length) {
      progress=exact ? pct+"% complete" : known.length ? "At least "+pct+"% · some runtimes unknown" : "Completion unknown";
      if(exact && fraction+1e-9<threshold(r.type)) band=fraction>0.5 ? "partial-yellow" : "partial-red";
    }
    const owner=r.owner && (profiles[r.owner]?.parent || r.owner);
    const ownerName=owner && (owner===selected ? "Me" : aliasFor(owner));
    const title=(ownerName ? ownerName+" · " : "")+r.title;
    const html=table ? "" : `<details class="session-detail"><summary><strong>${escape(title)}</strong> · <b class="${band}">${escape(progress)}</b> · ${count}</summary>
      ${sessionList(rows,s=>excluded.plays.has(s.id) ? "Excluded from total" : s.runtime>0 ? (100*s.seconds/s.runtime).toFixed(1)+"% of runtime this session" : "Runtime unknown")}</details>`;
    return {first:r,title,html,ownerName,progress,band,date:Number(r.at),sessions:rows.length,
      seconds:used.reduce((n,s)=>n+s.seconds,0),fraction:exact ? fraction : null};
  });
  const count=visible.length+" playback "+(visible.length===1?"session":"sessions");
  if(table) {
    const [key,dir]=order.split("-");
    const direction=dir==="asc"?1:-1;
    entries.sort((a,b)=>{
      if(key==="fraction" && (a.fraction===null)!==(b.fraction===null)) return a.fraction===null ? 1 : -1;
      const cmp=key==="title" ? a.first.title.localeCompare(b.first.title,undefined,{numeric:true}) : a[key]-b[key];
      return direction*cmp || a.first.title.localeCompare(b.first.title) || b.date-a.date;
    });
    const pages=Math.ceil(entries.length/pageSize);
    playTablePage=Math.min(playTablePage,pages-1);
    const columns=[playColumns[1],playColumns[2],playColumns[0],playColumns[3],playColumns[4]];
    return `<p>${count} · ${group ? entries.length+" grouped titles" : "one row per play"}</p>
      <table class="play-table"><thead><tr>${columns.map(([field,label])=>
        `<th scope="col" aria-sort="${field!==key?"none":dir==="asc"?"ascending":"descending"}"><button class="sort" data-play-sort="${field}">${label}${field===key?(dir==="asc"?" ↑":" ↓"):""}</button></th>`).join("")}</tr></thead>
      <tbody>${entries.slice(playTablePage*pageSize,(playTablePage+1)*pageSize).map(e=>
        `<tr><td><strong>${escape(e.first.title)}</strong><small>${escape([e.ownerName,e.first.type==="episode"?e.first.group:e.first.type,group?"":e.first.device].filter(Boolean).join(" · "))}</small></td>
        <td data-label="Completion"><b class="${e.band}">${escape(e.progress)}</b></td>
        <td data-label="Last played">${escape(new Date(e.date*1000).toLocaleString())}</td>
        <td data-label="Watch time">${escape(sessionDuration(e.seconds))}</td><td data-label="Plays">${e.sessions}</td></tr>`).join("")}</tbody></table>
        ${pages>1?`<div class="dialog-actions"><button class="ghost" data-play-page="-1" ${playTablePage===0?"disabled":""}>Previous</button><span>Page ${playTablePage+1} of ${pages}</span><button class="ghost" data-play-page="1" ${playTablePage+1===pages?"disabled":""}>Next</button></div>`:""}`;
  }
  if(order!=="group") {
    entries.sort((a,b)=>Number(a.fraction===null)-Number(b.fraction===null) ||
      (order==="asc"?1:-1)*(a.fraction-b.fraction) || a.title.localeCompare(b.title));
    return `<p>${count} · all matching titles ranked together</p>`+entries.map(e=>e.first.type==="episode" ? `<div><small>${escape(e.first.group)}</small>${e.html}</div>` : e.html).join("");
  }
  const groups=groupRows(entries,e=>e.first.type==="episode" ? JSON.stringify(["show",e.first.parentRating || e.first.group]) : JSON.stringify(["title",e.first.owner,e.first.rating || e.title,e.first.year]));
  const name=g=>g[0].first.type==="episode" ? g[0].first.group || "Unknown show" : g[0].title;
  groups.sort((a,b)=>name(a).localeCompare(name(b)));
  const tree=groups.map(group=>{
    if(group[0].first.type!=="episode") return group.map(e=>e.html).join("");
    const seasons=groupRows(group,e=>e.first.season).sort((a,b)=>Number(a[0].first.season)-Number(b[0].first.season));
    return `<details class="session-detail"><summary><strong>${escape(name(group))}</strong></summary>${seasons.map(season=>{
      season.sort((a,b)=>Number(a.first.episode)-Number(b.first.episode) || a.title.localeCompare(b.title));
      return `<details class="session-detail"><summary>Season ${escape(season[0].first.season ?? "?")}</summary>${season.map(e=>e.html).join("")}</details>`;
    }).join("")}</details>`;
  }).join("");
  return `<p>${count}</p>`+tree;
}

function refreshPlayResults() {
  const types=new Set([...$("play-controls").querySelectorAll("[data-play-type]:checked")].map(input=>input.value));
  const table=$("play-view").value==="table";
  $("play-group-field").hidden=!table;
  $("table-order-field").hidden=!table;
  $("tree-order-field").hidden=table;
  let rows=dataset.plays.filter(periodPlay);
  if($("play-requested").checked) {
    const requests=dataset.requests.filter(fulfilledRequest);
    rows=rows.filter(r=>requests.some(request=>matchesRequest(r,request)));
  }
  $("play-results").innerHTML=renderPlayResults(rows,types,table?$("play-table-sort").value:$("play-order").value,table,!table || $("play-group").checked);
}
$("metric-body").addEventListener("change",event=>{
  if(event.target.closest("#play-controls")) { playTablePage=0; refreshPlayResults(); }
});
$("metric-body").addEventListener("click",event=>{
  const button=event.target.closest("[data-play-sort],[data-play-page]");
  if(!button) return;
  if(button.dataset.playSort) {
    const key=button.dataset.playSort, control=$("play-table-sort");
    const [old,dir]=control.value.split("-");
    control.value=key+"-"+(key===old ? (dir==="asc"?"desc":"asc") : key==="title"?"asc":"desc");
    playTablePage=0;
  } else playTablePage+=Number(button.dataset.playPage);
  refreshPlayResults();
  if(button.dataset.playPage) $("play-results").scrollIntoView({block:"start"});
});
function metricDetails(key) {
  const data=stats();
  let body="";
  if (key==="watch") body=watchTree(data.plays);
  if (key==="plays") body="<p>Averages use the included movie or episode sessions divided by the distinct titles played, including partial plays.</p>"+playBrowser(dataset.plays.filter(periodPlay));
  if (["movies","shows","episodes"].includes(key)) {
    const type=key==="movies" ? "movie" : "episode";
    const finished=type==="episode" ? data.titles.filter(t=>t.type==="episode" && t.views) :
      groupRows(data.plays.filter(p=>p.type==="movie"),playKey).map(rows=>({...viewing(rows)[0],rows})).filter(t=>t.views);
    const items=groupRows(finished,t=>t.media).map(group=>({
      ...group[0],name:group[0].title,views:group.reduce((n,item)=>n+item.views,0),rows:group.flatMap(item=>item.rows)
    }));
    const entry=item=>`<details class="session-detail"><summary>${escape(item.name)} · ${item.views.toLocaleString()+" completed "+(item.views===1?"watch":"watches")}</summary>${sessionList(item.rows,r=>r.fileEpisodes?.length>1 ? "Shared episode file" : "")}</details>`;
    const grouped=groupRows(items,item=>item.series).sort((a,b)=>String(a[0].show).localeCompare(String(b[0].show)));
    const criterion=key==="movies" ? "Each movie that reaches "+(threshold(type)*100).toLocaleString()+"% counts once." :
      key==="shows" ? "One episode at "+(threshold(type)*100).toLocaleString()+"% completion qualifies a show." : "Each completed episode watch counts, including repeat watches.";
    body="<p>"+criterion+"</p>"+(items.length ? (key==="movies" ? items.sort((a,b)=>a.name.localeCompare(b.name)).map(entry).join("") :
      grouped.map(show=>{
        show.sort((a,b)=>Number(a.season)-Number(b.season) || Number(a.episode)-Number(b.episode) || a.name.localeCompare(b.name));
        return `<details class="session-detail"><summary>${escape(show[0].show)} · ${countLabel(show.length,"episode")}</summary>${show.map(entry).join("")}</details>`;
      }).join("")) : "<p>No completed watches in this period.</p>");
  }
  if (key==="requests") {
    const rows=sorted(data.requestRows.filter(inRange));
    body=`<p>Estimated total · ${escape(requestEstimate(rows))}</p>`+requestViewingTable(rows);
  }
  $("metric-heading").textContent=metricNames[key];
  $("metric-body").innerHTML=`<p>${escape(dataset.user)} · ${escape(period())}</p>`+(body || "<p>No contributing records in this period.</p>");
  if (key==="plays") { playTablePage=0; refreshPlayResults(); }
  $("metric-dialog").showModal();
}
function periodRankings(limit=10) {
  const scores=dataset.comparison?.scores;
  const metrics=enabledMetrics();
  if (!scores || !metrics.length) return "";
  const selected=scores.find(s=>s.selected);
  return `<section class="panel wrapped-section"><h2>Viewer rankings</h2><div class="comparison-grid viewer-rankings">${metrics.map(([key,title,format])=>{
    const ordered=scores.filter(s=>s[key]>0).sort((a,b)=>b[key]-a[key] || scoreName(a).localeCompare(scoreName(b)));
    const places=new Map();
    ordered.forEach((s,i)=>{ if (!places.has(s[key])) places.set(s[key],i+1); });
    const place=selected && places.get(selected[key]);
    const badge=selected ? `<p class="my-rank">Me · ${place ? "#"+place : "Unranked"}</p>` : "";
    const rows=ordered.slice(0,limit).map(s=>{
      const position=places.get(s[key]);
      const trophy=position<=3 ? '<span class="rank-cup" aria-hidden="true"></span>' : "";
      return `<li${s.selected ? ' class="my-rank-row"' : ""}><span class="rank-place" data-place="${position}">${trophy}#${position}</span><b>${escape(scoreName(s))}</b><strong>${escape(format(s[key]))}</strong></li>`;
    }).join("");
    return `<section class="leaderboard" data-ranking="${key}"><header class="leaderboard-head"><h3>${escape(title)}</h3>${badge}</header>
      ${rows ? `<ol role="list">${rows}</ol>` : '<p class="empty">No ranked viewers this period.</p>'}</section>`;
  }).join("")}</div></section>`;
}
function popularTitles(limit=10) {
  const popular=dataset.comparison?.popular;
  if(!popular) return "";
  const shows=popular.episode.slice(0,limit).map(t=>[t.title,countLabel(t.completed,"episode")+" watched by "+countLabel(t.viewers,"viewer"),"episode"]);
  const movies=popular.movie.slice(0,limit).map(t=>[t.title,"watched by "+countLabel(t.viewers,"user"),"movie"]);
  return `<section class="panel wrapped-section replay-popular"><h2>Popular on ${escape(branding.serverName)}</h2><div class="comparison-grid">
    <section><h3>Shows</h3>${posterShelf(shows,"Popular shows","No shows watched.")}</section>
    <section><h3>Movies</h3>${posterShelf(movies,"Popular movies","No completed movies.")}</section></div></section>`;
}
function dataUsage(limit=Infinity,adminTip=false) {
  const scores=dataset.comparison?.scores;
  if(!scores) return "";
  const rows=[...scores];
  if(dataset.plex!=="all" && !rows.some(s=>s.selected)) {
    const plays=included("plays").filter(periodPlay), measured=plays.filter(r=>r.streamKbps>0);
    rows.push({selected:true,sessions:plays.length,measured:measured.length,bytes:measured.reduce((n,r)=>n+r.streamKbps*125*r.seconds,0)});
  }
  rows.sort((a,b)=>b.bytes-a.bytes);
  if (!adminTip && rows.every(s=>!s.measured)) return "";
  const visible=rows.slice(0,limit);
  const gaps=visible.some(s=>s.measured<s.sessions);
  const tip=adminTip && gaps && dataset.mode==="live" && !offline
    ? ' Select <strong>All users</strong> and choose <strong>Refresh viewing history</strong> to check Tautulli for missing rates across eligible viewers.' : "";
  return `<section class="panel wrapped-section"><h2>Estimated streaming data</h2><p>Estimates use recorded stream bitrate × active watch time. Coverage counts sessions with a bitrate out of all included sessions.${tip}</p>
    <table><thead><tr><th>Viewer</th><th>Estimated transfer</th><th>Coverage</th></tr></thead><tbody>${visible.map(s=>{
      const estimate=s.measured ? formatBytes(s.bytes)+(s.measured<s.sessions ? " (partial)" : "") : s.sessions ? "No bitrate in saved history" : "No sessions";
      return `<tr><td>${escape(scoreName(s))}</td><td>${estimate}</td><td>${s.measured} of ${s.sessions}</td></tr>`;
    }).join("")}</tbody></table></section>`;
}
function highlights(data,limit=4) {
  const {titles,completed}=data;
  const facts=[hours(data.watch)+" of viewing · "+countLabel(completed.movie,"movie")+" and "+countLabel(completed.episode,"episode")+" finished"];
  if (data.top.length) {
    const [name,seconds,type]=data.top[0];
    const count=type==="episode" ? " · "+countLabel(data.shows.get(name).played.size,"different episode")+" played" : "";
    facts.push("Most watch time · "+name+" ("+hours(seconds)+count+")");
  }
  for(const item of titles.filter(t=>t.views>=3).sort((a,b)=>b.views-a.views))
    facts.push("Unusual repeat · "+item.title+" · "+item.views.toLocaleString()+" watches"+" across "+countLabel(item.sessions,"playback session"));
  return `<section class="panel wrapped-section"><h2>Highlights</h2><ul>${facts.slice(0,limit).map(f=>"<li>"+escape(f)+"</li>").join("")}</ul></section>`;
}

function recapCover(data,overviewMode,card) {
  const all=dataset.plex==="all";
  const year=dataset.rangePreset==="all" ? "∞" : "’"+dataset.end.slice(2,4);
  const showTime=layout.some(s=>s.enabled && (s.id==="metrics" || s.id==="highlights"));
  const time=showTime ? coverWatchTime(data.watch).split(", ").map(part=>`<span class="duration-part">${escape(part)}</span>`).join(", ") : "";
  if (reportFormat==="wrapped") {
    const titleSection=layout.find(s=>s.id==="titles" && s.enabled);
    const covers=titleSection ? data.top.filter(([,seconds,type])=>seconds>0 && (type==="movie" || type==="episode"))
      .slice(0,Math.min(3,titleSection.limit || 3)) : [];
    const userName=all ? "All viewers" : dataset.user;
    return `<header class="wrapped-cover">
      <div class="wrapped-liquid" aria-hidden="true"></div>
      <div class="wrapped-masthead"><p class="wrapped-brand">${escape(branding.reportName)}</p>
        ${overviewMode ? '<button type="button" class="wrapped-preview" data-action="wrapped">Preview report ↗</button>' : ""}</div>
      <div class="wrapped-cover-body"><div class="wrapped-cover-copy"><h2>${escape(userName)}</h2>
        <p class="wrapped-period">${escape(period())}${dataset.mode==="demo" ? " · Demo" : ""}</p>
        ${showTime ? `<p class="wrapped-watch-time"><strong data-cover-time>${time}</strong><span>watched</span></p>` : ""}
        ${replayReelButton(data,card)}</div>
      ${covers.length ? `<ol class="wrapped-poster-stack" aria-label="Top titles by watch time">${covers.map(([title,,type],i)=>
        `<li>${posterMarkup(title,type)}<span class="wrapped-poster-rank">#${i+1}</span><span class="wrapped-poster-name">${escape(title)}</span></li>`).join("")}</ol>` : ""}
      </div></header>`;
  }
  return `<header class="replay-heading"><div><p>${escape(all ? "All viewers" : dataset.user)}${dataset.mode==="demo" ? " · Demo" : ""}</p>
    <h2>${escape(branding.reportName)}</h2></div>${overviewMode ? '<button class="replay-preview" data-action="wrapped">Preview report ↗</button>' : ""}</header>
    <div class="replay-cover"><div class="replay-ribbon" aria-hidden="true"></div><span class="replay-year" aria-hidden="true">${year}</span>
    <div class="replay-cover-copy"><p>${escape(period())}</p>${showTime ? `<strong data-cover-time>${time} watched</strong>` : `<strong>${escape(branding.reportName)}</strong>`}${replayReelButton(data,card)}</div></div>`;
}

function posterShelf(items,label,empty) {
  if (!items.length) return `<p class="empty">${escape(empty)}</p>`;
  return `<ol class="replay-shelf" aria-label="${escape(label)}" tabindex="0">${items.map(([title,detail,type],i)=>{
    let color=0;
    for (const ch of title) color=(color*31+ch.codePointAt(0))%360;
    return `<li class="replay-poster" style="--poster-hue:${color}"><div class="replay-poster-art" aria-hidden="true"></div>${posterMarkup(title,type)}
      <span class="replay-place" aria-hidden="true">${i+1}</span><div class="replay-poster-caption"><strong>${escape(title)}</strong><small>${escape(detail)}</small></div></li>`;
  }).join("")}</ol>`;
}

function topTitlesShelf(data,limit) {
  const items=data.top.filter(row=>row[2]==="movie" || row[2]==="episode").slice(0,limit).map(([title,seconds,type])=>{
    const episodes=type==="episode" ? " · "+countLabel(data.shows.get(title).played.size,"episode")+" watched" : "";
    return [title,hours(seconds)+episodes,type];
  });
  return `<h3>Top titles by watch time</h3>${posterShelf(items,"Top titles by watch time","No included movie or TV plays.")}`;
}

function overview() {
  const data = stats();
  const card=recapShareCard(data);
  return `${offline?.readiness?.() || ""}<article class="replay recap-overview${reportFormat==="wrapped" ? " wrapped-format" : ""}">${recapCover(data,true,card)}
    <section class="recap-section">${topTitlesShelf(data,8)}</section>
    ${highlights(data)}${wrappedMetrics(data)}${episodeSummary(data.shows)}${comparisonChart()}${periodRankings(dataset.plex==="all"?Infinity:10)}${popularTitles()}${dataUsage(Infinity,true)}${shareCardFooter(card)}</article>`;
}

function visibleRequestRows() {
  let rows=sorted(dataset.requests.filter(row=>fulfilledRequest(row) && mediaTypes.has(row.type)));
  if (periodOnly) rows=rows.filter(inRange);
  return rows.filter(row=>row.title.toLowerCase().includes(query.toLowerCase()));
}

function requestReview() {
  const rows=visibleRequestRows();
  const selectedCount=rows.filter(row=>!excluded.requests.has(row.id)).length;
  const pagesCount=Math.max(1,Math.ceil(rows.length/pageSize));
  page=Math.min(page,pagesCount-1);
  return `<section class="panel"><div class="panel-head"><div><h2>Requests &amp; storage</h2>
    <p>${escape(dataset.user)} · All request dates</p></div>
    <button class="primary" data-action="checklist">Open checklist ↗</button></div><div class="tools">
    <input type="search" id="search" aria-label="Search titles" placeholder="Search titles" value="${escape(query)}">
    ${["Movie","TV series"].map(t=>`<label><input type="checkbox" data-media-type="${t}" ${mediaTypes.has(t)?"checked":""}> ${t==="Movie"?"Movies":"TV"}</label>`).join("")}
    <button class="ghost" data-action="include">Include matches</button><button class="ghost" data-action="exclude">Exclude matches</button>
    <span class="count">${selectedCount} of ${rows.length} matching rows included</span></div>
    <div class="table-wrap"><table class="selection-table"><thead><tr><th>Include</th>${sortHeader("title","Title")}
    ${sortHeader("date","Requested")}${sortHeader("last","Last watched")}<th title="Approved: accepted for acquisition. Completed: Seerr recorded the requested movie or seasons as available.">Status</th>${sortHeader("size","Storage")}</tr></thead><tbody>
    ${rows.slice(page*pageSize,(page+1)*pageSize).map(row=>`<tr class="${excluded.requests.has(row.id)?"excluded":""}">
      <td><input type="checkbox" data-row="${escape(row.id)}" aria-label="Include ${escape(row.title)}" ${excluded.requests.has(row.id)?"":"checked"}></td>
      <td><strong>${escape(row.title)}</strong><small>${escape(fileMeta(row))}</small>${statusMarkup(row,true)}</td>
      <td class="${ageClass(row)}">${escape(requestDateLabel(row))}</td><td>${watchedDate(matchingPlays(row))}</td>
      <td>${escape(row.status)}<small>${escape(row.note)}</small></td><td>${escape(formatBytes(size(row)))}<small>${escape(storageFinding(row))}</small></td></tr>`).join("")}
    </tbody></table></div>${rows.length?"":'<p class="empty">No matching rows.</p>'}
    ${pagesCount>1?`<div class="panel-head"><button class="ghost" data-action="prev" ${page===0?"disabled":""}>Previous</button>
    <p>Page ${page+1} of ${pagesCount}</p><button class="ghost" data-action="next" ${page+1===pagesCount?"disabled":""}>Next</button></div>`:""}
    ${storageSummaryFor(rows.filter(row=>!excluded.requests.has(row.id)))}</section>`;
}

let audit = null, auditVersion = 0;
async function loadIssues() {
  const version = ++auditVersion;
  audit = null;
  render();
  try {
    const snapshot = mode === "live" ? await get("/api/storage-issues") : {
      rows:demoUsers.flatMap((name,id) => demoReport(id).requests.filter(r => !size(r)).map(r => ({...r,owner:name,requester:String(id),bytes:size(r)})))
    };
    if (version !== auditVersion || view !== "issues") return;
    audit = snapshot;
    tell("");
  } catch(error) {
    if (version !== auditVersion || view !== "issues") return;
    audit = {rows:[],error:error.message};
  }
  render();
}
document.addEventListener("change",async event=>{
  const input=event.target;
  const kind=input.dataset.reviewKind;
  if (!kind) return;
  input.disabled=true;
  try {
    await get("/api/review",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind,key:input.dataset.key,value:input.value})});
    if (kind==="mappings") {
      users=await get("/api/users"); populatePickers(); matchRequester(); await update();
    } else {
      dataset=null; await loadIssues();
    }
    tell("Saved "+(kind==="mappings"?"viewer mapping.":"request review."));
  } catch(error) { render(); tell(error.message); }
});

function storageFinding(row) {
  if (row.files === null) return row.note;
  if (size(row) === 0) return row.files.length ? "Zero-byte files" : "No matched files";
  if (row.missingEpisodes?.length) return row.missingEpisodes.length+" missing aired episodes";
  if (row.files.some(file => file.bytes === 0)) return "Includes zero-byte files";
  return "";
}
function issuesPage() {
  if (!audit) return '<p class="empty">Loading storage snapshot…</p>';
  if (audit.error) return `<p class="empty">${escape(audit.error)}</p>`;
  const owner = r => r.owner || users.seerr?.find(u => String(u.id)===r.requester)?.name || "Requester "+r.requester;
  const reason = r => r.bytes === null ? r.note : r.zeroFiles ? r.zeroFiles+" zero-byte file(s)" :
    r.bytes === 0 ? "No matched files" : r.missingEpisodes?.length ? "Missing aired episodes" : "Review saved";
  const rows = audit.rows.filter(r => !hidden.has(requesterKey(users.seerr?.find(u => mode === "live" && String(u.id) === r.requester) || {id:r.requester}))).filter(r => [r.title,owner(r),reason(r),r.status].some(v => v.toLowerCase().includes(query.toLowerCase())));
  const reviewRows=rows.filter(r=>!r.seriesTag && (r.bytes===null || r.bytes===0 || r.review));
  const reviewPanel=mode==="live" ? `<section class="panel"><h2>Unmatched requests · ${reviewRows.length}</h2><p>Review local fulfillment when a library match is missing. Automatic uses the saved service data.</p>
    <div class="table-wrap"><table><thead><tr><th>Requester</th><th>Request</th><th>Finding</th><th>Report status</th></tr></thead><tbody>
    ${reviewRows.map(r=>`<tr><td>${escape(owner(r))}</td><td>${escape(r.title)}<small>${escape(r.type)} · Seerr #${escape(r.id)}</small></td><td>${escape(r.note)}</td><td>
    <select data-review-kind="requests" data-key="${escape(r.id)}" aria-label="Report status for ${escape(r.title)}">${[["","Automatic"],["unfulfilled","Unfulfilled"],["fulfilled","Fulfilled"]].map(([v,label])=>`<option value="${v}" ${(r.review || "")===v?"selected":""}>${label}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div></section>` : "";
  return `<section class="panel"><div class="panel-head"><div><h2>${rows.length} flagged items</h2><p>${audit.updated ? "Storage snapshot · "+escape(new Date(audit.updated).toLocaleString()) : "Demo data"}</p></div></div>
  <div class="tools"><input type="search" id="search" placeholder="Search title, requester, or issue" aria-label="Search flagged items" value="${escape(query)}"></div>
  ${reviewPanel}<div class="table-wrap"><table><thead><tr><th>Requester</th><th>Title</th><th>Finding</th><th>Storage</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td>${escape(owner(r))}</td><td><strong>${escape(r.title)}</strong><small>${escape(fileMeta(r))} · ${escape(r.status)}</small></td>
  <td>${escape(reason(r))}${r.missingEpisodes?.length ? `<details><summary>${r.missingEpisodes.length} missing aired episodes</summary>${escape(r.missingEpisodes.join(", "))}</details>` : ""}</td><td>${formatBytes(r.bytes)}</td></tr>`).join("")}
  </tbody></table></div>${rows.length ? "" : '<p class="empty">No matching findings.</p>'}</section>`;
}

function userInspection() {
  const filter = title => title.toLowerCase().includes(query.toLowerCase());
  const items = recapRequestRows(dataset.requests.filter(fulfilledRequest),dataset.requests).filter(row=>filter(row.title));
  const groups = new Map();
  for (const play of dataset.plays) {
    if (!filter(play.group)) continue;
    const entry = groups.get(play.group) || {count:0, seconds:0};
    entry.count++;
    entry.seconds += play.seconds;
    groups.set(play.group,entry);
  }
  return `<section class="panel"><div class="panel-head"><div><h2>${escape(dataset.user)}</h2>
    <p>Plex ID ${escape(dataset.plex)} · Seerr requester ID ${escape(dataset.seerr || "unlinked")}</p></div></div>
    <div class="tools"><input id="search" type="search" aria-label="Search titles" placeholder="Search titles" value="${escape(query)}"></div>
    <div class="panel-head"><h2>Fulfilled requests · all time</h2></div>${requestViewingTable(items)}
    <div class="panel-head"><h2>Recorded Tautulli sessions</h2></div>
    ${rank([...groups].sort((a,b) => b[1].count-a[1].count).map(([name,g]) => [name,g.count+" sessions · "+hours(g.seconds)]),"No matching sessions.")}</section>`;
}

let sharing = {};
function connectionGuide() {
  const services = [
    {
      name: "Tautulli",
      description: "Viewer IDs and names, titles, session times and pauses, runtimes, playback progress, platform, and stream bitrate when available.",
      tokenBenefit: "Choose Refresh viewing history to fetch the latest recorded streams immediately.",
      tokenTradeoff: "The dashboard needs a saved Tautulli API key and a reachable server to refresh.",
      backupBenefit: "Open tautulli.db to generate a viewing recap in this tab. A Tautulli backup alone is enough.",
      backupTradeoff: "History ends at the backup date. Open a newer backup to include later streams."
    },
    {
      name: "Seerr",
      description: "Requester names and account IDs, requested titles and seasons, request dates, fulfillment status, and IDs for matching titles to your library.",
      tokenBenefit: "Choose Recalculate storage in Requests &amp; storage to fetch new requests and current fulfillment statuses.",
      tokenTradeoff: "The dashboard needs a saved Seerr API key and a reachable server to refresh.",
      backupBenefit: "Use db.sqlite3 from an extracted backup to match requests and requested seasons to viewers locally.",
      backupTradeoff: "Requests and statuses reflect the backup date. Reimport a newer backup to see changes."
    },
    {
      name: "Radarr",
      description: "Movie titles, release years, library and TMDB IDs, and the size of each matched movie file.",
      tokenBenefit: "Recalculate storage to pick up movie downloads, replacements, and removals.",
      tokenTradeoff: "Playback needs a Radarr API key and access to the matching Radarr server to refresh movie sizes.",
      backupBenefit: "Use radarr.db to see how much disk space each matched movie request used on the backup date.",
      backupTradeoff: "Import a newer backup to see size changes after a movie file is replaced or removed."
    },
    {
      name: "Sonarr",
      description: "Series IDs, titles and tags, season and episode numbers, episode titles and air dates, and file sizes. For files containing multiple episodes, Playback also reads file metadata to match the episodes.",
      tokenBenefit: "Recalculate storage to update TV file sizes and check which aired episodes have files.",
      tokenTradeoff: "Playback needs a Sonarr API key and access to the matching Sonarr server to refresh TV storage.",
      backupBenefit: "Use sonarr.db to match a viewer’s plays to the episode catalog and measure storage for requested seasons.",
      backupTradeoff: "Import a newer backup to include episodes or file changes added after the snapshot."
    }
  ];
  const method = (heading, benefit, tradeoff) => `<div class="connection-method">
    <h4>${heading}</h4>
    <p><strong class="method-benefit"><span aria-hidden="true">+</span> Benefit</strong> ${benefit}</p>
    <p><strong class="method-tradeoff"><span aria-hidden="true">−</span> Trade-off</strong> ${tradeoff}</p>
  </div>`;
  return `<section class="panel connection-guide" aria-labelledby="guide-title">
    <div class="panel-head"><div><h2 id="guide-title">API tokens and database backups</h2>
    <p>The local dashboard uses API tokens to refresh from your servers. A backup opens in your browser’s memory and stays on this device.</p>
    <p>Tautulli and Seerr backups can contain email addresses. The importer skips email columns and filters out account names containing @ before adding viewers to a report.</p></div></div>
    ${services.map(service => `<section class="connection-guide-service"><h3>${service.name}</h3><p><strong>From the backup</strong> · ${service.description}</p>
      <div class="connection-methods">${method("API token",service.tokenBenefit,service.tokenTradeoff)}
        ${method("Database backup",service.backupBenefit,service.backupTradeoff)}</div></section>`).join("")}
  </section>`;
}
function setupPanel() {
  const openDatabase=offline
    ? '<label class="backup-picker primary">Open Tautulli database<input type="file" data-backup="tautulli" data-single-file aria-label="Open Tautulli database"></label>'
    : '<a class="primary" href="/offline#/sources/tautulli">Open browser importer</a>';
  const optionalLink=offline ? "#/sources/optional" : "/offline#/sources/optional";
  const restore=offline ? '<button class="secondary" type="button" data-restore-workspace>Restore backup</button>'
    : '<a class="secondary" href="/offline#/restore">Restore backup</a>';
  return `<div class="setup-choices">
    <section class="setup-choice setup-quick"><p class="setup-kicker">Easiest setup</p><h2>Quick recap</h2>
      <p>Open <code>tautulli.db</code> on this device and choose your viewers. A single backup gives you a point-in-time recap with watch time, top titles and viewer rankings.</p>
      <details class="setup-file-help"><summary>Where do I find the file?</summary><p>In Tautulli, go to <strong>Settings → Import &amp; Backups → Backup Database</strong>. Choose the resulting database file.</p></details>
      <div class="setup-actions">${openDatabase}</div></section>
    <section class="setup-choice"><h2>Add requests and storage</h2><p>Start with Tautulli and add the sources you use.</p>
      <dl class="setup-services"><dt>Seerr</dt><dd>Who requested each title and when. Pair with Tautulli to see whether they watched it.</dd>
      <dt>Radarr</dt><dd>Movie file sizes and storage used by requested movies.</dd>
      <dt>Sonarr</dt><dd>TV file sizes, aired episodes and series completion.</dd></dl>
      <div class="setup-actions"><a class="secondary" href="${optionalLink}">Choose sources</a></div></section>
    <section class="setup-choice"><h2>Restore a workspace</h2><p>Use a Playback backup to bring back your settings and any recap data saved with them.</p>
      <div class="setup-actions">${restore}</div></section>
    </div><div class="setup-links"><a class="sample-recap-link" href="${offline?"":"/offline"}#/sample" target="_blank" rel="noopener">Try a sample recap</a>
      ${!offline && !sharing.remote ? '<a href="#/sources/live">Connect live services</a>' : ""}</div>`;
}

function sources() {
  if (offline) return offline.readiness() + offline.panel() + offline.backupPanel() + connectionGuide();
  const labels = {tautulli:"Viewing history",seerr:"Users and media requests",radarr:"Movie files",sonarr:"Episode files"};
  const network = sharing.remote ? "" : `<section class="panel"><div class="panel-head"><div><h2>Local network access</h2>
    ${sharing.url ? `<p>Open <a href="${escape(sharing.url)}">${escape(sharing.url)}</a> on your home network.</p>` : "<p>Only this Mac can connect.</p>"}
    ${sharing.password ? `<details><summary>Show network sign-in</summary><p>Username <strong>playback</strong> · Password <code>${escape(sharing.password)}</code></p></details>` : ""}</div></div>
    <form id="network-settings" class="scope"><label>Network access<select name="mode">${[["off","Off"],["open","On · No password"],["password","On · Password protected"]].map(([key,label])=>`<option value="${key}" ${(sharing.mode || "off")===key?"selected":""}>${label}</option>`).join("")}</select></label>
    <label>Host LAN address<input name="address" value="${escape(sharing.address || "")}" placeholder="192.168.1.10"></label>
    <button class="secondary">Apply</button><small>With no password, anyone who can reach this address can use the dashboard.</small></form></section>`;
  return `<section class="panel"><div class="panel-head"><div><h2>Use local files</h2><p>Open a database to create a recap or restore a saved Playback workspace in your browser.</p>
  <div class="setup-links"><a href="/offline#/sources">Open local database importer</a><a href="/offline#/restore">Restore a workspace</a><a href="/Playback-offline.html" download>Download offline edition</a><a href="/Playback-web.zip" download>Download self-hostable web utility</a><a href="/Playback-source.zip" download>Download MIT-licensed source</a></div></div></div></section>
  <section class="panel" id="live-service-settings"><div class="panel-head"><div><h2>Live services</h2><p>Connect Tautulli to load viewing history. Seerr, Radarr and Sonarr are optional. Enter each service’s URL, then paste its API key or select its configuration folder to read the key.</p></div></div>
  <div class="connection-list">${Object.entries(labels).map(([service,label]) => `<div class="connection"><div>
  <strong>${service[0].toUpperCase()+service.slice(1)}</strong><p>${label}</p><small>${escape(urls[service])}</small></div>
  <span class="${connection[service] ? "configured" : ""}">${connection[service] ? "Configured" : "Setup needed"}</span>${sharing.remote ? "" : `<button class="ghost" data-edit="${service}">Edit</button>`}<button class="ghost" data-test="${service}" ${connection[service] ? "" : "disabled"}>Test</button><small id="test-${service}">${escape(testResults[service] || "")}</small></div>`).join("")}</div>
  ${sharing.remote ? '<p class="empty">Edit service credentials on the host Mac.</p>' : `<form id="connection-form" class="scope">
  <label>Service<select id="service-name">${Object.keys(labels).map(s => `<option value="${s}">${s[0].toUpperCase()+s.slice(1)}</option>`).join("")}</select></label>
  <label>Base URL<input id="service-url" value="${escape(urls.tautulli)}" type="url" required placeholder="http://server:8181"></label>
  <label>Configuration folder<input type="file" id="service-folder" webkitdirectory multiple></label>
  <label>API key<input type="password" id="service-key" placeholder="Leave blank to keep saved key" autocomplete="off"></label>
  <button class="secondary">Save connection</button></form>`}
  <div class="connection-actions"><button class="primary" data-action="live" ${!connection.tautulli || busy ? "disabled" : ""}>Load local users</button>
  <button class="ghost" data-action="demo" ${busy ? "disabled" : ""}>Open demo</button></div></section>${network}${connectionGuide()}`;
}

let historyRevision=0;
function adminHistory(filters) {
  const targetView=view, activity=view==="activity";
  const content=$("content");
  const viewers=(plexRoster() || []).map(u=>({id:plexKey(u.id),name:u.name,username:u.username}))
    .filter(u=>!hidden.has(u.id) && !hidden.has(profiles[u.id]?.parent))
    .sort((a,b)=>a.name.localeCompare(b.name));
  const key=JSON.stringify([targetView,mode,historyRevision,completion,viewers.map(u=>[u.id,u.name,profiles[u.id]?.parent])]);
  if (content.firstElementChild?.dataset.historyKey===key) return;
  const panel=document.createElement("section");
  panel.className=activity?"panel":"panel wrapped-section";
  panel.dataset.historyKey=key;
  content.replaceChildren(panel);
  if (!document.getElementById("viewing-history-style")) {
    const style=document.createElement("style");
    style.id="viewing-history-style"; style.textContent=viewingHistoryCss; document.head.append(style);
  }
  const status=document.createElement("p");
  status.setAttribute("role","status"); status.textContent="Loading viewing history…"; panel.append(status);
  async function load() {
    let plays=[];
    if (viewers.length) {
      if (mode==="demo") {
        for (const viewer of viewers) {
          const report=demoReport(Number(viewer.id.split(":")[1]));
          for (const r of report.plays) plays.push({...r,owner:viewer.id});
        }
      } else plays=(await get("/api/viewing-history")).plays;
    }
    if (!panel.isConnected || view!==targetView) return;
    const allowed=new Set(viewers.map(v=>v.id));
    plays=plays.filter(r=>allowed.has(r.owner)).map(r=>({...r,viewer:r.owner}));
    flagSessions(plays);
    if (activity) {
      mountActivityReview(panel,plays,viewers,{
        escape, identity:mediaIdentity, dayKey:dateKey, floor:historyOrigin, today, day,
        presets, range:presetDates, viewerFloor:viewerRangeFloor, formatDuration:sessionDuration,
        getIncluded:getActivityIncluded, setIncluded:setActivityIncluded,
        reviewChanged:()=>{if(dataset)loadComparison(dataset);}, filters,
        refresh:!offline && mode==="live" ? refreshActivity : null
      });
      return;
    }
    for (const r of plays) r.owner=profiles[r.owner]?.parent || r.owner;
    mountViewingHistory(panel,prepareViewingHistory(plays,{admin:true,thresholds:completion,identity:mediaIdentity}),{viewers});
  }
  async function refreshActivity(filters,button) {
    const selected=viewers.filter(user=>!filters.user || user.id===filters.user);
    const primaries=[...new Set(selected.map(user=>profiles[user.id]?.parent || user.id))];
    button.disabled=true;
    try {
      for (const [i,primary] of primaries.entries()) {
        button.textContent="Refreshing "+(i+1)+" of "+primaries.length+"…";
        await get("/api/history-refresh?"+new URLSearchParams({plex:primary.split(":")[1]}),{method:"POST"});
      }
      historyRevision++;
      if (panel.isConnected && view===targetView) adminHistory(filters);
    } catch(error) {
      if (panel.isConnected) tell(error.message);
    } finally {
      button.disabled=false;
      button.textContent="Refresh viewing history";
    }
  }
  load().catch(error=>{
    if (!panel.isConnected) return;
    status.textContent=error.message;
    const retry=document.createElement("button"); retry.type="button"; retry.className="ghost"; retry.textContent="Try again";
    retry.onclick=()=>{historyRevision++;adminHistory();}; panel.append(retry);
  });
}

function render() {
  const loading = busy && !["setup","connections","issues","history","activity"].includes(view);
  $("load-state").hidden = !loading;
  $("load-state").textContent = loading ? "Loading "+loadingUser+"’s report…" : "";
  $("content").classList.toggle("loading-report",loading);
  $("content").inert = loading;
  $("content").setAttribute("aria-busy",String(loading));
  $("history-refresh").hidden = !!offline || mode !== "live" || view === "connections" || (view === "requests" && !dataset?.plex);
  $("history-refresh").disabled = busy;
  $("history-time").textContent = dataset?.historyUpdated ? "Viewing history saved " + new Date(dataset.historyUpdated).toLocaleString() : "";
  document.title = pages[view][0]+" · Playback";
  $("heading").textContent = pages[view][0];
  $("subheading").textContent = pages[view][1];
  $("scope").querySelector("button").textContent = view === "requests" ? "Recalculate storage" : "Update report";
  if (view === "requests" && mode === "live" && storageUpdated)
    $("subheading").textContent = "Storage last calculated " + new Date(storageUpdated).toLocaleString() + ".";
  $("storage-field").hidden = view !== "requests";
  $("plex").parentElement.hidden = view === "requests";
  $("plex").required = view !== "requests";
  $("seerr-field").hidden = mode !== "live" || view === "requests" || !users.seerr?.length;
  $("scope").hidden = ["setup","connections","issues","history","activity"].includes(view);
  $("wrapped").hidden = ["setup","connections","requests","users","issues","history","activity"].includes(view);
  const hideDates=["requests","users"].includes(view);
  for (const id of ["preset","start","end"]) {
    $(id).parentElement.hidden=hideDates;
    $(id).disabled=hideDates;
  }
  $("range-floor-note").hidden=hideDates;
  $("range-floor-note").textContent="Earliest report date: "+day($("start").min || historyOrigin)+".";
  $("wrapped").disabled = busy || !dataset;
  $("overview-format").hidden=view!=="overview" || !dataset;
  $("overview-format").inert=loading;
  const analysis=analysisPages.includes(view), activity=["activity","history"].includes(view);
  $("analysis-nav").hidden=!analysis;
  $("activity-nav").hidden=!activity;
  for (const button of document.querySelectorAll("nav [data-view]")) {
    const target=button.dataset.view;
    const active=target===view || (button.closest(".sidebar") &&
      ((target==="analysis" && analysis) || (target==="activity" && activity) || (target==="connections" && view==="setup")));
    button.classList.toggle("active",!!active);
    if (active) button.setAttribute("aria-current",target===view?"page":"location");
    else button.removeAttribute("aria-current");
  }
  if (view==="setup") { $("content").innerHTML=setupPanel(); return; }
  if (loading && dataset && $("content").childElementCount) return;
  if (view==="history" || view==="activity") { adminHistory(); return; }
  $("content").innerHTML = view === "issues" ? issuesPage() : view === "connections" ? sources() : view === "users" ? directory() : !dataset || (view === "requests" && (!ranking?.length || !dataset.storage || String(dataset.mode === "demo" ? dataset.plex : dataset.seerr) !== $("storage-user").value)) ? "" :
    view === "shortplays" ? shortReview() : view === "repeats" ? repeatAnalysis() : view === "overview" ? overview() : requestReview();
  if (offline && users.plex?.length && !$("plex").value && ["overview","repeats","shortplays","activity"].includes(view)) {
    $("content").innerHTML='<section class="panel"><div class="panel-head"><h2>No recap viewers selected</h2><button class="secondary" type="button" data-edit-viewer-setup>Choose recap viewers</button></div></section>';
  }
  if (view==="overview" && !busy && !dataset && !users.plex.length && mode==="live") {
    const message=offline?.hasSource("tautulli") ? "This Tautulli backup contains no viewers with viewing history." : "Add Tautulli viewing history to generate recaps.";
    $("content").innerHTML='<section class="panel"><div class="panel-head"><div><h2>Viewing history</h2><p>'+message+'</p><a href="#/sources">Open Sources</a></div></div></section>';
  }
}

const sectionDefinitions=[
  ["titles","Top titles by watch time",5,(d,n)=>topTitlesShelf(d,n)],
  ["highlights","Highlights",4,(d,n)=>highlights(d,n)],
  ["metrics","Viewing totals",null,(d,n,standalone)=>wrappedMetrics(d,standalone)],
  ["episodes","Episodes watched",10,(d,n)=>episodeSummary(d.shows,n)],
  ["comparison","Activity compared with peers",null,()=>comparisonChart()],
  ["ranking","Viewer rankings",10,(_,n)=>periodRankings(n)],
  ["popular","Popular shows and movies",10,(_,n)=>popularTitles(n)],
  ["requests","My requests","",(d,n)=>wrappedRequests(d.requestRows,n)],
  ["platforms","Viewing platforms",5,(d,n)=>"<h3>Viewing platforms</h3>"+rank(d.devices.slice(0,n).map(([t,v])=>[t,v+" plays"]),"No included plays.")],
  ["usage","Estimated streaming data",10,(_,n)=>dataUsage(n)]
];
const sections=new Map(sectionDefinitions.map(([id,label,limit,draw])=>[id,{label,limit,draw}]));
let layout=sectionDefinitions.map(([id,,limit])=>({id,limit,enabled:id!=="usage"}));
try {
  const saved=!samplePage && JSON.parse(localStorage.getItem("playback-report-layout"));
  if(Array.isArray(saved)) {
    const seen=new Set();
    layout=[...saved,...layout].filter(row=>row && sections.has(row.id) && !seen.has(row.id) && seen.add(row.id)).map(row=>({
      id:row.id,enabled:row.enabled!==false,limit:sections.get(row.id).limit===null ? null :
        row.limit==="" || (Number.isSafeInteger(row.limit) && row.limit>=1) ? row.limit : sections.get(row.id).limit}));
  }
} catch {}
function editLayout() {
  $("layout-format").innerHTML=formatPicker(reportFormat);
  const rows=$("layout-rows");
  rows.replaceChildren();
  for(const row of layout) {
    const name=reportSectionTitle(row.id);
    rows.insertAdjacentHTML("beforeend",`<div class="layout-row" data-section="${row.id}"><label><input type="checkbox" ${row.enabled?"checked":""}> ${name}</label>
      ${row.limit!==null ? `<label>Items <input aria-label="${name} item limit" type="number" min="1" step="1" placeholder="All" value="${row.limit}"></label>` : "<span></span>"}
      <button type="button" class="ghost" data-move="-1" aria-label="Move ${name} up">↑</button><button type="button" class="ghost" data-move="1" aria-label="Move ${name} down">↓</button></div>`);
  }
  syncLayoutButtons();
  $("layout-dialog").showModal();
}
function syncLayoutButtons() {
  const rows=[...$("layout-rows").children];
  rows.forEach((row,i)=>{
    row.querySelector('[data-move="-1"]').disabled=i===0;
    row.querySelector('[data-move="1"]').disabled=i===rows.length-1;
  });
  $("report-layout").querySelector('button.primary').disabled=!rows.some(row=>row.querySelector("input").checked);
}
$("layout-rows").addEventListener("change",syncLayoutButtons);
$("layout-rows").addEventListener("click",event=>{
  const move=event.target.closest("[data-move]");
  if(!move) return;
  const row=move.closest("[data-section]");
  if(move.dataset.move==="1") row.nextElementSibling?.after(row);
  else row.previousElementSibling?.before(row);
  syncLayoutButtons();
  move.focus();
});
$("layout-close").addEventListener("click",()=>$("layout-dialog").close());
$("report-layout").addEventListener("submit",event=>{
  event.preventDefault();
  layout=[...$("layout-rows").children].map(row=>{
    const input=row.querySelector('[type="number"]');
    return {id:row.dataset.section,enabled:row.querySelector('[type="checkbox"]').checked,limit:input ? input.value==="" ? "" : input.valueAsNumber : null};
  });
  try {localStorage.setItem("playback-report-layout",JSON.stringify(layout));} catch {}
  $("layout-dialog").close();
  preview("wrapped");
});
function wrappedReport(standalone=false,embedImage=false,allowHistory=null) {
  const data=stats();
  const card=recapShareCard(data);
  const parts=layout.filter(s=>s.enabled).map(s=>{
    const section=sections.get(s.id);
    return {id:s.id,label:reportSectionTitle(s.id),body:section.draw(data,s.limit || Infinity,standalone)};
  }).filter(part=>part.body);
  const nav=standalone && parts.length>1 ? `<details class="replay-contents"><summary>Explore your recap</summary><nav aria-label="Report sections">${parts.map(p=>`<button type="button" data-section-target="${p.id}">${escape(p.label)}</button>`).join("")}</nav></details>` : "";
  return `<article class="report replay${reportFormat==="wrapped" ? " wrapped-format" : ""}">${recapCover(data,false,card)}${nav}
    ${parts.map(p=>`<section class="recap-section" ${standalone ? 'id="'+p.id+'"' : ""} aria-label="${escape(p.label)}">${p.body}</section>`).join("")}${shareCardFooter(card,embedImage)}
    ${allowHistory===null ? "" : `<footer class="recap-end-actions" aria-label="Recap actions">
      <button type="button" data-recap-action="pdf">Download recap PDF</button>
      ${allowHistory ? '<button type="button" data-recap-action="history" aria-haspopup="dialog">View my history</button>' : ""}</footer>`}</article>`;
}

function openRecapHistory(trigger,rows) {
  const dialog=document.createElement("dialog");
  dialog.className="request-episodes-dialog recap-history-dialog";
  if (trigger.closest(".wrapped-format")) dialog.dataset.theme="dark";
  dialog.setAttribute("aria-label","My viewing history");
  dialog.innerHTML='<header><h2>My viewing history</h2><button type="button" aria-label="Close viewing history">×</button></header><div class="recap-history-content"></div>';
  mountViewingHistory(dialog.lastElementChild,rows,{start:dataset.start,end:dataset.end});
  const close=()=>dialog.close();
  dialog.querySelector("button").addEventListener("click",close);
  dialog.addEventListener("click",event=>{
    if (event.target!==dialog) return;
    const box=dialog.getBoundingClientRect();
    if (event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom) close();
  });
  dialog.addEventListener("close",()=>{
    dialog.remove();
    if (trigger.isConnected) trigger.focus({preventScroll:true});
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
}

function bindRecapEndActions(host,savePdf,getHistory) {
  function activate(action,trigger) {
    if (action==="pdf") savePdf();
    if (action==="history") {
      const rows=getHistory();
      if (Array.isArray(rows)) openRecapHistory(trigger,rows);
    }
  }
  host.addEventListener("click",event=>{
    const button=event.target.closest("[data-recap-action]");
    if (button) activate(button.dataset.recapAction,button);
  });
  host.addEventListener("recap-reel-action",event=>{
    if (event.target.matches("[data-replay-reel]")) activate(event.detail,event.target);
  });
}

// Keep viewer files independent of the admin app and its service credentials.
// Completed physical files add an integer watch to each listed episode. Keep
// daily counts wherever possible; only resumed plays crossing dates need more
// evidence so a recipient can select either half of a date range.
function addComparisonFilePlay(series,play,day) {
  const count=play.fileEpisodes.length;
  if (sharedFileCoverage([play]).completed.length) {
    series.completed.set(day,(series.completed.get(day) || 0)+count);
    return;
  }
  const numeric=value=>value!=null && value!=="" && Number.isFinite(Number(value));
  const offset=numeric(play.offsetSeconds) ? play.offsetSeconds/play.runtime : null;
  const percent=numeric(play.endPercent) ? play.endPercent/100 : null;
  const end=offset ?? percent;
  if (!(end>0)) return;
  const id=JSON.stringify(play.fileEpisodes);
  if (!series.files.has(id)) series.files.set(id,{count,days:new Map()});
  const {days}=series.files.get(id);
  if (!days.has(day)) days.set(day,[]);
  days.get(day).push({at:play.at,fraction:Math.min(1,play.seconds/play.runtime),end,exact:offset!=null});
}
function packComparisonFileSeries(series) {
  const partials=[];
  for (const {count,days} of series.files.values()) {
    const samples=[...days].sort(([a],[b])=>a.localeCompare(b)).map(([day,rows])=>[
      day,rows.sort((a,b)=>a.at-b.at).map(({fraction,end,exact})=>[fraction,exact ? end : -end])
    ]);
    const file={count,days:samples};
    if (days.size===1) {
      const day=samples[0][0];
      const credits=rangedFileCredits({partials:[file]},day,day);
      if (credits) series.completed.set(day,(series.completed.get(day) || 0)+credits);
    } else partials.push(file);
  }
  return {days:[...series.completed],partials:partials.length ? partials : undefined};
}
function rangedFileCredits(evidence,start,end) {
  let total=0;
  for (const [day,count] of evidence.days || []) if (day>=start && day<=end) total+=count;
  for (const {count,days} of evidence.partials || []) {
    const plays=[];
    for (const [day,samples] of days) {
      if (day<start || day>end) continue;
      for (const [seconds,position] of samples) {
        // A negative position denotes a rounded percentage, a positive one
        // an exact end offset. Both are normalized to this file's runtime.
        plays.push({at:plays.length+1,seconds,runtime:1,
          offsetSeconds:position>0 ? position : undefined,endPercent:position<0 ? -position*100 : undefined});
      }
    }
    total+=count*sharedFileCoverage(plays).completed.length;
  }
  return total;
}
function viewerComparisonDays(report, source, popularEnabled, from=report.start, through=report.end, includeTileRanks=true, sharedSections) {
  const root = profiles[plexKey(report.plex)]?.parent || plexKey(report.plex);
  const includeSelected=report.plex!=="all" && (!source.owners || source.owners.includes(root));
  const activeOwners = new Set(includeSelected ? [root] : []);
  const titles = [], titleIds = new Map(), daily = new Map(), popularity = new Map();
  const rankTiles=includeTileRanks && report.plex!=="all";
  const seriesIds=new Map(), seriesByTitle={};
  const includeRates=!sharedSections || sharedSections.has("usage");
  const scoreFiles=rankTiles || !sharedSections || ["comparison","ranking"].some(section=>sharedSections.has(section));
  const fileSeries=new Map();
  const includeAliases=!sharedSections || ["comparison","ranking","usage"].some(section=>sharedSections.has(section));
  flagSessions(source.plays);
  for (const r of source.plays) {
    if (!getActivityIncluded(r)) continue;
    const owner = r.owner, day = dateKey(new Date(r.at*1000));
    if (day<from || (through && day>through)) continue;
    if (r.seconds>0) activeOwners.add(owner);
    const key = JSON.stringify([day,owner]);
    if (!daily.has(key)) {
      const bucket={day,owner,seconds:0,sessions:0,fractions:{}};
      if (includeRates) Object.assign(bucket,{bytes:0,measured:0});
      daily.set(key,bucket);
    }
    const bucket = daily.get(key);
    bucket.seconds+=r.seconds; bucket.sessions++;
    if (includeRates && r.streamKbps>0) { bucket.measured++; bucket.bytes+=r.streamKbps*125*r.seconds; }
    if (r.type!=="episode" && r.type!=="movie") continue;
    const fraction=r.runtime>0 ? r.seconds/r.runtime : 0;
    const seriesKey=r.type==="episode" ? JSON.stringify([owner,r.parentRating || r.group || r.title]) : "";
    const shared=r.type==="episode" && r.fileEpisodes?.length>1 && fraction>0;
    if (shared) {
      if (!scoreFiles && !popularEnabled) continue;
      if (!fileSeries.has(seriesKey)) fileSeries.set(seriesKey,{key:seriesKey,owner,completed:new Map(),files:new Map()});
      addComparisonFilePlay(fileSeries.get(seriesKey),r,day);
      if (rankTiles && !seriesIds.has(seriesKey)) seriesIds.set(seriesKey,seriesIds.size);
    } else if (fraction) {
      const titleKey = JSON.stringify([owner,mediaIdentity(r)]);
      if (!titleIds.has(titleKey)) {
        const id=titles.length;
        titleIds.set(titleKey,id);
        titles.push(r.type);
        if (rankTiles && r.type==="episode") {
          if (!seriesIds.has(seriesKey)) seriesIds.set(seriesKey,seriesIds.size);
          seriesByTitle[id]=seriesIds.get(seriesKey);
        }
      }
      const id=titleIds.get(titleKey);
      bucket.fractions[id]=(bucket.fractions[id] || 0)+fraction;
    }
    if (!popularEnabled || r.seconds<=0) continue;
    const groupKey=JSON.stringify([r.type,(r.type==="episode" ? r.parentRating : r.rating) || r.group || r.title]);
    if (!popularity.has(groupKey)) popularity.set(groupKey,{type:r.type,title:r.group || r.title,viewers:new Map(),episodeWatches:new Map(),days:new Map()});
    const item=popularity.get(groupKey);
    if (!item.viewers.has(owner)) item.viewers.set(owner,item.viewers.size);
    const viewer=item.viewers.get(owner);
    if (!item.days.has(day)) item.days.set(day,{fractions:{},viewers:new Set()});
    const activity=item.days.get(day);
    let watch=viewer;
    if (r.type==="episode") {
      activity.viewers.add(viewer);
      if (shared) {
        if (!item.shared) item.shared=new Set();
        item.shared.add(fileSeries.get(seriesKey));
        continue;
      }
      if (!fraction) continue;
      const numbered=r.season!=null && r.season!=="" && r.episode!=null && r.episode!=="";
      const key=numbered ? JSON.stringify([viewer,String(r.season),String(r.episode)]) : JSON.stringify([viewer,r.rating || r.title]);
      if (!item.episodeWatches.has(key)) item.episodeWatches.set(key,item.episodeWatches.size);
      watch=item.episodeWatches.get(key);
    }
    if (fraction) activity.fractions[watch]=(activity.fractions[watch] || 0)+fraction;
  }
  // Local identifiers keep split sessions together without exposing who watched each title.
  const packedFiles=new Map();
  for (const file of fileSeries.values()) {
    packedFiles.set(file,packComparisonFileSeries(file));
  }
  function popularFileCredits(shared) {
    if (!shared) return undefined;
    const counts=new Map(), partials=[];
    for (const file of shared) {
      const packed=packedFiles.get(file);
      for (const [day,count] of packed.days) counts.set(day,(counts.get(day) || 0)+count);
      for (const residual of packed.partials || []) partials.push(residual);
    }
    return {days:[...counts],partials:partials.length ? partials : undefined};
  }
  const popular=[...popularity.values()].map(({type,title,days,shared})=>({type,title,
    fileCredits:popularFileCredits(shared),
    days:[...days].map(([day,activity])=>({day,fractions:activity.fractions,viewers:type==="episode" ? [...activity.viewers] : undefined}))
  }));
  const owners = [...activeOwners];
  const members = owners.map(key=>({label:includeAliases ? aliasFor(key) : undefined,selected:key===root}));
  const ownerIndex = new Map(owners.map((key,i)=>[key,i]));
  const days = [...daily.values()].filter(bucket=>ownerIndex.has(bucket.owner));
  for (const bucket of days) bucket.owner=ownerIndex.get(bucket.owner);
  let tileData;
  if (rankTiles) {
    const eligible=new Set(source.owners ?? owners);
    const extraOwners=[...eligible].filter(key=>!activeOwners.has(key));
    const storage=source.requests && viewerRequestStorage(report,source,from,through);
    tileData={seriesByTitle,eligible:owners.map(key=>eligible.has(key)),extraCount:extraOwners.length,
      // Viewers without playback can still have fulfilled requests. Keep their
      // storage groups anonymous and out of the existing playback leaderboards.
      storage:storage ? [...owners,...extraOwners].map(key=>storage.get(key) ?? null) : undefined};
  }
  const fileCredits=scoreFiles && packedFiles.size ? [...packedFiles].map(([file,evidence])=>({
    owner:ownerIndex.get(file.owner),series:seriesIds.get(file.key),evidence
  })) : undefined;
  return {members,titles,days,popular,tileData,fileCredits};
}

function rangedComparison(source,start,end,allTime=false) {
  if (!source) return {count:0};
  const scores=source.members.map(member=>({...member,seconds:0,sessions:0,bytes:0,measured:0,movie:0,episode:0,moviesWatched:0,showsWatched:0}));
  const fractions=scores.map(()=>new Map()), popular={episode:[],movie:[]};
  for (const bucket of source.days) {
    if (bucket.day<start || bucket.day>end) continue;
    const score=scores[bucket.owner];
    for (const field of ["seconds","sessions","bytes","measured"]) score[field]+=bucket[field] || 0;
    for (const [id,value] of Object.entries(bucket.fractions)) {
      const sums=fractions[bucket.owner];
      sums.set(id,(sums.get(id)||0)+value);
    }
  }
  const shows=scores.map(()=>new Set());
  for (const {owner,series,evidence} of source.fileCredits || []) {
    const watched=rangedFileCredits(evidence,start,end);
    scores[owner].episode+=watched;
    if (watched && source.tileData) shows[owner].add(series);
  }
  fractions.forEach((sums,owner)=>{
    for (const [id,value] of sums) {
      const type=source.titles[id];
      const watches=Math.floor(value+1-threshold(type)+1e-9);
      scores[owner][type]+=watches;
      if (!watches || !source.tileData) continue;
      if (type==="movie") scores[owner].moviesWatched++;
      else shows[owner].add(source.tileData.seriesByTitle[id]);
    }
    scores[owner].showsWatched=shows[owner].size;
  });
  for (const {type,title,days,fileCredits} of source.popular) {
    const viewers=new Set(), watches=new Map();
    for (const activity of days) {
      if (activity.day<start || activity.day>end) continue;
      for (const id of activity.viewers || []) viewers.add(id);
      for (const [id,fraction] of Object.entries(activity.fractions)) watches.set(id,(watches.get(id)||0)+fraction);
    }
    let completed=0;
    if (fileCredits) completed+=rangedFileCredits(fileCredits,start,end);
    for (const [id,fraction] of watches) {
      const count=Math.floor(fraction+1-threshold(type)+1e-9);
      completed+=count;
      if (type==="movie" && count) viewers.add(id);
    }
    if (viewers.size) popular[type].push({title,completed,viewers:viewers.size});
  }
  const byViewers=(a,b)=>b.viewers-a.viewers || a.title.localeCompare(b.title);
  popular.episode.sort(byViewers);
  popular.movie.sort(byViewers);
  const active=scores.filter(score=>score.selected || score.seconds>0);
  let tileScores;
  if (source.tileData) {
    const {eligible,extraCount,storage}=source.tileData;
    tileScores=[];
    for (let index=0;index<scores.length+extraCount;index++) {
      if (index<scores.length && !eligible[index]) continue;
      const score=scores[index] || {selected:false,seconds:0,sessions:0,episode:0,moviesWatched:0,showsWatched:0};
      tileScores.push({...score,requestBytes:storage ? rangedRequestStorage(storage[index],start,end,allTime) : null});
    }
  }
  return {scores:active,popular,tileScores,count:active.filter(score=>!score.selected).length};
}

function selectedViewerHistory() {
  if (!dataset.plex || dataset.plex==="all") return undefined;
  // The individual report contains the selected person's linked accounts.
  // Peer comparisons are read separately and must never supply history rows.
  const key=plexKey(dataset.plex), root=profiles[key]?.parent || key;
  const rows=included("plays").filter(r=>!r.owner || (profiles[r.owner]?.parent || r.owner)===root)
    .map(r=>({...r,owner:undefined,day:dateKey(new Date(r.at*1000))}))
    .filter(r=>r.day>=historyOrigin && r.day<=dateKey(today));
  return prepareViewingHistory(rows,{thresholds:completion,identity:mediaIdentity});
}

function viewerSnapshot(source,includeHistory=false) {
  const rangeFloor=historyOrigin;
  const firstStream=firstStreamDay(dataset.plex,included("plays"),today);
  const enabled=new Set(layout.filter(row=>row.enabled).map(row=>row.id));
  const keys=new Map();
  function token(value) {
    if (!keys.has(value)) keys.set(value,keys.size+1);
    return keys.get(value);
  }
  const needsPlays=["metrics","highlights","episodes","comparison","usage","titles","platforms"].some(id=>enabled.has(id));
  const rows=needsPlays ? included("plays") : [];
  const sharedOrder=new Map();
  const shared=rows.filter(r=>r.fileEpisodes?.length>1 && dateKey(new Date(r.at*1000))>=rangeFloor);
  for (const group of groupRows(shared,r=>JSON.stringify([r.owner,r.parentRating || r.group || r.title,r.fileEpisodes,dateKey(new Date(r.at*1000))]))) {
    group.sort((a,b)=>a.at-b.at).forEach((r,i)=>sharedOrder.set(r,i));
  }
  const plays=rows.flatMap(r=>{
    const playDate=dateKey(new Date(r.at*1000));
    if (playDate<rangeFloor) return [];
    const episodeDetails=enabled.has("episodes") && r.type==="episode";
    const lastDay=episodeDetails && r.stopped>0 ? dateKey(new Date(r.stopped*1000)) : playDate;
    const fileData=sharedOrder.has(r) ? {fileEpisodes:r.fileEpisodes,offsetSeconds:r.offsetSeconds,endPercent:r.endPercent,fileOrder:sharedOrder.get(r)} : {};
    return [{
      day:playDate,lastDay:lastDay!==playDate ? lastDay : undefined,type:r.type,seconds:r.seconds,runtime:r.runtime,
      ...fileData,
      owner:r.owner && token(r.owner),rating:token(mediaIdentity(r)),parentRating:token(JSON.stringify(["series",r.parentRating || r.group || r.title])),
      season:r.season,episode:r.episode,title:enabled.has("highlights") || episodeDetails ? r.title : "",
      group:enabled.has("highlights") || (enabled.has("episodes") && r.type==="episode") || (enabled.has("titles") && ["movie","episode"].includes(r.type)) ? r.group || r.title : "",
      device:enabled.has("platforms") ? r.device : ""
    }];
  });
  const requestEpisodeCatalog={};
  function includeCatalog(key,inventory) {
    if (!inventory) return undefined;
    const id=token("episodeCatalog:"+key);
    if (!requestEpisodeCatalog[id]) requestEpisodeCatalog[id]=inventory;
    return id;
  }
  const watchSeriesKeys=Object.create(null);
  if (enabled.has("episodes")) {
    const regular=new Map((dataset.episodeCatalog || []).map(s=>[s.title,s.episodes]));
    const titles=new Set(plays.filter(r=>r.type==="episode" && r.seconds>0).map(r=>r.group));
    for (const title of titles) {
      const key=dataset.watchSeriesKeys?.[title];
      const inventory=watchedSeriesCatalog(title,regular.get(title));
      if (inventory) watchSeriesKeys[title]=includeCatalog(key || "regular:"+title,inventory);
    }
  }
  const requests=enabled.has("requests") || enabled.has("metrics") ? recapRequestRows(included("requests").filter(fulfilledRequest),dataset.requests).filter(r=>!r.date || requestDay(r)>=rangeFloor).map(r=>{
    const detail=enabled.has("requests");
    const matches=detail ? matchingPlays(r) : [];
    const show=detail && r.type==="TV series";
    const catalog=show && dataset.requestEpisodeCatalog?.[r.librarySeriesKey];
    const librarySeriesKey=includeCatalog(r.librarySeriesKey,catalog);
    return {title:detail ? r.title : "",year:detail ? r.year : undefined,reportTitleKey:token("request:"+JSON.stringify([r.title.trim().toLowerCase(),r.year || null])),type:r.type,is4k:r.is4k,seasons:r.seasons,date:r.date,dateEstimated:!!r.dateEstimated,day:r.date && requestDay(r),
      librarySeriesKey,episodeDetailKey:show ? r.episodeDetailKey : undefined,episodePlayback:show ? requestEpisodePlayback(r) : undefined,
      files:r.files?.map(f=>({id:token("file:"+f.id),bytes:f.bytes,episodes:detail ? f.episodes : undefined,
        seasons:!detail && !r.seasons?.length && f.episodes ? [...new Set(f.episodes.map(pair=>pair[0]))] : undefined})) ?? null,
      viewingKnown:viewingKnown(r),status:detail ? requestWatchStatus(r,matches) : "",
      history:matches.map(({seconds,runtime,season,episode,fileEpisodes})=>({seconds,runtime,season,episode,fileEpisodes}))};
  }) : [];
  return {historyRows:includeHistory ? selectedViewerHistory() : undefined,
    dataset:{user:dataset.user,mode:dataset.mode,requestsAvailable:dataset.requestsAvailable,plex:dataset.plex==="all" ? "all" : dataset.plex ? "self" : "",
    historyUpdated:!!dataset.historyUpdated,rangePreset:dataset.rangePreset,rangeFloor,firstStream,start:dataset.start,end:dataset.end,plays,requests,requestEpisodeCatalog,watchSeriesKeys},
    branding:{serverName:branding.serverName,reportName:branding.reportName},format:reportFormat,paper:$("paper")?.value==="auto" ? "auto" : "letter",completion,comparisonOptions,layout:layout.filter(row=>row.enabled),offline:!!offline,asOf:dateKey(today),
    comparisons:source && viewerComparisonDays(dataset,source,enabled.has("popular"),rangeFloor,dateKey(today),enabled.has("metrics") && dataset.plex!=="all",enabled)};
}

function saveRecipientCopy(form,scriptText,snapshot) {
  // Rebuild only the viewer document. The hosting address and its key stay out of the copy.
  const controls=form.cloneNode(true);
  controls.hidden=true;
  controls.querySelector("#viewer-date-options").open=false;
  controls.querySelector("#viewer-export-status").textContent="";
  Object.assign(controls.dataset,{start:dataset.start,end:dataset.end,preset:dataset.rangePreset,format:reportFormat});
  dataset.comparison=rangedComparison(snapshot.comparisons,dataset.start,dataset.end,dataset.rangePreset==="all");
  const html=viewerDocument({
    title:document.title,format:reportFormat,styles:document.getElementById("viewer-styles").textContent,
    controls:controls.outerHTML,report:wrappedReport(true,true,Array.isArray(snapshot.historyRows)),script:scriptText
  });
  const url=URL.createObjectURL(new Blob([html],{type:"text/html;charset=utf-8"}));
  try {
    const a=document.createElement("a");
    a.href=url;
    const name=[dataset.user,branding.reportName,dataset.start+" to "+dataset.end].join(" - ");
    a.download=name.replace(/[^\p{L}\p{N} ._-]/gu,"_").slice(0,185)+".html";
    document.body.append(a); a.click(); a.remove();
  } finally { setTimeout(()=>URL.revokeObjectURL(url),60000); }
}

function setupViewerRanges(snapshot,scriptText=document.currentScript.textContent) {
  const form=document.getElementById("viewer-range");
  const launchAction=history.state?.playbackRecapAction;
  if (["pdf","print","play"].includes(launchAction)) {
    const state={...history.state};
    delete state.playbackRecapAction;
    history.replaceState(state,"");
  }
  if (form.dataset?.start) {
    Object.assign(dataset,{start:form.dataset.start,end:form.dataset.end,rangePreset:form.dataset.preset});
    reportFormat=form.dataset.format;
  }
  const pdfButton=document.getElementById("viewer-pdf");
  async function savePdf() {
    const article=report.firstElementChild;
    if (!article || pdfButton.disabled) return;
    const status=document.getElementById("viewer-export-status");
    status.textContent="Preparing your PDF…";
    try {
      const options={format:reportFormat,viewer:dataset.user,brand:branding.reportName,period:period()};
      const filename=[dataset.user,branding.reportName,dataset.start+" to "+dataset.end].join(" - ");
      const file=await downloadPlaybackPdf(filename, async addPage=>{
        await renderReportPdf(article,addPage,options);
        return article===report.firstElementChild;
      },pdfButton);
      status.textContent=file ? "Your PDF is ready." : "";
    } catch { status.textContent="Could not create your PDF. Please try again."; }
  }
  pdfButton.addEventListener("click",savePdf);
  document.getElementById("viewer-download").addEventListener("click",()=>{
    const status=document.getElementById("viewer-export-status");
    try {
      saveRecipientCopy(form,scriptText,snapshot);
      status.textContent="Offline copy prepared for download.";
    } catch { status.textContent="Could not save the offline copy. Try again or choose Download PDF."; }
  });
  const {preset,start,end}=form.elements;
  const year=document.getElementById("viewer-year");
  const picker=document.getElementById("viewer-date-options");
  const summary=document.getElementById("viewer-period-name");
  const months=[...document.querySelectorAll("#viewer-months button")];
  const floor=dataset.rangeFloor;
  const first=dataset.firstStream;
  const report=document.getElementById("viewer-report");
  // At the shared dates use the same fully rendered report the admin approved.
  const published={start:dataset.start,end:dataset.end,all:dataset.rangePreset==="all",format:reportFormat,article:report.firstElementChild};
  bindRecapEndActions(report,savePdf,()=>snapshot.historyRows);
  const intro=document.getElementById("viewer-start-panel");
  const openButton=document.getElementById("viewer-open-recap");
  const notice=document.getElementById("viewer-first-notice");
  const useFirst=document.getElementById("viewer-use-first");
  const keepRange=document.getElementById("viewer-keep-range");
  let choosing=true;
  report.hidden=true;
  intro.hidden=false;
  notice.hidden=true;
  openButton.textContent=launchAction==="play" ? "Play this timeframe" : "View my recap";
  form.classList.add("choosing-period");
  picker.open=true;
  preset.value="365";
  function applySelectedDates() {
    const span=preset.selectedOptions[0]?.dataset;
    if (!span?.start) return;
    start.value=span.start;
    end.value=span.end;
  }
  applySelectedDates();

  function calendarDates(y,month) {
    const from=month===0 ? y+"-01-01" : dateKey(new Date(y,month-1,1));
    const through=month===0 ? y+"-12-31" : dateKey(new Date(y,month,0));
    return clipReportDates(from,through>snapshot.asOf ? snapshot.asOf : through,floor);
  }
  function selectedMonth() {
    const y=Number(dataset.end.slice(0,4));
    if (dataset.rangePreset==="year-"+y) return 0;
    const m=Number(dataset.end.slice(5,7));
    const dates=calendarDates(y,m);
    return dates && dates.start===dataset.start && dates.end===dataset.end ? m : 0;
  }
  function syncPicker() {
    const y=dataset.end.slice(0,4);
    if (![...year.options].some(option=>option.value===y)) year.add(new Option(y,y));
    year.value=y;
    const selected=selectedMonth();
    let calendarLabel="";
    for (const button of months) {
      const month=Number(button.dataset.month);
      const dates=calendarDates(Number(y),month);
      button.disabled=!dates;
      const active=!!dates && selected===month && dates.start===dataset.start && dates.end===dataset.end &&
        (dataset.rangePreset==="custom" || dataset.rangePreset==="year-"+y);
      const label=month ? new Date(Number(y),month-1,1).toLocaleDateString(undefined,{month:"long",year:"numeric"}) : "Full year "+y;
      button.setAttribute("aria-pressed",String(active));
      button.setAttribute("aria-label",label);
      if (active) calendarLabel=month ? label : "Full year";
    }
    summary.textContent=calendarLabel || (preset.value==="custom" ? "Custom dates" : preset.selectedOptions[0].text);
    document.getElementById("viewer-range-status").textContent="Showing "+period();
  }
  function drawReport() {
    dataset.comparison=rangedComparison(snapshot.comparisons,dataset.start,dataset.end,dataset.rangePreset==="all");
    if (published.article && published.start===dataset.start && published.end===dataset.end &&
        published.format===reportFormat && published.all===(dataset.rangePreset==="all")) {
      report.replaceChildren(published.article);
    } else {
      report.innerHTML=wrappedReport(true,false,Array.isArray(snapshot.historyRows));
    }
  }
  bindReportFormat(form,format=>{
    reportFormat=format;
    document.body.classList.toggle("wrapped-format",format==="wrapped");
    drawReport();
  });
  function refresh(decided=false) {
    start.setCustomValidity(start.value && start.value<floor ? "Choose a date on or after "+day(floor)+"." : "");
    end.setCustomValidity(start.value>end.value ? "Choose an end date on or after the start date." : "");
    if (!form.reportValidity()) return;
    if (!decided && first && start.value<first) {
      picker.open=true;
      notice.hidden=false;
      document.getElementById("viewer-first-message").textContent="Your first stream was on "+day(first)+". Which dates should your recap and viewer comparisons use?";
      keepRange.textContent="Keep "+day(start.value)+" – "+day(end.value);
      const adjustedEnd=end.value<first ? snapshot.asOf : end.value;
      useFirst.textContent="Use "+day(first)+" – "+day(adjustedEnd);
      keepRange.focus();
      return;
    }
    notice.hidden=true;
    Object.assign(dataset,{start:start.value,end:end.value,rangePreset:preset.value});
    const startStory=choosing && launchAction==="play";
    drawReport();
    choosing=false;
    intro.hidden=true;
    form.classList.remove("choosing-period");
    openButton.textContent="Apply dates";
    report.hidden=false;
    syncPicker();
    if (picker.open) {
      picker.open=false;
      picker.querySelector("summary").focus();
    }
    if (startStory) report.querySelector("[data-replay-reel]")?.click();
  }
  keepRange.addEventListener("click",()=>refresh(true));
  useFirst.addEventListener("click",()=>{
    start.value=first;
    if (end.value<first) end.value=snapshot.asOf;
    preset.value=end.value===snapshot.asOf ? "first-stream" : "custom";
    refresh(true);
  });
  function selectCalendar(month) {
    const y=Number(year.value);
    const dates=calendarDates(y,month);
    if (!dates) {
      if (month) selectCalendar(0);
      return;
    }
    preset.value=month ? "custom" : "year-"+y;
    if (!preset.value) preset.value="custom";
    start.value=dates.start; end.value=dates.end;
    refresh();
  }
  year.addEventListener("change",()=>selectCalendar(selectedMonth()));
  for (const button of months) button.addEventListener("click",()=>selectCalendar(Number(button.dataset.month)));
  preset.addEventListener("change",()=>{
    notice.hidden=true;
    if (preset.value==="custom") { start.focus(); return; }
    applySelectedDates();
    if (!choosing) refresh();
  });
  for (const field of [start,end]) field.addEventListener("input",()=>{
    preset.value="custom"; notice.hidden=true; start.setCustomValidity(""); end.setCustomValidity("");
  });
  document.addEventListener("click",event=>{
    if (!choosing && notice.hidden && picker.open && !picker.contains(event.target)) picker.open=false;
  });
  picker.addEventListener("keydown",event=>{
    if (!choosing && event.key==="Escape" && picker.open) {
      picker.open=false;
      notice.hidden=true;
      picker.querySelector("summary").focus();
    }
  });
  form.addEventListener("submit",event=>{event.preventDefault(); refresh();});
  form.hidden=false;
  if (launchAction==="pdf" || launchAction==="print") {
    // The cover downloads the range the sender selected.
    preset.value=dataset.rangePreset;
    if (!preset.value) preset.value="custom";
    start.value=dataset.start;
    end.value=dataset.end;
    refresh(true);
    if (!choosing) savePdf();
  }
}

function viewerScript(snapshot) {
  // Only bundle report renderers. Service clients, admin state and settings storage stay in the app.
  const shared={createPlaybackPdfCanvas,downloadPlaybackPdf,renderReportPdf,playbackTabIcon,posterVariable,posterMarkup,escape,dateKey,day,formatBytes,daysAndHours,hours,coverWatchTime,monthsAgo,presetDates,clipReportDates,setPickerBounds,threshold,
    mediaIdentity,playKey,viewing,uniqueBytes,size,stats,creditedEpisodeTitles,playbackLast,sharedFileCoverage,episodeCredits,rangedFileCredits,episodeCounts,episodeNumberKey,watchedEpisodeKey,episodeTotals,episodePlaybackTime,episodeSummaryLine,regularCatalogEpisode,countLabel,hourLabel,requestTile,requestBreakdown,metricIcon,metricRank,rangedRequestStorage,rank,period,watchDuration,requestEstimate,
    recapCover,posterShelf,topTitlesShelf,wrappedMetrics,episodeSummary,watchedSeriesCatalog,airedSeriesEpisodes,multipartEpisodePart,seriesCompletion,seriesCompletedBadge,requestSeriesCompletion,comparisonChart,enabledMetrics,scoreName,periodRankings,popularTitles,
    dataUsage,highlights,reportSectionTitle,wrappedRequests,requestSortTime,episodeDetailTitle,episodeProgress,episodeStatus,openRequestEpisodes,openWatchedEpisodes,showEpisodeDialog,requestViewingRow,requestViewingTable,requestGB,requestStorageSummary,wrappedReport,rangedComparison,
    setupViewerRanges,saveRecipientCopy,viewerDocument,bindReportFormat,recapSlides,recapShareCard,shareCardFooter,drawShareCard,describeShareCard,registerShareCard,replayReelButton,showReplayReel,enableReportInteractions,bindRecapEndActions};
  if (Array.isArray(snapshot.historyRows)) Object.assign(shared,{openRecapHistory,mountViewingHistory});
  const json=value=>JSON.stringify(value).replace(/</g,"\\u003c");
  const declarations=Object.entries(shared).map(([name,fn])=>"const "+name+"="+fn.toString()+";").join("\n");
  return `(()=>{
    const snapshot=${json(snapshot)};
    const historyOrigin=${json(historyOrigin)};
    const {dataset,branding,layout,completion,comparisonOptions,offline}=snapshot;
    const catalogAsOf=snapshot.asOf;
    let reportFormat=snapshot.format==="wrapped" ? "wrapped" : "replay";
    const included=type=>dataset[type], fulfilledRequest=()=>true, recapRequestRows=rows=>rows, requestDay=r=>r.day;
    const periodPlay=r=>r.day>=dataset.start && r.day<=dataset.end;
    const inRange=r=>!r.day ? dataset.rangePreset==="all" : r.day>=dataset.start && r.day<=dataset.end;
    const matchingPlays=r=>r.history,requestWatchStatus=r=>r.status,viewingKnown=r=>r.viewingKnown,requestEpisodePlayback=r=>r.episodePlayback;
    ${declarations}
    const metricNames=${json(metricNames)};
    const metricChoices=[["movie","Movies completed",String],["episode","Episodes completed",String],["seconds","Viewing time",hours],["sessions","Playback sessions",String]];
    const sections=new Map([${sectionDefinitions.map(([id,label,,draw])=>`[${json(id)},{label:${json(label)},draw:${draw.toString()}}]`).join(",")}]);
    enableReportInteractions(); setupViewerRanges(snapshot);
  })();`;
}

function viewerDocument({title,format,styles,controls,report,script}) {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,"0")).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow,noarchive">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
${playbackTabIcon()}
<style id="viewer-styles">${styles}</style></head><body class="replay-viewer${format==="wrapped" ? " wrapped-format" : ""}"><main>${controls}<div id="viewer-report">${report}</div></main>
<script nonce="${nonce}">${script}</scr${"ipt"}></body></html>`;
}

function recipientPeriods(snapshot) {
  const {asOf}=snapshot;
  const {rangeFloor,firstStream}=snapshot.dataset;
  const year=Number(asOf.slice(0,4));
  const anchor=new Date(asOf+"T00:00:00");
  const periods=[];
  function add(id,label,from,through=asOf) {
    if (periods.some(item=>item.id===id)) return;
    const dates=clipReportDates(from,through>asOf ? asOf : through,rangeFloor);
    if (dates) periods.push({id,label,...dates});
  }
  add("365","Last 365 days",presetDates("365",anchor,rangeFloor).start);
  add("year-"+year,String(year),year+"-01-01");
  const lastXmas=asOf.slice(5)>="12-25" ? year : year-1;
  for (const y of [lastXmas,lastXmas-1]) {
    const from=y+"-12-25";
    if (from<rangeFloor) continue;
    const days=(Date.parse(asOf)-Date.parse(from))/86400000+1;
    add("since-xmas-"+y,"Since Xmas "+y+" ("+countLabel(days,"day")+")",from);
  }
  add("years-"+(year-1)+"-"+year,(year-1)+" + "+year,(year-1)+"-01-01");
  const originMonth=new Date(rangeFloor+"T00:00:00").toLocaleDateString(undefined,{month:"short",year:"numeric"});
  add("all","All time (since "+originMonth+")",rangeFloor);
  if (firstStream) add("first-stream","Since my first stream ("+day(firstStream)+")",firstStream);
  for (const [id,label] of presets) {
    if (id==="custom") continue;
    const dates=presetDates(id,anchor,rangeFloor);
    if (dates) add(id,label,dates.start,dates.end);
  }
  return [...periods,{id:"custom",label:"Custom dates"}];
}

function viewerContents(snapshot,posterCss="") {
  const dates=snapshot.dataset;
  const firstYear=Number(dates.rangeFloor.slice(0,4));
  const lastYear=Number(snapshot.asOf.slice(0,4));
  const yearChoices=Array.from({length:lastYear-firstYear+1},(_,i)=>lastYear-i);
  const selectedYear=Number(dates.end.slice(0,4));
  if (selectedYear>lastYear) yearChoices.unshift(selectedYear);
  const monthNames=Array.from({length:12},(_,i)=>new Date(2000,i,1).toLocaleDateString(undefined,{month:"short"}));
  const styles=`
*{box-sizing:border-box}body{margin:0;background:#161321;color:#241e32;font:16px/1.5 system-ui,sans-serif}
main{max-width:62rem;margin:auto;padding:clamp(12px,3vw,34px)}.report{background:#faf8ff;border-radius:18px;overflow:hidden}
.report-cover{padding:clamp(24px,6vw,68px);color:white;background:linear-gradient(120deg,#392452,#42326b)}.report-cover h2{font-size:clamp(2rem,6vw,3.6rem);margin:.25em 0;line-height:1.1}.eyebrow{letter-spacing:.14em;text-transform:uppercase;font-size:.8rem}
nav,.recap-section{padding:1rem clamp(16px,4vw,40px);border-bottom:1px solid #ddd7e8}nav{display:flex;flex-wrap:wrap;gap:.25rem 1rem}nav button{font:inherit;background:transparent;border:0;text-decoration:underline;cursor:pointer;color:#5b4388;padding:.35rem 0}a:focus-visible,summary:focus-visible{outline:3px solid #7553aa}
h2,h3,p{margin:.4em 0}p,small{color:#655a73}.report-cover p{color:#eee4ff}.metrics,.comparison-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:1rem}
.metric{padding:1rem;background:#ede6f7;border-radius:.8rem;align-self:start}.metric summary{cursor:pointer}.metric strong,.metric small,td small{display:block}.metric strong{font-size:1.5rem}
.rank,.leaderboard ol{list-style:none;margin:.4rem 0;padding:0}.rank li,.leaderboard li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:baseline;gap:.6rem;padding:.55rem 0;border-top:1px solid #e3ddec}
.bar-label{display:flex;justify-content:space-between;gap:.5rem}.bar-track{background:#e4dded;height:8px;border-radius:5px;margin:4px 0 12px}.bar-track i{display:block;height:100%;border-radius:5px}.bar-0{background:#8e6ec5}.bar-1{background:#469078}
.comparison-grid .rank li{grid-template-columns:1.6em minmax(0,1fr);gap:2px 8px}.comparison-grid .rank li span:last-child{grid-column:2}
.podium,.selected-rank{color:#684891;font-weight:700}.no-history,.partial-red,.old-date{color:#a12e32}.partial-yellow,.aging-date{color:#815700}
.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse}td,th{padding:.55rem;text-align:left;vertical-align:top;border-bottom:1px solid #e3ddec}.report{overflow-wrap:anywhere}
@media(max-width:540px){td,th{padding:.4rem .25rem}.rank li{grid-template-columns:auto minmax(0,1fr)}.rank li span:last-child{grid-column:2}.report-cover{padding:24px 16px}}
@media print{${recapPaperRule(snapshot.paper)}html{color-scheme:light}body,.report{background:white}main{padding:0}nav,dialog,#viewer-range{display:none!important}.report .table-wrap{overflow:visible}.report thead{display:table-header-group}.report h3{break-after:avoid}.report .metrics,tr,.metric{break-inside:avoid}}
@media (prefers-reduced-motion:no-preference) {
  .chart-entered i { transform-origin:left; animation:grow-chart .7s ease-out both }
  @keyframes grow-chart { from { transform:scaleX(0) } to { transform:scaleX(1) } }
}
.storage-summary { margin-top:1rem; padding:1rem; border:1px solid currentColor; border-radius:.65rem }
@media print { .request-order { display:none } }
html:not(.interactive-report) nav,html:not(.interactive-report) .request-order{display:none} @media print{.chart-entered i{animation:none}}
#viewer-range{position:relative;z-index:2;margin:0 0 .75rem;padding:4px clamp(4px,1.2vw,14px) 0;color:#161618;font:600 15px/1.35 system-ui,sans-serif}
#viewer-range[hidden]{display:none}
#viewer-range .calendar-toolbar{display:flex;align-items:center;justify-content:space-between;gap:.5rem}
#viewer-range summary,#viewer-range button,#viewer-range select{cursor:pointer}
#viewer-range summary{list-style:none;display:inline-flex;align-items:center;gap:.45rem;min-height:44px}
#viewer-range summary::-webkit-details-marker{display:none}
#viewer-range summary::after{content:"";width:.4rem;height:.4rem;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);margin-top:-.25rem}
#viewer-range details[open] summary::after{transform:rotate(225deg);margin-top:.2rem}
#viewer-range #viewer-year{font:inherit;color:inherit;background:#f1f1f4;border:0;border-radius:100px;padding:.4rem .65rem;min-height:36px}
#viewer-range .calendar-options{position:absolute;top:44px;left:0;width:min(100%,34rem);z-index:1;display:flex;align-items:end;flex-wrap:wrap;gap:.7rem;padding:1rem;background:white;border:1px solid #dedee3;border-radius:16px;box-shadow:0 10px 35px #21142926}
#viewer-range .calendar-options label{display:grid;gap:.3rem;flex:1;min-width:min(100%,8rem);font-size:.78rem;color:#444}
#viewer-range .calendar-options select,#viewer-range input,#viewer-range .calendar-options button{min-height:40px;box-sizing:border-box;max-width:100%;width:100%;font:inherit;background:#f3f3f5;color:#161618;padding:.45rem;border:1px solid #dddde1;border-radius:8px}
#viewer-range .calendar-options button{background:#18181a;color:white;width:auto;padding-inline:.8rem}
#viewer-range small{font-weight:400;font-size:.76rem;color:#666}
#viewer-months{display:flex;gap:clamp(8px,2.6vw,24px);overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin;padding:0 0 .1rem}
#viewer-months button{position:relative;flex:none;min-width:38px;padding:.5rem .2rem;min-height:42px;color:#65656a;border:0;background:none;font:inherit}
#viewer-months button[aria-pressed="true"]{color:#121214}
#viewer-months button[aria-pressed="true"]::after{content:"";position:absolute;bottom:3px;left:24%;right:24%;height:3px;background:currentColor;border-radius:3px}
#viewer-range :focus-visible{outline:2px solid #6c47bf;outline-offset:-2px}
#viewer-range .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
#viewer-range .viewer-export-actions{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem .65rem;margin:.65rem 0 0}
.viewer-export-actions button{color:inherit;background:transparent;border:1px solid currentColor;border-radius:100px;font:inherit;font-size:.85rem;min-height:44px;padding:.45rem .9rem}
#viewer-export-status:not(:empty){display:block;margin-top:.5rem;font-size:.85rem}
#viewer-range.choosing-period{max-width:36rem;margin:clamp(1.5rem,8vh,6rem) auto;padding:clamp(1.25rem,4vw,2.5rem);border:1px solid #aaa7b0;border-radius:20px;background:#fff;box-shadow:0 12px 40px #21142910}
.wrapped-format #viewer-range.choosing-period{background:#252329;border-color:#57505e}
#viewer-start-panel h1{margin:.25rem 0 1rem;font-size:clamp(1.65rem,5vw,2.45rem);line-height:1.12;letter-spacing:-.045em}
#viewer-start-panel p{margin:0;color:inherit;font-weight:500}
#viewer-range.choosing-period .viewer-credits,#viewer-range.choosing-period .recap-format-picker,#viewer-range.choosing-period #viewer-year,#viewer-range.choosing-period #viewer-months,#viewer-range.choosing-period .viewer-export-actions,#viewer-range.choosing-period summary{display:none}
#viewer-range.choosing-period .calendar-toolbar,#viewer-range.choosing-period details{display:block}
#viewer-range.choosing-period .calendar-options{position:static;width:100%;border:0;box-shadow:none;padding:0;background:transparent}
#viewer-range.choosing-period label:first-child{flex-basis:100%}
#viewer-range.choosing-period #viewer-open-recap{width:100%;margin-top:.4rem;min-height:44px}
#viewer-first-notice{width:100%;border-top:1px solid #a6a1aa;padding-top:.75rem}
#viewer-first-notice p{color:inherit;margin:0 0 .6rem}
#viewer-first-notice button{margin:0 .3rem .35rem 0}
#viewer-range [hidden]{display:none!important}
@media print{#viewer-range{display:none}}
${posterCss}
${snapshot.historyRows ? viewingHistoryCss : ""}
${["replay","wrapped"].flatMap(style=>Array.from(document.getElementById(style+"-styles")?.sheet?.cssRules || [],rule=>rule.cssText)).join("\n")}`;
  const controls=`<form id="viewer-range" aria-label="Report settings" hidden>
<header id="viewer-start-panel" hidden><p>${escape(dates.user)} · ${escape(snapshot.branding.reportName)}</p><h1>Choose your timeframe</h1></header>
${formatPicker(snapshot.format)}
<div class="calendar-toolbar"><details id="viewer-date-options"><summary><span class="sr-only">Report period · </span><span id="viewer-period-name">Report period</span></summary>
<div class="calendar-options"><label>Timeframe<select name="preset">${recipientPeriods(snapshot).map(({id,label,start,end})=>`<option value="${escape(id)}"${start ? ' data-start="'+escape(start)+'" data-end="'+escape(end)+'"' : ""}>${escape(label)}</option>`).join("")}</select></label>
<label>From<input name="start" type="date" min="${escape(dates.rangeFloor)}" max="${escape(snapshot.asOf)}" required></label><label>Through<input name="end" type="date" min="${escape(dates.rangeFloor)}" max="${escape(snapshot.asOf)}" required></label>
<small>Available dates · ${escape(day(dates.rangeFloor))} – ${escape(day(snapshot.asOf))}</small>
<button type="submit" id="viewer-open-recap">View my recap</button>
<div id="viewer-first-notice" hidden role="group" aria-labelledby="viewer-first-message"><p id="viewer-first-message"></p>
<button type="button" id="viewer-keep-range"></button><button type="button" id="viewer-use-first"></button></div></div></details>
<select id="viewer-year" aria-label="Calendar year">${yearChoices.map(y=>`<option value="${escape(y)}">${escape(y)}</option>`).join("")}</select></div>
<div id="viewer-months" role="group" aria-label="Calendar period">${["Full year",...monthNames].map((name,i)=>`<button type="button" data-month="${i}" aria-pressed="false">${escape(name)}</button>`).join("")}</div>
<output id="viewer-range-status" class="sr-only" aria-live="polite"></output>
<div class="viewer-export-actions" role="group" aria-label="Export your recap"><button type="button" id="viewer-pdf">Download PDF</button>
<button type="button" id="viewer-download" aria-describedby="viewer-copy-info">Download offline copy</button>
<small id="viewer-copy-info">The HTML copy includes all dates available in this recap.</small></div>
<output id="viewer-export-status" role="status"></output>
${snapshot.artworkCredits?.length ? '<details class="viewer-credits"><summary>Artwork sources</summary><ul>'+snapshot.artworkCredits.map(c=>`<li><a href="${escape(c.source)}" target="_blank" rel="noopener noreferrer">${escape(c.label)}</a></li>`).join("")+'</ul></details>' : ""}</form>`;
  return {title:dataset.user+" · "+branding.reportName,format:snapshot.format,styles,controls,
    report:wrappedReport(true,true,Array.isArray(snapshot.historyRows)),script:viewerScript(snapshot)};
}

function viewerPage(snapshot,posterCss="") {
  return viewerDocument(viewerContents(snapshot,posterCss));
}

async function openSampleRecap() {
  branding={serverName:"Playback",reportName:"Playback Rewind",configured:true};
  await demo();
  const source=await comparisonSource(dataset);
  const snapshot=viewerSnapshot(source,true);
  const {rangeFloor,firstStream}=snapshot.dataset;
  Object.assign(dataset,{rangeFloor,firstStream});
  const page=viewerContents(snapshot,demoPosterStyles(posterVariable));
  const viewer=document.createElement("main");
  viewer.innerHTML='<header class="sample-intro"><strong>Sample recap</strong> · Fictional viewing history <a href="#/sources">Back to Sources</a></header>'+
    page.controls+'<div id="viewer-report">'+page.report+'</div>';

  // The sample uses the same markup and range controls as an exported file.
  // The original tab keeps its imported databases and workspace preferences.
  const viewerStyle=document.createElement("style");
  viewerStyle.id="viewer-styles";
  viewerStyle.textContent=page.styles;
  const introStyle=document.createElement("style");
  introStyle.textContent=".sample-intro{display:flex;align-items:center;flex-wrap:wrap;gap:.35rem;font:1rem/1.5 system-ui;margin-bottom:1rem}.sample-intro a{margin-inline-start:auto;color:inherit;padding:.7rem 0}@media print{.sample-intro{display:none}}";
  for (const sheet of document.styleSheets) sheet.disabled=true;
  document.head.append(viewerStyle,introStyle);
  document.title=page.title+" · Sample";
  document.body.className="replay-viewer";
  document.querySelector(".shell").hidden=true;
  $("content").replaceChildren();
  document.body.prepend(viewer);
  setupViewerRanges(snapshot,page.script);
}

let viewerSharingRevision=0;
async function makeViewerExport(button) {
  const report=dataset;
  const format=reportFormat;
  const revision=viewerSharingRevision;
  const includeHistory=$("include-viewer-history")?.checked===true;
  const current=()=>dataset===report && reportFormat===format && button.isConnected && $("preview").open && revision===viewerSharingRevision;
  const coverage=$("poster-coverage")?.value || "ranked";
  button.textContent="Preparing all-time history…";
  const tileRanks=report.plex!=="all" && layout.some(row=>row.enabled && row.id==="metrics");
  const needsPeers=report.plex && (tileRanks || layout.some(row=>row.enabled && ["comparison","ranking","popular","usage"].includes(row.id)));
  const source=needsPeers ? await comparisonSource(report,new Date(historyOrigin+"T00:00:00"),new Date(today.getFullYear(),today.getMonth(),today.getDate()+1),tileRanks) : null;
  if (!current()) return;
  const snapshot=viewerSnapshot(source,includeHistory);
  const posterCss=await embeddedPosterCss(report,source,snapshot,coverage,(done,total)=>{
    button.textContent="Preparing posters · "+done+" / "+total;
  },current);
  if (current()) return viewerPage(snapshot,posterCss);
}

async function downloadViewerPage(button) {
  $("viewer-export-error")?.remove();
  button.disabled=true;
  const label=button.textContent;
  try {
    const html=await makeViewerExport(button);
    if (!html) return;
    const file=new Blob([html],{type:"text/html;charset=utf-8"});
    const url=URL.createObjectURL(file);
    const link=document.createElement("a");
    link.href=url;
    link.download=(dataset.user+" - "+branding.reportName+" - "+(reportFormat==="wrapped" ? "Wrapped" : "Replay")+" through "+dateKey(today)).replace(/[^\p{L}\p{N} ._-]/gu,"_")+".html";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  } catch (error) {
    const status=$("viewer-export-error") || document.createElement("p");
    status.id="viewer-export-error"; status.setAttribute("role","alert");
    status.textContent="Could not prepare the all-time export. "+error.message;
    button.after(status);
  } finally { button.disabled=false; button.textContent=label; }
}

function checklistReport() {
  const rows = sorted(included("requests").filter(row => fulfilledRequest(row) && mediaTypes.has(row.type) && (!periodOnly || inRange(row))));
  return `<article class="report"><div class="report-cover"><div class="eyebrow">Storage review${dataset.mode === "demo" ? " · Demo" : ""}</div>
  <h2>${escape(dataset.user)}’s requests</h2><p>${periodOnly ? escape(period()) : "All request dates"} · ${rows.length} items · ${escape(formatBytes(uniqueBytes(rows)))} matched</p></div>
  <p style="margin:12px 0">Check items you’re okay with removing. Sizes reflect current matched files. Requests may share files.</p>
  ${rows.length ? `<table class="selection-table"><thead><tr><th>Remove?</th><th>Request</th><th>Storage</th></tr></thead><tbody>
    ${rows.map(row => `<tr><td><input type="checkbox" data-mark="${escape(row.id)}" aria-label="Mark ${escape(row.title)} for removal" ${marked.has(String(row.id)) ? "checked" : ""}></td>
    <td><strong>${escape(row.title)}</strong><small>${escape(fileMeta(row))} · ${escape(row.status)}</small>${statusMarkup(row,true)}<small>Last watched ${watchedDate(matchingPlays(row))}</small><small class="${ageClass(row)}">${escape(requestDateLabel(row))}</small></td><td>${escape(formatBytes(size(row)))}</td></tr>`).join("")}
    </tbody></table>` : "<p>No included requests.</p>"}${storageSummaryFor(rows)}</article>`;
}

let previewType, recording, videoUrl;
function resetVideo() {
  recording?.cancel();
  recording = null;
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  videoUrl = null;
}
$("preview").addEventListener("close", resetVideo);

function suggestedStoryViewerAddress() {
  try {
    const saved=localStorage.getItem("playback-story-viewer");
    if (saved) return saved;
  } catch {}
  if (offline && location.protocol==="https:") return new URL("story.html",location.href).href;
  return document.querySelector('meta[name="playback-story-viewer"]')?.content || "";
}

function hostingFolder(value) {
  let url;
  try { url=new URL(value); } catch {}
  const local=url?.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if (!url || (url.protocol!=="https:" && !local) || url.username || url.password || url.search || url.hash) {
    throw Error("Enter the HTTPS address of the folder where you’ll put the file, without a query or fragment.");
  }
  if (!url.pathname.endsWith("/")) url.pathname+="/";
  return url.href;
}

function showHostedRecap(result,folder,recap) {
  const download=document.createElement("a");
  download.download=recap.filename;
  download.href=URL.createObjectURL(new Blob([recap.html],{type:"text/html;charset=utf-8"}));
  download.textContent="Download encrypted recap file";
  const fileHelp=document.createElement("p");
  fileHelp.textContent="Place "+recap.filename+" in "+folder+" and keep that filename.";
  const link=new URL(recap.filename,folder);
  link.hash=recap.fragment;
  const label=document.createElement("label"), input=document.createElement("input");
  label.textContent="Recipient link";
  input.readOnly=true; input.value=link.href; input.spellcheck=false;
  label.append(input);
  const copy=document.createElement("button");
  copy.type="button"; copy.className="secondary"; copy.textContent="Copy recipient link";
  copy.addEventListener("click",async()=>{
    try { await navigator.clipboard.writeText(link.href); copy.textContent="Copied"; }
    catch { input.focus(); input.select(); copy.textContent="Select and copy link"; }
  });
  result.replaceChildren(download,fileHelp,label,copy);
}

function clearHostedRecapResult() {
  const result=$("host-recap-result");
  if (!result) return;
  const previous=result.querySelector("a[download]");
  if (previous) URL.revokeObjectURL(previous.href);
  result.replaceChildren();
}

// A LAN dashboard served over plain HTTP can hand encryption off to a local file.
function localHostingPage(folder,html) {
  const nonce=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
  const payload=JSON.stringify({folder,html}).replace(/</g,"\\u003c");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow,noarchive">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Prepare a hosted recap · Playback</title>
${playbackTabIcon()}
<style>*{box-sizing:border-box}body{margin:2rem auto;padding:0 1rem;max-width:42rem;background:#15131d;color:#faf8ff;font:1rem/1.5 system-ui,sans-serif}a{color:#d5c5ff}p{overflow-wrap:anywhere}label,input{display:block;width:100%}input,button{font:inherit;border-radius:.5rem;padding:.55rem;margin:.4rem 0}button{cursor:pointer}</style></head>
<body><h1>Prepare a hosted recap</h1><p>Keep this preparation file on your device. It contains the readable recap. Place only the encrypted file on your website.</p><div id="result" aria-live="polite">Preparing your encrypted file…</div>
<script type="application/json" id="source">${payload}</scr${"ipt"}><script nonce="${nonce}">${hostedRecapGeneratorSource()}
${showHostedRecap.toString()}
const source=JSON.parse(document.getElementById("source").textContent),result=document.getElementById("result");
createHostedRecap(source.html).then(recap=>showHostedRecap(result,source.folder,recap)).catch(error=>{result.textContent=error.message});
</scr${"ipt"}></body></html>`;
}

async function prepareHostedRecap(button) {
  const field=$("recap-folder-url"), result=$("host-recap-result");
  clearHostedRecapResult();
  if (!field.reportValidity()) return;
  const address=field.value.trim(), label=button.textContent;
  const revision=viewerSharingRevision;
  const current=()=>result.isConnected && $("preview").open && field.value.trim()===address && revision===viewerSharingRevision;
  button.disabled=true;
  try {
    const folder=hostingFolder(address);
    const html=await makeViewerExport(button);
    if (!html || !current()) return;
    if (globalThis.crypto?.subtle) {
      button.textContent="Encrypting recap…";
      const recap=await createHostedRecap(html);
      if (current()) showHostedRecap(result,folder,recap);
    } else {
      const local=document.createElement("a");
      local.download="Playback - prepare recap locally.html";
      local.href=URL.createObjectURL(new Blob([localHostingPage(folder,html)],{type:"text/html;charset=utf-8"}));
      local.textContent="Download local preparation file";
      const hint=document.createElement("p");
      hint.textContent="Open this file on your device to create the encrypted website file and recipient link. The preparation file contains your readable recap.";
      result.replaceChildren(local,hint);
    }
  } catch (error) { if (current()) result.textContent=error.message; }
  finally { button.disabled=false; button.textContent=label; }
}

$("preview").addEventListener("close",clearHostedRecapResult);
$("preview-actions").addEventListener("change",event=>{
  if (event.target.id==="paper" || event.target.id==="poster-coverage") {
    viewerSharingRevision++;
    clearHostedRecapResult();
  }
});

async function prepareStoryLink(button) {
  const result=$("story-result"), field=$("story-viewer-url");
  const revision=viewerSharingRevision;
  result.replaceChildren();
  if (!field.reportValidity()) return;
  const reel=$("preview-body").querySelector("[data-replay-reel]");
  if (!reel) { result.textContent="Choose a period and report sections with a story to share."; return; }
  const slides=JSON.parse(reel.dataset.replayReel), format=reel.dataset.reelFormat;
  const address=field.value.trim();
  button.disabled=true;
  try {
    const url=new URL(address);
    if (url.hash || url.search || url.username || url.password ||
      !(url.protocol==="https:" || (url.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))))
      throw Error("Enter the HTTPS address of the hosted story.html page, without a fragment or query.");
    if (!globalThis.crypto?.subtle) {
      const html=localStoryLinkMaker(url.href,slides,format);
      const objectUrl=URL.createObjectURL(new Blob([html],{type:"text/html;charset=UTF-8"}));
      const link=document.createElement("a");
      link.download="Playback - create story link.html"; link.href=objectUrl;
      result.append(link); link.click(); link.remove();
      setTimeout(()=>URL.revokeObjectURL(objectUrl),60000);
      result.textContent="Open the downloaded link maker in your browser to copy the link.";
    } else {
      const link=await createStoryLink(url.href,slides,format);
      if (!result.isConnected || !$("preview").open || field.value.trim()!==address || reportFormat!==format || revision!==viewerSharingRevision) return;
      const input=document.createElement("input"), copy=document.createElement("button");
      input.type="text"; input.readOnly=true; input.value=link; input.setAttribute("aria-label","Complete private story link");
      copy.type="button"; copy.className="secondary"; copy.textContent="Copy link";
      copy.addEventListener("click",async ()=>{
        try { await navigator.clipboard.writeText(link); copy.textContent="Copied"; }
        catch { input.focus(); input.select(); copy.textContent="Select and copy link"; }
      });
      result.replaceChildren(input,copy); input.focus(); input.select();
    }
    try { localStorage.setItem("playback-story-viewer",url.href); } catch {}
  } catch (error) { result.textContent=error.message; }
  finally { button.disabled=false; }
}

async function exportVideo(button) {
  const host = $("video-output");
  const data = stats(), name = dataset.user;
  const format = reportFormat;
  const slides = recapSlides(data,format,true);
  resetVideo();
  const status = document.createElement("p");
  status.setAttribute("role","status");
  if (!slides.length) {
    status.textContent="No video highlights for this period and section selection. Edit report sections or choose another range.";
    host.replaceChildren(status);
    return;
  }
  const canvas = document.createElement("canvas");
  if (format === "wrapped") canvas.style.cssText = "max-width:min(100%,40vh);justify-self:center";
  host.replaceChildren(canvas,status);
  button.disabled = true;
  host.scrollIntoView({block:"nearest"});
  try {
    const job = recordRecap(canvas,slides,recordingFormat(),percent=>{
      const message="Creating video · "+percent+"% · Keep this tab visible";
      if (status.textContent!==message) status.textContent=message;
    },format);
    recording=job;
    const blob=await job.finished;
    if (!blob || recording!==job) return;
    if (!blob.size) throw new Error("The browser returned an empty recording.");
    videoUrl=URL.createObjectURL(blob);
    const link=document.createElement("a");
    link.href=videoUrl;
    link.textContent="Download video";
    link.download=(name+" - "+branding.reportName+" - "+(format==="wrapped"?"Wrapped":"Replay")).replace(/[^\p{L}\p{N} ._-]/gu,"_")+"."+(blob.type.includes("mp4")?"mp4":"webm");
    const player=document.createElement("video");
    player.style.cssText=canvas.style.cssText;
    player.controls=true; player.src=videoUrl;
    host.replaceChildren(player,link);
  } catch(error) { status.textContent="Could not create video. "+error.message; }
  finally { button.disabled=false; }
}

// The comparison range belongs to the open preview. A newer viewer's
// clipped dates must not become the starting point for the next viewer.
let previewSession=null;
function previewViewerReady() {
  return previewSession?.ready && dataset?.plex===$("preview-viewer").value;
}
function setPreviewViewerControls(value,message="") {
  const picker=$("preview-viewer");
  picker.value=value;
  $("preview-previous").disabled=picker.selectedIndex<=0;
  $("preview-next").disabled=picker.selectedIndex<0 || picker.selectedIndex+1>=picker.options.length;
  $("preview-share").disabled=!previewViewerReady() || !dataset.comparison;
  $("preview-viewer-status").textContent=message;
  $("preview-viewer-status").hidden=!message;
}
function previewDateNote() {
  const {range}=previewSession;
  return dataset.start>range.start
    ? "First stream "+day(dataset.rangeFloor)+" · Showing "+day(dataset.start)+" – "+day(dataset.end)
    : "";
}
function initPreviewViewer(type) {
  $("preview-viewers").hidden=type!=="wrapped";
  $("preview-share").hidden=type!=="wrapped";
  $("preview-viewer-status").hidden=true;
  $("preview-body").inert=false;
  $("preview-body").removeAttribute("aria-busy");
  if (type!=="wrapped") {previewSession=null;return;}
  const {rangePreset,start,end}=dataset;
  const dates=presetDates(rangePreset,today,historyOrigin) || {start,end};
  previewSession={range:{rangePreset,...dates},ready:true,serial:0};
  $("preview-viewer").replaceChildren(...Array.from($("plex").options,o=>new Option(o.text,o.value)));
  setPreviewViewerControls(dataset.plex,previewDateNote());
}
async function switchPreviewViewer(id) {
  const session=previewSession, picker=$("preview-viewer");
  if (!session || !$("preview").open || !Array.from(picker.options).some(o=>o.value===id)) return;
  const serial=++session.serial;
  if (session.ready) {
    session.paper=$("paper")?.value;
    session.posters=$("poster-coverage")?.value;
    session.folder=$("recap-folder-url")?.value;
  }
  session.ready=false;
  viewerSharingRevision++;
  resetVideo();
  clearHostedRecapResult();
  $("video-output")?.remove();
  $("preview-actions").replaceChildren();
  const body=$("preview-body");
  body.inert=true;
  body.setAttribute("aria-busy","true");
  $("plex").value=id;
  matchRequester();
  const name=$("plex").selectedOptions[0].textContent;
  setPreviewViewerControls(id,"Loading "+name+"’s recap…");
  const report=await update(false,session.range);
  if (!$("preview").open || previewSession!==session || serial!==session.serial) return;
  body.inert=false;
  body.removeAttribute("aria-busy");
  if (!report || dataset!==report || report.plex!==id || session.range.end<report.rangeFloor) {
    body.replaceChildren();
    const message=report && session.range.end<report.rangeFloor
      ? name+"’s first stream was on "+day(report.rangeFloor)+", after the selected period."
      : "Couldn’t load "+name+"’s recap. Choose another viewer or try again.";
    setPreviewViewerControls(id,message);
    return;
  }
  session.ready=true;
  preview("wrapped");
  if (session.folder && $("recap-folder-url")) $("recap-folder-url").value=session.folder;
  if (session.paper) $("paper").value=session.paper;
  if (session.posters && $("poster-coverage")) $("poster-coverage").value=session.posters;
  setPreviewViewerControls(id,previewDateNote());
}
$("preview-viewer").addEventListener("change",event=>switchPreviewViewer(event.target.value));
for (const [id,step] of [["preview-previous",-1],["preview-next",1]]) {
  $(id).addEventListener("click",()=>{
    const picker=$("preview-viewer"), option=picker.options[picker.selectedIndex+step];
    if (option) switchPreviewViewer(option.value);
  });
}
$("preview").addEventListener("close",()=>{
  // A close event can arrive after the same dialog has already been reopened.
  if (!$("preview").open) {previewSession=null; viewerSharingRevision++;}
});
function previewWrappedReport() {
  return wrappedReport(false,false,$("include-viewer-history")?.checked===true);
}

bindRecapEndActions($("preview-body"),()=>$("preview-actions").querySelector('[data-action="pdf"]')?.click(),
  ()=>$("include-viewer-history")?.checked ? selectedViewerHistory() : undefined);

function preview(type) {
  if (!dataset || busy) return;
  clearHostedRecapResult();
  $("video-output")?.remove();
  previewType = type;
  if (!$("preview").open) initPreviewViewer(type);
  $("preview-heading").textContent = type === "wrapped" ? branding.reportName+" preview" : "Storage checklist";
  $("preview-body").innerHTML = type === "wrapped" ? wrappedReport(false,false,false) : checklistReport();
  $("preview-actions").innerHTML = '<button class="primary" data-action="pdf">Download PDF</button><small id="preview-pdf-status" role="status"></small>';
  $("preview-actions").querySelector("button").disabled = type === "wrapped" && !dataset.comparison;
  const actions=$("preview-actions");
  actions.insertAdjacentHTML("beforeend",'<button class="ghost" data-action="print">Print</button><label>Print paper size <select id="paper"><option value="letter">US Letter (8.5 × 11 in)</option><option value="auto">Printer default</option></select></label>');
  if (type === "wrapped") {
    actions.insertAdjacentHTML("afterbegin",formatPicker(reportFormat));
    actions.insertAdjacentHTML("beforeend",'<button class="ghost" data-action="layout">Edit report sections</button>');
    if (dataset.mode==="live" && (!offline || globalThis.playbackArtwork.enabled) && layout.some(s=>s.enabled && ["titles","popular"].includes(s.id))) {
      actions.insertAdjacentHTML("beforeend",'<label>Webpage posters <select id="poster-coverage"><option value="ranked">Selected period and all-time leaders</option><option value="all">All date ranges (larger file)</option></select></label>');
    }
    if (dataset.plex && dataset.plex!=="all") {
      actions.insertAdjacentHTML("beforeend",`<div class="viewer-history-option"><label><input type="checkbox" id="include-viewer-history" aria-describedby="viewer-history-scope"> Include this viewer’s history</label>
        <small id="viewer-history-scope">Adds ${escape(dataset.user)}’s included playback sessions for all available dates to the downloadable and hosted full recap.</small></div>`);
      $("include-viewer-history").addEventListener("change",()=>{
        viewerSharingRevision++;
        clearHostedRecapResult();
        $("preview-body").innerHTML=previewWrappedReport();
      });
    }
    actions.insertAdjacentHTML("beforeend",'<button class="secondary" data-action="viewer-html">Download all-time viewer webpage (.html)</button>');
    actions.querySelector('[data-action="viewer-html"]').disabled=!dataset.comparison;
    actions.insertAdjacentHTML("beforeend",`<details open id="host-recap" class="story-share"><summary>Share full recap</summary>
      <p>${dataset.plex==="all" ? "Share the combined report for all eligible viewers." : "Share "+escape(dataset.user)+"’s report."} Recipients can play the recap or save the full report as a PDF. Place the encrypted file on your website, then send its link. Anyone with the complete link can open it.</p>
      <label>Folder on your website<input type="url" id="recap-folder-url" required placeholder="https://your-site.example/recaps/" spellcheck="false"></label>
      <button type="button" class="primary" data-action="host-recap">Prepare website file and link</button>
      <div id="host-recap-result" aria-live="polite"></div></details>`);
    actions.querySelector('[data-action="host-recap"]').disabled=!dataset.comparison;
    $("recap-folder-url").addEventListener("input",clearHostedRecapResult);
    actions.insertAdjacentHTML("beforeend",`<details class="story-share"><summary>Share highlights only</summary>
      <p>This link carries the highlight slides for the selected period and a colorful PDF with one page per slide. Anyone with the link can open or forward it. Use Share full recap above for the complete report PDF.</p>
      <label>Hosted story viewer URL<input type="url" id="story-viewer-url" required placeholder="https://your-site.example/story.html" value="${escape(suggestedStoryViewerAddress())}"></label>
      <button type="button" class="secondary" data-action="story-link">${globalThis.crypto?.subtle ? "Create story link" : "Download local link maker"}</button>
      <div id="story-result" aria-live="polite"></div></details>`);
    $("story-viewer-url").addEventListener("input",()=>$("story-result").replaceChildren());
    const supported=recordingFormat();
    actions.insertAdjacentHTML("beforeend",supported ? '<button class="secondary" data-action="video">Create highlight video</button>' : '<small>For animated video export, open this page in a browser that supports canvas recording.</small>');
    actions.insertAdjacentHTML("afterend",'<div id="video-output"></div>');
  }
  if (!$("preview").open) $("preview").showModal();
}

function recapPaperRule(paper) {
  return "@page { size: "+(paper==="auto" ? "auto" : "letter portrait")+"; margin: 14mm; }";
}

async function downloadPreviewPdf(button) {
  const article=$("preview-body").firstElementChild;
  const report=dataset, isRecap=previewType==="wrapped";
  if (!article || (isRecap && !previewViewerReady())) return;
  const title=isRecap ? branding.reportName : "Storage checklist";
  const dates=isRecap || periodOnly ? dataset.start+" to "+dataset.end : "All request dates";
  const options={format:isRecap ? reportFormat : "replay",viewer:dataset.user,brand:title,
    period:isRecap || periodOnly ? period() : "All request dates"};
  const current=()=>dataset===report && $("preview").open && article===$("preview-body").firstElementChild &&
    (!isRecap || previewViewerReady());
  const status=$("preview-pdf-status");
  status.textContent="Preparing your PDF…";
  try {
    const file=await downloadPlaybackPdf([report.user,title,dates].join(" - "),async addPage=>{
      if (isRecap && report.mode==="live" && offline && globalThis.playbackArtwork.enabled) await pendingPreviewPosters;
      if (!current()) return false;
      await renderReportPdf(article,addPage,options);
      return current();
    },button);
    if (current()) status.textContent=file ? "Your PDF is ready." : "";
  } catch { if (current()) status.textContent="Could not create your PDF. Please try again."; }
}

function print() {
  $("print").innerHTML = previewType === "wrapped" ? wrappedReport() : checklistReport();
  const title = document.title;
  document.title = dataset.user + (previewType === "wrapped" ? " - "+branding.reportName+" - "+(reportFormat==="wrapped" ? "Wrapped" : "Replay") : " - Request checklist");
  $("paper-size").textContent=recapPaperRule($("paper").value);
  window.print();
  document.title = title;
}

function showSourceTarget() {
  if (view!=="connections") return;
  if (location.hash==="#/restore" && offline) offline.openRestore();
  else if (location.hash==="#/sources/optional") document.querySelector(".optional-backups")?.scrollIntoView({block:"start"});
  else if (location.hash==="#/sources/tautulli") document.querySelector('input[data-single-file][data-backup="tautulli"]')?.focus();
  else if (location.hash==="#/sources/live") $("live-service-settings")?.scrollIntoView({block:"start"});
}

function offerBranding() {
  if (view==="overview" && users.plex.length && !branding.configured && !offeredOfflineBranding) {
    offeredOfflineBranding=true;
    editBranding();
  }
}

async function openImportedRecaps() {
  dataset=null; query=""; page=0;
  view="overview";
  history.replaceState(null,"","#/recaps");
  await live();
  offerBranding();
}

window.addEventListener("hashchange", async () => {
  if (samplePage) { location.reload(); return; }
  if (offline && location.hash==="#/sample") {
    if ($("discard-import").hidden && !$("content").inert) { location.reload(); return; }
    // A same-tab deep link must preserve any active import. The sample link
    // opens a clean tab even in browsers that block scripted popups.
    history.replaceState(null,"","#/sources");
    view="connections";
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    render();
    $("content").querySelector(".sample-recap-link")?.focus();
    return;
  }
  const next = ready ? workspaceRoute() : routeFromUrl();
  if (next === view) {
    if (ready && next==="connections") { render(); showSourceTarget(); }
    return;
  }
  const previous = view;
  view = next;
  query = "";
  page = 0;
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  if (!ready) return;
  if (previous === "requests") {
    ++rankVersion;
    ++reportVersion;
    busy=false;
    $("scope").querySelector("button").disabled=false;
    if (dataset?.storage) dataset=null;
  }
  if (["setup","connections","history","activity"].includes(view)) { render(); showSourceTarget(); }
  else if (view === "issues") await loadIssues();
  else if (view === "requests") await loadRanking();
  else {
    render();
    if ($("plex").value && !busy && (!dataset || previous === "requests")) await update();
  }
  offerBranding();
});

for (const dialog of document.querySelectorAll("dialog")) {
  let startedOutside = false;
  function onBackdrop(event) {
    if (event.target !== dialog) return false;
    const bounds = dialog.getBoundingClientRect();
    return event.clientX < bounds.left || event.clientX >= bounds.right ||
      event.clientY < bounds.top || event.clientY >= bounds.bottom;
  }
  dialog.addEventListener("pointerdown", event => { startedOutside = onBackdrop(event); });
  dialog.addEventListener("click", event => {
    if (startedOutside && onBackdrop(event)) dialog.close();
    startedOutside = false;
  });
  dialog.addEventListener("close", () => { startedOutside = false; dialog.scrollTop = 0; });
}

document.addEventListener("click", async event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.id === "metric-close") { $("metric-dialog").close(); return; }
  if (button.dataset.metric) { metricDetails(button.dataset.metric); return; }
  if (button.dataset.showUser !== undefined) {
    await changeVisibility(button.dataset.userKey,button.dataset.name,button.dataset.showUser === "true");
    return;
  }
  if (button.dataset.randomAlias) {
    const key=button.dataset.randomAlias;
    button.disabled=true;
    try {
      profiles=await get("/api/random-alias",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key})});
      populatePickers();
      if ($("plex").value) await update(); else render();
      tell("Alias saved: "+profiles[key].alias);
    } catch(error) { button.disabled=false; tell(error.message); }
    return;
  }
  if (button.id === "history-refresh") { await update(true); return; }
  if (button.dataset.shortAction) {
    const restore=button.dataset.shortAction==="restore";
    for (const {sessions} of shortItems()) {
      if (button.dataset.shortItem!==undefined && button.dataset.shortItem!==String(playKey(sessions[0]))) continue;
      for (const row of sessions) {
        if (restore && shortExclusions.has(row.id)) setActivityIncluded(row,true);
        if (!restore && !excluded.plays.has(row.id)) setActivityIncluded(row,false,true);
      }
    }
    loadComparison(dataset);
    render();
    return;
  }
  if (button.dataset.sort) {
    const key = button.dataset.sort;
    sortDirection = key === sortKey ? -sortDirection : key === "title" ? 1 : -1;
    sortKey = key;
    page = 0;
    render();
    return;
  }
  if (button.dataset.edit) {
    $("service-name").value = button.dataset.edit;
    $("service-name").dispatchEvent(new Event("change",{bubbles:true}));
    $("service-url").focus();
  }
  if (button.dataset.test) {
    const service = button.dataset.test;
    button.disabled = true;
    $("test-"+service).textContent = "Testing…";
    try {
      await get("/api/test?service="+service);
      testResults[service] = "Active · " + new Date().toLocaleTimeString();
    } catch(error) { testResults[service] = error.message; }
    if ($("test-"+service)) $("test-"+service).textContent = testResults[service];
    button.disabled = false;
  }
  if (button.dataset.view) {
    location.hash = "/"+(viewPaths[button.dataset.view] || button.dataset.view);
    return;
  }
  const action = button.dataset.action;
  if (button.id === "wrapped" || action === "wrapped") editLayout();
  if (action === "checklist") preview("checklist");
  if (action === "pdf") await downloadPreviewPdf(button);
  if (action === "print") print();
  if (action === "viewer-html") downloadViewerPage(event.target.closest("button"));
  if (action === "share-full") {
    const panel=$("host-recap");
    if (panel) {
      panel.open=true;
      panel.scrollIntoView({block:"center"});
      $("recap-folder-url").focus({preventScroll:true});
    }
  }
  if (action === "host-recap") await prepareHostedRecap(button);
  if (action === "story-link") await prepareStoryLink(button);
  if (action === "layout") { $("preview").close(); editLayout(); }
  if (action === "video") await exportVideo(button);
  if (button.id === "close-preview") $("preview").close();
  if (action === "live" && await live()) location.hash="/recaps";
  if (action === "demo") {
    view="overview"; history.replaceState(null,"","#/recaps"); await demo();
  }
  if (action === "prev" || action === "next") {
    page += action === "next" ? 1 : -1;
    render();
  }
  if (action === "include" || action === "exclude") {
    for (const row of visibleRequestRows()) setRequestIncluded(row,action==="include");
    loadComparison(dataset);
    render();
    $("content").querySelector(`[data-action="${action}"]`)?.focus();
  }
});

document.addEventListener("input", event => {
  const input = event.target;
  if (input.id === "search") {
    query = input.value;
    const cursor = input.selectionStart;
    page = 0;
    render();
    $("search").focus();
    if (cursor !== null) $("search").setSelectionRange(cursor,cursor);
  }
});

function notifyVisibility(key,name,visible,undoable) {
  const feed=$("notice-feed");
  for(const notice of feed.children) {
    if(notice.dataset.key===key) notice.remove();
  }
  const notice=document.createElement("div");
  notice.className="visibility-notice";
  notice.dataset.key=key;
  const message=document.createElement("span");
  message.textContent=name+(visible?" is visible.":" moved to Hidden users.");
  notice.append(message);
  if(undoable) {
    const undo=document.createElement("button");
    undo.className="ghost";
    undo.textContent="Undo";
    undo.onclick=()=>changeVisibility(key,name,!visible,false);
    notice.append(undo);
  }
  const close=document.createElement("button");
  close.className="ghost";
  close.textContent="×";
  close.setAttribute("aria-label","Dismiss notification");
  close.onclick=()=>notice.remove();
  notice.append(close);
  feed.prepend(notice);
  while(feed.children.length>5) feed.lastElementChild.remove();
}
async function changeVisibility(key,name,visible,undoable=true) {
  if(savingVisibility) return;
  savingVisibility=true;
  render();
  try {
    hidden=new Set(await get("/api/visibility",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key,visible})}));
    notifyVisibility(key,name,visible,undoable);
    try { if (!offline) localStorage.setItem("playback-visibility-changed",String(Date.now())); } catch {}
    applyVisibility().catch(error=>tell(error.message));
    if (dataset) loadComparison(dataset);
  } catch(error) { tell(error.message); }
  finally { savingVisibility=false; render(); }
}

document.addEventListener("change", async event => {
  const input=event.target;
  if(!input.dataset.global || savingVisibility) return;
  savingVisibility=true;
  render();
  try {
    globalExclusions=new Set(await get("/api/global-exclusions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key:input.dataset.global,visible:input.checked})}));
    try { if (!offline) localStorage.setItem("playback-visibility-changed",String(Date.now())); } catch {}
    if (offline) populatePickers();
    if (offline && view!=="requests" && dataset?.plex!==$("plex").value) {
      dataset=null;
      if ($("plex").value) await update();
    } else if(dataset?.plex === "all") await update();
    else if(dataset) loadComparison(dataset);
  } catch(error) { tell(error.message); }
  finally { savingVisibility=false; render(); }
});
window.addEventListener("storage", async event => {
  if (event.key === "playback-visibility-changed") {
    try { hidden = new Set(await get("/api/visibility")); globalExclusions = new Set(await get("/api/global-exclusions")); await applyVisibility(); if (dataset) loadComparison(dataset); }
    catch(error) { tell(error.message); }
  }
});

document.addEventListener("change", event => {
  const input = event.target;
  if (input.dataset.mediaType) {
    if (input.checked) mediaTypes.add(input.dataset.mediaType); else mediaTypes.delete(input.dataset.mediaType);
    page=0; render();
    $("content").querySelector(`[data-media-type="${input.dataset.mediaType}"]`).focus();
  }
  if (input.id === "date-filter") {
    periodOnly = input.checked;
    page = 0;
    render();
    $("date-filter").focus();
  }
  if (input.dataset.row !== undefined) {
    const row=dataset.requests.find(entry=>String(entry.id)===input.dataset.row);
    setRequestIncluded(row,input.checked);
    loadComparison(dataset);
    render();
    [...document.querySelectorAll("[data-row]")].find(entry => entry.dataset.row === input.dataset.row)?.focus();
  }
  if (input.dataset.mark !== undefined) {
    const row=dataset.requests.find(r=>String(r.id)===input.dataset.mark);
    if (!row) return;
    recordReview(reviewKey("mark",row),input.checked ? "mark" : undefined);
    if (input.checked) marked.add(input.dataset.mark);
    else marked.delete(input.dataset.mark);
  }
});

$("scope").addEventListener("submit", event => {
  event.preventDefault();
  if (view === "requests") loadRanking(true); else update();
});
$("storage-user").addEventListener("change", update);
$("seerr").addEventListener("change", () => update());
$("plex").addEventListener("change", () => { matchRequester(); update(); });
function firstStreamDay(plex,plays,anchor) {
  if (!plex || plex==="all") return null;
  let earliest=Infinity;
  const tomorrow=new Date(anchor.getFullYear(),anchor.getMonth(),anchor.getDate()+1).getTime()/1000;
  for (const row of plays) {
    const stamp=Number(row.at);
    if (row.seconds>0 && stamp>0 && stamp<tomorrow && stamp<earliest) earliest=stamp;
  }
  return Number.isFinite(earliest) ? dateKey(new Date(earliest*1000)) : null;
}
function viewerRangeFloor(plex,plays,anchor) {
  const first=firstStreamDay(plex,plays,anchor);
  return first>historyOrigin && first>monthsAgo(12,anchor) ? first : historyOrigin;
}
function clipReportDates(start,end,floor) {
  if (!start || !end || end<start || end<floor) return null;
  return {start:start<floor ? floor : start,end};
}
function setPickerBounds(preset,start,end,floor,anchor) {
  start.min=end.min=floor;
  for (const option of preset.options) {
    option.disabled=option.value!=="custom" && !presetDates(option.value,anchor,floor);
  }
}
function presetDates(id,today,floor=historyOrigin) {
  const year = today.getFullYear();
  let start, end = dateKey(today);
  if (id === "custom") return;
  if (id === "365") start = dateKey(new Date(year,today.getMonth(),today.getDate()-364));
  else if (id === "all") start = floor;
  else if (id.startsWith("months-")) {
    const date = new Date(monthsAgo(Number(id.slice(7)),today)+"T00:00:00");
    date.setDate(date.getDate()+1);
    start = dateKey(date);
  } else {
    const [kind,y] = id.split("-");
    start = kind === "year" ? y+"-01-01" : (Number(y)-1)+"-12-26";
    end = y+(kind === "year" ? "-12-31" : "-12-25");
  }
  return clipReportDates(start,end,floor);
}
function applyPreset(id) {
  const dates=presetDates(id,today,$("start").min || historyOrigin);
  if (!dates) return;
  $("start").value = dates.start;
  $("end").value = dates.end;
}
const presets = [["365","Last 365 days"],["months-1","Last month"],["months-3","Last 3 months"],["months-6","Last 6 months"],["months-24","Last 2 years"],["months-36","Last 3 years"],["all","All time"]];
for (let y=today.getFullYear(); y>=today.getFullYear()-2; y--) {
  presets.push(["year-"+y,y+" total (Jan 1 – Dec 31)"],["christmas-"+y,"Christmas "+y+" (Dec 26 – Dec 25)"]);
}
presets.push(["custom","Custom dates"]);
options($("preset"),presets.map(([id,name])=>({id,name})));
setPickerBounds($("preset"),$("start"),$("end"),historyOrigin,today);
applyPreset("365");
$("preset").addEventListener("change",()=>{ applyPreset($("preset").value); if ($("preset").value !== "custom") update(); });
for (const id of ["start","end"]) $(id).addEventListener("input",()=>{ $("preset").value="custom"; });
let offeredOfflineBranding=false;
async function openWorkspace() {
  if (offline) await offline.restore();
  hidden = new Set(await get("/api/visibility"));
  await loadBranding();
  globalExclusions = new Set(await get("/api/global-exclusions"));
  profiles = await get("/api/profiles");
  if (!offline) {
    [sharing,connection,urls] = await Promise.all([get("/api/sharing").catch(()=>({})),get("/api/config"),get("/api/connection-details")]);
  }
  mode="live";
  view=workspaceRoute();
  if (view==="setup" && hasSources()) { view="overview"; history.replaceState(null,"","#/recaps"); }
  if (!location.hash) history.replaceState(null,"","#/"+(viewPaths[view] || view));
  ready=true;
  if ((offline && hasSources()) || connection.tautulli) {
    if (!await live() && !offline) { view="connections"; history.replaceState(null,"","#/sources"); render(); }
  } else render();
  showSourceTarget();
  offerBranding();
}
try {
  if (samplePage) await openSampleRecap();
  else await openWorkspace();
} catch (error) {
  tell(error.message);
}

document.addEventListener("change", async event => {
  if (event.target.id === "service-name") {
    $("service-key").value = "";
    $("service-url").value = urls[event.target.value] || "";
    $("service-folder").value = "";
  }
  if (event.target.id !== "service-folder") return;
  const service = $("service-name").value;
  const filename = {seerr:"settings.json", tautulli:"config.ini", radarr:"config.xml", sonarr:"config.xml"}[service];
  const matches = [...event.target.files].filter(file => file.name.toLowerCase() === filename);
  $("service-key").value = "";
  try {
    if (matches.length !== 1) throw Error(`Select the specific ${service} folder containing one ${filename}.`);
    const content = await matches[0].text();
    if (!$("service-name") || $("service-name").value !== service) return;
    let key;
    if (service === "seerr") key = JSON.parse(content).main?.apiKey;
    else if (service === "tautulli") key = content.match(/^\s*api_key\s*=\s*["']?([^"'\s#;]+)/mi)?.[1];
    else key = new DOMParser().parseFromString(content,"application/xml").querySelector("ApiKey")?.textContent;
    if (!key?.trim()) throw Error(`Could not find an API key in ${filename}.`);
    $("service-key").value = key.trim();
    tell("Key loaded. Confirm the service URL and save the connection.");
  } catch (error) { tell(error instanceof SyntaxError ? "Invalid settings file." : error.message); }
});

document.addEventListener("submit",async event=>{
  const form=event.target;
  if (!form.dataset.profile) return;
  event.preventDefault();
  const fields=new FormData(form);
  try {
    profiles=await get("/api/profiles",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({key:form.dataset.profile,alias:fields.get("alias"),parent:fields.get("parent") || ""})});
    populatePickers();
    if ($("plex").value) await update(); else render();
    tell("Profile saved.");
  } catch(error) { tell(error.message); }
});

document.addEventListener("submit", async event => {
  if (event.target.id !== "connection-form") return;
  event.preventDefault();
  const service = $("service-name").value;
  try {
    const response = await fetch("/api/connections",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({service,url:$("service-url").value,key:$("service-key").value})});
    if (!response.ok) throw Error("Connection could not be saved. Check the service URL and key.");
    delete testResults[service];
    urls = await get("/api/connection-details");
    connection = await get("/api/config");
    render();
    tell(`Saved ${service}. ${connection.tautulli ? "Choose Load local users to start." : "Configure Tautulli to load local users."}`);
  } catch(error) { tell(error.message); }
});

document.addEventListener("submit",async event=>{
  const form=event.target;
  if(form.id!=="network-settings") return;
  event.preventDefault();
  const button=form.querySelector("button");
  button.disabled=true;
  try {
    sharing=await get("/api/sharing",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    render();
    tell(sharing.mode==="off" ? "Local network access turned off." : "Local network access updated.");
  } catch(error) { tell(error.message); }
  finally { button.disabled=false; }
});
