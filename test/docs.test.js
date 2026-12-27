// The docs microsite (tools/docs): built into a temporary folder from the copy, the game's data and the committed crops
// and screenshots. Every unit and building of both peoples on its page, in the Build list's order, each figure the
// data's (a cost, a population or grid, what it needs, its description); How to play's figures (the Market's rate, the
// caps, the mines, the coverage) the data's; the crops cut from today's art; every screenshot the copy names made;
// each page's head (title, description, canonical, cards, structured data); images with alt, sizes and lazy loading;
// the sitemap and llms.txt; American English without em dashes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { TABS } from '../tools/docs/html.mjs';
import { takeBasicLink } from '../src/client/basic-link.js';
import { screenAwake } from '../src/client/wake-lock.js';
import { tmpdir } from 'node:os';

const pkg = new URL('../src/engine/pkg/data.js', import.meta.url);
const skip = !existsSync(pkg) && 'no WASM built (npm run build:wasm)';
const C = skip ? null : await import('../src/engine/constants.js');
const docs = skip ? null : await import('../tools/docs/build.mjs');
const D = skip ? null : await import('../tools/docs/data.mjs');
const S = skip ? null : await import('../tools/docs/sprites.mjs');
const P = skip ? null : await import('../tools/docs/pages.mjs');
const L = await import('../site/listing.mjs');

let out = null, pages = null;
const FEEDBACK = '/docs/feedback/';
const playHref = (path) => ({ '/docs/expedition/': '/?side=expedition', '/docs/kingdom/': '/?side=kingdom' })[path] || '/';
const page = (path) => readFileSync(join(out, path, 'index.html'), 'utf8');
if (!skip) { out = mkdtempSync(join(tmpdir(), 'ebbfall-docs-')); pages = docs.buildDocs(out, 'Version abc (last game update def)'); }
test.after(() => out && rmSync(out, { recursive: true, force: true }));

const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Each entry of a people page: { unit, kind, cost, supply, needs, head (its name and chips), role, desc, signal }, in
 *  the page's order. */
function entries(html) {
  const un = (t) => t.replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  return [...html.matchAll(/<li class="(bld|unit)" id="(\w+)" data-kind="\w+" data-cost="(\d+)" data-supply="(\d+)"(?: data-needs="([^"]+)")?>/g)].map(m => {
    const [, cls, kind, cost, supply, needs] = m, c = html.indexOf('<div class="chips">', m.index), head = html.slice(m.index, html.indexOf('</div>', c));
    const alt = un(unesc(head.match(/<img [^>]*alt="([^"]*)"/)[1]));
    const role = html.match(new RegExp(`<span class="role" data-of="${kind}">([^<]*)</span>`)), desc = html.match(new RegExp(`<p class="desc" data-of="${kind}">([^<]*)</p>`));
    return { unit: cls === 'unit', kind, cost: +cost, supply: +supply, needs: needs || null, head, alt, role: role ? un(role[1]) : '', desc: desc ? un(desc[1]) : '', signal: head.includes('class="sig"') };
  });
}

test('every unit and building of each people is on its page, in its order, each figure the data\'s', { skip }, () => {
  for (const [race, path] of [['humans', '/docs/kingdom/'], ['vael', '/docs/expedition/']]) {
    const f = C.FACTIONS[race], es = entries(page(path));
    // What the game offers, from the sim's own lists (not through the docs' code): the Build list's buildings, each
    // followed by what it trains.
    const want = [...new Set([f.hq, ...f.buildBasic, ...f.buildAdvanced])].flatMap(b => [b, ...(C.BUILDINGS[b].trains || [])]);
    assert.deepEqual(es.map(e => e.kind), want, `${path}: every kind, in order`);
    for (const e of es) {
      const d = e.unit ? C.UNITS[e.kind] : C.BUILDINGS[e.kind];
      assert.equal(e.cost, d.cost[0], `${e.kind}: cost`);
      assert.equal(e.supply, d.supply || 0, `${e.kind}: places`);
      assert.equal(e.needs, d.req ? C.BUILDINGS[d.req].name : null, `${e.kind}: needs`);
      // The chips say the same figures the attributes do.
      assert.match(e.head, new RegExp(`<b>${d.cost[0]}</b>`), `${e.kind}: the cost shown`);
      if (d.supply) assert.match(e.head, new RegExp(`<em>${f.grid ? 'GRID' : 'POP'}</em><b>${e.unit ? '' : '\\+'}${d.supply}</b>`), `${e.kind}: the places shown`);
      if (d.req) assert.match(e.head, new RegExp(`Needs an? ${C.BUILDINGS[d.req].name}<`), `${e.kind}: what it needs, shown`);
      assert.match(e.head, new RegExp(`<h[34]>${d.name}(<i class="sig"|</h)`), `${e.kind}: its name`);
      // Its picture's alt text: the game, the kind's name, its people and kind, its role line (all the sim's words).
      const role = d.what ? `: ${d.what[0].toLowerCase()}${d.what.slice(1)}` : '';
      assert.equal(e.alt, `Ebbfall's ${d.name}, ${/^[AEIOU]/.test(f.name) ? 'an' : 'a'} ${f.name} ${e.unit ? 'unit' : 'building'}${role}`, `${e.kind}: the picture's alt text`);
      // Its lines are the game's: the role line and the description, without the "Needs a X." the chip says and the
      // machines' "Needs signal" sentence (their building says it once, the dot marks them); one of the two when it
      // says no more than the other.
      const need = d.req ? ` Needs ${/^[AEIOU]/.test(C.BUILDINGS[d.req].name) ? 'an' : 'a'} ${C.BUILDINGS[d.req].name}.` : '';
      const signal = d.desc.match(/ Needs signal: [^.]*\./)?.[0] || '';
      const full = d.desc.slice(0, d.desc.length - need.length).replace(signal, '');
      assert.ok(e.role || e.desc, `${e.kind}: a line`);
      if (e.role) assert.equal(e.role, d.what, `${e.kind}: the role line`);
      if (e.desc) assert.equal(e.desc, full, `${e.kind}: the description`);
      assert.equal(e.signal, !!signal, `${e.kind}: the signal dot on a machine`);
      const w = (t) => new Set(t.toLowerCase().match(/[a-z0-9]+/g).filter(x => !['a', 'an', 'and', 'the', 'with', 'by', 'its', 'it', 'itself', 'no', 'of', 'to'].includes(x)));
      const inside = (a, b) => [...w(a)].every(x => w(b).has(x));
      if (e.role && e.desc) assert.ok(!inside(e.role, e.desc) && !inside(e.desc, e.role), `${e.kind}: two lines that say different things`);
      if (!e.desc) assert.ok(inside(full, d.what), `${e.kind}: the description left out says no more than the role line`);
      if (!e.role) assert.ok(inside(d.what, full), `${e.kind}: the role line left out says no more than the description`);
      assert.doesNotMatch(e.desc, /Needs an? |Needs signal/, `${e.kind}: the need said once`);
    }
  }
});

test('the machines\' signal said once, on the building that makes them, with a legend for the dot', { skip }, () => {
  const html = page('/docs/expedition/');
  const makers = Object.entries(C.BUILDINGS).filter(([, b]) => (b.trains || []).some(u => C.RADIO.machines.has(u))).map(([k]) => k);
  assert.ok(makers.length >= 2, makers.join());
  for (const k of makers) assert.match(html, new RegExp(`<p class="signal" data-of="${k}"><i class="sig" aria-hidden="true"></i>Its machines need signal: they are slower outside`), k);
  assert.equal((html.match(/need signal: they are slower outside/g) || []).length, makers.length, 'once for each maker');
  assert.match(html, /<i class="sig" aria-hidden="true"><\/i>needs signal</, 'the legend');
  assert.doesNotMatch(page('/docs/kingdom/'), /class="signal"/, 'none for the Kingdom');
});

test('a kind trained nowhere (the healers) is on no page; nothing on a page is from the other people', { skip }, () => {
  const all = pages.map(p => page(p.path)).join('');
  for (const k of ['medic', 'halo']) assert.ok(!new RegExp(`data-kind="${k}"`).test(all), k);
  for (const [path, other] of [['/docs/kingdom/', 'vael'], ['/docs/expedition/', 'humans']]) {
    const mine = entries(page(path)).map(e => e.kind), f = C.FACTIONS[other];
    const theirs = [f.hq, ...f.buildBasic, ...f.buildAdvanced].flatMap(b => [b, ...(C.BUILDINGS[b].trains || [])]);
    assert.deepEqual(mine.filter(k => theirs.includes(k)), [], path);
  }
});

test('How to play: its figures are the data\'s (the Market\'s rate, the caps, the mines, the Data center\'s area)', { skip }, () => {
  const html = page('/docs/how-to-play/');
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  assert.match(html, new RegExp(`Market earns about a gold every ${words[Math.round(1 / C.PUMP_RATE)]} seconds`));
  const K = C.FACTIONS.humans, X = C.FACTIONS.vael;
  assert.ok(html.includes(`the Castle gives ${C.BUILDINGS[K.hq].supply}, each Cottage ${C.BUILDINGS[K.supply].supply}, up to ${C.POP_MAX}`));
  assert.ok(html.includes(`the Data center gives ${C.BUILDINGS[X.hq].supply}, each Substation ${C.BUILDINGS[X.supply].supply}, up to ${C.GRID_MAX}`));
  assert.ok(html.includes(`Up to ${words[C.UNITS[K.worker].mineCap]} Villagers, or ${words[C.UNITS[X.worker].mineCap]} Bots, work a mine at once`));
  assert.ok(html.includes(`within ${C.RADIO.areas.conflux} tiles of a finished Data center`));
  assert.ok(html.includes('A finished Uplink on your team gives them signal across the map.'));
  assert.ok(html.includes(`up to ${words[C.BUILDINGS[X.market].perHq]} per Data center`));
  assert.ok(html.includes(`At ${C.POP_MAX} population or ${C.GRID_MAX} grid, you need to free a place`));
  assert.match(html, /human player with a worker left can rebuild/);
  assert.match(html, /Defenses stay on the first page/);
  assert.match(html, /first wave around 5:30 to 10:00/);
  assert.match(html, /Spend your gold or energy/);
  assert.match(page('/docs/'), /host can give an open seat to a computer/);
  assert.match(page('/docs/kingdom/'), /<b>Trade<\/b>.*Expand trade routes, then Raise commercial taxes/);
  // The diagrams' figures too.
  assert.ok(html.includes(`${C.UNITS[K.worker].mineCap} Villagers at once`) && html.includes(`${C.UNITS[X.worker].mineCap} Bots at once`), 'the economy diagram');
  assert.ok(html.includes(`Data center: ${C.RADIO.areas.conflux} tiles`) && html.includes('Uplink: the whole map'), 'the signal diagram');
});

test('the Kingdom page claims no reach for its siege the data does not back (the Rover outranges the Cannon)', { skip }, () => {
  const html = page('/docs/kingdom/');
  const trained = (f) => [...new Set([f.hq, ...f.buildBasic, ...f.buildAdvanced])].flatMap(b => C.BUILDINGS[b].trains || []);
  const reach = (f, siege) => Math.max(0, ...trained(f).map(k => C.UNITS[k]).filter(u => !u.air && u.weapon && (!siege || u.weapon.siege)).map(u => u.weapon.range));
  const ours = reach(C.FACTIONS.humans, true), theirs = reach(C.FACTIONS.vael, false);
  assert.ok(ours > 0 && theirs > 0, `ranges read: ${ours}, ${theirs}`);
  if (theirs >= ours) assert.doesNotMatch(html, /siege outranges (anything|everything)/, `the Expedition reaches ${theirs} tiles on the ground, the Kingdom's siege ${ours}`);
});

test('every figure token names a figure, every diagram and screenshot exists (an unknown one fails the build)', { skip }, () => {
  assert.throws(() => P.fill('{{n nope}}', {}), /no figure/);
  assert.throws(() => P.fill('{{nope}}', {}), /unknown token/);
  assert.throws(() => P.fill('{{diagram nope}}', {}), /no diagram/);
  assert.throws(() => P.fill('{{figure shot-desktop-hud | nope=x}}', {}), /no box "nope"/);
  assert.deepEqual(P.copyFiles().sort(), [...P.PAGES, ...P.UNLISTED].map(([n]) => n).sort(), 'each copy file is a page or unlisted');
  const shots = JSON.parse(readFileSync(P.SHOTS, 'utf8'));
  for (const p of P.PAGES) {
    const { body } = P.readCopy(p[0]);
    for (const [, name] of body.matchAll(/\{\{\s*figure\s+([\w-]+)/g)) {
      assert.ok(shots[name], `${p[0]}: shot ${name} made (node tools/docs/shots.mjs)`);
      for (const f of Object.values(shots[name].files)) assert.ok(existsSync(new URL(`../public/docs/img/shots/${f}`, import.meta.url)), f);
    }
  }
  assert.ok(shots.trailer && existsSync(new URL(`../public/docs/media/${shots.trailer.file}`, import.meta.url)), 'the clip');
  const clip = readFileSync(new URL(`../public/docs/media/${shots.trailer.file}`, import.meta.url));
  assert.ok(clip.length < 2 * 1024 * 1024, `the clip is small: ${Math.round(clip.length / 1024)} KB`);
});

test('the annotated shots: each note touching its target, inside the shot, on nothing else, at both sizes', { skip }, () => {
  const shots = JSON.parse(readFileSync(P.SHOTS, 'utf8'));
  for (const name of ['shot-desktop-hud', 'shot-phone-land']) {
    const s = shots[name], keys = Object.keys(s.boxes), aspect = s.w / s.h, at = P.placeNotes(s, keys);
    assert.ok(Array.isArray(s.avoid) && s.avoid.length > 1, `${name}: the shot records what to avoid`);
    for (const z of P.NOTE_SIZES) {
      const W = z.width, H = z.width / aspect;
      at.forEach((p, i) => {
        const [x, y, w, h] = P.noteRect(p, z, aspect), what = `${name} at ${z.width} px: note ${i + 1}`;
        assert.ok(x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1, `${what} inside the shot`);
        const hit = (b) => x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1];
        for (const [k, b] of Object.entries(s.boxes)) assert.ok(!hit(b), `${what} clear of ${k}`);
        const holds = (A, B) => A[0] <= B[0] && A[1] <= B[1] && A[0] + A[2] >= B[0] + B[2] && A[1] + A[3] >= B[1] + B[3];
        s.avoid.filter(a => !Object.values(s.boxes).some(b => P.overlaps(a, b) && !holds(a, b))).forEach((b, j) => assert.ok(!hit(b), `${what} clear of obstacle ${j}`));
        const [bx, by, bw, bh] = s.boxes[keys[i]];
        const gapX = Math.max(bx - (x + w), x - (bx + bw), 0) * W, gapY = Math.max(by - (y + h), y - (by + bh), 0) * H;
        assert.ok(Math.hypot(gapX, gapY) <= P.NOTE_GAP_MAX + 0.5, `${what} within ${P.NOTE_GAP_MAX} px of ${keys[i]} (${gapX.toFixed(1)}, ${gapY.toFixed(1)})`);
        at.forEach((q, j) => { if (j !== i) assert.ok(!hit(P.noteRect(q, z, aspect)), `${what} apart from note ${j + 1}`); });
      });
    }
  }
});

test('the home: one media block at the top, the clip with its middle frame as its poster, still under reduced motion', { skip }, () => {
  const html = page('/docs/'), main = html.slice(html.indexOf('<main'));
  assert.match(main.slice(0, main.indexOf('<h2')), /<a href="https:\/\/youtu\.be\/Zfp7iudO7Bk">Watch the trailer on YouTube<\/a>/);
  assert.doesNotMatch(main, /<iframe\b/i, 'the trailer is a link only');
  const shots = JSON.parse(readFileSync(P.SHOTS, 'utf8'));
  assert.equal((main.match(/<video\b/g) || []).length, 1, 'one clip');
  assert.ok(main.indexOf('<video') < main.indexOf('<h2'), 'at the top, before the first section');
  assert.match(main, new RegExp(`<video src="/docs/media/${shots.trailer.file}" poster="/docs/img/shots/${shots['hero-home'].files.desktop}"`), 'its middle frame as its poster');
  assert.ok(!main.includes(`src="/docs/img/shots/${shots['hero-home'].files.desktop}"`), 'not the still again beside it');
  assert.match(main, /muted loop playsinline preload="none"/, 'the clip fetched only when played (docs.js: once the page has loaded)');
  const js = readFileSync(new URL('../tools/docs/docs.js', import.meta.url), 'utf8'); // (the docs' script: html.mjs)
  assert.match(js, /\.clip video/, 'the script finds the clip');
  assert.match(js, /if \(clips\.length && !reduce\) \{ if \(document\.readyState === 'complete'\) start\(\); else addEventListener\('load', start\); \}/, 'reduced motion: the poster only');
  assert.equal(shots.trailer.file, 'trailer.mp4', 'the file the trailer takes over');
  // Its words: a title, a label that says what plays (the game named), the caption under it.
  assert.equal(shots.trailer.title, 'Ebbfall gameplay: Drones against a Watchtower');
  assert.ok(main.includes(`title="${shots.trailer.title}"`), 'the title');
  assert.match(shots.trailer.alt, /^Ebbfall gameplay: .*drones.*watchtower.*archers.*ballista/i);
  assert.ok(main.includes(`aria-label="${shots.trailer.alt.replace(/"/g, '&quot;')}"`), 'the label');
  assert.ok(main.includes('<figcaption>Drones strike a Watchtower by the Castle; Archers and a Ballista shoot them down.</figcaption>'), 'the caption');
  // Small, and short: two beats in a dozen seconds, within the docs' budget for the home.
  const clip = readFileSync(new URL(`../public/docs/media/${shots.trailer.file}`, import.meta.url));
  assert.ok(clip.length < 300 * 1024, `the clip under 300 KB: ${Math.round(clip.length / 1024)} KB`);
  assert.ok(shots.trailer.seconds >= 11 && shots.trailer.seconds <= 15, `a dozen seconds: ${shots.trailer.seconds}`);
});

test('the controls videos: How to play\'s phone section, first of the controls, opens with the loop (its poster fetched first), its desktop section with the desktop loop (lazy), About none (Stelian: it read as copied from How to play); each fetched only when played, its poster an image over it, labeled for the game; the files small', { skip }, () => {
  const manifest = JSON.parse(readFileSync(P.CONTROLS, 'utf8'));
  const how = page('/docs/how-to-play/'), about = page('/docs/about/');
  // The phone section before the desktop's (most players are on a phone), the page's contents line in the same order;
  // the loop at the start of the phone section: after its heading and before the phone screenshot and the touch table.
  const phone = how.indexOf('<h2 id="phone">'), desktop = how.indexOf('<h2 id="desktop">'), loopAt = how.indexOf('<video src="/docs/media/controls/controls-loop.mp4"', phone);
  assert.ok(phone > how.indexOf('<h2 id="goal">') && phone < desktop && desktop < how.indexOf('<h2 id="gold">'), 'How to play: the goal, the phone, the desktop, then gold');
  assert.ok(loopAt > phone && loopAt < how.indexOf('shot-phone-land', phone) && loopAt < how.indexOf('<table class="touch">'), 'How to play: the loop opens the phone section');
  assert.ok(how.indexOf('shot-desktop-hud') > desktop, 'the desktop controls, with their screenshot, after it');
  const deskLoopAt = how.indexOf('<video src="/docs/media/controls/desktop-loop.mp4"', desktop);
  assert.ok(deskLoopAt > desktop && deskLoopAt < how.indexOf('shot-desktop-hud', desktop) && deskLoopAt < how.indexOf('<h3>Mouse</h3>'), 'How to play: the desktop loop opens the desktop section, before its screenshot');
  const tocAt = how.indexOf('<nav class="toc"'), toc = how.slice(tocAt, how.indexOf('</nav>', tocAt));
  assert.deepEqual([...toc.matchAll(/href="#(\w+)"/g)].map(m => m[1]), [...how.matchAll(/<h2 id="(\w+)">/g)].map(m => m[1]), 'the contents line in the sections\' order');
  for (const html of [how]) {
    for (const v of html.matchAll(/<video\b[^>]*>/g)) {
      const tag = v[0], name = tag.match(/\/docs\/media\/controls\/([\w-]+)\.mp4/)[1], c = manifest[name];
      assert.ok(c, `${name}: in tools/docs/controls.json`);
      assert.match(tag, /muted loop playsinline preload="none"/, `${name}: fetched only when played`);
      assert.doesNotMatch(tag, /\scontrols(?=[\s>])/, `${name}: no controls (an empty video with them paints a dark box over the poster where scripts do not run)`);
      assert.doesNotMatch(tag, /poster=/, `${name}: no poster of its own (it would load at once)`);
      assert.match(tag, /aria-label="Ebbfall on a (phone|computer): [^"]{20,}"/, `${name}: labeled for the game: ${tag}`);
      assert.match(tag, /title="Ebbfall on a (phone|computer): [^"]+"/, `${name}: a title`);
      assert.match(tag, new RegExp(`width="${c.w}" height="${c.h}"`), `${name}: its size`);
      // Its poster: the image right after it (over it until it plays, docs.js), the same size, decorative (the video
      // carries the words), the two in one box; lazy, but How to play's first video (the phone's loop), the page's first
      // media, whose poster is fetched at once and first, as a first screenshot is (the desktop's loop, lower, lazy).
      const after = html.slice(v.index + tag.length), img = after.slice(after.indexOf('<img'), after.indexOf('>', after.indexOf('<img')) + 1);
      const load = html === how && v.index === how.indexOf('<video') ? 'fetchpriority="high"' : 'loading="lazy"';
      assert.equal(img, `<img class="poster" src="/docs/media/controls/${name}.webp" width="${c.w}" height="${c.h}" alt="" aria-hidden="true" ${load} decoding="async">`, `${name}: its poster over it`);
      assert.ok(after.startsWith('</video>' + img + '</div>'), `${name}: the poster and the video in one box`);
      assert.ok(html.slice(0, v.index).endsWith('<div class="vid">'), `${name}: the box`);
      for (const f of [c.file, c.poster]) assert.ok(existsSync(new URL(`../public/docs/media/controls/${f}`, import.meta.url)), `${name}: ${f} committed`);
      assert.ok(c.bytes === statSync(new URL(`../public/docs/media/controls/${c.file}`, import.meta.url)).size, `${name}: the manifest is the file's (node tools/controls/cut.mjs --manifest)`);
      assert.ok(c.bytes <= (name === 'desktop-loop' ? 420 : 400) * 1024, `${name}: under its budget: ${Math.round(c.bytes / 1024)} KB`);
    }
    assert.ok(html.match(/<video\b[^>]*>/g).every(t => t.includes('/docs/media/controls/')), 'every video a controls video');
  }
  // The two loops, each at the head of its section, are the only videos that play by themselves (Stelian: too many
  // playing at once overwhelm the page), and each only while in view (docs.js: an observer per clip).
  assert.deepEqual([...how.matchAll(/<video src="\/docs\/media\/controls\/([\w-]+)\.mp4"/g)].map(m => m[1]), ['controls-loop', 'desktop-loop'], 'How to play: the phone\'s loop, then the desktop\'s'); assert.equal((about.match(/<video\b/g) || []).length, 0, 'About: no video (the controls are How to play\'s)');
  assert.ok(manifest['controls-loop'].seconds >= 15 && manifest['controls-loop'].seconds <= 20, 'the phone loop 15 to 20 s');
  assert.ok(manifest['desktop-loop'].seconds >= 14 && manifest['desktop-loop'].seconds <= 18, 'the desktop loop about 15 s');
  assert.ok(manifest['desktop-loop'].w === 1280 && manifest['desktop-loop'].h === 720, 'the desktop loop 1280x720');
  // Their structured data on How to play; none wired for the gestures (rows, not a page's video).
  const vs = ldOf(how).filter(d => d['@type'] === 'VideoObject');
  assert.deepEqual(vs.map(v => [v.contentUrl, v.duration]), [['https://ebbfall.com/docs/media/controls/controls-loop.mp4', 'PT18S'], ['https://ebbfall.com/docs/media/controls/desktop-loop.mp4', `PT${Math.round(manifest['desktop-loop'].seconds)}S`]], 'How to play: the two loops\' VideoObjects');
  assert.ok(vs.every(v => /^Ebbfall on a (phone|computer): /.test(v.name) && /^Ebbfall on a (phone|computer): /.test(v.description)), 'named for the game and the device');
  assert.ok(!how.includes('youtube.com') && !about.includes('youtube.com'), 'no YouTube link yet');
  const js = readFileSync(new URL('../tools/docs/docs.js', import.meta.url), 'utf8');
  assert.match(js, /\.clip video/, 'docs.js plays it as it does the home\'s clip: after load, in view, not under reduced motion');
  assert.match(js, /var reduce = matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches;/, 'reduced motion read once');
  assert.match(js, /if \(clips\.length && !reduce\) \{ if \(document\.readyState === 'complete'\) start\(\); else addEventListener\('load', start\); \}/, 'played after load, not under reduced motion');
  assert.match(js, /addEventListener\('playing', function \(\) \{ var p = v\.nextElementSibling; if \(p && p\.className === 'poster'\) p\.hidden = true; \}\)/, 'the poster goes once it plays');
});

test('the controls tables: the phone\'s, the Mouse, schemes and Key tables, slim (every control is in the game\'s ? sheet, which the page says), no per-row loops', { skip }, () => {
  const how = page('/docs/how-to-play/');
  const tables = [...how.matchAll(/<table class="(touch|touch desk|schemes)">/g)].map(m => how.slice(m.index, how.indexOf('</table>', m.index)));
  assert.deepEqual([...how.matchAll(/<table class="([\w ]+)">/g)].map(m => m[1]), ['touch', 'touch desk', 'schemes', 'touch desk'], 'the touch table, then the desktop\'s Mouse, schemes and Key tables');
  const rowsOf = (t) => t.slice(t.indexOf('<tbody>')).split('<tr>').slice(1).map(r => r.match(/^<t[dh][^>]*>(.*?)<\/t[dh]>/)[1].replace(/<[^>]+>/g, ''));
  const [touch, mouse, schemes, keys] = tables.map(rowsOf);
  assert.match(tables[0], /<thead><tr><th scope="col">Do<\/th><th scope="col">How<\/th><\/tr><\/thead>/, 'two columns');
  // (the PM's eight phone rows, five Mouse rows and four keys; the rest is in the game's help sheet)
  assert.deepEqual(touch, ['Select', 'Move, attack, mine', 'Select a group', 'Look around', 'All of one type', 'Your whole army', 'See what a button does', 'Build']);
  assert.deepEqual(mouse, ['Select', 'Move, attack, mine', 'Move the map', 'Zoom', 'All of one type on screen']);
  assert.equal(schemes.length, 2);
  assert.deepEqual(keys, ['Ctrl+1 to 9, then 1 to 9', 'Q', 'Esc', 'P']);
  assert.ok(how.includes('<p>Every control: <b>?</b> in the game.</p>'), 'the page sends to the game\'s ? for the rest');
  assert.equal((how.match(/<button class="see"/g) || []).length, 0, 'no per-row loops');
});

test('the crops are cut from today\'s art: each one there, and from the frames it was cut from (else run tools/docs/crops.mjs)', { skip }, () => {
  const made = S.manifest();
  const crops = S.crops();
  for (const k of D.ROSTER.flatMap(r => [...r.buildings, ...r.units])) assert.ok(crops.some(c => c.name === k), `${k}: a crop`);
  for (const c of crops) {
    for (const [file] of Object.values(c.files)) assert.ok(existsSync(new URL(file, S.SPRITE_DIR)), file);
    assert.equal(made[c.name], S.sourceHash(c), `${c.name}: cut from the art as it is now`);
  }
});

test('each page\'s head: its own title and description, canonical, cards; structured data; one h1', { skip }, () => {
  const titles = new Set(), descs = new Set();
  for (const p of pages) {
    const html = page(p.path), url = `https://ebbfall.com${p.path}`;
    const title = unesc(html.match(/<title>([^<]+)<\/title>/)[1]), desc = unesc(html.match(/<meta name="description" content="([^"]+)">/)[1]);
    assert.ok(!titles.has(title) && !descs.has(desc), `${p.path}: its own title and description`); titles.add(title); descs.add(desc);
    assert.ok(desc.length >= 70, `${p.path}: a description`);
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`), `${p.path}: canonical`);
    for (const tag of ['og:title', 'og:description', 'og:image', 'og:url']) assert.match(html, new RegExp(`<meta property="${tag}" content="[^"]+">`), `${p.path}: ${tag}`);
    for (const tag of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) assert.match(html, new RegExp(`<meta name="${tag}" content="[^"]+">`), `${p.path}: ${tag}`);
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1, `${p.path}: one h1`);
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)].map(m => JSON.parse(m[1]));
    if (p.path === '/docs/') {
      const g = ld.find(d => [d['@type']].flat().includes('VideoGame'));
      assert.ok(g, 'the home: VideoGame');
      assert.equal(g.author.name, 'Stelian Matei');
      assert.equal(g.offers.price, '0'); assert.equal(g.isAccessibleForFree, true); assert.equal(g.gamePlatform, 'Web browser');
    } else {
      const b = ld.find(d => d['@type'] === 'BreadcrumbList');
      assert.ok(b, `${p.path}: breadcrumbs`);
      assert.deepEqual(b.itemListElement.map(i => i.item), ['https://ebbfall.com/docs/', url]);
    }
    // Every page links to every tab's page (the top bar), and to the game; the feedback form is linked from About (and
    // from the game's menu and help sheet: index.html).
    for (const [path] of TABS) assert.ok(html.includes(`href="${path}"`), `${p.path} links to ${path}`);
    if (['/docs/', '/docs/how-to-play/'].includes(p.path)) {
      assert.ok(!html.includes('href="/docs/lieutenant/"'), `${p.path} hides the experimental guide`);
    }
    const play = [...html.matchAll(/<a class="play" href="([^"]+)"/g)].map(m => m[1]);
    assert.ok(play.length >= 2, `${p.path}: header and footer Play links`);
    if (playHref(p.path) !== '/') assert.equal(play.length, 3, `${p.path}: also Play below the roster`);
    for (const href of play) assert.equal(href, playHref(p.path), `${p.path}: Play destination`);
  }
});

test('images: alt text, width and height, WebP, lazy but the first screenshot (fetched first); a phone gets its own files', { skip }, () => {
  for (const p of pages) {
    const html = page(p.path), imgs = [...html.matchAll(/<img\b[^>]*>/g)].map(m => m[0]);
    if (p.path === FEEDBACK) { assert.equal(imgs.length, 0, 'the feedback page: a form, no picture'); continue; }
    assert.ok(imgs.length > 0, p.path);
    // (the first screenshot or controls poster, unless the home's clip (its own poster) or About's strip of sprites comes
    // before it: then nothing is, every image lazy)
    const at = (needle) => { const i = html.indexOf(needle); return i < 0 ? Infinity : i; };
    const lead = Math.min(at('<video src="/docs/media/trailer'), at('<figure class="dia strip'));
    const first = imgs.findIndex(img => (img.includes('/docs/img/shots/') || img.includes('class="poster"')) && html.indexOf(img) < lead);
    assert.equal(first >= 0, p.path !== '/docs/' && p.path !== '/docs/about/', `${p.path}: one image fetched first, but on the home (its clip's poster) and About (its strip)`);
    if (p.path === '/docs/how-to-play/') assert.match(imgs[first], /controls-loop\.webp/, 'How to play: the loop\'s poster, at the top of the controls');
    imgs.forEach((img, i) => {
      assert.match(img, /\swidth="\d+"/, `${p.path}: width: ${img}`);
      assert.match(img, /\sheight="\d+"/, `${p.path}: height: ${img}`);
      assert.match(img, /\salt="[^"]*"/, `${p.path}: alt: ${img}`);
      assert.match(img, /src="[^"]+\.webp"/, `${p.path}: WebP: ${img}`);
      if (i === first) { assert.match(img, /fetchpriority="high"/, `${p.path}: the first screenshot first: ${img}`); assert.doesNotMatch(img, /loading=/, `${p.path}: not lazy: ${img}`); }
      else assert.match(img, /loading="lazy"/, `${p.path}: lazy: ${img}`);
    });
    // Alt text says something; empty only for a decorative plate beside a label that names it (the home's tiles, a
    // people's tree), and then hidden from screen readers.
    for (const img of imgs) if (img.includes('alt=""')) assert.match(img, /aria-hidden="true"/, `${p.path}: empty alt, decorative: ${img}`); else assert.match(img, /alt="[^"]{3,}"/, `${p.path}: ${img}`);
    // Screenshots name the game.
    for (const img of imgs) if (img.includes('/docs/img/shots/')) assert.match(img, /alt="Ebbfall (gameplay|on a)/, `${p.path}: a screenshot's alt names the game: ${img}`);
    for (const pic of html.matchAll(/<picture[^>]*>([\s\S]*?)<\/picture>/g)) assert.match(pic[1], /<source media="\(max-width:640px\)" srcset="[^"]+\.webp"/, `${p.path}: a phone's file`);
  }
});

test('the first view: two fonts preloaded and every face swaps, the one script deferred in the head', { skip }, () => {
  const css = readFileSync(join(out, 'docs', 'docs.css'), 'utf8');
  const faces = css.match(/@font-face\{[^}]*\}/g) || [];
  assert.ok(faces.length >= 4 && faces.every(f => f.includes('font-display:swap')), 'every face swaps');
  for (const p of pages) {
    const html = page(p.path), head = html.slice(0, html.indexOf('</head>'));
    const fonts = [...head.matchAll(/<link rel="preload" href="\/docs\/fonts\/([^"]+)" as="font" type="font\/woff2" crossorigin>/g)].map(m => m[1]);
    assert.deepEqual(fonts, ['ibm-plex-sans-400.woff2', 'chakra-petch-700.woff2'], `${p.path}: the body's and the headings' fonts preloaded`);
    for (const f of fonts) assert.ok(existsSync(join(out, 'docs', 'fonts', f)) && css.includes(`/docs/fonts/${f}`), `${p.path}: ${f} built and used`);
    assert.ok(head.includes('<script src="/docs/docs.js" defer></script>'), `${p.path}: the script deferred in the head`);
    assert.equal((html.match(/<script src=/g) || []).length, 1, `${p.path}: one script`);
  }
});

test('the sitemap lists the game and every page with a date (but the commander\'s while it is unlisted); llms.txt links the same pages; robots.txt names the sitemap', { skip }, () => {
  // The one exception: the commander's pages follow its listing switch (site/listing.mjs), unlisted today; listed, its
  // terms join them (the next test builds both ways).
  const hidden = L.unlistedDocs(), extra = L.commanderListed() ? [L.COMMANDER_DOCS[1]] : [];
  const findable = [...pages.map(p => p.path).filter(p => !hidden.includes(p)), ...extra];
  assert.ok(findable.length >= pages.length - 1, 'every page but the commander\'s guide at most');
  const sm = readFileSync(join(out, 'sitemap.xml'), 'utf8');
  assert.deepEqual([...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]), ['https://ebbfall.com/', ...findable.map(p => `https://ebbfall.com${p}`)]);
  assert.equal((sm.match(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g) || []).length, findable.length + 1);
  const llms = readFileSync(join(out, 'llms.txt'), 'utf8');
  assert.match(llms, /^# Ebbfall\n\n> /);
  assert.match(llms, /> [^\n]*an expedition from 2047[^\n]*a medieval kingdom/);
  assert.ok(llms.includes('https://ebbfall.com/?side=kingdom&level=2'));
  for (const p of findable) assert.ok(llms.includes(`(https://ebbfall.com${p})`), `llms.txt: ${p}`);
  for (const p of hidden) assert.ok(!sm.includes(`https://ebbfall.com${p}<`) && !llms.includes(`(https://ebbfall.com${p})`), `${p}: unlisted, in neither`);
  for (const n of ['Castle', 'Data center', 'Villager', 'Bot']) assert.ok(llms.includes(n), `llms.txt names the ${n}`);
});

test('the commander\'s pages (its guide, its terms) by its listing switch: unlisted, out of the sitemap and llms.txt and the terms noindex; listed, in both and indexable; built either way', { skip }, () => {
  assert.deepEqual(L.COMMANDER_DOCS, ['/docs/lieutenant/', '/docs/terms/commander/']);
  const built = {};
  for (const listed of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'ebbfall-docs-listed-'));
    try {
      docs.buildDocs(dir, '', { listed });
      const read = (f) => readFileSync(join(dir, f), 'utf8');
      built[listed] = { sm: read('sitemap.xml'), llms: read('llms.txt'), terms: read('docs/terms/commander/index.html'), guide: read('docs/lieutenant/index.html') };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  for (const path of L.COMMANDER_DOCS) {
    const url = `https://ebbfall.com${path}`;
    assert.ok(!built[false].sm.includes(`<loc>${url}</loc>`) && !built[false].llms.includes(`(${url})`), `unlisted: ${path} in neither`);
    assert.ok(built[true].sm.includes(`<loc>${url}</loc>`) && built[true].llms.includes(`(${url})`), `listed: ${path} in both`);
  }
  assert.match(built[false].terms, /<meta name="robots" content="noindex">/, 'unlisted: the terms say noindex');
  assert.doesNotMatch(built[true].terms, /<meta name="robots"/, 'listed: the terms indexable');
  for (const listed of [false, true]) assert.doesNotMatch(built[listed].guide, /<meta name="robots"/, 'the guide\'s page as it is (its noindex is a header: site/cache.js)');
  // every other page in both, the same
  for (const p of pages.filter(p => !L.COMMANDER_DOCS.includes(p.path))) for (const listed of [false, true]) assert.ok(built[listed].sm.includes(`<loc>https://ebbfall.com${p.path}</loc>`), `${p.path} (listed ${listed})`);
  // the default build follows wrangler.toml's switch
  assert.equal(readFileSync(join(out, 'sitemap.xml'), 'utf8').replace(/<lastmod>[^<]+/g, ''), built[L.commanderListed()].sm.replace(/<lastmod>[^<]+/g, ''));
});

test('the copy: American English, no em dashes, the About page names Stelian, the game\'s version', { skip }, () => {
  for (const p of pages) {
    const html = page(p.path);
    assert.doesNotMatch(html, /\u2014|&mdash;/, `${p.path}: no em dash`);
    for (const w of ['colour', 'armour', 'centre', 'licence', 'favourite', 'grey']) assert.ok(!new RegExp(`\\b${w}`, 'i').test(html), `${p.path}: ${w}`);
  }
  assert.match(page('/docs/about/'), /<p class="fine">Made by Stelian Matei · <a href="https:\/\/github\.com\/mazzucci\/ebbfall">Source on GitHub<\/a> \(<a href="https:\/\/github\.com\/mazzucci\/ebbfall\/blob\/main\/LICENSE">MIT<\/a>\)<\/p>/, 'About: one quiet line, the author, the source and the license');
  const outsidePrivacy = page('/docs/about/').replace(/<h2 id="privacy">[\s\S]*?<h2>Credits/, '');
  assert.equal((outsidePrivacy.match(/Stelian Matei/g) || []).length, 1, 'About: named once, in that line (structured data aside; the privacy notice names the operator)');
  assert.doesNotMatch(page('/docs/about/'), /for fun/, 'About: no "made for fun" segment');
  assert.match(page('/docs/about/'), /Version abc \(last game update def\)/);
  assert.doesNotMatch(page('/docs/'), /Made by/, 'no "Made by" in the footer');
  for (const p of pages) {
    const footer = page(p.path).match(/<footer>[\s\S]*<\/footer>/)[0];
    assert.equal(footer, `<footer><div class="in"><a href="https://github.com/mazzucci/ebbfall">Source on GitHub</a><span class="lic">(<a href="https://github.com/mazzucci/ebbfall/blob/main/LICENSE">MIT</a>)</span><a class="play" href="${playHref(p.path)}">Play</a></div></footer>`, `${p.path}: the footer, one quiet line as About's, and PLAY`);
  }
});

test('a game against the computer by link: all six on their own page, in How to play, in llms.txt and in the game\'s page without scripts, each a link the menu reads', { skip }, () => {
  const VS = '/docs/play-vs-computer/', LEVELS = ['Easy', 'Medium', 'Hard'];
  const want = ['expedition', 'kingdom'].flatMap(side => LEVELS.map((level, i) => ({ side, level, href: `/?side=${side}&level=${i + 1}` })));
  assert.deepEqual(D.STARTS.map(({ side, level, href }) => ({ side, level, href })), want);
  const race = { expedition: 'vael', kingdom: 'humans' };
  for (const s of D.STARTS) assert.deepEqual(takeBasicLink(new URL(s.href, 'https://ebbfall.com')), { race: race[s.side], diff: C.DIFF_NAMES.indexOf(s.level) }, s.href);
  const main = (path) => { const h = page(path); return h.slice(h.indexOf('<main'), h.indexOf('</main>')); };
  const links = (html) => [...html.matchAll(/<a href="([^"]*\?side=[^"]+)">/g)].map(m => unesc(m[1]).replace('https://ebbfall.com', ''));
  const vs = main(VS), cards = [...vs.matchAll(/<ul class="cards starts">([\s\S]*?)<\/ul>/g)].map(m => m[1]);
  assert.deepEqual(links(cards.join('')), want.map(s => s.href), 'the page: six cards, the Expedition\'s then the Kingdom\'s');
  for (const s of want) assert.ok(cards.join('').includes(`<b>${s.level}</b><span>Play as the ${s.side === 'kingdom' ? 'Kingdom' : 'Expedition'} against the ${s.level} computer</span>`), `${s.href}: says what it opens`);
  assert.deepEqual(links(main('/docs/how-to-play/')), want.map(s => s.href), 'How to play');
  const llms = readFileSync(join(out, 'llms.txt'), 'utf8');
  for (const s of want) assert.ok(llms.includes(`](https://ebbfall.com${s.href})`), `llms.txt: ${s.href}`);
  const nojs = gameHtml.match(/<body>\s*<!--[\s\S]*?-->\s*<noscript>([\s\S]*?)<\/noscript>/)[1];
  assert.deepEqual(links(nojs), want.map(s => s.href), 'the game\'s page without scripts, first in its body');
  for (const s of want) assert.ok(nojs.includes(`Play as the ${s.side === 'kingdom' ? 'Kingdom' : 'Expedition'}, ${s.level}</a>`), s.href);
  const action = JSON.parse(gameHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]).potentialAction;
  assert.equal(action.target, `https://ebbfall.com${want[0].href}`, 'the PlayAction: the first of them');
  // Found from the home's cards and How to play; no tab; its claims the game's (eight maps, seven computers).
  for (const from of ['/docs/', '/docs/how-to-play/']) assert.ok(main(from).includes(`href="${VS}"`), `${from} links to it`);
  assert.ok(!TABS.some(([p]) => p === VS));
  for (const q of ['Is there a medieval side?', 'Does it work on a phone?', 'Can I play offline?']) assert.ok(vs.includes(`<h3>${q}</h3>\n<p>Yes`), q);
  assert.throws(() => P.fill('{{starts nobody}}', {}), /no side/);
});

test('the two guides (what an RTS is, playing on a phone): linked from the home and How to play and to each other, their figures the data\'s, the classics named and nothing claimed of them, the phone\'s claims the code\'s, the hidden features unnamed', { skip }, () => {
  const RTS = '/docs/what-is-an-rts/', PHONE = '/docs/rts-on-your-phone/';
  const main = (path) => { const h = page(path); return h.slice(h.indexOf('<main'), h.indexOf('</main>')); };
  const rts = main(RTS), phone = main(PHONE);
  // Listed (so in the sitemap and llms.txt, which take every page), not tabs; found from the home's cards and How to play.
  for (const path of [RTS, PHONE]) {
    assert.ok(pages.some(p => p.path === path), `${path}: a page`);
    assert.ok(!TABS.some(([p]) => p === path), `${path}: no tab`);
    for (const from of ['/docs/', '/docs/how-to-play/']) assert.ok(main(from).includes(`href="${path}"`), `${from} links to ${path}`);
    assert.ok(main(path).includes('href="/docs/how-to-play/'), `${path} links to How to play`);
    assert.match(main(path), /<p class="cta"><a class="play" href="\/">Play Ebbfall<\/a><\/p>/, `${path}: PLAY`);
  }
  assert.ok(rts.includes(`href="${PHONE}"`) && phone.includes(`href="${RTS}"`), 'each links to the other');
  assert.equal(unesc(page(RTS).match(/<title>([^<]+)<\/title>/)[1]), "What is an RTS? A beginner's guide to real-time strategy · Ebbfall");
  assert.equal(unesc(page(PHONE).match(/<title>([^<]+)<\/title>/)[1]), 'Play a real-time strategy game on your phone · Ebbfall');
  // What an RTS is: the loop and the economy drawn from the data, the figures the data's.
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const K = C.FACTIONS.humans, X = C.FACTIONS.vael;
  assert.ok(rts.includes('<figure class="dia loop">') && rts.includes('<figure class="dia econ">'), 'the loop and the economy');
  assert.ok(rts.includes(`the Kingdom's population tops out at ${C.POP_MAX} and the Expedition's grid at ${C.GRID_MAX}`));
  assert.ok(rts.includes(`Up to ${words[C.UNITS[K.worker].mineCap]} Villagers, or ${words[C.UNITS[X.worker].mineCap]} Bots, work a mine at once`));
  assert.ok(rts.includes(`The Castle gives ${C.BUILDINGS[K.hq].supply} population and each Cottage ${C.BUILDINGS[K.supply].supply} more. The Data center gives ${C.BUILDINGS[X.hq].supply} grid and each Substation ${C.BUILDINGS[X.supply].supply} more.`));
  assert.ok(rts.includes(`start to heal by themselves after ${C.RECOVERY_DELAY} seconds`));
  // The classics, named as history: no word that ties the game to them.
  const history = rts.slice(rts.indexOf('<h2 id="history">'), rts.indexOf('<h2 id="tips">'));
  for (const g of ['Dune II', 'Warcraft', 'Command &amp; Conquer', 'Age of Empires', 'StarCraft']) {
    assert.ok(history.includes(g), `the history names ${g}`);
    assert.ok(!rts.replace(history, '').includes(g) && !phone.includes(g), `${g}: in the history only`);
  }
  assert.doesNotMatch(history, /Ebbfall/, 'the history says nothing of the game');
  for (const html of [rts, phone]) assert.doesNotMatch(html, /\bclone|inspired by|successor|games? like|in the (style|spirit|tradition|mold) of|homage|tribute/i, 'no tie to another game');
  // The questions people ask, each a heading with its answer under it.
  assert.deepEqual([...rts.slice(rts.indexOf('<h2 id="faq">')).matchAll(/<h3>([^<]+)<\/h3>\n<p>/g)].map(m => m[1]), ['Is an RTS hard to learn?', 'Can you play an RTS in a browser?', 'Can you play an RTS on a phone?', 'Are there free RTS games?']);
  assert.match(rts, /Ebbfall is free and open source, with no account, no download and no ads\./);
  // On a phone: the touch loop first (its poster fetched first), the phone's screenshot after it.
  const loopAt = phone.indexOf('<video src="/docs/media/controls/controls-loop.mp4"');
  assert.ok(loopAt > phone.indexOf('<h2 id="controls">') && loopAt < phone.indexOf('shot-phone-land'), 'the touch loop opens the controls');
  assert.equal((phone.match(/<video\b/g) || []).length, 1, 'one video');
  assert.match(phone, /<img class="poster" src="\/docs\/media\/controls\/controls-loop\.webp" [^>]*fetchpriority="high"/);
  const tocAt = phone.indexOf('<nav class="toc"'), toc = phone.slice(tocAt, phone.indexOf('</nav>', tocAt));
  assert.deepEqual([...toc.matchAll(/href="#(\w+)"/g)].map(m => m[1]), [...phone.matchAll(/<h2 id="(\w+)">/g)].map(m => m[1]), 'the contents line in the sections\' order');
  // The screen: the page says a game keeps it on, and PAUSE or the menu let it sleep. True while main.js sets the wake
  // lock's one reason for an ordinary game by wake-lock.js's rule (started, not over, no card such as the menu or the
  // end card, not paused); the rule's cases are test/wake-lock.test.js's, the real page's test/e2e/screen-off.e2e.mjs.
  const srcDir = new URL('../src/', import.meta.url);
  const src = readdirSync(srcDir, { recursive: true }).filter(f => f.endsWith('.js') && !f.includes('pkg') && !f.endsWith('wake-lock.js')).map(f => readFileSync(new URL(f, srcDir), 'utf8')).join('\n');
  const reasons = [...new Set([...src.matchAll(/\bwake\.(?:set|hold)\('(\w+)'/g)].map(m => m[1]))];
  assert.deepEqual(reasons, ['game'], `the wake lock: an ordinary game's one reason (${reasons})`);
  assert.match(readFileSync(new URL('main.js', srcDir), 'utf8'), /wake\.set\('game', screenAwake\(\{ started, over: G\.over, card: overlay\(\), paused: paused\(\) \}\)\)/, 'main.js: by the rule, from the game\'s state');
  const playing = { started: true, over: false, card: false, paused: false };
  assert.ok(screenAwake(playing) && !screenAwake({ ...playing, paused: true }) && !screenAwake({ ...playing, card: true }) && !screenAwake({ ...playing, over: true }), 'on in a game; off paused, under the menu or the end card, at the end');
  const screen = phone.slice(phone.indexOf('<h2 id="screen">'), phone.indexOf('<h2 id="home">'));
  assert.match(screen, /While a game is running, Ebbfall keeps the screen on/);
  assert.match(screen, /Tap PAUSE or go back to the menu, and the screen dims and locks on its usual timer again\./);
  assert.doesNotMatch(phone, /does not keep the screen on/);
  // The home screen: the page says it works today. The manifest (full screen, its icons there), the game's page
  // naming it, the service worker's template and the Home Screen card's words.
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'fullscreen'); assert.equal(manifest.orientation, 'any');
  for (const i of manifest.icons) assert.ok(existsSync(new URL(`../public/${i.src}`, import.meta.url)), i.src);
  assert.ok(gameHtml.includes('<link rel="manifest" href="manifest.webmanifest">') && existsSync(new URL('../tools/offline/sw.js', import.meta.url)));
  assert.match(gameHtml, /tap <b>Share [\s\S]*?<\/b>, then <b>Add to Home Screen<\/b>\. It opens as an app, full screen, and plays offline\./, 'the game\'s own card');
  assert.match(phone, /This works today/); assert.match(phone, /tap Share, then Add to Home Screen\./);
  assert.ok(gameHtml.includes('id="btnInstall">PLAY OFFLINE</button>') && phone.includes('tap PLAY OFFLINE on the menu'), 'PLAY OFFLINE, the menu\'s');
  // Nothing of what the live site hides.
  for (const [path, html] of [[RTS, page(RTS)], [PHONE, page(PHONE)]]) {
    assert.doesNotMatch(html.replace(/<[^>]+>/g, ' '), /commander|lieutenant|voice|microphone|\bmic\b|\bAI\b/i, `${path}: nothing of the hidden features`);
    assert.ok(!html.includes('/docs/lieutenant/') && !html.includes('/docs/terms/'), `${path}: no link to them`);
  }
});

// ---- the heads and the structured data, the game's page (index.html) with the docs' ----

/** schema.org, as much of it as the pages use: each type's properties (its own and those it inherits: a VideoGame is a
 *  Thing, a CreativeWork, a SoftwareApplication and a Game; a WebApplication adds browserRequirements), each with a
 *  check of its value. A property a type does not have, or a value of the wrong kind, fails. */
const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const isUrl = (v) => typeof v === 'string' && /^https:\/\/[^\s]+$/.test(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isBool = (v) => typeof v === 'boolean';
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const node = (...types) => (v) => v && typeof v === 'object' && !Array.isArray(v) && [v['@type']].flat().some(t => types.includes(t));
const oneOrMany = (f) => (v) => (Array.isArray(v) ? v.length > 0 && v.every(f) : f(v));
const THING = { '@id': isUrl, name: isText, description: isText, url: isUrl, image: oneOrMany(isUrl) };
const CREATIVE_WORK = { ...THING, author: oneOrMany(node('Person', 'Organization')), creator: oneOrMany(node('Person', 'Organization')), genre: oneOrMany(isText), inLanguage: isText, isAccessibleForFree: isBool, isFamilyFriendly: isBool, license: isUrl, offers: oneOrMany(node('Offer')), thumbnailUrl: isUrl, uploadDate: isDate };
const SCHEMA = {
  PlayAction: { name: isText, target: isUrl },
  VideoGame: { ...CREATIVE_WORK, potentialAction: node('PlayAction'), applicationCategory: isText, operatingSystem: isText, numberOfPlayers: node('QuantitativeValue'), gamePlatform: oneOrMany(isText),
    playMode: oneOrMany((v) => ['https://schema.org/SinglePlayer', 'https://schema.org/MultiPlayer', 'https://schema.org/CoOp'].includes(v)) },
  WebApplication: { ...CREATIVE_WORK, applicationCategory: isText, operatingSystem: isText, browserRequirements: isText },
  VideoObject: { ...CREATIVE_WORK, contentUrl: isUrl, duration: (v) => /^PT(\d+M)?\d+S$/.test(v), width: isNum, height: isNum },
  Offer: { price: (v) => isNum(v) || (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)), priceCurrency: (v) => /^[A-Z]{3}$/.test(v), url: isUrl },
  Person: { name: isText, url: isUrl },
  Organization: { name: isText, url: isUrl },
  QuantitativeValue: { minValue: isNum, maxValue: isNum },
  BreadcrumbList: { itemListElement: (v) => Array.isArray(v) && v.length > 0 && v.every(node('ListItem')) },
  ListItem: { position: (v) => Number.isInteger(v) && v > 0, name: isText, item: isUrl },
};
/** What each type must say (Google's and the brief's: the game's page and the docs home say the same). */
const REQUIRED = {
  PlayAction: ['target'],
  VideoGame: ['name', 'description', 'genre', 'gamePlatform', 'playMode', 'offers', 'url', 'image', 'author'],
  VideoObject: ['name', 'description', 'thumbnailUrl', 'contentUrl', 'uploadDate', 'duration'],
  Offer: ['price', 'priceCurrency'], Person: ['name'], QuantitativeValue: [], BreadcrumbList: ['itemListElement'], ListItem: ['position', 'name', 'item'], WebApplication: [], Organization: ['name'],
};
/** The problems with one node of structured data (and those inside it), as strings; [] when it is good. */
function schemaProblems(d, where) {
  const types = [d['@type']].flat(), out = [];
  if (!types.length || !types.every(t => SCHEMA[t])) return [`${where}: unknown @type ${JSON.stringify(d['@type'])}`];
  for (const t of types) for (const k of REQUIRED[t]) if (!(k in d)) out.push(`${where}: ${t} without ${k}`);
  for (const [k, v] of Object.entries(d)) {
    if (k === '@context' || k === '@type') continue;
    const checks = types.map(t => SCHEMA[t][k]).filter(Boolean);
    if (!checks.length) { out.push(`${where}: ${types.join('/')} has no property ${k}`); continue; }
    if (!checks.some(f => f(v))) out.push(`${where}: ${k} of the wrong kind: ${JSON.stringify(v)}`);
    for (const x of [v].flat()) if (x && typeof x === 'object' && x['@type']) out.push(...schemaProblems(x, `${where}.${k}`));
  }
  return out;
}
const ldOf = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));
const gameHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('the schema check itself: it finds a missing field, an unknown property, a wrong kind of value, a bad Offer', () => {
  const good = { '@context': 'https://schema.org', '@type': 'VideoGame', name: 'X', description: 'Y', genre: 'Real-time strategy', gamePlatform: 'Web browser', playMode: ['https://schema.org/SinglePlayer'], offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, url: 'https://x.example/', image: 'https://x.example/i.png', author: { '@type': 'Person', name: 'Z' } };
  assert.deepEqual(schemaProblems(good, 'g'), []);
  const { genre, ...noGenre } = good;
  assert.match(schemaProblems(noGenre, 'g').join(), /without genre/);
  assert.match(schemaProblems({ ...good, gamePlatfrom: 'Web' }, 'g').join(), /no property gamePlatfrom/);
  assert.match(schemaProblems({ ...good, playMode: 'single' }, 'g').join(), /playMode of the wrong kind/);
  assert.match(schemaProblems({ ...good, offers: { '@type': 'Offer', price: 'free', priceCurrency: 'usd' } }, 'g').join(), /price of the wrong kind.*priceCurrency of the wrong kind/);
  assert.match(schemaProblems({ ...good, codeRepository: 'https://x.example/' }, 'g').join(), /no property codeRepository/, 'a SoftwareSourceCode property is not a game\'s');
});

test('structured data: every block on the game\'s page and the docs is schema.org\'s, the game\'s VideoGame the same on both', { skip }, () => {
  const blocks = [['/', ldOf(gameHtml)], ...pages.map(p => [p.path, ldOf(page(p.path))])];
  for (const [path, ld] of blocks) {
    assert.ok(ld.length > 0, `${path}: structured data`);
    for (const d of ld) {
      assert.equal(d['@context'], 'https://schema.org', `${path}: @context`);
      assert.deepEqual(schemaProblems(d, `${path} ${[d['@type']].flat().join('/')}`), []);
    }
  }
  const game = ldOf(gameHtml).find(d => [d['@type']].flat().includes('VideoGame'));
  const docsGame = ldOf(page('/docs/')).find(d => [d['@type']].flat().includes('VideoGame'));
  assert.deepEqual(docsGame, game, 'the docs home repeats the game\'s VideoGame as it is (one source: index.html)');
  assert.equal(game.description, 'A classic real-time strategy (RTS) game, free in your browser, on a phone or a desktop. Nothing to install, no account.', 'what the game is (the menu\'s line: the trailer tells the story)');
  assert.equal(game.genre, 'Real-time strategy'); assert.equal(game.gamePlatform, 'Web browser');
  assert.deepEqual(game.playMode, ['https://schema.org/SinglePlayer', 'https://schema.org/MultiPlayer']);
  assert.equal(game.offers.price, '0'); assert.equal(game.url, 'https://ebbfall.com/'); assert.equal(game.image, 'https://ebbfall.com/og.png');
  assert.deepEqual(game.author, { '@type': 'Person', name: 'Stelian Matei' });
  // The clip, on the docs home: its file and poster as served, its length the clip's.
  const shots = JSON.parse(readFileSync(P.SHOTS, 'utf8'));
  const v = ldOf(page('/docs/')).find(d => d['@type'] === 'VideoObject');
  assert.ok(v, 'the docs home: VideoObject');
  assert.equal(v.contentUrl, `https://ebbfall.com/docs/media/${shots.trailer.file}`);
  assert.equal(v.thumbnailUrl, `https://ebbfall.com/docs/img/shots/${shots['hero-home'].files.desktop}`);
  assert.equal(v.duration, `PT${shots.trailer.seconds}S`);
  for (const f of [shots.trailer.file]) assert.ok(existsSync(new URL(`../public/docs/media/${f}`, import.meta.url)), f);
});

test('every page\'s head, the game\'s and the docs\': its own title and description of search-result length, canonical, Open Graph and X cards that agree with them', { skip }, () => {
  const heads = [['/', gameHtml], ...pages.map(p => [p.path, page(p.path)])], titles = new Set(), descs = new Set();
  for (const [path, html] of heads) {
    const head = html.slice(0, html.indexOf('</head>')), url = `https://ebbfall.com${path}`;
    const meta = (k) => { const m = [...head.matchAll(new RegExp(`<meta (?:property|name)="${k}" content="([^"]*)">`, 'g'))]; assert.equal(m.length, 1, `${path}: one ${k}`); return unesc(m[0][1]); };
    const title = unesc(head.match(/<title>([^<]+)<\/title>/)[1]), desc = meta('description');
    assert.ok(!titles.has(title) && !descs.has(desc), `${path}: its own title and description`); titles.add(title); descs.add(desc);
    assert.ok(title.length >= 20 && title.length <= 80, `${path}: a title of search-result length (${title.length}): ${title}`);
    assert.ok(/Ebbfall/.test(title), `${path}: the title names the game`);
    assert.ok(desc.length >= 70 && desc.length <= 160, `${path}: a description of search-result length (${desc.length})`);
    assert.equal((head.match(/<link rel="canonical" href="([^"]+)">/g) || []).length, 1, `${path}: one canonical`);
    assert.ok(head.includes(`<link rel="canonical" href="${url}">`), `${path}: canonical ${url}`);
    assert.equal(meta('og:type'), 'website'); assert.equal(meta('og:site_name'), 'Ebbfall');
    assert.equal(meta('og:title'), title, `${path}: og:title`); assert.equal(meta('og:description'), desc, `${path}: og:description`);
    assert.equal(meta('og:url'), url, `${path}: og:url`); assert.equal(meta('og:image'), 'https://ebbfall.com/og.png', `${path}: og:image`);
    assert.equal(meta('og:image:type'), 'image/png', `${path}: og:image:type`);
    assert.ok(meta('og:image:alt').startsWith('Ebbfall'), `${path}: og:image:alt`);
    assert.equal(meta('twitter:card'), 'summary_large_image'); assert.equal(meta('twitter:title'), title); assert.equal(meta('twitter:description'), desc);
    assert.equal(meta('twitter:image'), meta('og:image')); assert.equal(meta('twitter:image:alt'), meta('og:image:alt'));
  }
});

test('At a glance: a tier per requirement in Build-list order, every building in the tier of what it needs, its units in order, a tag only for a need its chain does not imply', { skip }, () => {
  const tiersOf = {
    '/docs/kingdom/': ['Start', 'After a Barracks', 'After a Blacksmith'],
    '/docs/expedition/': ['Start', 'After a Recruiting post', 'After a Lab'],
  };
  for (const [race, path] of [['humans', '/docs/kingdom/'], ['vael', '/docs/expedition/']]) {
    const f = C.FACTIONS[race], html = page(path), at = html.indexOf('<figure class="dia tree');
    assert.ok(at >= 0, `${path}: the tree`);
    const tree = html.slice(at, html.indexOf('</figure>', at));
    // The tiers as the page shows them, each with its buildings, each with its units: [after, label, [[key, [[unit, tag]]]]]
    const tiers = tree.split('<li class="tier" ').slice(1).map(t => {
      const [, after, label] = t.match(/^data-after="([^"]*)"><p class="tl"><span>([^<]*)<\/span>/);
      const cols = t.split(/<li class="tcol s\d+" /).slice(1).map(c => [c.match(/^data-g="(\w+)"/)[1],
        [...c.matchAll(/<li data-g="(\w+)">.*?<\/span>(?:<em class="need(?: (imp))?">needs ([^<]+)<\/em>)?<\/li>/g)].map(m => [m[1], m[2] ? 'implied' : m[3] || null])]);
      return [after, label, cols];
    });
    const want = [...new Set([f.hq, ...f.buildBasic, ...f.buildAdvanced])];
    assert.deepEqual(tiers.map(t => t[1]), tiersOf[path], `${path}: the tiers, in order`);
    // One tier per distinct requirement, in the order the Build list first meets them.
    assert.deepEqual(tiers.map(t => t[0]), [...new Set(want.map(k => (C.BUILDINGS[k].req ? C.BUILDINGS[C.BUILDINGS[k].req].name : '')))], `${path}: a tier per requirement, in Build-list order`);
    assert.deepEqual(tiers.flatMap(t => t[2].map(c => c[0])).sort(), [...want].sort(), `${path}: every building, once`);
    const standing = [''];
    for (const [after, label, cols] of tiers) {
      assert.ok(standing.includes(after), `${path}: the tier "${after}" comes after the one its requirement stands in`);
      assert.equal(label, after ? `After ${/^[AEIOU]/.test(after) ? 'an' : 'a'} ${after}` : 'Start', `${path}: the tier's label`);
      for (const [k, units] of cols) {
        const d = C.BUILDINGS[k];
        assert.equal(after, d.req ? C.BUILDINGS[d.req].name : '', `${k}: in the tier of what it needs`);
        standing.push(d.name);
        assert.deepEqual(units.map(u => u[0]), d.trains || [], `${k}: its units, in order`);
        if (!(d.trains || []).length) { const c = tree.slice(tree.search(new RegExp(`<li class="tcol s\\d+" data-g="${k}"`))); assert.ok(c.slice(0, c.indexOf('</li>')).endsWith(`<span class="what">${d.what}</span>`), `${k}: trains nothing, so its role line`); }
        const chain = new Set(); for (let r = d.req; r; r = C.BUILDINGS[r].req) chain.add(C.BUILDINGS[r].name); // what stands before it
        for (const [u, tag] of units) {
          const need = C.UNITS[u].req ? C.BUILDINGS[C.UNITS[u].req].name : null;
          assert.equal(tag, !need ? null : chain.has(need) ? 'implied' : need, `${u}: its tag`);
        }
      }
    }
  }
  // The tag rule on today's data: the Workshop's (factory) siege engines need the Blacksmith its chain does not imply; the
  // Stables already need it, so the Knight's is implied.
  const k = page('/docs/kingdom/');
  assert.match(k, /<li data-g="knight">(?:(?!<li).)*?<em class="need imp">needs Blacksmith<\/em><\/li>/);
  assert.match(k, /<li class="tcol s\d+" data-g="factory"(?:(?!class="tcol).)*?<em class="need">needs Blacksmith<\/em><\/li>/);
});

// ---- the feedback form (/docs/feedback/), and what About's privacy section says of it ----

test('the feedback page: the form as site/feedback.js checks it (the kinds, the text and its limit, an optional email), a honeypot, the details shown, SEND only with scripts, the fallback and the thank-you', { skip }, async () => {
  const F = await import('../site/feedback.js');
  const html = page(FEEDBACK), form = html.slice(html.indexOf('<form'), html.indexOf('</form>'));
  assert.match(form, new RegExp(`<form class="fb" id="feedback" action="${F.FEEDBACK_PATH}" method="post">`), 'a form to the endpoint');
  assert.deepEqual([...form.matchAll(/<input type="radio" name="kind" value="(\w+)"/g)].map(m => m[1]), F.KINDS, 'the kinds, in order');
  assert.equal((form.match(/name="kind" value="\w+" required/g) || []).length, 1, 'one of them required');
  assert.match(form, /<label class="lab" for="fb-text">What happened, or your idea<\/label>/);
  assert.match(form, new RegExp(`<textarea id="fb-text" name="text" rows="7" maxlength="${F.MAX_TEXT}" required aria-describedby="fb-count"`), 'required, at most MAX_TEXT, its counter');
  assert.match(form, /<p class="count" id="fb-count" data-max="2000">Up to 2,000 characters<\/p>/);
  assert.match(form, /<label class="lab" for="fb-email">Your email <span class="opt">\(optional, if you'd like a reply\)<\/span><\/label>/);
  assert.match(form, /<input id="fb-email" name="email" type="email" maxlength="254" autocomplete="email"/);
  assert.doesNotMatch(form, /<input id="fb-email"[^>]*required/, 'the email optional');
  assert.match(form, /<div class="hp" aria-hidden="true"><label for="fb-website">Leave this empty<\/label><input id="fb-website" name="website" type="text" tabindex="-1" autocomplete="off"><\/div>/, 'the honeypot: out of the tab order, hidden from screen readers');
  for (const [k] of P.FEEDBACK_DETAILS) { assert.ok(form.includes(`<input type="hidden" name="${k}" id="fb-${k}">`), `the detail ${k}`); assert.ok(form.includes(`id="fb-d-${k}"`), `${k} shown`); }
  assert.match(form, /<p class="nojs">Sending needs JavaScript\. You can write to <a href="mailto:contact@ebbfall\.com">contact@ebbfall\.com<\/a> instead\.<\/p>/);
  assert.match(form, /<p class="fb-fail" id="fb-fail" role="alert" hidden>Couldn't send\. Write to <a id="fb-mailto" href="mailto:contact@ebbfall\.com">contact@ebbfall\.com<\/a><\/p>/, "the fallback's words");
  assert.match(html, /<div class="fb-done" id="fb-done" hidden tabindex="-1"><h2>Thank you<\/h2>/, 'a plain thank-you');
  assert.match(html, /<p class="fine" id="fb-stamp">Version abc \(last game update def\)<\/p>/, "the page's version stamp, for a visit not from the game");
  const css = readFileSync(join(out, 'docs', 'docs.css'), 'utf8');
  assert.match(css, /\.fb \.send\{display:none;[^}]*\} ?\.js \.fb \.send\{display:inline-flex\}/, 'SEND only once docs.js runs');
  assert.match(css, /\.js \.fb \.nojs\{display:none\}/, 'the line to write instead, only without it');
  assert.match(css, /\.hp\{position:absolute;left:-9999px/, 'the honeypot off screen');
  // docs.js: JSON to the endpoint, the success shape only, the fallback with the kind and the text.
  const js = readFileSync(new URL('../tools/docs/docs.js', import.meta.url), 'utf8');
  assert.match(js, /fetch\(form\.getAttribute\('action'\), \{ method: 'POST', headers: \{ 'Content-Type': 'application\/json' \}/);
  assert.match(js, /if \(!r \|\| r\.ok !== true\) return failed\(\);/, 'anything but { ok: true } is a failure');
  assert.match(js, /'mailto:' \+ TO \+ '\?subject=' \+ subject \+ '&body=' \+ body/);
  assert.match(js, /elapsed: Math\.round\(performance\.now\(\)\)/, 'the time on the page');
});

test("About's privacy section says what the feedback form sends, and the code sends that and nothing else", { skip }, async () => {
  const F = await import('../site/feedback.js');
  const about = page('/docs/about/');
  const line = about.match(/<li>The <a href="\/docs\/feedback\/">feedback form<\/a> ([^<]*)<\/li>/);
  assert.ok(line && about.indexOf(line[0]) > about.indexOf('<h2 id="privacy">'), 'a line in the privacy section, linking the form');
  assert.equal(line[1], 'sends your message, your email if you give one, and your browser and device details. It reaches us by email and is not stored on our servers.');
  // What is sent: the message, the kind, the email, the details the form shows (pages.mjs FEEDBACK_DETAILS) and when.
  const d = { version: 'Version abc (last game update def)', browser: 'Firefox 133 on Linux', screen: '1920x1080, window 1100x800, 1x', input: 'mouse', from: '/docs/about/' };
  const c = F.check({ kind: 'Idea', text: 'More maps', email: 'a@b.co', website: '', elapsed: 5000, details: { ...d, ip: '1.2.3.4', cookie: 'x' } });
  assert.deepEqual(Object.keys(c.fields.details), P.FEEDBACK_DETAILS.map(([k]) => k), 'the details the page shows, no other');
  const m = F.message(c.fields), labels = m.text.split('\n-- \n')[1].trim().split('\n').map(l => l.split(':')[0]);
  assert.deepEqual(labels, ['Kind', 'Reply to', 'Version', 'Browser', 'Screen', 'Input', 'From', 'Sent']);
  assert.doesNotMatch(m.text, /1\.2\.3\.4/);
  // Not stored: the budget keeps counters only (test/site-feedback.test.js checks its record).
  assert.match(readFileSync(new URL('../site/feedback.js', import.meta.url), 'utf8'), /The email is the only record: nothing of a message is stored, only counters\./);
  assert.match(about, /Questions, bugs or ideas: <a href="\/docs\/feedback\/">send feedback<\/a>, or write to <a href="mailto:contact@ebbfall\.com">contact@ebbfall\.com<\/a>/);
});

test('About explains anonymous game counts and the device switch', { skip }, () => {
  const privacy = page('/docs/about/').split('<h2 id="privacy">')[1].split('<h2>Credits')[0];
  for (const phrase of ['OPTIONS (GAME COUNTS)', 'the map size, the seats and teams', 'the result', 'game errors', 'anything you typed',
    'touch or mouse', 'where the link came from', 'the days you played', 'rough ranges', 'fingerprint', 'chat', 'IP address']) {
    assert.ok(privacy.includes(phrase), phrase);
  }
});

test('the account and commander terms: final, with the Worker\'s terms version and date, kept out of search while the commander is unlisted, linked nowhere', { skip }, async () => {
  const { TERMS_VERSION, TERMS_URL } = await import('../site/commander/terms.js');
  assert.deepEqual(P.UNLISTED, [['terms-commander', TERMS_URL]]);
  const html = readFileSync(join(out, TERMS_URL, 'index.html'), 'utf8');
  if (!L.commanderListed()) assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /<title>Account and commander terms/);
  assert.match(html, /Last updated December 16, 2026/);
  assert.ok(html.includes(`Version ${TERMS_VERSION}`), 'the version players accept');
  assert.doesNotMatch(html, /[Dd]raft|\[[a-z ]+\]/, 'final: no draft banner, no placeholders');
  assert.equal((html.match(/<li><b>/g) ?? []).length, 12, 'twelve clauses');
  assert.match(html, /OPTIONS \(DELETE MY DATA\)/, 'the client\'s button by its label');
  const { PRIVACY_URL } = await import('../site/commander/terms.js');
  assert.equal(PRIVACY_URL, '/docs/about/#privacy');
  assert.ok(html.includes(`<a href="${PRIVACY_URL}">privacy notice</a>`), 'the terms link the privacy notice');
  // (v3: data by category, recipients by kind; providers named on the privacy page only; the version under the change
  // policy in site/commander/terms.js)
  assert.doesNotMatch(html, /OpenAI|Anthropic|Braintrust|Cloudflare/, 'no provider named in the terms');
  assert.match(html, /sent to AI providers so it can choose its moves and replies, and to service providers that host, run and monitor the feature\./, 'clause 4 as v3');
  assert.match(html, /your account details: your Google name, email address and account id;<\/li>\n<li>your choices: the terms you accepted, your 18\+ confirmation and whether you want updates;<\/li>\n<li>your activity: when you signed up, signed in and used the commander, and how much you played\.<\/li>/, 'clause 5 by category');
  assert.match(html, /We'll ask you to accept these terms again only if we start keeping a new kind of personal data, use it for a new purpose, share it with a new kind of recipient, or change your rights or what the service is in a way that matters\./, 'clause 11, the change policy');
  assert.match(html, /While a game is running, it is linked to your account; the records we keep afterwards are not, so we can't find yours later to delete it\./, 'clause 6 as the PM wrote it');
  assert.match(html, /To keep the limits fair, a short-lived usage counter may stay until the end of that day \(UTC\), keyed by a one-way code, not your name or email\./, 'clause 9 as v3');
  assert.doesNotMatch(html, /Claude/, 'neutral naming');
  assert.doesNotMatch(html, /\u2014/, 'no em dashes');
  assert.ok(!pages.some(p => p.path === TERMS_URL), 'not one of the listed pages');
  if (!L.commanderListed()) for (const f of ['sitemap.xml', 'llms.txt']) assert.ok(!readFileSync(join(out, f), 'utf8').includes(TERMS_URL), `not in ${f} (while the commander is unlisted)`);
  for (const p of pages) assert.ok(!readFileSync(join(out, p.path, 'index.html'), 'utf8').includes(TERMS_URL), `${p.path} links nothing to it`);
});

test('About\'s privacy section: the approved notice (2026-12-20: challenges\' counts; 2026-12-27: an assistant as a count\'s source), OpenAI and Braintrust named, at its stable anchor', { skip }, async () => {
  const about = page('/docs/about/');
  const privacy = about.split('<h2 id="privacy">')[1].split('<h2>Credits')[0];
  assert.match(privacy, /^Privacy<\/h2>\n<p>Last updated: 2026-12-27<\/p>/);
  assert.doesNotMatch(privacy, /No account, no ads, no cookies, no trackers/);
  for (const phrase of ['No account needed to play, now or later', 'adults (18+) and needs a Google sign-in', 'One cookie keeps you signed in',
    'Today: OpenAI (thinking and voice).', 'train game-playing AI', 'Turning off GAME COUNTS does not turn this off', '<b>Who and where:</b>',
    'our monitoring service, today Braintrust', '(today Cloudflare, OpenAI and Braintrust)', '<b>How long:</b>', '<b>Your rights:</b>', 'complain to your data protection authority',
    'your account details (Google name, email address and account id), your choices (the terms you accepted, update emails) and your activity (when you signed up, signed in and used it, and how much you played)',
    'Your game settings stay in your browser, on your device.', 'Cloudflare counts visits', 'feedback form',
    'A short-lived usage counter, keyed by a one-way code, may stay until the end of that day (UTC) to keep the limits fair.',
    'While a game is running it is linked to your account; commander game records kept afterwards are not, so they stay.',
    'For challenges sent to a friend, we also count when one is sent (after a game, before playing it, or sent back), opened, or turned into a live game; never the link, the game in it or a name.']) assert.ok(privacy.includes(phrase), phrase);
  assert.doesNotMatch(privacy, /Anthropic|Claude/);
  const { PRIVACY_URL } = await import('../site/commander/terms.js');
  assert.equal(PRIVACY_URL, '/docs/about/#privacy', 'the client\'s link');
});

test('every anchor link in the docs lands on an id of its page (the pages, the terms too)', { skip }, async () => {
  const { TERMS_URL } = await import('../site/commander/terms.js');
  const paths = [...pages.map(p => p.path), TERMS_URL];
  const html = Object.fromEntries(paths.map(p => [p, readFileSync(join(out, p, 'index.html'), 'utf8')]));
  const ids = (h) => new Set([...h.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  let checked = 0;
  for (const p of paths) {
    for (const [, href] of html[p].matchAll(/href="([^"]*#[^"]*)"/g)) {
      const [path, id] = href.split('#');
      const target = path === '' ? p : path;
      if (!html[target]) continue; // (the game's page, outside the docs)
      assert.ok(ids(html[target]).has(id), `${p}: ${href} lands nowhere`);
      checked++;
    }
  }
  assert.ok(checked >= 2, `anchors checked: ${checked}`);
  assert.ok(ids(html['/docs/about/']).has('privacy'));
});
