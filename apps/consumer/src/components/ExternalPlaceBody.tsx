// 외부 공공·민간 시설 상세 본문(설명·예약 경로·이용 조건·주변 주차장·관련 강좌).
// 시설 상세 화면(app/place/[id])과 홈 검색 바텀시트(home/PublicPlaceSheet)가 같은 내용을 보여 준다.
import type { ReactNode } from "react"
import { View } from "react-native"
import type { ExternalPlaceDetailRes } from "@ownd/core/contract"
import { sportLabel } from "@ownd/core/contract"
import { Button, Callout, Divider, ListRow, PageHeader, Property, PropertyList, Row, Section, Tag, Txt, space } from "@ownd/ui"
import { dateTimeLabel } from "../lib/format"
import { CONNECTION_TAG, DATA_NATURE_LABEL, FRESHNESS_TAG } from "../lib/labels"
import { externalLinkOf } from "../lib/externalLink"
import { externalSourceSector } from "./home/homeJev"

export function ExternalPlaceBody({ d, onOpen, onCall, onOpenPlace, map, integrated = false }: {
  d: ExternalPlaceDetailRes
  onOpen: (url: string) => void
  onCall: (tel: string) => void
  /** 주변 주차장·관련 강좌를 눌렀을 때(다른 외부 항목 상세) */
  onOpenPlace: (listingId: string) => void
  /** 머리글 아래에 넣을 지도(홈 바텀시트) */
  map?: ReactNode
  /** 예약 상세가 이미 표시한 기본 정보·후기는 반복하지 않는다. */
  integrated?: boolean
}) {
  const l = d.listing
  const conn = CONNECTION_TAG[l.connectionLevel]
  const fresh = FRESHNESS_TAG[d.freshness]
  const link = externalLinkOf(d)
  const elig = l.eligibility
  const kindLabel = l.kind === "PROGRAM" ? "운동 강좌" : l.kind === "PARKING" ? "공유 주차장" : "시설"
  const meta = <Row wrap gap={space.xs}>
    <Tag label={externalSourceSector(l.source)} tone="default" />
    <Tag label={conn.label} tone={conn.tone} dot />
    <Tag label={fresh.label} tone={fresh.tone} />
    {l.sourceAvailabilityFlag ? <Tag label={`기관 표시: ${l.sourceAvailabilityFlag === "Y" ? "사용 가능 자원" : "사용 불가 자원"}`} tone={l.sourceAvailabilityFlag === "Y" ? "green" : "gray"} /> : null}
  </Row>
  return (
    <View>
      {integrated ? meta : <PageHeader title={l.name} description={[kindLabel, l.sportCodes.map(sportLabel).join("·") || null].filter(Boolean).join(" · ")} meta={meta} />}
      {map}

      <Section title="예약 경로">
        {link ? <Button label={link.label} onPress={() => onOpen(link.url)} full /> : null}
        {d.channel ? (
          <View style={{ gap: space.sm }}>
            <Property label="어디서">{d.channel.name}</Property>
            {d.channel.cta.kind === "CALL" && l.phone ? <Button kind="secondary" label={`${d.channel.cta.label} · ${l.phone}`} onPress={() => onCall(l.phone!)} full /> : null}
            {d.channel.cta.kind === "VISIT" ? <Callout>방문·전화로 접수하는 곳이에요. 운영 시간은 기관에 확인하세요.</Callout> : null}
            {d.channel.cta.kind === "NONE" && !link ? <Callout>공식 예약 경로를 확인하지 못했어요. 기관에 직접 문의해야 해요.</Callout> : null}
            {d.channel.badges.length ? (
              <Row wrap gap={space.xs}>
                {d.channel.badges.map((b) => (
                  <Tag key={b} label={b} tone="gray" />
                ))}
              </Row>
            ) : null}
          </View>
        ) : !link ? (
          <Callout>공식 예약 경로를 확인하지 못했어요.</Callout>
        ) : null}
      </Section>

      <Section title="이 정보는">
        {d.dataNotes.map((n) => (
          <Callout key={n} style={{ marginBottom: space.sm }}>
            {n}
          </Callout>
        ))}
      </Section>

      <PropertyList>
        {!integrated ? <Property label="출처">{d.sourceLabel}</Property> : null}
        <Property label="데이터 성격">{DATA_NATURE_LABEL[l.dataNature]}</Property>
        {l.sourceCategory && (!integrated || !l.sportCodes.map(sportLabel).includes(l.sourceCategory)) ? <Property label={integrated ? "기관 분류" : "분류"}>{l.sourceCategory}</Property> : null}
        {l.operatorName ? <Property label="운영 기관">{l.operatorName}</Property> : null}
        {!integrated && l.address ? <Property label="주소">{l.address}</Property> : null}
        {l.phone ? <Property label="전화">{l.phone}</Property> : null}
        <Property label="출처 기준일">{l.sourceUpdatedAt ?? "미상"}</Property>
        <Property label="오운디 확인">{dateTimeLabel(l.fetchedAt)}</Property>
        <Property label="종목 판정">{l.sportBasis}</Property>
      </PropertyList>

      {elig.residency || elig.qualification || elig.capacity || elig.free !== null || elig.feeText ? (
        <Section title="이용 조건(기관 표시)">
          {elig.residency ? <Property label="주민 조건">{elig.residency}</Property> : null}
          {elig.qualification ? <Property label="자격·주의">{elig.qualification}</Property> : null}
          {elig.capacity ? <Property label="인원">{elig.capacity}</Property> : null}
          {elig.free !== null ? <Property label="요금">{elig.free ? "무료" : "유료"}</Property> : null}
          {elig.feeText ? <Property label="금액">{elig.feeText}</Property> : null}
          <Txt variant="caption" tone="tertiary">기관이 공개한 문구 그대로예요. 오운디 결제 금액이 아니에요.</Txt>
        </Section>
      ) : null}

      {l.kind !== "PARKING" ? (
        <Section title="주변 공유 주차장" caption="공유누리 주차장 목록 · 1.5km 이내">
          {d.nearbyParking.length ? (
            d.nearbyParking.map((p, i) => (
              <View key={p.listingId}>
                {i ? <Divider /> : null}
                <ListRow title={p.name} subtitle={[`${p.distanceKm.toFixed(1)}km`, p.free === true ? "무료" : p.free === false ? "유료" : null, p.address].filter(Boolean).join(" · ")} onPress={() => onOpenPlace(p.listingId)} />
              </View>
            ))
          ) : (
            <Txt variant="small" tone="tertiary">{l.location ? "가까운 공유 주차장 정보가 없어요." : "좌표가 없어 주변 주차장을 찾을 수 없어요."}</Txt>
          )}
        </Section>
      ) : null}

      {d.relatedPrograms.length ? (
        <Section title="같은 곳의 운동 강좌">
          {d.relatedPrograms.map((p, i) => (
            <View key={p.listingId}>
              {i ? <Divider /> : null}
              <ListRow title={p.name} subtitle={p.reservationMethod ?? undefined} onPress={() => onOpenPlace(p.listingId)} />
            </View>
          ))}
        </Section>
      ) : null}

      {!integrated ? <Section title="후기">
        <Txt variant="small" tone="secondary">오운디 방문 인증 후기가 없는 시설이에요. 오운디에서 예약하고 이용한 곳에만 방문 인증 후기가 남아요.</Txt>
      </Section> : null}
    </View>
  )
}
