import ctypes
import errno
import os
from pathlib import Path
import socket
import tempfile
import threading
import unittest
from unittest.mock import patch

import agent


def frame(body):
    cmd = int.from_bytes(b"WRTE", "little")
    return agent.HEADER.pack(cmd, 1, 2, len(body), 0, cmd ^ 0xffffffff)


class AgentTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def add(self, slot, serial):
        device = self.root / slot
        device.mkdir()
        (device / "busnum").write_text("1")
        (device / "devnum").write_text("9")
        (device / "serial").write_text(serial)
        interface = self.root / (slot + ":1.2")
        interface.mkdir()
        for key, value in zip(["Class", "SubClass", "Protocol", "Number"], ["ff", "42", "01", "02"]):
            (interface / ("bInterface" + key)).write_text(value)
        for endpoint in ("02", "81"):
            path = interface / ("ep_" + endpoint)
            path.mkdir()
            (path / "bEndpointAddress").write_text(endpoint)
            (path / "wMaxPacketSize").write_text("0200")
            (path / "bmAttributes").write_text("02")
        return interface

    def test_hotplug_multiple_devices_and_unrelated_interfaces(self):
        a = self.add("1-1", "private-usb-serial")
        old = agent.phones(self.root)
        self.assertEqual(len(old), 1)
        self.assertNotIn("private", str(old))
        self.assertEqual(next(iter(old.values())), agent.Phone("/dev/bus/usb/001/009", 2, 129, 2, 512))
        (a / "driver").symlink_to("usbfs")
        self.assertEqual(agent.phones(self.root), old)
        (self.root / "1-1" / "devnum").write_text("14")
        self.assertEqual(agent.phones(self.root).keys(), old.keys())
        (self.root / "1-1" / "serial").write_text("replacement")
        self.assertFalse(old.keys() & agent.phones(self.root).keys())
        b = self.add("1-2", "second")
        self.assertEqual(len(agent.phones(self.root)), 2)
        for signature in ["03", "08", "06", "09"]:
            (b / "bInterfaceClass").write_text(signature)
            self.assertEqual(len(agent.phones(self.root)), 1)
        (a / "bInterfaceProtocol").unlink()
        self.assertEqual(agent.phones(self.root), {})

    def test_skip_busy_kernel_drivers_and_malformed_endpoints(self):
        a = self.add("1-3", "third")
        (a / "driver").symlink_to("usbhid")
        self.assertEqual(agent.phones(self.root), {})
        (a / "driver").unlink()
        (a / "ep_02/wMaxPacketSize").write_text("0000")
        self.assertEqual(agent.phones(self.root), {})
        (a / "ep_02").rename(a / "removed")
        self.assertEqual(agent.phones(self.root), {})

    def test_bulk_ioctls_and_packet_boundaries_both_directions(self):
        self.add("1-1", "test")
        phone = next(iter(agent.phones(self.root).values()))
        for size in [0, 3, 511, 512, 1024, agent.CHUNK, agent.CHUNK+512, agent.MAX_PAYLOAD]:
            with self.subTest(size=size):
                data = b"x"*size
                parts = [frame(data)] + [data[i:i+agent.CHUNK] for i in range(0, size, agent.CHUNK)]
                pending = parts.copy()
                sent = []

                def ioctl(fd, op, args, mutate):
                    self.assertEqual((fd, op, mutate), (42, agent.USBDEVFS_BULK, True))
                    ep, n, timeout, pointer = agent.BULK.unpack(args)
                    self.assertIn(timeout, (5000, 1000))
                    if ep == 129:
                        piece = pending.pop(0)
                        self.assertEqual(len(piece), n)
                        ctypes.memmove(pointer, piece, n)
                    else:
                        self.assertEqual(ep, 2)
                        sent.append(ctypes.string_at(pointer, n))
                    return n

                class Wire:
                    def __init__(self):
                        self.raw = frame(data) + data
                        self.output = bytearray()

                    def recv(self, length):
                        n = min(4001, length)
                        part, self.raw = self.raw[:n], self.raw[n:]
                        return part

                    def sendall(self, body):
                        self.output.extend(body)

                wire = Wire()
                with patch.object(agent.fcntl, "ioctl", ioctl):
                    agent.to_device(wire, agent.Bulk(42), phone)
                    agent.from_device(wire, agent.Bulk(42), phone)
                self.assertEqual(sent, parts + ([b""] if size and not size % 512 else []))
                self.assertFalse(pending)
                self.assertEqual(wire.output, frame(data) + data)

    def test_zero_length_idle_and_truncated_transfers(self):
        with self.assertRaises(ValueError):
            agent.payload_size(b"x"*24)
        with self.assertRaises(ValueError):
            agent.payload_size(frame(b"x" * (agent.MAX_PAYLOAD+1)))
        with patch.object(agent.fcntl, "ioctl", return_value=5), self.assertRaises(OSError):
            agent.Bulk(42).read(129, 24, 1000)
        with patch.object(agent.fcntl, "ioctl", side_effect=OSError(errno.ETIMEDOUT, "idle")):
            agent.from_device(None, agent.Bulk(42), agent.Phone("", 1, 129, 2, 512))
        a, b = socket.socketpair()
        with a, b:
            a.sendall(frame(b"123") + b"1")
            a.shutdown(socket.SHUT_WR)
            with self.assertRaises(EOFError):
                agent.to_device(b, None, None)

    def test_local_socket_only_opens_enumerated_ids(self):
        path = str(self.root / "bridge.sock")
        with agent.Bridge(path, agent.Request) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                with patch.object(agent, "phones", return_value={}), patch.object(os, "open") as opened:
                    for request, reply in [(b"LIST\n", b"[]\n"), (b"OPEN /dev/sda\n", b""),
                                           (b"OPEN " + b"a"*32 + b"\n", b""), (b"OTHER\n", b"")]:
                        with socket.socket(socket.AF_UNIX) as client:
                            client.settimeout(2)
                            client.connect(path)
                            client.sendall(request)
                            self.assertEqual(client.recv(32), reply)
                    opened.assert_not_called()
            finally:
                server.shutdown()
                worker.join()
