function recentViewerActivity(plays,now) {
  const start=new Date(now);
  start.setHours(0,0,0,0);
  start.setDate(start.getDate()-364);
  const end=now.getTime()/1000, from=start.getTime()/1000;
  const totals=new Map();
  for (const play of plays) {
    if (play.at<from || play.at>end || !(play.seconds>0)) continue;
    totals.set(play.owner,(totals.get(play.owner) || 0)+play.seconds);
  }
  return {start,totals};
}

function viewerSetupRows(tautulli,totals,prefs=workspacePrefs) {
  const previous=prefs.profiles;
  const aliases={...previous}, hiddenKeys=new Set(prefs.visibility);
  const recapExclusions=new Set(prefs["recap-exclusions"]), globalExclusions=new Set(prefs["global-exclusions"]);
  const roster=tautulli.people.map(user=>({...user,key:"plex:"+user.id}));
  const names=new Map(roster.map(user=>[user.key,user.name]));
  const rows=roster.map(user=>{
    const key=user.key, profile=previous[key], parent=profile?.parent;
    const alias=profile?.alias?.trim() || freshAlias(aliases);
    aliases[key]={alias};
    return {key,name:user.name,parent,alias,groupName:parent && (names.get(parent) || "another viewer"),
      recent:totals.get(key) || 0,hide:hiddenKeys.has(key) || hiddenKeys.has(parent),
      recap:!recapExclusions.has(key),stats:!globalExclusions.has(key),
      possibleTest:[user.name,user.username].some(s=>/(?:^|[\s._-])(?:test(?:ing)?(?:[\s._-]?(?:user|account))?|demo|dummy)\d*(?:$|[\s._-])/i.test(s || ""))};
  });
  // The root viewer's setting includes linked accounts in global comparisons.
  const byKey=new Map(rows.map(row=>[row.key,row]));
  for (const row of rows) {
    const root=byKey.get(row.parent);
    if (root && !row.hide) root.recent+=row.recent;
  }
  return rows.sort((a,b)=>a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

function viewerSetupDuration(seconds) {
  const minutes=Math.floor(seconds/60);
  if (!minutes) return seconds>0 ? "<1 min" : "0 min";
  if (minutes<60) return minutes+" min";
  return Math.floor(minutes/60)+"h "+(minutes%60)+"m";
}

function chooseRecapViewers(tautulli,prefs=workspacePrefs) {
  const now=new Date(), {start,totals}=recentViewerActivity(tautulli.plays,now);
  const rows=viewerSetupRows(tautulli,totals,prefs);
  const dialog=document.createElement("dialog");
  dialog.id="viewer-setup";
  dialog.setAttribute("aria-labelledby","viewer-setup-title");
  const lowRows=rows.filter(row=>!row.hide && row.recent<6*3600);
  const testRows=rows.filter(row=>!row.hide && row.possibleTest);
  dialog.innerHTML=`
    <form>
    <div class="dialog-head"><h2 id="viewer-setup-title">Choose recap viewers</h2>
      <button type="button" class="ghost" data-dismiss aria-label="Close viewer setup">✕</button></div>
    <div class="viewer-setup-body">
      <p>Choose who gets a personal recap and whose activity counts toward server rankings and popular titles. Shared recaps use aliases for other viewers.</p>
      ${tautulliSizeNote(tautulli)}
      <div class="viewer-import-options">
        <label><input id="viewer-artwork" type="checkbox" aria-describedby="viewer-artwork-help" ${playbackArtwork.enabled?"checked":""}> Include online artwork</label>
        <p id="viewer-artwork-help">To find posters, your browser shares title searches or public media IDs and your IP address with artwork providers. Your database and viewer names stay on this device.</p>
        <label><input id="viewer-remember" type="checkbox" aria-describedby="viewer-remember-help" ${rememberWorkspace?"checked":""}> Remember this import on this device</label>
        <p id="viewer-remember-help">Saves recap records and viewer choices in this browser so you can reopen Playback later. Anyone using this browser profile can reopen them. You can remove the saved import in Sources.</p>
      </div>
      <fieldset class="viewer-presets"><legend>Exclude from recaps and global stats</legend>
        <button class="secondary" type="button" data-preset="low" ${lowRows.length?"":"disabled"}>Under 6 hours (${lowRows.length})</button>
        ${testRows.length ? `<button class="secondary" type="button" data-preset="test">Possible test accounts (${testRows.length})</button>` : ""}
        <button type="button" class="ghost" data-undo hidden>Undo preset</button>
      </fieldset>
      <p class="viewer-setup-period">Active watch time in this backup · ${escape(day(dateKey(start)))} – ${escape(day(dateKey(now)))}</p>
      <table class="viewer-choice-table"><thead><tr><th scope="col">Viewer</th><th scope="col">Generate recap</th>
        <th scope="col">Global stats</th><th scope="col">Shared alias</th></tr></thead><tbody>
        ${rows.map((row,i)=>{
          const note=row.hide?"Hidden in Users":row.groupName?"Grouped with "+row.groupName:row.possibleTest?"Possible test account":"";
          const recap=`<label><input type="checkbox" data-field="recap" aria-label="Generate recap for ${escape(row.name)}" ${row.recap && !row.hide && !row.parent?"checked":""} ${row.parent || row.hide?"disabled":""}><span>Generate recap</span></label>`;
          const stats=`<label><input type="checkbox" data-field="stats" aria-label="Include ${escape(row.name)} in global stats" ${row.stats && !row.hide?"checked":""} ${row.hide?"disabled":""}><span>Global stats</span></label>`;
          return `<tr data-row="${i}"><th scope="row"><strong>${escape(row.name)}</strong>
            <small>${escape(viewerSetupDuration(row.recent))}${note?" · "+escape(note):""}</small></th>
            <td>${recap}</td><td>${stats}</td><td class="viewer-alias"><div>
            <input type="text" data-field="alias" aria-label="Shared alias for ${escape(row.name)}" value="${escape(row.alias)}" maxlength="80" required autocomplete="off">
            <button type="button" class="ghost" data-randomize aria-label="Randomize alias for ${escape(row.name)}">Randomize</button></div></td></tr>`;
        }).join("")}
      </tbody></table>
    </div><div class="viewer-setup-actions"><p aria-live="polite" data-summary></p>
      <button type="button" class="ghost" data-dismiss>Cancel</button>
      <button type="submit" class="primary">Save choices</button></div></form>`;
  document.body.append(dialog);
  let result=null,undo=null,startedOutside=false;
  const elements=Array.from(dialog.querySelectorAll("tbody tr"));
  const undoButton=dialog.querySelector("[data-undo]");
  function updateSummary() {
    const included=new Set(rows.filter(r=>r.stats && !r.hide).map(r=>r.key));
    const recipients=rows.filter(r=>r.recap && !r.hide && !r.parent).length;
    const globalCount=rows.filter(r=>!r.parent && included.has(r.key)).length;
    dialog.querySelector("[data-summary]").textContent=countLabel(recipients,"personal recap")+" · "+countLabel(globalCount,"viewer")+" in global stats";
  }
  function showSelections() {
    for (const [i,row] of rows.entries()) {
      elements[i].querySelector('[data-field="recap"]').checked=row.recap && !row.hide && !row.parent;
      elements[i].querySelector('[data-field="stats"]').checked=row.stats && !row.hide;
    }
    undoButton.hidden=!undo;
    updateSummary();
  }
  dialog.addEventListener("input",event=>{
    const field=event.target.dataset.field;
    if (!field) return;
    const row=rows[Number(event.target.closest("tr").dataset.row)];
    if (field==="alias") {
      row.alias=event.target.value;
      event.target.setCustomValidity("");
    } else {
      row[field]=event.target.checked;
      undo=null;
      undoButton.hidden=true;
      updateSummary();
    }
  });
  const outside=event=>{
    if (event.target!==dialog) return false;
    const {left,right,top,bottom}=dialog.getBoundingClientRect();
    return event.clientX<left || event.clientX>=right || event.clientY<top || event.clientY>=bottom;
  };
  dialog.addEventListener("pointerdown",event=>{startedOutside=outside(event);});
  dialog.addEventListener("click",event=>{
    if ((startedOutside && outside(event)) || event.target.closest("[data-dismiss]")) { dialog.close(); return; }
    const button=event.target.closest("button");
    if (!button) return;
    if (button.dataset.preset) {
      undo=rows.map(({recap,stats})=>({recap,stats}));
      for (const row of button.dataset.preset==="low"?lowRows:testRows) {
        if (!row.parent) row.recap=false;
        row.stats=false;
      }
      showSelections();
    } else if (button===undoButton && undo) {
      rows.forEach((row,i)=>Object.assign(row,undo[i]));
      undo=null;
      showSelections();
    } else if (button.hasAttribute("data-randomize")) {
      const i=Number(button.closest("tr").dataset.row);
      const drafts=Object.fromEntries(rows.map(row=>[row.key,{alias:row.alias.trim()}]));
      rows[i].alias=freshAlias({...workspacePrefs.profiles,...drafts});
      const input=elements[i].querySelector('[data-field="alias"]');
      input.value=rows[i].alias;
      input.setCustomValidity("");
    }
  });
  dialog.querySelector("form").addEventListener("submit",event=>{
    event.preventDefault();
    for (const [i,row] of rows.entries()) {
      row.alias=row.alias.trim();
      if (!row.alias) {
        const input=elements[i].querySelector('[data-field="alias"]');
        input.setCustomValidity("Enter an alias or choose Randomize.");
        input.reportValidity();
        return;
      }
    }
    result={rows,artwork:dialog.querySelector("#viewer-artwork").checked,remember:dialog.querySelector("#viewer-remember").checked};
    dialog.close();
  });
  updateSummary();
  return new Promise(resolve=>{
    dialog.addEventListener("close",()=>{dialog.remove();resolve(result);},{once:true});
    dialog.showModal();
  });
}

function saveViewerSetup({rows}) {
  const recaps=new Set(workspacePrefs["recap-exclusions"]), global=new Set(workspacePrefs["global-exclusions"]);
  for (const row of rows) {
    workspacePrefs.profiles[row.key]={...workspacePrefs.profiles[row.key],alias:row.alias};
    if (!row.hide && !row.parent) { if (row.recap) recaps.delete(row.key); else recaps.add(row.key); }
    if (!row.hide) { if (row.stats) global.delete(row.key); else global.add(row.key); }
  }
  workspacePrefs["recap-exclusions"]=[...recaps];
  workspacePrefs["global-exclusions"]=[...global];
}

document.addEventListener("click",async event=>{
  if (!event.target.closest("[data-edit-viewer-setup]") || importing || !backups.tautulli || document.getElementById("viewer-setup")) return;
  const result=await chooseRecapViewers(backups.tautulli);
  if (result) await applyViewerPreferences(result);
});
