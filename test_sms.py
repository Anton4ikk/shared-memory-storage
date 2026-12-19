import asyncio
import base64
import socket
import tempfile
import unittest
from pathlib import Path

import httpx
import uvicorn
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from sms import Store, make_app

WRITER = "writer-test-5ce8014a99e84244b656be347ae8"
READER = "reader-test-3bf6882d115e46a8831ba82b330d"
ORIGINAL = bytes([0, 3, 240, 1, 200, 15])


class PersistenceTest(unittest.TestCase):
    def test_persistence(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "sms.sqlite3")
            store = Store(path)
            doc = store.put("binary.dat", "application/octet-stream", ORIGINAL, "test original")
            store.db.close()
            reopened = Store(path)
            try:
                self.assertEqual(reopened.search("test original", 10)[0]["id"], doc["id"])
                self.assertEqual(base64.b64decode(reopened.get(doc["id"])["data_base64"]), ORIGINAL)
            finally:
                reopened.db.close()


class RemoteTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.socket = socket.socket()
        self.socket.bind(("127.0.0.1", 0))
        self.url = f"http://127.0.0.1:{self.socket.getsockname()[1]}/mcp"
        self.server = uvicorn.Server(uvicorn.Config(
            make_app(":memory:", WRITER, READER), log_level="critical", lifespan="on", access_log=False,
        ))
        self.task = asyncio.create_task(self.server.serve(sockets=[self.socket]))
        self.addAsyncCleanup(self.stop_server)
        for _ in range(300):
            if self.server.started:
                return
            if self.task.done():
                self.task.result()
            await asyncio.sleep(.01)
        raise RuntimeError("Server did not start")

    async def stop_server(self):
        self.server.should_exit = True
        await asyncio.wait_for(self.task, 5)
        self.socket.close()

    async def test_authorization_and_cross_agent_roundtrip(self):
        async with httpx.AsyncClient(trust_env=False) as http:
            absent = await http.post(self.url, json={"jsonrpc": "2.0", "id": 0, "method": "tools/list"})
            self.assertEqual(absent.status_code, 401)
            invalid = await http.post(self.url, headers={"Authorization": "Bearer invalid"}, json={})
            self.assertEqual(invalid.status_code, 401)
            origin = await http.post(self.url, headers={
                "Authorization": f"Bearer {WRITER}", "Origin": "https://not-allowed.example"
            }, json={})
            self.assertEqual(origin.status_code, 403)

        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {WRITER}"}, trust_env=False) as http:
            async with streamable_http_client(self.url, http_client=http) as (rx, tx, _):
                async with ClientSession(rx, tx) as writer:
                    await writer.initialize()
                    self.assertEqual({tool.name for tool in (await writer.list_tools()).tools}, {"put", "search", "get"})
                    saved = await writer.call_tool("put", {
                        "name": "artifact.bin",
                        "data_base64": base64.b64encode(ORIGINAL).decode("ascii"),
                        "index_text": "The release checklist uses purple markers.",
                    })
                    self.assertFalse(saved.isError, saved)
                    doc_id = saved.structuredContent["id"]
                    invalid = await writer.call_tool("put", {"name": "bad.bin", "data_base64": "@@"})
                    self.assertTrue(invalid.isError, invalid)
                    note = await writer.call_tool("put", {"name": "note.md", "text": "Привет мир"})
                    self.assertFalse(note.isError, note)

        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {READER}"}, trust_env=False) as http:
            async with streamable_http_client(self.url, http_client=http) as (rx, tx, _):
                async with ClientSession(rx, tx) as reader:
                    await reader.initialize()
                    found = await reader.call_tool("search", {"query": "purple checklist"})
                    self.assertFalse(found.isError, found)
                    self.assertEqual([x["id"] for x in found.structuredContent["items"]], [doc_id])
                    cyr = await reader.call_tool("search", {"query": "привет"})
                    self.assertEqual(len(cyr.structuredContent["items"]), 1)
                    got = await reader.call_tool("get", {"id": doc_id})
                    self.assertFalse(got.isError, got)
                    self.assertEqual(base64.b64decode(got.structuredContent["data_base64"]), ORIGINAL)
                    forbidden = await reader.call_tool("put", {"name": "not-allowed", "text": "no"})
                    self.assertTrue(forbidden.isError, forbidden)
                    absent = await reader.call_tool("get", {"id": "0" * 32})
                    self.assertTrue(absent.isError, absent)


if __name__ == "__main__":
    unittest.main()
