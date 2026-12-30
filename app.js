(() => {
  'use strict';

  const STORAGE_KEY = 'cnxhkh_quiz_wrong_v1';
  const PROGRESS_KEY = 'cnxhkh_quiz_progress_v1';
  const ACTIVE_KEY = 'cnxhkh_quiz_active_v1';
  const LETTERS = ['A', 'B', 'C', 'D'];
  const EXAMS = Array.isArray(window.CNXHKH_EXAMS) ? window.CNXHKH_EXAMS : [];
  const STUDOCU_SETS = Array.isArray(window.CNXHKH_STUDOCU) ? window.CNXHKH_STUDOCU : [];

  const normText = (s) =>
    (s || '')
      .toLowerCase()
      .normalize('NFC')
      .replace(/[^a-z0-9àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]+/g, ' ')
      .trim();

  const isGradable = (q) =>
    q && (q.status === 'verified' || q.status === 'ref') && LETTERS.includes(q.answer);

  // Deduplicated pool of eligible old-exam questions for "Làm tất cả" & "5 đề ngẫu nhiên"
  const buildUniquePool = () => {
    const seen = new Set();
    const pool = [];
    for (const ex of EXAMS) {
      for (const q of ex.questions) {
        if (!isGradable(q)) continue;
        const key = normText(q.question);
        if (seen.has(key)) continue;
        seen.add(key);
        pool.push({ ...q, examTitle: ex.shortName });
      }
    }
    return pool;
  };

  const UNIQUE_POOL = buildUniquePool();
  const BY_ID = new Map();
  for (const ex of EXAMS) {
    for (const q of ex.questions) {
      BY_ID.set(q.id, { ...q, examTitle: ex.shortName });
    }
  }
  for (const sx of STUDOCU_SETS) {
    for (const q of sx.questions) {
      BY_ID.set(q.id, { ...q, examTitle: sx.shortName });
    }
  }

  // Deterministic PRNG for 5 stable random exams
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleArray(arr, randFn = Math.random) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(randFn() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function shuffleWithSeed(arr, seed) {
    return shuffleArray(arr, mulberry32(seed));
  }

  // Shuffle options A/B/C/D of a question; if avoidLetter is provided, guarantee the correct answer moves elsewhere
  function shuffleQuestionOptions(q, avoidLetter = null) {
    if (!q || !q.options) return q;
    const origCorrectLetter = q.answer;
    if (!LETTERS.includes(origCorrectLetter)) return { ...q, options: { ...q.options } };

    const entries = LETTERS.map((ltr) => ({
      text: q.options[ltr] || '',
      isCorrect: ltr === origCorrectLetter,
    }));

    let shuffled = shuffleArray(entries);
    if (avoidLetter && LETTERS.includes(avoidLetter)) {
      const curIdx = shuffled.findIndex((e) => e.isCorrect);
      if (curIdx !== -1 && LETTERS[curIdx] === avoidLetter) {
        const otherIdxs = [0, 1, 2, 3].filter((i) => i !== curIdx);
        const swapIdx = otherIdxs[Math.floor(Math.random() * otherIdxs.length)];
        [shuffled[curIdx], shuffled[swapIdx]] = [shuffled[swapIdx], shuffled[curIdx]];
      }
    }

    const newOptions = {};
    let newAnswer = origCorrectLetter;
    LETTERS.forEach((ltr, idx) => {
      newOptions[ltr] = shuffled[idx].text;
      if (shuffled[idx].isCorrect) newAnswer = ltr;
    });

    return { ...q, options: newOptions, answer: newAnswer };
  }

  const RANDOM_EXAMS = Array.from({ length: 5 }, (_, idx) => {
    const picked = shuffleWithSeed(UNIQUE_POOL, 20261229 + idx * 977).slice(0, Math.min(40, UNIQUE_POOL.length));
    return {
      id: `random_${idx + 1}`,
      title: `Đề ngẫu nhiên số ${idx + 1}`,
      shortName: `Đề ngẫu nhiên ${idx + 1}`,
      kind: 'random',
      totalOriginal: picked.length,
      verifiedCount: picked.length,
      questions: picked.map((q, qi) => ({ ...q, num: qi + 1 })),
    };
  });

  // Storage helpers
  const loadJson = (key, fallback) => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  };

  const saveJson = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore storage quota errors
    }
  };

  let wrongStore = loadJson(STORAGE_KEY, {});
  let progressStore = loadJson(PROGRESS_KEY, {});

  // Migrate wrongStore entries whose question text changed after typo fixes (key mismatch vs meta.id)
  const migrateWrongStore = () => {
    let changed = false;
    const migrated = {};
    for (const [oldKey, meta] of Object.entries(wrongStore)) {
      if (!meta || typeof meta !== 'object') {
        changed = true;
        continue;
      }
      const q = (meta.id && BY_ID.get(meta.id)) || UNIQUE_POOL.find((item) => normText(item.question) === oldKey);
      const canonKey = q ? normText(q.question) : oldKey;
      if (canonKey !== oldKey) changed = true;
      const existing = migrated[canonKey];
      if (!existing || (meta.updatedAt || 0) >= (existing.updatedAt || 0)) {
        migrated[canonKey] = {
          ...meta,
          id: q ? q.id : meta.id,
        };
      }
    }
    if (changed) {
      wrongStore = migrated;
      saveJson(STORAGE_KEY, wrongStore);
    }
  };
  migrateWrongStore();

  const findWrongKey = (q) => {
    const canonKey = normText(q.question);
    if (wrongStore[canonKey]) return canonKey;
    // Fallback: match by question id in case an older typo key still exists
    if (q.id) {
      for (const [k, meta] of Object.entries(wrongStore)) {
        if (meta && meta.id === q.id) return k;
      }
    }
    return canonKey;
  };

  // Wrong-answer tracker: keeps question until 3 consecutive correct answers; 1 wrong resets streak to 0
  // Tracks lastAnswerPos so the next retry ALWAYS moves the correct answer to a different letter
  const recordAttempt = (q, isCorrect) => {
    if (!isGradable(q)) return;
    const canonKey = normText(q.question);
    const existingKey = findWrongKey(q);
    const displayedAns = q.answer;
    if (!isCorrect) {
      if (existingKey !== canonKey && wrongStore[existingKey]) {
        delete wrongStore[existingKey];
      }
      wrongStore[canonKey] = {
        id: q.id,
        streak: 0,
        lastAnswerPos: displayedAns,
        updatedAt: Date.now(),
      };
      saveJson(STORAGE_KEY, wrongStore);
      return;
    }
    const cur = wrongStore[existingKey];
    if (cur) {
      const next = (cur.streak || 0) + 1;
      if (existingKey !== canonKey) {
        delete wrongStore[existingKey];
      }
      if (next >= 3) {
        delete wrongStore[canonKey];
      } else {
        wrongStore[canonKey] = {
          id: q.id,
          streak: next,
          lastAnswerPos: displayedAns,
          updatedAt: Date.now(),
        };
      }
      saveJson(STORAGE_KEY, wrongStore);
    }
  };

  const getWrongQuestionsShuffled = () => {
    const items = [];
    for (const [key, meta] of Object.entries(wrongStore)) {
      if (!meta || (meta.streak || 0) >= 3) continue;
      let q = BY_ID.get(meta.id);
      if (!q) {
        q = UNIQUE_POOL.find((item) => normText(item.question) === key);
      }
      if (q && isGradable(q)) {
        const avoidPos = meta.lastAnswerPos || q.answer;
        const shuffledQ = shuffleQuestionOptions(q, avoidPos);
        items.push({ ...shuffledQ, streak: meta.streak || 0 });
      }
    }
    return shuffleArray(items);
  };

  const getSessionProgress = (sessionKey) => {
    if (!sessionKey) return null;
    const p = progressStore[sessionKey];
    return p && typeof p === 'object' ? p : null;
  };

  const countDone = (p) => {
    if (!p) return 0;
    const gradedN = p.graded ? Object.keys(p.graded).length : 0;
    const confN = p.confirmed ? Object.keys(p.confirmed).length : 0;
    const selN = p.selected ? Object.keys(p.selected).length : 0;
    return p.mode === 'exam' ? Math.max(confN, selN) : gradedN;
  };

  const persistCurrentProgress = () => {
    if (!state.session || !state.session.key) return;
    if (state.session.isWrongMode) return;
    progressStore[state.session.key] = {
      mode: state.mode,
      index: state.index,
      selected: state.selected,
      confirmed: state.confirmed,
      graded: state.graded,
      shuffled: !!state.session.shuffled,
      // Save exact displayed question/option order so refresh keeps shuffled state intact
      questionsSnapshot: state.session.shuffled ? state.session.questions : null,
      view: state.view === 'result' ? 'result' : 'quiz',
      updatedAt: Date.now(),
    };
    saveJson(PROGRESS_KEY, progressStore);
  };

  const clearSessionProgress = (sessionKey) => {
    if (!sessionKey || !progressStore[sessionKey]) return;
    delete progressStore[sessionKey];
    saveJson(PROGRESS_KEY, progressStore);
  };

  const persistActiveState = () => {
    if (state.view === 'quiz' || state.view === 'result') {
      if (state.session && state.session.key) {
        saveJson(ACTIVE_KEY, {
          view: state.view,
          sessionKey: state.session.key,
          mode: state.mode,
        });
      }
    } else {
      try {
        localStorage.removeItem(ACTIVE_KEY);
      } catch {
        // ignore
      }
    }
  };

  // App state — starts directly on 'select' (no home page)
  const state = {
    view: 'select', // select | quiz | result
    session: null,
    mode: 'practice', // practice | exam
    index: 0,
    selected: {},
    confirmed: {},
    graded: {},
    wrongDone: false,
    shufflePrefs: {}, // examId -> boolean
  };

  const app = document.getElementById('app');

  const escapeHtml = (str) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const statusLabel = (q) => {
    if (q.status === 'verified') return 'Đã kiểm chứng theo giáo trình / BKeL';
    if (q.status === 'ref') return 'Đáp án tham khảo';
    if (q.status === 'conflict') return 'Mâu thuẫn nguồn — cần rà soát, không chấm tự động';
    return 'Chưa xác minh — không chấm tự động';
  };

  const getSessionDefByKey = (key) => {
    if (!key) return null;
    if (key === 'all') {
      return {
        key: 'all',
        title: 'Làm tất cả',
        questions: UNIQUE_POOL.map((q, idx) => ({ ...q, num: idx + 1 })),
        isWrongMode: false,
      };
    }
    if (key === 'wrong') {
      return {
        key: 'wrong',
        title: 'Làm câu sai',
        questions: getWrongQuestionsShuffled().map((q, idx) => ({ ...q, num: idx + 1 })),
        isWrongMode: true,
      };
    }
    const ex = EXAMS.find((x) => x.id === key);
    if (ex) {
      return {
        key: ex.id,
        title: ex.title,
        questions: ex.questions.map((q) => ({ ...q })),
        isWrongMode: false,
      };
    }
    const rx = RANDOM_EXAMS.find((x) => x.id === key);
    if (rx) {
      return {
        key: rx.id,
        title: rx.title,
        questions: rx.questions.map((q) => ({ ...q })),
        isWrongMode: false,
      };
    }
    const sx = STUDOCU_SETS.find((x) => x.id === key);
    if (sx) {
      return {
        key: sx.id,
        title: sx.title,
        questions: sx.questions.map((q) => ({ ...q })),
        isWrongMode: false,
      };
    }
    return null;
  };

  // Re-sync a saved question snapshot with the latest verified text/answer/explanation in BY_ID while keeping its shuffled option order
  function syncSnapshotQuestion(sq) {
    const latest = BY_ID.get(sq.id);
    if (!latest) return sq;
    // If snapshot options were shuffled, map the latest correct option text to whichever letter holds it (best effort by option order)
    if (sq.options && latest.options) {
      const sameOrder = LETTERS.every((ltr) => (sq.options[ltr] || '') === (latest.options[ltr] || ''));
      if (sameOrder) {
        return {
          ...latest,
          num: sq.num,
          origNum: sq.origNum ?? latest.num,
          examTitle: sq.examTitle ?? latest.examTitle,
        };
      }
      // Shuffled order: remap latest answer letter by matching normalized text against snapshot option index
      const origCorrectNorm = normText(latest.options[latest.answer]);
      const matched = LETTERS.find((ltr) => normText(sq.options[ltr]) === origCorrectNorm);
      return {
        ...sq,
        question: latest.question,
        answer: matched || latest.answer,
        explanation: latest.explanation,
        source: latest.source,
        status: latest.status,
        note: latest.note,
      };
    }
    return { ...latest, num: sq.num, origNum: sq.origNum ?? latest.num };
  }

  const startSession = (title, questions, options = {}) => {
    const key = options.key || null;
    const saved = !options.reset && !options.isWrongMode ? getSessionProgress(key) : null;
    if (options.reset && key) {
      clearSessionProgress(key);
    }

    let finalQuestions = questions;
    let isShuffled = false;

    if (saved && Array.isArray(saved.questionsSnapshot) && saved.questionsSnapshot.length > 0) {
      finalQuestions = saved.questionsSnapshot.map(syncSnapshotQuestion);
      isShuffled = true;
    } else if (!saved && !options.isWrongMode && options.shuffle) {
      finalQuestions = shuffleArray(questions).map((q, idx) => ({
        ...shuffleQuestionOptions(q),
        num: idx + 1,
        origNum: q.num,
      }));
      isShuffled = true;
    }

    state.session = {
      key,
      title,
      questions: finalQuestions,
      isWrongMode: !!options.isWrongMode,
      allowModeSwitch: !options.isWrongMode,
      shuffled: isShuffled || !!options.isWrongMode,
    };

    if (saved && Array.isArray(finalQuestions) && finalQuestions.length > 0) {
      state.mode = saved.mode === 'exam' ? 'exam' : 'practice';
      const maxIdx = Math.max(0, finalQuestions.length - 1);
      state.index = Math.min(Math.max(0, Number(saved.index) || 0), maxIdx);
      state.selected = saved.selected && typeof saved.selected === 'object' ? { ...saved.selected } : {};
      state.confirmed = saved.confirmed && typeof saved.confirmed === 'object' ? { ...saved.confirmed } : {};
      state.graded = saved.graded && typeof saved.graded === 'object' ? { ...saved.graded } : {};
      state.view = saved.view === 'result' && !options.preferQuiz ? 'result' : 'quiz';
    } else {
      state.mode = options.mode || 'practice';
      state.index = 0;
      state.selected = {};
      state.confirmed = {};
      state.graded = {};
      state.view = 'quiz';
    }

    state.wrongDone = false;
    persistCurrentProgress();
    persistActiveState();
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const handleSelectOption = (letter) => {
    if (state.view !== 'quiz' || !state.session) return;
    const i = state.index;
    const q = state.session.questions[i];
    if (!q) return;
    if (state.mode === 'practice' && state.graded[i]) return;
    if (state.mode === 'exam' && state.confirmed[i]) return;
    state.selected[i] = letter;
    render();
  };

  const gradeCurrentPractice = () => {
    const i = state.index;
    const q = state.session.questions[i];
    if (!q) return;

    if (!isGradable(q)) {
      if (i < state.session.questions.length - 1) {
        state.index = i + 1;
        render();
      }
      return;
    }

    if (state.graded[i]) {
      if (state.session.isWrongMode) {
        if (i < state.session.questions.length - 1) {
          state.index = i + 1;
        } else {
          // Reload remaining wrong items with freshly shuffled options moving correct answer away from lastAnswerPos
          const remaining = getWrongQuestionsShuffled();
          if (remaining.length === 0) {
            state.wrongDone = true;
          } else {
            state.session.questions = remaining.map((item, idx) => ({ ...item, num: idx + 1 }));
            state.index = 0;
            state.selected = {};
            state.graded = {};
          }
        }
        render();
        return;
      }
      if (i < state.session.questions.length - 1) {
        state.index = i + 1;
        render();
      } else {
        state.view = 'result';
        render();
      }
      return;
    }

    const picked = state.selected[i];
    if (!picked) return;
    const correct = picked === q.answer;
    state.graded[i] = { picked, correct };
    recordAttempt(q, correct);
    if (state.session.isWrongMode) {
      const wk = findWrongKey(q);
      q.streak = wrongStore[wk] ? wrongStore[wk].streak : 3;
    }
    render();
  };

  const confirmCurrentExam = () => {
    const i = state.index;
    const q = state.session.questions[i];
    if (!q) return;
    if (!isGradable(q)) {
      if (i < state.session.questions.length - 1) {
        state.index = i + 1;
        render();
      }
      return;
    }
    if (state.confirmed[i]) {
      if (i < state.session.questions.length - 1) {
        state.index = i + 1;
        render();
      }
      return;
    }
    const picked = state.selected[i];
    if (!picked) return;
    state.confirmed[i] = picked;
    render();
  };

  const submitExam = () => {
    if (!state.session) return;
    state.session.questions.forEach((q, idx) => {
      if (!isGradable(q)) return;
      const picked = state.confirmed[idx] || state.selected[idx] || null;
      const correct = picked === q.answer;
      state.graded[idx] = { picked, correct };
      if (picked) {
        recordAttempt(q, correct);
      }
    });
    state.view = 'result';
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const handlePrimaryEnter = () => {
    if (state.view !== 'quiz' || !state.session || state.wrongDone) return;
    if (state.mode === 'practice') gradeCurrentPractice();
    else confirmCurrentExam();
  };

  window.addEventListener('keydown', (e) => {
    if (state.view !== 'quiz' || !state.session || state.wrongDone) return;
    if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;

    if (e.key === 'Enter') {
      e.preventDefault();
      handlePrimaryEnter();
      return;
    }
    const map = { '1': 'A', '2': 'B', '3': 'C', '4': 'D', a: 'A', b: 'B', c: 'C', d: 'D' };
    const k = map[e.key.toLowerCase()];
    if (k) {
      e.preventDefault();
      handleSelectOption(k);
      return;
    }
    if (e.key === 'ArrowRight' && state.index < state.session.questions.length - 1) {
      e.preventDefault();
      state.index += 1;
      render();
    } else if (e.key === 'ArrowLeft' && state.index > 0) {
      e.preventDefault();
      state.index -= 1;
      render();
    }
  });

  // Renderers
  const renderSelect = () => {
    const wrongCount = Object.values(wrongStore).filter((m) => m && (m.streak || 0) < 3).length;

    const renderCard = (ex, attrName) => {
      const gradable = ex.questions.filter(isGradable).length;
      const reviewCount = ex.questions.length - gradable;
      const saved = getSessionProgress(ex.id);
      const done = countDone(saved);
      const inProgress = done > 0 && saved.view !== 'result';
      const isChecked = !!state.shufflePrefs[ex.id];
      const extraBadges = [];

      if (done > 0) {
        extraBadges.push(
          `<span class="pill ok">${saved.view === 'result' ? 'Đã nộp' : `Đang làm: ${done}/${ex.questions.length}${saved.shuffled ? ' · đã xáo' : ''}`}</span>`
        );
      }
      if (ex.kind === 'exam' && ex.questions.length < ex.totalOriginal) {
        extraBadges.push(`<span class="pill warn">Thiếu câu: ${ex.questions.length}/${ex.totalOriginal}</span>`);
      }
      if (ex.kind === 'exam' && reviewCount > 0) {
        extraBadges.push(`<span class="pill warn">${reviewCount} câu cần rà soát</span>`);
      }
      if (ex.kind === 'studocu') {
        extraBadges.push(`<span class="pill warn">Nguồn: Studocu · Đáp án tham khảo</span>`);
      }

      const btnLabel = inProgress ? 'Tiếp tục' : 'Bắt đầu';
      const shuffleControl = !inProgress
        ? `
          <label class="shuffle-toggle ${isChecked ? 'checked' : ''}" title="Xáo thứ tự câu hỏi và đáp án A/B/C/D">
            <input type="checkbox" data-shuffle-pref="${escapeHtml(ex.id)}" ${isChecked ? 'checked' : ''} />
            <span>Xáo đề</span>
          </label>
        `
        : '';
      const resetBtn =
        done > 0
          ? `<button class="reset-mini-btn" data-reset-exam="${escapeHtml(ex.id)}">Làm lại</button>`
          : '';

      return `
        <article class="exam-card">
          <div class="exam-info">
            <h3 class="exam-name">${escapeHtml(ex.title)}</h3>
            <div class="exam-meta">
              <span class="pill ${ex.kind === 'exam' ? 'accent' : ''}">${
                ex.kind === 'exam' ? `${gradable} câu có thể làm` : `${ex.questions.length} câu đã xác minh từ đề cũ`
              }</span>
              ${extraBadges.join('')}
            </div>
          </div>
          <div class="exam-actions">
            ${shuffleControl}
            ${resetBtn}
            <button class="start-btn" ${attrName}="${escapeHtml(ex.id)}">${btnLabel}</button>
          </div>
        </article>
      `;
    };

    const oldHtml = EXAMS.map((ex) => renderCard(ex, 'data-start-exam')).join('');
    const randHtml = RANDOM_EXAMS.map((ex) => renderCard(ex, 'data-start-random')).join('');
    const studocuHtml = STUDOCU_SETS.map((ex) => renderCard(ex, 'data-start-studocu')).join('');

    app.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <div class="topbar-title">Chọn đề</div>
          <div class="topbar-actions">
            <button class="topbar-btn" data-action="go-all">Làm tất cả</button>
            <button class="topbar-btn ${wrongCount > 0 ? 'wrong' : ''}" data-action="go-wrong">Làm câu sai${wrongCount > 0 ? ` (${wrongCount})` : ''}</button>
          </div>
        </div>
      </header>
      <div class="container">
        <h2 class="section-label">Bộ đề thi cũ</h2>
        <div class="exam-list">${oldHtml}</div>
        <h2 class="section-label spaced">5 đề ngẫu nhiên</h2>
        <div class="exam-list">${randHtml}</div>
        ${studocuHtml ? `<h2 class="section-label spaced">Đề tham khảo Studocu (Đáp án tham khảo)</h2><div class="exam-list">${studocuHtml}</div>` : ''}
      </div>
    `;
  };

  const renderQuiz = () => {
    const s = state.session;
    if (!s) return renderSelect();

    if (s.isWrongMode && (s.questions.length === 0 || state.wrongDone)) {
      app.innerHTML = `
        <header class="topbar">
          <div class="topbar-inner">
            <button class="back-btn" data-action="go-select">← Chọn đề</button>
            <div class="topbar-title">Làm câu sai</div>
          </div>
        </header>
        <div class="container">
          <div class="empty-state">
            <p style="font-size:17px;font-weight:600;color:var(--text);margin:0 0 8px;">Không còn câu sai cần ôn.</p>
            <p style="margin:0 0 20px;">Khi bạn trả lời sai một câu ở bất kỳ đề nào, câu đó sẽ được lưu ở đây và tự đảo vị trí đáp án cho tới khi đúng 3 lần liên tiếp.</p>
            <button class="btn btn-primary" data-action="go-select">Quay lại Chọn đề</button>
          </div>
        </div>
      `;
      return;
    }

    const total = s.questions.length;
    const i = state.index;
    const q = s.questions[i];
    const gradable = isGradable(q);
    const picked = state.selected[i] || null;
    const confirmed = state.confirmed[i] || null;
    const graded = state.graded[i] || null;

    const doneCount =
      state.mode === 'practice'
        ? Object.keys(state.graded).length
        : Object.keys(state.confirmed).length;
    const pct = total ? Math.round(((i + 1) / total) * 100) : 0;

    const modeSwitchHtml = s.allowModeSwitch
      ? `
        <div class="mode-switch" role="tablist" aria-label="Chế độ làm bài">
          <button class="${state.mode === 'practice' ? 'active' : ''}" data-set-mode="practice">Luyện</button>
          <button class="${state.mode === 'exam' ? 'active' : ''}" data-set-mode="exam">Thi thử</button>
        </div>
      `
      : `<span class="pill accent">Câu sai · tự xáo đáp án</span>`;

    const streakBadge = s.isWrongMode
      ? `<span class="pill ${q.streak >= 3 ? 'ok' : 'warn'}">Chuỗi đúng: ${Math.min(q.streak || 0, 3)}/3</span>`
      : '';

    const reviewBadge = !gradable
      ? `<span class="pill warn">Cần rà soát · không chấm tự động</span>`
      : q.status === 'verified'
      ? `<span class="pill ok">Đã kiểm chứng</span>`
      : `<span class="pill">Đáp án tham khảo</span>`;

    const shuffledBadge = !s.isWrongMode && s.shuffled ? `<span class="pill accent">Đã xáo đề</span>` : '';

    const optionsHtml = LETTERS.map((ltr) => {
      const cls = ['opt-btn'];
      let disabled = false;
      if (state.mode === 'practice' && graded) {
        disabled = true;
        if (ltr === q.answer) cls.push('correct');
        else if (ltr === graded.picked && !graded.correct) cls.push('wrong');
      } else if (state.mode === 'exam' && confirmed) {
        disabled = true;
        if (ltr === confirmed) cls.push('confirmed');
      } else if (ltr === picked) {
        cls.push('selected');
      }
      return `
        <button class="${cls.join(' ')}" data-opt="${ltr}" ${disabled ? 'disabled' : ''}>
          <span class="opt-key">${ltr}</span>
          <span>${escapeHtml(q.options[ltr] || '')}</span>
        </button>
      `;
    }).join('');

    let feedbackHtml = '';
    if (!gradable) {
      feedbackHtml = `
        <div class="feedback warn">
          <div class="feedback-title">Câu này chưa được đưa vào chấm tự động</div>
          <div>${escapeHtml(q.note || q.explanation)}</div>
          <div class="feedback-source">Nguồn: ${escapeHtml(q.source)}</div>
        </div>
      `;
    } else if (state.mode === 'practice' && graded) {
      feedbackHtml = `
        <div class="feedback ${graded.correct ? 'ok' : 'bad'}">
          <div class="feedback-title">${graded.correct ? 'Chính xác' : `Chưa đúng — Đáp án đúng là ${q.answer}`}</div>
          <div>${escapeHtml(q.explanation)}</div>
          ${q.note ? `<div style="margin-top:6px;color:var(--warn);">Lưu ý: ${escapeHtml(q.note)}</div>` : ''}
          <div class="feedback-source">Nguồn: ${escapeHtml(q.source)} · ${escapeHtml(statusLabel(q))}</div>
        </div>
      `;
    } else if (state.mode === 'exam' && confirmed) {
      feedbackHtml = `
        <div class="feedback">
          <div class="feedback-title">Đã xác nhận phương án ${confirmed}</div>
          <div>Kết quả và giải thích sẽ hiển thị khi bạn bấm <strong>Nộp bài</strong>.</div>
        </div>
      `;
    }

    let primaryLabel = 'Chấm (Enter)';
    let primaryDisabled = false;
    if (!gradable) {
      primaryLabel = i < total - 1 ? 'Câu tiếp (Enter)' : 'Xong';
      primaryDisabled = i >= total - 1;
    } else if (state.mode === 'practice') {
      if (graded) {
        primaryLabel = i < total - 1 ? 'Câu tiếp (Enter)' : s.isWrongMode ? 'Vòng tiếp theo (Enter)' : 'Xem kết quả (Enter)';
      } else {
        primaryLabel = 'Chấm (Enter)';
        primaryDisabled = !picked;
      }
    } else {
      if (confirmed) {
        primaryLabel = i < total - 1 ? 'Câu tiếp (Enter)' : 'Đã xác nhận';
        primaryDisabled = i >= total - 1;
      } else {
        primaryLabel = 'Xác nhận (Enter)';
        primaryDisabled = !picked;
      }
    }

    const qMapHtml =
      total <= 60
        ? `
      <div class="q-map">
        ${s.questions
          .map((item, idx) => {
            const cls = ['q-dot'];
            if (idx === i) cls.push('current');
            if (!isGradable(item)) cls.push('review');
            else if (state.mode === 'practice' && state.graded[idx]) {
              cls.push(state.graded[idx].correct ? 'correct' : 'wrong');
            } else if (state.mode === 'exam' && state.confirmed[idx]) {
              cls.push('confirmed');
            } else if (state.selected[idx]) {
              cls.push('picked');
            }
            return `<button class="${cls.join(' ')}" data-jump="${idx}">${item.num}</button>`;
          })
          .join('')}
      </div>
    `
        : '';

    const submitExamBtn =
      state.mode === 'exam'
        ? `<button class="btn btn-danger" data-action="submit-exam">Nộp bài</button>`
        : '';

    app.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <button class="back-btn" data-action="go-select">← Chọn đề</button>
          <div class="topbar-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</div>
          ${modeSwitchHtml}
        </div>
      </header>
      <div class="container">
        <div class="progress-row">
          <span>Câu ${i + 1} / ${total}</span>
          <span>${state.mode === 'practice' ? 'Đã chấm' : 'Đã xác nhận'}: ${doneCount} / ${total}</span>
        </div>
        <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>

        <article class="q-card">
          <div class="q-head">
            <span class="q-num">Câu ${q.num}${q.examTitle && s.title !== q.examTitle ? ` · ${escapeHtml(q.examTitle)}` : ''}</span>
            <div class="q-badges">
              ${shuffledBadge}
              ${streakBadge}
              ${reviewBadge}
            </div>
          </div>
          <h1 class="q-text">${escapeHtml(q.question)}</h1>
          <div class="options">${optionsHtml}</div>
          ${feedbackHtml}
        </article>

        <div class="quiz-footer">
          <div class="nav-group">
            <button class="btn" data-action="prev" ${i === 0 ? 'disabled' : ''}>← Trước</button>
            <button class="btn" data-action="next" ${i >= total - 1 ? 'disabled' : ''}>Sau →</button>
          </div>
          <div class="nav-group">
            <button class="btn btn-primary" data-action="primary-enter" ${primaryDisabled ? 'disabled' : ''}>${primaryLabel}</button>
            ${submitExamBtn}
          </div>
        </div>

        <div class="hint">
          ${state.mode === 'practice'
            ? 'Bấm chuột để chọn hoặc đổi đáp án · Nhấn Enter để chấm và hiện giải thích'
            : 'Bấm chuột để chọn hoặc đổi đáp án · Nhấn Enter để xác nhận · Bấm Nộp bài để xem kết quả'}
        </div>

        ${qMapHtml}
      </div>
    `;
  };

  const renderResult = () => {
    const s = state.session;
    if (!s) return renderSelect();
    const gradableQs = s.questions
      .map((q, idx) => ({ q, idx, res: state.graded[idx] }))
      .filter((x) => isGradable(x.q));
    const right = gradableQs.filter((x) => x.res && x.res.correct).length;
    const total = gradableQs.length;
    const score10 = total ? ((right / total) * 10).toFixed(2) : '0.00';

    const reviewHtml = gradableQs
      .map(({ q, res }) => {
        const picked = res ? res.picked : null;
        const ok = res ? res.correct : false;
        return `
          <div class="review-item ${ok ? 'correct' : 'wrong'}">
            <div style="font-weight:600;margin-bottom:6px;">Câu ${q.num}: ${escapeHtml(q.question)}</div>
            <div style="font-size:14px;margin-bottom:6px;">
              Bạn chọn: <strong>${picked ? `${picked}. ${escapeHtml(q.options[picked])}` : 'Chưa trả lời'}</strong>
              ${ok ? '' : `<br/>Đáp án đúng: <strong style="color:var(--ok);">${q.answer}. ${escapeHtml(q.options[q.answer])}</strong>`}
            </div>
            <div style="font-size:13.5px;color:var(--text-muted);">${escapeHtml(q.explanation)}</div>
            <div class="feedback-source">Nguồn: ${escapeHtml(q.source)}</div>
          </div>
        `;
      })
      .join('');

    app.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <button class="back-btn" data-action="go-select">← Chọn đề</button>
          <div class="topbar-title">Kết quả · ${escapeHtml(s.title)}</div>
        </div>
      </header>
      <div class="container">
        <div class="result-summary">
          <div class="result-score">${score10} / 10</div>
          <div class="result-sub">Đúng ${right} / ${total} câu đủ điều kiện chấm</div>
          <div class="result-actions">
            <button class="btn btn-primary" data-action="retry">Làm lại bộ này</button>
            <button class="btn" data-action="go-wrong">Làm câu sai</button>
            <button class="btn" data-action="go-select">Chọn đề khác</button>
          </div>
        </div>
        ${reviewHtml}
      </div>
    `;
  };

  const render = () => {
    persistCurrentProgress();
    persistActiveState();
    if (state.view === 'select') renderSelect();
    else if (state.view === 'quiz') renderQuiz();
    else if (state.view === 'result') renderResult();
  };

  // Checkbox change handler for per-exam "Xáo đề" toggle
  app.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-shuffle-pref]');
    if (!input) return;
    const examId = input.dataset.shufflePref;
    state.shufflePrefs[examId] = input.checked;
    const label = input.closest('.shuffle-toggle');
    if (label) label.classList.toggle('checked', input.checked);
  });

  // Button click delegation
  app.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;

    const action = btn.dataset.action;
    if (action === 'go-select') {
      state.view = 'select';
      render();
      return;
    }
    if (action === 'go-all') {
      startSession(
        'Làm tất cả',
        UNIQUE_POOL.map((q, idx) => ({ ...q, num: idx + 1 })),
        { key: 'all', mode: 'practice' }
      );
      return;
    }
    if (action === 'go-wrong') {
      const wrongs = getWrongQuestionsShuffled();
      startSession(
        'Làm câu sai',
        wrongs.map((q, idx) => ({ ...q, num: idx + 1 })),
        { key: 'wrong', mode: 'practice', isWrongMode: true }
      );
      return;
    }
    if (action === 'prev' && state.index > 0) {
      state.index -= 1;
      render();
      return;
    }
    if (action === 'next' && state.session && state.index < state.session.questions.length - 1) {
      state.index += 1;
      render();
      return;
    }
    if (action === 'primary-enter') {
      handlePrimaryEnter();
      return;
    }
    if (action === 'submit-exam') {
      submitExam();
      return;
    }
    if (action === 'retry' && state.session) {
      const baseDef = getSessionDefByKey(state.session.key);
      if (baseDef) {
        startSession(baseDef.title, baseDef.questions, {
          key: baseDef.key,
          mode: state.mode,
          isWrongMode: baseDef.isWrongMode,
          shuffle: state.session.shuffled,
          reset: true,
        });
      }
      return;
    }

    if (btn.dataset.resetExam) {
      const def = getSessionDefByKey(btn.dataset.resetExam);
      if (def) {
        startSession(def.title, def.questions, {
          key: def.key,
          mode: 'practice',
          shuffle: !!state.shufflePrefs[def.key],
          reset: true,
        });
      }
      return;
    }

    if (btn.dataset.startExam) {
      const ex = EXAMS.find((x) => x.id === btn.dataset.startExam);
      if (ex) {
        startSession(ex.title, ex.questions.map((q) => ({ ...q })), {
          key: ex.id,
          mode: 'practice',
          shuffle: !!state.shufflePrefs[ex.id],
          preferQuiz: true,
        });
      }
      return;
    }
    if (btn.dataset.startRandom) {
      const ex = RANDOM_EXAMS.find((x) => x.id === btn.dataset.startRandom);
      if (ex) {
        startSession(ex.title, ex.questions.map((q) => ({ ...q })), {
          key: ex.id,
          mode: 'practice',
          shuffle: !!state.shufflePrefs[ex.id],
          preferQuiz: true,
        });
      }
      return;
    }
    if (btn.dataset.startStudocu) {
      const ex = STUDOCU_SETS.find((x) => x.id === btn.dataset.startStudocu);
      if (ex) {
        startSession(ex.title, ex.questions.map((q) => ({ ...q })), {
          key: ex.id,
          mode: 'practice',
          shuffle: !!state.shufflePrefs[ex.id],
          preferQuiz: true,
        });
      }
      return;
    }
    if (btn.dataset.opt) {
      handleSelectOption(btn.dataset.opt);
      return;
    }
    if (btn.dataset.jump !== undefined) {
      state.index = Number(btn.dataset.jump);
      render();
      return;
    }
    if (btn.dataset.setMode) {
      const nextMode = btn.dataset.setMode;
      if (nextMode !== state.mode) {
        state.mode = nextMode;
        state.graded = {};
        state.confirmed = {};
        render();
      }
    }
  });

  // Restore active session on refresh, otherwise open directly to "Chọn đề"
  const active = loadJson(ACTIVE_KEY, null);
  if (active && (active.view === 'quiz' || active.view === 'result') && active.sessionKey) {
    const def = getSessionDefByKey(active.sessionKey);
    if (def) {
      startSession(def.title, def.questions, {
        key: def.key,
        mode: active.mode === 'exam' ? 'exam' : 'practice',
        isWrongMode: def.isWrongMode,
      });
    } else {
      state.view = 'select';
      render();
    }
  } else {
    state.view = 'select';
    render();
  }
})();
