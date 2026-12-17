/**
 * A rigid body you can grab and fling around the screen: the Christmas
 * shovel and the Wrapped key both use it. Geometry is in the prop's own
 * units (pixels of its artwork); S scales units to screen pixels.
 *
 * Grabbing attaches a stiff damped spring at the point you grabbed, so the
 * prop swings from your pointer like a ragdoll. The screen edges (and the
 * floor) are walls it bounces off and rests against.
 */
export class Body {
  x = 0
  y = 0
  a = 0
  vx = 0
  vy = 0
  w = 0
  S = 1
  I = 1
  still = 0
  sleeping = false
  placed = false
  drag: { id: number; lx: number; ly: number; tx: number; ty: number } | null = null

  /**
   * cx, cy: the balance point, in units. hull: the outline points that touch
   * walls. gyr: radius of gyration in units (how hard it is to spin).
   */
  constructor(
    readonly cx: number,
    readonly cy: number,
    readonly hull: [number, number][],
    readonly gyr: number,
  ) {}

  setScale(S: number) {
    this.S = S
    this.I = (this.gyr * S) ** 2
  }

  /** Unit point → world. */
  world(ux: number, uy: number): [number, number] {
    const c = Math.cos(this.a), s = Math.sin(this.a)
    const lx = (ux - this.cx) * this.S, ly = (uy - this.cy) * this.S
    return [this.x + c * lx - s * ly, this.y + s * lx + c * ly]
  }

  /** World point → units. */
  local(px: number, py: number): [number, number] {
    const c = Math.cos(this.a), s = Math.sin(this.a)
    const dx = px - this.x, dy = py - this.y
    return [(c * dx + s * dy) / this.S + this.cx, (-s * dx + c * dy) / this.S + this.cy]
  }

  /** Velocity of a world point fixed to the body. */
  pointVel(px: number, py: number): [number, number] {
    const rx = px - this.x, ry = py - this.y
    return [this.vx - this.w * ry, this.vy + this.w * rx]
  }

  /** Take hold at a world point. */
  grab(id: number, px: number, py: number) {
    const [ux, uy] = this.local(px, py)
    this.drag = { id, lx: (ux - this.cx) * this.S, ly: (uy - this.cy) * this.S, tx: px, ty: py }
    this.sleeping = false
    this.still = 0
  }

  /** Move so the hull's lowest point rests on the floor and its extreme x touches a wall. */
  settle(angle: number, W: number, floor: number, side: 'left' | 'right', inset = 2) {
    this.a = angle
    this.x = this.y = 0
    let minX = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const [ux, uy] of this.hull) {
      const [px, py] = this.world(ux, uy)
      minX = Math.min(minX, px)
      maxX = Math.max(maxX, px)
      maxY = Math.max(maxY, py)
    }
    this.x = side === 'right' ? W - inset - maxX : inset - minX
    this.y = floor - 0.5 - maxY
    this.vx = this.vy = this.w = 0
    this.placed = true
    this.sleeping = false
  }

  step(dt: number, W: number, floor: number) {
    if (this.sleeping && !this.drag) return
    const n = 8, h = dt / n
    const G = 1700, K = 900, C = 30
    for (let k = 0; k < n; k++) {
      const c = Math.cos(this.a), s = Math.sin(this.a)
      let fx = 0, fy = G, tq = 0
      if (this.drag) {
        const rx = c * this.drag.lx - s * this.drag.ly
        const ry = s * this.drag.lx + c * this.drag.ly
        const vpx = this.vx - this.w * ry, vpy = this.vy + this.w * rx
        const Fx = K * (this.drag.tx - (this.x + rx)) - C * vpx
        const Fy = K * (this.drag.ty - (this.y + ry)) - C * vpy
        fx += Fx
        fy += Fy
        tq += rx * Fy - ry * Fx
      }
      this.vx += fx * h
      this.vy += fy * h
      this.w += (tq / this.I) * h
      const ld = this.drag ? 0.5 : 0.15
      this.vx *= 1 - ld * h
      this.vy *= 1 - ld * h
      this.w *= 1 - (this.drag ? 1.4 : 0.9) * h
      const sp = Math.hypot(this.vx, this.vy)
      if (sp > 5000) {
        this.vx *= 5000 / sp
        this.vy *= 5000 / sp
      }
      this.w = Math.max(-45, Math.min(45, this.w))
      this.x += this.vx * h
      this.y += this.vy * h
      this.a += this.w * h
      this.collide(W, floor)
    }
    if (!this.drag && Math.hypot(this.vx, this.vy) < 8 && Math.abs(this.w) < 0.08) {
      this.still += dt
      if (this.still > 0.7) {
        this.sleeping = true
        this.vx = this.vy = this.w = 0
      }
    } else {
      this.still = 0
    }
  }

  private collide(W: number, floor: number) {
    for (const [ux, uy] of this.hull) {
      const [px, py] = this.world(ux, uy)
      this.contact(px, py, 0, -1, py - floor)
      this.contact(px, py, 1, 0, -px)
      this.contact(px, py, -1, 0, px - W)
      this.contact(px, py, 0, 1, -py)
    }
  }

  private contact(px: number, py: number, nx: number, ny: number, pen: number) {
    if (pen <= 0) return
    this.x += nx * pen
    this.y += ny * pen
    const rx = px - this.x, ry = py - this.y
    let vpx = this.vx - this.w * ry, vpy = this.vy + this.w * rx
    const vn = vpx * nx + vpy * ny
    if (vn >= 0) return
    const rn = rx * ny - ry * nx
    const e = vn < -160 ? 0.28 : 0
    const j = (-(1 + e) * vn) / (1 + (rn * rn) / this.I)
    this.vx += j * nx
    this.vy += j * ny
    this.w += (rn * j) / this.I
    // Friction along the wall.
    const tx = -ny, ty = nx
    vpx = this.vx - this.w * ry
    vpy = this.vy + this.w * rx
    const vt = vpx * tx + vpy * ty
    const rt = rx * ty - ry * tx
    let jt = -vt / (1 + (rt * rt) / this.I)
    const max = 0.55 * j
    jt = Math.max(-max, Math.min(max, jt))
    this.vx += jt * tx
    this.vy += jt * ty
    this.w += (rt * jt) / this.I
  }
}

/** Point-in-convex-polygon, in units, with padding. */
export function inHull(hull: [number, number][], ux: number, uy: number, pad: number) {
  // Winding direction of the outline, so "inside" is the same side of every edge.
  let area = 0
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i], [bx, by] = hull[(i + 1) % hull.length]
    area += ax * by - bx * ay
  }
  const sign = Math.sign(area) || 1
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i], [bx, by] = hull[(i + 1) % hull.length]
    const ex = bx - ax, ey = by - ay
    const len = Math.hypot(ex, ey) || 1
    const d = (ex * (uy - ay) - ey * (ux - ax)) / len // signed distance from the edge
    if (d * sign < -pad) return false
  }
  return true
}
