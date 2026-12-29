// ============================================
// WRT Garage — ECU Manager Implementation
// High-level Honda PGM-FI (Keihin / Shindengen K-Line) ECU operations
// ============================================
#include "ecu_manager.h"
#include <stdio.h>
#include <string.h>

ECUManager::ECUManager()
  : _state(ECU_DISCONNECTED),
    _activeLiveSubTable(0),
    _isoPidStep(0),
    _liveProbeExhausted(false),
    _keepAliveFailures(0),
    _lastActivity(0),
    _lastKeepAlive(0) {
  memset(&_ecuInfo, 0, sizeof(_ecuInfo));
}

void ECUManager::begin() {
  _kline.begin();
  _state = ECU_DISCONNECTED;
  _activeLiveSubTable = 0;
  _isoPidStep = 0;
  _liveProbeExhausted = false;
  _keepAliveFailures = 0;
  Serial.println("[ECU] Manager initialized");
}

bool ECUManager::runHardwareDiag(KLineDiagInfo* outDiag) {
  bool ok = false;
  if (!isConnected()) {
    ok = _kline.detectHardwarePolarity();
  } else {
    ok = _kline.getDiagInfo().loopback_ok || _kline.getDiagInfo().echo_seen;
  }
  if (outDiag) {
    *outDiag = _kline.getDiagInfo();
  }
  return ok;
}

// ============================================
// CONNECTION MANAGEMENT
// ============================================
bool ECUManager::connect(InitMode mode) {
  if (isConnected()) {
    Serial.println("[ECU] Already connected");
    return true;
  }

  _state = ECU_CONNECTING;
  _activeLiveSubTable = 0;
  _isoPidStep = 0;
  _liveProbeExhausted = false;
  _keepAliveFailures = 0;
  memset(&_ecuInfo, 0, sizeof(_ecuInfo));

  Serial.printf("[ECU] Connecting (mode: %d)...\n", mode);

  bool success = false;
  switch (mode) {
    case INIT_FAST: {
      bool loopbackOk = _kline.detectHardwarePolarity();
      success = _kline.fastInit(KLINE_RETRY_COUNT);
      // If loopback wasn't detected, also try inverted TX combinations before giving up
      if (!success && !loopbackOk && KLINE_TX_INVERT_CFG < 0) {
        _kline.setPolarity(true, _kline.isRxInverted());
        success = _kline.fastInit(2);
        if (!success && KLINE_RX_INVERT_CFG < 0) {
          _kline.setPolarity(true, !_kline.isRxInverted());
          success = _kline.fastInit(2);
        }
      }
      break;
    }

    case INIT_5BAUD: {
      _kline.detectHardwarePolarity();
      success = _kline.fiveBaudInit();
      break;
    }

    case INIT_AUTO:
    default:
      success = _kline.autoDetectInit();
      break;
  }

  if (success) {
    _state = ECU_CONNECTED;
    _lastActivity = millis();
    _lastKeepAlive = millis();

    // STEPS 2 (strategy.md): Fast, session-safe ECM ID query (< 500ms so ECU never times out)
    readECUInfo(&_ecuInfo);
    Serial.printf("[ECU] Connected! ECM ID / Part: %s (FW: %s, txInv=%s, rxInv=%s)\n",
                  _ecuInfo.part_number,
                  _ecuInfo.firmware_ver,
                  _kline.isTxInverted() ? "YES" : "NO",
                  _kline.isRxInverted() ? "YES" : "NO");
  } else {
    _kline.disconnect();
    _state = ECU_ERROR;
    Serial.printf("[ECU] Connection failed (%s)\n", _kline.getDiagShortMessage());
  }

  return success;
}

void ECUManager::disconnect() {
  _kline.disconnect();
  _state = ECU_DISCONNECTED;
  _activeLiveSubTable = 0;
  _liveProbeExhausted = false;
  _keepAliveFailures = 0;
  _ecuInfo.connected = false;
  Serial.println("[ECU] Disconnected");
}

bool ECUManager::isConnected() {
  return (_state == ECU_CONNECTED || _state == ECU_BUSY) && _kline.isConnected();
}

// ============================================
// READ DTC
// ============================================
bool ECUManager::readDTC(DTCRecord* records, uint8_t* count) {
  if (!isConnected()) return false;

  _state = ECU_BUSY;
  *count = 0;

  if (_kline.getInitMode() == INIT_5BAUD) {
    // ISO 9141-2 Mode 03 Read DTC: [68 6A F1 03 C6]
    const uint8_t mode03[] = { 0x68, 0x6A, 0xF1, 0x03, 0xC6 };
    uint8_t rx[32];
    size_t rxLen = 0;
    if (_kline.sendAndReceive(mode03, sizeof(mode03), rx, &rxLen, 800) && rxLen >= 5) {
      _lastActivity = millis();
      _keepAliveFailures = 0;
      // Response: [48 6B 12 43 <DTC1_H> <DTC1_L> ... <CS>]
      for (size_t i = 4; i + 1 < rxLen - 1 && *count < MAX_DTC_COUNT; i += 2) {
        if (rx[i] == 0x00 && rx[i + 1] == 0x00) continue;
        dtcBytesToCode(rx[i], rx[i + 1], records[*count].code);
        records[*count].status = DTC_ACTIVE;
        records[*count].timestamp = millis();
        (*count)++;
      }
      _state = ECU_CONNECTED;
      return true;
    }
    _state = ECU_CONNECTED;
    return false;
  }

  // Primary Honda Keihin DTC Table: [72 05 73 00 16]
  _kline.sendHondaRequest(HONDA_TABLE_DTC, 0x00);

  uint8_t response[128];
  int rxLen = _kline.readHondaResponse(response, sizeof(response), 700);

  if (rxLen >= 5) {
    parseDTCResponse(response, rxLen, records, count);
    _lastActivity = millis();
    _keepAliveFailures = 0;

    // Also check Table 0x74 Sub 0x01 if Table 0x73 had 0 codes
    if (*count == 0) {
      _kline.sendHondaRequest(HONDA_TABLE_CLEAR_DTC, 0x01);
      int altLen = _kline.readHondaResponse(response, sizeof(response), 500);
      if (altLen > 5) {
        parseDTCResponse(response, altLen, records, count);
        _lastActivity = millis();
      }
    }

    Serial.printf("[ECU] DTC read complete: %u codes found\n", *count);
    _state = ECU_CONNECTED;
    return true;
  }

  Serial.println("[ECU] DTC read failed");
  _state = ECU_CONNECTED;
  return false;
}

// ============================================
// CLEAR DTC
// ============================================
bool ECUManager::clearDTC() {
  if (!isConnected()) return false;

  _state = ECU_BUSY;
  uint8_t response[32];

  if (_kline.getInitMode() == INIT_5BAUD) {
    // ISO 9141-2 Mode 04 Clear DTC: [68 6A F1 04 C7]
    const uint8_t mode04[] = { 0x68, 0x6A, 0xF1, 0x04, 0xC7 };
    size_t rxLen = 0;
    bool ok = _kline.sendAndReceive(mode04, sizeof(mode04), response, &rxLen, 800) && rxLen >= 4;
    if (ok) {
      _lastActivity = millis();
      _keepAliveFailures = 0;
    }
    _state = ECU_CONNECTED;
    return ok;
  }

  // Primary Honda Keihin Clear DTC command: [72 05 60 01 28]
  _kline.sendHondaRequest(HONDA_CMD_CLEAR_DTC, 0x01);
  int rxLen = _kline.readHondaResponse(response, sizeof(response), 600);

  if (rxLen >= 4) {
    Serial.println("[ECU] DTC cleared successfully (0x60 0x01)");
    _lastActivity = millis();
    _keepAliveFailures = 0;
    _state = ECU_CONNECTED;
    return true;
  }

  // Fallback Clear DTC command: [72 05 74 00 15]
  _kline.sendHondaRequest(HONDA_TABLE_CLEAR_DTC, 0x00);
  rxLen = _kline.readHondaResponse(response, sizeof(response), 600);

  _state = ECU_CONNECTED;

  if (rxLen >= 4) {
    Serial.println("[ECU] DTC cleared successfully (0x74 0x00)");
    _lastActivity = millis();
    _keepAliveFailures = 0;
    return true;
  }

  Serial.println("[ECU] DTC clear failed");
  return false;
}

// ============================================
// ISO 9141-2 (5-BAUD) LIVE DATA & PID QUERY
// ============================================
bool ECUManager::queryIso9141Pid(uint8_t pid, uint8_t* resp, size_t* respLen) {
  uint8_t req[6] = { 0x68, 0x6A, 0xF1, 0x01, pid, 0x00 };
  req[5] = _kline.calcChecksum(req, 5, false); // ISO 9141 uses 8-bit simple sum checksum
  if (!_kline.sendAndReceive(req, sizeof(req), resp, respLen, 500)) {
    return false;
  }
  return (*respLen >= 6 && resp[3] == 0x41 && resp[4] == pid);
}

bool ECUManager::readLiveDataIso9141(LiveData* data) {
  uint8_t resp[32];
  size_t respLen = 0;
  bool gotAny = false;

  // Always poll RPM (PID 0x0C) on every tick + 1 rotating secondary sensor PID
  if (queryIso9141Pid(0x0C, resp, &respLen) && respLen >= 7) {
    data->rpm = (int16_t)((((uint16_t)resp[5] << 8) | resp[6]) / 4);
    gotAny = true;
  }

  const uint8_t secondaryPids[5] = { 0x11, 0x05, 0x0F, 0x0B, 0x0D };
  uint8_t pid = secondaryPids[_isoPidStep % 5];
  _isoPidStep = (_isoPidStep + 1) % 5;

  if (queryIso9141Pid(pid, resp, &respLen) && respLen >= 6) {
    gotAny = true;
    switch (pid) {
      case 0x11: // Throttle position
        data->throttle_pos = (uint8_t)(resp[5] * 100 / 255);
        data->tps_volt = resp[5] * 5.0f / 255.0f;
        break;
      case 0x05: // ECT
        data->ect_celsius = (float)resp[5] - 40.0f;
        break;
      case 0x0F: // IAT
        data->iat_celsius = (float)resp[5] - 40.0f;
        break;
      case 0x0B: // MAP
        data->map_kpa = (float)resp[5];
        break;
      case 0x0D: // Vehicle speed
        data->vehicle_speed = resp[5];
        break;
    }
  }

  if (gotAny) {
    data->timestamp_ms = millis();
    _lastActivity = millis();
    _keepAliveFailures = 0;
  }
  return gotAny;
}

// ============================================
// READ LIVE DATA (Table 0x11 -> 0x17 -> 0x10 -> 0xD1 -> 0x20)
// ============================================
bool ECUManager::readLiveData(LiveData* data) {
  if (!isConnected()) return false;

  if (_kline.getInitMode() == INIT_5BAUD) {
    return readLiveDataIso9141(data);
  }

  uint8_t response[64];
  int rxLen = -1;

  // Fast path: poll previously locked active sub-table
  if (_activeLiveSubTable != 0) {
    _kline.sendHondaRequest(HONDA_TABLE_LIVE, _activeLiveSubTable);
    rxLen = _kline.readHondaResponse(response, sizeof(response), 450);
    if (rxLen >= 4) {
      _lastActivity = millis();
      _keepAliveFailures = 0;
    }
    if (rxLen > 6) {
      parseLiveDataResponse(response, rxLen, _activeLiveSubTable, data);
      data->timestamp_ms = millis();
      return true;
    }
    return false;
  }

  if (_liveProbeExhausted) {
    return false;
  }

  // Probe candidate Honda Keihin / Shindengen Live Data sub-tables in priority order
  const uint8_t candidateTables[] = {
    HONDA_SUB_LIVE_11, // [72 05 71 11 07] - Standard Keihin/Shindengen (sport & matic)
    HONDA_SUB_LIVE_17, // [72 05 71 17 01] - Compact matic/cub table (BeAT/Vario/Scoopy/Supra)
    HONDA_SUB_LIVE_10, // [72 05 71 10 08] - Legacy Keihin PGM-FI
    HONDA_SUB_LIVE_D1, // [72 05 71 D1 47] - Newer Euro-4/5 eSP+ table
    HONDA_SUB_LIVE_20  // [72 05 71 20 F8] - Alternative Keihin table
  };

  uint8_t rejectedCount = 0;

  for (size_t i = 0; i < sizeof(candidateTables); i++) {
    uint8_t sub = candidateTables[i];
    _kline.sendHondaRequest(HONDA_TABLE_LIVE, sub);
    rxLen = _kline.readHondaResponse(response, sizeof(response), 450);

    if (rxLen >= 4) {
      // Any valid checksummed ECU reply (even a 5-byte reject 02 05 71 xx CS) proves active session
      _lastActivity = millis();
      _keepAliveFailures = 0;

      if (rxLen > 6 && response[2] == HONDA_TABLE_LIVE && response[3] == sub) {
        _activeLiveSubTable = sub;
        Serial.printf("[ECU] Live Data locked to Table 0x%02X (%d bytes)\n", sub, rxLen);
        parseLiveDataResponse(response, rxLen, sub, data);
        data->timestamp_ms = millis();
        return true;
      }
      rejectedCount++;
    }
  }

  if (rejectedCount == sizeof(candidateTables)) {
    Serial.println("[ECU] All standard 0x71 live sub-tables rejected by this ECU; keeping session via keep-alive");
    _liveProbeExhausted = true;
  }

  return false;
}

// ============================================
// READ FREEZE FRAME
// ============================================
bool ECUManager::readFreezeFrame(FreezeFrame* frame) {
  if (!isConnected()) return false;

  _kline.sendHondaRequest(HONDA_TABLE_FREEZE, 0x00);

  uint8_t response[64];
  int rxLen = _kline.readHondaResponse(response, sizeof(response), 600);

  if (rxLen >= 4) {
    _lastActivity = millis();
    _keepAliveFailures = 0;
  }

  if (rxLen > 6) {
    parseFreezeFrameResponse(response, rxLen, frame);
    return true;
  }

  return false;
}

// ============================================
// READ ECU INFO (STEPS 2: Fast Session-Safe ECM ID)
// ============================================
bool ECUManager::readECUInfo(ECUInfo* info) {
  if (!_kline.isConnected()) return false;

  if (_kline.getInitMode() == INIT_5BAUD) {
    strcpy(info->part_number, "ISO9141-PGMFI");
    strcpy(info->firmware_ver, "1.0");
    info->connected = true;
    info->protocol = 0;
    info->init_mode = INIT_5BAUD;
    _ecuInfo = *info;
    _lastActivity = millis();
    return true;
  }

  uint8_t response[64];

  // Primary Honda Keihin Request ECM ID: [72 05 71 00 18]
  // Expected response: [02 0F 71 00 <5-byte ECM ID> ... <CS>]
  _kline.sendHondaRequest(HONDA_TABLE_ECU_INFO, HONDA_SUB_ECM_ID);
  int rxLen = _kline.readHondaResponse(response, sizeof(response), 450);

  if (rxLen >= 4) {
    _lastActivity = millis();
    _keepAliveFailures = 0;
  }

  if (rxLen >= 9 && response[2] == HONDA_TABLE_ECU_INFO) {
    parseECUInfoResponse(response, rxLen, 4, info);
    info->connected = true;
    info->protocol = 0;
    info->init_mode = _kline.getInitMode();
    _ecuInfo = *info;
    return true;
  }

  // Fast Fallback: Table 0x71 Sub 0x01 ([72 05 71 01 17]) — stays < 800ms total so ECU never sleeps
  _kline.sendHondaRequest(HONDA_TABLE_ECU_INFO, 0x01);
  rxLen = _kline.readHondaResponse(response, sizeof(response), 350);

  if (rxLen >= 4) {
    _lastActivity = millis();
    _keepAliveFailures = 0;
  }

  if (rxLen >= 9 && response[2] == HONDA_TABLE_ECU_INFO) {
    parseECUInfoResponse(response, rxLen, 4, info);
    info->connected = true;
    info->protocol = 0;
    info->init_mode = _kline.getInitMode();
    _ecuInfo = *info;
    return true;
  }

  // Connected via valid handshake, but ECU did not expose ECM ID table
  strcpy(info->part_number, "KEIHIN-PGMFI");
  strcpy(info->firmware_ver, "1.0");
  info->connected = true;
  info->protocol = 0;
  info->init_mode = _kline.getInitMode();
  _ecuInfo = *info;
  return false;
}

// ============================================
// KEEP-ALIVE (Prevents Honda ECU 2-second idle sleep)
// ============================================
bool ECUManager::sendKeepAlive() {
  if (!isConnected()) return false;

  uint32_t now = millis();
  if ((now - _lastActivity) < KLINE_KEEPALIVE_MS) {
    _lastKeepAlive = now;
    return true;
  }
  if ((now - _lastKeepAlive) < KLINE_KEEPALIVE_MS) {
    return true;
  }

  _lastKeepAlive = now;

  if (_kline.getInitMode() == INIT_5BAUD) {
    uint8_t resp[32];
    size_t respLen = 0;
    if (queryIso9141Pid(0x00, resp, &respLen)) {
      _lastActivity = millis();
      _keepAliveFailures = 0;
      return true;
    }
  } else {
    uint8_t response[64];

    // Universal Honda Keihin/Shindengen keep-alive: [72 05 71 00 18], fallback [72 05 00 F0 99]
    _kline.sendHondaRequest(HONDA_TABLE_ECU_INFO, HONDA_SUB_ECM_ID);
    int rxLen = _kline.readHondaResponse(response, sizeof(response), 350);

    if (rxLen < 4) {
      const uint8_t initKeepAlive[] = { 0x72, 0x05, 0x00, 0xF0, 0x99 };
      delay(KLINE_INTER_FRAME_MS);
      _kline.flushRx();
      _kline.sendBytes(initKeepAlive, sizeof(initKeepAlive));
      rxLen = _kline.readHondaResponse(response, sizeof(response), 350);
    }

    if (rxLen >= 4) {
      _lastActivity = millis();
      _keepAliveFailures = 0;
      return true;
    }
  }

  _keepAliveFailures++;
  Serial.printf("[ECU] Keep-alive missed (%u/3)\n", _keepAliveFailures);

  if (_keepAliveFailures >= 3) {
    Serial.println("[ECU] Keep-alive failed 3x, disconnecting...");
    disconnect();
    return false;
  }

  return true;
}

// ============================================
// RAW TERMINAL
// ============================================
int ECUManager::sendRawCommand(const uint8_t* cmd, size_t len, uint8_t* response, size_t maxLen) {
  if (!isConnected()) return -1;

  size_t rxLen = 0;
  if (_kline.sendAndReceive(cmd, len, response, &rxLen, KLINE_TIMEOUT_MS)) {
    _lastActivity = millis();
    _keepAliveFailures = 0;
    return (int)rxLen;
  }
  return 0;
}

// ============================================
// STATUS
// ============================================
const char* ECUManager::getStateString() {
  switch (_state) {
    case ECU_DISCONNECTED: return "DISCONNECTED";
    case ECU_CONNECTING:   return "CONNECTING";
    case ECU_CONNECTED:    return "CONNECTED";
    case ECU_ERROR:        return "ERROR";
    case ECU_BUSY:         return "BUSY";
    default:               return "UNKNOWN";
  }
}

// ============================================
// HONDA KEIHIN DATA PARSERS
// ============================================

void ECUManager::parseDTCResponse(const uint8_t* data, size_t len, DTCRecord* records, uint8_t* count) {
  if (len <= 5) return; // 5-byte frame [02 05 73 00 86] = 0 DTCs

  size_t offset = 4;
  size_t payloadEnd = len - 1;

  while (offset + 1 < payloadEnd && *count < MAX_DTC_COUNT) {
    uint8_t dtcHigh = data[offset];
    uint8_t dtcLow  = data[offset + 1];

    if (dtcHigh == 0x00 && dtcLow == 0x00) {
      offset += 2;
      continue;
    }

    char codeBuf[8];
    dtcBytesToCode(dtcHigh, dtcLow, codeBuf);
    bool exists = false;
    for (uint8_t i = 0; i < *count; i++) {
      if (strcmp(records[i].code, codeBuf) == 0) {
        exists = true;
        break;
      }
    }

    if (!exists) {
      strncpy(records[*count].code, codeBuf, sizeof(records[*count].code));
      records[*count].code[sizeof(records[*count].code) - 1] = '\0';

      if (offset + 2 < payloadEnd) {
        uint8_t statusByte = data[offset + 2];
        records[*count].status = (statusByte & 0x80) ? DTC_ACTIVE : DTC_PENDING;
      } else {
        records[*count].status = DTC_ACTIVE;
      }
      records[*count].timestamp = millis();
      (*count)++;
    }

    offset += (offset + 2 < payloadEnd) ? 3 : 2;
  }
}

void ECUManager::parseLiveDataResponse(const uint8_t* data, size_t len, uint8_t subTable, LiveData* out) {
  if (len < 10) return;

  const size_t payloadEnd = len - 1;

  // [4..5]: Engine Speed (RPM, 16-bit big-endian)
  if (5 < payloadEnd) {
    uint16_t rawRpm = ((uint16_t)data[4] << 8) | data[5];
    out->rpm = (rawRpm > 20000) ? (int16_t)(rawRpm / 4) : (int16_t)rawRpm;
  }

  // [6]: TPS Voltage (0..255 -> 0..5.0V), [7]: TPS Opening (0.5% per bit)
  if (6 < payloadEnd) {
    out->tps_volt = (data[6] == 0xFF) ? 0.0f : (data[6] * 5.0f / 255.0f);
  }
  if (7 < payloadEnd) {
    uint16_t pct = (data[7] == 0xFF) ? 0 : (data[7] / 2);
    if (pct > 100) pct = 100;
    out->throttle_pos = (uint8_t)pct;
  }

  // [8]: ECT/EOT Voltage, [9]: ECT/EOT Temp (raw - 40 °C)
  if (9 < payloadEnd) {
    if (data[8] == 0xFF && data[9] == 0xFF) {
      out->ect_celsius = 0.0f;
    } else {
      out->ect_celsius = (float)data[9] - 40.0f;
    }
  }

  // [10]: IAT Voltage, [11]: IAT Temp (raw - 40 °C; 0xFF = not equipped)
  if (11 < payloadEnd) {
    if (data[10] == 0xFF && data[11] == 0xFF) {
      out->iat_celsius = 0.0f;
    } else {
      out->iat_celsius = (float)data[11] - 40.0f;
    }
  }

  // [12]: MAP Voltage, [13]: MAP Pressure kPa (0xFF = not equipped)
  if (13 < payloadEnd) {
    if (data[12] == 0xFF && data[13] == 0xFF) {
      out->map_kpa = 0.0f;
    } else {
      out->map_kpa = (float)data[13];
    }
  }

  if (subTable == HONDA_SUB_LIVE_17) {
    if (14 < payloadEnd) {
      out->battery_volt = (data[14] == 0xFF) ? 0.0f : (data[14] * 0.1f);
    }
    if (17 < payloadEnd) {
      out->fuel_trim_pct = ((float)data[17] - 128.0f) * 100.0f / 128.0f;
    }
    if (19 < payloadEnd) {
      out->o2_volt = (data[19] == 0xFF) ? 0.0f : (data[19] * 5.0f / 255.0f);
    }
    if (20 < payloadEnd) {
      out->vehicle_speed = (data[20] == 0xFF) ? 0 : data[20];
    }
    if (21 < payloadEnd) {
      out->iacv_pct = (data[21] == 0xFF) ? 0 : (uint8_t)(data[21] * 100 / 255);
    }
  } else {
    if (16 < payloadEnd) {
      out->battery_volt = (data[16] == 0xFF) ? 0.0f : (data[16] * 0.1f);
    }
    if (19 < payloadEnd) {
      out->vehicle_speed = (data[19] == 0xFF) ? 0 : data[19];
    }
    if (20 < payloadEnd) {
      out->fuel_trim_pct = ((float)data[20] - 128.0f) * 100.0f / 128.0f;
    }
    if (21 < payloadEnd) {
      out->o2_volt = (data[21] == 0xFF) ? 0.0f : (data[21] * 5.0f / 255.0f);
    }
    if (22 < payloadEnd) {
      out->iacv_pct = (data[22] == 0xFF) ? 0 : (uint8_t)(data[22] * 100 / 255);
    }
  }
}

void ECUManager::parseFreezeFrameResponse(const uint8_t* data, size_t len, FreezeFrame* out) {
  if (len < 9) return;
  size_t d = 4;
  size_t payloadEnd = len - 1;

  if (d + 1 < payloadEnd) {
    dtcBytesToCode(data[d], data[d + 1], out->dtc_trigger);
    d += 2;
  }
  if (d + 1 < payloadEnd) {
    uint16_t rawRpm = ((uint16_t)data[d] << 8) | data[d + 1];
    out->rpm_at_trigger = (rawRpm > 20000) ? (int16_t)(rawRpm / 4) : (int16_t)rawRpm;
    d += 2;
  }
  if (d < payloadEnd) {
    out->ect_at_trigger = (float)data[d] - 40.0f;
    d++;
  }
  if (d < payloadEnd) {
    out->iat_at_trigger = (float)data[d] - 40.0f;
    d++;
  }
  if (d < payloadEnd) {
    out->load_at_trigger = data[d] * 100 / 255;
    d++;
  }

  out->timestamp = millis();
}

void ECUManager::parseECUInfoResponse(const uint8_t* data, size_t len, size_t payloadOffset, ECUInfo* out) {
  if (len <= payloadOffset + 1) return;

  const size_t payloadEnd = len - 1;
  const size_t avail = payloadEnd - payloadOffset;

  size_t asciiCount = 0;
  for (size_t i = payloadOffset; i < payloadEnd; i++) {
    if (data[i] >= 0x21 && data[i] <= 0x7E) {
      asciiCount++;
    } else {
      break;
    }
  }

  if (asciiCount >= 5) {
    size_t copyLen = (asciiCount < sizeof(out->part_number) - 1) ? asciiCount : (sizeof(out->part_number) - 1);
    memcpy(out->part_number, &data[payloadOffset], copyLen);
    out->part_number[copyLen] = '\0';
    strcpy(out->firmware_ver, "1.0");
    return;
  }

  if (avail >= 5) {
    const uint8_t* id = &data[payloadOffset];
    snprintf(out->part_number, sizeof(out->part_number),
             "%02X-%02X-%02X-%02X-%02X",
             id[0], id[1], id[2], id[3], id[4]);
    snprintf(out->firmware_ver, sizeof(out->firmware_ver),
             "%02X.%02X", id[3], id[4]);
  } else {
    size_t pos = 0;
    for (size_t i = 0; i < avail && pos + 3 < sizeof(out->part_number); i++) {
      pos += snprintf(out->part_number + pos, sizeof(out->part_number) - pos,
                      (i == 0) ? "%02X" : "-%02X", data[payloadOffset + i]);
    }
    strcpy(out->firmware_ver, "1.0");
  }
}

void ECUManager::dtcBytesToCode(uint8_t high, uint8_t low, char* codeStr) {
  uint16_t raw = ((uint16_t)high << 8) | low;

  char typeChar;
  switch ((raw >> 14) & 0x03) {
    case 0: typeChar = 'P'; break;
    case 1: typeChar = 'C'; break;
    case 2: typeChar = 'B'; break;
    case 3: typeChar = 'U'; break;
    default: typeChar = 'P'; break;
  }

  uint8_t d2 = (raw >> 12) & 0x03;
  uint8_t d3 = (raw >> 8) & 0x0F;
  uint8_t d4 = (raw >> 4) & 0x0F;
  uint8_t d5 = raw & 0x0F;

  sprintf(codeStr, "%c%d%X%X%X", typeChar, d2, d3, d4, d5);
}
