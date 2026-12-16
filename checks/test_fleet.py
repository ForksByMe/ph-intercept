"""Run with python -m unittest discover -s checks."""
import asyncio
import json
from pathlib import Path
import re
import types
import unittest
from unittest.mock import AsyncMock, Mock, patch

from core import fleet as cluster


class ReaderTests(unittest.IsolatedAsyncioTestCase):
    def readers(self):
        # CI runs the reader tests before building the image, without installing httpx.
        httpx = types.SimpleNamespace(AsyncClient=object, Response=object)
        with patch.dict("sys.modules", httpx=httpx), patch.dict("os.environ", {}, clear=True):
            from core import pihole
            sources = [cluster.reader(n, f"https://{n}.example.org/api", "offline") for n in cluster.NODES]
        return pihole, sources

    async def poll(self, source, batches, *, p2=False):
        queue = asyncio.Queue()
        add = source.add_p2_ws_client if p2 else source.add_ws_client
        remove = source.remove_p2_ws_client if p2 else source.remove_ws_client
        reset = source.reset_p2_watermark if p2 else source.reset_watermark
        poll = source.query_p2_poller if p2 else source.query_poller
        auth = "_p2_ensure_auth" if p2 else "_pihole_ensure_auth"
        responses = [Mock(status_code=200, json=Mock(return_value={"queries": rows})) for rows in batches]
        client = types.SimpleNamespace(get=AsyncMock(side_effect=responses))
        ticks = [None] * len(batches) + [asyncio.CancelledError()]
        reset()
        add(queue)
        try:
            with patch.object(source, auth, return_value=True), patch.object(asyncio, "sleep", side_effect=ticks):
                with self.assertRaises(asyncio.CancelledError):
                    await poll(client)
        finally:
            remove(queue)
            reset()
        return [json.loads(queue.get_nowait()) for _ in range(queue.qsize())]

    async def test_only_fleet_sse_preserves_query_seconds_and_ignores_invalid_times(self):
        pihole, sources = self.readers()
        t = 1760000000
        old = {"time": t, "domain": "old.example"}
        new = {"time": t + 0.125, "domain": "new.example", "status": "CACHE"}
        blocked = {"time": t + 1, "domain": "blocked.example", "status": "GRAVITY"}
        invalid = [{}] + [{"time": value} for value in (None, "bad", False, float("nan"), float("inf"), t * 1000)]
        for name, source in zip(cluster.NODES, sources):
            payloads = await self.poll(source, [[old, *invalid], [blocked, *invalid, new, old], [blocked, new]])
            self.assertEqual(len(payloads), 1)
            self.assertEqual([(e["node"], e["source"], e["timestamp"]) for e in payloads[0]],
                             [(name, "blocked", t + 1), (name, "cache", t + 0.125)])
        for p2 in (False, True):
            payloads = await self.poll(pihole, [[old], [new]], p2=p2)
            self.assertEqual(payloads, [[{"domain": "new.example", "status": "allowed",
                                          "source": "cache", "client": ""}]])

    async def test_busy_batch_preserves_late_blocks_in_fleet_only(self):
        pihole, sources = self.readers()
        rows = [{"time": i, "id": i, "status": "CACHE"} for i in range(50, 20, -1)]
        rows.append({"time": 20, "id": 82, "status": "DENYLIST_CNAME"})
        batches = [[], rows]
        single = await self.poll(pihole, batches)
        self.assertEqual(len(single[0]), 20)
        live = await self.poll(sources[0], batches)
        self.assertEqual(len(live[0]), len(rows))
        last = live[0][-1]
        self.assertEqual((last["status"], last["queryId"], last["timestamp"]), ("blocked", 82, 20))
        self.assertNotIn("history", last)

    async def test_recent_blocks_share_live_privacy_and_do_not_move_watermark(self):
        _, sources = self.readers()
        source = sources[0]
        source._pihole_sid = ""
        source._pihole_last_q_time = 110
        source._IGNORE_DOMAINS_1 = [re.compile("skip")]
        source._IGNORE_CLIENTS_1 = [re.compile("ignored")]
        source.HIDE_CLIENT = True
        source.public_domain = lambda d: "redacted"
        rows = [{"time": i, "id": i, "domain": "private.example", "status": 1, "client": "phone"}
                for i in range(1, 25)]
        rows += [{"time": 26, "status": "DENYLIST_CNAME"}, {"time": 27, "status": "CACHE"},
                 {"time": 28, "status": "GRAVITY", "domain": "skip.example"},
                 {"time": 29, "status": "REGEX", "client": {"ip": "ignored", "name": "laptop"}},
                 {"time": "bad", "status": "GRAVITY"}]
        response = Mock(status_code=200, json=Mock(return_value={"queries": rows}))
        client = types.SimpleNamespace(get=AsyncMock(return_value=response))
        result = await source.get_fleet_history(client)
        self.assertEqual(client.get.call_args.kwargs["params"], {"upstream": "blocklist", "length": 50})
        self.assertEqual([e["timestamp"] for e in result], [26, *range(24, 5, -1)])
        self.assertNotIn("queryId", result[0])
        self.assertEqual(result[1]["queryId"], 24)
        for event in result:
            self.assertTrue(event["history"])
            self.assertEqual((event["domain"], event["client"], event["status"]), ("redacted", "", "blocked"))
        client.get.side_effect = TimeoutError
        self.assertEqual(await source.get_fleet_history(client), [])
        self.assertEqual(source._pihole_last_q_time, 110)

    async def test_source_modules_keep_independent_watermarks_and_tag_events(self):
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            fixture = Path(folder) / "provider.py"
            fixture.write_text("seen = []\nasync def _broadcast(events): seen.extend(events)\n")
            mock_core = types.SimpleNamespace(pihole=types.SimpleNamespace(__file__=str(fixture)))
            with patch.dict("sys.modules", core=mock_core):
                sources = {n: cluster.reader(n, "https://" + n, n) for n in cluster.NODES}
            for n, source in sources.items():
                await source._broadcast([{"domain": "example.org", "source": "cache"}])
                self.assertEqual(source.PIHOLE_BASE, "https://" + n)
                self.assertEqual(source.PIHOLE_PASSWORD, n)
            for n, source in sources.items():
                self.assertEqual(source.seen, [{"domain": "example.org", "source": "cache", "node": n}])


class FleetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        ns = types.SimpleNamespace
        self.readers = {}
        self.rows = {}
        for i, name in enumerate(cluster.NODES, 1):
            clients = set()
            self.rows[name] = dict(queries=100*i, blocked=11*i, gravity=i, blocking=i != 2)
            self.readers[name] = ns(_pihole_ws_clients=clients, reset_watermark=Mock(), _fleet_ready=asyncio.Event(),
                                    get_fleet_history=AsyncMock(return_value=[]),
                                    add_ws_client=clients.add, remove_ws_client=clients.discard,
                                    get_pihole_stats=AsyncMock(return_value=self.rows[name]))
        initial = ["/", "/api/2p/status", "/api/pihole/stats", "/api/pihole/events"]
        routes = [ns(path=path, endpoint=None) for path in initial]
        self.upstream = ns(app=ns(router=ns(routes=routes)), _http_client=object(),
                           _stats_payload=lambda row: row, _SSE_OPEN={1: set(), 2: set()},
                           _event_stream=lambda *args: args)
        fake = {
            "starlette.responses": ns(JSONResponse=lambda data, status_code: ns(data=data, status_code=status_code)),
            "starlette.routing": ns(Route=lambda path, endpoint, **kw: ns(path=path, endpoint=endpoint)),
        }
        with patch.dict("sys.modules", fake):
            cluster.register_views(self.upstream, self.readers)
        self.routes = {route.path: route.endpoint for route in routes}

    async def test_old_endpoints_removed_and_each_ship_only_reads_its_own_counters(self):
        self.assertNotIn("/api/pihole/stats", self.routes)
        self.assertNotIn("/api/pihole/events", self.routes)
        self.assertIn("/api/2p/status", self.routes)
        for name in cluster.NODES:
            response = await self.routes[f"/api/pihole/{name}/stats"](None)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.data, dict(node=name, **self.rows[name]))
        for source in self.readers.values():
            source.get_pihole_stats.assert_awaited_once_with(self.upstream._http_client)
        overview = await self.routes["/api/cluster"](None)
        self.assertEqual(overview.status_code, 200)
        self.assertEqual(overview.data, {"nodes": {n: dict(node=n, **self.rows[n]) for n in cluster.NODES}})

    async def test_offline_node_is_never_replaced_by_another_node(self):
        self.readers["rpi2"].get_pihole_stats.return_value = None
        self.assertEqual((await self.routes["/api/pihole/rpi2/stats"](None)).status_code, 503)
        self.assertEqual((await self.routes["/api/pihole/rpi1/stats"](None)).status_code, 200)
        overview = await self.routes["/api/cluster"](None)
        self.assertEqual(overview.status_code, 503)
        self.assertIsNone(overview.data["nodes"]["rpi2"])
        self.assertEqual(overview.data["nodes"]["rpi3"]["queries"], 300)

    async def test_slow_snapshot_never_blocks_live_and_is_private_to_each_new_subscriber(self):
        source = self.readers["rpi1"]
        started = asyncio.Event()
        release = asyncio.Event()

        async def fetch(client):
            started.set()
            await release.wait()
            return [{"history": True, "status": "blocked", "timestamp": 10}]

        source.get_fleet_history.side_effect = fetch
        _, add, remove, reset = await self.routes["/api/pihole/rpi1/events"](None)
        left, right, closed = (asyncio.Queue() for _ in range(3))
        for q in (left, right, closed):
            add(q)
            reset()
        source._fleet_ready.set()
        await asyncio.wait_for(started.wait(), 1)
        remove(closed)
        left.put_nowait("live")
        self.assertEqual(left.get_nowait(), "live")
        release.set()
        expected = [dict(node="rpi1", history=True, status="blocked", timestamp=10)]
        for q in (left, right):
            self.assertEqual(json.loads(await asyncio.wait_for(q.get(), 1)), expected)
        self.assertTrue(closed.empty())
        source.get_fleet_history.assert_awaited_once()
        remove(right)
        add(right)
        reset()
        self.assertEqual(json.loads(await asyncio.wait_for(right.get(), 1)), expected)
        self.assertEqual(source.get_fleet_history.await_count, 2)
        self.assertTrue(left.empty())
        remove(left)
        remove(right)

    async def test_independent_subscriptions_and_one_watermark_reset_per_active_source(self):
        self.assertEqual(set(self.upstream._SSE_OPEN), {1, 2, 3})
        for i, name in enumerate(cluster.NODES, 1):
            slot, add, remove, reset = await self.routes[f"/api/pihole/{name}/events"](None)
            self.assertEqual(slot, i)
            source = self.readers[name]
            first, second = object(), object()
            for queue in (first, second):
                add(queue)
                reset()
            source.reset_watermark.assert_called_once_with()
            self.assertEqual(source._pihole_ws_clients, {first, second})
            self.assertTrue(all(not r._pihole_ws_clients for r in self.readers.values() if r is not source))
            remove(first)
            remove(second)
            add(first)
            reset()
            self.assertEqual(source.reset_watermark.call_count, 2)
            remove(first)
