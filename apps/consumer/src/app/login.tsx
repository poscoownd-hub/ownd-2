// 공통 시작 화면: Google 로그인 후 선택한 역할의 서버 세션을 만들고 같은 앱의 소비자/사장님 화면으로 이동한다.
// 시드·기존 시설에 자동 연결하지 않는다. 새 사업자는 본인의 시설을 등록한다.
import { useState } from "react"
import { View } from "react-native"
import { Button, color, radius, Screen, space, Touchable, Txt } from "@ownd/ui"
import { OWNER_SAMPLE_FACILITY_ID, OWNER_SAMPLE_NAME, OWNER_SAMPLE_OPERATOR_ID, signupDisplayName } from "@ownd/app"
import { api as ownerApi } from "../../../owner/src/lib/api"
import { setSession as setOwnerSession } from "../../../owner/src/lib/session"
import { API_CONFIG_ERROR, APP_VERSION, api, errorMessage } from "../lib/api"
import { currentDisplayName, firebaseConfigured, firebaseErrorMessage, firebaseSignOut, googleSignIn } from "../lib/firebase"
import { setSession } from "../lib/session"

const SETUP_ERROR = API_CONFIG_ERROR ?? (firebaseConfigured ? null : "이 앱 빌드에 Firebase 설정(EXPO_PUBLIC_FIREBASE_*)이 없어요. 루트 .env로 실행해주세요(npm run dev:consumer).")

/** Firebase 로그인을 마친 뒤 서버 세션 만들기(처음이면 Google 계정 이름으로 가입). 실패하면 Firebase 로그인도 되돌린다 */
async function startConsumerSession(): Promise<void> {
  try {
    const res = await api.consumerSession({ appVersion: APP_VERSION, displayName: signupDisplayName(await currentDisplayName()) })
    setOwnerSession(null)
    setSession({ authKind: "firebase", user: res.user, session: res.session })
  } catch (e) {
    await firebaseSignOut()
    throw e
  }
}

export default function Login() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(SETUP_ERROR)
  const [accountType, setAccountType] = useState<"customers" | "partners">("customers")
  const [partnerReady, setPartnerReady] = useState(false)
  const startOwnAccount = async () => {
    if (!partnerReady || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await ownerApi.ownerSession({ displayName: signupDisplayName(await currentDisplayName()) })
      setSession(null)
      setOwnerSession({ authKind: "firebase", operatorId: res.operator.operatorId, displayName: res.operator.displayName, facilityIds: res.facilityIds, currentFacilityId: res.facilityIds[0] ?? null })
    } catch (e) {
      await firebaseSignOut()
      setPartnerReady(false)
      setError(firebaseErrorMessage(e) ?? errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const startSample = () => {
    if (!partnerReady || busy) return
    setSession(null)
    setOwnerSession({ authKind: "sample", operatorId: OWNER_SAMPLE_OPERATOR_ID, displayName: OWNER_SAMPLE_NAME, facilityIds: [OWNER_SAMPLE_FACILITY_ID], currentFacilityId: OWNER_SAMPLE_FACILITY_ID })
  }
  const continueWithGoogle = async () => {
    if (SETUP_ERROR || busy) return
    setBusy(true)
    setError(null)
    try {
      await googleSignIn()
      if (accountType === "partners") {
        // 인증을 마친 뒤 실제 계정과 격리된 샘플 사례 중 선택한다.
        setPartnerReady(true)
        setBusy(false)
        return
      }
      await startConsumerSession()
    } catch (e) {
      setError(firebaseErrorMessage(e) ?? errorMessage(e))
      setBusy(false)
    }
  }
  return (
    <Screen scroll={false} contentStyle={{ alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: "100%", maxWidth: 360, alignItems: "center" }}>
        <Txt accessibilityRole="header" style={{ fontSize: 56, fontWeight: "900", letterSpacing: -1.5, lineHeight: 64 }}>
          OWND!
        </Txt>
        <Txt variant="caption" tone="secondary" style={{ marginTop: space.xs, fontWeight: "700", letterSpacing: 2 }}>
          KEEP CHALLENGING
        </Txt>
        <View style={{ width: "100%", alignItems: "center", marginTop: space.xxxl * 2 }}>
          <Txt variant="h3" style={{ fontWeight: "700" }}>
            계정 만들기
          </Txt>
          <Txt variant="small" tone="secondary" align="center" style={{ marginTop: space.sm }}>
            이 앱에 가입하려면 구글로 로그인하시오
          </Txt>
          {accountType === "partners" && partnerReady ? (
            <View style={{ width: "100%", gap: space.sm, marginTop: space.lg }}>
              <Button label="내 계정으로 시작" onPress={() => void startOwnAccount()} kind="secondary" full busy={busy} />
              <Button label="샘플데이터로 예시 확인하기" onPress={startSample} kind="secondary" full disabled={busy} />
              <Txt variant="caption" tone="secondary" align="center">샘플은 읽기 전용이며 내 계정의 데이터와 섞이지 않아요.</Txt>
            </View>
          ) : (
            <Button label="구글 계정으로 계속하기" onPress={() => void continueWithGoogle()} kind="secondary" full busy={busy} style={{ marginTop: space.lg }} />
          )}
          <View style={{ width: "100%", flexDirection: "row", gap: space.sm, marginTop: space.md }}>
            {([
              { value: "customers", label: "ownd customers" },
              { value: "partners", label: "ownd partners" },
            ] as const).map((option) => {
              const selected = accountType === option.value
              return (
                <Touchable
                  key={option.value}
                  onPress={() => { setAccountType(option.value); setPartnerReady(false) }}
                  disabled={busy}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  style={{
                    flex: 1,
                    minHeight: 44,
                    paddingHorizontal: space.xs,
                    borderWidth: 1,
                    borderRadius: radius.control,
                    borderColor: selected ? color.text : color.borderStrong,
                    backgroundColor: selected ? color.text : color.bg,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Txt variant="caption" color={selected ? color.bg : color.text} style={{ fontWeight: selected ? "700" : "500" }}>
                    {option.label}
                  </Txt>
                </Touchable>
              )
            })}
          </View>
          {error ? (
            <Txt variant="caption" tone="danger" align="center" style={{ marginTop: space.md }}>
              {error}
            </Txt>
          ) : null}
        </View>
      </View>
    </Screen>
  )
}
