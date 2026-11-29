#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <Wire.h>
#include <TinyGPSPlus.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <ArduinoJson.h>
#include "config.h"
#include "phone_page.h"

#if defined(JAYLOO_STA_SSID) && defined(JAYLOO_STA_PASSWORD)
#define JAYLOO_STA_ENABLED 1
#endif

#if JAYLOO_OLED_ENABLED
#include <U8g2lib.h>
U8G2_SSD1306_72X40_ER_F_HW_I2C display(U8G2_R0, U8X8_PIN_NONE, JAYLOO_I2C_SCL, JAYLOO_I2C_SDA);
bool displayReady = false;
#endif

WebServer server(80);
HardwareSerial gpsUart(1);
TinyGPSPlus gps;
TinyGPSCustom gpQuality(gps, "GPGGA", 6), gnQuality(gps, "GNGGA", 6);
TinyGPSCustom gpStatus(gps, "GPRMC", 2), gnStatus(gps, "GNRMC", 2);
bool receiverFix = false;
Adafruit_MPU6050 mpu;
bool imuReady = false;
bool imuSampleValid = false;
uint8_t imuReadFailures = 0;
uint8_t imuAddress = 0;
uint8_t imuId = 0;
uint8_t oledAddress = 0;
uint32_t lastBusCheck = 0;
uint32_t lastByteAt = 0, lastSentenceAt = 0, lastDiagAt = 0;
bool receivedByte = false, receivedSentence = false;
bool apReady = false;
char lineBuffer[100];
char recentLines[8][sizeof(lineBuffer)] = {};
uint8_t lineLength = 0, nextLine = 0, lineCount = 0;

bool acknowledges(uint8_t address) {
  Wire.beginTransmission(address);
  return Wire.endTransmission() == 0;
}

bool readRegister(uint8_t address, uint8_t reg, uint8_t &value) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(address, (uint8_t)1) != 1) return false;
  value = Wire.read();
  return true;
}

bool configureRegister(uint8_t address, uint8_t reg, uint8_t value) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  Wire.write(value);
  if (Wire.endTransmission() != 0) return false;
  uint8_t actual;
  return readRegister(address, reg, actual) && actual == value;
}

bool startImu() {
  for (uint8_t address : {0x68, 0x69}) {
    uint8_t id;
    if (!readRegister(address, 0x75, id)) continue;
    if (id == 0x68) {
      if (!mpu.begin(address, &Wire)) continue;
      mpu.setAccelerometerRange(MPU6050_RANGE_8_G);
      mpu.setGyroRange(MPU6050_RANGE_500_DEG);
      mpu.setFilterBandwidth(MPU6050_BAND_21_HZ);
      if (mpu.getAccelerometerRange() != MPU6050_RANGE_8_G ||
          mpu.getGyroRange() != MPU6050_RANGE_500_DEG) continue;
    } else if (id == 0x74) {
      // MPU6515, identified on the team's tag. The two ranges match measureImu().
      if (!configureRegister(address, 0x6b, 0x01)) continue;
      delay(50);
      if (!configureRegister(address, 0x6c, 0x00) ||
          !configureRegister(address, 0x1b, 0x08) ||
          !configureRegister(address, 0x1c, 0x10) ||
          !configureRegister(address, 0x1a, 0x04) ||
          !configureRegister(address, 0x1d, 0x04)) continue;
    } else continue;
    imuAddress = address;
    imuId = id;
    return true;
  }
  return false;
}

void recordByte(char c) {
  receivedByte = true;
  lastByteAt = millis();
  if (c == '$') {
    lineLength = 0;
  } else if (!lineLength) {
    return;
  }
  if (c == '\r') return;
  if (c == '\n') {
    lineBuffer[lineLength] = 0;
    strcpy(recentLines[nextLine], lineBuffer);
    nextLine = (nextLine + 1) % 8;
    if (lineCount < 8) lineCount++;
    lineLength = 0;
  } else if (c >= 32 && c <= 126 && lineLength < sizeof(lineBuffer) - 1) {
    lineBuffer[lineLength++] = c;
  } else {
    lineLength = 0;
  }
}
uint32_t bootId = 0;
uint32_t seq = 0;
uint32_t fixSeq = 0;
uint32_t lastFixAt = 0;
uint32_t lastFixTime = UINT32_MAX;
uint32_t lastImuAt = 0;
uint32_t lastPublishAt = 0;
uint32_t lastOledAt = 0;
float accel[3] = {0, 0, 0};
float gyroDps[3] = {0, 0, 0};
float gyroBias[3] = {0, 0, 0};
float rollDeg = 0;
float pitchDeg = 0;
String latestJson;

// Adafruit_MPU6050 2.2.9 does not propagate short reads from getEvent().
// Read the same 14-byte block and accept all six axes only after a complete transfer.
bool measureImu(float acceleration[3], float rotation[3]) {
  Wire.beginTransmission(imuAddress);
  Wire.write(MPU6050_ACCEL_OUT);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(imuAddress, (uint8_t)14) != 14) return false;
  int16_t words[7];
  for (int i=0; i<7; i++) {
    const uint8_t high = Wire.read();
    words[i] = (int16_t)((high << 8) | Wire.read());
  }
  for (int i=0; i<3; i++) {
    acceleration[i] = words[i] * (9.80665f / 4096.f);  // ±8 g
    rotation[i] = words[i+4] / 65.5f;                  // ±500 degrees/s
  }
  return true;
}

void readImu(uint32_t now) {
  if (!imuReady || now - lastImuAt < 20) return;
  const bool firstReading = lastImuAt == 0;
  float dt = lastImuAt ? (now - lastImuAt) / 1000.0f : 0.02f;
  lastImuAt = now;
  imuSampleValid = measureImu(accel, gyroDps);
  if (!imuSampleValid) {
    if (++imuReadFailures >= 5) imuReady = false;
    return;
  }
  imuReadFailures = 0;
  constexpr float RAD_TO_DEG_F = 57.2957795f;
  for (int i=0; i<3; i++) gyroDps[i] -= gyroBias[i];
  float rollAcc = atan2f(accel[1], accel[2]) * RAD_TO_DEG_F;
  float pitchAcc = atan2f(-accel[0], sqrtf(accel[1]*accel[1] + accel[2]*accel[2])) * RAD_TO_DEG_F;
  float alpha = 0.96f;
  rollDeg = firstReading ? rollAcc : alpha * (rollDeg + gyroDps[0] * dt) + (1-alpha) * rollAcc;
  pitchDeg = firstReading ? pitchAcc : alpha * (pitchDeg + gyroDps[1] * dt) + (1-alpha) * pitchAcc;
}

void readGps() {
  while (gpsUart.available()) {
    const char c = (char)gpsUart.read();
    recordByte(c);
    if (!gps.encode(c)) continue;
    lastSentenceAt = millis();
    receivedSentence = true;
    // TinyGPSPlus retains the previous valid location after an explicit loss of fix.
    for (TinyGPSCustom *quality : {&gpQuality, &gnQuality}) {
      if (quality->isUpdated()) receiverFix = atoi(quality->value()) > 0;
    }
    for (TinyGPSCustom *status : {&gpStatus, &gnStatus}) {
      if (status->isUpdated()) receiverFix = status->value()[0] == 'A';
    }
    if (!gps.location.isUpdated() || !gps.location.isValid()) continue;
    gps.location.lat();
    gps.location.lng();
    // GGA and RMC can describe the same GNSS epoch.
    if (!gps.time.isValid() || gps.time.age() > 1000) continue;
    const uint32_t epoch = gps.time.value();
    if (epoch == lastFixTime) continue;
    lastFixTime = epoch;
    lastFixAt = millis();
    fixSeq++;
  }
}

void publish(uint32_t now) {
  if (now - lastPublishAt < 200) return;
  lastPublishAt = now;
  seq++;
  bool gpsValid = receiverFix && gps.location.isValid() && fixSeq > 0 && now - lastFixAt <= 5000;
  JsonDocument doc;
  doc["schema_version"] = 1;
  doc["device_id"] = JAYLOO_TAG_ID;
  char boot[12];
  snprintf(boot, sizeof(boot), "%08lx", (unsigned long)bootId);
  doc["boot_id"] = boot;
  doc["seq"] = seq;
  doc["uptime_ms"] = now;
  JsonObject fix = doc["gps"].to<JsonObject>();
  fix["valid"] = gpsValid;
  if (fixSeq) fix["fix_seq"] = fixSeq;
  else fix["fix_seq"] = nullptr;
  if (gpsValid) {
    fix["lat"] = gps.location.lat();
    fix["lon"] = gps.location.lng();
    if (gps.speed.isValid()) fix["speed_mps"] = gps.speed.mps();
    else fix["speed_mps"] = nullptr;
    if (gps.satellites.isValid()) fix["satellites"] = gps.satellites.value();
    else fix["satellites"] = nullptr;
    if (gps.hdop.isValid() && gps.hdop.age() <= 5000) fix["hdop"] = gps.hdop.hdop();
    else fix["hdop"] = nullptr;
    fix["age_ms"] = now - lastFixAt;
  } else {
    fix["lat"] = nullptr; fix["lon"] = nullptr; fix["speed_mps"] = nullptr;
    fix["satellites"] = nullptr; fix["hdop"] = nullptr; fix["age_ms"] = nullptr;
  }
  JsonObject motion = doc["imu"].to<JsonObject>();
  motion["valid"] = imuReady && imuSampleValid;
  if (imuReady && imuSampleValid) {
    JsonArray a = motion["accel_mps2"].to<JsonArray>();
    JsonArray g = motion["gyro_dps"].to<JsonArray>();
    for (int i=0; i<3; i++) { a.add(accel[i]); g.add(gyroDps[i]); }
    motion["roll_deg"] = rollDeg;
    motion["pitch_deg"] = pitchDeg;
  } else {
    motion["accel_mps2"] = nullptr; motion["gyro_dps"] = nullptr;
    motion["roll_deg"] = nullptr; motion["pitch_deg"] = nullptr;
  }
  motion["yaw_relative_deg"] = nullptr;
  doc["battery_pct"] = nullptr; // A USB power bank provides no battery telemetry.
  latestJson = "";
  serializeJson(doc, latestJson);
  Serial.println(latestJson); // NDJSON; diagnostics use # prefix.
}

String diagnostics() {
  const uint32_t now = millis();
  JsonDocument doc;
  doc["bytes"] = gps.charsProcessed();
  doc["passed"] = gps.passedChecksum();
  doc["failed"] = gps.failedChecksum();
  if (receivedByte) doc["byte_age_ms"] = now - lastByteAt;
  if (receivedSentence) doc["sentence_age_ms"] = now - lastSentenceAt;
  doc["baud"] = JAYLOO_GPS_BAUD;
  doc["imu_address"] = imuReady ? imuAddress : 0;
  doc["imu_id"] = imuId;
  doc["oled_address"] = oledAddress;
  doc["display_enabled"] = (bool)JAYLOO_OLED_ENABLED;
  doc["ap_ready"] = apReady;
#if JAYLOO_STA_ENABLED
  if (WiFi.status() == WL_CONNECTED) doc["wifi_station_ip"] = WiFi.localIP().toString();
#endif
  if (gps.satellites.isValid() && gps.satellites.age() < 5000)
    doc["satellites_used"] = gps.satellites.value();
  JsonArray lines = doc["lines"].to<JsonArray>();
  for (uint8_t i = 0; i < lineCount; i++)
    lines.add(recentLines[(nextLine + 8 - lineCount + i) % 8]);
  String result;
  serializeJson(doc, result);
  return result;
}

void setup() {
  Serial.begin(115200);
  delay(150);
  bootId = esp_random();
  Wire.begin(JAYLOO_I2C_SDA, JAYLOO_I2C_SCL);
  Wire.setClock(100000);
  Wire.setTimeOut(25);
  imuReady = startImu();
  if (imuReady) {
    // Keep the tag still for this short calibration. No assumption about gravity direction.
    float sum[3] = {0,0,0};
    for (int i=0; imuReady && i<100; i++) {
      imuReady = measureImu(accel, gyroDps);
      if (!imuReady) break;
      for (int axis=0; axis<3; axis++) sum[axis] += gyroDps[axis];
      delay(10);
    }
    if (imuReady) {
      for (int i=0; i<3; i++) gyroBias[i] = sum[i] / 100.0f;
    }
  } else Serial.println("# IMU unavailable; check 3V3, SDA5, SCL6 and sensor identity");
  gpsUart.begin(JAYLOO_GPS_BAUD, SERIAL_8N1, JAYLOO_GPS_RX, JAYLOO_GPS_TX);
#if JAYLOO_OLED_ENABLED
  for (uint8_t address : {0x3C, 0x3D}) {
    Wire.beginTransmission(address);
    if (Wire.endTransmission() == 0) {
      display.setI2CAddress(address << 1);
      display.begin();
      display.setFont(u8g2_font_5x8_tf);
      displayReady = true;
      break;
    }
  }
#endif
  WiFi.persistent(false);
#if JAYLOO_STA_ENABLED
  WiFi.mode(WIFI_AP_STA);
  WiFi.setHostname("koichuguard-tag");
#else
  WiFi.mode(WIFI_AP);
#endif
  apReady = WiFi.softAP("JAYLOO-TAG-01", JAYLOO_AP_PASSWORD);
#if JAYLOO_STA_ENABLED
  WiFi.setAutoReconnect(true);
  WiFi.begin(JAYLOO_STA_SSID, JAYLOO_STA_PASSWORD);
#endif
  server.on("/", HTTP_GET, []() { server.send_P(200, "text/html; charset=utf-8", PHONE_PAGE); });
  server.on("/health", HTTP_GET, []() {
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "application/json", String("{\"device_id\":\"") + JAYLOO_TAG_ID + "\",\"version\":1,\"uptime_ms\":" + millis() + "}");
  });
  server.on("/api/telemetry", HTTP_GET, []() {
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "application/json", latestJson);
  });
  server.on("/api/diagnostics", HTTP_GET, []() {
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "application/json", diagnostics());
  });
  server.begin();
  publish(millis());
  Serial.println(apReady ? "# AP JAYLOO-TAG-01 at 192.168.4.1" : "# Wi-Fi AP startup failed");
}

void loop() {
#if JAYLOO_STA_ENABLED
  static IPAddress lastStaIP;
  const IPAddress staIP = WiFi.status() == WL_CONNECTED ? WiFi.localIP() : IPAddress();
  if (staIP != lastStaIP) {
    lastStaIP = staIP;
    if (staIP != IPAddress()) Serial.printf("# Hotspot tag IP: %s\n", staIP.toString().c_str());
  }
#endif
  readGps();
  uint32_t now = millis();
  if (now - lastBusCheck >= 1000) {
    lastBusCheck = now;
    if (imuReady) {
      uint8_t accelRange, gyroRange;
      if (!readRegister(imuAddress, 0x1c, accelRange) || !readRegister(imuAddress, 0x1b, gyroRange) ||
          (accelRange & 0x18) != 0x10 || (gyroRange & 0x18) != 0x08) {
        imuReady = false;
        imuSampleValid = false;
      }
    }
    if (!imuReady && startImu()) {
      imuReady = true;
      imuSampleValid = false;
      imuReadFailures = 0;
      lastImuAt = 0;
    }
    oledAddress = acknowledges(0x3c) ? 0x3c : acknowledges(0x3d) ? 0x3d : 0;
  }
  readImu(now);
  publish(now);
  if (Serial && now - lastDiagAt >= 2000) {
    lastDiagAt = now;
    Serial.print("#DIAG ");
    Serial.println(diagnostics());
  }
  server.handleClient();
#if JAYLOO_OLED_ENABLED
  if (displayReady && oledAddress && now-lastOledAt > 500) {
    lastOledAt = now;
    display.clearBuffer();
    display.drawStr(1, 9, "KOICHU / 01");
    display.drawStr(1, 21, receiverFix && fixSeq && now-lastFixAt < 5000 ? "GPS FIX" : "GPS WAIT");
    display.setCursor(1, 34);
    #if JAYLOO_STA_ENABLED
    if (staIP != IPAddress()) {
      display.setFont(u8g2_font_4x6_tf);
      display.print(staIP);
      display.setFont(u8g2_font_5x8_tf);
    } else
    #endif
    if (apReady) {
      display.print("Wi-Fi ");
      display.print(WiFi.softAPgetStationNum());
    } else {
      display.print("WI-FI ERROR");
    }
    display.sendBuffer();
  }
#endif
}
