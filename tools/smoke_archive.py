"""Extract and launch the actual platform download from a path with spaces."""

from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile


def smoke(archive: Path):
    with tempfile.TemporaryDirectory(prefix="DaariDeepa release ") as directory:
        root = Path(directory)
        if sys.platform == "darwin":
            subprocess.run(["ditto", "-x", "-k", archive, root], check=True)
            bundle = root / "DaariDeepa.app"
            subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)
            executable = bundle / "Contents/MacOS/DaariDeepa"
            subprocess.run(["lipo", executable, "-verify_arch", platform.machine()], check=True)
        elif sys.platform == "win32":
            shutil.unpack_archive(archive, root)
            executable = root / "DaariDeepa/DaariDeepa.exe"
        else:
            subprocess.run(["unzip", "-q", archive, "-d", root], check=True)
            executable = root / "DaariDeepa/OpenDashboard.sh"
        subprocess.run([executable, "--help"], cwd=root, check=True, timeout=60)
        check = Path(__file__).resolve().with_name("smoke_native.py")
        subprocess.run([sys.executable, check, executable], cwd=root, check=True)


if __name__ == "__main__":
    smoke(Path(sys.argv[1]).resolve())
