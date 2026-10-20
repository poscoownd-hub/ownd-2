// 설정: 사업자명·시설 전환·연결 상태·로그아웃.
import { useRouter } from "../lib/navigation"
import { Check, ChevronLeft } from "lucide-react-native"
import { Button, Icon, ListRow, Property, PropertyList, Screen, Section, TopBar } from "@ownd/ui"
import { OwnerPageHeader } from "../components/OwnerInlineContent"
import { useFacilities } from "../lib/facilities"
import { sportEmoji } from "../lib/labels"
import { logout, setCurrentFacility, useSession } from "../lib/session"
import { useSync } from "../lib/sync"

export default function Settings() {
  const router = useRouter()
  const session = useSession()
  const { facilities, current } = useFacilities()
  const { offline } = useSync()
  return (
    <Screen header={<TopBar title="설정" onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))} backIcon={ChevronLeft} />}>
      <OwnerPageHeader emoji="⚙️" title="설정" description={session?.displayName} />
      <Section title="시설">
        {facilities.map((f) => (
          <ListRow
            key={f.facilityId}
            emoji={sportEmoji(f.sports)}
            title={f.name}
            subtitle={f.regionLabel}
            right={f.facilityId === current?.facilityId ? <Icon as={Check} size={18} tone="accent" /> : undefined}
            onPress={() => setCurrentFacility(f.facilityId)}
          />
        ))}
      </Section>
      <Section title="연결 상태">
        <PropertyList>
          <Property label="서비스">{session?.authKind === "sample" ? "샘플 데이터 · 읽기 전용" : offline ? "연결 안 됨" : "연결됨"}</Property>
        </PropertyList>
      </Section>
      <Button kind="danger" label="로그아웃" onPress={() => void logout()} />
    </Screen>
  )
}
