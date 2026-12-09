// Check byte offsets using binary JPEG data, and exercise the same download path as the buttons.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {runInNewContext} = require("node:vm");
const {test} = require("node:test");

function fixture() {
  const downloads = [];
  let blob;
  const source = readFileSync(path.join(__dirname,"../static/pdf-download.js"),"utf8").replace(/^export /gm,"");
  const download = runInNewContext(source + "\ndownloadPlaybackPdf",{
    TextEncoder, Blob, atob, setTimeout:()=>{},
    URL:{createObjectURL(file){ blob=file; return "blob:local"; }},
    document:{body:{append(){}},createElement(){return {click(){downloads.push(this.download);},remove(){}};}}
  });
  const canvas = {width:1200,height:1600,playbackPdfText:[{value:"Rewind · 東京",x:20,y:40,size:24,width:120}],
    toDataURL(){return "data:image/jpeg;base64,/9j/4AAA/9k=";}};
  return {download,canvas,downloads,blob:()=>blob};
}

test("paginated download is a local PDF with valid cross-references and Unicode text", async ()=>{
  const {download,canvas,downloads,blob}=fixture();
  const file=await download("Rewind / Julie.pdf",addPage=>{
    addPage(canvas,612,792);
    addPage(canvas,540,720);
  });
  assert.equal(file,blob());
  assert.equal(file.type,"application/pdf");
  assert.deepEqual(downloads,["Rewind _ Julie.pdf"]);
  const bytes=Buffer.from(await file.arrayBuffer()).toString("latin1");
  const start=Number(bytes.match(/startxref\n(\d+)\n%%EOF/)[1]);
  assert.equal(bytes.slice(start,start+4),"xref");
  const entries=bytes.slice(start).match(/\d{10} 00000 n /g);
  entries.forEach((entry,index)=>assert.ok(bytes.slice(Number(entry.slice(0,10))).startsWith((index+1)+" 0 obj\n")));
  assert.match(bytes,/\/Count 2 /);
  assert.match(bytes,/\/MediaBox \[0 0 612 792\]/);
  assert.match(bytes,/\/ActualText <FEFF0052006500770069006e0064002000b7002067714eac>/);
  assert.equal(bytes.split("/Subtype /Image").length-1,2);
});

test("an empty, cancelled or failed export never initiates a download", async ()=>{
  const {download,canvas,downloads}=fixture();
  await assert.rejects(download("empty",()=>{}),/no pages/);
  await download("stale",addPage=>{addPage(canvas,540,720);return false;});
  await assert.rejects(download("failure",()=>{throw Error("failed");}),/failed/);
  assert.deepEqual(downloads,[]);
});
