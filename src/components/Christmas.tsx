import { useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

/* ------------------------------------------------------------------------
 * Christmas: snow that falls and piles up on cards, headlines and the
 * bottom of the screen, string lights on the header and a few cards, and a
 * shovel in the corner you can grab, swing around and clear the snow with.
 *
 * Everything draws on one fixed canvas above the page with pointer-events
 * off; the shovel is grabbed by hit-testing pointer downs ourselves, so the
 * page underneath keeps working everywhere else.
 * --------------------------------------------------------------------- */

// ---- on/off preference ----------------------------------------------------

const PREF = 'kc-snow'
const listeners = new Set<() => void>()

function readPref(): boolean {
  const saved = localStorage.getItem(PREF)
  if (saved) return saved === 'on'
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

export function setSnow(on: boolean) {
  localStorage.setItem(PREF, on ? 'on' : 'off')
  listeners.forEach((f) => f())
}

export function useSnow() {
  return useSyncExternalStore((cb) => {
    listeners.add(cb)
    return () => {
      listeners.delete(cb)
    }
  }, readPref)
}

/** December, and the first week of January. */
export function isSnowSeason(d = new Date()) {
  return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 6)
}

// ---- engine ---------------------------------------------------------------

const COL = 3 // px per snow column
const LIGHT_COLORS = ['#ff4d4d', '#ffd23f', '#35d07f', '#4ea8ff', '#ff8f3d', '#ffe2a8', '#c58cff', '#ff6fb5', '#e6f2ff']
// Each string is wired with one of these: classic multicolour, warm white,
// red and green, icy blue and white, candy cane, jewel tones, everything.
const PALETTES = [[0, 1, 2, 3, 4], [5], [0, 2], [3, 8], [0, 5], [6, 3, 7], [0, 1, 2, 3, 4, 6, 7]]

type Flake = { x: number; y: number; r: number; vy: number; ph: number; sw: number }
type Clump = { x: number; y: number; vx: number; vy: number; r: number; amt: number }

// Shovel geometry in its own units: blade edge at x=0, grip at x=288, shaft
// along +x. COMX is the balance point — the steel blade makes it blade-heavy.
const COMX = 98
const HULL: [number, number][] = [
  [0, -30], [0, 30], [60, -26], [60, 26], [170, -4], [170, 4], [250, -5], [250, 5], [288, -17], [288, 17],
]
const BLADE: [number, number][] = []
for (let ux = 0; ux <= 60; ux += 5) {
  const half = 30 - ux * 0.07
  for (let uy = -half; uy <= half + 0.01; uy += 5) BLADE.push([ux, uy])
}

class Shovel {
  x = 0
  y = 0
  a = 0
  vx = 0
  vy = 0
  w = 0
  S = 0.8
  I = 1
  still = 0
  sleeping = false
  placed = false
  drag: { id: number; lx: number; ly: number; tx: number; ty: number } | null = null

  setScale(S: number) {
    this.S = S
    this.I = (88 * S) ** 2
  }

  /** Unit point → world. */
  world(ux: number, uy: number): [number, number] {
    const c = Math.cos(this.a), s = Math.sin(this.a)
    const lx = (ux - COMX) * this.S, ly = uy * this.S
    return [this.x + c * lx - s * ly, this.y + s * lx + c * ly]
  }

  /** World point → units. */
  local(px: number, py: number): [number, number] {
    const c = Math.cos(this.a), s = Math.sin(this.a)
    const dx = px - this.x, dy = py - this.y
    return [(c * dx + s * dy) / this.S + COMX, (-s * dx + c * dy) / this.S]
  }

  hit(px: number, py: number, padPx: number) {
    const [ux, uy] = this.local(px, py)
    const pad = padPx / this.S
    const ay = Math.abs(uy)
    if (ux >= -pad && ux <= 90 && ay <= 31 + pad - (ux > 60 ? (ux - 60) * 0.9 : 0)) return true
    if (ux >= 85 && ux <= 250 && ay <= 4 + pad) return true
    if (ux >= 244 && ux <= 290 + pad && ay <= 18 + pad) return true
    return false
  }

  /** Velocity of a world point fixed to the shovel. */
  pointVel(px: number, py: number): [number, number] {
    const rx = px - this.x, ry = py - this.y
    return [this.vx - this.w * ry, this.vy + this.w * rx]
  }

  /** Stand it in the corner, blade on the floor, grip against the wall. */
  place(W: number, floor: number) {
    this.a = -1.22
    this.x = 0
    this.y = 0
    let maxX = -Infinity, maxY = -Infinity
    for (const [ux, uy] of HULL) {
      const [px, py] = this.world(ux, uy)
      maxX = Math.max(maxX, px)
      maxY = Math.max(maxY, py)
    }
    this.x = W - 2 - maxX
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
    for (const [ux, uy] of HULL) {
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

  draw(ctx: CanvasRenderingContext2D, dark: boolean) {
    ctx.save()
    ctx.translate(this.x, this.y)
    ctx.rotate(this.a)
    ctx.scale(this.S, this.S)
    ctx.translate(-COMX, 0)
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    const rim = dark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.45)'

    // Soft drop shadow so it reads as an object above the page.
    ctx.shadowColor = 'rgba(0,0,0,0.28)'
    ctx.shadowBlur = 10
    ctx.shadowOffsetY = 3

    // Grip: the Y and the crossbar.
    ctx.strokeStyle = '#17181c'
    ctx.lineWidth = 5.5
    ctx.beginPath()
    ctx.moveTo(244, -3)
    ctx.quadraticCurveTo(262, -5, 278, -15)
    ctx.moveTo(244, 3)
    ctx.quadraticCurveTo(262, 5, 278, 15)
    ctx.stroke()
    const grip = ctx.createLinearGradient(274, 0, 288, 0)
    grip.addColorStop(0, '#2c2e34')
    grip.addColorStop(0.45, '#14151a')
    grip.addColorStop(1, '#0a0b0d')
    ctx.fillStyle = grip
    ctx.beginPath()
    ctx.roundRect(274, -19, 14, 38, 5)
    ctx.fill()

    // Shaft.
    const shaft = ctx.createLinearGradient(0, -4.5, 0, 4.5)
    shaft.addColorStop(0, '#3b3e46')
    shaft.addColorStop(0.35, '#22242a')
    shaft.addColorStop(1, '#0b0c0e')
    ctx.fillStyle = shaft
    ctx.beginPath()
    ctx.roundRect(80, -4.3, 168, 8.6, 4)
    ctx.fill()

    // Blade and its tongue.
    const blade = ctx.createLinearGradient(0, -30, 0, 30)
    blade.addColorStop(0, '#34373e')
    blade.addColorStop(0.5, '#17181c')
    blade.addColorStop(1, '#26282e')
    ctx.fillStyle = blade
    ctx.beginPath()
    ctx.moveTo(2, -30)
    ctx.lineTo(60, -26.5)
    ctx.quadraticCurveTo(68, -16, 92, -5)
    ctx.lineTo(92, 5)
    ctx.quadraticCurveTo(68, 16, 60, 26.5)
    ctx.lineTo(2, 30)
    ctx.quadraticCurveTo(-1, 30, -1, 27)
    ctx.lineTo(-1, -27)
    ctx.quadraticCurveTo(-1, -30, 2, -30)
    ctx.closePath()
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.lineWidth = 1
    ctx.strokeStyle = rim
    ctx.stroke()

    // Pressed fold lines and the collar, faintly lit.
    ctx.strokeStyle = 'rgba(255,255,255,0.10)'
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(6, -24)
    ctx.lineTo(56, -21)
    ctx.moveTo(62, 0)
    ctx.lineTo(90, 0)
    ctx.stroke()
    ctx.fillStyle = 'rgba(255,255,255,0.12)'
    ctx.fillRect(104, -4.6, 2.2, 9.2)
    ctx.strokeStyle = 'rgba(255,255,255,0.14)'
    ctx.beginPath()
    ctx.moveTo(96, -2.6)
    ctx.lineTo(244, -2.6)
    ctx.stroke()
    ctx.restore()
  }
}

function sprite(size: number, paint: (g: CanvasRenderingContext2D, s: number) => void) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  paint(c.getContext('2d')!, size)
  return c
}

function radial(inner: [number, string][]) {
  return (g: CanvasRenderingContext2D, s: number) => {
    const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
    for (const [at, col] of inner) grad.addColorStop(at, col)
    g.fillStyle = grad
    g.fillRect(0, 0, s, s)
  }
}

function hash(k: number) {
  const s = Math.sin(k * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

function mix(hex: string, to: string, f: number) {
  const a = parseInt(hex.slice(1), 16), b = parseInt(to.slice(1), 16)
  const ch = (v: number, w: number) => Math.round(v + (w - v) * f)
  const r = ch(a >> 16, b >> 16), g = ch((a >> 8) & 255, (b >> 8) & 255), bl = ch(a & 255, b & 255)
  return `rgb(${r},${g},${bl})`
}

/** Alpha of any computed CSS colour (rgb(), rgba(), oklch(... / a), transparent). */
function alphaOf(c: string) {
  if (!c || c === 'transparent') return 0
  const inner = c.slice(c.indexOf('(') + 1, c.lastIndexOf(')'))
  const slash = inner.split('/')
  let a: string | undefined
  if (slash.length > 1) a = slash[1]
  else {
    const parts = inner.split(/[\s,]+/).filter(Boolean)
    if (parts.length === 4) a = parts[3]
  }
  if (a === undefined) return 1
  a = a.trim()
  return a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a)
}

/** Distance in px from each column to the nearest end of its run of ground. */
function edgesOf(base: Float32Array, open: boolean) {
  const n = base.length
  const e = new Float32Array(n)
  if (open) return e.fill(Infinity)
  let d = 0
  for (let i = 0; i < n; i++) {
    d = Number.isNaN(base[i]) ? 0 : d + COL
    e[i] = d - COL
  }
  d = 0
  for (let i = n - 1; i >= 0; i--) {
    d = Number.isNaN(base[i]) ? 0 : d + COL
    e[i] = Math.min(e[i], d - COL)
  }
  return e
}

// ---- lights ---------------------------------------------------------------

const LINK = 8 // px of wire per rope link
const BULB_EVERY = 3 // links between bulbs, so a bulb every ~24px of wire

type Bulb = { i: number; slot: number; tilt: number; ang: number; av: number; flick: number }
type Rope = {
  key: string
  x: Float32Array
  y: Float32Array
  px: Float32Array
  py: Float32Array
  rest: Float32Array // per link
  pin: Int16Array // hook index for points nailed to a hook, else -1
  bulbs: Bulb[]
  palette: number[]
  phase: number // each string runs its patterns on its own clock
  order: number // ...and in its own order
  seed: number
  live: boolean
}
/** How a string is hung: hook positions along it and the slack left in each span. */
type Plan = { key: string; hx: number[]; hy: number[]; slack: number[] }
// Card strings live in document coordinates (ox/oy = the scroll offset to
// subtract when drawing), so scrolling doesn't yank their hooks around.
type Str = { rope: Rope; hooks: number[]; y: number; clip: boolean; ox: number; oy: number }

function rng(seed: number) {
  let a = seed >>> 0 || 1
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Hang a string the way a person would: hooks at uneven gaps, most spans
 * pulled fairly snug, some left to droop, and now and then a long swag.
 */
function planString(x0: number, x1: number, seed: number, minGap: number, maxGap: number, maxSlack: number, maxSag = Infinity): Omit<Plan, 'key'> {
  const r = rng(seed)
  const hx = [x0], hy = [0], slack: number[] = []
  let x = x0
  while (x < x1 - 1) {
    let next = x + minGap + r() * (maxGap - minGap)
    if (x1 - next < minGap * 0.7) next = x1
    hx.push(next)
    hy.push(0)
    const k = r()
    const s = k < 0.4 ? 0.015 + r() * 0.03 : k < 0.75 ? 0.06 + r() * 0.08 : 0.13 + r() * 0.1
    // Never deeper than maxSag: sag ≈ √(3·chord²·slack / 8).
    const chord = next - x
    slack.push(Math.min(maxSlack, s, (8 * maxSag * maxSag) / (3 * chord * chord)))
    x = next
  }
  return { hx, hy, slack }
}

// The patterns all strings cycle through together, crossfading between them.
const SEQUENCE = [0, 1, 3, 2, 4]
const MODE_LEN = 8

function level(mode: number, k: number, t: number) {
  switch (mode) {
    case 0: // gentle twinkle, each bulb at its own pace
      return 0.55 + 0.45 * Math.sin(t * (1.4 + hash(k) * 2.4) + hash(k + 9) * 6.28)
    case 1: { // a comet running along the string
      const d = (((t * 9 - k) % 7) + 7) % 7
      return 0.1 + 0.9 * Math.exp(-d * 1.1)
    }
    case 2: // alternate flash, colours stepping each beat
      return (k + Math.floor(t * 2.2)) % 2 ? 1 : 0.12
    case 3: { // steady glow with bulbs sparkling white at random
      const p = (t * 0.45 + hash(k)) % 1
      return 0.45 + 0.55 * Math.max(0, 1 - p / 0.09)
    }
    default: // a slow wave rolling down the line
      return 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(t * 3 - k * 0.55))
  }
}

// ---- snow surfaces --------------------------------------------------------

/**
 * One strip of ground snow can rest on: a card's top edge (curving down into
 * its rounded corners), one line of a heading (the tops of its letters), or
 * the bottom of the screen. base[i] is how far below `top` the ground is at
 * column i; NaN means nothing to land on there (between words).
 */
type Part = {
  dx: number
  dy: number
  width: number
  base: Float32Array
  edge: Float32Array
  maxBase: number
  cap: number
  h: Float32Array
  seeded: boolean
}
type Info = {
  key: string
  part: Part | null
  box: boolean
  visible: boolean
  radius: number
  pad: number // top padding: how far a string may hang before it reaches content
  clips: Element[] // ancestors that clip it (overflow hidden/auto/clip)
  lights: boolean
  plan: Plan | null
  rope: Rope | null
  seed: number
}
type Surface = { part: Part; left: number; top: number }

function newPart(dx: number, dy: number, width: number, base: Float32Array, cap: number, open = false, old?: Part): Part {
  let maxBase = 0
  for (const b of base) if (b > maxBase) maxBase = b
  const n = base.length
  const h = new Float32Array(n)
  if (old && old.h.length > 1) {
    for (let i = 0; i < n; i++) h[i] = old.h[Math.round((i / Math.max(1, n - 1)) * (old.h.length - 1))]
  }
  return { dx, dy, width, base, edge: edgesOf(base, open), maxBase, cap, h, seeded: !!old && old.seeded }
}

function cardBase(width: number, radius: number) {
  const n = Math.max(2, Math.floor(width / COL) + 1)
  const base = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const x = Math.min(i * COL, width)
    const d = Math.min(x, width - x)
    base[i] = d < radius ? radius - Math.sqrt(radius * radius - (radius - d) ** 2) : 0
  }
  return base
}

// ---- engine ---------------------------------------------------------------

class Winter {
  private ctx: CanvasRenderingContext2D
  private W = 0
  private H = 0
  private dpr = 1
  private t = 0
  private dt = 1 / 60
  private last = 0
  private raf = 0
  private flakes: Flake[] = []
  private clumps: Clump[] = []
  private infos = new WeakMap<Element, Info>()
  private floorPart: Part | null = null
  private headerRope: Rope | null = null
  private headerPlan: Plan | null = null
  private els: Element[] = []
  private nextScan = 0
  private surfaces: Surface[] = []
  private strings: Str[] = []
  private shovel = new Shovel()
  private bandTop = 0
  private floor = 0
  private header: Element | null = null
  private cursor = ''
  private swallowClickUntil = 0
  private flakeDark = sprite(24, radial([[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,0.9)'], [1, 'rgba(255,255,255,0)']]))
  private flakeLight = sprite(24, radial([[0, 'rgba(196,210,230,1)'], [0.45, 'rgba(178,195,222,0.85)'], [1, 'rgba(178,195,222,0)']]))
  private glows = LIGHT_COLORS.map((c) => sprite(64, radial([[0, '#ffffff'], [0.12, c], [0.4, c + '66'], [1, c + '00']])))
  private dims = LIGHT_COLORS.map((c) => mix(c, '#1a1410', 0.6))
  private hots = LIGHT_COLORS.map((c) => mix(c, '#ffffff', 0.55))

  private pctx: CanvasRenderingContext2D
  private floorSurface: Surface | null = null
  private lastScrollY: number | null = null
  private scrollKick = 0
  private mo: MutationObserver

  /** canvas: fixed to the screen. pcanvas, inside page: scrolls with the document. */
  constructor(
    private canvas: HTMLCanvasElement,
    private page: HTMLDivElement,
    private pcanvas: HTMLCanvasElement,
  ) {
    this.ctx = canvas.getContext('2d')!
    this.pctx = pcanvas.getContext('2d')!
    // New boxes (a route change, a filter) get snow straight away.
    this.mo = new MutationObserver(() => {
      this.nextScan = 0
    })
    this.mo.observe(document.body, { childList: true, subtree: true })
    this.resize()
    for (let i = 0; i < this.flakeTarget(); i++) this.flakes.push(this.newFlake(Math.random() * this.H))
    window.addEventListener('pointerdown', this.onDown, { capture: true })
    window.addEventListener('pointermove', this.onMove, { capture: true })
    window.addEventListener('pointerup', this.onUp, { capture: true })
    window.addEventListener('pointercancel', this.onUp, { capture: true })
    window.addEventListener('click', this.onClick, { capture: true })
    window.addEventListener('touchstart', this.onTouchStart, { capture: true, passive: false })
    window.addEventListener('touchmove', this.onTouchMove, { capture: true, passive: false })
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  destroy() {
    cancelAnimationFrame(this.raf)
    this.mo.disconnect()
    window.removeEventListener('pointerdown', this.onDown, { capture: true })
    window.removeEventListener('pointermove', this.onMove, { capture: true })
    window.removeEventListener('pointerup', this.onUp, { capture: true })
    window.removeEventListener('pointercancel', this.onUp, { capture: true })
    window.removeEventListener('click', this.onClick, { capture: true })
    window.removeEventListener('touchstart', this.onTouchStart, { capture: true })
    window.removeEventListener('touchmove', this.onTouchMove, { capture: true })
    this.setCursor('')
  }

  // ---- input ----

  private setCursor(c: string) {
    if (c === this.cursor) return
    this.cursor = c
    document.documentElement.style.cursor = c
  }

  private onDown = (e: PointerEvent) => {
    if (this.shovel.drag || (e.pointerType === 'mouse' && e.button !== 0)) return
    if (!this.shovel.hit(e.clientX, e.clientY, e.pointerType === 'touch' ? 16 : 6)) return
    e.preventDefault()
    e.stopPropagation()
    const [ux, uy] = this.shovel.local(e.clientX, e.clientY)
    this.shovel.drag = {
      id: e.pointerId,
      lx: (ux - COMX) * this.shovel.S,
      ly: uy * this.shovel.S,
      tx: e.clientX,
      ty: e.clientY,
    }
    this.shovel.sleeping = false
    this.shovel.still = 0
    this.setCursor('grabbing')
  }

  private onMove = (e: PointerEvent) => {
    const d = this.shovel.drag
    if (d) {
      if (e.pointerId !== d.id) return
      d.tx = Math.max(0, Math.min(this.W, e.clientX))
      d.ty = Math.max(0, Math.min(this.floor, e.clientY))
      e.preventDefault()
      return
    }
    if (e.pointerType === 'mouse') this.setCursor(this.shovel.hit(e.clientX, e.clientY, 6) ? 'grab' : '')
  }

  private onUp = (e: PointerEvent) => {
    if (!this.shovel.drag || e.pointerId !== this.shovel.drag.id) return
    this.shovel.drag = null
    this.swallowClickUntil = performance.now() + 400
    this.setCursor(e.pointerType === 'mouse' && this.shovel.hit(e.clientX, e.clientY, 6) ? 'grab' : '')
  }

  // A drag that ends over a link or button shouldn't click it.
  private onClick = (e: MouseEvent) => {
    if (performance.now() < this.swallowClickUntil) {
      e.preventDefault()
      e.stopPropagation()
      this.swallowClickUntil = 0
    }
  }

  // Pointer events can't stop a touch from scrolling the page; touch events can.
  private onTouchStart = (e: TouchEvent) => {
    const t = e.touches[0]
    if (t && e.touches.length === 1 && this.shovel.hit(t.clientX, t.clientY, 16)) e.preventDefault()
  }

  private onTouchMove = (e: TouchEvent) => {
    if (this.shovel.drag) e.preventDefault()
  }

  // ---- world ----

  private flakeTarget() {
    return Math.min(170, Math.round((this.W * this.H) / 9000))
  }

  private newFlake(y: number): Flake {
    const r = 0.8 + Math.random() ** 2 * 2
    return { x: Math.random() * this.W, y, r, vy: 22 + r * 18 + Math.random() * 10, ph: Math.random() * 6.28, sw: 6 + Math.random() * 14 }
  }

  private resize() {
    const W = document.documentElement.clientWidth, H = document.documentElement.clientHeight
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (W === this.W && H === this.H && dpr === this.dpr) return
    this.W = W
    this.H = H
    this.dpr = dpr
    this.canvas.width = this.pcanvas.width = Math.round(W * dpr)
    this.canvas.height = this.pcanvas.height = Math.round(H * dpr)
    this.page.style.width = `${W}px`
    this.pcanvas.style.width = `${W}px`
    this.pcanvas.style.height = `${H}px`
    this.shovel.setScale(Math.max(0.6, Math.min(0.85, W / 1500)))
    this.shovel.sleeping = false
    while (this.flakes.length < this.flakeTarget()) this.flakes.push(this.newFlake(Math.random() * H))
    this.flakes.length = Math.min(this.flakes.length, this.flakeTarget())
  }

  private scan() {
    this.header = document.querySelector('header')
    this.els = Array.from(
      document.querySelectorAll('main .card, main .btn, main img, main [class*="rounded"], main [class*="border"], main [class*="bg-"]'),
    )
    for (const el of this.els) {
      const info = this.infoFor(el)
      if (info.box) info.visible = 'checkVisibility' in el ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true
    }
  }

  /**
   * Snow only lands on things that read as a solid box: a fill, a visible
   * border or a picture. Never on text, layout wrappers, circles or pills.
   */
  private infoFor(el: Element): Info {
    let info = this.infos.get(el)
    if (!info) {
      let box = false
      let radius = 0
      let pad = 0
      const clips: Element[] = []
      if (!el.matches('input, textarea, select, [contenteditable]') && !el.closest('table, [role="grid"], .ProseMirror')) {
        const cs = getComputedStyle(el)
        radius = parseFloat(cs.borderTopLeftRadius) || 0
        pad = parseFloat(cs.paddingTop) || 0
        const filled = cs.backgroundImage !== 'none' || alphaOf(cs.backgroundColor) > 0.08
        const bordered = parseFloat(cs.borderTopWidth) > 0.5 && alphaOf(cs.borderTopColor) > 0.1
        box = el.tagName === 'IMG' || el.classList.contains('card') || el.classList.contains('btn') || ((filled || bordered) && radius > 0)
        if (box) {
          for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
            const ac = getComputedStyle(a)
            if (ac.overflowX !== 'visible' || ac.overflowY !== 'visible') clips.push(a)
          }
        }
      }
      const g = rng(Math.floor(Math.random() * 1e9))
      info = {
        key: '',
        part: null,
        box,
        visible: true,
        radius,
        pad,
        clips,
        lights: el.classList.contains('card') && g() < 0.4,
        plan: null,
        rope: null,
        seed: 1 + Math.floor(g() * 1e6),
      }
      this.infos.set(el, info)
    }
    return info
  }

  private refresh(info: Info, width: number) {
    const key = String(Math.round(width))
    if (key === info.key) return
    info.key = key
    info.part = newPart(0, 0, width, cardBase(width, Math.min(info.radius, width / 2)), Math.min(16, 5 + width * 0.018), false, info.part ?? undefined)
  }

  /** How a card's string is hung. Every card does it its own way. */
  private cardPlan(info: Info, w: number): Plan {
    const g = rng(info.seed)
    const style = g()
    // Bulbs hang ~14px below the wire, and the wire stretches a little under
    // its own weight: leave that much room above the card's content.
    const sag = Math.max(3, info.pad - 22)
    let plan: Omit<Plan, 'key'>
    if (style < 0.35) {
      // Wrapped round a corner: first hook partway down the side.
      const right = g() < 0.5
      const reach = w * (0.45 + g() * 0.4)
      plan = planString(0, reach, info.seed, 45, 130, 0.2, sag)
      plan.hy[0] = Math.min(18 + g() * 50, Math.max(6, info.pad - 14))
      if (right) {
        plan.hx = plan.hx.map((x) => w - x)
        plan.hx.reverse()
        plan.hy.reverse()
        plan.slack.reverse()
      }
    } else if (style < 0.7) {
      // A run along part of the top.
      const a = 16 + g() * 0.3 * w, b = w - 16 - g() * 0.3 * w
      plan = b - a > 140 ? planString(a, b, info.seed, 50, 150, 0.18, sag) : planString(16, w - 16, info.seed, 50, 150, 0.18, sag)
    } else {
      // Edge to edge, a few long lazy swags.
      plan = planString(10, w - 10, info.seed, 90, 190, 0.22, sag)
    }
    return { key: String(Math.round(w)), ...plan }
  }

  private buildSurfaces() {
    const hr = this.header?.getBoundingClientRect()
    this.bandTop = hr && hr.bottom > 0 ? hr.bottom : 0
    const tab = document.querySelector('nav.fixed')?.getBoundingClientRect()
    this.floor = tab && tab.height > 0 ? tab.top : this.H

    // The page layer is pinned to the document at today's scroll position, so
    // when the browser scrolls ahead of us it carries the snow along exactly.
    const sx = window.scrollX, sy = window.scrollY
    // A scroll nudges the card strings a little — a sway, not a whip.
    this.scrollKick = this.lastScrollY === null ? 0 : Math.max(-40, Math.min(40, sy - this.lastScrollY)) * 0.02
    this.lastScrollY = sy
    const rootBottom = document.getElementById('root')?.getBoundingClientRect().bottom ?? this.H
    this.page.style.transform = `translate(${sx}px, ${sy}px)`
    this.page.style.height = `${Math.max(0, Math.min(this.H, rootBottom))}px`

    const list: Surface[] = []
    const strings: Str[] = []
    for (const el of this.els) {
      if (!el.isConnected) continue
      const info = this.infoFor(el)
      if (!info.box || !info.visible) continue
      const r = el.getBoundingClientRect()
      if (r.width < 60 || r.height < 24 || r.bottom < this.bandTop || r.top > this.floor) continue
      if (info.radius >= Math.min(r.width, r.height) / 2 - 1) continue // circles and pills
      if (el.tagName === 'IMG' && r.width < 100) continue // avatars and icons
      // Only the part of the top edge that isn't clipped away by a parent.
      let left = r.left, right = r.right, hidden = false
      for (const c of info.clips) {
        const cr = c.getBoundingClientRect()
        if (r.top < cr.top - 1 || r.top > cr.bottom - 2) {
          hidden = true
          break
        }
        left = Math.max(left, cr.left)
        right = Math.min(right, cr.right)
      }
      if (hidden || right - left < 60) continue
      this.refresh(info, right - left)
      const p = info.part!
      if (r.top >= this.bandTop && r.top <= this.floor - 4) {
        this.seed(p)
        list.push({ part: p, left, top: r.top })
      }
      if (info.lights && right - left >= 240 && r.height >= 110 && info.pad >= 20 && r.top > this.bandTop - 60 && r.top < this.floor) {
        const w = right - left
        if (info.plan?.key !== String(Math.round(w))) info.plan = this.cardPlan(info, w)
        const hooks: number[] = []
        info.plan.hx.forEach((x, k) => hooks.push(left + x + sx, r.top + 1 + info!.plan!.hy[k] + sy))
        info.rope = this.ropeFor(info.rope, info.plan, hooks, info.seed, PALETTES[info.seed % PALETTES.length])
        strings.push({ rope: info.rope, hooks, y: r.top + 1, clip: true, ox: sx, oy: sy })
      } else if (info.rope) {
        info.rope.live = false
      }
    }

    if (!this.floorPart || this.floorPart.width !== this.W) {
      const n = Math.max(2, Math.floor(this.W / COL) + 1)
      this.floorPart = newPart(0, 0, this.W, new Float32Array(n), 11, true, this.floorPart ?? undefined)
    }
    this.seed(this.floorPart)
    this.floorSurface = { part: this.floorPart, left: 0, top: this.floor }
    list.push(this.floorSurface)
    this.surfaces = list

    // On the calendar the toolbar sits right under the header, so no string there.
    if (hr && hr.bottom > 0 && !location.pathname.startsWith('/events')) {
      // Only as deep as the page's top padding, so titles stay clear.
      const main = document.querySelector('main')
      const room = main ? parseFloat(getComputedStyle(main).paddingTop) || 0 : 0
      const sag = Math.max(3, room - 26)
      const pk = `${this.W}|${sag}`
      if (this.headerPlan?.key !== pk) this.headerPlan = { key: pk, ...planString(-14, this.W + 14, 20261225, 60, 190, 0.2, sag) }
      const y = hr.bottom - 1
      const hooks: number[] = []
      for (const x of this.headerPlan.hx) hooks.push(x, y)
      this.headerRope = this.ropeFor(this.headerRope, this.headerPlan, hooks, 3, PALETTES[0])
      strings.push({ rope: this.headerRope, hooks, y, clip: false, ox: 0, oy: 0 })
    }
    this.strings = strings
  }

  private seed(p: Part) {
    if (p.seeded) return
    // Arrive to a page that has already been snowed on for a while.
    p.seeded = true
    const ph = Math.random() * 10
    for (let i = 0; i < p.h.length; i++) {
      p.h[i] = this.capAt(p, i) * (0.42 + 0.14 * Math.sin(i * 0.11 + ph) + 0.06 * Math.sin(i * 0.37 + ph * 2))
    }
  }

  private capAt(p: Part, i: number) {
    if (Number.isNaN(p.base[i])) return 0
    return Math.max(0, Math.min(p.cap, p.edge[i] * 0.75 + 0.6))
  }

  private terrain(p: Part, i: number) {
    return p.base[i] - p.h[i]
  }

  /** The first snow surface hit by something falling from y0 to y1 at x. */
  private landing(x: number, y0: number, y1: number): Surface | null {
    let best: Surface | null = null, bestY = Infinity
    for (const s of this.surfaces) {
      if (x < s.left || x > s.left + s.part.width) continue
      const p = s.part
      const i = Math.max(0, Math.min(p.h.length - 1, Math.round((x - s.left) / COL)))
      if (Number.isNaN(p.base[i])) continue
      const top = s.top + this.terrain(p, i)
      if (top >= y0 - 1 && top <= y1 && top < bestY) {
        best = s
        bestY = top
      }
    }
    return best
  }

  private deposit(s: Surface, x: number, amt: number) {
    const p = s.part
    const i = Math.round((x - s.left) / COL)
    for (let k = -1; k <= 1; k++) {
      const j = i + k
      if (j < 0 || j >= p.h.length) continue
      p.h[j] = Math.min(this.capAt(p, j), p.h[j] + amt * (k === 0 ? 0.5 : 0.25))
    }
  }

  /** Snow slumps to its angle of repose and trickles off the ends of things. */
  private relax(s: Surface) {
    const { h, base } = s.part
    const R = 1.5
    for (let i = 0; i < h.length - 1; i++) {
      if (Number.isNaN(base[i]) || Number.isNaN(base[i + 1])) continue
      const d = base[i + 1] - h[i + 1] - (base[i] - h[i]) // > 0: column i stands higher
      if (d > R) {
        const m = Math.min(h[i], (d - R) * 0.3)
        h[i] -= m
        h[i + 1] += m
      } else if (d < -R) {
        const m = Math.min(h[i + 1], (-d - R) * 0.3)
        h[i] += m
        h[i + 1] -= m
      }
    }
    for (let i = 0; i < h.length; i++) {
      const over = h[i] - this.capAt(s.part, i)
      if (over <= 0) continue
      h[i] -= over
      if (over > 0.35 && this.clumps.length < 700) {
        const x = s.left + i * COL
        this.clumps.push({ x, y: s.top + base[i] - h[i] - 1, vx: (Math.random() - 0.5) * 20, vy: 0, r: 1.2, amt: over })
      }
    }
  }

  /** Wherever the blade passes through snow, cut it away and throw it. */
  private scrape() {
    const sh = this.shovel
    if (sh.sleeping && !sh.drag) return
    for (const [ux, uy] of BLADE) {
      const [px, py] = sh.world(ux, uy)
      for (const s of this.surfaces) {
        const p = s.part
        if (px < s.left || px > s.left + p.width) continue
        if (py < s.top - p.cap - 2 || py > s.top + p.maxBase + 3) continue
        const i = Math.round((px - s.left) / COL)
        let removed = 0
        for (let j = i - 1; j <= i + 1; j++) {
          if (j < 0 || j >= p.h.length || Number.isNaN(p.base[j])) continue
          const ground = s.top + p.base[j]
          if (py > ground - p.h[j] && py < ground + 3) {
            const nh = Math.max(0, ground - py)
            removed += p.h[j] - nh
            p.h[j] = nh
          }
        }
        if (removed > 0.25) this.fling(px, py, removed)
      }
    }
  }

  private fling(px: number, py: number, amt: number) {
    if (this.clumps.length > 700) return
    const [vx, vy] = this.shovel.pointVel(px, py)
    const n = Math.min(3, Math.ceil(amt / 2))
    for (let k = 0; k < n; k++) {
      const f = 0.55 + Math.random() * 0.55
      this.clumps.push({
        x: px + (Math.random() - 0.5) * 4,
        y: py - 2 - Math.random() * 3,
        vx: vx * f + (Math.random() - 0.5) * 70,
        vy: vy * f - Math.random() * 70,
        r: Math.min(3.2, 1.3 + (amt / n) * 0.45),
        amt: amt / n,
      })
    }
  }

  // ---- light strings ----

  private ropeFor(rope: Rope | null, plan: Plan, hooks: number[], seed: number, palette: number[]): Rope {
    const key = `${plan.key}|${plan.hx.length}`
    // Rebuild on a new plan; re-hang if it was off screen or jumped (a route
    // change), so it doesn't come whipping in from somewhere else.
    if (rope && rope.key === key && rope.live && Math.hypot(rope.x[0] - hooks[0], rope.y[0] - hooks[1]) < 160) return rope

    const spans = plan.slack.length
    const links: number[] = []
    const lens: number[] = []
    for (let s = 0; s < spans; s++) {
      const chord = Math.hypot(hooks[s * 2 + 2] - hooks[s * 2], hooks[s * 2 + 3] - hooks[s * 2 + 1])
      const wire = chord * (1 + plan.slack[s])
      const k = Math.max(2, Math.round(wire / LINK))
      links.push(k)
      lens.push(wire / k)
    }
    const n = links.reduce((a, b) => a + b, 0) + 1
    const r: Rope = {
      key,
      x: new Float32Array(n),
      y: new Float32Array(n),
      px: new Float32Array(n),
      py: new Float32Array(n),
      rest: new Float32Array(n - 1),
      pin: new Int16Array(n).fill(-1),
      bulbs: [],
      palette,
      phase: rng(seed * 3 + 5)() * 40,
      order: Math.floor(rng(seed * 5 + 3)() * SEQUENCE.length),
      seed,
      live: true,
    }
    let i = 0
    for (let s = 0; s < spans; s++) {
      const ax = hooks[s * 2], ay = hooks[s * 2 + 1], bx = hooks[s * 2 + 2], by = hooks[s * 2 + 3]
      const sag = Math.sqrt((3 * ((bx - ax) ** 2 + (by - ay) ** 2) * plan.slack[s]) / 8)
      r.pin[i] = s
      for (let k = 0; k < links[s]; k++, i++) {
        const t = k / links[s]
        r.x[i] = r.px[i] = ax + (bx - ax) * t
        r.y[i] = r.py[i] = ay + (by - ay) * t + sag * Math.sin(Math.PI * t)
        r.rest[i] = lens[s]
      }
    }
    r.pin[n - 1] = spans
    r.x[n - 1] = r.px[n - 1] = hooks[spans * 2]
    r.y[n - 1] = r.py[n - 1] = hooks[spans * 2 + 1]

    // Bulbs every few links of wire, so a long swag carries more of them.
    const g = rng(seed * 7 + 1)
    const shuffled = g() < 0.35
    let c = Math.floor(g() * palette.length)
    const every = BULB_EVERY + (g() < 0.3 ? 1 : 0)
    for (let j = 1; j < n - 1; j++) {
      if (j % every !== 1 || r.pin[j] >= 0) continue
      const slot = shuffled ? Math.floor(g() * palette.length) : c++ % palette.length
      r.bulbs.push({ i: j, slot, tilt: (g() - 0.5) * 0.9, ang: 0, av: 0, flick: 0 })
    }
    return r
  }

  private simRope(s: Str, wind: number) {
    const { rope: r, hooks, ox, oy } = s
    const kick = s.clip ? this.scrollKick : 0
    const n = r.x.length
    const dt = this.dt
    const sh = this.shovel
    const awake = !sh.sleeping || !!sh.drag
    for (let i = 0; i < n; i++) {
      const pin = r.pin[i]
      if (pin >= 0) {
        r.x[i] = r.px[i] = hooks[pin * 2]
        r.y[i] = r.py[i] = hooks[pin * 2 + 1]
        continue
      }
      r.py[i] -= kick
      const vx = (r.x[i] - r.px[i]) * 0.985, vy = (r.y[i] - r.py[i]) * 0.985
      r.px[i] = r.x[i]
      r.py[i] = r.y[i]
      const ax = wind * 2.5 + 30 * Math.sin(this.t * 1.1 + r.x[i] * 0.013 + r.seed)
      r.x[i] += vx + ax * dt * dt
      r.y[i] += vy + 900 * dt * dt
      // The shovel bats the wire along with it.
      if (awake && sh.hit(r.x[i] - ox, r.y[i] - oy, 4)) {
        const [svx, svy] = sh.pointVel(r.x[i] - ox, r.y[i] - oy)
        r.x[i] += svx * dt
        r.y[i] += svy * dt
        r.px[i] = r.x[i] - svx * dt
        r.py[i] = r.y[i] - svy * dt
        if (Math.hypot(svx, svy) > 150) for (const b of r.bulbs) if (Math.abs(b.i - i) <= 3) b.flick = 0.5 + Math.random() * 0.6
      }
    }
    for (let it = 0; it < 8; it++) {
      for (let i = 0; i < n - 1; i++) {
        const dx = r.x[i + 1] - r.x[i], dy = r.y[i + 1] - r.y[i]
        const d = Math.hypot(dx, dy)
        if (d <= r.rest[i]) continue
        const pinA = r.pin[i] >= 0, pinB = r.pin[i + 1] >= 0
        if (pinA && pinB) continue
        const f = (d - r.rest[i]) / d
        const wa = pinA ? 0 : pinB ? 1 : 0.5, wb = pinB ? 0 : pinA ? 1 : 0.5
        r.x[i] += dx * f * wa
        r.y[i] += dy * f * wa
        r.x[i + 1] -= dx * f * wb
        r.y[i + 1] -= dy * f * wb
      }
    }
    // Bulbs hang off the wire on a little spring, so they swing and wobble.
    for (const b of r.bulbs) {
      const i = b.i
      const tx = r.x[i + 1] - r.x[i - 1], ty = r.y[i + 1] - r.y[i - 1]
      const target = Math.atan2(ty, tx) + b.tilt + (r.x[i] - r.px[i]) * 0.06
      b.av += ((target - b.ang) * 140 - b.av * 5) * dt
      b.ang += b.av * dt
      if (b.flick > 0) b.flick -= dt
    }
  }

  private update(dt: number) {
    this.t += dt
    this.dt = Math.max(1 / 240, dt)
    const wind = 10 * Math.sin(this.t * 0.07) + 4 * Math.sin(this.t * 0.23)

    for (const f of this.flakes) {
      const y0 = f.y
      f.y += f.vy * dt
      f.x += (wind + Math.sin(this.t * 0.9 + f.ph) * f.sw) * dt
      if (f.x < -10) f.x += this.W + 20
      else if (f.x > this.W + 10) f.x -= this.W + 20
      const hit = f.y > this.bandTop ? this.landing(f.x, y0, f.y) : null
      if (hit) this.deposit(hit, f.x, f.r * 1.4)
      if (hit || f.y > this.H + 10) Object.assign(f, this.newFlake(-5 - Math.random() * 30))
    }

    const G = 1300
    this.clumps = this.clumps.filter((c) => {
      const y0 = c.y
      c.vy += G * dt
      c.vx *= 1 - 0.8 * dt
      c.x += c.vx * dt
      c.y += c.vy * dt
      if (c.x < -20 || c.x > this.W + 20 || c.y > this.H + 20) return false
      if (c.vy > 0 && c.y > this.bandTop) {
        const hit = this.landing(c.x, y0, c.y)
        if (hit) {
          this.deposit(hit, c.x, c.amt)
          return false
        }
      }
      return true
    })

    if (!this.shovel.placed) this.shovel.place(this.W, this.floor)
    this.shovel.step(dt, this.W, this.floor)
    this.scrape()
    for (const s of this.surfaces) this.relax(s)
    for (const s of this.strings) this.simRope(s, wind)
  }

  // ---- drawing ----

  private drawPile(s: Surface, dark: boolean) {
    const { h, base, width } = s.part
    const n = h.length
    const ctx = this.ctx
    const right = s.left + width
    const xs = (i: number) => Math.min(right, s.left + i * COL)
    const gy = (i: number) => s.top + base[i]

    // Each unbroken run of ground is its own drift.
    let i = 0
    const path = new Path2D()
    const crest = new Path2D() // just the top of the snow, for the outline
    let any = false
    while (i < n) {
      if (Number.isNaN(base[i])) {
        i++
        continue
      }
      let j = i
      let deep = false
      while (j + 1 < n && !Number.isNaN(base[j + 1])) j++
      for (let k = i; k <= j; k++) if (h[k] > 0.3) deep = true
      if (deep) {
        any = true
        path.moveTo(xs(i), gy(i) + 0.5)
        path.lineTo(xs(i), gy(i) - h[i])
        crest.moveTo(xs(i), gy(i) - h[i])
        for (let k = i + 1; k <= j; k++) {
          const xm = (xs(k - 1) + xs(k)) / 2, ym = (gy(k - 1) - h[k - 1] + gy(k) - h[k]) / 2
          path.quadraticCurveTo(xs(k - 1), gy(k - 1) - h[k - 1], xm, ym)
          crest.quadraticCurveTo(xs(k - 1), gy(k - 1) - h[k - 1], xm, ym)
        }
        path.lineTo(xs(j), gy(j) - h[j])
        crest.lineTo(xs(j), gy(j) - h[j])
        for (let k = j; k >= i; k--) path.lineTo(xs(k), gy(k) + 0.5)
        path.closePath()
      }
      i = j + 1
    }
    if (!any) return
    ctx.fillStyle = dark ? '#e9eff8' : '#ffffff'
    ctx.fill(path)
    // Only the crest gets a line: along the bottom it would double the box's
    // own border and read as grime.
    ctx.lineWidth = dark ? 0.8 : 0.7
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.7)' : 'rgba(140,160,192,0.5)'
    ctx.stroke(crest)
  }

  private drawString(r: Rope, dark: boolean) {
    const ctx = this.ctx
    const n = r.x.length

    // Pattern: crossfade between this mode and the last.
    const t = this.t + r.phase
    const slot = Math.floor(t / MODE_LEN) + r.order
    const cur = SEQUENCE[slot % SEQUENCE.length], prev = SEQUENCE[(slot + SEQUENCE.length - 1) % SEQUENCE.length]
    const w = Math.min(1, (t % MODE_LEN) / 1.2)

    // Light first, under the wire: soft pools of colour on the page.
    const levels = r.bulbs.map((b, k) => {
      let l = level(prev, k + r.seed, t) * (1 - w) + level(cur, k + r.seed, t) * w
      if (b.flick > 0 && Math.random() < 0.5) l *= 0.06
      return l
    })
    const stepping = (cur === 2 && w > 0.5) || (prev === 2 && w <= 0.5)
    const pal = r.palette
    const colors = r.bulbs.map((b) => pal[(b.slot + (stepping ? Math.floor(t * 2.2) : 0)) % pal.length])
    ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over'
    r.bulbs.forEach((b, k) => {
      const l = levels[k]
      ctx.globalAlpha = l * (dark ? 0.22 : 0.05)
      ctx.drawImage(this.glows[colors[k]], r.x[b.i] - 46, r.y[b.i] - 30, 92, 92)
    })
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'

    // The wire.
    ctx.beginPath()
    ctx.moveTo(r.x[0], r.y[0])
    for (let i = 1; i < n - 1; i++) ctx.quadraticCurveTo(r.x[i], r.y[i], (r.x[i] + r.x[i + 1]) / 2, (r.y[i] + r.y[i + 1]) / 2)
    ctx.lineTo(r.x[n - 1], r.y[n - 1])
    ctx.lineWidth = 1.5
    ctx.strokeStyle = dark ? '#0c1a10' : 'rgba(26,48,32,0.85)'
    ctx.stroke()

    // The bulbs: socket, glass, a hot core and the halo.
    r.bulbs.forEach((b, k) => {
      const l = levels[k], c = colors[k]
      ctx.save()
      ctx.translate(r.x[b.i], r.y[b.i])
      ctx.rotate(b.ang)
      ctx.fillStyle = '#1f2c23'
      ctx.beginPath()
      ctx.roundRect(-2.8, -0.5, 5.6, 4.6, 1.2)
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(-2.7, 3.6)
      ctx.bezierCurveTo(-4.6, 7.5, -2.6, 12.2, 0, 13.6)
      ctx.bezierCurveTo(2.6, 12.2, 4.6, 7.5, 2.7, 3.6)
      ctx.closePath()
      ctx.fillStyle = this.dims[c]
      ctx.fill()
      ctx.globalAlpha = l
      ctx.fillStyle = LIGHT_COLORS[c]
      ctx.fill()
      ctx.globalAlpha = l * 0.9
      ctx.fillStyle = this.hots[c]
      ctx.beginPath()
      ctx.ellipse(0, 8.6, 1.5, 3, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalAlpha = 0.35 + 0.4 * l
      ctx.fillStyle = '#fff'
      ctx.beginPath()
      ctx.ellipse(-1.5, 6.6, 0.6, 1.6, 0.3, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over'
      ctx.globalAlpha = l * (dark ? 0.9 : 0.35)
      ctx.drawImage(this.glows[c], -16, -7, 32, 32)
      ctx.restore()
    })
  }

  private draw() {
    const fixed = this.ctx, page = this.pctx
    const dark = document.documentElement.classList.contains('dark')
    for (const c of [fixed, page]) {
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
      c.clearRect(0, 0, this.W, this.H)
    }

    // Snow on boxes and the cards' lights go on the page layer, which sits
    // under the sticky header and tab bar. drawPile/drawString paint on
    // this.ctx, so point it at the page layer for them.
    this.ctx = page
    for (const s of this.surfaces) if (s !== this.floorSurface) this.drawPile(s, dark)
    for (const s of this.strings) {
      if (!s.clip) continue
      page.save()
      page.translate(-s.ox, -s.oy)
      this.drawString(s.rope, dark)
      page.restore()
    }
    this.ctx = fixed

    if (this.floorSurface) this.drawPile(this.floorSurface, dark)
    for (const s of this.strings) if (!s.clip) this.drawString(s.rope, dark)

    const img = dark ? this.flakeDark : this.flakeLight
    fixed.globalAlpha = dark ? 0.9 : 1
    for (const f of this.flakes) {
      const s = f.r * 3
      fixed.drawImage(img, f.x - s / 2, f.y - s / 2, s, s)
    }
    for (const c of this.clumps) {
      const s = c.r * 2.6
      fixed.drawImage(img, c.x - s / 2, c.y - s / 2, s, s)
    }
    fixed.globalAlpha = 1

    this.shovel.draw(fixed, dark)
  }

  private frame = (now: number) => {
    const dt = Math.min(1 / 30, Math.max(0, (now - this.last) / 1000))
    this.last = now
    this.resize()
    if (now > this.nextScan) {
      this.scan()
      this.nextScan = now + 700
    }
    this.buildSurfaces()
    this.update(dt)
    this.draw()
    this.raf = requestAnimationFrame(this.frame)
  }
}

// ---- component ------------------------------------------------------------

export default function Christmas() {
  const on = useSnow()
  const ref = useRef<HTMLCanvasElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const pageCanvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!on || !ref.current || !pageRef.current || !pageCanvasRef.current) return
    const w = new Winter(ref.current, pageRef.current, pageCanvasRef.current)
    return () => w.destroy()
  }, [on])

  if (!on) return null
  return (
    <>
      <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-[60] h-full w-full" />
      {createPortal(
        // In the document, not fixed: it scrolls with the page on the
        // compositor, so snow never trails the boxes it sits on. Clipped to the
        // content's height so it can't make the page any longer.
        <div ref={pageRef} aria-hidden className="pointer-events-none absolute left-0 top-0 z-30 overflow-hidden">
          <canvas ref={pageCanvasRef} className="block" />
        </div>,
        document.body,
      )}
    </>
  )
}
