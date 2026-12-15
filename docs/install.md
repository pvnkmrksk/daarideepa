# Install daarideepa

1. Download the ZIP for your operating system from [the latest release](https://github.com/pvnkmrksk/daarideepa/releases/latest).
2. Extract the whole archive to a local folder. Keep the application, launcher and runtime together.
3. Open the launcher below. The dashboard opens in your browser at **http://127.0.0.1:8060/** by default.
4. Choose **Source → Load sample**, or enter a path to your own MATREX CSV file or folder.

| Release asset | Open after extracting |
| --- | --- |
| `daarideepa-windows-x64.zip` | `DaariDeepa.exe` |
| `daarideepa-macos-arm64.zip` | `DaariDeepa.app` |
| `daarideepa-macos-x64.zip` | `DaariDeepa.app` |
| `daarideepa-linux-x64.zip` | Run `./OpenDashboard.sh` from the extracted folder |

The ZIP includes Python and all dashboard assets. Use a current desktop browser with WebGL2 enabled. Download from the release page and verify the archive against `SHA256SUMS.txt` before approving a security prompt.

### First launch on macOS

Use Finder to extract the ZIP, move **DaariDeepa.app** to Applications, then double-click it. The app is ad hoc signed and has no Apple notarization. If macOS blocks an unverified developer and you trust this download, follow [Apple’s first-open instructions](https://support.apple.com/en-us/102445). After the first attempt, open **System Settings → Privacy & Security**, select **Open Anyway** for DaariDeepa and confirm. If macOS reports damage or malware, stop and check the download.

The app opens your browser and stays in the Dock. Click its Dock icon to reopen a closed tab. Choose **Quit DaariDeepa** from the app menu or Dock to stop the server. No Terminal window is needed.

### Windows and Linux

Keep the terminal window open during use. Press Ctrl+C or close it to stop. If the browser does not open, enter the printed URL manually. On Linux, extract with `unzip` to preserve executable permissions and runtime links.

### Command line

When a desktop launch finds port 8060 busy, it opens a free local port instead. To choose a port, pass `--port 8061`. Use `--help` for the full option list. On macOS, the executable is `DaariDeepa.app/Contents/MacOS/DaariDeepa`.

## Install from source

Clone the repository with Git. Use Python 3.12 for the same major and minor version as the release builds.

```sh
git clone https://github.com/pvnkmrksk/daarideepa.git
cd daarideepa
python -m venv .venv
```

Activate the environment with `source .venv/bin/activate` on macOS or Linux, or `.venv\Scripts\Activate.ps1` in Windows PowerShell. Then run:

```sh
python -m pip install -r requirements-native.txt
python native_app.py --open-browser
```

Pass `--glob "/path/to/recordings"` to load a dataset at startup. To build a standalone package on the target operating system, install `pyinstaller>=6,<7` in the same environment and run `python tools/build_native.py`.

Continue to the [settings manual](manual.md) for recorded data, live telemetry, replay, and exports.
