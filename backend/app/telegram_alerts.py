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
        laptop = position.get("source") == "laptop"
        label = "Позиция ноутбука" if laptop else "Последний GPS-фикс"
        if laptop:
            accuracy = position["accuracy_m"]
            scale = f"{accuracy/1000:.1f} км" if accuracy >= 1000 else f"{accuracy:.0f} м"
            label += f" · точность ±{scale}"
        zoom = 12 if laptop and position["accuracy_m"] >= 1000 else 17
        digits = 2 if zoom == 12 else 5
        display_lat, display_lon = f"{lat:.{digits}f}", f"{lon:.{digits}f}"
        query = urlencode({"mlat": display_lat, "mlon": display_lon})
        url = f"https://www.openstreetmap.org/?{query}#map={zoom}/{display_lat}/{display_lon}"
        lines.extend(("", f"<b>{label}</b> · {display_lat}, {display_lon}",
                      escape(local_time(position.get("time")))))
        request["reply_markup"] = {"inline_keyboard": [[{"text": "📍 Открыть точку на карте", "url": url}]]}
    if action:
        lines.extend(("", action))
    request["text"] = "\n".join(lines)
    return request


class TelegramAlerts:
    def __init__(self, token: str, chat: str, max_attempts: int = 3):
        self._url = f"https://api.telegram.org/bot{token}/sendMessage"
        self._chat = chat
        self._queue = asyncio.Queue(maxsize=40)
        self._max_attempts = max(1, max_attempts)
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

    @staticmethod
    def _retry_delay(response, attempt):
        retry_after = response.headers.get("Retry-After") if response is not None else None
        if retry_after:
            try:
                return min(5.0, max(0.0, float(retry_after)))
            except ValueError:
                pass
        return min(2.0, 0.2 * (2 ** attempt))

    async def _deliver(self, client, message):
        payload = {"chat_id": self._chat, **message}
        for attempt in range(self._max_attempts):
            response = None
            try:
                response = await client.post(self._url, json=payload)
            except httpx.HTTPError:
                if attempt + 1 >= self._max_attempts:
                    self.last_result = "failed"
                    return
            else:
                if response.status_code == 429 or response.status_code >= 500:
                    if attempt + 1 >= self._max_attempts:
                        self.last_result = "failed"
                        return
                else:
                    try:
                        result = response.json()
                    except ValueError:
                        result = {}
                    self.last_result = "sent" if response.is_success and result.get("ok") is True else "failed"
                    return
            self.last_result = "retrying"
            await asyncio.sleep(self._retry_delay(response, attempt))

    async def run(self):
        async with httpx.AsyncClient(timeout=4, trust_env=False) as client:
            while True:
                message = await self._queue.get()
                try:
                    await self._deliver(client, message)
                finally:
                    self._queue.task_done()
