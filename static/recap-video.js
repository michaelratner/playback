// Each stop is a card on the same canvas. Zoom out to travel between cards.
const width = 1280, height = 720, hold = 3.2, travel = 1.1;
const stops = [[0,0],[1470,-240],[2770,520],[4140,160],[5150,-720],[6530,-400]];
function recapCameraStop(i) {
  const [x,y]=stops[i % stops.length];
  return [x+Math.floor(i / stops.length)*8000,y];
}
const colors = ["#c9aeff","#82e5cb","#ffbd87","#93c7ff","#ffadd4"];

export function recordingFormat() {
  if (!globalThis.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return "";
  return ["video/mp4","video/webm;codecs=vp9","video/webm;codecs=vp8","video/webm"]
    .find(type => MediaRecorder.isTypeSupported(type)) || "";
}

function mascot(ctx, time, accent, index) {
  ctx.save();
  ctx.translate(995,387 + Math.sin(time*3+index)*12);
  ctx.rotate(Math.sin(time*2+index)*0.065);
  ctx.strokeStyle=accent;
  ctx.lineWidth=15;
  ctx.lineCap="round";
  for (const side of [-1,1]) {
    ctx.beginPath();
    ctx.moveTo(side*62,0);
    ctx.lineTo(side*104,-17);
    ctx.lineTo(side*117,-40+Math.sin(time*5+side)*15);
    ctx.moveTo(side*30,43);
    ctx.lineTo(side*43,85);
    ctx.lineTo(side*61,85);
    ctx.stroke();
  }
  ctx.fillStyle=accent;
  ctx.beginPath(); ctx.roundRect(-77,-66,154,125,26); ctx.fill();
  ctx.fillStyle="#20202f";
  ctx.beginPath(); ctx.roundRect(-60,-50,120,77,18); ctx.fill();
  ctx.fillStyle="white";
  for (const x of [-25,25]) {
    ctx.beginPath(); ctx.ellipse(x,-19,8,Math.cos(time*3)>.98?2:11,0,0,2*Math.PI); ctx.fill();
  }
  ctx.strokeStyle="white"; ctx.lineWidth=4;
  ctx.beginPath(); ctx.arc(0,-10,14,0.28,Math.PI-0.28); ctx.stroke();
  ctx.restore();
}

function drawRecapRanking(ctx, titles, x, y, lineWidth, rowHeight, accent) {
  ctx.save();
  ctx.textBaseline="middle";
  const size=Math.round(rowHeight*0.45);
  titles.forEach(([title,watchTime],i)=>{
    const rowY=y+i*rowHeight;
    ctx.fillStyle="rgba(255,255,255,.22)";
    ctx.fillRect(x,rowY-rowHeight*0.5,lineWidth,1);
    ctx.textAlign="left";
    ctx.font="bold "+size+"px sans-serif";
    ctx.fillStyle=accent;
    ctx.fillText(String(i+1).padStart(2,"0"),x,rowY);
    const inset=size*1.75;
    ctx.fillStyle="#fff";
    ctx.fillText(title,x+inset,rowY,lineWidth*0.67-inset);
    ctx.font=size+"px sans-serif";
    ctx.textAlign="right";
    ctx.fillText(watchTime,x+lineWidth,rowY,lineWidth*0.31);
  });
  ctx.restore();
}

export function drawFrame(ctx, slides, time) {
  const index=Math.min(slides.length-1,Math.floor(time/(hold+travel)));
  const next=Math.min(index+1,slides.length-1);
  const t=Math.max(0,Math.min(1,(time-index*(hold+travel)-hold)/travel));
  const ease=t*t*(3-2*t);
  const [x,y]=recapCameraStop(index), [nx,ny]=recapCameraStop(next);
  const scale=1-0.43*Math.sin(Math.PI*ease);
  ctx.fillStyle="#10121c"; ctx.fillRect(0,0,width,height);
  ctx.save();
  ctx.translate(width/2,height/2);
  ctx.scale(scale,scale);
  ctx.translate(-width/2-x-(nx-x)*ease,-height/2-y-(ny-y)*ease);
  for (const i of new Set([index,next])) {
    const [left,top]=recapCameraStop(i), accent=colors[i % colors.length];
    const [label,value,detail,meta]=slides[i];
    const ranked=meta?.kind==="ranked";
    ctx.save(); ctx.translate(left,top);
    const wash=ctx.createLinearGradient(0,0,width,height);
    wash.addColorStop(0,"#262438"); wash.addColorStop(1,"#121620");
    ctx.fillStyle=wash; ctx.fillRect(0,0,width,height);
    ctx.strokeStyle=accent; ctx.globalAlpha=.18; ctx.lineWidth=2;
    for (let r=125;r<=350;r+=50) {
      ctx.beginPath(); ctx.arc(995,380,r,0,2*Math.PI); ctx.stroke();
    }
    ctx.globalAlpha=1;
    ctx.fillStyle=accent; ctx.font="bold 29px sans-serif"; ctx.fillText(label,80,ranked ? 150 : 235);
    ctx.fillStyle="#ffffff";
    let fontSize=79;
    do { ctx.font="bold "+fontSize+"px sans-serif"; fontSize-=3; }
    while (fontSize>34 && ctx.measureText(value).width>720);
    ctx.fillText(value,76,ranked ? 245 : 344,720);
    if (ranked) drawRecapRanking(ctx,meta.titles,80,320,680,59,accent);
    else {
      ctx.fillStyle="#d7d3e5"; ctx.font="29px sans-serif"; ctx.fillText(detail,80,416,710);
    }
    mascot(ctx,time,accent,i);
    ctx.restore();
  }
  ctx.restore();
}

const wrappedVideoWidth = 720, wrappedVideoHeight = 1280;
const wrappedVideoAccents = ["#c9ff49", "#b39bff", "#ff9a91", "#91f4ed", "#d1fb56", "#c3a1ff"];

function drawWrappedRibbon(ctx, x, y, radius, tilt, phase) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt + Math.sin(phase) * 0.045);
  ctx.scale(radius, radius * (0.24 + 0.025 * Math.cos(phase)));
  // Off-center rings leave one silk-thin edge and one broad, iridescent fold.
  const silk = ctx.createRadialGradient(-0.27, -0.19, 0.03, 0, 0, 1.06);
  for (const [stop, color] of [
    [0, "rgba(32,22,60,0)"], [0.38, "rgba(52,30,83,0)"], [0.48, "#574499"],
    [0.55, "#8177ff"], [0.63, "#c3ffeb"], [0.68, "#57ece2"], [0.76, "#8580fc"],
    [0.84, "#e96e95"], [0.88, "#ed7954"], [0.93, "rgba(156,205,55,.66)"],
    [1, "rgba(95,150,56,0)"]
  ]) silk.addColorStop(stop, color);
  ctx.fillStyle = silk;
  ctx.fillRect(-1.08, -1.08, 2.16, 2.16);
  ctx.restore();
}

function wrappedVideoLines(ctx, text, size, weight, maxWidth, maxLines) {
  const words = String(text).trim().split(/\s+/);
  let lines;
  while (size >= 22) {
    ctx.font = weight + " " + size + 'px "Helvetica Neue", Arial, sans-serif';
    lines = [words[0]];
    for (const word of words.slice(1)) {
      const index = lines.length - 1;
      const joined = lines[index] + " " + word;
      if (ctx.measureText(joined).width <= maxWidth) lines[index] = joined;
      else lines.push(word);
    }
    if (lines.length <= maxLines && lines.every(line => ctx.measureText(line).width <= maxWidth)) break;
    size -= 4;
  }
  return {lines, step: Math.max(22, size) * 1.04};
}

function drawWrappedVideoFrame(ctx, slides, time) {
  const beat = hold + travel;
  const index = Math.min(slides.length - 1, Math.floor(time / beat));
  const elapsed = time - index * beat;
  const [label, value, detail, meta] = slides[index];
  const ranked=meta?.kind==="ranked";
  const accent = wrappedVideoAccents[index % wrappedVideoAccents.length];
  const phase = time * 0.8 + index;
  const center = wrappedVideoWidth / 2;
  const maxWidth = wrappedVideoWidth - 96;
  ctx.save();
  ctx.fillStyle = "#181719";
  ctx.fillRect(0, 0, wrappedVideoWidth, wrappedVideoHeight);
  const drift = 46 * Math.sin(phase);
  drawWrappedRibbon(ctx, 245 + drift, 70, 600, -0.38 + index % 2 * 0.7, phase);
  drawWrappedRibbon(ctx, 615 - drift, 1180, 730, -0.48 - index % 2 * 0.16, phase + 1);
  drawWrappedRibbon(ctx, -50 + drift, 1270, 430, 0.18, phase + 2);

  // Fade and lift the type on the beat. The final frame stays legible.
  const enter = index === 0 ? 1 : Math.min(1, elapsed / 0.32);
  const exit = index === slides.length - 1 ? 0 : Math.max(0, (elapsed - beat + 0.3) / 0.3);
  ctx.globalAlpha = Math.min(1, Math.max(0, enter - exit));
  ctx.translate(0, (1 - enter) * 35 - exit * 26);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const main = wrappedVideoLines(ctx, value, 118, "900", maxWidth, 3);
  const firstY = (ranked ? 438 : 625) - (main.lines.length - 1) * main.step / 2;
  ctx.fillStyle = accent;
  main.lines.forEach((line, i) => ctx.fillText(line, center, firstY + i * main.step, maxWidth));

  ctx.fillStyle = "#f5f1f1";
  const caption = wrappedVideoLines(ctx, label, 32, "700", maxWidth, 2);
  const labelBottom = firstY - main.step / 2 - 43;
  caption.lines.forEach((line, i) => ctx.fillText(line, center, labelBottom - (caption.lines.length - 1 - i) * caption.step, maxWidth));
  const sub = wrappedVideoLines(ctx, detail, 29, "500", maxWidth - 20, 3);
  const detailTop = firstY + (main.lines.length - 0.5) * main.step + 50;
  sub.lines.forEach((line, i) => ctx.fillText(line, center, detailTop + i * sub.step, maxWidth - 20));
  if (ranked) drawRecapRanking(ctx,meta.titles,48,detailTop,maxWidth,76,accent);
  ctx.restore();

  const gap = 6, margin = 35;
  const bar = (wrappedVideoWidth - margin * 2 - (slides.length - 1) * gap) / slides.length;
  for (let n = 0; n < slides.length; n++) {
    const x = margin + n * (bar + gap);
    ctx.fillStyle = "rgba(255,255,255,.32)";
    ctx.fillRect(x, 34, bar, 4);
    const progress = n === index ? Math.min(1, elapsed / (n === slides.length - 1 ? hold : beat)) : Number(n < index);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, 34, bar * progress, 4);
  }
}

export function recordRecap(canvas,slides,mime,onProgress,format="replay") {
  const wrapped = format === "wrapped";
  const render = wrapped ? drawWrappedVideoFrame : drawFrame;
  canvas.width=wrapped ? wrappedVideoWidth : width;
  canvas.height=wrapped ? wrappedVideoHeight : height;
  const ctx=canvas.getContext("2d");
  render(ctx,slides,0);
  const stream=canvas.captureStream(30);
  let recorder;
  try { recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:4000000}); }
  catch (error) { stream.getTracks().forEach(track=>track.stop()); throw error; }
  const duration=(slides.length-1)*(hold+travel)+hold;
  let frame, cancelled=false;
  const chunks=[];
  const finished=new Promise((resolve,reject)=>{
    recorder.ondataavailable=e=>{ if(e.data.size) chunks.push(e.data); };
    recorder.onerror=e=>reject(e.error || new Error("Video recording failed."));
    recorder.onstop=()=>resolve(cancelled ? null : new Blob(chunks,{type:recorder.mimeType}));
    recorder.start();
    const start=performance.now();
    function animate() {
      const now=performance.now();
      const time=Math.min(duration,(now-start)/1000);
      render(ctx,slides,time);
      onProgress(Math.floor(100*time/duration));
      if (time>=duration) recorder.stop();
      else frame=setTimeout(animate,1000/30);
    }
    frame=setTimeout(animate,1000/30);
  }).finally(()=>{
    clearTimeout(frame);
    stream.getTracks().forEach(track=>track.stop());
  });
  return {finished,cancel(){ cancelled=true; clearTimeout(frame); if(recorder.state!=="inactive") recorder.stop(); }};
}
