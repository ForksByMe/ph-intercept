"""Three independent, read-only Pi-hole feeds on a single dashboard."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import time

NODES = ("rpi1", "rpi2", "rpi3")


def reader(name, url, password):
    from core import pihole

    # Upstream stores SID, time watermark, queues and backoff as module globals.
    # Load the pinned provider once per source without starting extra servers.
    spec = importlib.util.spec_from_file_location("core." + name, pihole.__file__)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.PIHOLE_BASE = url
    module.PIHOLE_PASSWORD = password
    module._fleet_ready = asyncio.Event()
    broadcast = module._broadcast

    async def tagged(events):
        await broadcast([dict(event, node=name) for event in events])

    module._broadcast = tagged
    return module


def register_views(upstream, readers):
    from core.providers import _SharedStats
    from starlette.responses import JSONResponse
    from starlette.routing import Route

    # One cache per Pi-hole. A slow or offline server cannot stall the two other HUDs.
    caches = {name: _SharedStats(readers[name].get_pihole_stats, time.monotonic) for name in NODES}

    async def current(name):
        row = await caches[name].get(upstream._http_client)
        if not row or any(type(row.get(k)) is not int for k in ("queries", "blocked")):
            return None
        return {"node": name, **upstream._stats_payload(row)}

    async def cluster(_request):
        rows = await asyncio.gather(*(current(name) for name in NODES))
        return JSONResponse({"nodes": dict(zip(NODES, rows, strict=True))}, status_code=200 if all(rows) else 503)

    routes = upstream.app.router.routes
    routes[:] = [route for route in routes if route.path not in ("/api/pihole/stats", "/api/pihole/events")]
    routes.append(Route("/api/cluster", cluster))

    def attach(slot, name):
        source = readers[name]
        history = _SharedStats(source.get_fleet_history, time.monotonic)
        history.TTL = 0  # Share in-flight reads only. A reconnect needs a fresh snapshot.
        pending = {}
        # Upstream has two connection pools. Give the third ship its own bounded pool too.
        upstream._SSE_OPEN.setdefault(slot, set())

        async def stats(_request):
            row = await current(name)
            return JSONResponse(row or {"node": name}, status_code=200 if row else 503)

        async def seed(queue):
            # Wait for the first live watermark, never the other way round.
            await source._fleet_ready.wait()
            rows = await history.get(upstream._http_client)
            if rows and queue in source._pihole_ws_clients and not queue.full():
                queue.put_nowait(json.dumps([dict(event, node=name) for event in rows]))

        def add(queue):
            source.add_ws_client(queue)
            pending[queue] = asyncio.create_task(seed(queue))

        def remove(queue):
            source.remove_ws_client(queue)
            task = pending.pop(queue, None)
            if task is not None:
                task.cancel()

        async def events(_request):
            def reset_first():
                # _event_stream adds this queue just before calling reset.
                if len(source._pihole_ws_clients) == 1:
                    source.reset_watermark()

            return upstream._event_stream(slot, add, remove, reset_first)

        routes.append(Route(f"/api/pihole/{name}/stats", stats, name=f"{name}_stats"))
        routes.append(Route(f"/api/pihole/{name}/events", events, name=f"{name}_events"))

    for slot, name in enumerate(NODES, start=1):
        attach(slot, name)


def configure(upstream):
    """Enable fleet mode only on an explicit read-only Pi-hole deployment."""
    if (not upstream.READ_ONLY or not upstream._VERIFY_SSL or upstream.TWO_PLAYER_LOCAL_CONFIGURED
            or upstream.PROVIDER != "pihole" or upstream.SIDE1.style != "legacy"):
        raise RuntimeError("PH_FLEET requires one legacy, read-only Pi-hole configuration with TLS verification")
    urls = json.loads(os.environ["PIHOLE_SOURCES"])
    passwords = json.loads(Path("/run/secrets/pihole-apps").read_text())
    if (set(urls) != set(NODES) or set(passwords) != set(NODES)
            or len(set(urls.values())) != len(NODES)
            or not all(urls[n].startswith("https://") and urls[n].endswith("/api")
                       and isinstance(passwords[n], str) and passwords[n] for n in NODES)):
        raise RuntimeError("Expected three different HTTPS Pi-hole sources")
    readers = {name: reader(name, urls[name], passwords[name]) for name in NODES}

    async def poll(client):
        async with asyncio.TaskGroup() as tasks:
            for source in readers.values():
                tasks.create_task(source.query_poller(client))

    async def logout(client):
        await asyncio.gather(*(source.drop_session(client) for source in readers.values()))

    register_views(upstream, readers)
    return poll, logout
