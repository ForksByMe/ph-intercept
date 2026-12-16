"""Run with python -m unittest discover -s checks."""
from pathlib import Path
import types
import unittest
from unittest.mock import AsyncMock, Mock, patch

from core import fleet as cluster


class ReaderTests(unittest.IsolatedAsyncioTestCase):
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
            self.readers[name] = ns(_pihole_ws_clients=clients, reset_watermark=Mock(),
                                    add_ws_client=clients.add, remove_ws_client=clients.discard,
                                    get_pihole_stats=AsyncMock(return_value=self.rows[name]))
        initial = ["/", "/api/2p/status", "/api/pihole/stats", "/api/pihole/events"]
        routes = [ns(path=path, endpoint=None) for path in initial]
        self.upstream = ns(app=ns(router=ns(routes=routes)), _http_client=object(),
                           _stats_payload=lambda row: row, _SSE_OPEN={1: set(), 2: set()},
                           _event_stream=lambda *args: args)
        fake = {
            "core.providers": ns(_SharedStats=lambda fetch, clock: ns(get=fetch)),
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
