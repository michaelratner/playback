// The importer stores its projected report records. An IndexedDB structured
// clone preserves the Maps and Sets used by the four readers without storing
// any SQLite files or file handles.
const savedWorkspaceStore=(()=>{
  const scope=location.protocol==="file:" ? location.pathname : new URL(".",location.href).pathname;
  const name="playback-import:"+scope;
  const storeName="workspace";
  let opened,revision=0;

  function connect() {
    if (!opened) opened=new Promise((resolve,reject)=>{
      const open=indexedDB.open(name,1);
      let blocked=false;
      open.onupgradeneeded=()=>open.result.createObjectStore(storeName);
      open.onblocked=()=>{
        blocked=true;
        reject(Error("Close other Playback tabs and try again."));
      };
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{
        const db=open.result;
        if (blocked) { db.close(); return; }
        db.onversionchange=()=>{db.close(); opened=null;};
        db.onclose=()=>{opened=null;};
        resolve(db);
      };
    }).catch(error=>{opened=null;throw error;});
    return opened;
  }

  async function read() {
    const db=await connect();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(storeName,"readonly"), store=tx.objectStore(storeName);
      const head=store.get("head");
      const sources={};
      head.onsuccess=()=>{
        for (const id of head.result?.services || []) {
          const req=store.get(id);
          req.onsuccess=()=>{sources[id]=req.result;};
        }
      };
      tx.onabort=()=>reject(tx.error || Error("Reading the saved import failed."));
      tx.oncomplete=()=>{
        revision=head.result?.revision || 0;
        resolve(head.result?.services?.length || head.result?.settingsOnly ? {head:head.result,sources} : null);
      };
    });
  }

  async function write(metadata,sources={}) {
    // Check the last observed revision in the same transaction as the writes.
    // A stale tab cannot undo a replacement or resurrect a discarded import.
    const db=await connect();
    await new Promise((resolve,reject)=>{
      const tx=db.transaction(storeName,"readwrite"), store=tx.objectStore(storeName);
      const head=store.get("head");
      let failure;
      head.onsuccess=()=>{
        if ((head.result?.revision || 0)!==revision) {
          failure=Error("The saved import changed in another tab. Reopen Playback before changing it here.");
          tx.abort();
          return;
        }
        try {
          if (!metadata) store.clear();
          else for (const id of head.result?.services || []) if (!metadata.services.includes(id)) store.delete(id);
          for (const [id,data] of Object.entries(sources)) store.put(data,id);
          store.put({...metadata,revision:revision+1},"head");
        } catch(error) { failure=error;tx.abort(); }
      };
      tx.onabort=()=>reject(failure || tx.error || Error("Saving the import failed."));
      tx.oncomplete=()=>{revision++;resolve();};
    });
  }
  return {read,write};
})();
