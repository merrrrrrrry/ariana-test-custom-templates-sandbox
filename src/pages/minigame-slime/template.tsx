import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { createTemplate } from '@bstage-sdk/react'
import { color, shadow, textStyle } from '@bstage-sdk/design/user'
import {
  CALM_RIM,
  DEFAULT_RIM,
  GRAB_RADIUS,
  MIX_PER_PRESS,
  PRESETS,
  advanceMix,
  bodyColor,
  createRim,
  formatSeconds,
  isSettled,
  mixFromDrag,
  mixPercent,
  mixedColor,
  offsetAt,
  pointAngle,
  poke,
  rgba,
  scatterInks,
  setTargets,
  shade,
  smearInks,
  stepRim,
  toLocal,
} from '../../shared/slime'
import type { Ink, Rim, SlimePreset } from '../../shared/slime'
import { createSlimeSound } from '../../shared/slimeSound'
import type { SlimeSound } from '../../shared/slimeSound'

// 슬라임 주무르기 — 점수 없이 만지는 재미로 노는 장난감(참고: 고양이 쓰다듬기 사이트).
//   - 누르면 말랑하게 퍼지고 손가락 자국이 생긴다. 놓으면 "쪽" 소리와 함께 출렁이며 돌아온다.
//   - 누른 채 끌면 슬라임 안의 무늬가 같이 끌려가 섞이고, 테두리 밖으로 끌면 그쪽이 쭈욱 늘어난다.
//   - 섞인 정도가 100%가 되면 걸린 시간을 보여 준다(한 판). 기록은 저장하지 않는다(서버·기기 저장 없음).
// 슬라임 모양 계산은 src/shared/slime.ts(테스트 있음), 소리는 src/shared/slimeSound.ts(Web Audio로 바로 만든다).
// 슬라임 몸통·무늬 색은 그림에 쓰는 물감 색이라 고정 값을 쓰고, 글자·버튼·배경 같은 UI 색은 디자인 토큰만 쓴다.

const INK_COUNT = 14 // 무늬 덩어리 수
const SQUASH = 0.84 // 탁자에 놓인 납작한 모양: 세로를 이만큼 줄여 그린다(손가락 위치도 같은 비율로 되돌려 계산)
const KEY_STEP = 0.18 // 방향키 한 번에 끄는 거리(슬라임 반지름 대비)
const KEY_POINTER = -1 // 키보드로 누를 때 쓰는 손가락 번호
const ARROWS: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
}

type Pointer = { id: number; x: number; y: number } // 캔버스 기준 px

type Sim = {
  rim: Rim
  inks: Ink[]
  mix: number // 0~1, 섞인 정도
  pointer: Pointer | null
  press: number // 0~1, 손가락 자국 진하기(부드럽게 따라간다)
  startedAt: number | null // 이번 판 처음 누른 시각
  done: boolean
  width: number
  height: number
  dirty: boolean // 다시 그려야 하는지(크기·색·무늬가 바뀜)
  lastSquelch: number
}

function newSim(preset: SlimePreset): Sim {
  return {
    rim: createRim(),
    inks: scatterInks(INK_COUNT, preset.inks.length),
    mix: 0,
    pointer: null,
    press: 0,
    startedAt: null,
    done: false,
    width: 0,
    height: 0,
    dirty: true,
    lastSquelch: 0,
  }
}

/** 캔버스 안에서 슬라임 중심과 기본 반지름 */
function geometry(w: number, h: number) {
  return { cx: w / 2, cy: h * 0.52, r: Math.min(w, h) * 0.3 }
}

/** 폭에 맞춘 캔버스 높이: 휴대폰은 정사각형에 가깝게, PC는 가로로 넓게 */
function canvasHeight(w: number): number {
  return w <= 480 ? Math.round(w * 0.88) : Math.round(Math.min(w * 0.58, 440))
}

/** 캔버스 px → 슬라임 기준 각도·반지름(납작하게 그린 만큼 세로를 되돌린다) */
function localOf(s: Sim, x: number, y: number) {
  const { cx, cy, r } = geometry(s.width, s.height)
  return toLocal(x, cy + (y - cy) / SQUASH, cx, cy, r)
}

function rimPoints(rim: Rim, cx: number, cy: number, r: number): number[] {
  const n = rim.offset.length
  const pts: number[] = new Array(n * 2)
  for (let i = 0; i < n; i++) {
    const a = pointAngle(i, n)
    const rr = r * (1 + rim.offset[i])
    pts[i * 2] = cx + Math.cos(a) * rr
    pts[i * 2 + 1] = cy + Math.sin(a) * rr * SQUASH
  }
  return pts
}

/** 점들을 지나는 매끈한 닫힌 곡선 */
function tracePath(ctx: CanvasRenderingContext2D, pts: number[]) {
  const n = pts.length / 2
  ctx.beginPath()
  ctx.moveTo((pts[(n - 1) * 2] + pts[0]) / 2, (pts[(n - 1) * 2 + 1] + pts[1]) / 2)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const x = pts[i * 2]
    const y = pts[i * 2 + 1]
    ctx.quadraticCurveTo(x, y, (x + pts[j * 2]) / 2, (y + pts[j * 2 + 1]) / 2)
  }
  ctx.closePath()
}

function drawSlime(ctx: CanvasRenderingContext2D, s: Sim, preset: SlimePreset) {
  const { cx, cy, r } = geometry(s.width, s.height)
  ctx.clearRect(0, 0, s.width, s.height)
  if (r <= 0) return
  const pts = rimPoints(s.rim, cx, cy, r)
  const body = bodyColor(preset, s.mix)

  // 몸통 + 바닥 그림자
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.18)'
  ctx.shadowBlur = r * 0.22
  ctx.shadowOffsetY = r * 0.1
  const g = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.45, r * 0.05, cx, cy, r * 1.3)
  g.addColorStop(0, shade(body, 0.5))
  g.addColorStop(0.5, body)
  g.addColorStop(1, shade(body, -0.25))
  ctx.fillStyle = g
  tracePath(ctx, pts)
  ctx.fill()
  ctx.restore()

  // 무늬와 손가락 자국은 몸통 안쪽에만
  ctx.save()
  tracePath(ctx, pts)
  ctx.clip()
  const inkAlpha = Math.pow(1 - s.mix, 1.3) * 0.85
  if (inkAlpha > 0.01) {
    for (const ink of s.inks) {
      const dist = Math.hypot(ink.x, ink.y)
      const stretch = 1 + offsetAt(s.rim, Math.atan2(ink.y, ink.x)) * Math.min(1, dist / 0.8)
      const x = cx + ink.x * r * stretch
      const y = cy + ink.y * r * stretch * SQUASH
      const rad = ink.size * r * (1 + s.mix * 1.2) // 섞일수록 번지며 옅어진다
      const inkColor = preset.inks[ink.color] ?? preset.base
      const ig = ctx.createRadialGradient(x, y, 0, x, y, rad)
      ig.addColorStop(0, rgba(inkColor, inkAlpha))
      ig.addColorStop(0.6, rgba(inkColor, inkAlpha * 0.7))
      ig.addColorStop(1, rgba(inkColor, 0))
      ctx.fillStyle = ig
      ctx.beginPath()
      ctx.arc(x, y, rad, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  if (s.pointer && s.press > 0.02) {
    const { x, y } = s.pointer
    const d = s.press
    const dr = r * 0.3
    const dg = ctx.createRadialGradient(x, y, 0, x, y, dr)
    dg.addColorStop(0, `rgba(0, 0, 0, ${0.16 * d})`)
    dg.addColorStop(0.65, `rgba(0, 0, 0, ${0.05 * d})`)
    dg.addColorStop(0.85, `rgba(255, 255, 255, ${0.24 * d})`)
    dg.addColorStop(1, 'rgba(255, 255, 255, 0)')
    ctx.fillStyle = dg
    ctx.beginPath()
    ctx.arc(x, y, dr, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()

  // 광택(왼쪽 위) — 퍼지면 같이 움직인다
  const spread = 1 + offsetAt(s.rim, -Math.PI * 0.75)
  ctx.save()
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)'
  ctx.beginPath()
  ctx.ellipse(cx - r * 0.4 * spread, cy - r * 0.42 * spread * SQUASH, r * 0.24, r * 0.1, -0.45, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)'
  ctx.beginPath()
  ctx.arc(cx - r * 0.08 * spread, cy - r * 0.62 * spread * SQUASH, r * 0.045, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // 테두리
  ctx.strokeStyle = rgba(shade(body, -0.35), 0.35)
  ctx.lineWidth = 1.5
  tracePath(ctx, pts)
  ctx.stroke()
}

function swatchBackground(p: SlimePreset): string {
  const ink = p.inks[0] ?? p.base
  return `radial-gradient(circle at 34% 30%, ${shade(p.base, 0.55)}, ${p.base} 48%, ${shade(ink, 0.1)} 100%)`
}

const STYLES = `
.slime-canvas { display: block; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; cursor: grab }
.slime-canvas.is-grabbing { cursor: grabbing }
.slime-btn { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 14px; border-radius: 999px;
  border: 1px solid ${color.border['default-a']}; background-color: ${color.bg.elevated}; color: ${color.text.primary}; cursor: pointer; white-space: nowrap }
.slime-btn:hover { background-image: linear-gradient(${color.overlay['hover-a']}, ${color.overlay['hover-a']}) }
.slime-btn:active { background-image: linear-gradient(${color.overlay['press-a']}, ${color.overlay['press-a']}) }
.slime-swatch { width: 36px; height: 36px; border-radius: 50%; border: 1px solid ${color.border['default-a']}; padding: 0; cursor: pointer; transition: transform 120ms ease }
.slime-swatch:hover { transform: scale(1.08) }
.slime-canvas:focus-visible, .slime-btn:focus-visible, .slime-swatch:focus-visible { outline: 2px solid ${color.text.primary}; outline-offset: 2px }
@media (prefers-reduced-motion: reduce) { * { transition: none !important } }
`

export default function MinigameSlimeTemplate() {
  const [presetIndex, setPresetIndex] = useState(0)
  const [percent, setPercent] = useState(0)
  const [squishes, setSquishes] = useState(0)
  const [doneMs, setDoneMs] = useState<number | null>(null)
  const [soundOn, setSoundOn] = useState(true)
  const [grabbing, setGrabbing] = useState(false)

  const preset = PRESETS[presetIndex] ?? PRESETS[0]
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const simRef = useRef<Sim | null>(null)
  const presetRef = useRef<SlimePreset>(PRESETS[0])
  const soundOnRef = useRef(true)
  const soundRef = useRef<SlimeSound | null>(null)
  const percentRef = useRef(0)

  useEffect(() => {
    presetRef.current = preset
    if (simRef.current) simRef.current.dirty = true
  }, [preset])

  useEffect(() => {
    soundOnRef.current = soundOn
  }, [soundOn])

  // 캔버스 크기 맞추기 + 그리기 반복
  useEffect(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return
    const ctx = canvas.getContext('2d')
    const s = newSim(presetRef.current)
    simRef.current = s
    const calm = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const params = calm ? CALM_RIM : DEFAULT_RIM

    const fit = () => {
      const w = Math.max(240, Math.round(wrap.clientWidth))
      const h = canvasHeight(w)
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (w === s.width && h === s.height && canvas.width === Math.round(w * dpr)) return
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
      s.width = w
      s.height = h
      s.dirty = true
    }
    fit()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null
    ro?.observe(wrap)
    window.addEventListener('resize', fit)

    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      const local = s.pointer ? localOf(s, s.pointer.x, s.pointer.y) : null
      setTargets(s.rim, local)
      const pressTarget = local && local.radius < 1 ? 1 : 0
      const pressMoving = Math.abs(s.press - pressTarget) > 0.01
      s.press += (pressTarget - s.press) * Math.min(1, dt * 12)
      const moving = !isSettled(s.rim) || pressMoving
      if (moving) stepRim(s.rim, dt, params)
      if (ctx && (moving || s.dirty)) {
        drawSlime(ctx, s, presetRef.current)
        s.dirty = false
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(raf)
      ro?.disconnect()
      window.removeEventListener('resize', fit)
      simRef.current = null
    }
  }, [])

  useEffect(
    () => () => {
      soundRef.current?.close()
      soundRef.current = null
    },
    [],
  )

  function sound(): SlimeSound | null {
    if (!soundOnRef.current) return null
    if (!soundRef.current) soundRef.current = createSlimeSound()
    return soundRef.current
  }

  function addMix(s: Sim, amount: number) {
    if (s.done) return
    s.mix = advanceMix(s.mix, amount)
    const pct = mixPercent(s.mix)
    if (pct !== percentRef.current) {
      percentRef.current = pct
      setPercent(pct)
    }
    if (s.mix >= 1) {
      s.done = true
      setDoneMs(s.startedAt === null ? 0 : performance.now() - s.startedAt)
      sound()?.sparkle()
    }
  }

  function startPress(s: Sim, id: number, x: number, y: number): boolean {
    const local = localOf(s, x, y)
    if (local.radius > GRAB_RADIUS) return false
    s.pointer = { id, x, y }
    if (s.startedAt === null && !s.done) s.startedAt = performance.now()
    poke(s.rim, local.angle, 0.9 * Math.min(1, local.radius + 0.3))
    s.dirty = true
    setSquishes((n) => n + 1)
    setGrabbing(true)
    addMix(s, MIX_PER_PRESS)
    sound()?.press(0.6 + 0.4 * Math.min(1, local.radius))
    return true
  }

  function moveTo(s: Sim, x: number, y: number) {
    const p = s.pointer
    if (!p) return
    const { cx, cy, r } = geometry(s.width, s.height)
    if (r <= 0) return
    const fromX = (p.x - cx) / r
    const fromY = (p.y - cy) / (r * SQUASH)
    const dx = (x - p.x) / r
    const dy = (y - p.y) / (r * SQUASH)
    const dist = Math.hypot(dx, dy)
    p.x = x
    p.y = y
    if (dist === 0) return
    s.dirty = true
    if (Math.hypot(fromX, fromY) < 1) {
      // 슬라임 안에서 끌 때만 무늬가 끌려가고 섞인다
      smearInks(s.inks, fromX, fromY, dx, dy)
      addMix(s, mixFromDrag(dist))
    }
    const now = performance.now()
    if (now - s.lastSquelch > 130 && dist > 0.02) {
      s.lastSquelch = now
      sound()?.squelch(Math.min(3, dist * 20))
    }
  }

  function endPress(s: Sim) {
    if (!s.pointer) return
    s.pointer = null
    s.dirty = true
    setGrabbing(false)
    sound()?.release()
  }

  function canvasPoint(e: { clientX: number; clientY: number }) {
    const rect = canvasRef.current?.getBoundingClientRect()
    return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) }
  }

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    const s = simRef.current
    if (!s || s.pointer) return
    const { x, y } = canvasPoint(e)
    if (startPress(s, e.pointerId, x, y)) {
      e.preventDefault()
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // 캡처가 안 되는 환경이면 캔버스 안에서만 끌린다
      }
    }
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const s = simRef.current
    if (!s?.pointer || s.pointer.id !== e.pointerId) return
    const { x, y } = canvasPoint(e)
    moveTo(s, x, y)
  }

  function onPointerEnd(e: PointerEvent<HTMLCanvasElement>) {
    const s = simRef.current
    if (s?.pointer && s.pointer.id === e.pointerId) endPress(s)
  }

  function onKeyDown(e: KeyboardEvent<HTMLCanvasElement>) {
    const s = simRef.current
    if (!s) return
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat && !s.pointer) {
        const { cx, cy, r } = geometry(s.width, s.height)
        startPress(s, KEY_POINTER, cx + r * 0.1, cy + r * 0.05)
      }
      return
    }
    const dir = ARROWS[e.key]
    if (dir && s.pointer?.id === KEY_POINTER) {
      e.preventDefault()
      const { r } = geometry(s.width, s.height)
      moveTo(s, s.pointer.x + dir[0] * KEY_STEP * r, s.pointer.y + dir[1] * KEY_STEP * r * SQUASH)
    }
  }

  function onKeyUp(e: KeyboardEvent<HTMLCanvasElement>) {
    const s = simRef.current
    if ((e.key === ' ' || e.key === 'Enter') && s?.pointer?.id === KEY_POINTER) endPress(s)
  }

  function onBlur() {
    const s = simRef.current
    if (s?.pointer?.id === KEY_POINTER) endPress(s)
  }

  /** 새 판: 고른 색으로 무늬를 다시 흩뿌린다 */
  function reset(nextIndex: number) {
    const next = PRESETS[nextIndex] ?? PRESETS[0]
    const s = simRef.current
    if (s) {
      s.inks = scatterInks(INK_COUNT, next.inks.length)
      s.mix = 0
      s.startedAt = null
      s.done = false
      s.dirty = true
      poke(s.rim, -Math.PI / 2, 1.2)
    }
    percentRef.current = 0
    setPresetIndex(nextIndex)
    setPercent(0)
    setSquishes(0)
    setDoneMs(null)
  }

  const barColor = shade(mixedColor(preset), -0.12)
  const status =
    doneMs !== null
      ? `다 섞였어요! ${formatSeconds(doneMs)} 동안 ${squishes}번 주물렀어요.`
      : squishes === 0
        ? '슬라임을 눌러 보세요.'
        : `${squishes}번 주물렀어요. 계속 섞어 볼까요?`

  return (
    <div
      style={{
        minHeight: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        justifyContent: 'center',
        padding: '32px 16px',
        background: color.bg.base,
      }}
    >
      <style>{STYLES}</style>
      <div style={{ width: '100%', maxWidth: 640, display: 'flex', flexDirection: 'column', gap: 16, margin: 'auto 0' }}>
        <header style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h1 style={{ ...textStyle('24/title/semibold'), color: color.text.primary, margin: 0 }}>슬라임 주무르기 🫧</h1>
          <p style={{ ...textStyle('14/body/reg'), color: color.text.secondary, margin: 0, wordBreak: 'keep-all' }}>
            누르면 말랑하게 퍼지고, 끌면 쭈욱 늘어나요. 색이 다 섞일 때까지 주물러 보세요.
          </p>
        </header>

        <div
          ref={wrapRef}
          style={{
            borderRadius: 20,
            overflow: 'hidden',
            background: color.bg['grouped-weak'],
            boxShadow: shadow['default-small'],
          }}
        >
          <canvas
            ref={canvasRef}
            className={grabbing ? 'slime-canvas is-grabbing' : 'slime-canvas'}
            tabIndex={0}
            role="application"
            aria-label={`${preset.name} 슬라임. 누르고 끌어서 주물러요. 키보드는 스페이스로 누르고, 누른 채 방향키로 끌어요.`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onLostPointerCapture={onPointerEnd}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onBlur={onBlur}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ ...textStyle('13/body/med'), color: color.text.secondary, flex: 'none' }}>섞인 정도</span>
          <div
            role="progressbar"
            aria-label="섞인 정도"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            style={{ flex: 1, height: 8, borderRadius: 999, overflow: 'hidden', background: color.bg['grouped-strong'] }}
          >
            <div style={{ width: `${percent}%`, height: '100%', borderRadius: 999, background: barColor, transition: 'width 120ms linear' }} />
          </div>
          <span style={{ ...textStyle('13/body/semibold'), color: color.text.primary, minWidth: 40, textAlign: 'right' }}>
            {percent}%
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <p role="status" style={{ ...textStyle('15/body/reg'), color: color.text.primary, margin: 0, wordBreak: 'keep-all' }}>
            {status}
          </p>
          {doneMs !== null && (
            <button
              type="button"
              className="slime-btn"
              style={textStyle('14/body/semibold')}
              onClick={() => reset((presetIndex + 1) % PRESETS.length)}
            >
              새 슬라임 ✨
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div role="radiogroup" aria-label="슬라임 색" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {PRESETS.map((p, i) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={i === presetIndex}
                  aria-label={p.name}
                  title={p.name}
                  className="slime-swatch"
                  onClick={() => reset(i)}
                  style={{
                    background: swatchBackground(p),
                    outline: i === presetIndex ? `2px solid ${color.text.primary}` : undefined,
                    outlineOffset: 2,
                  }}
                />
              ))}
            </div>
            <span style={{ ...textStyle('13/body/med'), color: color.text.secondary }}>{preset.name}</span>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="slime-btn"
              style={textStyle('14/body/med')}
              aria-pressed={soundOn}
              onClick={() => setSoundOn((v) => !v)}
            >
              {soundOn ? '🔊 소리 켬' : '🔇 소리 끔'}
            </button>
            <button type="button" className="slime-btn" style={textStyle('14/body/med')} onClick={() => reset(presetIndex)}>
              처음부터
            </button>
          </div>
        </div>

        <p style={{ ...textStyle('12/caption/reg'), color: color.text.tertiary, margin: 0, wordBreak: 'keep-all' }}>
          키보드: 슬라임을 고른 뒤 스페이스로 누르고, 누른 채 방향키로 끌어요. 기록은 어디에도 저장하지 않아요.
        </p>
      </div>
    </div>
  )
}

createTemplate(MinigameSlimeTemplate, {
  name: 'ariana-test-minigame-slime',
})
