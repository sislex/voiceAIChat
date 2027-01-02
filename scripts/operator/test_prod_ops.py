"""Exercise the installed, standalone operator helper without contacting Docker."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "prod"))
from local_image_pins import render_local_image_pins

OLD = "ghcr.io/sislex/storage:1953781ce49d-amd64"
NEW = "ghcr.io/sislex/storage:905affcb76f8-amd64"
NODE = "voicechat-file-storage-node"

DOCKER = r'''#!/usr/bin/env python3
import json, os, re, sys
from pathlib import Path

args = sys.argv[1:]
root = Path(__file__).parent
runtime = root / "runtime"
with (root / "calls").open("a") as log:
    print(" ".join(args), file=log)
if os.getenv("ENDPOINT_TEST"):
    if args[0] == "inspect":
        name = args[1][len("voiceaichat-"):-2]
        labels = {"com.docker.compose.project": "voiceaichat",
                  "com.docker.compose.service": name,
                  "com.docker.compose.project.working_dir": str(root),
                  "com.docker.compose.project.config_files": os.environ["CHAIN"]}
        spec = json.loads(runtime.read_text())["services"][name]
        if "--format" in args:
            print(json.dumps(labels), spec["image"], "running", sep="\n")
        else:
            values = [f"{k}={v}" for k, v in spec["environment"].items()]
            print(json.dumps([{"State": {"Running": True}, "Config": {
                "Labels": labels, "Image": spec["image"], "Env": values}}]))
    elif args[0] == "start":
        assert args[1:] == ["voiceaichat-storage-node-1", "voiceaichat-storage-1"]
        sys.exit(int(os.getenv("FAIL_START", "0")))
    else:
        assert args[0] == "compose"
        path = Path(args[args.index("-f")+1])
        model = json.loads(path.read_text())
        if "config" in args:
            if path.parent != root and os.getenv("DRIFT"):
                model["services"]["caddy"]["image"] = "unexpected"
            print(json.dumps(model))
        else:
            assert args[-8:] == ["up", "-d", "--no-deps", "--no-build", "--pull", "never", "voicechat", "caddy"]
            if os.getenv("BAD_RUNTIME") and "storage:8799" in path.read_text():
                model["services"]["caddy"]["environment"]["VC_CADDY_STORAGE_UPSTREAM"] = "wrong"
            runtime.write_text(json.dumps(model))
elif args[0] == "inspect":
    print(json.dumps({"com.docker.compose.project": "voiceaichat",
                      "com.docker.compose.service": "storage",
                      "com.docker.compose.project.working_dir": str(root),
                      "com.docker.compose.project.config_files": os.environ["CHAIN"]}))
    print(runtime.read_text())
    print("running")
elif args[0] == "compose":
    services = {}
    for i, arg in enumerate(args):
        if arg != "-f":
            continue
        data = Path(args[i+1]).read_text()
        for name, value in re.findall(r"^  ([\w-]+):\n(?:    .*\n)*?    image: (.*)$", data, re.M):
            var = re.fullmatch(r"\$\{(\w+):-(.+)\}", value)
            services[name] = {"image": os.environ.get(var[1], var[2]) if var else json.loads(value)}
    if "config" in args:
        print(json.dumps({"services": services}))
    else:
        assert args[-7:] == ["up", "-d", "--no-deps", "--no-build", "--pull", "never", "storage"]
        runtime.write_text(services["storage"]["image"])
        if runtime.read_text() == os.getenv("FAIL_IMAGE"):
            sys.exit(1)
else:
    assert args[0] == "pull"
'''


def pins(storage=True):
    services = {"voicechat": {}, "storage-node": {}}
    if storage:
        services["storage"] = {}
    return render_local_image_pins(services, lambda s: (OLD if s == "storage" else NODE, "sha256:" + "a"*64))


class SwitchTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.release = self.root / "release-overrides"
        self.release.mkdir()
        self.active = self.release / "release-active.yml"
        self.active.write_text(pins())
        self.inactive = self.release / "release-newer.yml"
        self.inactive.write_text(pins(False))
        os.utime(self.active, (1, 1))
        self.env = self.root / "production.env"
        self.env.write_text(f"export VC_STORAGE_IMAGE={OLD}\nexport VC_STORAGE_NODE_IMAGE={NODE}\n")
        self.overlay = HERE.parents[1] / "deploy/compose.storage.yml"
        self.files = [self.overlay, self.active]
        self.runtime = self.root / "runtime"
        self.runtime.write_text(OLD)
        self.backups = self.root / "backups"
        docker = self.root / "docker"
        docker.write_text(DOCKER)
        docker.chmod(0o700)
        self.helper = self.root / "prod-ops.sh"
        self.helper.write_text((HERE / "prod-ops.sh").read_text()
                               .replace("/etc/voicechat", str(self.root))
                               .replace("/root/backups", str(self.backups))
                               .replace("time.sleep(5)", "time.sleep(0)"))

    def switch(self, error=None, *, target=None, **extra):
        env = dict(os.environ, PATH=f"{self.root}:{os.environ['PATH']}",
                   CHAIN=",".join(map(str, self.files)), VC_COMPOSE_PROJECT="voiceaichat", **extra)
        command = ["switch", "storage", NEW]
        if target:
            command = ["storage-switch", target]
            env["ENDPOINT_TEST"] = "1"
        result = subprocess.run(["bash", self.helper, *command],
                                env=env, text=True, capture_output=True)
        self.assertEqual(result.returncode, 3 if error else 0, result.stderr + result.stdout)
        reply = json.loads(result.stdout)
        self.assertEqual(reply.get("error"), error, reply)
        return reply

    def endpoints(self):
        overlay = self.root / "storage-external.yml"
        self.files = [overlay]
        api, node = "100.109.148.61:28799", "100.109.148.61:28795"
        nodes = [{"id": "node-1", "url": "http://" + node, "tokenFile": "/run/storage/node.token"}]
        model = {"services": {
            "voicechat": {"image": "core", "environment": {
                "VC_FILE_STORAGE_URL": "http://" + api, "VC_FILE_STORAGE_NODES": json.dumps(nodes),
                "VC_RELEASE_VERSION": "0.1.646"}},
            "caddy": {"image": "proxy", "environment": {
                "VC_CADDY_STORAGE_UPSTREAM": api, "VC_CADDY_STORAGE_NODE_UPSTREAM": node}},
            "storage": {"profiles": ["storage-local"], "image": OLD}
        }}
        overlay.write_text(json.dumps(model))
        self.runtime.write_bytes(overlay.read_bytes())
        return overlay

    def test_endpoint_roundtrip_and_noop(self):
        overlay = self.endpoints()
        original = overlay.read_text()
        self.assertFalse(self.switch(target="m6")["changed"])
        self.assertFalse(self.backups.exists())
        local = original.replace("100.109.148.61:28799", "storage:8799").replace(
            "100.109.148.61:28795", "storage-node:8795")
        for target, expected in [("local", local), ("m6", original)]:
            before = overlay.read_text()
            reply = self.switch(target=target)
            self.assertTrue(reply["verified"])
            self.assertEqual(Path(reply["backup"]).read_text(), before)
            self.assertEqual(overlay.read_text(), expected)
            self.assertEqual(json.loads(self.runtime.read_text()), json.loads(expected))
        calls = (self.root / "calls").read_text()
        self.assertEqual(calls.count("start voiceaichat-storage-node-1"), 1)
        self.assertEqual(calls.count(" up "), 2)

    def test_endpoint_unrelated_change_refused(self):
        overlay = self.endpoints()
        original = overlay.read_bytes()
        self.switch("unexpected_storage_changes", target="local", DRIFT="1")
        self.assertEqual(overlay.read_bytes(), original)
        self.assertFalse(self.backups.exists())
        self.assertNotRegex((self.root / "calls").read_text(), r"start | up ")

    def test_local_unavailable(self):
        overlay = self.endpoints()
        original = overlay.read_bytes()
        self.switch("local_storage_unavailable", target="local", FAIL_START="1")
        self.assertEqual(overlay.read_bytes(), original)
        self.assertNotIn(" up ", (self.root / "calls").read_text())

    def test_endpoint_runtime_mismatch_rolls_back(self):
        overlay = self.endpoints()
        original = overlay.read_bytes()
        reply = self.switch("storage_switch_failed", target="local", BAD_RUNTIME="1")
        self.assertEqual(reply["rollback"], "restored")
        self.assertEqual(overlay.read_bytes(), original)
        self.assertEqual(self.runtime.read_bytes(), original)

    def test_running_release_wins_over_newer_file(self):
        before = self.env.read_bytes()
        reply = self.switch()
        self.assertEqual(reply["previous"], OLD)
        self.assertEqual(Path(reply["backup"]).read_text(), pins())
        self.assertEqual(self.active.read_text(), pins().replace(OLD, NEW))
        self.assertEqual(self.inactive.read_text(), pins(False))
        self.assertEqual(self.env.read_bytes(), before)
        self.assertEqual(self.runtime.read_text(), NEW)

    def test_only_node_pinned(self):
        self.active.write_text(pins(False))
        before = self.env.read_text()
        reply = self.switch()
        self.assertEqual(Path(reply["backup"]).read_text(), before)
        self.assertEqual(self.env.read_text(), before.replace(OLD, NEW))
        self.assertEqual(self.active.read_text(), pins(False))

    def test_provisioned_default(self):
        self.files = [self.overlay]
        self.env.write_text("# >>> storage (managed by scripts/prod/storage-provision.sh)\n# <<< storage\n")
        self.runtime.write_text(self.overlay.read_text().split("VC_STORAGE_IMAGE:-")[1].split("}")[0])
        self.switch()
        self.assertIn(f"export VC_STORAGE_IMAGE={NEW}\n", self.env.read_text())

    def assert_refused(self, error):
        before = {p: p.read_bytes() for p in [self.env, *self.files]}
        self.switch(error)
        for path, data in before.items():
            self.assertEqual(path.read_bytes(), data)
        self.assertFalse(self.backups.exists())
        self.assertNotRegex((self.root / "calls").read_text(), r"pull| up ")

    def test_multiple_releases(self):
        self.files.append(self.inactive)
        self.assert_refused("ambiguous_release_override")

    def test_duplicate_service(self):
        self.active.write_text(pins() + pins().split("services:\n")[1])
        self.assert_refused("invalid_release_override")

    def test_duplicate_assignment(self):
        self.files = [self.overlay]
        self.env.write_text(self.env.read_text() * 2)
        self.assert_refused("ambiguous_storage_image")

    def test_shadowed_pin(self):
        other = self.root / "current.yml"
        other.write_text(pins())
        self.files.append(other)
        self.assert_refused("ambiguous_image_source")

    def test_failed_up_restores_file_and_container(self):
        reply = self.switch("switch_failed", FAIL_IMAGE=NEW)
        self.assertEqual(reply["rollback"], "restored")
        self.assertEqual(self.active.read_text(), pins())
        self.assertEqual(self.runtime.read_text(), OLD)
        self.assertEqual(Path(reply["backup"]).read_text(), pins())


if __name__ == "__main__":
    unittest.main()
