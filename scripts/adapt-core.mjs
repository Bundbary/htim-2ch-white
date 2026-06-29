/* adapt-core.mjs — PURE storyboard→lh-s01 transform (NO fs). Shared by adapt-storyboard.mjs
 * (Node CLI + writeCourse) and the browser (window.LHAdapt) for client-side-adapt-at-boot
 * (roundtable v7 §18.B). Function bodies are byte-identical to the original (regen-check verifies). */

const text = (s) => (s === null || s === undefined) ? '' : String(s);
const first = (...xs) => { for (const x of xs) if (x !== null && x !== undefined) return x; return null; };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

const SETTINGS = (placement = 'center') => ({
  theme: 'htim-primary', layout: 'centered',
  features: { header: true, logo: true, progress: true, menu: true, back: true, annotations: true, reducedMotion: true },
  placement: { v: placement, h: 'center', width: 90 },
  panel: { opacity: 90, blur: 0 },
});

// assetId (logical media name) -> public URL, from the Engage course-asset-library catalog.
let ASSET_MAP = {};
export function setAssetMap(m) { ASSET_MAP = m || {}; }
export function buildAssetMap(catalog) {   // pure: parsed catalog -> {assetId-lower -> url}
  const lib = (catalog && typeof catalog === 'object' && 'library' in catalog) ? catalog.library : catalog;
  const amap = {};
  for (const a of ((lib || {}).assets || [])) {
    const aid = a.assetId, url = a.url;
    if (!aid || !url) continue;
    amap[aid.toLowerCase()] = url;
    const bare = aid.toLowerCase().replace(/\.[a-z0-9]+$/, '');
    if (!(bare in amap)) amap[bare] = url;
  }
  return amap;
}
function resolveSrc(src) {
  if (!src || !Object.keys(ASSET_MAP).length) return src;
  const s = src.toLowerCase();
  return ASSET_MAP[s] || ASSET_MAP[s.replace(/\.[a-z0-9]+$/, '')] || src;
}
function mediaToFigure(m) {
  if (!isObj(m) || !m.src) return null;
  return { src: resolveSrc(m.src), alt: m.alt || '' };
}

function choicesFrom(options, graded = true, predict = false) {
  const out = [];
  (options || []).forEach((o, i) => {
    const cid = o.id || String.fromCharCode(97 + i);
    let fb = (o.feedback !== undefined ? o.feedback : null);
    if ((fb === null || fb === undefined) && (o.reasoning || o.consequence)) {
      fb = [o.reasoning ? 'Why: ' + o.reasoning : null, o.consequence ? 'What happens: ' + o.consequence : null]
        .filter(Boolean).join(' ');
    }
    out.push({ id: cid, text: text(first(o.label, o.text, o.reveal)), cue: (o.cue === undefined ? null : o.cue),
      correct: (!predict ? Boolean(o.correct) : false), feedback: text(first(fb, o.reveal, '')) });
  });
  return out;
}

// ---- one block -> one lh-s01 page (returns a page object, or ['breath', text] to merge) ----
function blockToPage(screen, bi, b, seq) {
  const t = b.type;
  const objective = (screen.objectives || [null])[0];
  const base = {
    template: 'lh-s01', title: '', subtitle: '', theme: 'htim-primary', layout: 'centered', t: 3,
    settings: SETTINGS(), images: { hero: { background: {} } },
    source: { screenId: (screen.id === undefined ? null : screen.id), blockIndex: bi, blockType: (t === undefined ? null : t) },
    objectiveId: (objective === undefined ? null : objective), seq, _debug: { source: b },
  };
  const c = { eyebrow: null, headline: '', body: '', cta: 'Continue', figure: null, narration: null };
  const fig = (m) => { c.figure = mediaToFigure(m); };
  let tid = (t === undefined ? null : t), advance = 'scroll';
  const bn = String(bi).padStart(2, '0');

  if (t === 'hero_cold_open') {
    tid = 'intro';
    c.eyebrow = (screen.title || 'Chapter'); c.headline = text(first(b.tension, b.headline));
    c.body = text(first(b.subtitle, b.deck)); c.cta = 'Begin';
    const m = mediaToFigure(b.media || b.image);
    if (m) base.images.hero.background = { src: m.src, alt: m.alt };
    advance = 'scroll';
  } else if (t === 'pre_question') {
    tid = 'predict'; advance = 'interaction';
    c.eyebrow = 'Predict'; c.headline = text(b.prompt); c.body = ''; c.choices = choicesFrom(b.options, true, true); c.cta = 'See more';
  } else if (t === 'stakes') {
    tid = 'stat';
    const secs = (b.stats || []).map((s) => ({ heading: text(s.value), body: text(s.label) }));
    c.eyebrow = 'Why it matters'; c.headline = text(first(b.heading, b.title)); c.body = text(b.body);
    if (secs.length) c.sections = secs;
    fig(b.media);
  } else if (t === 'concept') {
    tid = 'concept';
    c.eyebrow = 'The idea'; c.headline = text(first(b.heading, b.title)); c.body = text(b.story);
    if (b.keyLine) c.pullquote = text(b.keyLine);
    const model = b.model;
    if (isObj(model) && model.body) c.reveal = { label: text(model.title || 'The model'), body: text(model.body) };
    if (b.why) { if (!c.sections) c.sections = []; c.sections.push({ heading: 'Why it matters', body: text(b.why) }); }
    fig(b.media);
  } else if (t === 'framework') {
    tid = 'framework';
    const steps = (b.steps || []).map((s, i) => ({ heading: `${i + 1}. ${text(s.title)}`, body: text(s.body) }));
    c.eyebrow = 'The framework'; c.headline = text(first(b.heading, b.title)); c.sections = steps;
    fig(b.media);
  } else if (t === 'scenario') {
    tid = 'decision'; advance = 'interaction';
    c.eyebrow = 'Decide'; c.headline = text(first(b.heading, b.title)); c.body = text(b.situation); c.choices = choicesFrom(b.options, true);
    if (b.remediation) c.reveal = { label: 'Not sure?', body: text(b.remediation) };
    fig(b.media);
  } else if (t === 'check_judgment') {
    tid = 'knowledge-check'; advance = 'interaction';
    const src = b.gradedCheck || b.fallbackOptions || [];
    c.eyebrow = 'Knowledge check'; c.headline = text(first(b.question, b.label)); c.body = text(b.scenario); c.choices = choicesFrom(src, true);
    if (b.modelAnswer) c.reveal = { label: 'Compare with a model answer', body: text(b.modelAnswer) };
  } else if (t === 'commitment') {
    tid = 'commit'; advance = 'interaction';
    const secs = (b.situations || b.triggers || []).map((x) => ({ body: text(x) }));
    c.eyebrow = 'Commit'; c.headline = text(first(b.heading, b.title)); c.body = text(first(b.actionLabel, b.actionLeadIn)); c.journal = true;
    if (secs.length) c.sections = secs;
  } else if (t === 'breath') {
    return ['breath', text(b.line || b.quote)];
  } else {
    tid = t || 'lesson';
    c.headline = text(b.title || t); c.body = text(b.onScreenText);
  }

  base.templateId = tid;
  base.title = c.headline || screen.title || base.source.screenId;
  base.content = c;
  base.advance = { requires: advance };
  base.id = `${screen.id}-b${bn}`;                 // treatment-neutral identity (v3 §6a.1)
  return base;
}

function practicePage(s, bi, tier, tid, tierKey, revealLabel, advance, seq) {
  const objective = (s.objectives || [null])[0];
  const bn = String(bi).padStart(2, '0');
  const c = { eyebrow: 'Practice', headline: text(tier.prompt), body: '', cta: 'Continue', figure: null, narration: null };
  if (tier.hint) c.hint = text(tier.hint);
  const ans = first(tier.answer, tier.body);
  if (ans) c.reveal = { label: revealLabel, body: text(ans) };
  if (advance === 'interaction') c.journal = true;
  return { id: `${s.id}-b${bn}-${tierKey}`, template: 'lh-s01', templateId: tid,
    title: c.headline || s.id, subtitle: '', theme: 'htim-primary', layout: 'centered', t: 3,
    settings: SETTINGS(), images: { hero: { background: {} } }, content: c,
    source: { screenId: (s.id === undefined ? null : s.id), blockIndex: bi, blockType: 'worked_faded', tier: tierKey },
    objectiveId: (objective === undefined ? null : objective), seq, advance: { requires: advance }, _debug: { source: tier } };
}

const TIERS = [['worked', 'practice-worked', 'Worked example', 'scroll'],
  ['partial', 'practice-guided', 'Model answer', 'interaction'],
  ['independent', 'practice-solo', 'Model answer', 'interaction']];

// One rich_page/objective screen -> its pages (seq assigned later by a global renumber pass).
function adaptScreen(s) {
  const pages = []; let lastPage = null; let bi = 0;
  for (const b of (s.blocks || [])) {
    bi += 1;
    const t = b.type;
    if (t === 'breath') {
      if (lastPage) lastPage.content.pullquote = text(first(b.line, b.quote));
      continue;
    }
    if (t === 'worked_faded') {
      for (const [tierKey, tid, label, adv] of TIERS) {
        const tier = b[tierKey];
        if (!isObj(tier)) continue;
        const p = practicePage(s, bi, tier, tid, tierKey, label, adv, 0);
        pages.push(p); lastPage = p;
      }
      continue;
    }
    const res = blockToPage(s, bi, b, 0);
    if (Array.isArray(res)) continue;
    pages.push(res); lastPage = res;
  }
  return pages;
}

// A framing screen (course/chapter/transition/assessment) -> one lh-s01 page. First-cut treatments
// reusing our slots; templateId names the framing kind (overridable). Framing screen ids are already
// stable + unique (course-open, <chapter>--open/--close, bridge-N-M, final-assessment, …) so we use them.
function framingPage(s) {
  const t = s.type;
  const ctaLabel = (isObj(s.cta) && s.cta.label) || 'Continue';
  const base = {
    template: 'lh-s01', title: '', subtitle: '', theme: 'htim-primary', layout: 'centered', t: 3,
    settings: SETTINGS(), images: { hero: { background: {} } },
    source: { screenId: s.id, blockIndex: 0, blockType: t }, objectiveId: null, seq: 0, _debug: { source: s },
  };
  const c = { eyebrow: null, headline: '', body: '', cta: ctaLabel, figure: null, narration: null };
  if (t === 'course_open') {
    c.eyebrow = 'Welcome'; c.headline = text(s.headline); c.body = text(s.body); c.cta = ctaLabel || 'Begin';
    const m = mediaToFigure(s.media); if (m) base.images.hero.background = { src: m.src, alt: m.alt };
  } else if (t === 'course_objectives') {
    c.eyebrow = 'Objectives'; c.headline = text(s.heading); c.sections = (s.items || []).map((x) => ({ body: text(x) }));
  } else if (t === 'course_map') {
    c.eyebrow = "What's ahead"; c.headline = text(s.heading);
    c.sections = (s.chapters || []).map((ch) => ({ heading: text(ch.label), body: ch.approxMinutes ? `~${ch.approxMinutes} min` : '' }));
  } else if (t === 'chapter_open') {
    c.eyebrow = `Chapter ${s.chapterNumber || ''}`.trim(); c.headline = text(s.title); c.body = text(s.onScreenText); c.cta = ctaLabel || 'Begin chapter';
    if ((s.takeaways || []).length) c.sections = s.takeaways.map((x) => ({ body: text(x) }));
  } else if (t === 'chapter_close') {
    c.eyebrow = 'Recap'; c.headline = text(s.title); c.body = text(s.onScreenText);
    if ((s.takeaways || []).length) c.sections = s.takeaways.map((x) => ({ body: text(x) }));
    if (isObj(s.commit) && s.commit.label) c.pullquote = text(s.commit.label);
  } else if (t === 'between_chapter') {
    c.eyebrow = 'Up next'; c.headline = text((isObj(s.cta) && s.cta.label) || ''); c.body = text(s.onScreenText);
  } else if (t === 'final_assessment') {
    c.eyebrow = 'Final assessment'; c.headline = text(s.title);
    const n = (s.bank || []).length; const pass = isObj(s.scoring) ? s.scoring.masteryScorePct : null;
    c.body = `${n} question${n === 1 ? '' : 's'}${pass ? ` · pass at ${pass}%` : ''}.`; // intro copy; the engine renders the bank
    // Pass the STRUCTURED spec through (roundtable v7 §18.C) — mountAssessment consumes this verbatim.
    c.assessment = { bank: s.bank || [], scoring: (s.scoring || null), gates: (s.gates || null),
      randomize: !!s.randomize, drawCount: (s.drawCount === undefined ? null : s.drawCount), title: text(s.title) };
  } else if (t === 'course_conclusion') {
    c.eyebrow = 'Conclusion'; c.headline = text(s.heading); c.body = text(s.body); c.cta = ctaLabel || 'Finish';
  } else if (t === 'completion') {
    c.eyebrow = 'Complete'; c.headline = text((isObj(s.certificate) && s.certificate.title) || 'Course complete');
    c.body = (isObj(s.certificate) && s.certificate.enabled) ? 'Your certificate is ready.' : ''; c.cta = ctaLabel || 'Finish';
  } else {
    c.headline = text(s.headline || s.title || s.id); c.body = text(s.body || s.onScreenText);
  }
  base.templateId = t.replace(/_/g, '-');   // course_open -> course-open
  base.title = c.headline || s.id;
  base.content = c;
  base.advance = { requires: 'scroll' };
  base.id = s.id;                            // framing ids are already stable + treatment-neutral
  return base;
}

const COURSE_FRAMING = ['course_open', 'course_objectives', 'course_map'];
const WRAPUP_FRAMING = ['final_assessment', 'course_conclusion', 'completion'];

// Adapt the MASTER storyboard (the approved single source of truth: ordered screens of mixed type,
// framing interleaved). Chapter order + framing come straight from the master — no guessing.
export function adaptMaster(master) {
  const screens = master.screens || [];
  const buckets = [];
  const bucketFor = (slug, title) => {
    let b = buckets.find((x) => x.slug === slug);
    if (!b) { b = { slug, title, pages: [] }; buckets.push(b); }
    if (title && b.title === b.slug) b.title = title;
    return b;
  };
  let cur = null;
  for (const s of screens) {
    const t = s.type;
    if (t === 'rich_page') {
      const b = bucketFor(s.chapter, s.chapter); b.pages.push(...adaptScreen(s)); cur = b;
    } else if (t === 'chapter_open') {
      const b = bucketFor(s.chapter, text(s.title)); b.pages.push(framingPage(s)); cur = b;
    } else if (t === 'chapter_close') {
      const b = cur || bucketFor(s.chapter, s.chapter); b.pages.push(framingPage(s));
    } else if (t === 'between_chapter') {
      if (cur) cur.pages.push(framingPage(s));            // bridge rides at the tail of the chapter it follows
    } else if (COURSE_FRAMING.includes(t)) {
      const b = bucketFor('__welcome', 'Welcome'); b.pages.push(framingPage(s)); cur = b;
    } else if (WRAPUP_FRAMING.includes(t)) {
      const b = bucketFor('__wrapup', 'Final Assessment & Wrap-up'); b.pages.push(framingPage(s)); cur = b;
    }
  }
  buckets.forEach((b, i) => { b.chapterId = `ch${String(i + 1).padStart(2, '0')}`; });
  renumber(buckets);
  return buckets;
}

function renumber(chapters) {     // global page sequence in chapter/page order
  let seq = 0;
  for (const ch of chapters) for (const p of ch.pages) { seq += 1; p.seq = seq; }
}

const slugify = (s) => ((s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'chapter');
// Legacy per-chapter path (one storyboard file = one chapter; objective screens only, no framing).
// Kept for one-chapter pilots; the canonical full-course path is adaptMaster (consumes the master).
export function adaptCourse(storyboards) {
  const chapters = [];
  storyboards.forEach((sb, idx) => {
    const ci = idx + 1;
    const pages = [];
    for (const s of (sb.screens || [])) pages.push(...adaptScreen(s));
    const slug = sb.chapter || sb.id || slugify(sb.title) || `chapter-${String(ci).padStart(2, '0')}`;
    chapters.push({ chapterId: `ch${String(ci).padStart(2, '0')}`, slug, title: sb.title || `Chapter ${ci}`, pages });
  });
  renumber(chapters);
  return chapters;
}

// Build the LH_COURSE / LH_CHAPTERS / LH_CONTENT baked-hook objects from a master (no disk).
export function materialize(master, courseId = 'htim-full-paged', title = 'Course') {
  const chapters = adaptMaster(master);
  const course = { schemaVersion: '0.1.0', courseId, title, language: 'en-US',
    theme: { themeId: 'htim-primary' }, skin: { skinId: 'beacon' }, defaultStyle: 'cinematic',
    navigation: { linear: true, showBack: true, menu: true },
    chapters: chapters.map((c) => ({ chapterId: c.chapterId, title: c.title, json: `${c.chapterId}.json` })) };
  const chaptersByJson = {}; const content = {};
  for (const c of chapters) {
    chaptersByJson[`${c.chapterId}.json`] = { schemaVersion: '0.1.0', chapterId: c.chapterId, title: c.title, slug: c.slug,
      navigation: { linear: true }, pages: c.pages.map((p) => ({ id: p.id, title: p.title, templateId: 'lh-s01', objective: (p.objectiveId === undefined ? null : p.objectiveId), advance: p.advance, enabled: true })) };
    for (const p of c.pages) content[p.id] = p;
  }
  return { course, chapters: chaptersByJson, content };
}

if (typeof window !== 'undefined') window.LHAdapt = { adaptMaster, adaptCourse, materialize, buildAssetMap, setAssetMap };
