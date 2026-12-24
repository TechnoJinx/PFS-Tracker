// PFS Tracker — cloud sync between devices (Firebase Auth + Firestore).
// Data model: users/{uid}/records/{collection__id} = { k, d, u, x }
//   k = 'sessions/abc' · d = the record (null when deleted) · u = last-changed time (ms) · x = deleted
// Newest change to each record wins, so edits on two devices merge record by record.
(() => {
  const $ = s => document.querySelector(s);
  const APP = window.PFS;
  if (!APP) return;
  const state = { signedIn: false, user: null, busy: false, lastSync: 0, error: '', unsub: null, pending: new Set(), timer: null };
  window.PFS_SYNC = state;

  // ---------- UI ----------
  const ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 10 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(t).toLocaleString(); };
  function show(msg) {
    $('#syncOut').hidden = state.signedIn || !backend;
    $('#syncIn').hidden = !state.signedIn;
    let text = msg;
    if (!text) {
      if (!backend) text = "Sync isn't set up yet. Add your Firebase settings to firebase-config.js in the GitHub repo (see the setup steps).";
      else if (!state.signedIn) text = 'Not signed in. Sign in to keep your phone and computer in step.';
      else if (state.error) text = `Signed in as ${state.user.email || 'you'} · ⚠ ${state.error}`;
      else if (!navigator.onLine) text = `Signed in as ${state.user.email || 'you'} · offline — changes will sync when you're back online.`;
      else if (state.busy) text = `Signed in as ${state.user.email || 'you'} · syncing…`;
      else text = `Signed in as ${state.user.email || 'you'} · synced ${state.lastSync ? ago(state.lastSync) : '—'}`;
    }
    $('#syncStatus').textContent = text;
  }
  setInterval(() => { if (state.signedIn && !state.busy) show(); }, 30000);

  const friendly = e => {
    const c = String((e && e.code) || '').replace(/^firestore\//, '');
    if (/database \(default\) does not exist|does not exist for project/i.test((e && e.message) || '')) return 'No Firestore database yet. Firebase console → Firestore Database → Create database.';
    return ({
      'auth/invalid-credential': 'Wrong email or password.', 'auth/wrong-password': 'Wrong email or password.',
      'auth/user-not-found': 'No account with that email — tap Create account.', 'auth/email-already-in-use': 'That email already has an account — tap Sign in.',
      'auth/weak-password': 'Password needs at least 6 characters.', 'auth/invalid-email': "That email address doesn't look right.",
      'auth/missing-password': 'Enter a password.', 'auth/too-many-requests': 'Too many tries — wait a minute and try again.',
      'auth/network-request-failed': "Can't reach the sign-in server. Are you online?",
      'auth/operation-not-allowed': 'That sign-in method is turned off in the Firebase console (Authentication → Sign-in method).',
      'auth/unauthorized-domain': 'This website isn’t authorized in Firebase. Add it under Authentication → Settings → Authorized domains.',
      'auth/popup-blocked': 'The sign-in popup was blocked. Allow popups for this site, or use email and password.',
      'auth/popup-closed-by-user': 'Sign-in was cancelled.',
      'permission-denied': 'Firestore rules are blocking access. Publish the rules from the setup steps (Firestore Database → Rules).',
      'not-found': 'No Firestore database yet. Firebase console → Firestore Database → Create database.',
      'failed-precondition': 'Firestore isn’t ready. Firebase console → Firestore Database → Create database, then publish the rules.',
      'timeout': 'Sync is taking too long — Firestore isn’t answering. Usually the Firestore database hasn’t been created yet, or its Rules weren’t published. Check those, then tap Sync now.',
      'unavailable': "Can't reach the sync server right now — will retry."
    })[c] || (e && e.message) || String(e);
  };

  // ---------- backend: Firebase, or a test double ----------
  let backend = null;
  // Shared Firebase loader (also used by scan.js). Loads lib/firebase.js once, starts the app and App Check.
  let fbPromise = null;
  function loadFirebase() {
    if (fbPromise) return fbPromise;
    fbPromise = (async () => {
      const cfg = window.PFS_FIREBASE_CONFIG;
      if (!cfg || !cfg.apiKey || /PASTE/.test(cfg.apiKey) || !cfg.projectId) return null;
      if (!window.FirebaseSDK) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'lib/firebase.js'; s.onload = res; s.onerror = () => rej(new Error("Couldn't load lib/firebase.js — is it in the repo?")); document.head.appendChild(s); });
      const F = window.FirebaseSDK;
      const app = F.getApps().length ? F.getApp() : F.initializeApp(cfg);
      if (cfg.recaptchaSiteKey && !/PASTE/.test(cfg.recaptchaSiteKey) && !window.__pfsAppCheck) {
        try { window.__pfsAppCheck = F.initializeAppCheck(app, { provider: new F.ReCaptchaV3Provider(cfg.recaptchaSiteKey), isTokenAutoRefreshEnabled: true }); }
        catch (e) { console.warn('[app-check]', e); }
      }
      return { F, app, cfg };
    })();
    fbPromise.catch(() => { fbPromise = null; });
    return fbPromise;
  }
  window.PFS_LOAD_FIREBASE = loadFirebase;

  async function makeBackend() {
    if (window.PFS_TEST_BACKEND) return window.PFS_TEST_BACKEND;
    const fb = await loadFirebase();
    if (!fb) return null;
    const { F, app } = fb;
    const auth = F.getAuth(app), fs = F.getFirestore(app);
    const col = uid => F.collection(fs, 'users', uid, 'records');
    const docId = k => k.replace('/', '__');
    const fromDoc = d => { const v = d.data(); return { k: v.k, d: v.x ? null : (v.d || null), u: v.u || 0 }; };
    return {
      onAuth: cb => F.onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, email: u.email } : null)),
      signIn: (e, p) => F.signInWithEmailAndPassword(auth, e, p),
      signUp: (e, p) => F.createUserWithEmailAndPassword(auth, e, p),
      google: () => F.signInWithPopup(auth, new F.GoogleAuthProvider()),
      reset: e => F.sendPasswordResetEmail(auth, e),
      signOut: () => F.signOut(auth),
      list: async uid => (await F.getDocs(col(uid))).docs.map(fromDoc),
      write: async (uid, recs) => {
        for (let i = 0; i < recs.length; i += 400) { // Firestore batches max out at 500 writes
          const b = F.writeBatch(fs);
          recs.slice(i, i + 400).forEach(r => b.set(F.doc(col(uid), docId(r.k)), { k: r.k, u: r.u, x: !r.d, d: r.d ? JSON.parse(JSON.stringify(r.d)) : null }));
          await b.commit();
        }
      },
      listen: (uid, cb, onErr) => F.onSnapshot(col(uid), snap => {
        const changes = snap.docChanges().filter(c => c.type !== 'removed' && !c.doc.metadata.hasPendingWrites).map(c => fromDoc(c.doc));
        if (changes.length) cb(changes);
      }, onErr)
    };
  }

  // ---------- sync engine ----------
  // Firestore waits silently when it can't reach a database, so every call gets a time limit.
  const limit = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);
  // Full reconcile: pull everything, keep the newest of each record, push what the cloud is missing.
  async function reconcile() {
    if (!state.signedIn || state.busy) return;
    state.busy = true; state.error = ''; show();
    try {
      const uid = state.user.uid;
      const remote = await limit(backend.list(uid), 20000);
      const pulled = APP.applyRemote(remote);
      const rmap = new Map(remote.map(r => [r.k, r.u || 0]));
      const push = APP.localRecords().filter(r => {
        const ru = rmap.get(r.k);
        if (ru === undefined) return !(r.k === 'settings/main' && !r.u && !r.d.opId && !r.d.myName); // skip empty untouched settings
        return r.u > ru;
      }).map(r => ({ ...r, u: r.u || Date.now() }));
      if (push.length) await limit(backend.write(uid, push), 30000);
      state.lastSync = Date.now();
      if (pulled || push.length) console.log(`[sync] pulled ${pulled}, pushed ${push.length}`);
      return { pulled, pushed: push.length };
    } catch (e) { state.error = friendly(e); console.warn('[sync]', e); }
    finally { state.busy = false; show(); }
  }
  // Push local edits shortly after they happen.
  function queue(keys) {
    if (!state.signedIn) return;
    keys.forEach(k => state.pending.add(k));
    clearTimeout(state.timer);
    state.timer = setTimeout(flush, 600);
  }
  async function flush() {
    if (!state.signedIn || !state.pending.size) return;
    const keys = new Set(state.pending); state.pending.clear();
    const recs = APP.localRecords().filter(r => keys.has(r.k));
    try { await limit(backend.write(state.user.uid, recs), 30000); state.lastSync = Date.now(); state.error = ''; }
    catch (e) { keys.forEach(k => state.pending.add(k)); state.error = friendly(e); console.warn('[sync]', e); }
    show();
  }
  window.addEventListener('pfs:changed', e => queue(e.detail || []));
  window.addEventListener('online', () => { show(); reconcile().then(flush); });
  window.addEventListener('offline', () => show());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.signedIn) reconcile(); });

  async function startSession(user) {
    state.user = user; state.signedIn = true; state.error = '';
    const r = await reconcile();
    if (r && r.pulled) APP.toast(`Synced — ${r.pulled} update${r.pulled === 1 ? '' : 's'} from your other devices`);
    if (state.unsub) state.unsub();
    state.unsub = backend.listen(user.uid, changes => {
      const n = APP.applyRemote(changes);
      if (n) { state.lastSync = Date.now(); show(); }
    }, e => { state.error = friendly(e); show(); });
  }
  function endSession() {
    if (state.unsub) state.unsub(); state.unsub = null;
    state.signedIn = false; state.user = null; state.pending.clear(); show();
  }

  // ---------- buttons ----------
  const creds = () => [$('#syncEmail').value.trim(), $('#syncPass').value];
  async function act(btn, fn, okMsg) {
    btn.disabled = true;
    try { await fn(); if (okMsg) APP.toast(okMsg); }
    catch (e) { show(friendly(e)); }
    finally { btn.disabled = false; }
  }
  $('#syncSignIn').onclick = e => act(e.target, () => backend.signIn(...creds()));
  $('#syncSignUp').onclick = e => act(e.target, () => backend.signUp(...creds()), 'Account created — syncing');
  // Google uses a popup. Installed home-screen apps (and blocked popups) can leave it hanging silently,
  // so say what's happening and give a way out instead of doing nothing.
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  $('#syncGoogle').onclick = e => {
    show('Opening Google sign-in… finish signing in in the window that opens.');
    const hint = setTimeout(() => { if (!state.signedIn) show(standalone()
      ? 'Still waiting for Google. The installed app sometimes can’t finish Google sign-in — open this site in your regular Chrome browser, sign in with Google there once, then reopen the app. Or use email and password.'
      : 'Still waiting for Google. If no sign-in window appeared, your browser blocked the popup — allow popups for this site (icon at the right of the address bar) and try again.'); }, 12000);
    act(e.target, () => backend.google()).finally(() => clearTimeout(hint));
  };
  $('#syncReset').onclick = e => { const em = creds()[0]; if (!em) { show('Type your email above first, then tap Forgot password.'); return; } act(e.target, () => backend.reset(em), 'Password reset email sent'); };
  $('#syncSignOut').onclick = e => act(e.target, () => backend.signOut(), 'Signed out — data kept on this device');
  $('#syncNow').onclick = async e => { e.target.disabled = true; await flush(); const r = await reconcile(); e.target.disabled = false; if (r) APP.toast(r.pulled || r.pushed ? `Synced · ${r.pulled} in, ${r.pushed} out` : 'Already up to date'); };

  // ---------- start ----------
  makeBackend().then(b => {
    backend = b; show();
    if (b) b.onAuth(u => { if (u) startSession(u); else endSession(); });
  }).catch(e => { backend = null; show(friendly(e)); });
})();
