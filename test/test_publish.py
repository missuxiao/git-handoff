"""Offline gates, exercised before requesting npm publication."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("gate", Path(__file__).resolve().parents[1] / "scripts/prepare-npm.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
SHA = "a" * 40
V = "0.2.0-beta.2"
RUN = dict(id=1, head_sha=SHA, head_branch="main", event="push", conclusion="success")
TAGS = dict(latest="0.2.0-beta.1", beta="0.2.0-beta.1", alpha="0.2.0-alpha.11")


class Tests(unittest.TestCase):
    def test_source(self):
        gate.source(SHA, SHA, SHA, [RUN])
        for args in [(SHA, "b"*40, SHA, [RUN]), ("b"*40, SHA, SHA, [RUN]),
                     (SHA, SHA, SHA, []), (SHA, SHA, SHA, [dict(RUN, event="pull_request")]),
                     (SHA, SHA, SHA, [RUN, dict(RUN, id=2, conclusion="cancelled")])]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                gate.source(*args)

    def test_publish_rechecks_after_wait(self):
        digest = "c" * 64
        asset = dict(name=f"git-handoff-{V}.tgz", digest="sha256:" + digest)
        release = dict(draft=False, prerelease=False, tag_name="v" + V, assets=[asset])
        for change in [None, "cancelled", "failed", "pending", "removed", "changed", "duplicate", "offline"]:
            with self.subTest(change=change), patch.object(gate, "api") as api:
                current = {
                    "releases/latest": release,
                    "commits/v" + V: {"sha": SHA},
                    "branches/main": {"commit": {"sha": SHA}},
                    "actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" + SHA:
                        {"workflow_runs": [RUN]},
                }
                api.side_effect = current.__getitem__
                gate.check_release(V, digest, SHA)
                if change in ("cancelled", "failed", "pending"):
                    state = {"cancelled": "cancelled", "failed": "failure", "pending": None}[change]
                    current["actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=" + SHA] = {
                        "workflow_runs": [RUN, dict(RUN, id=2, conclusion=state)]}
                elif change in ("removed", "changed", "duplicate"):
                    assets = {"removed": [], "changed": [dict(asset, digest="sha256:" + "d"*64)],
                              "duplicate": [asset, asset]}
                    current["releases/latest"] = dict(release, assets=assets[change])
                elif change == "offline":
                    api.side_effect = OSError("unavailable")
                publish = Mock()
                if change:
                    with self.assertRaises((ValueError, OSError)):
                        gate.check_release(V, digest, SHA)
                        publish()
                    publish.assert_not_called()
                else:
                    gate.check_release(V, digest, SHA)
                    publish()
                    publish.assert_called_once()

    def test_repack(self):
        files = {"package/package.json": b"manifest", "package/dist/bin/cli.js": b"built"}
        gate.compare(files, files.copy())
        for bad in [{}, {"package/package.json": b"manifest"}, {**files, "extra": b""},
                    {**files, "package/dist/bin/cli.js": b"changed"}]:
            with self.assertRaises(ValueError):
                gate.compare(files, bad)

    def test_duplicate_and_downgrade(self):
        gate.new_version(V, {"versions": {}, "dist-tags": TAGS})
        for data in [{"versions": {V: {}}, "dist-tags": TAGS},
                     {"versions": {}, "dist-tags": dict(TAGS, latest="0.2.0-beta.12")},
                     {"versions": {}, "dist-tags": dict(TAGS, latest="0.2.0")}]:
            with self.assertRaises(ValueError):
                gate.new_version(V, data)

    def test_readback(self):
        target = dict(TAGS, latest=V, beta=V)
        dist = {"integrity": "sha512-example", "attestations": {"provenance": {"predicateType": "https://slsa.dev/provenance/v1"}}}
        self.assertTrue(gate.matches(V, TAGS, target, dist, "sha512-example"))
        self.assertFalse(gate.matches(V, TAGS, TAGS, dist, "sha512-example"))
        self.assertFalse(gate.matches(V, TAGS, dict(target, alpha=V), dist, "sha512-example"))
        self.assertFalse(gate.matches(V, TAGS, target, dist, "different"))
        self.assertFalse(gate.matches(V, TAGS, target, {"integrity": "sha512-example"}, "sha512-example"))


if __name__ == "__main__":
    unittest.main()
