// Run with node --test tests/portable-workspace.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

function workspace() {
  const context = vm.createContext({structuredClone, URL, URLSearchParams, AbortController, document:{addEventListener(){}}});
  const evaluate = (code) => vm.runInContext(code, context);
  for (const name of ["databases", "artwork", "portable-workspace"]) {
    evaluate(readFileSync(join(__dirname, "..", "offline", name+".js"), "utf8"));
  }
  evaluate(`
    const backups={
      tautulli:{people:[{id:"51",name:"Viewer",username:"viewer",email:"private@example.test"}],
        plays:[{id:10,owner:"plex:51",title:"A film",group:"A film",type:"movie",at:10,seconds:1}],missingSeriesNames:new Set()},
      radarr:{movies:[{Id:9,Title:"A film",TmdbId:12,MovieFileId:1,Path:"/private/example"}],files:new Map([[1,{Id:1,Size:3e9}]])},
      sonarr:{series:[{Id:8,Title:"A show",Seasons:'[{"seasonNumber":1,"unused":"private note"}]'}],
        files:new Map([[2,{Id:2,Size:2e9}]]),tags:new Map(),episodes:[{SeriesId:8,EpisodeFileId:2,SeasonNumber:1,EpisodeNumber:1}]},
      seerr:{people:[{id:"7",name:"Viewer",username:"viewer",plexId:51}],requests:[{id:4,mediaId:6,requestedById:7,type:"movie",status:2}],
        media:new Map([[6,{id:6,mediaType:"movie",tmdbId:12}]]),seasons:[]}
    };
    const workspacePrefs={profiles:{"plex:51":{alias:"Orchid"}},visibility:[],"global-exclusions":["plex:51"],"recap-exclusions":[]};
    const offlineReview={requests:{4:"fulfilled"},mappings:{7:"51"}};
    const comparisonOptions={movie:true,episode:true};
    const branding={reportName:"My recap",serverName:"Example",configured:true},reportFormat="wrapped";
    const sections=new Map([["titles",{limit:5}]]),layout=[{id:"titles",limit:2,enabled:true}];
    const completion={movie:90,episode:96},validThreshold=n=>Number.isInteger(n)&&n>=1&&n<=100;
    const importedAt="2026-12-08T12:00:00.000Z";
    function exportPlaybackReview(){return [["play","plex:51","10",10,"exclude"]];}
    function validatePlaybackReview(rows){return rows;}
  `);
  return evaluate;
}

test("a full backup preserves file joins, report preferences and reviews, while dropping database-only fields", ()=>{
  const run=workspace();
  const json=run('globalThis.file=makeWorkspaceBackup("workspace");JSON.stringify(file)');
  for (const privateValue of ["private@example.test","/private/example","private note"]) assert(!json.includes(privateValue));
  run("globalThis.stage=parseWorkspaceBackup(JSON.parse(JSON.stringify(file)))");
  assert.equal(run("offlineRequests(stage.sources)[0].files[0].bytes"),3e9);
  assert.equal(run("stage.sources.sonarr.files.get(2).Size"),2e9);
  assert.equal(run("stage.sources.tautulli.missingSeriesNames instanceof Set"),true);
  assert.equal(run("stage.settings.completion.movie"),90);
  assert.equal(run("stage.settings.layout[0].limit"),2);
  assert.equal(run("stage.requestReview[4]"),"fulfilled");
  assert.equal(run("stage.playbackReview[0][4]"),"exclude");
  assert.throws(()=>run("parseWorkspaceBackup({...file,version:2})"),/unsupported/);
  assert.throws(()=>run("parseWorkspaceBackup({...file,sources:{radarr:{movies:[],files:[{Id:4}]}}})"),/invalid/);
});

test("settings alone prefill a fresh import and leave conflicting identities unmatched", ()=>{
  const run=workspace();
  const settings=JSON.parse(run('globalThis.file=makeWorkspaceBackup("settings");JSON.stringify(file)'));
  for (const key of ["sources","requestReview","playbackReview","posterChoices"]) assert(!Object.hasOwn(settings,key));
  const pending=run("globalThis.pending=matchViewerSettings(file.settings.viewers,{},true).pending;pending.length");
  assert.equal(pending,2);
  run("globalThis.match=matchViewerSettings(pending,backups,true)");
  assert.equal(run('match.prefs.profiles["plex:51"].alias'),"Orchid");
  assert.equal(run('match.prefs["global-exclusions"].includes("plex:51")'),true);
  assert.equal(run("match.mappings[7]"),"51");
  // Seerr local IDs can be reused. Plex ID conflicts must not transfer aliases.
  run("backups.tautulli.people[0].username='different';backups.seerr.people[0].plexId=999");
  run("globalThis.conflict=matchViewerSettings(pending,backups,true)");
  assert.equal(run("conflict.pending.length"),2);
  assert.equal(run('conflict.prefs.profiles["plex:51"]'),undefined);
  assert.equal(run("conflict.mappings[7]"),undefined);
});
