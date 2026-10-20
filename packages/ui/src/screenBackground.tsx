import { createContext, useContext, type ReactNode } from "react"
import { Image, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from "react-native"

const ScreenBackgroundContext = createContext<ImageSourcePropType | null>(null)

export function ScreenBackgroundProvider({ source, children }: { source: ImageSourcePropType; children: ReactNode }) {
  return <ScreenBackgroundContext.Provider value={source}>{children}</ScreenBackgroundContext.Provider>
}

export function ScreenBackground({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const source = useContext(ScreenBackgroundContext)
  if (!source) return <>{children}</>
  return (
    <View style={[{ flex: 1 }, style]}>
      <Image source={source} resizeMode="cover" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, width: "100%", height: "100%" }} />
      {children}
    </View>
  )
}
