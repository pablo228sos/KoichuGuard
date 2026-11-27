// KoichuGuard assembly test. USB Serial 115200 and a local-only phone diagnostics page.
#include <Arduino.h>
#include <Wire.h>
#include <TinyGPSPlus.h>
#include <U8g2lib.h>
#include <WiFi.h>
#include <WebServer.h>
#if __has_include("bench_display.h")
#include "bench_display.h"
#endif
#ifndef BENCH_OLED_TITLE
#define BENCH_OLED_TITLE "KOICHU TEST"
#endif

constexpr uint8_t SDA_PIN = 5, SCL_PIN = 6, GPS_RX = 0, GPS_TX_UNUSED = 1;
U8G2_SSD1306_72X40_ER_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE, SCL_PIN, SDA_PIN);
HardwareSerial receiver(1);
TinyGPSPlus gps;
TinyGPSCustom gpQuality(gps, "GPGGA", 6), gnQuality(gps, "GNGGA", 6);
TinyGPSCustom gpStatus(gps, "GPRMC", 2), gnStatus(gps, "GNRMC", 2);
uint8_t mpuAddress = 0, oledAddress = 0;
uint32_t previousBytes = 0, previousGood = 0, lastReport = 0, lastSentence = 0;
bool hasFix = false;
WebServer web(80);
char password[11];
char webReport[200] = "Ожидание первого измерения";
bool apReady = false;
uint32_t visits = 0;
int chipId = -1;
char nmeaLine[110];
size_t nmeaLength = 0;

void printNmeaByte(char c) {
  if (c=='$') nmeaLength=0;
  else if (!nmeaLength) return;
  if (c=='\r') return;
  if (c=='\n') {
    nmeaLine[nmeaLength]='\0';
    if (Serial) Serial.println(nmeaLine);
    nmeaLength=0;
  } else if (c>=32 && c<=126 && nmeaLength<sizeof(nmeaLine)-1) {
    nmeaLine[nmeaLength++]=c;
  } else nmeaLength=0;
}
const char benchPage[] PROGMEM = R"HTML(<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KoichuGuard · Проверка платы</title><style>body{margin:2rem auto;padding:0 1rem;max-width:42rem;background:#10201c;color:#e6fff0;font:18px/1.5 system-ui}pre{white-space:pre-wrap;padding:1rem;background:#1b302a;border-radius:10px;font:16px/1.7 monospace}</style>
<h1>Проверка платы</h1><p>Данные с ESP32-C3 по локальной сети KOICHU-TEST. Медленно поверните плату и посмотрите на три значения гироскопа.</p><pre id="v">Подключение…</pre>
<script>async function read(){try{const r=await fetch('/sample',{cache:'no-store',signal:AbortSignal.timeout(2500)});if(!r.ok)throw Error();v.textContent=await r.text()}catch{v.textContent='Нет связи с платой'}setTimeout(read,800)}read()</script></html>)HTML";

bool ack(uint8_t address) {
  Wire.beginTransmission(address);
  return Wire.endTransmission() == 0;
}

bool writeRegister(uint8_t address, uint8_t reg, uint8_t value) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

bool readRegisters(uint8_t address, uint8_t reg, uint8_t *dest, uint8_t length) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(address,length) != length) return false;
  for (uint8_t i = 0; i < length; i++) dest[i] = Wire.read();
  return true;
}

uint8_t startMpu() {
  for (uint8_t address : {0x68, 0x69}) {
    uint8_t who, ranges[2];
    if (!ack(address) || !readRegisters(address,0x75,&who,1)) continue;
    chipId=who;
    if (who!=0x68 && who!=0x74) continue;  // MPU6050 / observed MPU6515 identity
    if (!writeRegister(address,0x6b,1) || !writeRegister(address,0x1b,0) ||
        !writeRegister(address,0x1c,0)) continue;
    if (!readRegisters(address,0x1b,ranges,2) || ((ranges[0] | ranges[1]) & 0x18)) continue;
    delay(50);
    return address;
  }
  return 0;
}

int16_t signedWord(const uint8_t *p) {
  return (int16_t)((uint16_t(p[0]) << 8) | p[1]);
}

void setup() {
  Serial.begin(115200);
  receiver.setRxBufferSize(1024);
  receiver.begin(9600, SERIAL_8N1, GPS_RX, GPS_TX_UNUSED);
  Wire.begin(SDA_PIN,SCL_PIN);
  Wire.setClock(100000);
  Wire.setTimeOut(25);
  snprintf(password,sizeof(password),"kg%08lx",(unsigned long)esp_random());
  WiFi.mode(WIFI_AP);
  apReady=WiFi.softAP("KOICHU-TEST",password);
  if(apReady){
    web.on("/",[](){visits++;web.send_P(200,"text/html; charset=utf-8",benchPage);});
    web.on("/sample",[](){web.sendHeader("Cache-Control","no-store");web.send(200,"text/plain; charset=utf-8",webReport);});
    web.begin();
  }
}

void loop() {
  if(apReady) web.handleClient();
  while (receiver.available()) {
    const char c = (char)receiver.read();
    printNmeaByte(c);
    if (!gps.encode(c)) continue;
    lastSentence = millis();
    for (TinyGPSCustom *field : {&gpQuality,&gnQuality})
      if (field->isUpdated()) hasFix = atoi(field->value()) > 0;
    for (TinyGPSCustom *field : {&gpStatus,&gnStatus})
      if (field->isUpdated()) hasFix = field->value()[0] == 'A';
  }
  const uint32_t now = millis();
  if (now-lastReport < 1000) {delay(1);return;}
  lastReport = now;

  if (!mpuAddress) mpuAddress = startMpu();
  uint8_t raw[14];
  const bool motion = mpuAddress && readRegisters(mpuAddress,0x3b,raw,sizeof(raw));
  float roll=0, pitch=0;
  bool tiltAvailable=false;
  Serial.printf("KOICHU-BENCH t=%lus WHO=0x%02X ", (unsigned long)(now/1000),chipId<0?0xff:chipId);
  if (motion) {
    const float ax=signedWord(raw), ay=signedWord(raw+2), az=signedWord(raw+4);
    tiltAvailable=(ax*ax+ay*ay+az*az)>1;
    if(tiltAvailable){
      roll=atan2f(ay,az)*RAD_TO_DEG;
      pitch=atan2f(-ax,hypotf(ay,az))*RAD_TO_DEG;
      Serial.printf("roll_deg=%.1f pitch_deg=%.1f ",roll,pitch);
    }
    Serial.printf("MPU=0x%02X accel_g=[%.2f,%.2f,%.2f] gyro_dps=[%.1f,%.1f,%.1f] ",
      mpuAddress,signedWord(raw)/16384.f,signedWord(raw+2)/16384.f,signedWord(raw+4)/16384.f,
      signedWord(raw+8)/131.f,signedWord(raw+10)/131.f,signedWord(raw+12)/131.f);
  } else {
    mpuAddress=0;
    Serial.printf("MPU=NO_SAMPLE ack68=%d ack69=%d ",ack(0x68),ack(0x69));
  }
  const uint8_t screen = ack(0x3c) ? 0x3c : (ack(0x3d) ? 0x3d : 0);
  if (screen && screen != oledAddress) {
    oled.setI2CAddress(screen << 1);
    oled.setBusClock(100000);
    oled.begin();
    oled.setFont(u8g2_font_5x8_tf);
  }
  oledAddress=screen;
  if(screen) Serial.printf("OLED_ACK=0x%02X ",screen);
  else Serial.print("OLED_ACK=NONE ");

  const uint32_t bytes=gps.charsProcessed(), good=gps.passedChecksum();
  const bool freshNmea = good && now-lastSentence<2500;
  const bool fix = freshNmea && hasFix && gps.location.isValid() && gps.location.age()<2500;
  const char *status = fix ? "FIX" : freshNmea ? "NO FIX" : bytes!=previousBytes ? "BYTES ONLY" : "NO DATA";
  char gyro[48]="нет измерения";
  if(motion) snprintf(gyro,sizeof(gyro),"%.2f / %.2f / %.2f",signedWord(raw+8)/131.f,signedWord(raw+10)/131.f,signedWord(raw+12)/131.f);
  char tilt[32]="—";
  if (tiltAvailable) snprintf(tilt,sizeof(tilt),"%.1f° / %.1f°",roll,pitch);
  snprintf(webReport,sizeof(webReport),"t=%lus\nКрен / тангаж: %s\nГироскоп, °/с: %s\nOLED I2C: 0x%02X\nGPS: %s\nUART Δ: %lu",
    (unsigned long)(now/1000),tilt,gyro,screen,status,(unsigned long)(bytes-previousBytes));
  Serial.printf("AP=%s clients=%u page_hits=%lu ",apReady?"ON":"OFF",WiFi.softAPgetStationNum(),(unsigned long)visits);
  Serial.printf("GPS=%s rx_delta=%lu nmea_ok_delta=%lu bad_total=%lu sats_used=",
    status,(unsigned long)(bytes-previousBytes),(unsigned long)(good-previousGood),(unsigned long)gps.failedChecksum());
  if (gps.satellites.isValid() && gps.satellites.age()<3000) Serial.println(gps.satellites.value());
  else Serial.println("?");
  previousBytes=bytes;
  previousGood=good;
  if(apReady && Serial && Serial.available() && Serial.read()=='?')
    Serial.printf("BENCH-JOIN KOICHU-TEST %s http://%s/\n",password,WiFi.softAPIP().toString().c_str());
  if (screen) {
    oled.clearBuffer();
    oled.drawFrame(0,0,72,40);
    oled.setFont(u8g2_font_6x12_t_cyrillic);
    oled.drawUTF8(4,12,BENCH_OLED_TITLE);
    oled.setFont(u8g2_font_5x8_tf);
    if(apReady && (now/5000)%2){
      oled.drawStr(3,22,"KOICHU-TEST");
      oled.drawStr(3,32,password);
    } else {
      oled.drawStr(3,22,motion?"GYRO OK":"GYRO CHECK");
      oled.setCursor(3,32); oled.print("GPS "); oled.print(status);
    }
    oled.drawBox(3+(now/1000)%63,35,4,2);
    oled.sendBuffer();
  }
}
