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
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const canShow = !this.isInstalled && (!!this.deferredPrompt || isIOS);
    document.querySelectorAll('.js-install-btn').forEach((btn) => btn.classList.toggle('hidden', !canShow));
  },

  async promptInstall() {
    if (this.deferredPrompt) {
      this.deferredPrompt.prompt();
      const { outcome } = await this.deferredPrompt.userChoice;
      if (outcome === 'accepted') { this.deferredPrompt = null; this.updateButtons(); }
      return;
    }
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">📲 Instalar TrilhaPG</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <div class="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <p><strong>No iPhone / iPad (Safari):</strong> Toque em <strong>Compartilhar</strong> e depois em <strong>"Adicionar à Tela de Início"</strong>.</p>
          <p><strong>No Android / PC (Chrome / Edge):</strong> Abra o menu (<strong>⋮</strong>) e clique em <strong>"Instalar aplicativo"</strong>.</p>
        </div>
        <button type="button" onclick="Modal.close()" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">Entendi</button>
      </div>
    `);
  }
};

// =========================================================================
// 3. CARGOS, DISCIPLINAS, PLANEJAMENTO 80/20 (PROVA 21/02/2027) & PESOS IBAM
// =========================================================================
const EXAM_DATE_ISO = '2027-02-21';

const ROLES = [
  { id: 'all', label: '🔀 Ambos (Ag. Adm + ACE)' },
  { id: 'ag_adm', label: '🏢 Agente Administrativo (30q)' },
  { id: 'ace', label: '🦟 Agente de Combate às Endemias — ACE (40q)' }
];

function normalizeRoleCode(roleVal) {
  const s = String(roleVal || '').trim().toUpperCase();
  if (['AGENTE_ADMINISTRATIVO', 'AG_ADM', 'ADM', 'ADMIN'].includes(s)) return 'ag_adm';
  if (['AGENTE_COMBATE_ENDEMIAS', 'AGENTE_DE_COMBATE_AS_ENDEMIAS', 'ACE', 'ENDEMIAS'].includes(s)) return 'ace';
  if (['ALL', 'AMBOS'].includes(s)) return 'all';
  return 'all';
}

const DEFAULT_DISCIPLINES = [
  { id: 'portugues', roles: ['ag_adm', 'ace'], bucket: 'base_40', short: 'Língua Portuguesa', name: 'Língua Portuguesa (Interpretação de textos/avisos/comunicados, pontuação, concordância, ortografia/acentuação, sentido de palavras)', icon: '📚' },
  { id: 'matematica', roles: ['ag_adm', 'ace'], bucket: 'base_40', short: 'Matemática', name: 'Matemática (Operações fundamentais com naturais/inteiros/decimais/frações, porcentagem, regra de três simples, sistema monetário, unidades de medida, área/perímetro)', icon: '📐' },
  { id: 'informatica', roles: ['ag_adm'], bucket: 'adm_30', short: 'Informática', name: 'Informática (Planilhas SOMA e MÉDIA, arquivos/pastas, PDF, segurança/senhas/backup/phishing, e-mail/navegador)', icon: '💻' },
  { id: 'adm_publica', roles: ['ag_adm'], bucket: 'adm_30', short: 'Específicos Ag. Adm.', name: 'Conhecimentos Específicos — Agente Administrativo (CF art. 37 caput/LIMPE, LC Municipal nº 973/2023 arts. 5º a 9º, protocolo/arquivamento, redação oficial, atendimento, sigilo/LGPD e rotinas)', icon: '🗂️' },
  { id: 'sus_saude', roles: ['ace'], bucket: 'ace_30', short: 'Saúde Pública e SUS', name: 'Saúde Pública e SUS (Lei nº 8.080/1990 arts. 2º a 7º, Lei nº 8.142/1990 arts. 1º e 2º, atenção primária, vigilância, territorialização, educação/participação comunitária)', icon: '🏥' },
  { id: 'ace_especifico', roles: ['ace'], bucket: 'ace_30', short: 'Específicos ACE', name: 'Conhecimentos Específicos — ACE (Lei nº 11.350/2006 arts. 4º, 4º-A e 4º-B, Aedes aegypti e dengue/chikungunya/zika, controle mecânico/biológico/químico, EPIs, malária/leishmanioses/leptospirose, roedores, animais peçonhentos e registros/índices)', icon: '🦟' }
];

const PRAIA_GRANDE_SYLLABUS = {
  ag_adm: [
    { discId: 'portugues', topic: 'Interpretação de textos/avisos/comunicados, pontuação, concordância, ortografia/acentuação e sentido de palavras' },
    { discId: 'matematica', topic: 'Operações fundamentais (naturais/inteiros/decimais/frações), porcentagem, regra de três simples, sistema monetário, unidades de medida e área/perímetro' },
    { discId: 'informatica', topic: 'Planilhas SOMA e MÉDIA, arquivos/pastas, PDF, segurança/senhas/backup/phishing e e-mail/navegador' },
    { discId: 'adm_publica', topic: 'CF art. 37 caput/LIMPE, LC Municipal nº 973/2023 arts. 5º a 9º, protocolo/arquivamento, redação oficial, atendimento, sigilo/LGPD e rotinas' }
  ],
  ace: [
    { discId: 'portugues', topic: 'Interpretação de textos/avisos/comunicados, pontuação, concordância, ortografia/acentuação e sentido de palavras' },
    { discId: 'matematica', topic: 'Operações fundamentais (naturais/inteiros/decimais/frações), porcentagem, regra de três simples, sistema monetário, unidades de medida e área/perímetro' },
    { discId: 'sus_saude', topic: 'Lei nº 8.080/1990 arts. 2º a 7º, Lei nº 8.142/1990 arts. 1º e 2º, atenção primária, vigilância, territorialização e educação/participação comunitária' },
    { discId: 'ace_especifico', topic: 'Lei nº 11.350/2006 arts. 4º, 4º-A e 4º-B, Aedes aegypti e dengue/chikungunya/zika, controle mecânico/biológico/químico, EPIs, malária/leishmanioses/leptospirose, roedores, animais peçonhentos e registros/índices' }
  ]
};

const IBAM_EXAM_BLUEPRINTS = {
  ag_adm: {
    roleId: 'ag_adm', roleCode: 'AGENTE_ADMINISTRATIVO', roleName: 'Agente Administrativo',
    title: 'Simulado Completo IBAM — Agente Administrativo (30q • 100 pts)',
    totalQuestions: 30, maxPoints: 100, durationMin: 180,
    distribution: [
      { discIds: ['portugues'], defaultDiscId: 'portugues', count: 5, weight: 2, label: 'Língua Portuguesa (5q × peso 2 = 10 pts)' },
      { discIds: ['matematica'], defaultDiscId: 'matematica', count: 5, weight: 2, label: 'Matemática (5q × peso 2 = 10 pts)' },
      { discIds: ['informatica'], defaultDiscId: 'informatica', count: 5, weight: 4, label: 'Informática (5q × peso 4 = 20 pts)' },
      { discIds: ['adm_publica'], defaultDiscId: 'adm_publica', count: 15, weight: 4, label: 'Conhecimentos Específicos (15q × peso 4 = 60 pts)' }
    ]
  },
  ace: {
    roleId: 'ace', roleCode: 'AGENTE_COMBATE_ENDEMIAS', roleName: 'Agente de Combate às Endemias (ACE)',
    title: 'Simulado Completo IBAM — Endemias / ACE (40q • 100 pts)',
    totalQuestions: 40, maxPoints: 100, durationMin: 210,
    distribution: [
      { discIds: ['portugues'], defaultDiscId: 'portugues', count: 10, weight: 2, label: 'Língua Portuguesa (10q × peso 2 = 20 pts)' },
      { discIds: ['matematica'], defaultDiscId: 'matematica', count: 5, weight: 2, label: 'Matemática (5q × peso 2 = 10 pts)' },
      { discIds: ['sus_saude'], defaultDiscId: 'sus_saude', count: 5, weight: 2, label: 'Saúde Pública e SUS (5q × peso 2 = 10 pts)' },
      { discIds: ['ace_especifico'], defaultDiscId: 'ace_especifico', count: 20, weight: 3, label: 'Conhecimentos Específicos (20q × peso 3 = 60 pts)' }
    ]
  }
};

// =========================================================================
// 4. UTILITÁRIOS, ESTADO (80/20 + MODO INTENSIVO) & REGRAS DE PRIORIZAÇÃO
// =========================================================================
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
    trails: [],
    customDisciplines: [],
    customExams: [],
    seedDeleted: true,
    selectedRole: 'all',
    modoIntensivo: false,
    progress: {},
    srs: {},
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

function getAllDisciplines(roleFilter = 'all') {
  const all = [...DEFAULT_DISCIPLINES, ...(state.customDisciplines || [])];
  if (!roleFilter || roleFilter === 'all') return all;
  return all.filter((d) => !Array.isArray(d.roles) || d.roles.includes('all') || d.roles.includes(roleFilter));
}

function getDiscipline(id) {
  return getAllDisciplines('all').find((d) => d.id === id) || { id, short: id, name: id, icon: '📘', bucket: 'base_40', roles: ['ag_adm', 'ace'] };
}

function computeTrail8020Score(trail) {
  if (!trail) return 0;
  let score = trail.isHighPriority ? 40 : 0;
  const d = getDiscipline(trail.disciplineId);
  if (d.bucket === 'base_40') score += 35;
  else if (d.bucket === 'adm_30' || d.bucket === 'ace_30') score += 30;

  const hay = `${trail.title || ''} ${trail.subtitle || ''} ${(trail.sections || []).map((s) => `${s.subtitulo || ''} ${s.rawText || ''}`).join(' ')}`.toLowerCase();
  const core8020Terms = [
    'art. 37', 'limpe', '973/2023', '8.080', '8.142', '11.350',
    'aedes', 'dengue', 'chikungunya', 'zika', 'epi', 'protocolo', 'arquiv',
    'soma', 'média', 'media', 'porcentagem', 'regra de três', 'pontuação', 'concordância', 'interpretação'
  ];
  if (core8020Terms.some((term) => hay.includes(term))) score += 25;
  if (isIntensiveMode()) {
    if (/(art\.|lei\s*n[º°]?|8\.080|8\.142|11\.350|973|caput|vigilância|súmula|limpe)/i.test(hay)) score += 30;
    if (!state.progress?.[trail.id]?.mastered) score += 20;
  }
  return score;
}

function getRecommendedTrails8020(roleFilter = state.selectedRole || 'all', limit = 5) {
  const discs = getAllDisciplines(roleFilter);
  const allowedDiscIds = new Set(discs.map((d) => d.id));
  const candidates = (state.trails || [])
    .filter((t) => allowedDiscIds.has(t.disciplineId))
    .map((t) => ({
      trail: t,
      score: computeTrail8020Score(t),
      mastered: !!state.progress?.[t.id]?.mastered,
      srsDue: ((t.questions || []).filter((q) => state.srs?.[q.id] && state.srs[q.id].due <= todayISO(0))).length
    }))
    .sort((a, b) => {
      if (a.mastered !== b.mastered) return a.mastered ? 1 : -1;
      if (b.score !== a.score) return b.score - a.score;
      return (a.trail.order || 0) - (b.trail.order || 0);
    });
  return candidates.slice(0, limit);
}

function isPriorityTrail(trail) {
  if (!trail) return false;
  if (trail.isHighPriority) return true;
  return isIntensiveMode() && computeTrail8020Score(trail) >= 75;
}

function isPriorityQuestion(q) {
  if (!q) return false;
  const t = (state.trails || []).find((x) => x.id === q.trailId);
  return isPriorityTrail(t);
}

function rebuildQuestionBank() {
  const list = [];
  (state.trails || []).forEach((t) => {
    (t.questions || []).forEach((q) => {
      list.push({ ...q, trailId: t.id, trailTitle: t.title, disciplineId: t.disciplineId });
    });
  });
  (state.customExams || []).forEach((ex) => {
    if (ex.isQuickKeyOnly) return;
    (ex.questions || []).forEach((q) => {
      list.push({ ...q, trailId: ex.id, trailTitle: ex.title, disciplineId: q.disciplineId || 'portugues' });
    });
  });
  questionBankCache = list;
  return list;
}

function recordDisciplinePerformance(disciplineId, isCorrect) {
  if (!disciplineId) return;
  if (!state.discStats) state.discStats = {};
  if (!state.discStats[disciplineId]) state.discStats[disciplineId] = { answered: 0, correct: 0 };
  state.discStats[disciplineId].answered++;
  if (isCorrect) state.discStats[disciplineId].correct++;
}