# KoichuGuard field-trial record

Use one copy of this template per test session. Record observed results only; do not fill missing measurements with estimates.

## Session

- Date and local time:
- Operator:
- Firmware commit / version:
- Station commit / version:
- ESP32 board:
- GPS module:
- IMU identifier:
- Power source:
- Weather and sky visibility:
- Test location description (avoid publishing exact private coordinates):

## Setup checks

| Check | Expected observation | Actual result | Pass / fail / not tested |
|---|---|---|---|
| Board starts | Boot completes without repeated resets | | |
| IMU | Address and identity detected; values change consistently when the stationary test fixture is tilted | | |
| OLED | Display initializes and remains readable | | |
| GPS UART | Byte and valid NMEA counters increase | | |
| GNSS fix | Valid coordinates, current fix age, and reported HDOP | | |
| Wi-Fi | Station receives new packets from the tag | | |
| USB | Station receives newline-delimited telemetry | | |

## Measurement plan

For each measurement, record the method, number of samples, observed range, and any interruptions.

| Measurement | Method | Samples / duration | Result |
|---|---|---|---|
| Packet interval | Compare packet timestamps or sequence arrivals | | |
| Link interruption and recovery | Briefly interrupt the test link in a controlled setup | | |
| GNSS repeatability | Compare successive fixes while the tag is stationary | | |
| Geofence response | Record distinct fixes, configured radius, and alert time | | |
| IMU orientation | Compare known fixture angles with reported roll and pitch | | |
| Power endurance | Record start/end times and power source details | | |
| Camera plane mapping | Compare known reference points with mapped coordinates | | |

## Incidents and anomalies

For each incident, record:

- Timestamp:
- Expected behavior:
- Observed behavior:
- Relevant event ID or sanitized log excerpt:
- Whether the data came from simulation, a software mock, or physical hardware:
- Follow-up action:

## Conclusion

- Checks passed:
- Checks failed:
- Checks not performed:
- Known limitations:
- Next test:

Do not publish credentials, private Wi-Fi details, bot tokens, personal location traces, or identifiable livestock-owner information with this report.
