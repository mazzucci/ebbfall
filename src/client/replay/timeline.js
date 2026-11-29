import { fmt } from '../../engine/util.js';

export const gameTime = tick => fmt(tick / 30);

export function timeline(list, decisions, seek) {
  const rows = decisions.map(d => {
    const li = document.createElement('li'), button = document.createElement('button');
    const stamp = document.createElement('time'), reason = document.createElement('span');
    stamp.className = 'stamp';
    stamp.textContent = gameTime(d.observed_tick);
    const order = d.order ? [d.order.fields, ...d.order.intents].filter(Boolean).join(' · ') || 'Pass' : 'No order';
    reason.className = 'reason';
    reason.textContent = d.reason || 'No reason recorded.';
    button.append(stamp, d.status === 'accepted' ? order : `${order} (${d.status})`, reason);
    button.addEventListener('click', () => seek(d.observed_tick));
    li.append(button);
    return li;
  });
  list.replaceChildren(...rows);
  let current = -1;
  return tick => {
    let i = current;
    while (i >= 0 && decisions[i].observed_tick > tick) i--;
    while (i + 1 < decisions.length && decisions[i + 1].observed_tick <= tick) i++;
    if (i === current) return;
    rows[current]?.firstChild.removeAttribute('aria-current');
    current = i;
    if (i < 0) return;
    const row = rows[i];
    row.firstChild.setAttribute('aria-current', 'step');
    const box = list.getBoundingClientRect(), rect = row.getBoundingClientRect();
    if (rect.bottom > box.bottom) list.scrollTop += rect.bottom - box.bottom;
    if (rect.top < box.top) list.scrollTop += rect.top - box.top;
  };
}
