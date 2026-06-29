(function () {
  // ?embed=1 is the formal clean-render seam between authoring wrapper and learner/course view.
  const DEFAULT_PAGE = {
    id: 'ch1-open',
    template: 'lh-s01',
    title: 'Lighthouse Moments',
    subtitle: 'Four moves for service recovery when the moment goes off the rails.',
    theme: 'htim-primary',
    layout: 'centered',
    t: 3,
    settings: {
      theme: 'htim-primary',
      layout: 'centered',
      features: {
        header: true,
        logo: true,
        progress: true,
        menu: true,
        back: true,
        annotations: true,
        reducedMotion: true
      }
    },
    images: {
      hero: {
        background: {
          src: '',
          focalPoint: { x: 50, y: 42 },
          backgroundPosition: '50% 42%',
          backgroundSize: 'cover',
          overrides: {}
        }
      }
    },
    content: {
      eyebrow: 'Chapter 1 · Lighthouse Moments',
      headline: 'When the moment goes off the rails, leadership starts here.',
      body: 'Use the Language of Leadership, the 30-Second Reset, generosity gestures, and follow-through to turn a service breakdown into trust.'
    }
  };

  const THEMES = ['htim-primary', 'htim-dark', 'htim-paper'];
  const LAYOUTS = ['centered', 'lowerleft', 'split', 'card', 'band', 'minimal', 'question-video-reveal'];

  function param(name) {
    try { return new URLSearchParams(location.search).get(name); } catch (_error) { return null; }
  }

  function mergePage(page) {
    const merged = JSON.parse(JSON.stringify(DEFAULT_PAGE));
    Object.assign(merged, page || {});
    merged.settings = Object.assign({}, DEFAULT_PAGE.settings, page && page.settings || {});
    merged.settings.features = Object.assign({}, DEFAULT_PAGE.settings.features, page && page.settings && page.settings.features || {});
    merged.images = Object.assign({}, DEFAULT_PAGE.images, page && page.images || {});
    merged.images.hero = Object.assign({}, DEFAULT_PAGE.images.hero, page && page.images && page.images.hero || {});
    merged.images.hero.background = Object.assign({}, DEFAULT_PAGE.images.hero.background, page && page.images && page.images.hero && page.images.hero.background || {});
    // Demo content (DEFAULT_PAGE) fills in ONLY when no real page is supplied (bare standalone preview).
    // A real page that simply omits a field (e.g. no eyebrow) must render empty — not leak Lighthouse text.
    merged.content = Object.assign({}, page && page.content ? {} : DEFAULT_PAGE.content, page && page.content || {});
    return merged;
  }

  function focalPointToPosition(focalPoint) {
    const fp = focalPoint || { x: 50, y: 50 };
    const x = Math.max(0, Math.min(100, Number(fp.x) || 50));
    const y = Math.max(0, Math.min(100, Number(fp.y) || 50));
    return `${x}% ${y}%`;
  }

  function imageUrl(src) {
    if (!src) return '';
    if (/^(https?:|data:|\/)/.test(src)) return src;
    if (/^(\.\/|\.\.\/)/.test(src)) return new URL(src, document.baseURI).href;
    const course = param('course') || 'lighthouse-moments';
    const page = param('page') || 'ch1-open';
    if (typeof window !== 'undefined' && window.LH_CONTENT_BASE) return new URL(`${window.LH_CONTENT_BASE}/${encodeURIComponent(page)}/${src}`, document.baseURI).href;
    return `/course-content/${encodeURIComponent(course)}/pages/${encodeURIComponent(page)}/${src}`;
  }

  function getQuestionVideoReveal(page) {
    const c = page && page.content || {};
    const spec = c.videoReveal || c.questionVideoReveal;
    const layout = page && page.settings && page.settings.layout || page && page.layout;
    if (!spec && layout !== 'question-video-reveal') return null;
    const video = spec && spec.video || spec || {};
    const mockVideo = {
      landscape: './assets/mock-question-video-landscape.mp4',
      portrait: './assets/mock-question-video-portrait.mp4',
      poster: './assets/mock-question-video-poster.jpg'
    };
    return {
      label: spec && spec.label || c.cta || 'Watch the response',
      ariaLabel: spec && spec.ariaLabel || c.headline || page.title || 'Question video',
      video: {
        src: video.src || video.landscape || video.desktop || mockVideo.landscape,
        landscape: video.landscape || video.desktop || video.src || mockVideo.landscape,
        portrait: video.portrait || video.mobile || mockVideo.portrait,
        poster: video.poster || (page.images && page.images.hero && page.images.hero.background && page.images.hero.background.src) || mockVideo.poster,
        captionSrc: video.captionSrc || video.captions || ''
      }
    };
  }

  function sourceTag(src, attrs = '') {
    return src ? `<source ${attrs} src="${escapeHtml(imageUrl(src))}">` : '';
  }

  function wireQuestionVideoReveal(root) {
    const wrap = root.querySelector('.lh-question-video');
    if (!wrap) return;
    const btn = wrap.querySelector('.lh-qvideo-btn');
    const video = wrap.querySelector('video');
    if (!btn || !video) return;
    btn.addEventListener('click', () => {
      wrap.classList.add('is-revealed');
      btn.setAttribute('aria-expanded', 'true');
      video.removeAttribute('aria-hidden');
      video.controls = true;
      const play = video.play();
      if (play && play.catch) play.catch(() => {});
    });
  }

  function applyThemeAndLayout(root, page) {
    const activeTheme = normalizeTheme(page.settings.theme || page.theme || 'htim-primary');
    THEMES.forEach((theme) => root.classList.toggle(`theme-${theme}`, activeTheme === normalizeTheme(theme)));
    LAYOUTS.forEach((layout) => root.classList.toggle(`layout-${layout}`, (page.settings.layout || page.layout) === layout));
    const features = page.settings.features || {};
    Object.keys(features).forEach((key) => root.classList.toggle(`feat-${key}`, !!features[key]));
  }

  function normalizeTheme(theme) {
    if (theme === 'brand' || theme === 'midnight' || theme === 'dusk' || theme === 'lakeside') return 'htim-primary';
    if (theme === 'daybreak') return 'htim-paper';
    return theme;
  }

  function renderLHPage(pageInput, options = {}) {
    const page = mergePage(pageInput);
    const root = options.root || document.getElementById('lh-app') || document.body;
    const body = document.body;
    applyThemeAndLayout(body, page);
    const bg = page.images.hero.background;
    const position = bg.backgroundPosition || focalPointToPosition(page.images.hero.background.focalPoint);
    root.style.setProperty('--lh-hero-bg-pos', position);
    root.style.setProperty('--lh-hero-bg-size', bg.backgroundSize || 'cover');
    const src = imageUrl(bg.src);
    root.style.setProperty('--lh-hero-bg-image', src ? `url("${src}")` : 'linear-gradient(135deg, rgba(12,35,64,.92), rgba(230,126,34,.35)), radial-gradient(circle at 70% 30%, rgba(255,255,255,.22), transparent 28%)');
    root.dataset.pageId = page.id;
    const qVideo = getQuestionVideoReveal(page);
    const qVideoId = `lh-qvideo-${escapeHtml(page.id || 'page')}`;
    const videoHtml = qVideo ? `
          <section class="lh-question-video" aria-label="${escapeHtml(qVideo.ariaLabel)}">
            <div class="lh-qvideo-stage" id="${qVideoId}">
              <video class="lh-qvideo-media" preload="metadata" playsinline aria-hidden="true"${qVideo.video.poster ? ` poster="${escapeHtml(imageUrl(qVideo.video.poster))}"` : ''}>
                ${sourceTag(qVideo.video.portrait, 'media="(orientation: portrait)"')}
                ${sourceTag(qVideo.video.landscape)}
                ${qVideo.video.captionSrc ? `<track kind="captions" src="${escapeHtml(imageUrl(qVideo.video.captionSrc))}" srclang="en" label="English">` : ''}
              </video>
              <section class="lh-card lh-qvideo-card">
                <p class="lh-eyebrow">${escapeHtml(page.content.eyebrow || '')}</p>
                <h1>${escapeHtml(page.content.headline || page.title || '')}</h1>
                ${renderBody(page.content.body || page.subtitle || '')}
                <button class="lh-qvideo-btn" type="button" aria-expanded="false" aria-controls="${qVideoId}">${escapeHtml(qVideo.label)}</button>
              </section>
            </div>
          </section>` : '';
    root.innerHTML = `
      <article class="lh-page" aria-label="${escapeHtml(page.title || 'Course page')}">
        <header class="lh-header">
          <div class="lh-brand"><span class="lh-logo" role="img" aria-label="Logo"></span><span class="lh-brand-text" role="img" aria-label="Logo"${location.protocol === 'file:' ? ' title="Logo image cannot display when the course is opened as a local file — run it from a web server to see the real logo."' : ''}>🖼️</span></div>
          <div class="lh-chapter"></div>
          <div class="lh-progress">1 / 8</div>
          <button class="lh-menu" type="button">Course menu</button>
        </header>
        <main class="lh-hero">
          ${qVideo ? videoHtml : `<section class="lh-card">
            <p class="lh-eyebrow">${escapeHtml(page.content.eyebrow || '')}</p>
            <h1>${escapeHtml(page.content.headline || page.title || '')}</h1>
            ${renderBody(page.content.body || page.subtitle || '')}
            <button class="lh-cta" type="button">See the first moment</button>
          </section>`}
        </main>
      </article>
    `;
    wireQuestionVideoReveal(root);
    if (param('embed') === '1') {
      body.classList.add('embed-mode');
      const t = Number(param('t'));
      if (Number.isFinite(t)) page.t = t;
    }
    return page;
  }

  async function loadPageFromApi(course = 'htim', pageId = 'ch1-open') {
    const response = await fetch(`/api/course-content/${encodeURIComponent(course)}/pages/${encodeURIComponent(pageId)}`);
    if (!response.ok) throw new Error(`page load failed: ${response.status}`);
    const data = await response.json();
    return data.page;
  }

  function applyQueryOverrides(page) {
    const bg = page.images && page.images.hero && page.images.hero.background;
    if (!bg) return page;
    page.settings = page.settings || {};
    page.settings.features = page.settings.features || {};
    const theme = param('theme');
    const layout = param('layout');
    const features = param('features');
    const focalX = param('focalX');
    const focalY = param('focalY');
    const bgSrc = param('bgSrc');
    if (theme) {
      page.settings.theme = normalizeTheme(theme);
      page.theme = normalizeTheme(theme);
    }
    if (layout) {
      page.settings.layout = layout;
      page.layout = layout;
    }
    if (features) {
      features.split(',').forEach((pair) => {
        const [key, raw] = pair.split(':');
        if (key) page.settings.features[key] = raw !== '0';
      });
    }
    if (bgSrc !== null) bg.src = bgSrc;
    if (focalX !== null || focalY !== null) {
      bg.focalPoint = {
        x: focalX !== null ? Number(focalX) : Number(bg.focalPoint && bg.focalPoint.x) || 50,
        y: focalY !== null ? Number(focalY) : Number(bg.focalPoint && bg.focalPoint.y) || 50
      };
      bg.backgroundPosition = focalPointToPosition(bg.focalPoint);
    }
    return page;
  }

  async function bootLHPage(options = {}) {
    const course = options.course || param('course') || 'htim';
    const pageId = options.pageId || param('page') || 'ch1-open';
    let page;
    try {
      page = await loadPageFromApi(course, pageId);
    } catch (error) {
      console.warn('[lh-s01] using fallback page', error);
      page = DEFAULT_PAGE;
    }
    return renderLHPage(applyQueryOverrides(page), options);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Body may be plain text OR authored multi-paragraph HTML (the storyboard adapter emits <p>/<strong>/<em>).
  // Render it SANITIZED: keep only an allowlist of formatting tags (dropping attributes and any other tag)
  // while escaping all text — so paragraphs/emphasis survive without trusting arbitrary markup. Plain-text
  // bodies (no tags) keep the original single <p class="lh-body"> so nothing regresses.
  function renderBody(raw) {
    const s = String(raw == null ? '' : raw);
    if (!/<[a-z/]/i.test(s)) return `<p class="lh-body">${escapeHtml(s)}</p>`;
    const ALLOW = { P: 'p', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', BR: 'br' };
    const tpl = document.createElement('template');
    tpl.innerHTML = s;
    const clean = (node) => {
      let out = '';
      node.childNodes.forEach((n) => {
        if (n.nodeType === 3) out += escapeHtml(n.nodeValue);
        else if (n.nodeType === 1) {
          const tag = ALLOW[n.tagName];
          if (tag === 'br') out += '<br>';
          else if (tag) out += `<${tag}>${clean(n)}</${tag}>`;
          else out += clean(n); // unknown element: keep its (escaped) text, drop the tag
        }
      });
      return out;
    };
    const inner = clean(tpl.content).trim();
    return inner ? `<div class="lh-body">${inner}</div>` : '';
  }

  window.renderLHPage = renderLHPage;
  window.bootLHPage = bootLHPage;
  window.lhS01 = { DEFAULT_PAGE, mergePage, renderLHPage, bootLHPage, focalPointToPosition, getQuestionVideoReveal };
})();
