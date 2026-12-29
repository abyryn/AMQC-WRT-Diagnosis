// ============================================
// WRT Garage — LCD 16x2 & Button UI Header
// Honda PGM-FI AI Diagnostic Tool (ESP32)
// ============================================
#ifndef LCD_UI_H
#define LCD_UI_H

#include <Arduino.h>
#include <LiquidCrystal.h>
#include "config.h"
#include "ecu_data.h"
#include "ecu_manager.h"
#include "ring_buffer.h"

class LcdUI {
public:
  LcdUI();

  void begin();
  void update();

private:
  enum ScreenState {
    SCREEN_MENU = 0,
    SCREEN_CONNECT_MODE,
    SCREEN_LIVE_DATA,
    SCREEN_DTC_LIST,
    SCREEN_CLEAR_DTC_CONFIRM,
    SCREEN_ECU_INFO,
    SCREEN_LOGGER,
    SCREEN_STATUS,
    SCREEN_MESSAGE
  };

  enum BtnEvent {
    BTN_EVT_NONE = 0,
    BTN_EVT_UP,
    BTN_EVT_DOWN,
    BTN_EVT_OK,
    BTN_EVT_ESC
  };

  struct ButtonState {
    uint8_t  pin;
    bool     usePullup;
    bool     lastReading;
    bool     stableState;
    uint32_t lastChangeMs;
  };

  LiquidCrystal _lcd;
  ScreenState   _screen;
  ScreenState   _returnScreen;

  uint8_t  _menuIndex;
  uint8_t  _connectModeIndex;
  uint8_t  _livePage;
  uint8_t  _dtcIndex;
  uint32_t _lastRenderMs;
  uint32_t _msgExpireMs;

  char _msgLine0[LCD_COLS + 1];
  char _msgLine1[LCD_COLS + 1];
  char _lastLine[LCD_ROWS][LCD_COLS + 1];

  ButtonState _buttons[4];

  void initButtons();
  BtnEvent pollButtons();
  void handleEvent(BtnEvent evt);
  void render();

  void renderMenu();
  void renderConnectMode();
  void renderLiveData();
  void renderDtcList();
  void renderClearDtcConfirm();
  void renderEcuInfo();
  void renderLogger();
  void renderStatus();

  void showMessage(const char* line0, const char* line1, uint32_t durationMs, ScreenState nextScreen);
  void writeLine(uint8_t row, const char* text);

  void actionConnectEcu(InitMode mode);
  void actionReadDtc();
  void actionClearDtc();
  void actionTestHardware();
};

#endif // LCD_UI_H
