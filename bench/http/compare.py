"""Run in build/http with two verified IRForge executables on ports 3000 and 3001."""
import os
from run import servers, running, routes, measure

servers["full"] = ["./full"]
servers["control"] = ["./control"]
with running("full") as a, running("control", 3001) as b:
    for i in range(int(os.getenv("ROUNDS", "6"))):
        for route in routes[i % len(routes):] + routes[:i % len(routes)]:
            pair = [(a, "full"), (b, "control")]
            for client, name in (pair[::-1] if i % 2 else pair):
                measure(client, name, i, route)
