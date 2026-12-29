// ============================================
// WRT Garage — K-Line Driver Header
// Physical layer for Honda PGM-FI K-Line
// ============================================
#ifndef KLINE_DRIVER_H
#define KLINE_DRIVER_H

#include <Arduino.h>
#include "config.h"
#include "ecu_data.h"

enum KLineHwStatus {
  KLINE_HW_OK = 0,          // Loopback verified (12V K-Line + TX/RX optocoupler OK)
  KLINE_HW_RX_STUCK_LOW,    // RX GPIO16 stuck at 0V (check 3.3V pull-up / RX opto)
  KLINE_HW_RX_STUCK_HIGH    // RX GPIO16 stuck at 3.3V (no 12V DLC / ignition OFF / TX open)
};

struct KLineDiagInfo {
  KLineHwStatus hw_status;
  bool loopback_ok;
  bool tx_inverted;
  bool rx_inverted;
  bool rx_use_pullup;
  bool rx_idle_high;
  bool echo_seen;
};

class KLineDriver {
public:
  KLineDriver();

  void begin();

  // Hardware self-test & automatic independent TX/RX optocoupler polarity detection
  bool detectHardwarePolarity();

  // Initialization sequences
  bool fastInit(int maxRetries = KLINE_RETRY_COUNT);
  bool fiveBaudInit();
  bool autoDetectInit();

  // Data transfer
  bool sendBytes(const uint8_t* data, size_t len);
  int  readBytes(uint8_t* buffer, size_t maxLen, uint32_t timeoutMs = KLINE_TIMEOUT_MS);
  bool sendAndReceive(const uint8_t* txData, size_t txLen, uint8_t* rxBuffer, size_t* rxLen, uint32_t timeoutMs = KLINE_TIMEOUT_MS);

  // Honda protocol framing
  bool sendHondaRequest(uint8_t tableId, uint8_t subId, const uint8_t* extra = nullptr, size_t extraLen = 0);
  int  readHondaResponse(uint8_t* buffer, size_t maxLen, uint32_t timeoutMs = KLINE_TIMEOUT_MS);

  // Utilities & diagnostics
  uint8_t calcChecksum(const uint8_t* data, size_t len, bool twoComplement = true);
  bool    isConnected() const { return _connected; }
  uint8_t getInitMode() const { return _initMode; }
  bool    isInverted() const { return _txInverted || _rxInverted; }
  bool    isTxInverted() const { return _txInverted; }
  bool    isRxInverted() const { return _rxInverted; }
  void    setPolarity(bool txInverted, bool rxInverted);
  void    setInverted(bool inverted) { setPolarity(inverted, inverted); }
  const KLineDiagInfo& getDiagInfo() const { return _diag; }
  const char* getDiagShortMessage() const;
  void    disconnect();
  void    flushRx();

private:
  bool          _connected;
  uint8_t       _initMode;      // 0=fast, 1=5baud
  bool          _txInverted;    // Independent TX polarity for 4N35 optocoupler variants
  bool          _rxInverted;    // Independent RX polarity for 4N35 optocoupler variants
  bool          _rxUsePullup;   // Disabled automatically for emitter-follower RX with pull-down
  bool          _polarityLocked;// True when manual override or user forced polarity
  uint32_t      _lastActivity;
  uint8_t       _lastTx[64];
  size_t        _lastTxLen;
  KLineDiagInfo _diag;

  void initUart();
  void releaseKLineIdle();
  void setKLineLow();
  void setKLineHigh();
  void sendByte5Baud(uint8_t b);
  bool isGhostData(const uint8_t* data, size_t len) const;
  int  skipEchoAndRead(uint8_t* buffer, size_t maxLen, uint32_t timeoutMs);
};

#endif // KLINE_DRIVER_H
