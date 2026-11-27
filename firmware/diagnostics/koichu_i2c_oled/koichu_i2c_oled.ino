#include <Wire.h>
#include <U8g2lib.h>

constexpr int SDA_PIN = 5;
constexpr int SCL_PIN = 6;
U8G2_SSD1306_72X40_ER_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE, SCL_PIN, SDA_PIN);

void setup() {
  Serial.begin(115200);
  delay(1500);
  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(100000);
  const auto scan = []() {
    uint8_t display = 0;
    Serial.println("KoichuGuard I2C: SDA 5, SCL 6");
    for (uint8_t address = 8; address < 120; ++address) {
      Wire.beginTransmission(address);
      if (Wire.endTransmission() == 0) {
        Serial.printf("ACK 0x%02X\n", address);
        if (address == 0x3C || address == 0x3D) display = address;
      }
    }
    return display;
  };
  const uint8_t address = scan();
  if (!address) {
    Serial.println("OLED missing at 0x3C/0x3D");
    return;
  }
  oled.setI2CAddress(address << 1);
  oled.begin();
  oled.clearBuffer();
  oled.drawFrame(0, 0, 72, 40);
  oled.setFont(u8g2_font_5x8_tf);
  oled.drawStr(5, 12, "KOICHUGUARD");
  oled.drawStr(5, 24, "OLED 72x40");
  oled.drawStr(5, 35, "CHECK FRAME");
  oled.sendBuffer();
  Serial.println("Check all four edges of the frame on the actual display.");
}

void loop() {
  delay(1000);
}
