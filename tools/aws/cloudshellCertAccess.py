"""Narrow API access to the public certificate object; preview unless --apply."""
import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path

ACCOUNT = "309487860458"
REGION = "ap-northeast-2"
ROLE = "ownd-dev-api-runtime"
POLICY_NAME = "ownd-firebase-public-cert-read"
SID = "OwndFirebasePublicCertRead"
READERS = ["ownd-dev-api", "ownd-dev-mobile-api"]


def aws(*args):
    result = subprocess.run(["aws", *args, "--region", REGION, "--output", "json"],
                            capture_output=True, text=True, env={**os.environ, "AWS_PAGER": ""})
    if result.returncode:
        raise RuntimeError("AWS command failed; configuration values withheld")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def statements(bucket):
    resource = f"arn:aws:s3:::{bucket}/auth/firebase-certs.json"
    role_arn = f"arn:aws:iam::{ACCOUNT}:role/{ROLE}"
    iam = {"Effect": "Allow", "Action": "s3:GetObject", "Resource": resource,
           "Condition": {"ArnEquals": {"lambda:SourceFunctionArn": [f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{name}" for name in READERS]}}}
    endpoint = {"Sid": SID, "Effect": "Allow", "Principal": "*", "Action": "s3:GetObject", "Resource": resource,
                "Condition": {"ArnEquals": {"aws:PrincipalArn": role_arn}}}
    return iam, endpoint


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        iam, endpoint = statements("fixture-bucket")
        assert iam["Action"] == endpoint["Action"] == "s3:GetObject"
        assert iam["Resource"] == endpoint["Resource"] == "arn:aws:s3:::fixture-bucket/auth/firebase-certs.json"
        assert endpoint["Condition"]["ArnEquals"]["aws:PrincipalArn"].endswith("/" + ROLE)
        assert iam["Condition"]["ArnEquals"]["lambda:SourceFunctionArn"] == [
            f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:ownd-dev-api",
            f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:ownd-dev-mobile-api",
        ]
        print("single-object access self-test passed")
        return
    if aws("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    api = aws("lambda", "get-function-configuration", "--function-name", "ownd-dev-api")
    if api["Role"] != f"arn:aws:iam::{ACCOUNT}:role/{ROLE}":
        raise ValueError("Unexpected API execution role")
    endpoints = aws("ec2", "describe-vpc-endpoints", "--filters", "Name=vpc-id,Values=" + api["VpcConfig"]["VpcId"])["VpcEndpoints"]
    targets = [x for x in endpoints if x["ServiceName"] == f"com.amazonaws.{REGION}.s3" and x["VpcEndpointType"] == "Gateway"]
    if len(targets) != 1:
        raise ValueError("Expected one existing S3 gateway endpoint")
    target = targets[0]
    original = json.loads(target["PolicyDocument"])
    iam, endpoint = statements(api["Environment"]["Variables"]["OWND_S3_BUCKET"])
    if any(x.get("Sid") == SID for x in original["Statement"]):
        raise ValueError("Certificate endpoint statement already exists; inspect before retrying")
    if POLICY_NAME in aws("iam", "list-role-policies", "--role-name", ROLE)["PolicyNames"]:
        raise ValueError("Certificate role policy already exists; inspect before retrying")
    updated = {**original, "Statement": [*original["Statement"], endpoint]}
    print(json.dumps({"apply": args.apply, "role": ROLE, "endpoint": target["VpcEndpointId"],
                      "action": "s3:GetObject", "object": "auth/firebase-certs.json", "functions": READERS,
                      "existingStatementsPreserved": len(original["Statement"])}))
    if not args.apply:
        return
    os.umask(0o077)
    # Keep the original endpoint policy as a private rollback artifact, without printing its contents.
    backup = Path("ownd-s3-endpoint-before-firebase.json")
    with backup.open("x") as f:
        json.dump(original, f)
    with tempfile.TemporaryDirectory(prefix="ownd-cert-access-") as folder:
        role_file = Path(folder) / "role.json"
        role_file.write_text(json.dumps({"Version": "2012-10-17", "Statement": [iam]}))
        endpoint_file = Path(folder) / "endpoint.json"
        endpoint_file.write_text(json.dumps(updated))
        current = aws("ec2", "describe-vpc-endpoints", "--vpc-endpoint-ids", target["VpcEndpointId"])["VpcEndpoints"][0]
        if json.loads(current["PolicyDocument"]) != original:
            raise RuntimeError("Endpoint policy changed; no changes applied")
        aws("iam", "put-role-policy", "--role-name", ROLE, "--policy-name", POLICY_NAME,
            "--policy-document", "file://" + str(role_file))
        result = aws("ec2", "modify-vpc-endpoint", "--vpc-endpoint-id", target["VpcEndpointId"],
                     "--policy-document", "file://" + str(endpoint_file))
        if result.get("Return") is not True:
            raise RuntimeError("Endpoint update did not report success; inspect before retrying")
    final = aws("ec2", "describe-vpc-endpoints", "--vpc-endpoint-ids", target["VpcEndpointId"])["VpcEndpoints"][0]
    assert json.loads(final["PolicyDocument"]) == updated
    actual_role = aws("iam", "get-role-policy", "--role-name", ROLE, "--policy-name", POLICY_NAME)
    assert actual_role["PolicyDocument"]["Statement"] == [iam]
    print(json.dumps({"role": ROLE, "endpoint": target["VpcEndpointId"], "verified": True}))


if __name__ == "__main__":
    main()
