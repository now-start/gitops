"""Backup Linux side. Only a local Unix socket and Android's USB bulk interface.

Pass ADB packets intact, including AUTH. The existing web daemon owns the ADB
identity and the phone still needs to approve it. No adb server or IP listener
here. See AOSP packages/modules/adb/docs/dev/zero_length_packet.md.
"""
import ctypes
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import socket
import socketserver
import stat
import struct
import threading
from typing import NamedTuple

SYS = Path("/sys/bus/usb/devices")
SOCKET = "/run/usb/bridge.sock"
HEADER = struct.Struct("<6I")
# Linux usbdevice_fs.h, native unsigned int ep/len/timeout and aligned pointer.
BULK = struct.Struct("@IIIP")
USBDEVFS_BULK = 0xC0005502 | (BULK.size << 16)
USBDEVFS_CLAIMINTERFACE = 0x8004550F
CHUNK = 16 * 1024
MAX_PAYLOAD = 1024 * 1024
MAX_PHONES = 16


class Phone(NamedTuple):
    path: str
    interface: int
    incoming: int
    outgoing: int
    packet_size: int


def number(path, name, base=16):
    return int((path / name).read_text(encoding="ascii").strip(), base)


def phones(root=SYS):
    found = {}
    for interface in sorted(root.glob("*:*")):
        try:
            # ADB is the vendor-specific ff/42/01 interface of a composite
            # device. Never claim MTP, HID, storage or a kernel-owned interface.
            signature = tuple(number(interface, "bInterface" + field)
                              for field in ("Class", "SubClass", "Protocol"))
            if signature != (255, 66, 1):
                continue
            # Linux may link "driver" to usbfs when our own fd has claimed it.
            driver = interface / "driver"
            if driver.is_symlink() and driver.resolve().name != "usbfs":
                continue
            endpoints = [(number(ep, "bEndpointAddress"), number(ep, "wMaxPacketSize"))
                         for ep in interface.glob("ep_*") if number(ep, "bmAttributes") & 3 == 2]
            if len(endpoints) != 2:
                continue
            (outgoing, packet), (incoming, _) = sorted(endpoints)
            if not (1 <= outgoing <= 15 and 129 <= incoming <= 143 and packet in (64, 512, 1024)):
                continue
            device = root / interface.name.split(":")[0]
            bus, dev = (number(device, name, 10) for name in ("busnum", "devnum"))
            if not (1 <= bus <= 999 and 1 <= dev <= 127):
                continue
            serial = (device / "serial").read_bytes().strip() if (device / "serial").exists() else b""
            # Do not put a USB serial or a path on the wire. A cable swap must
            # not silently direct an existing connection to a different phone.
            key = hashlib.sha256(device.name.encode() + b"\0" + serial).hexdigest()[:32]
            found[key] = Phone(f"/dev/bus/usb/{bus:03}/{dev:03}",
                               number(interface, "bInterfaceNumber"), incoming, outgoing, packet)
            if len(found) >= MAX_PHONES:
                break
        except (OSError, ValueError):
            continue  # Disconnect while enumerating, or an incomplete descriptor.
    return found


def payload_size(header):
    if len(header) != HEADER.size:
        raise ValueError("short ADB header")
    command, _, _, length, _, magic = HEADER.unpack(header)
    if command ^ magic != 0xFFFFFFFF or length > MAX_PAYLOAD:
        raise ValueError("invalid ADB frame")
    return length


class Bulk:
    def __init__(self, fd):
        self.fd = fd
        self.buffer = ctypes.create_string_buffer(CHUNK)

    def transfer(self, endpoint, size, timeout, data=None):
        if data:
            ctypes.memmove(self.buffer, data, size)
        request = bytearray(BULK.pack(endpoint, size, timeout, ctypes.addressof(self.buffer)))
        n = fcntl.ioctl(self.fd, USBDEVFS_BULK, request, True)
        if n != size:
            raise OSError("short USB transfer")
        if data is None:
            return self.buffer[:n]

    def read(self, endpoint, size, timeout):
        return self.transfer(endpoint, size, timeout)

    def write(self, endpoint, data):
        self.transfer(endpoint, len(data), 5000, data)


def receive(stream, length):
    data = bytearray()
    while len(data) < length:
        block = stream.recv(length - len(data))
        if not block:
            raise EOFError
        data.extend(block)
    return bytes(data)


def to_device(stream, usb, phone):
    header = receive(stream, HEADER.size)
    size = payload_size(header)
    payload = receive(stream, size)
    usb.write(phone.outgoing, header)
    for offset in range(0, size, CHUNK):
        usb.write(phone.outgoing, payload[offset:offset + CHUNK])
    if size and size % phone.packet_size == 0:
        usb.write(phone.outgoing, b"")


def from_device(stream, usb, phone):
    try:
        header = usb.read(phone.incoming, HEADER.size, 1000)
    except OSError as exc:
        if exc.errno == errno.ETIMEDOUT:
            return  # A quiet device is still attached.
        raise
    size = payload_size(header)
    stream.sendall(header)
    while size:
        length = min(size, CHUNK)
        stream.sendall(usb.read(phone.incoming, length, 5000))
        size -= length


def pump(stream, fd, phone):
    done = threading.Event()

    def copy(transfer):
        usb = Bulk(fd)  # separate buffers for concurrent reads and writes
        try:
            while not done.is_set():
                transfer(stream, usb, phone)
        except (EOFError, OSError, ValueError):
            pass
        finally:
            done.set()
            try:
                stream.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    reader = threading.Thread(target=copy, args=(from_device,), daemon=True)
    reader.start()
    copy(to_device)
    reader.join()  # do not release the descriptor while a transfer is in flight


class Request(socketserver.BaseRequestHandler):
    def handle(self):
        stream = self.request
        try:
            stream.settimeout(4)
            command = b""
            while len(command) <= 37:
                b = receive(stream, 1)
                if b == b"\n":
                    break
                command += b
            else:
                return
            current = phones()
            if command == b"LIST":
                stream.sendall(json.dumps(sorted(current)).encode() + b"\n")
                return
            if not command.startswith(b"OPEN "):
                return
            key = command[5:].decode("ascii")
            phone = current.get(key)
            if phone is None:
                return
            fd = os.open(phone.path, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
            try:
                info = os.fstat(fd)
                if not stat.S_ISCHR(info.st_mode) or os.major(info.st_rdev) != 189:
                    return
                if phones().get(key) != phone:
                    return
                # EBUSY means someone else owns the interface. Never detach it.
                fcntl.ioctl(fd, USBDEVFS_CLAIMINTERFACE, struct.pack("@I", phone.interface))
                stream.settimeout(None)
                stream.sendall(b"OK\n")
                pump(stream, fd, phone)
            finally:
                os.close(fd)  # releases the claimed interface
        except (EOFError, OSError, ValueError) as exc:
            if isinstance(exc, OSError) and exc.errno in (errno.EACCES, errno.EPERM, errno.EBUSY):
                print("USB interface unavailable:", errno.errorcode[exc.errno], flush=True)


class Bridge(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    request_queue_size = 32


if __name__ == "__main__":
    os.umask(0o117)
    path = Path(SOCKET)
    if path.is_socket():
        path.unlink()
    with Bridge(SOCKET, Request) as server:
        os.chmod(SOCKET, 0o660)
        print("USB bridge ready", flush=True)
        server.serve_forever()
