import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

test("AWS refresh 설정 병합은 기존 운영 설정을 보존하고 Jev 값만 허용한다", () => {
  const result = execFileSync("python3", ["-B", "-c", `
import sys
sys.path.insert(0, sys.argv[1])
import cloudshellRefresh as r
before = {'PGHOST':'fixture-db', 'PGPASSWORD':'fixture-password', 'OWND_AUTH':'firebase'}
source = {'JEV_BASE_URL':'https://api.typesafe.ai/v1/systemone', 'JEV_API_KEY':'fixture-not-real', 'PGHOST':'wrong-local-db', 'OWND_AUTH':'dev'}
after = r.merge_jev_environment(before, source)
assert after == {**before, 'JEV_BASE_URL':source['JEV_BASE_URL'], 'JEV_API_KEY':source['JEV_API_KEY']}
assert before['PGHOST']=='fixture-db' and 'JEV_API_KEY' not in before
try:
    r.merge_jev_environment(before, {'JEV_BASE_URL':source['JEV_BASE_URL']})
except ValueError:
    pass
else:
    raise AssertionError('missing key accepted')
print('ok')
`, fileURLToPath(new URL("../aws", import.meta.url))], { encoding: "utf8" })
  assert.equal(result.trim(), "ok")
})

test("IPv6 서브넷 할당은 기존 사용 대역을 피하고 서로 겹치지 않는다", () => {
  const result = execFileSync("python3", ["-B", "-c", `
import sys
sys.path.insert(0, sys.argv[1])
import cloudshellRefresh as r
assert r.choose_ipv6_subnets('2001:db8:1200::/56', ['2001:db8:1200::/64'], 2) == ['2001:db8:1200:1::/64', '2001:db8:1200:2::/64']
try:
    r.choose_ipv6_subnets('2001:db8::/64', [], 2)
except ValueError:
    pass
else:
    raise AssertionError('small CIDR accepted')
print('ok')
`, fileURLToPath(new URL("../aws", import.meta.url))], { encoding: "utf8" })
  assert.equal(result.trim(), "ok")
})

test("AWS 비밀 설정은 명령 인수나 임시 파일 대신 표준입력으로 전달한다", () => {
  const result = execFileSync("python3", ["-B", "-c", `
import sys, json
from types import SimpleNamespace
sys.path.insert(0, sys.argv[1])
import cloudshellCreateFunctions as c
seen = {}
def fake_run(args, **kwargs):
    seen.update(args=args, kwargs=kwargs)
    return SimpleNamespace(returncode=0, stdout='{}', stderr='')
c.subprocess.run = fake_run
payload = {'FunctionName':'fixture', 'Environment':{'Variables':{'KEY':'fixture-not-real'}}}
c.aws('lambda', 'update-function-configuration', '--cli-input-json', 'file:///dev/stdin', input_json=payload)
assert json.loads(seen['kwargs']['input']) == payload
assert 'fixture-not-real' not in ' '.join(seen['args'])
assert seen['args'][0] != 'aws', 'Mac CLI input JSON is not a readable regular file for /dev/stdin; use SDK stdin'
assert seen['kwargs']['env'].get('AWS_MAX_ATTEMPTS') == '1'
c.aws('lambda', 'update-function-code', '--function-name', 'fixture')
assert seen['kwargs']['env'].get('AWS_MAX_ATTEMPTS') == '1'
print('ok')
`, fileURLToPath(new URL("../aws", import.meta.url))], { encoding: "utf8" })
  assert.equal(result.trim(), "ok")
})

test("검토형 DB 권한 토글도 운영 비밀 설정을 파일에 쓰지 않는다", () => {
  const result = execFileSync("python3", ["-B", "-c", `
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import cloudshellDeployV8 as d
state = {'OWND_ADMIN_OPS':'status', 'PGPASSWORD':'fixture-not-real'}
def configuration(_):
    return {'Environment':{'Variables':dict(state)}, 'RevisionId':'fixture'}
def aws(*args, input_json=None):
    if args[:2] == ('lambda','update-function-configuration'):
        assert input_json is not None and 'file:///dev/stdin' in args
        state.clear(); state.update(input_json['Environment']['Variables'])
    return {}
d.configuration, d.aws = configuration, aws
d.reviewed_op(True, Path('/nonexistent-fixture-directory'))
assert state['PGPASSWORD']=='fixture-not-real' and 'apply-reviewed-migration' in state['OWND_ADMIN_OPS']
d.reviewed_op(False, Path('/nonexistent-fixture-directory'))
assert state['OWND_ADMIN_OPS']=='status'
print('ok')
`, fileURLToPath(new URL("../aws", import.meta.url))], { encoding: "utf8" })
  assert.equal(result.trim(), "ok")
})

test("IPv6 추가 시 AWS가 같은 permission에 합치는 IPv4 규칙도 보존 비교한다", () => {
  const result = execFileSync("python3", ["-B", "-c", `
import sys
sys.path.insert(0, sys.argv[1])
import cloudshellRefresh as r
base = {'IpProtocol':'-1','IpRanges':[{'CidrIp':'0.0.0.0/0'}],'UserIdGroupPairs':[],'PrefixListIds':[],'Ipv6Ranges':[]}
merged = {**base,'Ipv6Ranges':[{'CidrIpv6':'::/0'}]}
ipv6only = {'IpProtocol':'tcp','FromPort':443,'ToPort':443,'IpRanges':[],'UserIdGroupPairs':[],'PrefixListIds':[],'Ipv6Ranges':[{'CidrIpv6':'::/0'}]}
assert r.non_ipv6_permissions([base]) == r.non_ipv6_permissions([merged,ipv6only])
print('ok')
`, fileURLToPath(new URL("../aws", import.meta.url))], { encoding: "utf8" })
  assert.equal(result.trim(), "ok")
})
