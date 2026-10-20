// MY 탭: 내 프로필(아바타·이름·소개·속성·4칸 통계) + 프로필 편집 시트 → 이모지 목록 행(내 후기·운동일지·저장한 장소·결제 내역·개발용 로그인)
// 설정(오른쪽 위): 서버 연결 상태·개발용 로그아웃.
import { useState } from "react"
import { View } from "react-native"
import { router } from "expo-router"
import { Settings } from "lucide-react-native"
import { Button, Callout, Divider, ErrorState, IconButton, ListRow, LoadingState, Property, PropertyList, Screen, Section, Sheet, Tag, TopBar, Txt, space } from "@ownd/ui"
import { ProfileEditSheet } from "../../components/ProfileEditSheet"
import { ProfileHeader } from "../../components/ProfileHeader"
import { API_BASE_URL, api, errorMessage, isUnreachable } from "../../lib/api"
import { logout, useSession } from "../../lib/session"
import { useSync } from "../../lib/sync"
import { useApi } from "../../lib/useApi"

export default function My() {
  const session = useSession()
  const sync = useSync()
  const me = useApi(() => api.myProfile(), ["my-profile", session?.user.userId])
  const saved = useApi(() => api.savedFacilities(), ["saved"])
  const bookings = useApi(() => api.myBookings(), ["my-bookings"])
  const [edit, setEdit] = useState(false)
  const [settings, setSettings] = useState(false)
  const status = useApi(__DEV__ && settings ? () => api.devStatus() : null, ["dev-status", settings])
  const paymentCount = (bookings.data?.items ?? []).reduce((n, b) => n + b.payments.length, 0)
  const signOut = () => {
    setSettings(false)
    void logout()
  }
  return (
    <Screen
      header={
        <TopBar
          left={
            <Txt variant="h3" style={{ paddingLeft: space.md }}>
              MY
            </Txt>
          }
          right={<IconButton icon={Settings} label="설정" onPress={() => setSettings(true)} />}
        />
      }
      onRefresh={() => (me.refresh(), saved.refresh(), bookings.refresh())}
      refreshing={me.refreshing}
    >
      {me.loading ? (
        <LoadingState />
      ) : me.error || !me.data ? (
        <ErrorState offline={isUnreachable(me.error)} message={errorMessage(me.error)} onRetry={me.reload} />
      ) : (
        <ProfileHeader p={me.data} action={<Button full kind="secondary" label="프로필 편집" onPress={() => setEdit(true)} />} />
      )}
      <Section>
        <ListRow title="예약 내역" subtitle={bookings.data ? `${bookings.data.items.length}건` : undefined} chevron onPress={() => router.push("/bookings")} />
        <ListRow title="내 후기" subtitle={me.data ? `${me.data.stats.reviews}개` : undefined} chevron onPress={() => router.push("/my-reviews")} />
        <ListRow title="내 게시글" chevron onPress={() => router.push("/my-posts")} />
        <ListRow title="운동일지" chevron onPress={() => router.push("/exercise-log")} />
        <ListRow title="저장한 장소" subtitle={saved.data ? `${saved.data.items.length}곳` : undefined} chevron onPress={() => router.push("/saved")} />
        <ListRow title="문의" subtitle="시설에 보낸 문의와 답변" chevron onPress={() => router.push("/inquiries")} />
        <ListRow title="결제 내역" subtitle={bookings.data ? `결제 시도 ${paymentCount}건 · 예약에서 파생` : undefined} chevron onPress={() => router.push("/payments")} />
        {session?.authKind === "firebase" ? (
          <ListRow title="이메일 로그인" subtitle="로그아웃하고 다른 계정으로 들어가기" chevron onPress={signOut} />
        ) : (
          <ListRow title="개발용 로그인" subtitle="실제 인증 아님 · 다른 시드 사용자로 바꾸기" chevron onPress={signOut} />
        )}
      </Section>
      {me.data ? <ProfileEditSheet open={edit} onClose={() => setEdit(false)} displayName={me.data.user.displayName} profile={me.data.profile} onSaved={me.reload} /> : null}
      <Sheet visible={settings} onClose={() => setSettings(false)} title="설정" footer={<Button full kind="danger" label={session?.authKind === "firebase" ? "로그아웃" : "개발용 로그아웃"} onPress={signOut} />}>
        <PropertyList>
          <Property label="로그인">{session ? `${session.user.displayName} (${session.user.userId})` : "—"}</Property>
          <Property label="서버 연결">
            <Tag label={sync.offline ? "연결 안 됨" : "연결됨"} tone={sync.offline ? "red" : "green"} dot />
          </Property>
          <Property label="API 주소">{API_BASE_URL}</Property>
          <Property label="동기화 버전">{sync.lastVersion !== null ? String(sync.lastVersion) : "—"}</Property>
        </PropertyList>
        {__DEV__ ? <>
        <Divider style={{ marginBottom: space.md }} />
        <Txt variant="smallStrong" style={{ marginBottom: space.xs }}>
          연결된 어댑터
        </Txt>
        {status.loading ? (
          <LoadingState />
        ) : status.error || !status.data ? (
          <ErrorState offline={isUnreachable(status.error)} message={errorMessage(status.error)} onRetry={status.reload} />
        ) : (
          <View>
            <PropertyList>
              <Property label="저장소">{status.data.adapters.store}</Property>
              <Property label="파일 저장">{status.data.adapters.objectStorage}</Property>
              <Property label="리뷰·검색 판단">{status.data.adapters.judge}</Property>
              <Property label="결제">{status.data.adapters.pg}</Property>
              <Property label="지오코더">{status.data.adapters.geocoder}</Property>
            </PropertyList>
            <Callout emoji="🧪">로컬 개발용 대체 구현이에요. 실제 결제·인증·판단기는 연결되지 않았어요.</Callout>
          </View>
        )}
        </> : null}
      </Sheet>
    </Screen>
  )
}
