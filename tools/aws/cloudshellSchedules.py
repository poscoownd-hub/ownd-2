"""Create only the three reviewed, non-destructive OWND schedules after approval."""
import argparse
import json
from cloudshellCreateFunctions import ACCOUNT, REGION, aws

SCHEDULES = [
    ("ownd-dev-metrics-daily", "cron(0 18 * * ? *)", "ownd-dev-admin", {"op": "metrics-recompute", "days": 3}),
    ("ownd-dev-segments-daily", "cron(10 18 * * ? *)", "ownd-dev-admin", {"op": "segments-recompute", "days": 3}),
    ("ownd-dev-firebase-certs-hourly", "rate(1 hour)", "ownd-dev-firebase-certs", {}),
]


SLOT_ROLLOVER = ("ownd-dev-slot-rollover-daily", "cron(5 15 * * ? *)", "ownd-dev-admin", {"op": "extend-slot-calendar", "scheduled": True})


def target(function, payload):
    if payload.get("op") == "extend-slot-calendar":
        if (function, payload) != SLOT_ROLLOVER[2:]:
            raise ValueError("Unreviewed slot rollover schedule target or operation")
    elif function not in ["ownd-dev-admin", "ownd-dev-firebase-certs"] or payload.get("op") not in [None, "metrics-recompute", "segments-recompute"]:
        raise ValueError("Unreviewed schedule target or operation")
    return {"Id": "ownd-reviewed-worker", "Arn": f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{function}",
            "Input": json.dumps(payload), "RetryPolicy": {"MaximumEventAgeInSeconds": 3600, "MaximumRetryAttempts": 1}}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--slot-rollover-only", action="store_true", help="preview or create only the daily slot rollover rule")
    args = parser.parse_args()
    schedules = [SLOT_ROLLOVER] if args.slot_rollover_only else SCHEDULES
    if args.self_test:
        assert len(SCHEDULES) == 3
        assert target(*SLOT_ROLLOVER[2:])["Arn"].endswith(":ownd-dev-admin")
        for _, _, function, payload in SCHEDULES:
            assert target(function, payload)["Arn"].endswith(":" + function)
        for function, payload in [("ownd-dev-api", {}), ("ownd-dev-admin", {"op": "maintenance"}),
                                  ("ownd-dev-firebase-certs", SLOT_ROLLOVER[3]),
                                  ("ownd-dev-admin", {**SLOT_ROLLOVER[3], "dryRun": True})]:
            try:
                target(function, payload)
                raise AssertionError("Unreviewed schedule accepted")
            except ValueError:
                pass
        print("restricted schedule self-test passed")
        return
    print(json.dumps({"apply": args.apply, "schedules": [
        {"name": name, "schedule": expression, "function": function, "input": payload}
        for name, expression, function, payload in schedules]}))
    if not args.apply:
        return
    if aws("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise ValueError("Unexpected AWS account")
    existing = {rule["Name"] for rule in aws("events", "list-rules", "--name-prefix", "ownd-dev-").get("Rules", [])}
    if existing.intersection(name for name, _, _, _ in schedules):
        raise ValueError("A named schedule already exists; inspect before retrying")
    for function in {function for _, _, function, _ in schedules}:
        state = aws("lambda", "get-function-configuration", "--function-name", function)
        if state["State"] != "Active" or state["LastUpdateStatus"] != "Successful":
            raise ValueError("Worker is not active")
        if args.slot_rollover_only:
            variables = (state.get("Environment") or {}).get("Variables") or {}
            if "extend-slot-calendar" not in [v.strip() for v in variables.get("OWND_ADMIN_OPS", "").split(",")] or not variables.get("OWND_SLOT_ROLLOVER_RULES"):
                raise ValueError("Slot rollover worker is not configured")
    for name, expression, function, payload in schedules:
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
