import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { BstageLocaleProvider, createTemplate, useLocale, useMessages } from '@bstage-sdk/react'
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
  medalOf,
  myRankIn,
  uiLangOf,
} from '../../shared/typingApi'
import type {
  PhraseBoard,
  ProfileTiming,
  RankingRow,
  TypingApi,
  TypingResult,
  TypingStop,
  UiLang,
} from '../../shared/typingApi'
import { ProfileError, describeProfileError, loadProfile } from '../../shared/typingProfile'
import type { TypingProfile } from '../../shared/typingProfile'
import { client } from '../../shared/client'
import { loadTypingSettings } from '../../shared/loadTypingSettings'
import { adjustRank, applyHidden, visiblePhrases } from '../../shared/typingSettings'
import type { TypingSettings } from '../../shared/typingSettings'

// 가사 빨리 치기 — 한 화면씩 바뀐다.
//   1) 실시간 랭킹(시작 화면): 문장 박스마다 그 문장의 상위 순위(1~3위는 메달)가 5초마다 갱신된다. 박스를 누르면 바로 도전한다.
//   2) 도전: 문장을 그대로 따라 친다. 첫 글자에서 시간이 시작되고, 문장이 정확히 같아지면 끝난다.
//   3) 결과: 내 기록과 그 문장의 실시간 랭킹. "도전하기"를 누르면 1)로 돌아간다.
// 문장과 시간은 서버가 정하고 잰다(다 친 순간 서버 시계가 멈춘다). 순위는 문장마다 따로 매긴다.
//
// 운영자 설정(문장 목록·노출 수·내 순위 표시 시점·숨긴 이름)은 어드민 /typing-game-settings가 b.stage 저장소(custom-template-data)에
// 저장하고, 이 화면이 읽는다(관리 키 없음). 설정이 있으면 그 문장 글자로 판을 열고(서버가 시간을 잰다) 순위도 그 문장들로 받는다.
// 설정이 없으면 랭킹 서버의 기본 문장·설정을 쓴다. 숨긴 이름은 순위에서 빼고 순위를 다시 매긴다(서버 기록은 남는다).
//
// 랭킹 이름은 로그인한 b.stage 회원의 프로필 닉네임이다. 프로필을 언제 읽을지는 관리 페이지에서 정한다:
//   - 'enter'(기본): 들어오자마자 읽어 '(나)'·'내 N위'를 바로 보여 준다. 로그인 안 한 방문자에게는 사이트가 로그인 팝업을 띄운다.
//   - 'finish': 문장을 다 친 뒤 읽는다(들어올 때 팝업 없음).
// 어느 쪽이든 다 치면 버튼 없이 자동으로 랭킹에 올린다(서버는 사람·문장마다 최고 기록 하나만 남긴다).
// 프로필은 한 방문에 한 번만 읽는다 — 로그인이 필요하다고 나오면 다시 부르지 않는다(팝업이 반복되지 않게). 팬이 "다시 올리기"를
// 누를 때만 다시 읽는다. (이전에는 "로그인했던 기기" 힌트를 localStorage에 남겼지만, 라이브 팬 화면은 격리 프레임이라
// localStorage를 쓸 수 없어 힌트가 남지 않았다 — 그래서 들어올 때 내 순위가 안 보이고 자동 올리기도 안 되던 문제를 고쳤다.)
// 서버에 연결하지 못하면 이 기기의 연습 문장으로 도전할 수 있고(랭킹 미등록), 최고 기록은 이 기기에만 남는다(막힌 환경에서는 이번 방문만).
// 색: 버튼·강조는 스테이지 컬러(color.picker.*), 나머지 배경·글자·테두리는 디자인 토큰(라이트/다크는 스테이지 설정을 따른다).
// 문구: useLocale().current를 따른다(한국어 외의 언어는 영어).

const LIVE_MIN_MS = 800 // 이보다 짧을 땐 타수가 튀어서 "-"로 둔다
// 입력 이벤트에서 시각을 잰다(렌더 중에는 부르지 않는다)
const clockNow = () => performance.now()
const REFRESH_MS = 5000 // 실시간 랭킹 갱신 간격

const KO = {
  title: '가사 빨리 치기 ⌨️ 실시간 랭킹',
  pickHint: '도전할 문장을 눌러 주세요.',
  nameLabel: '랭킹 이름:',
  profileSuffix: '(b.stage 프로필)',
  profileLoading: '내 프로필을 확인하는 중…',
  autoNote: '다 치면 로그인한 b.stage 프로필 닉네임으로 기록이 자동으로 올라가요.',
  loginNeeded: '로그인하면 b.stage 프로필 닉네임으로 기록이 자동으로 올라가요.',
  offline: '랭킹 서버에 연결하지 못했어요. 연습 판으로 도전할 수 있어요(랭킹에는 올라가지 않고, 최고 기록은 이 기기에만 남아요).',
  loadingRanking: '랭킹을 불러오는 중이에요…',
  back: '← 실시간 랭킹',
  phraseNo: '{{n}}번 문장',
  practice: '연습 판',
  statCpm: '타수 (분당)',
  statTime: '입력 시간',
  statBest: '내 최고 타수',
  seconds: '{{s}}초',
  fetchingPhrase: '문장을 가져오는 중이에요…',
  placeholder: '여기에 입력하세요',
  inputLabel: '따라 칠 문장 입력',
  playHint: '첫 글자를 치면 시간이 시작돼요 · Esc로 이 문장을 처음부터 다시 칠 수 있어요',
  practiceHint: '랭킹 서버에 연결하지 못해 연습 판이에요 · 최고 기록은 이 기기에만 저장돼요',
  done: '완료! 👏',
  newRecord: '🎉 새 기록이에요!',
  nice: '잘했어요!',
  localResult: '{{time}} 동안 분당 {{cpm}}타',
  notPlausible: '사람이 칠 수 있는 속도를 넘어서 이번 판은 기록으로 인정되지 않아요. 직접 쳐서 다시 도전해 주세요.',
  sending: '랭킹에 올리는 중…',
  offlineResult: '랭킹 서버에 연결하지 못해 연습 판으로 진행했어요. 이 기록은 이 기기에만 남아요.',
  retryPost: '다시 올리기',
  thisRanking: '이 문장 실시간 랭킹',
  loading: '불러오는 중…',
  rankingFailed: '랭킹을 불러오지 못했어요.',
  firstRecord: '이 문장은 아직 기록이 없어요. 첫 기록의 주인공이 되어 보세요!',
  sameAgain: '같은 문장 다시',
  challenge: '도전하기',
  challengeHint: '도전하기를 누르면 실시간 랭킹으로 돌아가요',
  live: '5초마다 갱신',
  disconnected: '연결 안 됨',
  myRank: '내 {{n}}위',
  noRecords: '아직 기록이 없어요',
  rankN: '{{n}}위',
  me: '(나)',
  cpm: '{{n}}타',
}

const EN: typeof KO = {
  title: 'Lyrics Speed Typing ⌨️ Live Ranking',
  pickHint: 'Tap a line to take the challenge.',
  nameLabel: 'Ranking name:',
  profileSuffix: '(b.stage profile)',
  profileLoading: 'Checking your profile…',
  autoNote: 'When you finish, your record is posted automatically under your b.stage profile nickname.',
  loginNeeded: 'Log in and your records will be posted automatically under your b.stage profile nickname.',
  offline: "Couldn't reach the ranking server. You can still practice (not ranked; your best stays on this device).",
  loadingRanking: 'Loading the ranking…',
  back: '← Live ranking',
  phraseNo: 'Line {{n}}',
  practice: 'Practice',
  statCpm: 'Speed (CPM)',
  statTime: 'Time',
  statBest: 'My best',
  seconds: '{{s}}s',
  fetchingPhrase: 'Getting a line…',
  placeholder: 'Type here',
  inputLabel: 'Type the line',
  playHint: 'The timer starts at your first keystroke · Press Esc to restart this line',
  practiceHint: "Practice round (couldn't reach the ranking server) · your best is saved on this device only",
  done: 'Done! 👏',
  newRecord: '🎉 New record!',
  nice: 'Nice!',
  localResult: '{{cpm}} CPM in {{time}}',
  notPlausible: "That speed isn't humanly possible, so this round doesn't count. Please type it yourself and try again.",
  sending: 'Posting to the ranking…',
  offlineResult: "Played as practice (couldn't reach the ranking server). This record stays on this device only.",
  retryPost: 'Try again',
  thisRanking: 'Live ranking for this line',
  loading: 'Loading…',
  rankingFailed: "Couldn't load the ranking.",
  firstRecord: 'No records on this line yet. Be the first!',
  sameAgain: 'Same line again',
  challenge: 'Challenge',
  challengeHint: 'Challenge takes you back to the live ranking',
  live: 'Updates every 5s',
  disconnected: 'Offline',
  myRank: 'My #{{n}}',
  noRecords: 'No records yet',
  rankN: '#{{n}}',
  me: '(me)',
  cpm: '{{n}} CPM',
}

// 한국어 외의 언어는 영어 문구를 쓴다(uiLangOf와 같은 규칙)
const MESSAGES = { ko: KO, en: EN, ja: EN, 'zh-CN': EN, 'zh-TW': EN, es: EN, vi: EN }

type T = ReturnType<typeof useMessages<typeof MESSAGES>>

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
    // 저장이 막힌 환경(격리 프레임·시크릿 모드 등)에서는 이번 방문 동안만 유지된다
  }
}

interface Round {
  phrase: string
  phraseId: string | null // null이면 서버 없이 이 기기에서만 도는 연습 판
  roundId: string | null
}

// 새 판: 서버에서 받고, 안 되면 이 기기의 연습 판으로 대신한다. 실패하지 않는다.
// byText = 운영자 설정(b.stage 저장소)의 문장이면 문장 글자로 판을 연다(서버 기본 목록에 없는 문장일 수 있다).
async function fetchRound(api: TypingApi, phraseId: string | null, phrase: string, byText: boolean): Promise<Round> {
  if (phraseId === null) return { phrase, phraseId: null, roundId: null }
  try {
    const r = byText ? await api.createRoundFor(phrase) : await api.createRound(phraseId)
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

// 이번 방문에서 프로필을 읽은 상태
type ProfileState =
  | { status: 'idle' } // 아직 안 읽음
  | { status: 'loading' }
  | { status: 'ready'; profile: TypingProfile }
  | { status: 'login_required' }
  | { status: 'failed' }

type ProfileOutcome = { ok: true; profile: TypingProfile } | { ok: false; error: unknown }

const STYLES = `
@keyframes typing-caret { 0%, 100% { border-bottom-color: var(--caret, currentColor) } 50% { border-bottom-color: transparent } }
@keyframes typing-pop { 0% { transform: scale(.96); opacity: 0 } 100% { transform: scale(1); opacity: 1 } }
.typing-boxes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px }
@media (max-width: 560px) { .typing-boxes { grid-template-columns: minmax(0, 1fr) } }
.typing-box { position: relative }
.typing-box::after { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; background: transparent }
.typing-box:hover::after { background: ${color.overlay['hover-a']} }
.typing-box:active::after { background: ${color.overlay['press-a']} }
@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important } }
`

export default function MinigameTypingTemplate() {
  return (
    <BstageLocaleProvider>
      <TypingGame />
    </BstageLocaleProvider>
  )
}

function TypingGame() {
  const t = useMessages(MESSAGES)
  const { current } = useLocale()
  const lang: UiLang = uiLangOf(current)
  const api = useMemo(() => defaultTypingApi(), [])
  const [screen, setScreen] = useState<Screen>('ranking')
  const [boards, setBoards] = useState<PhraseBoard[] | null>(null) // 실시간 랭킹(문장 박스). null = 불러오는 중
  const [boardsFailed, setBoardsFailed] = useState(false)
  const [profileTiming, setProfileTiming] = useState<ProfileTiming | null>(null) // 설정을 받기 전에는 null
  // 운영자 설정: undefined = 읽는 중, null = 저장된 설정 없음(서버 기본값), 값 = b.stage 저장소의 설정
  const [settings, setSettings] = useState<TypingSettings | null | undefined>(undefined)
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
  const [profileState, setProfileState] = useState<ProfileState>({ status: 'idle' })
  const [stop, setStop] = useState<TypingStop | null>(null) // 서버가 시계를 멈추고 정한 시간·타수(아직 랭킹에는 안 올라감)
  const [submit, setSubmit] = useState<Submit>({ status: 'idle' })
  const inputRef = useRef<HTMLInputElement | null>(null)
  const goRankingRef = useRef<HTMLButtonElement | null>(null)
  const beginRef = useRef<Promise<unknown> | null>(null)
  const requestRef = useRef(0)
  const profileTaskRef = useRef<Promise<ProfileOutcome> | null>(null)

  const target = round?.phrase ?? ''
  const online = round?.roundId != null
  const targetStrokes = useMemo(() => keystrokeCount(target), [target])
  const myName = profileState.status === 'ready' ? profileState.profile.nickname : null
  const seconds = (ms: number) => t('seconds', { s: (ms / 1000).toFixed(1) })

  // 프로필은 한 방문에 한 번만 읽는다(실패도 기억해 팝업이 반복되지 않게). again=true면 다시 읽는다("다시 올리기"를 눌렀을 때).
  const ensureProfile = (again = false): Promise<ProfileOutcome> => {
    if (profileTaskRef.current && !again) return profileTaskRef.current
    setProfileState({ status: 'loading' })
    const task = loadProfile(() => client.get<unknown>('/account/v1/users')).then(
      (profile): ProfileOutcome => {
        setProfileState({ status: 'ready', profile })
        return { ok: true, profile }
      },
      (error: unknown): ProfileOutcome => {
        const loginRequired = error instanceof ProfileError && error.reason === 'login_required'
        setProfileState({ status: loginRequired ? 'login_required' : 'failed' })
        return { ok: false, error }
      },
    )
    profileTaskRef.current = task
    return task
  }

  // 운영자 설정은 실시간 랭킹 화면에 들어올 때마다 다시 읽는다(어드민에서 바꾼 값이 1분 안에 닿는다)
  useEffect(() => {
    if (screen !== 'ranking') return
    let alive = true
    void loadTypingSettings().then((s) => {
      if (!alive) return
      setSettings(s)
      if (s) setProfileTiming(s.profileTiming)
    })
    return () => {
      alive = false
    }
  }, [screen])

  // 1) 실시간 랭킹: 이 화면이 보이는 동안 5초마다 모든 문장의 상위 순위를 다시 불러온다
  //    설정이 있으면 그 노출 문장들로, 없으면 서버의 기본 목록으로. 설정을 읽는 중에는 기다린다.
  useEffect(() => {
    if (screen !== 'ranking' || settings === undefined) return
    let alive = true
    const phrases = settings ? visiblePhrases(settings) : null
    const load = () => {
      const request = phrases
        ? api.boards(phrases, 10).then((b) => ({ boards: b, timing: null }))
        : api.overview(10).then((o) => ({ boards: o.boards, timing: o.profileTiming }))
      request
        .then((o) => {
          if (!alive) return
          setBoards(o.boards)
          if (o.timing) setProfileTiming(o.timing)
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
  }, [api, screen, refreshTick, settings])

  // 관리에서 '들어오자마자'로 정했으면 랭킹 서버에 연결된 뒤 바로 프로필을 읽어 '(나)'·'내 N위'를 보여 준다
  useEffect(() => {
    // ensureProfile은 ref로 한 방문에 한 번만 실행된다
    if (profileTiming === 'enter' && !profileTaskRef.current) void ensureProfile()
  }, [profileTiming])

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
      setRefreshTick((n) => n + 1) // 방금 올린 기록이 랭킹에 바로 보이게
    } catch (error) {
      setSubmit({ status: 'error', message: describeError(error, lang), retry: isRetryable(error) })
    }
  }

  // 프로필로 기록을 올린다(자동). again=true면 프로필을 다시 읽는다(로그인 후 "다시 올리기").
  const joinRanking = async (r: Round, again = false) => {
    setSubmit({ status: 'sending' })
    const outcome = await ensureProfile(again)
    if (outcome.ok) await claimWith(r, outcome.profile)
    else setSubmit({ status: 'error', message: describeProfileError(outcome.error, lang), retry: true })
  }

  // 다 친 순간 서버에 알려 시계를 멈추고, 버튼 없이 바로 랭킹에 올린다.
  const stopClock = async (r: Round, text: string) => {
    if (r.roundId === null) return
    setSubmit({ status: 'sending' })
    try {
      await beginRef.current // 첫 글자 신호가 서버에 닿은 뒤에 끝 신호를 보낸다
      setStop(await api.finish(r.roundId, text))
    } catch (error) {
      setSubmit({ status: 'error', message: describeError(error, lang), retry: false })
      return
    }
    await joinRanking(r)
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
    setRefreshTick((n) => n + 1)
  }

  // 2) 문장 박스를 누르면 바로 그 문장에 도전한다. phraseId가 null이면 서버 없이 이 기기에서만 도는 연습 판이다.
  const challenge = (phraseId: string | null, phrase: string) => {
    resetPlay()
    setScreen('play')
    const mine = ++requestRef.current
    void fetchRound(api, phraseId, phrase, Boolean(settings)).then((r) => {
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
      t0 = clockNow()
      setStartAt(t0)
      setNow(t0)
      setRunning(true)
      if (round.roundId) beginRef.current = api.begin(round.roundId).catch(() => null)
    }
    setTyped(value)
    if (t0 !== null && isComplete(target, value)) {
      const ms = clockNow() - t0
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
      // 다 친 순간 서버 시계를 멈추고 바로 랭킹에 올린다(프로필을 아직 안 읽었으면 이때 읽는다).
      if (plausible && round.roundId) void stopClock(round, value)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && !finished) {
      e.preventDefault()
      retrySame()
    }
  }

  // 숨긴 이름(운영자 설정)은 순위에서 빼고 다시 매긴다
  const hidden = settings?.hidden ?? []
  const rawResultRows = phraseRows && phraseRows.id === round?.phraseId ? phraseRows.rows : null
  const resultRows = rawResultRows && round?.phraseId ? applyHidden(rawResultRows, round.phraseId, hidden) : rawResultRows

  // 서버가 시계를 멈췄으면(stop) 그 값이, 랭킹에 올렸으면(shown) 그 결과가 최종 값이다. 서버가 없으면 이 기기에서 잰 값.
  const serverResult = submit.status === 'done' ? submit.result : null
  const shown = serverResult
    ? { ...serverResult, rank: adjustRank(serverResult.rank, rawResultRows ?? [], serverResult.phraseId, hidden) }
    : null
  const fixed = shown ?? stop
  const showCpm = fixed ? fixed.cpm : finished ? (finished.plausible ? finished.cpm : 0) : isPlausibleCpm(liveCpm) ? liveCpm : 0
  const showMs = fixed ? fixed.ms : elapsed
  const canRetryPost =
    finished && finished.plausible && round && online && stop !== null && submit.status === 'error' && submit.retry

  // 서버에 연결하지 못했으면 연습 문장(운영자 설정이 있으면 그 문장, 없으면 이 기기의 기본 문장)으로 박스를 만든다(랭킹 없음)
  const practicePhrases = settings ? visiblePhrases(settings) : PHRASES
  const offlineBoards: PhraseBoard[] = practicePhrases.map((phrase, i) => ({ phraseId: `local-${i}`, phrase, ranking: [] }))
  const offline = boards === null && boardsFailed
  const shownBoards = (boards ?? (boardsFailed ? offlineBoards : null))?.map((b) => ({
    ...b,
    ranking: applyHidden(b.ranking, b.phraseId, hidden),
  })) ?? null
  const phraseNo = round?.phraseId && boards ? boards.findIndex((b) => b.phraseId === round.phraseId) + 1 : 0

  const profileLine =
    profileState.status === 'ready' ? (
      <>
        {t('nameLabel')} <strong style={{ color: color.text.primary }}>{profileState.profile.nickname}</strong> {t('profileSuffix')}
      </>
    ) : profileState.status === 'loading' ? (
      t('profileLoading')
    ) : profileState.status === 'login_required' ? (
      t('loginNeeded')
    ) : (
      t('autoNote')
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
        // 띄어쓰기 없이 긴 문장(최대 100자)·이름도 상자 안에서 줄을 바꾼다(keep-all이라도 넘칠 때는 끊는다)
        overflowWrap: 'anywhere',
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
          // 위에서부터 붙인다(세로 가운데 정렬은 사이트 안에서 위쪽이 크게 비어 보였다)
          alignSelf: 'flex-start',
        }}
      >
        {screen === 'ranking' && (
          <>
            <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <h1 style={{ ...textStyle('24/title/semibold'), color: color.text.primary, margin: 0, wordBreak: 'keep-all' }}>
                {/* 운영자가 정한 게임 이름은 그대로 보여 준다(뒤에 아무것도 붙이지 않는다). 없으면 언어별 기본 제목 */}
                {settings?.title ?? t('title')}
              </h1>
              <LiveBadge failed={boardsFailed} t={t} />
            </header>
            <p style={{ ...textStyle('13/body/reg'), color: color.text.secondary, margin: '-8px 0 0', wordBreak: 'keep-all' }}>
              {profileLine} · {t('pickHint')}
            </p>

            {offline && (
              <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: 0, wordBreak: 'keep-all' }}>
                {t('offline')}
              </p>
            )}
            {shownBoards === null && (
              <p style={{ ...textStyle('15/body/reg'), color: color.text.tertiary, margin: 0, textAlign: 'center' }}>
                {t('loadingRanking')}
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
                    t={t}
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
                {t('back')}
              </button>
              <span style={{ ...textStyle('12/caption/semibold'), color: color.text.secondary }}>
                {phraseNo > 0 ? t('phraseNo', { n: phraseNo }) : t('practice')}
              </span>
            </header>

            {/* 실시간 기록 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
              <Stat label={t('statCpm')} value={showCpm > 0 ? String(showCpm) : '-'} />
              <Stat label={t('statTime')} value={seconds(startAt !== null ? showMs : 0)} />
              <Stat label={t('statBest')} value={String(best || '-')} />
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
                  background: color.picker.button,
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
                          borderBottom: isCursor ? `3px solid ${color.picker.button}` : '3px solid transparent',
                          // @ts-expect-error CSS 변수는 style 타입에 없다
                          '--caret': color.picker.button,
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
                  {t('fetchingPhrase')}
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
              placeholder={t('placeholder')}
              aria-label={t('inputLabel')}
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
                border: `2px solid ${focused ? color.picker.button : color.border['default-a']}`,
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
              {round && !online ? t('practiceHint') : t('playHint')}
            </p>
          </>
        )}

        {screen === 'result' && finished && (
          <>
            <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <h1 style={{ ...textStyle('24/title/semibold'), color: color.text.primary, margin: 0 }}>{t('done')}</h1>
              <span style={{ ...textStyle('12/caption/semibold'), color: color.text.secondary }}>
                {phraseNo > 0 ? t('phraseNo', { n: phraseNo }) : t('practice')}
              </span>
            </header>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
              <Stat label={t('statCpm')} value={showCpm > 0 ? String(showCpm) : '-'} highlight />
              <Stat label={t('statTime')} value={seconds(showMs)} highlight />
              <Stat label={t('statBest')} value={String(Math.max(best, shown?.bestCpm ?? 0) || '-')} />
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
                    {shown ? describeOutcome(shown, lang).headline : finished.record ? t('newRecord') : t('nice')}
                  </p>
                  <p style={{ ...textStyle('15/body/reg'), color: color.text.secondary, margin: 0, wordBreak: 'keep-all' }}>
                    {shown ? describeOutcome(shown, lang).detail : t('localResult', { time: seconds(showMs), cpm: showCpm })}
                  </p>
                </>
              ) : (
                <p style={{ ...textStyle('15/body/reg'), color: color.text.secondary, margin: 0, wordBreak: 'keep-all' }}>
                  {t('notPlausible')}
                </p>
              )}
              {submit.status === 'sending' && (
                <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: 0 }}>{t('sending')}</p>
              )}
              {submit.status === 'error' && (
                <p style={{ ...textStyle('13/body/reg'), color: color.text.red, margin: 0, wordBreak: 'keep-all' }}>
                  {submit.message}
                </p>
              )}
              {!online && (
                <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: 0, wordBreak: 'keep-all' }}>
                  {t('offlineResult')}
                </p>
              )}
              {canRetryPost && (
                <div style={{ display: 'flex', justifyContent: 'center' }}>
                  <button type="button" onClick={() => round && void joinRanking(round, true)} style={primaryButton}>
                    {t('retryPost')}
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
                  <h2 style={{ ...textStyle('16/title/semibold'), color: color.text.primary, margin: 0 }}>{t('thisRanking')}</h2>
                  <LiveBadge failed={phraseRowsFailed !== null} t={t} />
                </div>
                <p style={{ ...textStyle('13/body/reg'), color: color.text.secondary, margin: '8px 0 6px', wordBreak: 'keep-all' }}>
                  “{round?.phrase}”
                </p>
                {resultRows === null && phraseRowsFailed === null && (
                  <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: '8px 0 12px' }}>{t('loading')}</p>
                )}
                {resultRows === null && phraseRowsFailed !== null && (
                  <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: '8px 0 12px' }}>
                    {t('rankingFailed')}
                  </p>
                )}
                {resultRows !== null && resultRows.length === 0 && (
                  <p style={{ ...textStyle('13/body/reg'), color: color.text.tertiary, margin: '8px 0 12px' }}>
                    {t('firstRecord')}
                  </p>
                )}
                {resultRows !== null && resultRows.length > 0 && (
                  <ol style={{ listStyle: 'none', margin: '4px 0 0', padding: 0 }}>
                    {resultRows.map((row) => (
                      <RankRow
                        key={`${row.rank}-${row.nickname}`}
                        row={row}
                        mine={myName !== null && isNicknameMatch(row.nickname, myName)}
                        t={t}
                      />
                    ))}
                  </ol>
                )}
              </section>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={retrySame} style={{ ...secondaryButton, flex: 1 }}>
                {t('sameAgain')}
              </button>
              <button type="button" ref={goRankingRef} onClick={openRanking} style={{ ...primaryButton, flex: 1 }}>
                {t('challenge')}
              </button>
            </div>
            <p style={{ ...textStyle('12/caption/semibold'), color: color.text.tertiary, margin: '-8px 0 0', textAlign: 'center' }}>
              {t('challengeHint')}
            </p>
          </>
        )}
      </div>
    </div>
  )
}

function LiveBadge({ failed, t }: { failed: boolean; t: T }) {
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
          background: failed ? color.text.quaternary : color.picker.star,
        }}
      />
      {failed ? t('disconnected') : t('live')}
    </span>
  )
}

function PhraseBox({
  board,
  index,
  myName,
  t,
  onPick,
}: {
  board: PhraseBoard
  index: number
  myName: string | null
  t: T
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
              background: color.picker['button-weak-a'],
              color: color.picker.button,
              whiteSpace: 'nowrap',
            }}
          >
            {t('myRank', { n: mine })}
          </span>
        )}
      </span>
      <span style={{ borderTop: `1px solid ${color.border['default-a']}`, paddingTop: 8, display: 'block' }}>
        {top.length === 0 ? (
          <span style={{ ...textStyle('12/caption/semibold'), color: color.text.tertiary }}>{t('noRecords')}</span>
        ) : (
          top.map((row) => {
            const isMe = myName !== null && isNicknameMatch(row.nickname, myName)
            const medal = medalOf(row.rank)
            return (
              <span
                key={`${row.rank}-${row.nickname}`}
                style={{
                  ...textStyle('12/caption/semibold'),
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: '2px 0',
                  color: isMe ? color.picker.button : color.text.secondary,
                }}
              >
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {medal && (
                    <span aria-hidden="true" style={{ marginRight: 4 }}>
                      {medal}
                    </span>
                  )}
                  {t('rankN', { n: row.rank })} {row.nickname}
                  {isMe ? ` ${t('me')}` : ''}
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{t('cpm', { n: row.cpm })}</span>
              </span>
            )
          })
        )}
      </span>
    </button>
  )
}

function RankRow({ row, mine, t }: { row: RankingRow; mine: boolean; t: T }) {
  const medal = medalOf(row.rank)
  return (
    <li
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 8px',
        borderRadius: 10,
        background: mine ? color.picker['button-weak-a'] : undefined,
      }}
    >
      <span
        aria-label={t('rankN', { n: row.rank })}
        style={{
          ...textStyle('15/title/semibold'),
          width: 28,
          textAlign: 'center',
          color: medal ? color.picker.star : color.text.secondary,
        }}
      >
        {medal || row.rank}
      </span>
      <span
        style={{
          ...textStyle('15/body/reg'),
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          color: mine ? color.picker.button : color.text.primary,
        }}
      >
        {row.nickname}
        {mine ? ` ${t('me')}` : ''}
      </span>
      <span style={{ ...textStyle('15/title/semibold'), color: color.text.primary, fontVariantNumeric: 'tabular-nums' }}>
        {t('cpm', { n: row.cpm })}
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

// 주 버튼은 스테이지 컬러(운영자가 스테이지 디자인에서 고른 버튼 색)를 따른다
const primaryButton = {
  ...buttonBase,
  background: color.picker.button,
  color: color.picker['on-button'],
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
          color: highlight ? color.picker.button : color.text.primary,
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
