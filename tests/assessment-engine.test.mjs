import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  AssessmentSession,
  scoreAssessment,
  scoreQuestion,
  serializeAssessmentState,
} from '../runtime/assessment-engine.js';

const fixtureSpec = {
  title: 'Fixture assessment',
  bank: [
    {
      id: 'q1',
      stem: 'Choose the owner-led recovery.',
      itemType: 'scenario_mcq',
      options: [
        { id: 'a', label: 'Own it', correct: true },
        { id: 'b', label: 'Hand it off', correct: false },
      ],
    },
    {
      id: 'q2',
      stem: 'Choose the inclusive move.',
      itemType: 'scenario_mcq',
      options: [
        { id: 'a', label: 'Wait for request', correct: false },
        { id: 'b', label: 'Remove barrier first', correct: true },
      ],
    },
  ],
  scoring: { masteryScorePct: 100, partialCredit: true, weighting: 'equal' },
  gates: { passGates: 'completion', retakesAllowed: true, maxRetakes: 1, firstTryTracked: true },
  randomize: false,
};

function recorder() {
  const intents = [];
  const gates = [];
  const snapshots = [];
  return {
    intents,
    gates,
    snapshots,
    hooks: {
      emitTracking(intent) { intents.push(intent); },
      setGateState(state) { gates.push(state); },
      persistState(snapshot) { snapshots.push(snapshot); },
    },
  };
}

test('scores supported final-assessment item types with partial credit', () => {
  assert.equal(scoreQuestion(fixtureSpec.bank[0], 'a').score, 1);
  assert.equal(scoreQuestion(fixtureSpec.bank[0], 'b').score, 0);

  const ordering = {
    id: 'order',
    itemType: 'ordering',
    sequence: ['first', 'second', 'third', 'fourth'],
  };
  assert.equal(scoreQuestion(ordering, ['first', 'wrong', 'third', 'wrong']).score, 0.5);

  const matching = {
    id: 'match',
    itemType: 'matching',
    pairs: [
      { left: 'Presence', right: 'Attention' },
      { left: 'Ownership', right: 'Action' },
    ],
  };
  assert.equal(scoreQuestion(matching, { Presence: 'Attention', Ownership: 'Miss' }).score, 0.5);
});

test('scores multiple-choice responses without rewarding false positives', () => {
  const multi = {
    id: 'multi',
    itemType: 'multiple_choice',
    options: [
      { id: 'a', correct: true },
      { id: 'b', correct: true },
      { id: 'c', correct: false },
      { id: 'd', correct: false },
    ],
  };

  assert.deepEqual(scoreQuestion(multi, ['a', 'b']), { score: 1, success: true, response: ['a', 'b'] });
  assert.deepEqual(scoreQuestion(multi, ['a', 'c']), { score: 0, success: false, response: ['a', 'c'] });
  assert.deepEqual(scoreQuestion(multi, ['a']), { score: 0.5, success: false, response: ['a'] });
});

test('computes aggregate score and mastery from equal-weight bank', () => {
  const result = scoreAssessment(fixtureSpec, { q1: 'a', q2: 'a' });
  assert.equal(result.correctCount, 1);
  assert.equal(result.questionCount, 2);
  assert.deepEqual(result.score, { raw: 1, min: 0, max: 2, scaled: 0.5 });
  assert.equal(result.passed, false);
});

test('shared fixture lifecycle: fail attempt then retry and pass with completion', () => {
  const r = recorder();
  const session = new AssessmentSession(fixtureSpec, {
    courseId: 'htim',
    chapterId: 'assessment',
    sceneId: 'final-assessment',
    registration: 'reg-1',
    attemptId: 'attempt-1',
  }, r.hooks);

  session.startAttempt();
  session.submit({ q1: 'a', q2: 'a' });

  assert.deepEqual(r.intents.map((i) => i.verb), ['attempted', 'answered', 'answered', 'scored', 'failed']);
  assert.equal(r.intents[1].scormInteractionType, 'choice');
  assert.equal(r.intents[2].scormInteractionType, 'choice');
  assert.equal(r.intents[3].result.score.scaled, 0.5);
  assert.equal(r.intents[4].result.success, false);
  assert.equal(r.intents[4].affectsCompletion, true);
  assert.equal(r.gates.at(-1).status, 'retake-available');

  session.startAttempt();
  session.submit({ q1: 'a', q2: 'b' });

  assert.deepEqual(r.intents.slice(5).map((i) => i.verb), ['attempted', 'answered', 'answered', 'scored', 'passed', 'completed']);
  assert.equal(r.intents.at(-2).object.type, 'quiz');
  assert.equal(r.intents.at(-2).result.success, true);
  assert.equal(r.intents.at(-2).affectsCompletion, true);
  assert.equal(r.intents.at(-1).result.completion, true);
  assert.equal(r.intents.at(-1).affectsCompletion, true);
  assert.equal(r.gates.at(-1).status, 'completed');
});

test('classic window.LHAssessment script exposes real engine internals for the runtime seam', () => {
  const code = readFileSync(new URL('../runtime/assessment-stub.js', import.meta.url), 'utf8');
  const context = {
    window: {},
    TextEncoder,
    FormData: class {},
  };
  vm.createContext(context);
  vm.runInContext(code, context);

  assert.equal(typeof context.window.LHAssessment.mount, 'function');
  assert.equal(typeof context.window.LHAssessment._internals.AssessmentSession, 'function');

  const r = recorder();
  const session = new context.window.LHAssessment._internals.AssessmentSession(fixtureSpec, {
    sceneId: 'final-assessment',
    attemptId: 'attempt-1',
  }, r.hooks, { rng: () => 0.1, now: () => '2026-06-27T20:50:00.000Z' });
  session.startAttempt();
  session.submit({ q1: 'a', q2: 'a' });
  session.startAttempt();
  session.submit({ q1: 'a', q2: 'b' });

  assert.deepEqual(r.intents.map((i) => i.verb), [
    'attempted', 'answered', 'answered', 'scored', 'failed',
    'attempted', 'answered', 'answered', 'scored', 'passed', 'completed',
  ]);
  assert.equal(r.intents[4].affectsCompletion, true);
  assert.equal(r.intents[6].scormInteractionType, 'choice');
  assert.equal(r.intents[7].scormInteractionType, 'choice');
  assert.equal(r.intents.at(-1).affectsCompletion, true);
  assert.equal(r.gates.at(-1).status, 'completed');
});

test('assessment attempt snapshot remains small enough for SCORM 1.2 suspend_data', () => {
  const r = recorder();
  const session = new AssessmentSession(fixtureSpec, {
    courseId: 'htim',
    chapterId: 'assessment',
    sceneId: 'final-assessment',
    registration: 'reg-1',
    attemptId: 'attempt-1',
  }, r.hooks);
  session.startAttempt();
  session.submit({ q1: 'a', q2: 'b' });
  const { serialized, bytes } = serializeAssessmentState(r.snapshots.at(-1));
  assert.ok(serialized.includes('attempts'));
  assert.ok(bytes < 4096);
});

test('assessment snapshot serialization rejects states over the SCORM 1.2 budget', () => {
  const oversized = {
    version: 1,
    completed: false,
    attempts: [{ id: 'attempt-oversize', responses: { q1: 'x'.repeat(4100) } }],
  };

  assert.throws(
    () => serializeAssessmentState(oversized),
    /exceeds 4096 byte SCORM 1\.2 suspend_data budget/,
  );
});
