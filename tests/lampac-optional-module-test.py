"""A candidate without the profile router must not replace the live runtime."""
import importlib.util
from pathlib import Path
import tempfile
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("update_runtime", root / "lampa/update-runtime.py")
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)
config = {"Entrypoint": ["/usr/share/dotnet/dotnet", "Core.dll"], "Cmd": [], "WorkingDir": "/lampac", "User": "lampac"}
for compatible in [True, False]:
    with tempfile.TemporaryDirectory() as directory:
        record = {"phase": "checked", "fingerprint": "test", "candidate": "synthetic", "generation": "test"}
        with patch.object(runtime, "current", return_value=({}, {"Config": config}, [])), \
             patch.object(runtime, "fingerprint", return_value="test"), \
             patch.object(runtime, "inspect", return_value={"Config": config}), \
             patch.object(runtime, "probe_candidate", return_value=compatible) as probe:
            if compatible:
                runtime.check(root, Path(directory), record)
                assert record["phase"] == "checked"
                assert record["homelab_sync_enabled"] is True
            else:
                try:
                    runtime.check(root, Path(directory), record)
                    raise AssertionError("an incompatible candidate was approved")
                except RuntimeError:
                    assert record["phase"] == "staged"
                    assert runtime.load(Path(directory) / "pending.json")["phase"] == "staged"
            probe.assert_called_once()

with patch.object(runtime, "current", side_effect=AssertionError("must fail before inspecting deployment")):
    for old in [False, None]:
        try:
            runtime.apply(root, root, {"phase": "checked", "homelab_sync_enabled": old})
            raise AssertionError("stale optional module check must not allow apply")
        except RuntimeError as error:
            assert "HomelabSync" in str(error)

with patch.object(runtime, "inspect", return_value={"State": {"Running": True}}), \
     patch.object(runtime, "READY_SECONDS", 0):
    for body, ready in [("unrelated javascript", False), ("profileId: function () {} homelabNativeOwner", True)]:
        with patch.object(runtime, "docker", return_value=body):
            assert runtime.http_ready("test", ("/homelab-sync.js",)) is ready
print("PASS: missing HomelabSync profile router blocks check and apply")
