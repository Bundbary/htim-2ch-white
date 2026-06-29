#!/usr/bin/env node
/**
 * adapt-storyboard.mjs — Node CLI for the storyboard→lh-s01 adapter. The PURE transform now lives in
 * adapt-core.mjs (shared with the browser for client-side-adapt-at-boot); this file adds the fs I/O
 * (load master/catalog, write the materialized course tree) + the CLI.
 *
 *   node adapt-storyboard.mjs --master <master.json> [--assets <catalog.json>] <out_dir> <courseId> <courseTitle>
 *   node adapt-storyboard.mjs [--assets <catalog.json>] <out_dir> <courseId> <courseTitle> <sb1.json> [sb2.json ...]   (legacy per-chapter)
 */
import fs from 'fs';
import path from 'path';
import { adaptMaster, adaptCourse, buildAssetMap, setAssetMap } from './adapt-core.mjs';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function loadAssetMap(catalogPath) { setAssetMap(buildAssetMap(JSON.parse(fs.readFileSync(catalogPath, 'utf8')))); }
function loadStoryboard(p) {
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  return (isObj(d.content) && 'screens' in d.content) ? d.content : d;
}
function loadMaster(p) {
  const d = JSON.parse(fs.readFileSync(p, 'utf8'));
  return (isObj(d.content) && Array.isArray(d.content.screens)) ? d.content : d;  // accept envelope or raw
}

// Serialize EXACTLY like Python json.dump(indent=2, ensure_ascii=True): non-ASCII escaped to \uXXXX, no trailing newline.
function pyJson(obj) {
  return JSON.stringify(obj, null, 2).replace(/[\u0080-\uffff]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}
function writeCourse(chapters, out, courseId, courseTitle) {
  // Remove only the GENERATED artifacts (pages/, ch*.json, course.json); PRESERVE _source/, overrides.json, overrides.sample.json.
  fs.rmSync(path.join(out, 'pages'), { recursive: true, force: true });
  for (const f of (fs.existsSync(out) ? fs.readdirSync(out) : [])) {
    if (/^ch\d+\.json$/.test(f) || f === 'course.json') fs.rmSync(path.join(out, f), { force: true });
  }
  fs.mkdirSync(path.join(out, 'pages'), { recursive: true });
  const courseChapters = [];
  for (const ch of chapters) {
    const meta = [];
    for (const p of ch.pages) {
      fs.mkdirSync(path.join(out, 'pages', p.id), { recursive: true });
      fs.writeFileSync(path.join(out, 'pages', p.id, 'page.json'), pyJson(p));
      meta.push({ id: p.id, title: p.title, templateId: 'lh-s01', objective: (p.objectiveId === undefined ? null : p.objectiveId), advance: p.advance, enabled: true });
    }
    const manifest = `${ch.chapterId}.json`;
    fs.writeFileSync(path.join(out, manifest), pyJson({ schemaVersion: '0.1.0', chapterId: ch.chapterId, title: ch.title, slug: ch.slug, navigation: { linear: true }, pages: meta }));
    courseChapters.push({ chapterId: ch.chapterId, title: ch.title, json: manifest });
  }
  fs.writeFileSync(path.join(out, 'course.json'), pyJson({ schemaVersion: '0.1.0', courseId, title: courseTitle, language: 'en-US',
    theme: { themeId: 'htim-primary' }, skin: { skinId: 'beacon' }, defaultStyle: 'cinematic',
    navigation: { linear: true, showBack: true, menu: true }, chapters: courseChapters }));
  return chapters.reduce((n, ch) => n + ch.pages.length, 0);
}

// ---- CLI ----
const argv = process.argv.slice(2);
let masterPath = null, hasAssets = false;
if (argv.includes('--master')) { const i = argv.indexOf('--master'); masterPath = argv[i + 1]; argv.splice(i, 2); }
if (argv.includes('--assets')) { const i = argv.indexOf('--assets'); loadAssetMap(argv[i + 1]); hasAssets = true; argv.splice(i, 2); }
let out, cid, title, sbPaths, chapters, storyboards = [];
if (masterPath) {
  [out, cid, title] = argv;
  chapters = adaptMaster(loadMaster(masterPath));
} else {
  if (argv.length >= 4) { [out, cid, title] = argv; sbPaths = argv.slice(3); }
  else { sbPaths = [argv[0]]; out = argv[1]; cid = argv[2] || 'htim-paged'; title = argv[3] || 'HTIM (paged)'; }
  storyboards = sbPaths.map(loadStoryboard);
  chapters = adaptCourse(storyboards);
}
const n = writeCourse(chapters, out, cid, title);
const dist = {};
let imgTotal = 0, imgUrl = 0;
for (const ch of chapters) for (const p of ch.pages) {
  dist[p.templateId] = (dist[p.templateId] || 0) + 1;
  const srcs = [];
  const bg = ((p.images || {}).hero || {}).background || {};
  if (bg.src) srcs.push(bg.src);
  const f = (p.content || {}).figure;
  if (isObj(f) && f.src) srcs.push(f.src);
  for (const s of srcs) { imgTotal += 1; if (s.startsWith('http')) imgUrl += 1; }
}
console.log(masterPath
  ? `adapted master (${masterPath}) -> ${chapters.length} chapters, ${n} lh-s01 pages`
  : `adapted ${storyboards.length} chapter(s), ${storyboards.reduce((a, sb) => a + (sb.screens || []).length, 0)} objective screens -> ${n} lh-s01 pages`);
for (const ch of chapters) console.log(`  ${ch.chapterId}  ${String(ch.pages.length).padStart(3)} pages  ${ch.title}`);
console.log('templateId distribution:', dist);
console.log(`images: ${imgUrl}/${imgTotal} resolved to a real URL` + (hasAssets ? '' : ' (no --assets catalog given)'));
