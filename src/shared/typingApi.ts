// 가사 빨리 치기 랭킹 서버 호출 — 화면(React)과 분리해 두어 npm test로 검증한다.
// 서버: 뷰어 수와 같은 hosting 앱(ariana-test-viewers-server)의 `/api/typing/*`. 시간·타수는 서버가 재고,
// 문장도 서버가 정한다. 화면이 보내는 것은 "첫 글자를 쳤다"는 신호와 다 친 글자, b.stage 프로필의 닉네임·id뿐이다.

// 테스트(node --experimental-strip-types)가 그대로 읽도록 가져오는 경로에 .ts를 붙인다.
import { VIEWERS_SERVER_URL, VIEWERS_SPACE_ID, normalizeServerUrl, resolveFetch } from './viewers/viewersApi.ts'
import type { FetchLike } from './viewers/viewersApi.ts'

export const TYPING_SERVER_URL = VIEWERS_SERVER_URL
export const TYPING_SPACE_ID = VIEWERS_SPACE_ID

/** 서버가 내는 문장 하나. phraseId는 문장 글자의 해시라서, 순위는 phraseId마다 따로 매겨진다. */
export interface PhraseInfo {
  phraseId: string
  phrase: string
}

export interface TypingRound extends PhraseInfo {
  roundId: string
}

/** 서버가 시계를 멈춘 결과: 다 쳤다는 신호가 도착한 순간의 시간·타수(아직 랭킹에는 올라가지 않았다) */
export interface TypingStop {
  phraseId: string
  cpm: number
  ms: number
}

/** 랭킹에 올린 결과 */
export interface TypingResult {
  phraseId: string
  cpm: number
  ms: number
  isBest: boolean
  bestCpm: number
  rank: number
}

export interface RankingRow {
  rank: number
  nickname: string
  cpm: number
}

export class TypingHttpError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(`typing server responded ${status} ${code}`)
    this.status = status
    this.code = code
  }
}

// 랭킹에 쓸 수 있는 닉네임인지는 서버가 정한다(길이·문자·금지 낱말). 화면은 프로필 닉네임을 그대로 보내고, 거부되면 그 결과를 따른다.

/** 랭킹 표시 이름 비교(대소문자·공백 무시): 내 줄을 강조할 때 쓴다. */
export function isNicknameMatch(a: string, b: string): boolean {
  const key = (s: string) => s.normalize('NFC').replace(/\s+/g, '').toLowerCase()
  return key(a) !== '' && key(a) === key(b)
}

/** 랭킹 줄들 중 내 닉네임의 순위(없으면 0). 시작 화면은 상위 몇 명만 받아 오므로 그 안에 없으면 0이다. */
export function myRankIn(ranking: readonly { rank: number; nickname: string }[], nickname: string | null): number {
  if (!nickname) return 0
  const mine = ranking.find((row) => isNicknameMatch(row.nickname, nickname))
  return mine ? mine.rank : 0
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

const isPhraseId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}$/.test(v)
const isPhraseText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100

export function parsePhrase(value: unknown): PhraseInfo | null {
  if (!isObject(value)) return null
  const { phraseId, phrase } = value
  if (!isPhraseId(phraseId) || !isPhraseText(phrase)) return null
  return { phraseId, phrase }
}

export function parsePhrases(value: unknown): PhraseInfo[] | null {
  if (!isObject(value) || !Array.isArray(value.phrases)) return null
  const list: PhraseInfo[] = []
  for (const item of value.phrases) {
    const phrase = parsePhrase(item)
    if (!phrase) return null
    list.push(phrase)
  }
  return list
}

export function parseRound(value: unknown): TypingRound | null {
  if (!isObject(value)) return null
  const phrase = parsePhrase(value)
  const { roundId } = value
  if (!phrase || typeof roundId !== 'string' || !/^[0-9a-f-]{36}$/.test(roundId)) return null
  return { roundId, ...phrase }
}

export function parseStop(value: unknown): TypingStop | null {
  if (!isObject(value)) return null
  const { phraseId, cpm, ms } = value
  if (!isPhraseId(phraseId) || !isCount(cpm) || !isCount(ms)) return null
  return { phraseId, cpm, ms }
}

export function parseResult(value: unknown): TypingResult | null {
  if (!isObject(value)) return null
  const { phraseId, cpm, ms, isBest, bestCpm, rank } = value
  if (!isPhraseId(phraseId)) return null
  if (!isCount(cpm) || !isCount(ms) || !isCount(bestCpm) || !isCount(rank) || typeof isBest !== 'boolean') return null
  return { phraseId, cpm, ms, isBest, bestCpm, rank }
}

export interface PhraseRanking {
  phraseId: string
  rows: RankingRow[]
}

function parseRows(value: unknown): RankingRow[] | null {
  if (!Array.isArray(value)) return null
  const rows: RankingRow[] = []
  for (const row of value) {
    if (!isObject(row)) return null
    const { rank, nickname, cpm } = row
    if (!isCount(rank) || typeof nickname !== 'string' || !isCount(cpm)) return null
    rows.push({ rank, nickname, cpm })
  }
  return rows
}

export function parseRanking(value: unknown): PhraseRanking | null {
  if (!isObject(value) || !isPhraseId(value.phraseId)) return null
  const rows = parseRows(value.ranking)
  return rows ? { phraseId: value.phraseId, rows } : null
}

/** 실시간 랭킹 시작 화면의 문장 박스 하나: 문장과 그 문장의 상위 순위 */
export interface PhraseBoard extends PhraseInfo {
  ranking: RankingRow[]
}

export function parseOverview(value: unknown): PhraseBoard[] | null {
  if (!isObject(value) || !Array.isArray(value.phrases)) return null
  const boards: PhraseBoard[] = []
  for (const item of value.phrases) {
    const phrase = parsePhrase(item)
    const rows = isObject(item) ? parseRows(item.ranking) : null
    if (!phrase || !rows) return null
    boards.push({ ...phrase, ranking: rows })
  }
  return boards
}

/** 서버 오류를 팬에게 보여 줄 말로 바꾼다. 서버 코드 문자열은 화면에 그대로 내보내지 않는다. */
export function describeError(error: unknown): string {
  if (!(error instanceof TypingHttpError)) return '랭킹 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.'
  switch (error.code) {
    case 'invalid_nickname':
      return '프로필 닉네임을 랭킹에 쓸 수 없어요(길이나 문자 때문이에요). 프로필 닉네임을 바꾼 뒤 다시 시도해 주세요.'
    case 'member_required':
      return '프로필 정보를 확인하지 못해 랭킹에 올리지 못했어요. 다시 시도해 주세요.'
    case 'too_many_requests':
      return '너무 빨리 다시 올렸어요. 잠깐 뒤에 다시 눌러 주세요.'
    case 'too_fast':
      return '사람이 칠 수 없는 속도라 기록에 올리지 않았어요.'
    case 'round_expired':
      return '시간이 너무 오래 걸려 이번 판은 기록에 올리지 못했어요.'
    case 'text_mismatch':
      return '입력한 글자가 문장과 달라 기록에 올리지 못했어요.'
    case 'phrase_not_found':
      return '없어진 문장이에요. 다른 문장을 골라 주세요.'
    case 'already_claimed':
      return '이미 랭킹에 올린 기록이에요.'
    case 'not_finished':
    case 'round_finished':
    case 'round_not_found':
      return '이미 끝난 판이에요. 다음 문장으로 다시 도전해 주세요.'
    default:
      return '기록을 올리지 못했어요. 잠시 뒤 다시 시도해 주세요.'
  }
}

/**
 * 랭킹에 올린 결과를 팬에게 보여 줄 말. 서버는 사람·문장마다 최고 기록 하나만 남기므로,
 * 이번 기록이 더 높을 때만 순위가 바뀌고 아니면 기존 최고 기록이 그대로 유지된다.
 */
export function describeOutcome(result: TypingResult): { headline: string; detail: string } {
  const seconds = (result.ms / 1000).toFixed(1)
  if (result.isBest) {
    return {
      headline: '🎉 이 문장 내 최고 기록이에요!',
      detail: `${seconds}초 동안 분당 ${result.cpm}타 · 이 문장 ${result.rank}위`,
    }
  }
  return {
    headline: '완료! 👏',
    detail: `이번 ${result.cpm}타 · 내 최고 ${result.bestCpm}타가 그대로 유지돼요 · 이 문장 ${result.rank}위`,
  }
}

/** 같은 판을 다시 올려 볼 수 있는 오류인지(서버가 라운드를 소모하지 않은 경우: 잦은 요청·서버 문제·연결 실패·프로필 정보 누락·닉네임 거부) */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof TypingHttpError)) return true // 연결 실패 등
  return (
    error.code === 'invalid_nickname' ||
    error.code === 'member_required' ||
    error.code === 'too_many_requests' ||
    error.status >= 500
  )
}

/** 랭킹에 올릴 때 서버로 보내는 프로필 정보 */
export interface Contender {
  nickname: string
  memberId: string
}

export interface TypingApi {
  phrases(): Promise<PhraseInfo[]>
  /** phraseId를 주면 그 문장으로, 없으면 서버가 무작위 문장으로 한 판을 시작한다 */
  createRound(phraseId?: string): Promise<TypingRound>
  begin(roundId: string): Promise<void>
  /** 다 쳤다고 알린다: 서버가 이 순간 시계를 멈추고 시간·타수를 정한다. 이름은 아직 필요 없다. */
  finish(roundId: string, text: string): Promise<TypingStop>
  /** 시계가 멈춘 판에 프로필 닉네임·id를 붙여 랭킹에 올린다(시간·타수는 멈춘 순간의 값 그대로) */
  claim(roundId: string, who: Contender): Promise<TypingResult>
  /** 그 문장의 상위 순위(같은 문장끼리만 비교한다) */
  ranking(phraseId: string, limit?: number): Promise<RankingRow[]>
  /** 모든 문장의 상위 순위를 한 번에(실시간 랭킹 시작 화면) */
  overview(limit?: number): Promise<PhraseBoard[]>
}

export function createTypingApi(opts: { serverUrl: string; spaceId: string; fetchFn: FetchLike }): TypingApi {
  const base = normalizeServerUrl(opts.serverUrl)

  async function call(path: string, init: RequestInit): Promise<unknown> {
    if (!base) throw new Error('typing server url is not configured')
    const res = await opts.fetchFn(`${base}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', 'X-Bmf-Space-Id': opts.spaceId },
    })
    if (!res.ok) {
      let code = 'error'
      try {
        const body: unknown = await res.json()
        if (isObject(body) && typeof body.error === 'string') code = body.error
      } catch {
        // 본문이 없거나 JSON이 아니면 코드는 'error'
      }
      throw new TypingHttpError(res.status, code)
    }
    return res.json()
  }

  const post = (path: string, body?: unknown) =>
    call(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })

  return {
    async phrases() {
      const list = parsePhrases(await call('/api/typing/phrases', { method: 'GET' }))
      if (!list) throw new Error('unexpected typing response')
      return list
    },
    async createRound(phraseId) {
      if (phraseId !== undefined && !isPhraseId(phraseId)) throw new Error('invalid phrase id')
      const round = parseRound(await post('/api/typing/rounds', phraseId === undefined ? undefined : { phraseId }))
      if (!round) throw new Error('unexpected typing response')
      return round
    },
    async begin(roundId) {
      await post(`/api/typing/rounds/${encodeURIComponent(roundId)}/begin`)
    },
    async finish(roundId, text) {
      const stop = parseStop(await post(`/api/typing/rounds/${encodeURIComponent(roundId)}/finish`, { text }))
      if (!stop) throw new Error('unexpected typing response')
      return stop
    },
    async claim(roundId, who) {
      const body = { nickname: who.nickname, memberId: who.memberId }
      const result = parseResult(await post(`/api/typing/rounds/${encodeURIComponent(roundId)}/claim`, body))
      if (!result) throw new Error('unexpected typing response')
      return result
    },
    async ranking(phraseId, limit = 10) {
      if (!isPhraseId(phraseId)) throw new Error('invalid phrase id')
      const n = Math.min(Math.max(Math.trunc(limit), 1), 50)
      const parsed = parseRanking(await call(`/api/typing/ranking?phraseId=${phraseId}&limit=${n}`, { method: 'GET' }))
      // 다른 문장의 순위가 섞여 들어오면 쓰지 않는다
      if (!parsed || parsed.phraseId !== phraseId) throw new Error('unexpected typing response')
      return parsed.rows
    },
    async overview(limit = 10) {
      const n = Math.min(Math.max(Math.trunc(limit), 1), 50)
      const boards = parseOverview(await call(`/api/typing/overview?limit=${n}`, { method: 'GET' }))
      if (!boards) throw new Error('unexpected typing response')
      return boards
    },
  }
}

/** 화면에서 쓰는 기본 API: 격리 상자에서는 플랫폼이 넣는 `__bstage_fetch__`를 요청 시점에 찾아 쓴다. */
export function defaultTypingApi(): TypingApi {
  return createTypingApi({
    serverUrl: TYPING_SERVER_URL,
    spaceId: TYPING_SPACE_ID,
    fetchFn: (input, init) => resolveFetch()(input, init),
  })
}
