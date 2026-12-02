# Operator runbook

This document covers routine use of the local station. It does not replace the hardware checklist or establish that a device has passed field validation.

## Start the station

On Windows, open PowerShell in the project directory:

```powershell
.\scripts\setup.ps1
.\scripts\run.ps1
```

Open <http://127.0.0.1:8000> on the same computer. The station binds to loopback by default; use the dedicated phone-station workflow in the README when a second device is needed.

## Check the tag before relying on a position

1. Open **Диагностика**.
2. Confirm that the selected transport is the intended one (USB or Wi-Fi).
3. Check that telemetry packets continue to arrive and that the IMU is marked valid.
4. For GPS, check that valid NMEA sentences are received and that a current fix has acceptable HDOP.
5. Treat stale, poor-quality, or missing fixes as unavailable for geofence decisions.

A visible last-known coordinate is not necessarily a current location.

## Interpret station status

- **Live** means recent telemetry is arriving.
- **Stale** means the data or position is no longer fresh enough for the relevant operation.
- **Offline** means the station watchdog has declared the tag connection lost.
- **Recovered** records that a new packet arrived after a loss event.
- **Simulation** is a demonstration path; it must not be described as a physical tag measurement.

## Review an event

Open the event from the journal and inspect its reason, source, timestamp, and available evidence. Check whether its source is Wi-Fi, USB, camera, or simulation before drawing conclusions. Camera and simulated events have different evidence from physical tag telemetry.

## Stop safely

Stop the station with Ctrl+C in the PowerShell window. Do not unplug a device while firmware is being uploaded. If the station is restarted after a configuration change, re-check the selected source and telemetry freshness.

## If something looks wrong

- No packets: confirm the selected transport and the tag's current network address or serial port.
- GPS has no fix: verify the receiver's diagnostics and test with a clear view of the sky; do not infer a position from stale coordinates.
- IMU unavailable: stop relying on movement alerts until diagnostics show valid samples again.
- Repeated resets: record the power source and hardware setup, then inspect the hardware checklist.
- Telegram not sending: confirm that the integration is intentionally enabled and that the local environment contains the correct bot and chat configuration. Never paste tokens into an issue or commit.

For reproducible checks, see [TEST_LOG.md](TEST_LOG.md) and [FIELD_TRIAL_TEMPLATE.md](FIELD_TRIAL_TEMPLATE.md).
