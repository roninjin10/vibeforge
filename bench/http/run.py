"""Run from the prepared benchmark directory. Only one server runs at a time."""
import json
import os
from contextlib import contextmanager
from pathlib import Path
import socket
import subprocess
import sys
import time

servers = {
    "irforge": ["./irforge-server"],
    "bun-ts": [os.environ["X64_BUN"], "ts/app.ts"],
    "rust": ["./axum/target/x86_64-apple-darwin/release/server"],
    "node-ts": ["tools/node_modules/node-darwin-x64/bin/node", "ts/node.ts"],
    "bun-aot": ["./bun-server"],
    "go": ["./go-server"],
}
routes = ["root", "post", "id", "encode", "decode", "upload"]


def listening(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.3):
            return True
    except OSError:
        return False


@contextmanager
def running(name, port=3000):
    if listening(port):
        raise RuntimeError(f"port {port} already occupied")
    env = dict(PATH=os.environ["PATH"], NODE_ENV="production", GOMAXPROCS="1",
               SERVER_PORT=str(port), SERVER_HOST="127.0.0.1", TOKIO_WORKER_THREADS="1")
    with open(name + ".log", "ab") as log:
        proc = subprocess.Popen(servers[name], stdout=log, stderr=log, env=env)
        try:
            limit = time.monotonic() + 90
            while not listening(port):
                if proc.poll() is not None or time.monotonic() > limit:
                    raise RuntimeError("startup failed, see " + name + ".log")
                time.sleep(0.025)
            client = "./load" if port == 3000 else "./load-alt"
            subprocess.run([client, "check"], check=True, timeout=30)
            yield client
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def measure(client, name, turn, route):
    raw = subprocess.check_output(
        [client, route, os.getenv("CONNECTIONS", "16"), os.getenv("LENGTH", "2s")],
        timeout=120)
    result = dict(json.loads(raw), server=name, round=turn)
    print(json.dumps(result), flush=True)


def paired(aot):
    # Keep both processes warm. Only one receives traffic at any instant.
    source = Path("ts/app.ts").read_text()
    if source.count("port: 3000") != 1:
        raise ValueError("unexpected Hono server configuration")
    Path("ts/alt.ts").write_text(source.replace("port: 3000", "port: 3001"))
    control = "bun-aot" if aot else "bun-ts"
    if aot:
        subprocess.run([os.environ["X64_BUN"], "compile", "--no-script", "./ts/alt.ts",
                        "--outfile", "./alt-server"], stdout=sys.stderr, check=True)
        servers[control] = ["./alt-server"]
    else:
        servers[control] = [os.environ["X64_BUN"], "ts/alt.ts"]
    with running("irforge") as a, running(control, 3001) as b:
        for turn in range(int(os.getenv("ROUNDS", "6"))):
            for route in ["encode", "decode"]:
                pair = [(a, "irforge"), (b, control)]
                if turn % 2:
                    pair.reverse()
                for client, name in pair:
                    measure(client, name, turn, route)


if __name__ == "__main__":
    if sys.argv[1:] in (["--pair"], ["--pair-aot"]):
        paired(sys.argv[1] == "--pair-aot")
        sys.exit()
    names = sys.argv[1:] or list(servers)
    for turn in range(int(os.getenv("ROUNDS", "3"))):
        order = names[turn * 2 % len(names):] + names[:turn * 2 % len(names)]
        work = routes[turn * 2 % len(routes):] + routes[:turn * 2 % len(routes)]
        for name in order:
            print(name, turn, file=sys.stderr, flush=True)
            with running(name) as client:
                if not os.getenv("CHECK"):
                    for route in work:
                        measure(client, name, turn, route)
