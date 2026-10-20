// 이메일·비밀번호 로그인/가입 폼(표시 전용). 인증 제공자 호출은 앱이 onSubmit에서 한다 — 이 컴포넌트는 비밀번호를 저장하지 않는다.
import { useState } from "react"
import { View } from "react-native"
import { Button, TextField, ViewTabs } from "./controls"
import { Txt } from "./primitives"
import { space } from "./tokens"

export type EmailAuthMode = "login" | "signup"
export interface EmailAuthValues {
  mode: EmailAuthMode
  email: string
  password: string
  /** 가입할 때(또는 서버가 이름을 요구할 때)만 */
  displayName: string
}

export function EmailPasswordForm({
  onSubmit,
  busy,
  nameLabel,
  needsName,
  error,
}: {
  onSubmit: (v: EmailAuthValues) => void
  busy?: boolean
  /** 예: "닉네임" / "사업자 표시 이름" */
  nameLabel: string
  /** 로그인 후 서버가 이름을 요구한 경우(처음 연결) */
  needsName?: boolean
  error?: string | null
}) {
  const [mode, setMode] = useState<EmailAuthMode>("login")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [displayName, setDisplayName] = useState("")
  const showName = mode === "signup" || !!needsName
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  const nameOk = !showName || (displayName.trim().length >= 2 && displayName.trim().length <= 20)
  const pwOk = password.length >= (mode === "signup" ? 8 : 1)
  return (
    <View>
      <ViewTabs views={[{ key: "login", label: "로그인" }, { key: "signup", label: "가입" }]} value={mode} onChange={setMode} />
      <TextField label="이메일" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" editable={!busy} />
      <TextField
        label="비밀번호"
        hint={mode === "signup" ? "8자 이상" : undefined}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete={mode === "signup" ? "new-password" : "current-password"}
        textContentType={mode === "signup" ? "newPassword" : "password"}
        editable={!busy}
      />
      {showName ? <TextField label={nameLabel} hint="2~20자" value={displayName} onChangeText={setDisplayName} maxLength={20} editable={!busy} /> : null}
      {error ? (
        <Txt variant="small" tone="danger" style={{ marginBottom: space.sm }}>
          {error}
        </Txt>
      ) : null}
      <Button
        full
        label={mode === "signup" ? "가입하기" : needsName ? "이름 저장하고 시작" : "로그인"}
        busy={busy}
        disabled={!emailOk || !pwOk || !nameOk}
        onPress={() => onSubmit({ mode, email: email.trim(), password, displayName: displayName.trim() })}
      />
    </View>
  )
}
