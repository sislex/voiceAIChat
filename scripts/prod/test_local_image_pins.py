import unittest

from local_image_pins import render_local_image_pins, storage_switch


class StorageReleaseTest(unittest.TestCase):
    def setUp(self):
        self.plan = dict(release="1.0.0", commit="a" * 40, previousId="sha256:" + "1" * 64, imageId="sha256:" + "2" * 64)
        self.reference = "sislexa-storage:" + "a" * 12
        self.services = {"voicechat": {}, "storage": {"image": self.reference, "pull_policy": "never"}}

    def switch(self, check=False, running=None, target=None):
        return storage_switch(self.plan, "1.0.0", self.services,
                              lambda _: ("old", running or self.plan["previousId"]),
                              lambda _: target if target is not None else self.plan["imageId"], check=check)

    def test_release_and_retry(self):
        self.assertEqual(self.switch(), self.reference)
        self.assertEqual(self.switch(running=self.plan["imageId"]), self.reference)
        self.assertEqual(self.switch(check=True), self.reference)

    def test_other_release_does_not_inspect_storage(self):
        self.assertIsNone(storage_switch(self.plan, "1.0.1", {}, None, None))

    def test_missing_or_changed_image(self):
        for target in ("", "sha256:" + "3" * 64):
            with self.assertRaisesRegex(ValueError, "target image ID"):
                self.switch(target=target)
        with self.assertRaisesRegex(ValueError, "Unexpected running"):
            self.switch(running="sha256:" + "4" * 64)

    def test_missing_or_overridden_service(self):
        for override in ({"build": {}}, {"pull_policy": "always"}, {"image": "stale"}):
            self.services["storage"] = dict(image=self.reference, pull_policy="never") | override
            with self.assertRaisesRegex(ValueError, "override"):
                self.switch(check=True)
        del self.services["storage"]
        with self.assertRaisesRegex(ValueError, "Storage missing"):
            self.switch()

    def test_invalid_commit_or_ids(self):
        for field in ("commit", "previousId", "imageId"):
            with self.subTest(field=field), self.assertRaises(ValueError):
                storage_switch(dict(self.plan, **{field: "latest"}), "1.0.0", self.services, None, None)


class LocalImagePinsTest(unittest.TestCase):
    def test_pins_non_core_services_to_running_image_ids(self):
        services = {"voicechat": {"build": {}}, "billing": {}, "identity": {}}
        rendered = render_local_image_pins(
            services, lambda name: ("local/" + name + ":stable", "sha256:" + ("a" if name == "billing" else "b") * 64)
        )
        self.assertIn('billing:\n    build: !reset null\n    image: "local/billing:stable"', rendered)
        self.assertIn('identity:\n    build: !reset null\n    image: "local/identity:stable"', rendered)
        self.assertNotIn("voicechat:", rendered)
        self.assertNotIn("ghcr.io", rendered)

    def test_missing_or_unverified_image_stops_release(self):
        services = {"voicechat": {}, "billing": {}}
        for value in ("", "invalid"):
            with self.assertRaisesRegex(ValueError, "No verified local image for billing"):
                render_local_image_pins(services, lambda _: ("local/billing:stable", value))
        with self.assertRaisesRegex(ValueError, "Core service is missing"):
            render_local_image_pins({"billing": {}}, lambda _: ("local/billing:stable", "sha256:" + "a" * 64))


    def test_release_moved_service_uses_the_pulled_image(self):
        services = {"voicechat": {}, "make": {}, "billing": {}}
        rendered = render_local_image_pins(
            services,
            lambda name: ("local/" + name + ":stable", "sha256:" + "a" * 64),
            {"make": "ghcr.io/sislex/make-api:" + "b" * 40},
            lambda reference: "sha256:" + "c" * 64,
        )
        self.assertIn('make:\n    build: !reset null\n    image: "ghcr.io/sislex/make-api:' + "b" * 40 + '"', rendered)
        self.assertIn('image: "local/billing:stable"', rendered)
        with self.assertRaisesRegex(ValueError, "No verified local image for make"):
            render_local_image_pins(services, lambda name: ("local/x", "sha256:" + "a" * 64), {"make": "ghcr.io/sislex/make-api:" + "b" * 40}, lambda reference: "")


if __name__ == "__main__":
    unittest.main()
