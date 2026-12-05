/* Moj Planer — Firebase Google sign-in and Firestore sync.
   Data is only transferred after the user explicitly chooses a source. */
(() => {
  const firebaseConfig = {
    apiKey: "AIzaSyD1eNiAmafYH94R4lAf3ZW6G9nHUOoDYMA",
    authDomain: "moj-planer-87dc5.firebaseapp.com",
    projectId: "moj-planer-87dc5",
    storageBucket: "moj-planer-87dc5.firebasestorage.app",
    messagingSenderId: "67545890641",
    appId: "1:67545890641:web:3c54c2a041d4be391e9d70"
  };
  const REQUIRED_KEYS = [
    'moj-planer-school-years','moj-planer-active-year','moj-planer-schedule-regimes',
    'moj-planer-timetables','moj-planer-classes','moj-planer-class-cards',
    'moj-planer-weekly-assignments','moj-planer-proto-lessons','moj-planer-calendar-entries',
    'moj-planer-unit-overrides','moj-planer-unit-sections','moj-planer-block-periods'
  ];
  // Optional stores were added in later planner versions. Keep them in cloud
  // snapshots without making older complete backups fail validation.
  const OPTIONAL_KEYS = [
    'moj-planer-extra-subject-units','moj-planer-duties',
    'moj-planer-school-day-status-overrides','moj-planer-schedule-day-overrides',
    'moj-planer-unit-sort-preferences'
  ];
  const KEYS = [...REQUIRED_KEYS,...OPTIONAL_KEYS];
  const SYNC_FLAG = 'moj-planer-cloud-sync-enabled';
  let auth, db, user = null, mode = null, applyingCloud = false, unsubscribe = null, saveTimer = null;
  // Local edits take priority over older Firestore snapshots while saving.
  let localChangeAt = 0, lastCloudWriteAt = 0, localWritePending = false, cloudWriteVersion = 0;
  const $ = (id) => document.getElementById(id);
  const status = (message) => { const el=$('cloudStatus'); if(el) el.textContent=message; };
  const snapshot = () => Object.fromEntries(KEYS.map(k => [k, localStorage.getItem(k)]));
  const hasLocalData = () => KEYS.some(k => localStorage.getItem(k) !== null);
  const hasData = (obj) => !!obj && KEYS.some(k => typeof obj[k] === 'string');
  function validateBackup(data) {
    if (!data || data.type !== 'moj-planer-full-backup' || !data.storage || typeof data.storage !== 'object') {
      throw new Error('Ovo nije prepoznata JSON rezervna kopija Moj planera.');
    }
    const missing = REQUIRED_KEYS.filter(k => typeof data.storage[k] !== 'string');
    if (missing.length) throw new Error('Kopija nema sve potrebne podatke (' + missing.join(', ') + ').');
    const storage = { ...data.storage };
    OPTIONAL_KEYS.forEach(k => { if (typeof storage[k] !== 'string') storage[k] = null; });
    return storage;
  }
  function showChooser(cloudData) {
    const overlay = $('overlay');
    const cloudExists = hasData(cloudData);
    overlay.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:540px">
      <div class="modal-top"><span class="kicker">SINHRONIZACIJA PODATAKA</span></div>
      <h2 style="margin-top:10px">Izaberi izvor podataka</h2>
      <p class="modal-sub">Pre prenosa proveri šta želiš da bude glavna kopija. Ništa se ne prepisuje bez tvog izbora.</p>
      <div style="display:grid;gap:9px;margin:18px 0">
        <button class="primary" id="cloudImportBackup">Uvezi JSON rezervnu kopiju u oblak</button>
        <button class="secondary" id="cloudUseLocal" ${hasLocalData()?'':'disabled'}>Pošalji podatke sa ovog računara u oblak</button>
        <button class="secondary" id="cloudUseRemote" ${cloudExists?'':'disabled'}>Preuzmi podatke iz oblaka na ovaj računar</button>
      </div>
      <p class="modal-sub">${cloudExists?'U oblaku već postoje podaci. Uvoz JSON-a ili slanje lokalnih podataka zameniće postojeću kopiju u oblaku.':'U oblaku još nema podataka. Možeš uvesti JSON rezervnu kopiju ili poslati podatke sa ovog računara.'}</p>
      <div class="modal-actions"><button class="secondary" id="cloudCancel">Odustani</button></div>
      <input id="cloudBackupFile" type="file" accept=".json,application/json" style="display:none">
    </div></div>`;
    $('cloudImportBackup').onclick = () => $('cloudBackupFile').click();
    $('cloudBackupFile').onchange = async (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const storage = validateBackup(parsed);
        if (cloudExists && !confirm('U oblaku već postoje podaci. Da li sigurno želiš da ih zameniš podacima iz izabrane JSON kopije?')) return;
        closeModal();
        status('Uvozim rezervnu kopiju u oblak…');
        await writeCloud(storage);
        localStorage.setItem(SYNC_FLAG, 'yes');
        await applyCloud(storage);
      } catch (e) {
        console.error(e);
        alert(e.message || 'JSON kopija nije mogla da se uveze.');
      }
    };
    $('cloudUseLocal').onclick = async () => {
      if (!hasLocalData()) return;
      if (cloudExists && !confirm('Ovo će zameniti podatke koji su trenutno u oblaku. Nastaviti?')) return;
      try { closeModal(); await writeCloud(snapshot()); localStorage.setItem(SYNC_FLAG,'yes'); activateSync(); }
      catch(e) { console.error(e); status('Slanje u oblak nije uspelo: '+e.message); }
    };
    if (cloudExists) $('cloudUseRemote').onclick = async () => {
      if (!confirm('Podaci sa ovog računara biće zamenjeni podacima iz oblaka. Nastaviti?')) return;
      closeModal();
      localStorage.setItem(SYNC_FLAG,'yes');
      await applyCloud(cloudData);
    };
    $('cloudCancel').onclick = closeModal;
  }
  function closeModal(){ if(typeof window.closeModal==='function') window.closeModal(); else $('overlay').innerHTML=''; }
  async function applyCloud(data) {
    applyingCloud = true;
    window.__PLANNER_EXTERNAL_RESTORE = true;
    try {
      KEYS.forEach(k => {
        const value = data && data[k];
        if (typeof value === 'string') localStorage.setItem(k, value);
        else localStorage.removeItem(k);
      });
      location.reload();
    } finally {
      applyingCloud = false;
      window.__PLANNER_EXTERNAL_RESTORE = false;
    }
  }
  function docRef(){ return db.collection('users').doc(user.uid).collection('planner').doc('main'); }
  async function writeCloud(data) {
    status('Čuvam podatke u oblaku…');
    await docRef().set({ storage:data, updatedAt:firebase.firestore.FieldValue.serverTimestamp(), schemaVersion:1 });
    lastCloudWriteAt = Date.now();
    status('Podaci su sačuvani u oblaku');
  }
  function activateSync() {
    if (!user || mode === 'sync') return;
    mode = 'sync';
    if (unsubscribe) unsubscribe();
    unsubscribe = docRef().onSnapshot(async (snap) => {
      if (!snap.exists || applyingCloud) return;
      const remote = snap.data().storage;
      if (!remote || applyingCloud) return;
      // Ignore stale/echo snapshots during a local edit and immediately after
      // writing it. Otherwise an older cloud copy can undo a successful restore.
      if (localWritePending || Date.now() - localChangeAt < 7000 || Date.now() - lastCloudWriteAt < 7000) return;
      const local = snapshot();
      // Compare values in a fixed key order; Firestore may return object keys
      // in a different order, which must not trigger a reload loop.
      const differs = KEYS.some(k => (local[k] ?? null) !== (typeof remote[k] === 'string' ? remote[k] : null));
      if (differs) {
        await applyCloud(remote);
      }
    }, err => { console.error(err); status('Greška pri sinhronizaciji — proveri Firestore pravila'); });
    status('Sinhronizacija je uključena');
  }
  function scheduleSave() {
    if (!user || mode !== 'sync' || applyingCloud) return;
    localChangeAt = Date.now();
    localWritePending = true;
    const version = ++cloudWriteVersion;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await writeCloud(snapshot());
        if (version === cloudWriteVersion) localWritePending = false;
      } catch(err) {
        console.error(err);
        if (version === cloudWriteVersion) localWritePending = false;
        status('Čuvanje nije uspelo — lokalne izmene su sačuvane, proveri vezu sa oblakom');
      }
    }, 900);
  }
  function addControls() {
    const host = document.querySelector('.top-actions');
    if (!host || $('cloudLogin')) return;
    const wrap = document.createElement('div');
    wrap.style.cssText='display:flex;align-items:center;gap:8px;flex-wrap:wrap';
    wrap.innerHTML='<span id="cloudStatus" style="font-size:11px;color:#748196">Oblak nije povezan</span><button id="cloudLogin" class="secondary" type="button">Prijava Google nalogom</button>';
    host.insertBefore(wrap, host.querySelector('.top-avatar'));
    $('cloudLogin').addEventListener('click', async () => {
      if (!user) {
        try { const provider = new firebase.auth.GoogleAuthProvider(); await auth.signInWithPopup(provider); }
        catch(e) { console.error(e); status(e.code==='auth/unauthorized-domain'?'Domen nije dozvoljen u Firebase-u':'Prijava nije uspela: '+e.message); }
      } else {
        try { const snap=await docRef().get(); showChooser(snap.exists ? snap.data().storage : null); }
        catch(e) { console.error(e); status('Ne mogu da pročitam podatke iz oblaka: '+e.message); }
      }
    });
  }
  function watchLocalStorage() {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key,value) {
      original.call(this,key,value);
      if (this === localStorage && KEYS.includes(String(key))) scheduleSave();
    };
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function(key) {
      remove.call(this,key);
      if (this === localStorage && KEYS.includes(String(key))) scheduleSave();
    };
  }
  function authChanged(currentUser) {
    user=currentUser;
    if (!user) {
      mode=null; if(unsubscribe) unsubscribe(); unsubscribe=null;
      $('cloudLogin').textContent='Prijava Google nalogom';
      status('Oblak nije povezan');
      return;
    }
    $('cloudLogin').textContent='Sinhronizacija';
    if (localStorage.getItem(SYNC_FLAG)==='yes') activateSync();
    else status('Prijavljena: '+(user.displayName || user.email || 'Google nalog')+' · izaberi sinhronizaciju');
  }
  function start() {
    addControls();
    watchLocalStorage();
    try {
      if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
      auth=firebase.auth(); db=firebase.firestore();
      auth.onAuthStateChanged(authChanged);
    } catch(e) { console.error(e); status('Firebase nije mogao da se pokrene'); }
  }
  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();