# Contributing to KoichuGuard

KoichuGuard combines a local Python station, a browser interface, and ESP32-C3 firmware. Keep changes small enough to review and preserve the distinction between simulated data and measurements from physical hardware.

## Before changing code

1. Read [the engineering notes](docs/ENGINEERING.md) and the relevant section of [the test log](docs/TEST_LOG.md).
2. Identify whether the change affects backend validation, device telemetry, browser state, or hardware behavior.
3. Add or update a regression test for behavior that can be tested in software.
4. Do not describe a simulated or mocked result as a field measurement.

## Development setup

Requirements:

- Python 3.12
- Node.js 24
- Git

On Windows, the project setup script creates the Python environment and installs frontend dependencies:

```powershell
.\scripts\setup.ps1
```

For a manual setup:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm --prefix frontend ci
```

## Run checks

From the repository root:

```powershell
.\.venv\Scripts\python.exe -m pytest backend\tests -q
node --test frontend/tests/operations.test.mjs
npm --prefix frontend run build
```

The same commands are used by the GitHub Actions workflow. A successful software test run does not establish that a sensor, GPS receiver, camera, power supply, or radio link works on physical hardware.

## Pull request expectations

- Explain the user-visible or engineering reason for the change.
- List the tests actually run and their results.
- Include hardware model, firmware version, and test conditions for physical measurements.
- Keep credentials, local configuration, databases, and captured location data out of commits.
- Update documentation when commands, telemetry fields, thresholds, or operator steps change.
- Avoid unrelated formatting churn and generated build output.

## Reporting a problem

Include the operating system, Python and Node versions, the exact command, the relevant error message, and whether the issue reproduces with simulation or physical hardware. Remove bot tokens, Wi-Fi passwords, personal coordinates, and other private values before sharing logs.
