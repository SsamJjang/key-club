import { useEffect, useRef, useSyncExternalStore } from 'react'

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
const LIGHT_COLORS = ['#ff4d4d', '#ffd23f', '#35d07f', '#4ea8ff', '#ff8f3d']

type Pile = { h: Float32Array; lights: boolean; seed: number; seeded: boolean }
type Surface = { pile: Pile; left: number; top: number; width: number; cap: number; taper: boolean }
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

class Winter {
  private ctx: CanvasRenderingContext2D
  private W = 0
  private H = 0
  private dpr = 1
  private t = 0
  private last = 0
  private raf = 0
  private flakes: Flake[] = []
  private clumps: Clump[] = []
  private piles = new WeakMap<Element, Pile>()
  private floorPile: Pile = { h: new Float32Array(0), lights: false, seed: 0, seeded: false }
  private cardCount = 0
  private els: Element[] = []
  private nextScan = 0
  private surfaces: Surface[] = []
  private shovel = new Shovel()
  private bandTop = 0
  private floor = 0
  private header: Element | null = null
  private cursor = ''
  private swallowClickUntil = 0
  private flakeDark = sprite(24, radial([[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,0.9)'], [1, 'rgba(255,255,255,0)']]))
  private flakeLight = sprite(24, radial([[0, 'rgba(196,210,230,1)'], [0.45, 'rgba(178,195,222,0.85)'], [1, 'rgba(178,195,222,0)']]))
  private glows = LIGHT_COLORS.map((c) => sprite(48, radial([[0, c], [0.25, c + 'aa'], [1, c + '00']])))

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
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
    this.canvas.width = Math.round(W * dpr)
    this.canvas.height = Math.round(H * dpr)
    this.shovel.setScale(Math.max(0.6, Math.min(0.85, W / 1500)))
    this.shovel.sleeping = false
    while (this.flakes.length < this.flakeTarget()) this.flakes.push(this.newFlake(Math.random() * H))
    this.flakes.length = Math.min(this.flakes.length, this.flakeTarget())
  }

  private scan() {
    this.header = document.querySelector('header')
    const els: Element[] = []
    document.querySelectorAll('main .card, main .display, footer').forEach((el) => {
      if (el.classList.contains('display') && el.closest('.card')) return
      els.push(el)
    })
    this.els = els
  }

  private pileFor(el: Element, isCard: boolean): Pile {
    let p = this.piles.get(el)
    if (!p) {
      p = { h: new Float32Array(0), lights: isCard && this.cardCount++ % 3 === 0, seed: Math.floor(Math.random() * 5), seeded: false }
      this.piles.set(el, p)
    }
    return p
  }

  private fit(s: Surface) {
    const n = Math.max(2, Math.floor(s.width / COL) + 1)
    const p = s.pile
    if (p.h.length !== n) {
      const old = p.h
      const h = new Float32Array(n)
      if (old.length > 1) for (let i = 0; i < n; i++) h[i] = old[Math.round((i / (n - 1)) * (old.length - 1))]
      p.h = h
    }
    if (!p.seeded) {
      // Arrive to a page that has already been snowed on for a while.
      p.seeded = true
      const ph = Math.random() * 10
      for (let i = 0; i < n; i++) p.h[i] = this.capAt(s, i) * (0.42 + 0.14 * Math.sin(i * 0.11 + ph) + 0.06 * Math.sin(i * 0.37 + ph * 2))
    }
  }

  private capAt(s: Surface, i: number) {
    if (!s.taper) return s.cap
    const n = s.pile.h.length
    const d = Math.min(i, n - 1 - i) * COL
    return Math.max(0, Math.min(s.cap, d * 0.75 + 0.5))
  }

  private buildSurfaces() {
    const hr = this.header?.getBoundingClientRect()
    this.bandTop = hr && hr.bottom > 0 ? hr.bottom : 0
    const tab = document.querySelector('nav.fixed')?.getBoundingClientRect()
    this.floor = tab && tab.height > 0 ? tab.top : this.H

    const list: Surface[] = []
    for (const el of this.els) {
      if (!el.isConnected) continue
      const r = el.getBoundingClientRect()
      if (r.width < 40 || r.top < this.bandTop || r.top > this.floor - 4) continue
      const isCard = el.classList.contains('card')
      const isText = el.classList.contains('display')
      const cap = isText ? 7 : Math.min(16, 5 + r.width * 0.018)
      const s: Surface = { pile: this.pileFor(el, isCard), left: r.left, top: r.top, width: r.width, cap, taper: true }
      this.fit(s)
      list.push(s)
    }
    const floor: Surface = { pile: this.floorPile, left: 0, top: this.floor, width: this.W, cap: 11, taper: false }
    this.fit(floor)
    list.push(floor)
    this.surfaces = list
  }

  /** The first snow surface hit by something falling from y0 to y1 at x. */
  private landing(x: number, y0: number, y1: number): [Surface, number] | null {
    let best: Surface | null = null, bestY = Infinity
    for (const s of this.surfaces) {
      if (x < s.left || x > s.left + s.width) continue
      const h = s.pile.h
      const i = Math.max(0, Math.min(h.length - 1, Math.round((x - s.left) / COL)))
      const top = s.top - h[i]
      if (top >= y0 - 1 && top <= y1 && top < bestY) {
        best = s
        bestY = top
      }
    }
    return best ? [best, bestY] : null
  }

  private deposit(s: Surface, x: number, amt: number) {
    const h = s.pile.h
    const i = Math.round((x - s.left) / COL)
    for (let k = -1; k <= 1; k++) {
      const j = i + k
      if (j < 0 || j >= h.length) continue
      h[j] = Math.min(this.capAt(s, j), h[j] + amt * (k === 0 ? 0.5 : 0.25))
    }
  }

  private relax(s: Surface) {
    const h = s.pile.h
    for (let i = 0; i < h.length - 1; i++) {
      const d = h[i] - h[i + 1]
      if (d > 1.5) {
        const m = (d - 1.5) * 0.3
        h[i] -= m
        h[i + 1] += m
      } else if (d < -1.5) {
        const m = (-d - 1.5) * 0.3
        h[i] += m
        h[i + 1] -= m
      }
    }
    for (let i = 0; i < h.length; i++) h[i] = Math.min(h[i], this.capAt(s, i))
  }

  /** Wherever the blade passes through snow, cut it away and throw it. */
  private scrape() {
    const sh = this.shovel
    if (sh.sleeping && !sh.drag) return
    for (const [ux, uy] of BLADE) {
      const [px, py] = sh.world(ux, uy)
      for (const s of this.surfaces) {
        if (px < s.left || px > s.left + s.width) continue
        if (py < s.top - s.cap - 2 || py > s.top + 3) continue
        const h = s.pile.h
        const i = Math.round((px - s.left) / COL)
        let removed = 0
        for (let j = i - 1; j <= i + 1; j++) {
          if (j < 0 || j >= h.length) continue
          if (py > s.top - h[j]) {
            const nh = Math.max(0, s.top - py)
            removed += h[j] - nh
            h[j] = nh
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

  private update(dt: number) {
    this.t += dt
    const wind = 10 * Math.sin(this.t * 0.07) + 4 * Math.sin(this.t * 0.23)

    for (const f of this.flakes) {
      const y0 = f.y
      f.y += f.vy * dt
      f.x += (wind + Math.sin(this.t * 0.9 + f.ph) * f.sw) * dt
      if (f.x < -10) f.x += this.W + 20
      else if (f.x > this.W + 10) f.x -= this.W + 20
      const hit = f.y > this.bandTop ? this.landing(f.x, y0, f.y) : null
      if (hit) this.deposit(hit[0], f.x, f.r * 1.4)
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
          this.deposit(hit[0], c.x, c.amt)
          return false
        }
      }
      return true
    })

    if (!this.shovel.placed) this.shovel.place(this.W, this.floor)
    this.shovel.step(dt, this.W, this.floor)
    this.scrape()
    for (const s of this.surfaces) this.relax(s)
  }

  // ---- drawing ----

  private drawPile(s: Surface, dark: boolean) {
    const h = s.pile.h, n = h.length
    let any = false
    for (let i = 0; i < n; i++) if (h[i] > 0.3) { any = true; break }
    if (!any) return
    const ctx = this.ctx
    const right = s.left + s.width
    const xs = (i: number) => Math.min(right, s.left + i * COL)
    const trace = (dy: number) => {
      ctx.beginPath()
      ctx.moveTo(s.left, s.top + 0.5 + dy)
      ctx.lineTo(s.left, s.top - h[0] + dy)
      for (let i = 1; i < n; i++) {
        const xm = (xs(i - 1) + xs(i)) / 2, ym = (s.top - h[i - 1] + s.top - h[i]) / 2
        ctx.quadraticCurveTo(xs(i - 1), s.top - h[i - 1] + dy, xm, ym + dy)
      }
      ctx.lineTo(right, s.top - h[n - 1] + dy)
      ctx.lineTo(right, s.top + 0.5 + dy)
      ctx.closePath()
    }
    if (!dark) {
      trace(1.4)
      ctx.fillStyle = 'rgba(15,35,64,0.10)'
      ctx.fill()
    }
    trace(0)
    ctx.fillStyle = dark ? '#e9eff8' : '#ffffff'
    ctx.fill()
    ctx.lineWidth = 0.8
    ctx.strokeStyle = dark ? 'rgba(255,255,255,0.7)' : 'rgba(110,130,165,0.38)'
    ctx.stroke()
  }

  private drawLights(x0: number, x1: number, y: number, sag: number, seed: number, dark: boolean) {
    const ctx = this.ctx
    const n = Math.max(1, Math.round((x1 - x0) / 46))
    const sp = (x1 - x0) / n
    ctx.beginPath()
    ctx.moveTo(x0, y)
    for (let k = 0; k < n; k++) ctx.quadraticCurveTo(x0 + sp * (k + 0.5), y + sag * 2, x0 + sp * (k + 1), y)
    ctx.lineWidth = 1.3
    ctx.strokeStyle = dark ? 'rgba(10,22,14,0.95)' : 'rgba(22,40,28,0.75)'
    ctx.stroke()
    for (let k = 0; k < n; k++) {
      const ci = (k + seed) % LIGHT_COLORS.length
      const bx = x0 + sp * (k + 0.5), by = y + sag
      const tw = 0.62 + 0.38 * Math.sin(this.t * 1.5 + k * 1.9 + seed)
      const tilt = (k % 2 ? 0.28 : -0.28) + 0.05 * Math.sin(this.t + k)
      ctx.save()
      ctx.translate(bx, by)
      ctx.rotate(tilt)
      ctx.globalAlpha = tw * (dark ? 0.85 : 0.5)
      if (dark) ctx.globalCompositeOperation = 'lighter'
      ctx.drawImage(this.glows[ci], -15, -9, 30, 30)
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.fillStyle = '#2d3530'
      ctx.fillRect(-1.7, -1, 3.4, 3.2)
      ctx.globalAlpha = 0.55 + 0.45 * tw
      ctx.fillStyle = LIGHT_COLORS[ci]
      ctx.beginPath()
      ctx.ellipse(0, 6.2, 2.7, 4.4, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalAlpha = 0.7 * tw
      ctx.fillStyle = '#fff'
      ctx.beginPath()
      ctx.arc(-0.8, 4.8, 0.9, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }
  }

  private draw() {
    const ctx = this.ctx
    const dark = document.documentElement.classList.contains('dark')
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.W, this.H)

    // Page-attached snow and lights stay below the sticky header.
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, this.bandTop, this.W, this.H - this.bandTop)
    ctx.clip()
    for (const s of this.surfaces) {
      if (s.pile.lights && s.width >= 220) this.drawLights(s.left + 22, s.left + s.width - 22, s.top + 1, 8, s.pile.seed, dark)
    }
    for (const s of this.surfaces) this.drawPile(s, dark)
    ctx.restore()

    const hr = this.header?.getBoundingClientRect()
    if (hr && hr.bottom > 0) this.drawLights(-12, this.W + 12, hr.bottom - 1, 8, 0, dark)

    const img = dark ? this.flakeDark : this.flakeLight
    ctx.globalAlpha = dark ? 0.9 : 1
    for (const f of this.flakes) {
      const s = f.r * 3
      ctx.drawImage(img, f.x - s / 2, f.y - s / 2, s, s)
    }
    for (const c of this.clumps) {
      const s = c.r * 2.6
      ctx.drawImage(img, c.x - s / 2, c.y - s / 2, s, s)
    }
    ctx.globalAlpha = 1

    this.shovel.draw(ctx, dark)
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

  useEffect(() => {
    if (!on || !ref.current) return
    const w = new Winter(ref.current)
    return () => w.destroy()
  }, [on])

  if (!on) return null
  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-[60] h-full w-full" />
}
