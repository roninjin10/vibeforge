#!/usr/bin/env python3
"""Run the upstream checks and extra boundary cases against either executable."""
import concurrent.futures
import http.client
import json
import os
from pathlib import Path
import sys

sys.dont_write_bytecode = True
from run import running, servers


def request(method, path, status, body=None, expected=None):
    c = http.client.HTTPConnection("127.0.0.1", 3000, timeout=15)
    try:
        c.request(method, path, body, {"Content-Type": "application/json"})
        response = c.getresponse()
        data = response.read()
        if response.status != status:
            raise ValueError((method, path, status, response.status))
        if expected is not None:
            if response.getheader("Content-Type") != "application/json" or json.loads(data) != expected:
                raise ValueError((method, path, response.getheader("Content-Type"), data[:100]))
    finally:
        c.close()


def check():
    request("HEAD", "/user/12345678", 200)
    request("GET", "/user/00000000?q=1", 200, expected={"id": "00000000"})
    request("GET", "/user/12345678/", 404)
    request("GET", "/serialization?seed=%61bcdefgh", 200, expected=[{"seed": "abcdefgh"}] * 100)
    request("GET", "/serialization?seed=abcdefgh&seed=abcdefgh", 400)
    request("GET", "/serialization?seed=abcdefg%22", 400)
    path = "/deserialization"
    for x, value in [('1e2', 100), ('1.0', 1), ('0,"id":5', 5),
                     ('0,"\\u0069d":7', 7), ('1000000', 1000000)]:
        body = '{"items":[' + ','.join(['{"id":' + x + '}'] * 100) + ']}'
        request("POST", path, 200, body, {"count": 100, "checksum": 100 * value})
    for value in [-1, 1.1, 1000001, None, False, "7"]:
        request("POST", path, 400, json.dumps({"items": [{"id": value}] * 100}))
    for data in [b"", b'{', Path("deserialization.json").read_bytes() + b"0"]:
        request("POST", path, 400, data)

    def large(k):
        extra = ("a" * 1700) if k % 2 == 0 else ("a" * 1700 + "\n")
        data = json.dumps({"items": [{"id": k, "extra": extra}] * 100}).encode()
        request("POST", path, 200, data, {"count": 100, "checksum": 100 * k})
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(large, range(12)))


if __name__ == "__main__":
    servers["verify"] = [str(Path(sys.argv[1]).resolve())]
    if Path.cwd().name == "ts":
        os.chdir("..")
    with running("verify"):
        check()
