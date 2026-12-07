import { client } from './client'
import {
  LOCAL_SETTINGS_STORAGE_KEY,
  SETTINGS_CACHE_BUCKET_MS,
  TYPING_SETTINGS_KEY,
  parseTypingSettings,
  unwrapStoredData,
  type TypingSettings,
} from './typingSettings'

/**
 * 가사 빨리 치기 운영자 설정을 읽는다(어드민 /typing-game-settings가 b.stage 저장소에 저장한 값).
 * - 로컬(localhost)에서는 브라우저 저장값을 먼저 쓴다(어드민 없이 화면 확인용)
 * - 저장값이 없거나(404) 읽기에 실패하면 null — 랭킹 서버의 기본 문장과 설정을 쓴다(관리 도입 전과 같은 화면)
 */
export async function loadTypingSettings(): Promise<TypingSettings | null> {
  if (typeof window !== 'undefined' && window.location.hostname === 'localhost') {
    try {
      const local = window.localStorage.getItem(LOCAL_SETTINGS_STORAGE_KEY)
      if (local) return parseTypingSettings(JSON.parse(local))
    } catch {
      // 저장소를 못 읽어도 아래 기본 흐름으로 간다.
    }
  }
  const read = (params?: Record<string, number>) =>
    client.get<unknown>('/home/v1/custom-template-data/{displayKey}', { path: { displayKey: TYPING_SETTINGS_KEY }, params })
  try {
    // 게이트웨이는 같은 주소의 응답을 오래 캐시한다. 주소 끝에 1분마다 바뀌는 값(v)을 붙여
    // 어드민에서 저장한 설정이 1분 안에 팬 화면에 닿게 한다. 이 요청이 실패하면 값 없이 한 번 더 읽는다.
    const res = await read({ v: Math.floor(Date.now() / SETTINGS_CACHE_BUCKET_MS) }).catch(() => read())
    return parseTypingSettings(unwrapStoredData(res.data))
  } catch {
    return null
  }
}
