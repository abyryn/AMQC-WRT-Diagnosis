// ============================================
// WRT Garage — Bluetooth SPP & K-Line Service
// Matches ESP32 Firmware Protocol (JSON over Bluetooth Classic SPP)
// ============================================

export class BluetoothService {
  constructor() {
    this.isConnected = false;
    this.deviceName = 'WRT-Garage-ECU';
    this.deviceMac = null;
    this.listeners = new Map();
  }

  // Check if running inside Android APK with Native Bluetooth Bridge
  isNativeAndroid() {
    return typeof window !== 'undefined' && !!window.AndroidBT;
  }

  // Get list of paired Bluetooth devices
  getPairedDevices() {
    if (this.isNativeAndroid() && typeof window.AndroidBT.getPairedDevices === 'function') {
      try {
        const raw = window.AndroidBT.getPairedDevices();
        return JSON.parse(raw);
      } catch (e) {
        console.error('[BluetoothService] Failed to parse paired devices:', e);
        return [];
      }
    }
    return [];
  }

  // Connect to ESP32 by device name or MAC address
  connect(deviceIdentifier = 'WRT-Garage-ECU') {
    if (this.isNativeAndroid()) {
      console.log(`[BluetoothService] Connecting via Native Android Bridge to ${deviceIdentifier}...`);
      window.AndroidBT.connect(deviceIdentifier);
      return true;
    }
    console.warn('[BluetoothService] Native AndroidBT bridge not found. Running in browser simulation mode.');
    return false;
  }

  // Disconnect from ESP32
  disconnect() {
    if (this.isNativeAndroid()) {
      window.AndroidBT.disconnect();
    }
    this.isConnected = false;
  }

  // Send a JSON command to ESP32
  sendCommand(cmdObj) {
    const payload = typeof cmdObj === 'string' ? cmdObj : JSON.stringify(cmdObj);
    if (this.isNativeAndroid()) {
      window.AndroidBT.send(payload);
      return true;
    }
    console.warn('[BluetoothService] Cannot send command: Native bridge not connected.');
    return false;
  }

  // High-Level ESP32 / ECU Commands
  connectECU(mode = 0) {
    return this.sendCommand({ cmd: 'connect', mode });
  }

  disconnectECU() {
    return this.sendCommand({ cmd: 'disconnect' });
  }

  readDTC() {
    return this.sendCommand({ cmd: 'read_dtc' });
  }

  clearDTC() {
    return this.sendCommand({ cmd: 'clear_dtc' });
  }

  readLiveData() {
    return this.sendCommand({ cmd: 'read_live' });
  }

  readFreezeFrame() {
    return this.sendCommand({ cmd: 'read_freeze' });
  }

  sendRawHex(hexString) {
    return this.sendCommand({ cmd: 'raw', hex: hexString });
  }

  ping() {
    return this.sendCommand({ cmd: 'ping' });
  }

  // Subscribe to parsed event messages (live_data, dtc_result, etc.)
  on(eventType, callback) {
    if (!this.listeners.has(eventType)) {
      this.listeners.set(eventType, []);
    }
    this.listeners.get(eventType).push(callback);
  }

  // Triggered when data arrives from ESP32
  handleIncomingData(rawString) {
    try {
      const data = JSON.parse(rawString);
      const type = data.type;
      if (type && this.listeners.has(type)) {
        this.listeners.get(type).forEach((cb) => cb(data));
      }
      if (this.listeners.has('*')) {
        this.listeners.get('*').forEach((cb) => cb(data));
      }
    } catch (err) {
      console.warn('[BluetoothService] Failed to parse incoming packet:', rawString);
    }
  }
}

export const bluetoothService = new BluetoothService();
export default bluetoothService;
