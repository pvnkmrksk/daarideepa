"""Build a self-contained native dashboard; run on each target operating system."""

from pathlib import Path
import platform
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
subprocess.run(
    [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        str(ROOT / "daarideepa.spec"),
    ],
    cwd=ROOT,
    check=True,
)
print("Standalone package: " + str(ROOT / "dist" / "DaariDeepa"))

if sys.platform.startswith("linux"):
    launcher = (
        ROOT
        / "dist"
        / "DaariDeepa"
        / "OpenDashboard.sh"
    )
    launcher.write_text(
        '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\nexec ./DaariDeepa --open-browser "$@"\n'
    )
    launcher.chmod(0o755)

platform_name = {"darwin": "macos", "win32": "windows"}.get(sys.platform, sys.platform)
architecture = {"aarch64": "arm64", "AMD64": "x64", "x86_64": "x64"}.get(
    platform.machine(), platform.machine()
)
dist = ROOT / "dist"
archive = dist / f"DaariDeepa-{platform_name}-{architecture}.zip"
# The Unix runtimes contain symlinks. Dereferencing them can invalidate a
# signed app bundle and duplicates large parts of the embedded frameworks.
if sys.platform == "darwin":
    subprocess.run(
        ["ditto", "-c", "-k", "--keepParent", "--norsrc", "DaariDeepa.app", archive],
        cwd=dist, check=True,
    )
elif sys.platform == "win32":
    shutil.make_archive(str(archive.with_suffix("")), "zip", dist, "DaariDeepa")
else:
    archive.unlink(missing_ok=True)
    subprocess.run(["zip", "-qry", archive, "DaariDeepa"], cwd=dist, check=True)
print("Download archive: " + str(archive))
