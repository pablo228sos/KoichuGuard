# KoichuGuard — распиновка MVP для трёх купленных модулей

Дата ревизии: 27 ноября 2026. Основание: карточки Know How KG, изображение ESP32-C3 OLED Super Mini в карточке магазина, документация 01Space/Zephyr, Espressif, TDK и u-blox. Физические экземпляры команды удалённо не проверены. Перед подачей 5 В на GPS сверить маркировку платы с карточкой магазина.

## Ориентация ESP32

Держать плату экраном к себе, USB-C сверху. На изображении продавца слева сверху вниз: `5V`, `GD` (GND), `V3` (3V3), `RX`, `TX`, `2`, `1`, `0`; справа сверху вниз: `10`, `9`, `8`, `7`, `6`, `5`, `4`, `3`. Подключаться по **подписям площадок**, а не по номеру отверстия, если своя плата выглядит иначе.

## Соединения

| ESP32-C3 OLED | Модуль | Контакт | Примечание |
|---|---|---|---|
| USB-C | Power bank 5 В | USB | Питание платы. Для прошивки вместо power bank подключить USB ноутбука. Не подключать оба источника одновременно. |
| `V3` / 3V3 | GY-521 MPU6050 | VCC | Питать плату IMU от 3,3 В; это держит I²C на уровне ESP32. |
| `GD` / GND | GY-521 MPU6050 | GND | Общая земля. |
| `5` / GPIO5 | GY-521 MPU6050 | SDA | Общая I²C с встроенным OLED. |
| `6` / GPIO6 | GY-521 MPU6050 | SCL | Общая I²C с встроенным OLED. |
| `GD` / GND | GY-521 MPU6050 | AD0, необязательно | Фиксирует ожидаемый адрес 0x68; если уже притянут к земле на плате, провод не требуется. |
| `GD` / GND | NEO-M8N breakout | GND | Общая земля GPS и ESP32. |
| `5V` (USB/VBUS) | NEO-M8N **breakout** | VCC | Только если фактическая плата соответствует купленному breakout с заявленным входом 3,3–5 В и на площадке ESP при USB-питании измерены 5 В. **Не подавать 5 В на голый чип NEO-M8N**. |
| `0` / GPIO0 | NEO-M8N breakout | TX | GPS передаёт NMEA, ESP32 принимает. Перед соединением убедиться, что высокий уровень TX не выше 3,3 В. |
| Не подключать | NEO-M8N breakout | RX | Для чтения координат не нужен. Если позже понадобится конфигурация, ESP GPIO1 → GPS RX при подтверждённых 3,3 В уровнях. |

GY-521 `INT`, `XDA`, `XCL` и GPS `PPS` оставить свободными. Не брать GPS с ESP-площадок `RX`/`TX`: они относятся к другому последовательному каналу и могут мешать диагностике. `GPIO2/8/9` не использовать: у ESP32-C3 это загрузочные strapping-пины; `GPIO18/19` задействованы USB. OLED на типовой плате уже внутри подключён к GPIO5/6, отдельного провода к экрану нет.

## Проверка до первого общего включения

1. Обесточить всё. Сверить надписи на **своих** платах. Проверить мультиметром отсутствие короткого замыкания 5V-GND и 3V3-GND.
2. Подключить только ESP32 к USB. Измерить `GD → V3` (около 3,3 В) и `GD → 5V` (около 5 В). Если значения иные, остановиться.
3. Подключить только GY-521 по четырём проводам. Запустить I²C scanner с `Wire.begin(5, 6)` и 100 кГц. Ожидаются MPU `0x68` (или `0x69` при AD0 high) и OLED обычно `0x3C`; адреса подтвердить сканером.
4. Отключить питание. Проверить, что GPS — именно breakout с допустимым входом 5 В. Подключить только питание GPS, измерить его TX относительно GND: уровень HIGH не должен превышать 3,3 В. При 5 В на TX сначала нужен согласователь уровней, прямо к GPIO0 не подключать.
5. Подключить GPS TX → GPIO0. `HardwareSerial(1).begin(9600, SERIAL_8N1, 0, 1)`; GPIO1 при этом физически оставлен свободным. Посмотреть сырые NMEA строки. Координаты проверять на улице под открытым небом.
6. При объединённой сборке дать устройству поработать 15 минут от power bank; проверить отсутствие перезагрузок и нагрева.

## Программные константы

```cpp
constexpr int I2C_SDA = 5;
constexpr int I2C_SCL = 6;
constexpr int GPS_RX = 0;   // ESP получает данные от GPS TX
constexpr int GPS_TX = 1;   // настроен UART, но провод к GPS RX не нужен
constexpr uint32_t GPS_BAUD = 9600;
Wire.begin(I2C_SDA, I2C_SCL);
Wire.setClock(100000);
HardwareSerial gpsSerial(1);
gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX, GPS_TX);
```

Адрес OLED и его драйвер проверить сканером и тестом конкретного дисплея. Для распространённой 0,42-дюймовой версии используется SSD1306-совместимый экран 72×40.

## Почему старая схема не подходит

Исходный PDF использует обычный ESP32 DevKit и NEO-6M/LoRa/GSM; там есть GPIO25/26/27/32/34. На купленном ESP32-C3 этих GPIO нет. LoRa, GSM, solar/TP4056 и аналоговый замер батареи в нынешний MVP не входят.

## Источники

- Know How KG ESP32-C3 OLED: https://knowhow.kg/new-arrivals/tproduct/696856127092-esp32-c3-oled-super-mini
- Know How KG NEO-M8N breakout: https://knowhow.kg/modules/tproduct/909030776272-modul-gps-neo-m8n
- Know How KG MPU-6050: https://knowhow.kg/sensors/tproduct/593562992292-modul-giroskopa-i-akselerometra-mpu-6050
- Zephyr/01Space OLED GPIO: https://github.com/zephyrproject-rtos/zephyr/blob/main/boards/01space/esp32c3_042_oled/doc/index.rst
- Espressif GPIO: https://docs.espressif.com/projects/esp-idf/en/latest/esp32c3/api-reference/peripherals/gpio.html
- TDK MPU-6050: https://invensense.tdk.com/wp-content/uploads/2015/02/MPU-6000-Datasheet.pdf
- u-blox NEO-M8N: https://content.u-blox.com/sites/default/files/NEO-M8-FW3_DataSheet_UBX-15031086.pdf

