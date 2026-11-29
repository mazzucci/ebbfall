import { G, stateHash, DIFF_NAMES } from '../../engine/core.js';
import { onArt, retryArt } from '../gl/artload.js';
import { parseTrace } from './log.js';
import { startTrace } from './playback.js';
import { gameTime, timeline } from './timeline.js';

const el = id => document.getElementById(id);
const play = el('play'), fog = el('fog'), speed = el('speed'), input = el('logFile'), drop = el('drop');
let log, battle, advanceTo, highlight, request = 0, frame = 0;
let playing = false, seekTo = null, last = 0, fraction = 0;

function stop() {
  cancelAnimationFrame(frame);
  seekTo = null;
  playing = false;
  fraction = 0;
  play.textContent = 'Play';
}
function restart() {
  el('orderWarning').textContent = '';
  advanceTo = startTrace(log, warning => { el('orderWarning').textContent = warning; });
  battle.setFog(fog.checked);
  battle.startBattle();
}
function showTick() {
  const end = log.match.terminal_tick;
  highlight(G.tick);
  const clock = el('clock'), time = `${gameTime(G.tick)} / ${gameTime(end)}`;
  if (clock.textContent !== time) clock.textContent = time;
  if (G.tick < end) { el('result').textContent = ''; return; }
  stop();
  play.textContent = 'Replay';
  const m = log.match, hash = stateHash();
  const outcome = { won: 'Victory', lost: 'Defeat', timeout: 'Time limit reached', interrupted: 'Interrupted' }[m.result] || m.result;
  el('result').textContent = `Recorded result · ${outcome} at ${gameTime(end)}. ` +
    (hash === m.state_hash ? 'Final state hash matches.' : `Final state hash differs. Recorded ${m.state_hash}, replay ${hash}.`);
}
function tick(now) {
  if (seekTo !== null) {
    advanceTo(Math.min(seekTo, G.tick + 300));
    if (G.tick === seekTo) seekTo = null;
  } else if (playing) {
    fraction += Math.max(0, Math.min(now - last, 250)) * Number(speed.value) * 30 / 1000;
    const steps = Math.floor(fraction);
    fraction -= steps;
    advanceTo(G.tick + steps);
  }
  last = now;
  battle.draw();
  showTick();
  if (playing || seekTo !== null) frame = requestAnimationFrame(tick);
}
function seek(target) {
  stop();
  if (target < G.tick) restart();
  seekTo = target;
  frame = requestAnimationFrame(tick);
}
play.addEventListener('click', () => {
  if (playing) { stop(); return; }
  stop();
  if (G.tick === log.match.terminal_tick) restart();
  playing = true;
  last = performance.now();
  play.textContent = 'Pause';
  frame = requestAnimationFrame(tick);
});
fog.addEventListener('change', () => { battle.setFog(fog.checked); battle.draw(); });

async function open(file) {
  if (!file) return;
  const mine = ++request;
  stop();
  el('viewer').hidden = el('version').hidden = true;
  el('message').textContent = 'Reading match…';
  try {
    const parsed = parseTrace(await file.text());
    if (mine !== request) return;
    el('message').textContent = 'Loading battlefield…';
    battle = await import('./battle.js');
    if (mine !== request) return;
    log = parsed;
    const { match } = log;
    el('matchTitle').textContent = match.map.name;
    el('matchDetail').textContent = `${match.factions[0]} vs ${match.factions[1]} · ${DIFF_NAMES[match.levels[1]]} opponent`;
    el('version').hidden = match.build_id === __SIM_BUILD__;
    el('viewer').hidden = false;
    el('message').textContent = '';
    fog.checked = false;
    speed.value = '1';
    highlight = timeline(el('timeline'), log.decisions, seek);
    restart();
    showTick();
  } catch (error) {
    if (mine !== request) return;
    el('viewer').hidden = true;
    el('message').textContent = `Could not open the replay. ${error.message}`;
  }
}
onArt(art => { el('retry').hidden = !art.failed; });
el('retry').addEventListener('click', retryArt);
input.addEventListener('change', () => open(input.files[0]));
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('active'); });
drop.addEventListener('dragleave', () => drop.classList.remove('active'));
drop.addEventListener('drop', e => {
  e.preventDefault();
  drop.classList.remove('active');
  if (e.dataTransfer.files.length) {
    input.files = e.dataTransfer.files;
    open(input.files[0]);
  }
});
