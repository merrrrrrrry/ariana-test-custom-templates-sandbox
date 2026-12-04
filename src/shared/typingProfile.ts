// 랭킹에 쓸 이름: 별도 닉네임을 입력받지 않고 로그인한 b.stage 회원의 프로필(GET /account/v1/users)을 쓴다.
// 화면과 분리해 두어 npm test로 검증한다. 실제 호출은 화면이 `shared/client`로 넘겨 준다(이 파일은 client를 가져오지 않는다).
//
// 주의: 로그인하지 않은 방문자에게 이 API를 부르면 401이 나고, 사이트가 그 401을 보고 "로그인 정보를 확인할 수 없어요" 팝업을 띄운다
// (뷰어 수 배지에서 겪은 문제 — PR #39). 그래서 언제 부를지는 관리 페이지의 "내 순위 표시 시점"으로 정한다
// (들어오자마자 / 다 친 뒤 — 화면은 한 방문에 많아야 한 번만 부르고, 로그인이 필요하다고 나오면 다시 부르지 않는다).

export interface TypingProfile {
  /** 프로필 id. 서버가 해시로만 저장하는 "사람 구분용" 값 */
  memberId: string
  /** 프로필 닉네임. 랭킹에 보여 줄 이름 */
  nickname: string
}

export type ProfileFailure = 'login_required' | 'not_active' | 'unavailable'

export class ProfileError extends Error {
  reason: ProfileFailure
  constructor(reason: ProfileFailure) {
    super(`profile unavailable: ${reason}`)
    this.reason = reason
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** 프로필 응답에서 id·닉네임을 꺼낸다. 활성 회원(ACTIVATED)이 아니거나 값이 이상하면 null. */
export function parseProfile(value: unknown): TypingProfile | null {
  if (!isObject(value)) return null
  const { id, nickname, status } = value
  if (status !== 'ACTIVATED') return null
  if (typeof id !== 'string' || id.length < 1 || id.length > 200) return null
  if (typeof nickname !== 'string' || nickname.trim() === '') return null
  return { memberId: id, nickname: nickname.trim() }
}

function statusOf(error: unknown): number | null {
  if (isObject(error) && typeof error.status === 'number') return error.status
  return null
}

/**
 * 프로필을 읽는다. get은 `client.get('/account/v1/users')`처럼 `{ data }`를 돌려주고, 2xx가 아니면 `status`가 달린 오류를 던진다.
 * 401/403은 로그인 필요, 활성 회원이 아니면 not_active, 그 밖의 실패는 unavailable.
 */
export async function loadProfile(get: () => Promise<{ data?: unknown }>): Promise<TypingProfile> {
  let response: { data?: unknown }
  try {
    response = await get()
  } catch (error) {
    const status = statusOf(error)
    throw new ProfileError(status === 401 || status === 403 ? 'login_required' : 'unavailable')
  }
  const data = response.data
  if (isObject(data) && data.status !== undefined && data.status !== 'ACTIVATED') throw new ProfileError('not_active')
  const profile = parseProfile(data)
  if (!profile) throw new ProfileError('unavailable')
  return profile
}

/** 팬에게 보여 줄 말. 오류 코드 문자열은 화면에 그대로 내보내지 않는다. lang이 'en'이면 영어. */
export function describeProfileError(error: unknown, lang: 'ko' | 'en' = 'ko'): string {
  const reason = error instanceof ProfileError ? error.reason : 'unavailable'
  if (lang === 'en') {
    switch (reason) {
      case 'login_required':
        return 'Log in to b.stage to get your record into the ranking.'
      case 'not_active':
        return "Your account can't be added to the ranking right now."
      default:
        return "Couldn't load your profile. Please try again in a moment."
    }
  }
  switch (reason) {
    case 'login_required':
      return '랭킹에 올리려면 b.stage 로그인이 필요해요. 로그인한 뒤 다시 눌러 주세요.'
    case 'not_active':
      return '지금 계정 상태로는 랭킹에 올릴 수 없어요.'
    default:
      return '프로필을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.'
  }
}
