"""Create reviewed OWND functions after action-time approval."""
import argparse
import json
import os
import re
import subprocess
import tempfile
import sys
from pathlib import Path

ACCOUNT = "309487860458"
REGION = "ap-northeast-2"


# CLI의 file:///dev/stdin은 일부 Mac CLI에서 JSON으로 확장되지 않는다.
# 비밀값은 argv/파일에 우회 저장하지 않고 SDK 자식 프로세스의 stdin으로만 전달한다.
SDK_CONFIG_INPUT = '''
import sys, os, json
try:
    import boto3
    from botocore.config import Config
    session = boto3.Session(profile_name=os.environ.get('AWS_PROFILE'), region_name=sys.argv[1])
    identity = session.client('sts').get_caller_identity()
    if identity['Account'] != '309487860458' or identity['Arn'].endswith(':root'):
        raise ValueError('unexpected principal')
    payload = json.load(sys.stdin)
    if payload.get('FunctionName') not in ('ownd-dev-admin','ownd-dev-api','ownd-dev-mobile-api'):
        raise ValueError('unexpected target')
    client = session.client('lambda', config=Config(retries={'max_attempts':0}, connect_timeout=10, read_timeout=60))
    result = client.update_function_configuration(**payload)
    sys.stdout.write(json.dumps(result))
except Exception as error:
    sys.stderr.write(type(error).__name__)
    sys.exit(1)
'''


def aws(*args, input_json=None):
    if input_json is not None:
        if args[:2] != ('lambda', 'update-function-configuration'):
            raise ValueError('SDK stdin은 검토한 Lambda 설정 갱신만 허용')
        command = [os.environ.get('OWND_AWS_SDK_PYTHON', sys.executable), '-c', SDK_CONFIG_INPUT, REGION]
    else:
        command = ["aws", *args, "--region", REGION, "--output", "json"]
    result = subprocess.run(command, capture_output=True, text=True,
                            input=json.dumps(input_json) if input_json is not None else None,
                            env={**os.environ, "AWS_PAGER": "", "AWS_MAX_ATTEMPTS": "1", "AWS_RETRY_MODE": "standard"})
    if result.returncode:
        raise RuntimeError("AWS command failed; inspect the reviewed resource state before retrying")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def admin_payload(api):
    role = f"arn:aws:iam::{ACCOUNT}:role/ownd-dev-api-runtime"
    if api["Role"] != role or not api["VpcConfig"].get("VpcId"):
        raise ValueError("Unexpected existing API role or network")
    variables = dict(api["Environment"]["Variables"])
    variables["OWND_ADMIN_OPS"] = "status,apply-migration,external-import,metrics-recompute,segments-recompute,judge-usage"
    return {
        "FunctionName": "ownd-dev-admin", "Runtime": "nodejs24.x", "Architectures": ["arm64"],
        "Role": role, "Handler": "server/src/adminLambda.handler", "Timeout": 120, "MemorySize": 512,
        "VpcConfig": {"SubnetIds": api["VpcConfig"]["SubnetIds"], "SecurityGroupIds": api["VpcConfig"]["SecurityGroupIds"]},
        "Environment": {"Variables": variables}, "Publish": False,
        "Description": "Private OWND additive migrations, external import and derived metrics; no HTTP URL",
    }


def cert_policy(bucket):
    log_group = f"arn:aws:logs:{REGION}:{ACCOUNT}:log-group:/aws/lambda/ownd-dev-firebase-certs"
    return {"Version": "2012-10-17", "Statement": [
        {"Effect": "Allow", "Action": "s3:PutObject", "Resource": f"arn:aws:s3:::{bucket}/auth/firebase-certs.json",
         "Condition": {"ArnEquals": {"lambda:SourceFunctionArn": f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:ownd-dev-firebase-certs"}}},
        {"Effect": "Allow", "Action": "logs:CreateLogGroup", "Resource": log_group},
        {"Effect": "Allow", "Action": ["logs:CreateLogStream", "logs:PutLogEvents"], "Resource": log_group + ":*"},
    ]}


def mobile_payload(api, project):
    if not re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", project or ""):
        raise ValueError("An explicit verified Firebase project ID is required")
    payload = admin_payload(api)
    variables = payload["Environment"]["Variables"]
    for name in ["OWND_ADMIN_OPS", "OWND_PUBLIC_TEST_PG", "OWND_RAW_PURGE"]:
        variables.pop(name, None)
    variables.update({"OWND_AUTH": "firebase", "FIREBASE_PROJECT_ID": project,
                      "OWND_DEV_CLOCK": "false", "OWND_JUDGE": "dev"})
    payload.update({"FunctionName": "ownd-dev-mobile-api", "Handler": "server/src/publicHttpApi.handler",
                    "Timeout": 29, "Description": "Firebase-authenticated Android HTTPS API; private RDS, no development login or admin"})
    return payload


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=["admin", "certs", "mobile", "self-test"])
    parser.add_argument("--zip", type=Path)
    parser.add_argument("--firebase-project")
    args = parser.parse_args()
    if args.kind == "self-test":
        policy = cert_policy("fixture-bucket")
        assert policy["Statement"][0]["Resource"].endswith("/auth/firebase-certs.json")
        assert policy["Statement"][0]["Action"] == "s3:PutObject"
        fixture = {"Role": f"arn:aws:iam::{ACCOUNT}:role/ownd-dev-api-runtime", "VpcConfig": {"VpcId": "vpc-fixture", "SubnetIds": ["subnet-fixture"], "SecurityGroupIds": ["sg-fixture"]}, "Environment": {"Variables": {"EXISTING": "fixture"}}}
        out = admin_payload(fixture)
        assert out["Environment"]["Variables"]["EXISTING"] == "fixture"
        assert "maintenance" not in out["Environment"]["Variables"]["OWND_ADMIN_OPS"]
        assert "OWND_ADMIN_OPS" not in fixture["Environment"]["Variables"]
        mobile = mobile_payload(fixture, "ownd-fixture")
        assert mobile["VpcConfig"] == out["VpcConfig"]
        assert mobile["Environment"]["Variables"]["EXISTING"] == "fixture"
        assert mobile["Environment"]["Variables"]["OWND_AUTH"] == "firebase"
        assert "OWND_ADMIN_OPS" not in mobile["Environment"]["Variables"]
        assert "OWND_PUBLIC_TEST_PG" not in mobile["Environment"]["Variables"]
        assert "OWND_RAW_PURGE" not in mobile["Environment"]["Variables"]
        try:
            mobile_payload(fixture, "")
            raise AssertionError("Missing Firebase project accepted")
        except ValueError:
            pass
        print("worker configuration self-test passed")
        return
    if args.zip is None or not args.zip.is_file():
        parser.error("--zip must name an existing reviewed ZIP")
    if aws("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    api = aws("lambda", "get-function-configuration", "--function-name", "ownd-dev-api")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="ownd-worker-") as folder:
        if args.kind == "admin":
            payload = admin_payload(api)
        elif args.kind == "mobile":
            payload = mobile_payload(api, args.firebase_project)
        else:
            bucket = api["Environment"]["Variables"]["OWND_S3_BUCKET"]
            role_name = "ownd-dev-firebase-certs-runtime"
            trust = {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": {"Service": "lambda.amazonaws.com"}, "Action": "sts:AssumeRole"}]}
            trust_file = Path(folder) / "trust.json"
            trust_file.write_text(json.dumps(trust))
            role = aws("iam", "create-role", "--role-name", role_name,
                       "--assume-role-policy-document", "file://" + str(trust_file))["Role"]
            policy_file = Path(folder) / "policy.json"
            policy_file.write_text(json.dumps(cert_policy(bucket)))
            aws("iam", "put-role-policy", "--role-name", role_name, "--policy-name", "ownd-single-public-cert-object",
                "--policy-document", "file://" + str(policy_file))
            aws("iam", "wait", "role-exists", "--role-name", role_name)
            payload = {
                "FunctionName": "ownd-dev-firebase-certs", "Runtime": "nodejs24.x", "Architectures": ["arm64"],
                "Role": role["Arn"], "Handler": "server/src/firebaseCertRefresher.handler", "Timeout": 30, "MemorySize": 256,
                "Environment": {"Variables": {"OWND_S3_BUCKET": bucket}}, "Publish": False,
                "Description": "Official Google public signing certificates to one private S3 object; no DB or HTTP URL",
            }
        config_file = Path(folder) / "create.json"
        config_file.write_text(json.dumps(payload))
        created = aws("lambda", "create-function", "--cli-input-json", "file://" + str(config_file),
                      "--zip-file", "fileb://" + str(args.zip.resolve()))
        print(json.dumps({"function": created["FunctionName"], "state": created["State"], "handler": created["Handler"]}))
    aws("lambda", "wait", "function-active-v2", "--function-name", payload["FunctionName"])
    current = aws("lambda", "get-function-configuration", "--function-name", payload["FunctionName"])
    print(json.dumps({"function": current["FunctionName"], "state": current["State"], "update": current["LastUpdateStatus"], "codeSha256": current["CodeSha256"]}))


if __name__ == "__main__":
    main()
