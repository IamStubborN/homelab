#!/usr/bin/env python3
import asyncio
import logging
import sys

from greeclimate.device import Device, Props
from greeclimate.deviceinfo import DeviceInfo

logging.disable(logging.CRITICAL)

async def read_humidity(ip: str, mac: str) -> int:
    device = Device(DeviceInfo(ip, 7000, mac, mac, 'gree', None, None), timeout=8, bind_timeout=8)
    await device.bind()
    # The default status request no longer includes humidity, so ask for it by name.
    await device.update_state([Props.HUM_SENSOR.value])
    for _ in range(16):
        humidity = device.get_property(Props.HUM_SENSOR)
        if humidity is not None:
            return int(humidity)
        await asyncio.sleep(0.5)
    raise RuntimeError('humidity is not available')

async def main() -> int:
    if len(sys.argv) != 3:
        print('usage: gree_humidity.py <ip> <mac>', file=sys.stderr)
        return 2
    try:
        print(await read_humidity(sys.argv[1], sys.argv[2]))
        return 0
    except Exception as exc:
        print(f'error: {exc}', file=sys.stderr)
        return 1

if __name__ == '__main__':
    raise SystemExit(asyncio.run(main()))
