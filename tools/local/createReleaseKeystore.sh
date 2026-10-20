#!/usr/bin/env bash
# 웹사이트 배포용 소비자 APK(kr.ownd.consumer) 서명 키를 만든다. 사장님이 직접 실행한다(비밀번호는 이 터미널에서만 입력).
#   bash tools/local/createReleaseKeystore.sh "<키를 저장할 폴더(저장소 밖)>"
# 만드는 것: <폴더>/ownd-release.keystore (PKCS12, 별칭 ownd-release, RSA 4096, 약 27년)
#            비밀번호는 macOS 키체인 항목 "ownd-release-keystore"에도 저장한다(빌드 스크립트가 출력 없이 읽음).
# 잃으면 이미 설치된 앱을 업데이트할 수 없다 → 키 파일과 비밀번호를 함께 따로 보관할 것.
set -euo pipefail

DIR="${1:-}"
if [ -z "$DIR" ]; then echo "사용법: bash tools/local/createReleaseKeystore.sh \"<저장할 폴더>\""; exit 2; fi
case "$DIR" in /*) ;; *) DIR="$PWD/$DIR";; esac
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
case "$DIR/" in "$REPO"/*) echo "저장소 안에는 만들지 않아요. 저장소 밖 폴더를 지정하세요."; exit 2;; esac
mkdir -p "$DIR"
DIR="$(cd "$DIR" && pwd)"
case "$DIR/" in "$REPO"/*) echo "저장소 안에는 만들지 않아요. 저장소 밖 폴더를 지정하세요."; exit 2;; esac

KS="$DIR/ownd-release.keystore"
ALIAS="ownd-release"
if [ -e "$KS" ]; then echo "이미 있어요: $KS (덮어쓰지 않음)"; exit 2; fi

KEYTOOL="keytool"
[ -x /opt/homebrew/opt/openjdk@17/bin/keytool ] && KEYTOOL=/opt/homebrew/opt/openjdk@17/bin/keytool

read -r -s -p "키 비밀번호(8자 이상): " PW; echo
read -r -s -p "한 번 더: " PW2; echo
if [ "$PW" != "$PW2" ]; then echo "비밀번호가 서로 달라요."; exit 2; fi
if [ "${#PW}" -lt 8 ]; then echo "8자 이상으로 정해 주세요."; exit 2; fi

# 비밀번호는 명령줄 인자가 아니라 환경변수로만 넘긴다(ps에 보이지 않게)
export OWND_KS_PW="$PW"
"$KEYTOOL" -genkeypair -storetype PKCS12 -keystore "$KS" -alias "$ALIAS" \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=OWND, O=OWND, C=KR" \
  -storepass:env OWND_KS_PW -keypass:env OWND_KS_PW >/dev/null
chmod 600 "$KS"

# 빌드 스크립트용: 키체인에 비밀번호 저장(-U: 있으면 갱신). 명령줄에 비밀번호를 남기지 않도록 키체인이 직접 묻는다
unset PW PW2
echo "같은 비밀번호를 키체인에 저장합니다(두 번 입력)."
security add-generic-password -U -s ownd-release-keystore -a ownd -w

echo "만들었어요: $KS (별칭 $ALIAS)"
echo "키체인 항목: ownd-release-keystore"
echo "Firebase·Google 콘솔에 등록할 지문:"
"$KEYTOOL" -list -v -keystore "$KS" -alias "$ALIAS" -storepass:env OWND_KS_PW | grep -E "SHA1:|SHA256:"
unset OWND_KS_PW
