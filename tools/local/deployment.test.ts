import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

test("배포 사전 검사는 최신 추가형 마이그레이션과 공개 테스트 PG 차단값을 사용한다", () => {
  const result = execFileSync("python3", ["-B", "-c", `
import sys
sys.path.insert(0, sys.argv[1])
import cloudshellDeployV8 as d
assert d.ADDITIVE_MIGRATIONS == (
    '009_notifications.sql', '010_place_search.sql', '011_community_chat.sql',
    '012_school_reservations.sql', '013_workout_logs.sql')
valid = {'OWND_AUTH': 'firebase', 'FIREBASE_PROJECT_ID': 'ownd-ceb12', 'JEV_BASE_URL': 'https://fixture.invalid', 'JEV_API_KEY': 'fixture-not-a-real-key'}
d.assert_api_environment(valid)
for key, value in [('OWND_PUBLIC_TEST_PG', 'enabled'), ('OWND_ADMIN_OPS', 'status'), ('OWND_AUTH', 'dev'), ('OWND_BOOKING_FLOW', 'payment'), ('JEV_BASE_URL', '')]:
    try:
        d.assert_api_environment({**valid, key: value})
    except (AssertionError, ValueError):
        continue
    raise AssertionError('unsafe environment accepted: ' + key)
print('ok')
`, fileURLToPath(new URL("../aws", import.meta.url))], { encoding: "utf8" })
  assert.equal(result.trim(), "ok")
})

test("배포 적용 순서는 DB 확장 뒤 앱 코드이며 DB 실패 시 앱 갱신을 중단한다(격리 mock)", () => {
  const result = execFileSync("python3", ["-B", "-c", `
import sys, tempfile, hashlib, json
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import cloudshellDeployV8 as d
for fail_at in [None, '011_community_chat.sql']:
    events, applied = [], set()
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        (folder / 'SHA256SUMS').write_text('isolated fixture')
        digest = hashlib.sha256((folder / 'SHA256SUMS').read_bytes()).hexdigest()
        d.verify_artifacts = lambda _: None
        d.aws = lambda *args: {'Account': d.ACCOUNT}
        env = {'OWND_AUTH': 'firebase', 'FIREBASE_PROJECT_ID': 'ownd-ceb12', 'JEV_BASE_URL': 'https://fixture.invalid', 'JEV_API_KEY': 'fixture-not-real'}
        d.configuration = lambda fn: {'Handler': next(handler for function, handler, _ in d.FILES.values() if function == fn), 'State': 'Active', 'LastUpdateStatus': 'Successful', 'Runtime': 'nodejs24.x', 'VpcConfig': {'VpcId': 'vpc-02f78718152be98e6'}, 'Role': f'arn:aws:iam::{d.ACCOUNT}:role/ownd-dev-api-runtime', 'Environment': {'Variables': env}, 'CodeSha256': 'fixture'}
        d.publish = lambda fn: 'fixture-version'
        d.update_code = lambda _, name: events.append(name)
        d.reviewed_op = lambda enabled, _: events.append(('reviewed', enabled))
        def invoke(event, _):
            if event['op'] == 'apply-migration':
                events.append(event['name'])
                if event['name'] == fail_at:
                    raise RuntimeError('fixture migration failure')
                applied.add(event['name'])
                return {}
            return {'bookingOccupancy': {'mode': 'v7-shared'}, 'bookingApproval': {'approvalStatuses': True}, 'placeSearch': {'placeSearchSchema': True}, 'enabledOps': [], 'migrations': {name: {'applied': name in applied} for name in d.ADDITIVE_MIGRATIONS}}
        d.invoke = invoke
        sys.argv = ['deploy', '--folder', str(folder), '--apply', '--artifacts-sha', digest, '--reviewed-sha', d.MIGRATION_SHA]
        try:
            d.main()
        except RuntimeError:
            assert fail_at is not None
        if fail_at:
            assert 'ownd-api.zip' not in events and 'ownd-mobile.zip' not in events
        else:
            assert events == ['ownd-admin.zip', *d.ADDITIVE_MIGRATIONS, 'ownd-api.zip', 'ownd-mobile.zip']
print('ok')
`, fileURLToPath(new URL("../aws", import.meta.url))], { encoding: "utf8" })
  assert.equal(result.trim().split("\n").at(-1), "ok")
})
