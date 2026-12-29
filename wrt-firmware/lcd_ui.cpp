// ============================================
// WRT Garage — LCD 16x2 & Button UI Implementation
// Honda PGM-FI AI Diagnostic Tool (ESP32)
// ============================================
#include "lcd_ui.h"
#include <stdio.h>
#include <string.h>

// Shared globals from wrt_firmware.ino
extern ECUManager ecuManager;
extern SensorRingBuffer loggerBuffer;
extern SemaphoreHandle_t klineMutex;

extern volatile bool btConnected;
extern volatile bool loggerRunning;
extern volatile bool ecuPollingActive;

extern LiveData currentLiveData;
extern DTCRecord dtcRecords[MAX_DTC_COUNT];
extern uint8_t dtcCount;
extern ECUInfo ecuInfo;

namespace {
  constexpr uint8_t MENU_COUNT = 8;
  constexpr uint8_t CONNECT_MODE_COUNT = 3;
  constexpr uint8_t LIVE_PAGE_COUNT = 5;
  constexpr uint32_t RENDER_INTERVAL_MS = 250;
}

LcdUI::LcdUI()
  : _lcd(LCD_RS_PIN, LCD_E_PIN, LCD_D4_PIN, LCD_D5_PIN, LCD_D6_PIN, LCD_D7_PIN),
    _screen(SCREEN_MENU),
    _returnScreen(SCREEN_MENU),
    _menuIndex(0),
    _connectModeIndex(0),
    _livePage(0),
    _dtcIndex(0),
    _lastRenderMs(0),
    _msgExpireMs(0) {
  memset(_msgLine0, 0, sizeof(_msgLine0));
  memset(_msgLine1, 0, sizeof(_msgLine1));
  memset(_lastLine, 0, sizeof(_lastLine));
}

void LcdUI::begin() {
  initButtons();

  _lcd.begin(LCD_COLS, LCD_ROWS);
  _lcd.clear();

  writeLine(0, "WRT Garage v" FW_VERSION);
  writeLine(1, "Honda PGM-FI");
  vTaskDelay(pdMS_TO_TICKS(1500));

  render();
}

void LcdUI::initButtons() {
  // GPIO 32 & 33 have internal pull-ups; GPIO 34 & 35 are input-only (external pull-up)
  _buttons[0] = { BTN_UP,   true,  HIGH, HIGH, 0 };
  _buttons[1] = { BTN_DOWN, true,  HIGH, HIGH, 0 };
  _buttons[2] = { BTN_OK,   false, HIGH, HIGH, 0 };
  _buttons[3] = { BTN_ESC,  false, HIGH, HIGH, 0 };

  for (uint8_t i = 0; i < 4; i++) {
    pinMode(_buttons[i].pin, _buttons[i].usePullup ? INPUT_PULLUP : INPUT);
    bool initial = digitalRead(_buttons[i].pin);
    _buttons[i].lastReading = initial;
    _buttons[i].stableState = initial;
  }
}

LcdUI::BtnEvent LcdUI::pollButtons() {
  uint32_t now = millis();
  static const BtnEvent events[4] = {
    BTN_EVT_UP, BTN_EVT_DOWN, BTN_EVT_OK, BTN_EVT_ESC
  };

  for (uint8_t i = 0; i < 4; i++) {
    bool reading = digitalRead(_buttons[i].pin);
    if (reading != _buttons[i].lastReading) {
      _buttons[i].lastChangeMs = now;
      _buttons[i].lastReading = reading;
    }

    if ((now - _buttons[i].lastChangeMs) >= BTN_DEBOUNCE_MS) {
      if (reading != _buttons[i].stableState) {
        _buttons[i].stableState = reading;
        if (reading == LOW) {
          return events[i];
        }
      }
    }
  }
  return BTN_EVT_NONE;
}

void LcdUI::update() {
  BtnEvent evt = pollButtons();
  if (evt != BTN_EVT_NONE) {
    handleEvent(evt);
    render();
    _lastRenderMs = millis();
    return;
  }

  uint32_t now = millis();
  if (_screen == SCREEN_MESSAGE && _msgExpireMs > 0 && now >= _msgExpireMs) {
    _msgExpireMs = 0;
    _screen = _returnScreen;
    render();
    _lastRenderMs = now;
    return;
  }

  if ((now - _lastRenderMs) >= RENDER_INTERVAL_MS) {
    if (_screen == SCREEN_LIVE_DATA || _screen == SCREEN_LOGGER ||
        _screen == SCREEN_STATUS || _screen == SCREEN_MENU) {
      render();
    }
    _lastRenderMs = now;
  }
}

void LcdUI::handleEvent(BtnEvent evt) {
  if (_screen == SCREEN_MESSAGE) {
    if (evt == BTN_EVT_OK || evt == BTN_EVT_ESC) {
      _msgExpireMs = 0;
      _screen = _returnScreen;
    }
    return;
  }

  switch (_screen) {
    case SCREEN_MENU:
      if (evt == BTN_EVT_UP) {
        _menuIndex = (_menuIndex == 0) ? (MENU_COUNT - 1) : (_menuIndex - 1);
      } else if (evt == BTN_EVT_DOWN) {
        _menuIndex = (_menuIndex + 1) % MENU_COUNT;
      } else if (evt == BTN_EVT_OK) {
        switch (_menuIndex) {
          case 0:
            if (ecuManager.isConnected()) {
              ecuPollingActive = false;
              if (xSemaphoreTake(klineMutex, pdMS_TO_TICKS(2000))) {
                ecuManager.disconnect();
                xSemaphoreGive(klineMutex);
              }
              showMessage("ECU Disconnected", "", 1500, SCREEN_MENU);
            } else {
              _connectModeIndex = 0;
              _screen = SCREEN_CONNECT_MODE;
            }
            break;
          case 1:
            _livePage = 0;
            _screen = SCREEN_LIVE_DATA;
            break;
          case 2:
            actionReadDtc();
            break;
          case 3:
            _screen = SCREEN_CLEAR_DTC_CONFIRM;
            break;
          case 4:
            _screen = SCREEN_ECU_INFO;
            break;
          case 5:
            _screen = SCREEN_LOGGER;
            break;
          case 6:
            actionTestHardware();
            break;
          case 7:
            _screen = SCREEN_STATUS;
            break;
        }
      }
      break;

    case SCREEN_CONNECT_MODE:
      if (evt == BTN_EVT_UP) {
        _connectModeIndex = (_connectModeIndex == 0) ? (CONNECT_MODE_COUNT - 1) : (_connectModeIndex - 1);
      } else if (evt == BTN_EVT_DOWN) {
        _connectModeIndex = (_connectModeIndex + 1) % CONNECT_MODE_COUNT;
      } else if (evt == BTN_EVT_OK) {
        InitMode mode = INIT_AUTO;
        if (_connectModeIndex == 1) mode = INIT_FAST;
        else if (_connectModeIndex == 2) mode = INIT_5BAUD;
        actionConnectEcu(mode);
      } else if (evt == BTN_EVT_ESC) {
        _screen = SCREEN_MENU;
      }
      break;

    case SCREEN_LIVE_DATA:
      if (evt == BTN_EVT_UP) {
        _livePage = (_livePage == 0) ? (LIVE_PAGE_COUNT - 1) : (_livePage - 1);
      } else if (evt == BTN_EVT_DOWN) {
        _livePage = (_livePage + 1) % LIVE_PAGE_COUNT;
      } else if (evt == BTN_EVT_ESC) {
        _screen = SCREEN_MENU;
      }
      break;

    case SCREEN_DTC_LIST:
      if (dtcCount > 0) {
        if (evt == BTN_EVT_UP) {
          _dtcIndex = (_dtcIndex == 0) ? (dtcCount - 1) : (_dtcIndex - 1);
        } else if (evt == BTN_EVT_DOWN) {
          _dtcIndex = (_dtcIndex + 1) % dtcCount;
        }
      }
      if (evt == BTN_EVT_OK) {
        actionReadDtc();
      } else if (evt == BTN_EVT_ESC) {
        _screen = SCREEN_MENU;
      }
      break;

    case SCREEN_CLEAR_DTC_CONFIRM:
      if (evt == BTN_EVT_OK) {
        actionClearDtc();
      } else if (evt == BTN_EVT_ESC) {
        _screen = SCREEN_MENU;
      }
      break;

    case SCREEN_LOGGER:
      if (evt == BTN_EVT_OK) {
        if (loggerRunning) {
          loggerRunning = false;
        } else {
          loggerBuffer.clear();
          loggerRunning = true;
        }
      } else if (evt == BTN_EVT_ESC) {
        _screen = SCREEN_MENU;
      }
      break;

    case SCREEN_ECU_INFO:
    case SCREEN_STATUS:
      if (evt == BTN_EVT_ESC || evt == BTN_EVT_OK) {
        _screen = SCREEN_MENU;
      }
      break;

    default:
      _screen = SCREEN_MENU;
      break;
  }
}

void LcdUI::render() {
  switch (_screen) {
    case SCREEN_MENU:              renderMenu(); break;
    case SCREEN_CONNECT_MODE:      renderConnectMode(); break;
    case SCREEN_LIVE_DATA:         renderLiveData(); break;
    case SCREEN_DTC_LIST:          renderDtcList(); break;
    case SCREEN_CLEAR_DTC_CONFIRM: renderClearDtcConfirm(); break;
    case SCREEN_ECU_INFO:          renderEcuInfo(); break;
    case SCREEN_LOGGER:            renderLogger(); break;
    case SCREEN_STATUS:            renderStatus(); break;
    case SCREEN_MESSAGE:
      writeLine(0, _msgLine0);
      writeLine(1, _msgLine1);
      break;
  }
}

void LcdUI::renderMenu() {
  const char* items[MENU_COUNT] = {
    ecuManager.isConnected() ? "Disconnect ECU" : "Connect ECU",
    "Live Data",
    "Read DTC",
    "Clear DTC",
    "ECU Info",
    "Data Logger",
    "Test K-Line HW",
    "System Status"
  };

  uint8_t secondIndex = (_menuIndex + 1) % MENU_COUNT;
  char line0[LCD_COLS + 1];
  char line1[LCD_COLS + 1];
  snprintf(line0, sizeof(line0), ">%s", items[_menuIndex]);
  snprintf(line1, sizeof(line1), " %s", items[secondIndex]);

  writeLine(0, line0);
  writeLine(1, line1);
}

void LcdUI::renderConnectMode() {
  const char* modes[CONNECT_MODE_COUNT] = {
    "Auto Init",
    "Fast Init",
    "5-Baud Init"
  };

  uint8_t secondIndex = (_connectModeIndex + 1) % CONNECT_MODE_COUNT;
  char line0[LCD_COLS + 1];
  char line1[LCD_COLS + 1];
  snprintf(line0, sizeof(line0), ">%s", modes[_connectModeIndex]);
  snprintf(line1, sizeof(line1), " %s", modes[secondIndex]);

  writeLine(0, line0);
  writeLine(1, line1);
}

void LcdUI::renderLiveData() {
  if (!ecuManager.isConnected()) {
    writeLine(0, "ECU Disconnected");
    writeLine(1, "Press ESC");
    return;
  }

  char line0[LCD_COLS + 1];
  char line1[LCD_COLS + 1];

  switch (_livePage) {
    case 0:
      snprintf(line0, sizeof(line0), "RPM : %4d", currentLiveData.rpm);
      snprintf(line1, sizeof(line1), "TPS : %.2fV %3u%%", currentLiveData.tps_volt, currentLiveData.throttle_pos);
      break;
    case 1:
      snprintf(line0, sizeof(line0), "ECT : %5.1f C", currentLiveData.ect_celsius);
      snprintf(line1, sizeof(line1), "IAT : %5.1f C", currentLiveData.iat_celsius);
      break;
    case 2:
      snprintf(line0, sizeof(line0), "MAP : %5.1f kPa", currentLiveData.map_kpa);
      snprintf(line1, sizeof(line1), "O2  : %4.2f V", currentLiveData.o2_volt);
      break;
    case 3:
      snprintf(line0, sizeof(line0), "BATT: %4.1f V", currentLiveData.battery_volt);
      snprintf(line1, sizeof(line1), "IACV: %3u %%", currentLiveData.iacv_pct);
      break;
    case 4:
      snprintf(line0, sizeof(line0), "TRIM: %+5.1f %%", currentLiveData.fuel_trim_pct);
      snprintf(line1, sizeof(line1), "SPD : %3u km/h", currentLiveData.vehicle_speed);
      break;
  }

  writeLine(0, line0);
  writeLine(1, line1);
}

void LcdUI::renderDtcList() {
  if (!ecuManager.isConnected()) {
    writeLine(0, "ECU Disconnected");
    writeLine(1, "Press ESC");
    return;
  }

  if (dtcCount == 0) {
    writeLine(0, "No DTC Found");
    writeLine(1, "OK:Scan ESC:Back");
    return;
  }

  if (_dtcIndex >= dtcCount) _dtcIndex = 0;

  const char* statusStr = "ACTIVE";
  if (dtcRecords[_dtcIndex].status == DTC_PENDING) statusStr = "PENDING";
  else if (dtcRecords[_dtcIndex].status == DTC_CLEARED) statusStr = "CLEARED";

  char line0[LCD_COLS + 1];
  char line1[LCD_COLS + 1];
  snprintf(line0, sizeof(line0), "DTC %u/%u: %s", _dtcIndex + 1, dtcCount, dtcRecords[_dtcIndex].code);
  snprintf(line1, sizeof(line1), "Status: %s", statusStr);

  writeLine(0, line0);
  writeLine(1, line1);
}

void LcdUI::renderClearDtcConfirm() {
  if (!ecuManager.isConnected()) {
    writeLine(0, "ECU Disconnected");
    writeLine(1, "Press ESC");
    return;
  }
  writeLine(0, "Clear All DTC?");
  writeLine(1, "OK:Yes   ESC:No");
}

void LcdUI::renderEcuInfo() {
  if (!ecuManager.isConnected()) {
    writeLine(0, "ECU Disconnected");
    writeLine(1, "Press ESC");
    return;
  }

  char line0[LCD_COLS + 1];
  char line1[LCD_COLS + 1];
  snprintf(line0, sizeof(line0), "%s", ecuInfo.part_number[0] ? ecuInfo.part_number : "Unknown PN");
  snprintf(line1, sizeof(line1), "FW:%s %s",
           ecuInfo.firmware_ver[0] ? ecuInfo.firmware_ver : "-",
           ecuManager.getStateString());

  writeLine(0, line0);
  writeLine(1, line1);
}

void LcdUI::renderLogger() {
  char line0[LCD_COLS + 1];
  char line1[LCD_COLS + 1];
  snprintf(line0, sizeof(line0), "Logger: %s", loggerRunning ? "RUNNING" : "STOPPED");
  snprintf(line1, sizeof(line1), "Samples:%3u/%u", loggerBuffer.count(), LOGGER_BUFFER_SIZE);

  writeLine(0, line0);
  writeLine(1, line1);
}

void LcdUI::renderStatus() {
  char line0[LCD_COLS + 1];
  char line1[LCD_COLS + 1];
  snprintf(line0, sizeof(line0), "BT:%s ECU:%s",
           btConnected ? "OK " : "NO ",
           ecuManager.isConnected() ? "CONN" : "DISC");
  snprintf(line1, sizeof(line1), "FW:%s %lus", FW_VERSION, millis() / 1000UL);

  writeLine(0, line0);
  writeLine(1, line1);
}

void LcdUI::showMessage(const char* line0, const char* line1, uint32_t durationMs, ScreenState nextScreen) {
  snprintf(_msgLine0, sizeof(_msgLine0), "%s", line0 ? line0 : "");
  snprintf(_msgLine1, sizeof(_msgLine1), "%s", line1 ? line1 : "");
  _returnScreen = nextScreen;
  _msgExpireMs = (durationMs > 0) ? (millis() + durationMs) : 0;
  _screen = SCREEN_MESSAGE;
  render();
}

void LcdUI::writeLine(uint8_t row, const char* text) {
  if (row >= LCD_ROWS) return;

  char padded[LCD_COLS + 1];
  size_t len = text ? strlen(text) : 0;
  for (uint8_t i = 0; i < LCD_COLS; i++) {
    padded[i] = (i < len) ? text[i] : ' ';
  }
  padded[LCD_COLS] = '\0';

  if (strncmp(_lastLine[row], padded, LCD_COLS) == 0) {
    return;
  }

  memcpy(_lastLine[row], padded, LCD_COLS + 1);
  _lcd.setCursor(0, row);
  _lcd.print(padded);
}

void LcdUI::actionConnectEcu(InitMode mode) {
  writeLine(0, "Connecting ECU..");
  writeLine(1, "Please wait");

  bool success = false;
  ecuPollingActive = false;
  if (xSemaphoreTake(klineMutex, pdMS_TO_TICKS(25000))) {
    success = ecuManager.connect(mode);
    if (success) {
      ecuInfo = ecuManager.getECUInfo();
      memset(&currentLiveData, 0, sizeof(currentLiveData));
      ecuPollingActive = true;
    }
    xSemaphoreGive(klineMutex);
  }

  if (success) {
    showMessage("ECU Connected!", ecuInfo.part_number, 1800, SCREEN_MENU);
  } else {
    showMessage("Connect Failed!", ecuManager.getDiagShortMessage(), 2500, SCREEN_MENU);
  }
}

void LcdUI::actionTestHardware() {
  if (ecuManager.isConnected()) {
    const KLineDiagInfo& d = ecuManager.getDiagInfo();
    char line1[LCD_COLS + 1];
    snprintf(line1, sizeof(line1), "TX:%s RX:%s",
             d.tx_inverted ? "INV" : "NRM",
             d.rx_inverted ? "INV" : "NRM");
    showMessage("ECU Active OK!", line1, 2500, SCREEN_MENU);
    return;
  }

  writeLine(0, "Testing 4N35 HW");
  writeLine(1, "Please wait...");

  KLineDiagInfo diag;
  bool ok = false;
  if (xSemaphoreTake(klineMutex, pdMS_TO_TICKS(3000))) {
    ok = ecuManager.runHardwareDiag(&diag);
    xSemaphoreGive(klineMutex);
  }

  if (ok) {
    char line1[LCD_COLS + 1];
    snprintf(line1, sizeof(line1), "TX:%s RX:%s",
             diag.tx_inverted ? "INV" : "NRM",
             diag.rx_inverted ? "INV" : "NRM");
    showMessage("4N35 Loopback OK", line1, 3000, SCREEN_MENU);
  } else {
    showMessage("HW Loopback FAIL", ecuManager.getDiagShortMessage(), 3000, SCREEN_MENU);
  }
}

void LcdUI::actionReadDtc() {
  if (!ecuManager.isConnected()) {
    showMessage("ECU Disconnected", "Connect first", 1500, SCREEN_MENU);
    return;
  }

  writeLine(0, "Reading DTC...");
  writeLine(1, "Please wait");

  bool success = false;
  if (xSemaphoreTake(klineMutex, pdMS_TO_TICKS(5000))) {
    success = ecuManager.readDTC(dtcRecords, &dtcCount);
    xSemaphoreGive(klineMutex);
  }

  if (success) {
    _dtcIndex = 0;
    _screen = SCREEN_DTC_LIST;
  } else {
    showMessage("Read DTC Failed", "Timeout/Error", 1800, SCREEN_MENU);
  }
}

void LcdUI::actionClearDtc() {
  if (!ecuManager.isConnected()) {
    showMessage("ECU Disconnected", "Connect first", 1500, SCREEN_MENU);
    return;
  }

  writeLine(0, "Clearing DTC...");
  writeLine(1, "Please wait");

  bool success = false;
  if (xSemaphoreTake(klineMutex, pdMS_TO_TICKS(5000))) {
    success = ecuManager.clearDTC();
    if (success) {
      dtcCount = 0;
    }
    xSemaphoreGive(klineMutex);
  }

  if (success) {
    showMessage("DTC Cleared!", "ECU Reset OK", 1800, SCREEN_MENU);
  } else {
    showMessage("Clear Failed!", "Try again", 1800, SCREEN_MENU);
  }
}
