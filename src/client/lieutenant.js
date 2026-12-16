// Single-player standing orders. Fields are drafts until Assign or Update.
import { G, BUILDINGS, UNITS, RADIO, dutyStatus, dutyPreset, setDuty, pauseDuty, clearDuty } from '../engine/index.js';
import { $ } from './ui.js';
import { lieutenantOn, commanderOn } from './options.js';
import { myFaction, aName } from './hud.js';
import './lieutenant.css';

const titles = { economy: 'Economy', production: 'Production' };
const kinds = Object.keys(titles);
let available = false, enabled = false, nextRead = 0;
const card = kind => $('dutyPanel').querySelector(`[data-card="${kind}"]`);

function statusText(status) {
  if (status.state === 'active') return 'active';
  if (status.state === 'paused') return 'paused';
  if (status.reason === 'needsPrerequisite' && BUILDINGS[status.building]) {
    return `needs ${aName(BUILDINGS[status.building].name)}`;
  }
  return {
    needsGold: `waiting for ${myFaction().money}`,
    atSupplyCap: myFaction().grid ? 'at grid cap' : 'at population cap',
    needsPrerequisite: 'needs a prerequisite',
    noBuilderFree: 'builders busy',
    noSpaceToBuild: 'no space to build',
    producersBusy: 'factories busy',
  }[status.reason] ?? 'waiting';
}

function stepper(label, key, value, min, max, step = 1, group = '') {
  return `<div class="duty-row"><span>${label}</span><span class="duty-step">
    <button type="button" data-step="-1" aria-label="Decrease ${label}">−</button>
    <input type="number" inputmode="numeric" aria-label="${label}" required data-key="${key}" data-group="${group}" min="${min}" max="${max}" value="${Math.min(value, max)}" data-jump="${step}">
    <button type="button" data-step="1" aria-label="Increase ${label}">+</button></span></div>`;
}

function fields(kind, p) {
  const f = myFaction();
  if (kind === 'economy') return [
    stepper('Workers', 'workers', p.workers, 4, 80),
    stepper(f.grid ? 'Spare grid' : 'Spare population', 'buffer', p.buffer, 0, 16),
    stepper(f.grid ? 'Energy reserve' : 'Gold reserve', 'reserve', p.reserve, 0, 2000, 25),
    `<label class="duty-row"><span>Expand to a second base</span><input type="checkbox" role="switch" data-key="expand" ${p.expand ? 'checked' : ''}></label>`,
  ].join('');
  const buildings = [...new Set([...f.buildBasic, ...f.buildAdvanced])];
  const bases = G.bldgs.filter(b => b.team === G.me && b.done && b.d.hq).length;
  const targets = buildings.filter(k => {
    const b = BUILDINGS[k];
    return !b.hq && (b.trains.length || b.researches.length || b.perHq || RADIO.wide.has(k));
  });
  const units = [...new Set(buildings.flatMap(k => BUILDINGS[k].trains))];
  return '<h4>Building counts</h4>' + targets.map(k => {
    const b = BUILDINGS[k], max = b.single ? 1 : b.perHq ? Math.min(8, bases * b.perHq) : 8;
    return stepper(b.name, k, p.buildings[k] ?? 0, 0, max, 1, 'buildings');
  }).join('') + '<h4>Unit mix</h4><p>Higher weights train more of that unit. Zero skips it.</p>'
    + units.map(k => stepper(UNITS[k].name, k, p.units[k] ?? 0, 0, 10, 1, 'units')).join('');
}

function drawCard(kind, params) {
  const el = card(kind);
  el.querySelector('.duty-fields').innerHTML = fields(kind, params);
}

function readCard(kind) {
  const p = kind === 'production' ? { buildings: {}, units: {} } : {};
  for (const input of card(kind).querySelectorAll('input')) {
    const values = input.dataset.group ? p[input.dataset.group] : p;
    values[input.dataset.key] = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
  }
  return p;
}

function refresh(force = false) {
  if (!enabled) return;
  if (!force && G.tick < nextRead) return;
  nextRead = (Math.floor(G.tick / 15) + 1) * 15;
  let any = false;
  for (const kind of kinds) {
    const duty = dutyStatus(kind), chip = $('dutyChips').querySelector(`[data-duty="${kind}"]`);
    const words = duty ? statusText(duty.status) : 'off';
    chip.hidden = !duty;
    const line = `${titles[kind]}: ${words}`;
    if (chip.textContent !== line) chip.textContent = line;
    if (duty) {
      any = true;
      nextRead = Math.min(nextRead, duty.expires ?? Infinity);
    }
    if (!$('dutyPanel').open) continue;
    const el = card(kind);
    el.querySelector('.duty-state').textContent = words;
    el.querySelector('[data-action="set"]').textContent = duty ? 'Update' : 'Assign';
    const pause = el.querySelector('[data-action="pause"]');
    pause.textContent = duty?.paused ? 'Resume' : 'Pause';
    pause.disabled = !duty;
    el.querySelector('[data-action="clear"]').disabled = !duty;
  }
  $('dutyChips').hidden = !any;
}

export function updateLieutenant() { refresh(); }

function open(kind) {
  if (!enabled) return;
  const panel = $('dutyPanel'), defaults = dutyPreset('Steady');
  for (const k of kinds) drawCard(k, dutyStatus(k)?.params ?? defaults[k]);
  $('dutyError').hidden = true;
  panel.showModal();
  $('btnLieutenant').setAttribute('aria-expanded', 'true');
  refresh(true);
  (kind ? card(kind).querySelector('h3') : $('dutyClose')).focus();
}

function act(button) {
  const kind = button.closest('[data-card]')?.dataset.card;
  let error;
  if (button.dataset.preset) {
    const p = dutyPreset(button.dataset.preset);
    for (const k of kinds) drawCard(k, p[k]);
  } else if (button.dataset.step) {
    const input = button.parentElement.querySelector('input');
    input.value = Math.max(+input.min, Math.min(+input.max,
      (input.valueAsNumber || 0) + Number(button.dataset.step) * Number(input.dataset.jump)));
    return;
  } else if (button.dataset.action === 'set') {
    const invalid = [...card(kind).querySelectorAll('input')].find(i => !i.value || !i.validity.valid);
    if (invalid) { invalid.focus(); invalid.reportValidity(); return; }
    error = setDuty(kind, readCard(kind), dutyStatus(kind)?.expires ?? null);
    if (!error) drawCard(kind, dutyStatus(kind).params);
  } else if (button.dataset.action === 'pause') {
    error = pauseDuty(kind, !dutyStatus(kind)?.paused);
  } else if (button.dataset.action === 'clear') {
    error = clearDuty(kind);
  }
  $('dutyError').textContent = error ?? '';
  $('dutyError').hidden = !error;
  refresh(true);
}

export function resetLieutenant(eligible) {
  available = eligible;
  syncLieutenant();
}

export function syncLieutenant() {
  enabled = available && lieutenantOn() && !commanderOn(); // (hidden while the commander is on)
  nextRead = 0;
  if ($('dutyPanel').open) $('dutyPanel').close();
  $('btnLieutenant').hidden = !enabled;
  $('helpLieutenant').hidden = !enabled;
  $('dutyChips').hidden = true;
  refresh(true);
}

export function initLieutenant() {
  const panel = $('dutyPanel');
  panel.querySelector('.duty-cards').innerHTML = kinds.map(kind => `<section data-card="${kind}" aria-labelledby="duty-${kind}">
    <header><h3 id="duty-${kind}" tabindex="-1">${titles[kind]}</h3><span class="duty-state"></span></header>
    <div class="duty-fields"></div><footer><button class="ib" data-action="set">Assign</button>
    <button class="ib" data-action="pause">Pause</button><button class="ib" data-action="clear">Clear</button></footer></section>`).join('');
  $('btnLieutenant').addEventListener('click', () => open());
  $('dutyChips').addEventListener('click', e => { const b = e.target.closest('button'); if (b) open(b.dataset.duty); });
  $('dutyClose').addEventListener('click', () => panel.close());
  panel.addEventListener('close', () => $('btnLieutenant').setAttribute('aria-expanded', 'false'));
  panel.addEventListener('click', e => {
    const b = e.target.closest('[data-step],[data-preset],[data-action]');
    if (enabled && b) act(b);
  });
}
