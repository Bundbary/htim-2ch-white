/* assessment-stub.js — real LHAssessment mount implementation for the frozen mountAssessment seam.
 *
 * Contract: docs/team-comms/mountAssessment-contract-v1.md
 *   window.LHAssessment.mount(el, spec, ctx, hooks) -> { destroy() }
 *
 * This file intentionally remains a classic script (not type="module") because course.html must keep
 * file:// smoke quiet and because boot.js expects window.LHAssessment synchronously.
 */
(function () {
  const DEFAULT_SCORM_12_SUSPEND_LIMIT_BYTES = 4096;

  function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
  }

  function asArray(value) {
    if (Array.isArray(value)) return value;
    if (value === undefined || value === null || value === '') return [];
    return [value];
  }

  function stableString(value) {
    if (value === undefined || value === null) return '';
    return String(value);
  }

  function escapeHtml(value) {
    return stableString(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/'/g, '&#39;');
  }

  function shuffleCopy(items, rng) {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function byteLength(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  function serializeAssessmentState(snapshot, limitBytes) {
    const serialized = JSON.stringify(snapshot || {});
    const bytes = byteLength(serialized);
    const limit = limitBytes || DEFAULT_SCORM_12_SUSPEND_LIMIT_BYTES;
    if (bytes > limit) throw new RangeError(`Assessment state ${bytes} bytes exceeds ${limit} byte SCORM 1.2 suspend_data budget`);
    return { serialized, bytes };
  }

  function normalizeQuestionId(question, index) {
    return stableString(question && (question.id || question.key)) || `q${index + 1}`;
  }

  function normalizeAssessmentSpec(spec) {
    const src = spec || {};
    const bank = Array.isArray(src.bank) ? src.bank.map((question, index) => ({ ...question, id: normalizeQuestionId(question, index) })) : [];
    const requestedDraw = Number.isFinite(src.drawCount) && src.drawCount > 0 ? src.drawCount : bank.length;
    return {
      title: src.title || 'Assessment',
      bank,
      scoring: { weighting: 'equal', partialCredit: true, ...(src.scoring || {}) },
      gates: { passGates: 'completion', retakesAllowed: false, maxRetakes: 0, firstTryTracked: false, ...(src.gates || {}) },
      randomize: !!src.randomize,
      drawCount: Math.min(requestedDraw, bank.length),
      reviewMode: src.reviewMode || false,
      ui: src.ui || {},
    };
  }

  function masteryThreshold(spec) {
    const scoring = (spec && spec.scoring) || {};
    if (Number.isFinite(scoring.masteryScorePct)) return clamp01(scoring.masteryScorePct / 100);
    if (Number.isFinite(scoring.masteryScaled)) return clamp01(scoring.masteryScaled);
    if (Number.isFinite(scoring.masteryScore)) return clamp01(scoring.masteryScore);
    return 0.8;
  }

  function selectedQuestions(spec, rng) {
    const bank = spec.randomize ? shuffleCopy(spec.bank, rng) : spec.bank.slice();
    return bank.slice(0, spec.drawCount).map((question) => {
      const options = Array.isArray(question.options) ? question.options : [];
      return { ...question, options: spec.randomize ? shuffleCopy(options, rng) : options.slice() };
    });
  }

  function responseForQuestion(responses, question) {
    if (!responses || !question) return undefined;
    if (Object.prototype.hasOwnProperty.call(responses, question.id)) return responses[question.id];
    if (Object.prototype.hasOwnProperty.call(responses, String(question.id))) return responses[String(question.id)];
    return undefined;
  }

  function scoreChoiceQuestion(question, response) {
    const selected = new Set(asArray(response).map(stableString));
    const correct = new Set(((question && question.options) || []).filter((option) => option.correct).map((option) => stableString(option.id)));
    if (!correct.size) return { score: 0, success: false, response: Array.from(selected), skipped: true };
    if (correct.size === 1) {
      const value = Array.from(selected)[0] || '';
      const success = selected.size === 1 && correct.has(value);
      return { score: success ? 1 : 0, success, response: value || null };
    }
    const hits = Array.from(selected).filter((id) => correct.has(id)).length;
    const falsePositives = Array.from(selected).filter((id) => !correct.has(id)).length;
    const score = clamp01((hits - falsePositives) / correct.size);
    return { score, success: score === 1, response: Array.from(selected) };
  }

  function scoreOrderingQuestion(question, response) {
    const expected = ((question && question.sequence) || []).map(stableString);
    const actual = asArray(response).map(stableString);
    if (!expected.length) return { score: 0, success: false, response: actual, skipped: true };
    const correct = expected.reduce((count, item, index) => count + (actual[index] === item ? 1 : 0), 0);
    const score = correct / expected.length;
    return { score, success: score === 1, response: actual };
  }

  function scoreMatchingQuestion(question, response) {
    const pairs = (question && question.pairs) || [];
    if (!pairs.length) return { score: 0, success: false, response: response || {}, skipped: true };
    const actual = response || {};
    const correct = pairs.reduce((count, pair) => {
      const left = stableString(pair.left);
      const expectedRight = stableString(pair.right);
      if (Array.isArray(actual)) {
        const found = actual.find((entry) => stableString(entry && entry.left) === left);
        return count + (stableString(found && found.right) === expectedRight ? 1 : 0);
      }
      return count + (stableString(actual[left]) === expectedRight ? 1 : 0);
    }, 0);
    const score = correct / pairs.length;
    return { score, success: score === 1, response: actual };
  }

  function scoreQuestion(question, response) {
    const itemType = (question && (question.itemType || question.type)) || 'mc';
    if (['scenario_mcq', 'mcq', 'mc', 'single_choice', 'multiple_choice'].includes(itemType)) return scoreChoiceQuestion(question, response);
    if (itemType === 'ordering') return scoreOrderingQuestion(question, response);
    if (itemType === 'matching') return scoreMatchingQuestion(question, response);
    return scoreChoiceQuestion(question, response);
  }

  function scormInteractionTypeForQuestion(question) {
    const itemType = (question && (question.itemType || question.type)) || 'mc';
    if (['scenario_mcq', 'mcq', 'mc', 'single_choice', 'multiple_choice'].includes(itemType)) return 'choice';
    if (itemType === 'ordering') return 'sequencing';
    if (itemType === 'matching') return 'matching';
    return 'fill-in';
  }

  function scoreAssessment(spec, responses, questions) {
    const items = questions.map((question) => {
      const scored = scoreQuestion(question, responseForQuestion(responses, question));
      return {
        questionId: question.id,
        itemType: question.itemType || question.type || 'mc',
        response: scored.response,
        score: scored.score,
        success: scored.success,
        skipped: !!scored.skipped,
      };
    });
    const raw = items.reduce((sum, item) => sum + item.score, 0);
    const max = items.length || 1;
    const scaled = Number((raw / max).toFixed(4));
    const threshold = masteryThreshold(spec);
    return {
      items,
      correctCount: items.filter((item) => item.success).length,
      questionCount: items.length,
      passed: scaled >= threshold,
      masteryThreshold: threshold,
      score: { raw: Number(raw.toFixed(4)), min: 0, max, scaled },
    };
  }

  class AssessmentSession {
    constructor(spec, ctx, hooks, options) {
      this.spec = normalizeAssessmentSpec(spec);
      this.ctx = { ...(ctx || {}) };
      this.hooks = hooks || {};
      this.rng = (options && options.rng) || Math.random;
      this.now = (options && options.now) || (() => new Date().toISOString());
      this.attempts = Array.isArray(this.ctx.learnerState && this.ctx.learnerState.attempts) ? this.ctx.learnerState.attempts.slice() : [];
      this.completed = !!(this.ctx.learnerState && this.ctx.learnerState.completed);
      this.currentAttempt = null;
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

    persistState(snapshot) {
      const snap = snapshot || this.snapshot();
      serializeAssessmentState(snap);
      if (typeof this.hooks.persistState === 'function') return this.hooks.persistState(snap);
      return undefined;
    }

    canRetake() {
      if (!this.spec.gates.retakesAllowed) return false;
      if (this.spec.gates.maxRetakes === null || this.spec.gates.maxRetakes === undefined) return true;
      const failures = this.attempts.filter((attempt) => !attempt.passed).length;
      return failures <= Number(this.spec.gates.maxRetakes);
    }

    startAttempt() {
      const attemptNumber = this.attempts.length + 1;
      const questions = selectedQuestions(this.spec, this.rng);
      this.currentAttempt = {
        id: this.ctx.attemptId ? `${this.ctx.attemptId}:${attemptNumber}` : `attempt-${attemptNumber}`,
        attemptNumber,
        startedAt: this.now(),
        questions,
        responses: {},
      };
      this.emitTracking({ verb: 'attempted', object: this.quizObject(), source: 'interaction', result: { attempt: attemptNumber } });
      this.setGateState({ status: 'in-progress', attempt: attemptNumber });
      this.persistState();
      return this.currentAttempt;
    }

    submit(responses) {
      if (!this.currentAttempt) this.startAttempt();
      this.currentAttempt.responses = { ...(responses || {}) };
      const questions = this.currentAttempt.questions;
      const result = scoreAssessment(this.spec, responses || {}, questions);

      result.items.forEach((item) => {
        const question = questions.find((q) => q.id === item.questionId) || {};
        this.emitTracking({
          verb: 'answered',
          object: { type: 'interaction', id: item.questionId, name: question.stem || item.questionId },
          source: 'interaction',
          scormInteractionType: scormInteractionTypeForQuestion(question),
          result: { response: item.response, success: item.success, score: { raw: item.score, min: 0, max: 1, scaled: item.score } },
        });
      });

      this.emitTracking({ verb: 'scored', object: this.quizObject(), source: 'interaction', result: { score: result.score, success: result.passed } });
      this.emitTracking({
        verb: result.passed ? 'passed' : 'failed',
        object: this.quizObject(),
        source: 'interaction',
        result: { success: result.passed, completion: result.passed, score: result.score },
        affectsCompletion: true,
      });

      const completedAt = this.now();
      this.attempts.push({
        id: this.currentAttempt.id,
        attemptNumber: this.currentAttempt.attemptNumber,
        questionIds: questions.map((q) => q.id),
        responses: this.currentAttempt.responses,
        score: result.score,
        passed: result.passed,
        completedAt,
      });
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

      this.persistState(this.snapshot());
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
          questions: this.currentAttempt.questions.map((q) => q.id),
          responses: this.currentAttempt.responses,
          startedAt: this.currentAttempt.startedAt,
        } : null,
      };
    }
  }

  function renderChoice(question) {
    const options = question.options || [];
    const correctCount = options.filter((option) => option.correct).length;
    const type = correctCount > 1 ? 'checkbox' : 'radio';
    if (!options.length) return '<p class="lh-assessment-warning">This item has no answer options yet. It will be scored as incomplete until the content is fixed.</p>';
    return options.map((option) => `
      <label class="lh-assessment-option">
        <input type="${type}" name="${escapeAttr(question.id)}" value="${escapeAttr(option.id)}">
        <span>${escapeHtml(option.label || option.id)}</span>
      </label>`).join('');
  }

  function renderOrdering(question) {
    const sequence = question.sequence || [];
    if (!sequence.length) return '<p class="lh-assessment-warning">This ordering item has no sequence yet.</p>';
    const choices = sequence.map((item) => `<option value="${escapeAttr(item)}">${escapeHtml(item)}</option>`).join('');
    return sequence.map((_item, index) => `
      <label class="lh-assessment-order-row">
        <span>${index + 1}</span>
        <select name="${escapeAttr(question.id)}[]"><option value="">Choose…</option>${choices}</select>
      </label>`).join('');
  }

  function renderMatching(question) {
    const pairs = question.pairs || [];
    if (!pairs.length) return '<p class="lh-assessment-warning">This matching item has no pairs yet.</p>';
    const choices = pairs.map((pair) => `<option value="${escapeAttr(pair.right)}">${escapeHtml(pair.right)}</option>`).join('');
    return pairs.map((pair) => `
      <label class="lh-assessment-match-row">
        <span>${escapeHtml(pair.left)}</span>
        <select name="${escapeAttr(question.id)}:${escapeAttr(pair.left)}"><option value="">Choose…</option>${choices}</select>
      </label>`).join('');
  }

  function renderQuestion(question, index) {
    const itemType = question.itemType || question.type || 'mc';
    const body = itemType === 'ordering' ? renderOrdering(question) : itemType === 'matching' ? renderMatching(question) : renderChoice(question);
    return `
      <fieldset class="lh-assessment-question" data-question-id="${escapeAttr(question.id)}">
        <legend>${index + 1}. ${escapeHtml(question.stem || question.id)}</legend>
        ${body}
      </fieldset>`;
  }

  function collectResponses(form, questions) {
    const data = new FormData(form);
    const responses = {};
    questions.forEach((question) => {
      const itemType = question.itemType || question.type || 'mc';
      if (itemType === 'ordering') responses[question.id] = data.getAll(`${question.id}[]`).filter(Boolean);
      else if (itemType === 'matching') {
        responses[question.id] = {};
        (question.pairs || []).forEach((pair) => { responses[question.id][pair.left] = data.get(`${question.id}:${pair.left}`) || ''; });
      } else {
        const correctCount = (question.options || []).filter((option) => option.correct).length;
        responses[question.id] = correctCount > 1 ? data.getAll(question.id) : (data.get(question.id) || '');
      }
    });
    return responses;
  }

  function mount(host, spec, ctx, hooks) {
    if (!host) throw new TypeError('LHAssessment.mount requires a host element');
    const session = new AssessmentSession(spec, ctx || {}, hooks || {});
    const attempt = session.startAttempt();
    const normalized = session.spec;
    const questions = attempt.questions;

    host.innerHTML = `
      <form class="lh-assessment-engine" novalidate>
        <header class="lh-assessment-header">
          <p class="lh-eyebrow">Final assessment</p>
          <h2>${escapeHtml(normalized.title)}</h2>
          <p>${questions.length} questions · pass at ${Math.round(masteryThreshold(normalized) * 100)}%.</p>
        </header>
        ${questions.map(renderQuestion).join('')}
        <div class="lh-assessment-actions">
          <button class="lh-cta" type="submit">Submit final</button>
        </div>
        <output class="lh-assessment-result" aria-live="polite"></output>
      </form>`;

    const form = host.querySelector('form');
    const output = host.querySelector('output');
    const submitButton = host.querySelector('button[type="submit"]');
    const onSubmit = (event) => {
      event.preventDefault();
      const result = session.submit(collectResponses(form, questions));
      const pct = Math.round(result.score.scaled * 100);
      output.textContent = result.passed
        ? `Passed: ${pct}% (${result.correctCount}/${result.questionCount}).`
        : `Not yet: ${pct}% (${result.correctCount}/${result.questionCount}). Review and try again.`;
      if (result.passed) submitButton.disabled = true;
      else if (session.canRetake()) submitButton.textContent = 'Submit retake';
      else submitButton.disabled = true;
    };
    form.addEventListener('submit', onSubmit);

    return {
      session,
      destroy() {
        form.removeEventListener('submit', onSubmit);
        host.innerHTML = '';
      },
    };
  }

  window.LHAssessment = {
    mount,
    _internals: {
      AssessmentSession,
      normalizeAssessmentSpec,
      scoreQuestion,
      scoreAssessment,
      serializeAssessmentState,
    },
  };
})();
