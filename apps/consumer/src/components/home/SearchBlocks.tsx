// 홈 검색 블록: 엔터마다 입력한 문장이 블록 하나가 되어 검색창과 결과 상자 사이에 가로로 이어진다.
// 블록이 많으면 옆으로 넘겨 보고, X로 그 입력을 지운다(남은 입력으로 다시 정렬). 정렬 중에는 X를 잠근다(지운 입력이 늦게 기록되는 일 방지).
import { useRef } from "react"
import { Pressable, ScrollView, View } from "react-native"
import { X } from "lucide-react-native"
import { FontText as Text } from "@ownd/ui"
import type { SearchBlock } from "./usePlaceSearch"

export const SEARCH_BLOCKS_HEIGHT = 34

export function SearchBlocks({ blocks, locked, onRemove }: { blocks: SearchBlock[]; locked: boolean; onRemove: (turnKey: string) => void }) {
  const scroller = useRef<ScrollView>(null)
  const count = useRef(blocks.length)
  return (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={{ flexGrow: 0, height: SEARCH_BLOCKS_HEIGHT }}
      contentContainerStyle={{ alignItems: "center", gap: 6 }}
      // 새 블록이 생기면 끝(가장 최근 입력)으로 넘긴다. 지울 때는 위치를 그대로 둔다
      onContentSizeChange={() => {
        if (blocks.length > count.current) scroller.current?.scrollToEnd({ animated: true })
        count.current = blocks.length
      }}
    >
      {blocks.map((b) => (
        <View
          key={b.turnKey}
          style={{ height: SEARCH_BLOCKS_HEIGHT, maxWidth: 240, flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: 12, paddingRight: 3, borderRadius: SEARCH_BLOCKS_HEIGHT / 2, backgroundColor: "#000000", borderWidth: 1, borderColor: "rgba(255,255,255,0.65)" }}
        >
          <Text numberOfLines={1} style={{ flexShrink: 1, color: "#FFFFFF", fontSize: 12, fontWeight: "700" }}>{b.text}</Text>
          <Pressable
            onPress={() => onRemove(b.turnKey)}
            disabled={locked}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`‘${b.text}’ 지우기`}
            accessibilityState={{ disabled: locked }}
            style={({ pressed }) => ({ width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? "#333333" : "transparent", opacity: locked ? 0.4 : 1 })}
          >
            <X size={14} color="#FFFFFF" />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  )
}
