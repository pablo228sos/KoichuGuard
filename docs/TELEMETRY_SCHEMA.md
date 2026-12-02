# Telemetry contract — schema version 1

The firmware publishes one JSON object per line over USB serial and exposes the latest object through the tag's local HTTP telemetry endpoint. The backend accepts schema version `1`; unsupported versions are rejected.

## Envelope

| Field | Type | Meaning |
|---|---|---|
| `schema_version` | integer | Protocol version; currently `1`. |
| `device_id` | string | Stable tag identifier, limited to 80 characters by the backend. |
| `boot_id` | string | Identifier for the current device boot; changes after reboot. |
| `seq` | non-negative integer | Packet sequence number within a boot. |
| `uptime_ms` | non-negative integer | Device uptime in milliseconds. |
| `gps` | object | GNSS validity and fix information. |
| `imu` | object | Motion sensor validity and measurements. |
| `battery_pct` | number or null | Reserved for a future measured battery percentage; the current USB power-bank setup reports null. |

## GPS object

| Field | Type | Validation / interpretation |
|---|---|---|
| `valid` | boolean | Must always be present. |
| `fix_seq` | non-negative integer or null | Advances for a new GNSS epoch. |
| `lat`, `lon` | number or null | When valid: latitude −90…90 and longitude −180…180. |
| `age_ms` | non-negative number or null | Age of the most recently accepted fix. |
| `hdop` | number or null | Backend considers values greater than 0 and at most 5 suitable for a quality-qualified fix. |
| `speed_mps`, `satellites` | number/integer or null | Optional receiver information emitted by firmware when available. |

When `valid` is false, the firmware sends null position and quality values. The backend does not treat repeated packets carrying the same `fix_seq` as new independent fixes. GPS freshness also depends on packet age, fix age, and HDOP; a coordinate alone is not proof of a current fix.

## IMU object

| Field | Type | Validation / interpretation |
|---|---|---|
| `valid` | boolean | Must always be present. |
| `accel_mps2` | three-number array or null | Acceleration X/Y/Z in metres per second squared. |
| `gyro_dps` | three-number array or null | Angular velocity X/Y/Z in degrees per second. |
| `roll_deg`, `pitch_deg` | number or null | Estimated orientation in degrees. |
| `yaw_relative_deg` | number or null | Reserved; current firmware emits null. |

A valid IMU sample must contain finite numeric values. Boolean values are not numeric measurements. When the IMU is unavailable, the firmware marks the sample invalid and sends null measurement fields.

## Freshness and identity

- `device_id + boot_id + seq` identify a packet stream position.
- A reboot changes `boot_id`; sequence numbers may then restart.
- `fix_seq` distinguishes GNSS epochs from repeated telemetry snapshots.
- The backend requires distinct, fresh, quality-qualified fixes before changing geofence state.
- A repeated GPS fix ages even if later telemetry packets continue to arrive.

## Compatibility rules

Treat unknown optional fields as extensions, but do not silently reinterpret existing fields or units. A change to required fields, units, nullability, or validation should use a new schema version and update firmware, backend tests, and this document together.

See [ENGINEERING.md](ENGINEERING.md) for the current freshness and geofence rules.
