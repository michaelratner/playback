// Carry the bundled icon into generated files, including copies saved by a recipient.
export function playbackTabIcon() {
  const href = globalThis.document?.getElementById("playback-favicon")?.getAttribute("href") || "";
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(href)) return '<link rel="icon" href="data:,">';
  return '<link id="playback-favicon" rel="icon" type="image/png" href="' + href + '">';
}

// Home Screen entries identify a locally saved link. Manifests contain no private fragments.
export function recapHomeScreen() {
  const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)").matches;
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const mobile = ios || /Android/i.test(navigator.userAgent);
  const slot = document.getElementById("recap-install");
  const enabled = slot && mobile && !standalone && window.top === window && isSecureContext && /^https?:$/.test(location.protocol);
  let nativePrompt, manifest, generation = 0;
  if (enabled) window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    nativePrompt = event;
  });
  function reset() {
    generation++;
    nativePrompt = null;
    manifest?.remove();
    manifest = null;
    slot?.replaceChildren();
  }
  function appId() {
    return new URL(location.href).searchParams.get("playback-app") || "";
  }
  function storedKey(id) {
    return "playback-installed:" + location.pathname + ":" + id;
  }
  function savedFragment() {
    const id = appId();
    if (/^[a-f0-9]{32}$/.test(id)) {
      try { return localStorage.getItem(storedKey(id)) || ""; } catch {}
    }
    return "";
  }
  async function identity(fragment) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fragment));
    return Array.from(new Uint8Array(hash, 0, 16), b => b.toString(16).padStart(2,"0")).join("");
  }
  // Some Home Screen implementations omit fragments and isolate browser storage.
  // On those devices the owner can restore only the exact link this icon was created for.
  function recover() {
    const id = appId();
    if (!slot || !/^[a-f0-9]{32}$/.test(id)) return;
    const input = document.createElement("input"), open = document.createElement("button");
    input.type = "password";
    input.placeholder = "Paste your original recap link";
    input.setAttribute("aria-label",input.placeholder);
    input.autocomplete = "off";
    open.type = "button";
    open.textContent = "Open my recap";
    open.onclick = async () => {
      try {
        const url = new URL(input.value.trim());
        if (url.origin !== location.origin || url.pathname !== location.pathname || !url.hash || await identity(url.hash) !== id) throw Error();
        try { localStorage.setItem(storedKey(id),url.hash); } catch {}
        location.hash = url.hash;
      } catch {
        input.setCustomValidity("Paste the complete original link for this recap.");
        input.reportValidity();
      }
    };
    input.oninput = () => input.setCustomValidity("");
    slot.replaceChildren(input,open);
  }
  async function offer(fragment) {
    if (!enabled || (!location.hash && appId())) return false;
    const launch = new URL(location.href);
    // A signed hosting URL may carry credentials in its query. Do not hand those to an installer.
    launch.searchParams.delete("playback-app");
    if (fragment.startsWith("#s1.")) launch.searchParams.delete("viewer");
    if (launch.username || launch.password || launch.search) return false;
    const current = generation;
    const id = await identity(fragment);
    if (current !== generation) return false;
    launch.searchParams.set("playback-app",id);
    launch.hash = "";
    const logo = document.getElementById("playback-favicon")?.href;
    const icons = [];
    for (const size of [192,512]) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.scale(size/64,size/64);
      ctx.fillStyle = "#bca8ff";
      ctx.fillRect(0,0,64,64);
      ctx.fillStyle = "#201637";
      ctx.beginPath(); ctx.moveTo(24,17); ctx.lineTo(47,32); ctx.lineTo(24,47); ctx.closePath(); ctx.fill();
      icons.push({src:canvas.toDataURL(),sizes:size+"x"+size,type:"image/png"});
    }
    const name = "Playback recap";
    const data = {id:launch.href,name,short_name:name,start_url:launch.href,
      scope:new URL(".",launch).href,display:"standalone",background_color:"#15121b",theme_color:"#15121b",icons};
    manifest = document.createElement("link");
    manifest.rel = "manifest";
    manifest.href = "data:application/manifest+json;charset=utf-8," + encodeURIComponent(JSON.stringify(data));
    document.head.append(manifest);
    if (logo && !document.querySelector('link[rel="apple-touch-icon"]')) {
      const icon = document.createElement("link");
      icon.rel = "apple-touch-icon";
      icon.href = icons[0]?.src || logo;
      document.head.append(icon);
    }
    document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content",name);
    const add = document.createElement("button"), help = document.createElement("p");
    add.type = "button";
    add.textContent = "Add to Home Screen";
    help.setAttribute("role","status");
    help.textContent = "Save your private link on this device to watch fullscreen.";
    add.onclick = async () => {
      // Keep the current tab usable if its storage is disabled or cleared.
      const stateKey = fragment.startsWith("#s1.") ? "playbackStoryFragment" : "playbackRecapKey";
      history.replaceState({...history.state,[stateKey]:fragment},"",ios ? launch.href + fragment : launch.href);
      try { localStorage.setItem(storedKey(id),fragment); } catch {}
      const pending = nativePrompt;
      nativePrompt = null;
      if (pending) {
        try {
          await pending.prompt();
          const result = await pending.userChoice;
          if (result.outcome === "accepted") {
            add.hidden = true;
            help.textContent = "Your recap is ready to watch.";
            return;
          }
        } catch {}
      }
      help.textContent = ios
        ? "In Safari, tap Share, then Add to Home Screen. Turn on Open as Web App if shown, then tap Add."
        : "Open your browser menu and choose Install app or Add to Home screen.";
    };
    slot.replaceChildren(add,help);
    return true;
  }
  return {offer,reset,savedFragment,recover};
}

// Only the selected story's display fields may enter a link. Never serialize an admin dataset.
const storyLinkMaxLength = 8192;
const storyLinkMaxBytes = 24 * 1024;

function storyText(value) {
  if (typeof value !== "string" || value.length > 1024) throw new Error("Invalid story text.");
  return value.replace(/[^\s,;()<>"@]*@[^\s,;()<>"@]+/gu, "Viewer");
}

function storyFields(slides, format) {
  if (!["wrapped","replay"].includes(format) || !Array.isArray(slides) || !slides.length || slides.length > 32)
    throw new Error("Choose a report with at least one highlight.");
  const display = slides.map(slide => {
    if (!Array.isArray(slide) || slide.length < 3) throw new Error("Invalid story slide.");
    const fields = slide.slice(0,3).map(storyText);
    const meta = slide[3];
    if (meta?.kind === "intro" || meta?.kind === "number") fields.push({kind:meta.kind});
    if (meta?.kind === "ranked") {
      if (!Array.isArray(meta.titles) || meta.titles.length > 5) throw new Error("Invalid story ranking.");
      const titles = meta.titles.map(row => {
        if (!Array.isArray(row)) throw new Error("Invalid story title.");
        return [storyText(row[0]),storyText(row[1])];
      });
      fields.push({kind:"ranked",titles});
    }
    if (meta?.kind === "share") {
      const c = meta.card;
      if (!c || typeof c.showTitles !== "boolean") throw new Error("Invalid share card.");
      const titles = items => {
        if (!c.showTitles) return [];
        if (!Array.isArray(items) || items.length > 5) throw new Error("Invalid share card ranking.");
        return items.map(item => ({title:storyText(item?.title)}));
      };
      fields.push({kind:"share",card:{
        user:storyText(c.user),brand:storyText(c.brand),period:storyText(c.period),format,
        watchTime:c.watchTime == null ? null : storyText(c.watchTime),showTitles:c.showTitles,
        shows:titles(c.shows),movies:titles(c.movies)
      }});
    }
    return fields;
  });
  return {format,slides:display};
}

function storyBase64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
}

function storyBytes(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error("Invalid story link.");
  const bytes = Uint8Array.from(atob(text.replaceAll("-","+").replaceAll("_","/")), c=>c.charCodeAt(0));
  if (storyBase64(bytes) !== text) throw new Error("Invalid story link.");
  return bytes;
}

async function expandStory(bytes) {
  if (!globalThis.DecompressionStream) throw new Error("Open this link in a browser with gzip support.");
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > storyLinkMaxBytes) {
      await reader.cancel();
      throw new Error("Story is too large.");
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

function storyViewerAddress(viewerUrl) {
  const url = new URL(viewerUrl);
  const loopback = url.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.search)
    throw new Error("Use an HTTPS story viewer address.");
  url.hash = "";
  return url;
}

export async function createStoryLink(viewerUrl, slides, format) {
  if (!globalThis.crypto?.subtle)
    throw new Error("Open Playback over HTTPS, from localhost on the host Mac, or from the downloaded offline edition to create an encrypted link.");
  const url = storyViewerAddress(viewerUrl);
  const json = new TextEncoder().encode(JSON.stringify(storyFields(slides,format)));
  const tooLarge = "This story is too large for a message link. Reduce the included highlights or download the viewer webpage.";
  if (json.length > storyLinkMaxBytes) throw new Error(tooLarge);
  let body = json, codec = 0;
  if (globalThis.CompressionStream) {
    const zipped = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
    const compressed = new Uint8Array(await new Response(zipped).arrayBuffer());
    if (compressed.length < json.length) { body = compressed; codec = 1; }
  }
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw",keyBytes,"AES-GCM",false,["encrypt"]);
  const plaintext = new Uint8Array(body.length+1);
  plaintext[0] = codec;
  plaintext.set(body,1);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,plaintext));
  url.hash = ["s1",storyBase64(keyBytes),storyBase64(iv),storyBase64(sealed)].join(".");
  if (url.href.length > storyLinkMaxLength) throw new Error(tooLarge);
  return url.href;
}

// HTTP LAN pages can download this local composer and let file:// use native Web Crypto.
export function localStoryLinkMaker(viewerUrl, slides, format) {
  const address = storyViewerAddress(viewerUrl).href;
  const story = storyFields(slides,format);
  const source = JSON.stringify({address,story}).replace(/[<>&\u2028\u2029]/g,
    ch=>"\\u"+ch.charCodeAt(0).toString(16).padStart(4,"0"));
  if (new TextEncoder().encode(JSON.stringify(story)).length > storyLinkMaxBytes)
    throw new Error("This story is too large for a message link. Reduce the included highlights or download the viewer webpage.");
  const nonce = storyBase64(crypto.getRandomValues(new Uint8Array(18)));
  const dependencies = [storyText,storyFields,storyBase64,storyViewerAddress,createStoryLink];
  const script = `"use strict";
    const storyLinkMaxLength=${storyLinkMaxLength},storyLinkMaxBytes=${storyLinkMaxBytes};
    ${dependencies.map(fn=>fn.toString()).join("\n")}
    const {address,story}=${source};
    const field=document.getElementById("link"), copy=document.getElementById("copy"), statusText=document.getElementById("status");
    createStoryLink(address,story.slides,story.format).then(link=>{
      field.value=link;
      document.getElementById("result").hidden=false;
      statusText.textContent="Your link is ready. Anyone with the complete link can open or forward this story.";
    }).catch(error=>{statusText.textContent=error.message});
    copy.addEventListener("click",async()=>{
      try {
        await navigator.clipboard.writeText(field.value);
        statusText.textContent="Story link copied.";
      } catch {
        field.focus();field.select();field.setSelectionRange(0,field.value.length);
        statusText.textContent="The complete link is selected. Use Copy to put it on your clipboard.";
      }
    });`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
${playbackTabIcon()}
<title>Playback · Create story link</title><style>
*{box-sizing:border-box}body{background:#141218;color:#faf7f5;font:1rem/1.5 system-ui,sans-serif;margin:auto;padding:clamp(1rem,5vw,4rem);max-width:44rem}
h1{line-height:1.1}label{display:block}textarea{margin:.5rem 0;width:100%;height:7rem;padding:.7rem;border:1px solid #79727f;background:#211e28;color:white;border-radius:.5rem;font:inherit}
button{border:0;border-radius:3rem;background:#d8ff72;color:#19171b;font:700 1rem/1.2 system-ui,sans-serif;padding:.8rem 1.2rem;cursor:pointer}
</style></head><body><main><h1>Create story link</h1><p>This file contains the selected story. Keep the file on your device.</p>
<p id="status" role="status">Preparing the link locally…</p><div id="result" hidden>
<label for="link">Story link</label><textarea id="link" readonly spellcheck="false"></textarea><button type="button" id="copy">Copy link</button></div>
<noscript>Open this file in a browser with JavaScript enabled.</noscript></main>
<script nonce="${nonce}">${script}</scr${"ipt"}></body></html>`;
}

export async function readStoryLink(fragment) {
  if (!globalThis.crypto?.subtle) throw new Error("Open the story viewer over HTTPS to read this link.");
  const invalid = "This story link is incomplete or damaged. Ask the sender for the entire link.";
  if (typeof fragment !== "string" || fragment.length > storyLinkMaxLength) throw new Error(invalid);
  const parts = fragment.replace(/^#/,"").split(".");
  if (parts.length !== 4 || parts[0] !== "s1" || parts[1].length !== 43 || parts[2].length !== 16) throw new Error(invalid);
  try {
    const key = await crypto.subtle.importKey("raw",storyBytes(parts[1]),"AES-GCM",false,["decrypt"]);
    const data = await crypto.subtle.decrypt({name:"AES-GCM",iv:storyBytes(parts[2])},key,storyBytes(parts[3]));
    const bytes = new Uint8Array(data);
    if (!bytes.length || bytes[0] > 1) throw new Error(invalid);
    const json = bytes[0] === 1 ? await expandStory(bytes.subarray(1)) : bytes.subarray(1);
    const parsed = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(json));
    return storyFields(parsed.slides,parsed.format);
  } catch { throw new Error(invalid); }
}
