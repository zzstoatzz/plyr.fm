/**
 * The people in a jam as marbles in a bowl: real round bodies with weight that fall, knock into each other, roll and
 * come to rest. Only the physics lives here; whoever draws it reads the marbles after each `step`.
 *
 * Distances are px. x goes right, y up, z towards the person looking. The bowl's lowest point is 0,0,0.
 */
export interface Bowl { /** half as wide as the rim */ a: number; /** half as deep as the rim */ b: number; /** how high the rim is */ height: number }
export interface Marble {
  readonly id: string;
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  r: number;
  /** which way it's turned, as a quaternion. 0,0,0,1 is upright with the picture towards the viewer */
  q: [number, number, number, number];
  /** 1 as it bursts in or goes, fading to 0: it lights up whoever is near */
  glow: number;
  leaving: boolean;
}
interface Body extends Marble { px: number; py: number; pz: number; wx: number; wy: number; wz: number; grounded: boolean; bump: number }

/** How far down we look into the bowl. */
const TILT = 0.98;
export const SIN = Math.sin(TILT), COS = Math.cos(TILT);
const GRAVITY = 4200, BOUNCE = 0.5, DRAG = 0.9, STEP = 1 / 240;
/** a flat-ish middle with sides that get steep: part x², part x⁴ */
const ROUND = 0.45;
const LEAN = 0.4;

/** The bowl that fills a rectangle on screen. */
export function bowlFor(width: number, height: number): Bowl {
  const a = width / 2, b = height / 2 / SIN;
  return { a, b, height: Math.min(a * 0.56, b * 0.42) };
}
const heightAt = ({ a, b, height }: Bowl, x: number, z: number) => {
  const u = (x / a) ** 2, w = (z / b) ** 2;
  return height * (ROUND * (u + w) + (1 - ROUND) * (u * u + w * w));
};

/** The biggest marbles that still lie side by side. */
export function radiusFor(count: number, { a, b }: Bowl) {
  const short = Math.min(a, b), long = Math.max(a, b);
  const alone = short * 0.7, pair = Math.min(short * 0.66, long * 0.45);
  if (count <= 1) return alone;
  return Math.min(pair, Math.sqrt((3.6 * a * b * (count < 6 ? 0.56 : 0.7)) / (Math.PI * count)));
}

export class JamBowl {
  marbles: Body[] = [];
  bowl: Bowl = bowlFor(1, 1);
  /** nothing moves, so there's nothing to work out until someone comes, goes or the bowl changes */
  resting = true;
  private still = 0;
  private awake = 0;
  private up = 0;
  private spare = 0;
  private started = false;
  /** shrinks when they don't all find room below the rim */
  private fit = 1;
  private tight = 0;
  private squeeze = 0;

  resize(width: number, height: number) {
    if (width <= 0 || height <= 0) return;
    const old = this.bowl, next = bowlFor(width, height);
    if (old.a === next.a && old.b === next.b) return;
    this.bowl = next; this.fit = 1;
    for (const m of this.marbles) { m.x *= next.a / old.a; m.z *= next.b / old.b; m.y *= next.height / old.height; }
    this.wake();
  }

  /** Who's here now. The first time everyone is simply there, except those in `fresh`; later, newcomers burst in. */
  people(ids: readonly string[], fresh: (id: string) => boolean = () => this.started) {
    const { a, b, height } = this.bowl;
    const here = new Set(ids);
    let changed = false;
    for (const m of this.marbles) if (m.leaving === here.has(m.id)) { m.leaving = !here.has(m.id); if (m.leaving) m.glow = 1; changed = true; }
    const known = new Set(this.marbles.map(m => m.id));
    const size = radiusFor(ids.length, this.bowl);
    let late = 0;
    ids.forEach((id, at) => {
      if (known.has(id)) return;
      changed = true;
      const bursts = fresh(id), turn = at * 2.39996 + 0.7, out = Math.sqrt((at + 0.5) / ids.length) * 0.72;
      const x = Math.cos(turn) * out * a, z = Math.sin(turn) * out * b, side = x < 0 ? -1 : 1;
      this.marbles.push(bursts
        ? { ...body(id, size), x: side * a * 0.55, z: -b * 0.35, y: height + b * 2 + size * (1 + 2.2 * late++), vx: -side * a * 1.1, vy: -1500, vz: b * 0.5, wx: 9, wz: side * 7, glow: 1 }
        : { ...body(id, size), x, z, y: heightAt(this.bowl, x, z) + size * 1.02 });
    });
    this.started = true;
    if (changed) { this.fit = Math.min(1, this.fit * 1.1); this.wake(); }
  }

  wake() { this.resting = false; this.still = this.awake = this.up = 0; }

  /** Moves everything on by `seconds`. True while something still moves. */
  step(seconds: number) {
    if (this.resting) return false;
    this.spare = Math.min(this.spare + seconds, 0.05);
    while (this.spare >= STEP) { this.spare -= STEP; this.tick(STEP); }
    this.up += seconds;
    if (this.still > 0.35 || this.up > 15) { this.resting = true; this.spare = 0; for (const m of this.marbles) { m.vx = m.vy = m.vz = 0; m.glow = 0; } }
    return !this.resting;
  }

  /** Lets it all play out at once, for people who'd rather not see things move. */
  finish() { for (let i = 0; i < 1500 && !this.resting; i++) this.step(1 / 60); this.resting = true; for (const m of this.marbles) { m.q = [0, 0, 0, 1]; m.glow = 0; } }

  private tick(dt: number) {
    const all = this.marbles, target = radiusFor(all.reduce((n, m) => n + (m.leaving ? 0 : 1), 0), this.bowl) * this.fit;
    let gone = false, busy = false;
    for (const m of all) {
      const to = m.leaving ? 0 : target;
      m.r += (to - m.r) * (1 - Math.exp(-dt * (m.leaving ? 11 : 6)));
      if (m.leaving && m.r < 1.5) gone = true;
      if (Math.abs(to - m.r) > 0.25) busy = true;
      m.glow = m.glow > 0.004 ? m.glow * Math.exp(-dt * 1.7) : 0;
      if (m.glow > 0.03) busy = true;
      m.vy -= GRAVITY * dt;
      m.px = m.x; m.py = m.y; m.pz = m.z; m.grounded = false; m.bump = 0;
      m.x += m.vx * dt; m.y += m.vy * dt; m.z += m.vz * dt;
    }
    if (gone) this.marbles = all.filter(m => !m.leaving || m.r >= 1.5);
    const bodies = this.marbles;
    for (let round = 0; round < 2; round++) {
      this.squeeze = 0;
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) this.part(bodies[i], bodies[j]);
      for (const m of bodies) this.land(m);
    }
    // the longer it goes on, the heavier the air, so a crowd that keeps jostling comes to rest too
    this.awake += dt;
    const late = Math.max(0, this.awake - 3), drag = Math.exp(-(DRAG + late * 2.5) * dt);
    let worst = 0;
    for (const m of bodies) {
      const wasX = m.vx, wasY = m.vy, wasZ = m.vz;
      m.vx = (m.x - m.px) / dt; m.vy = (m.y - m.py) / dt; m.vz = (m.z - m.pz) / dt;
      // being pushed out of someone or the bowl never makes anyone faster than a shove
      const before = Math.hypot(wasX, wasY, wasZ) + 160, after = Math.hypot(m.vx, m.vy, m.vz);
      if (after > before) { const less = before / after; m.vx *= less; m.vy *= less; m.vz *= less; }
      // what a hard knock took away comes partly back
      const lostX = m.vx - wasX, lostY = m.vy - wasY, lostZ = m.vz - wasZ, lost = Math.hypot(lostX, lostY, lostZ);
      if (lost > 90) { const back = BOUNCE * (1 - 90 / lost); m.vx += lostX * back; m.vy += lostY * back; m.vz += lostZ * back; m.bump = lost; }
      const speed = Math.hypot(m.vx, m.vy, m.vz), slow = m.grounded ? Math.exp(-dt * (speed < 60 ? 7 : 1.1)) * drag : drag;
      m.vx *= slow; m.vy *= slow; m.vz *= slow;
      if (speed > 5000) { m.vx *= 5000 / speed; m.vy *= 5000 / speed; m.vz *= 5000 / speed; }
      worst = Math.max(worst, speed * slow, turn(m, speed, dt) * m.r * 0.6);
    }
    this.still = !busy && worst < 9 + late * 5 ? this.still + dt : 0;
    const high = bodies.some(m => m.grounded && !m.leaving && (m.x / this.bowl.a) ** 4 + (m.z / this.bowl.b) ** 4 > 0.62);
    this.tight = !busy && worst < 120 && (high || this.squeeze > 0.03 || bodies.some(m => !m.leaving && m.y - heightAt(this.bowl, m.x, m.z) > m.r * 1.9)) ? this.tight + dt : 0;
    if (this.tight > 0.2 && this.fit > 0.72) { this.fit *= 0.975; this.tight = 0; this.still = 0; this.awake = Math.min(this.awake, 3); }
  }

  private part(m: Body, o: Body) {
    const dx = o.x - m.x, dy = o.y - m.y, dz = o.z - m.z, room = m.r + o.r, square = dx * dx + dy * dy + dz * dz;
    if (square >= room * room) return;
    // mostly pushed sideways: whoever lands on top of the others slides down between them instead of staying up there
    const far = Math.sqrt(square) || 0.01, flat = Math.hypot(dx, dy * LEAN, dz) || 0.01, over = (room - far) / flat, mine = o.r ** 3 / (m.r ** 3 + o.r ** 3), theirs = 1 - mine;
    const up = dy * LEAN;
    m.x -= dx * over * mine; m.y -= up * over * mine; m.z -= dz * over * mine;
    o.x += dx * over * theirs; o.y += up * over * theirs; o.z += dz * over * theirs;
    this.squeeze = Math.max(this.squeeze, (room - far) / room);
  }

  /** Keeps a marble on the inside of the bowl. */
  private land(m: Body) {
    const { a, b, height } = this.bowl;
    // nobody ends up behind the wall, however hard the others push
    if (m.y < height + m.r) {
      // leaning over the near and side rims is fine; past the far one they would cover what is written above
      const wide = a * 1.02 - m.r, near = b - m.r * 0.35, far = Math.min(0, -(height * COS + b * SIN - m.r - m.y * COS) / SIN);
      if (Math.abs(m.x) > wide) m.px = m.x = Math.sign(m.x) * wide;
      if (m.z > near) m.pz = m.z = near;
      else if (m.z < far) m.pz = m.z = far;
    }
    let x = m.x, z = m.z, nx = 0, ny = 1, nz = 0;
    // where it touches isn't straight below it on a slope: look for the spot whose normal points at the middle
    for (let i = 0; i < 4; i++) {
      x = Math.min(a, Math.max(-a, x)); z = Math.min(b, Math.max(-b, z));
      const u = x / a, w = z / b;
      nx = -height * (2 * ROUND * u + 4 * (1 - ROUND) * u ** 3) / a; nz = -height * (2 * ROUND * w + 4 * (1 - ROUND) * w ** 3) / b;
      const long = Math.hypot(nx, 1, nz); nx /= long; ny = 1 / long; nz /= long;
      x += (m.x - nx * m.r - x) * 0.6; z += (m.z - nz * m.r - z) * 0.6;
    }
    const over = m.r - ((m.x - x) * nx + (m.y - heightAt(this.bowl, x, z)) * ny + (m.z - z) * nz);
    if (over > -0.6) m.grounded = true;
    if (over > 0) { m.x += nx * over; m.y += ny * over; m.z += nz * over; }
  }
}

const body = (id: string, r: number): Body => ({ id, r, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, q: [0, 0, 0, 1], glow: 0, leaving: false, px: 0, py: 0, pz: 0, wx: 0, wy: 0, wz: 0, grounded: false, bump: 0 });

/** Rolls with the floor while moving; the slower it goes the more its weight turns the picture back to you. Returns how fast it turns. */
function turn(m: Body, speed: number, dt: number) {
  const roll = m.grounded ? Math.min(1, dt * 14) * Math.min(1, speed / 120) : 0;
  // as the viewer sees it: x right, y up, z towards them
  const up = m.vy * COS - m.vz * SIN;
  m.wx += (-up / m.r - m.wx) * roll; m.wy += (m.vx / m.r - m.wy) * roll;
  const [x, y, z, w] = m.q, side = w < 0 ? -1 : 1, sin = Math.hypot(x, y, z), angle = 2 * Math.atan2(sin, Math.abs(w));
  const pull = sin > 1e-5 ? (-side * angle / sin) * 55 * (1 - Math.min(1, speed / 200)) : 0, ease = Math.exp(-dt * (4 + 9 * (1 - Math.min(1, speed / 300))));
  m.wx = (m.wx + x * pull * dt) * ease; m.wy = (m.wy + y * pull * dt) * ease; m.wz = (m.wz + z * pull * dt) * ease;
  const hx = m.wx * dt / 2, hy = m.wy * dt / 2, hz = m.wz * dt / 2;
  const qx = x + hx * w + hy * z - hz * y, qy = y + hy * w + hz * x - hx * z, qz = z + hz * w + hx * y - hy * x, qw = w - hx * x - hy * y - hz * z;
  const long = Math.hypot(qx, qy, qz, qw);
  m.q = [qx / long, qy / long, qz / long, qw / long];
  return Math.hypot(m.wx, m.wy, m.wz) + Math.min(angle, 1) * 0.2;
}
