// Online artwork is the only networked feature of the database importer. Source
// records, usernames and account identifiers are never handed to fetch().
globalThis.playbackArtwork = (() => {
  let enabled=true, session=new AbortController(), queued=0, nextLookup=0, progressTimer;
  const cache=new Map(), catalogs=new Map(), permits=[];
  const editions=new Map(), ambiguous=new Map(), historyClues=new Map(), alternateNames=new Map();
  let historySource;
  const titleKey=value=>String(value || "").normalize("NFKC").trim().toLowerCase().replace(/[’‘]/g,"'").replace(/\s+/g," ");
  const catalogName=value=>titleKey(value).replace(/[.!?…]+$/u,"").trimEnd();
  const episodeKey=value=>titleKey(value).replace(/\s*\(extended(?: cut)?\)$/,"").replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const maximumImageBytes=4*1024*1024;
  function notify() {
    if (progressTimer) return;
    progressTimer=setTimeout(()=>{progressTimer=null; document.dispatchEvent(new Event("artwork-progress"));},80);
  }
  function safeAddress(value,host,path) {
    try {
      const u=new URL(value);
      if (u.origin==="https://"+host && !u.username && !u.password && !u.hash && path.test(u.pathname)) return u;
    } catch { /* Missing or invalid poster. */ }
    return null;
  }
  function storedImage(value) {
    const movie=safeAddress(value,"image.tmdb.org",/^\/t\/p\/(?:original|w\d{2,4})\/[A-Za-z0-9_-]{3,180}\.(?:jpg|jpeg|png|webp)$/i);
    if (movie && !movie.search) return movie.href.replace(/\/t\/p\/[^/]+\//,"/t/p/w342/");
    const tv=safeAddress(value,"artworks.thetvdb.com",/^\/banners\/(?:v4\/series\/\d+\/posters|posters|series\/\d+\/posters)\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i);
    return tv && !tv.search ? tv.href : null;
  }
  function readCover(row) {
    // Project one public poster address and discard the database's Images JSON.
    const {Images,...entry}=row;
    if (typeof Images==="string") {
      try {
        const images=JSON.parse(Images);
        if (Array.isArray(images)) for (const item of images) {
          if (String(item?.coverType ?? item?.CoverType).toLowerCase()!=="poster") continue;
          const url=storedImage(item.remoteUrl || item.RemoteUrl || item.url || item.Url);
          if (url) { entry.poster=url; break; }
        }
      } catch { /* Optional catalog field. */ }
    }
    return entry;
  }
  function publicGuid(guid,type,parentGuid) {
    if (type==="episode" && typeof parentGuid==="string") {
      const series=/^(?:com\.plexapp\.agents\.)?(tvdb|imdb):\/\/(\d{1,10}|tt\d{5,12})(?:\?|$)/i.exec(parentGuid);
      if (series && (series[1].toLowerCase()==="imdb")===series[2].startsWith("tt")) return series[1].toLowerCase()+":"+series[2];
    }
    if (typeof guid!=="string") return "";
    // A TVDB episode GUID may encode its parent series followed by season/episode.
    const tv=type==="episode" && /^(?:com\.plexapp\.agents\.)?tvdb:\/\/(\d{1,10})\/\d+\/\d+(?:\?|$)/i.exec(guid);
    if (tv) return "tvdb:"+tv[1];
    if (type!=="movie") return "";
    const movie=/^(?:com\.plexapp\.agents\.)?(imdb|tmdb|themoviedb):\/\/(tt\d{5,12}|\d{1,10})(?:[/?]|$)/i.exec(guid);
    if (!movie || (movie[1].toLowerCase()==="imdb")!==movie[2].startsWith("tt")) return "";
    return (movie[2].startsWith("tt")?"imdb:":"tmdb:")+movie[2];
  }
  function setSources(sources) {
    session.abort(); session=new AbortController(); cache.clear(); catalogs.clear();
    for (const key of ambiguous.keys()) if (!editions.has(key)) ambiguous.delete(key);
    if (sources.tautulli!==historySource) {
      historySource=sources.tautulli; editions.clear(); ambiguous.clear(); historyClues.clear();
      for (const play of sources.tautulli?.plays || []) {
        if (play.type!=="episode" || !(play.season>0 && play.episode>0)) continue;
        const key=titleKey(play.group), slot=play.season+":"+play.episode;
        if (!historyClues.has(key)) historyClues.set(key,new Map());
        const slots=historyClues.get(key);
        const date=/^\d{4}-\d{2}-\d{2}$/.test(play.airDate) ? play.airDate : "";
        const name=episodeKey(play.episodeTitle);
        if (!slots.has(slot)) slots.set(slot,{names:new Set(),dates:new Set(),years:new Set()});
        const clue=slots.get(slot);
        if (name && !/^(?:pilot|episode|part|chapter|folge)(?:\s+[\divxlc]+)?$/i.test(name)) clue.names.add(name);
        if (date) clue.dates.add(date);
        if (/^\d{4}$/.test(play.year)) clue.years.add(String(play.year));
      }
    }
    for (const [type,rows] of [["movie",sources.radarr?.movies],["episode",sources.sonarr?.series]]) {
      for (const row of rows || []) {
        const key=type+":"+titleKey(type==="episode" ? seriesTitle(row.Title).name : row.Title);
        if (!catalogs.has(key)) catalogs.set(key,[]);
        catalogs.get(key).push(row);
      }
    }
    notify();
  }
  async function request(url,signal,image=false) {
    signal.throwIfAborted();
    // TVmaze's documented external-ID endpoint returns a redirect to its own show resource.
    const idLookup=url.startsWith("https://api.tvmaze.com/lookup/shows?");
    const response=await fetch(url,{credentials:"omit",referrerPolicy:"no-referrer",redirect:idLookup?"follow":"error",signal});
    if (!response.ok) throw Error("Artwork source unavailable");
    if (idLookup && !safeAddress(response.url,"api.tvmaze.com",/^\/shows\/\d+$/)) throw Error("Unknown series lookup response");
    if (!image) return response.json();
    if (!/^image\/(jpeg|png|webp)(?:;|$)/i.test(response.headers.get("Content-Type") || "") ||
        Number(response.headers.get("Content-Length"))>maximumImageBytes) return null;
    const blob=await response.blob();
    if (!blob.size || blob.size>maximumImageBytes) return null;
    // Re-encode a small raster for offline use; strip image metadata and never
    // embed remote URLs, vector markup, or full resolution originals.
    const data=await new Promise((resolve,reject)=>{
      const file=new FileReader(); file.onload=()=>resolve(file.result); file.onerror=reject; file.readAsDataURL(blob);
    });
    const img=new Image(); img.src=data; await img.decode();
    signal.throwIfAborted();
    if (!img.width || !img.height || img.width*img.height>24000000) return null;
    const ratio=Math.min(1,320/img.width,480/img.height);
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(img.width*ratio)); canvas.height=Math.max(1,Math.round(img.height*ratio));
    canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL("image/jpeg",.82);
  }
  function seriesTitle(title) {
    // These are cuts of a series. Preserve its display title and only use the base for artwork.
    const raw=String(title || "").replace(/(?:\s+[-–—:]\s*|\s+\()(?:superfan episodes|extended (?:cut|episodes))\)?$/i,"");
    const match=/\s+\((US|USA|UK|GB|AU|CA|\d{4})\)$/i.exec(raw);
    const tag=match?.[1].toUpperCase() || "";
    return {name:match ? raw.slice(0,match.index) : raw,year:/^\d{4}$/.test(tag) ? tag : "",
      country:tag==="USA" ? "US" : tag==="UK" ? "GB" : /^[A-Z]{2}$/.test(tag) ? tag : ""};
  }
  function tvImage(show) {
    const image=safeAddress(show.image?.medium,"static.tvmaze.com",/^\/uploads\/images\/medium_portrait\/\d+\/\d+\.jpg$/);
    if (!image || image.search || !Number.isSafeInteger(show.id)) return null;
    return {url:image.href,credit:"TVmaze",source:"https://www.tvmaze.com/shows/"+show.id};
  }
  function tvCountry(show) { return show.network?.country?.code || show.webChannel?.country?.code || ""; }
  async function matchesAlternateName(show,name,signal) {
    if (!alternateNames.has(show.id)) {
      const aliases=await request("https://api.tvmaze.com/shows/"+show.id+"/akas",signal);
      if (!Array.isArray(aliases)) return false;
      // An AKA's country identifies where that *name* is used. The show's own
      // country, checked separately, distinguishes different regional editions.
      alternateNames.set(show.id,new Set(aliases.filter(alias=>typeof alias?.name==="string").map(alias=>catalogName(alias.name))));
    }
    return alternateNames.get(show.id).has(name);
  }
  async function distinguishEditions(shows,clues,signal) {
    if (!clues || !shows.length) return null;
    const first=clues.get("1:1");
    if (first) {
      // Compare the date/year of the series pilot only. Later episodes often have a different year.
      const premiered=shows.filter(s=>first.dates.has(s.premiered) ||
        (!first.dates.size && first.years.size===1 && first.years.has(s.premiered?.slice(0,4))));
      if (premiered.length===1 && shows.every(s=>s.premiered)) return premiered[0];
    }
    if (![...clues.values()].some(v=>v.names.size || v.dates.size)) return null;
    // Fetch public catalogs by public show ID. All comparisons to watched episode slots stay local.
    let winner=null;
    for (const show of shows) {
      const episodes=await request("https://api.tvmaze.com/shows/"+show.id+"/episodes",signal);
      if (!Array.isArray(episodes) || !episodes.length) return null;
      let matches=0;
      for (const episode of episodes) {
        const evidence=clues.get(episode.season+":"+episode.number);
        if (evidence && (evidence.dates.has(episode.airdate) || evidence.names.has(episodeKey(episode.name)))) matches++;
      }
      if (matches) {
        if (winner) return null;
        winner=show;
      }
    }
    return winner;
  }
  async function tvPoster(item,ref,signal) {
    const key=keyFor(item);
    const {name,year,country}=seriesTitle(item.title);
    const publicKey=/^tvdb:\d{1,10}$/.test(ref.id) ? "thetvdb" : /^imdb:tt\d{5,12}$/.test(ref.id) ? "imdb" : "";
    const id=ref.id?.split(":")[1];
    if (publicKey) {
      try {
        const found=await request("https://api.tvmaze.com/lookup/shows?"+new URLSearchParams({[publicKey]:id}),signal);
        if (String(found.externals?.[publicKey])===id && tvImage(found)) return tvImage(found);
      } catch { signal.throwIfAborted(); }
    }
    const rows=await request("https://api.tvmaze.com/search/shows?"+new URLSearchParams({q:name}),signal);
    const shows=rows.map(row=>row.show).filter(show=>Number.isSafeInteger(show?.id));
    if (publicKey) {
      const exact=shows.filter(show=>String(show.externals?.[publicKey])===id);
      if (exact.length===1) return tvImage(exact[0]);
    }
    const eligible=shows.filter(show=>(!(ref.year || year) || show.premiered?.slice(0,4)===(ref.year || year)) &&
      (!country || tvCountry(show)===country) &&
      (!publicKey || !show.externals?.[publicKey]));
    const matchName=catalogName(name);
    if (!matchName) return null;
    const candidates=eligible.filter(show=>catalogName(show.name)===matchName);
    if (!candidates.length) {
      // Search indexes alternate names but only returns canonical names. Check
      // the actual aliases of the leading results before accepting a fuzzy hit.
      for (const show of eligible.slice(0,5)) {
        try {
          if (await matchesAlternateName(show,matchName,signal)) candidates.push(show);
        } catch { signal.throwIfAborted(); }
      }
    }
    if (candidates.length===1 && (!publicKey || year || ref.year)) return tvImage(candidates[0]);
    if (!candidates.length) return null;
    let chosen;
    try {
      chosen=await distinguishEditions(candidates,historyClues.get(titleKey(item.title)),signal);
    } catch { signal.throwIfAborted(); }
    if (chosen) return tvImage(chosen);
    const options=candidates.filter(tvImage);
    if (options.length) { ambiguous.set(key,{item,options}); notify(); }
    return null;
  }
  async function moviePoster(title,ref,signal) {
    let namedById="";
    if (/^(?:imdb:tt\d{5,12}|tmdb:\d{1,10})$/.test(ref.id)) {
      const [kind,id]=ref.id.split(":");
      const property=kind==="imdb" ? "P345" : "P4947";
      const query='SELECT DISTINCT ?title WHERE { ?item wdt:'+property+' "'+id+'" . ?page schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?title. } LIMIT 2';
      try {
        const data=await request("https://query.wikidata.org/sparql?"+new URLSearchParams({query,format:"json"}),signal);
        const results=data.results?.bindings;
        if (results?.length===1) namedById=results[0].title?.value || "";
      } catch { signal.throwIfAborted(); }
    }
    const label=title.replace(/\s+\((\d{4})\)$/,"");
    const year=String(ref.year || /\((\d{4})\)$/.exec(title)?.[1] || "");
    const titles=namedById || [label,label+" (film)",...(year ? [label+" ("+year+" film)"] : [])].join("|");
    const params=new URLSearchParams({action:"query",titles,redirects:"1",prop:"pageimages|pageterms",wbptterms:"description",piprop:"thumbnail|name",pithumbsize:"320",pilicense:"any",formatversion:"2",format:"json",origin:"*"});
    const data=await request("https://en.wikipedia.org/w/api.php?"+params,signal);
    const pages=(data.query?.pages || []).filter(page=>{
      const desc=page.terms?.description?.[0] || "";
      if (!/\bfilm\b/i.test(desc) || /film (?:series|franchise|studio|soundtrack)/i.test(desc)) return false;
      if (year && !namedById && !new RegExp("\\b"+year+"\\b").test(desc)) return false;
      return !!namedById || titleKey(page.title.replace(/\s+\((?:\d{4} )?(?:[^()]+ )?film\)$/i,""))===titleKey(label);
    });
    if (pages.length!==1) return null;
    const page=pages[0],thumb=page.thumbnail;
    if (!thumb || thumb.width/ thumb.height<.48 || thumb.width/thumb.height>.85 ||
        /(?:logo|headshot|portrait|actor|director)/i.test(page.pageimage || "")) return null;
    const url=safeAddress(thumb.source,"upload.wikimedia.org",/^\/wikipedia\/(?:commons|en)\//);
    if (!url || !page.pageimage || (!namedById && !/(?:poster|theatrical|release|film)/i.test(page.pageimage) &&
        !titleKey(page.pageimage.replace(/_/g," ")).includes(titleKey(label)))) return null;
    url.search="";
    return {url:url.href,credit:"Wikipedia",source:"https://en.wikipedia.org/wiki/File:"+encodeURIComponent(page.pageimage)};
  }
  async function resolveImage(item,signal) {
    const {type,title}=item;
    if (title.length>180 || /[@|\u0000-\u001f]|:\/\//.test(title)) return null;
    const edition=editions.get(keyFor(item));
    if (edition) {
      const found=tvImage(edition),data=await request(found.url,signal,true);
      return data ? {data,credit:found.credit,source:found.source} : null;
    }
    const series=type==="episode" ? seriesTitle(title) : null;
    const entries=catalogs.get(type+":"+titleKey(series?.name || title)) || [];
    const knownYear=item.year || series?.year;
    const matching=entries.filter(row=>(!knownYear || !row.Year || String(row.Year)===knownYear) &&
      (!item.id?.startsWith("tvdb:") || !row.TvdbId || String(row.TvdbId)===item.id.slice(5)) &&
      (!item.id?.startsWith("tmdb:") || !row.TmdbId || String(row.TmdbId)===item.id.slice(5)));
    // A matching base title alone cannot identify a different cut or a qualified series.
    const safe=matching.filter(row=>titleKey(row.Title)===titleKey(title) || knownYear && String(row.Year)===knownYear ||
      item.id?.startsWith("tvdb:") && String(row.TvdbId)===item.id.slice(5));
    const entry=safe.length===1 ? safe[0] : null;
    const id=item.id || (entry && (type==="episode" ? "tvdb:"+entry.TvdbId : "tmdb:"+entry.TmdbId));
    const candidateYear=String(item.year || entry?.Year || "");
    const ref={id,year:/^\d{4}$/.test(candidateYear) ? candidateYear : ""};
    if (entry?.poster) {
      try {
        const data=await request(entry.poster,signal,true);
        if (data) return {data,credit:type==="movie"?"TMDB":"TheTVDB",source:entry.poster};
      } catch { signal.throwIfAborted(); }
    }
    const found=type==="episode" ? await tvPoster(item,ref,signal) : await moviePoster(title,ref,signal);
    if (!found) return null;
    const data=await request(found.url,signal,true);
    return data ? {data,credit:found.credit,source:found.source} : null;
  }
  const keyFor=item=>JSON.stringify([item.type,item.title,item.year || "",item.id || ""]);
  const visibleKey=item=>JSON.stringify([item.type,item.title]);
  function storedShow(show) {
    if (!(show?.id>0) || typeof show.name!=="string") return null;
    const poster=tvImage(show);
    if (!poster) return null;
    const channel=show.network?.name || show.webChannel?.name;
    const country=tvCountry(show);
    return {id:show.id,name:show.name.slice(0,200),premiered:/^\d{4}-\d\d-\d\d$/.test(show.premiered) ? show.premiered : "",
      network:{name:typeof channel==="string"?channel.slice(0,100):"",country:{code:/^[A-Z]{2}$/.test(country)?country:""}},
      image:{medium:poster.url}};
  }
  function getChoices() {
    const choices=[];
    for (const [key,show] of editions) {
      const match=ambiguous.get(key);
      if (match) choices.push({title:match.item.title,year:match.item.year || "",id:match.item.id || "",
        selected:show.id,options:match.options.map(storedShow).filter(Boolean)});
    }
    return choices;
  }
  function cleanChoices(choices) {
    const safe=[];
    if (!Array.isArray(choices)) return safe;
    for (const row of choices) {
      if (typeof row?.title!=="string" || !row.title || row.title.length>180 || /[@|\u0000-\u001f]|:\/\//.test(row.title) || !Array.isArray(row.options)) continue;
      const item={type:"episode",title:row.title,year:/^\d{4}$/.test(row.year)?String(row.year):"",
        id:/^(?:tvdb:\d{1,10}|imdb:tt\d{5,12})$/.test(row.id)?row.id:""};
      const options=row.options.slice(0,10).map(storedShow).filter(Boolean);
      const selected=options.find(show=>show.id===row.selected);
      if (!selected) continue;
      safe.push({title:item.title,year:item.year,id:item.id,selected:selected.id,options});
    }
    return safe;
  }
  function restoreChoices(choices) {
    for (const {title,year,id,selected,options} of cleanChoices(choices)) {
      const item={type:"episode",title,year,id},key=keyFor(item);
      editions.set(key,options.find(show=>show.id===selected));
      ambiguous.set(key,{item,options});
      cache.delete(key);
    }
    notify();
  }
  function lookup(item) {
    if (!enabled) return Promise.resolve(null);
    const key=keyFor(item);
    if (cache.has(key)) return cache.get(key).promise;
    const generation=session;
    const record={status:"pending",visibleKey:visibleKey(item)};
    cache.set(key,record);
    record.promise=(async()=>{
      if (queued>=2) await new Promise(resolve=>permits.push(resolve));
      else queued++;
      try {
        if (generation.signal.aborted) return null;
        const wait=Math.max(0,nextLookup-Date.now());
        nextLookup=Date.now()+wait+550;
        if (wait) await new Promise(resolve=>setTimeout(resolve,wait));
        if (generation.signal.aborted) return null;
        // Include a per-title deadline so a slow image host cannot stall an export.
        const requestController=new AbortController(), cancel=()=>requestController.abort();
        generation.signal.addEventListener("abort",cancel,{once:true});
        const timer=setTimeout(cancel,12000);
        try {
          record.result=await resolveImage(item,requestController.signal);
          record.status=record.result?"matched":"unmatched";
          return record.result;
        } finally { clearTimeout(timer); generation.signal.removeEventListener("abort",cancel); }
      } catch { record.status="unmatched"; return null; }
      finally { const next=permits.shift(); if (next) next(); else queued--; notify(); }
    })();
    notify();
    return record.promise;
  }
  function summary(plays) {
    const keys=new Set((plays || []).filter(p=>p.seconds>0 && ["episode","movie"].includes(p.type)).map(p=>visibleKey({type:p.type,title:p.group || p.title})));
    const matched=new Set(), checked=new Set(), pending=new Set();
    for (const record of cache.values()) {
      if (!keys.has(record.visibleKey)) continue;
      if (record.status==="matched") matched.add(record.visibleKey);
      if (record.status==="pending") pending.add(record.visibleKey);
      else checked.add(record.visibleKey);
    }
    return {total:keys.size,matched:matched.size,checked:checked.size,pending:pending.size};
  }
  function setEnabled(value) {
    if (enabled===!!value) return;
    enabled=!!value;
    session.abort(); session=new AbortController(); cache.clear();
    document.getElementById("recap-posters")?.remove();
    if (typeof dataset!=="undefined" && dataset && !samplePage) loadComparison(dataset);
    notify();
  }
  function renderChoices() {
    const mount=document.getElementById("backup-artwork-matches");
    if (!mount) return;
    mount.hidden=!enabled || !ambiguous.size;
    if (mount.hidden) { mount.replaceChildren(); return; }
    // Preserve focus and an open native picker when unrelated lookups finish.
    const revision=JSON.stringify([...ambiguous].map(([key])=>[key,editions.get(key)?.id]));
    if (mount.dataset.revision===revision && mount.children.length) return;
    mount.dataset.revision=revision;
    const details=document.createElement("details"), heading=document.createElement("summary");
    details.open=mount.firstElementChild?.open || false;
    heading.textContent="Review poster matches ("+ambiguous.size+")";
    details.append(heading);
    for (const [key,{item,options}] of ambiguous) {
      const label=document.createElement("label"), select=document.createElement("select");
      label.append(item.title);
      select.add(new Option("Use title card",""));
      for (const show of options) {
        const name=[show.name,show.premiered?.slice(0,4),tvCountry(show),show.network?.name || show.webChannel?.name].filter(Boolean).join(" · ");
        select.add(new Option(name,String(show.id)));
      }
      select.value=String(editions.get(key)?.id || "");
      select.addEventListener("change",()=>{
        const selected=options.find(show=>String(show.id)===select.value);
        if (selected) editions.set(key,selected); else editions.delete(key);
        document.dispatchEvent(new Event("artwork-choice-changed"));
        cache.delete(key);
        if (typeof dataset!=="undefined" && dataset) loadComparison(dataset);
        notify();
      });
      label.append(select); details.append(label);
    }
    mount.replaceChildren(details);
  }
  document.addEventListener("artwork-progress",renderChoices);
  return {get enabled(){return enabled;},publicGuid,readCover,setSources,lookup,summary,setEnabled,renderChoices,getChoices,restoreChoices,cleanChoices,storedImage};
})();
