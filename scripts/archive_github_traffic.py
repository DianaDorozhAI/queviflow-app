"""Archive aggregate GitHub traffic and release counters on analytics-data."""
import base64
from datetime import datetime, timezone
import json
import os
import subprocess


def api(path, *, token=None, method="GET", payload=None):
    env = os.environ.copy()
    if token:
        env["GH_TOKEN"] = token
    command = ["gh", "api", path, "--method", method]
    if payload is not None:
        command += ["--input", "-"]
    result = subprocess.run(command, input=json.dumps(payload) if payload is not None else None,
                            text=True, encoding="utf-8", capture_output=True, env=env)
    if result.returncode:
        raise RuntimeError(f"GitHub API request failed for {path}: {result.stderr.strip()}")
    return json.loads(result.stdout) if result.stdout.strip() else None


def merge_days(history, clones, views):
    for key, rows in (("clones", clones), ("views", views)):
        for row in rows:
            day = row["timestamp"][:10]
            history.setdefault(day, {})[key] = {"count": row["count"], "uniques": row["uniques"]}


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    base = f"repos/{repo}"
    traffic_token = os.getenv("TRAFFIC_TOKEN") or os.environ["GH_TOKEN"]
    clones = api(f"{base}/traffic/clones", token=traffic_token)
    views = api(f"{base}/traffic/views", token=traffic_token)
    referrers = api(f"{base}/traffic/popular/referrers", token=traffic_token)
    releases = []
    page = 1
    while True:
        batch = api(f"{base}/releases?per_page=100&page={page}", token=traffic_token)
        releases.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    branch = "analytics-data"
    refs = api(f"{base}/git/matching-refs/heads/{branch}")
    if not any(ref["ref"] == f"refs/heads/{branch}" for ref in refs):
        api(f"{base}/git/refs", method="POST",
            payload={"ref": f"refs/heads/{branch}", "sha": os.environ["GITHUB_SHA"]})
    path = "metrics/traffic.json"
    listing = api(f"{base}/contents?ref={branch}")
    has_metrics = any(item["name"] == "metrics" for item in listing)
    existing = api(f"{base}/contents/{path}?ref={branch}") if has_metrics else None
    data = json.loads(base64.b64decode(existing["content"])) if existing else {
        "days": {}, "snapshots": {}
    }
    merge_days(data["days"], clones["clones"], views["views"])
    today = datetime.now(timezone.utc).date().isoformat()
    data["snapshots"][today] = {
        "referrers_last_14_days": [
            {"referrer": r["referrer"], "count": r["count"], "uniques": r["uniques"]}
            for r in referrers
        ],
        "release_assets": {
            release["tag_name"]: {asset["name"]: asset["download_count"] for asset in release["assets"]}
            for release in releases
        },
    }
    content = base64.b64encode((json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()).decode()
    payload = {"message": f"Archive GitHub traffic {today}", "branch": branch, "content": content}
    if existing:
        payload["sha"] = existing["sha"]
    api(f"{base}/contents/{path}", method="PUT", payload=payload)


if __name__ == "__main__":
    main()
