// 슬라임 주무르기 — 화면과 떨어진 계산(브라우저 없이 테스트할 수 있는 순수 함수).
//
// 슬라임 테두리는 원 둘레의 점 POINTS개로 그린다. 점마다 "기본 반지름보다 얼마나 늘었는지"(offset, 반지름 대비 비율)와
// 속도를 갖고, 목표 비율(target)로 스프링처럼 끌려가면서 이웃 점과 매끈하게 이어진다(표면 장력).
//   - 누르고 있으면 전체가 조금 퍼진다(SPREAD).
//   - 누른 채 테두리 밖으로 끌면 그 방향이 손가락을 따라 쭈욱 늘어난다(최대 MAX_PULL).
//   - 놓으면 목표가 0으로 돌아가 출렁이며 제자리로 온다.
// 좌표 단위: 슬라임 기본 반지름 R = 1. 각도는 라디안(오른쪽 0, 화면 아래쪽이 +).
// 이 파일은 다른 로컬 모듈을 import하지 않는다(테스트가 node로 바로 읽는다).

export const POINTS = 64
export const SPREAD = 0.07 // 누르고 있을 때 전체가 퍼지는 비율
export const MAX_PULL = 0.55 // 끌어서 늘일 수 있는 최대 비율(캔버스 밖으로 나가지 않게)
export const GRAB_RADIUS = 1.15 // 이 안을 눌러야 슬라임을 잡는다(테두리 조금 밖까지 허용)
export const INK_LIMIT = 0.8 // 무늬(잉크)가 머무는 최대 반지름
export const MIX_PER_PRESS = 0.02 // 한 번 누를 때 섞이는 정도
export const MIX_PER_UNIT = 0.05 // 슬라임 안에서 반지름 1만큼 끌 때 섞이는 정도(보통 7초 안팎이면 다 섞인다)

export type Rim = {
  offset: Float64Array
  velocity: Float64Array
  target: Float64Array
}

export type RimParams = {
  stiffness: number // 목표로 돌아가는 힘
  damping: number // 출렁임이 잦아드는 정도
  tension: number // 이웃 점과 매끈하게 이어지는 힘
}

export const DEFAULT_RIM: RimParams = { stiffness: 180, damping: 9, tension: 900 }
// 움직임 줄이기 설정을 켠 사람에게는 덜 출렁이게
export const CALM_RIM: RimParams = { stiffness: 180, damping: 26, tension: 900 }

const STEP = 1 / 240 // 한 번에 계산하는 시간 간격(초). 이보다 길면 나눠서 계산해 튀지 않게 한다
const MAX_DT = 1 / 20 // 탭을 오래 비웠다 돌아와도 한 번에 이 이상은 진행하지 않는다
const MIN_OFFSET = -0.6
const MAX_OFFSET = 1.2

export function createRim(n: number = POINTS): Rim {
  return { offset: new Float64Array(n), velocity: new Float64Array(n), target: new Float64Array(n) }
}

export function pointAngle(i: number, n: number = POINTS): number {
  return (2 * Math.PI * i) / n
}

/** 두 각도의 차이(a - b)를 -π보다 크고 π 이하로 맞춘다. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % (2 * Math.PI)
  if (d > Math.PI) d -= 2 * Math.PI
  if (d <= -Math.PI) d += 2 * Math.PI
  return d
}

/** 화면 좌표(px)를 슬라임 중심 기준 각도·반지름(R 단위)으로 바꾼다. */
export function toLocal(px: number, py: number, cx: number, cy: number, r: number): { angle: number; radius: number } {
  const dx = px - cx
  const dy = py - cy
  const radius = r > 0 ? Math.hypot(dx, dy) / r : 0
  return { angle: Math.atan2(dy, dx), radius }
}

function bump(d: number, width: number): number {
  const x = d / width
  return Math.exp(-x * x)
}

/** 끌림 정도: 손가락이 테두리 근처(0.95)를 넘어 밖으로 나갈수록 커진다. */
export function pullFor(radius: number): number {
  if (!Number.isFinite(radius)) return 0
  return Math.min(MAX_PULL, Math.max(0, radius - 0.95))
}

/** 손가락 상태로 점마다 목표 비율을 정한다. pointer가 null이면 모두 0(제자리). */
export function setTargets(rim: Rim, pointer: { angle: number; radius: number } | null): void {
  const n = rim.target.length
  if (!pointer) {
    rim.target.fill(0)
    return
  }
  const pull = pullFor(pointer.radius)
  const width = 0.5 - 0.25 * (pull / MAX_PULL) // 많이 늘일수록 가늘게(줄처럼) 늘어난다
  for (let i = 0; i < n; i++) {
    const g = bump(angleDiff(pointAngle(i, n), pointer.angle), width)
    rim.target[i] = SPREAD + pull * g
  }
}

/** 콕 찌르기: 그 방향 점들을 안쪽으로 튕겨서 말랑하게 흔들리게 한다. */
export function poke(rim: Rim, angle: number, strength: number): void {
  const n = rim.velocity.length
  const s = Number.isFinite(strength) ? strength : 0
  for (let i = 0; i < n; i++) {
    rim.velocity[i] -= s * bump(angleDiff(pointAngle(i, n), angle), 0.6)
  }
}

/** dt초만큼 테두리를 움직인다. 긴 dt는 MAX_DT로 자르고 작은 간격으로 나눠 계산한다. */
export function stepRim(rim: Rim, dt: number, params: RimParams = DEFAULT_RIM): void {
  const total = Math.min(MAX_DT, Number.isFinite(dt) && dt > 0 ? dt : 0)
  const n = rim.offset.length
  if (total <= 0 || n === 0) return
  const steps = Math.max(1, Math.ceil(total / STEP))
  const h = total / steps
  const acc = new Float64Array(n)
  const { offset, velocity, target } = rim
  for (let s = 0; s < steps; s++) {
    for (let i = 0; i < n; i++) {
      const prev = offset[(i - 1 + n) % n]
      const next = offset[(i + 1) % n]
      const lap = prev + next - 2 * offset[i]
      acc[i] = params.stiffness * (target[i] - offset[i]) + params.tension * lap - params.damping * velocity[i]
    }
    for (let i = 0; i < n; i++) {
      velocity[i] += acc[i] * h
      offset[i] = Math.min(MAX_OFFSET, Math.max(MIN_OFFSET, offset[i] + velocity[i] * h))
    }
  }
}

/** 어느 각도에서의 늘어난 비율(이웃 두 점 사이를 이어서 구한다). */
export function offsetAt(rim: Rim, angle: number): number {
  const n = rim.offset.length
  if (n === 0) return 0
  const pos = ((((angle / (2 * Math.PI)) % 1) + 1) % 1) * n
  const i = Math.floor(pos) % n
  const t = pos - Math.floor(pos)
  return rim.offset[i] * (1 - t) + rim.offset[(i + 1) % n] * t
}

/** 다 멈췄는지(그릴 필요가 없는지). */
export function isSettled(rim: Rim, epsilon = 1e-4): boolean {
  for (let i = 0; i < rim.offset.length; i++) {
    if (Math.abs(rim.offset[i] - rim.target[i]) > epsilon || Math.abs(rim.velocity[i]) > epsilon) return false
  }
  return true
}

// ── 무늬(잉크): 슬라임 안의 다른 색 덩어리. 끌면 손가락 근처 무늬가 같이 끌려가 섞인다. ──

export type Ink = {
  x: number
  y: number
  size: number // 반지름(R 단위)
  color: number // 프리셋 inks 배열의 번호
}

/** 반지름 limit 원 안으로 끌어들인다. */
export function keepInside(x: number, y: number, limit: number = INK_LIMIT): { x: number; y: number } {
  const d = Math.hypot(x, y)
  if (!Number.isFinite(d)) return { x: 0, y: 0 }
  if (d <= limit) return { x, y }
  return { x: (x / d) * limit, y: (y / d) * limit }
}

/** 무늬를 슬라임 안에 흩뿌린다. rand는 0 이상 1 미만을 돌려주는 함수(테스트에서 고정값을 넣는다). */
export function scatterInks(count: number, colors: number, rand: () => number = Math.random): Ink[] {
  const inks: Ink[] = []
  const kinds = Math.max(1, Math.floor(colors))
  for (let k = 0; k < Math.max(0, Math.floor(count)); k++) {
    const a = rand() * 2 * Math.PI
    const d = Math.sqrt(rand()) * (INK_LIMIT - 0.12)
    inks.push({ x: Math.cos(a) * d, y: Math.sin(a) * d, size: 0.1 + rand() * 0.12, color: k % kinds })
  }
  return inks
}

/**
 * (x, y)에서 (dx, dy)만큼 끌었을 때 근처 무늬를 옮긴다. 옮겨진 거리의 합을 돌려준다.
 * 끄는 방향으로 조금 끌고(0.6), 손가락 옆으로 밀어낸다(골을 파듯). 그냥 따라오게만 하면 원을 그리며 주무를 때
 * 무늬가 손가락 밑으로 한데 뭉친다(로컬 확인에서 발견).
 */
export function smearInks(inks: Ink[], x: number, y: number, dx: number, dy: number, reach = 0.45): number {
  if (![x, y, dx, dy].every(Number.isFinite)) return 0
  const step = Math.hypot(dx, dy)
  let moved = 0
  for (const ink of inks) {
    const ox = ink.x - x
    const oy = ink.y - y
    const d = Math.hypot(ox, oy)
    const w = bump(d, reach)
    if (w < 0.01) continue
    const push = d > 1e-6 ? (step * 0.5 * w) / d : 0
    const next = keepInside(ink.x + dx * w * 0.6 + ox * push, ink.y + dy * w * 0.6 + oy * push)
    moved += Math.hypot(next.x - ink.x, next.y - ink.y)
    ink.x = next.x
    ink.y = next.y
  }
  return moved
}

// ── 섞인 정도 ──

export function advanceMix(mix: number, amount: number): number {
  const base = Number.isFinite(mix) ? mix : 0
  const add = Number.isFinite(amount) && amount > 0 ? amount : 0
  return Math.min(1, Math.max(0, base + add))
}

/** 슬라임 안에서 끈 거리(R 단위)만큼 섞인다. */
export function mixFromDrag(distance: number): number {
  return Number.isFinite(distance) && distance > 0 ? distance * MIX_PER_UNIT : 0
}

export function mixPercent(mix: number): number {
  return Math.floor(advanceMix(mix, 0) * 100)
}

/** 걸린 시간 표시: 6.2초, 1분 4.0초 */
export function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '-'
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}초`
  const m = Math.floor(s / 60)
  return `${m}분 ${(s - m * 60).toFixed(1)}초`
}

// ── 색: 슬라임 그림에 쓰는 물감 색이다(UI 색이 아니라서 디자인 토큰 대신 고정 값을 쓴다). ──

export type SlimePreset = {
  id: string
  name: string
  base: string // 몸통 색
  inks: string[] // 섞일 무늬 색
}

export const PRESETS: SlimePreset[] = [
  { id: 'strawberry', name: '딸기 우유', base: '#ffc2d4', inks: ['#ff4f86', '#fff4f7'] },
  { id: 'mint-choco', name: '민트 초코', base: '#9fe8d4', inks: ['#5a3a2e', '#e8fff8'] },
  { id: 'soda', name: '블루 소다', base: '#8fd3ff', inks: ['#2f7dff', '#ffffff'] },
  { id: 'lemon', name: '레몬 크림', base: '#fff1a6', inks: ['#ffc21a', '#fffdf0'] },
  { id: 'grape', name: '포도 젤리', base: '#c7a6ff', inks: ['#7a3cff', '#ff8fd1'] },
  { id: 'galaxy', name: '갤럭시', base: '#3b2d7a', inks: ['#ff6ad5', '#59d9ff', '#ffffff'] },
]

export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const v = parseInt(m[1], 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

function toHex(rgb: [number, number, number]): string {
  return '#' + rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')
}

/** a에서 b로 t(0~1)만큼 섞은 색. 형식이 틀리면 a를 그대로 돌려준다. */
export function mixHex(a: string, b: string, t: number): string {
  const ca = parseHex(a)
  const cb = parseHex(b)
  if (!ca || !cb) return a
  const k = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0))
  return toHex([ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k])
}

/** 캔버스에 칠할 반투명 색 문자열. 형식이 틀리면 투명. */
export function rgba(hex: string, alpha: number): string {
  const c = parseHex(hex)
  const a = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 0))
  if (!c) return 'rgba(0, 0, 0, 0)'
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${Math.round(a * 1000) / 1000})`
}

/** 밝게(+) 또는 어둡게(-). amount는 -1~1. */
export function shade(hex: string, amount: number): string {
  return amount >= 0 ? mixHex(hex, '#ffffff', amount) : mixHex(hex, '#000000', -amount)
}

/** 다 섞였을 때의 색: 몸통 2 : 무늬 색 각각 1의 평균. */
export function mixedColor(preset: SlimePreset): string {
  const all = [preset.base, preset.base, ...preset.inks].map(parseHex).filter((c): c is [number, number, number] => c !== null)
  if (all.length === 0) return preset.base
  const sum = all.reduce<[number, number, number]>((s, c) => [s[0] + c[0], s[1] + c[1], s[2] + c[2]], [0, 0, 0])
  return toHex([sum[0] / all.length, sum[1] / all.length, sum[2] / all.length])
}

/** 지금 몸통 색: 섞일수록 다 섞인 색에 가까워진다. */
export function bodyColor(preset: SlimePreset, mix: number): string {
  return mixHex(preset.base, mixedColor(preset), mix)
}
