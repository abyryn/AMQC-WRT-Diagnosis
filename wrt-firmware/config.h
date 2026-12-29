// ============================================
// WRT Garage — ESP32 Configuration
// Honda PGM-FI AI Diagnostic Tool
// ============================================
#ifndef CONFIG_H
#define CONFIG_H

// ---- Firmware Version ----
#define FW_VERSION      "2.0.0"
#define FW_BUILD_DATE   __DATE__
#define DEVICE_NAME     "WRT-Garage"

// ---- Pin Assignments ----
// K-Line UART (via 4N35 Optocoupler / Transceiver)
#define KLINE_TX_PIN    17    // ESP32 GPIO17 -> UART2 TX -> 4N35 -> K-Line
#define KLINE_RX_PIN    16    // ESP32 GPIO16 -> UART2 RX <- 4N35 <- K-Line
#define KLINE_BAUDRATE  10400 // Honda PGM-FI K-Line baud rate

// Optocoupler Polarity Override:
// -1 = Auto-detect TX & RX polarity independently via K-Line loopback (Recommended)
//  0 = Normal / Non-inverted (Idle = HIGH 3.3V, Active = LOW 0V)
//  1 = Inverted (e.g. 4N35 Anode driven from GPIO TX, or RX Collector pulled up to 3.3V)
#define KLINE_TX_INVERT_CFG  -1
#define KLINE_RX_INVERT_CFG  -1

// Status LEDs
#define LED_STATUS_PIN  2     // Built-in LED (connection status)
#define LED_ERROR_PIN   4     // External LED (error indicator)

// LCD 16x2 (4-bit mode, RW -> GND)
#define LCD_RS_PIN      18    // LCD RS (Pin 4) -> GPIO 18
#define LCD_E_PIN       21    // LCD E  (Pin 6) -> GPIO 21
#define LCD_D4_PIN      22    // LCD D4 (Pin 11) -> GPIO 22
#define LCD_D5_PIN      23    // LCD D5 (Pin 12) -> GPIO 23
#define LCD_D6_PIN      25    // LCD D6 (Pin 13) -> GPIO 25
#define LCD_D7_PIN      26    // LCD D7 (Pin 14) -> GPIO 26
#define LCD_COLS        16
#define LCD_ROWS        2

// Navigation Buttons (Active-LOW)
// Note: GPIO 32 & 33 support internal INPUT_PULLUP.
//       GPIO 34 & 35 are input-only without internal pull-ups (use external 10k pull-up to 3.3V).
#define BTN_UP          32
#define BTN_DOWN        33
#define BTN_OK          34
#define BTN_ESC         35
#define BTN_DEBOUNCE_MS 50

// ---- Bluetooth ----
#define BT_DEVICE_NAME  "WRT-Garage-ECU"
#define BT_SPP_UUID     "00001101-0000-1000-8000-00805F9B34FB"

// ---- K-Line Protocol ----
#define KLINE_IDLE_SETTLE_MS      300   // Minimum W5 bus-idle HIGH (12V) before Fast Init pulse
#define KLINE_FAST_INIT_LOW_MS    70    // Fast init: LOW duration (Honda Keihin 70ms)
#define KLINE_FAST_INIT_HIGH_MS   120   // Fast init: exact HIGH duration before Wakeup (120ms)
#define KLINE_WAKEUP_WAIT_MS      200   // Delay/listen window between Wakeup (FE 04 ..) and Init (72 05 00 F0 99)
#define KLINE_5BAUD_BIT_MS        200   // 5-baud init: bit duration (5bps = 200ms/bit)
#define KLINE_TIMEOUT_MS          1000  // Standard response timeout
#define KLINE_RETRY_COUNT         3     // Max retries before fail
#define KLINE_RETRY_DELAY_MS      350   // Idle HIGH settle delay between retries
#define KLINE_KEEPALIVE_MS        1600  // Keep-alive interval (< 2s Honda ECU sleep timeout)
#define KLINE_INTER_BYTE_MS       0     // 0ms = contiguous hardware UART bytes (Keihin/Shindengen standard)
#define KLINE_INTER_FRAME_MS      45    // Minimum P3 inter-frame delay between requests

// ---- Honda PGM-FI Addresses ----
#define HONDA_ECU_ADDR      0x12  // ECU address
#define HONDA_TESTER_ADDR   0xF1  // Tester/scanner address

// ---- Honda Table & Command IDs (Honda Keihin DLC) ----
#define HONDA_TABLE_DTC       0x73  // Read DTC ([72 05 73 00 16])
#define HONDA_TABLE_CLEAR_DTC 0x74  // Fallback Clear/Historical DTC ([72 05 74 ...])
#define HONDA_CMD_CLEAR_DTC   0x60  // Standard Keihin Clear DTC ([72 05 60 01 28])
#define HONDA_TABLE_LIVE      0x71  // Query Table Command (0x71)
#define HONDA_TABLE_ECU_INFO  0x71  // Query ECM ID Command (0x71, Sub 0x00)
#define HONDA_CMD_MEM_READ    0x72  // Memory/Table Read by Offset ([72 07 72 ...])
#define HONDA_TABLE_FREEZE    0x75  // Read Freeze Frame
#define HONDA_SUB_ECM_ID      0x00  // Sub-table 0x00: ECM ID ([72 05 71 00 18])
#define HONDA_SUB_LIVE_11     0x11  // Sub-table 0x11: Live Sensor Data ([72 05 71 11 07])
#define HONDA_SUB_LIVE_17     0x17  // Sub-table 0x17: Live Sensor Data Fallback ([72 05 71 17 01])
#define HONDA_SUB_LIVE_10     0x10  // Sub-table 0x10: Legacy Live Sensor Data ([72 05 71 10 08])
#define HONDA_SUB_LIVE_D1     0xD1  // Sub-table 0xD1: Euro-4/5 eSP+ Live Sensor Data ([72 05 71 D1 47])
#define HONDA_SUB_LIVE_20     0x20  // Sub-table 0x20: Alt Keihin Live Sensor Data ([72 05 71 20 F8])

// ---- Data Logger ----
#define LOGGER_BUFFER_SIZE    500   // Ring buffer capacity (samples)
#define LOGGER_SENSOR_COUNT   10    // Number of sensors logged
#define LOGGER_INTERVAL_MS    200   // Logging interval (5 Hz)
#define LOGGER_FILENAME       "/log/datalog.csv"

// ---- LittleFS ----
#define SETTINGS_FILE         "/conf/settings.json"
#define ERROR_LOG_FILE        "/log/errors.log"

// ---- FreeRTOS Task Config ----
#define TASK_KLINE_STACK      8192
#define TASK_KLINE_PRIORITY   5
#define TASK_ECUPOLL_STACK    4096
#define TASK_ECUPOLL_PRIORITY 4
#define TASK_BT_STACK         4096
#define TASK_BT_PRIORITY      3
#define TASK_CMD_STACK        4096
#define TASK_CMD_PRIORITY     2
#define TASK_LOGGER_STACK     4096
#define TASK_LOGGER_PRIORITY  2
#define TASK_OTA_STACK        6144
#define TASK_OTA_PRIORITY     1
#define TASK_WDT_STACK        2048
#define TASK_WDT_PRIORITY     6
#define TASK_LCD_STACK        4096
#define TASK_LCD_PRIORITY     2

// ---- Watchdog ----
#define WDT_TIMEOUT_S         30    // Watchdog timeout in seconds

// ---- ECU Poll ----
#define ECU_POLL_INTERVAL_MS  200   // Live data poll interval (5 Hz)
#define ECU_LIVE_DATA_SIZE    16    // Expected live data response size

// ---- OTA ----
#define OTA_PARTITION_SIZE    0x200000  // 2MB partition

#endif // CONFIG_H
