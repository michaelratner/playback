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
    watch.hidden = true;
    watch.onclick = null;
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
      function openReport() {
        if (current !== version) return;
        // Native PDF headers can include the address. Remove the key before rendering.
        history.replaceState({playbackRecapKey:fragment}, "", location.href.split("#")[0]);
        document.open();
        document.write(html);
        document.close();
        window.addEventListener("hashchange", () => location.reload());
      }
      if (await install.offer(fragment).catch(() => false)) {
        status.textContent = "Your recap is ready.";
        watch.hidden = false;
        watch.onclick = openReport;
      } else if (current === version) openReport();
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
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:1.25rem;background:#15121b;color:#faf7f5;font:1rem/1.5 system-ui,sans-serif}
main{width:min(100%,30rem);padding:clamp(1.5rem,6vw,3rem);background:#211c2b;border:1px solid #463950;border-radius:1.25rem}
h1{margin:0 0 .6rem;font-size:clamp(1.75rem,5vw,2.5rem);line-height:1.05}p{margin:.25rem 0;color:#dfd6e6}
button,input{font:inherit;border-radius:.75rem;padding:.75rem 1rem;margin:.65rem .35rem 0 0}button{background:#322c3e;color:white;border:1px solid #796c89;cursor:pointer}#watch-recap{background:#d3ff75;color:#191821;border:0;font-weight:700}#recap-install p{margin-top:.55rem}
</style></head><body><main><h1>Private recap</h1>
<p role="status" id="unlock-status">Open the complete link from the person who shared this recap.</p>
<button type="button" id="watch-recap" hidden>Watch now</button><div id="recap-install"></div>
<noscript><p>Enable JavaScript to open this recap in your browser.</p></noscript></main>
<script type="application/octet-stream" id="sealed-recap" data-iv="${recapBase64(iv)}">${recapBase64(new Uint8Array(ciphertext))}</scr${"ipt"}>
<script nonce="${viewerNonce}">${recapHomeScreen.toString()}
(${openHostedRecap.toString()})();</scr${"ipt"}></body></html>`;
  return {html:page, filename:"recap-" + id + ".html", fragment};
}

export function hostedRecapGeneratorSource() {
  return [playbackTabIcon,recapHomeScreen,recapBase64,openHostedRecap,createHostedRecap].map(fn => fn.toString()).join("\n");
}
