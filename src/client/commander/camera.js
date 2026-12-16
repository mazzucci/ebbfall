// The commander's camera (visible play): it eases toward each announced action and lingers there, never whips; a far
// urgent action off screen gets a minimap ping first; a player who moved the camera is left alone for a few seconds.
// The math is pure (`smoothDamp`, `inside`, `plan`); `CameraDirector` keeps the state and writes the game's camera.

export const CAMERA = {
  /** After the player moves the camera (any pan or zoom, by any means), hands off this long (ms). */
  respectMs: 4000,
  /** After a pan ends, stay this long before the next (unless the next action is off screen). */
  dwellMs: 1800,
  /** The ease: seconds to cover most of the way, and the top speed in screens a second (no whip-pans). */
  smooth: 0.55, speed: 1.4,
  /** The comfortable middle: an action within this share of the view's size from each edge needs no move. */
  margin: 0.18,
  /** An urgent action off screen: its minimap ping, then the pan this much later (ms). */
  pingLeadMs: 700,
};

/**
 * A critically damped step from `p` toward `t` (2D, world px), Unity's SmoothDamp: velocity `v` carried between calls,
 * `smooth` seconds to settle, the speed never above `max` (px a second), never past the target. Returns [p, v] anew.
 */
export function smoothDamp(p, t, v, smooth, max, dt) {
  if (dt <= 0) return [{ ...p }, { ...v }];
  const omega = 2 / Math.max(1e-4, smooth), x = omega * dt, exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  let cx = p.x - t.x, cy = p.y - t.y;
  const len = Math.hypot(cx, cy), most = max * smooth;
  if (len > most) { cx *= most / len; cy *= most / len; }
  const tx = p.x - cx, ty = p.y - cy;
  const kx = (v.x + omega * cx) * dt, ky = (v.y + omega * cy) * dt;
  let vx = (v.x - omega * kx) * exp, vy = (v.y - omega * ky) * exp;
  let ox = tx + (cx + kx) * exp, oy = ty + (cy + ky) * exp;
  // (past the target: stop on it)
  if ((t.x - p.x) * (ox - t.x) + (t.y - p.y) * (oy - t.y) > 0) { ox = t.x; oy = t.y; vx = 0; vy = 0; }
  const speed = Math.hypot(vx, vy);
  if (speed > max) { vx *= max / speed; vy *= max / speed; }
  return [{ x: ox, y: oy }, { x: vx, y: vy }];
}

/** Whether world point `pt` lies inside the camera's view shrunk by `margin` of its size at each edge (`box`: the view
 *  in world px, {x, y, w, h}). */
export const inside = (pt, box, margin = 0) =>
  pt.x >= box.x + box.w * margin && pt.x <= box.x + box.w * (1 - margin) && pt.y >= box.y + box.h * margin && pt.y <= box.y + box.h * (1 - margin);

/**
 * What the camera does for an action at `pt`: 'stay' (in the comfortable middle, or the player moved the camera lately,
 * or it lingers after a pan), 'ping' (urgent and off screen while the player holds the camera: the minimap only),
 * 'pingPan' (urgent and off screen: ping, then pan), or 'pan'. `s`: {now, userAt, settledAt, panning}.
 */
export function plan(pt, box, urgent, s, c = CAMERA) {
  const onScreen = inside(pt, box, 0);
  if (inside(pt, box, c.margin)) return 'stay';
  if (s.now - s.userAt < c.respectMs) return urgent && !onScreen ? 'ping' : 'stay';
  if (urgent && !onScreen) return 'pingPan';
  if (onScreen && (s.panning || s.now - s.settledAt < c.dwellMs)) return 'stay';
  return 'pan';
}

/**
 * The director over the game's camera (`cam` {x, y, zoom}, `view` {w, h} in screen px, `clamp()` the renderer's camera
 * clamp, `ping(x, y)` the minimap's). Call `watch(now, busy)` each frame before `update` (`busy`: a finger or button
 * down on the map), `aim` for each action.
 */
export class CameraDirector {
  constructor({ cam, view, clamp = () => {}, ping = () => {}, c = CAMERA }) {
    Object.assign(this, { cam, view, clamp, ping, c });
    this.left = null; this.userAt = -Infinity; this.settledAt = -Infinity;
    this.target = null; this.startAt = 0; this.v = { x: 0, y: 0 };
  }

  box() { const w = this.view.w / this.cam.zoom, h = this.view.h / this.cam.zoom; return { x: this.cam.x, y: this.cam.y, w, h }; }

  /** Notice the player's own camera moves: anything that moved it since this director last left it. */
  watch(now, busy = false) {
    const c = this.cam, l = this.left;
    if (busy || (l && (Math.abs(c.x - l.x) > 0.5 || Math.abs(c.y - l.y) > 0.5 || Math.abs(c.zoom - l.zoom) > 1e-6))) {
      this.userAt = now; this.target = null; this.v = { x: 0, y: 0 };
    }
    this.left = { x: c.x, y: c.y, zoom: c.zoom };
  }

  /** An action at world (x, y). Returns what was done (`plan`'s answer). */
  aim(x, y, urgent, now) {
    const pt = { x, y }, what = plan(pt, this.box(), urgent, { now, userAt: this.userAt, settledAt: this.settledAt, panning: !!this.target }, this.c);
    if (what === 'ping' || what === 'pingPan') this.ping(x, y);
    if (what === 'pan' || what === 'pingPan') { this.target = pt; this.startAt = now + (what === 'pingPan' ? this.c.pingLeadMs : 0); }
    return what;
  }

  /** Ease toward the target, `dt` seconds on. */
  update(dt, now) {
    if (!this.target || now < this.startAt) return;
    const b = this.box(), mid = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const [p, v] = smoothDamp(mid, this.target, this.v, this.c.smooth, this.c.speed * Math.max(b.w, b.h), dt);
    this.v = v;
    this.cam.x = p.x - b.w / 2; this.cam.y = p.y - b.h / 2; this.clamp();
    const after = this.box(), dx = after.x + after.w / 2 - this.target.x, dy = after.y + after.h / 2 - this.target.y;
    // (there, or held at the map's edge by the clamp: settled)
    const stuck = dt > 0 && Math.abs(after.x - b.x) < 0.01 && Math.abs(after.y - b.y) < 0.01;
    if (Math.hypot(dx, dy) < 2 || stuck) {
      this.target = null; this.v = { x: 0, y: 0 }; this.settledAt = now;
    }
    this.left = { x: this.cam.x, y: this.cam.y, zoom: this.cam.zoom };
  }
}
