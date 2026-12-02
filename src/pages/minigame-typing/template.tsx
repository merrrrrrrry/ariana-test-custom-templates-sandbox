import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { createTemplate } from '@bstage-sdk/react'
import { color, shadow, textStyle } from '@bstage-sdk/design/user'
import {
  BEST_STORAGE_KEY,
  diffChars,
  isComplete,
  isPlausibleCpm,
  keystrokeCount,
  parseBest,
  strokesPerMinute,
} from '../../shared/typing'
import { PHRASES } from '../../shared/typingPhrases'
import {
  defaultTypingApi,
  describeError,
  describeOutcome,
  isNicknameMatch,
  isRetryable,
  myRankIn,
} from '../../shared/typingApi'
import type { PhraseBoard, RankingRow, TypingApi, TypingResult, TypingStop } from '../../shared/typingApi'
import { ProfileError, describeProfileError, loadProfile } from '../../shared/typingProfile'
import type { TypingProfile } from '../../shared/typingProfile'
import { client } from '../../shared/client'

// 가사 빨리 치기 — 한 화면씩 바뀐다.
//   1) 실시간 랭킹(시작 화면): 문장 박스마다 그 문장의 상위 순위가 5초마다 갱신된다. 박스를 누르면 바로 그 문장에 도전한다.
//   2) 도전: 문장을 그대로 따라 친다. 첫 글자에서 시간이 시작되고, 문장이 정확히 같아지면 끝난다.
//   3) 결과: 내 기록과 그 문장의 실시간 랭킹. "도전하기"를 누르면 1)로 돌아간다.
// 문장과 시간은 서버가 정하고 잰다(다 친 순간 서버 시계가 멈춘다). 순위는 문장마다 따로 매긴다.
// 랭킹 이름은 따로 입력받지 않고 로그인한 b.stage 회원의 프로필 닉네임을 쓴다. 프로필은 기록을 올릴 때만 읽는다(로그인 안 한
// 방문자에게 이 API를 부르면 사이트가 로그인 팝업을 띄운다). 처음 한 번은 팬이 "랭킹에 올리기"를 누르고, 프로필을 읽는 데
// 성공하면 "로그인돼 있음" 힌트를 이 기기에 남겨 그다음부터는 다 칠 때마다 자동으로 올린다. 로그인이 풀리면(401) 힌트를 지우고
// 다시 버튼으로 돌아간다. 서버는 사람·문장마다 최고 기록 하나만 남기므로 더 높은 기록일 때만 갱신된다.
// 서버에 연결하지 못하면 이 기기의 연습 문장으로 도전할 수 있고(랭킹 미등록), 최고 기록은 이 기기에만 남는다.

const LIVE_MIN_MS = 800 // 이보다 짧을 땐 타수가 튀어서 "-"로 둔다
const REFRESH_MS = 5000 // 실시간 랭킹 갱신 간격
const LOGIN_HINT_KEY = 'ariana-test-typing-login-hint' // 이 기기에서 프로필을 읽는 데 성공한 적이 있으면 '1' (닉네임·id는 저장하지 않는다)

type Screen = 'ranking' | 'play' | 'result'

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 저장이 막힌 환경(시크릿 모드 등)에서는 이번 방문 동안만 유지된다
  }
}

function clearStored(key: string) {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // 막힌 환경에서는 할 일이 없다
  }
}

const formatSeconds = (ms: number) => `${(ms / 1000).toFixed(1)}초`

interface Round {
  phrase: string
  phraseId: string | null // null이면 서버 없이 이 기기에서만 도는 연습 판
  roundId: string | null
}

// 새 판: 서버에서 받고, 안 되면 이 기기의 연습 판으로 대신한다. 실패하지 않는다.
async function fetchRound(api: TypingApi, phraseId: string | null, phrase: string): Promise<Round> {
  if (phraseId === null) return { phrase, phraseId: null, roundId: null }
  try {
    const r = await api.createRound(phraseId)
    return { phrase: r.phrase, phraseId: r.phraseId, roundId: r.roundId }
  } catch {
    return { phrase, phraseId: null, roundId: null }
  }
}

interface Finished {
  ms: number
  cpm: number
  record: boolean // 이 기기 최고 기록 갱신 여부
  plausible: boolean // 사람이 낼 수 있는 속도인지(아니면 기록으로 인정하지 않는다)
}

type Submit =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'done'; result: TypingResult }
  | { status: 'error'; message: string; retry: boolean }

const STYLES = `
@keyframes typing-caret { 0%, 100% { border-bottom-color: var(--caret, currentColor) } 50% { border-bottom-color: transparent } }
@keyframes typing-pop { 0% { transform: scale(.96); opacity: 0 } 100% { transform: scale(1); opacity: 1 } }
.typing-boxes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px }
@media (max-width: 560px) { .typing-boxes { grid-template-columns: minmax(0, 1fr) } }
.typing-box:hover { filter: brightness(0.97) }
@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important } }
`

export default function MinigameTypingTemplate() {
  const api = useMemo(() => defaultTypingApi(), [])
  const [screen, setScreen] = useState<Screen>('ranking')
  const [boards, setBoards] = useState<PhraseBoard[] | null>(null) // 실시간 랭킹(문장 박스). null = 불러오는 중
  const [boardsFailed, setBoardsFailed] = useState(false)
  const [round, setRound] = useState<Round | null>(null) // 도전 중인 판. null = 문장을 가져오는 중
  const [phraseRows, setPhraseRows] = useState<{ id: string; rows: RankingRow[] } | null>(null) // 결과 화면의 그 문장 랭킹
  const [phraseRowsFailed, setPhraseRowsFailed] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0) // 값이 바뀌면 랭킹을 바로 다시 불러온다
  const [typed, setTyped] = useState('')
  const [composing, setComposing] = useState(false)
  const [focused, setFocused] = useState(false)
  const [running, setRunning] = useState(false)
  const [now, setNow] = useState(0)
  const [startAt, setStartAt] = useState<number | null>(null)
  const [finished, setFinished] = useState<Finished | null>(null)
  const [best, setBest] = useState(() => parseBest(readStored(BEST_STORAGE_KEY)))
  const [profile, setProfile] = useState<TypingProfile | null>(null) // 이번 방문에서 읽은 프로필(없으면 아직 안 읽었거나 로그인 안 함)
  const [autoJoin, setAutoJoin] = useState(() => readStored(LOGIN_HINT_KEY) === '1') // 이전에 프로필을 읽은 적이 있어 자동으로 올린다
  const [stop, setStop] = useState<TypingStop | null>(null) // 서버가 시계를 멈추고 정한 시간·타수(아직 랭킹에는 안 올라감)
  const [submit, setSubmit] = useState<Submit>({ status: 'idle' })
  const inputRef = useRef<HTMLInputElement | null>(null)
  const goRankingRef = useRef<HTMLButtonElement | null>(null)
  const beginRef = useRef<Promise<unknown> | null>(null)
  const requestRef = useRef(0)

  const target = round?.phrase ?? ''
  const online = round?.roundId != null
  const targetStrokes = useMemo(() => keystrokeCount(target), [target])
  const myName = profile?.nickname ?? null

  // 1) 실시간 랭킹: 이 화면이 보이는 동안 5초마다 모든 문장의 상위 순위를 다시 불러온다
  useEffect(() => {
    if (screen !== 'ranking') return
    let alive = true
    const load = () => {
      api
        .overview(10)
        .then((b) => {
          if (!alive) return
          setBoards(b)
          setBoardsFailed(false)
        })
        .catch(() => {
          if (alive) setBoardsFailed(true)
        })
    }
    load()
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, REFRESH_MS)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [api, screen, refreshTick])

  // 3) 결과 화면: 방금 친 문장의 랭킹을 5초마다 다시 불러온다
  const resultPhraseId = round?.phraseId ?? null
  useEffect(() => {
    if (screen !== 'result' || !resultPhraseId) return
    let alive = true
    const load = () => {
      api
        .ranking(resultPhraseId, 10)
        .then((rows) => {
          if (!alive) return
          setPhraseRows({ id: resultPhraseId, rows })
          setPhraseRowsFailed(null)
        })
        .catch(() => {
          if (alive) setPhraseRowsFailed(resultPhraseId)
        })
    }
    load()
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, REFRESH_MS)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [api, screen, resultPhraseId, refreshTick])

  // 시간이 흐르는 동안 화면 숫자를 0.05초마다 갱신한다
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => setNow(performance.now()), 50)
    return () => window.clearInterval(id)
  }, [running])

  useEffect(() => {
    if (screen === 'play' && round) inputRef.current?.focus()
  }, [screen, round])

  // 결과 화면에서는 "도전하기"에 포커스를 둬서 Enter로 바로 랭킹으로 돌아갈 수 있다
  useEffect(() => {
    if (screen === 'result') goRankingRef.current?.focus()
  }, [screen])

  // 시계가 멈춘 판에 프로필 닉네임·id를 붙여 랭킹에 올린다. 시간·타수는 서버가 시계를 멈춘 순간의 값이라 올리는 때와 무관하다.
  const claimWith = async (r: Round, who: TypingProfile) => {
    if (r.roundId === null) return
    setSubmit({ status: 'sending' })
    try {
      const result = await api.claim(r.roundId, { nickname: who.nickname, memberId: who.memberId })
      setSubmit({ status: 'done', result })
      setRefreshTick((t) => t + 1) // 방금 올린 기록이 랭킹에 바로 보이게
    } catch (error) {
      setSubmit({ status: 'error', message: describeError(error), retry: isRetryable(error) })
    }
  }

  // 다 친 순간 서버에 알려 시계를 멈춘다(이름은 아직 필요 없다). 프로필을 이미 읽었으면 바로 올린다.
  const stopClock = async (r: Round, text: string, who: TypingProfile | null) => {
    if (r.roundId === null) return
    setSubmit({ status: 'sending' })
    try {
      await beginRef.current // 첫 글자 신호가 서버에 닿은 뒤에 끝 신호를 보낸다
      setStop(await api.finish(r.roundId, text))
    } catch (error) {
      setSubmit({ status: 'error', message: describeError(error), retry: false })
      return
    }
    if (who) await claimWith(r, who)
    else if (autoJoin) await joinRanking(r) // 이 기기에서 프로필을 읽은 적이 있으면 버튼 없이 바로 올린다
    else setSubmit({ status: 'idle' })
  }

  // 프로필을 읽어 기록을 올린다. 프로필을 아직 안 읽었으면 지금 읽고(로그인 안 했으면 안내), 읽은 프로필로 올린다.
  const joinRanking = async (r: Round) => {
    let who = profile
    if (!who) {
      setSubmit({ status: 'sending' })
      try {
        who = await loadProfile(() => client.get<unknown>('/account/v1/users'))
      } catch (error) {
        if (error instanceof ProfileError && error.reason === 'login_required') {
          // 로그인이 풀렸다: 다음부터는 자동으로 읽지 않고 버튼으로 돌아간다.
          clearStored(LOGIN_HINT_KEY)
          setAutoJoin(false)
        }
        setSubmit({ status: 'error', message: describeProfileError(error), retry: true })
        return
      }
      setProfile(who)
      writeStored(LOGIN_HINT_KEY, '1') // 프로필을 읽는 데 성공했다: 이 기기에서는 다음부터 자동으로 올린다
      setAutoJoin(true)
    }
    await claimWith(r, who)
  }

  // 도전 화면·결과 화면의 입력 상태를 모두 비운다.
  const resetPlay = () => {
    setStartAt(null)
    setRunning(false)
    setNow(0)
    setTyped('')
    setComposing(false)
    setFinished(null)
    setStop(null)
    setSubmit({ status: 'idle' })
    setPhraseRows(null)
    setPhraseRowsFailed(null)
    beginRef.current = null
    setRound(null)
  }

  // 1) 실시간 랭킹(시작 화면)으로 돌아간다. 치던 진행은 사라진다.
  const openRanking = () => {
    requestRef.current += 1 // 아직 오는 중인 새 판은 버린다
    resetPlay()
    setScreen('ranking')
    setRefreshTick((t) => t + 1)
  }

  // 2) 문장 박스를 누르면 바로 그 문장에 도전한다. phraseId가 null이면 서버 없이 이 기기에서만 도는 연습 판이다.
  const challenge = (phraseId: string | null, phrase: string) => {
    resetPlay()
    setScreen('play')
    const mine = ++requestRef.current
    void fetchRound(api, phraseId, phrase).then((r) => {
      if (requestRef.current === mine) setRound(r)
    })
  }

  const retrySame = () => {
    if (round) challenge(round.phraseId, round.phrase) // 서버에서는 새 판이 필요하다(한 판은 한 번만 낼 수 있다)
  }

  const elapsed = finished ? finished.ms : running && startAt !== null ? Math.max(0, now - startAt) : 0
  const liveCpm = finished
    ? finished.cpm
    : running && elapsed >= LIVE_MIN_MS
      ? strokesPerMinute(keystrokeCount(typed), elapsed)
      : 0

  const states = useMemo(() => {
    const base = diffChars(target, typed)
    // 한글을 조합하는 중인 마지막 글자(예: 'ㅎ'→'하'→'한')는 틀린 것으로 치지 않는다
    if (composing && !isComplete(target, typed)) {
      const last = Array.from(typed.normalize('NFC')).length - 1
      if (last >= 0 && base[last] === 'bad') base[last] = 'todo'
    }
    return base
  }, [target, typed, composing])

  const chars = useMemo(() => Array.from(target.normalize('NFC')), [target])
  const cursor = Array.from(typed.normalize('NFC')).length - (composing && typed ? 1 : 0)
  const doneCount = states.filter((s) => s === 'ok').length
  const progress = chars.length ? Math.round((doneCount / chars.length) * 100) : 0

  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (finished || !round) return
    const value = e.target.value
    let t0 = startAt
    if (t0 === null && value.length > 0) {
      t0 = performance.now()
      setStartAt(t0)
      setNow(t0)
      setRunning(true)
      if (round.roundId) beginRef.current = api.begin(round.roundId).catch(() => null)
    }
    setTyped(value)
    if (t0 !== null && isComplete(target, value)) {
      const ms = performance.now() - t0
      const cpm = strokesPerMinute(targetStrokes, ms)
      // 사람이 낼 수 없는 속도(붙여넣기·자동 입력 등)는 기록으로 인정하지 않고 서버에도 보내지 않는다.
      const plausible = isPlausibleCpm(cpm)
      const record = plausible && cpm > best
      if (record) {
        setBest(cpm)
        writeStored(BEST_STORAGE_KEY, String(cpm))
      }
      setRunning(false)
      setFinished({ ms, cpm, record, plausible })
      setScreen('result')
      // 다 친 순간 서버 시계를 멈춘다. 이미 프로필을 읽었으면 바로 올리고, 아니면 팬이 "랭킹에 올리기"를 누를 때 읽는다.
      if (plausible && round.roundId) void stopClock(round, value, profile)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && !finished) {
      e.preventDefault()
      retrySame()
    }
  }

  // 서버가 시계를 멈췄으면(stop) 그 값이, 랭킹에 올렸으면(shown) 그 결과가 최종 값이다. 서버가 없으면 이 기기에서 잰 값.
  const shown = submit.status === 'done' ? submit.result : null
  const fixed = shown ?? stop
  const showCpm = fixed ? fixed.cpm : finished ? (finished.plausible ? finished.cpm : 0) : isPlausibleCpm(liveCpm) ? liveCpm : 0
  const showMs = fixed ? fixed.ms : elapsed
  const canSubmitNow =
    finished &&
    finished.plausible &&
    round &&
    online &&
    stop !== null &&
    (submit.status === 'idle' || (submit.status === 'error' && submit.retry))

  // 서버에 연결하지 못했으면 이 기기의 연습 문장으로 박스를 만든다(랭킹 없음)
  const offlineBoards: PhraseBoard[] = PHRASES.map((phrase, i) => ({ phraseId: `local-${i}`, phrase, ranking: [] }))
  const shownBoards = boards ?? (boardsFailed ? offlineBoards : null)
  const offline = boards === null && boardsFailed
  const phraseNo = round?.phraseId && boards ? boards.findIndex((b) => b.phraseId === round.phraseId) + 1 : 0
  const resultRows = phraseRows && phraseRows.id === round?.phraseId ? phraseRows.rows : null

  const profileLine = profile ? (
    <>
      랭킹 이름: <strong style={{ color: color.text.primary }}>{profile.nickname}</strong> (b.stage 프로필)
    </>
  ) : autoJoin ? (
    '로그인한 b.stage 프로필 닉네임으로 기록이 자동으로 올라가요.'
  ) : (
    '랭킹에는 로그인한 b.stage 프로필 닉네임으로 올라가요. 처음 한 번만 버튼을 눌러 주세요.'
  )

  return (
    <div
      style={{
        width: '100%',
        minHeight: '100vh',
        boxSizing: 'border-box',
        display: 'flex',
        justifyContent: 'center',
        padding: '32px 16px',
        background: color.bg.base,
      }}
    >
      <style>{STYLES}</style>
      <div
        style={{
          width: '100%',
          maxWidth: screen === 'ranking' ? 720 : 560,
          display: 'flex',
          flexDirection: 'column',
          gap: 20,
          margin: 'auto 0',
        }}
      >
        {screen === 'ranking' && (
          <>
            <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <h1 style={{ ...textStyle('24/title/semibold'), color: color.text.primary, margin: 0 }}>
                가사 빨리 치기 ⌨️ 실시간 랭킹
              </h1>
              <LiveBadge failed={boardsFailed} />
            </header>
            <p style={{ ...textStyle('13/body/reg'), color: color.text.secondary, margin: '-8px 0 0', wordBreak: 'keep-all' }}>
              {profileLine} · 도전할 문장을 눌러 주세요.
            </p>

            {offline && (
              <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: 0, wordBreak: 'keep-all' }}>
                랭킹 서버에 연결하지 못했어요. 연습 판으로 도전할 수 있어요(랭킹에는 올라가지 않고, 최고 기록은 이 기기에만 남아요).
              </p>
            )}
            {shownBoards === null && (
              <p style={{ ...textStyle('15/body/reg'), color: color.text.tertiary, margin: 0, textAlign: 'center' }}>
                랭킹을 불러오는 중이에요…
              </p>
            )}
            {shownBoards !== null && (
              <div className="typing-boxes">
                {shownBoards.map((b, i) => (
                  <PhraseBox
                    key={b.phraseId}
                    board={b}
                    index={i + 1}
                    myName={myName}
                    onPick={() => challenge(offline ? null : b.phraseId, b.phrase)}
                  />
                ))}
              </div>
            )}
          </>
        )}

        {screen === 'play' && (
          <>
            <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <button type="button" onClick={openRanking} style={backButton}>
                ← 실시간 랭킹
              </button>
              <span style={{ ...textStyle('12/caption/semibold'), color: color.text.secondary }}>
                {phraseNo > 0 ? `${phraseNo}번 문장` : '연습 판'}
              </span>
            </header>

            {/* 실시간 기록 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
              <Stat label="타수 (분당)" value={showCpm > 0 ? String(showCpm) : '-'} />
              <Stat label="입력 시간" value={startAt !== null ? formatSeconds(showMs) : '0.0초'} />
              <Stat label="내 최고 타수" value={String(best || '-')} />
            </div>

            {/* 진행 막대 */}
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              style={{ height: 8, borderRadius: 4, background: color.surface['form-grey-weak-a'], overflow: 'hidden' }}
            >
              <div
                style={{
                  width: `${progress}%`,
                  height: '100%',
                  borderRadius: 4,
                  background: color.surface['form-blue'],
                  transition: 'width 120ms ease-out',
                }}
              />
            </div>

            {/* 따라 칠 문장: 맞게 친 글자는 진하게, 틀린 글자는 빨갛게, 칠 차례 글자에는 깜박이는 밑줄 */}
            <div
              onClick={() => inputRef.current?.focus()}
              style={{
                background: color.surface.card,
                boxShadow: shadow['default-large'],
                borderRadius: 20,
                padding: '28px 24px',
                minHeight: 96,
                cursor: 'text',
              }}
            >
              {round ? (
                <p
                  aria-label={target}
                  style={{
                    ...textStyle('24/title/semibold'),
                    fontSize: 'clamp(20px, 5.4vw, 26px)',
                    lineHeight: 1.75,
                    margin: 0,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'keep-all',
                    textAlign: 'center',
                  }}
                >
                  {chars.map((ch, i) => {
                    const s = states[i]
                    const isCursor = i === cursor
                    return (
                      <span
                        key={i}
                        aria-hidden="true"
                        style={{
                          color: s === 'ok' ? color.text.primary : s === 'bad' ? color.text.red : color.text.quaternary,
                          background: s === 'bad' ? color.surface['form-red-weak-a'] : undefined,
                          borderRadius: 4,
                          borderBottom: isCursor ? `3px solid ${color.border.blue}` : '3px solid transparent',
                          // @ts-expect-error CSS 변수는 style 타입에 없다
                          '--caret': color.border.blue,
                          animation: isCursor && focused ? 'typing-caret 1s step-end infinite' : undefined,
                        }}
                      >
                        {ch}
                      </span>
                    )
                  })}
                </p>
              ) : (
                <p style={{ ...textStyle('15/body/reg'), color: color.text.tertiary, margin: 0, textAlign: 'center' }}>
                  문장을 가져오는 중이에요…
                </p>
              )}
            </div>

            {/* 입력창 */}
            <input
              ref={inputRef}
              value={typed}
              onChange={onChange}
              onKeyDown={onKeyDown}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onPaste={(e) => e.preventDefault()}
              onDrop={(e) => e.preventDefault()}
              readOnly={!round}
              placeholder="여기에 입력하세요"
              aria-label="따라 칠 문장 입력"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              style={{
                ...textStyle('16/title/semibold'),
                width: '100%',
                boxSizing: 'border-box',
                padding: '14px 16px',
                borderRadius: 14,
                border: `2px solid ${focused ? color.border.blue : color.border['default-a']}`,
                background: color.surface.card,
                color: color.text.primary,
                outline: 'none',
                transition: 'border-color 120ms',
              }}
            />
            <p
              style={{
                ...textStyle('12/caption/semibold'),
                color: color.text.tertiary,
                margin: 0,
                textAlign: 'center',
                wordBreak: 'keep-all',
              }}
            >
              {round && !online
                ? '랭킹 서버에 연결하지 못해 연습 판이에요 · 최고 기록은 이 기기에만 저장돼요'
                : '첫 글자를 치면 시간이 시작돼요 · Esc로 이 문장을 처음부터 다시 칠 수 있어요'}
            </p>
          </>
        )}

        {screen === 'result' && finished && (
          <>
            <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <h1 style={{ ...textStyle('24/title/semibold'), color: color.text.primary, margin: 0 }}>완료! 👏</h1>
              <span style={{ ...textStyle('12/caption/semibold'), color: color.text.secondary }}>
                {phraseNo > 0 ? `${phraseNo}번 문장` : '연습 판'}
              </span>
            </header>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
              <Stat label="타수 (분당)" value={showCpm > 0 ? String(showCpm) : '-'} highlight />
              <Stat label="입력 시간" value={formatSeconds(showMs)} highlight />
              <Stat label="내 최고 타수" value={String(Math.max(best, shown?.bestCpm ?? 0) || '-')} />
            </div>

            <div
              role="status"
              style={{
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                animation: 'typing-pop 240ms ease-out',
              }}
            >
              {finished.plausible ? (
                <>
                  <p style={{ ...textStyle('20/title/semibold'), color: color.text.primary, margin: 0, wordBreak: 'keep-all' }}>
                    {shown ? describeOutcome(shown).headline : finished.record ? '🎉 새 기록이에요!' : '잘했어요!'}
                  </p>
                  <p style={{ ...textStyle('15/body/reg'), color: color.text.secondary, margin: 0, wordBreak: 'keep-all' }}>
                    {shown ? (
                      describeOutcome(shown).detail
                    ) : (
                      <>
                        {formatSeconds(showMs)} 동안 분당 <strong style={{ color: color.text.primary }}>{showCpm}타</strong>
                      </>
                    )}
                  </p>
                </>
              ) : (
                <p style={{ ...textStyle('15/body/reg'), color: color.text.secondary, margin: 0, wordBreak: 'keep-all' }}>
                  사람이 칠 수 있는 속도를 넘어서 이번 판은 기록으로 인정되지 않아요. 직접 쳐서 다시 도전해 주세요.
                </p>
              )}
              {submit.status === 'sending' && (
                <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: 0 }}>랭킹에 올리는 중…</p>
              )}
              {submit.status === 'error' && (
                <p style={{ ...textStyle('13/body/reg'), color: color.text.red, margin: 0, wordBreak: 'keep-all' }}>
                  {submit.message}
                </p>
              )}
              {online && finished.plausible && stop !== null && submit.status === 'idle' && (
                <p style={{ ...textStyle('13/body/reg'), color: color.text.secondary, margin: 0, wordBreak: 'keep-all' }}>
                  {profile
                    ? '이 기록을 랭킹에 올릴 수 있어요. 더 높은 기록일 때만 순위가 바뀌어요.'
                    : '로그인한 b.stage 프로필 닉네임으로 이 기록을 랭킹에 올릴 수 있어요. 더 높은 기록일 때만 순위가 바뀌어요.'}
                </p>
              )}
              {!online && (
                <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: 0, wordBreak: 'keep-all' }}>
                  랭킹 서버에 연결하지 못해 연습 판으로 진행했어요. 이 기록은 이 기기에만 남아요.
                </p>
              )}
              {canSubmitNow && (
                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  <button type="button" onClick={() => round && void joinRanking(round)} style={primaryButton}>
                    {profile ? '랭킹에 올리기' : '내 프로필 닉네임으로 랭킹에 올리기'}
                  </button>
                </div>
              )}
            </div>

            {/* 이 문장의 실시간 랭킹 */}
            {online && (
              <section
                style={{
                  background: color.surface.card,
                  boxShadow: shadow['default-medium'],
                  borderRadius: 20,
                  padding: '18px 18px 10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <h2 style={{ ...textStyle('16/title/semibold'), color: color.text.primary, margin: 0 }}>이 문장 실시간 랭킹</h2>
                  <LiveBadge failed={phraseRowsFailed !== null} />
                </div>
                <p style={{ ...textStyle('13/body/reg'), color: color.text.secondary, margin: '8px 0 6px', wordBreak: 'keep-all' }}>
                  “{round?.phrase}”
                </p>
                {resultRows === null && phraseRowsFailed === null && (
                  <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: '8px 0 12px' }}>불러오는 중…</p>
                )}
                {resultRows === null && phraseRowsFailed !== null && (
                  <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: '8px 0 12px' }}>
                    랭킹을 불러오지 못했어요.
                  </p>
                )}
                {resultRows !== null && resultRows.length === 0 && (
                  <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: '8px 0 12px' }}>
                    이 문장은 아직 기록이 없어요. 첫 기록의 주인공이 되어 보세요!
                  </p>
                )}
                {resultRows !== null && resultRows.length > 0 && (
                  <ol style={{ listStyle: 'none', margin: '4px 0 0', padding: 0 }}>
                    {resultRows.map((row) => (
                      <RankRow key={`${row.rank}-${row.nickname}`} row={row} mine={myName !== null && isNicknameMatch(row.nickname, myName)} />
                    ))}
                  </ol>
                )}
              </section>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={retrySame} style={{ ...secondaryButton, flex: 1 }}>
                같은 문장 다시
              </button>
              <button type="button" ref={goRankingRef} onClick={openRanking} style={{ ...primaryButton, flex: 1 }}>
                도전하기
              </button>
            </div>
            <p style={{ ...textStyle('12/caption/semibold'), color: color.text.tertiary, margin: '-8px 0 0', textAlign: 'center' }}>
              도전하기를 누르면 실시간 랭킹으로 돌아가요
            </p>
          </>
        )}
      </div>
    </div>
  )
}

function LiveBadge({ failed }: { failed: boolean }) {
  return (
    <span
      style={{
        ...textStyle('12/caption/semibold'),
        color: color.text.secondary,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        whiteSpace: 'nowrap',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: failed ? color.text.quaternary : color.text.green,
        }}
      />
      {failed ? '연결 안 됨' : '5초마다 갱신'}
    </span>
  )
}

function PhraseBox({
  board,
  index,
  myName,
  onPick,
}: {
  board: PhraseBoard
  index: number
  myName: string | null
  onPick: () => void
}) {
  const mine = myRankIn(board.ranking, myName)
  const top = board.ranking.slice(0, 3)
  return (
    <button
      type="button"
      className="typing-box"
      onClick={onPick}
      style={{
        textAlign: 'left',
        border: `1px solid ${color.border['default-a']}`,
        borderRadius: 16,
        padding: 14,
        background: color.surface.card,
        boxShadow: shadow['default-small'],
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        color: color.text.primary,
      }}
    >
      <span style={{ ...textStyle('14/body/semibold'), lineHeight: 1.5, wordBreak: 'keep-all', minHeight: 42 }}>
        {index}. {board.phrase}
        {mine > 0 && (
          <span
            style={{
              ...textStyle('11/caption/semibold'),
              marginLeft: 8,
              padding: '2px 8px',
              borderRadius: 8,
              background: color.surface['form-blue-weak-a'],
              color: color.text.blue,
              whiteSpace: 'nowrap',
            }}
          >
            내 {mine}위
          </span>
        )}
      </span>
      <span style={{ borderTop: `1px solid ${color.border['default-a']}`, paddingTop: 8, display: 'block' }}>
        {top.length === 0 ? (
          <span style={{ ...textStyle('12/caption/semibold'), color: color.text.tertiary }}>아직 기록이 없어요</span>
        ) : (
          top.map((row) => {
            const isMe = myName !== null && isNicknameMatch(row.nickname, myName)
            return (
              <span
                key={`${row.rank}-${row.nickname}`}
                style={{
                  ...textStyle('12/caption/semibold'),
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '2px 0',
                  color: isMe ? color.text.blue : color.text.secondary,
                }}
              >
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {row.rank}위 {row.nickname}
                  {isMe ? ' (나)' : ''}
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{row.cpm}타</span>
              </span>
            )
          })
        )}
      </span>
    </button>
  )
}

function RankRow({ row, mine }: { row: RankingRow; mine: boolean }) {
  return (
    <li
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 8px',
        borderRadius: 10,
        background: mine ? color.surface['form-blue-weak-a'] : undefined,
      }}
    >
      <span
        style={{
          ...textStyle('15/title/semibold'),
          width: 28,
          textAlign: 'center',
          color: row.rank <= 3 ? color.text.blue : color.text.secondary,
        }}
      >
        {row.rank <= 3 ? ['🥇', '🥈', '🥉'][row.rank - 1] : row.rank}
      </span>
      <span
        style={{
          ...textStyle('15/body/reg'),
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          color: color.text.primary,
        }}
      >
        {row.nickname}
        {mine ? ' (나)' : ''}
      </span>
      <span style={{ ...textStyle('15/title/semibold'), color: color.text.primary, fontVariantNumeric: 'tabular-nums' }}>
        {row.cpm}타
      </span>
    </li>
  )
}

const buttonBase = {
  ...textStyle('14/body/semibold'),
  border: 'none',
  borderRadius: 12,
  padding: '12px 18px',
  cursor: 'pointer',
} as const

const primaryButton = {
  ...buttonBase,
  background: color.surface['form-blue'],
  color: color.text['invert-a'],
} as const

const secondaryButton = {
  ...buttonBase,
  background: color.surface['form-grey-weak-a'],
  color: color.text.primary,
} as const

const backButton = {
  ...textStyle('14/body/semibold'),
  border: 'none',
  background: 'none',
  padding: 0,
  cursor: 'pointer',
  color: color.text.secondary,
} as const

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div
      style={{
        background: color.surface.card,
        boxShadow: shadow['default-small'],
        borderRadius: 16,
        padding: '14px 8px',
        textAlign: 'center',
      }}
    >
      <div style={{ ...textStyle('12/caption/semibold'), color: color.text.secondary }}>{label}</div>
      <div
        style={{
          ...textStyle('24/title/semibold'),
          color: highlight ? color.text.blue : color.text.primary,
          marginTop: 4,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {value}
      </div>
    </div>
  )
}

createTemplate(MinigameTypingTemplate, {
  name: 'ariana-test-minigame-typing',
})
