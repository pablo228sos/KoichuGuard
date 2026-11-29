"""Optional best-effort notifications outside the local monitoring loop."""

import asyncio
import os
import re
from datetime import datetime, timedelta, timezone
from html import escape
from urllib.parse import urlencode

import httpx

LOCAL_TIME = timezone(timedelta(hours=6))
ALERTS = {
    "boundary": ("🚨 Ошейник вышел за границу", "Откройте карту и проверьте последнее положение."),
    "return": ("✅ Ошейник вернулся в зону", None),
    "activity": ("⚠️ Резкое движение", "Проверьте животное и крепление ошейника."),
    "inactivity": ("⏳ Длительная неподвижность", "Проверьте животное и крепление ошейника."),
    "motion_recovered": ("✅ Движение возобновилось", None),
    "offline": ("🔴 Связь с ошейником потеряна", "Проверьте питание ошейника и связь со станцией."),
    "recovered": ("🟢 Связь с ошейником восстановлена", None),
}


def local_time(value):
    try:
        return datetime.fromisoformat(value).astimezone(LOCAL_TIME).strftime("%d.%m.%Y · %H:%M:%S (Бишкек)")
    except (TypeError, ValueError):
        return str(value or "—")


def alert_message(event):
    title, action = ALERTS.get(event["type"], ("🔔 Событие KoichuGuard", None))
    evidence = event["evidence"]
    source = {"wifi": "Wi-Fi", "serial": "USB"}[event["source"]]
    lines = [f"<b>{title}</b>", "", escape(event["reason"]),
             f"<b>Метка</b> · {escape(str(evidence.get('device_id') or '—'))} · {source}",
             f"<b>Время</b> · {escape(local_time(event['time']))}"]
    request = {"parse_mode": "HTML", "link_preview_options": {"is_disabled": True}}
    position = evidence.get("position")
    if position and "lat" in position:
        lat, lon = position["lat"], position["lon"]
        query = urlencode({"mlat": lat, "mlon": lon})
        url = f"https://www.openstreetmap.org/?{query}#map=17/{lat}/{lon}"
        lines.extend(("", f"<b>Последний GPS-фикс</b> · {lat:.5f}, {lon:.5f}",
                      escape(local_time(position.get("time")))))
        request["reply_markup"] = {"inline_keyboard": [[{"text": "📍 Открыть точку на карте", "url": url}]]}
    if action:
        lines.extend(("", action))
    request["text"] = "\n".join(lines)
    return request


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
        try:
            self._queue.put_nowait(alert_message(event))
        except asyncio.QueueFull:
            self.last_result = "queue_full"

    async def run(self):
        async with httpx.AsyncClient(timeout=4, trust_env=False) as client:
            while True:
                message = await self._queue.get()
                try:
                    response = await client.post(self._url, json={"chat_id": self._chat, **message})
                    self.last_result = "sent" if response.is_success and response.json().get("ok") else "failed"
                except (httpx.HTTPError, ValueError):
                    self.last_result = "failed"
                finally:
                    self._queue.task_done()
