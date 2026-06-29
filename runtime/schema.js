/*
 * LH course — shared template-schema validator (yoga2). The course normalizes/validates against
 * this; the editor reads the same schema files to generate controls (consensus v3 §1.7 — one source).
 * Tiny synchronous slot-validator for the slice; swap for full JSON-Schema if/when needed.
 */
(function () {
  const LHSchema = (window.LHSchema = window.LHSchema || {});
  const cache = {};

  // schemas are fetched lazily by templateId; for the slice we also inline chapter-open so the
  // validator works before the fetch resolves.
  const INLINE = {
    'chapter-open': {
      styles: ['cinematic', 'editorial', 'split'],
      required: ['content.eyebrow', 'content.headline', 'content.body'],
      heroRequired: true,
      heroRequireAlt: true
    }
  };

  function get(obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }

  // Validate a page state object against its template. `page` is a normalized page (content/images/style).
  function validatePage(page, templateId) {
    const tid = templateId || page.templateId || (page._chapter && page._chapter.templateId) || 'chapter-open';
    const def = cache[tid] || INLINE[tid];
    const errors = [];
    if (!def) return { ok: true, errors }; // unknown template → don't block (slice)
    (def.required || []).forEach((p) => {
      const v = get(page, p);
      if (v == null || v === '') errors.push(`required slot empty: ${p}`);
    });
    if (def.styles && page.style && !def.styles.includes(page.style)) errors.push(`unknown style: ${page.style}`);
    const hero = get(page, 'images.hero.background');
    if (def.heroRequired && !hero) errors.push('hero background slot required');
    if (hero && def.heroRequireAlt) {
      // a11y: a real image needs alt OR an explicit decorative flag (placeholder/empty src is exempt)
      if (hero.src && !hero.alt && hero.decorative !== true) errors.push('hero image needs alt text (or decorative:true)');
    }
    return { ok: errors.length === 0, errors };
  }

  // Optionally hydrate a template definition from its JSON file (kept for parity; INLINE covers the slice).
  async function load(templateId, baseUrl) {
    if (cache[templateId]) return cache[templateId];
    try {
      const res = await fetch(`${baseUrl || 'schemas'}/${templateId}.schema.json`, { cache: 'no-cache' });
      if (res.ok) {
        const def = await res.json();
        cache[templateId] = {
          styles: def.styles,
          required: Object.keys(def.slots || {}).filter((k) => def.slots[k].required && def.slots[k].type === 'string'),
          heroRequired: !!(def.slots && def.slots['images.hero.background'] && def.slots['images.hero.background'].required),
          heroRequireAlt: !!(def.slots && def.slots['images.hero.background'] && def.slots['images.hero.background'].a11y && def.slots['images.hero.background'].a11y.requiredAlt)
        };
        return cache[templateId];
      }
    } catch (_e) { /* fall back to INLINE */ }
    return INLINE[templateId];
  }

  LHSchema.validatePage = validatePage;
  LHSchema.load = load;
})();
