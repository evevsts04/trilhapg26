// =========================================================================
// AUXILIARES DE DEDUPLICAÇÃO E CONSOLIDAÇÃO DE DISCIPLINAS
// =========================================================================
function normalizeDisciplineKey(label) {
  return String(label || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getCanonicalDisciplineMap(roleId = 'all') {
  const rawList = Array.isArray(state?.customDisciplines) ? state.customDisciplines : [];
  const trailCounts = {};
  (state?.trails || []).forEach((t) => {
    if (t?.disciplineId) trailCounts[t.disciplineId] = (trailCounts[t.disciplineId] || 0) + 1;
  });

  const groups = new Map();
  const idToCanonical = new Map();

  rawList.forEach((disc) => {
    if (!disc || !disc.id) return;
    const key = normalizeDisciplineKey(disc.short || disc.name || disc.id) || String(disc.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(disc);
  });

  const canonicalDisciplines = [];

  groups.forEach((members) => {
    members.sort((a, b) => (trailCounts[b.id] || 0) - (trailCounts[a.id] || 0));
    const primary = { ...members[0] };

    const mergedRoles = new Set();
    members.forEach((m) => {
      const rList = Array.isArray(m.roles) && m.roles.length ? m.roles : ['ag_adm', 'ace'];
      rList.forEach((r) => mergedRoles.add(r));
      idToCanonical.set(String(m.id), String(primary.id));
    });
    primary.roles = Array.from(mergedRoles);

    members.forEach((m) => {
      if ((m.name || '').length > (primary.name || '').length) primary.name = m.name;
      if ((m.short || '').length > (primary.short || '').length) primary.short = m.short;
    });

    if (roleId && roleId !== 'all' && !primary.roles.includes(roleId)) {
      return;
    }

    canonicalDisciplines.push(primary);
  });

  return { canonicalDisciplines, idToCanonical };
}

function resolveCanonicalDisciplineId(discId) {
  if (!discId) return '';
  const { idToCanonical } = getCanonicalDisciplineMap('all');
  return idToCanonical.get(String(discId)) || String(discId);
}

// =========================================================================
// CAMADA 1 & 2: FORMATAÇÃO SEGURA DE MARCAÇÕES E AUDITORIA DE QUESTÕES
// =========================================================================
function formatQuestionPromptHtml(rawText) {
  const src = String(rawText || '');
  const tokens = [];
  const tokenized = src
    .replace(/<(mark|u|strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag, inner) => {
      const id = `@@QTOK_${tokens.length}@@`;
      tokens.push({ tag: tag.toLowerCase(), inner: String(inner) });
      return id;
    })
    .replace(/==([\s\S]+?)==|\[\[([\s\S]+?)\]\]/g, (_, a, b) => {
      const id = `@@QTOK_${tokens.length}@@`;
      tokens.push({ tag: 'mark', inner: String(a || b) });
      return id;
    });

  let safe = escHtml(tokenized);

  tokens.forEach((tok, idx) => {
    const cleanInner = escHtml(tok.inner.replace(/<[^>]+>/g, ''));
    const cls = tok.tag === 'u'
      ? 'underline decoration-2 decoration-indigo-500 underline-offset-4 font-extrabold'
      : 'px-1 py-0.5 rounded bg-amber-200/80 dark:bg-amber-500/25 text-slate-950 dark:text-amber-100 font-extrabold';
    const html = tok.tag === 'u'
      ? `<span class="${cls}">${cleanInner}</span>`
      : `<mark class="${cls}">${cleanInner}</mark>`;
    safe = safe.replace(`@@QTOK_${idx}@@`, html);
  });

  return safe.replace(/\n/g, '<br>');
}

function auditUnmarkedQuestionReferences() {
  const refRegex = /\b(destacad[oa]s?|sublinhad[oa]s?|negrito|it[aá]lico|em destaque|entre aspas)\b/i;
  const markRegex = /(==[\s\S]+?==|\[\[[\s\S]+?\]\]|<(mark|u|strong|b)\b)/i;
  const findings = [];

  const checkItem = (q, origin, trailId = '') => {
    if (!q || !q.enunciado) return;
    const text = String(q.enunciado);
    if (refRegex.test(text) && !markRegex.test(text)) {
      findings.push({
        id: q.id || '',
        origin,
        trailId,
        assunto: q.assunto || q.topicoRef || 'Geral',
        trecho: text.slice(0, 140)
      });
    }
  };

  (state.questionBank || []).forEach((q) => checkItem(q, 'Banco de Questões'));
  (state.trails || []).forEach((t) => {
    (t.questions || []).forEach((q) => checkItem(q, `Trilha: ${t.title}`, t.id));
  });

  return findings;
}

// =========================================================================
// 8. PLAYER (LEITURA + MARCAÇÃO MANUAL + REVISÃO RÁPIDA + QUIZ + FLASHCARDS)
// =========================================================================
const Player = {
  mode: 'read',
  trail: null,
  examMeta: null,
  questions: [],
  cards: [],
  cardIndex: 0,
  cardFlipped: false,
  qIndex: 0,
  hits: 0,
  objectiveTotal: 0,
  answered: false,
  userAnswers: {},
  title: '',
  timerSec: 300,
  timerRunning: false,
  timerHandle: null,
  highlightMode: false,
  highlightColor: 'yellow',

  openFlashcardDeck(cardsList, title = 'Revisão com Flashcards') {
    const valid = (cardsList || []).filter((fc) => fc && fc.frente && fc.verso);
    if (!valid.length) {
      showToast('Nenhum flashcard disponível nesta seleção.', 'warn');
      return;
    }
    this.stopTimer();
    this.mode = 'flashcards';
    this.trail = null;
    this.examMeta = null;
    this.title = title;
    this.cards = valid;
    this.cardIndex = 0;
    this.cardFlipped = false;
    document.getElementById('player-exam-timer').classList.add('hidden');
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderFlashcards();
  },

  flipFlashcard() {
    this.cardFlipped = !this.cardFlipped;
    this.renderFlashcards();
  },

  rateFlashcard(rating) {
    const fc = this.cards[this.cardIndex];
    if (fc) {
      SRSEngine.scheduleFlashcard(fc.id, rating, fc.disciplineId || '');
    }
    if (this.cardIndex < this.cards.length - 1) {
      this.cardIndex++;
      this.cardFlipped = false;
      this.renderFlashcards();
    } else {
      showToast('🎉 Sessão de flashcards concluída!', 'success');
      this.close();
    }
  },

  renderFlashcards() {
    const total = this.cards.length;
    const fc = this.cards[this.cardIndex];
    if (!fc) {
      this.close();
      return;
    }
    const pct = Math.round(((this.cardIndex + 1) / total) * 100);
    const hasPrioTrail = (state.trails || []).some((t) => resolveCanonicalDisciplineId(t.disciplineId) === resolveCanonicalDisciplineId(fc.disciplineId) && isPriorityTrail(t));
    const iv = SRSEngine.getIntervals(hasPrioTrail);
    const discShort = fc.disciplineId ? getDiscipline(resolveCanonicalDisciplineId(fc.disciplineId)).short : 'Geral';

    document.getElementById('player-header-info').innerHTML = `
      <p class="text-[10px] font-black uppercase tracking-wider text-violet-600 dark:text-violet-400 truncate">🃏 ${escHtml(discShort)} • ${escHtml(fc.assunto || 'Geral')}</p>
      <h2 class="font-black text-sm sm:text-base truncate">${escHtml(this.title)} (${this.cardIndex + 1}/${total})</h2>
    `;

    document.getElementById('player-body').innerHTML = `
      <div class="max-w-2xl mx-auto space-y-4 animate-fade-in">
        <div class="flex items-center justify-between text-xs font-extrabold text-slate-500">
          <span>Cartão ${this.cardIndex + 1} de ${total}</span>
          <span>${pct}% concluído</span>
        </div>

        <div class="h-2 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
          <div class="h-full bg-violet-600 transition-all" style="width:${pct}%"></div>
        </div>

        <div onclick="Player.flipFlashcard()" class="cursor-pointer bg-white dark:bg-slate-900 rounded-3xl border-2 ${this.cardFlipped ? 'border-emerald-400 dark:border-emerald-700' : 'border-violet-300 dark:border-violet-800'} p-6 sm:p-8 shadow-sm min-h-[230px] flex flex-col justify-between gap-4 transition">
          <div class="flex items-center justify-between text-[11px] font-black uppercase tracking-wider">
            <span class="${this.cardFlipped ? 'text-emerald-600 dark:text-emerald-400' : 'text-violet-600 dark:text-violet-400'}">
              ${this.cardFlipped ? '✅ Verso / Resposta' : '❓ Frente / Pergunta'}
            </span>
            <span class="text-slate-400">Toque ou pressione Espaço</span>
          </div>

          <div class="space-y-3 my-auto">
            <p class="text-base sm:text-lg font-extrabold leading-relaxed">
              ${escHtml(this.cardFlipped ? fc.verso : fc.frente)}
            </p>
            ${this.cardFlipped && fc.bizu ? `
              <div class="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 text-xs font-bold text-amber-900 dark:text-amber-200">
                💡 Bizu: ${escHtml(fc.bizu)}
              </div>
            ` : ''}
          </div>

          <div class="text-[11px] font-bold text-slate-400 text-right">
            ${this.cardFlipped ? 'Avalie abaixo para agendar a próxima revisão espaçada' : 'Clique no cartão para revelar o verso'}
          </div>
        </div>

        <div class="flex items-center justify-between gap-2">
          <button type="button" onclick="if(Player.cardIndex>0){Player.cardIndex--; Player.cardFlipped=false; Player.renderFlashcards();}" class="px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold ${this.cardIndex === 0 ? 'opacity-40' : ''}" ${this.cardIndex === 0 ? 'disabled' : ''}>← Anterior</button>
          <button type="button" onclick="Player.flipFlashcard()" class="px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-black">🔄 Virar Cartão</button>
          <button type="button" onclick="if(Player.cardIndex<Player.cards.length-1){Player.cardIndex++; Player.cardFlipped=false; Player.renderFlashcards();}else{Player.close();}" class="px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold">Próximo →</button>
        </div>

        ${this.cardFlipped ? `
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2">
            <p class="text-[11px] font-black text-slate-500">Agendar revisão espaçada (SRS):</p>
            <div class="grid grid-cols-4 gap-2">
              <button type="button" onclick="Player.rateFlashcard('again')" class="py-2 rounded-xl bg-rose-100 text-rose-700 text-xs font-black">Errei<br><span class="text-[10px]">Hoje</span></button>
              <button type="button" onclick="Player.rateFlashcard('hard')" class="py-2 rounded-xl bg-amber-100 text-amber-800 text-xs font-black">Difícil<br><span class="text-[10px]">${iv.hard}d</span></button>
              <button type="button" onclick="Player.rateFlashcard('good')" class="py-2 rounded-xl bg-emerald-100 text-emerald-800 text-xs font-black">Bom<br><span class="text-[10px]">${iv.good}d</span></button>
              <button type="button" onclick="Player.rateFlashcard('easy')" class="py-2 rounded-xl bg-sky-100 text-sky-800 text-xs font-black">Fácil<br><span class="text-[10px]">${iv.easy}d</span></button>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  },

  getTrailQuickReview(trail) {
    if (!trail) return [];
    const list = Array.isArray(trail.quickReview)
      ? trail.quickReview
      : (Array.isArray(trail.revisaoRapida) ? trail.revisaoRapida : []);
    return ApostilaParser.normalizeQuickReview(list);
  },

  openTrailQuickReview(trailId) {
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    const items = this.getTrailQuickReview(t);
    if (!items.length) {
      showToast('Nenhum item de Revisão Rápida cadastrado nesta trilha.', 'warn');
      return;
    }
    this.stopTimer();
    this.mode = 'quick_review';
    this.trail = t;
    this.examMeta = null;
    this.title = `Revisão Rápida — ${t.title}`;
    this.cards = items;
    this.cardIndex = 0;
    document.getElementById('player-exam-timer').classList.add('hidden');
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderQuickReview();
  },

  renderQuickReview() {
    const items = this.cards || [];
    const cur = items[this.cardIndex] || items[0];
    if (!cur) {
      this.mode = 'read';
      this.renderRead();
      return;
    }

    document.getElementById('player-header-info').innerHTML = `
      <p class="text-[10px] font-black uppercase tracking-wider text-amber-600 dark:text-amber-400 truncate">⚡ Revisão Rápida • Pontos-Chave</p>
      <h2 class="font-black text-sm sm:text-base truncate">${escHtml(this.title)} (${items.length} ${items.length === 1 ? 'item' : 'itens'})</h2>
    `;

    document.getElementById('player-body').innerHTML = `
      <div class="max-w-3xl mx-auto space-y-4 animate-fade-in">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <button type="button" onclick="Player.mode='read'; Player.renderRead();" class="px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold">← Voltar à Leitura</button>
          <span class="text-xs font-extrabold text-slate-500">Item em foco: ${this.cardIndex + 1} de ${items.length}</span>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border-2 border-amber-300 dark:border-amber-800 p-5 sm:p-6 shadow-sm space-y-3">
          <div class="flex items-center justify-between gap-2">
            <span class="px-3 py-1 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 text-xs font-black">${escHtml(cur.titulo || `Ponto ${this.cardIndex + 1}`)}</span>
            <span class="text-[11px] font-extrabold text-slate-400">Destaque Rápido</span>
          </div>
          ${cur.pontoChave ? `<p class="text-sm sm:text-base font-bold leading-relaxed">${escHtml(cur.pontoChave)}</p>` : ''}
          ${cur.excecao ? `
            <div class="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/70 text-xs font-bold text-rose-800 dark:text-rose-200">
              ⚠️ Exceção / Atenção: ${escHtml(cur.excecao)}
            </div>
          ` : ''}
          <div class="flex items-center justify-between pt-2">
            <button type="button" onclick="if(Player.cardIndex>0){Player.cardIndex--; Player.renderQuickReview();}" class="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold ${this.cardIndex === 0 ? 'opacity-40' : ''}" ${this.cardIndex === 0 ? 'disabled' : ''}>← Anterior</button>
            <button type="button" onclick="if(Player.cardIndex<Player.cards.length-1){Player.cardIndex++; Player.renderQuickReview();}else{Player.mode='read'; Player.renderRead();}" class="px-4 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-black">${this.cardIndex < items.length - 1 ? 'Próximo Ponto →' : 'Concluir Revisão'}</button>
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-2.5">
          <h3 class="font-black text-xs uppercase tracking-wider text-slate-400">Todos os Pontos da Revisão Rápida (${items.length})</h3>
          <div class="space-y-2">
            ${items.map((it, idx) => `
              <div onclick="Player.cardIndex=${idx}; Player.renderQuickReview();" class="cursor-pointer p-3 rounded-2xl border transition text-xs space-y-1 ${idx === this.cardIndex ? 'border-amber-400 bg-amber-50/50 dark:bg-amber-950/25' : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 hover:border-indigo-400'}">
                <p class="font-black text-indigo-700 dark:text-indigo-300">${idx + 1}. ${escHtml(it.titulo)}</p>
                ${it.pontoChave ? `<p class="font-semibold leading-relaxed">${escHtml(it.pontoChave)}</p>` : ''}
                ${it.excecao ? `<p class="text-[11px] font-bold text-rose-700 dark:text-rose-300">⚠️ ${escHtml(it.excecao)}</p>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  },

  saveExamDraft() {
    if (!['full_exam', 'bubble_sheet'].includes(this.mode) || !this.examMeta) return;
    state.activeExamDraft = {
      examId: this.examMeta.id,
      mode: this.mode,
      title: this.title,
      examMeta: this.examMeta,
      questions: this.questions,
      qIndex: this.qIndex,
      userAnswers: this.userAnswers,
      timerSec: this.timerSec,
      updatedAt: Date.now()
    };
    LocalDB.set('app_state', state);
  },

  clearExamDraft() {
    state.activeExamDraft = null;
    persistState(true);
  },

  resumeExamDraft() {
    const draft = state.activeExamDraft;
    if (!draft || !Array.isArray(draft.questions) || !draft.questions.length) return;
    this.mode = draft.mode || 'full_exam';
    this.trail = null;
    this.examMeta = draft.examMeta || { id: draft.examId, title: draft.title, questions: draft.questions };
    this.title = draft.title;
    this.questions = draft.questions;
    this.qIndex = draft.qIndex || 0;
    this.hits = 0;
    this.objectiveTotal = 0;
    this.answered = false;
    this.userAnswers = draft.userAnswers || {};
    this.stopTimer();
    const badge = document.getElementById('player-exam-timer');
    if (draft.timerSec && draft.timerSec > 0) {
      this.timerSec = draft.timerSec;
      this.timerRunning = true;
      badge.classList.remove('hidden');
      this.updateExamTimerUI();
      this.timerHandle = setInterval(() => {
        if (this.timerSec > 0) { this.timerSec--; this.updateExamTimerUI(); }
        else { this.stopTimer(); this.finishFullExam(); }
      }, 1000);
    } else {
      badge.classList.add('hidden');
    }
    document.getElementById('player-overlay').classList.remove('hidden');
    if (this.mode === 'bubble_sheet') this.renderBubbleSheet();
    else this.renderQuestion();
  },

  toggleSectionRead(trailId, secIdx) {
    if (!state.progress[trailId]) state.progress[trailId] = { mastered: false, bestScore: 0, readSections: {} };
    if (!state.progress[trailId].readSections) state.progress[trailId].readSections = {};
    state.progress[trailId].readSections[secIdx] = !state.progress[trailId].readSections[secIdx];
    persistState(true);
    if (!document.getElementById('player-overlay').classList.contains('hidden') && this.mode === 'read') {
      this.renderRead();
    }
  },

  toggleHighlightMode() {
    this.highlightMode = !this.highlightMode;
    if (this.mode === 'read') this.renderRead();
    showToast(this.highlightMode ? 'Modo destaque ativo: selecione um trecho no texto!' : 'Modo destaque desativado.', 'info');
  },

  setHighlightColor(color) {
    const valid = ['yellow', 'rose', 'blue', 'purple'];
    this.highlightColor = valid.includes(color) ? color : 'yellow';
    if (this.mode === 'read') this.renderRead();
  },

  applySelectionHighlight(secIdx) {
    if (!this.trail || !Array.isArray(this.trail.sections)) return;
    const sec = this.trail.sections[secIdx];
    if (!sec) return;

    const container = document.getElementById(`theory-sec-${secIdx}`);
    const sel = window.getSelection();
    if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (this.highlightMode) showToast('Selecione um trecho do texto para destacar.', 'warn');
      return;
    }

    const range = sel.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;

    const clsMap = { yellow: 'hl-yellow', rose: 'hl-rose', blue: 'hl-blue', purple: 'hl-purple' };
    const colorCls = clsMap[this.highlightColor] || 'hl-yellow';

    const existingMark = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? range.commonAncestorContainer.closest('mark.manual-mark')
      : range.commonAncestorContainer.parentElement?.closest('mark.manual-mark');

    if (existingMark && container.contains(existingMark)) {
      existingMark.classList.remove('hl-yellow', 'hl-rose', 'hl-blue', 'hl-purple');
      existingMark.classList.add(colorCls);
      sel.removeAllRanges();
      sec.textoHtml = container.innerHTML;
      persistState(true, isAdminUser());
      showToast('Cor do destaque atualizada!', 'success');
      return;
    }

    try {
      const markEl = document.createElement('mark');
      markEl.className = `manual-mark ${colorCls}`;
      range.surroundContents(markEl);
    } catch (err) {
      const extracted = range.extractContents();
      const markEl = document.createElement('mark');
      markEl.className = `manual-mark ${colorCls}`;
      markEl.appendChild(extracted);
      range.insertNode(markEl);
    }

    sel.removeAllRanges();
    sec.textoHtml = container.innerHTML;
    persistState(true, isAdminUser());
    showToast('Trecho destacado e salvo!', 'success');
  },

  clearSectionHighlights(secIdx) {
    if (!this.trail || !Array.isArray(this.trail.sections)) return;
    const sec = this.trail.sections[secIdx];
    if (!sec) return;
    const temp = document.createElement('div');
    temp.innerHTML = sec.textoHtml || this.formatParagraphs(sec.rawText);
    temp.querySelectorAll('mark.manual-mark').forEach((m) => {
      const parent = m.parentNode;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      parent.removeChild(m);
    });
    sec.textoHtml = temp.innerHTML;
    persistState(true, isAdminUser());
    showToast('Destaques manuais removidos desta unidade.', 'info');
    if (this.mode === 'read') this.renderRead();
  },

  openTrailRead(trailId) {
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    this.stopTimer();
    this.mode = 'read'; this.trail = t; this.examMeta = null; this.title = t.title;
    this.timerSec = (t.readingMin || 6) * 60; this.timerRunning = false;
    document.getElementById('player-exam-timer').classList.add('hidden');
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderRead();
  },

  getTrailQuestions(trail) {
    if (!trail || !Array.isArray(trail.questions)) return [];
    const seen = new Set();
    const out = [];
    trail.questions.slice(0, MAX_QUESTIONS_PER_TRAIL).forEach((q) => {
      if (q && q.enunciado && Array.isArray(q.opcoes) && q.opcoes.length >= 2) {
        const key = String(q.id || q.enunciado).trim();
        if (!seen.has(key)) {
          seen.add(key);
          out.push({
            ...q,
            trailId: trail.id,
            disciplineId: q.disciplinaId || q.disciplineId || trail.disciplineId,
            assunto: q.assunto || getTrailAssunto(trail)
          });
        }
      }
    });
    return out;
  },

  openTrailQuiz(trailId) {
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    const qs = this.getTrailQuestions(t);
    if (!qs.length) {
      showToast('Nenhuma questão cadastrada nesta trilha.', 'warn');
      return;
    }
    this.stopTimer();
    this.mode = 'trail_quiz'; this.trail = t; this.examMeta = null; this.title = `Quiz — ${t.title}`;
    this.questions = qs;
    this.qIndex = 0; this.hits = 0; this.objectiveTotal = 0; this.answered = false;
    document.getElementById('player-exam-timer').classList.add('hidden');
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderQuestion();
  },

  openQueue(mode, list, title) {
    const valid = (list || []).filter((q) => q && q.enunciado && Array.isArray(q.opcoes) && q.opcoes.length >= 2);
    if (!valid.length) { showToast('Nenhuma questão objetiva disponível nesta fila.', 'warn'); return; }
    this.stopTimer();
    this.mode = mode; this.trail = null; this.examMeta = null; this.title = title;
    this.questions = valid; this.qIndex = 0; this.hits = 0; this.objectiveTotal = 0; this.answered = false;
    document.getElementById('player-exam-timer').classList.add('hidden');
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderQuestion();
  },

  startExamClock(minutes) {
    this.stopTimer();
    const badge = document.getElementById('player-exam-timer');
    if (!minutes || minutes <= 0) { badge.classList.add('hidden'); return; }
    this.timerSec = minutes * 60;
    this.timerRunning = true;
    badge.classList.remove('hidden');
    this.updateExamTimerUI();
    this.timerHandle = setInterval(() => {
      if (this.timerSec > 0) {
        this.timerSec--;
        this.updateExamTimerUI();
      } else {
        this.stopTimer();
        showToast('⏰ Tempo esgotado! Corrigindo cartão-resposta...', 'warn');
        this.finishFullExam();
      }
    }, 1000);
  },

  openFullExam(examObj) {
    if (!examObj || !examObj.questions || !examObj.questions.length) { showToast('Nenhum simulado disponível.', 'warn'); return; }
    if (examObj.isQuickKeyOnly) { this.openBubbleSheet(examObj, false); return; }
    this.mode = 'full_exam'; this.trail = null; this.examMeta = examObj; this.title = examObj.title;
    this.questions = examObj.questions; this.qIndex = 0; this.hits = 0; this.objectiveTotal = 0; this.answered = false; this.userAnswers = {};
    this.startExamClock(examObj.durationMin || 180);
    this.saveExamDraft();
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderQuestion();
  },

  openQuickKeyModal() {
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">🔘 Novo Cartão-Resposta Digital (Avulso)</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-500 leading-relaxed">
          Cole o gabarito oficial de uma prova impressa ou PDF externo (ex.: <code>1-A, 2-B, 3-C, 4-D</code>, <code>1. B</code> ou <code>ABCD...</code>; use <code>X</code> ou <code>*</code> para anulada) e preencha suas bolhas para calcular a nota de 0 a 100 na hora.
        </p>
        <div class="space-y-2.5">
          <input id="qk-title" name="qk-title" placeholder="Título da Prova" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold" />
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label for="qk-opts" class="text-[10px] font-extrabold text-slate-400 block mb-1">Alternativas</label>
              <select id="qk-opts" name="qk-opts" class="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
                <option value="4" selected>4 (A - D)</option>
                <option value="5">5 (A - E)</option>
              </select>
            </div>
            <div>
              <label for="qk-timer" class="text-[10px] font-extrabold text-slate-400 block mb-1">Cronômetro</label>
              <select id="qk-timer" name="qk-timer" class="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
                <option value="0">Livre (Sem tempo)</option>
                <option value="180">3h00 (180 min)</option>
                <option value="210">3h30 (210 min)</option>
              </select>
            </div>
          </div>
          <div>
            <label for="qk-raw" class="text-[11px] font-extrabold text-slate-500 block mb-1">Gabarito Oficial:</label>
            <textarea id="qk-raw" name="qk-raw" rows="4" placeholder="Ex: 1-A, 2. C, 3-B, 4-D, 5-X..." class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono uppercase"></textarea>
          </div>
          <label class="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
            <input id="qk-save" name="qk-save" type="checkbox" checked class="accent-indigo-600" />
            <span>Salvar este gabarito em Cadernos &amp; Cartões-Resposta Salvos</span>
          </label>
        </div>
        <button type="button" onclick="Player.createAndOpenQuickKey()" class="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow">🔘 Abrir Cartão-Resposta de Bolhas</button>
      </div>
    `);
  },

  createAndOpenQuickKey() {
    try {
      const title = document.getElementById('qk-title').value;
      const opts = Number(document.getElementById('qk-opts').value) || 4;
      const timerMin = Number(document.getElementById('qk-timer').value) || 0;
      const raw = document.getElementById('qk-raw').value;
      const shouldSave = document.getElementById('qk-save').checked;

      const examObj = IBAMTheoryEngine.parseExternalAnswerKey(raw, opts, title, timerMin);
      if (shouldSave) {
        state.customExams.unshift(examObj);
        persistState(true, isAdminUser());
      }
      Modal.close();
      showToast(`Cartão-resposta criado com ${examObj.questions.length} questões!`, 'success');
      this.openBubbleSheet(examObj, false);
    } catch (e) { showToast(e.message, 'error'); }
  },

  openBubbleSheet(examObj, keepExistingAnswers = false) {
    if (!examObj || !Array.isArray(examObj.questions) || !examObj.questions.length) { showToast('Nenhum gabarito disponível.', 'warn'); return; }
    this.mode = 'bubble_sheet'; this.trail = null; this.examMeta = examObj; this.title = examObj.title;
    this.questions = examObj.questions;
    if (!keepExistingAnswers) {
      this.userAnswers = {};
      this.startExamClock(examObj.durationMin || 0);
    }
    this.saveExamDraft();
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderBubbleSheet();
  },

  selectBubble(qIdx, optIdx) {
    if (this.userAnswers[qIdx] === optIdx) delete this.userAnswers[qIdx];
    else this.userAnswers[qIdx] = optIdx;
    this.saveExamDraft();
    this.renderBubbleSheet();
  },

  clearAllBubbles() {
    this.userAnswers = {};
    this.saveExamDraft();
    this.renderBubbleSheet();
  },

  renderBubbleSheet() {
    const total = this.questions.length;
    const markedCount = Object.keys(this.userAnswers).length;
    const pct = total ? Math.round((markedCount / total) * 100) : 0;
    const isQuickExternal = !!this.examMeta?.isQuickKeyOnly;
    const letters = (this.examMeta?.optionsCount === 5) ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];

    document.getElementById('player-header-info').innerHTML = `
      <p class="text-[10px] font-black uppercase tracking-wider text-emerald-600 dark:text-emerald-400 truncate">🔘 Cartão-Resposta Digital Oficial</p>
      <h2 class="font-black text-sm sm:text-base truncate">${escHtml(this.title)}</h2>
    `;

    const half = Math.ceil(total / 2);
    const renderColumn = (start, end) => {
      let html = '';
      for (let i = start; i < end; i++) {
        const q = this.questions[i];
        const chosen = this.userAnswers[i];
        const num = String(i + 1).padStart(2, '0');
        const dId = q.disciplinaId || q.disciplineId || '';
        const discShort = isQuickExternal ? '' : (dId ? getDiscipline(resolveCanonicalDisciplineId(dId)).short : '');
        html += `
          <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border ${chosen !== undefined ? 'bg-indigo-50/60 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800/70' : 'bg-slate-50/70 dark:bg-slate-800/50 border-slate-200/70 dark:border-slate-700/60'}">
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-7 text-xs font-black text-slate-700 dark:text-slate-200 shrink-0">${num}.</span>
              ${discShort ? `<span class="text-[10px] font-bold text-slate-400 truncate max-w-[95px]" title="${escHtml(discShort)}">${escHtml(discShort)}</span>` : ''}
            </div>
            <div class="flex items-center gap-2 shrink-0">
              ${letters.map((letChar, oi) => {
                const active = chosen === oi;
                return `
                  <button type="button" onclick="Player.selectBubble(${i}, ${oi})"
                    class="w-8 h-8 rounded-full font-black text-xs border-2 transition flex items-center justify-center ${active
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-indigo-500 dark:border-indigo-400 shadow-sm scale-105'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-400 dark:border-slate-600 hover:border-indigo-500'}">
                    ${letChar}
                  </button>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }
      return `<div class="space-y-2">${html}</div>`;
    };

    document.getElementById('player-body').innerHTML = `
      <div class="max-w-4xl mx-auto space-y-4 animate-fade-in">
        <div class="sticky top-0 z-10 bg-white/95 dark:bg-slate-900/95 backdrop-blur border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-sm space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs font-extrabold">
              <span class="text-indigo-600 dark:text-indigo-400">${markedCount}</span> de <span>${total}</span> bolhas preenchidas (${pct}%)
              ${total - markedCount > 0 ? `<span class="text-slate-400 ml-1">• ${total - markedCount} em branco</span>` : '<span class="text-emerald-600 ml-1">• Completo!</span>'}
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              ${!isQuickExternal ? `<button type="button" onclick="Player.mode='full_exam'; Player.renderQuestion();" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold">📖 Ver Enunciados</button>` : ''}
              <button type="button" onclick="Player.clearAllBubbles()" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-500">Limpar Bolhas</button>
              <button type="button" onclick="Player.finishFullExam()" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow">✅ Corrigir Gabarito &amp; Ver Nota</button>
            </div>
          </div>
          <div class="h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
            <div class="h-full bg-emerald-500 transition-all" style="width:${pct}%"></div>
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border-2 border-slate-300 dark:border-slate-700 p-4 sm:p-6 shadow-sm space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
            <div>
              <p class="text-[11px] font-black uppercase tracking-wider text-slate-400">Folha de Respostas Oficial</p>
              <p class="text-xs font-bold text-slate-500">Toque na letra correspondente ao seu caderno (ou pressione ${letters.join(', ')} no teclado).</p>
            </div>
            <span class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-black">Alternativas ${letters[0]}–${letters[letters.length - 1]}</span>
          </div>
          <div class="responsive-grid-2 grid grid-cols-1 md:grid-cols-2 gap-4">
            ${renderColumn(0, half)}
            ${total > 1 ? renderColumn(half, total) : ''}
          </div>
        </div>

        <button type="button" onclick="Player.finishFullExam()" class="w-full py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm shadow-lg transition">
          🏁 Finalizar Preenchimento e Calcular Nota (0 a 100 pontos)
        </button>
      </div>
    `;
  },

  close() {
    this.stopTimer();
    if (['full_exam', 'bubble_sheet'].includes(this.mode) && Object.keys(this.userAnswers).length > 0) {
      this.saveExamDraft();
    }
    document.getElementById('player-exam-timer').classList.add('hidden');
    document.getElementById('player-overlay').classList.add('hidden');
    App.render();
  },

  stopTimer() {
    if (this.timerHandle) clearInterval(this.timerHandle);
    this.timerHandle = null;
    this.timerRunning = false;
  },

  toggleTimer() {
    if (this.timerRunning) this.stopTimer();
    else {
      this.timerRunning = true;
      this.timerHandle = setInterval(() => {
        if (this.timerSec > 0) this.timerSec--;
        else { this.stopTimer(); showToast('⏱️ Tempo de leitura concluído!', 'info'); }
        this.updateTimerUI();
      }, 1000);
    }
    this.updateTimerUI();
  },

  formatTime(sec) {
    const h = Math.floor(sec / 3600);
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return h > 0 ? `${String(h).padStart(2, '0')}:${m}:${s}` : `${m}:${s}`;
  },

  updateTimerUI() {
    const btn = document.getElementById('read-timer-btn');
    if (btn) btn.textContent = `${this.timerRunning ? '⏸️' : '▶️'} ${this.formatTime(this.timerSec)}`;
  },

  updateExamTimerUI() {
    const badge = document.getElementById('player-exam-timer');
    if (badge) badge.textContent = `⏱️ ${this.formatTime(this.timerSec)}`;
  },

  changeFontSize(delta) {
    state.settings.fontSize = Math.min(24, Math.max(13, (state.settings.fontSize || 16) + delta));
    persistState(true);
    if (this.mode === 'read') this.renderRead();
  },

  formatParagraphs(htmlText) {
    return String(htmlText || '').split('\n').map((l) => l.trim()).filter(Boolean)
      .map((line) => /^([•\-–*]|\d+\)|[a-z]\))\s+/i.test(line.replace(/<[^>]+>/g, '').trim()) ? `<p class="pl-4 mb-2">${line}</p>` : `<p class="mb-2.5">${line}</p>`)
      .join('');
  },

  renderRead() {
    const t = this.trail;
    if (!t) return;
    const d = getDiscipline(resolveCanonicalDisciplineId(t.disciplineId));
    const fontSize = state.settings.fontSize || 16;
    const qCount = this.getTrailQuestions(t).length;
    const qrCount = this.getTrailQuickReview(t).length;
    const readMap = state.progress[t.id]?.readSections || {};
    const secs = t.sections || [];
    const readDoneCount = secs.filter((_, idx) => !!readMap[idx]).length;
    const readPct = secs.length ? Math.round((readDoneCount / secs.length) * 100) : 0;
    const admin = isAdminUser();

    const colorOptions = [
      { id: 'yellow', dot: 'bg-yellow-300', label: 'Amarelo' },
      { id: 'rose',   dot: 'bg-rose-300',   label: 'Rosa' },
      { id: 'blue',   dot: 'bg-blue-300',   label: 'Azul' },
      { id: 'purple', dot: 'bg-purple-300', label: 'Roxo' }
    ];

    document.getElementById('player-header-info').innerHTML = `
      <p class="text-[10px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400 truncate">${escHtml(d.short)} • ${escHtml(getTrailAssunto(t))}</p>
      <h2 class="font-black text-sm sm:text-base truncate">Fase 1: ${escHtml(t.title)}</h2>
    `;

    document.getElementById('player-body').innerHTML = `
      <div class="max-w-3xl mx-auto space-y-4 animate-fade-in">
        <div class="sticky top-0 z-10 bg-white/95 dark:bg-slate-900/95 backdrop-blur border border-slate-200 dark:border-slate-800 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 shadow-sm">
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" id="read-timer-btn" onclick="Player.toggleTimer()" class="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-black">${this.timerRunning ? '⏸️' : '▶️'} ${this.formatTime(this.timerSec)}</button>
            <button type="button" onclick="Player.toggleHighlightMode()" class="px-3 py-1.5 rounded-xl text-xs font-extrabold transition ${this.highlightMode ? 'bg-amber-400 text-slate-950 ring-2 ring-amber-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'}">🖍️ Destacar</button>
            <div class="flex items-center gap-1 px-2 py-1 rounded-xl bg-slate-100 dark:bg-slate-800">
              ${colorOptions.map((c) => `
                <button type="button" onclick="Player.setHighlightColor('${c.id}')" title="Cor: ${c.label}" class="w-4 h-4 rounded-full ${c.dot} border transition ${this.highlightColor === c.id ? 'border-slate-900 dark:border-white scale-125 ring-1 ring-slate-900' : 'border-transparent opacity-75'}"></button>
              `).join('')}
            </div>
            <button type="button" onclick="Player.changeFontSize(-1)" class="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-black">A-</button>
            <button type="button" onclick="Player.changeFontSize(1)" class="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-black">A+</button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" onclick="Player.openTrailQuickReview('${t.id}')" class="px-3 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-xs font-black">⚡ Revisão Rápida (${qrCount})</button>
            <button type="button" onclick="App.toggleTrailPriority('${t.id}')" class="px-2.5 py-1.5 rounded-xl text-xs font-extrabold ${t.isHighPriority ? 'bg-orange-500 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">⭐ Foco</button>
            ${admin ? `<button type="button" onclick="App.openImportTrailQuestionsModal('${t.id}')" class="px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold">📥 JSON</button>` : ''}
            ${admin && qCount > 0 ? `<button type="button" onclick="App.confirmClearTrailQuestions('${t.id}')" class="px-2.5 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-xs font-extrabold">🧹 Limpar</button>` : ''}
            ${admin ? `<button type="button" onclick="App.confirmDeleteTrail('${t.id}')" class="px-2.5 py-1.5 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-extrabold">🗑️ Excluir</button>` : ''}
          </div>
        </div>

        ${this.highlightMode ? `
          <div class="px-3.5 py-2 rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800 text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
            <span>🖍️ <strong>Modo Destaque Ativo:</strong> Selecione qualquer trecho de texto com o mouse ou dedo para aplicar a marcação.</span>
            <button type="button" onclick="Player.toggleHighlightMode()" class="text-[11px] font-black underline shrink-0">Concluir</button>
          </div>
        ` : ''}

        <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
          <div class="flex justify-between text-[11px] font-extrabold">
            <span class="text-slate-500">Leitura do tópico: ${readDoneCount} de ${secs.length} unidade(s) • ${qCount}/${MAX_QUESTIONS_PER_TRAIL} questões</span>
            <span class="text-emerald-600 dark:text-emerald-400">${readPct}%</span>
          </div>
          <div class="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
            <div class="h-full bg-emerald-500 transition-all" style="width:${readPct}%"></div>
          </div>
        </div>

        <div class="space-y-4">
          ${secs.map((sec, idx) => {
            const isDone = !!readMap[idx];
            const rawHtml = ApostilaParser.enhanceSavedSectionHtml(sec) || this.formatParagraphs(escHtml(sec.rawText));
            const hasManualMarks = /<mark\b[^>]*class="[^"]*manual-mark/i.test(rawHtml);

            return `
              <article class="bg-white dark:bg-slate-900 rounded-3xl border ${isDone ? 'border-emerald-300 dark:border-emerald-800/80' : t.isHighPriority ? 'border-orange-300 dark:border-orange-800/80' : 'border-slate-200 dark:border-slate-800'} p-5 shadow-sm space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="px-3 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-xs font-black">${escHtml(sec.subtitulo || `Unidade ${idx + 1}`)}</span>
                  <div class="flex flex-wrap items-center gap-1.5">
                    ${this.highlightMode ? `<button type="button" onclick="Player.applySelectionHighlight(${idx})" class="px-2.5 py-1 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 text-[11px] font-black">🖍️ Marcar seleção</button>` : ''}
                    ${hasManualMarks ? `<button type="button" onclick="Player.clearSectionHighlights(${idx})" class="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-extrabold" title="Remover destaques desta unidade">Limpar marcações</button>` : ''}
                    <button type="button" onclick="Player.toggleSectionRead('${t.id}', ${idx})" class="px-2.5 py-1 rounded-xl text-[11px] font-extrabold transition ${isDone ? 'bg-emerald-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-emerald-50'}">${isDone ? '✓ Lida' : 'Marcar lida'}</button>
                    ${admin && secs.length > 1 ? `<button type="button" onclick="App.confirmDeleteSection('${t.id}', ${idx})" class="px-2.5 py-1 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-600 dark:text-rose-300 text-[11px] font-extrabold" title="Excluir esta unidade">🗑️ Excluir unidade</button>` : ''}
                  </div>
                </div>
                <div id="theory-sec-${idx}" onmouseup="if(Player.highlightMode) Player.applySelectionHighlight(${idx})" ontouchend="if(Player.highlightMode) setTimeout(()=>Player.applySelectionHighlight(${idx}), 40)" class="theory-text leading-relaxed text-slate-800 dark:text-slate-200" style="font-size:${fontSize}px">
                  ${rawHtml}
                </div>
                ${sec.notaBanca ? `<div class="pegadinha-note p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-xs font-semibold text-amber-900 dark:text-amber-200">${escHtml(sec.notaBanca)}</div>` : ''}
              </article>
            `;
          }).join('')}
        </div>

        ${qCount > 0 ? `
          <button type="button" onclick="Player.openTrailQuiz('${t.id}')" class="w-full py-4 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-sm shadow-lg transition">
            🎯 Ir para Fase 2: Resolver Questões da Trilha (${qCount} ${qCount === 1 ? 'questão' : 'questões'}) →
          </button>
        ` : `
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-4 flex flex-wrap items-center justify-between gap-3">
            <p class="text-xs font-bold text-slate-500">Nenhuma questão vinculada a esta trilha ainda.</p>
            ${admin ? `<button type="button" onclick="App.openImportTrailQuestionsModal('${t.id}')" class="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-black">📥 Importar Questões (JSON)</button>` : ''}
          </div>
        `}
      </div>
    `;
  },

  jumpToQuestion(idx) {
    if (idx < 0 || idx >= this.questions.length) return;
    this.qIndex = idx;
    this.saveExamDraft();
    this.renderQuestion();
  },

  renderQuestion() {
    if (this.qIndex >= this.questions.length) {
      if (this.mode === 'full_exam') this.finishFullExam();
      else this.renderSummary();
      return;
    }

    const isExam = this.mode === 'full_exam';
    const q = this.questions[this.qIndex];
    const total = this.questions.length;
    const pct = isExam ? Math.round((Object.keys(this.userAnswers).length / total) * 100) : Math.round((this.qIndex / total) * 100);
    const dId = q.disciplinaId || q.disciplineId || '';
    const discShort = dId ? getDiscipline(resolveCanonicalDisciplineId(dId)).short : '';
    const diffBadge = getDifficultyBadge(q.dificuldade);
    const prevChoice = isExam ? this.userAnswers[this.qIndex] : undefined;
    this.answered = !isExam ? false : prevChoice !== undefined;

    document.getElementById('player-header-info').innerHTML = `
      <p class="text-[10px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400 truncate">${escHtml(this.title)}</p>
      <h2 class="font-black text-sm sm:text-base truncate">Questão ${this.qIndex + 1} de ${total} ${isExam ? `• ${Object.keys(this.userAnswers).length}/${total} marcadas` : ''}</h2>
    `;

    const navGridHtml = isExam ? `
      <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-extrabold text-slate-500">
          <span>Cartão-Resposta (${total} questões):</span>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" onclick="Player.openBubbleSheet(Player.examMeta, true)" class="px-2.5 py-1 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-extrabold">🔘 Abrir Folha Bolhas</button>
            <button type="button" onclick="ExamExporter.printBooklet(Player.examMeta)" class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-extrabold">🖨️ PDF</button>
            <button type="button" onclick="Player.finishFullExam()" class="px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-black">✅ Entregar Prova</button>
          </div>
        </div>
        <div class="grid grid-cols-10 gap-1">
          ${this.questions.map((_, i) => {
            const isCur = i === this.qIndex;
            const isDone = this.userAnswers[i] !== undefined;
            return `<button type="button" onclick="Player.jumpToQuestion(${i})" class="h-7 rounded-lg text-[11px] font-black transition ${isCur ? 'bg-indigo-600 text-white ring-2 ring-indigo-300' : isDone ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}">${i + 1}</button>`;
          }).join('')}
        </div>
      </div>
    ` : '';

    const optionsHtml = `
      <div class="space-y-2.5">
        ${(q.opcoes || []).map((opt, idx) => {
          const selectedExam = isExam && prevChoice === idx;
          return `
            <button type="button" onclick="Player.answer(${idx})" data-opt-idx="${idx}" class="q-opt w-full text-left p-3.5 rounded-2xl border-2 ${selectedExam ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40' : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'} hover:border-indigo-500 text-xs sm:text-sm font-bold transition flex items-start gap-2.5">
              <span class="inline-flex w-6 h-6 rounded-lg ${selectedExam ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800'} items-center justify-center shrink-0 text-[11px] font-black">${String.fromCharCode(65 + idx)}</span>
              <span>${escHtml(opt)}</span>
            </button>
          `;
        }).join('')}
      </div>
    `;

    const examNavFooter = isExam ? `
      <div class="flex items-center justify-between gap-2 pt-2">
        <button type="button" onclick="Player.jumpToQuestion(${this.qIndex - 1})" class="px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold ${this.qIndex === 0 ? 'opacity-40' : ''}" ${this.qIndex === 0 ? 'disabled' : ''}>← Anterior</button>
        ${this.qIndex < total - 1
          ? `<button type="button" onclick="Player.jumpToQuestion(${this.qIndex + 1})" class="px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Próxima →</button>`
          : `<button type="button" onclick="Player.finishFullExam()" class="px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-black">🏁 Finalizar Simulado (${total}q)</button>`
        }
      </div>
    ` : '';

    document.getElementById('player-body').innerHTML = `
      <div class="max-w-2xl mx-auto space-y-4 animate-fade-in">
        <div class="h-2 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden"><div class="h-full bg-indigo-600 transition-all" style="width:${pct}%"></div></div>
        ${navGridHtml}
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-sm space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-[11px] font-extrabold">${escHtml([discShort, q.assunto || q.topicoRef || q.examBlock].filter(Boolean).join(' • ') || 'Questão')}</span>
              <span class="px-2 py-0.5 rounded-lg text-[10px] font-black ${diffBadge.cls}">${diffBadge.label}</span>
              ${isExam && q.weight ? `<span class="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-black">Peso ${q.weight}</span>` : ''}
            </div>
            <span class="text-[11px] font-extrabold text-indigo-600 dark:text-indigo-400">📝 Objetiva</span>
          </div>
          <p class="text-sm sm:text-base font-bold leading-relaxed">${formatQuestionPromptHtml(q.enunciado)}</p>
          ${optionsHtml}
          ${examNavFooter}
        </div>
        <div id="q-feedback"></div>
      </div>
    `;
  },

  answer(choiceIdx) {
    if (this.mode === 'full_exam') {
      this.userAnswers[this.qIndex] = Number(choiceIdx);
      if (this.qIndex < this.questions.length - 1) this.qIndex++;
      this.saveExamDraft();
      this.renderQuestion();
      return;
    }
    if (this.answered) return;
    this.answered = true;
    const q = this.questions[this.qIndex];
    this.objectiveTotal++;
    const correctIdx = Number(q.respostaCorreta);
    const correct = Number(choiceIdx) === correctIdx;
    const dId = q.disciplinaId || q.disciplineId || '';
    if (dId) recordDisciplinePerformance(resolveCanonicalDisciplineId(dId), correct);

    if (correct) {
      this.hits++; this.addXP(10);
      if (this.mode === 'errors') state.errors = state.errors.filter((id) => id !== q.id);
    } else if (!state.errors.includes(q.id)) {
      state.errors.push(q.id);
    }
    persistState(true);

    document.querySelectorAll('.q-opt').forEach((b) => {
      b.disabled = true;
      const idx = Number(b.dataset.optIdx);
      if (idx === correctIdx) b.classList.add('border-emerald-500', 'bg-emerald-50', 'dark:bg-emerald-950/40');
      else if (idx === Number(choiceIdx) && !correct) b.classList.add('border-rose-500', 'bg-rose-50', 'dark:bg-rose-950/40', 'opacity-80');
      else b.classList.add('opacity-50');
    });

    const iv = SRSEngine.getIntervals(isPriorityQuestion(q));
    const correctLetter = String.fromCharCode(65 + correctIdx);
    const srsBar = this.mode === 'srs' ? `
      <div class="pt-3 border-t border-slate-200 dark:border-slate-800">
        <div class="grid grid-cols-4 gap-2">
          <button type="button" onclick="Player.rateSRS('again')" class="py-2 rounded-xl bg-rose-100 text-rose-700 text-xs font-black">Errei<br><span class="text-[10px]">Hoje</span></button>
          <button type="button" onclick="Player.rateSRS('hard')" class="py-2 rounded-xl bg-amber-100 text-amber-800 text-xs font-black">Difícil<br><span class="text-[10px]">${iv.hard}d</span></button>
          <button type="button" onclick="Player.rateSRS('good')" class="py-2 rounded-xl bg-emerald-100 text-emerald-800 text-xs font-black">Bom<br><span class="text-[10px]">${iv.good}d</span></button>
          <button type="button" onclick="Player.rateSRS('easy')" class="py-2 rounded-xl bg-sky-100 text-sky-800 text-xs font-black">Fácil<br><span class="text-[10px]">${iv.easy}d</span></button>
        </div>
      </div>
    ` : `<button type="button" onclick="Player.next()" class="w-full py-3 rounded-2xl bg-indigo-600 text-white font-black text-sm">Continuar →</button>`;

    document.getElementById('q-feedback').innerHTML = `
      <div class="rounded-3xl border p-5 space-y-3 animate-fade-in ${correct ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800' : 'bg-rose-50 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800'}">
        <p class="font-black text-sm ${correct ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}">${correct ? `✅ Resposta Correta — Letra ${correctLetter}! (+10 XP)` : `❌ Gabarito: Letra ${correctLetter}`}</p>
        ${q.fundamentacao ? `<div class="text-xs bg-white/90 dark:bg-slate-900/90 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700 leading-relaxed"><span class="font-black text-indigo-600 block mb-1">📖 Fundamentação:</span>${formatQuestionPromptHtml(q.fundamentacao)}</div>` : ''}
        ${q.dicaBanca ? `<p class="text-xs font-bold text-amber-800 dark:text-amber-300">💡 Bizu: ${escHtml(q.dicaBanca)}</p>` : ''}
        ${srsBar}
      </div>
    `;
  },

  finishFullExam() {
    this.stopTimer();
    document.getElementById('player-exam-timer').classList.add('hidden');
    state.activeExamDraft = null;

    const isQuickExternal = !!this.examMeta?.isQuickKeyOnly;
    const total = this.questions.length;
    let hits = 0, earnedPoints = 0, possiblePoints = 0;
    const byDisc = {};

    this.questions.forEach((q, idx) => {
      const w = Number(q.weight) || 1;
      possiblePoints += w;
      const chosen = this.userAnswers[idx];
      const isCorrect = !!q.annulled || (chosen !== undefined && Number(chosen) === Number(q.respostaCorreta));
      const dId = q.disciplinaId || q.disciplineId || '';
      const canonDId = dId ? resolveCanonicalDisciplineId(dId) : '';

      if (isCorrect) {
        hits++;
        earnedPoints += w;
      } else if (!isQuickExternal && !state.errors.includes(q.id)) {
        state.errors.push(q.id);
      }

      if (!isQuickExternal && canonDId) recordDisciplinePerformance(canonDId, isCorrect);
      const dKey = canonDId || '_sem_materia';
      if (!byDisc[dKey]) byDisc[dKey] = { total: 0, hits: 0, pts: 0, maxPts: 0, topics: {} };
      const dEntry = byDisc[dKey];
      dEntry.total++;
      dEntry.maxPts += w;
      if (isCorrect) { dEntry.hits++; dEntry.pts += w; }

      const tKey = q.assunto || q.topicoRef || q.examBlock || (canonDId ? getDiscipline(canonDId).short : 'Geral');
      if (!dEntry.topics[tKey]) dEntry.topics[tKey] = { hits: 0, total: 0, trailId: q.trailId || '' };
      dEntry.topics[tKey].total++;
      if (isCorrect) dEntry.topics[tKey].hits++;
      if (q.trailId) dEntry.topics[tKey].trailId = q.trailId;
    });

    const normalizedScore = possiblePoints > 0 ? Number(((earnedPoints / possiblePoints) * 100).toFixed(1)) : 0;
    const pctHits = total ? Math.round((hits / total) * 100) : 0;
    const approved = normalizedScore >= 50;
    this.addXP(hits * 10 + (approved ? 120 : 30));

    state.examHistory.unshift({
      id: uid('res'), date: todayISO(0), title: this.title,
      hits, total, pct: pctHits, score100: normalizedScore, earnedPoints, possiblePoints
    });
    state.examHistory = state.examHistory.slice(0, 30);
    persistState(true);

    const weakAreas = Object.entries(byDisc)
      .filter(([discId]) => discId !== '_sem_materia' || Object.keys(byDisc).length === 1)
      .map(([discId, st]) => {
        const dPct = st.maxPts > 0 ? Math.round((st.pts / st.maxPts) * 100) : (st.total ? Math.round((st.hits / st.total) * 100) : 0);
        const linkedTrail = (state.trails || []).find((t) => resolveCanonicalDisciplineId(t.disciplineId) === discId);
        const weakTopics = Object.entries(st.topics)
          .filter(([, tSt]) => tSt.total > 0 && (tSt.hits / tSt.total) < 0.7)
          .map(([tName, tSt]) => ({ name: tName, hits: tSt.hits, total: tSt.total, trailId: tSt.trailId || linkedTrail?.id || '' }));
        const discObj = discId === '_sem_materia'
          ? { id: '_sem_materia', short: 'Geral da Prova', icon: '📝' }
          : getDiscipline(discId);
        return { discId, disc: discObj, dPct, st, linkedTrail, weakTopics };
      })
      .sort((a, b) => a.dPct - b.dPct);

    const priorityWeak = weakAreas.filter((w) => w.dPct < 70);

    document.getElementById('player-body').innerHTML = `
      <div class="max-w-3xl mx-auto space-y-4 animate-fade-in">
        <div class="text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 space-y-3 shadow-sm">
          <div class="text-5xl">${approved ? '🏆' : '📚'}</div>
          <h2 class="font-black text-2xl sm:text-3xl text-indigo-600 dark:text-indigo-400">${normalizedScore} / 100 pontos</h2>
          <p class="text-xs font-extrabold text-slate-500">${hits} de ${total} acertos (${pctHits}%) • Pontuação ponderada: ${earnedPoints}/${possiblePoints} pts</p>
          <p class="text-xs font-extrabold ${approved ? 'text-emerald-600' : 'text-rose-600'}">
            ${approved ? '✅ APROVADO na referência de 50 pontos!' : '⚠️ Abaixo da referência de 50 pontos.'}
          </p>

          <div class="flex flex-wrap gap-2 pt-3">
            <button type="button" onclick="Player.openBubbleSheet(Player.examMeta, false)" class="flex-1 py-3 rounded-2xl bg-emerald-600 text-white text-xs font-black">🔘 Preencher Novamente</button>
            ${!isQuickExternal ? `<button type="button" onclick="ExamExporter.printBooklet(Player.examMeta)" class="flex-1 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold">🖨️ PDF + Folha Bolhas</button>` : ''}
            <button type="button" onclick="Player.close()" class="w-full sm:flex-1 py-3 rounded-2xl bg-indigo-600 text-white text-xs font-black">Concluir</button>
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-indigo-200 dark:border-indigo-800/80 p-5 space-y-4 shadow-sm">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="font-black text-sm">🩺 Diagnóstico de Desempenho &amp; Plano de Revisão</h3>
              <p class="text-[11px] text-slate-500">Onde você precisa revisar mais com base nos pesos e acertos deste simulado.</p>
            </div>
            <span class="px-2.5 py-1 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[11px] font-black">
              ${priorityWeak.length} ponto(s) crítico(s) (&lt;70%)
            </span>
          </div>

          <div class="space-y-3">
            ${weakAreas.map((item) => {
              const isCrit = item.dPct < 70;
              const targetTrail = item.linkedTrail;
              return `
                <div class="p-3.5 rounded-2xl border ${isCrit ? 'border-rose-200 dark:border-rose-900/70 bg-rose-50/40 dark:bg-rose-950/20' : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40'} space-y-2 text-xs">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span>${item.disc.icon || '📘'}</span>
                      <span class="font-black">${escHtml(item.disc.short)}</span>
                      <span class="text-[11px] font-bold text-slate-500">(${item.st.hits}/${item.st.total} acertos • ${item.st.pts}/${item.st.maxPts} pts)</span>
                    </div>
                    <span class="px-2 py-0.5 rounded-lg font-black ${isCrit ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}">${item.dPct}%</span>
                  </div>
                  <div class="h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                    <div class="h-full ${isCrit ? 'bg-rose-500' : 'bg-emerald-500'}" style="width:${item.dPct}%"></div>
                  </div>
                  ${item.weakTopics.length ? `
                    <p class="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                      ⚠️ Assuntos a revisar: ${item.weakTopics.map((wt) => `${escHtml(wt.name)} (${wt.hits}/${wt.total})`).join(' • ')}
                    </p>
                  ` : ''}
                  ${targetTrail ? `
                    <div class="flex justify-end pt-1">
                      <button type="button" onclick="Player.openTrailRead('${targetTrail.id}')" class="px-3 py-1.5 rounded-xl ${isCrit ? 'bg-rose-600 text-white' : 'bg-indigo-600 text-white'} text-[11px] font-black">
                        📖 Estudar Trilha
                      </button>
                    </div>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 class="font-black text-sm">📋 Espelho de Correção do Gabarito</h3>
          <div class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2">
            ${this.questions.map((q, i) => {
              const chosen = this.userAnswers[i];
              const ok = !!q.annulled || (chosen !== undefined && Number(chosen) === Number(q.respostaCorreta));
              const corrL = q.annulled ? 'ANUL' : String.fromCharCode(65 + Number(q.respostaCorreta));
              const chosL = chosen !== undefined ? String.fromCharCode(65 + Number(chosen)) : '—';
              const badgeCls = q.annulled
                ? 'border-sky-300 bg-sky-50/70 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300'
                : ok
                  ? 'border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                  : 'border-rose-300 bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300';
              return `
                <div class="p-2.5 rounded-xl border ${badgeCls} text-xs flex items-center justify-between font-black">
                  <span>Q${String(i + 1).padStart(2, '0')}</span>
                  <span>${chosL} ${ok ? '✓' : `→ ${corrL}`}</span>
                </div>
              `;
            }).join('')}
          </div>

          ${!isQuickExternal ? `
            <div class="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <h4 class="font-black text-xs text-slate-500">Fundamentação das Questões:</h4>
              ${this.questions.map((q, i) => {
                const chosen = this.userAnswers[i];
                const ok = chosen !== undefined && Number(chosen) === Number(q.respostaCorreta);
                const corrL = String.fromCharCode(65 + Number(q.respostaCorreta));
                const chosL = chosen !== undefined ? String.fromCharCode(65 + Number(chosen)) : 'Branco';
                const dId = q.disciplinaId || q.disciplineId || '';
                const discLabel = dId ? getDiscipline(resolveCanonicalDisciplineId(dId)).short : (q.assunto || q.topicoRef || 'Geral');
                return `
                  <div class="p-3 rounded-2xl border ${ok ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/30' : 'border-rose-200 dark:border-rose-900/50 bg-rose-50/30'} text-xs space-y-1">
                    <div class="flex justify-between font-black">
                      <span>Q${i + 1} • ${escHtml(discLabel)}</span>
                      <span class="${ok ? 'text-emerald-600' : 'text-rose-600'}">Marcada: ${chosL} | Gabarito: ${corrL}</span>
                    </div>
                    <p class="font-bold">${formatQuestionPromptHtml(q.enunciado)}</p>
                    ${q.fundamentacao ? `<p class="text-slate-600 dark:text-slate-300">📖 ${formatQuestionPromptHtml(q.fundamentacao)}</p>` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}
        </div>
      </div>
    `;
  },

  rateSRS(rating) { const q = this.questions[this.qIndex]; SRSEngine.schedule(q.id, rating, q.trailId); this.next(); },
  next() { this.qIndex++; this.renderQuestion(); },
  addXP(amount) {
    const today = todayISO(0);
    state.stats.xp = (state.stats.xp || 0) + amount;
    if (state.stats.todayDate !== today) { state.stats.todayDate = today; state.stats.todayCount = 0; }
    state.stats.todayCount++;
    if (state.stats.lastStudyDate !== today) {
      state.stats.streak = state.stats.lastStudyDate === todayISO(-1) ? (state.stats.streak || 0) + 1 : 1;
      state.stats.lastStudyDate = today;
    }
  },
  renderSummary() {
    const total = this.objectiveTotal > 0 ? this.objectiveTotal : this.questions.length;
    const pct = total ? Math.round((this.hits / total) * 100) : 100;

    let masteredNow = false;
    if (this.mode === 'trail_quiz' && this.trail?.id) {
      const prev = state.progress[this.trail.id] || { mastered: false, bestScore: 0, readSections: {} };
      masteredNow = pct === 100;
      state.progress[this.trail.id] = { ...prev, mastered: prev.mastered || masteredNow, bestScore: Math.max(prev.bestScore || 0, pct), updatedAt: todayISO(0) };
      if (masteredNow) { this.addXP(50); SRSEngine.enqueueTrail(this.trail); }
      persistState(true);
    }
    document.getElementById('player-body').innerHTML = `
      <div class="max-w-md mx-auto text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-sm animate-fade-in">
        <div class="text-5xl">${pct === 100 ? '🏆' : pct >= 70 ? '💪' : '📚'}</div>
        <h2 class="font-black text-2xl">${pct}% de Acerto</h2>
        <p class="text-xs font-bold text-slate-500">${this.hits} de ${total} questões corretas</p>
        ${this.mode === 'trail_quiz' ? (masteredNow
          ? '<div class="p-3 rounded-2xl bg-emerald-50 text-emerald-700 text-xs font-extrabold">✅ Trilha 100% Dominada! (+50 XP)</div>'
          : '<div class="p-3 rounded-2xl bg-amber-50 text-amber-800 text-xs font-extrabold">🔒 Acerte 100% para concluir o quiz desta trilha.</div>') : ''}
        <div class="flex flex-col gap-2 pt-2">
          ${this.mode === 'trail_quiz' && !masteredNow ? `<button type="button" onclick="Player.openTrailQuiz('${this.trail.id}')" class="w-full py-3 rounded-2xl bg-indigo-600 text-white text-xs font-black">🔄 Tentar Novamente</button>` : ''}
          <button type="button" onclick="Player.close()" class="w-full py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold">Voltar ao Painel</button>
        </div>
      </div>
    `;
  }
};

window.addEventListener('keydown', (e) => {
  if (document.getElementById('player-overlay')?.classList.contains('hidden')) return;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  const k = e.key.toUpperCase();
  if (Player.mode === 'flashcards') {
    if (e.code === 'Space' || e.key === 'Enter') {
      e.preventDefault();
      Player.flipFlashcard();
    } else if (e.key === 'ArrowRight' && Player.cardIndex < Player.cards.length - 1) {
      e.preventDefault();
      Player.cardIndex++;
      Player.cardFlipped = false;
      Player.renderFlashcards();
    } else if (e.key === 'ArrowLeft' && Player.cardIndex > 0) {
      e.preventDefault();
      Player.cardIndex--;
      Player.cardFlipped = false;
      Player.renderFlashcards();
    }
  } else if (Player.mode === 'quick_review') {
    if (e.key === 'ArrowRight' && Player.cardIndex < Player.cards.length - 1) {
      e.preventDefault();
      Player.cardIndex++;
      Player.renderQuickReview();
    } else if (e.key === 'ArrowLeft' && Player.cardIndex > 0) {
      e.preventDefault();
      Player.cardIndex--;
      Player.renderQuickReview();
    }
  } else if (Player.mode === 'full_exam') {
    const idx = ['A', 'B', 'C', 'D', 'E'].indexOf(k);
    if (idx >= 0 && idx < (Player.questions[Player.qIndex]?.opcoes?.length || 4)) {
      e.preventDefault();
      Player.answer(idx);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      Player.jumpToQuestion(Player.qIndex + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      Player.jumpToQuestion(Player.qIndex - 1);
    }
  } else if (Player.mode === 'bubble_sheet') {
    const idx = ['A', 'B', 'C', 'D', 'E'].indexOf(k);
    const maxOpts = (Player.examMeta?.optionsCount === 5) ? 5 : 4;
    if (idx >= 0 && idx < maxOpts) {
      e.preventDefault();
      Player.selectBubble(Player.qIndex, idx);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      Player.qIndex = Math.min(Player.questions.length - 1, Player.qIndex + 1);
      Player.renderBubbleSheet();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      Player.qIndex = Math.max(0, Player.qIndex - 1);
      Player.renderBubbleSheet();
    }
  }
});

// =========================================================================
// 9. CONTROLADOR PRINCIPAL (PERFIL, TRILHAS, FLASHCARDS, SIMULADOS, CONFIG)
// =========================================================================
const App = {
  tab: 'perfil',
  selectedDiscId: null,
  fcSelectedDiscId: null,
  fcSelectedAssunto: 'all',
  revSubTab: 'simulados',
  mgrSubTab: 'json_trails',
  editalFilterRole: 'all',
  editalFilterDisc: 'all',
  bankFilterRole: 'all',
  bankFilterDisc: 'all',
  bankFilterAssunto: 'all',
  bankFilterDiff: 'all',
  bankSearchTerm: '',
  importDraft: null,
  importDestDisc: '',
  importDestAssunto: '',
  importSplitLarge: false,
  batchSummary: null,
  examImportRoleCode: 'AGENTE_ADMINISTRATIVO',

  async init() {
    if (localStorage.getItem(LS_KEYS.THEME) === 'dark') document.documentElement.classList.add('dark');
    this.setViewportMode(localStorage.getItem(LS_KEYS.VIEWPORT) || 'auto', false);
    await loadLocalState();
    initFirebase();
    PWAInstaller.init();
    updateAuthBadges();
  },

  toggleTheme() {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem(LS_KEYS.THEME, isDark ? 'dark' : 'light');
  },

  setViewportMode(mode, save = true) {
    document.body.classList.remove('force-mobile', 'force-desktop');
    if (mode === 'mobile') document.body.classList.add('force-mobile');
    if (mode === 'desktop') document.body.classList.add('force-desktop');
    if (save) localStorage.setItem(LS_KEYS.VIEWPORT, mode);
    document.querySelectorAll('.js-viewport-select').forEach((el) => (el.value = mode));
  },

  saveProfileName(val) {
    state.profileName = String(val || '').trim();
    updateAuthBadges();
    persistState(true);
    showToast('Nome do perfil atualizado!', 'success');
  },

  setRole(roleId) {
    state.selectedRole = roleId;
    this.bankFilterRole = roleId || 'all';
    this.editalFilterRole = roleId || 'all';
    this.bankFilterDisc = 'all';
    this.bankFilterAssunto = 'all';
    this.selectedDiscId = null;
    this.fcSelectedDiscId = null;
    this.fcSelectedAssunto = 'all';
    const { canonicalDisciplines: visibleDiscs } = getCanonicalDisciplineMap(roleId);
    if (visibleDiscs.length && !visibleDiscs.some((d) => d.id === this.importDestDisc)) this.importDestDisc = visibleDiscs[0].id;
    persistState(true);
    this.render();
  },

  toggleIntensiveMode() {
    state.modoIntensivo = !state.modoIntensivo;
    persistState(true);
    showToast(state.modoIntensivo
      ? `🔥 Modo Intensivão ATIVADO! Meta diária: ${getDailyTargetQuestions()} questões.`
      : '📘 Modo Intensivão desativado.',
    state.modoIntensivo ? 'warn' : 'info');
    this.render();
  },

  setTab(tab) {
    this.tab = tab;
    this.render();
  },

  toggleTrailPriority(trailId) {
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    t.isHighPriority = !t.isHighPriority;
    persistState(true, isAdminUser());
    if (!document.getElementById('player-overlay').classList.contains('hidden') && Player.mode === 'read') Player.renderRead();
    else this.render();
  },

  updateTopMetrics() {
    document.querySelectorAll('.js-streak').forEach((el) => (el.textContent = state.stats.streak || 0));
    document.querySelectorAll('.js-xp').forEach((el) => (el.textContent = state.stats.xp || 0));
    const dueCount = SRSEngine.getDueQuestions(false).length;
    document.querySelectorAll('.js-due-badge').forEach((el) => { el.textContent = dueCount; el.classList.toggle('hidden', dueCount === 0); });
    const fcDueCount = SRSEngine.getDueFlashcards(state.userFlashcards || []).length;
    document.querySelectorAll('.js-fc-due-badge').forEach((el) => { el.textContent = fcDueCount; el.classList.toggle('hidden', fcDueCount === 0); });
    const errCount = (state.errors || []).length;
    document.querySelectorAll('.js-err-badge').forEach((el) => { el.textContent = errCount; el.classList.toggle('hidden', errCount === 0); });

    document.querySelectorAll('.nav-btn').forEach((b) => {
      const active = b.dataset.tab === this.tab;
      b.className = `nav-btn w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-extrabold transition ${active ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'}`;
    });
    document.querySelectorAll('.nav-btn-mob').forEach((b) => {
      const active = b.dataset.tab === this.tab;
      b.className = `nav-btn-mob relative flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-xl text-[10px] font-extrabold ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'}`;
    });
  },

  render() {
    if (!currentUser) return;
    this.updateTopMetrics();
    const root = document.getElementById('view-root');
    if (this.tab === 'perfil') root.innerHTML = this.viewPerfil();
    else if (this.tab === 'trilhas') root.innerHTML = this.viewTrilhas();
    else if (this.tab === 'flashcards') root.innerHTML = this.viewFlashcards();
    else if (this.tab === 'revisoes') root.innerHTML = this.viewRevisoes();
    else if (this.tab === 'erros') root.innerHTML = this.viewErros();
    else { root.innerHTML = this.viewAjustes(); this.bindDropzone(); }
  },

  // =======================================================================
  // ABA 1: PERFIL (NOME, CARGOS DESEJADOS, EVOLUÇÃO & EDITAL)
  // =======================================================================
  viewPerfil() {
    const admin = isAdminUser();
    const currentRole = state.selectedRole || 'all';
    const displayName = state.profileName || currentUser?.displayName || (currentUser?.email || '').split('@')[0] || 'Candidato';
    const { canonicalDisciplines: discs, idToCanonical } = getCanonicalDisciplineMap(currentRole);
    const discIds = new Set(discs.map((d) => d.id));
    const roleTrails = state.trails.filter((t) => discIds.has(idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)));
    const doneTrails = roleTrails.filter((t) => state.progress?.[t.id]?.mastered).length;
    const trailPct = roleTrails.length ? Math.round((doneTrails / roleTrails.length) * 100) : 0;

    let totalQ = 0, totalCorrect = 0;
    Object.entries(state.discStats || {}).forEach(([dId, st]) => {
      const canonId = idToCanonical.get(String(dId)) || String(dId);
      if (discIds.has(canonId) && st) { totalQ += st.answered || 0; totalCorrect += st.correct || 0; }
    });
    const avgAcc = totalQ > 0 ? Math.round((totalCorrect / totalQ) * 100) : 0;

    const exams = state.examHistory || [];
    const avgExamScore = exams.length
      ? (exams.reduce((acc, e) => acc + Number(e.score100 !== undefined ? e.score100 : e.pct || 0), 0) / exams.length).toFixed(1)
      : '0.0';

    const cd = getExamCountdown();
    const intensive = isIntensiveMode();

    const { canonicalDisciplines: editalDiscs, idToCanonical: editalCanonMap } = getCanonicalDisciplineMap(this.editalFilterRole);
    const editalEntries = (state.edital || []).filter((item) => {
      if (this.editalFilterRole && this.editalFilterRole !== 'all') {
        const cargos = Array.isArray(item.cargo) ? item.cargo : ['ag_adm', 'ace'];
        if (!cargos.includes(this.editalFilterRole)) return false;
      }
      if (this.editalFilterDisc && this.editalFilterDisc !== 'all') {
        const itemCanon = editalCanonMap.get(String(item.disciplineId)) || String(item.disciplineId);
        const filterCanon = editalCanonMap.get(String(this.editalFilterDisc)) || String(this.editalFilterDisc);
        if (itemCanon !== filterCanon) return false;
      }
      return true;
    });

    const chartSeries = exams.slice(0, 8).reverse().map((e, idx) => ({
      label: `#${idx + 1}`,
      score: Math.max(0, Math.min(100, Number(e.score100 !== undefined ? e.score100 : e.pct || 0)))
    }));

    const svgChartHtml = chartSeries.length >= 2 ? (() => {
      const w = 520, h = 140, padX = 32, padY = 20;
      const innerW = w - padX * 2, innerH = h - padY * 2;
      const pts = chartSeries.map((pt, i) => {
        const x = padX + (i / (chartSeries.length - 1)) * innerW;
        const y = padY + innerH - (pt.score / 100) * innerH;
        return { ...pt, x, y };
      });
      const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      return `
        <svg viewBox="0 0 ${w} ${h}" class="w-full h-36 overflow-visible">
          <line x1="${padX}" y1="${padY + innerH * 0.5}" x2="${w - padX}" y2="${padY + innerH * 0.5}" stroke="currentColor" stroke-dasharray="4 4" class="text-slate-300 dark:text-slate-700" />
          <polyline fill="none" stroke="#4f46e5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${poly}" />
          ${pts.map((p) => `
            <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="#4f46e5" />
            <text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="800" fill="currentColor" class="text-slate-700 dark:text-slate-200">${p.score}</text>
            <text x="${p.x.toFixed(1)}" y="${h - 2}" text-anchor="middle" font-size="10" font-weight="700" fill="currentColor" class="text-slate-400">${escHtml(p.label)}</text>
          `).join('')}
        </svg>
      `;
    })() : `<p class="text-xs text-slate-400 py-4 text-center">Conclua ao menos 2 simulados/cartões para visualizar a curva de evolução.</p>`;

    return `
      <div class="space-y-5 animate-fade-in">
        <!-- DADOS DO PERFIL & CARGOS DESEJADOS -->
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-sm space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-3">
              <div class="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center font-black text-xl shadow">👤</div>
              <div>
                <div class="flex items-center gap-2">
                  <h2 class="font-black text-lg sm:text-xl">${escHtml(displayName)}</h2>
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${admin ? 'bg-amber-100 text-amber-800' : 'bg-indigo-100 text-indigo-700'}">${admin ? '👑 Admin' : '🎓 Estudante'}</span>
                </div>
                <p class="text-xs text-slate-400">${escHtml(currentUser?.email || '')} • Prova: 21/02/2027 (${cd.daysRemaining}d)</p>
              </div>
            </div>
            <button type="button" onclick="App.toggleIntensiveMode()" class="px-3.5 py-2 rounded-xl text-xs font-black ${intensive ? 'bg-amber-400 text-slate-950' : 'bg-slate-100 dark:bg-slate-800'}">
              ${intensive ? '🔥 Intensivão: ATIVO' : '📘 Intensivão: OFF'}
            </button>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Nome no Perfil</label>
              <div class="flex gap-2">
                <input id="profile-name-input" value="${escHtml(displayName)}" placeholder="Seu nome" class="flex-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold" />
                <button type="button" onclick="App.saveProfileName(document.getElementById('profile-name-input').value)" class="px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black">Salvar</button>
              </div>
            </div>
            <div>
              <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Cargos Desejados (AG, ACE ou Ambos)</label>
              <div class="flex flex-wrap gap-1.5">
                ${ROLES.map((r) => `
                  <button type="button" onclick="App.setRole('${r.id}')" class="px-3 py-2 rounded-xl text-xs font-extrabold transition ${currentRole === r.id ? 'bg-indigo-600 text-white shadow-sm' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">${escHtml(r.label)}</button>
                `).join('')}
              </div>
            </div>
          </div>
        </div>

        <!-- EVOLUÇÃO -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Trilhas Concluídas</p>
            <p class="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1">${trailPct}%</p>
            <p class="text-[11px] text-slate-500">${doneTrails}/${roleTrails.length} trilhas</p>
          </div>
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Média de Acertos</p>
            <p class="text-xl font-black text-sky-600 dark:text-sky-400 mt-1">${avgAcc}%</p>
            <p class="text-[11px] text-slate-500">${totalCorrect}/${totalQ} questões</p>
          </div>
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Média Simulados</p>
            <p class="text-xl font-black text-violet-600 dark:text-violet-400 mt-1">${avgExamScore}</p>
            <p class="text-[11px] text-slate-500">Escala 0–100 (${exams.length})</p>
          </div>
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Flashcards no Baralho</p>
            <p class="text-xl font-black text-amber-600 dark:text-amber-400 mt-1">${(state.userFlashcards || []).length}</p>
            <p class="text-[11px] text-slate-500">${SRSEngine.getDueFlashcards(state.userFlashcards || []).length} para revisar hoje</p>
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-2">
          <h3 class="font-black text-sm">📈 Evolução nas Provas &amp; Simulados (0–100)</h3>
          ${svgChartHtml}
        </div>

        <!-- EDITAL VERTICALIZADO -->
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="font-black text-base">📋 Edital — Cargo, Disciplina, Assunto e Trilhas</h3>
              <p class="text-xs text-slate-500">Relaciona cada item do edital ao cargo, à disciplina e à trilha correspondente.</p>
            </div>
            ${admin ? `<button type="button" onclick="App.openNewEditalModal()" class="px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black">+ Novo Item no Edital</button>` : ''}
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Filtrar por Cargo</label>
              <select name="edital-filter-role" onchange="App.editalFilterRole=this.value; App.editalFilterDisc='all'; App.render();" class="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
                ${ROLES.map((r) => `<option value="${r.id}" ${this.editalFilterRole === r.id ? 'selected' : ''}>${escHtml(r.label)}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Filtrar por Disciplina</label>
              <select name="edital-filter-disc" onchange="App.editalFilterDisc=this.value; App.render();" class="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
                <option value="all">Todas as Disciplinas</option>
                ${editalDiscs.map((d) => `<option value="${d.id}" ${this.editalFilterDisc === d.id ? 'selected' : ''}>${escHtml(d.short)}</option>`).join('')}
              </select>
            </div>
          </div>

          ${editalEntries.length === 0 ? `
            <p class="text-xs text-slate-400 text-center py-4">Nenhum assunto cadastrado no edital para este filtro.</p>
          ` : `
            <div class="space-y-2 max-h-96 overflow-y-auto">
              ${editalEntries.map((ed) => {
                const d = ed.disciplineId ? getDiscipline(resolveCanonicalDisciplineId(ed.disciplineId)) : null;
                const trail = ed.trailId ? state.trails.find((t) => t.id === ed.trailId) : null;
                const cargos = Array.isArray(ed.cargo) ? ed.cargo : ['ag_adm', 'ace'];
                const cargoLabels = cargos.map((c) => c === 'ag_adm' ? 'AG' : 'ACE').join(' / ');
                return `
                  <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div class="space-y-0.5 min-w-0">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">${escHtml(cargoLabels)}</span>
                        <span class="px-2 py-0.5 rounded bg-white dark:bg-slate-900 text-[10px] font-black">${escHtml(d ? d.short : 'Sem Disciplina')}</span>
                      </div>
                      <p class="font-black text-sm">${escHtml(ed.assunto || 'Assunto')}</p>
                      <p class="text-[11px] text-slate-400">${trail ? `Trilha: ${escHtml(trail.title)}` : 'Sem trilha vinculada'}</p>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                      ${trail ? `<button type="button" onclick="Player.openTrailRead('${trail.id}')" class="px-3 py-1.5 rounded-xl bg-indigo-600 text-white font-black">📖 Estudar</button>` : ''}
                      ${admin ? `<button type="button" onclick="App.openEditEditalModal('${ed.id}')" class="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 font-extrabold">✏️</button>` : ''}
                      ${admin && !ed.trailId ? `<button type="button" onclick="App.deleteEditalEntry('${ed.id}')" class="px-2.5 py-1.5 rounded-xl bg-rose-100 text-rose-600 font-extrabold">🗑️</button>` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>
    `;
  },

  openNewEditalModal() {
    if (!isAdminUser()) return;
    const { canonicalDisciplines: discs } = getCanonicalDisciplineMap('all');
    Modal.open(`
      <div class="space-y-3">
        <h3 class="font-black text-base">➕ Novo Assunto no Edital</h3>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Cargos</label>
          <div class="flex gap-3 text-xs font-bold">
            <label class="flex items-center gap-1.5"><input id="ne-role-adm" type="checkbox" checked class="accent-indigo-600" /> Ag. Administrativo (AG)</label>
            <label class="flex items-center gap-1.5"><input id="ne-role-ace" type="checkbox" checked class="accent-indigo-600" /> ACE</label>
          </div>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Disciplina</label>
          <select id="ne-disc" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold">
            <option value="">Sem disciplina</option>
            ${discs.map((d) => `<option value="${d.id}">${escHtml(d.short)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Assunto</label>
          <input id="ne-assunto" placeholder="Ex: Lei nº 8.080/1990" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold" />
        </div>
        <button type="button" onclick="App.saveNewEditalEntry()" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Salvar no Edital</button>
      </div>
    `);
  },

  saveNewEditalEntry() {
    if (!isAdminUser()) return;
    const assunto = (document.getElementById('ne-assunto')?.value || '').trim();
    if (!assunto) { showToast('Informe o assunto.', 'warn'); return; }
    const roles = [];
    if (document.getElementById('ne-role-adm')?.checked) roles.push('ag_adm');
    if (document.getElementById('ne-role-ace')?.checked) roles.push('ace');
    const discId = resolveCanonicalDisciplineId(document.getElementById('ne-disc')?.value || '');
    if (!Array.isArray(state.edital)) state.edital = [];
    state.edital.push({
      id: uid('ed'),
      cargo: roles.length ? roles : ['ag_adm', 'ace'],
      disciplineId: discId,
      assunto,
      trailId: ''
    });
    persistState(true, true);
    Modal.close();
    showToast('Assunto adicionado ao edital!', 'success');
    this.render();
  },

  openEditEditalModal(edId) {
    if (!isAdminUser()) return;
    const ed = (state.edital || []).find((x) => x.id === edId);
    if (!ed) return;
    const { canonicalDisciplines: discs } = getCanonicalDisciplineMap('all');
    const currentCanonDisc = resolveCanonicalDisciplineId(ed.disciplineId);
    const cargos = Array.isArray(ed.cargo) ? ed.cargo : ['ag_adm', 'ace'];
    Modal.open(`
      <div class="space-y-3">
        <h3 class="font-black text-base">✏️ Editar Item do Edital</h3>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Cargos</label>
          <div class="flex gap-3 text-xs font-bold">
            <label class="flex items-center gap-1.5"><input id="ee-role-adm" type="checkbox" ${cargos.includes('ag_adm') ? 'checked' : ''} class="accent-indigo-600" /> Ag. Administrativo (AG)</label>
            <label class="flex items-center gap-1.5"><input id="ee-role-ace" type="checkbox" ${cargos.includes('ace') ? 'checked' : ''} class="accent-indigo-600" /> ACE</label>
          </div>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Disciplina</label>
          <select id="ee-disc" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold">
            <option value="">Sem disciplina</option>
            ${discs.map((d) => `<option value="${d.id}" ${currentCanonDisc === d.id ? 'selected' : ''}>${escHtml(d.short)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Assunto</label>
          <input id="ee-assunto" value="${escHtml(ed.assunto || '')}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold" />
        </div>
        <button type="button" onclick="App.saveEditEditalEntry('${ed.id}')" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Salvar Alterações</button>
      </div>
    `);
  },

  saveEditEditalEntry(edId) {
    if (!isAdminUser()) return;
    const ed = (state.edital || []).find((x) => x.id === edId);
    if (!ed) return;
    const assunto = (document.getElementById('ee-assunto')?.value || '').trim();
    if (!assunto) { showToast('Informe o assunto.', 'warn'); return; }
    const roles = [];
    if (document.getElementById('ee-role-adm')?.checked) roles.push('ag_adm');
    if (document.getElementById('ee-role-ace')?.checked) roles.push('ace');
    const discId = resolveCanonicalDisciplineId(document.getElementById('ee-disc')?.value || '');

    ed.cargo = roles.length ? roles : ['ag_adm', 'ace'];
    ed.disciplineId = discId;
    ed.assunto = assunto;

    if (ed.trailId) {
      const tr = state.trails.find((t) => t.id === ed.trailId);
      if (tr) {
        tr.disciplineId = discId;
        tr.assunto = assunto;
      }
    }

    persistState(true, true);
    Modal.close();
    showToast('Edital atualizado!', 'success');
    this.render();
  },

  deleteEditalEntry(edId) {
    if (!isAdminUser()) return;
    state.edital = (state.edital || []).filter((x) => x.id !== edId);
    persistState(true, true);
    showToast('Item removido do edital.', 'info');
    this.render();
  },

  // =======================================================================
  // ABA 2: TRILHAS
  // =======================================================================
  viewTrilhas() {
    const currentRole = state.selectedRole || 'all';
    const { canonicalDisciplines: discs, idToCanonical } = getCanonicalDisciplineMap(currentRole);
    if (this.selectedDiscId) return this.viewDisciplineTrails(resolveCanonicalDisciplineId(this.selectedDiscId));
    const visibleDiscIds = new Set(discs.map((d) => d.id));
    const visibleTrails = state.trails.filter((t) => visibleDiscIds.has(idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)));
    const mastered = visibleTrails.filter((t) => state.progress[t.id]?.mastered).length;
    const pct = visibleTrails.length ? Math.round((mastered / visibleTrails.length) * 100) : 0;
    const draft = state.activeExamDraft;
    const cd = getExamCountdown();
    const admin = isAdminUser();

    return `
      <div class="space-y-4 animate-fade-in">
        ${draft && Array.isArray(draft.questions) && draft.questions.length > 0 ? `
          <div class="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <p class="font-black text-amber-900 dark:text-amber-200">📝 Continuar prova em andamento: ${escHtml(draft.title)}</p>
              <p class="text-[11px] text-amber-800/80 dark:text-amber-300/80">${Object.keys(draft.userAnswers || {}).length} de ${draft.questions.length} questões respondidas</p>
            </div>
            <div class="flex gap-1.5">
              <button type="button" onclick="Player.resumeExamDraft()" class="px-3.5 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-black">▶ Continuar prova</button>
              <button type="button" onclick="Player.clearExamDraft(); App.render();" class="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 font-bold text-slate-500">Descartar</button>
            </div>
          </div>
        ` : ''}

        ${admin && state.hasUnpublishedChanges ? `
          <div class="bg-orange-50 dark:bg-orange-950/40 border border-orange-300 dark:border-orange-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <p class="font-extrabold text-orange-800 dark:text-orange-200">⚠️ Você fez alterações locais no catálogo. Publique para atualizar os demais usuários.</p>
            <button type="button" onclick="CloudSync.publishGlobalCatalog()" class="px-3.5 py-1.5 rounded-xl bg-orange-600 text-white font-black">📢 Publicar Agora</button>
          </div>
        ` : ''}

        <div class="bg-gradient-to-br from-indigo-600 to-blue-700 text-white rounded-3xl p-5 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p class="text-[11px] font-bold uppercase tracking-wider text-indigo-200">TrilhaPG • ${cd.daysRemaining} dia(s) até 21/02/2027 • Meta: ${getDailyTargetQuestions()}q/dia</p>
            <h2 class="font-black text-xl sm:text-2xl mt-0.5">Suas Trilhas Teóricas</h2>
            <p class="text-xs text-indigo-100 mt-1">${mastered} de ${visibleTrails.length} trilhas dominadas (${pct}%)</p>
          </div>
          <div class="flex flex-wrap gap-2">
            ${admin ? `<button type="button" onclick="App.openNewDisciplineModal()" class="px-3.5 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-xs font-extrabold backdrop-blur">+ Nova Matéria</button>` : ''}
            ${admin ? `<button type="button" onclick="App.setTab('ajustes')" class="px-4 py-2.5 rounded-2xl bg-white text-indigo-700 text-xs font-black shadow">📥 Importar Conteúdo</button>` : ''}
          </div>
        </div>

        ${discs.length === 0 ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3">
            <p class="text-sm font-bold text-slate-500">${admin ? 'Nenhuma matéria cadastrada ainda. Crie uma matéria para começar.' : 'Nenhuma matéria disponível para o cargo selecionado no seu Perfil.'}</p>
            ${admin ? `<button type="button" onclick="App.openNewDisciplineModal()" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">+ Criar Primeira Matéria</button>` : ''}
          </div>
        ` : `
          <div class="responsive-grid-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            ${discs.map((d) => {
              const list = state.trails
                .filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) === String(d.id))
                .sort((a, b) => (a.order || 0) - (b.order || 0));
              const done = list.filter((t) => state.progress[t.id]?.mastered).length;
              const p = list.length ? Math.round((done / list.length) * 100) : 0;
              const ds = state.discStats?.[d.id];
              const accPct = ds && ds.answered > 0 ? Math.round((ds.correct / ds.answered) * 100) : null;
              const dRoles = getDisciplineRoles(d);
              const roleTag = dRoles.length === 1 ? (dRoles[0] === 'ag_adm' ? 'AG' : 'ACE') : 'Ambos';
              return `
                <div onclick="App.openDiscipline('${d.id}')" class="cursor-pointer bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-indigo-400 p-4 transition shadow-sm flex flex-col justify-between gap-3">
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex items-center gap-2.5 min-w-0">
                      <span class="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-lg shrink-0">${d.icon || '📘'}</span>
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5">
                          <h3 class="font-black text-sm truncate">${escHtml(d.short)}</h3>
                          <span class="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[9px] font-black text-slate-500">${roleTag}</span>
                        </div>
                        <p class="text-[11px] text-slate-400 line-clamp-1">${escHtml(d.name)}</p>
                      </div>
                    </div>
                    ${admin ? `
                      <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation();">
                        <button type="button" onclick="App.openEditDisciplineModal('${d.id}')" class="px-1.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 text-xs font-bold" title="Editar disciplina e cargo">✏️</button>
                        <button type="button" onclick="App.confirmDeleteDiscipline('${d.id}')" class="px-1.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-500 text-xs font-bold" title="Excluir matéria">🗑️</button>
                      </div>
                    ` : ''}
                  </div>
                  <div>
                    <div class="flex justify-between text-[11px] font-extrabold mb-1">
                      <span class="text-slate-500">${list.length} trilha(s) ${accPct !== null ? `• 🎯 ${accPct}%` : ''}</span>
                      <span class="text-indigo-600 dark:text-indigo-400">${done}/${list.length} (${p}%)</span>
                    </div>
                    <div class="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden"><div class="h-full bg-indigo-600" style="width:${p}%"></div></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `;
  },

  openDiscipline(id) { this.selectedDiscId = resolveCanonicalDisciplineId(id); this.render(); },

  viewDisciplineTrails(discId) {
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const d = getDiscipline(canonDiscId);
    const list = state.trails
      .filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) === canonDiscId)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    const totalDiscQuestions = list.reduce((sum, t) => sum + Player.getTrailQuestions(t).length, 0);
    const admin = isAdminUser();

    return `
      <div class="space-y-4 animate-fade-in">
        <div class="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3">
          <button type="button" onclick="App.selectedDiscId=null; App.render();" class="px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold">← Todas as Matérias</button>
          <div class="flex flex-wrap items-center gap-2">
            ${admin ? `<button type="button" onclick="App.openEditDisciplineModal('${canonDiscId}')" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold">✏️ Editar Matéria</button>` : ''}
            ${admin && list.length > 0 ? `<button type="button" onclick="App.exportDisciplineTrailsJson('${canonDiscId}')" class="px-3.5 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 hover:bg-emerald-200 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold">⬇️ Baixar JSON (${list.length})</button>` : ''}
            ${admin && totalDiscQuestions > 0 ? `<button type="button" onclick="App.confirmClearDiscTrailQuestions('${canonDiscId}')" class="px-3.5 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-950/60 hover:bg-amber-200 text-amber-800 dark:text-amber-300 text-xs font-extrabold">🧹 Limpar Questões (${totalDiscQuestions})</button>` : ''}
            ${admin && list.length > 0 ? `<button type="button" onclick="App.confirmDeleteAllTrailsInDisc('${canonDiscId}')" class="px-3.5 py-1.5 rounded-xl bg-rose-100 dark:bg-rose-950/60 hover:bg-rose-200 text-rose-700 dark:text-rose-300 text-xs font-extrabold">🗑️ Excluir Trilhas (${list.length})</button>` : ''}
            ${admin ? `<button type="button" onclick="App.confirmDeleteDiscipline('${canonDiscId}')" class="px-3.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 text-xs font-extrabold">🗑️ Excluir Matéria</button>` : ''}
            ${admin ? `<button type="button" onclick="App.importDestDisc='${canonDiscId}'; App.setTab('ajustes');" class="px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">📥 Importar Apostila</button>` : ''}
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5">
          <h2 class="font-black text-lg">${d.icon || '📘'} ${escHtml(d.short)}</h2>
          <p class="text-xs text-slate-500 mt-0.5">${escHtml(d.name)}</p>
        </div>

        ${list.length === 0 ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3">
            <p class="text-sm font-bold text-slate-500">Nenhuma trilha cadastrada nesta matéria ainda.</p>
            ${admin ? `<button type="button" onclick="App.importDestDisc='${canonDiscId}'; App.setTab('ajustes');" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">📥 Subir apostila .docx agora</button>` : ''}
          </div>
        ` : `
          <div class="responsive-grid-2 grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            ${list.map((t, idx) => {
              const prog = state.progress[t.id] || { mastered: false, bestScore: 0, readSections: {} };
              const readCount = Object.values(prog.readSections || {}).filter(Boolean).length;
              const secTotal = (t.sections || []).length;
              const qLen = Player.getTrailQuestions(t).length;
              return `
                <div class="bg-white dark:bg-slate-900 rounded-2xl border ${prog.mastered ? 'border-emerald-300 dark:border-emerald-800' : 'border-slate-200 dark:border-slate-800'} p-4 shadow-sm flex flex-col justify-between gap-3">
                  <div>
                    <div class="flex items-center justify-between gap-1.5 mb-1.5">
                      <span class="text-[10px] font-black uppercase text-indigo-600 dark:text-indigo-400">Etapa ${idx + 1} • ${escHtml(getTrailAssunto(t))}</span>
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-100 dark:bg-slate-800">${qLen}/${MAX_QUESTIONS_PER_TRAIL}q</span>
                    </div>
                    <h3 class="font-black text-sm sm:text-base">${escHtml(t.title)}</h3>
                    <p class="text-xs text-slate-500 mt-0.5">${escHtml(t.subtitle)} • ${readCount}/${secTotal} lidas</p>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button type="button" onclick="Player.openTrailRead('${t.id}')" class="flex-1 py-2 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">${prog.mastered ? '✅ Estudar' : '📖 Estudar'}</button>
                    ${qLen > 0 ? `<button type="button" onclick="Player.openTrailQuiz('${t.id}')" class="px-3 py-2 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-xs font-extrabold">🎯 Quiz</button>` : ''}
                    ${admin ? `<button type="button" onclick="App.openImportTrailQuestionsModal('${t.id}')" class="px-3 py-2 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold">📥 JSON</button>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `;
  },

  // =======================================================================
  // ABA 3: REVISÕES COM FLASHCARDS (DISCIPLINAS DO EDITAL -> ASSUNTOS)
  // =======================================================================
  getSafeDisciplineAssuntos(discId) {
    const canonId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const belongsToDisc = (id) => (idToCanonical.get(String(id)) || String(id)) === canonId;

    const set = new Set();
    (state.trails || []).forEach((t) => {
      if (belongsToDisc(t.disciplineId)) {
        const a = String(getTrailAssunto(t) || '').trim();
        if (a) set.add(a);
      }
    });
    (state.edital || []).forEach((ed) => {
      if (belongsToDisc(ed.disciplineId)) {
        const a = String(ed.assunto || '').trim();
        if (a) set.add(a);
      }
    });
    (state.userFlashcards || []).forEach((fc) => {
      if (belongsToDisc(fc.disciplineId)) {
        const a = String(fc.assunto || '').trim();
        if (a) set.add(a);
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  },

  viewFlashcards() {
    const currentRole = state.selectedRole || 'all';
    const { canonicalDisciplines: discs, idToCanonical } = getCanonicalDisciplineMap(currentRole);
    const admin = isAdminUser();
    const userCards = state.userFlashcards || [];
    const catalogCards = state.adminFlashcardsCatalog || [];
    const userCardIds = new Set(userCards.map((c) => String(c.id)));
    const availableToDownload = catalogCards.filter((c) => !userCardIds.has(String(c.id)));
    const totalDueAll = SRSEngine.getDueFlashcards(userCards).length;

    if (this.fcSelectedDiscId) {
      const canonDiscId = resolveCanonicalDisciplineId(this.fcSelectedDiscId);
      const d = getDiscipline(canonDiscId);
      const discAssuntos = this.getSafeDisciplineAssuntos(canonDiscId);
      const discUserCards = userCards.filter((c) => (idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === canonDiscId);
      const discCatalogCount = catalogCards.filter((c) => (idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === canonDiscId).length;
      const discCatalogAvailable = availableToDownload.filter((c) => (idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === canonDiscId);
      const activeAssunto = this.fcSelectedAssunto;
      const filteredCards = activeAssunto === 'all'
        ? discUserCards
        : discUserCards.filter((c) => String(c.assunto || '').trim() === activeAssunto);
      const dueInView = SRSEngine.getDueFlashcards(filteredCards);

      return `
        <div class="space-y-4 animate-fade-in">
          <div class="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3">
            <button type="button" onclick="App.fcSelectedDiscId=null; App.fcSelectedAssunto='all'; App.render();" class="px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold">← Todas as Disciplinas</button>
            <div class="flex flex-wrap items-center gap-2">
              ${admin ? `<button type="button" onclick="App.openImportFlashcardsJsonModal('${canonDiscId}')" class="px-3.5 py-1.5 rounded-xl bg-amber-400 text-slate-950 text-xs font-black">📥 Importar Flashcards JSON (ADM)</button>` : ''}
              ${discCatalogAvailable.length > 0 ? `<button type="button" onclick="App.downloadAdminFlashcards('${canonDiscId}')" class="px-3.5 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-black">⬇️ Baixar da Base (${discCatalogAvailable.length})</button>` : ''}
              ${(discUserCards.length > 0 || (admin && discCatalogCount > 0)) ? `<button type="button" onclick="App.confirmClearDisciplineFlashcards('${canonDiscId}')" class="px-3.5 py-1.5 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-extrabold">🧹 Limpar Disciplina (${Math.max(discUserCards.length, discCatalogCount)})</button>` : ''}
              <button type="button" onclick="App.openNewFlashcardModal('${canonDiscId}', App.fcSelectedAssunto === 'all' ? '' : App.fcSelectedAssunto)" class="px-3.5 py-1.5 rounded-xl bg-violet-600 text-white text-xs font-black">+ Criar Cartão</button>
            </div>
          </div>

          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="font-black text-lg">${d.icon || '📘'} ${escHtml(d.short)} — Flashcards</h2>
              <p class="text-xs text-slate-500">${discUserCards.length} cartão(ões) no seu baralho • ${dueInView.length} para revisar agora (SRS)</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" onclick="Player.openFlashcardDeck(${JSON.stringify(dueInView).replace(/"/g, '&quot;')}, 'SRS • ${escHtml(d.short)}')" class="px-4 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-black ${dueInView.length ? '' : 'opacity-40'}" ${dueInView.length ? '' : 'disabled'}>▶ Revisar Vencidos (${dueInView.length})</button>
              <button type="button" onclick="Player.openFlashcardDeck(${JSON.stringify(filteredCards).replace(/"/g, '&quot;')}, 'Baralho • ${escHtml(d.short)}')" class="px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold ${filteredCards.length ? '' : 'opacity-40'}" ${filteredCards.length ? '' : 'disabled'}>🃏 Estudar Todos (${filteredCards.length})</button>
            </div>
          </div>

          <!-- ASSUNTOS ESPELHADOS EXCLUSIVAMENTE DESTA DISCIPLINA -->
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
            <p class="text-[10px] font-black uppercase text-slate-400">Assuntos de ${escHtml(d.short)}:</p>
            <div class="flex flex-wrap gap-1.5">
              <button type="button" onclick="App.fcSelectedAssunto='all'; App.render();" class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${activeAssunto === 'all' ? 'bg-violet-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">Todos (${discUserCards.length})</button>
              ${discAssuntos.map((ass) => {
                const cnt = discUserCards.filter((c) => String(c.assunto || '').trim() === ass).length;
                return `<button type="button" onclick="App.fcSelectedAssunto=${JSON.stringify(ass).replace(/"/g, '&quot;')}; App.render();" class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${activeAssunto === ass ? 'bg-violet-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">${escHtml(ass)} (${cnt})</button>`;
              }).join('')}
            </div>
          </div>

          ${filteredCards.length === 0 ? `
            <div class="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3">
              <p class="text-xs font-bold text-slate-500">Nenhum flashcard neste assunto ainda. Crie um cartão pessoal ou baixe os cartões da base do ADM.</p>
              <div class="flex flex-wrap justify-center gap-2">
                <button type="button" onclick="App.openNewFlashcardModal('${canonDiscId}', App.fcSelectedAssunto === 'all' ? '' : App.fcSelectedAssunto)" class="px-4 py-2.5 rounded-xl bg-violet-600 text-white text-xs font-black">+ Criar Primeiro Cartão</button>
                ${discCatalogAvailable.length > 0 ? `<button type="button" onclick="App.downloadAdminFlashcards('${canonDiscId}')" class="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-black">⬇️ Baixar da Base (${discCatalogAvailable.length})</button>` : ''}
              </div>
            </div>
          ` : `
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              ${filteredCards.map((fc) => {
                const srsRec = state.fcSrs?.[fc.id];
                const isDue = !srsRec || srsRec.due <= todayISO(0);
                return `
                  <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 text-xs">
                    <div class="flex items-center justify-between gap-2">
                      <span class="px-2 py-0.5 rounded bg-violet-100 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 text-[10px] font-black truncate">${escHtml(fc.assunto || 'Geral')}</span>
                      <div class="flex items-center gap-1.5 shrink-0">
                        <span class="text-[10px] font-bold ${isDue ? 'text-orange-600' : 'text-emerald-600'}">${isDue ? '🔄 Hoje' : `📅 ${srsRec.due}`}</span>
                        <button type="button" onclick="App.deleteUserFlashcard('${fc.id}')" class="text-rose-500 font-bold" title="Excluir cartão">🗑️</button>
                      </div>
                    </div>
                    <p class="font-black text-sm">${escHtml(fc.frente)}</p>
                    <p class="text-slate-600 dark:text-slate-300 pt-1 border-t border-slate-100 dark:border-slate-800">${escHtml(fc.verso)}</p>
                    ${fc.bizu ? `<p class="text-[11px] font-bold text-amber-700 dark:text-amber-300">💡 ${escHtml(fc.bizu)}</p>` : ''}
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      `;
    }

    return `
      <div class="space-y-4 animate-fade-in">
        <div class="bg-gradient-to-br from-violet-600 to-indigo-700 text-white rounded-3xl p-5 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p class="text-[11px] font-bold uppercase tracking-wider text-violet-200">Recordação Ativa • Revisão Espaçada (SRS)</p>
            <h2 class="font-black text-xl sm:text-2xl mt-0.5">🃏 Revisões com Flashcards</h2>
            <p class="text-xs text-violet-100 mt-1">${userCards.length} cartão(ões) no seu baralho • ${totalDueAll} vencido(s) hoje</p>
          </div>
          <div class="flex flex-wrap gap-2">
            ${admin ? `<button type="button" onclick="App.openImportFlashcardsJsonModal('')" class="px-4 py-2.5 rounded-2xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black shadow">📥 Importar Flashcards JSON (ADM)</button>` : ''}
            ${availableToDownload.length > 0 ? `<button type="button" onclick="App.downloadAdminFlashcards('all')" class="px-4 py-2.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black shadow">⬇️ Baixar da Base (${availableToDownload.length})</button>` : ''}
            <button type="button" onclick="App.openNewFlashcardModal('', '')" class="px-4 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-white text-xs font-extrabold backdrop-blur">+ Criar Cartão</button>
            <button type="button" onclick="Player.openFlashcardDeck(SRSEngine.getDueFlashcards(state.userFlashcards || []), 'Revisão Espaçada Geral')" class="px-4 py-2.5 rounded-2xl bg-white text-violet-700 text-xs font-black shadow ${totalDueAll ? '' : 'opacity-50'}" ${totalDueAll ? '' : 'disabled'}>▶ Revisar Hoje (${totalDueAll})</button>
          </div>
        </div>

        ${discs.length === 0 ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center">
            <p class="text-sm font-bold text-slate-500">Nenhuma disciplina cadastrada para o cargo selecionado no Perfil.</p>
          </div>
        ` : `
          <div class="responsive-grid-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            ${discs.map((d) => {
              const dCards = userCards.filter((c) => (idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === String(d.id));
              const dDue = SRSEngine.getDueFlashcards(dCards).length;
              const dBaseAvail = availableToDownload.filter((c) => (idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === String(d.id)).length;
              const assuntosCount = this.getSafeDisciplineAssuntos(d.id).length;
              return `
                <div onclick="App.fcSelectedDiscId='${d.id}'; App.fcSelectedAssunto='all'; App.render();" class="cursor-pointer bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-violet-400 p-4 transition shadow-sm flex flex-col justify-between gap-3">
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex items-center gap-2.5 min-w-0">
                      <span class="w-9 h-9 rounded-xl bg-violet-50 dark:bg-violet-950/50 flex items-center justify-center text-lg shrink-0">${d.icon || '📘'}</span>
                      <div class="min-w-0">
                        <h3 class="font-black text-sm truncate">${escHtml(d.short)}</h3>
                        <p class="text-[11px] text-slate-400">${assuntosCount} assunto(s) do edital</p>
                      </div>
                    </div>
                    ${dDue > 0 ? `<span class="px-2 py-0.5 rounded-full bg-violet-600 text-white text-[10px] font-black">${dDue} hoje</span>` : ''}
                  </div>
                  <div class="flex items-center justify-between text-[11px] font-extrabold pt-2 border-t border-slate-100 dark:border-slate-800">
                    <span class="text-slate-500">🃏 ${dCards.length} cartão(ões)</span>
                    ${dBaseAvail > 0 ? `<span class="text-emerald-600 dark:text-emerald-400">⬇️ +${dBaseAvail} na base</span>` : `<span class="text-violet-600 dark:text-violet-400">Abrir →</span>`}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `;
  },

  confirmClearDisciplineFlashcards(discId) {
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const d = getDiscipline(canonDiscId);
    const admin = isAdminUser();
    const userCount = (state.userFlashcards || []).filter((c) => (idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === canonDiscId).length;
    const catCount = (state.adminFlashcardsCatalog || []).filter((c) => (idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === canonDiscId).length;
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-rose-600">🧹 Limpar Flashcards de ${escHtml(d.short)}</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Deseja remover <strong>${userCount} cartão(ões)</strong> do seu baralho${admin && catCount > 0 ? ` e <strong>${catCount} cartão(ões)</strong> da Base Oficial ADM` : ''} em <strong>${escHtml(d.short)}</strong>?
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.clearDisciplineFlashcards('${canonDiscId}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Confirmar Limpeza</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  clearDisciplineFlashcards(discId) {
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const admin = isAdminUser();
    const removedIds = new Set();
    state.userFlashcards = (state.userFlashcards || []).filter((c) => {
      if ((idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === canonDiscId) {
        removedIds.add(String(c.id));
        return false;
      }
      return true;
    });
    if (admin && Array.isArray(state.adminFlashcardsCatalog)) {
      state.adminFlashcardsCatalog = state.adminFlashcardsCatalog.filter((c) => {
        if ((idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId)) === canonDiscId) {
          removedIds.add(String(c.id));
          return false;
        }
        return true;
      });
    }
    if (state.fcSrs) {
      removedIds.forEach((id) => delete state.fcSrs[id]);
    }
    this.fcSelectedAssunto = 'all';
    persistState(true, admin);
    showToast('Flashcards da disciplina removidos!', 'info');
    this.render();
  },

  openNewFlashcardModal(preDiscId = '', preAssunto = '') {
    const { canonicalDisciplines: discs } = getCanonicalDisciplineMap('all');
    const selectedDisc = resolveCanonicalDisciplineId(preDiscId || this.fcSelectedDiscId || discs[0]?.id || '');
    const assuntos = selectedDisc ? this.getSafeDisciplineAssuntos(selectedDisc) : [];
    Modal.open(`
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">🃏 Novo Flashcard Pessoal</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Disciplina</label>
          <select id="nfc-disc" onchange="App.updateFlashcardModalAssuntos(this.value)" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold">
            ${discs.map((d) => `<option value="${d.id}" ${d.id === selectedDisc ? 'selected' : ''}>${escHtml(d.short)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Assunto (do Edital / Trilhas ou novo)</label>
          <input id="nfc-assunto" list="nfc-assunto-list" value="${escHtml(preAssunto)}" placeholder="Selecione ou digite o assunto" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold" />
          <datalist id="nfc-assunto-list">
            ${assuntos.map((a) => `<option value="${escHtml(a)}"></option>`).join('')}
          </datalist>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Frente (Pergunta / Conceito)</label>
          <textarea id="nfc-frente" rows="2" placeholder="Digite a pergunta..." class="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-semibold"></textarea>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Verso (Resposta)</label>
          <textarea id="nfc-verso" rows="3" placeholder="Digite a resposta..." class="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-semibold"></textarea>
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Bizu / Dica (Opcional)</label>
          <input id="nfc-bizu" placeholder="Dica curta para memorização" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs" />
        </div>
        <button type="button" onclick="App.saveNewFlashcard()" class="w-full py-2.5 rounded-xl bg-violet-600 text-white text-xs font-black">Salvar Flashcard</button>
      </div>
    `);
  },

  updateFlashcardModalAssuntos(discId) {
    const dl = document.getElementById('nfc-assunto-list');
    if (!dl) return;
    const assuntos = this.getSafeDisciplineAssuntos(discId);
    dl.innerHTML = assuntos.map((a) => `<option value="${escHtml(a)}"></option>`).join('');
  },

  saveNewFlashcard() {
    const discId = resolveCanonicalDisciplineId(document.getElementById('nfc-disc')?.value || '');
    const assunto = (document.getElementById('nfc-assunto')?.value || '').trim() || 'Geral';
    const frente = (document.getElementById('nfc-frente')?.value || '').trim();
    const verso = (document.getElementById('nfc-verso')?.value || '').trim();
    const bizu = (document.getElementById('nfc-bizu')?.value || '').trim();
    if (!frente || !verso) { showToast('Preencha frente e verso do cartão.', 'warn'); return; }
    if (!Array.isArray(state.userFlashcards)) state.userFlashcards = [];
    state.userFlashcards.unshift({
      id: uid('ufc'),
      disciplineId: discId,
      assunto,
      frente,
      verso,
      bizu,
      source: 'user'
    });
    persistState(true, false);
    Modal.close();
    showToast('Flashcard adicionado ao seu baralho!', 'success');
    this.render();
  },

  deleteUserFlashcard(cardId) {
    const admin = isAdminUser();
    state.userFlashcards = (state.userFlashcards || []).filter((c) => c.id !== cardId);
    if (admin && Array.isArray(state.adminFlashcardsCatalog)) {
      state.adminFlashcardsCatalog = state.adminFlashcardsCatalog.filter((c) => c.id !== cardId);
    }
    if (state.fcSrs) delete state.fcSrs[cardId];
    persistState(true, admin);
    showToast('Flashcard removido.', 'info');
    this.render();
  },

  downloadAdminFlashcards(discFilter = 'all') {
    const canonFilter = discFilter && discFilter !== 'all' ? resolveCanonicalDisciplineId(discFilter) : 'all';
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const catalog = state.adminFlashcardsCatalog || [];
    const existingIds = new Set((state.userFlashcards || []).map((c) => String(c.id)));
    const toImport = catalog.filter((c) => {
      if (existingIds.has(String(c.id))) return false;
      const cCanon = idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId);
      if (canonFilter !== 'all' && cCanon !== canonFilter) return false;
      return true;
    });
    if (!toImport.length) {
      showToast('Todos os flashcards desta seleção já estão no seu baralho.', 'info');
      return;
    }
    if (!Array.isArray(state.userFlashcards)) state.userFlashcards = [];
    toImport.forEach((c) => state.userFlashcards.push({
      ...c,
      disciplineId: idToCanonical.get(String(c.disciplineId)) || String(c.disciplineId),
      source: 'admin_catalog'
    }));
    persistState(true, false);
    showToast(`⬇️ ${toImport.length} flashcard(s) baixado(s) para o seu baralho SRS!`, 'success');
    this.render();
  },

  openImportFlashcardsJsonModal(defaultDiscId = '') {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    const { canonicalDisciplines: discs } = getCanonicalDisciplineMap('all');
    const chosenDisc = resolveCanonicalDisciplineId(defaultDiscId || this.fcSelectedDiscId || discs[0]?.id || '');
    const assuntos = chosenDisc ? this.getSafeDisciplineAssuntos(chosenDisc) : [];
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">📥 Importar Flashcards JSON (Base Oficial ADM)</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-500">Os flashcards serão vinculados à disciplina selecionada abaixo (ou à trilha/disciplina declarada no próprio JSON).</p>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Disciplina de Destino</label>
            <select id="ifc-disc" onchange="App.updateImportFcAssuntos(this.value)" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold">
              ${discs.map((d) => `<option value="${d.id}" ${d.id === chosenDisc ? 'selected' : ''}>${escHtml(d.short)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Assunto Padrão</label>
            <input id="ifc-assunto" list="ifc-assunto-list" placeholder="Selecione ou digite o assunto" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold" />
            <datalist id="ifc-assunto-list">
              ${assuntos.map((a) => `<option value="${escHtml(a)}"></option>`).join('')}
            </datalist>
          </div>
        </div>
        <label class="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold cursor-pointer">
          📂 Selecionar arquivo(s) .JSON
          <input type="file" accept=".json" multiple class="hidden" onchange="App.handleFlashcardJsonFiles(this.files)" />
        </label>
        <textarea id="ifc-raw" rows="6" placeholder='{"assunto":"Protocolo","flashcards":[{"frente":"Pergunta...","verso":"Resposta...","bizu":"Opcional"}]}' class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
        <button type="button" onclick="App.saveFlashcardsFromJsonModal()" class="w-full py-3 rounded-2xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black shadow">✅ Salvar Flashcards na Base Oficial</button>
      </div>
    `);
  },

  updateImportFcAssuntos(discId) {
    const dl = document.getElementById('ifc-assunto-list');
    if (!dl) return;
    const assuntos = this.getSafeDisciplineAssuntos(discId);
    dl.innerHTML = assuntos.map((a) => `<option value="${escHtml(a)}"></option>`).join('');
  },

  async handleFlashcardJsonFiles(fileList) {
    if (!isAdminUser()) return;
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.json'));
    if (!files.length) return;
    try {
      const selectedDiscId = resolveCanonicalDisciplineId(document.getElementById('ifc-disc')?.value || this.fcSelectedDiscId || '');
      const selectedAssunto = (document.getElementById('ifc-assunto')?.value || '').trim();
      let totalCount = 0;

      for (const file of files) {
        const txt = await file.text();
        const parsed = JSON.parse(txt);
        const linkedTrail = this.resolveTrailFromHint(
          parsed?.trilhaId || parsed?.trailId || parsed?.trilhaNumero || file.name,
          ''
        );
        const discId = selectedDiscId || resolveCanonicalDisciplineId(linkedTrail?.disciplineId || '');
        const assunto = selectedAssunto || parsed?.assunto || (linkedTrail ? getTrailAssunto(linkedTrail) : '') || 'Geral';
        totalCount += this.importFlashcardsFromParsed(parsed, { disciplineId: discId, assunto });
      }

      if (!totalCount) throw new Error('Nenhum flashcard válido encontrado nos arquivos.');
      persistState(true, true);
      Modal.close();
      showToast(`✅ ${totalCount} flashcard(s) importado(s) para a disciplina selecionada!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro ao importar flashcards: ' + e.message, 'error');
    }
  },

  saveFlashcardsFromJsonModal() {
    if (!isAdminUser()) return;
    try {
      const raw = (document.getElementById('ifc-raw')?.value || '').trim();
      if (!raw) throw new Error('Cole o JSON de flashcards.');
      const parsed = JSON.parse(raw);
      const selectedDiscId = resolveCanonicalDisciplineId(document.getElementById('ifc-disc')?.value || this.fcSelectedDiscId || '');
      const selectedAssunto = (document.getElementById('ifc-assunto')?.value || '').trim();
      const linkedTrail = this.resolveTrailFromHint(
        parsed?.trilhaId || parsed?.trailId || parsed?.trilhaNumero || '',
        ''
      );
      const discId = selectedDiscId || resolveCanonicalDisciplineId(linkedTrail?.disciplineId || '');
      const assunto = selectedAssunto || parsed?.assunto || (linkedTrail ? getTrailAssunto(linkedTrail) : '') || 'Geral';

      const count = this.importFlashcardsFromParsed(parsed, { disciplineId: discId, assunto });
      if (!count) throw new Error('Nenhum flashcard válido encontrado no JSON.');
      persistState(true, true);
      Modal.close();
      showToast(`✅ ${count} flashcard(s) adicionado(s) à base oficial!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro no JSON: ' + e.message, 'error');
    }
  },

  importFlashcardsFromParsed(parsed, defaults = {}) {
    const collected = [];
    const extractFrom = (obj, parentDefaults) => {
      if (!obj || typeof obj !== 'object') return;
      const linkedTrail = this.resolveTrailFromHint(
        obj.trilhaId || obj.trailId || obj.trilhaNumero || '',
        ''
      );
      const rawDisc = parentDefaults.disciplineId
        || linkedTrail?.disciplineId
        || obj.disciplinaId
        || obj.disciplineId
        || resolveDisciplineIdFromHint(obj.disciplina || obj.materia)
        || '';
      const resolvedDisc = resolveCanonicalDisciplineId(rawDisc);
      const resolvedAssunto = parentDefaults.assunto
        || obj.assunto
        || (linkedTrail ? getTrailAssunto(linkedTrail) : '')
        || 'Geral';

      const localDefaults = {
        disciplineId: resolvedDisc,
        assunto: resolvedAssunto
      };
      if (Array.isArray(obj.flashcards)) {
        collected.push(...ApostilaParser.normalizeFlashcards(obj.flashcards, localDefaults));
      } else if (obj.frente && obj.verso) {
        collected.push(...ApostilaParser.normalizeFlashcards([obj], localDefaults));
      }
      if (Array.isArray(obj.lote)) {
        obj.lote.forEach((sub) => extractFrom(sub, localDefaults));
      }
    };

    if (Array.isArray(parsed)) parsed.forEach((item) => extractFrom(item, defaults));
    else extractFrom(parsed, defaults);

    if (!collected.length) return 0;
    if (!Array.isArray(state.adminFlashcardsCatalog)) state.adminFlashcardsCatalog = [];
    if (!Array.isArray(state.userFlashcards)) state.userFlashcards = [];

    const catMap = new Map(state.adminFlashcardsCatalog.map((c) => [String(c.id), c]));
    const usrMap = new Map(state.userFlashcards.map((c) => [String(c.id), c]));
    const forcedDisc = defaults.disciplineId ? resolveCanonicalDisciplineId(defaults.disciplineId) : '';
    collected.forEach((fc) => {
      const targetDisc = forcedDisc || resolveCanonicalDisciplineId(fc.disciplineId);
      const forcedFc = targetDisc ? { ...fc, disciplineId: targetDisc } : fc;
      catMap.set(String(forcedFc.id), forcedFc);
      usrMap.set(String(forcedFc.id), { ...forcedFc, source: 'admin_catalog' });
    });
    state.adminFlashcardsCatalog = Array.from(catMap.values());
    state.userFlashcards = Array.from(usrMap.values());
    return collected.length;
  },
  openAuditQuestionMarksModal() {
    if (!isAdminUser()) {
      showToast('🔒 Acesso restrito ao Administrador.', 'error');
      return;
    }
    const items = auditUnmarkedQuestionReferences();
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">🔎 Auditoria de Marcações em Questões</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-500">
          Encontradas <strong>${items.length}</strong> questão(ões) citando destaque/sublinhado/negrito/itálico sem marcação explícita.
        </p>
        <div class="space-y-2 max-h-80 overflow-y-auto">
          ${items.length === 0
            ? '<p class="text-xs font-bold text-emerald-600 py-3">Nenhuma pendência encontrada.</p>'
            : items.map((it) => `
              <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs space-y-1">
                <div class="flex items-center justify-between gap-2 font-black text-indigo-600 dark:text-indigo-400">
                  <span>${escHtml(it.origin)}</span>
                  <span class="text-[10px] text-slate-400">${escHtml(it.assunto)}</span>
                </div>
                <p class="font-semibold">${escHtml(it.trecho)}${it.trecho.length >= 140 ? '...' : ''}</p>
              </div>
            `).join('')
          }
        </div>
      </div>
    `);
  },

  // =======================================================================
  // AÇÕES DE TRILHAS, QUESTÕES E DISCIPLINAS
  // =======================================================================
  confirmClearTrailQuestions(trailId) {
    if (!isAdminUser()) return;
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    const count = Player.getTrailQuestions(t).length;
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-amber-700 dark:text-amber-300">🧹 Limpar Questões da Trilha</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Remover <strong>${count} questão(ões)</strong> vinculadas à trilha <strong>"${escHtml(t.title)}"</strong>? A teoria da trilha será mantida.
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.clearTrailQuestions('${t.id}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-black">Limpar Questões</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  clearTrailQuestions(trailId) {
    if (!isAdminUser()) return;
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    const removedIds = new Set((t.questions || []).map((q) => String(q.id)));
    t.questions = [];
    state.errors = (state.errors || []).filter((id) => !removedIds.has(String(id)));
    removedIds.forEach((qid) => delete state.srs[qid]);
    if (state.progress[trailId]) state.progress[trailId].mastered = false;
    persistState(true, true);
    showToast(`Questões da trilha "${t.title}" removidas.`, 'info');
    if (!document.getElementById('player-overlay').classList.contains('hidden') && Player.mode === 'read') Player.renderRead();
    else this.render();
  },

  confirmClearDiscTrailQuestions(discId) {
    if (!isAdminUser()) return;
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const d = getDiscipline(canonDiscId);
    const list = state.trails.filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) === canonDiscId);
    const totalQ = list.reduce((sum, t) => sum + Player.getTrailQuestions(t).length, 0);
    if (!totalQ) { showToast('Não há questões nas trilhas desta matéria.', 'warn'); return; }
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-amber-700 dark:text-amber-300">🧹 Limpar Questões das Trilhas</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Remover todas as <strong>${totalQ} questão(ões)</strong> das trilhas de <strong>"${escHtml(d.short)}"</strong>? As teorias continuarão intactas.
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.clearDiscTrailQuestions('${canonDiscId}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-black">Confirmar Limpeza</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  clearDiscTrailQuestions(discId) {
    if (!isAdminUser()) return;
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const list = state.trails.filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) === canonDiscId);
    const removedIds = new Set();
    list.forEach((t) => {
      (t.questions || []).forEach((q) => removedIds.add(String(q.id)));
      t.questions = [];
      if (state.progress[t.id]) state.progress[t.id].mastered = false;
    });
    state.errors = (state.errors || []).filter((id) => !removedIds.has(String(id)));
    removedIds.forEach((qid) => delete state.srs[qid]);
    persistState(true, true);
    showToast(`${removedIds.size} questão(ões) removida(s) das trilhas.`, 'info');
    this.render();
  },

  openImportTrailQuestionsModal(trailId) {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    const currentCount = Player.getTrailQuestions(t).length;
    const remainingSlots = Math.max(0, MAX_QUESTIONS_PER_TRAIL - currentCount);

    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">📥 Importar Conteúdo da Trilha (JSON)</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <div class="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200/70 dark:border-indigo-800/70 text-xs">
          <p class="font-black text-indigo-700 dark:text-indigo-300 truncate">${escHtml(t.title)}</p>
          <p class="text-[11px] text-slate-500 mt-0.5">Questões atuais: <strong>${currentCount}/${MAX_QUESTIONS_PER_TRAIL}</strong> (vagas no modo adicionar: <strong>${remainingSlots}</strong>) • Suporta <code>questoesObjetivas</code> e <code>revisaoRapida</code>.</p>
        </div>
        <div class="space-y-2.5">
          <label for="tq-json-file" class="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-extrabold cursor-pointer">
            📄 Selecionar arquivo(s) .json
            <input id="tq-json-file" name="tq-json-file" type="file" accept=".json" multiple class="hidden" onchange="App.handleBatchTrailJsonFiles(this.files, '${t.id}')" />
          </label>
          <textarea id="tq-json-raw" name="tq-json-raw" rows="7" placeholder='Cole o JSON da trilha (questoesObjetivas, revisaoRapida)...' class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
          <div class="flex items-center gap-4 text-xs font-bold">
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="tq-mode" value="replace" checked class="accent-indigo-600" />
              <span>Substituir itens da trilha</span>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="tq-mode" value="append" class="accent-indigo-600" />
              <span>Adicionar aos existentes</span>
            </label>
          </div>
        </div>
        <button type="button" onclick="App.saveTrailQuestionsFromJson('${t.id}')" class="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow">✅ Salvar na Trilha</button>
      </div>
    `);
  },

  resolveTrailFromHint(hintStr, fallbackTrailId = '') {
    const s = String(hintStr || '').trim();
    if (s) {
      const exactId = state.trails.find((tr) => String(tr.id) === s);
      if (exactId) return exactId;

      const mNum = s.match(/trilha[_\s-]*0*(\d{1,3})\b/i) || s.match(/^0*(\d{1,3})\b/);
      if (mNum) {
        const num = Number(mNum[1]);
        if (num >= 1 && num <= 200) {
          const byNum = state.trails.find((tr) => {
            const orderNum = ApostilaParser.extractTrilhaOrderNum(tr.title);
            return orderNum === num || Number(tr.order) === num;
          });
          if (byNum) return byNum;
        }
      }
    }
    return fallbackTrailId ? state.trails.find((tr) => tr.id === fallbackTrailId) || null : null;
  },

  normalizeQuestionList(rawItems, defaults = {}) {
    const letterMap = { A: 0, B: 1, C: 2, D: 3, E: 4 };
    const defaultTrailTitle = defaults.trailTitle || '';
    const defaultDiscId = defaults.disciplineId ? resolveCanonicalDisciplineId(defaults.disciplineId) : '';
    const defaultTrailId = defaults.trailId || '';
    const defaultAssunto = defaults.assunto || '';

    return rawItems.map((q, idx) => {
      if (!q || !q.enunciado) {
        throw new Error(`Questão #${idx + 1} inválida: informe "enunciado".`);
      }
      if (!Array.isArray(q.opcoes) || q.opcoes.length < 2) {
        throw new Error(`Questão #${idx + 1} inválida: informe "opcoes" com ao menos 2 alternativas.`);
      }
      let ans = q.respostaCorreta;
      if (typeof ans === 'string') {
        const up = ans.trim().toUpperCase();
        ans = letterMap[up] !== undefined ? letterMap[up] : Number(up);
      }
      ans = Number(ans);
      if (Number.isNaN(ans) || ans < 0 || ans >= q.opcoes.length) {
        throw new Error(`Questão #${idx + 1}: "respostaCorreta" inválida.`);
      }

      const rawDisc = q.disciplinaId || q.disciplineId || resolveDisciplineIdFromHint(q.disciplina || q.materia) || defaultDiscId;
      const resolvedDiscId = rawDisc ? resolveCanonicalDisciplineId(rawDisc) : '';
      const assuntoStr = String(q.assunto || q.topicoRef || defaultAssunto || defaultTrailTitle || 'Geral').trim();
      const cargosArr = normalizeRolesArray(q.cargo || q.cargos || defaults.cargo || 'all');
      const diffNorm = normalizeDifficulty(q.dificuldade || defaults.dificuldade || 'medio');

      return {
        id: q.id || uid(`q_${idx}`),
        tipo: 'multiple_choice',
        cargo: cargosArr,
        disciplinaId: resolvedDiscId,
        disciplineId: resolvedDiscId,
        assunto: assuntoStr,
        topicoRef: assuntoStr,
        dificuldade: diffNorm,
        trailId: q.trailId || defaultTrailId,
        trailTitle: q.trailTitle || defaultTrailTitle,
        enunciado: String(q.enunciado).trim(),
        opcoes: q.opcoes.map((o) => String(o).trim()),
        respostaCorreta: ans,
        fundamentacao: q.fundamentacao ? String(q.fundamentacao).trim() : '',
        dicaBanca: q.dicaBanca ? String(q.dicaBanca).trim() : ''
      };
    });
  },

  extractQuestionsFromParsedPayload(parsed) {
    const items = [];
    const pushFromObj = (obj, parentHint = '') => {
      if (!obj || typeof obj !== 'object') return;
      const hint = obj.trilhaId || obj.trailId || obj.trilhaNumero || obj.numero || obj.title || parentHint || '';
      const rawDisc = obj.disciplinaId || obj.disciplineId || resolveDisciplineIdFromHint(obj.disciplina || obj.materia);
      const meta = {
        cargo: obj.cargo || obj.cargos,
        disciplinaId: rawDisc ? resolveCanonicalDisciplineId(rawDisc) : '',
        assunto: obj.assunto,
        dificuldade: obj.dificuldade
      };
      if (Array.isArray(obj.questoesObjetivas)) {
        obj.questoesObjetivas.forEach((q) => items.push({ q: { ...meta, ...q }, hint: q.trilhaId || q.trailId || q.trilhaNumero || hint }));
      }
      if (Array.isArray(obj.questoes)) {
        obj.questoes.forEach((q) => items.push({ q: { ...meta, ...q }, hint: q.trilhaId || q.trailId || q.trilhaNumero || hint }));
      }
      if (Array.isArray(obj.questions)) {
        obj.questions.forEach((q) => items.push({ q: { ...meta, ...q }, hint: q.trilhaId || q.trailId || q.trilhaNumero || hint }));
      }
      if (Array.isArray(obj.lote)) {
        obj.lote.forEach((sub) => this.extractQuestionsFromParsedPayload(sub).forEach((x) => items.push(x)));
      }
    };

    if (Array.isArray(parsed)) {
      parsed.forEach((entry) => {
        if (entry && typeof entry === 'object' && (Array.isArray(entry.questions) || Array.isArray(entry.questoesObjetivas) || Array.isArray(entry.questoes))) {
          pushFromObj(entry);
        } else if (entry && typeof entry === 'object' && entry.enunciado) {
          const hint = entry.trilhaId || entry.trailId || entry.trilhaNumero || entry.trilha || '';
          items.push({ q: entry, hint });
        }
      });
    } else if (parsed && typeof parsed === 'object') {
      pushFromObj(parsed);
    }
    return items;
  },

  applyTrailExtrasFromParsed(parsed, defaultTrailId = '', appendMode = false) {
    const mergeArray = (existingArr, incomingArr) => {
      const base = appendMode ? [...(existingArr || [])] : [];
      const seen = new Set(base.map((x) => String(x.id || `${x.titulo}|${x.pontoChave}`).trim().toLowerCase()));
      let added = 0;
      incomingArr.forEach((item) => {
        const key = String(item.id || `${item.titulo}|${item.pontoChave}`).trim().toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          base.push(item);
          added++;
        }
      });
      return { list: base, added };
    };

    const handleSingleTrailExtras = (obj, fallbackHint = '') => {
      if (!obj || typeof obj !== 'object') return 0;
      const hint = obj.trilhaId || obj.trailId || obj.trilhaNumero || obj.numero || obj.title || fallbackHint || '';
      const targetTrail = this.resolveTrailFromHint(hint, defaultTrailId);
      if (!targetTrail) return 0;

      const rawQr = Array.isArray(obj.revisaoRapida) ? obj.revisaoRapida : (Array.isArray(obj.quickReview) ? obj.quickReview : null);
      if (!rawQr) return 0;
      const normQr = ApostilaParser.normalizeQuickReview(rawQr);
      const resQr = mergeArray(targetTrail.quickReview, normQr);
      targetTrail.quickReview = resQr.list;
      return appendMode ? resQr.added : normQr.length;
    };

    let totalQr = 0;
    if (Array.isArray(parsed)) {
      parsed.forEach((p) => { totalQr += handleSingleTrailExtras(p); });
    } else if (parsed && typeof parsed === 'object') {
      totalQr += handleSingleTrailExtras(parsed);
      if (Array.isArray(parsed.lote)) {
        parsed.lote.forEach((sub) => { totalQr += handleSingleTrailExtras(sub); });
      }
    }
    return totalQr;
  },

  upsertBankQuestions(normalizedList) {
    if (!Array.isArray(state.questionBank)) state.questionBank = [];
    const byId = new Map(state.questionBank.map((q) => [String(q.id), q]));
    normalizedList.forEach((nq) => {
      if (!nq.trailId) byId.set(String(nq.id), nq);
    });
    state.questionBank = Array.from(byId.values());
  },

  importQuestionBankItemsFromParsed(parsed, fallbackDiscId = '') {
    const rawItems = [];

    const collect = (node, inheritedMeta = {}) => {
      if (!node) return;
      if (Array.isArray(node)) {
        node.forEach((entry) => {
          if (entry && typeof entry === 'object' && entry.enunciado) {
            rawItems.push({ ...inheritedMeta, ...entry });
          } else {
            collect(entry, inheritedMeta);
          }
        });
        return;
      }
      if (typeof node === 'object') {
        const nextMeta = {
          cargo: node.cargo || node.cargos || inheritedMeta.cargo,
          disciplina: node.disciplina || node.materia || inheritedMeta.disciplina,
          disciplinaId: node.disciplinaId || node.disciplineId || inheritedMeta.disciplinaId,
          assunto: node.assunto || inheritedMeta.assunto,
          dificuldade: node.dificuldade || inheritedMeta.dificuldade
        };
        ['questoesObjetivas', 'questoes', 'questions', 'lote'].forEach((key) => {
          if (Array.isArray(node[key])) collect(node[key], nextMeta);
        });
      }
    };

    collect(parsed, {});
    if (!rawItems.length) return 0;

    const canonFallback = fallbackDiscId
      ? resolveCanonicalDisciplineId(fallbackDiscId)
      : resolveCanonicalDisciplineId(this.bankFilterDisc !== 'all' ? this.bankFilterDisc : (this.importDestDisc || ''));

    const normalized = this.normalizeQuestionList(rawItems, {
      disciplineId: canonFallback
    }).map((item) => ({
      ...item,
      id: item.id || uid('qb'),
      trailId: ''
    }));

    if (!Array.isArray(state.questionBank)) state.questionBank = [];
    const byKey = new Map();

    state.questionBank.forEach((existing) => {
      const dedupKey = `${String(existing.enunciado || '').trim().toLowerCase()}|${String(existing.assunto || '').trim().toLowerCase()}`;
      byKey.set(dedupKey, { ...existing, trailId: '' });
    });

    let addedOrUpdated = 0;
    normalized.forEach((nq) => {
      const dedupKey = `${String(nq.enunciado || '').trim().toLowerCase()}|${String(nq.assunto || '').trim().toLowerCase()}`;
      byKey.set(dedupKey, nq);
      addedOrUpdated++;
    });

    state.questionBank = Array.from(byKey.values());
    return addedOrUpdated;
  },

  async handleQuestionBankJsonFiles(fileList) {
    if (!isAdminUser()) {
      showToast('🔒 Acesso restrito ao Administrador.', 'error');
      return;
    }
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.json'));
    if (!files.length) return;
    try {
      let total = 0;
      for (const file of files) {
        const parsed = JSON.parse(await file.text());
        total += this.importQuestionBankItemsFromParsed(parsed);
      }
      if (!total) throw new Error('Nenhuma questão válida encontrada nos arquivos JSON.');
      this.bankFilterDisc = 'all';
      this.bankFilterAssunto = 'all';
      persistState(true, true);
      showToast(`✅ ${total} questão(ões) adicionada(s) ao Banco de Questões!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro ao importar JSON no banco: ' + e.message, 'error');
    }
  },

  importQuestionBankFromTextarea() {
    if (!isAdminUser()) {
      showToast('🔒 Acesso restrito ao Administrador.', 'error');
      return;
    }
    try {
      const raw = (document.getElementById('qb-json-raw')?.value || '').trim();
      if (!raw) throw new Error('Cole o JSON de questões primeiro.');
      const parsed = JSON.parse(raw);
      const total = this.importQuestionBankItemsFromParsed(parsed);
      if (!total) throw new Error('Nenhuma questão válida encontrada no JSON.');
      this.bankFilterDisc = 'all';
      this.bankFilterAssunto = 'all';
      persistState(true, true);
      showToast(`✅ ${total} questão(ões) importada(s) para o Banco de Questões!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro no JSON do banco: ' + e.message, 'error');
    }
  },

  confirmClearQuestionBank() {
    if (!isAdminUser()) {
      showToast('🔒 Acesso restrito ao Administrador.', 'error');
      return;
    }
    const count = Array.isArray(state.questionBank) ? state.questionBank.length : 0;
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-rose-600">🧹 Limpar Banco de Questões</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Deseja remover <strong>${count} questão(ões)</strong> do <strong>Banco de Questões</strong>? As trilhas teóricas e questões exclusivas de cada trilha não serão alteradas.
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.clearQuestionBank(); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Limpar Banco</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  clearQuestionBank() {
    if (!isAdminUser()) return;
    const bankIds = new Set((state.questionBank || []).map((q) => String(q.id)));
    state.questionBank = [];
    state.errors = (state.errors || []).filter((id) => !bankIds.has(String(id)));
    bankIds.forEach((qid) => {
      if (state.srs) delete state.srs[qid];
    });
    this.bankFilterAssunto = 'all';
    persistState(true, true);
    rebuildQuestionBank();
    showToast('Banco de Questões limpo! Trilhas preservadas.', 'info');
    this.render();
  },

  routeAndMergeBatchPayloads(entriesWithHints, defaultTrailId = '', appendMode = false) {
    const grouped = new Map();
    const bankOnlyRaw = [];
    let cappedCount = 0;

    entriesWithHints.forEach(({ q, hint }) => {
      const targetTrail = this.resolveTrailFromHint(hint, defaultTrailId);
      if (!targetTrail) {
        bankOnlyRaw.push(q);
        return;
      }
      if (!grouped.has(targetTrail.id)) grouped.set(targetTrail.id, { trail: targetTrail, rawQs: [] });
      grouped.get(targetTrail.id).rawQs.push(q);
    });

    const summary = [];
    grouped.forEach(({ trail, rawQs }) => {
      const canonDisc = resolveCanonicalDisciplineId(trail.disciplineId);
      const normalized = this.normalizeQuestionList(rawQs, {
        trailTitle: trail.title,
        disciplineId: canonDisc,
        trailId: trail.id,
        assunto: getTrailAssunto(trail)
      }).map((item) => ({ ...item, trailId: trail.id, disciplinaId: canonDisc, disciplineId: canonDisc }));

      const baseList = appendMode ? [...(trail.questions || [])] : [];
      const seenKeys = new Set(baseList.map((eq) => String(eq.enunciado || '').trim().toLowerCase()));
      let addedCount = 0;

      for (const nq of normalized) {
        if (baseList.length >= MAX_QUESTIONS_PER_TRAIL) {
          cappedCount++;
          continue;
        }
        const key = String(nq.enunciado || '').trim().toLowerCase();
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          baseList.push(nq);
          addedCount++;
        }
      }

      trail.questions = baseList.slice(0, MAX_QUESTIONS_PER_TRAIL);
      summary.push({
        trailId: trail.id,
        title: trail.title,
        importedCount: appendMode ? addedCount : trail.questions.length,
        totalInTrail: trail.questions.length
      });
    });

    if (bankOnlyRaw.length > 0) {
      const fallbackDisc = resolveCanonicalDisciplineId(this.importDestDisc || getCanonicalDisciplineMap('all').canonicalDisciplines?.[0]?.id || '');
      const normalizedBank = this.normalizeQuestionList(bankOnlyRaw, {
        disciplineId: fallbackDisc
      }).map((item) => ({ ...item, trailId: '' }));
      this.upsertBankQuestions(normalizedBank);
      summary.push({
        trailId: '',
        title: 'Banco Geral de Questões (Filtrável)',
        importedCount: normalizedBank.length,
        totalInTrail: normalizedBank.length
      });
    }

    return { summary, cappedCount };
  },

  async handleBatchTrailJsonFiles(fileList, defaultTrailId = '') {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.json'));
    if (!files.length) return;
    try {
      const allEntries = [];
      const parsedDocs = [];
      for (const file of files) {
        const txt = await file.text();
        const parsed = JSON.parse(txt);
        parsedDocs.push({ parsed, hint: file.name });
        const extracted = this.extractQuestionsFromParsedPayload(parsed);
        extracted.forEach((item) => {
          allEntries.push({ q: item.q, hint: item.hint || file.name });
        });
      }

      const appendMode = document.querySelector('input[name="tq-mode"]:checked')?.value === 'append';
      const fallbackDisc = resolveCanonicalDisciplineId(this.importDestDisc || getCanonicalDisciplineMap('all').canonicalDisciplines?.[0]?.id || '');
      let totalQr = 0;
      let totalFc = 0;
      parsedDocs.forEach(({ parsed, hint }) => {
        totalQr += this.applyTrailExtrasFromParsed(parsed, defaultTrailId || hint, appendMode);
        totalFc += this.importFlashcardsFromParsed(parsed, {
          disciplineId: fallbackDisc
        });
      });

      const res = this.routeAndMergeBatchPayloads(allEntries, defaultTrailId, appendMode);
      if (!res.summary.length && totalQr === 0 && totalFc === 0) {
        throw new Error('Nenhum conteúdo encontrado nos arquivos selecionados.');
      }

      this.batchSummary = res.summary;
      persistState(true, true);
      Modal.close();
      const totalImported = res.summary.reduce((a, b) => a + b.importedCount, 0);
      showToast(
        `Importado: ${totalImported} questão(ões), ${totalFc} flashcard(s) e ${totalQr} revisão(ões) rápida(s).`,
        res.cappedCount > 0 ? 'warn' : 'success'
      );
      if (!document.getElementById('player-overlay').classList.contains('hidden') && Player.mode === 'read') {
        Player.renderRead();
      } else {
        this.render();
      }
    } catch (e) {
      showToast('Erro na importação em lote: ' + e.message, 'error');
    }
  },

  saveTrailQuestionsFromJson(trailId) {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    try {
      const raw = (document.getElementById('tq-json-raw')?.value || '').trim();
      if (!raw) throw new Error('Cole o JSON ou selecione arquivo(s) .json.');
      const parsed = JSON.parse(raw);
      const entries = this.extractQuestionsFromParsedPayload(parsed);
      const mode = document.querySelector('input[name="tq-mode"]:checked')?.value || 'replace';
      const totalQr = this.applyTrailExtrasFromParsed(parsed, trailId, mode === 'append');
      const res = this.routeAndMergeBatchPayloads(entries, trailId, mode === 'append');

      if (!res.summary.length && totalQr === 0) {
        throw new Error('JSON sem questões ou revisão rápida reconhecíveis.');
      }

      this.batchSummary = res.summary;
      persistState(true, true);
      Modal.close();
      const totalImported = res.summary.reduce((a, b) => a + b.importedCount, 0);
      showToast(
        `Salvo: ${totalImported} questão(ões) e ${totalQr} revisão(ões) rápida(s).`,
        res.cappedCount > 0 ? 'warn' : 'success'
      );

      if (!document.getElementById('player-overlay').classList.contains('hidden') && Player.mode === 'read') {
        Player.renderRead();
      } else {
        this.render();
      }
    } catch (e) {
      showToast('Erro no JSON: ' + e.message, 'error');
    }
  },

  // =======================================================================
  // ABA 4: SIMULADOS & QUESTÕES
  // =======================================================================
  getFilteredBankQuestions() {
    const filterDisc = this.bankFilterDisc && this.bankFilterDisc !== 'all'
      ? resolveCanonicalDisciplineId(this.bankFilterDisc)
      : 'all';
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const rawList = QuestionBankIndex.query({
      role: this.bankFilterRole,
      disciplineId: 'all',
      assunto: 'all',
      dificuldade: this.bankFilterDiff,
      search: this.bankSearchTerm
    });
    return rawList.filter((q) => {
      if (filterDisc !== 'all') {
        const qCanon = idToCanonical.get(String(q.disciplinaId || q.disciplineId || '')) || String(q.disciplinaId || q.disciplineId || '');
        if (qCanon !== filterDisc) return false;
      }
      if (this.bankFilterAssunto && this.bankFilterAssunto !== 'all') {
        if (String(q.assunto || q.topicoRef || '').trim() !== this.bankFilterAssunto) return false;
      }
      return true;
    });
  },

  startFilteredPractice() {
    const pool = this.getFilteredBankQuestions().sort(() => Math.random() - 0.5);
    if (!pool.length) { showToast('Nenhuma questão encontrada com os filtros atuais.', 'warn'); return; }
    Player.openQueue('simulado', pool, `📚 Prática Filtrada (${pool.length}q)`);
  },

  createExamFromFilteredBank() {
    const pool = this.getFilteredBankQuestions();
    if (!pool.length) { showToast('Nenhuma questão encontrada com os filtros atuais para gerar simulado.', 'warn'); return; }
    const discName = this.bankFilterDisc !== 'all' ? getDiscipline(resolveCanonicalDisciplineId(this.bankFilterDisc)).short : 'Todas as Matérias';
    const assuntoLabel = this.bankFilterAssunto !== 'all' ? ` • ${this.bankFilterAssunto}` : '';
    const diffLabel = this.bankFilterDiff !== 'all' ? ` • ${getDifficultyBadge(this.bankFilterDiff).label}` : '';
    const roleCode = this.bankFilterRole === 'ag_adm' ? 'AGENTE_ADMINISTRATIVO' : this.bankFilterRole === 'ace' ? 'AGENTE_COMBATE_ENDEMIAS' : 'GERAL';

    const examObj = {
      id: uid('exam_filtered'),
      roleId: this.bankFilterRole || 'all',
      roleCode,
      title: `Simulado — ${discName}${assuntoLabel}${diffLabel} (${pool.length}q)`,
      durationMin: Math.max(30, pool.length * 3),
      questions: pool.map((q, i) => ({
        ...q,
        id: q.id || uid(`fq_${i}`),
        weight: Number(q.weight) || 1
      }))
    };
    state.customExams.unshift(examObj);
    persistState(true, isAdminUser());
    this.revSubTab = 'simulados';
    showToast(`Simulado criado com ${pool.length} questão(ões) em Cadernos & Cartões-Resposta Salvos!`, 'success');
    this.render();
  },

  viewRevisoes() {
    const dueAll = SRSEngine.getDueQuestions(false);
    const duePrio = SRSEngine.getDueQuestions(true);
    const { canonicalDisciplines: discs } = getCanonicalDisciplineMap(this.bankFilterRole !== 'all' ? this.bankFilterRole : 'all');
    const assuntos = QuestionBankIndex.getAssuntos(this.bankFilterDisc, this.bankFilterRole);
    const filteredBank = this.getFilteredBankQuestions();

    return `
      <div class="space-y-5 animate-fade-in">
        <div class="flex flex-wrap gap-1.5 bg-white dark:bg-slate-900 p-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 w-fit">
          <button type="button" onclick="App.revSubTab='simulados'; App.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold ${this.revSubTab === 'simulados' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">🏆 Simulados &amp; Cartão Bolhas</button>
          <button type="button" onclick="App.revSubTab='due'; App.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold ${this.revSubTab === 'due' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">🔄 Revisões SRS (${dueAll.length})</button>
          <button type="button" onclick="App.revSubTab='bank'; App.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold ${this.revSubTab === 'bank' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">📚 Banco de Questões (${(state.questionBank || []).length})</button>
        </div>

        ${this.revSubTab === 'simulados' ? this.renderSimuladosSubTab() : ''}

        ${this.revSubTab === 'due' ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div><h2 class="font-black text-lg">Fila SRS de Hoje (${todayISO(0)})</h2><p class="text-xs text-slate-500">Revisões espaçadas agendadas${isIntensiveMode() ? ' • Ritmo acelerado (Modo Intensivão)' : ''}.</p></div>
              <div class="flex gap-2">
                <button type="button" onclick="App.startSRS(true)" class="px-3.5 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-black ${duePrio.length ? '' : 'opacity-40'}" ${duePrio.length ? '' : 'disabled'}>⭐ Só Foco (${duePrio.length})</button>
                <button type="button" onclick="App.startSRS(false)" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black ${dueAll.length ? '' : 'opacity-40'}" ${dueAll.length ? '' : 'disabled'}>▶ Revisar Tudo (${dueAll.length})</button>
              </div>
            </div>
            ${dueAll.length === 0 ? '<p class="text-xs font-bold text-emerald-600 py-4">🎉 Nenhuma revisão vencida hoje!</p>' : dueAll.slice(0, 20).map((q) => `<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 text-xs font-bold">${escHtml(q.assunto || q.topicoRef)} — ${escHtml(q.enunciado.slice(0, 90))}...</div>`).join('')}
          </div>
        ` : ''}

        ${this.revSubTab === 'bank' ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            ${isAdminUser() ? `
              <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="text-xs font-black text-slate-700 dark:text-slate-200">📥 Importar / Gerenciar Banco de Questões (ADM)</span>
                  <div class="flex flex-wrap items-center gap-2">
                    <label class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-black cursor-pointer">
                      📂 Subir .JSON do Banco
                      <input type="file" accept=".json" multiple class="hidden" onchange="App.handleQuestionBankJsonFiles(this.files)" />
                    </label>
                    <button type="button" onclick="App.confirmClearQuestionBank()" class="px-3 py-1.5 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-black">
                      🧹 Limpar Banco (${(state.questionBank || []).length})
                    </button>
                  </div>
                </div>
                <textarea id="qb-json-raw" rows="3" placeholder='Cole aqui um array JSON de questões ([{ "cargo": ["ag_adm"], "disciplina": "...", "enunciado": "...", "opcoes": [...], "respostaCorreta": "A" }])' class="w-full p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
                <button type="button" onclick="App.importQuestionBankFromTextarea()" class="px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-black">
                  ✅ Importar JSON no Banco
                </button>
              </div>
            ` : ''}

            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div>
                <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Cargo</label>
                <select name="bank-filter-role" onchange="App.bankFilterRole=this.value; App.bankFilterDisc='all'; App.bankFilterAssunto='all'; App.render();" class="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
                  ${ROLES.map((r) => `<option value="${r.id}" ${this.bankFilterRole === r.id ? 'selected' : ''}>${escHtml(r.label)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Disciplina</label>
                <select name="bank-filter-disc" onchange="App.bankFilterDisc=this.value; App.bankFilterAssunto='all'; App.render();" class="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
                  <option value="all">Todas as Disciplinas</option>
                  ${discs.map((d) => `<option value="${d.id}" ${this.bankFilterDisc === d.id ? 'selected' : ''}>${escHtml(d.short)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Assunto</label>
                <select name="bank-filter-assunto" onchange="App.bankFilterAssunto=this.value; App.render();" class="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
                  <option value="all">Todos os Assuntos (${assuntos.length})</option>
                  ${assuntos.map((a) => `<option value="${escHtml(a)}" ${this.bankFilterAssunto === a ? 'selected' : ''}>${escHtml(a)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Dificuldade</label>
                <select name="bank-filter-diff" onchange="App.bankFilterDiff=this.value; App.render();" class="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
                  ${DIFFICULTY_LEVELS.map((dl) => `<option value="${dl.id}" ${this.bankFilterDiff === dl.id ? 'selected' : ''}>${escHtml(dl.label)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p class="text-xs font-extrabold text-slate-500">
                Exibindo <span class="text-indigo-600 dark:text-indigo-400">${filteredBank.length}</span> questão(ões) no banco (questões de trilhas ficam exclusivas de cada trilha)
              </p>
              <div class="flex flex-wrap gap-2">
                <button type="button" onclick="App.startFilteredPractice()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black">▶ Resolver Filtradas (${filteredBank.length})</button>
                <button type="button" onclick="App.createExamFromFilteredBank()" class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black">+ Gerar Simulado do Filtro</button>
              </div>
            </div>

            <div class="space-y-2 max-h-96 overflow-y-auto">
              ${filteredBank.length === 0
                ? '<p class="text-xs text-slate-400 py-4 text-center">Nenhuma questão corresponde aos filtros selecionados.</p>'
                : filteredBank.slice(0, 40).map((q) => {
                  const dId = q.disciplinaId || q.disciplineId || '';
                  const discShort = dId ? getDiscipline(resolveCanonicalDisciplineId(dId)).short : 'Sem matéria';
                  const diffBadge = getDifficultyBadge(q.dificuldade);
                  return `
                    <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 text-xs space-y-1">
                      <div class="flex flex-wrap items-center justify-between gap-1.5">
                        <span class="font-black text-indigo-600 dark:text-indigo-400">${escHtml(discShort)} • ${escHtml(q.assunto || 'Geral')}</span>
                        <span class="px-2 py-0.5 rounded-lg text-[10px] font-black ${diffBadge.cls}">${diffBadge.label}</span>
                      </div>
                      <p class="font-semibold">${formatQuestionPromptHtml(q.enunciado)}</p>
                    </div>
                  `;
                }).join('')
              }
            </div>
          </div>
        ` : ''}
      </div>
    `;
  },

  renderSimuladosSubTab() {
    const customExams = state.customExams || [];
    const history = state.examHistory || [];
    const admin = isAdminUser();
    const draft = state.activeExamDraft;

    return `
      <div class="space-y-4">
        ${draft && Array.isArray(draft.questions) && draft.questions.length > 0 ? `
          <div class="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <p class="font-black text-amber-900 dark:text-amber-200">📝 Continuar prova em andamento: ${escHtml(draft.title)}</p>
              <p class="text-[11px] text-amber-800/80 dark:text-amber-300/80">${Object.keys(draft.userAnswers || {}).length} de ${draft.questions.length} questões respondidas</p>
            </div>
            <div class="flex gap-1.5">
              <button type="button" onclick="Player.resumeExamDraft()" class="px-3.5 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-black">▶ Continuar prova</button>
              <button type="button" onclick="Player.clearExamDraft(); App.render();" class="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 font-bold text-slate-500">Descartar</button>
            </div>
          </div>
        ` : ''}

        <div class="bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-3xl p-5 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p class="text-[11px] font-black uppercase tracking-wider text-emerald-100">🔘 Cartão-Resposta Digital Avulso • Correção Instantânea</p>
            <h3 class="font-black text-lg mt-0.5">Preencha Bolhas de Qualquer Prova Externa</h3>
            <p class="text-xs text-emerald-50 mt-1">Cole apenas o gabarito oficial (ex.: <code>1-A, 2-C, 3-B, 4-D</code> ou <code>ABCD...</code>; <code>X</code>/<code>*</code> para anulada), marque suas bolhas e receba a nota de 0 a 100 na hora.</p>
          </div>
          <button type="button" onclick="Player.openQuickKeyModal()" class="px-5 py-3.5 rounded-2xl bg-white text-emerald-800 text-xs font-black shadow-lg hover:bg-emerald-50 shrink-0">
            🔘 Criar Cartão-Resposta Avulso
          </button>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="font-black text-sm">📦 Cadernos &amp; Cartões-Resposta Salvos (${customExams.length})</h3>
            <div class="flex flex-wrap gap-2">
              <button type="button" onclick="Player.openQuickKeyModal()" class="px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold">+ Colar Gabarito Avulso</button>
              ${admin ? `<button type="button" onclick="App.tab='ajustes'; App.mgrSubTab='json_exams'; App.render();" class="px-3 py-1.5 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-xs font-extrabold">+ Importar Simulado JSON</button>` : ''}
            </div>
          </div>
          ${customExams.length === 0 ? '<p class="text-xs text-slate-400">Nenhum simulado ou cartão-resposta salvo ainda.</p>' : `
            <div class="space-y-2">
              ${customExams.map((ex) => {
                const cargoBadge = ex.roleCode === 'AGENTE_ADMINISTRATIVO'
                  ? 'AGENTE_ADMINISTRATIVO'
                  : ex.roleCode === 'AGENTE_COMBATE_ENDEMIAS'
                    ? 'AGENTE_COMBATE_ENDEMIAS'
                    : 'GERAL';
                return `
                  <div class="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div class="min-w-0">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <p class="font-black truncate">${escHtml(ex.title)}</p>
                        <span class="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-black shrink-0">${escHtml(cargoBadge)}</span>
                        ${ex.isQuickKeyOnly ? '<span class="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-black shrink-0">🔘 Gabarito Avulso</span>' : ''}
                        ${ex.isOfficialPublic ? '<span class="px-2 py-0.5 rounded-full bg-sky-100 text-sky-700 text-[10px] font-black shrink-0">🌐 Oficial</span>' : ''}
                      </div>
                      <p class="text-[11px] text-slate-400">${(ex.questions || []).length} questões</p>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                      ${!ex.isQuickKeyOnly ? `<button type="button" onclick="Player.openFullExam(state.customExams.find(e=>e.id==='${ex.id}'))" class="px-3 py-2 rounded-xl bg-indigo-600 text-white font-black">▶ Prova Online</button>` : ''}
                      <button type="button" onclick="Player.openBubbleSheet(state.customExams.find(e=>e.id==='${ex.id}'))" class="px-3 py-2 rounded-xl bg-emerald-600 text-white font-black">🔘 Cartão Bolhas</button>
                      ${!ex.isQuickKeyOnly ? `<button type="button" onclick="ExamExporter.printBooklet(state.customExams.find(e=>e.id==='${ex.id}'))" class="px-2.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 font-extrabold">🖨️ PDF</button>` : ''}
                      <button type="button" onclick="ExamExporter.downloadJson(state.customExams.find(e=>e.id==='${ex.id}'))" class="px-2.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 font-extrabold">⬇️ JSON</button>
                      ${(admin || ex.isQuickKeyOnly) ? `<button type="button" onclick="App.confirmDeleteCustomExam('${ex.id}')" class="px-2.5 py-2 rounded-xl bg-rose-100 text-rose-600 font-extrabold">🗑️</button>` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>

        ${history.length ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
            <h3 class="font-black text-sm">📜 Histórico de Correções &amp; Simulados</h3>
            <div class="space-y-2">
              ${history.slice(0, 10).map((h) => {
                const score = h.score100 !== undefined ? h.score100 : h.pct;
                return `
                  <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between text-xs">
                    <div><p class="font-extrabold">${escHtml(h.title)}</p><p class="text-[11px] text-slate-400">${escHtml(h.date)} • ${h.hits}/${h.total} acertos</p></div>
                    <span class="px-2.5 py-1 rounded-lg font-black ${score >= 50 ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${score} / 100 pts</span>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;
  },

  startSRS(onlyPriority) { Player.openQueue('srs', SRSEngine.getDueQuestions(onlyPriority), '🔄 Revisões SRS'); },

  getErrorQuestions() {
    const allQs = [
      ...questionBankCache,
      ...(state.trails || []).flatMap((t) => Player.getTrailQuestions(t))
    ];
    const uniqueById = new Map(allQs.map((q) => [String(q.id), q]));
    return Array.from(uniqueById.values()).filter((q) => (state.errors || []).includes(q.id));
  },

  startErrorsPractice() {
    const errQs = this.getErrorQuestions();
    if (!errQs.length) {
      showToast('Nenhuma questão errada pendente no momento.', 'info');
      return;
    }
    Player.openQueue('errors', errQs, '📕 Treino de Erros');
  },

  // =======================================================================
  // ABA 5: CADERNO DE ERROS
  // =======================================================================
  viewErros() {
    const errQs = this.getErrorQuestions();
    return `
      <div class="space-y-4 animate-fade-in">
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 flex items-center justify-between">
          <h2 class="font-black text-lg">📕 Caderno de Erros (${errQs.length})</h2>
          <button type="button" onclick="App.startErrorsPractice()" class="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-black ${errQs.length ? '' : 'opacity-40'}" ${errQs.length ? '' : 'disabled'}>▶ Treinar Erros</button>
        </div>
        ${errQs.length === 0 ? '<p class="text-xs text-slate-400 text-center py-6">Nenhuma questão errada pendente no momento.</p>' : errQs.map((q) => `<div class="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 p-4 text-xs"><p class="font-bold">${formatQuestionPromptHtml(q.enunciado)}</p></div>`).join('')}
      </div>
    `;
  },

  // =======================================================================
  // ABA 6: CONFIGURAÇÕES (INCLUINDO IMPORTADOR & GERENCIADOR EXCLUSIVOS ADM)
  // =======================================================================
  viewAjustes() {
    const intensive = isIntensiveMode();
    const admin = isAdminUser();
    const { canonicalDisciplines: discs } = getCanonicalDisciplineMap('all');
    if (!this.importDestDisc && discs.length) this.importDestDisc = discs[0].id;
    const draft = this.importDraft;
    const summary = this.batchSummary;
    const customExams = state.customExams || [];

    return `
      <div class="space-y-5 animate-fade-in">
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="font-black text-sm">🔥 Modo Intensivão (Reta Final até 21/02/2027)</h3>
            <p class="text-xs text-slate-500">Eleva a meta diária (${getDailyTargetQuestions()} questões) e acelera o SRS sem apagar histórico ou marcações.</p>
          </div>
          <button type="button" onclick="App.toggleIntensiveMode()" class="px-4 py-2.5 rounded-xl text-xs font-black ${intensive ? 'bg-amber-500 text-slate-950' : 'bg-indigo-600 text-white'}">
            ${intensive ? 'Ativado (Desativar)' : 'Desativado (Ativar)'}
          </button>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 class="font-black text-sm">💾 Backup JSON, Instalador PWA &amp; Sessão</h3>
          <div class="flex flex-wrap gap-2">
            <button type="button" onclick="PWAInstaller.promptInstall()" class="px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">📲 Instalar App</button>
            <button type="button" onclick="App.exportBackup()" class="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold">⬇️ Exportar Backup</button>
            ${admin ? `
              <button type="button" onclick="App.openAuditQuestionMarksModal()" class="px-3.5 py-2 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-xs font-extrabold">🔎 Auditar Marcações</button>
              <label class="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold cursor-pointer">
                ⬆️ Restaurar Backup
                <input name="restore-backup-file" type="file" accept=".json" class="hidden" onchange="App.importBackup(this.files[0])" />
              </label>
            ` : ''}
            <button type="button" onclick="AuthUI.logout()" class="px-3.5 py-2 rounded-xl bg-rose-600 text-white text-xs font-extrabold">🔒 Sair</button>
          </div>
        </div>

        ${admin ? `
          <!-- PUBLICAÇÃO OFICIAL & GERENCIADOR (EXCLUSIVO ADMIN) -->
          <div class="bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 rounded-3xl p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="font-black text-lg">👑 Publicação Oficial Compartilhada ${state.hasUnpublishedChanges ? '• <span class="underline">Alterações Pendentes</span>' : ''}</h2>
              <p class="text-xs font-semibold">Publica ${state.trails.length} trilha(s), ${(state.questionBank || []).length} questão(ões) no banco, ${(state.adminFlashcardsCatalog || state.userFlashcards || []).length} flashcard(s) e ${customExams.length} simulado(s).</p>
            </div>
            <button type="button" onclick="CloudSync.publishGlobalCatalog()" class="px-5 py-3 rounded-2xl bg-slate-950 text-white text-xs font-black">📢 Publicar para Todos</button>
          </div>

          <!-- IMPORTADOR DE CONTEÚDO (EXCLUSIVO ADMIN) -->
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-emerald-200 dark:border-emerald-800/70 p-5 space-y-4 shadow-sm">
            ${summary && summary.length ? `
              <div class="bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-800 rounded-2xl p-3.5 space-y-1.5 text-xs">
                <div class="flex items-center justify-between">
                  <p class="font-black text-emerald-800 dark:text-emerald-200">✅ Resumo da Importação</p>
                  <button type="button" onclick="App.batchSummary=null; App.render();" class="text-[11px] font-bold underline">Fechar</button>
                </div>
                ${summary.map((s) => `<p class="font-bold">• ${escHtml(s.title)}: <strong>+${s.importedCount}</strong> importado(s) (total: ${s.totalInTrail})</p>`).join('')}
              </div>
            ` : ''}

            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 class="font-black text-base">📦 Importador JSON (Questões, Flashcards &amp; Revisão Rápida)</h2>
                <p class="text-xs text-slate-500">Limite de <strong>${MAX_QUESTIONS_PER_TRAIL} questões por trilha</strong>. Flashcards alimentam a base oficial para download pelos alunos.</p>
              </div>
              <label class="px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer shadow">
                📂 Escolher Múltiplos .JSON
                <input type="file" accept=".json" multiple class="hidden" onchange="App.handleBatchTrailJsonFiles(this.files, '')" />
              </label>
            </div>
            <textarea id="batch-trails-json-raw" name="batch-trails-json-raw" rows="4" placeholder='{"assunto":"Compreensão Textual","flashcards":[{"frente":"...","verso":"..."}],"questoesObjetivas":[...]}' class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <label class="flex items-center gap-1.5 text-xs font-bold cursor-pointer">
                <input id="batch-json-append" type="checkbox" checked class="accent-emerald-600" />
                <span>Mesclar e deduplicar com itens já existentes</span>
              </label>
              <button type="button" onclick="App.runBatchTextareaImport()" class="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-black">🚀 Processar JSON</button>
            </div>

            <div class="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <h3 class="font-black text-base">📥 Importar Apostila Teórica (.docx ou texto)</h3>
              <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                ${discs.length > 0 ? `
                  <select name="import-dest-disc" onchange="App.importDestDisc=this.value" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
                    ${discs.map((d) => `<option value="${d.id}" ${this.importDestDisc === d.id ? 'selected' : ''}>${escHtml(d.short)} — ${escHtml(d.name)}</option>`).join('')}
                  </select>
                ` : `
                  <button type="button" onclick="App.openNewDisciplineModal()" class="w-full px-3 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 text-indigo-700 dark:text-indigo-300 text-xs font-black">+ Criar Matéria de Destino</button>
                `}
                <input id="import-dest-assunto" value="${escHtml(this.importDestAssunto)}" oninput="App.importDestAssunto=this.value" placeholder="Assunto padrão no edital (opcional)" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold" />
                <label class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold cursor-pointer">
                  <input id="import-split-large" name="import-split-large" type="checkbox" ${this.importSplitLarge ? 'checked' : ''} onchange="App.importSplitLarge=this.checked" class="accent-indigo-600" />
                  <span>Dividir tópicos muito extensos em partes</span>
                </label>
              </div>
              <div id="docx-dropzone" class="border-2 border-dashed border-indigo-300 dark:border-indigo-700 rounded-2xl p-6 text-center bg-indigo-50/40 dark:bg-indigo-950/20 cursor-pointer">
                <input id="docx-input" name="docx-input" type="file" accept=".docx" multiple class="hidden" onchange="App.handleDocxFiles(this.files)" />
                <p class="text-xs sm:text-sm font-black">📄 Clique ou arraste um ou mais arquivos .docx aqui</p>
                <p class="text-[11px] text-slate-400 mt-1">Importa o conteúdo teórico limpo e preserva esquemas em texto com rolagem.</p>
              </div>
              <details class="rounded-2xl border border-slate-200 dark:border-slate-800 p-3">
                <summary class="text-xs font-extrabold cursor-pointer">✍️ Ou colar texto manualmente</summary>
                <div class="mt-3 space-y-2">
                  <textarea id="manual-theory-text" name="manual-theory-text" rows="5" class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-mono"></textarea>
                  <button type="button" onclick="App.parseManualText()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">Processar Texto</button>
                </div>
              </details>
            </div>

            ${draft ? `
              <div class="bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-indigo-200 p-4 space-y-3">
                <div class="flex flex-wrap justify-between items-center gap-2">
                  <p class="text-xs font-black text-emerald-600">✅ ${draft.trails.length} trilha(s) • ${draft.mappedSubtopics} unidade(s) extraídas</p>
                  <button type="button" onclick="App.commitImport()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black">📖 Salvar Trilhas (Teoria)</button>
                </div>
                <div id="import-progress" class="hidden text-xs font-extrabold text-indigo-600"></div>
                <div class="space-y-2 max-h-64 overflow-y-auto">
                  ${draft.trails.map((t, i) => `
                    <label class="flex items-start gap-2.5 p-3 rounded-xl bg-white dark:bg-slate-900 cursor-pointer">
                      <input name="draft-trail-${i}" type="checkbox" ${t.selected ? 'checked' : ''} onchange="App.importDraft.trails[${i}].selected=this.checked" class="mt-1 accent-indigo-600" />
                      <div class="min-w-0 text-xs">
                        <p class="text-[10px] font-black text-indigo-600 dark:text-indigo-400">${escHtml(t.breadcrumb)}</p>
                        <p class="font-extrabold">${escHtml(t.title)}</p>
                        <p class="text-slate-500">${escHtml(t.subtitle)}</p>
                      </div>
                    </label>
                  `).join('')}
                </div>
              </div>
            ` : ''}

            <div class="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div class="flex flex-wrap gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl w-fit">
                <button type="button" onclick="App.mgrSubTab='json_trails'; App.render();" class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${this.mgrSubTab === 'json_trails' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">📦 Trilhas JSON</button>
                <button type="button" onclick="App.mgrSubTab='json_exams'; App.render();" class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${this.mgrSubTab === 'json_exams' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">🏆 Importar Simulado JSON (${customExams.length})</button>
              </div>
              ${this.mgrSubTab === 'json_trails' ? `
                <div class="space-y-2.5">
                  <textarea id="mgr-trails-json" name="mgr-trails-json" rows="5" placeholder="Cole o JSON de trilhas exportado da matéria ou avulso..." class="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-800 text-xs font-mono"></textarea>
                  <button type="button" onclick="App.importTrailsFromJson()" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">✅ Importar / Atualizar Trilhas JSON</button>
                </div>
              ` : `
                <div class="space-y-2.5">
                  <select id="mgr-exam-cargo" name="mgr-exam-cargo" onchange="App.examImportRoleCode=this.value" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
                    <option value="AGENTE_ADMINISTRATIVO" ${this.examImportRoleCode === 'AGENTE_ADMINISTRATIVO' ? 'selected' : ''}>🏢 AGENTE_ADMINISTRATIVO</option>
                    <option value="AGENTE_COMBATE_ENDEMIAS" ${this.examImportRoleCode === 'AGENTE_COMBATE_ENDEMIAS' ? 'selected' : ''}>🦟 AGENTE_COMBATE_ENDEMIAS</option>
                  </select>
                  <textarea id="mgr-exams-json" name="mgr-exams-json" rows="5" placeholder='{"title":"Simulado","durationMin":180,"questions":[{"disciplinaId":"","assunto":"","dificuldade":"medio","weight":2,"enunciado":"...","opcoes":["A","B","C","D"],"respostaCorreta":0,"fundamentacao":"..."}]}' class="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
                  <button type="button" onclick="App.importExamFromJson()" class="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-black">🏆 Salvar Simulado JSON</button>
                </div>
              `}
            </div>
          </div>

          <!-- ZONA DE PERIGO (EXCLUSIVO ADMIN) -->
          <div class="bg-rose-50 dark:bg-rose-950/20 rounded-3xl border border-rose-200 dark:border-rose-900 p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 class="font-black text-sm text-rose-700 dark:text-rose-400">⚠️ Zona de Perigo</h3>
              <p class="text-xs text-rose-600/80 dark:text-rose-300/80">Apaga trilhas, edital, flashcards, banco de questões, progresso, SRS, erros e simulados deste dispositivo e da nuvem.</p>
            </div>
            <button type="button" onclick="App.openWipeModal()" class="px-4 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">🗑️ Limpar Tudo</button>
          </div>
        ` : ''}
      </div>
    `;
  },

  runBatchTextareaImport() {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    try {
      const raw = (document.getElementById('batch-trails-json-raw')?.value || '').trim();
      if (!raw) throw new Error('Cole um JSON primeiro.');
      const parsed = JSON.parse(raw);
      const entries = this.extractQuestionsFromParsedPayload(parsed);
      const appendMode = !!document.getElementById('batch-json-append')?.checked;
      const fallbackDisc = resolveCanonicalDisciplineId(this.importDestDisc || getCanonicalDisciplineMap('all').canonicalDisciplines?.[0]?.id || '');
      const totalQr = this.applyTrailExtrasFromParsed(parsed, '', appendMode);
      const totalFc = this.importFlashcardsFromParsed(parsed, {
        disciplineId: fallbackDisc
      });
      const res = this.routeAndMergeBatchPayloads(entries, '', appendMode);

      if (!res.summary.length && totalQr === 0 && totalFc === 0) {
        throw new Error('Nenhum conteúdo encontrado no JSON.');
      }

      this.batchSummary = res.summary;
      persistState(true, true);
      const totalImported = res.summary.reduce((a, b) => a + b.importedCount, 0);
      showToast(
        `Processado: ${totalImported} questão(ões), ${totalFc} flashcard(s) e ${totalQr} revisão(ões) rápida(s).`,
        res.cappedCount > 0 ? 'warn' : 'success'
      );
      this.render();
    } catch (e) {
      showToast('Erro no JSON: ' + e.message, 'error');
    }
  },

  bindDropzone() {
    const dz = document.getElementById('docx-dropzone'), inp = document.getElementById('docx-input');
    if (!dz || !inp) return;
    dz.onclick = () => inp.click();
    dz.ondragover = (e) => e.preventDefault();
    dz.ondrop = (e) => { e.preventDefault(); if (e.dataTransfer.files?.length) this.handleDocxFiles(e.dataTransfer.files); };
  },

  async handleDocxFiles(fileList) {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    const { canonicalDisciplines: allCanon } = getCanonicalDisciplineMap('all');
    if (!this.importDestDisc && allCanon.length) this.importDestDisc = allCanon[0].id;
    this.importDestDisc = resolveCanonicalDisciplineId(this.importDestDisc);
    if (!this.importDestDisc) { showToast('Crie ou selecione uma matéria de destino antes de importar.', 'warn'); return; }
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.docx'));
    if (!files.length) { showToast('Selecione ao menos um arquivo .docx válido.', 'error'); return; }

    const combinedTrails = [];
    let totalSubtopics = 0;

    for (const file of files) {
      const buf = await file.arrayBuffer();
      const res = await mammoth.convertToHtml({ arrayBuffer: buf });
      const parsed = ApostilaParser.parse(res.value || '', this.importDestDisc, this.importSplitLarge, true, this.importDestAssunto);
      combinedTrails.push(...parsed.trails);
      totalSubtopics += parsed.totalSubtopics;
    }

    combinedTrails.sort((a, b) => (a.order || 0) - (b.order || 0));
    this.importDraft = {
      totalSubtopics,
      mappedSubtopics: combinedTrails.reduce((s, t) => s + t.sections.length, 0),
      trails: combinedTrails
    };
    showToast(`${files.length} arquivo(s) lido(s): ${combinedTrails.length} trilha(s) e ${totalSubtopics} unidade(s)!`, 'success');
    this.render();
  },

  parseManualText() {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    const { canonicalDisciplines: allCanon } = getCanonicalDisciplineMap('all');
    if (!this.importDestDisc && allCanon.length) this.importDestDisc = allCanon[0].id;
    this.importDestDisc = resolveCanonicalDisciplineId(this.importDestDisc);
    if (!this.importDestDisc) { showToast('Crie ou selecione uma matéria de destino antes de processar.', 'warn'); return; }
    const txt = (document.getElementById('manual-theory-text')?.value || '').trim();
    if (txt) { this.importDraft = ApostilaParser.parse(txt, this.importDestDisc, this.importSplitLarge, false, this.importDestAssunto); this.render(); }
  },

  async commitImport() {
    if (!isAdminUser() || !this.importDraft) return;
    const chosen = this.importDraft.trails.filter((t) => t.selected);
    const progEl = document.getElementById('import-progress');
    if (progEl) progEl.classList.remove('hidden');

    for (let i = 0; i < chosen.length; i++) {
      const t = { ...chosen[i] }; delete t.selected;
      if (progEl) progEl.textContent = `⏳ Salvando trilha ${i + 1} de ${chosen.length}: ${t.title}...`;
      t.disciplineId = resolveCanonicalDisciplineId(t.disciplineId || this.importDestDisc);
      t.questions = [];
      t.quickReview = t.quickReview || [];
      state.trails.push(t);
    }
    this.importDraft = null;
    persistState(true, true);
    showToast(`${chosen.length} trilha(s) adicionada(s)!`, 'success');
    this.selectedDiscId = resolveCanonicalDisciplineId(this.importDestDisc);
    this.setTab('trilhas');
  },

  confirmDeleteTrail(trailId) {
    if (!isAdminUser()) return;
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-rose-600">🗑️ Excluir Trilha Inteira</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Deseja excluir permanentemente a trilha <strong>"${escHtml(t.title)}"</strong> (${(t.sections || []).length} unidade(s))?
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.deleteTrail('${t.id}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Confirmar Exclusão</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  deleteTrail(trailId) {
    if (!isAdminUser()) return;
    const target = state.trails.find((t) => t.id === trailId);
    const qIds = new Set();
    if (target && Array.isArray(target.questions)) {
      target.questions.forEach((q) => qIds.add(String(q.id)));
    }
    state.errors = (state.errors || []).filter((id) => !qIds.has(String(id)));
    qIds.forEach((qid) => delete state.srs[qid]);
    state.trails = state.trails.filter((t) => t.id !== trailId);
    delete state.progress[trailId];
    persistState(true, true);
    showToast('Trilha excluída.', 'info');
    if (!document.getElementById('player-overlay').classList.contains('hidden')) Player.close();
    else this.render();
  },

  confirmDeleteSection(trailId, secIndex) {
    if (!isAdminUser()) return;
    const t = state.trails.find((x) => x.id === trailId);
    if (!t || !Array.isArray(t.sections)) return;
    if (t.sections.length <= 1) {
      showToast('Esta é a única unidade da trilha. Use "🗑️ Excluir" no topo para excluir a trilha inteira.', 'warn');
      return;
    }
    const secTitle = t.sections[secIndex]?.subtitulo || `Unidade ${secIndex + 1}`;
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-rose-600">🗑️ Excluir Unidade</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Remover a unidade <strong>"${escHtml(secTitle)}"</strong> desta trilha?
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.deleteTrailSection('${t.id}', ${secIndex}); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Excluir Unidade</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  deleteTrailSection(trailId, secIndex) {
    if (!isAdminUser()) return;
    const t = state.trails.find((x) => x.id === trailId);
    if (!t || !Array.isArray(t.sections) || t.sections.length <= 1) return;
    t.sections.splice(secIndex, 1);
    const totalWords = t.sections.reduce((acc, s) => acc + (s.rawText || '').split(/\s+/).length, 0);
    t.subtitle = `${t.sections.length === 1 ? '1 unidade' : t.sections.length + ' unidades'} • ~${totalWords} palavras`;
    t.readingMin = Math.min(25, Math.max(5, Math.ceil(totalWords / 170)));
    persistState(true, true);
    showToast('Unidade removida.', 'info');
    if (!document.getElementById('player-overlay').classList.contains('hidden') && Player.mode === 'read') Player.renderRead();
    else this.render();
  },

  confirmDeleteAllTrailsInDisc(discId) {
    if (!isAdminUser()) return;
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const d = getDiscipline(canonDiscId);
    const list = state.trails.filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) === canonDiscId);
    if (!list.length) { showToast('Não há trilhas nesta matéria.', 'warn'); return; }
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-rose-600">🗑️ Excluir Todas as Trilhas</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Deseja excluir <strong>todas as ${list.length} trilha(s)</strong> da matéria <strong>"${escHtml(d.short)}"</strong>?
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.deleteAllTrailsInDisc('${canonDiscId}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Confirmar Exclusão</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  deleteAllTrailsInDisc(discId) {
    if (!isAdminUser()) return;
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const toRemove = state.trails.filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) === canonDiscId);
    if (!toRemove.length) return;
    const qIds = new Set();
    toRemove.forEach((t) => {
      delete state.progress[t.id];
      (t.questions || []).forEach((q) => qIds.add(String(q.id)));
    });
    state.errors = (state.errors || []).filter((id) => !qIds.has(String(id)));
    qIds.forEach((qid) => delete state.srs[qid]);
    state.trails = state.trails.filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) !== canonDiscId);
    persistState(true, true);
    showToast(`${toRemove.length} trilha(s) removida(s).`, 'info');
    this.render();
  },

  confirmDeleteDiscipline(discId) {
    if (!isAdminUser()) return;
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const d = getDiscipline(canonDiscId);
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-rose-600">🗑️ Excluir Matéria</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Excluir a matéria <strong>"${escHtml(d.short)}"</strong> e todas as trilhas vinculadas a ela?
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.deleteCustomDiscipline('${canonDiscId}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Excluir Matéria</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  deleteCustomDiscipline(id) {
    if (!isAdminUser()) return;
    const canonDiscId = resolveCanonicalDisciplineId(id);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const matchingIds = new Set([canonDiscId]);
    idToCanonical.forEach((canon, origId) => {
      if (canon === canonDiscId) matchingIds.add(origId);
    });
    this.deleteAllTrailsInDisc(canonDiscId);
    state.customDisciplines = (state.customDisciplines || []).filter((d) => !matchingIds.has(String(d.id)));
    state.edital = (state.edital || []).filter((e) => !matchingIds.has(String(e.disciplineId)));
    if (matchingIds.has(String(this.selectedDiscId))) this.selectedDiscId = null;
    if (matchingIds.has(String(this.fcSelectedDiscId))) this.fcSelectedDiscId = null;
    persistState(true, true);
    showToast('Matéria removida.', 'info');
    this.render();
  },

  exportDisciplineTrailsJson(discId) {
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const { idToCanonical } = getCanonicalDisciplineMap('all');
    const d = getDiscipline(canonDiscId);
    const list = state.trails
      .filter((t) => (idToCanonical.get(String(t.disciplineId)) || String(t.disciplineId)) === canonDiscId)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!list.length) { showToast('Não há trilhas nesta matéria para exportar.', 'warn'); return; }
    const slug = (d.short || canonDiscId).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const payload = {
      discipline: { id: d.id, short: d.short, name: d.name, roles: getDisciplineRoles(d) },
      exportedAt: new Date().toISOString(),
      totalTrails: list.length,
      trails: list
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `trilhapg_${slug || canonDiscId}_${todayISO(0)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast(`${list.length} trilha(s) de "${d.short}" exportadas em JSON!`, 'success');
  },

  importTrailsFromJson() {
    if (!isAdminUser()) return;
    try {
      const parsed = JSON.parse(document.getElementById('mgr-trails-json').value.trim());
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.trails) ? parsed.trails : [parsed]);
      list.forEach((item) => {
        if (!item.title || !Array.isArray(item.sections)) throw new Error('JSON inválido para trilha.');
        const rawDisc = item.disciplineId || this.importDestDisc || getCanonicalDisciplineMap('all').canonicalDisciplines?.[0]?.id || '';
        const destId = resolveCanonicalDisciplineId(rawDisc);
        const trailId = item.id || uid('tr_json');
        const assunto = item.assunto || item.title;
        const normQs = Array.isArray(item.questions)
          ? this.normalizeQuestionList(item.questions, { trailTitle: item.title, disciplineId: destId, trailId, assunto }).slice(0, MAX_QUESTIONS_PER_TRAIL)
          : [];
        const cleanTrail = {
          id: trailId,
          disciplineId: destId,
          assunto,
          order: item.order || state.trails.length + 1,
          breadcrumb: item.breadcrumb || 'MÓDULO IMPORTADO',
          title: item.title,
          subtitle: item.subtitle || `${item.sections.length} unidade(s)`,
          readingMin: item.readingMin || 6,
          origemIa: false,
          isHighPriority: !!item.isHighPriority,
          sections: item.sections,
          questions: normQs,
          quickReview: ApostilaParser.normalizeQuickReview(item.quickReview || item.revisaoRapida || [])
        };
        const idx = state.trails.findIndex((x) => x.id === cleanTrail.id);
        if (idx >= 0) state.trails[idx] = cleanTrail;
        else state.trails.push(cleanTrail);
      });
      persistState(true, true);
      showToast(`${list.length} trilha(s) importada(s)!`, 'success');
      this.render();
    } catch (e) { showToast('Erro no JSON: ' + e.message, 'error'); }
  },

  importExamFromJson() {
    if (!isAdminUser()) { showToast('🔒 Apenas o Administrador pode importar simulados.', 'error'); return; }
    try {
      const rawTxt = (document.getElementById('mgr-exams-json')?.value || '').trim();
      if (!rawTxt) throw new Error('Cole o JSON do simulado.');
      const parsed = JSON.parse(rawTxt);
      const selRoleCode = normalizeRoleCode(document.getElementById('mgr-exam-cargo')?.value || this.examImportRoleCode);

      (Array.isArray(parsed) ? parsed : [parsed]).forEach((ex) => {
        const explicitRole = normalizeRoleCode(ex.cargo || ex.roleCode || ex.roleId || selRoleCode);
        const roleId = explicitRole === 'ace' ? 'ace' : 'ag_adm';
        const roleCode = explicitRole === 'ace' ? 'AGENTE_COMBATE_ENDEMIAS' : 'AGENTE_ADMINISTRATIVO';
        const normQs = this.normalizeQuestionList(ex.questions || [], { cargo: roleId }).map((q, i) => ({
          ...q,
          weight: Number((ex.questions || [])[i]?.weight) || 1
        }));
        state.customExams.unshift({
          id: ex.id || uid('exam_json'),
          roleId,
          roleCode,
          title: ex.title || `Simulado JSON — ${roleCode}`,
          durationMin: Number(ex.durationMin) || 180,
          questions: normQs
        });
      });
      persistState(true, true);
      showToast('Simulado salvo em Cadernos & Cartões-Resposta Salvos!', 'success');
      this.render();
    } catch (e) { showToast('JSON inválido: ' + e.message, 'error'); }
  },

  confirmDeleteCustomExam(examId) {
    const ex = (state.customExams || []).find((e) => e.id === examId);
    if (!ex) return;
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base text-rose-600">🗑️ Excluir Simulado</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          Deseja excluir permanentemente o simulado <strong>"${escHtml(ex.title)}"</strong>?
        </p>
        <div class="flex gap-2">
          <button type="button" onclick="App.deleteCustomExam('${ex.id}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Confirmar Exclusão</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  async deleteCustomExam(examId) {
    const ex = (state.customExams || []).find((e) => e.id === examId);
    if (!ex) return;
    if (!isAdminUser() && !ex.isQuickKeyOnly) {
      showToast('🔒 Apenas o Administrador pode excluir simulados cadastrados.', 'error');
      return;
    }
    state.customExams = state.customExams.filter((e) => e.id !== examId);
    persistState(true, false);
    if (isAdminUser() && !ex.isQuickKeyOnly && CloudSync.isSignedIn()) {
      await CloudSync.publishGlobalCatalog();
    } else {
      showToast('Simulado excluído.', 'info');
      this.render();
    }
  },

  openNewDisciplineModal() {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    Modal.open(`
      <div class="space-y-3">
        <h3 class="font-black text-base">➕ Nova Matéria</h3>
        <input id="nd-short" name="nd-short" placeholder="Nome curto" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold" />
        <input id="nd-name" name="nd-name" placeholder="Descrição" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs" />
        <div class="flex gap-3 text-xs font-bold pt-1">
          <label class="flex items-center gap-1.5"><input id="nd-role-adm" type="checkbox" checked class="accent-indigo-600" /> Ag. Administrativo (AG)</label>
          <label class="flex items-center gap-1.5"><input id="nd-role-ace" type="checkbox" checked class="accent-indigo-600" /> ACE</label>
        </div>
        <button type="button" onclick="App.saveNewDiscipline()" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">Salvar</button>
      </div>
    `);
  },

  saveNewDiscipline() {
    if (!isAdminUser()) return;
    const short = (document.getElementById('nd-short')?.value || '').trim();
    if (!short) return;
    const name = (document.getElementById('nd-name')?.value || '').trim() || short;
    const roles = [];
    if (document.getElementById('nd-role-adm')?.checked) roles.push('ag_adm');
    if (document.getElementById('nd-role-ace')?.checked) roles.push('ace');
    const cleanRoles = roles.length ? roles : ['ag_adm', 'ace'];

    const existing = (state.customDisciplines || []).find(
      (d) => normalizeDisciplineKey(d.short || d.name) === normalizeDisciplineKey(short || name)
    );
    if (existing) {
      const merged = new Set([...(Array.isArray(existing.roles) ? existing.roles : ['ag_adm', 'ace']), ...cleanRoles]);
      existing.roles = Array.from(merged);
      if (name.length > (existing.name || '').length) existing.name = name;
      this.importDestDisc = existing.id;
      persistState(true, true);
      Modal.close();
      showToast('Disciplina já existia: cargos e dados unificados!', 'success');
      this.render();
      return;
    }

    const id = uid('disc');
    state.customDisciplines.push({
      id,
      short,
      name,
      icon: '📘',
      roles: cleanRoles
    });
    this.importDestDisc = id;
    persistState(true, true);
    Modal.close();
    this.render();
  },

  openEditDisciplineModal(discId) {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const d = getDiscipline(canonDiscId);
    if (!d || !d.id) return;
    const roles = getDisciplineRoles(d);
    Modal.open(`
      <div class="space-y-3">
        <h3 class="font-black text-base">✏️ Editar Disciplina &amp; Cargo</h3>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Nome Curto</label>
          <input id="ed-short" value="${escHtml(d.short)}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold" />
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Descrição</label>
          <input id="ed-name" value="${escHtml(d.name)}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs" />
        </div>
        <div>
          <label class="text-[10px] font-black uppercase text-slate-400 block mb-1">Cargos Vinculados</label>
          <div class="flex gap-3 text-xs font-bold pt-1">
            <label class="flex items-center gap-1.5"><input id="ed-role-adm" type="checkbox" ${roles.includes('ag_adm') ? 'checked' : ''} class="accent-indigo-600" /> Ag. Administrativo (AG)</label>
            <label class="flex items-center gap-1.5"><input id="ed-role-ace" type="checkbox" ${roles.includes('ace') ? 'checked' : ''} class="accent-indigo-600" /> ACE</label>
          </div>
        </div>
        <button type="button" onclick="App.saveEditedDiscipline('${d.id}')" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Salvar Alterações</button>
      </div>
    `);
  },

  saveEditedDiscipline(discId) {
    if (!isAdminUser()) return;
    const canonDiscId = resolveCanonicalDisciplineId(discId);
    const target = (state.customDisciplines || []).find((x) => x.id === canonDiscId);
    if (!target) return;
    const short = (document.getElementById('ed-short')?.value || '').trim();
    if (!short) { showToast('Informe o nome curto da disciplina.', 'warn'); return; }
    const roles = [];
    if (document.getElementById('ed-role-adm')?.checked) roles.push('ag_adm');
    if (document.getElementById('ed-role-ace')?.checked) roles.push('ace');
    const cleanRoles = roles.length ? roles : ['ag_adm', 'ace'];

    target.short = short;
    target.name = (document.getElementById('ed-name')?.value || '').trim() || short;
    target.roles = cleanRoles;

    (state.edital || []).forEach((ed) => {
      if (resolveCanonicalDisciplineId(ed.disciplineId) === canonDiscId) ed.cargo = cleanRoles;
    });
    (state.questionBank || []).forEach((q) => {
      if (resolveCanonicalDisciplineId(q.disciplinaId || q.disciplineId) === canonDiscId) q.cargo = cleanRoles;
    });

    persistState(true, true);
    Modal.close();
    showToast('Disciplina e vinculação de cargo atualizadas!', 'success');
    this.render();
  },

  saveFirebaseJsonFromGate() {
    try {
      const parsed = JSON.parse(document.getElementById('gate-fb-json').value.trim());
      localStorage.setItem(LS_KEYS.FB_CFG, JSON.stringify(parsed));
      initFirebase();
      showToast('Firebase configurado!', 'success');
    } catch (e) { showToast('JSON inválido', 'error'); }
  },

  exportBackup() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `trilhapg_backup_${todayISO(0)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Backup exportado!', 'success');
  },

  async importBackup(file) {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.trails) && !Array.isArray(data.questionBank) && !Array.isArray(data.userFlashcards)) {
        throw new Error('Arquivo de backup inválido.');
      }
      state = { ...createEmptyState(), ...data };
      persistState(true, true);
      showToast(`Backup restaurado (${state.trails.length} trilhas, ${(state.userFlashcards || []).length} flashcards)!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro ao restaurar backup: ' + e.message, 'error');
    }
  },

  openWipeModal() {
    if (!isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); return; }
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-lg text-rose-600">🗑️ Limpar Tudo</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-500">Esta ação apaga trilhas, edital, flashcards, banco de questões, progresso, SRS, erros e simulados no dispositivo e na nuvem. Digite <strong>ZERAR</strong> para confirmar:</p>
        <input id="wipe-confirm-input" name="wipe-confirm-input" placeholder="Digite ZERAR" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-rose-300 text-xs font-black uppercase" />
        <div class="flex gap-2">
          <button type="button" onclick="App.executeWipe()" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Confirmar Limpeza</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  async executeWipe() {
    if (!isAdminUser()) return;
    if ((document.getElementById('wipe-confirm-input')?.value || '').trim().toUpperCase() !== 'ZERAR') {
      showToast('Digite ZERAR exatamente para confirmar.', 'warn');
      return;
    }
    state = createEmptyState();
    await LocalDB.clear();
    await LocalDB.set('app_state', state);
    rebuildQuestionBank();
    if (CloudSync.isSignedIn()) await CloudSync.wipeCloud();
    Modal.close();
    this.selectedDiscId = null;
    this.fcSelectedDiscId = null;
    showToast('Dados zerados com sucesso!', 'success');
    this.render();
  }
};

window.addEventListener('DOMContentLoaded', () => App.init());