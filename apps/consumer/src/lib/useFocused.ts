// 이 화면이 지금 보이는지(스택 위에 다른 화면·모달이 있으면 false). 아래 화면의 시트가 위 화면을 덮지 않게 할 때 쓴다.
import { useCallback, useState } from "react"
import { useFocusEffect } from "expo-router"

export function useFocused(): boolean {
  const [focused, setFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, []),
  )
  return focused
}
