(() => {
  'use strict';

  const STORAGE_KEY = 'cnxhkh_quiz_wrong_v1';
  const PROGRESS_KEY = 'cnxhkh_quiz_progress_v1';
  const ACTIVE_KEY = 'cnxhkh_quiz_active_v1';
  const EXAMS = Array.isArray(window.CNXHKH_EXAMS) ? window.CNXHKH_EXAMS : [];

  const normText = (s) =>
    (s || '')
      .toLowerCase()
      .normalize('NFC')
      .replace(/[^a-z0-9àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]+/g, ' ')
      .trim();

  const isGradable = (q) =>
    q && (q.status === 'verified' || q.status === 'ref') && ['A', 'B', 'C', 'D'].includes(q.answer);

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

  // Deterministic PRNG for 5 stable random exams from verified old-exam questions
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

  function shuffleWithSeed(arr, seed) {
    const out = arr.slice();
    const rand = mulberry32(seed);
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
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

  // Wrong-answer tracker: keeps question until 3 consecutive correct answers; 1 wrong resets streak to 0
  const loadWrongStore = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  };

  const saveWrongStore = (store) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      // ignore storage quota errors
    }
  };

  let wrongStore = loadWrongStore();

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

  let progressStore = loadJson(PROGRESS_KEY, {});

  const getSessionProgress = (sessionKey) => {
    if (!sessionKey) return null;
    const p = progressStore[sessionKey];
    if (!p || typeof p !== 'object') return null;
    return p;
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
    if (state.session.isWrongMode) return; // wrong pool is tracked via wrongStore
    progressStore[state.session.key] = {
      mode: state.mode,
      index: state.index,
      selected: state.selected,
      confirmed: state.confirmed,
      graded: state.graded,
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
    } else if (state.view === 'select') {
      saveJson(ACTIVE_KEY, { view: 'select' });
    } else {
      try {
        localStorage.removeItem(ACTIVE_KEY);
      } catch {
        // ignore
      }
    }
  };

  const recordAttempt = (q, isCorrect) => {
    if (!isGradable(q)) return;
    const key = normText(q.question);
    if (!isCorrect) {
      wrongStore[key] = { id: q.id, streak: 0, updatedAt: Date.now() };
      saveWrongStore(wrongStore);
      return;
    }
    if (wrongStore[key]) {
      const next = (wrongStore[key].streak || 0) + 1;
      if (next >= 3) {
        delete wrongStore[key];
      } else {
        wrongStore[key] = { id: q.id, streak: next, updatedAt: Date.now() };
      }
      saveWrongStore(wrongStore);
    }
  };

  const getWrongQuestions = () => {
    const items = [];
    for (const [key, meta] of Object.entries(wrongStore)) {
      if (!meta || (meta.streak || 0) >= 3) continue;
      let q = BY_ID.get(meta.id);
      if (!q) {
        q = UNIQUE_POOL.find((item) => normText(item.question) === key);
      }
      if (q && isGradable(q)) {
        items.push({ ...q, streak: meta.streak || 0 });
      }
    }
    return items;
  };

  // App state
  const state = {
    view: 'home', // home | select | quiz | result
    session: null,
    mode: 'practice', // practice | exam
    index: 0,
    selected: {},   // qIndex -> 'A'|'B'|'C'|'D' (clicking only selects/changes)
    confirmed: {},  // qIndex -> 'A'|'B'|'C'|'D' (Enter in exam mode)
    graded: {},     // qIndex -> { picked, correct } (Enter in practice mode)
    wrongDone: false,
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
        questions: getWrongQuestions().map((q, idx) => ({ ...q, num: idx + 1 })),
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
    return null;
  };

  const startSession = (title, questions, options = {}) => {
    const key = options.key || null;
    const saved = !options.reset && !options.isWrongMode ? getSessionProgress(key) : null;
    if (options.reset && key) {
      clearSessionProgress(key);
    }

    state.session = {
      key,
      title,
      questions,
      isWrongMode: !!options.isWrongMode,
      allowModeSwitch: !options.isWrongMode,
    };

    if (saved && Array.isArray(questions) && questions.length > 0) {
      state.mode = saved.mode === 'exam' ? 'exam' : 'practice';
      const maxIdx = Math.max(0, questions.length - 1);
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
    // Clicking ONLY selects or changes selection
    state.selected[i] = letter;
    render();
  };

  const gradeCurrentPractice = () => {
    const i = state.index;
    const q = state.session.questions[i];
    if (!q) return;

    if (!isGradable(q)) {
      // Advance past non-gradable question
      if (i < state.session.questions.length - 1) {
        state.index = i + 1;
        render();
      }
      return;
    }

    if (state.graded[i]) {
      // Already graded: Enter advances
      if (state.session.isWrongMode) {
        // Check if current question is mastered (streak >= 3) or move to next
        if (i < state.session.questions.length - 1) {
          state.index = i + 1;
        } else {
          // Reload remaining wrong items
          const remaining = getWrongQuestions();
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
      const key = normText(q.question);
      q.streak = wrongStore[key] ? wrongStore[key].streak : 3;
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
    // Grade every gradable question using confirmed or selected choice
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
    if (state.mode === 'practice') {
      gradeCurrentPractice();
    } else {
      confirmCurrentExam();
    }
  };

  // Global keyboard shortcuts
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
  const renderHome = () => {
    app.innerHTML = `
      <section class="home">
        <div class="home-actions">
          <button class="home-btn" data-action="go-select">Chọn đề</button>
          <button class="home-btn" data-action="go-all">Làm tất cả</button>
          <button class="home-btn" data-action="go-wrong">Làm câu sai</button>
        </div>
      </section>
    `;
  };

  const renderSelect = () => {
    const renderCard = (ex, attrName) => {
      const gradable = ex.questions.filter(isGradable).length;
      const reviewCount = ex.questions.length - gradable;
      const saved = getSessionProgress(ex.id);
      const done = countDone(saved);
      const extraBadges = [];
      if (done > 0) {
        extraBadges.push(
          `<span class="pill ok">${saved.view === 'result' ? 'Đã nộp' : `Đang làm: ${done}/${ex.questions.length}`}</span>`
        );
      }
      if (ex.kind === 'exam' && ex.questions.length < ex.totalOriginal) {
        extraBadges.push(`<span class="pill warn">Thiếu câu: ${ex.questions.length}/${ex.totalOriginal}</span>`);
      }
      if (ex.kind === 'exam' && reviewCount > 0) {
        extraBadges.push(`<span class="pill warn">${reviewCount} câu cần rà soát</span>`);
      }
      const btnLabel = done > 0 && saved.view !== 'result' ? 'Tiếp tục' : 'Bắt đầu';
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
            ${resetBtn}
            <button class="start-btn" ${attrName}="${escapeHtml(ex.id)}">${btnLabel}</button>
          </div>
        </article>
      `;
    };

    const oldHtml = EXAMS.map((ex) => renderCard(ex, 'data-start-exam')).join('');
    const randHtml = RANDOM_EXAMS.map((ex) => renderCard(ex, 'data-start-random')).join('');

    app.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <button class="back-btn" data-action="go-home">← Trang chủ</button>
          <div class="topbar-title">Chọn đề</div>
        </div>
      </header>
      <div class="container">
        <h2 class="section-label">Bộ đề thi cũ</h2>
        <div class="exam-list">${oldHtml}</div>
        <h2 class="section-label spaced">5 đề ngẫu nhiên</h2>
        <div class="exam-list">${randHtml}</div>
      </div>
    `;
  };

  const renderQuiz = () => {
    const s = state.session;
    if (!s) return renderHome();

    if (s.isWrongMode && (s.questions.length === 0 || state.wrongDone)) {
      app.innerHTML = `
        <header class="topbar">
          <div class="topbar-inner">
            <button class="back-btn" data-action="go-home">← Trang chủ</button>
            <div class="topbar-title">Làm câu sai</div>
          </div>
        </header>
        <div class="container">
          <div class="empty-state">
            <p style="font-size:17px;font-weight:600;color:var(--text);margin:0 0 8px;">Không còn câu sai cần ôn.</p>
            <p style="margin:0 0 20px;">Khi bạn trả lời sai một câu ở bất kỳ chế độ nào, câu đó sẽ được lưu ở đây cho tới khi bạn trả lời đúng 3 lần liên tiếp.</p>
            <button class="btn btn-primary" data-action="go-select">Chọn đề</button>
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
      : `<span class="pill accent">Luyện câu sai (đúng 3 lần liên tiếp)</span>`;

    const streakBadge = s.isWrongMode
      ? `<span class="pill ${q.streak >= 3 ? 'ok' : 'warn'}">Chuỗi đúng: ${Math.min(q.streak || 0, 3)}/3</span>`
      : '';

    const reviewBadge = !gradable
      ? `<span class="pill warn">Cần rà soát · không chấm tự động</span>`
      : q.status === 'verified'
      ? `<span class="pill ok">Đã kiểm chứng</span>`
      : `<span class="pill">Đáp án tham khảo</span>`;

    const optionsHtml = ['A', 'B', 'C', 'D']
      .map((ltr) => {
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
      })
      .join('');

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
        primaryLabel = i < total - 1 ? 'Câu tiếp (Enter)' : s.isWrongMode ? 'Kiểm tra lại câu còn lại (Enter)' : 'Xem kết quả (Enter)';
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
          <button class="back-btn" data-action="${s.isWrongMode ? 'go-home' : 'go-select'}">← Quay lại</button>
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
    if (!s) return renderHome();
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
          <button class="back-btn" data-action="go-home">← Trang chủ</button>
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
    if (state.view === 'home') renderHome();
    else if (state.view === 'select') renderSelect();
    else if (state.view === 'quiz') renderQuiz();
    else if (state.view === 'result') renderResult();
  };

  // Event delegation
  app.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;

    const action = btn.dataset.action;
    if (action === 'go-home') {
      state.view = 'home';
      render();
      return;
    }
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
      const wrongs = getWrongQuestions();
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
      startSession(state.session.title, state.session.questions, {
        key: state.session.key,
        mode: state.mode,
        isWrongMode: state.session.isWrongMode,
        reset: true,
      });
      return;
    }

    if (btn.dataset.resetExam) {
      const def = getSessionDefByKey(btn.dataset.resetExam);
      if (def) {
        startSession(def.title, def.questions, { key: def.key, mode: 'practice', reset: true });
      }
      return;
    }

    if (btn.dataset.startExam) {
      const ex = EXAMS.find((x) => x.id === btn.dataset.startExam);
      if (ex) startSession(ex.title, ex.questions.map((q) => ({ ...q })), { key: ex.id, mode: 'practice', preferQuiz: true });
      return;
    }
    if (btn.dataset.startRandom) {
      const ex = RANDOM_EXAMS.find((x) => x.id === btn.dataset.startRandom);
      if (ex) startSession(ex.title, ex.questions.map((q) => ({ ...q })), { key: ex.id, mode: 'practice', preferQuiz: true });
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

  // Restore exact active view/session on page refresh
  const active = loadJson(ACTIVE_KEY, null);
  if (active && active.view === 'select') {
    state.view = 'select';
    render();
  } else if (active && (active.view === 'quiz' || active.view === 'result') && active.sessionKey) {
    const def = getSessionDefByKey(active.sessionKey);
    if (def) {
      startSession(def.title, def.questions, {
        key: def.key,
        mode: active.mode === 'exam' ? 'exam' : 'practice',
        isWrongMode: def.isWrongMode,
      });
    } else {
      render();
    }
  } else {
    render();
  }
})();
