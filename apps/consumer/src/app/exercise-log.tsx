import { useState } from "react"
import { Pressable, TextInput, View } from "react-native"
import { router } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Button, EmptyState, ErrorState, LoadingState, Screen, TopBar, Txt, useToast, space } from "@ownd/ui"
import type { CreateWorkoutLogReq, WorkoutLog } from "@ownd/core/contract"
import { api, errorMessage, isUnreachable } from "../lib/api"
import { useSession } from "../lib/session"
import { useApi } from "../lib/useApi"

const fieldStyle = {
  borderWidth: 1,
  borderColor: "#DDDDDD",
  borderRadius: 10,
  paddingHorizontal: 12,
  paddingVertical: 12,
  fontSize: 15,
  color: "#111111",
  backgroundColor: "#FFFFFF",
} as const

type WorkoutForm = {
  date: string
  weightTraining: string[]
  cardioType: string
  cardioDuration: string
  targetArea: string
  review: string
}

function emptyForm(): WorkoutForm {
  return {
    date: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }),
    weightTraining: [""],
    cardioType: "",
    cardioDuration: "",
    targetArea: "",
    review: "",
  }
}

export default function ExerciseLog() {
  const session = useSession()
  const toast = useToast()
  const logs = useApi(() => api.workoutLogs(), ["workout-logs"])
  const [form, setForm] = useState<WorkoutForm>(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)

  const startCreate = () => {
    setEditingId(null)
    setForm(emptyForm())
    setFormOpen(true)
  }

  const startEdit = (log: WorkoutLog) => {
    setEditingId(log.logId)
    setForm({
      date: log.date,
      weightTraining: log.weightTraining.length ? log.weightTraining : [""],
      cardioType: log.cardio.type,
      cardioDuration: log.cardio.durationMinutes === null ? "" : String(log.cardio.durationMinutes),
      targetArea: log.targetArea,
      review: log.review,
    })
    setFormOpen(true)
  }

  const save = async () => {
    const weightTraining = form.weightTraining.map((item) => item.trim()).filter(Boolean)
    const cardioType = form.cardioType.trim()
    const durationText = form.cardioDuration.trim()
    const durationMinutes = durationText ? Number(durationText) : null
    if (!form.date) { toast("운동 날짜를 입력해주세요."); return }
    if (!weightTraining.length && !cardioType) { toast("웨이트 또는 유산소 운동을 하나 이상 입력해주세요."); return }
    if (durationText && (!Number.isSafeInteger(durationMinutes) || durationMinutes! < 1 || durationMinutes! > 1440)) {
      toast("유산소 시간은 1~1440분으로 입력해주세요.")
      return
    }
    if (!cardioType && durationMinutes !== null) { toast("유산소 종목을 먼저 입력해주세요."); return }

    const input: CreateWorkoutLogReq = {
      date: form.date as CreateWorkoutLogReq["date"],
      weightTraining,
      cardio: { type: cardioType, durationMinutes: cardioType ? durationMinutes : null },
      targetArea: form.targetArea.trim(),
      review: form.review.trim(),
    }
    setBusy(true)
    try {
      if (editingId) await api.updateWorkoutLog(editingId, input)
      else await api.createWorkoutLog(input)
      setFormOpen(false)
      setEditingId(null)
      toast(editingId ? "운동일지를 수정했어요." : "운동일지를 저장했어요.")
      logs.reload()
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (logId: string) => {
    setBusy(true)
    try {
      await api.deleteWorkoutLog(logId)
      logs.setData((current) => current ? { items: current.items.filter((item) => item.logId !== logId) } : current)
      setDeleteConfirmId(null)
      toast("운동일지를 삭제했어요.")
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const rows = logs.data?.items ?? []

  return (
    <Screen
      header={
        <TopBar
          onBack={() => (router.canGoBack() ? router.back() : router.replace("/my"))}
          backIcon={ChevronLeft}
          title="운동일지"
        />
      }
    >
      {!session ? (
        <EmptyState title="로그인 후 운동일지를 볼 수 있어요" description="로그인하고 다시 시도해주세요." />
      ) : formOpen ? (
        <View style={{ gap: space.md, paddingVertical: space.md, paddingBottom: space.xl }}>
          <Txt variant="pageTitle">{editingId ? "운동일지 수정" : "운동 기록하기"}</Txt>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">날짜 *</Txt>
            <TextInput value={form.date} onChangeText={(date) => setForm((current) => ({ ...current, date }))} placeholder="YYYY-MM-DD" maxLength={10} style={fieldStyle} />
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">웨이트 운동</Txt>
            {form.weightTraining.map((item, index) => (
              <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
                <TextInput value={item} onChangeText={(value) => setForm((current) => ({ ...current, weightTraining: current.weightTraining.map((row, rowIndex) => rowIndex === index ? value : row) }))} placeholder="예: 스쿼트" maxLength={80} style={{ ...fieldStyle, flex: 1 }} />
                {form.weightTraining.length > 1 ? <Button kind="secondary" label="삭제" onPress={() => setForm((current) => ({ ...current, weightTraining: current.weightTraining.filter((_, rowIndex) => rowIndex !== index) }))} /> : null}
              </View>
            ))}
            <Button kind="secondary" label="웨이트 운동 추가" disabled={form.weightTraining.length >= 20} onPress={() => setForm((current) => ({ ...current, weightTraining: [...current.weightTraining, ""] }))} />
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">유산소 운동</Txt>
            <TextInput value={form.cardioType} onChangeText={(cardioType) => setForm((current) => ({ ...current, cardioType }))} placeholder="종목 (예: 러닝)" maxLength={80} style={fieldStyle} />
            <TextInput value={form.cardioDuration} onChangeText={(cardioDuration) => setForm((current) => ({ ...current, cardioDuration }))} placeholder="운동 시간 (분)" keyboardType="numeric" maxLength={4} style={fieldStyle} />
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">운동 부위</Txt>
            <TextInput value={form.targetArea} onChangeText={(targetArea) => setForm((current) => ({ ...current, targetArea }))} placeholder="예: 하체" maxLength={120} style={fieldStyle} />
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">오늘의 한줄평</Txt>
            <TextInput value={form.review} onChangeText={(review) => setForm((current) => ({ ...current, review }))} placeholder="오늘 운동은 어땠나요?" maxLength={500} multiline textAlignVertical="top" style={{ ...fieldStyle, minHeight: 92 }} />
          </View>
          <Button label={editingId ? "수정 저장" : "운동일지 저장"} busy={busy} disabled={busy} onPress={() => void save()} />
          <Button kind="secondary" label="취소" disabled={busy} onPress={() => { setFormOpen(false); setEditingId(null) }} />
        </View>
      ) : (
        <View style={{ gap: space.md, paddingVertical: space.md, paddingBottom: space.xl }}>
          <View style={{ gap: space.xs }}>
            <Txt variant="pageTitle">마이 운동일지</Txt>
            <Txt variant="small" tone="secondary">내 운동 기록은 나만 볼 수 있어요.</Txt>
          </View>
          <Button label="운동 기록 추가" onPress={startCreate} />
          {logs.loading ? <LoadingState /> : logs.error ? <ErrorState offline={isUnreachable(logs.error)} message={errorMessage(logs.error)} onRetry={logs.reload} /> : rows.length === 0 ? (
            <EmptyState title="아직 운동일지가 없어요" description="웨이트나 유산소 운동을 기록해보세요." />
          ) : rows.map((log) => (
            <View key={log.logId} style={{ padding: space.md, borderWidth: 1, borderColor: "#E5E5E5", borderRadius: 12, gap: space.sm }}>
              <Pressable accessibilityRole="button" onPress={() => startEdit(log)} style={{ gap: space.xs }}>
                <Txt variant="bodyStrong">{log.date}</Txt>
                {log.weightTraining.length ? <Txt>🏋️ {log.weightTraining.join(" · ")}</Txt> : null}
                {log.cardio.type ? <Txt>🔥 {log.cardio.type}{log.cardio.durationMinutes ? ` · ${log.cardio.durationMinutes}분` : ""}</Txt> : null}
                {log.targetArea ? <Txt variant="small" tone="secondary">운동 부위 · {log.targetArea}</Txt> : null}
                {log.review ? <Txt variant="small">{log.review}</Txt> : null}
              </Pressable>
              <View style={{ flexDirection: "row", gap: space.xs }}>
                <Button kind="secondary" label="수정" disabled={busy} onPress={() => startEdit(log)} />
                <Button kind="danger" label="삭제" disabled={busy} onPress={() => setDeleteConfirmId(log.logId)} />
              </View>
              {deleteConfirmId === log.logId ? (
                <View style={{ gap: space.xs }}>
                  <Txt variant="small" tone="secondary">이 운동일지를 삭제할까요? 삭제하면 복구할 수 없어요.</Txt>
                  <View style={{ flexDirection: "row", gap: space.xs }}>
                    <Button kind="danger" label="삭제 확인" busy={busy} disabled={busy} onPress={() => void remove(log.logId)} />
                    <Button kind="secondary" label="취소" disabled={busy} onPress={() => setDeleteConfirmId(null)} />
                  </View>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </Screen>
  )
}
