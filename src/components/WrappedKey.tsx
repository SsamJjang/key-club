import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getWrapped, wrappedYear } from '../lib/wrapped'
import { Body, inHull } from './props/body'

/*
 * The Master Lock key in the bottom-left corner. It's a ragdoll like the
 * shovel: grab it and fling it around. A quick tap (no drag) unlocks
 * Wrapped: the key whirls to the middle of the screen, a swirl of Wrapped
 * colours opens behind it, the key turns in the lock and the story fades in.
 *
 * The flight and the swirl are DOM layers animated with transform/opacity
 * only (compositor work, no layout or paint per frame), and they live on
 * document.body so they keep running across the route change.
 */

const SRC = '/wrapped-key.webp'
// Artwork is 420x197: head on the left, blade pointing right.
const IMG_W = 420
const IMG_H = 197
const CX = 156.7 // balance point: the brass head outweighs the blade
const CY = 102.7
const HULL: [number, number][] = [
  [1, 76], [13, 53], [73, 5], [103, 0], [404, 99], [418, 120], [399, 139], [113, 194], [94, 196], [55, 181], [7, 134],
]
const GYR = 112
const TAP_MS = 320
const TAP_PX = 7

const ease = 'cubic-bezier(.65,0,.35,1)'

export default function WrappedKey() {
  const ref = useRef<HTMLCanvasElement>(null)
  const navigate = useNavigate()
  const { profile } = useAuth()
  const profileRef = useRef(profile)
  profileRef.current = profile
  const navRef = useRef(navigate)
  navRef.current = navigate

  useEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')!
    const img = new Image()
    img.src = SRC
    const key = new Body(CX, CY, HULL, GYR)
    let W = 0, H = 0, dpr = 1, floor = 0
    let raf = 0, last = 0, awake = true, hover = false, hoverT = 0, gone = false
    let downAt = 0, downX = 0, downY = 0, moved = false
    let swallowClick = 0, cursor = ''
    let mouse: [number, number] | null = null
    let glint = -1, nextGlint = performance.now() + 2500

    const scaleFor = () => (W < 640 ? 0.21 : 0.26)

    const measure = () => {
      const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight
      const d = Math.min(2, window.devicePixelRatio || 1)
      const tab = document.querySelector('nav.fixed')?.getBoundingClientRect()
      const f = tab && tab.height > 0 ? tab.top : h
      if (w !== W || h !== H || d !== dpr) {
        W = w
        H = h
        dpr = d
        canvas.width = Math.round(W * dpr)
        canvas.height = Math.round(H * dpr)
        canvas.style.width = W + 'px'
        canvas.style.height = H + 'px'
      }
      const fresh = !key.placed
      if (fresh || f !== floor) {
        floor = f
        key.setScale(scaleFor())
        // Lying on the floor in the corner, blade tilted up a touch.
        if (fresh) key.settle(-0.08, W, floor, 'left', 16)
        wake()
      }
    }

    const setCursor = (c: string) => {
      if (c === cursor) return
      cursor = c
      document.documentElement.style.cursor = c
    }

    const hit = (px: number, py: number, pad: number) => {
      if (gone || !key.placed) return false
      const [ux, uy] = key.local(px, py)
      return inHull(HULL, ux, uy, pad / key.S)
    }

    const wake = () => {
      key.sleeping = false
      key.still = 0
      if (!awake) {
        awake = true
        last = performance.now()
        raf = requestAnimationFrame(frame)
      }
    }

    // ---- drawing ----

    const draw = (t: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)
      if (gone || !img.complete || !img.naturalWidth) return
      const dark = document.documentElement.classList.contains('dark')
      const lift = hoverT * 0.06
      ctx.save()
      ctx.translate(key.x, key.y)
      ctx.rotate(key.a)
      ctx.scale(key.S * (1 + lift), key.S * (1 + lift))
      ctx.translate(-CX, -CY)
      ctx.shadowColor = dark ? 'rgba(0,0,0,0.55)' : 'rgba(40,30,10,0.32)'
      ctx.shadowBlur = 14 + hoverT * 10
      ctx.shadowOffsetY = 5 + hoverT * 4
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img, 0, 0, IMG_W, IMG_H)
      ctx.restore()

      // A glint runs along the brass now and then, so people notice it.
      if (glint >= 0) {
        const g = (t - glint) / 700
        if (g >= 1) glint = -1
        else {
          ctx.save()
          ctx.translate(key.x, key.y)
          ctx.rotate(key.a)
          ctx.scale(key.S, key.S)
          ctx.translate(-CX, -CY)
          const gx = -80 + g * (IMG_W + 160)
          const grad = ctx.createLinearGradient(gx - 60, 0, gx + 60, 40)
          grad.addColorStop(0, 'rgba(255,248,220,0)')
          grad.addColorStop(0.5, 'rgba(255,248,220,0.75)')
          grad.addColorStop(1, 'rgba(255,248,220,0)')
          sheen.width = IMG_W
          sheen.height = IMG_H
          const sc = sheen.getContext('2d')!
          sc.clearRect(0, 0, IMG_W, IMG_H)
          sc.drawImage(img, 0, 0)
          sc.globalCompositeOperation = 'source-in'
          sc.fillStyle = grad
          sc.fillRect(0, 0, IMG_W, IMG_H)
          sc.globalCompositeOperation = 'source-over'
          ctx.globalCompositeOperation = 'lighter'
          ctx.globalAlpha = Math.sin(g * Math.PI) * 0.9
          ctx.drawImage(sheen, 0, 0)
          ctx.restore()
        }
      }

      // "Your Wrapped" label on hover.
      if (hoverT > 0.01) {
        const label = `Open your ${wrappedYear()} Wrapped`
        ctx.save()
        ctx.globalAlpha = hoverT
        ctx.font = '700 12.5px Figtree, ui-sans-serif, system-ui, sans-serif'
        const tw = ctx.measureText(label).width
        let top = Infinity, left = Infinity, right = -Infinity
        for (const [ux, uy] of HULL) {
          const [px, py] = key.world(ux, uy)
          top = Math.min(top, py)
          left = Math.min(left, px)
          right = Math.max(right, px)
        }
        const bw = tw + 22, bh = 26
        const bx = Math.max(8, Math.min(W - bw - 8, (left + right) / 2 - bw / 2))
        const by = Math.max(8, top - bh - 10 - hoverT * 4)
        ctx.fillStyle = dark ? '#fff' : '#111'
        ctx.beginPath()
        ctx.roundRect(bx, by, bw, bh, 13)
        ctx.fill()
        ctx.fillStyle = dark ? '#111' : '#fff'
        ctx.textBaseline = 'middle'
        ctx.fillText(label, bx + 11, by + bh / 2 + 0.5)
        ctx.restore()
      }
    }
    const sheen = document.createElement('canvas')

    const frame = (t: number) => {
      const dt = Math.min(1 / 30, Math.max(0, (t - last) / 1000))
      last = t
      if (!gone) key.step(dt, W, floor)
      // Re-check under a still mouse while the key moves, so the label
      // doesn't ride along on a key that fell away from the cursor.
      if (mouse && !key.sleeping && !key.drag) hover = hit(mouse[0], mouse[1], 4)
      const want = hover && !key.drag && key.sleeping ? 1 : 0
      hoverT += (want - hoverT) * Math.min(1, dt * 12)
      if (glint < 0 && t > nextGlint && key.sleeping && !document.hidden) {
        glint = t
        nextGlint = t + 6000 + Math.random() * 5000
      }
      draw(t)
      const busy = !key.sleeping || key.drag || glint >= 0 || Math.abs(hoverT - (hover && key.sleeping ? 1 : 0)) > 0.01
      if (busy) raf = requestAnimationFrame(frame)
      else {
        awake = false
        // Doze until the next glint.
        sleepTimer = window.setTimeout(() => wakeForGlint(), Math.max(50, nextGlint - performance.now()))
      }
    }
    let sleepTimer = 0
    const wakeForGlint = () => {
      if (awake || gone) return
      awake = true
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }

    // ---- the unlock ----

    const unlock = () => {
      const me = profileRef.current
      if (gone || !me) return
      gone = true
      setCursor('')
      draw(performance.now())
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
      const data = getWrapped(me, wrappedYear()).catch(() => null)

      const layer = document.createElement('div')
      layer.className = 'kc-warp'
      const diag = Math.hypot(W, H)
      const mx = W / 2, my = H / 2
      layer.innerHTML = `
        <div class="kc-warp-swirl" style="left:${mx - diag}px;top:${my - diag}px;width:${diag * 2}px;height:${diag * 2}px"></div>
        <div class="kc-warp-hole" style="left:${mx - diag}px;top:${my - diag}px;width:${diag * 2}px;height:${diag * 2}px"></div>
        ${[3, 2, 1, 0].map(i => `<img class="kc-warp-key${i ? ' ghost' : ''}" data-i="${i}" src="${SRC}" alt="" />`).join('')}`
      document.body.appendChild(layer)
      const swirl = layer.querySelector<HTMLElement>('.kc-warp-swirl')!
      const hole = layer.querySelector<HTMLElement>('.kc-warp-hole')!
      const keys = [...layer.querySelectorAll<HTMLImageElement>('.kc-warp-key')]

      // Where the canvas key is now, as a CSS transform (origin at its balance point).
      const at = (x: number, y: number, a: number, s: number) =>
        `translate(${x - CX}px, ${y - CY}px) rotate(${a}rad) scale(${s})`
      const a0 = key.a
      // Spin forwards in whichever direction it was already turning.
      const dir = key.w < -0.5 ? -1 : 1
      const big = Math.min(W, H) / IMG_W * 0.78
      // A gentle arc: overshoot upwards on the way to the middle.
      const bx = (key.x + mx) / 2 + (my - key.y) * 0.18, by = Math.min(key.y, my) - Math.min(W, H) * 0.12

      const flight = reduce
        ? [
            { transform: at(key.x, key.y, a0, key.S), opacity: 1 },
            { transform: at(mx, my, 0, big), opacity: 1 },
          ]
        : [
            { transform: at(key.x, key.y, a0, key.S), offset: 0 },
            { transform: at(bx, by, a0 + dir * Math.PI * 1.3, (key.S + big) * 0.45), offset: 0.45 },
            { transform: at(mx, my, dir * Math.PI * 2 * 1.5, big), offset: 1 },
          ]
      const FLY = reduce ? 300 : 900
      const anims: Animation[] = []
      keys.forEach(el => {
        const i = Number(el.dataset.i)
        el.style.opacity = i ? String(0.34 - i * 0.09) : '1'
        anims.push(el.animate(flight, { duration: FLY, delay: i * 34, easing: ease, fill: 'both' }))
      })
      if (!reduce) {
        swirl.animate(
          [
            { transform: 'scale(0) rotate(-200deg)', opacity: 1 },
            { transform: 'scale(1) rotate(160deg)', opacity: 1 },
          ],
          { duration: 1150, delay: 260, easing: 'cubic-bezier(.55,0,.25,1)', fill: 'forwards' },
        )
      }
      const holeIn = hole.animate(
        [{ transform: 'scale(0)' }, { transform: 'scale(1)' }],
        { duration: reduce ? 250 : 900, delay: reduce ? 0 : 640, easing: 'cubic-bezier(.6,0,.3,1)', fill: 'forwards' },
      )

      // Then the key turns in the lock and slowly swells and fades away,
      // like it's passing through the screen towards you.
      let swelling: () => void = () => {}
      const swell = new Promise<void>(r => (swelling = r))
      const turn = (async () => {
        await anims[anims.length - 1].finished
        // The grow-and-fade starts 35% in; Wrapped comes up under it from there.
        setTimeout(() => swelling(), reduce ? 0 : 1300 * 0.35)
        layer.querySelectorAll('.ghost').forEach(g => g.remove())
        const k = keys[keys.length - 1]
        await k.animate(
          [
            { transform: at(mx, my, 0, big), opacity: 1, offset: 0, easing: ease },
            { transform: at(mx, my, -Math.PI / 2, big * 1.05), opacity: 1, offset: 0.35, easing: 'cubic-bezier(.3,0,.2,1)' },
            { transform: at(mx, my, -Math.PI / 2 - 0.12, big * 2.6), opacity: 0, offset: 1 },
          ],
          { duration: reduce ? 200 : 1300, fill: 'forwards' },
        ).finished
      })()

      void Promise.all([holeIn.finished, swell, data]).then(async () => {
        // The story is built from the warm cache on its first render, so it
        // appears straight away under the black. The black then lifts while
        // the key is still swelling and fading over it.
        navRef.current('/wrapped')
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        swirl.remove()
        await Promise.all([
          hole.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 760, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }).finished,
          turn,
        ])
        layer.remove()
      })
    }

    // ---- input (capture phase, like the shovel) ----

    const onDown = (e: PointerEvent) => {
      if (e.defaultPrevented || key.drag || (e.pointerType === 'mouse' && e.button !== 0)) return
      if (!hit(e.clientX, e.clientY, e.pointerType === 'touch' ? 14 : 4)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      key.grab(e.pointerId, e.clientX, e.clientY)
      downAt = performance.now()
      downX = e.clientX
      downY = e.clientY
      moved = false
      setCursor('grabbing')
      wake()
      // Start building Wrapped now: by the time the finger lifts it's often ready.
      const me = profileRef.current
      if (me) void getWrapped(me, wrappedYear()).catch(() => {})
    }

    const onMove = (e: PointerEvent) => {
      const d = key.drag
      if (d) {
        if (e.pointerId !== d.id) return
        d.tx = Math.max(0, Math.min(W, e.clientX))
        d.ty = Math.max(0, Math.min(floor, e.clientY))
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > TAP_PX) moved = true
        e.preventDefault()
        return
      }
      if (e.pointerType !== 'mouse' || gone) return
      mouse = [e.clientX, e.clientY]
      const over = hit(e.clientX, e.clientY, 4)
      if (over !== hover) {
        hover = over
        wake()
      }
      if (over) setCursor('pointer')
      else if (cursor === 'pointer') setCursor('')
    }

    const onUp = (e: PointerEvent) => {
      if (!key.drag || e.pointerId !== key.drag.id) return
      key.drag = null
      swallowClick = performance.now() + 400
      const tap = !moved && performance.now() - downAt < TAP_MS
      if (tap) {
        // Let go where it was: no fling.
        key.vx = key.vy = key.w = 0
        unlock()
        return
      }
      setCursor(e.pointerType === 'mouse' && hit(e.clientX, e.clientY, 4) ? 'pointer' : '')
    }

    const onClick = (e: MouseEvent) => {
      if (performance.now() < swallowClick) {
        e.preventDefault()
        e.stopImmediatePropagation()
        swallowClick = 0
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0]
      if (t && e.touches.length === 1 && hit(t.clientX, t.clientY, 14)) e.preventDefault()
    }
    const onTouchMove = (e: TouchEvent) => {
      if (key.drag) e.preventDefault()
    }
    const onKeyboard = (e: KeyboardEvent) => {
      // Reachable without a mouse: the hidden button below forwards here.
      if (e.type === 'unlock') unlock()
    }

    const opts = { capture: true }
    const topts = { capture: true, passive: false }
    window.addEventListener('pointerdown', onDown, opts)
    window.addEventListener('pointermove', onMove, opts)
    window.addEventListener('pointerup', onUp, opts)
    window.addEventListener('pointercancel', onUp, opts)
    window.addEventListener('click', onClick, opts)
    window.addEventListener('touchstart', onTouchStart, topts)
    window.addEventListener('touchmove', onTouchMove, topts)
    canvas.addEventListener('unlock', onKeyboard as EventListener)
    window.addEventListener('resize', measure)
    const ro = new ResizeObserver(measure)
    ro.observe(document.documentElement)
    img.onload = () => wake()
    measure()
    last = performance.now()
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(sleepTimer)
      window.removeEventListener('pointerdown', onDown, opts)
      window.removeEventListener('pointermove', onMove, opts)
      window.removeEventListener('pointerup', onUp, opts)
      window.removeEventListener('pointercancel', onUp, opts)
      window.removeEventListener('click', onClick, opts)
      window.removeEventListener('touchstart', onTouchStart, topts)
      window.removeEventListener('touchmove', onTouchMove, topts)
      canvas.removeEventListener('unlock', onKeyboard as EventListener)
      window.removeEventListener('resize', measure)
      ro.disconnect()
      if (cursor) document.documentElement.style.cursor = ''
    }
  }, [])

  return (
    <>
      <canvas ref={ref} className="kc-key-canvas" aria-hidden="true" />
      <button
        type="button"
        className="sr-only"
        onClick={() => ref.current?.dispatchEvent(new Event('unlock'))}
      >
        Open your Wrapped
      </button>
    </>
  )
}
