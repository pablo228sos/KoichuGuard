"""Share a running KoichuGuard station with a paired browser on the same Wi-Fi."""

import argparse
import asyncio
import ipaddress
import secrets

import httpx
import uvicorn
from starlette.applications import Starlette
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.requests import Request
from starlette.responses import PlainTextResponse, RedirectResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException


def phone_station(address: str, port: int, station_port: int, pairing: str) -> Starlette:
    origin = f"http://{address}:{port}"
    upstream = f"http://127.0.0.1:{station_port}"
    cookie = "koichu_phone"

    async def pair(request: Request):
        if not secrets.compare_digest(request.path_params["code"].encode(), pairing.encode()):
            return PlainTextResponse("Ссылка для телефона недействительна.", 404)
        response = RedirectResponse("/", status_code=303)
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        response.set_cookie(cookie, pairing, httponly=True, samesite="strict")
        return response

    async def page(request: Request):
        if not secrets.compare_digest(request.cookies.get(cookie, "").encode(), pairing.encode()):
            return PlainTextResponse("Откройте ссылку для телефона, выданную на ноутбуке.", 403)
        if request.method not in {"GET", "HEAD"} and request.headers.get("origin") != origin:
            return PlainTextResponse("Откройте Mission Control с локальной ссылки.", 403)
        headers = {key: request.headers[key] for key in ("content-type",) if key in request.headers}
        target = upstream + request.scope["raw_path"].decode("ascii")
        try:
            async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
                reply = await client.request(
                    request.method, target, params=request.query_params.multi_items(),
                    headers=headers, content=await request.body(),
                )
        except httpx.HTTPError:
            return PlainTextResponse("Станция на ноутбуке недоступна.", 502)
        forwarded = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
        for header in ("content-type", "content-disposition"):
            if header in reply.headers:
                forwarded[header] = reply.headers[header]
        return Response(reply.content, reply.status_code, headers=forwarded)

    async def telemetry(socket: WebSocket):
        correct_cookie = secrets.compare_digest(socket.cookies.get(cookie, "").encode(), pairing.encode())
        if not correct_cookie or socket.headers.get("origin") != origin:
            await socket.close(code=1008)
            return
        await socket.accept()

        async def watch_disconnect():
            while (await socket.receive())["type"] != "websocket.disconnect":
                pass

        async def forward_updates(device_socket):
            async for state in device_socket:
                await socket.send_text(state)

        try:
            async with connect(f"ws://127.0.0.1:{station_port}/ws", proxy=None) as device:
                tasks = [asyncio.create_task(watch_disconnect()), asyncio.create_task(forward_updates(device))]
                try:
                    done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    for task in done:
                        task.result()
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
        except (OSError, RuntimeError, WebSocketException, WebSocketDisconnect):
            pass

    app = Starlette(routes=[
        Route("/phone/{code}", pair),
        WebSocketRoute("/ws", telemetry),
        Route("/{path:path}", page, methods=["GET", "POST", "PUT", "DELETE", "PATCH"]),
    ])
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[address])
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--address", type=ipaddress.IPv4Address, required=True)
    parser.add_argument("--port", type=int, default=8775)
    parser.add_argument("--station-port", type=int, default=8000)
    args = parser.parse_args()
    if not args.address.is_private or args.address.is_unspecified or args.address.is_multicast:
        parser.error("Use the laptop's private IPv4 address.")
    pairing = secrets.token_urlsafe(16)
    address = str(args.address)
    print(f"Ссылка для телефона: http://{address}:{args.port}/phone/{pairing}", flush=True)
    uvicorn.run(phone_station(address, args.port, args.station_port, pairing),
                host=address, port=args.port, access_log=False)


if __name__ == "__main__":
    main()
