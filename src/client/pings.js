// The sim sends a location and its accompanying feedback in order. A flood warning
// follows its siren, research follows its chime, and construction precedes its chime.
export function simPingKind(events, i) {
  const before = events[i - 1], after = events[i + 1];
  if (before?.t === 'sfx' && before.name === 'alert') return 'danger';
  if ((before?.t === 'sfx' && before.name === 'researched') ||
      (after?.t === 'sfx' && after.name === 'done')) return 'done';
  return 'notice';
}

export const PING = {
  danger: { color: '#ff5a5a', shape: 'rings' },
  done: { color: '#abf1cd', shape: 'check' },
  notice: { color: '#b9dbff', shape: 'ring' },
};
export const PING_EDGE = '#17252b';

export function drawPing(c, kind, x, y, age) {
  const { color, shape } = PING[kind];
  c.save();
  c.globalAlpha = Math.min(1, 2 * (1 - age));
  c.lineCap = c.lineJoin = 'round';
  c.beginPath();
  if (shape === 'check') {
    c.moveTo(x - 6, y); c.lineTo(x - 2, y + 4); c.lineTo(x + 7, y - 6);
  } else {
    const ring = r => { c.moveTo(x + r, y); c.arc(x, y, r, 0, 2 * Math.PI); };
    ring(3 + age * 18);
    if (shape === 'rings') ring(3 + ((age + 0.5) % 1) * 18);
  }
  c.strokeStyle = PING_EDGE; c.lineWidth = 5; c.stroke();
  c.strokeStyle = color; c.lineWidth = 2.5; c.stroke();
  c.restore();
}
