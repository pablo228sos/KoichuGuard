"""Live USB console for the KoichuGuard combined test sketch (115200 baud)."""
import argparse
import sys
import time

import serial
from serial.tools.list_ports import comports


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", help="e.g. COM4, or detect a single Espressif USB device")
    args = parser.parse_args()
    port = args.port
    if not port:
        candidates = [p.device for p in comports() if (p.vid, p.pid) == (0x303A, 0x1001)]
        if len(candidates) != 1:
            parser.exit(1, "Укажите порт платы через --port COMx.\n")
        port = candidates[0]
    print(f"KoichuGuard  |  {port}  |  115200 бод  |  Ctrl+C для выхода", flush=True)
    print("GPS: сырые строки $… и байты за секунду. IMU: крен / тангаж и скорости вращения.", flush=True)
    print("Для другой прошивки или USB в Mission Control сначала закройте этот монитор.\n", flush=True)
    try:
        with serial.Serial(port=None, baudrate=115200, timeout=.5) as wire:
            wire.port = port
            wire.dtr = wire.rts = False
            wire.open()
            wire.dtr = True
            time.sleep(.3)
            wire.write(b"?")
            while True:
                data = wire.readline()
                if data:
                    print(data.decode("utf-8", errors="replace").rstrip(), flush=True)
    except KeyboardInterrupt:
        return 0
    except serial.SerialException as err:
        print(f"Порт недоступен: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
