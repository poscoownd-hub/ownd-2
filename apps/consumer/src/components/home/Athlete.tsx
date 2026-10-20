// 홈 히어로의 역동적인 인물(픽토그램). 사진·저작물 대신 직접 그린 벡터라 앱에 그대로 넣을 수 있다.
// 흰 외곽선 위에 남색 몸체를 겹쳐, 큰 글자 위에 올라가도 형태가 읽히게 한다.
import Svg, { Circle, G, Line, Path } from "react-native-svg"
import { home } from "./theme"

type P = [number, number]
const pose = {
  head: [124, 34] as P,
  neck: [116, 54] as P,
  hip: [96, 108] as P,
  backElbow: [84, 70] as P,
  backHand: [58, 58] as P,
  frontElbow: [140, 78] as P,
  frontHand: [160, 60] as P,
  kickKnee: [134, 124] as P,
  kickFoot: [176, 112] as P,
  standKnee: [80, 148] as P,
  standFoot: [96, 190] as P,
}
const limbs: P[][] = [
  [pose.neck, pose.hip],
  [pose.neck, pose.backElbow, pose.backHand],
  [pose.neck, pose.frontElbow, pose.frontHand],
  [pose.hip, pose.kickKnee, pose.kickFoot],
  [pose.hip, pose.standKnee, pose.standFoot],
]
const d = (pts: P[]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ")

export function Athlete({ size = 260, body = home.ink, outline = home.paper }: { size?: number; body?: string; outline?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 210 210" accessibilityLabel="공을 차는 선수 그림">
      {/* 속도선 */}
      <G stroke={home.cobalt} strokeWidth={3} strokeLinecap="round" opacity={0.55}>
        <Line x1={8} y1={96} x2={46} y2={96} />
        <Line x1={18} y1={112} x2={56} y2={112} />
        <Line x1={2} y1={128} x2={40} y2={128} />
      </G>
      {/* 외곽선 */}
      <G stroke={outline} strokeWidth={26} strokeLinecap="round" strokeLinejoin="round" fill="none">
        {limbs.map((l, i) => (
          <Path key={`o${i}`} d={d(l)} />
        ))}
      </G>
      <Circle cx={pose.head[0]} cy={pose.head[1]} r={21} fill={outline} />
      {/* 몸체 */}
      <G stroke={body} strokeWidth={17} strokeLinecap="round" strokeLinejoin="round" fill="none">
        {limbs.map((l, i) => (
          <Path key={`b${i}`} d={d(l)} />
        ))}
      </G>
      <Circle cx={pose.head[0]} cy={pose.head[1]} r={15} fill={body} />
      {/* 공 */}
      <Circle cx={196} cy={100} r={11} fill={home.white} stroke={body} strokeWidth={4} />
    </Svg>
  )
}
