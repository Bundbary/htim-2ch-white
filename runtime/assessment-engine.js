const DEFAULT_SCORM_12_SUSPEND_LIMIT_BYTES = 4096;

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null) return [];
  return [value];
}

function stableString(value) {
  if (value === undefined || value === null) return '';
  return String(value);
}

function shuffleCopy(items, rng = Math.random) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function masteryThreshold(spec) {
  const scoring = spec?.scoring ?? {};
  if (Number.isFinite(scoring.masteryScorePct)) return clamp01(scoring.masteryScorePct / 100);
  if (Number.isFinite(scoring.masteryScaled)) return clamp01(scoring.masteryScaled);
  if (Number.isFinite(scoring.masteryScore)) return clamp01(scoring.masteryScore);
  return 0.8;
}

function responseForQuestion(responses, question) {
  if (!responses || !question) return undefined;
  if (Object.prototype.hasOwnProperty.call(responses, question.id)) return responses[question.id];
  if (Object.prototype.hasOwnProperty.call(responses, String(question.id))) return responses[String(question.id)];
  return undefined;
}

function normalizeQuestionId(question, index = 0) {
  return stableString(question?.id || question?.key || `q${index + 1}`);
}

function scoreChoiceQuestion(question, response) {
  const selected = new Set(asArray(response).map(stableString));
  const correct = new Set((question.options ?? []).filter((option) => option.correct).map((option) => stableString(option.id)));
  if (!correct.size) return { score: 0, success: false, response: Array.from(selected) };
  if (correct.size === 1) {
    const value = Array.from(selected)[0] ?? '';
    const success = selected.size === 1 && correct.has(value);
    return { score: success ? 1 : 0, success, response: value };
  }
  const hits = Array.from(selected).filter((id) => correct.has(id)).length;
  const falsePositives = Array.from(selected).filter((id) => !correct.has(id)).length;
  const score = clamp01((hits - falsePositives) / correct.size);
  return { score, success: score === 1, response: Array.from(selected) };
}

function scoreOrderingQuestion(question, response) {
  const expected = (question.sequence ?? []).map(stableString);
  const actual = asArray(response).map(stableString);
  if (!expected.length) return { score: 0, success: false, response: actual };
  const correct = expected.reduce((count, item, index) => count + (actual[index] === item ? 1 : 0), 0);
  const score = correct / expected.length;
  return { score, success: score === 1, response: actual };
}

function scoreMatchingQuestion(question, response) {
  const pairs = question.pairs ?? [];
  if (!pairs.length) return { score: 0, success: false, response: response ?? {} };
  const actual = response ?? {};
  const correct = pairs.reduce((count, pair) => {
    const left = stableString(pair.left);
    const expectedRight = stableString(pair.right);
    if (Array.isArray(actual)) {
      const found = actual.find((entry) => stableString(entry?.left) === left);
      return count + (stableString(found?.right) === expectedRight ? 1 : 0);
    }
    return count + (stableString(actual[left]) === expectedRight ? 1 : 0);
  }, 0);
  const score = correct / pairs.length;
  return { score, success: score === 1, response: actual };
}

export function normalizeAssessmentSpec(spec = {}) {
  const bank = Array.isArray(spec.bank) ? spec.bank.map((question, index) => ({ ...question, id: normalizeQuestionId(question, index) })) : [];
  const drawCount = Number.isFinite(spec.drawCount) && spec.drawCount > 0 ? Math.min(spec.drawCount, bank.length) : bank.length;
  return {
    title: spec.title || 'Assessment',
    bank,
    scoring: { weighting: 'equal', partialCredit: true, ...(spec.scoring ?? {}) },
    gates: { passGates: 'completion', retakesAllowed: false, maxRetakes: 0, firstTryTracked: false, ...(spec.gates ?? {}) },
    randomize: !!spec.randomize,
    drawCount,
    reviewMode: spec.reviewMode ?? false,
    ui: spec.ui ?? {},
  };
}

export function selectQuestions(spec = {}, { rng = Math.random } = {}) {
  const normalized = normalizeAssessmentSpec(spec);
  const bank = normalized.randomize ? shuffleCopy(normalized.bank, rng) : normalized.bank.slice();
  return bank.slice(0, normalized.drawCount);
}

export function scoreQuestion(question, response) {
  const itemType = question?.itemType || question?.type || 'scenario_mcq';
  if (['scenario_mcq', 'mcq', 'mc', 'single_choice', 'multiple_choice'].includes(itemType)) return scoreChoiceQuestion(question, response);
  if (itemType === 'ordering') return scoreOrderingQuestion(question, response);
  if (itemType === 'matching') return scoreMatchingQuestion(question, response);
  return scoreChoiceQuestion(question, response);
}

function scormInteractionTypeForQuestion(question) {
  const itemType = question?.itemType || question?.type || 'scenario_mcq';
  if (['scenario_mcq', 'mcq', 'mc', 'single_choice', 'multiple_choice'].includes(itemType)) return 'choice';
  if (itemType === 'ordering') return 'sequencing';
  if (itemType === 'matching') return 'matching';
  return 'fill-in';
}

export function scoreAssessment(spec = {}, responses = {}, questions = null) {
  const normalized = normalizeAssessmentSpec(spec);
  const selected = questions ?? selectQuestions(normalized, { rng: () => 0 });
  const items = selected.map((question) => {
    const scored = scoreQuestion(question, responseForQuestion(responses, question));
    return {
      questionId: question.id,
      itemType: question.itemType || question.type || 'scenario_mcq',
      response: scored.response,
      score: scored.score,
      success: scored.success,
    };
  });
  const raw = items.reduce((sum, item) => sum + item.score, 0);
  const max = items.length || 1;
  const scaled = Number((raw / max).toFixed(4));
  const threshold = masteryThreshold(normalized);
  return {
    items,
    correctCount: items.filter((item) => item.success).length,
    questionCount: items.length,
    passed: scaled >= threshold,
    masteryThreshold: threshold,
    score: { raw: Number(raw.toFixed(4)), min: 0, max, scaled },
  };
}

export function serializeAssessmentState(snapshot, limitBytes = DEFAULT_SCORM_12_SUSPEND_LIMIT_BYTES) {
  const serialized = JSON.stringify(snapshot ?? {});
  const bytes = typeof Buffer !== 'undefined' ? Buffer.byteLength(serialized, 'utf8') : new TextEncoder().encode(serialized).length;
  if (bytes > limitBytes) throw new RangeError(`Assessment state ${bytes} bytes exceeds ${limitBytes} byte SCORM 1.2 suspend_data budget`);
  return { serialized, bytes };
}

export class AssessmentSession {
  constructor(spec = {}, ctx = {}, hooks = {}, options = {}) {
    this.spec = normalizeAssessmentSpec(spec);
    this.ctx = { ...ctx };
    this.hooks = hooks ?? {};
    this.rng = options.rng ?? Math.random;
    this.now = options.now ?? (() => new Date().toISOString());
    this.attempts = Array.isArray(ctx.learnerState?.attempts) ? ctx.learnerState.attempts.slice() : [];
    this.currentAttempt = null;
    this.completed = !!ctx.learnerState?.completed;
  }

  canRetake() {
    if (!this.spec.gates.retakesAllowed) return false;
    if (this.spec.gates.maxRetakes === null || this.spec.gates.maxRetakes === undefined) return true;
    const failures = this.attempts.filter((attempt) => !attempt.passed).length;
    return failures <= Number(this.spec.gates.maxRetakes);
  }

  quizObject() {
    return { type: 'quiz', id: this.ctx.sceneId || this.ctx.attemptId || 'assessment', name: this.spec.title };
  }

  emitTracking(intent) {
    if (typeof this.hooks.emitTracking === 'function') return this.hooks.emitTracking(intent);
    return undefined;
  }

  setGateState(state) {
    if (typeof this.hooks.setGateState === 'function') return this.hooks.setGateState(state);
    return undefined;
  }

  persistState(snapshot = this.snapshot()) {
    serializeAssessmentState(snapshot);
    if (typeof this.hooks.persistState === 'function') return this.hooks.persistState(snapshot);
    return undefined;
  }

  startAttempt() {
    const attemptNumber = this.attempts.length + 1;
    this.currentAttempt = {
      id: this.ctx.attemptId ? `${this.ctx.attemptId}:${attemptNumber}` : `attempt-${attemptNumber}`,
      attemptNumber,
      startedAt: this.now(),
      questions: selectQuestions(this.spec, { rng: this.rng }).map((question) => question.id),
      responses: {},
    };
    this.emitTracking({
      verb: 'attempted',
      object: this.quizObject(),
      source: 'interaction',
      result: { attempt: attemptNumber },
    });
    this.setGateState({ status: 'in-progress', attempt: attemptNumber });
    this.persistState();
    return this.currentAttempt;
  }

  submit(responses = {}) {
    if (!this.currentAttempt) this.startAttempt();
    this.currentAttempt.responses = { ...responses };
    const questionsById = new Map(this.spec.bank.map((question) => [question.id, question]));
    const selectedQuestions = this.currentAttempt.questions.map((id) => questionsById.get(id)).filter(Boolean);
    const result = scoreAssessment(this.spec, responses, selectedQuestions);

    for (const item of result.items) {
      const question = questionsById.get(item.questionId);
      this.emitTracking({
        verb: 'answered',
        object: { type: 'interaction', id: item.questionId, name: question?.stem || item.questionId },
        source: 'interaction',
        scormInteractionType: scormInteractionTypeForQuestion(question),
        result: {
          response: item.response,
          success: item.success,
          score: { raw: item.score, min: 0, max: 1, scaled: item.score },
        },
      });
    }

    this.emitTracking({
      verb: 'scored',
      object: this.quizObject(),
      source: 'interaction',
      result: { score: result.score, success: result.passed },
    });

    const passedOrFailed = result.passed ? 'passed' : 'failed';
    this.emitTracking({
      verb: passedOrFailed,
      object: this.quizObject(),
      source: 'interaction',
      result: { success: result.passed, completion: result.passed, score: result.score },
      affectsCompletion: true,
    });

    const completedAt = this.now();
    const attemptRecord = {
      id: this.currentAttempt.id,
      attemptNumber: this.currentAttempt.attemptNumber,
      questionIds: this.currentAttempt.questions,
      responses: this.currentAttempt.responses,
      score: result.score,
      passed: result.passed,
      completedAt,
    };
    this.attempts.push(attemptRecord);
    this.currentAttempt = null;

    if (result.passed && this.spec.gates.passGates === 'completion') {
      this.completed = true;
      this.emitTracking({
        verb: 'completed',
        object: this.quizObject(),
        source: 'interaction',
        result: { completion: true, success: true, score: result.score },
        affectsCompletion: true,
      });
      this.setGateState({ status: 'completed', result });
    } else if (result.passed) {
      this.setGateState({ status: 'passed', result });
    } else if (this.canRetake()) {
      this.setGateState({ status: 'retake-available', result });
    } else {
      this.setGateState({ status: 'failed', result });
    }

    const snapshot = this.snapshot();
    this.persistState(snapshot);
    if (typeof this.hooks.onComplete === 'function') this.hooks.onComplete(result);
    return result;
  }

  snapshot() {
    return {
      version: 1,
      specTitle: this.spec.title,
      completed: this.completed,
      attempts: this.attempts.map((attempt) => ({
        id: attempt.id,
        attemptNumber: attempt.attemptNumber,
        questionIds: attempt.questionIds,
        responses: attempt.responses,
        score: attempt.score,
        passed: attempt.passed,
        completedAt: attempt.completedAt,
      })),
      currentAttempt: this.currentAttempt ? {
        id: this.currentAttempt.id,
        attemptNumber: this.currentAttempt.attemptNumber,
        questions: this.currentAttempt.questions,
        responses: this.currentAttempt.responses,
        startedAt: this.currentAttempt.startedAt,
      } : null,
    };
  }
}

function renderChoice(question) {
  const options = question.options ?? [];
  return options.map((option) => `
    <label class="lh-assessment-option">
      <input type="radio" name="${question.id}" value="${option.id}">
      <span>${escapeHtml(option.label ?? option.id)}</span>
    </label>`).join('');
}

function renderOrdering(question) {
  const sequence = question.sequence ?? [];
  const choices = sequence.map((item) => `<option value="${escapeAttr(item)}">${escapeHtml(item)}</option>`).join('');
  return sequence.map((item, index) => `
    <label class="lh-assessment-order-row">
      <span>${index + 1}</span>
      <select name="${question.id}[]"><option value="">Choose…</option>${choices}</select>
    </label>`).join('');
}

function renderMatching(question) {
  const pairs = question.pairs ?? [];
  const choices = pairs.map((pair) => `<option value="${escapeAttr(pair.right)}">${escapeHtml(pair.right)}</option>`).join('');
  return pairs.map((pair) => `
    <label class="lh-assessment-match-row">
      <span>${escapeHtml(pair.left)}</span>
      <select name="${question.id}:${escapeAttr(pair.left)}"><option value="">Choose…</option>${choices}</select>
    </label>`).join('');
}

function escapeHtml(value) {
  return stableString(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/'/g, '&#39;');
}

function collectResponses(form, spec) {
  const data = new FormData(form);
  const responses = {};
  for (const question of spec.bank) {
    if (question.itemType === 'ordering') responses[question.id] = data.getAll(`${question.id}[]`).filter(Boolean);
    else if (question.itemType === 'matching') {
      responses[question.id] = {};
      for (const pair of question.pairs ?? []) responses[question.id][pair.left] = data.get(`${question.id}:${pair.left}`) || '';
    } else responses[question.id] = data.get(question.id) || '';
  }
  return responses;
}

export function mountAssessment(el, spec, ctx = {}, hooks = {}) {
  if (!el) throw new TypeError('mountAssessment requires a mount element');
  const session = new AssessmentSession(spec, ctx, hooks);
  const normalized = session.spec;
  session.startAttempt();
  el.innerHTML = `
    <form class="lh-assessment" novalidate>
      <header class="lh-assessment-header">
        <p class="lh-eyebrow">Final assessment</p>
        <h2>${escapeHtml(normalized.title)}</h2>
        <p>${normalized.bank.length} questions · pass at ${Math.round(masteryThreshold(normalized) * 100)}%.</p>
      </header>
      ${normalized.bank.map((question, index) => `
        <fieldset class="lh-assessment-question" data-question-id="${escapeAttr(question.id)}">
          <legend>${index + 1}. ${escapeHtml(question.stem ?? question.id)}</legend>
          ${question.itemType === 'ordering' ? renderOrdering(question) : question.itemType === 'matching' ? renderMatching(question) : renderChoice(question)}
        </fieldset>`).join('')}
      <button class="lh-cta" type="submit">Submit assessment</button>
      <output class="lh-assessment-result" aria-live="polite"></output>
    </form>`;
  const form = el.querySelector('form');
  const output = el.querySelector('output');
  const onSubmit = (event) => {
    event.preventDefault();
    const result = session.submit(collectResponses(form, normalized));
    output.textContent = result.passed ? `Passed: ${Math.round(result.score.scaled * 100)}%` : `Not yet: ${Math.round(result.score.scaled * 100)}%. Review feedback and try again.`;
  };
  form.addEventListener('submit', onSubmit);
  return {
    session,
    destroy() {
      form.removeEventListener('submit', onSubmit);
      el.innerHTML = '';
    },
  };
}
