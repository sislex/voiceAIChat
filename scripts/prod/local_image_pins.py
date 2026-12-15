"""Pin existing non-Core services to verified local Docker image references.

A service the release itself moved to a new owner image (owner_image_switches.py) is pinned to
that pre-pulled image instead of its running one; every other service keeps its running image.
"""

import json
import os
from pathlib import Path
import re
import subprocess
import sys


IMAGE_ID = re.compile(r"sha256:[a-f0-9]{64}\Z")
SERVICE_NAME = re.compile(r"[a-z][a-z0-9-]*\Z")


def render_local_image_pins(services, running_image, switches=None, local_image=None):
    if not isinstance(services, dict) or "voicechat" not in services:
        raise ValueError("Core service is missing from Compose")
    lines = ["services:"]
    for name in sorted(services):
        if name == "voicechat":
            continue
        if not SERVICE_NAME.fullmatch(name):
            raise ValueError("Invalid Compose service name")
        if switches and name in switches:
            reference = switches[name]
            image_id = local_image(reference) if local_image else None
        else:
            reference, image_id = running_image(name)
        if (
            not isinstance(reference, str)
            or not reference
            or len(reference) > 300
            or any(char in reference for char in "\n\r\0")
            or not isinstance(image_id, str)
            or not IMAGE_ID.fullmatch(image_id)
        ):
            raise ValueError(f"No verified local image for {name}")
        lines.extend(
            (f"  {name}:", "    build: !reset null", f"    image: {json.dumps(reference)}", "    pull_policy: never")
        )
    return "\n".join(lines) + "\n"


def pulled_image(reference):
    """Local ID of an image the deploy pulled before pinning; missing means the switch is refused."""
    return subprocess.check_output(["docker", "image", "inspect", reference, "--format", "{{.Id}}"], text=True).strip()


def current_image(name):
    container = subprocess.check_output(
        ["docker", "compose", "ps", "-q", name], text=True
    ).strip()
    if not container:
        raise ValueError(f"No running container for {name}")
    image_id = subprocess.check_output(
        ["docker", "inspect", "--format", "{{.Image}}", container], text=True
    ).strip()
    reference = subprocess.check_output(
        ["docker", "inspect", "--format", "{{.Config.Image}}", container], text=True
    ).strip()
    local_id = subprocess.check_output(
        ["docker", "image", "inspect", reference, "--format", "{{.Id}}"], text=True
    ).strip()
    if local_id != image_id:
        raise ValueError(f"Local image changed for {name}")
    return reference, image_id


def verify_owner_images(services, running_image=current_image, local_image=pulled_image):
    """Check effective release Compose pins, including intentional operator overrides."""
    for name, service in sorted(services.items()):
        if name == "voicechat":
            continue
        expected = service.get("image")
        reference, image_id = running_image(name)
        if not expected or reference != expected or image_id != local_image(expected):
            raise ValueError(f"health_check: owner image mismatch for {name}: expected {expected}, running {reference}")


def storage_switch(plan, version, services, running_image, local_image, *, check=False):
    """Apply a host-built Storage image only during its designated release."""
    if not isinstance(plan, dict) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", str(plan.get("release"))):
        raise ValueError("Invalid Storage release")
    if version != plan["release"]:
        return None
    if "storage" not in services:
        raise ValueError("Storage missing from release Compose")
    if not re.fullmatch(r"[a-f0-9]{40}", str(plan.get("commit"))):
        raise ValueError("Invalid Storage commit")
    if not all(IMAGE_ID.fullmatch(str(plan.get(key))) for key in ("imageId", "previousId")):
        raise ValueError("Invalid Storage image ID")
    reference = "sislexa-storage:" + plan["commit"][:12]
    if local_image(reference) != plan["imageId"]:
        raise ValueError("Storage target image ID mismatch")
    if check:
        service = services["storage"]
        if service.get("image") != reference or service.get("pull_policy") != "never" or "build" in service:
            raise ValueError("Storage release override missing or changed")
    _, current = running_image("storage")
    if current not in (plan["previousId"], plan["imageId"]):
        raise ValueError("Unexpected running Storage image")
    return reference


if __name__ == "__main__":
    try:
        switches = {}
        if "--switches" in sys.argv:
            with open(sys.argv[sys.argv.index("--switches") + 1], encoding="utf-8") as handle:
                switches = json.load(handle)
        config = json.load(sys.stdin)
        plan_path = Path(__file__).resolve().parents[2] / "deploy/storage-release.json"
        if os.environ.get("VC_RELEASE_VERSION_SOURCE") == "release-manager" and plan_path.exists():
            target = storage_switch(
                json.loads(plan_path.read_text(encoding="utf-8")), os.environ["VC_RELEASE_VERSION"],
                config["services"], current_image, pulled_image,
                check="--verify" in sys.argv or "--check-storage" in sys.argv,
            )
            if target:
                if "storage" in switches:
                    raise ValueError("Conflicting Storage release targets")
                switches["storage"] = target
                print(f"Verified local Storage release image: {target}", file=sys.stderr)
        if "--check-storage" in sys.argv:
            sys.exit(0)
        if "--verify" in sys.argv:
            verify_owner_images(config["services"])
        else:
            sys.stdout.write(render_local_image_pins(config["services"], current_image, switches, pulled_image))
    except (KeyError, ValueError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        raise SystemExit(1) from None
