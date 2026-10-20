"""Create only the three reviewed, non-destructive OWND schedules after approval."""
import argparse
import json
from cloudshellCreateFunctions import ACCOUNT, REGION, aws

SCHEDULES = [
    ("ownd-dev-metrics-daily", "cron(0 18 * * ? *)", "ownd-dev-admin", {"op": "metrics-recompute", "days": 3}),
    ("ownd-dev-segments-daily", "cron(10 18 * * ? *)", "ownd-dev-admin", {"op": "segments-recompute", "days": 3}),
    ("ownd-dev-firebase-certs-hourly", "rate(1 hour)", "ownd-dev-firebase-certs", {}),
]


def target(function, payload):
    if function not in ["ownd-dev-admin", "ownd-dev-firebase-certs"] or payload.get("op") not in [None, "metrics-recompute", "segments-recompute"]:
        raise ValueError("Unreviewed schedule target or operation")
    return {"Id": "ownd-reviewed-worker", "Arn": f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{function}",
            "Input": json.dumps(payload), "RetryPolicy": {"MaximumEventAgeInSeconds": 3600, "MaximumRetryAttempts": 1}}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        assert len(SCHEDULES) == 3
        for _, _, function, payload in SCHEDULES:
            assert target(function, payload)["Arn"].endswith(":" + function)
        for function, payload in [("ownd-dev-api", {}), ("ownd-dev-admin", {"op": "maintenance"})]:
            try:
                target(function, payload)
                raise AssertionError("Unreviewed schedule accepted")
            except ValueError:
                pass
        print("restricted schedule self-test passed")
        return
    print(json.dumps({"apply": args.apply, "schedules": [
        {"name": name, "schedule": expression, "function": function, "input": payload}
        for name, expression, function, payload in SCHEDULES]}))
    if not args.apply:
        return
    if aws("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    existing = {rule["Name"] for rule in aws("events", "list-rules", "--name-prefix", "ownd-dev-").get("Rules", [])}
    if existing.intersection(name for name, _, _, _ in SCHEDULES):
        raise ValueError("A named schedule already exists; inspect before retrying")
    for function in {function for _, _, function, _ in SCHEDULES}:
        state = aws("lambda", "get-function-configuration", "--function-name", function)
        if state["State"] != "Active" or state["LastUpdateStatus"] != "Successful":
            raise ValueError("Worker is not active")
    for name, expression, function, payload in SCHEDULES:
        rule = aws("events", "put-rule", "--name", name, "--schedule-expression", expression, "--state", "DISABLED")
        aws("lambda", "add-permission", "--function-name", function, "--statement-id", name,
            "--action", "lambda:InvokeFunction", "--principal", "events.amazonaws.com",
            "--source-account", ACCOUNT, "--source-arn", rule["RuleArn"])
        expected = target(function, payload)
        result = aws("events", "put-targets", "--rule", name, "--targets", json.dumps([expected]))
        if result.get("FailedEntryCount") != 0:
            raise RuntimeError("Schedule target failed; rule remains disabled")
        actual = aws("events", "list-targets-by-rule", "--rule", name)["Targets"]
        assert actual == [expected]
        aws("events", "enable-rule", "--name", name)
        assert aws("events", "describe-rule", "--name", name)["State"] == "ENABLED"
        print(json.dumps({"rule": name, "function": function, "schedule": expression, "verified": True}))


if __name__ == "__main__":
    main()
