"""Optional best-effort notifications outside the local monitoring loop."""

import asyncio
import os
import re

import httpx


class TelegramAlerts:
    def __init__(self, token: str, chat: str):
        self._url = f"https://api.telegram.org/bot{token}/sendMessage"
        self._chat = chat
        self._queue = asyncio.Queue(maxsize=40)
        self.last_result = "waiting"

    @classmethod
    def configured(cls):
        token = os.getenv("KOICHUGUARD_TELEGRAM_BOT_TOKEN", "")
        chat = os.getenv("KOICHUGUARD_TELEGRAM_CHAT_ID", "")
        if os.getenv("KOICHUGUARD_TELEGRAM_ENABLED") != "1":
            return None
        if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token) or not re.fullmatch(r"-?\d+", chat):
            return None
        return cls(token, chat)

    def enqueue(self, event):
        if event["source"] not in {"wifi", "serial"} or event["evidence"].get("demo"):
            return
        evidence = event["evidence"]
        lines = ["KoichuGuard", f"Событие: {event['type']}", event["reason"],
                 f"Время UTC: {event['time']}", f"Тег: {evidence.get('device_id') or '—'}"]
        position = evidence.get("position")
        if position and "lat" in position:
            lines.append(f"Последний принятый фикс: {position['lat']:.5f}, {position['lon']:.5f}")
            lines.append(f"Время фикса UTC: {position['time']}")
        try:
            self._queue.put_nowait("\n".join(lines))
        except asyncio.QueueFull:
            self.last_result = "queue_full"

    async def run(self):
        async with httpx.AsyncClient(timeout=4, trust_env=False) as client:
            while True:
                message = await self._queue.get()
                try:
                    response = await client.post(self._url, json={"chat_id": self._chat, "text": message})
                    self.last_result = "sent" if response.is_success and response.json().get("ok") else "failed"
                except (httpx.HTTPError, ValueError):
                    self.last_result = "failed"
                finally:
                    self._queue.task_done()
