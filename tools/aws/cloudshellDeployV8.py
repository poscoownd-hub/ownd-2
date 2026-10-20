"""현재 로컬 코드 배포 준비(008 승인제 + 009~013 추가형 + 서버 코드).
파일명은 기존 호출 호환을 위해 유지한다. 기본 실행은 로컬 ZIP만 검사하며 AWS를 호출하지 않는다.

저장소 루트에서:
  python3 tools/aws/cloudshellDeployV8.py --folder outputs/lambda-v13
  python3 tools/aws/cloudshellDeployV8.py --folder outputs/lambda-v13 --preflight --artifacts-sha <검토한 SHA256SUMS 해시>
  python3 tools/aws/cloudshellDeployV8.py --folder outputs/lambda-v13 --apply --artifacts-sha <같은 해시> --reviewed-sha <008 해시>

실제 적용은 별도 사용자 승인 후에만 한다. 자동 재시도 없음:
  현재 admin/api/mobile 코드 버전 보존 → admin 갱신 → 008 검토형 적용(권한은 finally에서 다시 끔)
  → 009~013 추가형 적용/상태 확인 → api/mobile 코드 갱신(환경변수·VPC·역할 보존).
인증서 갱신 전용 함수와 주소 검색 함수는 변경하지 않는다.
"""
import argparse
import base64
import hashlib
import json
import os
import tempfile
import zipfile
from pathlib import Path

from cloudshellCreateFunctions import ACCOUNT, REGION, aws

MIGRATION = "008_booking_approval.sql"
MIGRATION_SHA = "20053ab966127d73666e8c55bc9e5ca7cca80fc4695d4fe3be78deb0eee37116"
ROLLBACK_SHA = "d99d5236ec8110821679ac9ce8e1688691923b4aa2820bbbc0410e47ad82d39c"
FILES = {
    "ownd-admin.zip": ("ownd-dev-admin", "server/src/adminLambda.handler", ""),
    "ownd-api.zip": ("ownd-dev-api", "server/src/lambda.handler", ""),
    "ownd-mobile.zip": ("ownd-dev-mobile-api", "server/src/publicHttpApi.handler", ""),
}
ADDITIVE_MIGRATIONS = (
    "009_notifications.sql", "010_place_search.sql", "011_community_chat.sql",
    "012_school_reservations.sql", "013_workout_logs.sql",
)


def artifact_hashes(folder):
    hashes = {}
    for line in (folder / "SHA256SUMS").read_text().splitlines():
        parts = line.split()
        if len(parts) != 2:
            raise ValueError("SHA256SUMS 형식 오류")
        sha, name = parts
        if name not in FILES or name in hashes or len(sha) != 64 or any(c not in "0123456789abcdef" for c in sha):
            raise ValueError("검토할 ZIP 3종의 SHA-256만 지정하세요")
        hashes[name] = sha
    if set(hashes) != set(FILES):
        raise ValueError("SHA256SUMS에 ZIP 3종이 모두 필요해요")
    return hashes


def assert_api_environment(env):
    assert env.get("OWND_AUTH") == "firebase" and env.get("FIREBASE_PROJECT_ID") == "ownd-ceb12"
    assert env.get("OWND_PUBLIC_TEST_PG") != "enabled" and not env.get("OWND_ADMIN_OPS")
    assert env.get("OWND_BOOKING_FLOW", "approval") == "approval", "승인제 설정 확인 필요"
    assert env.get("JEV_BASE_URL") and env.get("JEV_API_KEY"), "홈 검색용 Jev 설정 확인 필요"


def verify_artifacts(folder):
    global FILES
    hashes = artifact_hashes(folder)
    FILES = {name: (function, handler, hashes[name]) for name, (function, handler, _) in FILES.items()}
    for name, (_, handler, expected) in FILES.items():
        path = folder / name
        assert hashlib.sha256(path.read_bytes()).hexdigest() == expected, name
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            assert archive.testzip() is None, name
            assert handler.rsplit(".", 1)[0] + ".js" in names, name
            assert not any(".env" in p.split("/") or p.endswith(".db") or ".data" in p.split("/") for p in names), name
            # 승인제 코드가 들어 있는지(서비스·상태 값)
            bookings = archive.read("packages/core/src/services/bookings.js").decode()
            assert "approveBooking" in bookings and "REQUESTED" in bookings, name
            sql = [p for p in names if p.endswith(".sql")]
            if name == "ownd-admin.zip":
                for file, sha in [("008_booking_approval.sql", MIGRATION_SHA), ("008_booking_approval_rollback.sql", ROLLBACK_SHA)]:
                    match = [p for p in sql if p.endswith("/" + file)]
                    assert len(match) == 1 and hashlib.sha256(archive.read(match[0])).hexdigest() == sha, file
                for file in ADDITIVE_MIGRATIONS:
                    assert f"packages/core/src/adapters/postgres/migrations/{file}" in names, file
            else:
                assert not sql, name
            # main의 공통 정적 의존성(갱신은 로컬 저장소에서만 실행하더라도 파일은 필요).
            assert "server/src/firebaseCertRefresher.js" in names, name


def configuration(function):
    return aws("lambda", "get-function-configuration", "--function-name", function)


def publish(function):
    before = configuration(function)
    v = aws("lambda", "publish-version", "--function-name", function, "--description", "before v8 (approval booking)")
    print(json.dumps({"function": function, "rollbackVersion": v["Version"], "codeSha256": v["CodeSha256"]}))
    assert v["CodeSha256"] == before["CodeSha256"]
    return v["Version"]


def update_code(folder, name):
    function, handler, sha = FILES[name]
    before = configuration(function)
    assert before["Handler"] == handler and before["Runtime"] == "nodejs24.x"
    assert before["State"] == "Active" and before["LastUpdateStatus"] == "Successful"
    aws("lambda", "update-function-code", "--function-name", function, "--revision-id", before["RevisionId"], "--zip-file", "fileb://" + str((folder / name).resolve()))
    aws("lambda", "wait", "function-updated-v2", "--function-name", function)
    after = configuration(function)
    assert after["CodeSha256"] == base64.b64encode(bytes.fromhex(sha)).decode()
    assert after["Environment"] == before["Environment"] and after["VpcConfig"] == before["VpcConfig"] and after["Role"] == before["Role"]
    print(json.dumps({"function": function, "update": after["LastUpdateStatus"], "codeSha256": after["CodeSha256"], "environmentPreserved": True}))


def reviewed_op(enabled, folder):
    current = configuration("ownd-dev-admin")
    variables = dict(current["Environment"]["Variables"])
    ops = [p for p in variables.get("OWND_ADMIN_OPS", "").split(",") if p and p != "apply-reviewed-migration"]
    if enabled:
        ops.append("apply-reviewed-migration")
    variables["OWND_ADMIN_OPS"] = ",".join(ops)
    aws("lambda", "update-function-configuration", "--cli-input-json", "file:///dev/stdin", input_json={
        "FunctionName": "ownd-dev-admin", "RevisionId": current["RevisionId"],
        "Environment": {"Variables": variables},
    })
    aws("lambda", "wait", "function-updated-v2", "--function-name", "ownd-dev-admin")
    assert configuration("ownd-dev-admin")["Environment"]["Variables"] == variables


def invoke(event, folder):
    payload = folder / "event.json"
    result = folder / "result.json"
    payload.write_text(json.dumps(event))
    response = aws("lambda", "invoke", "--function-name", "ownd-dev-admin", "--cli-binary-format", "raw-in-base64-out", "--payload", "file://" + str(payload), str(result))
    output = json.loads(result.read_text())
    if response.get("FunctionError") or not output.get("ok"):
        raise RuntimeError("관리 작업 실패: " + json.dumps(output)[:500] + " — 원인을 확인하기 전에는 다시 실행하지 마세요")
    print(json.dumps(output))
    return output["result"]


def main():
    if not __debug__:
        raise RuntimeError("검증을 끄는 python -O 실행은 허용하지 않아요")
    parser = argparse.ArgumentParser()
    parser.add_argument("--folder", type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument("--preflight", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--reviewed-sha")
    parser.add_argument("--artifacts-sha", help="검토한 SHA256SUMS 파일 자체의 SHA-256(원격 조회/적용 전 필수)")
    args = parser.parse_args()
    verify_artifacts(args.folder)
    artifacts_sha = hashlib.sha256((args.folder / "SHA256SUMS").read_bytes()).hexdigest()
    if not args.preflight and not args.apply:
        print(json.dumps({"apply": False, "artifactsVerified": len(FILES), "artifactsSha256": artifacts_sha, "account": ACCOUNT, "region": REGION, "migration": MIGRATION, "additiveMigrations": ADDITIVE_MIGRATIONS, "migrationSha256": MIGRATION_SHA, "rollbackSha256": ROLLBACK_SHA}))
        return
    if args.artifacts_sha != artifacts_sha:
        parser.error("검토한 SHA256SUMS 해시(--artifacts-sha)가 필요해요")
    assert aws("sts", "get-caller-identity")["Account"] == ACCOUNT
    for _, (function, handler, _) in FILES.items():
        current = configuration(function)
        assert current["Handler"] == handler and current["State"] == "Active" and current["LastUpdateStatus"] == "Successful"
        assert current["Runtime"] == "nodejs24.x"
        assert current["VpcConfig"]["VpcId"] == "vpc-02f78718152be98e6"
        assert current["Role"] == f"arn:aws:iam::{ACCOUNT}:role/ownd-dev-api-runtime"
        env = current["Environment"]["Variables"]
        if function in ("ownd-dev-api", "ownd-dev-mobile-api"):
            assert_api_environment(env)
        print(json.dumps({"function": function, "state": current["State"], "handler": handler, "codeSha256": current["CodeSha256"], "bookingFlowEnv": env.get("OWND_BOOKING_FLOW", "(없음 → approval)") if function != "ownd-dev-admin" else None}))
    assert "apply-reviewed-migration" not in configuration("ownd-dev-admin")["Environment"]["Variables"].get("OWND_ADMIN_OPS", "").split(",")
    if not args.apply:
        return
    if args.reviewed_sha != MIGRATION_SHA:
        parser.error("승인한 008 SHA-256(--reviewed-sha)이 필요해요")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="ownd-v8-") as temp:
        folder = Path(temp)
        versions = {function: publish(function) for (function, _, _) in FILES.values()}
        (args.folder / "rollback-versions.json").write_text(json.dumps(versions, indent=2))
        update_code(args.folder, "ownd-admin.zip")
        before = invoke({"op": "status"}, folder)
        assert before["bookingOccupancy"]["mode"] == "v7-shared", before["bookingOccupancy"]
        if not before["bookingApproval"]["approvalStatuses"]:
            try:
                reviewed_op(True, folder)
                result = invoke({"op": "apply-reviewed-migration", "name": MIGRATION, "confirmSha256": MIGRATION_SHA}, folder)
                assert result["after"]["approvalStatuses"] is True and result["after"]["mode"] == "v7-shared", result
            finally:
                reviewed_op(False, folder)
        # 추가형 009~013도 앱 코드보다 먼저 적용한다(기존 데이터 삭제/초기화 없음).
        for migration in ADDITIVE_MIGRATIONS:
            status = invoke({"op": "status"}, folder)
            if not status["migrations"].get(migration, {}).get("applied"):
                invoke({"op": "apply-migration", "name": migration}, folder)
            status = invoke({"op": "status"}, folder)
            assert status["migrations"][migration]["applied"] is True, migration
        status = invoke({"op": "status"}, folder)
        assert status["bookingApproval"]["approvalStatuses"] is True
        assert status["bookingOccupancy"]["mode"] == "v7-shared"
        assert status["placeSearch"]["placeSearchSchema"] is True
        assert "apply-reviewed-migration" not in status["enabledOps"]
        for name in ("ownd-api.zip", "ownd-mobile.zip"):
            update_code(args.folder, name)
        print(json.dumps({"done": True, "rollbackVersions": versions}))


if __name__ == "__main__":
    main()
