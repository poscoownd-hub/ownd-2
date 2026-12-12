// 외부 장소 예약 UI 체험 전용. API·저장소·실제 예약 모델과 연결하지 않는다.
export type PreviewState = { date: string; time: string | null; party: number; step: "select" | "review" | "complete" }
export type PreviewAction = { type: "date"; date: string } | { type: "time"; time: string } | { type: "party"; party: number } | { type: "review" | "edit" | "complete" }
export function initialPreview(date: string): PreviewState {
  return { date, time: null, party: 2, step: "select" }
}
export function previewReducer(state: PreviewState, action: PreviewAction): PreviewState {
  switch (action.type) {
    case "date": return { ...state, date: action.date, time: null, step: "select" }
    case "time": return { ...state, time: action.time, step: "select" }
    case "party": return { ...state, party: Math.max(1, Math.min(30, Math.trunc(action.party))), step: "select" }
    case "review": return state.time ? { ...state, step: "review" } : state
    case "edit": return { ...state, step: "select" }
    case "complete": return state.step === "review" && state.time ? { ...state, step: "complete" } : state
    default: return state
  }
}
