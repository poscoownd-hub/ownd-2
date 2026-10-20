"""Preview or create the reviewed Android HTTPS entry point after approval."""
import argparse
import json
import os
import subprocess

ACCOUNT = "309487860458"
REGION = "ap-northeast-2"
FUNCTION = "ownd-dev-mobile-api"
API_NAME = "ownd-dev-mobile-http"
FUNCTION_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}"
ROUTES = ["ANY /api/{proxy+}", "GET /media/{proxy+}"]


def aws(*args):
    result = subprocess.run(["aws", *args, "--region", REGION, "--output", "json"],
                            capture_output=True, text=True, env={**os.environ, "AWS_PAGER": ""})
    if result.returncode:
        raise RuntimeError("AWS operation failed; inspect the named resource before retrying")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def assert_ready(config):
    variables = config.get("Environment", {}).get("Variables", {})
    if (config.get("FunctionArn") != FUNCTION_ARN or config.get("Handler") != "server/src/publicHttpApi.handler"
            or config.get("State") != "Active" or config.get("LastUpdateStatus") != "Successful"
            or not config.get("VpcConfig", {}).get("VpcId")
            or variables.get("OWND_AUTH") != "firebase" or not variables.get("FIREBASE_PROJECT_ID")
            or variables.get("OWND_ADMIN_OPS") or variables.get("OWND_PUBLIC_TEST_PG") == "enabled"
            or variables.get("OWND_RAW_PURGE") == "enabled" or variables.get("OWND_JUDGE") != "dev"):
        raise ValueError("Mobile function is not ready for the reviewed authenticated exposure")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        fixture = {"FunctionArn": FUNCTION_ARN, "Handler": "server/src/publicHttpApi.handler", "State": "Active",
                   "LastUpdateStatus": "Successful", "VpcConfig": {"VpcId": "fixture"},
                   "Environment": {"Variables": {"OWND_AUTH": "firebase", "FIREBASE_PROJECT_ID": "fixture", "OWND_JUDGE": "dev"}}}
        assert_ready(fixture)
        for name, value in [("OWND_AUTH", "dev"), ("FIREBASE_PROJECT_ID", ""), ("OWND_ADMIN_OPS", "status"),
                            ("OWND_PUBLIC_TEST_PG", "enabled"), ("OWND_RAW_PURGE", "enabled"), ("OWND_JUDGE", "jev")]:
            unsafe = {**fixture, "Environment": {"Variables": {**fixture["Environment"]["Variables"], name: value}}}
            try:
                assert_ready(unsafe)
                raise AssertionError("Unsafe public deployment accepted: " + name)
            except ValueError:
                pass
        print("mobile gateway fail-closed self-test passed")
        return
    print(json.dumps({"apply": args.apply, "api": API_NAME, "function": FUNCTION, "routes": ROUTES,
                      "protocol": "HTTPS", "payloadFormatVersion": "2.0", "rate": 10, "burst": 20}))
    if not args.apply:
        return
    if aws("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    assert_ready(aws("lambda", "get-function-configuration", "--function-name", FUNCTION))
    if any(api["Name"] == API_NAME for api in aws("apigatewayv2", "get-apis").get("Items", [])):
        raise ValueError("Named API already exists; inspect before retrying")
    api = aws("apigatewayv2", "create-api", "--name", API_NAME, "--protocol-type", "HTTP",
              "--description", "OWND Android Firebase API; development and administrative paths blocked")
    api_id = api["ApiId"]
    print(json.dumps({"createdApiId": api_id, "endpoint": api["ApiEndpoint"], "stageCreated": False}))
    integration = aws("apigatewayv2", "create-integration", "--api-id", api_id, "--integration-type", "AWS_PROXY",
                      "--integration-uri", FUNCTION_ARN, "--payload-format-version", "2.0", "--timeout-in-millis", "29000")
    for route in ROUTES:
        aws("apigatewayv2", "create-route", "--api-id", api_id, "--route-key", route,
            "--target", "integrations/" + integration["IntegrationId"])
    for path in ["api", "media"]:
        aws("lambda", "add-permission", "--function-name", FUNCTION, "--statement-id", "ownd-mobile-http-" + path,
            "--action", "lambda:InvokeFunction", "--principal", "apigateway.amazonaws.com", "--source-account", ACCOUNT,
            "--source-arn", f"arn:aws:execute-api:{REGION}:{ACCOUNT}:{api_id}/*/*/{path}/*")
    # Exposure starts only after the reviewed routes and invocation policy exist.
    aws("apigatewayv2", "create-stage", "--api-id", api_id, "--stage-name", "$default", "--auto-deploy",
        "--default-route-settings", json.dumps({"ThrottlingBurstLimit": 20, "ThrottlingRateLimit": 10}))
    actual = aws("apigatewayv2", "get-routes", "--api-id", api_id).get("Items", [])
    assert sorted(route["RouteKey"] for route in actual) == sorted(ROUTES)
    stage = aws("apigatewayv2", "get-stage", "--api-id", api_id, "--stage-name", "$default")
    assert stage["AutoDeploy"] is True and stage["DefaultRouteSettings"]["ThrottlingRateLimit"] == 10
    print(json.dumps({"apiId": api_id, "endpoint": api["ApiEndpoint"], "configurationVerified": True,
                      "runtimeVerified": False}))


if __name__ == "__main__":
    main()
