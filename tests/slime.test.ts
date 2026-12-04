import assert from 'node:assert/strict'
import {
  CALM_RIM,
  DEFAULT_RIM,
  INK_LIMIT,
  MAX_PULL,
  MIX_PER_UNIT,
  POINTS,
  PRESETS,
  SPREAD,
  advanceMix,
  angleDiff,
  bodyColor,
  createRim,
  formatSeconds,
  isSettled,
  keepInside,
  mixFromDrag,
  mixHex,
  mixPercent,
  mixedColor,
  offsetAt,
  parseHex,
  pointAngle,
  poke,
  pullFor,
  rgba,
  scatterInks,
  setTargets,
  shade,
  smearInks,
  stepRim,
  toLocal,
} from '../src/shared/slime.ts'

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`)

// 각도 차이는 -π보다 크고 π 이하
close(angleDiff(0.1, -0.1), 0.2)
close(angleDiff(Math.PI * 1.9, 0), -Math.PI * 0.1, 1e-12)
close(angleDiff(-Math.PI * 1.5, 0), Math.PI * 0.5, 1e-12)
close(angleDiff(Math.PI, 0), Math.PI)

// 화면 좌표 → 중심 기준 각도·반지름(R 단위)
{
  const p = toLocal(150, 100, 100, 100, 50)
  close(p.radius, 1)
  close(p.angle, 0)
  const q = toLocal(100, 75, 100, 100, 50)
  close(q.radius, 0.5)
  close(q.angle, -Math.PI / 2)
  assert.equal(toLocal(10, 10, 0, 0, 0).radius, 0) // 반지름 0이면 0
}

// 끌림 정도: 테두리 근처(0.95)부터 늘어나고 MAX_PULL을 넘지 않는다
assert.equal(pullFor(0.5), 0)
close(pullFor(1.25), 0.3)
assert.equal(pullFor(10), MAX_PULL)
assert.equal(pullFor(Number.NaN), 0)

// 목표 비율: 손을 떼면 0, 가운데를 누르면 고르게 퍼지고, 밖으로 끌면 그 방향만 늘어난다
{
  const rim = createRim()
  assert.equal(rim.offset.length, POINTS)
  setTargets(rim, null)
  assert.ok(rim.target.every((t) => t === 0))
  setTargets(rim, { angle: 0, radius: 0.2 })
  assert.ok(rim.target.every((t) => Math.abs(t - SPREAD) < 1e-12))
  setTargets(rim, { angle: 0, radius: 1.6 })
  const max = Math.max(...rim.target)
  close(rim.target[0], max)
  assert.ok(max <= SPREAD + MAX_PULL + 1e-12)
  close(rim.target[POINTS / 2], SPREAD, 1e-6) // 반대쪽은 거의 그대로
}

// 출렁임: 한 점을 튀겨도 3초 안에 제자리로 돌아오고, 값이 튀지 않는다
for (const params of [DEFAULT_RIM, CALM_RIM]) {
  const rim = createRim()
  rim.offset[5] = 0.4
  poke(rim, pointAngle(20), 2)
  assert.ok(!isSettled(rim))
  for (let t = 0; t < 180; t++) stepRim(rim, 1 / 60, params)
  assert.ok(rim.offset.every((o) => Number.isFinite(o) && Math.abs(o) < 1e-3))
  assert.ok(isSettled(rim, 1e-3))
}

// 누르고 있으면 목표(SPREAD)로 퍼진 채 멈춘다
{
  const rim = createRim()
  setTargets(rim, { angle: 1, radius: 0.3 })
  for (let t = 0; t < 180; t++) stepRim(rim, 1 / 60)
  assert.ok(rim.offset.every((o) => Math.abs(o - SPREAD) < 1e-3))
}

// 긴 dt(탭을 오래 비움)·이상한 dt에도 값이 튀지 않는다
{
  const rim = createRim()
  poke(rim, 0, 50)
  stepRim(rim, 5)
  stepRim(rim, Number.NaN)
  stepRim(rim, -1)
  assert.ok(rim.offset.every((o) => Number.isFinite(o) && o >= -0.6 && o <= 1.2))
}

// 찌르면 그 방향 점들이 안쪽으로 움직이기 시작한다(반대쪽은 거의 그대로)
{
  const rim = createRim()
  poke(rim, 0, 1)
  assert.ok(rim.velocity[0] < -0.9)
  assert.ok(Math.abs(rim.velocity[POINTS / 2]) < 1e-6)
  poke(rim, 0, Number.NaN)
  assert.ok(rim.velocity.every(Number.isFinite))
}

// 각도 사이 값은 이웃 두 점을 이어서 구한다
{
  const rim = createRim(4)
  rim.offset.set([0, 1, 0, 0])
  close(offsetAt(rim, Math.PI / 4), 0.5) // 0번(0)과 1번(π/2) 사이
  close(offsetAt(rim, Math.PI / 2), 1)
  close(offsetAt(rim, -Math.PI * 1.5), 1) // 음수 각도도 한 바퀴 돌려서
  assert.equal(offsetAt(createRim(0), 1), 0)
}

// 무늬는 원 안에 흩뿌려지고, 고정 난수면 늘 같다
{
  let seed = 1
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  const a = scatterInks(20, 3, rand)
  seed = 1
  const b = scatterInks(20, 3, rand)
  assert.deepEqual(a, b)
  assert.equal(a.length, 20)
  assert.ok(a.every((k) => Math.hypot(k.x, k.y) <= INK_LIMIT && k.color >= 0 && k.color < 3 && k.size > 0))
  assert.deepEqual(scatterInks(-2, 2), [])
  assert.ok(scatterInks(4, 0).every((k) => k.color === 0)) // 색 수가 0이어도 깨지지 않는다
}

// 끌면 손가락 근처 무늬만 같이 움직이고, 원 밖으로 나가지 않는다
{
  const inks = [
    { x: 0, y: 0, size: 0.1, color: 0 },
    { x: 0.7, y: 0, size: 0.1, color: 0 },
    { x: -0.7, y: 0, size: 0.1, color: 0 },
  ]
  const moved = smearInks(inks, 0.6, 0, 0.5, 0)
  assert.ok(moved > 0)
  assert.ok(Math.hypot(inks[1].x, inks[1].y) <= INK_LIMIT + 1e-12) // 끌려가도 원 안
  close(inks[2].x, -0.7, 1e-6) // 먼 무늬는 그대로
  assert.equal(smearInks(inks, Number.NaN, 0, 1, 0), 0)
  const k = keepInside(3, 4)
  close(Math.hypot(k.x, k.y), INK_LIMIT)
  assert.deepEqual(keepInside(0.1, 0.1), { x: 0.1, y: 0.1 })
}

// 원을 그리며 오래 주물러도 무늬가 손가락 밑으로 한데 뭉치지 않는다(평균 간격이 처음의 절반 이상 유지)
{
  let seed = 7
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  const inks = scatterInks(14, 2, rand)
  const spread = () => {
    let sum = 0
    let pairs = 0
    for (let i = 0; i < inks.length; i++)
      for (let j = i + 1; j < inks.length; j++) {
        sum += Math.hypot(inks[i].x - inks[j].x, inks[i].y - inks[j].y)
        pairs += 1
      }
    return sum / pairs
  }
  const before = spread()
  let px = 0.45
  let py = 0
  for (let k = 1; k <= 300; k++) {
    const nx = Math.cos(k * 0.3) * 0.45
    const ny = Math.sin(k * 0.3) * 0.45
    smearInks(inks, px, py, nx - px, ny - py)
    px = nx
    py = ny
  }
  assert.ok(spread() > before * 0.5, `spread ${spread()} vs ${before}`)
  assert.ok(inks.every((k) => Math.hypot(k.x, k.y) <= INK_LIMIT + 1e-12))
}

// 섞인 정도는 0~1, 이상한 값은 무시
assert.equal(advanceMix(0.5, 0.2), 0.7)
assert.equal(advanceMix(0.95, 0.2), 1)
assert.equal(advanceMix(0.5, -1), 0.5)
assert.equal(advanceMix(Number.NaN, 0.1), 0.1)
assert.equal(advanceMix(0.2, Number.POSITIVE_INFINITY), 0.2)
close(mixFromDrag(2), 2 * MIX_PER_UNIT)
assert.equal(mixFromDrag(-1), 0)
assert.equal(mixPercent(0.999), 99)
assert.equal(mixPercent(1), 100)
assert.equal(mixPercent(Number.NaN), 0)

// 걸린 시간 표시
assert.equal(formatSeconds(6240), '6.2초')
assert.equal(formatSeconds(64000), '1분 4.0초')
assert.equal(formatSeconds(-1), '-')
assert.equal(formatSeconds(Number.NaN), '-')

// 색 계산
assert.deepEqual(parseHex('#ff8000'), [255, 128, 0])
assert.equal(parseHex('red'), null)
assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080')
assert.equal(mixHex('#000000', '#ffffff', 2), '#ffffff')
assert.equal(mixHex('bad', '#ffffff', 0.5), 'bad')
assert.equal(shade('#808080', 1), '#ffffff')
assert.equal(shade('#808080', -1), '#000000')
assert.equal(rgba('#ff0000', 0.5), 'rgba(255, 0, 0, 0.5)')
assert.equal(rgba('nope', 1), 'rgba(0, 0, 0, 0)')
assert.equal(mixedColor({ id: 't', name: 't', base: '#000000', inks: ['#ffffff', '#ffffff'] }), '#808080') // 몸통 2 : 무늬 1씩

// 프리셋: 이름·id가 겹치지 않고 색 형식이 맞다. 섞이기 전에는 몸통 색, 다 섞이면 섞인 색
assert.ok(PRESETS.length >= 4)
assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length)
assert.equal(new Set(PRESETS.map((p) => p.name)).size, PRESETS.length)
for (const p of PRESETS) {
  assert.ok(parseHex(p.base), p.id)
  assert.ok(p.inks.length >= 1 && p.inks.every((c) => parseHex(c)), p.id)
  assert.equal(bodyColor(p, 0), p.base)
  assert.equal(bodyColor(p, 1), mixedColor(p))
}

console.log('slime tests ok')
