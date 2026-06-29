/*
 * richpage.js — the "rich-page" template: a screen = one learning objective rendered as a
 * scrollable arc of typed blocks. Second template alongside the lh-s01 page model; reuses the
 * engine's skins/themes/nav/gating/tracking (boot.js dispatches here when content.template === 'rich-page').
 *
 * window.LHRich.render(content, root, opts) — content.blocks is the ordered block list.
 *   opts.resolveImg(src) -> URL (engine's image resolver, baked-vs-dev aware)
 *   opts.progressLabel    -> "n / N" string for the header
 *   opts.chapterTitle     -> header chapter label
 *
 * Interactions in this pass are click-to-reveal (prediction reveals, faded-practice model answers,
 * scenario consequences, graded-check feedback). Scoring/branching/journal persistence are a later pass.
 */
(function () {
  const LHRich = {};
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
  const paras = (s) => String(s || '').split(/\n\n+/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  // Engage fills prose fields (story, model.body, step.body, worked answers…) with trusted HTML;
  // our older content uses plain text. Render HTML as-is; paragraph-wrap plain text. (Course content
  // is trusted/authored — not user input.)
  const rich = (s) => (/<(p|div|ul|ol|li|strong|em|b|i|br|blockquote|h[1-6])\b/i.test(String(s || '')) ? String(s) : paras(s));

  function img(media, resolveImg, extraCls) {
    if (!media || !media.src) return '';
    const url = resolveImg ? resolveImg(media.src) : media.src;
    const cls = 'rb-img' + (media.layout === 'full_bleed' ? ' rb-img-full' : '') + (extraCls ? ' ' + extraCls : '');
    return `<figure class="${cls}"><img loading="lazy" src="${esc(url)}" alt="${esc(media.alt || '')}"></figure>`;
  }

  // ---- block renderers: each returns an HTMLElement ----
  const BLOCKS = {
    hero_cold_open(b, ctx) {
      const s = el('section', 'rb rb-hero');
      s.innerHTML = `${img(b.image, ctx.resolveImg, 'rb-hero-bg')}
        <div class="rb-hero-text">
          <h1>${esc(b.headline || '')}</h1>
          ${b.deck ? `<p class="rb-deck">${esc(b.deck)}</p>` : ''}
          ${b.protagonist ? `<p class="rb-protag"><b>${esc(b.protagonist.name || '')}</b>${b.protagonist.role ? ' — ' + esc(b.protagonist.role) : ''}</p>` : ''}
        </div>`;
      return s;
    },
    pre_question(b, ctx) {
      const s = el('section', 'rb rb-prequestion');
      s.innerHTML = `<p class="rb-kicker">Predict</p><p class="rb-prompt">${esc(b.prompt || '')}</p>`;
      (b.options || []).forEach((o) => {
        const row = el('button', 'rb-opt'); row.type = 'button';
        row.innerHTML = `<span class="rb-opt-label">${esc(o.label)}</span><span class="rb-reveal" hidden>${esc(o.reveal || '')}</span>`;
        row.addEventListener('click', () => { row.classList.toggle('open'); const r = row.querySelector('.rb-reveal'); if (r) r.hidden = !row.classList.contains('open'); });
        s.appendChild(row);
      });
      return s;
    },
    stakes(b, ctx) {
      const s = el('section', 'rb rb-stakes');
      const stats = (b.stats || []).map((st) => `<div class="rb-stat"><div class="rb-stat-v">${esc(st.value)}</div><div class="rb-stat-l">${esc(st.label)}</div></div>`).join('');
      s.innerHTML = `${b.title ? `<h2>${esc(b.title)}</h2>` : ''}<div class="rb-body">${b.body || ''}</div>${stats ? `<div class="rb-stats">${stats}</div>` : ''}`;
      return s;
    },
    concept(b, ctx) {
      const s = el('section', 'rb rb-concept');
      s.innerHTML = `${b.title ? `<h2>${esc(b.title)}</h2>` : ''}
        ${b.objective ? `<p class="rb-objective"><span>By the end of this:</span> ${esc(b.objective)}</p>` : ''}
        <div class="rb-story">${rich(b.story)}</div>
        ${b.pullquote ? `<blockquote class="rb-pullquote">${esc(b.pullquote)}</blockquote>` : ''}
        ${b.model ? `<div class="rb-model"><p class="rb-model-t">${esc(b.model.title || 'Model')}</p>${rich(b.model.body || '')}</div>` : ''}
        ${b.whyItMatters ? `<details class="rb-why"><summary>Why it matters</summary><p>${esc(b.whyItMatters)}</p></details>` : ''}
        ${img(b.media, ctx.resolveImg)}`;
      return s;
    },
    framework(b, ctx) {
      const s = el('section', 'rb rb-framework');
      const steps = (b.steps || []).map((st, i) => `<li><span class="rb-step-n">${i + 1}</span><div><b>${esc(st.title)}</b>${rich(st.body || '')}</div></li>`).join('');
      s.innerHTML = `${b.title ? `<h2>${esc(b.title)}</h2>` : ''}<ol class="rb-steps">${steps}</ol>${img(b.media, ctx.resolveImg)}`;
      return s;
    },
    worked_faded(b, ctx) {
      const s = el('section', 'rb rb-worked');
      s.innerHTML = '<p class="rb-kicker">Practice</p>';
      const tier = (label, t, opts) => {
        const d = el('div', 'rb-tier');
        d.innerHTML = `<p class="rb-tier-l">${label}</p><p class="rb-prompt">${esc(t.prompt || '')}</p>`
          + (t.hint ? `<p class="rb-hint">Hint: ${esc(t.hint)}</p>` : '')
          + (opts.input ? `<textarea class="rb-input" rows="2" placeholder="Your answer…"></textarea>` : '');
        if (t.example) d.innerHTML += `<div class="rb-answer rb-answer-shown"><p class="rb-answer-l">Worked example</p>${rich(t.example)}</div>`;
        if (t.modelAnswer) {
          const rv = el('button', 'rb-revealbtn'); rv.type = 'button'; rv.textContent = 'Reveal model answer';
          const ans = el('div', 'rb-answer'); ans.hidden = true; ans.innerHTML = `<p class="rb-answer-l">Model answer</p>${rich(t.modelAnswer)}`;
          rv.addEventListener('click', () => { ans.hidden = !ans.hidden; rv.textContent = ans.hidden ? 'Reveal model answer' : 'Hide model answer'; });
          d.appendChild(rv); d.appendChild(ans);
        }
        return d;
      };
      if (b.worked) s.appendChild(tier('Worked', b.worked, {}));
      if (b.partial) s.appendChild(tier('With help', b.partial, { input: true }));
      if (b.independent) s.appendChild(tier('On your own', b.independent, { input: true }));
      return s;
    },
    scenario(b, ctx) {
      const s = el('section', 'rb rb-scenario');
      s.innerHTML = `${b.title ? `<h2>${esc(b.title)}</h2>` : ''}<p class="rb-kicker">Decide</p><p class="rb-prompt">${esc(b.situation || '')}</p>`;
      (b.options || []).forEach((o) => {
        const row = el('button', 'rb-opt rb-opt-scenario'); row.type = 'button';
        row.innerHTML = `<span class="rb-opt-label">${esc(o.label)}</span>`
          + `<span class="rb-reveal" hidden><span class="rb-because"><b>Why:</b> ${esc(o.reasoning || '')}</span><span class="rb-then"><b>${esc(b.feedbackTitle || 'What happens')}:</b> ${esc(o.consequence || '')}</span></span>`;
        row.addEventListener('click', () => { row.classList.toggle('open'); if (o.correct) row.classList.add('rb-strong'); const r = row.querySelector('.rb-reveal'); if (r) r.hidden = !row.classList.contains('open'); });
        s.appendChild(row);
      });
      if (b.remediation) s.innerHTML += `<details class="rb-remediation"><summary>Not sure?</summary><p>${esc(b.remediation)}</p></details>`;
      if (b.media) s.appendChild(el('div', null, img(b.media, ctx.resolveImg)));
      return s;
    },
    breath(b) {
      return el('section', 'rb rb-breath', `<blockquote>${esc(b.quote || '')}</blockquote>`);
    },
    check_judgment(b, ctx) {
      const s = el('section', 'rb rb-check');
      s.innerHTML = `<p class="rb-kicker">Check</p>${b.newSituation ? `<p class="rb-prompt">${esc(b.newSituation)}</p>` : ''}
        ${b.question ? `<p class="rb-question">${esc(b.question)}</p>` : ''}
        <textarea class="rb-input" rows="3" placeholder="${esc(b.responseLabel || 'Your answer…')}"></textarea>`;
      if (b.modelAnswer) {
        const rv = el('button', 'rb-revealbtn'); rv.type = 'button'; rv.textContent = 'Compare with a model answer';
        const ans = el('div', 'rb-answer'); ans.hidden = true; ans.innerHTML = `<p class="rb-answer-l">Compare target</p>${rich(b.modelAnswer)}`;
        rv.addEventListener('click', () => { ans.hidden = !ans.hidden; });
        s.appendChild(rv); s.appendChild(ans);
      }
      if (b.options && b.options.length) {
        const grp = el('div', 'rb-graded'); grp.innerHTML = '<p class="rb-graded-l">Quick check — pick one</p>';
        b.options.forEach((o) => {
          const row = el('button', 'rb-opt rb-opt-graded'); row.type = 'button';
          row.innerHTML = `<span class="rb-opt-label">${esc(o.label)}</span><span class="rb-reveal" hidden>${esc(o.feedback || '')}</span>`;
          row.addEventListener('click', () => {
            grp.querySelectorAll('.rb-opt-graded').forEach((x) => { x.classList.remove('rb-picked', 'rb-right', 'rb-wrong'); x.querySelector('.rb-reveal').hidden = true; });
            row.classList.add('rb-picked', o.correct ? 'rb-right' : 'rb-wrong'); row.querySelector('.rb-reveal').hidden = false;
          });
          grp.appendChild(row);
        });
        s.appendChild(grp);
      }
      return s;
    },
    commitment(b) {
      const s = el('section', 'rb rb-commitment');
      const chips = (b.triggers || []).map((t) => `<span class="rb-chip">${esc(t)}</span>`).join('');
      s.innerHTML = `${b.title ? `<h2>${esc(b.title)}</h2>` : ''}${chips ? `<div class="rb-chips">${chips}</div>` : ''}
        ${b.actionLeadIn ? `<p class="rb-leadin">${esc(b.actionLeadIn)}</p>` : ''}
        <textarea class="rb-input" rows="2" data-journal="${esc(b.journalVariable || '')}" placeholder="Type your commitment…"></textarea>`;
      return s;
    },
  };

  // Reconcile SDI Engage's live rich_page block field names to the names these renderers read.
  // Engage-preferred, falling back to our original names so existing content (midwest-nice) still
  // renders. Engage block shapes verified against a live course-storyboard (open-waters, 2026-06).
  const pick = (...xs) => xs.find((x) => x != null);
  function normalizeBlock(b) {
    if (!b || typeof b !== 'object') return b;
    const o = Object.assign({}, b);
    // heading → title (stakes / concept / framework / scenario / commitment)
    if (o.title == null && o.heading != null) o.title = o.heading;
    if (o.type === 'hero_cold_open') {
      o.image = pick(o.image, o.media);
      o.headline = pick(o.headline, o.tension);
      o.deck = pick(o.deck, o.subtitle);
    } else if (o.type === 'pre_question' || o.type === 'scenario') {
      o.options = (o.options || []).map((x) => Object.assign({}, x, { label: pick(x.label, x.text) }));
    } else if (o.type === 'concept') {
      o.pullquote = pick(o.pullquote, o.keyLine);
      o.whyItMatters = pick(o.whyItMatters, o.why);
    } else if (o.type === 'breath') {
      o.quote = pick(o.quote, o.line);
    } else if (o.type === 'check_judgment') {
      o.newSituation = pick(o.newSituation, o.scenario);
      if (o.options == null) {
        const src = o.gradedCheck || o.fallbackOptions;
        if (Array.isArray(src)) o.options = src.map((x) => ({ label: pick(x.label, x.text), correct: x.correct, feedback: x.feedback }));
      }
    } else if (o.type === 'commitment') {
      o.triggers = pick(o.triggers, o.situations);
      o.actionLeadIn = pick(o.actionLeadIn, o.actionLabel);
      o.journalVariable = pick(o.journalVariable, o.journalVar);
    } else if (o.type === 'worked_faded') {
      ['worked', 'partial', 'independent'].forEach((k) => {
        if (o[k] && typeof o[k] === 'object') {
          o[k] = Object.assign({}, o[k], { example: pick(o[k].example, o[k].body), modelAnswer: pick(o[k].modelAnswer, o[k].answer) });
        }
      });
    }
    return o;
  }

  LHRich.render = function (content, root, opts) {
    opts = opts || {};
    root.innerHTML = '';
    const page = el('article', 'lh-page lh-richpage');
    page.setAttribute('aria-label', content.title || 'Course screen');
    // header — same chrome classes the engine's wireChrome() wires (logo / chapter / progress / menu)
    page.appendChild(el('header', 'lh-header',
      `<div class="lh-brand"><span class="lh-logo" role="img" aria-label="Logo"></span><span class="lh-brand-text" role="img" aria-label="Logo">🖼️</span></div>
       <div class="lh-chapter">${esc(opts.chapterTitle || '')}</div>
       <div class="lh-progress">${esc(opts.progressLabel || '')}</div>
       <button class="lh-menu" type="button">Course menu</button>`));
    const main = el('main', 'lh-rich');
    if (content.title) main.appendChild(el('p', 'rb-screen-title', esc(content.title)));
    const ctx = { resolveImg: opts.resolveImg };
    (content.blocks || []).forEach((raw) => {
      const b = normalizeBlock(raw);
      const fn = BLOCKS[b.type];
      main.appendChild(fn ? fn(b, ctx) : el('section', 'rb rb-unknown', `<em>Unknown block type: ${esc(b.type)}</em>`));
    });
    page.appendChild(main);
    // advance — reuse .lh-cta so the engine wires next-page navigation + scroll gating
    page.appendChild(el('div', 'lh-rich-advance', '<button class="lh-cta" type="button">Continue</button>'));
    root.appendChild(page);
    return content;
  };

  window.LHRich = LHRich;
})();
