import assert from 'node:assert/strict'
import { ProfileError, describeProfileError, loadProfile, parseProfile } from '../src/shared/typingProfile.ts'

const ok = { id: 'user-123', nickname: '별빛소녀', status: 'ACTIVATED', type: 'BASIC', avatarImgPath: '/a.png' }

// 프로필 응답 검사: 활성 회원의 id·닉네임만 꺼낸다(아바타 등 나머지는 쓰지 않는다)
assert.deepEqual(parseProfile(ok), { memberId: 'user-123', nickname: '별빛소녀' })
assert.deepEqual(parseProfile({ ...ok, nickname: '  메리  ' }), { memberId: 'user-123', nickname: '메리' })
assert.equal(Object.keys(parseProfile(ok) ?? {}).sort().join(','), 'memberId,nickname')
for (const status of ['DEACTIVATED', 'UNAUTHORIZED', 'BLOCKED', 'SLEPT', undefined]) {
  assert.equal(parseProfile({ ...ok, status }), null, String(status))
}
for (const bad of [null, undefined, 'x', 5, [], {}, { ...ok, id: '' }, { ...ok, id: 7 }, { ...ok, id: 'x'.repeat(201) }, { ...ok, nickname: '' }, { ...ok, nickname: '   ' }, { ...ok, nickname: 3 }]) {
  assert.equal(parseProfile(bad), null, JSON.stringify(bad))
}

// 읽기: 성공
assert.deepEqual(await loadProfile(async () => ({ data: ok })), { memberId: 'user-123', nickname: '별빛소녀' })

// 읽기: 실패는 이유로 나뉜다
const failWith = async (get: () => Promise<{ data?: unknown }>) => {
  try {
    await loadProfile(get)
  } catch (e) {
    assert.ok(e instanceof ProfileError)
    return (e as ProfileError).reason
  }
  assert.fail('should have thrown')
}
assert.equal(await failWith(async () => Promise.reject(Object.assign(new Error('x'), { status: 401 }))), 'login_required')
assert.equal(await failWith(async () => Promise.reject(Object.assign(new Error('x'), { status: 403 }))), 'login_required')
assert.equal(await failWith(async () => Promise.reject(Object.assign(new Error('x'), { status: 500 }))), 'unavailable')
assert.equal(await failWith(async () => Promise.reject(new Error('network'))), 'unavailable')
assert.equal(await failWith(async () => Promise.reject('plain string')), 'unavailable')
assert.equal(await failWith(async () => ({ data: { ...ok, status: 'BLOCKED' } })), 'not_active')
assert.equal(await failWith(async () => ({ data: { ...ok, status: 'SLEPT' } })), 'not_active')
assert.equal(await failWith(async () => ({ data: { nope: true } })), 'unavailable')
assert.equal(await failWith(async () => ({})), 'unavailable')
assert.equal(await failWith(async () => ({ data: { ...ok, id: '' } })), 'unavailable')

// 안내 문구: 이유마다 다르고, 오류 코드를 그대로 내보내지 않는다
const messages = ['login_required', 'not_active', 'unavailable'].map((r) =>
  describeProfileError(new ProfileError(r as 'login_required' | 'not_active' | 'unavailable')),
)
assert.equal(new Set(messages).size, 3)
for (const m of messages) assert.ok(!/login_required|not_active|unavailable|ProfileError/.test(m))
assert.ok(messages[0].includes('로그인'))
assert.ok(describeProfileError(new Error('x')).length > 0)

console.log('typingProfile: ok')
