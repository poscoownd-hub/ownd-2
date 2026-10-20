// 프로필 편집 시트: 닉네임(1~20자)·소개(80자)·활동 지역·관심 종목 → PATCH /api/me/profile. 검증은 서버.
import { useState } from "react"
import type { UserProfile } from "@ownd/core/contract"
import { REGIONS, SPORTS } from "@ownd/core/contract"
import { Button, Callout, Chip, Row, Sheet, TextField, Txt, space, useOpenEdge } from "@ownd/ui"
import { api, errorMessage } from "../lib/api"
import { setActivityRegion } from "../lib/region"
import { SPORT_EMOJI } from "../lib/labels"

export function ProfileEditSheet({ open, onClose, displayName, profile, onSaved }: { open: boolean; onClose: () => void; displayName: string; profile: UserProfile; onSaved: () => void }) {
  const [name, setName] = useState(displayName)
  const [bio, setBio] = useState(profile.bio)
  const [region, setRegion] = useState<string | null>(profile.regionCode)
  const [sports, setSports] = useState<string[]>(profile.favoriteSports)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 열 때만 원본으로 초기화(열려 있는 동안 동기화로 프로필이 다시 와도 초안 유지)
  if (useOpenEdge(open)) {
    setName(displayName)
    setBio(profile.bio)
    setRegion(profile.regionCode)
    setSports(profile.favoriteSports)
    setError(null)
  }
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.updateMyProfile({ displayName: name.trim(), bio: bio.trim(), regionCode: region, favoriteSports: sports })
      setActivityRegion(region)
      onSaved()
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet visible={open} onClose={onClose} title="프로필 편집" footer={<Button full label="저장" busy={busy} disabled={!name.trim()} onPress={() => void save()} />}>
      <TextField label="닉네임" value={name} onChangeText={setName} maxLength={20} hint={`${name.length}/20`} />
      <TextField label="한 줄 소개" value={bio} onChangeText={setBio} maxLength={80} hint={`${bio.length}/80`} placeholder="예: 주말마다 테니스 치는 중" />
      <Txt variant="small" tone="secondary" style={{ marginBottom: space.xs }}>
        활동 지역
      </Txt>
      <Row wrap gap={space.xs + 2} style={{ marginBottom: space.md }}>
        <Chip label="정하지 않음" selected={region === null} onPress={() => setRegion(null)} />
        {Object.entries(REGIONS).map(([code, r]) => (
          <Chip key={code} label={r.label} selected={region === code} onPress={() => setRegion(code)} />
        ))}
      </Row>
      <Txt variant="small" tone="secondary" style={{ marginBottom: space.xs }}>
        관심 종목
      </Txt>
      <Row wrap gap={space.xs + 2} style={{ marginBottom: space.md }}>
        {Object.entries(SPORTS).map(([code, s]) => (
          <Chip key={code} label={`${SPORT_EMOJI[code] ?? ""} ${s.label}`} selected={sports.includes(code)} onPress={() => setSports((ss) => (ss.includes(code) ? ss.filter((x) => x !== code) : [...ss, code]))} />
        ))}
      </Row>
      <Txt variant="caption" tone="tertiary">공개되는 정보: 닉네임·소개·활동 지역·관심 종목·공개 통계</Txt>
      {error ? <Callout emoji="⚠️" tone="red" style={{ marginTop: space.sm }}>{error}</Callout> : null}
    </Sheet>
  )
}
