// =========================================================================
// 11. PLAYER (LEITURA + MARCAÇÃO MANUAL + QUIZ / DISCURSIVAS / SIMULADOS)
// =========================================================================
const Player = {
  mode: 'read',
  trail: null,
  examMeta: null,
  questions: [],
  qIndex: 0,
  hits: 0,
  objectiveTotal: 0,
  answered: false,
  userAnswers: {},
  discursiveState: {},
  title: '',
  timerSec: 300,
  timerRunning: false,
  timerHandle: null,
  highlightMode: false,
  highlightColor: 'yellow',

  isDiscursiveQuestion(q) {
    if (!q) return false;
    const tipoNorm = String(q.tipo || '').trim().toLowerCase();
    if (['discursiva', 'discursive', 'caderno', 'aberta'].includes(tipoNorm)) return true;
    return !Array.isArray(q.opcoes) || q.opcoes.length === 0;
  },

  getDiscursiveAnswerKey(q) {
    if (!q) return '';
    if (Array.isArray(q.pontoChaveRevisao) && q.pontoChaveRevisao.length) {
      return q.pontoChaveRevisao.map((p) => `• ${String(p)}`).join('\n');
    }
    return String(q.pontoChaveRevisao || q.padraoResposta || q.fundamentacao || '').trim();
  },

  ensureDiscursiveRecord(qId) {
    if (!this.discursiveState[qId]) {
      this.discursiveState[qId] = {
        stage: 'choice',
        draftText: '',
        completed: false
      };
    }
    return this.discursiveState[qId];
  },

  setDiscursiveStage(qId, stage) {
    const rec = this.ensureDiscursiveRecord(qId);
    const ta = document.getElementById(`disc-textarea-${qId}`);
    if (ta) rec.draftText = ta.value;
    rec.stage = stage;
    if (stage === 'evaluated') rec.completed = true;
    this.renderQuestion();
  },

  saveDiscursiveDraftText(qId, val) {
    const rec = this.ensureDiscursiveRecord(qId);
    rec.draftText = val;
  },

  toggleDiscursiveCompleted(qId) {
    const rec = this.ensureDiscursiveRecord(qId);
    const ta = document.getElementById(`disc-textarea-${qId}`);
    if (ta) rec.draftText = ta.value;
    rec.completed = !rec.completed;
    if (rec.completed) rec.stage = 'evaluated';
    showToast(rec.completed ? 'Questão discursiva marcada como revisada/concluída!' : 'Marcação de concluída removida.', 'info');
    this.renderQuestion();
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
    this.discursiveState = {};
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

  openTrailQuiz(trailId) {
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    if (!t.questions || !t.questions.length) {
      showToast('Nenhuma questão cadastrada nesta trilha. Use "📥 Questões (JSON)" ou a importação em lote.', 'warn');
      return;
    }
    this.stopTimer();
    this.mode = 'trail_quiz'; this.trail = t; this.examMeta = null; this.title = `Quiz IBAM — ${t.title}`;
    this.questions = t.questions.map((q) => ({ ...q, trailId: t.id, disciplineId: t.disciplineId }));
    this.qIndex = 0; this.hits = 0; this.objectiveTotal = 0; this.answered = false; this.discursiveState = {};
    document.getElementById('player-exam-timer').classList.add('hidden');
    document.getElementById('player-overlay').classList.remove('hidden');
    this.renderQuestion();
  },

  openQueue(mode, list, title) {
    if (!list || !list.length) { showToast('Nenhuma questão disponível nesta fila.', 'warn'); return; }
    this.stopTimer();
    this.mode = mode; this.trail = null; this.examMeta = null; this.title = title;
    this.questions = list; this.qIndex = 0; this.hits = 0; this.objectiveTotal = 0; this.answered = false; this.discursiveState = {};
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
    this.questions = examObj.questions; this.qIndex = 0; this.hits = 0; this.objectiveTotal = 0; this.answered = false; this.userAnswers = {}; this.discursiveState = {};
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
          Cole o gabarito oficial de uma prova impressa ou PDF externo (ex.: <code>1-A, 2-B, 3-C, 4-D</code>, <code>1. B</code> ou <code>ABCD...</code>; use <code>X</code> ou <code>*</code> para questão anulada) e preencha suas bolhas para calcular a nota de 0 a 100 na hora.
        </p>
        <div class="space-y-2.5">
          <input id="qk-title" name="qk-title" placeholder="Título da Prova (ex: Prova IBAM Praia Grande 2026)" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold" />
          <div class="grid grid-cols-3 gap-2">
            <div>
              <label for="qk-opts" class="text-[10px] font-extrabold text-slate-400 block mb-1">Alternativas</label>
              <select id="qk-opts" name="qk-opts" class="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
                <option value="4" selected>4 (A - D)</option>
                <option value="5">5 (A - E)</option>
              </select>
            </div>
            <div>
              <label for="qk-profile" class="text-[10px] font-extrabold text-slate-400 block mb-1">Pontuação</label>
              <select id="qk-profile" name="qk-profile" class="w-full px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
                <option value="simple">Simples (0-100)</option>
                <option value="ag_adm">IBAM Ag. Adm (30q)</option>
                <option value="ace">IBAM ACE (40q)</option>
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
            <span>Salvar este gabarito na lista de Cadernos de Simulados</span>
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
      const profile = document.getElementById('qk-profile').value;
      const timerMin = Number(document.getElementById('qk-timer').value) || 0;
      const raw = document.getElementById('qk-raw').value;
      const shouldSave = document.getElementById('qk-save').checked;

      const examObj = IBAMTheoryEngine.parseExternalAnswerKey(raw, opts, profile, title, timerMin);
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
        const discShort = isQuickExternal ? '' : getDiscipline(q.disciplineId).short;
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
    const d = getDiscipline(t.disciplineId);
    const fontSize = state.settings.fontSize || 16;
    const qCount = (t.questions || []).length;
    const readMap = state.progress[t.id]?.readSections || {};
    const secs = t.sections || [];
    const readDoneCount = secs.filter((_, idx) => !!readMap[idx]).length;
    const readPct = secs.length ? Math.round((readDoneCount / secs.length) * 100) : 0;

    const colorOptions = [
      { id: 'yellow', dot: 'bg-yellow-300', label: 'Amarelo' },
      { id: 'rose',   dot: 'bg-rose-300',   label: 'Rosa' },
      { id: 'blue',   dot: 'bg-blue-300',   label: 'Azul' },
      { id: 'purple', dot: 'bg-purple-300', label: 'Roxo' }
    ];

    document.getElementById('player-header-info').innerHTML = `
      <p class="text-[10px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400 truncate">${escHtml(d.short)} • ${escHtml(t.breadcrumb || '')}</p>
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
            <button type="button" onclick="App.toggleTrailPriority('${t.id}')" class="px-2.5 py-1.5 rounded-xl text-xs font-extrabold ${t.isHighPriority ? 'bg-orange-500 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">⭐ Foco</button>
            <button type="button" onclick="App.openImportTrailQuestionsModal('${t.id}')" class="px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold">📥 Questões (JSON)</button>
            <button type="button" onclick="App.confirmDeleteTrail('${t.id}')" class="px-2.5 py-1.5 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-extrabold" title="Excluir trilha inteira">🗑️ Trilha</button>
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
            <span class="text-slate-500">Leitura do tópico: ${readDoneCount} de ${secs.length} unidade(s) marcada(s)</span>
            <span class="text-emerald-600 dark:text-emerald-400">${readPct}%</span>
          </div>
          <div class="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
            <div class="h-full bg-emerald-500 transition-all" style="width:${readPct}%"></div>
          </div>
        </div>

        <div class="space-y-4">
          ${secs.map((sec, idx) => {
            const isDone = !!readMap[idx];
            const rawHtml = sec.textoHtml && sec.textoHtml.includes('<')
              ? sec.textoHtml
              : this.formatParagraphs(escHtml(sec.rawText));
            const hasManualMarks = /<mark\b[^>]*class="[^"]*manual-mark/i.test(rawHtml);

            return `
              <article class="bg-white dark:bg-slate-900 rounded-3xl border ${isDone ? 'border-emerald-300 dark:border-emerald-800/80' : t.isHighPriority ? 'border-orange-300 dark:border-orange-800/80' : 'border-slate-200 dark:border-slate-800'} p-5 shadow-sm space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="px-3 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-xs font-black">${escHtml(sec.subtitulo || `Unidade ${idx + 1}`)}</span>
                  <div class="flex flex-wrap items-center gap-1.5">
                    ${this.highlightMode ? `<button type="button" onclick="Player.applySelectionHighlight(${idx})" class="px-2.5 py-1 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 text-[11px] font-black">🖍️ Marcar seleção</button>` : ''}
                    ${hasManualMarks ? `<button type="button" onclick="Player.clearSectionHighlights(${idx})" class="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-extrabold" title="Remover destaques desta unidade">Limpar marcações</button>` : ''}
                    <button type="button" onclick="Player.toggleSectionRead('${t.id}', ${idx})" class="px-2.5 py-1 rounded-xl text-[11px] font-extrabold transition ${isDone ? 'bg-emerald-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-emerald-50'}">${isDone ? '✓ Lida' : 'Marcar lida'}</button>
                    ${secs.length > 1 ? `<button type="button" onclick="App.confirmDeleteSection('${t.id}', ${idx})" class="px-2.5 py-1 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-600 dark:text-rose-300 text-[11px] font-extrabold" title="Excluir esta unidade">🗑️ Excluir unidade</button>` : ''}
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
            🎯 Ir para Fase 2: Quiz Banca IBAM (${qCount} ${qCount === 1 ? 'questão' : 'questões'}) →
          </button>
        ` : `
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-4 flex flex-wrap items-center justify-between gap-3">
            <p class="text-xs font-bold text-slate-500">Nenhuma questão vinculada a esta trilha ainda.</p>
            <button type="button" onclick="App.openImportTrailQuestionsModal('${t.id}')" class="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-black">📥 Importar Questões (JSON)</button>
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

  renderDiscursiveCard(q) {
    const rec = this.ensureDiscursiveRecord(q.id);
    const keyText = this.getDiscursiveAnswerKey(q);
    const showKey = rec.stage === 'writing' ? false : (rec.stage === 'evaluated' || rec.completed);

    return `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="px-3 py-1 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 text-xs font-black">
            ✍️ Questão Discursiva — Responder no Caderno
          </span>
          ${rec.completed ? '<span class="px-2.5 py-1 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-black">✓ Revisada / Concluída</span>' : ''}
        </div>

        ${rec.stage === 'choice' && !rec.completed ? `
          <div class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-3">
            <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Você pode redigir sua resposta agora na tela, registrar que fará no caderno e avaliar depois, ou avançar para as próximas questões.
            </p>
            <div class="flex flex-wrap gap-2">
              <button type="button" onclick="Player.setDiscursiveStage('${q.id}', 'writing')" class="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black">✍️ Responder agora</button>
              <button type="button" onclick="Player.setDiscursiveStage('${q.id}', 'notebook_later')" class="px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-extrabold">📓 Responder no caderno</button>
              <button type="button" onclick="Player.next()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-extrabold">Avançar →</button>
            </div>
          </div>
        ` : ''}

        ${rec.stage === 'writing' ? `
          <div class="space-y-3">
            <textarea id="disc-textarea-${q.id}" oninput="Player.saveDiscursiveDraftText('${q.id}', this.value)" rows="5" placeholder="Escreva sua resposta discursiva aqui..." class="w-full p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm leading-relaxed">${escHtml(rec.draftText || '')}</textarea>
            <div class="flex flex-wrap gap-2">
              <button type="button" onclick="Player.setDiscursiveStage('${q.id}', 'evaluated')" class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black">🔍 Ver Padrão de Resposta &amp; Avaliar</button>
              <button type="button" onclick="Player.setDiscursiveStage('${q.id}', 'notebook_later')" class="px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold">📓 Deixar no caderno</button>
              <button type="button" onclick="Player.next()" class="px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold">Avançar →</button>
            </div>
          </div>
        ` : ''}

        ${rec.stage === 'notebook_later' && !rec.completed ? `
          <div class="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 space-y-3">
            <p class="text-xs font-bold text-amber-900 dark:text-amber-200">
              📓 Registrada para o caderno. Quando quiser, você pode responder e avaliar com o Padrão de Resposta / Pontos-Chave.
            </p>
            <div class="flex flex-wrap gap-2">
              <button type="button" onclick="Player.setDiscursiveStage('${q.id}', 'writing')" class="px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black">✍️ Responder agora</button>
              <button type="button" onclick="Player.setDiscursiveStage('${q.id}', 'evaluated')" class="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-black">📋 Responder e avaliar depois</button>
              <button type="button" onclick="Player.next()" class="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 text-xs font-extrabold">Avançar →</button>
            </div>
          </div>
        ` : ''}

        ${showKey ? `
          <div class="p-4 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800 space-y-3">
            <p class="text-xs font-black text-emerald-800 dark:text-emerald-200">📌 Padrão de Resposta / Pontos-Chave</p>
            ${rec.draftText ? `
              <div class="p-3 rounded-xl bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 text-xs space-y-1">
                <span class="font-black text-slate-500 block">Sua resposta:</span>
                <p class="whitespace-pre-line leading-relaxed">${escHtml(rec.draftText)}</p>
              </div>
            ` : ''}
            <div class="p-3.5 rounded-xl bg-white/95 dark:bg-slate-900/95 border border-emerald-200 dark:border-emerald-800 text-xs leading-relaxed whitespace-pre-line">
              ${keyText ? escHtml(keyText) : 'Sem padrão de resposta cadastrado nesta questão.'}
            </div>
            ${q.dicaBanca ? `<p class="text-xs font-bold text-amber-800 dark:text-amber-300">💡 Bizu IBAM: ${escHtml(q.dicaBanca)}</p>` : ''}
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button type="button" onclick="Player.toggleDiscursiveCompleted('${q.id}')" class="px-4 py-2.5 rounded-xl text-xs font-black ${rec.completed ? 'bg-emerald-600 text-white' : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'}">
                ${rec.completed ? '✓ Revisada / Concluída' : 'Marcar como revisada / concluída'}
              </button>
              <button type="button" onclick="Player.next()" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">Avançar →</button>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  },

  renderQuestion() {
    if (this.qIndex >= this.questions.length) {
      if (this.mode === 'full_exam') this.finishFullExam();
      else this.renderSummary();
      return;
    }

    const isExam = this.mode === 'full_exam';
    const q = this.questions[this.qIndex];
    const isDisc = !isExam && this.isDiscursiveQuestion(q);
    const total = this.questions.length;
    const pct = isExam ? Math.round((Object.keys(this.userAnswers).length / total) * 100) : Math.round((this.qIndex / total) * 100);
    const d = getDiscipline(q.disciplineId);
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

    const optionsHtml = isDisc ? '' : `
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
              <span class="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-[11px] font-extrabold">${escHtml(d.short)} • ${escHtml(q.topicoRef || q.examBlock || 'Tópico')}</span>
              ${isExam && q.weight ? `<span class="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-black">Peso ${q.weight}</span>` : ''}
            </div>
            <span class="text-[11px] font-extrabold ${isDisc ? 'text-amber-700 dark:text-amber-300' : 'text-indigo-600 dark:text-indigo-400'}">${isDisc ? '✍️ Discursiva • IBAM' : '📝 Múltipla Escolha • IBAM'}</span>
          </div>
          <p class="text-sm sm:text-base font-bold leading-relaxed">${escHtml(q.enunciado)}</p>
          ${optionsHtml}
          ${isDisc ? this.renderDiscursiveCard(q) : ''}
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
    recordDisciplinePerformance(q.disciplineId, correct);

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
        ${q.fundamentacao ? `<div class="text-xs bg-white/90 dark:bg-slate-900/90 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700 leading-relaxed"><span class="font-black text-indigo-600 block mb-1">📖 Fundamentação:</span>${escHtml(q.fundamentacao)}</div>` : ''}
        ${q.dicaBanca ? `<p class="text-xs font-bold text-amber-800 dark:text-amber-300">💡 Bizu IBAM: ${escHtml(q.dicaBanca)}</p>` : ''}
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

      if (isCorrect) {
        hits++;
        earnedPoints += w;
      } else if (!isQuickExternal && !state.errors.includes(q.id)) {
        state.errors.push(q.id);
      }

      if (!isQuickExternal) recordDisciplinePerformance(q.disciplineId, isCorrect);
      if (!byDisc[q.disciplineId]) byDisc[q.disciplineId] = { total: 0, hits: 0, pts: 0, maxPts: 0, topics: {} };
      const dEntry = byDisc[q.disciplineId];
      dEntry.total++;
      dEntry.maxPts += w;
      if (isCorrect) { dEntry.hits++; dEntry.pts += w; }

      const tKey = q.topicoRef || q.examBlock || getDiscipline(q.disciplineId).short;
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
      .map(([discId, st]) => {
        const dPct = st.maxPts > 0 ? Math.round((st.pts / st.maxPts) * 100) : (st.total ? Math.round((st.hits / st.total) * 100) : 0);
        const linkedTrail = (state.trails || []).find((t) => t.disciplineId === discId);
        const weakTopics = Object.entries(st.topics)
          .filter(([, tSt]) => tSt.total > 0 && (tSt.hits / tSt.total) < 0.7)
          .map(([tName, tSt]) => ({ name: tName, hits: tSt.hits, total: tSt.total, trailId: tSt.trailId || linkedTrail?.id || '' }));
        return { discId, disc: getDiscipline(discId), dPct, st, linkedTrail, weakTopics };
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
            ${approved ? '✅ APROVADO na nota de corte IBAM (mínimo 50 pontos)!' : '⚠️ Abaixo da nota de corte IBAM (50 pontos).'}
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
              <p class="text-[11px] text-slate-500">Onde você precisa estudar/revisar mais com base nos pesos e acertos deste simulado.</p>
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
                      <span>${item.disc.icon}</span>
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
                  <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span class="text-[11px] text-slate-500">
                      ${targetTrail ? `Trilha vinculada: <strong>${escHtml(targetTrail.title)}</strong>` : 'Nenhuma trilha cadastrada ainda para esta disciplina.'}
                    </span>
                    ${targetTrail ? `
                      <button type="button" onclick="Player.openTrailRead('${targetTrail.id}')" class="px-3 py-1.5 rounded-xl ${isCrit ? 'bg-rose-600 text-white' : 'bg-indigo-600 text-white'} text-[11px] font-black">
                        📖 Estudar Trilha
                      </button>
                    ` : `<button type="button" onclick="Player.close(); App.importDestDisc='${item.discId}'; App.setTab('importar');" class="px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-700 text-[11px] font-black">📥 Importar Trilha</button>`}
                  </div>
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
                return `
                  <div class="p-3 rounded-2xl border ${ok ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/30' : 'border-rose-200 dark:border-rose-900/50 bg-rose-50/30'} text-xs space-y-1">
                    <div class="flex justify-between font-black">
                      <span>Q${i + 1} • ${escHtml(getDiscipline(q.disciplineId).short)}</span>
                      <span class="${ok ? 'text-emerald-600' : 'text-rose-600'}">Marcada: ${chosL} | Gabarito: ${corrL}</span>
                    </div>
                    <p class="font-bold">${escHtml(q.enunciado)}</p>
                    ${q.fundamentacao ? `<p class="text-slate-600 dark:text-slate-300">📖 ${escHtml(q.fundamentacao)}</p>` : ''}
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
    const objTotal = this.objectiveTotal > 0
      ? this.objectiveTotal
      : this.questions.filter((q) => !this.isDiscursiveQuestion(q)).length;
    const pct = objTotal ? Math.round((this.hits / objTotal) * 100) : 100;
    const discReviewed = this.questions.filter((q) => this.isDiscursiveQuestion(q) && this.discursiveState[q.id]?.completed).length;
    const discTotal = this.questions.filter((q) => this.isDiscursiveQuestion(q)).length;

    let masteredNow = false;
    if (this.mode === 'trail_quiz' && this.trail?.id) {
      const prev = state.progress[this.trail.id] || { mastered: false, bestScore: 0, readSections: {} };
      masteredNow = objTotal > 0 ? pct === 100 : (discTotal > 0 ? discReviewed === discTotal : true);
      state.progress[this.trail.id] = { ...prev, mastered: prev.mastered || masteredNow, bestScore: Math.max(prev.bestScore || 0, pct), updatedAt: todayISO(0) };
      if (masteredNow) { this.addXP(50); SRSEngine.enqueueTrail(this.trail); }
      persistState(true);
    }
    document.getElementById('player-body').innerHTML = `
      <div class="max-w-md mx-auto text-center bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-sm animate-fade-in">
        <div class="text-5xl">${pct === 100 ? '🏆' : pct >= 70 ? '💪' : '📚'}</div>
        <h2 class="font-black text-2xl">${objTotal > 0 ? `${pct}% de Acerto (Objetivas)` : 'Sessão Concluída'}</h2>
        ${objTotal > 0 ? `<p class="text-xs font-bold text-slate-500">${this.hits} de ${objTotal} objetivas corretas</p>` : ''}
        ${discTotal > 0 ? `<p class="text-xs font-bold text-amber-700 dark:text-amber-300">✍️ Discursivas revisadas/concluídas: ${discReviewed} de ${discTotal}</p>` : ''}
        ${this.mode === 'trail_quiz' ? (masteredNow
          ? '<div class="p-3 rounded-2xl bg-emerald-50 text-emerald-700 text-xs font-extrabold">✅ Trilha 100% Dominada! (+50 XP)</div>'
          : '<div class="p-3 rounded-2xl bg-amber-50 text-amber-800 text-xs font-extrabold">🔒 Acerte 100% das objetivas para concluir o quiz desta trilha.</div>') : ''}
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
  if (Player.mode === 'full_exam') {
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
// 12. CONTROLADOR PRINCIPAL (PLANEJAMENTO 80/20 SEM QUADRO %, MODO INTENSIVO,
//     IMPORTAÇÃO .DOCX / JSON, SIMULADOS, SRS, ERROS E GRÁFICOS DE EVOLUÇÃO)
// =========================================================================
const App = {
  tab: 'trilhas',
  selectedDiscId: null,
  revSubTab: 'simulados',
  mgrSubTab: 'json_trails',
  showVerticalSyllabus: false,
  bankFilterDisc: 'all',
  bankOnlyPriority: false,
  importDraft: null,
  importDestDisc: 'portugues',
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

  setRole(roleId) {
    state.selectedRole = roleId;
    this.selectedDiscId = null;
    const visibleDiscs = getAllDisciplines(roleId);
    if (visibleDiscs.length && !visibleDiscs.some((d) => d.id === this.importDestDisc)) this.importDestDisc = visibleDiscs[0].id;
    persistState(true);
    this.render();
  },

  toggleIntensiveMode() {
    state.modoIntensivo = !state.modoIntensivo;
    persistState(true);
    showToast(state.modoIntensivo
      ? `🔥 Modo Intensivão ATIVADO! Meta diária: ${getDailyTargetQuestions()} questões + prioridade 80/20.`
      : '📘 Modo Intensivão desativado.',
    state.modoIntensivo ? 'warn' : 'info');
    this.render();
  },

  setTab(tab) {
    if (tab === 'gerenciador' && !isAdminUser()) { showToast('🔒 Acesso restrito ao Administrador.', 'error'); this.tab = 'trilhas'; }
    else this.tab = tab;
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
    const errCount = (state.errors || []).length;
    document.querySelectorAll('.js-err-badge').forEach((el) => { el.textContent = errCount; el.classList.toggle('hidden', errCount === 0); });

    const admin = isAdminUser();
    document.querySelectorAll('.js-admin-only').forEach((el) => el.classList.toggle('hidden', !admin));
    document.querySelectorAll('.nav-btn').forEach((b) => {
      const active = b.dataset.tab === this.tab;
      const hiddenCls = b.classList.contains('js-admin-only') && !admin ? 'hidden ' : '';
      b.className = `${hiddenCls}${b.classList.contains('js-admin-only') ? 'js-admin-only ' : ''}nav-btn w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-extrabold transition ${active ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'}`;
    });
    document.querySelectorAll('.nav-btn-mob').forEach((b) => {
      const active = b.dataset.tab === this.tab;
      const hiddenCls = b.classList.contains('js-admin-only') && !admin ? 'hidden ' : '';
      b.className = `${hiddenCls}${b.classList.contains('js-admin-only') ? 'js-admin-only ' : ''}nav-btn-mob relative flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-xl text-[10px] font-extrabold ${active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'}`;
    });
  },

  render() {
    if (!currentUser) return;
    if (this.tab === 'gerenciador' && !isAdminUser()) this.tab = 'trilhas';
    this.updateTopMetrics();
    const root = document.getElementById('view-root');
    if (this.tab === 'trilhas') root.innerHTML = this.viewTrilhas();
    else if (this.tab === 'evolucao') root.innerHTML = this.viewEvolucao();
    else if (this.tab === 'revisoes') root.innerHTML = this.viewRevisoes();
    else if (this.tab === 'importar') { root.innerHTML = this.viewImportar(); this.bindDropzone(); }
    else if (this.tab === 'gerenciador') root.innerHTML = this.viewGerenciador();
    else if (this.tab === 'erros') root.innerHTML = this.viewErros();
    else root.innerHTML = this.viewAjustes();
  },

  renderStrategic8020Panel(roleId) {
    const cd = getExamCountdown();
    const intensive = isIntensiveMode();
    const recs = getRecommendedTrails8020(roleId, 4);
    const dailyGoal = getDailyTargetQuestions();
    const doneToday = (state.stats?.todayDate === todayISO(0)) ? (state.stats?.todayCount || 0) : 0;

    return `
      <div class="bg-white dark:bg-slate-900 rounded-3xl border ${intensive ? 'border-amber-400 dark:border-amber-600' : 'border-slate-200 dark:border-slate-800'} p-5 space-y-4 shadow-sm">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="px-2.5 py-1 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-black">
                📅 Prova IBAM: 21/02/2027 • ${cd.daysRemaining} dia(s) (${cd.weeksRemaining} sem.)
              </span>
              <span class="px-2.5 py-1 rounded-xl ${intensive ? 'bg-amber-400 text-slate-950' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'} text-[11px] font-black">
                ${intensive ? '🔥 Modo Intensivão ATIVO' : '📘 Modo Intensivão: Desativado'}
              </span>
            </div>
            <h3 class="font-black text-base mt-1.5">🎯 Planejamento Estratégico 80/20 — Praia Grande</h3>
            <p class="text-xs text-slate-500">
              Meta diária: <strong>${doneToday}/${dailyGoal}</strong> questões • Priorização automática dos tópicos de maior incidência da banca IBAM.
            </p>
          </div>
          <button type="button" onclick="App.toggleIntensiveMode()" class="px-4 py-2.5 rounded-2xl text-xs font-black transition ${intensive ? 'bg-amber-500 hover:bg-amber-600 text-slate-950 shadow' : 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'}">
            ${intensive ? '🔥 Desativar Intensivão' : '🔥 Ativar Modo Intensivão'}
          </button>
        </div>

        <div class="space-y-2">
          <p class="text-xs font-black text-slate-600 dark:text-slate-300">📌 Próximas Trilhas Prioritárias (80/20):</p>
          ${recs.length === 0
            ? '<p class="text-xs text-slate-400">Importe ou cadastre trilhas (1 a 63) para receber sugestões automáticas 80/20.</p>'
            : `<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                ${recs.map(({ trail, score, mastered, srsDue }) => `
                  <div class="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/70 flex items-center justify-between gap-2 text-xs">
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">${escHtml(getDiscipline(trail.disciplineId).short)}</span>
                        <span class="text-[10px] font-extrabold text-slate-400">Prioridade ${score}</span>
                        ${srsDue > 0 ? `<span class="px-1.5 py-0.5 rounded bg-orange-100 text-orange-700 text-[10px] font-black">${srsDue} SRS</span>` : ''}
                      </div>
                      <p class="font-black truncate mt-1">${escHtml(trail.title)}</p>
                    </div>
                    <button type="button" onclick="Player.openTrailRead('${trail.id}')" class="px-3 py-2 rounded-xl bg-indigo-600 text-white text-[11px] font-black shrink-0">${mastered ? 'Revisar' : 'Estudar'}</button>
                  </div>
                `).join('')}
              </div>`
          }
        </div>
      </div>
    `;
  },

  renderVerticalSyllabusCard(roleId) {
    const activeRole = roleId === 'ace' ? 'ace' : 'ag_adm';
    const items = PRAIA_GRANDE_SYLLABUS[activeRole] || [];
    const coveredCount = items.filter((it) => state.trails.some((t) => t.disciplineId === it.discId)).length;
    const pct = items.length ? Math.round((coveredCount / items.length) * 100) : 0;

    return `
      <div class="bg-white dark:bg-slate-900 rounded-3xl border border-indigo-200 dark:border-indigo-800/80 p-5 space-y-3 shadow-sm">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="font-black text-sm">📌 Edital Verticalizado — Praia Grande (${activeRole === 'ace' ? 'ACE' : 'Agente Administrativo'})</h3>
            <p class="text-[11px] text-slate-500">${coveredCount} de ${items.length} eixos do edital com trilhas cadastradas (${pct}%)</p>
          </div>
          <button type="button" onclick="App.showVerticalSyllabus=false; App.render();" class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-extrabold">Fechar</button>
        </div>
        <div class="space-y-1.5">
          ${items.map((it) => {
            const d = getDiscipline(it.discId);
            const dTrails = state.trails.filter((t) => t.disciplineId === it.discId);
            const doneTrails = dTrails.filter((t) => state.progress[t.id]?.mastered).length;
            const hasTrail = dTrails.length > 0;
            return `
              <div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between gap-2 text-xs">
                <div class="flex items-start gap-2 min-w-0">
                  <span class="shrink-0">${hasTrail ? (doneTrails === dTrails.length ? '✅' : '📘') : '⬜'}</span>
                  <div class="min-w-0">
                    <p class="font-extrabold truncate">${escHtml(it.topic)}</p>
                    <p class="text-[10px] text-slate-400">${escHtml(d.short)} • ${dTrails.length} trilha(s) (${doneTrails} concluída(s))</p>
                  </div>
                </div>
                <button type="button" onclick="App.openDiscipline('${it.discId}')" class="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[10px] font-black shrink-0">Abrir</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  },

  viewTrilhas() {
    const currentRole = state.selectedRole || 'all';
    const discs = getAllDisciplines(currentRole);
    if (this.selectedDiscId) return this.viewDisciplineTrails(this.selectedDiscId);
    const visibleDiscIds = new Set(discs.map((d) => d.id));
    const visibleTrails = state.trails.filter((t) => visibleDiscIds.has(t.disciplineId));
    const mastered = visibleTrails.filter((t) => state.progress[t.id]?.mastered).length;
    const pct = visibleTrails.length ? Math.round((mastered / visibleTrails.length) * 100) : 0;
    const draft = state.activeExamDraft;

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

        ${isAdminUser() && state.hasUnpublishedChanges ? `
          <div class="bg-orange-50 dark:bg-orange-950/40 border border-orange-300 dark:border-orange-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <p class="font-extrabold text-orange-800 dark:text-orange-200">⚠️ Você fez alterações locais no catálogo. Publique para atualizar os demais usuários.</p>
            <button type="button" onclick="CloudSync.publishGlobalCatalog()" class="px-3.5 py-1.5 rounded-xl bg-orange-600 text-white font-black">📢 Publicar Agora</button>
          </div>
        ` : ''}

        <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-2 flex flex-wrap items-center justify-between gap-2 shadow-sm">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-black text-slate-400 px-2">Cargo:</span>
            ${ROLES.map((r) => `<button type="button" onclick="App.setRole('${r.id}')" class="px-3 py-1.5 rounded-xl text-xs font-extrabold transition ${currentRole === r.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'}">${escHtml(r.label)}</button>`).join('')}
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" onclick="App.showVerticalSyllabus=!App.showVerticalSyllabus; App.render();" class="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-xs font-black">📌 Edital Verticalizado</button>
            <button type="button" onclick="Player.openQuickKeyModal()" class="px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-black">🔘 Cartão Bolhas</button>
            <button type="button" onclick="App.tab='revisoes'; App.revSubTab='simulados'; App.render();" class="px-3 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-xs font-black">🏆 Simulados</button>
          </div>
        </div>

        ${this.renderStrategic8020Panel(currentRole)}
        ${this.showVerticalSyllabus ? this.renderVerticalSyllabusCard(currentRole === 'ace' ? 'ace' : 'ag_adm') : ''}

        <div class="bg-gradient-to-br from-indigo-600 to-blue-700 text-white rounded-3xl p-5 shadow-md flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p class="text-[11px] font-bold uppercase tracking-wider text-indigo-200">TrilhaPG • Prefeitura de Praia Grande • Banca IBAM • Prova 21/02/2027</p>
            <h2 class="font-black text-xl sm:text-2xl mt-0.5">Suas Trilhas Teóricas (1 a 63)</h2>
            <p class="text-xs text-indigo-100 mt-1">${mastered} de ${visibleTrails.length} trilhas dominadas (${pct}%) • Todas as trilhas desbloqueadas</p>
          </div>
          <div class="flex gap-2">
            <button type="button" onclick="App.openNewDisciplineModal()" class="px-3.5 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-xs font-extrabold backdrop-blur">+ Nova Matéria</button>
            <button type="button" onclick="App.setTab('importar')" class="px-4 py-2.5 rounded-2xl bg-white text-indigo-700 text-xs font-black shadow">📥 Importar Apostila</button>
          </div>
        </div>

        <div class="responsive-grid-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          ${discs.map((d) => {
            const list = state.trails.filter((t) => t.disciplineId === d.id).sort((a, b) => (a.order || 0) - (b.order || 0));
            const done = list.filter((t) => state.progress[t.id]?.mastered).length;
            const p = list.length ? Math.round((done / list.length) * 100) : 0;
            const isCustom = (state.customDisciplines || []).some((c) => c.id === d.id);
            const roleTag = Array.isArray(d.roles) && d.roles.length === 1 ? (d.roles[0] === 'ag_adm' ? 'Ag. Adm' : 'ACE') : 'Comum';
            const ds = state.discStats?.[d.id];
            const accPct = ds && ds.answered > 0 ? Math.round((ds.correct / ds.answered) * 100) : null;
            return `
              <div onclick="App.openDiscipline('${d.id}')" class="cursor-pointer bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-indigo-400 p-4 transition shadow-sm flex flex-col justify-between gap-3">
                <div class="flex items-start justify-between gap-2">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-lg shrink-0">${d.icon || '📘'}</span>
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5"><h3 class="font-black text-sm truncate">${escHtml(d.short)}</h3><span class="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[9px] font-black text-slate-500">${roleTag}</span></div>
                      <p class="text-[11px] text-slate-400 line-clamp-1">${escHtml(d.name)}</p>
                    </div>
                  </div>
                  ${isCustom ? `<button type="button" onclick="event.stopPropagation(); App.confirmDeleteDiscipline('${d.id}')" class="text-rose-500 text-xs font-bold px-1.5" title="Excluir matéria">🗑️</button>` : ''}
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
      </div>
    `;
  },

  viewEvolucao() {
    const currentRole = state.selectedRole || 'all';
    const discs = getAllDisciplines(currentRole);
    const discIds = new Set(discs.map((d) => d.id));
    const roleTrails = state.trails.filter((t) => discIds.has(t.disciplineId));
    const doneTrails = roleTrails.filter((t) => state.progress?.[t.id]?.mastered).length;
    const trailPct = roleTrails.length ? Math.round((doneTrails / roleTrails.length) * 100) : 0;

    let totalQ = 0, totalCorrect = 0;
    Object.entries(state.discStats || {}).forEach(([dId, st]) => {
      if (discIds.has(dId) && st) { totalQ += st.answered || 0; totalCorrect += st.correct || 0; }
    });
    const avgAcc = totalQ > 0 ? Math.round((totalCorrect / totalQ) * 100) : 0;

    const exams = state.examHistory || [];
    const avgExamScore = exams.length
      ? (exams.reduce((acc, e) => acc + Number(e.score100 !== undefined ? e.score100 : e.pct || 0), 0) / exams.length).toFixed(1)
      : '0.0';

    const cd = getExamCountdown();
    const intensive = isIntensiveMode();

    const chartSeries = exams.slice(0, 8).reverse().map((e, idx) => ({
      label: `#${idx + 1}`,
      date: e.date || '',
      score: Math.max(0, Math.min(100, Number(e.score100 !== undefined ? e.score100 : e.pct || 0)))
    }));

    const svgChartHtml = chartSeries.length >= 2 ? (() => {
      const w = 520, h = 150, padX = 32, padY = 20;
      const innerW = w - padX * 2, innerH = h - padY * 2;
      const pts = chartSeries.map((pt, i) => {
        const x = padX + (i / (chartSeries.length - 1)) * innerW;
        const y = padY + innerH - (pt.score / 100) * innerH;
        return { ...pt, x, y };
      });
      const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      return `
        <svg viewBox="0 0 ${w} ${h}" class="w-full h-40 overflow-visible">
          <line x1="${padX}" y1="${padY + innerH * 0.5}" x2="${w - padX}" y2="${padY + innerH * 0.5}" stroke="currentColor" stroke-dasharray="4 4" class="text-slate-300 dark:text-slate-700" />
          <polyline fill="none" stroke="#4f46e5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${poly}" />
          ${pts.map((p) => `
            <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="#4f46e5" />
            <text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="800" fill="currentColor" class="text-slate-700 dark:text-slate-200">${p.score}</text>
            <text x="${p.x.toFixed(1)}" y="${h - 2}" text-anchor="middle" font-size="10" font-weight="700" fill="currentColor" class="text-slate-400">${escHtml(p.label)}</text>
          `).join('')}
        </svg>
      `;
    })() : `<p class="text-xs text-slate-400 py-6 text-center">Conclua ao menos 2 simulados/cartões para visualizar a curva de evolução semanal/por prova.</p>`;

    const discMetrics = discs.map((d) => {
      const st = state.discStats?.[d.id] || { answered: 0, correct: 0 };
      const dTrails = state.trails.filter((t) => t.disciplineId === d.id);
      const dDone = dTrails.filter((t) => state.progress?.[t.id]?.mastered).length;
      const acc = st.answered > 0 ? Math.round((st.correct / st.answered) * 100) : 0;
      const isWeak = st.answered > 0 && acc < 65;
      return { d, st, dTrails, dDone, acc, isWeak };
    }).sort((a, b) => (b.isWeak ? 1 : 0) - (a.isWeak ? 1 : 0) || a.acc - b.acc);

    const radarItems = roleTrails
      .map((t) => {
        const prog = state.progress?.[t.id] || {};
        const best = Number(prog.bestScore || 0);
        const discSt = state.discStats?.[t.disciplineId];
        const discAcc = discSt && discSt.answered > 0 ? Math.round((discSt.correct / discSt.answered) * 100) : 50;
        const scoreRisk = (prog.mastered ? 20 : 60) + (100 - Math.min(best || discAcc, 100)) + computeTrail8020Score(t) * 0.25;
        return { trail: t, prog, best, discAcc, scoreRisk };
      })
      .sort((a, b) => b.scoreRisk - a.scoreRisk)
      .slice(0, 5);

    return `
      <div class="space-y-4 animate-fade-in">
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="font-black text-xl">📈 Dashboard de Evolução — Praia Grande (21/02/2027)</h2>
            <p class="text-xs text-slate-500">Métricas reais do seu desempenho • Isolamento ativo para perfil administrador.</p>
          </div>
          <button type="button" onclick="App.toggleIntensiveMode()" class="px-4 py-2 rounded-xl text-xs font-black ${intensive ? 'bg-amber-400 text-slate-950' : 'bg-slate-100 dark:bg-slate-800'}">
            ${intensive ? '🔥 Intensivão: ATIVO' : '📘 Intensivão: INATIVO'}
          </button>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Contagem 21/02/2027</p>
            <p class="text-xl font-black text-indigo-600 dark:text-indigo-400 mt-1">${cd.daysRemaining}d</p>
            <p class="text-[11px] text-slate-500">${cd.weeksRemaining} semana(s)</p>
          </div>
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Modo Intensivão</p>
            <p class="text-xl font-black ${intensive ? 'text-amber-500' : 'text-slate-600 dark:text-slate-300'} mt-1">${intensive ? 'ATIVO' : 'OFF'}</p>
            <p class="text-[11px] text-slate-500">Meta: ${getDailyTargetQuestions()}q/dia</p>
          </div>
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Trilhas Concluídas</p>
            <p class="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1">${trailPct}%</p>
            <p class="text-[11px] text-slate-500">${doneTrails}/${roleTrails.length} trilhas</p>
          </div>
          <div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Média Acertos</p>
            <p class="text-xl font-black text-sky-600 dark:text-sky-400 mt-1">${avgAcc}%</p>
            <p class="text-[11px] text-slate-500">${totalCorrect}/${totalQ} questões</p>
          </div>
          <div class="col-span-2 lg:col-span-1 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <p class="text-[10px] font-black uppercase text-slate-400">Média Simulados</p>
            <p class="text-xl font-black text-violet-600 dark:text-violet-400 mt-1">${avgExamScore}</p>
            <p class="text-[11px] text-slate-500">Escala 0–100 pts (${exams.length})</p>
          </div>
        </div>

        <div class="responsive-grid-2 grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-2">
            <h3 class="font-black text-sm">📉 Evolução nas Provas &amp; Simulados (0–100)</h3>
            <p class="text-[11px] text-slate-500">Linha tracejada indica nota de corte referência (50 pts).</p>
            ${svgChartHtml}
          </div>

          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
            <h3 class="font-black text-sm">🧭 Radar de Revisão (Prioridade 80/20)</h3>
            <p class="text-[11px] text-slate-500">Trilhas/assuntos com maior necessidade de revisão antes de 21/02/2027.</p>
            ${radarItems.length === 0
              ? '<p class="text-xs text-slate-400 py-4">Nenhuma trilha cadastrada ainda para compor o radar.</p>'
              : `<div class="space-y-2">
                  ${radarItems.map(({ trail, prog, discAcc }) => `
                    <div class="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 flex items-center justify-between gap-2 text-xs">
                      <div class="min-w-0">
                        <p class="font-black truncate">${escHtml(trail.title)}</p>
                        <p class="text-[10px] text-slate-400">${escHtml(getDiscipline(trail.disciplineId).short)} • ${prog.mastered ? 'Dominada' : 'Em andamento'} • Ref. ${discAcc}%</p>
                      </div>
                      <button type="button" onclick="Player.openTrailRead('${trail.id}')" class="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-black shrink-0">Revisar Agora</button>
                    </div>
                  `).join('')}
                </div>`
            }
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 class="font-black text-sm">🎯 Desempenho por Disciplina (Pontos Fracos em Destaque)</h3>
          <div class="space-y-2.5">
            ${discMetrics.map(({ d, st, dTrails, dDone, acc, isWeak }) => {
              return `
                <div class="p-3.5 rounded-2xl border ${isWeak ? 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20' : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40'} text-xs space-y-1.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span>${d.icon}</span>
                      <span class="font-black">${escHtml(d.short)}</span>
                      ${isWeak ? '<span class="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-black">⚠️ Ponto Fraco</span>' : ''}
                    </div>
                    <span class="font-black">${st.answered > 0 ? `${st.correct}/${st.answered} (${acc}%)` : 'Sem questões'} • ${dDone}/${dTrails.length} trilhas</span>
                  </div>
                  <div class="h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                    <div class="h-full ${isWeak ? 'bg-rose-500' : 'bg-emerald-500'}" style="width:${st.answered > 0 ? acc : 0}%"></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    `;
  },

  openDiscipline(id) { this.selectedDiscId = id; this.render(); },

  viewDisciplineTrails(discId) {
    const d = getDiscipline(discId);
    const list = state.trails.filter((t) => t.disciplineId === discId).sort((a, b) => (a.order || 0) - (b.order || 0));
    const isCustom = (state.customDisciplines || []).some((c) => c.id === discId);

    return `
      <div class="space-y-4 animate-fade-in">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onclick="App.selectedDiscId=null; App.render();" class="px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-extrabold">← Todas as Matérias</button>
          <div class="flex flex-wrap items-center gap-2">
            ${list.length > 0 ? `<button type="button" onclick="App.exportDisciplineTrailsJson('${discId}')" class="px-3.5 py-2 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 hover:bg-emerald-200 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold">⬇️ Baixar JSON (${list.length})</button>` : ''}
            ${list.length > 0 ? `<button type="button" onclick="App.confirmDeleteAllTrailsInDisc('${discId}')" class="px-3.5 py-2 rounded-xl bg-rose-100 dark:bg-rose-950/60 hover:bg-rose-200 text-rose-700 dark:text-rose-300 text-xs font-extrabold">🗑️ Excluir Todas (${list.length})</button>` : ''}
            ${isCustom ? `<button type="button" onclick="App.confirmDeleteDiscipline('${discId}')" class="px-3.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 text-xs font-extrabold">🗑️ Excluir Matéria</button>` : ''}
            <button type="button" onclick="App.importDestDisc='${discId}'; App.setTab('importar');" class="px-3.5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">📥 Importar Apostila nesta Matéria</button>
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5">
          <h2 class="font-black text-lg">${d.icon || '📘'} ${escHtml(d.short)}</h2>
          <p class="text-xs text-slate-500 mt-0.5">${escHtml(d.name)}</p>
        </div>

        ${list.length === 0 ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3">
            <p class="text-sm font-bold text-slate-500">Nenhuma trilha cadastrada nesta matéria ainda.</p>
            <button type="button" onclick="App.importDestDisc='${discId}'; App.setTab('importar');" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">📥 Subir apostila .docx agora</button>
          </div>
        ` : `
          <div class="responsive-grid-2 grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            ${list.map((t, idx) => {
              const prog = state.progress[t.id] || { mastered: false, bestScore: 0, readSections: {} };
              const readCount = Object.values(prog.readSections || {}).filter(Boolean).length;
              const secTotal = (t.sections || []).length;
              const qLen = (t.questions || []).length;
              return `
                <div class="bg-white dark:bg-slate-900 rounded-2xl border ${prog.mastered ? 'border-emerald-300 dark:border-emerald-800' : 'border-slate-200 dark:border-slate-800'} p-4 shadow-sm flex flex-col justify-between gap-3">
                  <div>
                    <div class="flex items-center justify-between gap-1.5 mb-1.5">
                      <span class="text-[10px] font-black uppercase text-indigo-600 dark:text-indigo-400">Etapa ${idx + 1} • ${escHtml(t.breadcrumb || '')}</span>
                      <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-100 dark:bg-slate-800">${qLen > 0 ? '📝 JSON' : '📖 Teoria'}</span>
                    </div>
                    <h3 class="font-black text-sm sm:text-base">${escHtml(t.title)}</h3>
                    <p class="text-xs text-slate-500 mt-0.5">${escHtml(t.subtitle)} • ${readCount}/${secTotal} lidas • ${qLen} questão(ões)</p>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button type="button" onclick="Player.openTrailRead('${t.id}')" class="flex-1 min-w-[120px] py-2 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">${prog.mastered ? '✅ Revisar' : '📖 Estudar'}</button>
                    <button type="button" onclick="App.openImportTrailQuestionsModal('${t.id}')" class="px-2.5 py-2 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-extrabold" title="Importar Questões (JSON) nesta trilha">📥 Questões (JSON)</button>
                    <button type="button" onclick="App.confirmDeleteTrail('${t.id}')" class="px-2.5 py-2 rounded-xl bg-rose-100 dark:bg-rose-950/50 text-rose-600 text-[11px] font-extrabold" title="Excluir trilha inteira">🗑️</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `;
  },

  openImportTrailQuestionsModal(trailId) {
    const t = state.trails.find((x) => x.id === trailId);
    if (!t) return;
    const currentCount = (t.questions || []).length;

    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-base">📥 Importar Questões (JSON)</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <div class="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200/70 dark:border-indigo-800/70 text-xs">
          <p class="font-black text-indigo-700 dark:text-indigo-300 truncate">${escHtml(t.title)}</p>
          <p class="text-[11px] text-slate-500 mt-0.5">Questões atuais nesta trilha: <strong>${currentCount}</strong> • Suporta 1 ou vários .json (trilha_01.json ... trilha_63.json) e lote de trilhas.</p>
        </div>
        <div class="space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label for="tq-json-file" class="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-extrabold cursor-pointer">
              📄 Selecionar arquivo(s) .json
              <input id="tq-json-file" name="tq-json-file" type="file" accept=".json" multiple class="hidden" onchange="App.handleBatchTrailJsonFiles(this.files, '${t.id}')" />
            </label>
            <button type="button" onclick="App.fillSampleTrailQuestionsJson()" class="text-[11px] font-extrabold text-indigo-600 dark:text-indigo-400 underline">Inserir exemplo (objetivas + discursivas)</button>
          </div>
          <textarea id="tq-json-raw" name="tq-json-raw" rows="7" placeholder='Cole o JSON da trilha ou um lote de trilhas/questões...' class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
          <div class="flex items-center gap-4 text-xs font-bold">
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="tq-mode" value="replace" checked class="accent-indigo-600" />
              <span>Substituir questões da trilha</span>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="radio" name="tq-mode" value="append" class="accent-indigo-600" />
              <span>Adicionar às existentes (deduplicando)</span>
            </label>
          </div>
        </div>
        <button type="button" onclick="App.saveTrailQuestionsFromJson('${t.id}')" class="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow">✅ Salvar / Rotear Questões</button>
      </div>
    `);
  },

  resolveTrailFromHint(hintStr, fallbackTrailId = '') {
    const s = String(hintStr || '').trim();
    if (s) {
      const exactId = state.trails.find((tr) => String(tr.id) === s);
      if (exactId) return exactId;

      const mNum = s.match(/trilha[_\s-]*0*(\d{1,2})\b/i) || s.match(/^0*(\d{1,2})\b/);
      if (mNum) {
        const num = Number(mNum[1]);
        if (num >= 1 && num <= 63) {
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

  normalizeQuestionList(rawItems, defaultTrailTitle = '') {
    const letterMap = { A: 0, B: 1, C: 2, D: 3, E: 4 };
    return rawItems.map((q, idx) => {
      if (!q || !q.enunciado) {
        throw new Error(`Questão #${idx + 1} inválida: informe "enunciado".`);
      }
      const tipoRaw = String(q.tipo || '').trim().toLowerCase();
      const isDisc = ['discursiva', 'discursive', 'caderno', 'aberta'].includes(tipoRaw) || (!Array.isArray(q.opcoes) && tipoRaw !== 'objetiva');

      if (isDisc) {
        const chave = Array.isArray(q.pontoChaveRevisao)
          ? q.pontoChaveRevisao.map((p) => String(p).trim()).filter(Boolean).join('\n• ')
          : String(q.pontoChaveRevisao || q.padraoResposta || q.fundamentacao || '').trim();
        const formattedKey = Array.isArray(q.pontoChaveRevisao) && chave ? `• ${chave}` : chave;

        return {
          id: q.id || uid(`qd_${idx}`),
          tipo: 'discursiva',
          topicoRef: q.topicoRef || defaultTrailTitle || 'Discursiva',
          enunciado: String(q.enunciado).trim(),
          opcoes: [],
          respostaCorreta: null,
          pontoChaveRevisao: formattedKey,
          fundamentacao: q.fundamentacao ? String(q.fundamentacao).trim() : formattedKey,
          dicaBanca: q.dicaBanca ? String(q.dicaBanca).trim() : ''
        };
      }

      if (!Array.isArray(q.opcoes) || q.opcoes.length < 2) {
        throw new Error(`Questão objetiva #${idx + 1} inválida: informe "opcoes" com ao menos 2 alternativas.`);
      }
      let ans = q.respostaCorreta;
      if (typeof ans === 'string') {
        const up = ans.trim().toUpperCase();
        ans = letterMap[up] !== undefined ? letterMap[up] : Number(up);
      }
      ans = Number(ans);
      if (Number.isNaN(ans) || ans < 0 || ans >= q.opcoes.length) {
        throw new Error(`Questão objetiva #${idx + 1}: "respostaCorreta" inválida.`);
      }
      return {
        id: q.id || uid(`q_${idx}`),
        tipo: 'multiple_choice',
        topicoRef: q.topicoRef || defaultTrailTitle || 'Objetiva',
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
    if (Array.isArray(parsed)) {
      parsed.forEach((entry) => {
        if (entry && typeof entry === 'object' && (Array.isArray(entry.questions) || Array.isArray(entry.questoesObjetivas) || Array.isArray(entry.questoesDiscursivas))) {
          const hint = entry.trilhaId || entry.trailId || entry.trilhaNumero || entry.numero || entry.title || '';
          const subList = [
            ...(Array.isArray(entry.questoesObjetivas) ? entry.questoesObjetivas.map((x) => ({ ...x, tipo: x.tipo || 'objetiva' })) : []),
            ...(Array.isArray(entry.questoesDiscursivas) ? entry.questoesDiscursivas.map((x) => ({ ...x, tipo: 'discursiva' })) : []),
            ...(Array.isArray(entry.questions) ? entry.questions : [])
          ];
          subList.forEach((q) => items.push({ q, hint }));
        } else {
          const hint = entry?.trilhaId || entry?.trailId || entry?.trilhaNumero || entry?.trilha || '';
          items.push({ q: entry, hint });
        }
      });
    } else if (parsed && typeof parsed === 'object') {
      const hint = parsed.trilhaId || parsed.trailId || parsed.trilhaNumero || parsed.numero || parsed.title || '';
      if (Array.isArray(parsed.questoesObjetivas)) {
        parsed.questoesObjetivas.forEach((q) => items.push({ q: { ...q, tipo: q.tipo || 'objetiva' }, hint: q.trilhaId || q.trailId || q.trilhaNumero || hint }));
      }
      if (Array.isArray(parsed.questoesDiscursivas)) {
        parsed.questoesDiscursivas.forEach((q) => items.push({ q: { ...q, tipo: 'discursiva' }, hint: q.trilhaId || q.trailId || q.trilhaNumero || hint }));
      }
      if (Array.isArray(parsed.questions)) {
        parsed.questions.forEach((q) => items.push({ q, hint: q.trilhaId || q.trailId || q.trilhaNumero || hint }));
      }
      if (Array.isArray(parsed.lote)) {
        parsed.lote.forEach((sub) => {
          this.extractQuestionsFromParsedPayload(sub).forEach((x) => items.push(x));
        });
      }
    }
    return items;
  },

  routeAndMergeBatchPayloads(entriesWithHints, defaultTrailId = '', appendMode = false) {
    const grouped = new Map();
    const unmatched = [];

    entriesWithHints.forEach(({ q, hint }) => {
      const targetTrail = this.resolveTrailFromHint(hint, defaultTrailId);
      if (!targetTrail) {
        unmatched.push(q);
        return;
      }
      if (!grouped.has(targetTrail.id)) grouped.set(targetTrail.id, { trail: targetTrail, rawQs: [] });
      grouped.get(targetTrail.id).rawQs.push(q);
    });

    const summary = [];
    grouped.forEach(({ trail, rawQs }) => {
      const normalized = this.normalizeQuestionList(rawQs, trail.title);
      const existing = appendMode ? [...(trail.questions || [])] : [];
      const seenKeys = new Set(existing.map((eq) => `${eq.tipo}|${String(eq.enunciado || '').trim().toLowerCase()}`));
      let addedCount = 0;

      normalized.forEach((nq) => {
        const key = `${nq.tipo}|${String(nq.enunciado || '').trim().toLowerCase()}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          existing.push(nq);
          addedCount++;
        }
      });

      trail.questions = existing;
      trail.origemIa = false;
      summary.push({
        trailId: trail.id,
        title: trail.title,
        importedCount: appendMode ? addedCount : normalized.length,
        totalInTrail: trail.questions.length
      });
    });

    return { summary, unmatchedCount: unmatched.length };
  },

  async handleBatchTrailJsonFiles(fileList, defaultTrailId = '') {
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.json'));
    if (!files.length) return;
    try {
      const allEntries = [];
      for (const file of files) {
        const txt = await file.text();
        const parsed = JSON.parse(txt);
        const extracted = this.extractQuestionsFromParsedPayload(parsed);
        extracted.forEach((item) => {
          allEntries.push({ q: item.q, hint: item.hint || file.name });
        });
      }
      if (!allEntries.length) throw new Error('Nenhuma questão encontrada nos arquivos selecionados.');

      const appendMode = document.querySelector('input[name="tq-mode"]:checked')?.value === 'append';
      const res = this.routeAndMergeBatchPayloads(allEntries, defaultTrailId, appendMode);
      if (!res.summary.length) throw new Error('Nenhuma trilha correspondente encontrada para rotear as questões.');

      this.batchSummary = res.summary;
      persistState(true, isAdminUser());
      Modal.close();
      const totalImported = res.summary.reduce((a, b) => a + b.importedCount, 0);
      showToast(`Importadas ${totalImported} questão(ões) em ${res.summary.length} trilha(s)!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro na importação em lote: ' + e.message, 'error');
    }
  },

  fillSampleTrailQuestionsJson() {
    const sample = {
      trilhaNumero: 1,
      questoesObjetivas: [
        {
          topicoRef: "Compreensão x Interpretação",
          enunciado: "De acordo com as regras de leitura para provas da banca IBAM, assinale a alternativa CORRETA:",
          opcoes: [
            "A compreensão textual exige localizar o que está explicitamente declarado no texto ou reescrito por paráfrase.",
            "A interpretação textual autoriza o candidato a utilizar opiniões pessoais mesmo contrariando o texto.",
            "A compreensão e a interpretação representam operações mentais idênticas para a banca IBAM.",
            "Na banca IBAM, respostas corretas dispensam qualquer âncora objetiva no texto-base."
          ],
          respostaCorreta: 0,
          fundamentacao: "Compreender é decodificar o que está explicitamente escrito na superfície do texto ou por meio de sinônimos (paráfrase).",
          dicaBanca: "Comandos como 'Segundo o texto' pedem compreensão; 'Infere-se' pede interpretação."
        }
      ],
      questoesDiscursivas: [
        {
          topicoRef: "Compreensão x Interpretação",
          enunciado: "Explique a diferença prática entre compreensão e interpretação textual na resolução de questões da banca IBAM.",
          pontoChaveRevisao: [
            "Compreensão: conteúdo explícito ou paráfrase fiel ao texto.",
            "Interpretação: inferência lógica ancorada no texto, sem extrapolar para opiniões externas."
          ],
          dicaBanca: "Nunca invente dados não autorizados pelo texto-base."
        }
      ]
    };
    const box = document.getElementById('tq-json-raw');
    if (box) box.value = JSON.stringify(sample, null, 2);
  },

  saveTrailQuestionsFromJson(trailId) {
    try {
      const raw = (document.getElementById('tq-json-raw')?.value || '').trim();
      if (!raw) throw new Error('Cole o JSON de questões ou selecione arquivo(s) .json.');
      const parsed = JSON.parse(raw);
      const entries = this.extractQuestionsFromParsedPayload(parsed);
      if (!entries.length) throw new Error('JSON sem questões reconhecíveis.');

      const mode = document.querySelector('input[name="tq-mode"]:checked')?.value || 'replace';
      const res = this.routeAndMergeBatchPayloads(entries, trailId, mode === 'append');
      if (!res.summary.length) throw new Error('Nenhuma trilha encontrada para vincular as questões.');

      this.batchSummary = res.summary;
      persistState(true, isAdminUser());
      Modal.close();
      const totalImported = res.summary.reduce((a, b) => a + b.importedCount, 0);
      showToast(`${totalImported} questão(ões) salva(s) em ${res.summary.length} trilha(s)!`, 'success');

      if (!document.getElementById('player-overlay').classList.contains('hidden') && Player.mode === 'read') {
        Player.renderRead();
      } else {
        this.render();
      }
    } catch (e) {
      showToast('Erro no JSON: ' + e.message, 'error');
    }
  },

  viewRevisoes() {
    const dueAll = SRSEngine.getDueQuestions(false);
    const duePrio = SRSEngine.getDueQuestions(true);
    const discs = getAllDisciplines(state.selectedRole || 'all');
    const filteredBank = questionBankCache.filter((q) => (this.bankFilterDisc === 'all' || q.disciplineId === this.bankFilterDisc) && (!this.bankOnlyPriority || isPriorityQuestion(q)));

    return `
      <div class="space-y-5 animate-fade-in">
        <div class="flex flex-wrap gap-1.5 bg-white dark:bg-slate-900 p-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 w-fit">
          <button type="button" onclick="App.revSubTab='simulados'; App.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold ${this.revSubTab === 'simulados' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">🏆 Simulados &amp; Cartão Bolhas</button>
          <button type="button" onclick="App.revSubTab='stats'; App.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold ${this.revSubTab === 'stats' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">📊 Desempenho por Matéria</button>
          <button type="button" onclick="App.revSubTab='due'; App.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold ${this.revSubTab === 'due' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">🔄 Revisões SRS (${dueAll.length})</button>
          <button type="button" onclick="App.revSubTab='bank'; App.render();" class="px-3.5 py-2 rounded-xl text-xs font-extrabold ${this.revSubTab === 'bank' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">📚 Banco (${questionBankCache.length})</button>
        </div>

        ${this.revSubTab === 'simulados' ? this.renderSimuladosSubTab() : ''}
        ${this.revSubTab === 'stats' ? this.renderStatsSubTab() : ''}

        ${this.revSubTab === 'due' ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div><h2 class="font-black text-lg">Fila SRS de Hoje (${todayISO(0)})</h2><p class="text-xs text-slate-500">Revisões espaçadas agendadas${isIntensiveMode() ? ' • Ritmo acelerado (Modo Intensivão)' : ''}.</p></div>
              <div class="flex gap-2">
                <button type="button" onclick="App.startSRS(true)" class="px-3.5 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-black ${duePrio.length ? '' : 'opacity-40'}" ${duePrio.length ? '' : 'disabled'}>⭐ Só Foco (${duePrio.length})</button>
                <button type="button" onclick="App.startSRS(false)" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black ${dueAll.length ? '' : 'opacity-40'}" ${dueAll.length ? '' : 'disabled'}>▶ Revisar Tudo (${dueAll.length})</button>
              </div>
            </div>
            ${dueAll.length === 0 ? '<p class="text-xs font-bold text-emerald-600 py-4">🎉 Nenhuma revisão vencida hoje!</p>' : dueAll.slice(0, 20).map((q) => `<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 text-xs font-bold">${escHtml(q.topicoRef)} — ${escHtml(q.enunciado.slice(0, 90))}...</div>`).join('')}
          </div>
        ` : ''}

        ${this.revSubTab === 'bank' ? `
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <select name="bank-filter-disc" onchange="App.bankFilterDisc=this.value; App.render();" class="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">
                <option value="all">Todas as Matérias</option>
                ${discs.map((d) => `<option value="${d.id}" ${this.bankFilterDisc === d.id ? 'selected' : ''}>${escHtml(d.short)}</option>`).join('')}
              </select>
              <button type="button" onclick="App.startSimulado()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black">🎯 Treino Rápido (10q)</button>
            </div>
            <div class="space-y-2 max-h-96 overflow-y-auto">
              ${filteredBank.slice(0, 30).map((q) => `<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs"><p class="font-black text-indigo-600">${escHtml(getDiscipline(q.disciplineId).short)}</p><p class="font-semibold">${escHtml(q.enunciado)}</p></div>`).join('')}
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

        <div class="responsive-grid-2 grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3 shadow-sm flex flex-col justify-between">
            <div class="space-y-2">
              <div class="flex items-center justify-between">
                <span class="px-2.5 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-black">🏢 AGENTE_ADMINISTRATIVO</span>
                <span class="text-xs font-extrabold text-slate-400">30q • 100 pontos</span>
              </div>
              <h3 class="font-black text-base">Simulado Oficial IBAM — Ag. Administrativo</h3>
              <ul class="text-xs text-slate-500 space-y-1">
                <li>• <strong>05q</strong> Língua Portuguesa (peso 2 = <strong>10 pts</strong>)</li>
                <li>• <strong>05q</strong> Matemática (peso 2 = <strong>10 pts</strong>)</li>
                <li>• <strong>05q</strong> Informática (peso 4 = <strong>20 pts</strong>)</li>
                <li>• <strong>15q</strong> Conhecimentos Específicos (peso 4 = <strong>60 pts</strong>)</li>
              </ul>
            </div>
            <div class="flex flex-wrap gap-2 pt-1">
              <button type="button" onclick="App.launchFullExamFromBank('ag_adm', false)" class="flex-1 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow">▶ Prova Online (30q)</button>
              <button type="button" onclick="App.launchFullExamFromBank('ag_adm', true)" class="px-3.5 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-xs font-black">🔘 Bolhas</button>
            </div>
          </div>

          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3 shadow-sm flex flex-col justify-between">
            <div class="space-y-2">
              <div class="flex items-center justify-between">
                <span class="px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-black">🦟 AGENTE_COMBATE_ENDEMIAS</span>
                <span class="text-xs font-extrabold text-slate-400">40q • 100 pontos</span>
              </div>
              <h3 class="font-black text-base">Simulado Oficial IBAM — Endemias (ACE)</h3>
              <ul class="text-xs text-slate-500 space-y-1">
                <li>• <strong>10q</strong> Língua Portuguesa (peso 2 = <strong>20 pts</strong>)</li>
                <li>• <strong>05q</strong> Matemática (peso 2 = <strong>10 pts</strong>)</li>
                <li>• <strong>05q</strong> Saúde Pública e SUS (peso 2 = <strong>10 pts</strong>)</li>
                <li>• <strong>20q</strong> Conhecimentos Específicos (peso 3 = <strong>60 pts</strong>)</li>
              </ul>
            </div>
            <div class="flex flex-wrap gap-2 pt-1">
              <button type="button" onclick="App.launchFullExamFromBank('ace', false)" class="flex-1 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow">▶ Prova Online (40q)</button>
              <button type="button" onclick="App.launchFullExamFromBank('ace', true)" class="px-3.5 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-xs font-black">🔘 Bolhas</button>
            </div>
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="font-black text-sm">📦 Cadernos &amp; Cartões-Resposta Salvos (${customExams.length})</h3>
            <button type="button" onclick="Player.openQuickKeyModal()" class="px-3 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold">+ Colar Gabarito Avulso</button>
          </div>
          ${customExams.length === 0 ? '<p class="text-xs text-slate-400">Nenhum simulado ou cartão-resposta avulso salvo ainda.</p>' : `
            <div class="space-y-2">
              ${customExams.map((ex) => {
                const cargoBadge = ex.roleCode === 'AGENTE_ADMINISTRATIVO'
                  ? 'AGENTE_ADMINISTRATIVO'
                  : ex.roleCode === 'AGENTE_COMBATE_ENDEMIAS'
                    ? 'AGENTE_COMBATE_ENDEMIAS'
                    : (ex.roleId === 'ace' ? 'AGENTE_COMBATE_ENDEMIAS' : ex.roleId === 'ag_adm' ? 'AGENTE_ADMINISTRATIVO' : 'GERAL');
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

  launchFullExamFromBank(roleId, openAsBubbles = false) {
    const exam = IBAMTheoryEngine.buildFullExamFromBank(roleId);
    if (!exam || exam.questions.length === 0) { showToast('Importe questões (JSON) nas trilhas ou cadastre um simulado antes de iniciar.', 'warn'); return; }
    if (openAsBubbles) Player.openBubbleSheet(exam, false);
    else Player.openFullExam(exam);
  },

  renderStatsSubTab() {
    const discs = getAllDisciplines(state.selectedRole || 'all');
    let totalAnswered = 0, totalCorrect = 0;
    const rows = discs.map((d) => {
      const st = state.discStats?.[d.id] || { answered: 0, correct: 0 };
      totalAnswered += st.answered; totalCorrect += st.correct;
      return { d, st, acc: st.answered > 0 ? Math.round((st.correct / st.answered) * 100) : 0 };
    });
    const globalAcc = totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 100) : 0;

    return `
      <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
        <div class="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
          <div><h2 class="font-black text-lg">📊 Desempenho por Matéria</h2><p class="text-xs text-slate-500">Aproveitamento geral: <strong>${globalAcc}%</strong> (${totalCorrect}/${totalAnswered})</p></div>
        </div>
        <div class="space-y-3">
          ${rows.map(({ d, st, acc }) => `
            <div class="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 space-y-1.5 text-xs">
              <div class="flex justify-between font-black"><span>${d.icon} ${escHtml(d.short)}</span><span>${st.answered > 0 ? `${st.correct}/${st.answered} (${acc}%)` : 'Sem dados'}</span></div>
              <div class="h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden"><div class="h-full ${acc >= 50 ? 'bg-emerald-500' : 'bg-rose-500'}" style="width:${st.answered > 0 ? acc : 0}%"></div></div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  },

  startSRS(onlyPriority) { Player.openQueue('srs', SRSEngine.getDueQuestions(onlyPriority), '🔄 Revisões SRS'); },
  startSimulado() {
    const pool = questionBankCache.filter((q) => (this.bankFilterDisc === 'all' || q.disciplineId === this.bankFilterDisc) && (!this.bankOnlyPriority || isPriorityQuestion(q))).sort(() => Math.random() - 0.5).slice(0, 10);
    Player.openQueue('simulado', pool, '🎯 Treino Rápido');
  },

  viewImportar() {
    const discs = getAllDisciplines(state.selectedRole || 'all');
    const draft = this.importDraft;
    const summary = this.batchSummary;

    return `
      <div class="space-y-5 animate-fade-in">
        ${summary && summary.length ? `
          <div class="bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-800 rounded-3xl p-4 space-y-2 text-xs">
            <div class="flex items-center justify-between">
              <p class="font-black text-emerald-800 dark:text-emerald-200">✅ Resumo da Importação de Questões por Trilha</p>
              <button type="button" onclick="App.batchSummary=null; App.render();" class="text-[11px] font-bold underline">Fechar</button>
            </div>
            <div class="space-y-1">
              ${summary.map((s) => `<p class="font-bold">• ${escHtml(s.title)}: <strong>+${s.importedCount}</strong> importada(s) (total: ${s.totalInTrail})</p>`).join('')}
            </div>
          </div>
        ` : ''}

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-emerald-200 dark:border-emerald-800/70 p-5 space-y-3 shadow-sm">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 class="font-black text-base">📦 Importar Questões JSON em Lote (Trilhas 1 a 63)</h2>
              <p class="text-xs text-slate-500">Selecione múltiplos arquivos (ex.: <code>trilha_01.json</code> ... <code>trilha_63.json</code>) ou cole um lote/array com <code>trilhaId</code>/<code>trilhaNumero</code>, objetivas e discursivas.</p>
            </div>
            <label class="px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer shadow">
              📂 Escolher Múltiplos .JSON
              <input type="file" accept=".json" multiple class="hidden" onchange="App.handleBatchTrailJsonFiles(this.files, '')" />
            </label>
          </div>
          <textarea id="batch-trails-json-raw" name="batch-trails-json-raw" rows="4" placeholder='[{"trilhaNumero":1,"questoesObjetivas":[...],"questoesDiscursivas":[...]}]' class="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label class="flex items-center gap-1.5 text-xs font-bold cursor-pointer">
              <input id="batch-json-append" type="checkbox" checked class="accent-emerald-600" />
              <span>Mesclar e deduplicar com questões já existentes na trilha</span>
            </label>
            <button type="button" onclick="App.runBatchTextareaImport()" class="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-black">🚀 Processar Lote JSON</button>
          </div>
        </div>

        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <h2 class="font-black text-lg">📥 Importar Apostila Teórica (.docx ou texto)</h2>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <select name="import-dest-disc" onchange="App.importDestDisc=this.value" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
              ${discs.map((d) => `<option value="${d.id}" ${this.importDestDisc === d.id ? 'selected' : ''}>${escHtml(d.name)}</option>`).join('')}
            </select>
            <label class="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold cursor-pointer">
              <input id="import-split-large" name="import-split-large" type="checkbox" ${this.importSplitLarge ? 'checked' : ''} onchange="App.importSplitLarge=this.checked" class="accent-indigo-600" />
              <span>Dividir tópicos muito extensos em partes (padrão: desligado = 1 trilha por tópico)</span>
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
          <div class="bg-white dark:bg-slate-900 rounded-3xl border border-indigo-200 p-5 space-y-3">
            <div class="flex flex-wrap justify-between items-center gap-2">
              <p class="text-xs font-black text-emerald-600">✅ ${draft.trails.length} trilha(s) • ${draft.mappedSubtopics} unidade(s) extraídas</p>
              <button type="button" onclick="App.commitImport()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black">📖 Salvar Trilhas (Teoria)</button>
            </div>
            <div id="import-progress" class="hidden text-xs font-extrabold text-indigo-600"></div>
            <div class="space-y-2 max-h-72 overflow-y-auto">
              ${draft.trails.map((t, i) => `
                <label class="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 cursor-pointer">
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
      </div>
    `;
  },

  runBatchTextareaImport() {
    try {
      const raw = (document.getElementById('batch-trails-json-raw')?.value || '').trim();
      if (!raw) throw new Error('Cole um JSON em lote primeiro.');
      const parsed = JSON.parse(raw);
      const entries = this.extractQuestionsFromParsedPayload(parsed);
      if (!entries.length) throw new Error('Nenhuma questão encontrada no JSON.');
      const appendMode = !!document.getElementById('batch-json-append')?.checked;
      const res = this.routeAndMergeBatchPayloads(entries, '', appendMode);
      if (!res.summary.length) throw new Error('Nenhuma trilha (1–63) encontrada para rotear as questões.');
      this.batchSummary = res.summary;
      persistState(true, isAdminUser());
      const totalImported = res.summary.reduce((a, b) => a + b.importedCount, 0);
      showToast(`Lote processado: ${totalImported} questão(ões) em ${res.summary.length} trilha(s)!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro no lote JSON: ' + e.message, 'error');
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
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith('.docx'));
    if (!files.length) { showToast('Selecione ao menos um arquivo .docx válido.', 'error'); return; }

    const combinedTrails = [];
    let totalSubtopics = 0;

    for (const file of files) {
      const buf = await file.arrayBuffer();
      const res = await mammoth.convertToHtml({ arrayBuffer: buf });
      const parsed = ApostilaParser.parse(res.value || '', this.importDestDisc, this.importSplitLarge, true);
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
    const txt = (document.getElementById('manual-theory-text')?.value || '').trim();
    if (txt) { this.importDraft = ApostilaParser.parse(txt, this.importDestDisc, this.importSplitLarge, false); this.render(); }
  },

  async commitImport() {
    if (!this.importDraft) return;
    const chosen = this.importDraft.trails.filter((t) => t.selected);
    const progEl = document.getElementById('import-progress');
    if (progEl) progEl.classList.remove('hidden');

    for (let i = 0; i < chosen.length; i++) {
      const t = { ...chosen[i] }; delete t.selected;
      if (progEl) progEl.textContent = `⏳ Salvando trilha ${i + 1} de ${chosen.length}: ${t.title}...`;
      t.questions = [];
      state.trails.push(t);
    }
    this.importDraft = null;
    persistState(true, isAdminUser());
    showToast(`${chosen.length} trilha(s) adicionada(s)!`, 'success');
    this.selectedDiscId = this.importDestDisc;
    this.setTab('trilhas');
  },

  confirmDeleteTrail(trailId) {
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
    const target = state.trails.find((t) => t.id === trailId);
    if (target && Array.isArray(target.questions)) {
      const qIds = new Set(target.questions.map((q) => q.id));
      state.errors = (state.errors || []).filter((id) => !qIds.has(id));
      qIds.forEach((qid) => delete state.srs[qid]);
    }
    state.trails = state.trails.filter((t) => t.id !== trailId);
    delete state.progress[trailId];
    persistState(true, isAdminUser());
    showToast('Trilha excluída.', 'info');
    if (!document.getElementById('player-overlay').classList.contains('hidden')) Player.close();
    else this.render();
  },

  confirmDeleteSection(trailId, secIndex) {
    const t = state.trails.find((x) => x.id === trailId);
    if (!t || !Array.isArray(t.sections)) return;
    if (t.sections.length <= 1) {
      showToast('Esta é a única unidade da trilha. Use "🗑️ Trilha" para excluir a trilha inteira.', 'warn');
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
    const t = state.trails.find((x) => x.id === trailId);
    if (!t || !Array.isArray(t.sections) || t.sections.length <= 1) return;
    t.sections.splice(secIndex, 1);
    const totalWords = t.sections.reduce((acc, s) => acc + (s.rawText || '').split(/\s+/).length, 0);
    t.subtitle = `${t.sections.length === 1 ? '1 unidade' : t.sections.length + ' unidades'} • ~${totalWords} palavras`;
    t.readingMin = Math.min(25, Math.max(5, Math.ceil(totalWords / 170)));
    persistState(true, isAdminUser());
    showToast('Unidade removida.', 'info');
    if (!document.getElementById('player-overlay').classList.contains('hidden') && Player.mode === 'read') Player.renderRead();
    else this.render();
  },

  confirmDeleteAllTrailsInDisc(discId) {
    const d = getDiscipline(discId);
    const list = state.trails.filter((t) => t.disciplineId === discId);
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
          <button type="button" onclick="App.deleteAllTrailsInDisc('${discId}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Confirmar Exclusão</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  deleteAllTrailsInDisc(discId) {
    const toRemove = state.trails.filter((t) => t.disciplineId === discId);
    if (!toRemove.length) return;
    const qIds = new Set();
    toRemove.forEach((t) => {
      delete state.progress[t.id];
      (t.questions || []).forEach((q) => qIds.add(q.id));
    });
    state.errors = (state.errors || []).filter((id) => !qIds.has(id));
    qIds.forEach((qid) => delete state.srs[qid]);
    state.trails = state.trails.filter((t) => t.disciplineId !== discId);
    persistState(true, isAdminUser());
    showToast(`${toRemove.length} trilha(s) removida(s).`, 'info');
    this.render();
  },

  confirmDeleteDiscipline(discId) {
    const d = getDiscipline(discId);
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
          <button type="button" onclick="App.deleteCustomDiscipline('${discId}'); Modal.close();" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Excluir Matéria</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  deleteCustomDiscipline(id) {
    this.deleteAllTrailsInDisc(id);
    state.customDisciplines = (state.customDisciplines || []).filter((d) => d.id !== id);
    if (this.selectedDiscId === id) this.selectedDiscId = null;
    persistState(true, isAdminUser());
    showToast('Matéria removida.', 'info');
    this.render();
  },

  exportDisciplineTrailsJson(discId) {
    const d = getDiscipline(discId);
    const list = state.trails.filter((t) => t.disciplineId === discId).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!list.length) { showToast('Não há trilhas nesta matéria para exportar.', 'warn'); return; }
    const slug = (d.short || discId).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const payload = {
      discipline: { id: d.id, short: d.short, name: d.name, roles: d.roles || ['ag_adm', 'ace'] },
      exportedAt: new Date().toISOString(),
      totalTrails: list.length,
      trails: list
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `trilhapg_${slug || discId}_${todayISO(0)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast(`${list.length} trilha(s) de "${d.short}" exportadas em JSON!`, 'success');
  },

  viewGerenciador() {
    if (!isAdminUser()) return '';
    const customExams = state.customExams || [];
    return `
      <div class="space-y-4 animate-fade-in">
        <div class="bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 rounded-3xl p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="font-black text-lg">👑 Publicação Oficial Compartilhada ${state.hasUnpublishedChanges ? '• <span class="underline">Alterações Pendentes</span>' : ''}</h2>
            <p class="text-xs font-semibold">Envia suas ${state.trails.length} trilha(s) e ${customExams.length} simulado(s) para todos os usuários logados.</p>
          </div>
          <button type="button" onclick="CloudSync.publishGlobalCatalog()" class="px-5 py-3 rounded-2xl bg-slate-950 text-white text-xs font-black">📢 Publicar para Todos</button>
        </div>
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
          <div class="flex flex-wrap gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl w-fit">
            <button type="button" onclick="App.mgrSubTab='json_trails'; App.render();" class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${this.mgrSubTab === 'json_trails' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">📦 Trilhas JSON</button>
            <button type="button" onclick="App.mgrSubTab='json_exams'; App.render();" class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${this.mgrSubTab === 'json_exams' ? 'bg-indigo-600 text-white' : 'text-slate-500'}">🏆 Simulados JSON por Cargo (${customExams.length})</button>
          </div>
          ${this.mgrSubTab === 'json_trails' ? `
            <div class="space-y-3">
              <textarea id="mgr-trails-json" name="mgr-trails-json" rows="7" placeholder="Cole o JSON de trilhas exportado da matéria ou avulso..." class="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-800 text-xs font-mono"></textarea>
              <button type="button" onclick="App.importTrailsFromJson()" class="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-black">✅ Importar / Atualizar Trilhas JSON</button>
            </div>
          ` : `
            <div class="space-y-3">
              <div>
                <label for="mgr-exam-cargo" class="block text-xs font-black mb-1">Cargo Vinculado ao Simulado:</label>
                <select id="mgr-exam-cargo" name="mgr-exam-cargo" onchange="App.examImportRoleCode=this.value" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold">
                  <option value="AGENTE_ADMINISTRATIVO" ${this.examImportRoleCode === 'AGENTE_ADMINISTRATIVO' ? 'selected' : ''}>🏢 AGENTE_ADMINISTRATIVO</option>
                  <option value="AGENTE_COMBATE_ENDEMIAS" ${this.examImportRoleCode === 'AGENTE_COMBATE_ENDEMIAS' ? 'selected' : ''}>🦟 AGENTE_COMBATE_ENDEMIAS</option>
                </select>
              </div>
              <textarea id="mgr-exams-json" name="mgr-exams-json" rows="7" placeholder='{"title":"Simulado IBAM","durationMin":180,"questions":[{"disciplineId":"portugues","weight":2,"enunciado":"...","opcoes":["A","B","C","D"],"respostaCorreta":0,"fundamentacao":"..."}]}' class="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-mono"></textarea>
              <button type="button" onclick="App.importExamFromJson()" class="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-black">🏆 Salvar Simulado JSON</button>
            </div>
          `}
        </div>
      </div>
    `;
  },

  importTrailsFromJson() {
    if (!isAdminUser()) return;
    try {
      const parsed = JSON.parse(document.getElementById('mgr-trails-json').value.trim());
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.trails) ? parsed.trails : [parsed]);
      list.forEach((item) => {
        if (!item.title || !Array.isArray(item.sections)) throw new Error('JSON inválido para trilha.');
        const cleanTrail = {
          id: item.id || uid('tr_json'),
          disciplineId: item.disciplineId || this.importDestDisc || 'portugues',
          order: item.order || state.trails.length + 1,
          breadcrumb: item.breadcrumb || 'MÓDULO IMPORTADO',
          title: item.title,
          subtitle: item.subtitle || `${item.sections.length} unidade(s)`,
          readingMin: item.readingMin || 6,
          origemIa: false,
          isHighPriority: !!item.isHighPriority,
          sections: item.sections,
          questions: item.questions || []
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
    if (!isAdminUser()) { showToast('🔒 Apenas o Administrador pode importar simulados oficiais.', 'error'); return; }
    try {
      const rawTxt = (document.getElementById('mgr-exams-json')?.value || '').trim();
      if (!rawTxt) throw new Error('Cole o JSON do simulado.');
      const parsed = JSON.parse(rawTxt);
      const selRoleCode = normalizeRoleCode(document.getElementById('mgr-exam-cargo')?.value || this.examImportRoleCode);

      (Array.isArray(parsed) ? parsed : [parsed]).forEach((ex) => {
        const explicitRole = normalizeRoleCode(ex.cargo || ex.roleCode || ex.roleId || selRoleCode);
        const roleId = explicitRole === 'ace' ? 'ace' : 'ag_adm';
        const roleCode = explicitRole === 'ace' ? 'AGENTE_COMBATE_ENDEMIAS' : 'AGENTE_ADMINISTRATIVO';
        state.customExams.unshift({
          id: ex.id || uid('exam_json'),
          roleId,
          roleCode,
          title: ex.title || `Simulado JSON — ${roleCode}`,
          durationMin: Number(ex.durationMin) || (roleId === 'ace' ? 210 : 180),
          questions: (ex.questions || []).map((q, i) => ({
            id: q.id || uid(`q_${i}`),
            tipo: 'multiple_choice',
            disciplineId: q.disciplineId || (roleId === 'ace' ? 'ace_especifico' : 'adm_publica'),
            weight: Number(q.weight) || 2,
            topicoRef: q.topicoRef || `Q${i + 1}`,
            enunciado: q.enunciado,
            opcoes: q.opcoes || [],
            respostaCorreta: Number(q.respostaCorreta) || 0,
            fundamentacao: q.fundamentacao || '',
            dicaBanca: q.dicaBanca || ''
          }))
        });
      });
      persistState(true, true);
      showToast('Simulado salvo por cargo!', 'success');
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
    Modal.open(`
      <div class="space-y-3">
        <h3 class="font-black text-base">➕ Nova Matéria</h3>
        <input id="nd-short" name="nd-short" placeholder="Nome curto" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-bold" />
        <input id="nd-name" name="nd-name" placeholder="Descrição" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs" />
        <button type="button" onclick="App.saveNewDiscipline()" class="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-extrabold">Salvar</button>
      </div>
    `);
  },
  saveNewDiscipline() {
    const short = (document.getElementById('nd-short')?.value || '').trim();
    if (!short) return;
    const id = uid('disc');
    state.customDisciplines.push({ id, short, name: document.getElementById('nd-name')?.value || short, icon: '📘', bucket: 'base_40', roles: ['ag_adm', 'ace'] });
    this.importDestDisc = id; persistState(true, isAdminUser()); Modal.close(); this.render();
  },

  viewErros() {
    const errQs = questionBankCache.filter((q) => (state.errors || []).includes(q.id));
    return `
      <div class="space-y-4 animate-fade-in">
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 flex items-center justify-between">
          <h2 class="font-black text-lg">📕 Caderno de Erros (${errQs.length})</h2>
          <button type="button" onclick="Player.openQueue('errors', questionBankCache.filter(q => state.errors.includes(q.id)), '📕 Treino de Erros')" class="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-black" ${errQs.length ? '' : 'disabled'}>▶ Treinar Erros</button>
        </div>
        ${errQs.map((q) => `<div class="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 p-4 text-xs"><p class="font-bold">${escHtml(q.enunciado)}</p></div>`).join('')}
      </div>
    `;
  },

  viewAjustes() {
    const intensive = isIntensiveMode();
    return `
      <div class="space-y-4 animate-fade-in">
        <div class="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="font-black text-sm">🔥 Modo Intensivão (Reta Final até 21/02/2027)</h3>
            <p class="text-xs text-slate-500">Prioriza 80/20 e lei seca, eleva meta diária (${getDailyTargetQuestions()} questões) e acelera o SRS sem apagar histórico ou marcações.</p>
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
            <label class="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-extrabold cursor-pointer">
              ⬆️ Restaurar Backup
              <input name="restore-backup-file" type="file" accept=".json" class="hidden" onchange="App.importBackup(this.files[0])" />
            </label>
            <button type="button" onclick="AuthUI.logout()" class="px-3.5 py-2 rounded-xl bg-rose-600 text-white text-xs font-extrabold">🔒 Sair</button>
          </div>
        </div>

        <div class="bg-rose-50 dark:bg-rose-950/20 rounded-3xl border border-rose-200 dark:border-rose-900 p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="font-black text-sm text-rose-700 dark:text-rose-400">⚠️ Zona de Perigo</h3>
            <p class="text-xs text-rose-600/80 dark:text-rose-300/80">Apaga trilhas, progresso, SRS, erros e simulados deste dispositivo e da nuvem.</p>
          </div>
          <button type="button" onclick="App.openWipeModal()" class="px-4 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">🗑️ Limpar Tudo</button>
        </div>
      </div>
    `;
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
    a.download = `trilhapg_ibam_backup_${todayISO(0)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Backup exportado!', 'success');
  },

  async importBackup(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.trails)) throw new Error('Arquivo de backup inválido.');
      state = { ...createEmptyState(), ...data };
      persistState(true, false);
      showToast(`Backup restaurado (${state.trails.length} trilhas)!`, 'success');
      this.render();
    } catch (e) {
      showToast('Erro ao restaurar backup: ' + e.message, 'error');
    }
  },

  openWipeModal() {
    Modal.open(`
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <h3 class="font-black text-lg text-rose-600">🗑️ Limpar Tudo</h3>
          <button type="button" onclick="Modal.close()" class="text-slate-400 font-bold">✕</button>
        </div>
        <p class="text-xs text-slate-500">Esta ação apaga trilhas, progresso, SRS, erros e simulados no dispositivo e na nuvem. Digite <strong>ZERAR</strong> para confirmar:</p>
        <input id="wipe-confirm-input" name="wipe-confirm-input" placeholder="Digite ZERAR" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-rose-300 text-xs font-black uppercase" />
        <div class="flex gap-2">
          <button type="button" onclick="App.executeWipe()" class="flex-1 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-black">Confirmar Limpeza</button>
          <button type="button" onclick="Modal.close()" class="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
        </div>
      </div>
    `);
  },

  async executeWipe() {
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
    showToast('Dados zerados com sucesso!', 'success');
    this.render();
  }
};

window.addEventListener('DOMContentLoaded', () => App.init());