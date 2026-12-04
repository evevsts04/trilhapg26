// =========================================================================
// 5. GABARITO AVULSO & EXPORTAÇÃO DE SIMULADOS (JSON / IMPRESSÃO)
// =========================================================================
const IBAMTheoryEngine = {
  parseExternalAnswerKey(rawText, optionsCount = 4, customTitle = '', durationMin = 0) {
    const validLetters = optionsCount === 5 ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];
    const cleaned = String(rawText || '').toUpperCase().trim();
    if (!cleaned) throw new Error('Cole o gabarito oficial primeiro.');

    const entries = [];
    const pairRx = /(\d{1,3})\s*[-–—.:)\/]?\s*([A-EX*])\b/g;
    let m;
    const mapByNum = new Map();
    while ((m = pairRx.exec(cleaned)) !== null) {
      const qNum = Number(m[1]);
      const letter = m[2];
      if (qNum >= 1 && qNum <= 200) {
        if (letter === 'X' || letter === '*') mapByNum.set(qNum, { num: qNum, letter: 'ANULADA', idx: -1, annulled: true });
        else if (validLetters.includes(letter)) mapByNum.set(qNum, { num: qNum, letter, idx: validLetters.indexOf(letter), annulled: false });
      }
    }

    if (mapByNum.size > 0) {
      const maxNum = Math.max(...mapByNum.keys());
      for (let i = 1; i <= maxNum; i++) {
        entries.push(mapByNum.get(i) || { num: i, letter: 'ANULADA', idx: -1, annulled: true });
      }
    } else {
      const lettersOnly = cleaned.replace(/[^A-EX*]/g, '').split('');
      lettersOnly.forEach((ch, idx) => {
        if (ch === 'X' || ch === '*') entries.push({ num: idx + 1, letter: 'ANULADA', idx: -1, annulled: true });
        else if (validLetters.includes(ch)) entries.push({ num: idx + 1, letter: ch, idx: validLetters.indexOf(ch), annulled: false });
      });
    }

    if (!entries.length) throw new Error(`Nenhuma alternativa válida (${validLetters.join(', ')}) encontrada no texto.`);

    const optLabels = validLetters.map((l) => `Alternativa ${l}`);
    const questions = entries.map((item) => ({
      id: uid(`ext_q_${item.num}`),
      tipo: 'multiple_choice',
      cargo: ['ag_adm', 'ace'],
      disciplinaId: '',
      disciplineId: '',
      assunto: 'Prova Externa',
      dificuldade: 'medio',
      weight: 1,
      examBlock: 'Prova Externa',
      topicoRef: `Questão ${String(item.num).padStart(2, '0')}`,
      enunciado: `Questão ${String(item.num).padStart(2, '0')} do Caderno de Prova Impresso / Externo`,
      opcoes: optLabels,
      respostaCorreta: item.idx,
      annulled: item.annulled,
      fundamentacao: item.annulled ? 'Questão anulada no gabarito oficial.' : `Gabarito Oficial: Letra ${item.letter}`,
      dicaBanca: ''
    }));

    return {
      id: uid('quick_key'),
      roleId: 'all',
      roleCode: 'GERAL',
      isQuickKeyOnly: true,
      optionsCount,
      title: customTitle.trim() || `Cartão-Resposta Avulso (${questions.length} questões • ${optionsCount} alt.)`,
      durationMin: Number(durationMin) || 0,
      questions
    };
  }
};

const ExamExporter = {
  downloadJson(examObj) {
    if (!examObj) return;
    const slug = (examObj.title || 'trilhapg_simulado')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    const blob = new Blob([JSON.stringify(examObj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${slug || 'trilhapg_simulado'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Simulado exportado em JSON!', 'success');
  },

  printBooklet(examObj) {
    if (!examObj || !Array.isArray(examObj.questions) || !examObj.questions.length) {
      showToast('Simulado vazio para impressão.', 'warn');
      return;
    }
    const win = window.open('', '_blank');
    if (!win) {
      showToast('Libere pop-ups no navegador.', 'warn');
      return;
    }

    const totalQ = examObj.questions.length;
    const totalPts = examObj.questions.reduce((acc, q) => acc + (Number(q.weight) || 1), 0);
    const questionsHtml = examObj.questions.map((q, idx) => {
      const dId = q.disciplinaId || q.disciplineId || '';
      const discLabel = dId ? getDiscipline(dId).short : (q.assunto || q.topicoRef || 'Geral');
      return `
        <div class="q-item">
          <div class="q-head">QUESTÃO ${String(idx + 1).padStart(2, '0')} — ${escHtml(discLabel)}${q.weight ? ` • Peso ${q.weight}` : ''}</div>
          <div class="q-enun">${escHtml(q.enunciado)}</div>
          <div class="q-opts">
            ${(q.opcoes || []).map((opt, oi) => `<div><strong>(${String.fromCharCode(65 + oi)})</strong> ${escHtml(opt)}</div>`).join('')}
          </div>
        </div>
      `;
    }).join('');

    const half = Math.ceil(totalQ / 2);
    const renderBubbleColumn = (startIdx, endIdx) => {
      let rows = '';
      for (let i = startIdx; i < endIdx; i++) {
        rows += `<tr><td class="q-num">${String(i + 1).padStart(2, '0')}</td><td><span class="bubble">A</span></td><td><span class="bubble">B</span></td><td><span class="bubble">C</span></td><td><span class="bubble">D</span></td></tr>`;
      }
      return `<table class="bubble-table"><thead><tr><th>Questão</th><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead><tbody>${rows}</tbody></table>`;
    };

    const gabaritoHtml = examObj.questions.map((q, idx) => {
      const letter = q.annulled ? 'ANULADA' : String.fromCharCode(65 + Number(q.respostaCorreta));
      return `<div class="gab-item"><strong>Q${String(idx + 1).padStart(2, '0')}: (${letter})</strong>${q.fundamentacao ? ` — <span>${escHtml(q.fundamentacao)}</span>` : ''}</div>`;
    }).join('');

    win.document.write(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8" /><title>${escHtml(examObj.title)}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 20px; font-size: 11pt; line-height: 1.45; }
    .header { border: 2px solid #111; padding: 12px 16px; margin-bottom: 18px; }
    .header h1 { margin: 0 0 4px 0; font-size: 13.5pt; text-transform: uppercase; }
    .header p { margin: 2px 0; font-size: 9.5pt; color: #333; }
    .cols { column-count: 2; column-gap: 24px; column-rule: 1px solid #ccc; }
    .q-item { break-inside: avoid; margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px dashed #ddd; }
    .q-head { font-weight: bold; font-size: 8.8pt; background: #f1f5f9; padding: 3px 6px; margin-bottom: 5px; text-transform: uppercase; }
    .q-enun { font-weight: 600; margin-bottom: 6px; text-align: justify; }
    .q-opts div { margin-bottom: 3px; padding-left: 6px; }
    .page-break { page-break-before: always; margin-top: 24px; }
    .sheet-box { border: 2px solid #111; padding: 16px; border-radius: 6px; }
    .sheet-title { text-align: center; font-size: 13pt; font-weight: bold; text-transform: uppercase; margin: 0 0 6px 0; }
    .sheet-sub { text-align: center; font-size: 9pt; color: #444; margin: 0 0 14px 0; }
    .sheet-fields { border: 1px solid #999; padding: 10px; margin-bottom: 14px; font-size: 9.5pt; }
    .sheet-fields div { margin-bottom: 8px; }
    .bubble-grid { display: flex; gap: 24px; justify-content: center; }
    .bubble-table { border-collapse: collapse; width: 48%; }
    .bubble-table th, .bubble-table td { border: 1px solid #bbb; padding: 5px 8px; text-align: center; }
    .bubble-table th { background: #f1f5f9; font-size: 9pt; }
    .q-num { font-weight: bold; font-size: 9.5pt; background: #f8fafc; width: 54px; }
    .bubble { display: inline-block; width: 20px; height: 20px; line-height: 20px; border: 1.8px solid #111; border-radius: 50%; font-size: 8.5pt; font-weight: bold; }
    .gab-item { font-size: 9.5pt; margin-bottom: 6px; }
    @media print { .no-print { display: none; } body { margin: 12mm; } }
  </style></head><body>
  <div class="no-print" style="margin-bottom:14px; padding:10px; background:#eef2ff; border:1px solid #c7d2fe; border-radius:8px; display:flex; justify-content:space-between; align-items:center;">
    <span style="font-size:12px; font-weight:bold; color:#1e3a8a;">Caderno de Prova + Folha de Gabarito com Bolhas prontos.</span>
    <button onclick="window.print()" style="padding:8px 16px; background:#4f46e5; color:#fff; border:none; border-radius:6px; font-weight:bold; cursor:pointer;">🖨️ Imprimir / Salvar PDF</button>
  </div>
  <div class="header"><h1>${escHtml(examObj.title)}</h1><p><strong>Total:</strong> ${totalQ} questões • <strong>Pontuação Máxima:</strong> ${totalPts} pontos</p></div>
  <div class="cols">${questionsHtml}</div>
  <div class="page-break"><div class="sheet-box"><h2 class="sheet-title">Folha Oficial de Respostas — Cartão de Bolhas</h2><p class="sheet-sub">${escHtml(examObj.title)}</p><div class="sheet-fields"><div><strong>Nome:</strong> ______________________________________________________</div><div style="margin-bottom:0;"><strong>Data:</strong> ____/____/20____ &nbsp;&nbsp; <strong>Assinatura:</strong> ______________________________</div></div><div class="bubble-grid">${renderBubbleColumn(0, half)}${totalQ > 1 ? renderBubbleColumn(half, totalQ) : ''}</div></div></div>
  <div class="page-break"><h2 style="font-size:13pt; margin-bottom:10px; border-bottom:2px solid #111; padding-bottom:6px;">GABARITO OFICIAL &amp; FUNDAMENTAÇÃO</h2>${gabaritoHtml}</div>
</body></html>`);
    win.document.close();
  }
};

// =========================================================================
// 6. PARSER SEMÂNTICO DE APOSTILAS (.DOCX / TEXTO), LEI SECA & QUADROS
// =========================================================================
const ApostilaParser = {
  // Extrai parágrafos reais de dentro de uma célula <td> ou <th> do Word sem achatar
  extractCellLines(cellEl) {
    const blocks = Array.from(cellEl.querySelectorAll('p, li, h1, h2, h3, h4, div'));
    if (blocks.length > 0) {
      const leafBlocks = blocks.filter((b) => !b.querySelector('p, li, h1, h2, h3, h4'));
      const lines = [];
      leafBlocks.forEach((b) => {
        const htmlWithBr = b.innerHTML.replace(/<br\s*\/?>/gi, '\n');
        const tmp = document.createElement('div');
        tmp.innerHTML = htmlWithBr;
        String(tmp.textContent || '')
          .replace(/\u00a0/g, ' ')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((line) => lines.push(line));
      });
      if (lines.length) return lines;
    }
    const htmlWithBr = cellEl.innerHTML.replace(/<br\s*\/?>/gi, '\n');
    const tmp = document.createElement('div');
    tmp.innerHTML = htmlWithBr;
    return String(tmp.textContent || '')
      .replace(/\u00a0/g, ' ')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  },

  // Quebra leis corridas e estrutura Artigos, Parágrafos, Incisos, Alíneas e Bullets
  formatRichLines(linesArr) {
    const expanded = [];
    linesArr.forEach((rawLine) => {
      let text = String(rawLine || '').trim();
      if (!text) return;

      // Quebra artigos, parágrafos, incisos e alíneas colados no mesmo parágrafo
      text = text
        .replace(/\s+(?=(?:Art\.|Artigo)\s*\d+[º°o]?(?:-[A-Z])?\b)/g, '\n')
        .replace(/\s+(?=(?:§§?\s*\d+[º°o]?(?:-[A-Z])?|Par[áa]grafo\s+[úu]nico)\b)/gi, '\n')
        .replace(/([;:.])\s+(?=(?:[IVXLCDM]{1,6})\s*[-–—.)]\s+)/g, '$1\n')
        .replace(/([;:.])\s+(?=[a-z]\)\s+)/g, '$1\n')
        .replace(/\s+(?=•\s+)/g, '\n')
        .replace(/\s+(?=Gabarito\s+Comentado\b)/gi, '\n')
        .replace(/\s+(?=Resolu[çc][ãa]o\s+Passo\s+a\s+Passo\b)/gi, '\n');

      text.split('\n').map((s) => s.trim()).filter(Boolean).forEach((s) => expanded.push(s));
    });

    return expanded.map((seg) => {
      // 1. Caput de Artigo
      const mArt = seg.match(/^((?:Art\.|Artigo)\s*\d+[º°o]?(?:-[A-Z])?\.?\s*[-–—:]?\s*)(.*)$/i);
      if (mArt) {
        return `<p class="law-caput"><span class="law-art-label">${escHtml(mArt[1])}</span>${escHtml(mArt[2])}</p>`;
      }

      // 2. Parágrafo (§ 1º, Parágrafo único)
      const mPar = seg.match(/^((?:§§?\s*\d+[º°o]?(?:-[A-Z])?|Par[áa]grafo\s+[úu]nico)\.?\s*[-–—:]?\s*)(.*)$/i);
      if (mPar) {
        return `<p class="law-paragrafo"><span class="law-par-label">${escHtml(mPar[1])}</span>${escHtml(mPar[2])}</p>`;
      }

      // 3. Inciso Romano (I -, II -, IV -)
      const mInc = seg.match(/^([IVXLCDM]{1,6}\s*[-–—.)]\s+)(.*)$/);
      if (mInc) {
        return `<p class="law-inciso"><span class="law-inc-label">${escHtml(mInc[1])}</span>${escHtml(mInc[2])}</p>`;
      }

      // 4. Alínea (a), b), c))
      const mAli = seg.match(/^([a-z]\)\s+)(.*)$/);
      if (mAli) {
        return `<p class="law-alinea"><span class="law-ali-label">${escHtml(mAli[1])}</span>${escHtml(mAli[2])}</p>`;
      }

      // 5. Checklist (☐ ...)
      if (/^☐\s*/.test(seg)) {
        return `<div class="ibam-checklist-item"><span class="text-emerald-600 font-black">☑️</span><span class="text-xs sm:text-sm font-semibold">${escHtml(seg.replace(/^☐\s*/, ''))}</span></div>`;
      }

      // 6. Pegadinha numerada
      const mPeg = seg.match(/^(Pegadinha\s+\d+\s*[-–—:]\s*[^:]+:\s*)(.*)$/i);
      if (mPeg) {
        return `<div class="ibam-pegadinha-item text-xs sm:text-sm"><strong class="font-black text-rose-700 dark:text-rose-300">⚠️ ${escHtml(mPeg[1])}</strong><span>${escHtml(mPeg[2])}</span></div>`;
      }

      // 7. Passo / Etapa / Mito / Regra em negrito antes dos dois-pontos
      const mBoldPrefix = seg.match(/^((?:Passo\s+\d+|Etapa\s+\d+|Mito\s+\d+|Regra\s+\d+|Exemplo\s+\d+|Trio\s+\d+|Dupla\s+\d+|Cen[áa]rio\s+[A-Z0-9]+|Alerta\s+\d+|F[óo]rmula[^:]*|Concep[çc][ãa]o[^:]*|Resumo[^:]*)\s*(?:[-–—]\s*[^:]+)?:\s*)(.*)$/i);
      if (mBoldPrefix) {
        return `<p class="mb-2.5"><strong class="font-extrabold text-slate-900 dark:text-white">${escHtml(mBoldPrefix[1])}</strong>${escHtml(mBoldPrefix[2])}</p>`;
      }

      // 8. Bullet (• ...)
      if (/^•\s+/.test(seg)) {
        return `<p class="pl-4 mb-1.5">• ${escHtml(seg.replace(/^•\s+/, ''))}</p>`;
      }

      return `<p class="mb-2.5">${escHtml(seg)}</p>`;
    }).join('');
  },

  // Renderiza caixa de Exemplo Comentado / Questão Estilo IBAM separando Enunciado, Alternativas e Gabarito
  renderExamBox(headerTitle, bodyLines) {
    const joined = bodyLines.join('\n');
    const sections = joined.split(/(?=(?:Gabarito\s+Comentado|Resolu[çc][ãa]o\s+Passo\s+a\s+Passo)\b)/i);
    const questionPart = (sections[0] || '').trim();
    const answerPart = sections.slice(1).join('\n').trim();

    let beforeEnun = '';
    let enunText = '';
    let optLines = [];

    const hasEnun = /\bEnunciado\s*:/i.test(questionPart);
    if (hasEnun) {
      const parts = questionPart.split(/\bEnunciado\s*:\s*/i);
      beforeEnun = (parts[0] || '').trim();
      const afterEnun = (parts[1] || '').trim();
      const splitAlts = afterEnun.split(/\n?\s*(?=[A-E]\)\s+)/);
      enunText = (splitAlts[0] || '').trim();
      optLines = splitAlts.slice(1).map((s) => s.trim()).filter(Boolean);
    } else {
      const splitAlts = questionPart.split(/\n?\s*(?=[A-E]\)\s+)/);
      enunText = (splitAlts[0] || '').trim();
      optLines = splitAlts.slice(1).map((s) => s.trim()).filter(Boolean);
    }

    return `
      <div class="ibam-box ibam-box-exam">
        <div class="ibam-box-header">📝 ${escHtml(headerTitle)}</div>
        <div class="space-y-2 text-xs sm:text-sm leading-relaxed">
          ${beforeEnun ? `<div class="p-3 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-700">${this.formatRichLines([beforeEnun])}</div>` : ''}
          ${enunText ? `<p class="font-bold text-slate-900 dark:text-slate-100"><span class="font-black text-sky-700 dark:text-sky-300">Enunciado:</span> ${escHtml(enunText)}</p>` : ''}
          ${optLines.length ? `
            <div class="pt-1">
              ${optLines.map((op) => `<div class="ibam-q-opt-line font-semibold">${escHtml(op)}</div>`).join('')}
            </div>
          ` : ''}
          ${answerPart ? `<div class="ibam-q-gab-line font-semibold">${this.formatRichLines([answerPart])}</div>` : ''}
        </div>
      </div>
    `;
  },

  // Classifica e renderiza qualquer tabela vinda do Word (.docx)
  formatWordTable(tableEl) {
    const rows = Array.from(tableEl.querySelectorAll('tr'));
    if (!rows.length) return '';

    const grid = rows.map((tr) =>
      Array.from(tr.querySelectorAll('th, td')).map((cell) => this.extractCellLines(cell))
    );

    // CASO 1: Tabela 1x1 (Caixa Temática: Termômetro, Lei Seca, Exemplo Comentado, Regra de Ouro)
    if (grid.length === 1 && grid[0].length === 1) {
      const lines = grid[0][0];
      if (!lines.length) return '';
      const firstLine = lines[0];
      const restLines = lines.slice(1);

      if (/^EXEMPLO\s+COMENTADO\b/i.test(firstLine) || (/\bEnunciado\s*:/i.test(lines.join(' ')) && /\bA\)\s+/.test(lines.join(' ')))) {
        return this.renderExamBox(firstLine, restLines.length ? restLines : lines);
      }

      if (/^TERM[ÔO]METRO\s+DA\s+BANCA\b/i.test(firstLine)) {
        return `
          <div class="ibam-box ibam-box-therm">
            <div class="ibam-box-header">🔥 ${escHtml(firstLine)}</div>
            <div class="text-xs sm:text-sm leading-relaxed">${this.formatRichLines(restLines)}</div>
          </div>
        `;
      }

      if (/^(?:TEXTO\s+DA\s+LEI|LEI\s+SECA|BASE\s+NORMATIVA|BASE\s+LEGAL|NORMAS\s+T[ÉE]CNICAS|PROCEDIMENTO\s+T[ÉE]CNICO|PROTOCOLO\s+DO\s+MINIST[ÉE]RIO)/i.test(firstLine)) {
        return `
          <div class="ibam-box ibam-box-law">
            <div class="ibam-box-header">⚖️ ${escHtml(firstLine)}</div>
            <div class="text-xs sm:text-sm leading-relaxed">${this.formatRichLines(restLines)}</div>
          </div>
        `;
      }

      return `
        <div class="ibam-box">
          <div class="ibam-box-header text-indigo-700 dark:text-indigo-300">📌 ${escHtml(firstLine)}</div>
          <div class="text-xs sm:text-sm leading-relaxed">${this.formatRichLines(restLines)}</div>
        </div>
      `;
    }

    // CASO 2: Tabela 1xN (Esquema Visual lado a lado:ex. Art. 4º | Art. 4º-A | Art. 4º-B)
    if (grid.length === 1 && grid[0].length >= 2) {
      const cols = grid[0];
      return `
        <div class="ibam-flow-grid">
          ${cols.map((colLines) => {
            const title = colLines[0] || '';
            const body = colLines.slice(1);
            return `
              <div class="ibam-flow-card">
                ${title ? `<div class="ibam-flow-card-title">${escHtml(title)}</div>` : ''}
                <div>${this.formatRichLines(body)}</div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    // CASO 3: Tabela Multi-linhas MxN (Quadro Comparativo com células estruturadas)
    const headRow = grid[0];
    const bodyRows = grid.slice(1);
    const colGroup = this.buildSmartColGroup(grid);
    const thead = `<thead><tr>${headRow.map((cellLines) => `<th>${escHtml(cellLines.join(' '))}</th>`).join('')}</tr></thead>`;
    const tbody = `<tbody>${bodyRows.map((row) => `<tr>${row.map((cellLines, ci) => {
      const isFirstCol = ci === 0 && headRow.length >= 2;
      const content = this.formatRichLines(cellLines);
      return `<td${isFirstCol ? ' class="font-bold text-slate-900 dark:text-slate-100"' : ''}>${content}</td>`;
    }).join('')}</tr>`).join('')}</tbody>`;
    return `<div class="ibam-ansi-table-wrap"><table class="ibam-ansi-table">${colGroup}${thead}${tbody}</table></div>`;
  },

  // Calcula larguras proporcionais das colunas pelo tamanho médio do conteúdo
  buildSmartColGroup(grid) {
    if (!Array.isArray(grid) || !grid.length || !grid[0].length) return '';
    const numCols = grid[0].length;
    if (numCols < 2) return '';
    const weights = Array.from({ length: numCols }, (_, ci) => {
      let maxLen = 8;
      grid.forEach((row) => {
        const txt = Array.isArray(row[ci]) ? row[ci].join(' ') : String(row[ci] || '');
        if (txt.length > maxLen) maxLen = txt.length;
      });
      return Math.min(260, Math.max(18, Math.sqrt(maxLen) * 10));
    });
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const colsHtml = weights.map((w) => {
      const pct = Math.max(14, Math.min(58, Math.round((w / sum) * 100)));
      return `<col style="width:${pct}%;">`;
    }).join('');
    return `<colgroup>${colsHtml}</colgroup>`;
  },

  // Converte tabelas desenhadas em texto puro com pipes | col1 | col2 |
  tryConvertAsciiGridToTable(linesArr) {
    const nonEmpty = linesArr.map((l) => String(l || '').trim()).filter(Boolean);
    if (nonEmpty.length < 2) return null;

    const pipeRows = nonEmpty.filter((l) => /^[│║|].*[│║|]$/.test(l));
    if (pipeRows.length >= 2 && pipeRows.length >= nonEmpty.length - 2) {
      const parsedRows = pipeRows.map((line) =>
        line.slice(1, -1).split(/[│║|]/).map((c) => c.trim())
      );

      if (parsedRows.length === 1 && parsedRows[0].length === 1) {
        const parts = parsedRows[0][0].split(/\s{2,}/).filter(Boolean);
        return `
          <div class="ibam-box">
            <div class="ibam-box-header text-indigo-700 dark:text-indigo-300">📌 ${escHtml(parts[0] || 'Destaque')}</div>
            <div class="text-xs sm:text-sm leading-relaxed">${this.formatRichLines(parts.slice(1))}</div>
          </div>
        `;
      }

      const colCount = parsedRows[0].length;
      if (colCount >= 2 && parsedRows.every((r) => r.length === colCount)) {
        const headRow = parsedRows[0];
        const bodyRows = parsedRows.slice(1);
        const colGroup = this.buildSmartColGroup(parsedRows.map((r) => r.map((c) => [c])));
        const thead = `<thead><tr>${headRow.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${bodyRows.map((r) => `<tr>${r.map((c, ci) => `<td${ci === 0 ? ' class="font-bold text-slate-900 dark:text-slate-100"' : ''}>${this.formatRichLines([c])}</td>`).join('')}</tr>`).join('')}</tbody>`;
        return `<div class="ibam-ansi-table-wrap"><table class="ibam-ansi-table">${colGroup}${thead}${tbody}</table></div>`;
      }
    }
    return null;
  },

  isAsciiDiagramLine(line) {
    const raw = String(line || '');
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (/[┌┐└┘├┤┬┴┼─│═║╔╗╚╝╠╣╦╩╬▲▼◄►]/.test(raw)) return true;
    if (/^(?:\+[-=+]{2,}\+|[-=]{5,}|_{5,})$/.test(trimmed)) return true;
    if (/^\s*\|.*\|\s*$/.test(raw)) return true;
    if (/(?:-->|<--|==>|<-+>|\|-->|\+--)/.test(raw)) return true;
    return false;
  },

  isAsciiContinuationLine(line) {
    const raw = String(line || '');
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (this.isAsciiDiagramLine(raw)) return true;
    if (/^\s{3,}/.test(raw) && !/^(?:\d+\.)+\s+/.test(trimmed) && !/^Art\.\s*\d+/i.test(trimmed)) return true;
    return false;
  },

  formatAsciiDiagramBlock(linesArr) {
    const tableHtml = this.tryConvertAsciiGridToTable(linesArr);
    if (tableHtml) return tableHtml;

    const rawLines = linesArr.map((l) => String(l || '').replace(/\r/g, '').replace(/\t/g, '    '));
    const nonBlank = rawLines.filter((l) => l.trim().length > 0);
    const minIndent = nonBlank.length
      ? Math.min(...nonBlank.map((l) => (l.match(/^\s*/) || [''])[0].length))
      : 0;
    const dedented = rawLines.map((l) => l.slice(minIndent).replace(/\s+$/, ''));
    return `<pre class="ibam-ascii-diagram">${escHtml(dedented.join('\n'))}</pre>`;
  },

  decorateBlockHtml(plainText, fallbackTag = 'p') {
    if (fallbackTag === 'li') {
      return `<p class="pl-5 mb-1.5">• ${escHtml(plainText)}</p>`;
    }
    return this.formatRichLines([plainText]);
  },

  enhanceSavedSectionHtml(sec) {
    if (!sec) return '';
    const existing = String(sec.textoHtml || '');
    if (/<mark\b[^>]*class="[^"]*manual-mark/i.test(existing)) return existing;
    if (/<div\b[^>]*class="[^"]*ibam-(?:box|flow-grid|ansi-table-wrap)/i.test(existing)) return existing;

    if (sec.rawText && String(sec.rawText).trim()) {
      const lines = String(sec.rawText).replace(/\r\n/g, '\n').split('\n');
      const out = [];
      let asciiBuf = [];
      const flushAscii = () => {
        if (!asciiBuf.length) return;
        out.push(this.formatAsciiDiagramBlock(asciiBuf));
        asciiBuf = [];
      };
      lines.forEach((raw) => {
        const norm = String(raw || '').replace(/\u00a0/g, ' ');
        const trimmed = norm.trim();
        if (!trimmed) return;
        if (this.isAsciiDiagramLine(norm)) {
          asciiBuf.push(norm);
        } else if (asciiBuf.length > 0 && this.isAsciiContinuationLine(norm)) {
          asciiBuf.push(norm);
        } else {
          flushAscii();
          out.push(this.decorateBlockHtml(trimmed, 'p'));
        }
      });
      flushAscii();
      return out.join('\n');
    }
    return existing;
  },

  extractNodesFromHtml(htmlString) {
    const doc = new DOMParser().parseFromString(htmlString || '', 'text/html');
    const children = Array.from(doc.body.children);
    const items = [];
    let asciiBuf = [];

    const flushAscii = () => {
      if (!asciiBuf.length) return;
      const rawDiagram = asciiBuf.join('\n');
      const compactText = rawDiagram.replace(/\s+/g, ' ').trim();
      if (compactText) {
        items.push({
          kind: 'diagram',
          tag: 'pre',
          text: compactText,
          rawLines: [...asciiBuf],
          html: this.formatAsciiDiagramBlock(asciiBuf)
        });
      }
      asciiBuf = [];
    };

    children.forEach((el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'table') {
        flushAscii();
        const plain = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (plain) items.push({ kind: 'table', text: plain, html: this.formatWordTable(el) });
        return;
      }

      if (tag === 'pre') {
        flushAscii();
        const rawPre = (el.textContent || '').replace(/\r/g, '').replace(/\n+$/, '');
        const compactPre = rawPre.replace(/\s+/g, ' ').trim();
        if (compactPre) {
          const preLines = rawPre.split('\n');
          items.push({
            kind: 'diagram',
            tag: 'pre',
            text: compactPre,
            rawLines: preLines,
            html: this.formatAsciiDiagramBlock(preLines)
          });
        }
        return;
      }

      if (tag === 'ul' || tag === 'ol') {
        flushAscii();
        Array.from(el.querySelectorAll('li')).forEach((li) => {
          const t = (li.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) items.push({ kind: 'li', tag: 'li', text: t, html: this.decorateBlockHtml(t, 'li') });
        });
        return;
      }

      const innerWithNewlines = el.innerHTML.replace(/<br\s*\/?>/gi, '\n');
      const tmp = document.createElement('div');
      tmp.innerHTML = innerWithNewlines;
      const subLines = (tmp.textContent || '').replace(/\u00a0/g, ' ').replace(/\r/g, '').split('\n');

      subLines.forEach((rawLine) => {
        const trimmedLine = rawLine.trim();
        if (!trimmedLine) return;

        if (this.isAsciiDiagramLine(rawLine)) {
          asciiBuf.push(rawLine);
        } else if (asciiBuf.length > 0 && this.isAsciiContinuationLine(rawLine)) {
          asciiBuf.push(rawLine);
        } else {
          flushAscii();
          items.push({
            kind: 'block',
            tag,
            text: trimmedLine,
            html: this.decorateBlockHtml(trimmedLine, 'p')
          });
        }
      });
    });

    flushAscii();
    return items;
  },

  extractTrilhaOrderNum(titleStr) {
    const m = String(titleStr || '').match(/^(?:TRILHA\s+)?0*(\d+)\b/i);
    return m ? Number(m[1]) : null;
  },

  parse(input, disciplineId, splitLargeTopics = false, isHtml = false, defaultAssunto = '') {
    const rawLines = isHtml
      ? []
      : String(input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

    const items = isHtml
      ? this.extractNodesFromHtml(input)
      : (() => {
          const out = [];
          let asciiBuf = [];
          const flushAscii = () => {
            if (!asciiBuf.length) return;
            const rawDiagram = asciiBuf.join('\n');
            const compact = rawDiagram.replace(/\s+/g, ' ').trim();
            if (compact) {
              out.push({
                kind: 'diagram',
                tag: 'pre',
                text: compact,
                rawLines: [...asciiBuf],
                html: this.formatAsciiDiagramBlock(asciiBuf)
              });
            }
            asciiBuf = [];
          };

          rawLines.forEach((raw) => {
            const norm = String(raw || '').replace(/\u00a0/g, ' ');
            const trimmed = norm.trim();
            if (!trimmed) return;
            if (this.isAsciiDiagramLine(norm)) {
              asciiBuf.push(norm);
            } else if (asciiBuf.length > 0 && this.isAsciiContinuationLine(norm)) {
              asciiBuf.push(norm);
            } else {
              flushAscii();
              out.push({ kind: 'block', tag: 'p', text: trimmed, html: this.decorateBlockHtml(trimmed, 'p') });
            }
          });
          flushAscii();
          return out;
        })();

    const moduleRx = /^M[ÓO]DULO\s+[IVX0-9]+\b.*$/i;
    const trilhaBannerRx = /^TRILHA\s+\d+\s*[-–—:]\s*(.+)$/i;
    const mainTopicNumRx = /^(\d+)\.\s+([A-ZÁÉÍÓÚÂÊÔÃÕÇ][^\n]{2,180})$/;
    const subTopic2Rx = /^(\d+\.\d+)\.?\s+([^\n]{2,180})$/;
    const subItem3Rx = /^(\d+\.\d+\.\d+(?:\.\d+)*)\.?\s+([^\n]{2,180})$/;
    const metaLineRx = /^Perfis?\s+Alvo\s*:/i;

    let currentModule = 'MÓDULO TEÓRICO';
    const trailsList = [];
    let curTrail = null;
    let curSection = null;
    let skipNextMainNumIfSameAsTrilha = false;

    const normalizeCompare = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

    const startNewTrail = (title, breadcrumb) => {
      curTrail = { breadcrumb: breadcrumb || currentModule, title: title.trim(), metaNote: '', sections: [] };
      curSection = null;
      trailsList.push(curTrail);
    };

    const ensureSection = (subtitulo) => {
      if (!curTrail) startNewTrail('Tópico Geral da Apostila', currentModule);
      if (!curSection) {
        curSection = { subtitulo: subtitulo || curTrail.title, rawParts: [], htmlParts: [], notaBanca: '' };
        curTrail.sections.push(curSection);
      }
    };

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const line = it.text;

      if (it.kind === 'block') {
        if (moduleRx.test(line)) { currentModule = line; continue; }

        const tm = line.match(trilhaBannerRx);
        if (tm) {
          startNewTrail(line, currentModule);
          skipNextMainNumIfSameAsTrilha = true;
          continue;
        }

        if (metaLineRx.test(line) && curTrail && curTrail.sections.length === 0) {
          curTrail.metaNote = line;
          continue;
        }

        const m1 = line.match(mainTopicNumRx);
        if (m1) {
          if (skipNextMainNumIfSameAsTrilha && curTrail && normalizeCompare(curTrail.title).includes(normalizeCompare(m1[2]).slice(0, 22))) {
            skipNextMainNumIfSameAsTrilha = false;
            continue;
          }
          skipNextMainNumIfSameAsTrilha = false;
          startNewTrail(line, currentModule);
          continue;
        }
        skipNextMainNumIfSameAsTrilha = false;

        if (subTopic2Rx.test(line) || it.tag === 'h2') {
          if (!curTrail) startNewTrail('Tópico Geral', currentModule);
          curSection = { subtitulo: line, rawParts: [], htmlParts: [], notaBanca: '' };
          curTrail.sections.push(curSection);
          continue;
        }

        if (subItem3Rx.test(line) || it.tag === 'h3' || it.tag === 'h4') {
          ensureSection(curTrail ? curTrail.title : 'Introdução');
          curSection.rawParts.push(line);
          curSection.htmlParts.push(`<h4 class="font-black text-indigo-700 dark:text-indigo-300 mt-4 mb-2 text-[15px] border-b border-indigo-100 dark:border-indigo-900/60 pb-1">${escHtml(line)}</h4>`);
          continue;
        }
      }

      ensureSection(curTrail ? curTrail.title : 'Conteúdo');
      if (it.kind === 'diagram' && Array.isArray(it.rawLines)) {
        curSection.rawParts.push(it.rawLines.join('\n'));
      } else {
        curSection.rawParts.push(line);
      }
      curSection.htmlParts.push(it.html);
    }

    const existingCount = (state.trails || []).filter((t) => t.disciplineId === disciplineId).length;
    const finalTrails = [];
    let totalSubtopics = 0;

    trailsList.filter((tr) => tr.sections.length > 0).forEach((tr) => {
      const builtSections = tr.sections.map((s) => {
        const rawJoined = s.rawParts.join('\n').trim();
        const htmlJoined = s.htmlParts.join('\n');
        return {
          subtitulo: s.subtitulo,
          rawText: rawJoined,
          textoHtml: htmlJoined,
          notaBanca: ''
        };
      });
      totalSubtopics += builtSections.length;

      const chunks = [];
      if (!splitLargeTopics) {
        chunks.push(builtSections);
      } else {
        let curChunk = [], curChars = 0;
        builtSections.forEach((sec) => {
          if (curChunk.length > 0 && (curChunk.length >= 6 || curChars + sec.rawText.length > 14000)) {
            chunks.push(curChunk); curChunk = []; curChars = 0;
          }
          curChunk.push(sec); curChars += sec.rawText.length;
        });
        if (curChunk.length > 0) chunks.push(curChunk);
      }

      const explicitOrder = this.extractTrilhaOrderNum(tr.title);

      chunks.forEach((chunk, pIdx) => {
        const partSuffix = chunks.length > 1 ? ` (Parte ${pIdx + 1}/${chunks.length})` : '';
        const totalWords = chunk.reduce((acc, s) => acc + s.rawText.split(/\s+/).length, 0);
        const subLabel = chunk.length === 1 ? '1 unidade' : `${chunk.length} unidades`;
        const fullTitle = `${tr.title}${partSuffix}`;
        const cleanAssunto = fullTitle.replace(/^\d+\.\s+/, '').trim();

        finalTrails.push({
          id: uid(`tr_${disciplineId}`),
          disciplineId,
          assunto: (defaultAssunto && defaultAssunto.trim()) || cleanAssunto,
          order: explicitOrder !== null ? explicitOrder + pIdx * 0.01 : existingCount + finalTrails.length + 1,
          breadcrumb: tr.breadcrumb,
          title: fullTitle,
          subtitle: `${subLabel} • ~${totalWords} palavras${tr.metaNote ? ' • ' + tr.metaNote : ''}`,
          readingMin: Math.min(30, Math.max(5, Math.ceil(totalWords / 170))),
          origemIa: false,
          isHighPriority: false,
          selected: true,
          sections: chunk,
          questions: [],
          quickReview: []
        });
      });
    });

    return {
      totalSubtopics,
      mappedSubtopics: finalTrails.reduce((sum, t) => sum + t.sections.length, 0),
      trails: finalTrails
    };
  },

  normalizeFlashcards(rawList, defaults = {}) {
    if (!Array.isArray(rawList)) return [];
    const defaultDiscId = defaults.disciplineId || '';
    const defaultAssunto = defaults.assunto || 'Geral';
    return rawList
      .map((fc, idx) => {
        if (!fc || typeof fc !== 'object') return null;
        const frente = String(fc.frente || fc.pergunta || fc.front || '').trim();
        const verso = String(fc.verso || fc.resposta || fc.back || '').trim();
        if (!frente || !verso) return null;
        const discId = fc.disciplinaId || fc.disciplineId || resolveDisciplineIdFromHint(fc.disciplina || fc.materia) || defaultDiscId;
        const assunto = String(fc.assunto || defaults.assunto || defaultAssunto || 'Geral').trim();
        return {
          id: fc.id || uid(`fc_${idx}`),
          disciplineId: discId,
          assunto,
          frente,
          verso,
          bizu: String(fc.bizu || fc.dica || fc.dicaBanca || '').trim()
        };
      })
      .filter(Boolean);
  },

  normalizeQuickReview(rawList) {
    if (!Array.isArray(rawList)) return [];
    return rawList
      .map((item, idx) => {
        if (!item) return null;
        if (typeof item === 'string') {
          const txt = item.trim();
          if (!txt) return null;
          return { id: uid(`rr_${idx}`), titulo: `Ponto ${idx + 1}`, pontoChave: txt, excecao: '' };
        }
        const pontoChave = String(item.pontoChave || item.resumo || item.texto || item.regra || '').trim();
        const titulo = String(item.titulo || item.assunto || `Ponto ${idx + 1}`).trim();
        const excecao = String(item.excecao || item.pegadinha || item.observacao || '').trim();
        if (!pontoChave && !excecao) return null;
        return {
          id: item.id || uid(`rr_${idx}`),
          titulo,
          pontoChave,
          excecao
        };
      })
      .filter(Boolean);
  }
};

// =========================================================================
// 7. MOTOR SRS (QUESTÕES & FLASHCARDS COM ACELERAÇÃO NO MODO INTENSIVO)
// =========================================================================
const SRSEngine = {
  getIntervals(isPriority) {
    const intensive = isIntensiveMode();
    if (intensive && isPriority) return { hard: 1, good: 1, easy: 3, max: 10 };
    if (intensive) return { hard: 1, good: 2, easy: 4, max: 21 };
    return (isPriority && state.settings.prioritizeFocusTopics)
      ? { hard: 1, good: 2, easy: 4, max: 14 }
      : { hard: 1, good: 3, easy: 7, max: 60 };
  },
  computeNextRecord(cur, rating, isPriority = false) {
    const iv = this.getIntervals(isPriority);
    const base = cur || { due: todayISO(0), interval: 0, ease: 2.5, reps: 0 };
    let nextDays = 0, reps = base.reps || 0, ease = base.ease || 2.5;
    if (rating === 'again') {
      nextDays = 0; reps = 0; ease = Math.max(1.3, ease - 0.2);
    } else if (rating === 'hard') {
      nextDays = Math.min(iv.max, Math.max(iv.hard, Math.round((cur.interval || iv.hard) * 1.2)));
      reps++; ease = Math.max(1.3, ease - 0.1);
    } else if (rating === 'good') {
      nextDays = reps === 0 ? iv.good : Math.min(iv.max, Math.max(iv.good, Math.round((base.interval || iv.good) * ease)));
      reps++;
    } else {
      nextDays = reps === 0 ? iv.easy : Math.min(iv.max, Math.max(iv.easy, Math.round((base.interval || iv.easy) * ease * 1.3)));
      reps++; ease = Math.min(3.0, ease + 0.1);
    }
    return { due: todayISO(nextDays), interval: nextDays, ease: Number(ease.toFixed(2)), reps };
  },
  enqueueTrail(trail) {
    if (!trail || !Array.isArray(trail.questions)) return;
    const dueStart = isIntensiveMode() ? todayISO(0) : todayISO(1);
    trail.questions.forEach((q) => {
      if (!state.srs[q.id]) state.srs[q.id] = { due: dueStart, interval: isIntensiveMode() ? 0 : 1, ease: 2.5, reps: 0 };
    });
  },
  schedule(questionId, rating, trailId = '') {
    const t = (state.trails || []).find((x) => x.id === trailId);
    state.srs[questionId] = this.computeNextRecord(state.srs[questionId], rating, isPriorityTrail(t));
    persistState(true);
  },
  scheduleFlashcard(cardId, rating, disciplineId = '') {
    if (!state.fcSrs) state.fcSrs = {};
    const hasPrioTrail = (state.trails || []).some((t) => t.disciplineId === disciplineId && isPriorityTrail(t));
    state.fcSrs[cardId] = this.computeNextRecord(state.fcSrs[cardId], rating, hasPrioTrail);
    persistState(true);
  },
  getDueFlashcards(cardsList) {
    const today = todayISO(0);
    return (cardsList || []).filter((fc) => {
      const rec = state.fcSrs?.[fc.id];
      return !rec || rec.due <= today;
    });
  },
  getDueQuestions(onlyPriority = false) {
    const today = todayISO(0);
    const due = questionBankCache.filter((q) => {
      const rec = state.srs[q.id];
      if (!rec || rec.due > today) return false;
      if (onlyPriority && !isPriorityQuestion(q)) return false;
      return true;
    });
    if (state.settings.prioritizeFocusTopics || isIntensiveMode()) {
      due.sort((a, b) => ((isPriorityQuestion(b) ? 1 : 0) - (isPriorityQuestion(a) ? 1 : 0)) || (state.srs[a.id]?.due || '').localeCompare(state.srs[b.id]?.due || ''));
    }
    return due;
  }
};