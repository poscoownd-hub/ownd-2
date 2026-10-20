// 로그인: 서버 인증 방식(/api/auth/config)에 맞춰 이메일 로그인(Firebase, 실제 인증) 또는 개발용 시드 계정 선택을 보여준다.
// 실제 로그인으로 새로 가입한 사업자는 시설이 0개다 — 시드·기존 시설에 자동 연결하지 않고, 시설 탭에서 직접 등록한다.
import { useEffect, useState } from "react"
import { Callout, EmailPasswordForm, ErrorState, ListRow, LoadingState, Screen, Section, space, useToast, type EmailAuthValues } from "@ownd/ui"
import { OwnerPageHeader } from "../components/OwnerInlineContent"
import { API_CONFIG_ERROR, ApiClientError, api, errorMessage, isUnreachable } from "../lib/api"
import { clearLoginHandoffFromUrl, loginHandoffErrorMessage, signupDisplayName, takeLoginHandoff } from "@ownd/app"
import { currentDisplayName, emailSignIn, emailSignUp, firebaseConfigured, firebaseErrorMessage, firebaseSignOut, googleCredentialSignIn } from "../lib/firebase"
import { setSession } from "../lib/session"
import { useApi } from "../lib/useApi"

function DevLogin() {
  const toast = useToast()
  const accounts = useApi(() => api.devAccounts(), ["dev-accounts"])
  const [busy, setBusy] = useState<string | null>(null)
  const login = async (operatorId: string) => {
    setBusy(operatorId)
    try {
      const r = await api.devLoginOperator(operatorId)
      setSession({ authKind: "dev", operatorId: r.operator.operatorId, displayName: r.operator.displayName, facilityIds: r.facilityIds, currentFacilityId: r.facilityIds[0] ?? null })
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <>
      <Section title="사업자 계정">
        {accounts.data ? (
          accounts.data.operators.map((o) => (
            <ListRow key={o.operatorId} emoji="🏢" title={o.displayName} subtitle={busy === o.operatorId ? "들어가는 중…" : undefined} chevron onPress={() => login(o.operatorId)} disabled={!!busy} />
          ))
        ) : accounts.error ? (
          <ErrorState message={errorMessage(accounts.error)} offline={isUnreachable(accounts.error)} onRetry={accounts.reload} />
        ) : (
          <LoadingState />
        )}
      </Section>
    </>
  )
}

function EmailLogin() {
  const [busy, setBusy] = useState(false)
  const [needsName, setNeedsName] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (v: EmailAuthValues) => {
    setBusy(true)
    setError(null)
    let signedIn = needsName // 이름 입력 단계면 이미 Firebase 로그인 상태
    try {
      if (!needsName) {
        if (v.mode === "signup") await emailSignUp(v.email, v.password)
        else await emailSignIn(v.email, v.password)
        signedIn = true
      }
      const r = await api.ownerSession(v.mode === "signup" || needsName ? { displayName: v.displayName } : {})
      setSession({ authKind: "firebase", operatorId: r.operator.operatorId, displayName: r.operator.displayName, facilityIds: r.facilityIds, currentFacilityId: r.facilityIds[0] ?? null })
    } catch (e) {
      if (e instanceof ApiClientError && e.error.details?.needsProfile) {
        setNeedsName(true)
        setError("처음 연결하는 계정이에요. 사업자 표시 이름을 입력해주세요.")
        return
      }
      setError(firebaseErrorMessage(e) ?? errorMessage(e))
      if (signedIn) await firebaseSignOut() // 서버 연결이 안 됐으면 반쯤 로그인된 상태를 남기지 않는다
      setNeedsName(false)
    } finally {
      setBusy(false)
    }
  }
  if (!firebaseConfigured)
    return <ErrorState message="로그인 서비스를 사용할 수 없어요. 관리자에게 문의해주세요." />
  return (
    <>
      <Callout emoji="🔐" title="이메일로 로그인">
        새로 가입하면 시설이 없는 상태로 시작해요. 시설 탭에서 내 시설을 등록하면 그 시설만 관리할 수 있어요.
      </Callout>
      <Section title={needsName ? "사업자 정보" : "계정"} style={{ marginTop: space.xl }}>
        <EmailPasswordForm onSubmit={(v) => void submit(v)} busy={busy} nameLabel="사업자 표시 이름" needsName={needsName} error={error} />
      </Section>
    </>
  )
}

/** 소비자 앱 로그인 화면(8081)에서 ownd partners로 넘어온 Google 로그인을 이어서 처리(처음이면 Google 계정 이름으로 사업자 가입) */
function HandoffLogin({ token }: { token: string }) {
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const stopClearing = clearLoginHandoffFromUrl()
    let alive = true
    ;(async () => {
      await googleCredentialSignIn(token)
      try {
        const r = await api.ownerSession({ displayName: signupDisplayName(await currentDisplayName()) })
        setSession({ authKind: "firebase", operatorId: r.operator.operatorId, displayName: r.operator.displayName, facilityIds: r.facilityIds, currentFacilityId: r.facilityIds[0] ?? null })
      } catch (e) {
        await firebaseSignOut()
        throw e
      }
    })().catch((e) => alive && setError(loginHandoffErrorMessage(e) ?? firebaseErrorMessage(e) ?? errorMessage(e)))
    return () => {
      alive = false
      stopClearing()
    }
  }, [token])
  if (!firebaseConfigured) return <ErrorState message="로그인 서비스를 사용할 수 없어요. 관리자에게 문의해주세요." />
  return error ? <ErrorState message={error} /> : <LoadingState />
}

export default function Login() {
  const [handoff] = useState(() => takeLoginHandoff())
  const cfg = useApi(() => (API_CONFIG_ERROR ? Promise.reject(new Error(API_CONFIG_ERROR)) : api.authConfig()), ["auth-config"])
  // 넘겨받은 Google 로그인은 로그인 화면을 보여 주지 않고 바로 처리한다(처리 중에는 로딩 표시만, 실패하면 안내)
  if (handoff)
    return (
      <Screen scroll={false} contentStyle={{ justifyContent: "center" }}>
        <HandoffLogin token={handoff} />
      </Screen>
    )
  return (
    <Screen onRefresh={cfg.refresh} refreshing={cfg.refreshing}>
      <OwnerPageHeader emoji="🔑" title="로그인" description="ownd! 파트너 · 사장님 앱" />
      {cfg.data ? (
        cfg.data.mode === "firebase" ? <EmailLogin /> : <DevLogin />
      ) : cfg.error ? (
        <ErrorState message={errorMessage(cfg.error)} offline={isUnreachable(cfg.error)} onRetry={cfg.reload} />
      ) : (
        <LoadingState />
      )}
    </Screen>
  )
}
