#!/usr/bin/env python3
"""
adapt-storyboard.py — the tool: SDI Engage rich_page storyboard -> our lh-s01 PAGED course.

Per the ratified render/treatment plan (docs/team-comms/course-render-treatment-plan-v4):
each Engage rich_page block becomes one lh-s01 page (the midwest-nice-full model), labeled with an
explicit templateId, carrying source breadcrumbs, gating, narration + figure (or explicit null).
This is the ~80% first pass; humans fine-tune after.

  usage: adapt-storyboard.py <storyboard.json> <out_course_dir> [courseId] [courseTitle]
  storyboard.json = {id,title,screens:[{id,title,objectives,blocks:[...]}]} (one chapter or a course)

Contract per page (plan v4 §2): id, source{screenId,blockIndex,blockType}, templateId, objectiveId,
seq, advance.requires, content.narration (or null), content.figure (or null), _debug.source (pilot).
"""
import json, sys, os, shutil, re

def text(s):  # Engage prose is trusted constrained HTML; pass through, coerce None->''
    return '' if s is None else str(s)

def first(*xs):
    for x in xs:
        if x is not None: return x
    return None

SETTINGS = lambda placement='center': {
    "theme": "htim-primary", "layout": "centered",
    "features": {"header": True, "logo": True, "progress": True, "menu": True, "back": True,
                 "annotations": True, "reducedMotion": True},
    "placement": {"v": placement, "h": "center", "width": 90},
    "panel": {"opacity": 90, "blur": 0},
}

# assetId (logical media name) -> public URL, from the Engage course-asset-library catalog.
# Storyboards reference real client photos by logical name (deck_<module>_imageN.jpeg); the bytes
# live at public blob URLs. We bake the absolute URL into each page so the runtime (which passes
# https: srcs through untouched) renders the real image instead of a blank gradient.
ASSET_MAP = {}

def load_asset_map(catalog_path):
    d = json.load(open(catalog_path))
    lib = d.get('library') if isinstance(d, dict) and 'library' in d else d  # accept API envelope or raw
    amap = {}
    for a in ((lib or {}).get('assets') or []):
        aid, url = a.get('assetId'), a.get('url')
        if not aid or not url: continue
        amap[aid.lower()] = url
        amap.setdefault(re.sub(r'\.[a-z0-9]+$', '', aid.lower()), url)  # ext-drift tolerant (.jpeg vs .jpg)
    return amap

def resolve_src(src):
    if not src or not ASSET_MAP: return src
    s = src.lower()
    return ASSET_MAP.get(s) or ASSET_MAP.get(re.sub(r'\.[a-z0-9]+$', '', s)) or src  # miss -> keep logical name

def media_to_figure(m):
    if not isinstance(m, dict) or not m.get('src'): return None
    return {"src": resolve_src(m.get('src')), "alt": m.get('alt') or ''}

def choices_from(options, graded=True, predict=False):
    out = []
    for i, o in enumerate(options or []):
        cid = o.get('id') or chr(ord('a') + i)
        fb = o.get('feedback')
        if fb is None and (o.get('reasoning') or o.get('consequence')):
            fb = ' '.join(filter(None, [
                ('Why: ' + o['reasoning']) if o.get('reasoning') else None,
                ('What happens: ' + o['consequence']) if o.get('consequence') else None]))
        out.append({"id": cid, "text": text(first(o.get('label'), o.get('text'), o.get('reveal'))),
                    "cue": o.get('cue'),
                    "correct": (bool(o.get('correct')) if not predict else False),
                    "feedback": text(first(fb, o.get('reveal'), ''))})
    return out

# ---- one block -> one lh-s01 page (returns a page dict, or None to drop/merge) ----
def block_to_page(screen, bi, b, seq, pending_breath):
    t = b.get('type')
    objective = (screen.get('objectives') or [None])[0]
    base = {
        "template": "lh-s01", "title": "", "subtitle": "", "theme": "htim-primary",
        "layout": "centered", "t": 3, "settings": SETTINGS(),
        "images": {"hero": {"background": {}}},
        "source": {"screenId": screen.get('id'), "blockIndex": bi, "blockType": t},
        "objectiveId": objective, "seq": seq,
        "_debug": {"source": b},
    }
    c = {"eyebrow": None, "headline": "", "body": "", "cta": "Continue",
         "figure": None, "narration": None}

    def fig(m): c["figure"] = media_to_figure(m)
    tid, advance = t, "scroll"

    if t == 'hero_cold_open':
        tid = 'intro'
        c.update(eyebrow=(screen.get('title') or 'Chapter'), headline=text(first(b.get('tension'), b.get('headline'))),
                 body=text(first(b.get('subtitle'), b.get('deck'))), cta="Begin")
        m = media_to_figure(b.get('media') or b.get('image'))
        if m: base["images"]["hero"]["background"] = {"src": m["src"], "alt": m["alt"]}  # cinematic full-bleed
        advance = "scroll"
    elif t == 'pre_question':
        tid, advance = 'predict', 'interaction'
        c.update(eyebrow="Predict", headline=text(b.get('prompt')), body="", choices=choices_from(b.get('options'), predict=True), cta="See more")
    elif t == 'stakes':
        tid = 'stat'
        secs = [{"heading": text(s.get('value')), "body": text(s.get('label'))} for s in (b.get('stats') or [])]
        c.update(eyebrow="Why it matters", headline=text(first(b.get('heading'), b.get('title'))), body=text(b.get('body')))
        if secs: c["sections"] = secs  # adaptive: stat chips only when present
        fig(b.get('media'))
    elif t == 'concept':
        tid = 'concept'
        c.update(eyebrow="The idea", headline=text(first(b.get('heading'), b.get('title'))), body=text(b.get('story')))
        if b.get('keyLine'): c["pullquote"] = text(b['keyLine'])
        model = b.get('model')
        if isinstance(model, dict) and model.get('body'):
            c["reveal"] = {"label": text(model.get('title') or 'The model'), "body": text(model['body'])}
        if b.get('why'): c.setdefault('sections', []).append({"heading": "Why it matters", "body": text(b['why'])})
        fig(b.get('media'))
    elif t == 'framework':
        tid = 'framework'
        steps = [{"heading": f"{i+1}. {text(s.get('title'))}", "body": text(s.get('body'))} for i, s in enumerate(b.get('steps') or [])]
        c.update(eyebrow="The framework", headline=text(first(b.get('heading'), b.get('title'))), sections=steps)
        fig(b.get('media'))
    elif t == 'scenario':
        tid, advance = 'decision', 'interaction'
        c.update(eyebrow="Decide", headline=text(first(b.get('heading'), b.get('title'))), body=text(b.get('situation')),
                 choices=choices_from(b.get('options'), graded=True))
        if b.get('remediation'): c["reveal"] = {"label": "Not sure?", "body": text(b['remediation'])}
        fig(b.get('media'))
    elif t == 'check_judgment':
        tid, advance = 'knowledge-check', 'interaction'
        src = b.get('gradedCheck') or b.get('fallbackOptions') or []
        c.update(eyebrow="Knowledge check", headline=text(first(b.get('question'), b.get('label'))), body=text(b.get('scenario')),
                 choices=choices_from(src, graded=True))
        if b.get('modelAnswer'): c["reveal"] = {"label": "Compare with a model answer", "body": text(b['modelAnswer'])}
    elif t == 'commitment':
        tid, advance = 'commit', 'interaction'
        secs = [{"body": text(x)} for x in (b.get('situations') or b.get('triggers') or [])]
        c.update(eyebrow="Commit", headline=text(first(b.get('heading'), b.get('title'))),
                 body=text(first(b.get('actionLabel'), b.get('actionLeadIn'))), journal=True)
        if secs: c["sections"] = secs
    elif t == 'breath':
        return ('breath', text(b.get('line') or b.get('quote')))  # signal: merge into previous page
    else:
        tid = t or 'lesson'
        c.update(headline=text(b.get('title') or t), body=text(b.get('onScreenText')))

    base["templateId"] = tid
    base["title"] = c["headline"] or screen.get('title') or base["source"]["screenId"]
    base["content"] = c
    base["advance"] = {"requires": advance}
    # Treatment-neutral identity (consensus v3 §6a.1): templateId is overridable *data*, NOT part of
    # the page id — else changing a block's treatment would change its address and detach overrides.
    base["id"] = f"{screen.get('id')}-b{bi:02d}"
    return base

# worked_faded explodes into 3 paged practice beats (fade level is EXPLICIT in the data keys)
def practice_page(s, bi, tier, tid, tier_key, reveal_label, advance, seq):
    objective = (s.get('objectives') or [None])[0]
    c = {"eyebrow": "Practice", "headline": text(tier.get('prompt')), "body": "",
         "cta": "Continue", "figure": None, "narration": None}
    if tier.get('hint'): c["hint"] = text(tier['hint'])
    ans = first(tier.get('answer'), tier.get('body'))
    if ans: c["reveal"] = {"label": reveal_label, "body": text(ans)}
    if advance == 'interaction': c["journal"] = True  # learner writes an answer, then acknowledges (plan v4 §3)
    # id disambiguated by the STRUCTURAL fade key (worked/partial/independent), not templateId —
    # the 3 tiers share one source block, so the key is identity; templateId stays overridable data.
    return {"id": f"{s.get('id')}-b{bi:02d}-{tier_key}", "template": "lh-s01", "templateId": tid,
            "title": c["headline"] or s.get('id'), "subtitle": "", "theme": "htim-primary",
            "layout": "centered", "t": 3, "settings": SETTINGS(), "images": {"hero": {"background": {}}},
            "content": c, "source": {"screenId": s.get('id'), "blockIndex": bi, "blockType": "worked_faded", "tier": tier_key},
            "objectiveId": objective, "seq": seq, "advance": {"requires": advance}, "_debug": {"source": tier}}

def adapt(storyboard, course_id=None, course_title=None, seq_start=0):
    screens = storyboard.get('screens', [])
    pages, seq = [], seq_start
    for s in screens:
        last_page = None
        for bi, b in enumerate(s.get('blocks', []), 1):
            t = b.get('type')
            if t == 'breath':
                # MERGE breath into the previous page as a closing pullquote (plan v4 §3)
                if last_page is not None:
                    last_page["content"]["pullquote"] = text(first(b.get('line'), b.get('quote')))
                continue
            if t == 'worked_faded':
                for tier_key, tid, label, adv in [('worked', 'practice-worked', 'Worked example', 'scroll'),
                                                  ('partial', 'practice-guided', 'Model answer', 'interaction'),
                                                  ('independent', 'practice-solo', 'Model answer', 'interaction')]:
                    tier = b.get(tier_key)
                    if not isinstance(tier, dict): continue
                    seq += 1
                    p = practice_page(s, bi, tier, tid, tier_key, label, adv, seq)
                    pages.append(p); last_page = p
                continue
            res = block_to_page(s, bi, b, seq, None)
            seq += 1; res["seq"] = seq
            pages.append(res); last_page = res
    return pages

def slugify(s):
    return re.sub(r'[^a-z0-9]+', '-', (s or '').lower()).strip('-') or 'chapter'

def load_storyboard(path):
    """Accept the raw deliverable record OR the client-preview shape; return the content dict (one chapter)."""
    d = json.load(open(path))
    if 'content' in d and isinstance(d['content'], dict) and 'screens' in d['content']:
        return d['content']
    return d

def adapt_course(storyboards):
    """storyboards: ordered list of per-chapter content dicts -> [{chapterId,title,slug,pages}], continuous seq."""
    chapters, seq = [], 0
    for ci, sb in enumerate(storyboards, 1):
        pages = adapt(sb, seq_start=seq)
        seq += len(pages)
        slug = sb.get('chapter') or sb.get('id') or slugify(sb.get('title')) or f'chapter-{ci:02d}'
        chapters.append({"chapterId": f"ch{ci:02d}", "slug": slug,
                         "title": sb.get('title') or f'Chapter {ci}', "pages": pages})
    return chapters

def write_course(chapters, out, course_id, course_title):
    """chapters: list of {chapterId,slug,title,pages}. Emits per-chapter manifests + course.json."""
    if os.path.exists(out): shutil.rmtree(out)
    os.makedirs(out + '/pages')
    course_chapters = []
    for ch in chapters:
        meta = []
        for p in ch['pages']:
            os.makedirs(f"{out}/pages/{p['id']}", exist_ok=True)
            json.dump(p, open(f"{out}/pages/{p['id']}/page.json", 'w'), indent=2)
            meta.append({"id": p['id'], "title": p['title'], "templateId": "lh-s01",
                         "objective": p.get('objectiveId'), "advance": p.get('advance'), "enabled": True})
        manifest = f"{ch['chapterId']}.json"
        json.dump({"schemaVersion": "0.1.0", "chapterId": ch['chapterId'], "title": ch['title'],
                   "slug": ch['slug'], "navigation": {"linear": True}, "pages": meta},
                  open(f"{out}/{manifest}", 'w'), indent=2)
        course_chapters.append({"chapterId": ch['chapterId'], "title": ch['title'], "json": manifest})
    json.dump({"schemaVersion": "0.1.0", "courseId": course_id, "title": course_title, "language": "en-US",
               "theme": {"themeId": "htim-primary"}, "skin": {"skinId": "beacon"}, "defaultStyle": "cinematic",
               "navigation": {"linear": True, "showBack": True, "menu": True},
               "chapters": course_chapters}, open(f"{out}/course.json", 'w'), indent=2)
    return sum(len(ch['pages']) for ch in chapters)

if __name__ == '__main__':
    # New CLI (multi-chapter):  adapt-storyboard.py [--assets <catalog.json>] <out_dir> <courseId> <courseTitle> <sb1.json> [sb2.json ...]
    # --assets = the Engage course-asset-library catalog (resolves logical media names -> public image URLs).
    # Each storyboard file = one chapter (in order). A single file still works (one-chapter course).
    argv = sys.argv[1:]
    if '--assets' in argv:
        i = argv.index('--assets'); catalog = argv[i + 1]; del argv[i:i + 2]
        ASSET_MAP = load_asset_map(catalog)
    if len(argv) >= 4:
        out, cid, title = argv[0], argv[1], argv[2]
        sb_paths = argv[3:]
    else:  # legacy form: <storyboard> <out> [courseId] [courseTitle]
        sb_paths, out = [argv[0]], argv[1]
        cid = argv[2] if len(argv) > 2 else 'htim-paged'
        title = argv[3] if len(argv) > 3 else 'HTIM (paged)'
    storyboards = [load_storyboard(p) for p in sb_paths]
    chapters = adapt_course(storyboards)
    n = write_course(chapters, out, cid, title)
    from collections import Counter
    dist = Counter(p['templateId'] for ch in chapters for p in ch['pages'])
    total_screens = sum(len(sb.get('screens', [])) for sb in storyboards)
    # image-resolution tally (heroes + figures that got a real URL vs left as a logical-name miss)
    img_total = img_url = 0
    def _imgsrcs(p):
        out = []
        bg = ((p.get('images') or {}).get('hero') or {}).get('background') or {}
        if bg.get('src'): out.append(bg['src'])
        fig = (p.get('content') or {}).get('figure')
        if isinstance(fig, dict) and fig.get('src'): out.append(fig['src'])
        return out
    for ch in chapters:
        for p in ch['pages']:
            for s in _imgsrcs(p):
                img_total += 1
                if s.startswith('http'): img_url += 1
    print(f"adapted {len(storyboards)} chapter(s), {total_screens} objective screens -> {n} lh-s01 pages")
    for ch in chapters:
        print(f"  {ch['chapterId']}  {len(ch['pages']):>3} pages  {ch['title']}")
    print("templateId distribution:", dict(dist))
    print(f"images: {img_url}/{img_total} resolved to a real URL" + (" (no --assets catalog given)" if not ASSET_MAP else ""))
