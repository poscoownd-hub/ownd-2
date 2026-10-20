"""Review the bounded address lookup deployment; --apply requires action-time approval."""
import argparse
import base64
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

from cloudshellCreateFunctions import ACCOUNT, REGION, aws, cert_policy

FUNCTION = "ownd-dev-address-lookup"
ROLE = FUNCTION + "-runtime"
API = "h0vd7wx04b"
BUCKET = "ownd-dev-assets-309487860458-apne2"
ROUTE = "GET /api/owner/geo/address"
FUNCTION_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}"


def policy():
    # Reuse the reviewed single-object policy, reversing write to read for this function.
    out = cert_policy(BUCKET)
    for statement in out["Statement"]:
        statement["Resource"] = statement["Resource"].replace("ownd-dev-firebase-certs", FUNCTION)
    out["Statement"][0]["Action"] = "s3:GetObject"
    out["Statement"][0]["Condition"]["ArnEquals"]["lambda:SourceFunctionArn"] = FUNCTION_ARN
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--zip", type=Path)
    parser.add_argument("--key-file", type=Path)
    args = parser.parse_args()
    reviewed = policy()
    assert reviewed["Statement"][0]["Resource"] == f"arn:aws:s3:::{BUCKET}/auth/firebase-certs.json"
    assert reviewed["Statement"][0]["Action"] == "s3:GetObject"
    assert reviewed["Statement"][0]["Condition"]["ArnEquals"]["lambda:SourceFunctionArn"] == FUNCTION_ARN
    assert cert_policy(BUCKET)["Statement"][0]["Action"] == "s3:PutObject"
    if not args.apply:
        print(json.dumps({"apply": False, "account": ACCOUNT, "region": REGION, "function": FUNCTION,
                          "role": ROLE, "vpc": False, "policy": reviewed, "route": ROUTE,
                          "apiId": API, "rate": 2, "burst": 5,
                          "keyInput": "one approved KAKAO_MAPS_REST_API_KEY, never printed"}))
        return
    if not args.zip or not args.zip.is_file() or not args.key_file or not args.key_file.is_file():
        parser.error("Reviewed --zip and approved --key-file are required")
    key_input = json.loads(args.key_file.read_text())
    if set(key_input) != {"KAKAO_MAPS_REST_API_KEY"} or not isinstance(key_input["KAKAO_MAPS_REST_API_KEY"], str) or not key_input["KAKAO_MAPS_REST_API_KEY"].strip():
        raise ValueError("The private input must contain exactly one nonempty REST key")
    if aws("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    routes = aws("apigatewayv2", "get-routes", "--api-id", API)["Items"]
    if any(row["RouteKey"] == ROUTE for row in routes):
        raise ValueError("Address route already exists; inspect before retrying")
    stage = aws("apigatewayv2", "get-stage", "--api-id", API, "--stage-name", "$default")
    route_settings = dict(stage.get("RouteSettings", {}))
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="ownd-address-") as folder:
        folder = Path(folder)
        trust = {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": {"Service": "lambda.amazonaws.com"}, "Action": "sts:AssumeRole"}]}
        trust_file = folder / "trust.json"
        trust_file.write_text(json.dumps(trust))
        role = aws("iam", "create-role", "--role-name", ROLE, "--assume-role-policy-document", "file://" + str(trust_file))["Role"]
        policy_file = folder / "policy.json"
        policy_file.write_text(json.dumps(reviewed))
        aws("iam", "put-role-policy", "--role-name", ROLE, "--policy-name", "ownd-address-public-cert-read", "--policy-document", "file://" + str(policy_file))
        time.sleep(10)  # IAM role propagation is not guaranteed by the role-exists waiter.
        variables = {**key_input, "FIREBASE_PROJECT_ID": "ownd-ceb12", "OWND_S3_BUCKET": BUCKET}
        payload = {"FunctionName": FUNCTION, "Runtime": "nodejs24.x", "Architectures": ["arm64"],
                   "Role": role["Arn"], "Handler": "server/src/addressLookupLambda.handler", "Timeout": 29,
                   "MemorySize": 256, "Environment": {"Variables": variables}, "Publish": False,
                   "Description": "Firebase-authenticated public address lookup; no DB, one public-cert S3 read"}
        config_file = folder / "create.json"
        config_file.write_text(json.dumps(payload))
        aws("lambda", "create-function", "--cli-input-json", "file://" + str(config_file), "--zip-file", "fileb://" + str(args.zip.resolve()))
        aws("lambda", "wait", "function-active-v2", "--function-name", FUNCTION)
        current = aws("lambda", "get-function-configuration", "--function-name", FUNCTION)
        expected_sha = base64.b64encode(hashlib.sha256(args.zip.read_bytes()).digest()).decode()
        if (current["State"] != "Active" or current["LastUpdateStatus"] != "Successful"
                or current["CodeSha256"] != expected_sha or current["Handler"] != payload["Handler"]
                or current["Environment"]["Variables"] != variables or current["VpcConfig"].get("VpcId")):
            raise ValueError("Function verification failed; route was not created")
        # A fabricated signature must reach cert verification and return 401 before public exposure.
        cert_file = folder / "public-certs.json"
        aws("s3api", "get-object", "--bucket", BUCKET, "--key", "auth/firebase-certs.json", str(cert_file))
        kid = next(iter(json.loads(cert_file.read_text())["certs"]))
        encode = lambda value: base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")
        now = int(time.time())
        token = ".".join([encode({"alg": "RS256", "typ": "JWT", "kid": kid}),
                          encode({"aud": "ownd-ceb12", "iss": "https://securetoken.google.com/ownd-ceb12",
                                  "sub": "ownd-address-deployment-probe", "iat": now - 30,
                                  "auth_time": now - 30, "exp": now + 300}),
                          base64.urlsafe_b64encode(bytes(256)).decode().rstrip("=")])
        probe_file = folder / "probe.json"
        probe_file.write_text(json.dumps({"rawPath": "/api/owner/geo/address", "rawQueryString": "query=probe",
                                         "headers": {"authorization": "Bearer " + token},
                                         "requestContext": {"http": {"method": "GET"}}}))
        result_file = folder / "probe-result.json"
        invoked = aws("lambda", "invoke", "--function-name", FUNCTION, "--cli-binary-format", "raw-in-base64-out",
                      "--payload", "file://" + str(probe_file), str(result_file))
        if invoked.get("FunctionError") or json.loads(result_file.read_text()).get("statusCode") != 401:
            raise ValueError("Certificate/signature preflight failed; route was not created")
        source = f"arn:aws:execute-api:{REGION}:{ACCOUNT}:{API}/*/GET/api/owner/geo/address"
        aws("lambda", "add-permission", "--function-name", FUNCTION, "--statement-id", "ownd-address-http-exact",
            "--action", "lambda:InvokeFunction", "--principal", "apigateway.amazonaws.com", "--source-account", ACCOUNT, "--source-arn", source)
        integration = aws("apigatewayv2", "create-integration", "--api-id", API, "--integration-type", "AWS_PROXY",
                          "--integration-uri", FUNCTION_ARN, "--payload-format-version", "2.0", "--timeout-in-millis", "29000")
        aws("apigatewayv2", "create-route", "--api-id", API, "--route-key", ROUTE, "--target", "integrations/" + integration["IntegrationId"])
        route_settings[ROUTE] = {"ThrottlingRateLimit": 2, "ThrottlingBurstLimit": 5}
        aws("apigatewayv2", "update-stage", "--api-id", API, "--stage-name", "$default", "--route-settings", json.dumps(route_settings))
        final_routes = aws("apigatewayv2", "get-routes", "--api-id", API)["Items"]
        final_stage = aws("apigatewayv2", "get-stage", "--api-id", API, "--stage-name", "$default")
        if (not all(row in final_routes for row in routes)
                or not any(row["RouteKey"] == ROUTE and row["Target"] == "integrations/" + integration["IntegrationId"] for row in final_routes)
                or final_stage.get("RouteSettings") != route_settings):
            raise ValueError("Route verification failed; inspect the reviewed resource state")
        print(json.dumps({"function": FUNCTION, "state": current["State"], "codeSha256": current["CodeSha256"],
                          "environmentVerified": True, "route": ROUTE, "existingRoutesPreserved": len(routes)}))


if __name__ == "__main__":
    main()
