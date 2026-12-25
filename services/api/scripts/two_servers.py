"""Two api processes behind one port, for contracts that must hold on many servers.

Each new connection goes to the other process than the last one did, so a test
that opens a connection per request finds anything one of them keeps to itself.
"""

from __future__ import annotations

import itertools
import selectors
import socket
import socketserver
import subprocess
import threading
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import IO

from bench_http import _unused_port, _wait_until_ready


@contextmanager
def two_servers(
    binary: str | Path, environment: Mapping[str, str], logs: IO[bytes]
) -> Iterator[int]:
    ports = [_unused_port(), _unused_port()]
    processes: list[subprocess.Popen[bytes]] = []
    try:
        for port in ports:
            processes.append(
                subprocess.Popen(
                    [binary],
                    env={**environment, "PORT": str(port)},
                    stdout=logs,
                    stderr=logs,
                )
            )
        for port, process in zip(ports, processes, strict=True):
            _wait_until_ready(port, process)
        with _balancer(ports) as port:
            yield port
    finally:
        for process in processes:
            process.terminate()
        for process in processes:
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


@contextmanager
def _balancer(ports: list[int]) -> Iterator[int]:
    turns = itertools.cycle(ports)

    class Connection(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            with socket.create_connection(("127.0.0.1", next(turns))) as upstream:
                _relay(self.request, upstream)

    class Balancer(socketserver.ThreadingTCPServer):
        daemon_threads = True
        block_on_close = False
        request_queue_size = 64

    with Balancer(("127.0.0.1", 0), Connection) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield server.server_address[1]
        finally:
            server.shutdown()


def _relay(client: socket.socket, upstream: socket.socket) -> None:
    """Copies both ways until either side is done."""
    other = {client: upstream, upstream: client}
    with selectors.DefaultSelector() as ready:
        for sock in other:
            ready.register(sock, selectors.EVENT_READ)
        while True:
            for key, _ in ready.select():
                source = key.fileobj
                assert isinstance(source, socket.socket)
                try:
                    data = source.recv(65536)
                    if not data:
                        return
                    other[source].sendall(data)
                except OSError:
                    return
