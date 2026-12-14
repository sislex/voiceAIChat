import unittest
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
from unittest.mock import patch

import owner_image_switches as module
from local_image_pins import verify_owner_images

from owner_image_switches import compose_pins, owner_image_switches

OLD = """services:
  make:
    image: ${SISLEXA_MAKE_IMAGE:-ghcr.io/sislex/make-api:%s}
  identity:
    image: ${SISLEXA_IDENTITY_IMAGE:-ghcr.io/sislex/identity:%s}
  kanban:
    image: ${SISLEXA_KANBAN_IMAGE:-sislexa-kanban:%s}
"""


def compose(make, identity="1" * 40, kanban="2" * 40):
    return OLD % (make, identity, kanban)


class OwnerImageSwitchesTest(unittest.TestCase):
    def test_operation_previous_commit_switches_without_core_container(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "operation.json").write_text(json.dumps({
                "createdAt": 1, "request": {"expectedCommit": "b" * 40},
                "previousCommit": "a" * 40,
            }))
            (root / "docker-compose.yml").write_text(compose("b" * 40))
            def run(args, **kwargs):
                self.assertNotEqual(args[0], "docker", "Container must not be needed")
                output = "a" * 40 if args[1] == "rev-parse" else compose("a" * 40)
                return subprocess.CompletedProcess(args, 0, output, "")
            output, log = io.StringIO(), io.StringIO()
            with patch.dict(os.environ, {"VC_DEPLOY_OPERATIONS": directory, "VC_RELEASE_EXPECTED_COMMIT": "b" * 40}, clear=True), patch.object(module.subprocess, "run", side_effect=run), contextlib.redirect_stdout(output), contextlib.redirect_stderr(log):
                module.main(directory)
            self.assertEqual(json.loads(output.getvalue()), {"make": "ghcr.io/sislex/make-api:" + "b" * 40})
            self.assertIn("operation.json:previousCommit", log.getvalue())

    def test_installed_previous_commit_precedes_container(self):
        result = subprocess.CompletedProcess([], 0, "a" * 40, "")
        with patch.dict(os.environ, {"VC_RELEASE_PREVIOUS_COMMIT": "a" * 40}, clear=True), patch.object(module.subprocess, "run", return_value=result) as run:
            self.assertEqual(module.previous_commit(), "a" * 40)
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args[0][0], "git")

    def test_container_fallback_still_resolves_previous_commit(self):
        with tempfile.TemporaryDirectory() as directory:
            results = [subprocess.CompletedProcess([], 0, value, "") for value in ["container", "VC_RELEASE_COMMIT=" + "a" * 12, "a" * 40]]
            with patch.dict(os.environ, {"VC_DEPLOY_OPERATIONS": directory}, clear=True), patch.object(module.subprocess, "run", side_effect=results):
                self.assertEqual(module.previous_commit(), "a" * 40)

    def test_unknown_previous_commit_fails_instead_of_printing_none(self):
        output = io.StringIO()
        with patch.object(module, "previous_commit", return_value=None), contextlib.redirect_stdout(output):
            with self.assertRaisesRegex(SystemExit, "WARNING: previous release commit is unknown"):
                module.main()
        self.assertEqual(output.getvalue(), "")

    def test_health_check_rejects_old_owner_reference_or_image_id(self):
        services = {"voicechat": {}, "kanban": {"image": "new"}}
        verify_owner_images(services, lambda _: ("new", "id"), lambda _: "id")
        for running in [("old", "id"), ("new", "old-id")]:
            with self.assertRaisesRegex(ValueError, "health_check: owner image mismatch for kanban"):
                verify_owner_images(services, lambda _: running, lambda _: "id")

    def test_reads_service_and_default_reference(self):
        self.assertEqual(compose_pins(compose("a" * 40))["make"], ("SISLEXA_MAKE_IMAGE", "ghcr.io/sislex/make-api:" + "a" * 40))

    def test_switches_only_images_the_release_moved(self):
        switches = owner_image_switches([compose("a" * 40)], [compose("b" * 40)], {})
        self.assertEqual(switches, {"make": "ghcr.io/sislex/make-api:" + "b" * 40})

    def test_unchanged_mutable_and_operator_pinned_images_stay(self):
        self.assertEqual(owner_image_switches([compose("a" * 40)], [compose("a" * 40)], {}), {})
        # Not an immutable GHCR owner reference: the running image stays.
        self.assertEqual(owner_image_switches([compose("a" * 40)], [compose("a" * 40, kanban="3" * 40)], {}), {})
        # The operator variable overrides the compose default on purpose.
        self.assertEqual(owner_image_switches([compose("a" * 40)], [compose("b" * 40)], {"SISLEXA_MAKE_IMAGE": "local/make:1"}), {})

    def test_a_service_new_to_the_release_is_not_switched(self):
        added = compose("a" * 40) + "  voice:\n    image: ${SISLEXA_VOICE_IMAGE:-ghcr.io/sislex/voice-stt:" + "c" * 40 + "}\n"
        self.assertEqual(owner_image_switches([compose("a" * 40)], [added], {}), {})


if __name__ == "__main__":
    unittest.main()
