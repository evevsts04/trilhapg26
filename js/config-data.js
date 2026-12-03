// =========================================================================
// 1. CHAVES DO FIREBASE & LISTA DE ADMINISTRADORES (WHITELIST ADMIN)
// =========================================================================
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyCE61zHIZ6tIh31kwY_1A3BMcqREGXDQNg",
  authDomain: "trilhapg-765e5.firebaseapp.com",
  projectId: "trilhapg-765e5",
  storageBucket: "trilhapg-765e5.firebasestorage.app",
  messagingSenderId: "597875738975",
  appId: "1:597875738975:web:b3e47332af4041c6c28eea"
};

const ADMIN_EMAILS = [
  "everaldo.vsantos@gmail.com"
];

const MAX_QUESTIONS_PER_TRAIL = 50;

function isAdminUser() {
  if (!currentUser || !currentUser.email) return false;
  const mail = currentUser.email.trim().toLowerCase();
  return ADMIN_EMAILS.some((e) => e.trim().toLowerCase() === mail);
}

// =========================================================================
// 2. INSTALADOR PWA
// =========================================================================
const PWAInstaller = {
  deferredPrompt: null,
  isInstalled: false,

  init() {
    this.isInstalled = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      this.updateButtons();
    });
    window.addEventListener('appinstalled', () => {
      this.deferredPrompt = null;
      this.isInstalled = true;
      this.updateButtons();
      showToast('🎉 TrilhaPG instalado com sucesso!', 'success');
    });
    this.updateButtons();
  },

  updateButtons() {
    document.querySelectorAll('.js-install-btn').forEach((btn) => btn.classList.remove('hidden'));
  },

  async promptInstall() {
    if (this.isInstalled) {
      showToast('✅ O TrilhaPG já está instalado neste dispositivo.', 'info');
      return;
    }
    if (this.deferredPrompt) {
      this.deferredPrompt.prompt();
      const { outcome } = await this.deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        this.deferredPrompt = null;
        this.isInstalled = true;
        this.updateButtons();
      }
      return;
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">📲 Instalar TrilhaPG</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <div class="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          ${isIOS
            ? `<p><strong>No iPhone / iPad (Safari):</strong> Toque no botão <strong>Compartilhar</strong> e depois em <strong>"Adicionar à Tela de Início"</strong>.</p>`
            : `<p><strong>No Chrome / Edge (PC ou Android):</strong> Abra o menu do navegador (<strong>⋮</strong> ou <strong>⋯</strong>) e clique em <strong>"Instalar aplicativo"</strong> ou <strong>"Adicionar à tela inicial"</strong>. Em ambientes sem HTTPS (exceto localhost), o navegador pode exigir HTTPS para exibir o prompt automático.</p>`
          }
        </div>
        <button type="button" onclick="Modal.close()" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">Entendi</button>
      </div>
    `);
  }
};

// =========================================================================
// 3. CARGOS, DIFICULDADES, EDITAL, DISCIPLINAS & ÍNDICES
// =========================================================================
const EXAM_DATE_ISO = '2027-02-21';

const ROLES = [
  { id: 'all', label: '🔀 Ambos os Cargos (AG + ACE)' },
  { id: 'ag_adm', label: '🏢 Agente Administrativo (AG)' },
  { id: 'ace', label: '🦟 Agente de Combate às Endemias (ACE)' }
];

const DIFFICULTY_LEVELS = [
  { id: 'all', label: 'Todas as Dificuldades' },
  { id: 'facil', label: '🟢 Fácil' },
  { id: 'medio', label: '🟡 Médio' },
  { id: 'dificil', label: '🔴 Difícil' }
];

function normalizeRoleCode(roleVal) {
  const s = String(roleVal || '').trim().toUpperCase();
  if (['AGENTE_ADMINISTRATIVO', 'AG_ADM', 'AG', 'ADM', 'ADMIN'].includes(s)) return 'ag_adm';
  if (['AGENTE_COMBATE_ENDEMIAS', 'AGENTE_DE_COMBATE_AS_ENDEMIAS', 'ACE', 'ENDEMIAS'].includes(s)) return 'ace';
  if (['ALL', 'AMBOS', 'GERAL'].includes(s)) return 'all';
  return 'all';
}

function normalizeRolesArray(cargoVal) {
  if (Array.isArray(cargoVal)) {
    const mapped = cargoVal.map((c) => normalizeRoleCode(c)).filter((c) => c === 'ag_adm' || c === 'ace');
    if (mapped.length) return Array.from(new Set(mapped));
    if (cargoVal.map((c) => normalizeRoleCode(c)).includes('all')) return ['ag_adm', 'ace'];
    return ['ag_adm', 'ace'];
  }
  const single = normalizeRoleCode(cargoVal);
  if (single === 'all') return ['ag_adm', 'ace'];
  return [single];
}

function normalizeDifficulty(diffVal) {
  const s = String(diffVal || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (['facil', 'easy', 'basico', 'baixa'].includes(s)) return 'facil';
  if (['dificil', 'hard', 'avancado', 'alta'].includes(s)) return 'dificil';
  return 'medio';
}

function getDifficultyBadge(diffId) {
  const norm = normalizeDifficulty(diffId);
  if (norm === 'facil') return { id: 'facil', label: '🟢 Fácil', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' };
  if (norm === 'dificil') return { id: 'dificil', label: '🔴 Difícil', cls: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300' };
  return { id: 'medio', label: '🟡 Médio', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300' };
}

const LS_KEYS = {
  FB_CFG: 'trilhapg_ibam_firebase_config',
  THEME: 'trilhapg_ibam_theme',
  VIEWPORT: 'trilhapg_ibam_viewport'
};

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + (state?.settings?.simDayOffset || 0) + offsetDays);
  return d.toISOString().slice(0, 10);
}

function getExamCountdown() {
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const exam = new Date(`${EXAM_DATE_ISO}T12:00:00`);
  const diffMs = exam.getTime() - now.getTime();
  const daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  const weeksRemaining = Math.max(0, Math.ceil(daysRemaining / 7));
  return { examDate: EXAM_DATE_ISO, daysRemaining, weeksRemaining, isTodayOrPast: diffMs <= 0 };
}

function sanitizeFirestoreData(val) {
  if (val === undefined) return null;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((item) => sanitizeFirestoreData(item));
  const out = {};
  Object.keys(val).forEach((k) => {
    if (val[k] !== undefined) out[k] = sanitizeFirestoreData(val[k]);
  });
  return out;
}

function showToast(msg, type = 'info') {
  const root = document.getElementById('toast-root');
  const colors = {
    info: 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900',
    success: 'bg-emerald-600 text-white',
    error: 'bg-rose-600 text-white',
    warn: 'bg-amber-500 text-slate-950'
  };
  const el = document.createElement('div');
  el.className = `pointer-events-auto px-4 py-2.5 rounded-2xl shadow-lg text-xs font-extrabold animate-fade-in max-w-xs ${colors[type] || colors.info}`;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; setTimeout(() => el.remove(), 260); }, 3400);
}

function createEmptyState() {
  return {
    profileName: '',
    trails: [],
    customDisciplines: [],
    edital: [],
    questionBank: [],
    userFlashcards: [],
    adminFlashcardsCatalog: [],
    customExams: [],
    selectedRole: 'all',
    modoIntensivo: false,
    progress: {},
    srs: {},
    fcSrs: {},
    errors: [],
    discStats: {},
    examHistory: [],
    activeExamDraft: null,
    hasUnpublishedChanges: false,
    stats: { xp: 0, streak: 0, lastStudyDate: null, todayCount: 0, todayDate: null },
    settings: { fontSize: 16, showMarks: true, prioritizeFocusTopics: true, simDayOffset: 0 },
    updatedAt: Date.now()
  };
}

let state = createEmptyState();
let questionBankCache = [];

function isIntensiveMode() {
  return !!state?.modoIntensivo;
}

function getDailyTargetQuestions() {
  return isIntensiveMode() ? 35 : 15;
}

function getDisciplineRoles(disc) {
  if (!disc) return ['ag_adm', 'ace'];
  if (Array.isArray(disc.roles) && disc.roles.length) {
    const clean = disc.roles.map((r) => normalizeRoleCode(r)).filter((r) => r === 'ag_adm' || r === 'ace');
    if (clean.length) return Array.from(new Set(clean));
  }
  return ['ag_adm', 'ace'];
}

function getAllDisciplines(roleFilter = 'all') {
  const all = [...(state.customDisciplines || [])];
  if (!roleFilter || roleFilter === 'all') return all;
  return all.filter((d) => getDisciplineRoles(d).includes(roleFilter));
}

function getDiscipline(id) {
  return getAllDisciplines('all').find((d) => d.id === id) || { id, short: id || 'Matéria', name: id || 'Matéria', icon: '📘', roles: ['ag_adm', 'ace'] };
}

function resolveDisciplineIdFromHint(hintStr) {
  const s = String(hintStr || '').trim();
  if (!s) return '';
  const all = getAllDisciplines('all');
  const exact = all.find((d) => d.id === s);
  if (exact) return exact.id;
  const norm = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const byName = all.find((d) =>
    d.short.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') === norm ||
    d.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(norm)
  );
  return byName ? byName.id : '';
}

function getTrailAssunto(trail) {
  if (!trail) return 'Geral';
  if (trail.assunto && String(trail.assunto).trim()) return String(trail.assunto).trim();
  const edItem = (state.edital || []).find((e) => e.trailId === trail.id || (e.disciplineId === trail.disciplineId && e.assunto));
  if (edItem && edItem.assunto) return String(edItem.assunto).trim();
  return String(trail.title || 'Geral').trim();
}

function getDisciplineAssuntosCatalog(disciplineId) {
  const set = new Set();
  (state.edital || []).forEach((ed) => {
    if ((!disciplineId || ed.disciplineId === disciplineId) && ed.assunto) set.add(String(ed.assunto).trim());
  });
  (state.trails || []).forEach((t) => {
    if (!disciplineId || t.disciplineId === disciplineId) {
      const a = getTrailAssunto(t);
      if (a) set.add(a);
    }
  });
  (state.userFlashcards || []).forEach((fc) => {
    if ((!disciplineId || fc.disciplineId === disciplineId) && fc.assunto) set.add(String(fc.assunto).trim());
  });
  (state.adminFlashcardsCatalog || []).forEach((fc) => {
    if ((!disciplineId || fc.disciplineId === disciplineId) && fc.assunto) set.add(String(fc.assunto).trim());
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

function syncEditalFromTrailsAndDisciplines() {
  const existing = Array.isArray(state.edital) ? [...state.edital] : [];
  const byTrailId = new Map(existing.filter((e) => e.trailId).map((e) => [e.trailId, e]));
  const updated = [];

  (state.trails || []).forEach((t) => {
    const disc = getDiscipline(t.disciplineId);
    const roles = getDisciplineRoles(disc);
    const assunto = t.assunto && String(t.assunto).trim() ? String(t.assunto).trim() : (byTrailId.get(t.id)?.assunto || t.title || 'Geral');
    t.assunto = assunto;
    updated.push({
      id: byTrailId.get(t.id)?.id || `ed_${t.id}`,
      cargo: roles,
      disciplineId: t.disciplineId || '',
      assunto,
      trailId: t.id,
      trailTitle: t.title
    });
  });

  existing.forEach((e) => {
    if (!e.trailId) updated.push(e);
  });

  state.edital = updated;
}

function isPriorityTrail(trail) {
  return !!trail?.isHighPriority;
}

function isPriorityQuestion(q) {
  if (!q) return false;
  const t = (state.trails || []).find((x) => x.id === q.trailId);
  return isPriorityTrail(t);
}

const QuestionBankIndex = {
  items: [],
  byId: new Map(),
  assuntosByDisc: new Map(),

  rebuild() {
    const map = new Map();

    const addEntry = (rawQ, defaults = {}) => {
      if (!rawQ || !rawQ.enunciado || !Array.isArray(rawQ.opcoes) || rawQ.opcoes.length < 2) return;
      const id = String(rawQ.id || uid('q'));
      const discId = rawQ.disciplinaId || rawQ.disciplineId || defaults.disciplineId || '';
      const disc = discId ? getDiscipline(discId) : null;
      const discRoles = disc ? getDisciplineRoles(disc) : ['ag_adm', 'ace'];
      const cargos = rawQ.cargo || rawQ.cargos
        ? normalizeRolesArray(rawQ.cargo || rawQ.cargos)
        : (defaults.cargo ? normalizeRolesArray(defaults.cargo) : discRoles);
      const assunto = String(rawQ.assunto || rawQ.topicoRef || defaults.assunto || (disc ? disc.short : 'Geral')).trim();
      const dificuldade = normalizeDifficulty(rawQ.dificuldade || defaults.dificuldade || 'medio');

      map.set(id, {
        ...rawQ,
        id,
        tipo: 'multiple_choice',
        cargo: cargos,
        disciplinaId: discId,
        disciplineId: discId,
        assunto,
        topicoRef: assunto,
        dificuldade,
        trailId: rawQ.trailId || defaults.trailId || '',
        trailTitle: rawQ.trailTitle || defaults.trailTitle || ''
      });
    };

    (state.questionBank || []).forEach((q) => {
      if (!q.trailId) addEntry(q);
    });

    (state.customExams || []).forEach((ex) => {
      if (ex.isQuickKeyOnly) return;
      (ex.questions || []).forEach((q) => {
        addEntry(q, {
          disciplineId: q.disciplinaId || q.disciplineId || '',
          cargo: ex.roleId || 'all',
          assunto: q.assunto || q.topicoRef || ex.title
        });
      });
    });

    this.items = Array.from(map.values());
    this.byId = map;
    this.assuntosByDisc = new Map();

    const allAssuntos = new Set();
    this.items.forEach((q) => {
      if (q.assunto) {
        allAssuntos.add(q.assunto);
        const key = q.disciplinaId || '_geral';
        if (!this.assuntosByDisc.has(key)) this.assuntosByDisc.set(key, new Set());
        this.assuntosByDisc.get(key).add(q.assunto);
      }
    });
    (state.edital || []).forEach((ed) => {
      if (ed.assunto) {
        allAssuntos.add(ed.assunto);
        const key = ed.disciplineId || '_geral';
        if (!this.assuntosByDisc.has(key)) this.assuntosByDisc.set(key, new Set());
        this.assuntosByDisc.get(key).add(ed.assunto);
      }
    });

    this.assuntosByDisc.set('all', allAssuntos);
    questionBankCache = this.items;
    return this.items;
  },

  getAssuntos(disciplineId = 'all', role = 'all') {
    const allowedDiscs = new Set(getAllDisciplines(role).map((d) => d.id));
    if (disciplineId && disciplineId !== 'all') {
      const set = this.assuntosByDisc.get(disciplineId) || new Set();
      return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    }
    const result = new Set();
    this.items.forEach((q) => {
      if (role && role !== 'all' && Array.isArray(q.cargo) && !q.cargo.includes(role)) return;
      if (q.disciplinaId && role && role !== 'all' && !allowedDiscs.has(q.disciplinaId)) return;
      if (q.assunto) result.add(q.assunto);
    });
    (state.edital || []).forEach((ed) => {
      if (role && role !== 'all' && Array.isArray(ed.cargo) && !ed.cargo.includes(role)) return;
      if (ed.assunto) result.add(ed.assunto);
    });
    return Array.from(result).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  },

  query({ role = 'all', disciplineId = 'all', assunto = 'all', dificuldade = 'all', search = '' } = {}) {
    const term = String(search || '').trim().toLowerCase();
    const allowedDiscs = role && role !== 'all' ? new Set(getAllDisciplines(role).map((d) => d.id)) : null;

    return this.items.filter((q) => {
      if (role && role !== 'all') {
        const matchesCargo = Array.isArray(q.cargo) && q.cargo.includes(role);
        const matchesDiscRole = q.disciplinaId ? allowedDiscs.has(q.disciplinaId) : true;
        if (!matchesCargo || !matchesDiscRole) return false;
      }
      if (disciplineId && disciplineId !== 'all' && q.disciplinaId !== disciplineId) return false;
      if (assunto && assunto !== 'all' && String(q.assunto || '').trim() !== String(assunto).trim()) return false;
      if (dificuldade && dificuldade !== 'all' && q.dificuldade !== dificuldade) return false;
      if (term) {
        const hay = `${q.enunciado} ${q.assunto} ${q.topicoRef}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }
};

function rebuildQuestionBank() {
  syncEditalFromTrailsAndDisciplines();
  return QuestionBankIndex.rebuild();
}

function recordDisciplinePerformance(disciplineId, isCorrect) {
  if (!disciplineId) return;
  if (!state.discStats) state.discStats = {};
  if (!state.discStats[disciplineId]) state.discStats[disciplineId] = { answered: 0, correct: 0 };
  state.discStats[disciplineId].answered++;
  if (isCorrect) state.discStats[disciplineId].correct++;
}