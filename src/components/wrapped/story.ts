import type { Person, TopEvent, WrappedData } from '../../lib/wrapped'

/**
 * The Wrapped story player. Cards are plain HTML built from the member's
 * numbers (every value goes through esc), then driven imperatively: one rAF
 * loop fills the progress bars and moves on, taps go back/forward, holding
 * pauses. Cards with nothing to say are skipped rather than shown empty.
 */

const CLUB = 'GCS Key Club'
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const COVERS = ['var(--green)', 'var(--pink)', 'var(--sky)', 'var(--yellow)', 'var(--violet)']

const esc = (s: unknown) =>
  String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const initials = (n: string) => n.trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase()
const pic = (p: Person) => (p.avatar_url ? `<img src="${esc(p.avatar_url)}" alt="">` : esc(initials(p.full_name)))
const num = (n: number) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(1))
const plural = (n: number, w: string) => `${num(n)} ${w}${n === 1 ? '' : 's'}`

// The top-event quip has to work for any event, so it keys off the count.
function topLine(e: TopEvent) {
  if (e.times >= 3) return `${e.times} times at ${esc(e.title)}. At this point, you should be running it.`
  if (e.times === 2) return `${esc(e.title)}, twice. Once wasn't enough, huh?`
  return `One of everything. A true sampler.`
}

// The last card: everything at a glance. Each piece only if there's data for it.
function summaryLists(W: WrappedData) {
  const SHORT = MONTHS.map(m => m.slice(0, 3))
  const busiest = W.months
    .map((h, i) => ({ h, i }))
    .filter(m => m.h > 0)
    .sort((a, b) => b.h - a.h)
    .slice(0, 3)
  const lists: string[] = []
  if (W.topEvents.length) lists.push(`<div>
          <h4>Top events</h4>
          <ol>${W.topEvents.slice(0, 3).map((e, k) => `<li><span>${k + 1}</span>${esc(e.title)}</li>`).join('')}</ol>
        </div>`)
  if (busiest.length) lists.push(`<div>
          <h4>Busiest months</h4>
          <ol>${busiest.map((m, k) => `<li><span>${k + 1}</span>${SHORT[m.i]} · ${num(m.h)}h</li>`).join('')}</ol>
        </div>`)
  return lists.length ? `<div class="cols${lists.length > 1 ? ' two' : ''}">${lists.join('')}</div>` : ''
}

/** Hours by month, the busiest one in solid black. */
function summaryChart(W: WrappedData) {
  const top = Math.max(...W.months)
  if (!(top > 0)) return ''
  return `<div class="spark" aria-hidden="true">
          <h4>Your year</h4>
          <div class="spark-bars">${W.months
            .map((h, i) => `<div><i class="${h === top ? 'peak' : ''}" style="--h:${Math.max(4, (h / top) * 100)}%"></i><span>${MONTHS[i][0]}</span></div>`)
            .join('')}</div>
        </div>`
}

function summaryStats(W: WrappedData): [string, string, boolean][] {
  const out: [string, string, boolean][] = [
    ['Hours served', num(W.hours), false],
    ['Events', num(W.eventsServed), false],
  ]
  if (W.percentile != null && W.percentile >= 50) out.push(['Club rank', `Top ${Math.max(1, 100 - W.percentile)}%`, false])
  else out.push(['Signed up', num(W.signedUp), false])
  if (W.buddy) out.push(['Service buddy', esc(W.buddy.full_name.split(/\s+/)[0]), true])
  if (W.serviceTime) out.push(['Service time', esc(W.serviceTime.name.join(' ').replace(/\.$/, '')), true])
  out.push(['Club total', `${num(W.chapterHours)}h`, false])
  return out
}

function cards(W: WrappedData): string[] {
  const out: string[] = []

  out.push(`
    <section class="slide s-intro" data-dur="5200" data-glow="#1ed760">
      <div class="shape blob"></div>
      <div class="shape ring"></div>
      <div class="stack" aria-hidden="true">
        ${[3, 2, 1, 0].map(n => `<span style="--n:${n}">${W.year}</span>`).join('')}
      </div>
      <p class="k h1 rise" style="--d:.9s">It's chill<br>time baby</p>
      <p class="p soft rise" style="--d:1.2s; margin-top:14px">Your Key Club Wrapped of ${W.year}</p>
    </section>`)

  if (W.hours > 0) {
    const beat = W.percentile != null && W.percentile >= 50
    out.push(`
    <section class="slide s-hours" data-dur="6500" data-glow="#1ed760" data-ink>
      <div class="shape sq"></div>
      <div class="shape sq2"></div>
      <p class="p rise" style="--d:.2s; position:relative">You volunteered</p>
      <div class="huge rise" style="--d:.45s; margin-top:auto; position:relative" data-count="${W.hours}">0</div>
      <p class="k h2 rise" style="--d:.6s; position:relative">hours this year.</p>
      ${beat ? `<div style="position:relative; margin-top:28px">
        <p class="p rise" style="--d:1.1s">More than ${W.percentile}% of the club. Holy cow!</p>
        <div class="meter rise" style="--d:1.2s"><i style="--w:${W.percentile}%"></i></div>
      </div>` : ''}
    </section>`)
  }

  if (W.signedUp > 0) {
    const missed = W.signedUp - W.attended
    out.push(`
    <section class="slide s-events" data-dur="6500" data-glow="#f037a5">
      <p class="k h2 rise" style="--d:.15s">You signed up for <span data-count="${W.signedUp}">0</span> ${W.signedUp === 1 ? 'event' : 'events'}.</p>
      <div class="tickets">
        ${W.tickets.map((t, k) => `<div class="ticket" style="--d:${0.6 + k * 0.15}s"><small>${esc(t.date)}</small>${esc(t.title)}</div>`).join('')}
      </div>
      <p class="k h2 rise" style="--d:1.6s; margin-top:auto">You showed up to <span style="color:var(--lime)">${W.attended}</span>.</p>
      <p class="p soft rise" style="--d:1.9s; margin-top:12px">${missed > 0 ? `The other ${missed}? Let's not talk about it.` : 'Every single one. Who raised you?'}</p>
    </section>`)
  }

  if (W.topEvents.length) {
    out.push(`
    <section class="slide s-top" data-dur="8000" data-glow="#ff6437">
      <p class="h2 rise" style="--d:.1s">Your top events</p>
      <ol class="list">
        ${W.topEvents.map((e, k) => `
        <li class="slideL" style="--d:${0.35 + k * 0.15}s"><span class="n">${k + 1}</span>
          <span class="cover" style="background:${COVERS[k % COVERS.length]}">${e.cover_url ? `<img src="${esc(e.cover_url)}" alt="">` : esc(e.title[0] ?? '')}</span>
          <div><b>${esc(e.title)}</b><span>${plural(e.times, 'time')} · ${num(e.hours)} hrs</span></div></li>`).join('')}
      </ol>
      <p class="p soft rise" style="--d:1.4s; margin-top:auto">${topLine(W.topEvents[0])}</p>
    </section>`)
  }

  if (W.buddy) {
    const b = W.buddy
    out.push(`
    <section class="slide s-buddy" data-dur="6500" data-glow="#2d46b9">
      <p class="p rise" style="--d:.1s">Your #1 service buddy</p>
      <div class="avatar-wrap pop" style="--d:.35s">
        <div class="halo"></div>
        <div class="avatar">${pic(b)}</div>
        <div class="star"></div>
      </div>
      <p class="buddy-name rise" style="--d:.7s">${esc(b.full_name)}</p>
      <p class="p soft rise" style="--d:1s; margin-top:14px">${plural(b.events, 'event')} together.${b.hours > 0 ? ` ${plural(b.hours, 'hour')}.` : ''}<br>Y'all are colleagues ATP.</p>
    </section>`)
  }

  const top = Math.max(...W.months)
  if (top > 0) {
    const peak = W.months.indexOf(top)
    out.push(`
    <section class="slide s-month" data-dur="6500" data-glow="#ffd23f" data-ink>
      <p class="p rise" style="--d:.1s">Your busiest month was</p>
      <p class="k h1 rise" style="--d:.3s; font-size:72px; margin-top:6px">${MONTHS[peak]}.</p>
      <p class="p rise" style="--d:.7s; margin-top:10px">${plural(top, 'hour')}. That's crazy.</p>
      <div class="chart">
        ${W.months.map((v, k) => `<div class="col${k === peak ? ' peak' : ''}"><i style="--h:${(v / top) * 100}%; --d:${0.5 + k * 0.06}s"></i><span>${MONTHS[k][0]}</span></div>`).join('')}
      </div>
    </section>`)
  }

  if (W.serviceTime) {
    const st = W.serviceTime
    out.push(`
    <section class="slide s-persona" data-dur="8000" data-glow="#ff6437" data-ink>
      <div class="shape sunrise"></div>
      <span class="clock pop" style="--d:1.4s">${esc(st.clock)}</span>
      <p class="p rise" style="--d:.1s; position:relative">Your service time is</p>
      <p class="persona-name rise" style="--d:.3s">${st.name.map(esc).join('<br>')}</p>
      <p class="p rise" style="--d:.9s; position:relative; margin-top:22px; max-width:300px">${st.times} ${st.times === 1 ? 'time' : 'times'}. You do love ${esc(st.loves)}, do you.</p>
      <p class="rare rise" style="--d:1.4s"><b>${st.share}%</b>of the club got this one.</p>
    </section>`)
  }

  out.push(`
    <section class="slide s-chapter" data-dur="7000" data-glow="#9bf0e1" data-ink>
      <p class="p rise" style="--d:.1s">What about your mates?</p>
      <p class="k h2 rise" style="--d:.35s; margin-top:10px">Together, ${CLUB} volunteered</p>
      <div class="huge rise" style="--d:.6s; font-size:104px; margin-top:8px" data-count="${W.chapterHours}">0</div>
      <p class="k h2 rise" style="--d:.75s">hours</p>
      <p class="p rise" style="--d:1.2s; margin-top:16px">That's ${plural(Math.round(W.chapterHours / 24), 'day')}. Back to back.<br>See the pink? That's you!</p>
      <div class="dots">
        ${Array.from({ length: 98 }, (_, k) => `<i${k === 61 ? ' class="you"' : ''} style="--d:${(1.3 + Math.random() * 0.9).toFixed(2)}s"></i>`).join('')}
      </div>
    </section>`)

  out.push(`
    <section class="slide s-sum" data-dur="0" data-glow="#1ed760">
      <div class="share pop" style="--d:.1s">
        <span class="bgshape b1"></span>
        <span class="bgshape b2"></span>
        <div class="share-top">
          <div class="pic">${pic(W.me)}</div>
          <div class="who">${esc(W.me.full_name)}<small>Member since ${W.me.member_since}</small></div>
        </div>
        ${summaryLists(W)}
        <div class="stats">
          ${summaryStats(W).map(([h, v, txt]) => `<div><h4>${h}</h4><b${txt ? ' class="txt"' : ''}>${v}</b></div>`).join('')}
        </div>
        ${summaryChart(W)}
        <div class="share-foot"><span class="mark"></span>${CLUB}<em>Wrapped ${W.year}</em></div>
      </div>
      <div class="actions rise" style="--d:.6s">
        <button class="btn" data-act="share">Share</button>
        <button class="btn ghost" data-act="replay">Replay</button>
      </div>
    </section>`)

  return out
}

// Marker scribbles, placed per slide where they stay clear of the words.
// The dense slides (top events, the final card) get none.
const STAR = 'M80 12l16 44 46 2-36 28 13 46-39-27-39 27 13-46-36-28 46-2z'
const LOOP = 'M20 90c10-50 90-70 110-30s-40 80-80 60S30 40 90 30s60 40 40 70'
const WAVE = 'M10 80c15-30 30 30 45 0s30 30 45 0 30 30 45 0'
const BURST = 'M80 10v40M80 110v40M10 80h40M110 80h40M30 30l28 28M102 102l28 28M130 30l-28 28M58 102l-28 28'
const DOODLES: Record<string, [string, string]> = {
  's-intro': [STAR, 'right:-20px; top:96px; transform:rotate(12deg)'],
  's-hours': [LOOP, 'right:-30px; bottom:120px; transform:rotate(-8deg)'],
  's-events': [WAVE, 'left:-14px; bottom:60px; transform:rotate(-6deg)'],
  's-buddy': [BURST, 'left:-34px; top:110px; transform:scale(.7) rotate(10deg)'],
  's-month': [WAVE, 'left:-20px; top:52%; transform:scale(.8) rotate(-4deg)'],
  's-persona': [STAR, 'right:-34px; bottom:90px; transform:scale(.8) rotate(-14deg)'],
  's-chapter': [BURST, 'right:-40px; top:150px; transform:scale(.6)'],
}

const PAUSE = '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/>'
const PLAY = '<path d="M8 5v14l11-7z"/>'

/** Builds the story inside `root` and starts it. Returns a cleanup. */
export function mountStory(root: HTMLElement, W: WrappedData, onClose: () => void, start = 0, onSlide?: (n: number) => void): () => void {
  root.innerHTML = `
    <div class="stage">
      <div class="phone">
        <div class="bars"></div>
        <div class="top">
          <div class="brand"><span class="mark"></span>Wrapped ${W.year}</div>
          <div class="ctrls">
            <button class="ctrl" data-act="pause" aria-label="Pause"><svg viewBox="0 0 24 24">${PAUSE}</svg></button>
            <button class="ctrl" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z" transform="translate(1.4 0)"/></svg></button>
          </div>
        </div>
        ${cards(W).join('')}
        <div class="tap prev"></div>
        <div class="tap next"></div>
        <div class="paused-hint"><i><svg viewBox="0 0 24 24">${PLAY}</svg></i></div>
        <div class="toast">Link copied</div>
      </div>
    </div>`

  const $ = <T extends Element>(sel: string) => root.querySelector<T>(sel)!
  const phone = $<HTMLElement>('.phone')
  const pauseIco = $<SVGElement>('[data-act="pause"] svg')
  const slides = [...root.querySelectorAll<HTMLElement>('.slide')]
  // Grain on every slide (and the final card), plus one hand-drawn doodle each.
  slides.forEach(sl => {
    const kind = [...sl.classList].find(c => c in DOODLES)
    const doodle = kind ? DOODLES[kind] : null
    sl.insertAdjacentHTML('afterbegin', '<i class="grain"></i>' + (doodle ? `<svg class="doodle" style="${doodle[1]}" viewBox="0 0 160 160" aria-hidden="true"><path d="${doodle[0]}"/></svg>` : ''))
  })
  const share = root.querySelector<HTMLElement>('.share')
  share?.insertAdjacentHTML('afterbegin', '<i class="grain"></i>')
  // On a short screen the "Your year" chart is the first thing to go, so the
  // stats never get cut off.
  const fit = () => {
    if (!share) return
    share.classList.remove('tight')
    if (share.scrollHeight > share.clientHeight + 1) share.classList.add('tight')
  }
  window.addEventListener('resize', fit)
  const barsEl = $<HTMLElement>('.bars')
  barsEl.innerHTML = slides.map(() => '<div class="bar"><i></i></div>').join('')
  const fills = [...barsEl.querySelectorAll<HTMLElement>('i')]

  let cur = -1, elapsed = 0, paused = false, last = performance.now(), raf = 0, alive = true
  const timers: number[] = []

  function countUp(el: HTMLElement) {
    const target = Number(el.dataset.count)
    const delay = parseFloat(getComputedStyle(el).getPropertyValue('--d')) * 1000 || 300
    const dec = !Number.isInteger(target)
    const fmt = (n: number) => (dec ? n.toFixed(1) : Math.round(n).toLocaleString('en-US'))
    el.textContent = fmt(0)
    timers.push(window.setTimeout(() => {
      const t0 = performance.now(), dur = 1400
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / dur)
        el.textContent = fmt(target * (1 - Math.pow(1 - p, 3)))
        if (alive && p < 1 && slides[cur].contains(el)) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    }, delay))
  }

  function setPaused(p: boolean) {
    paused = p
    phone.classList.toggle('paused', p && Number(slides[cur].dataset.dur) > 0)
    pauseIco.innerHTML = p ? PLAY : PAUSE
  }

  function go(n: number) {
    n = Math.max(0, Math.min(slides.length - 1, n))
    timers.splice(0).forEach(clearTimeout)
    slides.forEach(s => s.classList.remove('active'))
    const s = slides[n]
    void s.offsetWidth // restart transitions on re-entry
    s.classList.add('active')
    if (s.contains(share)) requestAnimationFrame(fit)
    cur = n
    onSlide?.(n)
    elapsed = 0
    fills.forEach((f, k) => (f.style.width = k < n ? '100%' : '0%'))
    phone.classList.toggle('ink', 'ink' in s.dataset)
    phone.classList.toggle('end', n === slides.length - 1)
    root.style.setProperty('--glow', s.dataset.glow || '#1ed760')
    s.querySelectorAll<HTMLElement>('[data-count]').forEach(countUp)
    setPaused(false)
  }

  function tick(now: number) {
    const dt = now - last
    last = now
    const dur = Number(slides[cur].dataset.dur)
    if (dur > 0 && !paused) {
      elapsed += dt
      fills[cur].style.width = Math.min(100, (elapsed / dur) * 100) + '%'
      if (elapsed >= dur) go(cur + 1)
    } else if (dur === 0) {
      fills[cur].style.width = '100%'
    }
    raf = requestAnimationFrame(tick)
  }

  // Tap = move, hold = pause (resumes on release).
  function bindTap(el: HTMLElement, dir: number) {
    let down = false, held = false, holdTimer = 0
    el.addEventListener('pointerdown', () => {
      down = true
      held = false
      holdTimer = window.setTimeout(() => { held = true; setPaused(true) }, 220)
    })
    el.addEventListener('pointerup', () => {
      clearTimeout(holdTimer)
      if (!down) return
      down = false
      if (held) setPaused(false)
      else go(cur + dir)
    })
    el.addEventListener('pointerleave', () => {
      clearTimeout(holdTimer)
      if (held) { held = false; down = false; setPaused(false) }
    })
  }
  bindTap($('.tap.prev'), -1)
  bindTap($('.tap.next'), 1)

  const toast = $<HTMLElement>('.toast')
  root.addEventListener('click', async e => {
    const act = (e.target as Element).closest<HTMLElement>('[data-act]')?.dataset.act
    if (act === 'pause') setPaused(!paused)
    else if (act === 'close') onClose()
    else if (act === 'replay') go(0)
    else if (act === 'share') {
      const url = location.origin + '/wrapped'
      const data = { title: `My Key Club Wrapped ${W.year}`, text: `${num(W.hours)} hours of service this year.`, url }
      try {
        if (navigator.share) { await navigator.share(data); return }
        await navigator.clipboard.writeText(url)
      } catch { return }
      toast.classList.add('on')
      setTimeout(() => toast.classList.remove('on'), 1600)
    }
  })

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') go(cur + 1)
    else if (e.key === 'ArrowLeft') go(cur - 1)
    else if (e.key === ' ') { e.preventDefault(); setPaused(!paused) }
    else if (e.key === 'Escape') onClose()
  }
  document.addEventListener('keydown', onKey)

  go(Math.max(0, Math.min(start, slides.length - 1)))
  raf = requestAnimationFrame(t => { last = t; raf = requestAnimationFrame(tick) })

  return () => {
    alive = false
    cancelAnimationFrame(raf)
    timers.forEach(clearTimeout)
    document.removeEventListener('keydown', onKey)
    window.removeEventListener('resize', fit)
    root.innerHTML = ''
  }
}
