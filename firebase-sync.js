/* Moj Planer — Firebase Google sign-in and explicit cloud sync.
   Cloud data is never imported or overwritten until the user chooses a direction. */
(() => {
  const firebaseConfig = {
    apiKey: "AIzaSyD1eNiAmafYH94R4Laf3ZW6G9nHU0oDYMA",
    authDomain: "moj-planer-87dc5.firebaseapp.com",
    projectId: "moj-planer-87dc5",
    storageBucket: "moj-planer-87dc5.firebasestorage.app",
    messagingSenderId: "67545890641",
    appId: "1:67545890641:web:3c54c2a041d4be391e9d70"
  };
  const KEYS = [
    'moj-planer-school-years','moj-planer-active-year','moj-planer-schedule-regimes',
    'moj-planer-timetables','moj-planer-classes','moj-planer-class-cards',
    'moj-planer-weekly-assignments','moj-planer-proto-lessons','moj-planer-calendar-entries',
    'moj-planer-unit-overrides','moj-planer-unit-sections','moj-planer-block-periods'
  ];
  let auth, db, user = null, mode = null, applyingCloud = false, unsubscribe = null, saveTimer = null;
  const $ = (id) => document.getElementById(id);
  const status = (message) => { const el=$('cloudStatus'); if(el) el.textContent=message; };
  const snapshot = () => Object.fromEntries(KEYS.map(k => [k, localStorage.getItem(k)]));
  const hasLocalData = () => KEYS.some(k => localStorage.getItem(k) !== null);
  const hasData = (obj) => obj && KEYS.some(k => obj[k] !== null && obj[k] !== undefined);
  function showChooser(cloudData) {
    const overlay = $('overlay');
    const cloudExists = hasData(cloudData);
    overlay.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:520px">
      <div class="modal-top"><span class="kicker">SINHRONIZACIJA PODATAKA</span></div>
      <h2 style="margin-top:10px">Odakle da preuzmemo podatke?</h2>
      <p class="modal-sub">Nećemo ništa automatski prepisati. Izaberi izvor koji treba da bude glavni.</p>
      <div style="display:grid;gap:10px;margin:18px 0">
        <button class="primary" id="cloudUseLocal">Pošalji podatke sa ovog računara u oblak</button>
        <button class="secondary" id="cloudUseRemote" ${cloudExists?'':'disabled'}>Preuzmi podatke iz oblaka na ovaj računar</button>
      </div>
      <p class="modal-sub">${cloudExists?'U oblaku već postoje podaci. Izbor će zameniti podatke na drugoj strani.':'U oblaku još nema sačuvanih podataka. Možeš prvo poslati lokalnu kopiju.'}</p>
      <div class="modal-actions"><button class="secondary" id="cloudCancel">Odustani</button></div>
    </div></div>`;
    $('cloudUseLocal').onclick = async () => { closeModal(); await writeCloud(snapshot()); activateSync(); };
    if (cloudExists) $('cloudUseRemote').onclick = async () => { closeModal(); await applyCloud(cloudData); activateSync(); };
    $('cloudCancel').onclick = closeModal;
  }
  function closeModal(){ if(typeof window.closeModal==='function') window.closeModal(); else $('overlay').innerHTML=''; }
  async function applyCloud(data) {
    applyingCloud = true;
    try {
      KEYS.forEach(k => {
        const value = data && data[k];
        if (typeof value === 'string') localStorage.setItem(k, value);
        else localStorage.removeItem(k);
      });
      location.reload();
    } finally { applyingCloud = false; }
  }
  function docRef(){ return db.collection('users').doc(user.uid).collection('planner').doc('main'); }
  async function writeCloud(data) {
    status('Čuvam podatke u oblaku…');
    await docRef().set({ storage:data, updatedAt:firebase.firestore.FieldValue.serverTimestamp(), schemaVersion:1 });
    status('Podaci su sačuvani u oblaku');
  }
  function activateSync() {
    mode = 'sync';
    if (unsubscribe) unsubscribe();
    unsubscribe = docRef().onSnapshot(async (snap) => {
      if (!snap.exists || applyingCloud) return;
      const remote = snap.data().storage;
      if (!remote || applyingCloud) return;
      const local = snapshot();
      if (JSON.stringify(local) !== JSON.stringify(remote)) {
        // A remote update from another signed-in device wins only after sync was explicitly enabled.
        await applyCloud(remote);
      }
    }, err => { console.error(err); status('Greška pri sinhronizaciji — proveri Firestore pravila'); });
    status('Sinhronizacija je uključena');
  }
  function scheduleSave() {
    if (!user || mode !== 'sync' || applyingCloud) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => writeCloud(snapshot()).catch(err => {
      console.error(err); status('Čuvanje nije uspelo — proveri Firestore pravila');
    }), 900);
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
        const ref=docRef(), snap=await ref.get();
        showChooser(snap.exists ? snap.data().storage : null);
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
    $('cloudLogin').textContent='Izaberi sinhronizaciju';
    status('Prijavljena: '+(user.displayName || user.email || 'Google nalog')+' · izaberi sinhronizaciju');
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