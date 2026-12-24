"""Compare a clean CI rebuild with the GitHub release, then verify the npm tarball."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request

REPO = "missuxiao/git-handoff"
REGISTRY = "https://registry.npmjs.org/git-handoff"
BETA = r"0\.2\.0-beta\.([1-9][0-9]*)"


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}"], timeout=45))


def registry():
    request = urllib.request.Request(REGISTRY, headers={"Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def source(trigger, tag, main, runs):
    if not re.fullmatch("[0-9a-f]{40}", trigger) or not trigger == tag == main:
        raise ValueError("Workflow, tag and main must have the same commit")
    matching = [r for r in runs if r["head_sha"] == trigger and
                r["head_branch"] == "main" and r["event"] == "push"]
    if not matching or max(matching, key=lambda r: r["id"])["conclusion"] != "success":
        raise ValueError("Latest main push CI must have passed for this commit")


def compare(expected, actual):
    if not expected or expected != actual:
        raise ValueError("File list or bytes differ")


def files(tgz):
    contents = {}
    size = 0
    with tarfile.open(tgz, "r:gz") as archive:
        for item in archive:
            size += item.size
            if (not item.isfile() or not item.name.startswith("package/") or
                    item.name in contents or size > 32 * 1024 * 1024):
                raise ValueError("Unexpected package entry")
            contents[item.name] = archive.extractfile(item).read()
    return contents


def new_version(version, data):
    number = int(re.fullmatch(BETA, version)[1])
    if version in data["versions"]:
        raise ValueError("Already published. Verify the registry, do not republish")
    for key in ("latest", "beta"):
        old = re.fullmatch(BETA, data["dist-tags"][key])
        if not old or int(old[1]) >= number:
            raise ValueError("Refusing channel downgrade or unexpected version series")


def matches(version, before, after, dist, integrity):
    provenance = dist.get("attestations", {}).get("provenance", {})
    return (after == dict(before, latest=version, beta=version)
            and dist.get("integrity") == integrity and bool(provenance.get("predicateType")))


def check_registry(version):
    before = json.loads(os.environ["BEFORE"])
    integrity = os.environ["INTEGRITY"]
    for _ in range(24):
        data = registry()
        dist = data["versions"].get(version, {}).get("dist", {})
        if dist and dist.get("integrity") != integrity:
            raise ValueError("Registry integrity mismatch")
        if matches(version, before, data["dist-tags"], dist, integrity):
            print("Both channels, tarball integrity and provenance metadata verified")
            return
        if dist and data["dist-tags"].get("beta") != version:
            print("Maintainer step: npm dist-tag add git-handoff@" + version + " beta", flush=True)
        time.sleep(25)
    raise ValueError("Publication unconfirmed. Recheck npm and channels, do not republish")


def check_release(version, expected, sha):
    if not re.fullmatch(BETA, version) or not re.fullmatch("[0-9a-f]{64}", expected):
        raise ValueError("Expected 0.2.0-beta.N and lowercase SHA-256")
    release = api("releases/latest")
    if release["draft"] or release["prerelease"] or release["tag_name"] != "v" + version:
        raise ValueError("Not the latest release")
    runs = api("actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" + sha)
    source(sha, api("commits/v" + version)["sha"], api("branches/main")["commit"]["sha"],
           runs["workflow_runs"])
    name = "git-handoff-" + version + ".tgz"
    assets = [a for a in release["assets"] if a["name"] == name]
    if len(assets) != 1 or assets[0]["digest"] != "sha256:" + expected:
        raise ValueError("Release asset mismatch")
    return name


def prepare(version, expected, temp):
    sha = os.environ["GITHUB_SHA"]
    if subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() != sha:
        raise ValueError("Wrong checkout")
    name = check_release(version, expected, sha)
    data = registry()
    if os.environ["LIVE"] == "true":
        new_version(version, data)
    original = temp / "original"
    original.mkdir()
    subprocess.run(["gh", "release", "download", "v" + version, "--repo", REPO,
                    "--pattern", name, "--dir", str(original)], check=True, timeout=90)
    if hashlib.sha256((original / name).read_bytes()).hexdigest() != expected:
        raise ValueError("Download mismatch")

    def pack(folder):
        folder.mkdir()
        subprocess.run([shutil.which("npm"), "pack", "--ignore-scripts", "--offline",
                        "--pack-destination", str(folder)], check=True, timeout=60)
        return folder / name

    built = files(pack(temp / "rebuilt"))
    compare(built, files(original / name))
    path = Path("package.json")
    raw = path.read_bytes()
    meta = json.loads(raw)
    if (meta["name"] != "git-handoff" or meta["version"] != version or
            meta["repository"] != "github:" + REPO or meta.get("private") is not True or
            "publishConfig" in meta or "package/dist/bin/cli.js" not in built):
        raise ValueError("Unexpected package metadata")
    del meta["private"]
    meta["repository"] = {"type": "git", "url": f"git+https://github.com/{REPO}.git"}
    try:
        path.write_bytes((json.dumps(meta, indent=2, ensure_ascii=False) + "\n").encode())
        final = pack(temp / "verified")
    finally:
        path.write_bytes(raw)
    actual = files(final)
    if json.loads(actual.pop("package/package.json")) != meta:
        raise ValueError("Unexpected manifest changes")
    del built["package/package.json"]
    compare(built, actual)
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(final.read_bytes()).digest()).decode()
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf8") as out:
        print("integrity=" + integrity, file=out)
        print("before=" + json.dumps(data["dist-tags"], separators=(",", ":")), file=out)
    print("Verified", sha, expected, integrity)


if __name__ == "__main__":
    if sys.argv[1:] == ["verify"]:
        check_registry(os.environ["VERSION"])
    elif sys.argv[1:] == ["recheck"]:
        check_release(os.environ["VERSION"], os.environ["SHA256"], os.environ["GITHUB_SHA"])
    else:
        prepare(os.environ["VERSION"], os.environ["SHA256"], Path(os.environ["RUNNER_TEMP"]))
