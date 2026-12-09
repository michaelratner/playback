import {playbackTabIcon,recapHomeScreen} from "./story-link.js";

// Keep large recap files out of the URL. Only the per-file key goes in the fragment.
function recapBase64(bytes) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  const parts = [];
  // Each full chunk ends on a three-byte boundary, so only the last can have padding.
  for (let offset = 0; offset < bytes.length; offset += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576))));
  }
  return parts.join("");
}

function openHostedRecap() {
  const status = document.getElementById("unlock-status");
  const sealed = document.getElementById("sealed-recap");
  const install = recapHomeScreen();
  const watch = document.getElementById("watch-recap");
  const pdf = document.getElementById("save-recap-pdf");
  const actions = document.getElementById("recap-actions");
  const title = document.getElementById("recap-heading");
  let version = 0;
  function bytes(base64) {
    if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(base64);
    const decoded = atob(base64);
    const result = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) result[i] = decoded.charCodeAt(i);
    return result;
  }
  async function unlock() {
    const current = ++version;
    const requestedHash = location.hash;
    install.reset();
    actions.hidden = true;
    watch.onclick = pdf.onclick = null;
    title.textContent = "Your recap";
    // A reload of this same history entry can reuse its key. A fresh visit to
    // the bare file has no such state and stays locked.
    const fragment = requestedHash || install.savedFragment() || history.state?.playbackRecapKey || "";
    const match = /^#recap-v1\.([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/.exec(fragment);
    if (!match) {
      status.textContent = "Open the complete link from the person who shared this recap.";
      install.recover();
      return;
    }
    if (!globalThis.crypto?.subtle) {
      status.textContent = "Open the HTTPS link in your browser to unlock this recap.";
      return;
    }
    status.textContent = "Opening your recap on this device…";
    try {
      const raw = bytes(match[1].replaceAll("-", "+").replaceAll("_", "/") + "=");
      const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
      const decrypted = await crypto.subtle.decrypt(
        {name:"AES-GCM", iv:bytes(sealed.dataset.iv)}, key, bytes(sealed.textContent)
      );
      if (current !== version) return;
      const html = new TextDecoder("utf-8", {fatal:true}).decode(decrypted);
      function openReport(action) {
        if (current !== version) return;
        install.reset();
        // Native PDF headers can include the address. Remove the key before rendering.
        history.replaceState({playbackRecapKey:fragment,playbackRecapAction:action}, "", location.href.split("#")[0]);
        document.open();
        document.write(html);
        document.close();
        window.addEventListener("hashchange", () => location.reload());
      }
      // Read the cover name only after unlock. The encrypted file stays anonymous.
      const titleTag = /<title>[^<]*<\/title>/i.exec(html);
      if (titleTag) title.textContent = new DOMParser().parseFromString(titleTag[0],"text/html").title || "Your recap";
      status.textContent = "Choose a timeframe to play, or save the shared report as a PDF.";
      watch.onclick = () => openReport("play");
      pdf.onclick = () => openReport("print");
      actions.hidden = false;
      install.offer(fragment).catch(() => {});
    } catch {
      if (location.hash === requestedHash) status.textContent = "This link could not unlock the recap. Ask the sender for the complete link.";
    }
  }
  window.addEventListener("hashchange", unlock);
  unlock();
}

export async function createHostedRecap(html) {
  if (!globalThis.crypto?.subtle) throw new Error("Open the offline edition or use HTTPS to prepare a hosted recap.");
  // Allow the original viewer's single inline script after replacing this document.
  const viewerNonce = /<script nonce="([a-f0-9]{32})">/.exec(html)?.[1];
  if (!viewerNonce) throw new Error("Could not prepare the interactive viewer for hosting.");
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM", iv}, key, new TextEncoder().encode(html));
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join("");
  const fragment = "#recap-v1." + recapBase64(secret).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${viewerNonce}'; style-src 'unsafe-inline'; manifest-src data:; img-src data:; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">${playbackTabIcon()}
<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Playback recap">
<title>Private recap · Playback</title><style>
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:1.25rem;background:#15121b;color:#faf7f5;font:1rem/1.5 system-ui,sans-serif}
main{width:min(100%,32rem);padding:clamp(1.5rem,6vw,3rem);background:radial-gradient(ellipse at 100% 0%,#49335e,#211a29 68%);border:1px solid #4e455b;border-radius:1.4rem}
h1{margin:0 0 .65rem;font-size:clamp(2rem,6vw,3rem);line-height:1.05;letter-spacing:-.045em;overflow-wrap:anywhere}p{margin:.25rem 0;color:#dfd6e6}
button,input{font:inherit;border-radius:2rem;padding:.7rem 1.2rem;min-height:44px}button{background:#322c3e;color:white;border:1px solid #796c89;cursor:pointer}button:focus-visible{outline:3px solid white;outline-offset:3px}
#recap-actions{display:flex;flex-wrap:wrap;gap:.6rem;margin-top:1.5rem}#watch-recap{background:#daff7c;color:#212214;border:0;font-weight:720;padding-inline:1.65rem}#watch-recap span{margin-right:.45rem}
#recap-install:not(:empty){margin-top:1.35rem;border-top:1px solid #54465d;padding-top:.75rem}#recap-install button{background:transparent;border:0;text-decoration:underline;text-underline-offset:.2em;padding-inline:0;color:#e3d8f4}#recap-install p{margin-top:.15rem;font-size:.875rem}
</style></head><body><main><h1 id="recap-heading">Your recap</h1>
<p role="status" id="unlock-status">Open the complete link from the person who shared this recap.</p>
<div id="recap-actions" hidden><button type="button" id="watch-recap"><span aria-hidden="true">▶</span>Play</button>
<button type="button" id="save-recap-pdf">Save as PDF</button></div><div id="recap-install"></div>
<noscript><p>Enable JavaScript to open this recap in your browser.</p></noscript></main>
<script type="application/octet-stream" id="sealed-recap" data-iv="${recapBase64(iv)}">${recapBase64(new Uint8Array(ciphertext))}</scr${"ipt"}>
<script nonce="${viewerNonce}">${recapHomeScreen.toString()}
(${openHostedRecap.toString()})();</scr${"ipt"}></body></html>`;
  return {html:page, filename:"recap-" + id + ".html", fragment};
}

export function hostedRecapGeneratorSource() {
  return [playbackTabIcon,recapHomeScreen,recapBase64,openHostedRecap,createHostedRecap].map(fn => fn.toString()).join("\n");
}
