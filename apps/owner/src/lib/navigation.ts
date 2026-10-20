// 사장님 화면의 이동 경로. 별도 앱과 통합 앱에서 같은 화면을 재사용한다.
import { useMemo } from "react"
import { useRouter as useExpoRouter, useSegments, type Href } from "expo-router"

function partnerHref(href: Href): Href {
  const pathname = typeof href === "string" ? href : href.pathname
  if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname === "/partner" || pathname.startsWith("/partner/")) return href
  const scoped = pathname === "/" ? "/partner" : `/partner${pathname}`
  return typeof href === "string" ? scoped as Href : { ...href, pathname: scoped } as Href
}

export function useRouter() {
  const router = useExpoRouter()
  const embedded = useSegments()[0] === "partner"
  return useMemo(() => !embedded ? router : {
    ...router,
    push: (href: Href, ...options: Parameters<typeof router.push> extends [Href, ...infer Rest] ? Rest : never) => router.push(partnerHref(href), ...options),
    replace: (href: Href, ...options: Parameters<typeof router.replace> extends [Href, ...infer Rest] ? Rest : never) => router.replace(partnerHref(href), ...options),
    navigate: (href: Href, ...options: Parameters<typeof router.navigate> extends [Href, ...infer Rest] ? Rest : never) => router.navigate(partnerHref(href), ...options),
  }, [router, embedded])
}
