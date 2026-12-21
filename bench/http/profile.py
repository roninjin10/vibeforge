#!/usr/bin/env python3
"""Rate adapter for vibe/tune.mjs, run from the benchmark directory."""
import json
import os
from pathlib import Path
import subprocess
import sys
sys.dont_write_bytecode = True
from run import running, servers, routes
from verify import check

servers["profile"] = [str(Path(sys.argv[1]).resolve())]
rates = {}
with running("profile") as client:
    check()
    for route in routes:
        row = json.loads(subprocess.check_output([client, route, os.getenv("CONNECTIONS", "16"),
                         os.getenv("LENGTH", "2s")], timeout=120))
        rates[route] = row["rps"]
print(json.dumps(rates))
