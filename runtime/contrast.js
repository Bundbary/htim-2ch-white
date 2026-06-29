/*
 * LH course — background-contrast sampler (yoga2). Brand-safe adaptive logo color:
 * where chrome has no solid bar behind it, sample the hero-image pixels actually sitting
 * behind the logo and pick the BRAND-APPROVED logo color with the best WCAG contrast.
 * The mark itself is never altered (no outlines/glows) — only its approved color changes.
 *
 * Cost: one drawImage of a ~24×12 region + ~300-pixel average, once per render/resize
 * (debounced). ~1ms; nothing continuous.
 */
(function () {
  // brand-guide logo colors only (mask = "a logo in every brand color" for free)
  const BRAND = [
    { id: 'white', css: '#FFFFFF', rgb: [255, 255, 255] },
    { id: 'navy', css: '#0B2545', rgb: [11, 37, 69] },
    { id: 'cream', css: '#F7F1E5', rgb: [247, 241, 229] }
  ];
  function chan(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function lum(r, g, b) { return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b); }
  BRAND.forEach((b) => { b.lum = lum(b.rgb[0], b.rgb[1], b.rgb[2]); });
  function contrast(l1, l2) { const a = Math.max(l1, l2) + 0.05, b = Math.min(l1, l2) + 0.05; return a / b; }

  // split a multi-layer background-image string on top-level commas
  function splitLayers(s) {
    const out = []; let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }
  // estimate luminance of a CSS gradient from its color stops (base layer), weighted by alpha.
  // Used when the hero is a gradient placeholder rather than a photo.
  function gradientLuminance(bgImage) {
    const layers = splitLayers(bgImage);
    const base = layers[layers.length - 1] || '';
    const cols = [...base.matchAll(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/g)];
    if (!cols.length) return null;
    let t = 0, w = 0;
    for (const c of cols) {
      const a = c[4] === undefined ? 1 : parseFloat(c[4]);
      t += lum(+c[1], +c[2], +c[3]) * a; w += a;
    }
    return w > 0 ? t / w : null;
  }

  // average luminance of the hero-image pixels behind `regionEl` (replicates cover+focal math;
  // approximate to the hero border-box — good enough for a region average)
  async function sampleBehind(heroEl, regionEl) {
    const cs = getComputedStyle(heroEl);
    const urls = [...cs.backgroundImage.matchAll(/url\("?([^")]+)"?\)/g)];
    if (!urls.length) return gradientLuminance(cs.backgroundImage); // gradient hero — estimate from color stops
    const src = urls[urls.length - 1][1];
    const img = new Image();
    img.src = src;
    if (!img.complete) await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    const hr = heroEl.getBoundingClientRect(), rr = regionEl.getBoundingClientRect();
    const cw = hr.width, ch = hr.height, iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih || !rr.width || !rr.height) return null;
    const scale = Math.max(cw / iw, ch / ih);            // background-size: cover
    const dw = iw * scale, dh = ih * scale;
    const posList = cs.backgroundPosition.split(',');
    const pos = (posList[posList.length - 1] || '50% 50%').trim().split(/\s+/);
    const px = parseFloat(pos[0]) || 50, py = parseFloat(pos[1]) || 50;
    const offX = (cw - dw) * px / 100, offY = (ch - dh) * py / 100;
    const rx = rr.left - hr.left, ry = rr.top - hr.top;
    const cv = document.createElement('canvas'); cv.width = 24; cv.height = 12;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    try {
      ctx.drawImage(img,
        (rx - offX) / scale, (ry - offY) / scale, Math.max(1, rr.width / scale), Math.max(1, rr.height / scale),
        0, 0, 24, 12);
      const d = ctx.getImageData(0, 0, 24, 12).data;
      let t = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { t += lum(d[i], d[i + 1], d[i + 2]); n++; }
      return t / n;
    } catch (_e) { return null; }                        // tainted canvas (cross-origin) — skip gracefully
  }

  async function pickLogoColor(heroEl, regionEl) {
    const L = await sampleBehind(heroEl, regionEl);
    if (L == null) return null;
    let best = BRAND[0], bc = 0;
    for (const b of BRAND) { const c = contrast(b.lum, L); if (c > bc) { bc = c; best = b; } }
    return { id: best.id, color: best.css, bgLum: L, contrast: bc };
  }

  window.LHContrast = { pickLogoColor, sampleBehind };
})();
