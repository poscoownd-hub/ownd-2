# OWND — 에이전트 작업 규칙

운동 시설 예약 플랫폼. 소비자 앱(apps/consumer)·사장님 앱(apps/owner)과 서버(server)로 이루어진 npm workspaces 저장소.

## 구조

- packages/core — 계약(contract)·도메인 규칙·서비스·저장소/외부 어댑터·API 클라이언트. 서버와 두 앱이 함께 쓴다.
- packages/ui — React Native UI 키트(두 앱 공용), 카카오 지도 컴포넌트.
- packages/app — 두 앱 공통 기반(저장소·세션·오류·동기화·useApi·알림·Firebase 로그인·지도 설정·라벨).
- server/src — 운영에서 실행되는 코드만(로컬 HTTP 서버 main.ts, Lambda 핸들러).
- tools/local — 로컬 개발 전용(시드, Expo 실행 래퍼, 테스트 APK, Mac↔클라우드 브리지, 로컬 검증).
- tools/aws — 배포·운영 전용(Lambda 묶음, CloudShell 스크립트, 관리 작업·공공데이터 CLI, PostgreSQL 도구).
- docs — RUNNING(실행), CONTRACT(API·데이터 계약), SCREENS(화면 구성), STATUS(진행·배포·남은 일) 4개만 둔다.

## 규칙

- 두 앱에 같은 코드가 생기면 packages/app 또는 packages/ui로 옮긴다. 앱 폴더에는 화면과 앱별 설정만 둔다.
- API·데이터 형태를 바꾸면 docs/CONTRACT.md를 함께 고친다. 결정 번호(D3…)는 코드 주석이 참조하므로 바꾸지 않는다.
- .env·자격 증명 파일은 열거나 출력하지 않는다. 변수 이름은 .env.example을 본다.
- 파일 삭제는 목록을 사용자에게 보여 승인을 받은 뒤에 한다. AWS 배포·운영 변경도 사용자 승인 후에만 한다.
- 끝내기 전에 `npm run typecheck`, `npm test`, `npm run lint -w @ownd/consumer`, `npm run lint -w @ownd/owner`를 통과시킨다.

## Expo 앱 (apps/*)

### Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
