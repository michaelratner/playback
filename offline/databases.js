// Project only report fields. Settings, API keys and user authentication
// columns are never selected. Table names and columns come from these lists.
function readTable(db, table, required, optional = "", identityFields = []) {
  const columns = db.exec('PRAGMA table_info("'+table+'")')[0]?.values.map(row=>String(row[1]).toLowerCase()) || [];
  const names = required.split(" ").filter(Boolean);
  if (!names.every(key=>columns.includes(key.toLowerCase()))) throw Error("Unsupported database schema in "+table+".");
  const fields = [...names,...optional.split(" ").filter(key=>key && columns.includes(key.toLowerCase()))];
  // Some servers store an email address as the account's login or friendly name.
  // Keep that value in SQLite; return only non-email names to the browser workspace.
  const projection = fields.map(name=>identityFields.includes(name)
    ? `CASE WHEN instr("${name}", '@') = 0 THEN "${name}" END AS "${name}"` : '"'+name+'"');
  const result = db.exec('SELECT '+projection.join(",")+' FROM "'+table+'"')[0];
  return (result?.values || []).map(row=>Object.fromEntries(fields.map((name,i)=>[name,row[i]])));
}
const byId = (rows,key="id")=>new Map(rows.map(r=>[r[key],r]));
function readBackup(db, service) {
  const table=(...args)=>readTable(db,...args);
  if(service==="tautulli") {
    const metadata=byId(table("session_history_metadata","id title","full_title grandparent_title grandparent_rating_key parent_media_index media_index duration year guid grandparent_guid grandparent_year originally_available_at"));
    const users=table("users","user_id","username friendly_name",["username","friendly_name"]);
    const people=users.filter(u=>/^\d+$/.test(u.user_id)).map((u,i)=>({
      id:String(u.user_id),name:u.friendly_name || u.username || "Viewer "+(i+1),username:u.username || ""
    }));
    const streams=db.exec('PRAGMA table_info("session_history_media_info")').length
      ? byId(table("session_history_media_info","id","stream_bitrate duration")) : new Map();
    const missingSeriesNames=new Set();
    const plays=table("session_history","id user_id started stopped rating_key media_type","platform paused_counter view_offset",["platform"])
      .filter(r=>/^\d+$/.test(r.user_id)).map(r=>{
      const m=metadata.get(r.id) || {};
      if (r.media_type==="episode" && !m.grandparent_title) missingSeriesNames.add(m.title || "Untitled");
      return {id:r.id,owner:"plex:"+r.user_id,title:m.full_title || m.title || "Untitled",group:m.grandparent_title || m.title || "Untitled",
        type:r.media_type,rating:String(r.rating_key || ""),parentRating:String(m.grandparent_rating_key || ""),season:m.parent_media_index,episode:m.media_index,
        artworkId:playbackArtwork.publicGuid(m.guid,r.media_type,m.grandparent_guid) || undefined,seriesYear:m.grandparent_year || undefined,
        episodeTitle:r.media_type==="episode" ? m.title : undefined,airDate:r.media_type==="episode" ? m.originally_available_at : undefined,
        year:m.year,device:r.platform || "Unknown",streamKbps:Number(streams.get(r.id)?.stream_bitrate || 0),runtime:Number(m.duration || streams.get(r.id)?.duration || 0)/1000,at:r.started,stopped:r.stopped,
        offsetSeconds:r.media_type==="episode" && Number.isFinite(r.view_offset) && r.view_offset>=0 ? r.view_offset/1000 : undefined,
        seconds:Math.max(0,r.stopped-r.started-(r.paused_counter || 0))};
    }).sort((a,b)=>b.at-a.at);
    const known=new Set(people.map(u=>u.id));
    for (const play of plays) {
      const id=play.owner.slice(5);
      if (!known.has(id)) { known.add(id); people.push({id,name:"Viewer "+(people.length+1),username:""}); }
    }
    return {people,plays,missingSeriesNames};
  }
  if(service==="seerr") {
    const people=table("user","id","plexId plexUsername username displayName",["plexUsername","username","displayName"])
      .filter(u=>/^\d+$/.test(u.id)).map((u,i)=>({id:String(u.id),plexId:u.plexId,names:[u.displayName,u.username,u.plexUsername].filter(Boolean),username:u.plexUsername,name:u.displayName || u.plexUsername || u.username || "Requester "+(i+1)}));
    return {people,requests:table("media_request","id mediaId requestedById status createdAt","type is4k serverId"),
      media:byId(table("media","id tmdbId mediaType","tvdbId status status4k ratingKey ratingKey4k serviceId serviceId4k title name year releaseDate firstAirDate release_date first_air_date")),
      seasons:table("season_request","requestId seasonNumber")};
  }
  if(service==="radarr") {
    const movies=table("Movies","Id MovieFileId","Title Year TmdbId MovieMetadataId Images");
    const metadata=movies.some(m=>m.MovieMetadataId!=null) ? byId(table("MovieMetadata","Id TmdbId Title","Year Images"),"Id") : new Map();
    return {movies:movies.map(m=>playbackArtwork.readCover({...m,...metadata.get(m.MovieMetadataId)})),files:byId(table("MovieFiles","Id Size"),"Id")};
  }
  const files=byId(table("EpisodeFiles","Id Size"),"Id");
  const columns=db.exec('PRAGMA table_info("EpisodeFiles")')[0]?.values.map(row=>row[1].toLowerCase()) || [];
  if (columns.includes("mediainfo") && columns.includes("dateadded")) {
    // Keep the extra file metadata scoped to the handful of files covering multiple episodes.
    const result=db.exec(`SELECT Id, MediaInfo, DateAdded FROM EpisodeFiles WHERE Id IN (
      SELECT EpisodeFileId FROM Episodes WHERE EpisodeFileId>0 GROUP BY EpisodeFileId
      HAVING count(*)>1 AND count(DISTINCT SeriesId)=1)`);
    for (const [id,media,added] of result[0]?.values || []) {
      const file=files.get(id);
      if (file) {
        try {
          const info=JSON.parse(media);
          const runtime=info?.runTime || info?.RunTime;
          if (typeof runtime==="string" && /^\d+:[0-5]\d:[0-5]\d(?:\.\d+)?$/.test(runtime))
            Object.assign(file,{runtime,DateAdded:added});
        } catch { /* Optional file runtime. */ }
      }
    }
  }
  return {series:table("Series","Id TvdbId Title","Year TmdbId Added Tags Seasons Images").map(playbackArtwork.readCover),tags:db.exec('PRAGMA table_info("Tags")').length ? byId(table("Tags","Id Label"),"Id") : new Map(),episodes:table("Episodes","SeriesId EpisodeFileId SeasonNumber EpisodeNumber","Title AirDateUtc AirDate IsSpecial IsExtra EpisodeType"),files};
}

function offlineSharedFiles(sonarr) {
  const byFile=new Map(), bySlot=new Map(), matched=new Map();
  for (const row of sonarr?.episodes || []) {
    const id=row.EpisodeFileId;
    if (!Number.isSafeInteger(id) || id<=0) continue;
    if (!byFile.has(id)) byFile.set(id,{series:row.SeriesId,slots:new Map(),valid:true});
    const file=byFile.get(id), season=row.SeasonNumber, ep=row.EpisodeNumber, slot=season+":"+ep;
    if (file.series!==row.SeriesId || !Number.isSafeInteger(season) || season<0 || !Number.isSafeInteger(ep) || ep<1) file.valid=false;
    file.slots.set(slot,[season,ep]);
    const key=row.SeriesId+":"+slot;
    bySlot.set(key,bySlot.has(key) && bySlot.get(key)!==id ? null : id);
  }
  for (const [id,{series,slots,valid}] of byFile) {
    if (!valid || slots.size<2 || [...slots.keys()].some(slot=>bySlot.get(series+":"+slot)!==id)) continue;
    const file=sonarr.files.get(id);
    if (!(file?.Size>0) || !file.DateAdded) continue;
    const clock=/^(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(file.runtime || "");
    if (!clock) continue;
    const runtime=Number(clock[1])*3600+Number(clock[2])*60+Number(clock[3]);
    let date=String(file.DateAdded).replace(" ","T").replace(/(\.\d{3})\d+/,"$1");
    if (date.includes("T") && !/(?:Z|[+-]\d\d:\d\d)$/i.test(date)) date+="Z";
    const added=Date.parse(date)/1000;
    if (!(runtime>0) || !(added>=0)) continue;
    if (!matched.has(series)) matched.set(series,new Map());
    const group={slots:[...slots.values()].sort((a,b)=>a[0]-b[0] || a[1]-b[1]),runtime,added};
    for (const slot of slots.keys()) matched.get(series).set(slot,group);
  }
  return matched;
}

function offlineWatchedSeries({sonarr,tautulli,seerr},plays=tautulli?.plays) {
  const matched=new Map();
  if (!sonarr || !plays?.length) return matched;
  const normalize=title=>String(title || "").normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
  // A null entry records an ambiguous key. Import order must never pick the winner.
  function addUnique(index,key,entry) {
    if (key) index.set(key,index.has(key) && index.get(key)!==entry ? null : entry);
  }
  const byName=new Map(), byTvdb=new Map(), byTmdb=new Map();
  for (const show of sonarr.series) {
    const name=normalize(show.Title);
    addUnique(byName,name,show);
    if (name && show.Year>0) addUnique(byName,name+" ("+show.Year+")",show);
    if (show.TvdbId>0) addUnique(byTvdb,String(show.TvdbId),show);
    if (show.TmdbId>0) addUnique(byTmdb,String(show.TmdbId),show);
  }
  const byPlex=new Map();
  for (const media of seerr?.media.values() || []) {
    if (media.mediaType!=="tv" || !(media.tvdbId>0 || media.tmdbId>0)) continue;
    const show=media.tvdbId>0 ? byTvdb.get(String(media.tvdbId)) : byTmdb.get(String(media.tmdbId));
    const compatible=show && !(show.TmdbId>0 && media.tmdbId>0 && String(show.TmdbId)!==String(media.tmdbId));
    for (const key of [media.ratingKey,media.ratingKey4k]) if (key) addUnique(byPlex,String(key),compatible ? show : null);
  }
  const parentKeys=new Map(), titles=new Set();
  for (const play of plays) {
    if (play.type!=="episode" || !play.group || play.group==="Untitled" || tautulli.missingSeriesNames?.has(play.group)) continue;
    titles.add(play.group);
    const name=normalize(play.group);
    if (!parentKeys.has(name)) parentKeys.set(name,new Set());
    if (play.parentRating) parentKeys.get(name).add(play.parentRating);
  }
  for (const title of titles) {
    const name=normalize(title), keys=parentKeys.get(name);
    if (keys.size>1) continue;
    const [parent]=keys;
    const show=byPlex.has(parent) ? byPlex.get(parent) : byName.get(name);
    if (show) matched.set(title,show);
  }
  return matched;
}

function offlineRegularEpisodes(sonarr,through=new Date().toISOString().slice(0,10)) {
  const catalog=new Map();
  if (!sonarr) return catalog;
  const inventories=new Map(), sourceSeasons=new Map(), invalid=new Set();
  for (const row of sonarr.episodes) {
    const season=row.SeasonNumber, episode=row.EpisodeNumber;
    if (!sourceSeasons.has(row.SeriesId)) sourceSeasons.set(row.SeriesId,new Set());
    sourceSeasons.get(row.SeriesId).add(season);
    // Extras can lack episode numbers or air dates. Only regular episodes need those fields.
    if (season===0 || row.IsSpecial===1 || row.IsSpecial===true || row.IsExtra===1 || row.IsExtra===true ||
        ["special","extra"].includes(String(row.EpisodeType || "").trim().toLowerCase())) continue;
    const day=String(row.AirDateUtc || row.AirDate || "").slice(0,10);
    const time=Date.parse(day+"T00:00:00Z");
    if (!Number.isInteger(season) || season<0 || !Number.isInteger(episode) || episode<1 ||
        !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(time) || new Date(time).toISOString().slice(0,10)!==day) {
      invalid.add(row.SeriesId);
      continue;
    }
    if (!inventories.has(row.SeriesId)) inventories.set(row.SeriesId,new Map());
    const episodes=inventories.get(row.SeriesId), key=season+":"+episode;
    if (episodes.has(key) && episodes.get(key)[2]!==day) invalid.add(row.SeriesId);
    episodes.set(key,[season,episode,day]);
  }
  for (const show of sonarr.series) {
    if (invalid.has(show.Id) || !inventories.has(show.Id)) continue;
    const episodes=Array.from(inventories.get(show.Id).values());
    if (show.Seasons!=null) {
      let declared;
      try { declared=JSON.parse(show.Seasons); } catch { continue; }
      const numbered=sourceSeasons.get(show.Id);
      if (!Array.isArray(declared) || declared.some(season=>{
        const n=season?.seasonNumber ?? season?.SeasonNumber;
        return !Number.isInteger(n) || n<0 || (n>0 && !numbered.has(n));
      })) continue;
    }
    const aired=episodes.filter(entry=>entry[2]<=through);
    catalog.set(show.Id,aired.sort((a,b)=>a[0]-b[0] || a[1]-b[1]));
  }
  return catalog;
}

function offlineSeriesInventories(sonarr,wanted,regularEpisodes) {
  if (!sonarr || !wanted.size) return {};
  const series=new Map();
  for (const show of sonarr.series) {
    const key="sonarr:"+sonarr.instance+":"+show.Id;
    if (wanted.has(key)) series.set(show.Id,{key,show,slots:new Map(),seasons:new Set(),complete:true});
  }
  if (!series.size) return {};
  for (const row of sonarr.episodes) {
    const entry=series.get(row.SeriesId);
    if (!entry) continue;
    const season=row.SeasonNumber, episode=row.EpisodeNumber;
    if (!Number.isSafeInteger(season) || season<0 || !Number.isSafeInteger(episode) || episode<0) {
      entry.complete=false;
      continue;
    }
    entry.seasons.add(season);
    const slot=season+":"+episode, title=typeof row.Title==="string" ? row.Title.trim() : "";
    const prior=entry.slots.get(slot);
    if (!prior) entry.slots.set(slot,[season,episode,title]);
    else if (prior[2]==="") prior[2]=title;
    else if (title && prior[2]!==title) {
      prior[2]=null; // Conflicting names may belong to different editions of this episode.
      entry.complete=false;
    }
  }
  const catalog={};
  for (const entry of series.values()) {
    if (!entry.slots.size) continue;
    if (entry.show.Seasons!=null) {
      try {
        const declared=JSON.parse(entry.show.Seasons);
        if (!Array.isArray(declared) || declared.some(s=>{
          const n=s?.seasonNumber ?? s?.SeasonNumber;
          return !Number.isSafeInteger(n) || n<0 || (n>0 && !entry.seasons.has(n));
        })) entry.complete=false;
      } catch { entry.complete=false; }
    }
    const episodes=[...entry.slots.values()].sort((a,b)=>a[0]-b[0] || a[1]-b[1]);
    for (const row of episodes) if (row[2]===null) row[2]="";
    catalog[entry.key]={episodes,complete:entry.complete};
    if (regularEpisodes.has(entry.show.Id)) catalog[entry.key].regularEpisodes=regularEpisodes.get(entry.show.Id);
  }
  return catalog;
}

function offlineRequests(sources) {
  const seerr=sources.seerr;
  if(!seerr) return [];
  const sonarr=sources.sonarr, bySeries=new Map();
  for (const ep of sonarr?.episodes || []) {
    if (!bySeries.has(ep.SeriesId)) bySeries.set(ep.SeriesId,[]);
    bySeries.get(ep.SeriesId).push(ep);
  }
  function episodeFiles(seriesId,seasons) {
    const files=new Map(),missingEpisodes=[];
    for (const ep of bySeries.get(seriesId) || []) {
      if (seasons && !seasons.has(ep.SeasonNumber)) continue;
      const f=sonarr.files.get(ep.EpisodeFileId);
      if (!f) {
        if (Date.parse(ep.AirDateUtc)<Date.now()) missingEpisodes.push("S"+ep.SeasonNumber+"E"+ep.EpisodeNumber);
        continue;
      }
      const file=files.get(f.Id) || {id:"episode:"+f.Id,bytes:f.Size,episodes:[]};
      file.episodes.push([ep.SeasonNumber,ep.EpisodeNumber]); files.set(f.Id,file);
    }
    return {files:[...files.values()],missingEpisodes};
  }
  function added(entry) {
    const value=entry?.Added;
    if (!value) return null;
    const date=new Date(/^[0-9-]+ [0-9:.]+$/.test(value) ? value.replace(" ","T")+"Z" : value);
    return date.getTime()>=0 && date.getTime()<=Date.now() ? date.toISOString() : null;
  }
  function requestedDate(value) {
    // SQLite's CURRENT_TIMESTAMP and TypeORM's SQLite datetimes are UTC, with no offset.
    return typeof value==="string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)
      ? value.replace(" ","T")+"Z" : value;
  }
  function releaseYear(media,movie) {
    if (/^[1-9]\d{3}$/.test(String(media.year || ""))) return Number(media.year);
    const date=movie ? media.releaseDate || media.release_date : media.firstAirDate || media.first_air_date;
    return /^[1-9]\d{3}-\d{2}-\d{2}/.test(String(date || "")) ? Number(date.slice(0,4)) : null;
  }
  const requestedSeries=new Set();
  const rows=seerr.requests.map(r=>{
    const m=seerr.media.get(r.mediaId) || {}, movie=(r.type || m.mediaType)==="movie";
    const catalog=sources[movie ? "radarr" : "sonarr"], seasons=seerr.seasons.filter(s=>s.requestId===r.id).map(s=>s.seasonNumber);
    const serverId=(r.is4k ? m.serviceId4k : m.serviceId) ?? r.serverId;
    const compatible=catalog && (serverId == null || String(serverId)===catalog.instance);
    const seriesMatches=compatible && !movie ? catalog.series.filter(v=>m.tvdbId ? v.TvdbId===m.tvdbId : m.tmdbId && v.TmdbId===m.tmdbId) : [];
    const entry=compatible && (movie ? catalog.movies.find(v=>m.tmdbId && v.TmdbId===m.tmdbId) : seriesMatches.length===1 && seriesMatches[0]);
    let files=null, missingEpisodes=[];
    if(entry && movie) {
      const f=catalog.files.get(entry.MovieFileId);
      files=f ? [{id:"movie:"+f.Id,bytes:f.Size}] : entry.MovieFileId ? null : [];
    } else if(entry && seasons.length) {
      requestedSeries.add(r.requestedById+":"+entry.Id);
      ({files,missingEpisodes}=episodeFiles(entry.Id,new Set(seasons)));
    }
    const estimate=!movie && !r.createdAt && added(entry);
    return {id:r.id,requester:String(r.requestedById),title:entry?.Title || m.title || m.name || "TMDB "+(m.tmdbId || "unknown"),type:movie ? "Movie" : "TV series",year:entry?.Year || releaseYear(m,movie),
      librarySeriesKey:!movie && entry ? "sonarr:"+catalog.instance+":"+entry.Id : null,
      seasons,date:requestedDate(r.createdAt) || estimate || null,dateEstimated:!!estimate,is4k:Boolean(r.is4k),plexKey:String((r.is4k ? m.ratingKey4k : m.ratingKey) || ""),files,missingEpisodes,
      status:({1:"Pending",2:"Approved",3:"Declined",4:"Failed",5:"Completed"})[r.status] || "Unknown",
      note:files===null ? "Storage source or match unavailable" : "Matched from backup"};
  });
  const owners=new Map(), covered=new Set();
  for (const row of rows) for (const file of row.files || []) covered.add(row.requester+":"+file.id);
  for (const u of seerr.people) for (const name of u.names || [u.name,u.username].filter(Boolean)) {
    const ascii=name.normalize("NFKD").replace(/[^\x00-\x7F]/g,"").toLowerCase();
    for (const slug of [ascii.replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,""),ascii.replace(/[^a-z0-9]/g,"")])
      if (slug) owners.set(u.id+"-"+slug,String(u.id));
  }
  for (const series of sonarr?.series || []) {
    let ids;
    try { ids=JSON.parse(series.Tags || "[]"); } catch { continue; }
    if (!Array.isArray(ids)) continue;
    const seen=new Set();
    for (const id of ids) {
      const label=sonarr.tags?.get(Number(id))?.Label, owner=owners.get(label);
      if (!owner || seen.has(owner)) continue;
      seen.add(owner);
      const {files}=episodeFiles(series.Id);
      const extra=files.filter(f=>!covered.has(owner+":"+f.id));
      if (!extra.length && (files.length || requestedSeries.has(owner+":"+series.Id))) continue;
      for (const f of extra) covered.add(owner+":"+f.id);
      const date=added(series);
      rows.push({id:"sonarr:"+sonarr.instance+":"+series.Id+":"+owner,requester:owner,title:series.Title,type:"TV series",
        year:series.Year,librarySeriesKey:"sonarr:"+sonarr.instance+":"+series.Id,files:extra,seasons:[],seriesTag:label,plexKey:"",status:"Sonarr tag",note:"Files attributed by Sonarr tag",
        date,dateEstimated:!!date,is4k:false});
    }
  }
  return rows;
}
