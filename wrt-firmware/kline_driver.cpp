// ============================================
// WRT Garage — K-Line Driver Implementation
// Physical layer for Honda PGM-FI K-Line
// via 4N35 Optocoupler / Transceiver, UART2, 10400 bps
// ============================================
#include "kline_driver.h"
#include <driver/gpio.h>
#include <driver/uart.h>
#include <string.h>

KLineDriver::KLineDriver()
  : _connected(false),
    _initMode(INIT_FAST),
    _txInverted(KLINE_TX_INVERT_CFG == 1),
    _rxInverted(KLINE_RX_INVERT_CFG == 1),
    _rxUsePullup(true),
    _polarityLocked(false),
    _lastActivity(0),
    _lastTxLen(0) {
  memset(&_diag, 0, sizeof(_diag));
  _diag.hw_status = KLINE_HW_RX_STUCK_HIGH;
  _diag.tx_inverted = _txInverted;
  _diag.rx_inverted = _rxInverted;
  _diag.rx_use_pullup = true;
  _diag.rx_idle_high = true;
}

void KLineDriver::begin() {
  pinMode(KLINE_RX_PIN, INPUT_PULLUP);
  gpio_pullup_en((gpio_num_t)KLINE_RX_PIN);

  // Keep TX High-Z while idle/disconnected so neither active-HIGH nor active-LOW
  // 4N35 optocoupler LED conducts and accidentally pulls the motorcycle K-Line to 0V.
  releaseKLineIdle();

  _diag.rx_idle_high = (digitalRead(KLINE_RX_PIN) == HIGH);
  Serial.printf("[KLine] Driver initialized (RX idle=%s)\n",
                _diag.rx_idle_high ? "HIGH" : "LOW");
}

void KLineDriver::setPolarity(bool txInverted, bool rxInverted) {
  _txInverted = txInverted;
  _rxInverted = rxInverted;
  _polarityLocked = true;
  _diag.tx_inverted = txInverted;
  _diag.rx_inverted = rxInverted;
}

void KLineDriver::releaseKLineIdle() {
  Serial2.end();
  if (KLINE_TX_INVERT_CFG >= 0 || _diag.loopback_ok || _polarityLocked) {
    pinMode(KLINE_TX_PIN, OUTPUT);
    setKLineHigh();
  } else {
    pinMode(KLINE_TX_PIN, INPUT);
    gpio_pullup_dis((gpio_num_t)KLINE_TX_PIN);
  }
}

// ============================================
// AUTOMATIC HARDWARE LOOPBACK & POLARITY PROBE
// Detects all 4 combinations of (txInverted, rxInverted)
// and pull-up vs pull-down RX wiring in ~16 ms
// ============================================
bool KLineDriver::detectHardwarePolarity() {
  Serial2.end();

  // Test 1: Probe with internal RX pull-up enabled (standard common-emitter 4N35 / L9637D)
  pinMode(KLINE_TX_PIN, INPUT);
  gpio_pullup_dis((gpio_num_t)KLINE_TX_PIN);
  pinMode(KLINE_RX_PIN, INPUT_PULLUP);
  gpio_pullup_en((gpio_num_t)KLINE_RX_PIN);
  delay(5);

  int rxIdlePU = digitalRead(KLINE_RX_PIN);

  pinMode(KLINE_TX_PIN, OUTPUT);
  digitalWrite(KLINE_TX_PIN, HIGH);
  delay(4);
  int rxAtTxHighPU = digitalRead(KLINE_RX_PIN);

  digitalWrite(KLINE_TX_PIN, LOW);
  delay(4);
  int rxAtTxLowPU = digitalRead(KLINE_RX_PIN);

  // Immediately release TX to High-Z so K-Line returns to 12V idle
  pinMode(KLINE_TX_PIN, INPUT);
  gpio_pullup_dis((gpio_num_t)KLINE_TX_PIN);

  bool detected = false;

  if (rxAtTxHighPU != rxAtTxLowPU) {
    _rxUsePullup = true;
    // Whichever TX state moved RX away from its High-Z idle state is the ACTIVE (0V K-Line) state
    _txInverted = (rxAtTxHighPU != rxIdlePU);
    // At K-Line 12V idle, non-inverted UART expects RX = HIGH; if RX = LOW, RX is inverted
    _rxInverted = (rxIdlePU == LOW);
    _diag.hw_status = KLINE_HW_OK;
    _diag.loopback_ok = true;
    _diag.rx_idle_high = (rxIdlePU == HIGH);
    detected = true;
  } else {
    // Test 2: Probe without internal RX pull-up (emitter-follower 4N35 RX with external pull-down)
    pinMode(KLINE_RX_PIN, INPUT);
    gpio_pullup_dis((gpio_num_t)KLINE_RX_PIN);
    delay(4);

    int rxIdleNoPU = digitalRead(KLINE_RX_PIN);

    pinMode(KLINE_TX_PIN, OUTPUT);
    digitalWrite(KLINE_TX_PIN, HIGH);
    delay(4);
    int rxAtTxHighNoPU = digitalRead(KLINE_RX_PIN);

    digitalWrite(KLINE_TX_PIN, LOW);
    delay(4);
    int rxAtTxLowNoPU = digitalRead(KLINE_RX_PIN);

    pinMode(KLINE_TX_PIN, INPUT);
    gpio_pullup_dis((gpio_num_t)KLINE_TX_PIN);

    if (rxAtTxHighNoPU != rxAtTxLowNoPU) {
      _rxUsePullup = false;
      _txInverted = (rxAtTxHighNoPU != rxIdleNoPU);
      _rxInverted = (rxIdleNoPU == LOW);
      _diag.hw_status = KLINE_HW_OK;
      _diag.loopback_ok = true;
      _diag.rx_idle_high = (rxIdleNoPU == HIGH);
      detected = true;
    } else {
      // Restore RX pull-up and record diagnostic state
      _rxUsePullup = true;
      pinMode(KLINE_RX_PIN, INPUT_PULLUP);
      gpio_pullup_en((gpio_num_t)KLINE_RX_PIN);

      _diag.loopback_ok = false;
      _diag.rx_idle_high = (rxIdlePU == HIGH);
      _diag.hw_status = (rxIdlePU == LOW) ? KLINE_HW_RX_STUCK_LOW : KLINE_HW_RX_STUCK_HIGH;
      _txInverted = false;
      _rxInverted = (rxIdlePU == LOW);
    }
  }

  // Apply explicit compile-time overrides from config.h if configured (>= 0)
  if (KLINE_TX_INVERT_CFG >= 0) _txInverted = (KLINE_TX_INVERT_CFG == 1);
  if (KLINE_RX_INVERT_CFG >= 0) _rxInverted = (KLINE_RX_INVERT_CFG == 1);

  _diag.tx_inverted = _txInverted;
  _diag.rx_inverted = _rxInverted;
  _diag.rx_use_pullup = _rxUsePullup;

  if (detected) {
    pinMode(KLINE_TX_PIN, OUTPUT);
    setKLineHigh();
    Serial.printf("[KLine] HW Loopback OK -> txInv=%s, rxInv=%s, rxPullup=%s\n",
                  _txInverted ? "YES" : "NO",
                  _rxInverted ? "YES" : "NO",
                  _rxUsePullup ? "ON" : "OFF");
  } else {
    Serial.printf("[KLine] HW Loopback NOT detected (%s)\n", getDiagShortMessage());
  }

  return detected;
}

const char* KLineDriver::getDiagShortMessage() const {
  if (_diag.loopback_ok) {
    return "ECU No Response";
  }
  if (_diag.hw_status == KLINE_HW_RX_STUCK_LOW) {
    return "RX Stuck LOW 0V";
  }
  return "No 12V / Ign OFF";
}

void KLineDriver::initUart() {
  if (_rxUsePullup) {
    pinMode(KLINE_RX_PIN, INPUT_PULLUP);
  } else {
    pinMode(KLINE_RX_PIN, INPUT);
    gpio_pullup_dis((gpio_num_t)KLINE_RX_PIN);
  }

  // Pass _txInverted to Serial2.begin so TXD_INV matches idle level before GPIO matrix attach
  // (eliminates any microsecond glitch on K-Line), then set independent TX/RX inversion mask.
  Serial2.begin(KLINE_BAUDRATE, SERIAL_8N1, KLINE_RX_PIN, KLINE_TX_PIN, _txInverted);
  Serial2.setRxTimeout(1); // Flush RX FIFO after 1 UART symbol (~1ms at 10400 bps)

  uint32_t invMask = UART_SIGNAL_INV_DISABLE;
  if (_rxInverted) invMask |= UART_SIGNAL_RXD_INV;
  if (_txInverted) invMask |= UART_SIGNAL_TXD_INV;
  uart_set_line_inverse(UART_NUM_2, invMask);

  if (_rxUsePullup) {
    gpio_pullup_en((gpio_num_t)KLINE_RX_PIN);
  } else {
    gpio_pullup_dis((gpio_num_t)KLINE_RX_PIN);
  }

  flushRx();
}

bool KLineDriver::isGhostData(const uint8_t* data, size_t len) const {
  if (len == 0) return true;
  for (size_t i = 0; i < len; i++) {
    if (data[i] != 0x00 && data[i] != 0xFF) {
      return false;
    }
  }
  return true;
}

// ============================================
// FAST INIT (HONDA KEIHIN / SHINDENGEN K-LINE: 70ms LOW / 120ms HIGH)
// ============================================
bool KLineDriver::fastInit(int maxRetries) {
  if (maxRetries < 1) maxRetries = 1;

  Serial.printf("[KLine] Starting Fast Init (70ms LOW / 120ms HIGH, txInv=%s, rxInv=%s)...\n",
                _txInverted ? "YES" : "NO",
                _rxInverted ? "YES" : "NO");

  const uint8_t wakeup72[] = { 0xFE, 0x04, 0x72, 0x8C }; // Keihin ECU wakeup (strategy.md)
  const uint8_t wakeupFF[] = { 0xFE, 0x04, 0xFF, 0xFF }; // Universal Honda HDS broadcast wakeup
  const uint8_t initCmd[]  = { 0x72, 0x05, 0x00, 0xF0, 0x99 };
  const uint8_t hdsInit[]  = { 0x72, 0x05, 0x00, 0x00, 0x89 };

  for (int attempt = 1; attempt <= maxRetries; attempt++) {
    if (attempt > 1) {
      Serial.printf("[KLine] Retrying Fast Init (%d/%d)...\n", attempt, maxRetries);
    }

    // Step 0: End UART and hold K-Line cleanly HIGH (12V) for W5 >= 300ms
    // so ECU always detects a clean falling edge into the 70ms LOW pulse.
    Serial2.end();
    pinMode(KLINE_TX_PIN, OUTPUT);
    if (_rxUsePullup) {
      pinMode(KLINE_RX_PIN, INPUT_PULLUP);
    } else {
      pinMode(KLINE_RX_PIN, INPUT);
    }
    setKLineHigh();
    delay((attempt == 1) ? KLINE_IDLE_SETTLE_MS : KLINE_RETRY_DELAY_MS);

    // Step 1: Pull K-Line LOW for exact 70 ms
    setKLineLow();
    delay(KLINE_FAST_INIT_LOW_MS);

    // Step 2 & 3: Release K-Line HIGH and open UART2 immediately at the start of the
    // 120 ms HIGH window so total HIGH time before Wakeup start bit is exact 120 ms.
    uint32_t highStartMs = millis();
    setKLineHigh();
    initUart();
    uint32_t elapsedHigh = millis() - highStartMs;
    if (elapsedHigh < KLINE_FAST_INIT_HIGH_MS) {
      delay(KLINE_FAST_INIT_HIGH_MS - elapsedHigh);
    }
    flushRx();

    // Step 4: Wake Up Packet ([FE 04 72 8C] on attempt 1/3, [FE 04 FF FF] on attempt 2)
    const uint8_t* wakeupCmd = (attempt == 2) ? wakeupFF : wakeup72;
    Serial.printf("[KLine] Step 4: Sending Wake Up [%02X %02X %02X %02X]...\n",
                  wakeupCmd[0], wakeupCmd[1], wakeupCmd[2], wakeupCmd[3]);
    sendBytes(wakeupCmd, 4);

    // Listen up to 200 ms for optional [0E 04 72 7C] wakeup response.
    // Most Honda ECUs stay silent on 0xFE wakeup and require [72 05 00 F0 99] at ~200 ms!
    uint32_t wakeupSentMs = millis();
    uint8_t response[64];
    int wakeupLen = readHondaResponse(response, sizeof(response), KLINE_WAKEUP_WAIT_MS);
    bool wakeupValid = (wakeupLen >= 4);

    if (wakeupValid) {
      Serial.printf("[KLine] Wake Up ACK (%d bytes): ", wakeupLen);
      for (int i = 0; i < wakeupLen; i++) Serial.printf("%02X ", response[i]);
      Serial.println();
      delay(KLINE_INTER_FRAME_MS);
    } else {
      uint32_t waited = millis() - wakeupSentMs;
      if (waited < KLINE_WAKEUP_WAIT_MS) {
        delay(KLINE_WAKEUP_WAIT_MS - waited);
      }
    }

    // Step 5: Send Initialise Handshake [72 05 00 F0 99] -> Target response [02 04 00 FA]
    Serial.println("[KLine] Step 5: Sending Initialise [72 05 00 F0 99]...");
    flushRx();
    sendBytes(initCmd, sizeof(initCmd));

    int initLen = readHondaResponse(response, sizeof(response), 450);
    if (initLen >= 4) {
      Serial.printf("[KLine] Initialise ACK (%d bytes): ", initLen);
      for (int i = 0; i < initLen; i++) Serial.printf("%02X ", response[i]);
      Serial.println();

      _connected = true;
      _initMode = INIT_FAST;
      _lastActivity = millis();
      delay(KLINE_INTER_FRAME_MS);
      Serial.println("[KLine] Honda Keihin Fast Init SUCCESS (Full Handshake)");
      return true;
    }

    // Fallback A: Alternative Honda HDS Initialise [72 05 00 00 89]
    delay(KLINE_INTER_FRAME_MS);
    Serial.println("[KLine] Fallback: Trying HDS Init [72 05 00 00 89]...");
    flushRx();
    sendBytes(hdsInit, sizeof(hdsInit));
    int hdsLen = readHondaResponse(response, sizeof(response), 400);
    if (hdsLen >= 4) {
      _connected = true;
      _initMode = INIT_FAST;
      _lastActivity = millis();
      delay(KLINE_INTER_FRAME_MS);
      Serial.println("[KLine] Fast Init SUCCESS (HDS Handshake)");
      return true;
    }

    // Fallback B: Probe ECM ID [72 05 71 00 18] in case ECU woke silently
    delay(KLINE_INTER_FRAME_MS);
    sendHondaRequest(HONDA_TABLE_ECU_INFO, HONDA_SUB_ECM_ID);
    int probeLen = readHondaResponse(response, sizeof(response), 400);
    if (probeLen >= 4) {
      _connected = true;
      _initMode = INIT_FAST;
      _lastActivity = millis();
      delay(KLINE_INTER_FRAME_MS);
      Serial.println("[KLine] Fast Init SUCCESS (ECM ID Probe)");
      return true;
    }
  }

  Serial.println("[KLine] Fast Init FAILED (no valid ECU response)");
  _connected = false;
  return false;
}

// ============================================
// 5-BAUD INIT (ISO 9141-2)
// Fallback for older Honda ECUs (Supra X 125 FI KPH Gen1)
// ============================================
bool KLineDriver::fiveBaudInit() {
  Serial.printf("[KLine] Starting 5-Baud Init (txInv=%s, rxInv=%s)...\n",
                _txInverted ? "YES" : "NO",
                _rxInverted ? "YES" : "NO");

  Serial2.end();
  pinMode(KLINE_TX_PIN, OUTPUT);
  if (_rxUsePullup) {
    pinMode(KLINE_RX_PIN, INPUT_PULLUP);
  } else {
    pinMode(KLINE_RX_PIN, INPUT);
  }

  // W5 >= 400ms idle HIGH before 5-baud start bit
  setKLineHigh();
  delay(400);

  // Step 1: Send address 0x33 at 5 baud (200ms per bit)
  sendByte5Baud(0x33);

  // Step 2: Immediately switch to 10400 baud UART (ISO 9141 W1 can be as short as 25-60ms)
  initUart();

  // Step 3: Wait for ECU sync & keyword bytes (0x55, KW1, KW2)
  uint8_t response[16];
  int rxLen = readBytes(response, sizeof(response), 2500);

  int syncOffset = -1;
  for (int i = 0; i <= rxLen - 3; i++) {
    if (response[i] == 0x55) {
      syncOffset = i;
      break;
    }
  }

  if (syncOffset >= 0) {
    uint8_t kw1 = response[syncOffset + 1];
    uint8_t kw2 = response[syncOffset + 2];
    Serial.printf("[KLine] 5-Baud sync: 0x55, KW1=0x%02X, KW2=0x%02X\n", kw1, kw2);

    // Step 4: Send inverted KW2 as acknowledgment (W4 = 25..50ms)
    delay(30);
    uint8_t ack = (uint8_t)(~kw2);
    flushRx();
    sendBytes(&ack, 1);

    // Step 5: Wait for ECU inverted address 0xCC
    int ackLen = readBytes(response, 8, 1200);
    if (ackLen > 0) {
      _connected = true;
      _initMode = INIT_5BAUD;
      _lastActivity = millis();
      delay(KLINE_INTER_FRAME_MS);
      Serial.println("[KLine] 5-Baud Init SUCCESS");
      return true;
    }
  }

  Serial.println("[KLine] 5-Baud Init FAILED");
  _connected = false;
  return false;
}

// ============================================
// AUTO-DETECT INIT
// 1. Detect exact TX/RX 4N35 hardware polarity via loopback
// 2. Try Keihin Fast Init -> 5-Baud Init -> Fallback Polarity Matrix
// ============================================
bool KLineDriver::autoDetectInit() {
  Serial.println("[KLine] Auto-detect init...");

  bool hasManualLock = _polarityLocked;
  bool loopbackOk = hasManualLock ? true : detectHardwarePolarity();

  bool primaryTxInv = _txInverted;
  bool primaryRxInv = _rxInverted;

  // Attempt 1: Primary (auto-detected or configured) polarity Fast Init
  if (fastInit(KLINE_RETRY_COUNT)) return true;
  delay(350);

  // Attempt 2: 5-Baud Init with primary polarity (for Supra X 125 FI KPH)
  if (fiveBaudInit()) return true;

  // Attempt 3: If polarity was not manually locked, sweep remaining (txInv, rxInv) combinations
  // to cover non-echoing transceivers or asymmetrical 2x 4N35 optocoupler wiring
  if (!hasManualLock && (KLINE_TX_INVERT_CFG < 0 || KLINE_RX_INVERT_CFG < 0)) {
    const bool combos[4][2] = {
      { false, false }, // Standard non-inverted (L9637D / cathode TX + emitter RX)
      { true,  false }, // Common 2x 4N35 DIY: Anode-driven TX + Emitter-follower RX
      { true,  true  }, // Common 2x 4N35 DIY: Anode-driven TX + Common-emitter RX
      { false, true  }  // Cathode-driven TX + Common-emitter RX
    };

    int fallbackRetries = loopbackOk ? 1 : 2;
    for (int c = 0; c < 4; c++) {
      bool txInv = (KLINE_TX_INVERT_CFG >= 0) ? (KLINE_TX_INVERT_CFG == 1) : combos[c][0];
      bool rxInv = (KLINE_RX_INVERT_CFG >= 0) ? (KLINE_RX_INVERT_CFG == 1) : combos[c][1];

      if (txInv == primaryTxInv && rxInv == primaryRxInv) {
        continue; // Already tested in Attempt 1
      }

      _txInverted = txInv;
      _rxInverted = rxInv;
      _diag.tx_inverted = txInv;
      _diag.rx_inverted = rxInv;

      Serial.printf("[KLine] Trying fallback polarity (txInv=%s, rxInv=%s)...\n",
                    txInv ? "YES" : "NO", rxInv ? "YES" : "NO");
      if (fastInit(fallbackRetries)) {
        Serial.printf("[KLine] Connected with fallback polarity (txInv=%s, rxInv=%s)\n",
                      txInv ? "YES" : "NO", rxInv ? "YES" : "NO");
        return true;
      }
    }
  }

  // Restore primary polarity and release K-Line safely
  _txInverted = primaryTxInv;
  _rxInverted = primaryRxInv;
  _diag.tx_inverted = primaryTxInv;
  _diag.rx_inverted = primaryRxInv;
  releaseKLineIdle();

  Serial.printf("[KLine] Auto-detect FAILED — %s\n", getDiagShortMessage());
  return false;
}

// ============================================
// DATA TRANSFER
// ============================================
bool KLineDriver::sendBytes(const uint8_t* data, size_t len) {
  if (!Serial2 || len == 0) return false;

  _lastTxLen = (len <= sizeof(_lastTx)) ? len : sizeof(_lastTx);
  memcpy(_lastTx, data, _lastTxLen);

  // Transmit frame contiguously through hardware UART FIFO (zero FreeRTOS jitter)
#if KLINE_INTER_BYTE_MS > 0
  for (size_t i = 0; i < len; i++) {
    Serial2.write(data[i]);
    delay(KLINE_INTER_BYTE_MS);
  }
#else
  Serial2.write(data, len);
#endif
  Serial2.flush();
  uint32_t flushDoneUs = micros();

  // Allow 1 UART symbol (~960us) + optocoupler settle so RX timeout ISR pushes TX echo to Serial2
  delayMicroseconds(2000);

  // Drain local half-duplex TX echo immediately so even slow-4N35 distorted echo bytes
  // can never pollute the subsequent ECU response buffer.
  uint8_t echoBuf[64];
  size_t echoCount = 0;

  while (echoCount < sizeof(echoBuf)) {
    if (Serial2.available()) {
      // Guard against rare multi-ms RTOS preemption on non-echoing transceivers:
      // Honda ECU responses start with 0x02/0x0E, whereas tester requests start with 0x72/0xFE.
      if (echoCount == 0 && (micros() - flushDoneUs) > 4500) {
        int peekByte = Serial2.peek();
        if ((peekByte == 0x02 || peekByte == 0x0E) && data[0] != (uint8_t)peekByte) {
          break;
        }
      }

      echoBuf[echoCount++] = (uint8_t)Serial2.read();
      if (echoCount >= len && (micros() - flushDoneUs) >= 3200) {
        break;
      }
    } else {
      if ((micros() - flushDoneUs) >= 3200) {
        break;
      }
      delayMicroseconds(100);
    }
  }

  if (echoCount > 0) {
    _diag.echo_seen = true;
    _lastTxLen = 0; // Echo already consumed
  }

  _lastActivity = millis();
  return true;
}

int KLineDriver::readBytes(uint8_t* buffer, size_t maxLen, uint32_t timeoutMs) {
  uint32_t start = millis();
  size_t idx = 0;
  const uint32_t interByteTimeoutMs = 35;

  // Wait for first byte
  while ((millis() - start) < timeoutMs && !Serial2.available()) {
    delayMicroseconds(150);
  }

  // Read frame until inter-byte silence
  if (Serial2.available()) {
    uint32_t lastByteTime = millis();
    while (idx < maxLen && (millis() - lastByteTime) < interByteTimeoutMs) {
      if (Serial2.available()) {
        buffer[idx++] = (uint8_t)Serial2.read();
        lastByteTime = millis();
      } else {
        delayMicroseconds(150);
      }
    }
  }

  if (idx > 0 && isGhostData(buffer, idx)) {
    Serial.printf("[KLine] Ignored %u ghost/framing-error bytes (RX stuck LOW/HIGH)\n", (unsigned)idx);
    return 0;
  }

  if (idx > 0) _lastActivity = millis();
  return (int)idx;
}

int KLineDriver::skipEchoAndRead(uint8_t* buffer, size_t maxLen, uint32_t timeoutMs) {
  size_t outIdx = 0;

  // Consume any residual echo if sendBytes did not already drain it
  if (_lastTxLen > 0) {
    size_t echoMatched = 0;
    uint32_t echoStart = millis();
    const uint32_t echoWindowMs = 25;

    while (echoMatched < _lastTxLen && (millis() - echoStart) < echoWindowMs) {
      if (Serial2.available()) {
        uint8_t b = (uint8_t)Serial2.read();
        echoStart = millis();
        if (b == _lastTx[echoMatched]) {
          echoMatched++;
        } else if (b == 0x00 || b == 0xFF) {
          continue;
        } else {
          if (outIdx < maxLen) {
            buffer[outIdx++] = b;
          }
          break;
        }
      } else {
        delayMicroseconds(100);
      }
    }
    _lastTxLen = 0;
  }

  if (outIdx == 0) {
    uint32_t waitStart = millis();
    while ((millis() - waitStart) < timeoutMs && !Serial2.available()) {
      delayMicroseconds(150);
    }
  }

  if (outIdx > 0 || Serial2.available()) {
    uint32_t lastByteTime = millis();
    const uint32_t interByteTimeoutMs = 35;

    while (outIdx < maxLen && (millis() - lastByteTime) < interByteTimeoutMs) {
      if (Serial2.available()) {
        buffer[outIdx++] = (uint8_t)Serial2.read();
        lastByteTime = millis();
      } else {
        delayMicroseconds(150);
      }
    }
  }

  if (outIdx > 0 && isGhostData(buffer, outIdx)) {
    Serial.printf("[KLine] Ignored %u ghost bytes on RX (check 3.3V pull-up / K-Line 12V)\n", (unsigned)outIdx);
    return 0;
  }

  if (outIdx > 0) _lastActivity = millis();
  return (int)outIdx;
}

bool KLineDriver::sendAndReceive(const uint8_t* txData, size_t txLen,
                                  uint8_t* rxBuffer, size_t* rxLen,
                                  uint32_t timeoutMs) {
  uint32_t elapsed = millis() - _lastActivity;
  if (_lastActivity > 0 && elapsed < KLINE_INTER_FRAME_MS) {
    delay(KLINE_INTER_FRAME_MS - elapsed);
  }

  flushRx();
  if (!sendBytes(txData, txLen)) return false;

  int readCount = skipEchoAndRead(rxBuffer, 64, timeoutMs);
  *rxLen = (readCount > 0) ? (size_t)readCount : 0;
  return (*rxLen > 0);
}

// ============================================
// HONDA KEIHIN PROTOCOL FRAMING
// ============================================
bool KLineDriver::sendHondaRequest(uint8_t tableId, uint8_t subId,
                                    const uint8_t* extra, size_t extraLen) {
  if (5 + extraLen > 32) return false;

  // Enforce Honda P3 minimum inter-frame gap before sending next request
  uint32_t elapsed = millis() - _lastActivity;
  if (_lastActivity > 0 && elapsed < KLINE_INTER_FRAME_MS) {
    delay(KLINE_INTER_FRAME_MS - elapsed);
  }

  // Honda DLC frame format:
  // [0x72] [TotalLength] [Command/TableID] [SubID] [Extra...] [Checksum]
  uint8_t frame[32];
  size_t idx = 0;

  uint8_t totalLen = (uint8_t)(5 + extraLen);
  frame[idx++] = 0x72;
  frame[idx++] = totalLen;
  frame[idx++] = tableId;
  frame[idx++] = subId;

  if (extra && extraLen > 0) {
    memcpy(&frame[idx], extra, extraLen);
    idx += extraLen;
  }

  frame[idx] = calcChecksum(frame, idx, true);
  idx++;

  flushRx();
  return sendBytes(frame, idx);
}

int KLineDriver::readHondaResponse(uint8_t* buffer, size_t maxLen, uint32_t timeoutMs) {
  uint32_t startMs = millis();
  uint32_t lastByteMs = startMs;
  size_t len = 0;

  while ((millis() - startMs) < timeoutMs && len < maxLen) {
    if (Serial2.available()) {
      buffer[len++] = (uint8_t)Serial2.read();
      lastByteMs = millis();

      // Scan stream immediately for a valid length-prefixed Honda ECU frame (0x02 or 0x0E)
      if (len >= 4) {
        for (size_t offset = 0; offset + 4 <= len; offset++) {
          uint8_t hdr = buffer[offset];
          if (hdr == 0x02 || hdr == 0x0E) {
            uint8_t pktLen = buffer[offset + 1];
            if (pktLen >= 4 && pktLen <= 60 && (offset + pktLen) <= len) {
              uint8_t expected2Comp  = calcChecksum(buffer + offset, pktLen - 1, true);
              uint8_t expectedSimple = calcChecksum(buffer + offset, pktLen - 1, false);
              uint8_t actualCs = buffer[offset + pktLen - 1];

              if (actualCs == expected2Comp || actualCs == expectedSimple) {
                if (offset > 0) {
                  memmove(buffer, buffer + offset, pktLen);
                }
                _lastActivity = millis();
                _lastTxLen = 0;
                return (int)pktLen;
              }
            }
          }
        }
      }
    } else {
      // After 35ms of bus silence with partial bytes in buffer:
      // - If it's a valid non-0x72/0xFE frame, return it.
      // - If it's ghost framing noise or residual distorted TX echo, discard it and KEEP
      //   listening until timeoutMs so a real ECU response arriving at P2=40..60ms isn't missed!
      if (len > 0 && (millis() - lastByteMs) >= 35) {
        if (isGhostData(buffer, len)) {
          len = 0;
          continue;
        }
        if (_lastTxLen > 0 && len == _lastTxLen && memcmp(buffer, _lastTx, len) == 0) {
          len = 0;
          _lastTxLen = 0;
          continue;
        }
        if (len >= 4 && buffer[0] != 0x72 && buffer[0] != 0xFE) {
          uint8_t expected2Comp  = calcChecksum(buffer, len - 1, true);
          uint8_t expectedSimple = calcChecksum(buffer, len - 1, false);
          if (buffer[len - 1] == expected2Comp || buffer[len - 1] == expectedSimple) {
            _lastActivity = millis();
            return (int)len;
          }
        }
        // Discard stray pre-response echo/glitch bytes and continue waiting up to timeoutMs
        len = 0;
      }
      delayMicroseconds(150);
    }
  }

  if (len >= 4 && !isGhostData(buffer, len) && buffer[0] != 0x72 && buffer[0] != 0xFE) {
    uint8_t expected2Comp  = calcChecksum(buffer, len - 1, true);
    uint8_t expectedSimple = calcChecksum(buffer, len - 1, false);
    if (buffer[len - 1] == expected2Comp || buffer[len - 1] == expectedSimple) {
      _lastActivity = millis();
      return (int)len;
    }
    Serial.printf("[KLine] Checksum error (%u bytes): got 0x%02X, expected 0x%02X\n",
                  (unsigned)len, buffer[len - 1], expected2Comp);
    return -2;
  }

  return -1;
}

// ============================================
// UTILITIES
// ============================================
uint8_t KLineDriver::calcChecksum(const uint8_t* data, size_t len, bool twoComplement) {
  uint16_t sum = 0;
  for (size_t i = 0; i < len; i++) {
    sum += data[i];
  }
  if (twoComplement) {
    return (uint8_t)((0x100 - (sum & 0xFF)) & 0xFF);
  }
  return (uint8_t)(sum & 0xFF);
}

void KLineDriver::disconnect() {
  _connected = false;
  _polarityLocked = false;
  releaseKLineIdle();
  Serial.println("[KLine] Disconnected");
}

void KLineDriver::flushRx() {
  while (Serial2.available()) Serial2.read();
}

// ---- Private: Bit-bang helpers for init ----
void KLineDriver::setKLineLow() {
  digitalWrite(KLINE_TX_PIN, _txInverted ? HIGH : LOW);
}

void KLineDriver::setKLineHigh() {
  digitalWrite(KLINE_TX_PIN, _txInverted ? LOW : HIGH);
}

void KLineDriver::sendByte5Baud(uint8_t b) {
  // 5 baud = 200ms per bit
  // Start bit (LOW)
  setKLineLow();
  delay(KLINE_5BAUD_BIT_MS);

  // 8 data bits (LSB first)
  for (int i = 0; i < 8; i++) {
    if (b & (1 << i)) {
      setKLineHigh();
    } else {
      setKLineLow();
    }
    delay(KLINE_5BAUD_BIT_MS);
  }

  // Stop bit (HIGH)
  setKLineHigh();
  delay(KLINE_5BAUD_BIT_MS);
}
