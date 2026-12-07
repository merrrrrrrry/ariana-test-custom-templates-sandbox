import assert from 'node:assert/strict'
import {
  ALL_PHRASES,
  MAX_HIDDEN,
  MAX_PHRASES,
  adjustRank,
  applyHidden,
  cleanPhrase,
  cleanTitle,
  isHiddenName,
  parseTypingSettings,
  unwrapStoredData,
  visiblePhrases,
} from '../src/shared/typingSettings.ts'

const A = 'a1b2c3d4'
const B = '0f0e0d0c'

// 문장 정리: 랭킹 서버 parsePhraseText와 같은 규칙
assert.equal(cleanPhrase('  오늘도   무대 위에서  '), '오늘도 무대 위에서')
assert.equal(cleanPhrase('가'), null) // 2자 미만
assert.equal(cleanPhrase('가'.repeat(101)), null)
assert.equal(cleanPhrase('가'.repeat(100)), '가'.repeat(100))
assert.equal(cleanPhrase('보이지​않는 글자'), null)
assert.equal(cleanPhrase(42), null)

// 설정 읽기: 문장이 없으면 null(= 서버 기본값)
assert.equal(parseTypingSettings(null), null)
assert.equal(parseTypingSettings({}), null)
assert.equal(parseTypingSettings({ phrases: [] }), null)
assert.equal(parseTypingSettings({ phrases: ['x'] }), null) // 쓸 수 있는 문장이 없다

const parsed = parseTypingSettings({
  phrases: ['첫 문장', '  첫   문장 ', '둘째 문장', 'x', 7, '셋째 문장'],
  visibleCount: 2,
  profileTiming: 'finish',
  hidden: [{ p: A, n: '메리' }, { p: ALL_PHRASES, n: 'Star Girl' }, { p: 'bad', n: '누구' }, { p: A, n: '' }, { p: A, n: ' 메리 ' }],
  updatedAt: '2026-12-04T05:00:00.000Z',
})
assert.deepEqual(parsed, {
  title: null, // 게임 이름이 없으면 기본 이름
  phrases: ['첫 문장', '둘째 문장', '셋째 문장'], // 중복·잘못된 문장은 버린다
  visibleCount: 2,
  profileTiming: 'finish',
  hidden: [{ p: A, n: '메리' }, { p: ALL_PHRASES, n: 'Star Girl' }], // 모양이 틀리거나 겹치는 항목은 버린다
  updatedAt: '2026-12-04T05:00:00.000Z',
})
assert.deepEqual(visiblePhrases(parsed!), ['첫 문장', '둘째 문장'])

// 노출 수·시점 기본값과 범위
const loose = parseTypingSettings({ phrases: ['하나 문장', '두울 문장'], visibleCount: 99, profileTiming: 'later' })!
assert.equal(loose.visibleCount, 2)
assert.equal(loose.profileTiming, 'enter')
assert.deepEqual(loose.hidden, [])
assert.equal(parseTypingSettings({ phrases: ['하나 문장'], visibleCount: 0 })!.visibleCount, 1)
assert.equal(parseTypingSettings({ phrases: ['하나 문장', '두울 문장'] })!.visibleCount, 2) // 없으면 전부
const many = Array.from({ length: MAX_PHRASES + 5 }, (_, i) => `문장 ${i}번`)
assert.equal(parseTypingSettings({ phrases: many })!.phrases.length, MAX_PHRASES)
const lots = Array.from({ length: MAX_HIDDEN + 10 }, (_, i) => ({ p: A, n: `이름${i}` }))
assert.equal(parseTypingSettings({ phrases: ['하나 문장'], hidden: lots })!.hidden.length, MAX_HIDDEN)

// 게임 이름: 공백 정리, 1~30자, 비면 기본 이름(null), 맞지 않으면 undefined(어드민 오류) — 읽을 때는 기본 이름으로
assert.equal(cleanTitle('  아리아나   가사 챌린지 '), '아리아나 가사 챌린지')
assert.equal(cleanTitle(''), null)
assert.equal(cleanTitle('   '), null)
assert.equal(cleanTitle(undefined), null)
assert.equal(cleanTitle('가'.repeat(30)), '가'.repeat(30))
assert.equal(cleanTitle('가'.repeat(31)), undefined)
assert.equal(cleanTitle('보이지​않음'), undefined)
assert.equal(cleanTitle(7), undefined)
assert.equal(parseTypingSettings({ phrases: ['하나 문장'], title: ' 메리의 타자 대결 ' })!.title, '메리의 타자 대결')
assert.equal(parseTypingSettings({ phrases: ['하나 문장'], title: '가'.repeat(31) })!.title, null)

// custom-template-data 응답은 { data } 로 감싸져 온다
assert.deepEqual(unwrapStoredData({ data: { phrases: [] } }), { phrases: [] })
assert.equal(unwrapStoredData('x'), 'x')

// 숨긴 이름: 이 문장 또는 모든 문장, 이름은 대소문자·공백 무시
const hidden = parsed!.hidden
assert.equal(isHiddenName(hidden, A, '메리'), true)
assert.equal(isHiddenName(hidden, B, '메리'), false) // 다른 문장
assert.equal(isHiddenName(hidden, B, 'stargirl'), true) // 모든 문장
assert.equal(isHiddenName(hidden, A, ''), false)

const rows = [
  { rank: 1, nickname: '번개손', cpm: 500 },
  { rank: 2, nickname: '메리', cpm: 400 },
  { rank: 3, nickname: 'Star Girl', cpm: 300 },
  { rank: 4, nickname: '타자왕', cpm: 200 },
]
assert.deepEqual(applyHidden(rows, A, hidden), [
  { rank: 1, nickname: '번개손', cpm: 500 },
  { rank: 2, nickname: '타자왕', cpm: 200 }, // 숨긴 두 명을 빼고 다시 매긴다
])
assert.deepEqual(applyHidden(rows, B, hidden).map((r) => r.nickname), ['번개손', '메리', '타자왕'])
assert.deepEqual(applyHidden(rows, A, []), rows)
assert.notEqual(applyHidden(rows, A, []), rows) // 원본을 그대로 돌려주지 않는다(복사본)

// 서버가 알려 준 내 순위에서 내 위의 숨긴 이름 수를 뺀다
assert.equal(adjustRank(4, rows, A, hidden), 2)
assert.equal(adjustRank(1, rows, A, hidden), 1)
assert.equal(adjustRank(4, rows, B, hidden), 3)
assert.equal(adjustRank(12, rows, A, hidden), 10) // 받아 온 줄 안의 숨긴 이름만 센다

console.log('typingSettings: ok')
