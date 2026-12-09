// Keep the reel controller self-contained so a downloaded report can run it offline.
export function showReplayReel(trigger) {
  const slides=JSON.parse(trigger.dataset.replayReel);
  if (!slides.length) return;
  const story=trigger.dataset.reelFormat==="wrapped";
  const dialog=document.createElement("dialog");
  dialog.className=story ? "replay-player wrapped-player" : "replay-player";
  dialog.setAttribute("aria-label",story ? "Wrapped story" : "Highlight reel");
  dialog.innerHTML=`<style>
  dialog.replay-player {position:fixed;inset:0;margin:auto;padding:0;width:min(100vw,37rem);max-width:100vw;height:min(92dvh,49rem);max-height:100dvh;overflow:hidden;border:none;border-radius:1.55rem;background:#481126;color:white;color-scheme:dark;font:500 1rem/1.25 system-ui,sans-serif}
  .replay-player::backdrop {background:rgba(17,10,17,.83)}
  .replay-player .reel-frame {--a:#d42d06;--b:#fe9b20;--c:#ae1351;display:flex;flex-direction:column;isolation:isolate;position:relative;overflow:hidden;height:100%;box-sizing:border-box;padding:clamp(18px,5vw,38px);background:var(--a)}
  .reel-frame[data-tone="1"] {--a:#7b155f;--b:#f1409b;--c:#371b66}
  .reel-frame[data-tone="2"] {--a:#194a5c;--b:#02a6a8;--c:#21376c}
  .reel-frame[data-tone="3"] {--a:#602184;--b:#9a75ef;--c:#c82d78}
  .replay-player .reel-frame::before {content:"";position:absolute;z-index:-2;inset:-15%;background:radial-gradient(ellipse at 10% 18%,var(--b),transparent 60%),radial-gradient(ellipse at 88% 83%,var(--c),transparent 65%),linear-gradient(155deg,var(--a),var(--b));animation:reel-wash 13s ease-in-out infinite alternate}
  .replay-player .reel-frame[data-paused]::before {animation-play-state:paused}
  .replay-player .reel-frame::after {content:"";position:absolute;z-index:-1;inset:0;background:linear-gradient(175deg,rgba(0,0,0,.1),rgba(0,0,0,.36))}
  .replay-player .reel-bar {display:flex;gap:4px;margin-bottom:10px}
  .replay-player .reel-bar i {flex:1;height:3px;border-radius:4px;background:rgba(255,255,255,.35)}
  .replay-player .reel-bar .seen {background:#fff}
  .replay-player .reel-controls,.replay-player .reel-bottom {display:flex;gap:8px;align-items:center;justify-content:space-between}
  .replay-player .reel-position {font-weight:650;font-variant-numeric:tabular-nums}
  .replay-player button {display:grid;place-items:center;min-width:46px;min-height:46px;border-radius:99px;background:rgba(0,0,0,.4);color:white;border:1px solid rgba(255,255,255,.4);padding:.55rem .9rem;font:600 1rem/1 system-ui,sans-serif;cursor:pointer}
  .replay-player .reel-actions {display:flex;justify-content:center;flex-wrap:wrap;gap:.5rem;margin-bottom:.5rem}
  .replay-player .reel-actions[hidden],.replay-player .reel-actions:empty {display:none}
  .replay-player .reel-actions button {font-size:.88rem;background:#211c2b}
  .replay-player button:focus-visible {outline:3px solid white;outline-offset:2px}
  .replay-player button:disabled {opacity:.4;cursor:default}
  .replay-player .reel-copy {flex:1;display:flex;flex-direction:column;justify-content:center;overflow:auto;min-height:0;overflow-wrap:anywhere;padding-block:1rem;touch-action:pan-y pinch-zoom}
  .replay-player .reel-tap-hint {display:none}
  @media(pointer:coarse) {
    .replay-player .reel-bottom {justify-content:center}
    .replay-player .reel-tap-hint:not([hidden]) {display:block;align-self:center;margin:0 0 .5rem;padding:.25rem .6rem;border-radius:1rem;background:#17151ad9;color:white;font-size:.8rem}
    .replay-player .reel-bottom .reel-arrow:not(:focus-visible) {position:absolute;width:1px;height:1px;min-width:0;min-height:0;margin:-1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  }
  .replay-player .reel-copy h2 {font:800 clamp(2.2rem,8vw,4.8rem)/1.03 system-ui,sans-serif;letter-spacing:-.055em;color:white;margin:.45rem 0 .8rem}
  .replay-player .reel-copy p {margin:0;color:#fff;font-size:clamp(1rem,3.8vw,1.3rem)}
  .replay-player .reel-copy .reel-label {font-weight:700}
  .replay-player .reel-copy.enter {animation:reel-appear .35s ease-out}
  @keyframes reel-appear {from {opacity:0;transform:translateY(.55rem)}}
  @keyframes reel-wash {to {transform:scale(1.13) rotate(7deg)}}
  @media(max-width:610px){dialog.replay-player{width:100vw;height:100dvh;border-radius:0}.replay-player .reel-frame{padding-top:max(18px,env(safe-area-inset-top));padding-bottom:max(18px,env(safe-area-inset-bottom))}}
  @media(max-height:470px){.replay-player .reel-copy h2{font-size:clamp(1.7rem,6vh,2.7rem)}.replay-player .reel-frame{padding:12px 20px}}
  dialog.wrapped-player {width:100vw;max-width:100%;height:100dvh;max-height:100%;border-radius:0;background:radial-gradient(ellipse at 50% 60%,#292432,#0c0c10 68%);color:#fdfbff}
  .wrapped-player .reel-frame {--accent:#d2ff55;--tilt:-24deg;width:min(100%,max(28rem,57dvh));height:100%;margin:auto;padding:clamp(14px,3vmin,26px);background:#17151a}
  .wrapped-player .reel-frame[data-tone="1"] {--accent:#cba7ff;--tilt:33deg}
  .wrapped-player .reel-frame[data-tone="2"] {--accent:#ffaaa1;--tilt:-12deg}
  .wrapped-player .reel-frame[data-tone="3"] {--accent:#abffcf;--tilt:16deg}
  .wrapped-player .reel-frame::before,.wrapped-player .reel-frame::after {
    content:"";position:absolute;pointer-events:none;z-index:-1;inset:auto;left:-53%;top:-28%;width:168%;height:62%;
    border-radius:50%;transform:rotate(var(--tilt));filter:blur(3px);
    background:radial-gradient(ellipse at 51% 42%,transparent 39%,#8960ea 43%,#b6ff8b 47%,#95e7ff 49%,#6873ff 53%,#c5ff97 56%,#e992a8 59%,#884e71 60%,transparent 65%);
    animation:wrapped-drift 8s ease-in-out infinite alternate}
  .wrapped-player .reel-frame::after {left:0;top:auto;bottom:-31%;height:63%;filter:blur(4px) hue-rotate(35deg);animation-delay:-4s}
  .wrapped-player .reel-frame[data-kind="intro"]::before {left:-32%;top:-25%}
  .wrapped-player .reel-frame[data-kind="ranked"]::before {left:4%;top:-37%}
  .wrapped-player .reel-frame[data-kind="ranked"]::after {bottom:-34%;left:-63%}
  .wrapped-player .reel-bar {margin-bottom:8px}
  .wrapped-player .reel-bar i {position:relative;overflow:hidden;height:3px;background:#ffffff40}
  .wrapped-player .reel-bar .seen,.wrapped-player .reel-bar .current::after {background:var(--accent)}
  .wrapped-player .reel-bar .current::after {content:"";position:absolute;inset:0;transform-origin:left;animation:wrapped-progress 6.5s linear both}
  .wrapped-player .reel-frame[data-paused]::after,.wrapped-player [data-paused] .current::after {animation-play-state:paused}
  .wrapped-player .reel-position {color:#fff;font-size:.8rem;letter-spacing:.1em;background:#17151ac7;border-radius:1rem;padding:.36rem .7rem}
  .wrapped-player .reel-copy {position:relative;justify-content:flex-start;text-align:center;padding:1rem .25rem}
  .wrapped-player .reel-copy>* {flex:none}
  .wrapped-player .reel-copy>:first-child {margin-top:auto}
  .wrapped-player .reel-copy>:last-child {margin-bottom:auto}
  .wrapped-player .reel-copy p,.wrapped-player .reel-copy h2 {text-wrap:balance}
  .wrapped-player .reel-copy h2 {color:var(--accent);font:900 clamp(2.5rem,min(10vw,9vh),5.25rem)/.96 system-ui,sans-serif;letter-spacing:-.07em;margin:.65rem 0 1rem}
  .wrapped-player [data-kind="number"] .reel-copy h2 {font-size:clamp(3.25rem,min(17vw,14vh),7rem);font-variant-numeric:tabular-nums}
  .wrapped-player .reel-copy .reel-label {font-size:clamp(.85rem,2.25vh,1.1rem);color:var(--accent);font-weight:700}
  .wrapped-player .reel-copy .reel-detail {font-size:clamp(.875rem,2.1vh,1.15rem);color:#f6f0f7;font-weight:550}
  .wrapped-player .reel-copy.enter {animation:wrapped-arrive .55s cubic-bezier(.2,.75,.25,1)}
  .wrapped-player .reel-bottom button,.wrapped-player .reel-close {background:#17151ad9;border-color:#ffffff66}
  .wrapped-player .reel-bottom .reel-pause {min-width:6rem}
  .wrapped-player .reel-artwork {position:relative;isolation:isolate;display:flex;justify-content:center;align-items:center;padding:1.3rem .5rem 1.4rem}
  .wrapped-player .reel-card {position:relative;border:2px solid #201b22;border-radius:3px;width:min(23%,8.3vh);aspect-ratio:2/3;box-shadow:0 5px 14px #0009;
    background:repeating-radial-gradient(ellipse at 110% 100%,var(--ink),var(--ink) 7px,#201b22 8px,#513966 16px);transform:translateY(var(--lift)) rotate(var(--angle))}
  .wrapped-player .reel-card+.reel-card {margin-left:-6%}
  .wrapped-player .reel-card i {position:absolute;inset:0;background-position:center;background-size:cover}
  .wrapped-player .reel-ranking {list-style:none;counter-reset:wrapped-rank;padding:.25rem .65rem;margin:.3rem auto 0;max-width:23rem;text-align:left;border-radius:.45rem;background:#17151ae8}
  .wrapped-player .reel-ranking li {counter-increment:wrapped-rank;display:grid;grid-template-columns:1.6em minmax(0,1fr) auto;align-items:baseline;gap:.35rem;border-top:1px solid #ffffff2e;padding:.42rem .1rem;font-size:clamp(.8rem,1.9vh,1rem);line-height:1.25;color:#fff}
  .wrapped-player .reel-ranking li::before {content:counter(wrapped-rank,decimal-leading-zero);color:var(--accent);font-size:.8em;font-weight:800}
  .wrapped-player .reel-ranking small {color:#eee4fa;text-align:right;font:inherit;font-size:.8em}
  .wrapped-player [data-kind="ranked"] .reel-copy h2 {margin-bottom:.2rem}
  @keyframes wrapped-drift {to{transform:translate(7%,5%) rotate(calc(var(--tilt) + 11deg)) scale(1.12,.92)}}
  @keyframes wrapped-arrive {from{opacity:0;transform:translateY(.85rem) scale(.96)}}
  @keyframes wrapped-progress {from{transform:scaleX(0)}to{transform:scaleX(1)}}
  @media(max-width:610px) {.wrapped-player .reel-frame {width:100%;padding-top:max(14px,env(safe-area-inset-top));padding-bottom:max(14px,env(safe-area-inset-bottom))}}
  @media(max-height:520px) {.wrapped-player .reel-frame {width:min(100%,42rem);padding:8px 14px}.wrapped-player .reel-copy h2{font-size:2rem}.wrapped-player .reel-artwork{display:none}.wrapped-player .reel-ranking li{padding:.2rem}.wrapped-player .reel-copy {padding:.4rem}}
  @media(prefers-reduced-motion:reduce){.replay-player .reel-copy.enter,.replay-player .reel-frame::before{animation:none}}
  @media(prefers-reduced-motion:reduce){.wrapped-player .reel-frame::after,.wrapped-player .reel-bar .current::after{animation:none}}
  @media print{dialog.replay-player,dialog.replay-player::backdrop{display:none!important}}
  </style><div class="reel-frame"><div class="reel-bar" aria-hidden="true"></div>
    <div class="reel-controls"><span class="reel-position"></span><button type="button" class="reel-close" aria-label="Close highlight reel">✕</button></div>
    <div class="reel-copy" aria-live="polite" aria-atomic="true"><p class="reel-label"></p><h2></h2><p class="reel-detail"></p><div class="reel-ranks"></div><div class="reel-share"></div></div>
    <div class="reel-actions" hidden></div>
    <p aria-hidden="true" class="reel-tap-hint">Tap right to continue</p>
    <div class="reel-bottom"><button type="button" class="reel-previous reel-arrow" aria-label="Previous highlight">←</button>
      <button type="button" class="reel-pause">Pause</button><button type="button" class="reel-next" aria-label="Next highlight">→</button></div></div>`;
  const find=selector=>dialog.querySelector(selector);
  const frame=find(".reel-frame"), copy=find(".reel-copy"), previous=find(".reel-previous"), next=find(".reel-next");
  const pause=find(".reel-pause"), bar=find(".reel-bar");
  const actions = find(".reel-actions");
  let actionSelected = false;
  for (const [attribute, label, action] of [["data-reel-pdf","Save recap as PDF","print"], ["data-reel-history","View my history","history"]]) {
    if (!trigger.hasAttribute(attribute)) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action === "print" && trigger.dataset.reelPdf === "highlights" ? "Save highlights as PDF" : label;
    button.onclick = () => {
      actionSelected = true;
      dialog.close();
      trigger.dispatchEvent(new CustomEvent("recap-reel-action",{bubbles:true,detail:action}));
    };
    actions.append(button);
  }
  for (const slide of slides) bar.append(document.createElement("i"));
  const reduceMotion=window.matchMedia("(prefers-reduced-motion: reduce)");
  let index=0, playing=!reduceMotion.matches && slides.length>1, timer, startedAt, remaining;
  function stopTimer() {
    if (timer!==undefined) {
      clearTimeout(timer);
      timer=undefined;
      remaining=Math.max(0,remaining-(Date.now()-startedAt));
    }
  }
  function schedule() {
    stopTimer();
    frame.toggleAttribute("data-paused",!playing || document.hidden || index===slides.length-1);
    pause.hidden=slides.length<2 || index===slides.length-1;
    pause.style.display=pause.hidden ? "none" : "";
    pause.textContent=playing ? "Pause" : "Play";
    if (playing && !document.hidden && index<slides.length-1) {
      startedAt=Date.now();
      timer=setTimeout(()=>show(index+1),remaining);
    }
  }
  function showRanks(titles) {
    const ranks=find(".reel-ranks");
    ranks.replaceChildren();
    if (!titles?.length) return;
    const artwork=document.createElement("div"), list=document.createElement("ol");
    artwork.className="reel-artwork";
    artwork.setAttribute("aria-hidden","true");
    list.className="reel-ranking";
    list.setAttribute("aria-label","Top titles by watch time");
    titles.forEach(([title,duration,poster],rank)=>{
      const card=document.createElement("span"), image=document.createElement("i");
      card.className="reel-card";
      card.style.setProperty("--angle",[-10,8,-4,11,-7][rank]+"deg");
      card.style.setProperty("--lift",[0,-5,4,-2,6][rank]+"%");
      card.style.setProperty("--ink",["#c9ff74","#8074ff","#ff9ba5","#92f5ff","#d8b5ff"][rank]);
      image.style.backgroundImage="var("+poster+",none)";
      card.append(image);
      artwork.append(card);
      const item=document.createElement("li"), name=document.createElement("strong"), time=document.createElement("small");
      name.textContent=title;
      time.textContent=duration;
      item.append(name,time);
      list.append(item);
    });
    ranks.append(artwork,list);
  }
  function show(position) {
    stopTimer();
    remaining=6500;
    index=Math.max(0,Math.min(slides.length-1,position));
    const [label,value,detail,options]=slides[index];
    frame.dataset.tone=String(index%4);
    frame.dataset.kind=options?.kind || "stat";
    const shareSlot=find(".reel-share");
    shareSlot.replaceChildren();
    if (options?.kind==="share") {
      const card=document.createElement("playback-share-card");
      card.dataset.card=JSON.stringify(options.card);
      shareSlot.append(card);
    }
    if (story) {
      showRanks(options?.titles);
    }
    copy.scrollTop=0;
    find(".reel-label").textContent=label;
    find(".reel-copy h2").textContent=value;
    find(".reel-detail").textContent=detail;
    copy.classList.remove("enter");
    void copy.offsetWidth;
    copy.classList.add("enter");
    find(".reel-position").textContent=(index+1)+" / "+slides.length;
    Array.from(bar.children).forEach((segment,n)=>{
      segment.classList.toggle("seen",n<index || (n===index && (!story || n===slides.length-1)));
      segment.classList.toggle("current",story && n===index && n<slides.length-1);
    });
    actions.hidden=index!==slides.length-1;
    previous.disabled=index===0;
    next.classList.toggle("reel-arrow",index<slides.length-1);
    find(".reel-tap-hint").hidden=index!==0 || slides.length<=1;
    next.textContent=index===slides.length-1 ? "Done" : "→";
    next.setAttribute("aria-label",index===slides.length-1 ? "Finish highlight reel" : "Next highlight");
    schedule();
  }
  const close=()=>dialog.close();
  find(".reel-close").addEventListener("click",close);
  next.addEventListener("click",()=>index===slides.length-1 ? close() : show(index+1));
  previous.addEventListener("click",()=>show(index-1));
  pause.addEventListener("click",()=>{playing=!playing; schedule();});
  const controls="button,a,img,input,select,textarea,label,summary,[role=button],[contenteditable],[data-share-actions],.reel-controls,.reel-bottom";
  let gesture;
  frame.addEventListener("pointerdown",event=>{
    gesture=null;
    if (!event.isPrimary || event.button!==0 || event.target.closest(controls)) return;
    gesture={id:event.pointerId,x:event.clientX,y:event.clientY,start:event.timeStamp,scroll:copy.scrollTop,index,moved:false};
  });
  frame.addEventListener("pointermove",event=>{
    if (gesture?.id===event.pointerId && Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>12) gesture.moved=true;
  });
  frame.addEventListener("pointercancel",()=>{gesture=null;});
  frame.addEventListener("pointerup",event=>{
    const start=gesture;
    gesture=null;
    if (!start || start.id!==event.pointerId || start.index!==index || event.target.closest(controls)) return;
    if (Math.abs(copy.scrollTop-start.scroll)>2 || window.getSelection()?.isCollapsed===false) return;
    const dx=event.clientX-start.x, dy=event.clientY-start.y;
    const bounds=frame.getBoundingClientRect();
    if (event.clientX<bounds.left || event.clientX>bounds.right || event.clientY<bounds.top || event.clientY>bounds.bottom) return;
    let forward;
    if (event.pointerType==="touch" && Math.abs(dx)>45 && Math.abs(dx)>1.5*Math.abs(dy)) forward=dx<0;
    else if (!start.moved && Math.hypot(dx,dy)<=12 && event.timeStamp-start.start<500) forward=event.clientX>=bounds.left+bounds.width/2;
    else return;
    if (!forward) previous.click();
    else if (slides[index][3]?.kind!=="share") next.click();
  });
  dialog.addEventListener("click",event=>{ if (event.target===dialog) close(); });
  dialog.addEventListener("keydown",event=>{
    if (event.key==="ArrowRight" || event.key==="ArrowLeft") {
      event.preventDefault(); show(index+(event.key==="ArrowRight" ? 1 : -1));
    }
  });
  function motionChanged() {
    if (reduceMotion.matches) { playing=false; schedule(); }
  }
  function cleanup() {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange",schedule);
    reduceMotion.removeEventListener("change",motionChanged);
    dialog.remove();
    if (trigger.isConnected && !actionSelected) trigger.focus({preventScroll:true});
  }
  dialog.addEventListener("close",cleanup,{once:true});
  document.addEventListener("visibilitychange",schedule);
  reduceMotion.addEventListener("change",motionChanged);
  document.body.append(dialog);
  dialog.showModal(); show(0);
}
