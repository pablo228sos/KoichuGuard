import asyncio
import json

import httpx

from backend.app import telegram_alerts


def test_telegram_opt_in_and_only_physical_events(monkeypatch):
    monkeypatch.setenv("KOICHUGUARD_TELEGRAM_BOT_TOKEN", "1234:fixture")
    monkeypatch.setenv("KOICHUGUARD_TELEGRAM_CHAT_ID", "-123")
    monkeypatch.delenv("KOICHUGUARD_TELEGRAM_ENABLED", raising=False)
    assert telegram_alerts.TelegramAlerts.configured() is None
    monkeypatch.setenv("KOICHUGUARD_TELEGRAM_ENABLED", "1")
    sent = []
    client = httpx.AsyncClient

    def fake_api(request):
        sent.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={"ok": True})

    monkeypatch.setattr(telegram_alerts.httpx, "AsyncClient",
                        lambda **options: client(transport=httpx.MockTransport(fake_api), **options))

    async def run():
        notifier = telegram_alerts.TelegramAlerts.configured()
        event = {"source": "wifi", "type": "boundary", "reason": "За зоной <80 м>", "time": "2026-11-27T10:00:00+00:00",
                 "evidence": {"device_id": "TAG-01", "position": {"lat": 42.001, "lon": 74.123, "time": "2026-11-27T10:00:00+00:00"}}}
        notifier.enqueue({**event, "source": "simulation"})
        notifier.enqueue({**event, "source": "camera"})
        notifier.enqueue(event)
        task = asyncio.create_task(notifier.run())
        await asyncio.wait_for(notifier._queue.join(), timeout=2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert notifier.last_result == "sent"

    asyncio.run(run())
    assert len(sent) == 1 and sent[0][0].endswith("/sendMessage")
    assert sent[0][1]["chat_id"] == "-123"
    assert "TAG-01" in sent[0][1]["text"] and "42.00100, 74.12300" in sent[0][1]["text"]
    assert sent[0][1]["parse_mode"] == "HTML"
    assert "&lt;80 м&gt;" in sent[0][1]["text"] and "16:00:00 (Бишкек)" in sent[0][1]["text"]
    assert sent[0][1]["reply_markup"]["inline_keyboard"][0][0]["url"].startswith("https://www.openstreetmap.org/")


def test_unknown_position_creates_no_map_link():
    message = telegram_alerts.alert_message({
        "type": "offline", "source": "serial", "reason": "Нет пакетов",
        "time": "2026-11-27T10:00:00+00:00", "evidence": {},
    })
    assert "Проверьте питание" in message["text"]
    assert "reply_markup" not in message


def test_laptop_location_is_labelled_and_rounded_on_map():
    message = telegram_alerts.alert_message({
        "type": "activity", "source": "wifi", "reason": "Движение",
        "time": "2026-11-29T10:00:00+00:00", "evidence": {"position": {
            "lat": 42.85123, "lon": 74.61123, "time": "2026-11-29T10:00:00+00:00",
            "accuracy_m": 10000, "source": "laptop",
        }},
    })
    assert "Позиция ноутбука · точность ±10.0 км" in message["text"]
    button = message["reply_markup"]["inline_keyboard"][0][0]
    assert "mlat=42.85&mlon=74.61" in button["url"]


def test_telegram_retries_transient_server_error(monkeypatch):
    attempts = []

    def fake_api(request):
        attempts.append(request)
        if len(attempts) == 1:
            return httpx.Response(503)
        return httpx.Response(200, json={"ok": True})

    async def run():
        notifier = telegram_alerts.TelegramAlerts("1234:fixture", "-123", max_attempts=3)
        notifier._retry_delay = lambda response, attempt: 0
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake_api)) as client:
            await notifier._deliver(client, {"text": "test"})
        assert notifier.last_result == "sent"

    asyncio.run(run())
    assert len(attempts) == 2


def test_telegram_retries_rate_limit_then_succeeds():
    attempts = []

    def fake_api(request):
        attempts.append(request)
        if len(attempts) == 1:
            return httpx.Response(429, headers={"Retry-After": "0"}, json={"ok": False})
        return httpx.Response(200, json={"ok": True})

    async def run():
        notifier = telegram_alerts.TelegramAlerts("1234:fixture", "-123", max_attempts=3)
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake_api)) as client:
            await notifier._deliver(client, {"text": "test"})
        assert notifier.last_result == "sent"

    asyncio.run(run())
    assert len(attempts) == 2


def test_telegram_does_not_retry_permanent_client_error():
    attempts = []

    def fake_api(request):
        attempts.append(request)
        return httpx.Response(400, json={"ok": False, "description": "Bad Request"})

    async def run():
        notifier = telegram_alerts.TelegramAlerts("1234:fixture", "-123", max_attempts=3)
        async with httpx.AsyncClient(transport=httpx.MockTransport(fake_api)) as client:
            await notifier._deliver(client, {"text": "test"})
        assert notifier.last_result == "failed"

    asyncio.run(run())
    assert len(attempts) == 1
