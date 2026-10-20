// 주소 → 좌표 후보(사장님 시설 등록·위치 수정). 카카오 로컬 REST 키는 서버 프로세스에만 있다(앱·응답·로그에 넣지 않음).
// AWS: 앱 API 함수는 비공개 VPC(NAT 없음)라 카카오에 닿지 못한다 → API Gateway의 이 경로만 VPC 밖 별도 함수(server/src/addressLookupLambda.ts)로 보낸다.
// 키가 없는 환경(앱 API 함수 등)은 EXTERNAL_NOT_CONNECTED(501)로 분명히 알린다(좌표를 만들어내지 않음).
import type { AddressLookupRes } from "../contract/api.ts"
import { OwndError } from "../contract/errors.ts"
import { ExternalHttpError } from "../adapters/http/safeHttp.ts"
import type { AddressSearch } from "../adapters/kakao/kakaoLocal.ts"

const CONTROL = /[\u0000-\u001f\u007f]/

export function validAddressQuery(raw: unknown): string {
  const q = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : ""
  if (q.length < 2 || q.length > 100 || CONTROL.test(q)) throw new OwndError("VALIDATION_FAILED", "주소를 2~100자로 입력해주세요.")
  return q
}

export async function lookupAddress(search: AddressSearch | null, rawQuery: unknown): Promise<AddressLookupRes> {
  const query = validAddressQuery(rawQuery)
  if (!search) throw new OwndError("EXTERNAL_NOT_CONNECTED", "주소 검색이 이 서버에 연결되지 않았어요. 지도에서 위치를 직접 찍거나 관리자에게 문의해주세요.", { provider: "kakao-local-address" })
  try {
    return { query, provider: search.provider, items: await search.search(query) }
  } catch (e) {
    if (e instanceof ExternalHttpError && e.code === "NOT_CONFIGURED") throw new OwndError("EXTERNAL_NOT_CONNECTED", "주소 검색 키가 설정되지 않았어요.", { provider: search.provider })
    // 오류 본문·키는 내보내지 않는다(safeHttp가 키를 가린 메시지만 만든다)
    throw new OwndError("SERVICE_UNAVAILABLE", "주소 검색 서비스에 연결하지 못했어요. 잠시 후 다시 시도해주세요.", { provider: search.provider, reason: e instanceof ExternalHttpError ? e.code : "ERROR" })
  }
}
