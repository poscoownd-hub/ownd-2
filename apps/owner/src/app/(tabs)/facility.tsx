// 시설 탭 = 시설 정보(무엇을 파는가). (docs/SCREENS.md)
// 커버 → 종목 이모지 → 이름 + 운영 상태 → 속성표(속성 탭 → 편집 시트, 사유 → 변경 이력) → 설명 → 공간 목록 → 변경 이력 토글.
// 가격 변경·슬롯 만들기 등 공급 편집 UI는 없다(예약 > 시간표에만, #3).
import { useState } from "react"
import { View } from "react-native"
import { useRouter } from "../../lib/navigation"
import type { FacilityChangeLog } from "@ownd/core/contract"
import { AMENITY_LABELS, sportLabel } from "@ownd/core/contract"
import {
  FACILITY_STATUS_TAG,
  Button,
  Card,
  ListRow,
  Property,
  PropertyList,
  Row,
  SPACE_STATUS_TAG,
  Screen,
  Section,
  Tag,
  Toggle,
  Touchable,
  Txt,
  space,
} from "@ownd/ui"
import { FacilityFieldSheet, FIELD_LABEL, NewFacilitySheet, PolicySheet, type FacilityField } from "../../components/FacilitySheets"
import { QueryState } from "../../components/QueryState"
import { FacilityTopBar } from "../../components/FacilityTopBar"
import { api } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { dateTime } from "../../lib/format"
import { attributesText, CHANGE_TARGET_LABEL, CHANGE_TYPE_LABEL, hoursSummary, OWNERSHIP_LABEL } from "../../lib/labels"
import { setCurrentFacility } from "../../lib/session"
import { useApi } from "../../lib/useApi"
import { OwnerEmptyState } from "../../components/OwnerInlineContent"
import { OwnerStatusBadge, type OwnerTone } from "../../components/OwnerStatusBadge"

export default function FacilityTab() {
  const router = useRouter()
  const { current: f, list } = useFacilities()
  const fid = f?.facilityId ?? null
  const spaces = useApi(fid ? () => api.owner.spaces(fid) : null, ["owner-spaces", fid])
  const policy = useApi(fid ? () => api.owner.policy(fid) : null, ["owner-policy", fid])
  const log = useApi(fid ? () => api.owner.changeLog(fid) : null, ["owner-change-log", fid])
  // v3: 공공 데이터(공유누리·체육시설업 현황)에 같은 곳으로 보이는 자료. 내 시설 정보를 덮어쓰지 않는다(확인용)
  const matches = useApi(fid ? () => api.owner.externalMatches(fid) : null, ["owner-external-matches", fid])
  const [field, setField] = useState<FacilityField | null>(null)
  const [policyOpen, setPolicyOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const reload = () => {
    list.reload()
    policy.reload()
    log.reload()
    spaces.reload()
  }
  return (
    <Screen header={<FacilityTopBar homeLink />} onRefresh={list.refresh} refreshing={list.refreshing}>
      <Row justify="space-between" align="center" style={{ marginBottom: space.lg }}>
        <Row align="center" gap={space.xs}>
          <Txt style={{ fontSize: 22, lineHeight: 28 }}>🏟️</Txt>
          <Txt variant="pageTitle">시설</Txt>
        </Row>
        <Button kind="secondary" size="sm" label="📝 시설 등록" onPress={() => setNewOpen(true)} />
      </Row>
      {!f ? (
        list.data && !list.data.items.length ? (
          <OwnerEmptyState title="관리 중인 시설이 없어요" description="새 시설을 등록하면 공간과 첫 슬롯까지 한 번에 만들어요." />
        ) : (
          <QueryState q={list}>{() => null}</QueryState>
        )
      ) : (
        <>
          <Card style={{ marginBottom: space.md }}>
            <View style={{ gap: space.sm }}>
              <Touchable onPress={() => setField("name")} accessibilityRole="button" accessibilityLabel="시설 이름 수정">
                <Txt variant="pageTitle" numberOfLines={2}>{f.name}</Txt>
              </Touchable>
              <Row justify="space-between" align="center">
                <Txt variant="caption" tone="tertiary" numberOfLines={1} style={{ flex: 1 }}>{f.regionLabel}</Txt>
                <Touchable onPress={() => setField("status")} accessibilityRole="button" accessibilityLabel="운영 상태 수정">
                  <OwnerStatusBadge label={FACILITY_STATUS_TAG[f.status].label} tone={facilityTone(f.status)} />
                </Touchable>
              </Row>
            </View>
          </Card>
          <Card style={{ marginBottom: space.md }}>
            <Txt variant="smallStrong" style={{ marginBottom: space.xs }}>기본 정보</Txt>
            <PropertyList>
            <Property label="주소" onPress={() => setField("address")}>
              {`${f.address}`}
            </Property>
            <Property label="지도 위치" onPress={() => setField("location")}>
              {`${f.regionLabel} · ${f.location.lat.toFixed(6)}, ${f.location.lng.toFixed(6)}`}
            </Property>
            <Property label="시설 유형" onPress={() => setField("ownership")}>
              {OWNERSHIP_LABEL[f.ownership]}
            </Property>
            <Property label="종목" onPress={() => setField("sports")}>
              <Row wrap gap={space.xs}>
                {f.sports.map((s) => (
                  <Tag key={s} label={sportLabel(s)} tone="gray" />
                ))}
              </Row>
            </Property>
            <Property label="운영시간" onPress={() => setField("operatingHours")}>
              <View>
                {hoursSummary(f.operatingHours).map((l) => (
                  <Txt key={l} variant="small">
                    {l}
                  </Txt>
                ))}
              </View>
            </Property>
            <Property label="주차" onPress={() => setField("parkingInfo")}>
              {f.parkingInfo || "정보 없음"}
            </Property>
            <Property label="설비" onPress={() => setField("amenities")}>
              {f.amenities.length ? (
                <Row wrap gap={space.xs}>
                  {f.amenities.map((a) => (
                    <Tag key={a} label={AMENITY_LABELS[a]} tone="gray" />
                  ))}
                </Row>
              ) : (
                <Txt variant="small" tone="tertiary">없음</Txt>
              )}
            </Property>
            <Property label="취소 규정" onPress={() => setPolicyOpen(true)}>
              {policy.data ? `${policy.data.description} (v${policy.data.version})` : "불러오는 중"}
            </Property>
          </PropertyList>
          </Card>
          <Card style={{ marginBottom: space.md }}>
            <Txt variant="smallStrong" style={{ marginBottom: space.xs }}>시설 소개</Txt>
            <Touchable onPress={() => setField("description")} accessibilityRole="button" accessibilityLabel="설명 수정" style={{ paddingVertical: space.xs }}>
              <Txt variant="body" tone={f.description ? "default" : "tertiary"}>
                {f.description || "설명을 추가해요"}
              </Txt>
            </Touchable>
          </Card>
          <Section title="공간">
            <Card>
              <QueryState q={spaces}>
              {(d) => (
                <>
                  {d.items.map((sp) => (
                    <ListRow
                      key={sp.spaceId}
                      title={sp.name}
                      subtitle={[sp.indoor ? "실내" : "실외", `최대 ${sp.capacity}명`, attributesText(sp.attributes)].filter(Boolean).join(" · ")}
                      right={<OwnerStatusBadge label={SPACE_STATUS_TAG[sp.status].label} tone={spaceTone(sp.status)} />}
                      chevron
                      onPress={() => router.push({ pathname: "/space/[id]", params: { id: sp.spaceId } })}
                    />
                  ))}
                  <ListRow title="공간 추가" chevron onPress={() => router.push({ pathname: "/space/[id]", params: { id: "new" } })} />
                </>
              )}
              </QueryState>
            </Card>
          </Section>
          {matches.data?.items.length ? (
            <Section title="공공 데이터에 같은 곳으로 보이는 자료" caption="외부 출처 기록이에요. 내 시설 정보·예약 시간에는 반영되지 않아요.">
              <Card>
                {matches.data.items.map((m) => (
                <ListRow
                  key={m.listingId}
                  title={m.name}
                  subtitle={[m.sourceLabel, m.address, m.distanceKm !== null ? `${m.distanceKm.toFixed(2)}km` : null].filter(Boolean).join(" · ")}
                  meta={<OwnerStatusBadge label={m.mergeState === "LINKED" ? "연결됨" : m.mergeState === "DISTINCT" ? "다른 시설로 확인" : "검토 대기"} tone={m.mergeState === "LINKED" ? "success" : m.mergeState === "DISTINCT" ? "neutral" : "warning"} />}
                />
              ))}
              </Card>
            </Section>
          ) : null}
          <Toggle
            title="변경 이력"
            right={
              <Txt variant="caption" tone="tertiary">
                변경한 내용이 이력에 남아요
              </Txt>
            }
          >
            <QueryState q={log}>{(d) => <ChangeLogList items={d.items.slice(0, 20)} tz={f.timezone} />}</QueryState>
          </Toggle>
          <FacilityFieldSheet field={field} facility={f} onClose={() => setField(null)} onDone={reload} />
          <PolicySheet visible={policyOpen} facilityId={f.facilityId} policy={policy.data} onClose={() => setPolicyOpen(false)} onDone={reload} />
        </>
      )}
      <NewFacilitySheet
        visible={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={(id) => {
          setCurrentFacility(id)
          list.reload()
        }}
      />
    </Screen>
  )
}

function facilityTone(status: string): OwnerTone {
  if (status === "ACTIVE") return "success"
  if (status === "SUSPENDED") return "warning"
  if (status === "DRAFT") return "info"
  return "neutral"
}
function spaceTone(status: string): OwnerTone {
  return status === "ACTIVE" ? "success" : "neutral"
}

function changedKeys(c: FacilityChangeLog): string {
  const after = c.after && typeof c.after === "object" ? Object.keys(c.after as object) : []
  if (c.changeType === "CREATE") return ""
  const names = after.map((k) => FIELD_LABEL[k]).filter(Boolean)
  return names.length && names.length <= 4 ? names.join("·") : ""
}

function ChangeLogList({ items, tz }: { items: FacilityChangeLog[]; tz: string }) {
  if (!items.length) return <Txt variant="small" tone="tertiary">변경 이력이 없어요.</Txt>
  return (
    <View>
      {items.map((c) => {
        const keys = changedKeys(c)
        return (
          <ListRow
            key={c.changeId}
            title={`${CHANGE_TARGET_LABEL[c.targetType]} ${CHANGE_TYPE_LABEL[c.changeType]}${keys ? ` · ${keys}` : ""}`}
            subtitle={`${dateTime(c.changedAt, tz)} · ${c.reason ?? "사유 없음"} · ${c.actorType === "OPERATOR" ? "사업자" : c.actorType === "SYSTEM" ? "시스템" : c.actorType}`}
            numberOfLines={2}
          />
        )
      })}
      <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
        최근 20건
      </Txt>
    </View>
  )
}
