"""Deploy one local paper session in the current macOS login only."""
import os
from pathlib import Path
import plistlib
import shutil
import socket
import subprocess

root = Path(__file__).resolve().parent
target = Path.home() / "Library/Application Support/APEX-Solana-V6"
label = "local.apex.solana.v6"
domain = f"gui/{os.getuid()}"
node = shutil.which("node")
if not node or int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 24:
    raise SystemExit("Install Node 24 or later")
if subprocess.run(["launchctl", "print", domain + "/" + label], capture_output=True).returncode == 0:
    raise SystemExit("Session already loaded")
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 8786))
os.umask(0o077)
target.mkdir(mode=0o700, parents=True, exist_ok=True)
for name in ("server.cjs", "scanner.cjs", "momentum.cjs", "agents.cjs", "feeds.cjs", "engine.cjs", "risk.cjs", "dashboard.html"):
    shutil.copyfile(root / name, target / name)
job = dict(Label=label, ProgramArguments=[node, "--env-file-if-exists=" + str(root / ".env"), str(target / "server.cjs")],
           EnvironmentVariables={"APEX_AWAKE": "1"}, WorkingDirectory=str(target), RunAtLoad=True, KeepAlive={"SuccessfulExit": False},
           StandardOutPath=str(target / "out.log"), StandardErrorPath=str(target / "error.log"))
plist = target / "session.plist"
plist.write_bytes(plistlib.dumps(job))
subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True)
print(target)
