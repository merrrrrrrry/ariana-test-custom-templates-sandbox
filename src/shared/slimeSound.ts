// 슬라임 주무르기 소리 — 녹음 파일 없이 브라우저(Web Audio)로 바로 만든다.
//   press: 누를 때 "쯔읍" (잡음을 좁은 대역으로 걸러 낮아지게)
//   squelch: 끄는 동안 "찌걱" (빠를수록 조금 크게)
//   release: 놓을 때 "쪽" (짧게 떨어지는 음 + 작은 잡음)
//   sparkle: 다 섞였을 때 "띠링"
// 브라우저는 사용자가 화면을 누른 뒤에만 소리를 낼 수 있어서, 처음 누를 때 만든다(createSlimeSound).
// 소리를 못 내는 환경이면 null을 돌려주고, 화면은 소리 없이 그대로 동작한다.

export type SlimeSound = {
  press(strength: number): void
  squelch(speed: number): void
  release(): void
  sparkle(): void
  close(): void
}

type AudioCtor = new () => AudioContext

export function createSlimeSound(): SlimeSound | null {
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor }
  const Ctor = w.AudioContext ?? w.webkitAudioContext
  if (!Ctor) return null
  let ctx: AudioContext
  try {
    ctx = new Ctor()
  } catch {
    return null
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)

  const master = ctx.createGain()
  master.gain.value = 0.8
  master.connect(ctx.destination)

  // 0.5초짜리 흰 잡음(필터로 걸러 "질척한" 소리를 만든다)
  const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.5), ctx.sampleRate)
  const data = noise.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1

  function burst(from: number, to: number, q: number, gain: number, dur: number, delay = 0) {
    const t = ctx.currentTime + delay
    const src = ctx.createBufferSource()
    src.buffer = noise
    const filter = ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.Q.value = q
    filter.frequency.setValueAtTime(from, t)
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, to), t + dur)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    src.connect(filter).connect(g).connect(master)
    src.start(t, Math.random() * 0.3)
    src.stop(t + dur + 0.02)
  }

  function blip(from: number, to: number, gain: number, dur: number, delay = 0) {
    const t = ctx.currentTime + delay
    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(from, t)
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, to), t + dur)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.008)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(g).connect(master)
    osc.start(t)
    osc.stop(t + dur + 0.02)
  }

  function safe(fn: () => void) {
    try {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
      fn()
    } catch {
      // 소리는 덤이다. 실패해도 화면 동작에는 영향을 주지 않는다
    }
  }

  return {
    press: (strength) => safe(() => burst(760, 220, 2.4, 0.32 * Math.min(1, Math.max(0.3, strength)), 0.17)),
    squelch: (speed) => safe(() => burst(420 + Math.random() * 320, 170, 3, Math.min(0.24, 0.05 + speed * 0.05), 0.12)),
    release: () =>
      safe(() => {
        blip(540, 150, 0.2, 0.09)
        burst(1900, 650, 4, 0.1, 0.06)
      }),
    sparkle: () => safe(() => [880, 1320, 1760].forEach((f, i) => blip(f, f * 1.01, 0.09, 0.28, i * 0.08))),
    close: () => {
      void ctx.close().catch(() => undefined)
    },
  }
}
