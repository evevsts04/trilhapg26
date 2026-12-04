// =========================================================================
// 4. INDEXEDDB LOCAL, FIREBASE AUTH + FIRESTORE & CATÁLOGO COMPARTILHADO
// =========================================================================
const LocalDB = {
  dbName: 'TrilhaPG_IBAM_DB',
  storeName: 'kv',
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(this.storeName)) req.result.createObjectStore(this.storeName);
      };
      req.onsuccess = () => { this._db = req.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  },
  async get(key) {
    try {
      const db = await this.open();
      return await new Promise((res, rej) => {
        const tx = db.transaction(this.storeName, 'readonly');
        const req = tx.objectStore(this.storeName).get(key);
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
    } catch (e) { return null; }
  },
  async set(key, val) {
    try {
      const db = await this.open();
      return await new Promise((res, rej) => {
        const tx = db.transaction(this.storeName, 'readwrite');
        tx.objectStore(this.storeName).put(val, key);
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
      });
    } catch (e) { return false; }
  },
  async clear() {
    try {
      const db = await this.open();
      return await new Promise((res, rej) => {
        const tx = db.transaction(this.storeName, 'readwrite');
        tx.objectStore(this.storeName).clear();
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
      });
    } catch (e) { return false; }
  }
};

function chunkArray(arr, size = 120) {
  const list = Array.isArray(arr) ? arr : [];
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function loadLocalState() {
  const saved = await LocalDB.get('app_state');
  if (saved && typeof saved === 'object') {
    const base = createEmptyState();
    state = {
      ...base,
      ...saved,
      profileName: typeof saved.profileName === 'string' ? saved.profileName : '',
      modoIntensivo: typeof saved.modoIntensivo === 'boolean' ? saved.modoIntensivo : false,
      stats: { ...base.stats, ...(saved.stats || {}) },
      settings: { ...base.settings, ...(saved.settings || {}) },
      discStats: saved.discStats || {},
      customDisciplines: Array.isArray(saved.customDisciplines) ? saved.customDisciplines : [],
      edital: Array.isArray(saved.edital) ? saved.edital : [],
      questionBank: Array.isArray(saved.questionBank) ? saved.questionBank : [],
      userFlashcards: Array.isArray(saved.userFlashcards) ? saved.userFlashcards : [],
      adminFlashcardsCatalog: Array.isArray(saved.adminFlashcardsCatalog) ? saved.adminFlashcardsCatalog : [],
      fcSrs: saved.fcSrs && typeof saved.fcSrs === 'object' ? saved.fcSrs : {},
      customExams: Array.isArray(saved.customExams) ? saved.customExams : [],
      examHistory: Array.isArray(saved.examHistory) ? saved.examHistory : []
    };
  } else {
    state = createEmptyState();
  }
  rebuildQuestionBank();
}

let saveTimer = null;
function persistState(syncCloud = true, markCatalogDirty = false) {
  state.updatedAt = Date.now();
  if (markCatalogDirty && isAdminUser()) {
    state.hasUnpublishedChanges = true;
  }
  rebuildQuestionBank();
  LocalDB.set('app_state', state);
  if (syncCloud && CloudSync.isSignedIn()) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => CloudSync.pushAll(false), 1200);
  }
}

let fbAuth = null;
let fbDb = null;
let currentUser = null;

function isValidFirebaseConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  return ['apiKey', 'authDomain', 'projectId'].every((k) => {
    const v = String(cfg[k] || '').trim();
    return v.length > 5 && !v.includes('COLE_') && !v.includes('SEU_PROJETO') && !v.includes('SUA_');
  });
}

function getActiveFirebaseConfig() {
  if (isValidFirebaseConfig(DEFAULT_FIREBASE_CONFIG)) return DEFAULT_FIREBASE_CONFIG;
  try {
    const saved = JSON.parse(localStorage.getItem(LS_KEYS.FB_CFG) || 'null');
    if (isValidFirebaseConfig(saved)) return saved;
    if (saved) localStorage.removeItem(LS_KEYS.FB_CFG);
  } catch (e) { localStorage.removeItem(LS_KEYS.FB_CFG); }
  return null;
}

function enforceAuthGate(user) {
  const gate = document.getElementById('auth-gate');
  const shell = document.getElementById('app-shell');
  const loading = document.getElementById('gate-loading');
  const form = document.getElementById('gate-form');
  if (user) {
    gate.classList.add('hidden');
    shell.classList.remove('hidden');
    shell.classList.add('flex');
  } else {
    shell.classList.add('hidden');
    shell.classList.remove('flex');
    gate.classList.remove('hidden');
    if (loading) loading.classList.add('hidden');
    if (form) form.classList.remove('hidden');
  }
}

function initFirebase() {
  const cfg = getActiveFirebaseConfig();
  if (!cfg || typeof firebase === 'undefined') { enforceAuthGate(null); return false; }
  try {
    if (!firebase.apps.length) firebase.initializeApp(cfg);
    fbAuth = firebase.auth();
    fbDb = firebase.firestore();
    fbAuth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
    fbAuth.onAuthStateChanged(async (user) => {
      currentUser = user;
      if (user && !state.profileName && user.displayName) {
        state.profileName = user.displayName;
      }
      updateAuthBadges();
      enforceAuthGate(user);
      if (user) {
        await CloudSync.pullAll();
        await CloudSync.pullGlobalCatalog(true);
        App.render();
      }
    });
    return true;
  } catch (e) { enforceAuthGate(null); return false; }
}

function setSyncLabel(txt) {
  document.querySelectorAll('.js-sync-status').forEach((el) => (el.textContent = txt));
}

function updateAuthBadges() {
  const admin = isAdminUser();
  document.querySelectorAll('.js-admin-only').forEach((el) => el.classList.toggle('hidden', !admin));
  const prefix = admin ? '👑 Admin • ' : '☁️ ';
  const label = currentUser ? `${prefix}${currentUser.email || currentUser.displayName || 'Conectado'}` : '🔒 Não autenticado';
  const short = currentUser ? `${admin ? '👑 ' : '☁️ '}${(state.profileName || currentUser.displayName || currentUser.email || 'Conta').split('@')[0]}` : '🔒 Entrar';
  document.querySelectorAll('.js-auth-label').forEach((el) => (el.textContent = label));
  document.querySelectorAll('.js-auth-short').forEach((el) => (el.textContent = short));
}

const CloudSync = {
  isSignedIn() { return !!(fbDb && currentUser); },

  async syncCollectionChunks(colRef, items, prefix = 'batch', chunkSize = 120) {
    const chunks = chunkArray(items, chunkSize);
    const snap = await colRef.get();
    const validIds = new Set(chunks.map((_, idx) => `${prefix}_${idx}`));
    const ops = [];
    snap.forEach((doc) => {
      if (!validIds.has(doc.id)) ops.push({ type: 'delete', ref: doc.ref });
    });
    chunks.forEach((part, idx) => {
      ops.push({
        type: 'set',
        ref: colRef.doc(`${prefix}_${idx}`),
        data: sanitizeFirestoreData({ index: idx, items: part, updatedAt: Date.now() })
      });
    });
    for (let i = 0; i < ops.length; i += 350) {
      const batch = fbDb.batch();
      ops.slice(i, i + 350).forEach((op) => {
        if (op.type === 'delete') batch.delete(op.ref);
        else batch.set(op.ref, op.data);
      });
      await batch.commit();
    }
  },

  async readCollectionChunks(colRef) {
    const snap = await colRef.get();
    const docs = [];
    snap.forEach((d) => docs.push({ id: d.id, ...d.data() }));
    docs.sort((a, b) => (a.index ?? 0) - (b.index ?? 0) || a.id.localeCompare(b.id));
    const merged = [];
    docs.forEach((d) => {
      if (Array.isArray(d.items)) merged.push(...d.items);
    });
    return merged;
  },

  async pushAll(showFeedback = true) {
    if (!this.isSignedIn()) return false;
    try {
      setSyncLabel('⏳ Sincronizando...');
      const userRef = fbDb.collection('users').doc(currentUser.uid);
      const dadosRef = userRef.collection('ibam_dados');
      const trilhasCol = userRef.collection('ibam_trilhas');
      const questoesCol = userRef.collection('ibam_questoes');
      const fcCol = userRef.collection('ibam_flashcards');

      await Promise.all([
        dadosRef.doc('meta').set(sanitizeFirestoreData({
          profileName: state.profileName || '',
          customDisciplines: state.customDisciplines || [],
          edital: state.edital || [],
          customExams: state.customExams || [],
          selectedRole: state.selectedRole || 'all',
          modoIntensivo: !!state.modoIntensivo,
          hasUnpublishedChanges: !!state.hasUnpublishedChanges,
          settings: state.settings || {},
          updatedAt: state.updatedAt || Date.now()
        })),
        dadosRef.doc('resultados').set(sanitizeFirestoreData({
          progress: state.progress || {},
          srs: state.srs || {},
          fcSrs: state.fcSrs || {},
          errors: state.errors || [],
          discStats: state.discStats || {},
          examHistory: state.examHistory || [],
          activeExamDraft: state.activeExamDraft || null,
          stats: state.stats || {},
          updatedAt: state.updatedAt || Date.now()
        }))
      ]);

      const existingSnap = await trilhasCol.get();
      const currentIds = new Set((state.trails || []).map((t) => String(t.id)));
      const ops = [];
      existingSnap.forEach((doc) => { if (!currentIds.has(doc.id)) ops.push({ type: 'delete', ref: doc.ref }); });
      (state.trails || []).forEach((t) => {
        const safeId = String(t.id || uid('tr')).replace(/\//g, '_');
        ops.push({ type: 'set', ref: trilhasCol.doc(safeId), data: sanitizeFirestoreData({ ...t, id: safeId }) });
      });

      for (let i = 0; i < ops.length; i += 350) {
        const batch = fbDb.batch();
        ops.slice(i, i + 350).forEach((op) => {
          if (op.type === 'delete') batch.delete(op.ref);
          else batch.set(op.ref, op.data);
        });
        await batch.commit();
      }

      await Promise.all([
        this.syncCollectionChunks(questoesCol, state.questionBank || [], 'bank', 120),
        this.syncCollectionChunks(fcCol, state.userFlashcards || [], 'ufc', 150)
      ]);

      setSyncLabel(state.hasUnpublishedChanges && isAdminUser() ? '⚠️ Alterações pendentes' : '✅ Nuvem atualizada');
      if (showFeedback) showToast('Sincronizado com o Firebase!', 'success');
      return true;
    } catch (e) {
      console.error('Erro CloudSync.pushAll:', e);
      setSyncLabel('⚠️ Erro na nuvem');
      if (showFeedback) showToast(`Erro ao sincronizar: ${e.message || e.code}`, 'error');
      return false;
    }
  },

  async pullAll() {
    if (!this.isSignedIn()) return;
    try {
      setSyncLabel('⏳ Baixando nuvem...');
      const userRef = fbDb.collection('users').doc(currentUser.uid);
      const [metaSnap, resSnap, trilhasSnap, bankItems, userFcItems] = await Promise.all([
        userRef.collection('ibam_dados').doc('meta').get(),
        userRef.collection('ibam_dados').doc('resultados').get(),
        userRef.collection('ibam_trilhas').get(),
        this.readCollectionChunks(userRef.collection('ibam_questoes')),
        this.readCollectionChunks(userRef.collection('ibam_flashcards'))
      ]);

      if (!metaSnap.exists && trilhasSnap.empty && bankItems.length === 0 && userFcItems.length === 0) {
        await this.pushAll(false);
        return;
      }

      const cloudTrails = [];
      trilhasSnap.forEach((d) => cloudTrails.push(d.data()));
      const meta = metaSnap.exists ? metaSnap.data() : {};
      const res = resSnap.exists ? resSnap.data() : {};
      const cloudUpdated = Math.max(meta.updatedAt || 0, res.updatedAt || 0);

      if (cloudUpdated >= (state.updatedAt || 0) || cloudTrails.length > 0 || bankItems.length > 0 || userFcItems.length > 0) {
        state.trails = cloudTrails.sort((a, b) => (a.order || 0) - (b.order || 0));
        if (bankItems.length > 0) state.questionBank = bankItems;
        if (userFcItems.length > 0) state.userFlashcards = userFcItems;
        if (typeof meta.profileName === 'string' && meta.profileName) state.profileName = meta.profileName;
        if (Array.isArray(meta.customDisciplines)) state.customDisciplines = meta.customDisciplines;
        if (Array.isArray(meta.edital)) state.edital = meta.edital;
        if (Array.isArray(meta.customExams)) state.customExams = meta.customExams;
        if (typeof meta.modoIntensivo === 'boolean') state.modoIntensivo = meta.modoIntensivo;
        if (typeof meta.hasUnpublishedChanges === 'boolean') state.hasUnpublishedChanges = meta.hasUnpublishedChanges;
        if (meta.selectedRole) state.selectedRole = meta.selectedRole;
        if (meta.settings) state.settings = { ...state.settings, ...meta.settings };
        if (res.progress) state.progress = res.progress;
        if (res.srs) state.srs = res.srs;
        if (res.fcSrs) state.fcSrs = res.fcSrs;
        if (Array.isArray(res.errors)) state.errors = res.errors;
        if (res.discStats) state.discStats = res.discStats;
        if (Array.isArray(res.examHistory)) state.examHistory = res.examHistory;
        if (res.activeExamDraft !== undefined) state.activeExamDraft = res.activeExamDraft;
        if (res.stats) state.stats = { ...state.stats, ...res.stats };
        state.updatedAt = cloudUpdated || Date.now();
        await LocalDB.set('app_state', state);
        rebuildQuestionBank();
      }
      setSyncLabel(state.hasUnpublishedChanges && isAdminUser() ? '⚠️ Alterações pendentes' : '✅ Nuvem conectada');
    } catch (e) {
      console.error('Erro CloudSync.pullAll:', e);
      setSyncLabel('⚠️ Erro na nuvem');
    }
  },

  async publishGlobalCatalog() {
    if (!this.isSignedIn() || !isAdminUser()) {
      showToast('🔒 Apenas o Administrador pode publicar no catálogo compartilhado.', 'error');
      return false;
    }
    try {
      setSyncLabel('⏳ Publicando catálogo...');
      const pubMetaRef = fbDb.collection('ibam_public_meta').doc('catalog');
      const pubTrailsCol = fbDb.collection('ibam_public_trilhas');
      const pubBankCol = fbDb.collection('ibam_public_questoes');
      const pubFcCol = fbDb.collection('ibam_public_flashcards');
      const publicExams = (state.customExams || []).map((ex) => ({ ...ex, isOfficialPublic: true }));

      await pubMetaRef.set(sanitizeFirestoreData({
        customDisciplines: state.customDisciplines || [],
        edital: state.edital || [],
        customExams: publicExams,
        publishedBy: currentUser.email,
        publishedAt: Date.now()
      }));

      const existingSnap = await pubTrailsCol.get();
      const currentIds = new Set((state.trails || []).map((t) => String(t.id)));
      const ops = [];
      existingSnap.forEach((doc) => { if (!currentIds.has(doc.id)) ops.push({ type: 'delete', ref: doc.ref }); });
      (state.trails || []).forEach((t) => {
        const safeId = String(t.id || uid('tr')).replace(/\//g, '_');
        ops.push({ type: 'set', ref: pubTrailsCol.doc(safeId), data: sanitizeFirestoreData({ ...t, id: safeId, isOfficialPublic: true }) });
      });

      for (let i = 0; i < ops.length; i += 350) {
        const batch = fbDb.batch();
        ops.slice(i, i + 350).forEach((op) => {
          if (op.type === 'delete') batch.delete(op.ref);
          else batch.set(op.ref, op.data);
        });
        await batch.commit();
      }

      const adminCards = state.adminFlashcardsCatalog?.length
        ? state.adminFlashcardsCatalog
        : (state.userFlashcards || []);

      await Promise.all([
        this.syncCollectionChunks(pubBankCol, state.questionBank || [], 'pub_bank', 120),
        this.syncCollectionChunks(pubFcCol, adminCards, 'pub_fc', 150)
      ]);

      state.hasUnpublishedChanges = false;
      persistState(true, false);
      setSyncLabel('✅ Catálogo publicado');
      showToast(`📢 Publicado! ${state.trails.length} trilha(s), ${adminCards.length} flashcard(s) e ${publicExams.length} simulado(s).`, 'success');
      App.render();
      return true;
    } catch (e) {
      console.error('Erro publishGlobalCatalog:', e);
      setSyncLabel('⚠️ Erro ao publicar');
      showToast(`Erro ao publicar: ${e.message || e.code}`, 'error');
      return false;
    }
  },

  async pullGlobalCatalog(silent = true) {
    if (!this.isSignedIn()) return 0;
    if (isAdminUser() && state.hasUnpublishedChanges) return 0;
    try {
      const [metaSnap, trailsSnap, pubBankItems, pubFcItems] = await Promise.all([
        fbDb.collection('ibam_public_meta').doc('catalog').get(),
        fbDb.collection('ibam_public_trilhas').get(),
        this.readCollectionChunks(fbDb.collection('ibam_public_questoes')),
        this.readCollectionChunks(fbDb.collection('ibam_public_flashcards'))
      ]);
      let mergedCount = 0;
      if (metaSnap.exists) {
        const pubMeta = metaSnap.data();
        if (Array.isArray(pubMeta.customDisciplines)) {
          pubMeta.customDisciplines.forEach((cd) => {
            const idx = state.customDisciplines.findIndex((x) => x.id === cd.id);
            if (idx >= 0) state.customDisciplines[idx] = cd;
            else state.customDisciplines.push(cd);
          });
        }
        if (Array.isArray(pubMeta.edital)) {
          state.edital = pubMeta.edital;
        }
        if (Array.isArray(pubMeta.customExams)) {
          if (isAdminUser() && !state.hasUnpublishedChanges) {
            state.customExams = pubMeta.customExams.map((pe) => ({ ...pe, isOfficialPublic: true }));
          } else {
            pubMeta.customExams.forEach((pe) => {
              const flagged = { ...pe, isOfficialPublic: true };
              const idx = state.customExams.findIndex((x) => x.id === flagged.id);
              if (idx >= 0) state.customExams[idx] = flagged;
              else { state.customExams.push(flagged); mergedCount++; }
            });
          }
        }
      }
      if (!trailsSnap.empty) {
        trailsSnap.forEach((doc) => {
          const pt = { ...doc.data(), isOfficialPublic: true };
          const idx = state.trails.findIndex((x) => x.id === pt.id);
          if (idx >= 0) state.trails[idx] = pt;
          else { state.trails.push(pt); mergedCount++; }
        });
        state.trails.sort((a, b) => (a.order || 0) - (b.order || 0));
      }
      if (pubBankItems.length > 0) {
        if (!Array.isArray(state.questionBank)) state.questionBank = [];
        const existingById = new Map(state.questionBank.map((q) => [String(q.id), q]));
        pubBankItems.forEach((bq) => {
          if (!existingById.has(String(bq.id))) {
            existingById.set(String(bq.id), bq);
            mergedCount++;
          }
        });
        state.questionBank = Array.from(existingById.values());
      }
      if (pubFcItems.length > 0) {
        state.adminFlashcardsCatalog = pubFcItems;
      }
      if (mergedCount > 0 || !trailsSnap.empty || metaSnap.exists || pubBankItems.length > 0 || pubFcItems.length > 0) {
        rebuildQuestionBank();
        await LocalDB.set('app_state', state);
        if (!silent) showToast(`🌐 Catálogo sincronizado (${state.trails.length} trilhas, ${pubFcItems.length} flashcards na base).`, 'success');
      }
      return mergedCount;
    } catch (e) {
      if (!silent) showToast('Erro ao ler catálogo oficial: ' + e.message, 'warn');
      return 0;
    }
  },

  async wipeCloud() {
    if (!this.isSignedIn()) return;
    const userRef = fbDb.collection('users').doc(currentUser.uid);
    const [trilhasSnap, bankSnap, fcSnap] = await Promise.all([
      userRef.collection('ibam_trilhas').get(),
      userRef.collection('ibam_questoes').get(),
      userRef.collection('ibam_flashcards').get()
    ]);
    const docs = [...trilhasSnap.docs, ...bankSnap.docs, ...fcSnap.docs];
    for (let i = 0; i < docs.length; i += 350) {
      const batch = fbDb.batch();
      docs.slice(i, i + 350).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    const adminDirty = isAdminUser();
    state.hasUnpublishedChanges = adminDirty;
    await userRef.collection('ibam_dados').doc('meta').set(sanitizeFirestoreData({
      profileName: '', customDisciplines: [], edital: [], customExams: [], selectedRole: 'all', modoIntensivo: false, hasUnpublishedChanges: adminDirty, settings: state.settings, updatedAt: Date.now()
    }));
    await userRef.collection('ibam_dados').doc('resultados').set(sanitizeFirestoreData({
      progress: {}, srs: {}, fcSrs: {}, errors: [], discStats: {}, examHistory: [], activeExamDraft: null, stats: state.stats, updatedAt: Date.now()
    }));
  }
};

const Modal = {
  open(html) {
    document.getElementById('modal-box').innerHTML = html;
    document.getElementById('modal-backdrop').classList.remove('hidden');
  },
  close() { document.getElementById('modal-backdrop').classList.add('hidden'); }
};

function formatAuthError(err) {
  const map = {
    'auth/invalid-credential': 'E-mail ou senha incorretos.',
    'auth/user-not-found': 'Usuário não encontrado.',
    'auth/wrong-password': 'Senha incorreta.',
    'auth/email-already-in-use': 'Este e-mail já está cadastrado.',
    'auth/weak-password': 'A senha deve ter pelo menos 6 caracteres.',
    'auth/popup-blocked': 'Pop-up bloqueado pelo navegador. Libere pop-ups ou use E-mail/Senha.',
    'auth/unauthorized-domain': 'Domínio não autorizado no Firebase Console.'
  };
  return map[err?.code] || err?.message || 'Erro na autenticação.';
}

const AuthUI = {
  openAccountModal() {
    if (!currentUser) return;
    const admin = isAdminUser();
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-lg">${admin ? '👑 Conta Administrador' : '☁️ Conta Conectada'}</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <div class="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs space-y-1">
          <p class="font-extrabold text-emerald-700 dark:text-emerald-300">${escHtml(currentUser.email || currentUser.displayName)}</p>
          <p class="text-slate-500">Perfil: <strong>${admin ? 'Administrador' : 'Estudante'}</strong></p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" onclick="CloudSync.pushAll(true); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">🔄 Sincronizar</button>
          ${admin ? `<button type="button" onclick="CloudSync.publishGlobalCatalog(); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-black">📢 Publicar Oficial</button>` : ''}
          <button type="button" onclick="AuthUI.logout()" class="w-full py-2.5 rounded-xl bg-rose-600 text-white text-xs font-extrabold">🔒 Sair (Bloquear App)</button>
        </div>
      </div>
    `);
  },
  async loginGoogle() {
    if (!fbAuth) return;
    const errEl = document.getElementById('gate-err');
    if (errEl) errEl.classList.add('hidden');
    try {
      await fbAuth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
      showToast('Bem-vindo ao TrilhaPG!', 'success');
    } catch (e) { if (errEl) { errEl.textContent = formatAuthError(e); errEl.classList.remove('hidden'); } }
  },
  async loginEmail(isSignup) {
    if (!fbAuth) return;
    const email = (document.getElementById('gate-email')?.value || '').trim();
    const pass = document.getElementById('gate-pass')?.value || '';
    const errEl = document.getElementById('gate-err');
    if (!email || pass.length < 6) {
      errEl.textContent = 'Informe e-mail válido e senha com ao menos 6 caracteres.';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    try {
      if (isSignup) await fbAuth.createUserWithEmailAndPassword(email, pass);
      else await fbAuth.signInWithEmailAndPassword(email, pass);
      showToast(isSignup ? 'Conta criada!' : 'Login efetuado!', 'success');
    } catch (e) { errEl.textContent = formatAuthError(e); errEl.classList.remove('hidden'); }
  },
  async logout() {
    if (fbAuth) await fbAuth.signOut();
    Modal.close();
    enforceAuthGate(null);
  }
};