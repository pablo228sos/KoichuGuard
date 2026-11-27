// Standalone receiver test. USB CDC 115200. GPS TX -> GPIO0, GPS RX unwired.
#include <Arduino.h>
#include <TinyGPSPlus.h>

HardwareSerial receiver(1);
TinyGPSPlus parser;
uint32_t lastReport = 0;
uint32_t previousBytes = 0;

void setup() {
  Serial.begin(115200);
  receiver.begin(9600, SERIAL_8N1, 0, 1);
}

void loop() {
  while (receiver.available()) {
    const char c = (char)receiver.read();
    parser.encode(c);
    Serial.write(c);
  }
  const uint32_t now = millis();
  if (now - lastReport >= 3000) {
    const uint32_t bytes = parser.charsProcessed();
    Serial.printf("\n# RX0 9600 8N1 | bytes +%lu | checksum OK %lu / bad %lu\n",
                  (unsigned long)(bytes - previousBytes),
                  (unsigned long)parser.passedChecksum(), (unsigned long)parser.failedChecksum());
    previousBytes = bytes;
    lastReport = now;
  }
}

