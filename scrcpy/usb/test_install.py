import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class InstallerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        engine = self.dir / "docker"
        engine.write_text('''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["LOG"], "a") as log:
    print(json.dumps(args), file=log)
if args[0] == "info": print(os.environ["NODE"])
if args[0] == "container": print(os.environ["LABEL"])
''')
        engine.chmod(0o700)

    def run_install(self, node="Backup", label="", action="install"):
        path = self.dir / "commands"
        env = dict(os.environ, NODE=node, LABEL=label, LOG=str(path), PATH=str(self.dir)+":"+os.environ["PATH"])
        # Never run tests against a real local daemon, even if a NAS CLI is installed.
        script = Path(__file__).with_name("install.sh")
        stub = self.dir / script.name
        stub.write_text("\n".join(s for s in script.read_text().splitlines() if not s.startswith("export PATH=")))
        (self.dir / "agent.py").write_text("print('test')")
        result = subprocess.run(["sh", str(stub), action], env=env, capture_output=True, timeout=8)
        return result.returncode, [json.loads(s) for s in path.read_text().splitlines()]

    def test_refuse_wrong_node(self):
        status, commands = self.run_install(node="NOW_START")
        self.assertNotEqual(status, 0)
        self.assertEqual(len(commands), 1)

    def test_refuse_removing_an_unmanaged_container(self):
        status, commands = self.run_install(label="unknown", action="remove")
        self.assertNotEqual(status, 0)
        self.assertFalse(any(c[0] in ("stop", "rm") for c in commands))

    def test_worker_has_no_network_socket_or_privileged_mode(self):
        status, commands = self.run_install()
        self.assertEqual(status, 0)
        run, = [c for c in commands if c[0] == "run"]
        self.assertEqual(run[run.index("--network")+1], "none")
        self.assertEqual(run[run.index("--device-cgroup-rule")+1], "c 189:* rw")
        self.assertEqual(run[run.index("--cap-drop")+1], "ALL")
        self.assertIn("--read-only", run)
        self.assertNotIn("--privileged", run)
        self.assertNotIn("docker.sock", " ".join(run))
        self.assertIn("type=bind,source=/dev/bus/usb,target=/dev/bus/usb,readonly", run)
        self.assertNotIn("-p", run)
