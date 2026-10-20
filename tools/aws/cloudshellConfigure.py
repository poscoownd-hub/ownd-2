"""Run in OWND CloudShell; merge the public map key without logging secrets."""
import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path

ACCOUNT = "309487860458"
REGION = "ap-northeast-2"
FUNCTION = "ownd-dev-api"


def aws(*args):
    result = subprocess.run(
        ["aws", *args, "--region", REGION, "--output", "json"],
        capture_output=True, text=True, env={**os.environ, "AWS_PAGER": ""},
    )
    if result.returncode:
        raise RuntimeError("AWS command failed; details withheld to protect configuration")
    return json.loads(result.stdout)


def merge(config, source):
    key = source.get("EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY", "")
    if not isinstance(key, str) or not key.strip():
        raise ValueError("Public map key is missing")
    variables = dict(config.get("Environment", {}).get("Variables", {}))
    variables["EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY"] = key
    return {"Variables": variables}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        original = {"Environment": {"Variables": {"EXISTING": "fixture"}}}
        merged = merge(original, {"EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY": "fixture-key"})
        assert merged["Variables"]["EXISTING"] == "fixture"
        assert "EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY" not in original["Environment"]["Variables"]
        print("merge self-test passed")
        return
    if args.input is None:
        parser.error("--input is required")
    if aws("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise RuntimeError("Unexpected AWS account")
    config = aws("lambda", "get-function-configuration", "--function-name", FUNCTION)
    environment = merge(config, json.loads(args.input.read_text()))
    print(json.dumps({"function": FUNCTION, "environmentKeys": sorted(environment["Variables"]), "apply": args.apply}))
    if not args.apply:
        return
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="ownd-config-") as folder:
        payload = Path(folder) / "environment.json"
        payload.write_text(json.dumps(environment))
        aws("lambda", "update-function-configuration", "--function-name", FUNCTION,
            "--revision-id", config["RevisionId"], "--environment", "file://" + str(payload))
    subprocess.run(["aws", "lambda", "wait", "function-updated-v2", "--function-name", FUNCTION,
                    "--region", REGION], check=True, capture_output=True)
    current = aws("lambda", "get-function-configuration", "--function-name", FUNCTION)
    if current.get("LastUpdateStatus") != "Successful":
        raise RuntimeError("Update did not reach Successful")
    assert current["Environment"]["Variables"] == environment["Variables"]
    print(json.dumps({"function": FUNCTION, "state": current["State"], "update": current["LastUpdateStatus"], "verified": True}))


if __name__ == "__main__":
    main()
