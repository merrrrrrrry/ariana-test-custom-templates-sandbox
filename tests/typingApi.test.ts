import assert from 'node:assert/strict'
import {
  TypingHttpError,
  createTypingApi,
  describeError,
  describeOutcome,
  isNicknameMatch,
  isRetryable,
  medalOf,
  myRankIn,
  parseOverview,
  parsePhrases,
  parseProfileTiming,
  parseRanking,
  parseResult,
  parseRound,
  parseStop,
  uiLangOf,
} from '../src/shared/typingApi.ts'

const ID = '123e4567-e89b-12d3-a456-426614174000'
const P0 = 'a1b2c3d4'
const P1 = '0f0e0d0c'

// 내 줄 강조용 이름 비교(대소문자·공백 무시)
assert.equal(isNicknameMatch('Tester One', 'testerone'), true)
assert.equal(isNicknameMatch('메리', '메리2'), false)
assert.equal(isNicknameMatch('', ''), false)

// 응답 모양 검사 — 문장 id가 없거나 모양이 이상하면 쓰지 않는다
assert.deepEqual(parseRound({ roundId: ID, phraseId: P0, phrase: '안녕하세요' }), {
  roundId: ID,
  phraseId: P0,
  phrase: '안녕하세요',
})
assert.equal(parseRound({ roundId: ID, phrase: '안녕하세요' }), null)
assert.equal(parseRound({ roundId: ID, phraseId: 'XYZ', phrase: '안녕' }), null)
assert.equal(parseRound({ roundId: 'x', phraseId: P0, phrase: '안녕' }), null)
assert.equal(parseRound({ roundId: ID, phraseId: P0, phrase: '' }), null)
assert.equal(parseRound(null), null)
assert.deepEqual(parsePhrases({ phrases: [{ phraseId: P0, phrase: '가' }, { phraseId: P1, phrase: '나' }] }), [
  { phraseId: P0, phrase: '가' },
  { phraseId: P1, phrase: '나' },
])
assert.equal(parsePhrases({ phrases: [{ phraseId: P0 }] }), null)
assert.equal(parsePhrases({}), null)
const stopped = { phraseId: P0, cpm: 300, ms: 8000 }
assert.deepEqual(parseStop({ ...stopped, claimable: true }), stopped) // 서버가 덧붙이는 claimable 등은 쓰지 않는다
assert.equal(parseStop({ ...stopped, ms: -1 }), null)
assert.equal(parseStop({ ...stopped, phraseId: 'nope' }), null)
assert.equal(parseStop({ cpm: 300, ms: 8000 }), null)
assert.equal(parseStop(null), null)
const result = { phraseId: P0, cpm: 300, ms: 8000, isBest: true, bestCpm: 300, rank: 1 }
assert.deepEqual(parseResult(result), result)
assert.equal(parseResult({ ...result, isBest: 'yes' }), null)
assert.equal(parseResult({ ...result, cpm: -1 }), null)
assert.equal(parseResult({ ...result, rank: Number.NaN }), null)
assert.equal(parseResult({ ...result, phraseId: undefined }), null)
assert.deepEqual(parseRanking({ phraseId: P0, ranking: [{ rank: 1, nickname: '메리', cpm: 300 }] }), {
  phraseId: P0,
  rows: [{ rank: 1, nickname: '메리', cpm: 300 }],
})
assert.deepEqual(parseRanking({ phraseId: P0, ranking: [] }), { phraseId: P0, rows: [] })
assert.equal(parseRanking({ ranking: [] }), null)
assert.equal(parseRanking({ phraseId: P0, ranking: [{ rank: 1, nickname: 5, cpm: 300 }] }), null)
assert.equal(parseRanking({}), null)

// 전체 문장 랭킹(실시간 랭킹 시작 화면)
const board = (phraseId: string, phrase: string, ranking: unknown) => ({ phraseId, phrase, ranking })
assert.deepEqual(
  parseOverview({
    phrases: [
      board(P0, '가나다', [{ rank: 1, nickname: '메리', cpm: 400 }]),
      board(P1, '라마바', []),
    ],
  }),
  [
    { phraseId: P0, phrase: '가나다', ranking: [{ rank: 1, nickname: '메리', cpm: 400 }] },
    { phraseId: P1, phrase: '라마바', ranking: [] },
  ],
)
assert.equal(parseOverview({ phrases: [board(P0, '가나다', 'x')] }), null) // 순위가 배열이 아님
assert.equal(parseOverview({ phrases: [board('bad', '가나다', [])] }), null) // 문장 id 모양
assert.equal(parseOverview({ phrases: [board(P0, '가나다', [{ rank: 1, nickname: 5, cpm: 1 }])] }), null)
assert.equal(parseOverview({}), null)
assert.equal(parseOverview(null), null)
assert.equal(myRankIn([{ rank: 1, nickname: '번개손' }, { rank: 2, nickname: 'Star Girl' }], 'stargirl'), 2)
assert.equal(myRankIn([{ rank: 1, nickname: '번개손' }], '메리'), 0)
assert.equal(myRankIn([{ rank: 1, nickname: '번개손' }], null), 0)
assert.equal(myRankIn([], '메리'), 0)

// 1~3위 메달, 그 밖은 없음
assert.equal(medalOf(1), '🥇')
assert.equal(medalOf(2), '🥈')
assert.equal(medalOf(3), '🥉')
assert.equal(medalOf(4), '')
assert.equal(medalOf(0), '')

// 내 순위를 읽는 시점(관리 설정): 'finish'만 그대로, 나머지는 기본값 'enter'
assert.equal(parseProfileTiming({ phrases: [], settings: { profileTiming: 'finish' } }), 'finish')
assert.equal(parseProfileTiming({ phrases: [], settings: { profileTiming: 'enter' } }), 'enter')
assert.equal(parseProfileTiming({ phrases: [], settings: { profileTiming: 'later' } }), 'enter')
assert.equal(parseProfileTiming({ phrases: [] }), 'enter') // 옛 서버는 settings가 없다
assert.equal(parseProfileTiming(null), 'enter')

// 화면 문구 언어: 한국어만 한국어, 나머지는 영어
assert.equal(uiLangOf('ko'), 'ko')
assert.equal(uiLangOf('en'), 'en')
assert.equal(uiLangOf('ja'), 'en')
assert.equal(uiLangOf('zh-TW'), 'en')

// 올린 결과 문구: 더 높은 기록이면 갱신, 아니면 기존 최고 기록이 유지된다고 알려 준다
const better = describeOutcome({ phraseId: P0, cpm: 320, ms: 7500, isBest: true, bestCpm: 320, rank: 2 })
assert.ok(better.headline.includes('최고'))
assert.equal(better.detail, '7.5초 동안 분당 320타 · 이 문장 2위')
const worse = describeOutcome({ phraseId: P0, cpm: 280, ms: 8600, isBest: false, bestCpm: 320, rank: 2 })
assert.ok(!worse.headline.includes('최고'))
assert.ok(worse.detail.includes('280타') && worse.detail.includes('최고 320타') && worse.detail.includes('유지'))
assert.ok(worse.detail.includes('2위'))
const betterEn = describeOutcome({ phraseId: P0, cpm: 320, ms: 7500, isBest: true, bestCpm: 320, rank: 2 }, 'en')
assert.ok(betterEn.detail.includes('320') && betterEn.detail.includes('#2'))
assert.ok(!/[가-힣]/.test(betterEn.headline + betterEn.detail)) // 영어 문구에 한글이 섞이지 않는다
assert.ok(!/[가-힣]/.test(describeError(new TypingHttpError(422, 'too_fast'), 'en')))
assert.ok(!/[가-힣]/.test(describeError(new Error('network'), 'en')))

// 오류 문구: 서버 코드 문자열을 그대로 내보내지 않고, 다시 시도해도 되는 오류만 재시도로 본다
assert.ok(!describeError(new TypingHttpError(400, 'invalid_nickname')).includes('invalid_nickname'))
assert.ok(!describeError(new TypingHttpError(400, 'member_required')).includes('member_required'))
assert.notEqual(
  describeError(new TypingHttpError(400, 'member_required')),
  describeError(new TypingHttpError(400, 'invalid_nickname')),
)
assert.notEqual(describeError(new TypingHttpError(422, 'too_fast')), describeError(new TypingHttpError(410, 'round_expired')))
assert.ok(!describeError(new TypingHttpError(404, 'phrase_not_found')).includes('phrase_not_found'))
assert.ok(describeError(new Error('network')).length > 0)
assert.equal(isRetryable(new TypingHttpError(400, 'invalid_nickname')), true)
assert.equal(isRetryable(new TypingHttpError(400, 'member_required')), true)
assert.equal(isRetryable(new TypingHttpError(429, 'too_many_requests')), true)
assert.equal(isRetryable(new TypingHttpError(503, 'busy')), true)
assert.equal(isRetryable(new Error('network')), true)
assert.equal(isRetryable(new TypingHttpError(422, 'text_mismatch')), false)
assert.equal(isRetryable(new TypingHttpError(422, 'too_fast')), false)
assert.equal(isRetryable(new TypingHttpError(409, 'round_finished')), false)

// 호출: 경로·헤더·본문, 오류 코드 전달
const calls: { url: string; init: RequestInit }[] = []
const fakeFetch = (reply: (url: string) => Response) => async (url: string, init?: RequestInit) => {
  calls.push({ url, init: init ?? {} })
  return reply(url)
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

const api = createTypingApi({
  serverUrl: 'https://example.test/',
  spaceId: 'ariana-test',
  fetchFn: fakeFetch((url) => {
    if (url.includes('/api/typing/overview')) return json(200, { phrases: [board(P0, '안녕하세요', [])] })
    if (url.endsWith('/api/typing/boards')) return json(200, { phrases: [board(P0, '안녕하세요', []), board(P1, '반가워요', [])] })
    if (url.endsWith('/api/typing/phrases')) return json(200, { phrases: [{ phraseId: P0, phrase: '안녕하세요' }] })
    if (url.endsWith('/api/typing/rounds')) return json(200, { roundId: ID, phraseId: P0, phrase: '안녕하세요' })
    if (url.endsWith('/begin')) return json(200, { ok: true })
    if (url.endsWith('/finish')) return json(200, { ...stopped, claimable: true })
    if (url.endsWith('/claim')) return json(200, result)
    return json(200, { phraseId: P0, ranking: [] })
  }),
})
assert.deepEqual(await api.phrases(), [{ phraseId: P0, phrase: '안녕하세요' }])
assert.deepEqual(await api.createRound(), { roundId: ID, phraseId: P0, phrase: '안녕하세요' })
await api.createRound(P1)
await api.begin(ID)
assert.deepEqual(await api.finish(ID, '안녕하세요'), stopped)
assert.deepEqual(await api.claim(ID, { nickname: '메리', memberId: 'member-1' }), result)
assert.deepEqual(await api.ranking(P0, 999), [])
assert.deepEqual(await api.overview(0), {
  boards: [{ phraseId: P0, phrase: '안녕하세요', ranking: [] }],
  profileTiming: 'enter', // 서버가 설정을 안 보내면 기본값
})
assert.equal(calls[0].url, 'https://example.test/api/typing/phrases')
assert.equal(calls[1].url, 'https://example.test/api/typing/rounds')
assert.equal(calls[1].init.body, undefined) // 문장을 고르지 않으면 본문 없음(서버가 무작위로 낸다)
assert.deepEqual(JSON.parse(String(calls[2].init.body)), { phraseId: P1 })
assert.equal(calls[3].url, `https://example.test/api/typing/rounds/${ID}/begin`)
assert.equal(calls[4].url, `https://example.test/api/typing/rounds/${ID}/finish`)
assert.deepEqual(JSON.parse(String(calls[4].init.body)), { text: '안녕하세요' }) // 시계를 멈출 때는 이름이 필요 없다
assert.equal(calls[5].url, `https://example.test/api/typing/rounds/${ID}/claim`)
assert.deepEqual(JSON.parse(String(calls[5].init.body)), { nickname: '메리', memberId: 'member-1' })
assert.equal(calls[6].url, `https://example.test/api/typing/ranking?phraseId=${P0}&limit=50`)
assert.equal(calls[7].url, 'https://example.test/api/typing/overview?limit=1') // limit은 1~50으로 맞춰 보낸다
for (const c of calls) {
  const headers = c.init.headers as Record<string, string>
  assert.equal(headers['X-Bmf-Space-Id'], 'ariana-test')
  assert.equal(headers['Content-Type'], 'application/json')
}
// 화면이 시간·타수를 보내지 않는다: finish 본문에는 text뿐, claim 본문에는 nickname·memberId뿐
assert.deepEqual(Object.keys(JSON.parse(String(calls[4].init.body))), ['text'])
assert.deepEqual(Object.keys(JSON.parse(String(calls[5].init.body))).sort(), ['memberId', 'nickname'])

// 운영자 설정(b.stage 저장소)의 문장: 글자로 판을 열고, 문장 목록으로 순위를 받는다
const before = calls.length
assert.deepEqual(await api.createRoundFor('안녕하세요'), { roundId: ID, phraseId: P0, phrase: '안녕하세요' })
assert.deepEqual(JSON.parse(String(calls[before].init.body)), { phrase: '안녕하세요' })
assert.deepEqual(await api.boards(['안녕하세요', '반가워요'], 99), [
  { phraseId: P0, phrase: '안녕하세요', ranking: [] },
  { phraseId: P1, phrase: '반가워요', ranking: [] },
])
assert.equal(calls[before + 1].url, 'https://example.test/api/typing/boards')
assert.deepEqual(JSON.parse(String(calls[before + 1].init.body)), { phrases: ['안녕하세요', '반가워요'], limit: 50 })
await assert.rejects(() => api.boards(['안녕하세요'])) // 보낸 수와 받은 수가 다르면 쓰지 않는다
await assert.rejects(() => api.boards([]))
await assert.rejects(() => api.createRoundFor(''))
await assert.rejects(() => api.createRoundFor('가'.repeat(201)))

// 모양이 이상한 문장 id는 서버로 보내지 않는다
await assert.rejects(() => api.createRound("x'; DROP TABLE t;--"))
await assert.rejects(() => api.ranking('not-an-id'))

// 다른 문장의 순위가 돌아오면 쓰지 않는다
const mixed = createTypingApi({
  serverUrl: 'https://example.test',
  spaceId: 'ariana-test',
  fetchFn: fakeFetch(() => json(200, { phraseId: P1, ranking: [{ rank: 1, nickname: '다른문장', cpm: 500 }] })),
})
await assert.rejects(() => mixed.ranking(P0))

const failing = createTypingApi({
  serverUrl: 'https://example.test',
  spaceId: 'ariana-test',
  fetchFn: fakeFetch(() => json(422, { error: 'too_fast' })),
})
await assert.rejects(
  () => failing.finish(ID, 'x'),
  (e: unknown) => e instanceof TypingHttpError && e.status === 422 && e.code === 'too_fast',
)
const brokenBody = createTypingApi({
  serverUrl: 'https://example.test',
  spaceId: 'ariana-test',
  fetchFn: fakeFetch(() => new Response('<html>', { status: 502 })),
})
await assert.rejects(
  () => brokenBody.createRound(),
  (e: unknown) => e instanceof TypingHttpError && e.status === 502 && e.code === 'error',
)
const weird = createTypingApi({
  serverUrl: 'https://example.test',
  spaceId: 'ariana-test',
  fetchFn: fakeFetch(() => json(200, { nope: true })),
})
await assert.rejects(() => weird.createRound())
await assert.rejects(() => weird.ranking(P0))
await assert.rejects(() => weird.phrases())

// http 주소나 빈 주소는 호출하지 않는다
const unconfigured = createTypingApi({ serverUrl: 'http://insecure.test', spaceId: 'a', fetchFn: fakeFetch(() => json(200, {})) })
await assert.rejects(() => unconfigured.createRound())

console.log('typingApi: ok')
