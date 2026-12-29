// ============================================
// WRT Garage — Honda PGM-FI AI Diagnostic App.js
// Version: 2.0 (Mobile & Web)
// ============================================

// Runtime environment configuration with dynamic network fallback
const envConfig = (typeof window !== 'undefined' && window.__ENV__) || {};
const API_BASE = envConfig.API_BASE_URL || 'http://31.56.56.254:9898/api';
const API_KEY = envConfig.API_KEY || 'key_3Ik4lijkTePBQhZbpJkDSZfwLzrbgDSQ';

console.log(`[WRT App] 🚀 Target API Backend: ${API_BASE}`);

// Global Telemetry & App State
const state = {
  activeView: 'view-dashboard',
  isPaused: false,
  sampleCount: 0,

  // Active Vehicle Specs (populated dynamically from ECU K-Line init)
  currentVehicle: {
    name: 'Honda PGM-FI Diagnostic',
    modelCode: '-',
    partNumber: 'Menunggu ECU...',
    manufacturer: '-',
    protocol: 'Honda K-Line (10400 bps)',
    plate: '-',
    mileage: 0,
  },

  // 14 Live Sensor Channels (Standby 0 / -- until real ECU data arrives)
  sensors: {
    rpm: 0,
    tps_volt: 0.0,
    tps_pct: 0.0,
    map_kpa: 0.0,
    iat_celsius: 0.0,
    ect_celsius: 0.0,
    o2_volt: 0.0,
    battery_volt: 0.0,
    iacv_pct: 0.0,
    fuel_trim_pct: 0.0,
    ltft_pct: 0.0,
    vehicle_speed: 0,
    inj_ms: 0.0,
    ign_deg: 0.0,
  },

  // Active DTC List (Initially empty - strictly real DTCs from ECU)
  activeDTCs: [],

  // AI Chat History
  chatHistory: [],

  // Waveform History Buffer
  chartHistory: {
    rpm: [],
    tps: [],
    o2: [],
    ect: [],
    maxPoints: 80,
  },

  // ECU Motors Database
  motorsDatabase: [],

  // Service Sessions
  sessionsList: [],
};

// ============================================
// Initialization on DOM Loaded
// ============================================
document.addEventListener('DOMContentLoaded', () => {
  initBluetoothBridge();
  initNavigation();
  initVehicleSelector();
  initTelemetryControls();
  initDtcViewer();
  initAiStudio();
  initAiChat();
  initPrinterView();
  initEcuDatabase();
  initTerminal();
  initSessions();
  checkApiHealth();
  renderSensorsGrid();
  updateDashboardGauges();
  updateSensorGridValues();
});

// ============================================
// 0. Dual-Platform ESP32 Bridge (Android BT Classic SPP & Laptop Web Serial)
// ============================================
const btLinkState = {
  connected: false,
  hasReceivedData: false,
  mode: null, // 'android_bt' | 'web_serial' | null
  targetDevice: 'WRT-Garage-ECU',
  lastPacketTs: 0,
  serialPort: null,
  serialReader: null,
  serialWriter: null,
  serialReadLoopActive: false,
};

function isEsp32Connected() {
  return btLinkState.connected;
}

async function sendToEsp32(payloadObjOrStr) {
  const jsonStr = typeof payloadObjOrStr === 'string' ? payloadObjOrStr : JSON.stringify(payloadObjOrStr);

  if (btLinkState.mode === 'android_bt' && window.AndroidBT && typeof window.AndroidBT.send === 'function') {
    window.AndroidBT.send(jsonStr);
    return true;
  }

  if (btLinkState.mode === 'web_serial' && btLinkState.serialWriter) {
    try {
      const encoder = new TextEncoder();
      await btLinkState.serialWriter.write(encoder.encode(jsonStr + '\n'));
      return true;
    } catch (err) {
      console.error('[WebSerial] Write error:', err);
      window.onBluetoothStatus('error', err.message || 'Gagal mengirim data ke port serial');
      return false;
    }
  }

  return false;
}

async function connectLaptopWebSerial() {
  if (!navigator.serial) {
    showToast('Browser ini tidak mendukung Web Serial API. Gunakan Google Chrome atau Microsoft Edge di Laptop.', 'danger');
    return;
  }

  try {
    setKlinePillState('connecting', 'Pilih Port ESP32...');
    const port = await navigator.serial.requestPort();
    setKlinePillState('connecting', 'Membuka Port...');
    await port.open({ baudRate: 115200 });

    btLinkState.serialPort = port;
    btLinkState.mode = 'web_serial';
    btLinkState.serialWriter = port.writable.getWriter();
    btLinkState.serialReadLoopActive = true;

    window.onBluetoothStatus('connected', 'Port Serial Laptop (USB / BT SPP)');

    // Listen for physical USB unplug / BT disconnect
    port.addEventListener('disconnect', () => {
      disconnectLaptopWebSerial();
    });

    // Start async line reader loop
    readLaptopSerialLoop(port);
  } catch (err) {
    console.warn('[WebSerial] Connection cancelled or failed:', err);
    setKlinePillState('disconnected', 'ESP32: Hubungkan');
    if (err && err.name !== 'NotFoundError') {
      showToast(`Gagal membuka port: ${err.message}`, 'danger');
    }
  }
}

async function readLaptopSerialLoop(port) {
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (port.readable && btLinkState.serialReadLoopActive) {
      const reader = port.readable.getReader();
      btLinkState.serialReader = reader;

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            buffer += decoder.decode(value, { stream: true });
            let newlineIdx;
            while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, newlineIdx).trim();
              buffer = buffer.slice(newlineIdx + 1);
              if (line.length > 0) {
                window.onBluetoothData(line);
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    }
  } catch (err) {
    if (btLinkState.serialReadLoopActive) {
      console.warn('[WebSerial] Read loop ended:', err);
    }
  } finally {
    if (btLinkState.connected && btLinkState.mode === 'web_serial') {
      disconnectLaptopWebSerial();
    }
  }
}

async function disconnectLaptopWebSerial() {
  btLinkState.serialReadLoopActive = false;

  try {
    if (btLinkState.serialReader) {
      await btLinkState.serialReader.cancel();
      btLinkState.serialReader = null;
    }
  } catch (e) {}

  try {
    if (btLinkState.serialWriter) {
      btLinkState.serialWriter.releaseLock();
      btLinkState.serialWriter = null;
    }
  } catch (e) {}

  try {
    if (btLinkState.serialPort) {
      await btLinkState.serialPort.close();
      btLinkState.serialPort = null;
    }
  } catch (e) {}

  btLinkState.mode = null;
  window.onBluetoothStatus('disconnected', 'Koneksi Port Serial Laptop diputus.');
}

function initBluetoothBridge() {
  const pill = document.getElementById('klineStatusPill');

  // Handle incoming data packets from ESP32 (both Android BT & Laptop Web Serial)
  window.onBluetoothData = function (rawString) {
    const trimmed = (rawString || '').trim();
    if (!trimmed) return;

    // If ESP32 sends plain text Serial logs (e.g. "[KLine] Performing Fast Init..."), display in Terminal View
    if (!trimmed.startsWith('{')) {
      console.log('[ESP32 Log]', trimmed);
      const screen = document.getElementById('terminalScreen');
      if (screen) {
        const time = new Date().toLocaleTimeString('id-ID');
        screen.insertAdjacentHTML(
          'beforeend',
          `<div class="term-line term-info"><span class="term-time">${time}</span> ${escapeHtml(trimmed)}</div>`
        );
        screen.scrollTop = screen.scrollHeight;
      }
      return;
    }

    try {
      const msg = JSON.parse(trimmed);
      btLinkState.lastPacketTs = Date.now();

      // 1. Live ECU Sensor Stream (200ms / 5Hz)
      if (msg.type === 'live_data' && msg.data) {
        btLinkState.hasReceivedData = true;

        const heroBadge = document.getElementById('heroKlineBadge');
        if (heroBadge) {
          heroBadge.textContent = 'K-Line Live';
          heroBadge.className = 'meta-tag tag-success';
        }
        const liveFps = document.getElementById('liveFps');
        if (liveFps) {
          liveFps.textContent = 'Sampling: 5 Hz (ESP32 Live)';
        }

        if (!state.isPaused) {
          const d = msg.data;
          if (typeof d.rpm === 'number') state.sensors.rpm = d.rpm;
          if (typeof d.tps === 'number') {
            state.sensors.tps_volt = +d.tps.toFixed(2);
            state.sensors.tps_pct = +((d.tps / 5.0) * 100).toFixed(1);
          }
          if (typeof d.ect === 'number') state.sensors.ect_celsius = +d.ect.toFixed(1);
          if (typeof d.iat === 'number') state.sensors.iat_celsius = +d.iat.toFixed(1);
          if (typeof d.map === 'number') state.sensors.map_kpa = +d.map.toFixed(1);
          if (typeof d.o2 === 'number') state.sensors.o2_volt = +d.o2.toFixed(2);
          if (typeof d.battery === 'number') state.sensors.battery_volt = +d.battery.toFixed(1);
          if (typeof d.iacv === 'number') state.sensors.iacv_pct = d.iacv;
          if (typeof d.fuel_trim === 'number') state.sensors.fuel_trim_pct = +d.fuel_trim.toFixed(1);
          if (typeof d.speed === 'number') state.sensors.vehicle_speed = d.speed;

          // Push real ECU values to chart waveform history
          state.chartHistory.rpm.push(state.sensors.rpm);
          state.chartHistory.tps.push(state.sensors.tps_volt * 1000);
          state.chartHistory.o2.push(state.sensors.o2_volt * 3000);
          state.chartHistory.ect.push(state.sensors.ect_celsius * 30);

          if (state.chartHistory.rpm.length > state.chartHistory.maxPoints) {
            state.chartHistory.rpm.shift();
            state.chartHistory.tps.shift();
            state.chartHistory.o2.shift();
            state.chartHistory.ect.shift();
          }

          updateDashboardGauges();
          updateSensorGridValues();
          updateMiniChart();
          updateMainChart();
        }
      }

      // 2. Connect Handshake Result
      else if (msg.type === 'connect_result') {
        if (msg.success) {
          setKlinePillState('connected', `ECU: ${msg.part_number || 'K1Z'} (OK)`);
          showToast(`✅ ECU Honda Terhubung! Part: ${msg.part_number || 'OK'}`, 'success');
          state.currentVehicle.partNumber = msg.part_number || 'OK';
          const heroPart = document.getElementById('heroEcuPart');
          if (heroPart) heroPart.textContent = `Part: ${msg.part_number || 'OK'}`;
          const heroMfg = document.getElementById('heroEcuMfg');
          if (heroMfg) heroMfg.textContent = `ECU: Aktif (10400bps)`;
          const heroBike = document.getElementById('heroBikeName');
          if (heroBike) heroBike.textContent = `Honda PGM-FI [${msg.part_number || 'ECU'}]`;
        } else {
          setKlinePillState('error', 'ECU: Handshake Gagal');
          showToast('❌ Inisialisasi K-Line ke ECU gagal. Cek kontak motor & kabel DLC.', 'danger');
        }
      }

      // 3. Read DTC Result
      else if (msg.type === 'dtc_result') {
        if (msg.success) {
          state.activeDTCs = (msg.dtc || []).map((d) => ({
            code: d.code,
            name: `ECU DTC Code ${d.code}`,
            sensor: 'ECU',
            circuit: d.status || 'Active',
            priority: 'high',
            mil_status: 'on',
            status: d.status || 'active',
          }));
          renderDtcList();
          if (state.activeDTCs.length > 0) {
            showToast(`⚠️ Terdeteksi ${state.activeDTCs.length} kode kerusakan dari ECU!`, 'warning');
          } else {
            showToast('✅ ECU Bersih: Tidak ada DTC aktif terdeteksi.', 'success');
          }
        }
      }

      // 4. Clear DTC Result
      else if (msg.type === 'clear_dtc_result') {
        if (msg.success) {
          state.activeDTCs = [];
          renderDtcList();
          showToast('✅ Memori Kerusakan (DTC) Berhasil Dihapus & Lampu MIL Reset!', 'success');
        } else {
          showToast('❌ Gagal mereset memori ECU.', 'danger');
        }
      }

      // 5. Raw Terminal Response
      else if (msg.type === 'raw_result') {
        const screen = document.getElementById('terminalScreen');
        if (screen) {
          const time = new Date().toLocaleTimeString('id-ID');
          screen.insertAdjacentHTML(
            'beforeend',
            `<div class="term-line term-rx"><span class="term-time">${time}</span> RX &lt;- ${msg.rx || '(kosong)'}</div>`
          );
          screen.scrollTop = screen.scrollHeight;
        }
      }

      // 6. Generic Status / Ping Response
      else if (msg.type === 'pong' || msg.type === 'status') {
        showToast(`ESP32 Online: Firmware v${msg.fw || msg.firmware || '2.0.0'}`, 'info');
      }
    } catch (e) {
      console.warn('[ESP32] Non-JSON payload received:', rawString);
    }
  };

  // Handle connection status changes from Native Bridge or Web Serial
  window.onBluetoothStatus = function (status, message) {
    console.log(`[ESP32 Link Status] ${status}: ${message}`);
    if (status === 'connected') {
      btLinkState.connected = true;
      if (!btLinkState.mode && window.AndroidBT) {
        btLinkState.mode = 'android_bt';
      }
      setKlinePillState('connecting', 'ESP32 Konek -> Init ECU...');
      showToast(`Terhubung ke ${message}. Menginisialisasi K-Line Honda...`, 'info');
      setTimeout(() => {
        sendToEsp32({ cmd: 'connect', mode: 0 });
      }, 600);
    } else if (status === 'connecting') {
      setKlinePillState('connecting', 'Menghubungkan...');
    } else if (status === 'disconnected') {
      btLinkState.connected = false;
      btLinkState.hasReceivedData = false;
      btLinkState.mode = null;
      setKlinePillState('disconnected', 'ESP32: Hubungkan');
      const heroBadge = document.getElementById('heroKlineBadge');
      if (heroBadge) {
        heroBadge.textContent = 'K-Line Terputus';
        heroBadge.className = 'meta-tag tag-offline';
      }
      const liveFps = document.getElementById('liveFps');
      if (liveFps) {
        liveFps.textContent = 'Sampling: Standby';
      }
      showToast(message || 'Koneksi ESP32 terputus.', 'warning');
      updateDashboardGauges();
      updateSensorGridValues();
    } else if (status === 'error') {
      btLinkState.connected = false;
      btLinkState.hasReceivedData = false;
      setKlinePillState('disconnected', 'ESP32: Error');
      const heroBadge = document.getElementById('heroKlineBadge');
      if (heroBadge) {
        heroBadge.textContent = 'K-Line Error';
        heroBadge.className = 'meta-tag tag-offline';
      }
      showToast(`ESP32: ${message}`, 'danger');
      updateDashboardGauges();
      updateSensorGridValues();
    }
  };

  // Click on Status Pill to Connect or Disconnect (Auto-detects Android APK vs Laptop Browser)
  pill?.addEventListener('click', async () => {
    // 1. Android APK Native Bluetooth Bridge
    if (window.AndroidBT && typeof window.AndroidBT.connect === 'function') {
      if (btLinkState.connected) {
        if (confirm('Koneksi Bluetooth ke ESP32 sedang aktif. Apakah ingin memutuskan koneksi?')) {
          window.AndroidBT.disconnect();
        }
      } else {
        try {
          btLinkState.mode = 'android_bt';
          const raw = window.AndroidBT.getPairedDevices();
          const list = JSON.parse(raw || '[]');
          const esp = list.find((d) => d.name && d.name.includes('WRT-Garage'));
          if (esp) {
            showToast(`Menghubungkan ke ${esp.name} (${esp.address})...`, 'info');
            window.AndroidBT.connect(esp.address);
          } else if (list.length > 0) {
            const devNames = list.map((d, i) => `${i + 1}. ${d.name} (${d.address})`).join('\n');
            const choice = prompt(`Pilih nomor perangkat Bluetooth:\n${devNames}`, '1');
            const idx = parseInt(choice, 10) - 1;
            if (idx >= 0 && idx < list.length) {
              window.AndroidBT.connect(list[idx].address);
            }
          } else {
            if (confirm('Belum ada perangkat ESP32 "WRT-Garage-ECU" yang di-pair di HP.\n\nBuka Pengaturan Bluetooth HP sekarang?')) {
              window.AndroidBT.openBluetoothSettings();
            }
          }
        } catch (e) {
          window.AndroidBT.connect('WRT-Garage-ECU');
        }
      }
      return;
    }

    // 2. Laptop Browser Web Serial API (USB Cable or Laptop Bluetooth SPP COM Port)
    if (navigator.serial) {
      if (btLinkState.connected && btLinkState.mode === 'web_serial') {
        if (confirm('Koneksi Port Serial Laptop ke ESP32 sedang aktif. Putuskan koneksi?')) {
          await disconnectLaptopWebSerial();
        }
      } else {
        await connectLaptopWebSerial();
      }
      return;
    }

    showToast('Gunakan aplikasi Android APK atau browser Google Chrome / Microsoft Edge di Laptop untuk terhubung ke ESP32.', 'warning');
  });

  // Auto-connect on startup if in Android app and paired device found
  if (window.AndroidBT && typeof window.AndroidBT.getPairedDevices === 'function') {
    try {
      const list = JSON.parse(window.AndroidBT.getPairedDevices() || '[]');
      const esp = list.find((d) => d.name && d.name.includes('WRT-Garage'));
      if (esp) {
        btLinkState.mode = 'android_bt';
        console.log('[Bluetooth] Auto-connecting to paired ESP32:', esp.name);
        window.AndroidBT.connect(esp.address);
      }
    } catch (e) {}
  }
}

function setKlinePillState(type, label) {
  const pill = document.getElementById('klineStatusPill');
  const text = document.getElementById('klineStatusText');
  if (!pill || !text) return;

  pill.classList.remove('status-connected', 'status-connecting', 'status-disconnected');
  if (type === 'connected') pill.classList.add('status-connected');
  else if (type === 'connecting') pill.classList.add('status-connecting');
  else pill.classList.add('status-disconnected');

  text.textContent = label;
}

// ============================================
// 1. Navigation Controller & Mobile Drawer
// ============================================
function initNavigation() {
  const sidebar = document.getElementById('appSidebar');
  const sidebarToggleBtn = document.getElementById('sidebarToggleBtn');
  const sidebarCloseBtn = document.getElementById('sidebarCloseBtn');
  const sidebarBackdrop = document.getElementById('sidebarBackdrop');
  const bottomNavMenuBtn = document.getElementById('bottomNavMenuBtn');

  function openSidebar() {
    sidebar?.classList.add('open');
    sidebarBackdrop?.classList.add('active');
    document.body.style.overflow = window.innerWidth <= 768 ? 'hidden' : '';
  }

  function closeSidebar() {
    sidebar?.classList.remove('open');
    sidebarBackdrop?.classList.remove('active');
    document.body.style.overflow = '';
  }

  sidebarToggleBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (sidebar?.classList.contains('open')) {
      closeSidebar();
    } else {
      openSidebar();
    }
  });

  sidebarCloseBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeSidebar();
  });

  sidebarBackdrop?.addEventListener('click', () => {
    closeSidebar();
  });

  bottomNavMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    openSidebar();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSidebar();
  });

  const navLinks = document.querySelectorAll('.nav-link');
  navLinks.forEach((link) => {
    link.addEventListener('click', () => {
      const targetId = link.getAttribute('data-target');
      if (!targetId) return;

      // Synchronize active state on all matching nav links (sidebar & bottom navbar)
      navLinks.forEach((l) => {
        l.classList.toggle('active', l.getAttribute('data-target') === targetId);
      });

      // Switch active content view
      document.querySelectorAll('.content-view').forEach((view) => {
        view.classList.remove('active');
      });

      const targetView = document.getElementById(targetId);
      if (targetView) {
        targetView.classList.add('active');
        state.activeView = targetId;
      }

      // Close mobile drawer if open
      if (window.innerWidth <= 768) {
        closeSidebar();
      }

      // Scroll smoothly to top
      const mainContent = document.getElementById('mainContent');
      if (mainContent) mainContent.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  // Header quick buttons
  document.getElementById('btnQuickAiDiagnose')?.addEventListener('click', () => {
    switchView('view-ai');
  });

  document.getElementById('btnBannerDiagnose')?.addEventListener('click', () => {
    switchView('view-ai');
  });

  document.getElementById('btnQuickPrint')?.addEventListener('click', () => {
    switchView('view-printer');
  });

  document.getElementById('btnGoToLiveData')?.addEventListener('click', () => {
    switchView('view-livedata');
  });

  document.getElementById('btnQuickClearDtc')?.addEventListener('click', () => {
    clearDtcAction();
  });
}

function switchView(viewId) {
  const targetLink = document.querySelector(`.nav-link[data-target="${viewId}"]`);
  if (targetLink) targetLink.click();
}

// ============================================
// 2. Vehicle Selector
// ============================================
function initVehicleSelector() {
  const vehicleSelect = document.getElementById('vehicleSelect');
  if (!vehicleSelect) return;

  vehicleSelect.addEventListener('change', (e) => {
    const opt = e.target.selectedOptions[0];
    const modelName = opt.text;
    const modelCode = opt.getAttribute('data-code');
    const partNumber = opt.getAttribute('data-part');
    const mfg = opt.getAttribute('data-mfg');

    state.currentVehicle.name = modelName;
    state.currentVehicle.modelCode = modelCode;
    state.currentVehicle.partNumber = partNumber;
    state.currentVehicle.manufacturer = mfg;

    // Update UI elements
    document.getElementById('heroBikeName').textContent = `Honda ${modelName}`;
    document.getElementById('heroEcuPart').textContent = `Part: ${partNumber}`;
    document.getElementById('heroEcuMfg').textContent = mfg;
    document.getElementById('aiMotorModel').value = `Honda ${modelName} (${partNumber})`;
    document.getElementById('receiptMotor').value = `Honda ${modelName}`;
    document.getElementById('rtMotor').textContent = `${modelName} (${modelCode})`;

    showToast(`Kendaraan beralih ke: Honda ${modelName}`, 'info');
  });
}

// ============================================
// 3. Telemetry Stream Controls (Hardware Only)
// ============================================
function initTelemetryControls() {
  const pauseBtn = document.getElementById('btnPauseTelemetry');
  pauseBtn?.addEventListener('click', () => {
    state.isPaused = !state.isPaused;
    document.getElementById('btnPauseText').textContent = state.isPaused ? 'Resume Stream' : 'Pause Stream';
    showToast(state.isPaused ? 'Stream telemetri dijeda' : 'Stream telemetri dilanjutkan', 'info');
  });

  const exportBtn = document.getElementById('btnExportCsv');
  exportBtn?.addEventListener('click', () => {
    exportTelemetryCsv();
  });
}

function updateDashboardGauges() {
  const isLive = btLinkState.hasReceivedData;

  // RPM Display & Arc
  const rpmElem = document.getElementById('dashRpmVal');
  if (rpmElem) rpmElem.textContent = isLive ? state.sensors.rpm.toLocaleString() : '--';
  const rpmUnit = document.getElementById('dashRpmUnit');
  if (rpmUnit) rpmUnit.textContent = isLive ? 'RPM (Live)' : 'RPM (Standby)';

  const rpmArc = document.getElementById('rpmArc');
  if (rpmArc) {
    const maxRpm = 12000;
    const progress = isLive ? Math.min(1, Math.max(0, state.sensors.rpm / maxRpm)) : 0;
    const offset = 251.2 * (1 - progress);
    rpmArc.style.strokeDashoffset = offset;
    rpmArc.style.stroke = state.sensors.rpm > 9000 ? '#ef4444' : state.sensors.rpm > 7000 ? '#f59e0b' : '#38bdf8';
  }

  // ECT Suhu Mesin
  const ectElem = document.getElementById('dashEctVal');
  if (ectElem) ectElem.textContent = isLive ? Math.round(state.sensors.ect_celsius) : '--';
  const ectBar = document.getElementById('ectProgressBar');
  if (ectBar) {
    const ectPct = isLive ? Math.min(100, Math.max(0, (state.sensors.ect_celsius / 130) * 100)) : 0;
    ectBar.style.width = `${ectPct}%`;
  }
  const ectFan = document.getElementById('ectFanStatus');
  if (ectFan) ectFan.textContent = isLive ? (state.sensors.ect_celsius >= 98 ? 'Kipas: ON' : 'Kipas: OFF') : 'Kipas: --';
  const ectBadge = document.getElementById('ectStatusBadge');
  if (ectBadge) {
    if (!isLive) {
      ectBadge.textContent = 'Standby';
      ectBadge.className = 'badge-status';
    } else if (state.sensors.ect_celsius > 105) {
      ectBadge.textContent = 'Overheat';
      ectBadge.className = 'badge-status status-danger';
    } else {
      ectBadge.textContent = 'Normal';
      ectBadge.className = 'badge-status status-good';
    }
  }

  // Battery Voltage
  const battElem = document.getElementById('dashBattVal');
  if (battElem) battElem.textContent = isLive ? (typeof state.sensors.battery_volt === 'number' ? state.sensors.battery_volt.toFixed(1) : state.sensors.battery_volt) : '--';
  const battBar = document.getElementById('battProgressBar');
  if (battBar) {
    const battPct = isLive ? Math.min(100, Math.max(0, ((state.sensors.battery_volt - 9) / 7) * 100)) : 0;
    battBar.style.width = `${battPct}%`;
  }
  const battKiprok = document.getElementById('battKiprokStatus');
  if (battKiprok) battKiprok.textContent = isLive ? (state.sensors.battery_volt >= 13.2 ? 'Kiprok: Aktif' : 'Kiprok: Standby') : 'Kiprok: --';
  const battBadge = document.getElementById('battStatusBadge');
  if (battBadge) {
    if (!isLive) {
      battBadge.textContent = 'Standby';
      battBadge.className = 'badge-status';
    } else if (state.sensors.battery_volt < 11.5) {
      battBadge.textContent = 'Drop / Lemah';
      battBadge.className = 'badge-status status-danger';
    } else if (state.sensors.battery_volt < 12.8) {
      battBadge.textContent = 'Pengisian Rendah';
      battBadge.className = 'badge-status status-warn';
    } else {
      battBadge.textContent = 'Optimal 14V';
      battBadge.className = 'badge-status status-good';
    }
  }

  // TPS
  const tpsElem = document.getElementById('dashTpsVal');
  if (tpsElem) tpsElem.textContent = isLive ? (typeof state.sensors.tps_volt === 'number' ? state.sensors.tps_volt.toFixed(2) : state.sensors.tps_volt) : '--';
  const tpsPctElem = document.getElementById('dashTpsPct');
  if (tpsPctElem) tpsPctElem.textContent = isLive ? `(${state.sensors.tps_pct}%)` : '(--%)';
  const tpsBar = document.getElementById('tpsProgressBar');
  if (tpsBar) {
    const tpsPct = isLive ? Math.min(100, Math.max(0, (state.sensors.tps_volt / 5.0) * 100)) : 0;
    tpsBar.style.width = `${tpsPct}%`;
  }
  const tpsBadge = document.getElementById('tpsStatusBadge');
  if (tpsBadge) {
    if (!isLive) {
      tpsBadge.textContent = 'Standby';
      tpsBadge.className = 'badge-status';
    } else if (state.sensors.tps_pct > 5) {
      tpsBadge.textContent = 'Open';
      tpsBadge.className = 'badge-status status-good';
    } else {
      tpsBadge.textContent = 'Closed';
      tpsBadge.className = 'badge-status status-good';
    }
  }

  // Secondary Mini Metrics
  const iatElem = document.getElementById('dashIatVal');
  const iatNote = document.getElementById('dashIatNote');
  if (iatElem) {
    if (!isLive) {
      iatElem.textContent = '-- °C';
      iatElem.className = 'mini-value';
      if (iatNote) { iatNote.textContent = 'Standby'; iatNote.className = 'mini-note'; }
    } else if (state.sensors.iat_celsius <= -30) {
      iatElem.textContent = `${state.sensors.iat_celsius} °C`;
      iatElem.className = 'mini-value text-danger';
      if (iatNote) { iatNote.textContent = 'Open Circuit'; iatNote.className = 'mini-note text-danger'; }
    } else {
      iatElem.textContent = `${state.sensors.iat_celsius} °C`;
      iatElem.className = 'mini-value';
      if (iatNote) { iatNote.textContent = 'Normal'; iatNote.className = 'mini-note text-success'; }
    }
  }

  const mapElem = document.getElementById('dashMapVal');
  const mapNote = document.getElementById('dashMapNote');
  if (mapElem) mapElem.textContent = isLive ? `${state.sensors.map_kpa} kPa` : '-- kPa';
  if (mapNote) {
    mapNote.textContent = isLive ? 'Intake Vacuum' : 'Standby';
    mapNote.className = isLive ? 'mini-note text-success' : 'mini-note';
  }

  const o2Elem = document.getElementById('dashO2Val');
  const o2Note = document.getElementById('dashO2Note');
  if (o2Elem) o2Elem.textContent = isLive ? `${state.sensors.o2_volt} V` : '-- V';
  if (o2Note) {
    o2Note.textContent = isLive ? 'Lambda Active' : 'Standby';
    o2Note.className = isLive ? 'mini-note text-cyan' : 'mini-note';
  }

  const iacvElem = document.getElementById('dashIacvVal');
  const iacvNote = document.getElementById('dashIacvNote');
  if (iacvElem) iacvElem.textContent = isLive ? `${state.sensors.iacv_pct} %` : '-- %';
  if (iacvNote) iacvNote.textContent = isLive ? 'Idle Control' : 'Standby';

  const stftElem = document.getElementById('dashStftVal');
  const stftNote = document.getElementById('dashStftNote');
  if (stftElem) stftElem.textContent = isLive ? `${state.sensors.fuel_trim_pct} %` : '-- %';
  if (stftNote) {
    stftNote.textContent = isLive ? 'Fuel Trim' : 'Standby';
    stftNote.className = isLive ? 'mini-note text-success' : 'mini-note';
  }

  const speedElem = document.getElementById('dashSpeedVal');
  const speedNote = document.getElementById('dashSpeedNote');
  if (speedElem) speedElem.textContent = isLive ? `${state.sensors.vehicle_speed} km/h` : '-- km/h';
  if (speedNote) speedNote.textContent = isLive ? 'VSS Sensor' : 'Standby';

  const injElem = document.getElementById('dashInjVal');
  if (injElem) injElem.textContent = isLive ? `${state.sensors.inj_ms} ms` : '-- ms';

  const ignElem = document.getElementById('dashIgnVal');
  if (ignElem) ignElem.textContent = isLive ? `${state.sensors.ign_deg} °` : '-- °';
}

// ============================================
// 4. Waveform Canvas Plotter
// ============================================
function updateMiniChart() {
  const canvas = document.getElementById('miniDashboardChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  // Background Grid Lines
  ctx.strokeStyle = '#1a2230';
  ctx.lineWidth = 1;
  for (let y = 30; y < h; y += 30) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Draw RPM Line
  const data = state.chartHistory.rpm;
  if (data.length < 2) return;

  const stepX = w / (state.chartHistory.maxPoints - 1);

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.beginPath();

  data.forEach((val, i) => {
    const x = i * stepX;
    // Map RPM 0-10000 to h-10 to 10
    const y = h - 10 - (val / 10000) * (h - 20);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Glow line fill
  ctx.lineTo((data.length - 1) * stepX, h);
  ctx.lineTo(0, h);
  ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
  ctx.fill();
}

function updateMainChart() {
  const canvas = document.getElementById('mainTelemetryChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;

  ctx.clearRect(0, 0, w, h);

  // Grid
  ctx.strokeStyle = '#151c28';
  ctx.lineWidth = 1;
  for (let y = 30; y < h; y += 30) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const stepX = w / (state.chartHistory.maxPoints - 1);

  // 1. Draw ECT Line (Amber)
  drawLine(ctx, state.chartHistory.ect, stepX, h, 4000, '#f59e0b', 1.5);

  // 2. Draw O2 Line (Purple)
  drawLine(ctx, state.chartHistory.o2, stepX, h, 4000, '#a855f7', 1.5);

  // 3. Draw TPS Line (Cyan)
  drawLine(ctx, state.chartHistory.tps, stepX, h, 5000, '#38bdf8', 2);

  // 4. Draw RPM Line (Neon Blue)
  drawLine(ctx, state.chartHistory.rpm, stepX, h, 10000, '#38bdf8', 2.5);
}

function drawLine(ctx, points, stepX, h, maxVal, color, lineWidth) {
  if (points.length < 2) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();

  points.forEach((val, i) => {
    const x = i * stepX;
    const y = h - 15 - (val / maxVal) * (h - 30);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

// ============================================
// 5. 14 Sensors Grid Rendering
// ============================================
const SENSOR_METADATA = [
  { id: 'rpm', name: 'Engine Speed (RPM)', unit: 'RPM', std: '1,400 - 1,600' },
  { id: 'tps_volt', name: 'Throttle Position (TPS)', unit: 'Volt', std: '0.45V - 0.55V' },
  { id: 'tps_pct', name: 'Throttle Angle (%)', unit: '%', std: '0.0% (Closed)' },
  { id: 'map_kpa', name: 'Manifold Pressure (MAP)', unit: 'kPa', std: '30.0 - 45.0' },
  { id: 'iat_celsius', name: 'Intake Air Temp (IAT)', unit: '°C', std: '20°C - 50°C' },
  { id: 'ect_celsius', name: 'Engine Coolant Temp (ECT)', unit: '°C', std: '80°C - 95°C' },
  { id: 'o2_volt', name: 'O2 Lambda Voltage', unit: 'Volt', std: '0.1V - 0.9V' },
  { id: 'battery_volt', name: 'Battery Voltage (VBAT)', unit: 'Volt', std: '13.8V - 14.5V' },
  { id: 'iacv_pct', name: 'Idle Air Control (IACV)', unit: '%', std: '15% - 40%' },
  { id: 'fuel_trim_pct', name: 'Short Term Fuel Trim', unit: '%', std: '-10% to +10%' },
  { id: 'ltft_pct', name: 'Long Term Fuel Trim', unit: '%', std: '-10% to +10%' },
  { id: 'vehicle_speed', name: 'Vehicle Speed (SPD)', unit: 'km/h', std: 'Realtime' },
  { id: 'inj_ms', name: 'Injector Pulse Width', unit: 'ms', std: '2.0ms - 4.0ms' },
  { id: 'ign_deg', name: 'Ignition Timing (BTDC)', unit: '°', std: '10° - 15° BTDC' },
];

function renderSensorsGrid() {
  const container = document.getElementById('sensorsGrid');
  if (!container) return;

  container.innerHTML = SENSOR_METADATA.map((s) => {
    return `
      <div class="sensor-grid-card" id="sensor_card_${s.id}">
        <div class="card-header">
          <span class="card-title">${s.name}</span>
          <span class="card-tag">${s.unit}</span>
        </div>
        <div class="sensor-value-large">
          <span class="huge-number" id="sensor_val_${s.id}">--</span>
          <span class="unit-symbol">${s.unit}</span>
        </div>
        <div class="sensor-sub-info">
          <span>Standar: ${s.std}</span>
          <span class="badge-status" id="sensor_stat_${s.id}">Standby</span>
        </div>
      </div>
    `;
  }).join('');
}

function updateSensorGridValues() {
  const isLive = btLinkState.hasReceivedData;
  SENSOR_METADATA.forEach((s) => {
    const valElem = document.getElementById(`sensor_val_${s.id}`);
    const cardElem = document.getElementById(`sensor_card_${s.id}`);
    const statElem = document.getElementById(`sensor_stat_${s.id}`);
    if (!valElem) return;

    if (!isLive) {
      valElem.textContent = '--';
      if (cardElem) cardElem.classList.remove('anomaly');
      if (statElem) {
        statElem.textContent = 'Standby';
        statElem.className = 'badge-status';
      }
      return;
    }

    const val = state.sensors[s.id];
    valElem.textContent = val !== undefined ? val : '--';

    // Anomaly checks
    let isAnomaly = false;
    if (s.id === 'iat_celsius' && val <= -30) isAnomaly = true;
    if (s.id === 'ect_celsius' && val > 105) isAnomaly = true;
    if (s.id === 'battery_volt' && val < 11.5) isAnomaly = true;

    if (cardElem) cardElem.classList.toggle('anomaly', isAnomaly);
    if (statElem) {
      if (isAnomaly) {
        statElem.textContent = 'Anomali';
        statElem.className = 'badge-status status-danger';
      } else {
        statElem.textContent = 'Normal';
        statElem.className = 'badge-status status-good';
      }
    }
  });
}

function exportTelemetryCsv() {
  let csv = 'Timestamp,RPM,TPS_V,MAP_kPa,IAT_C,ECT_C,O2_V,VBAT_V,IACV_Pct,Speed_kmh\n';
  const now = new Date().toISOString();
  for (let i = 0; i < state.chartHistory.rpm.length; i++) {
    csv += `${now},${state.chartHistory.rpm[i]},${(state.chartHistory.tps[i] / 1000).toFixed(2)},34.2,${state.sensors.iat_celsius},${state.sensors.ect_celsius},${state.sensors.o2_volt},${state.sensors.battery_volt},28,${state.sensors.vehicle_speed}\n`;
  }

  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `WRT_Telemetry_${state.currentVehicle.modelCode}_${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('File CSV Telemetri berhasil diekspor!', 'success');
}

// ============================================
// 6. DTC Viewer & Clear DTC (Hardware Only)
// ============================================
function initDtcViewer() {
  renderDtcList();

  const clearBtn = document.getElementById('btnClearDtcMain');
  clearBtn?.addEventListener('click', () => {
    clearDtcAction();
  });

  const readDtcBtn = document.getElementById('btnReadDtcEcu');
  readDtcBtn?.addEventListener('click', () => {
    if (isEsp32Connected()) {
      showToast('Mengirim perintah Baca DTC (0x73) ke ECU via ESP32...', 'info');
      sendToEsp32({ cmd: 'read_dtc' });
    } else {
      showToast('❌ ESP32 belum terhubung. Klik tombol "ESP32: Hubungkan" di kanan atas terlebih dahulu!', 'danger');
    }
  });

  document.getElementById('btnDiagnoseDtcList')?.addEventListener('click', () => {
    switchView('view-ai');
  });
}

function renderDtcList() {
  const container = document.getElementById('dtcItemsContainer');
  const countBadge = document.getElementById('dtcActiveCountBadge');
  const bannerBadge = document.getElementById('dtcAlertBadge');
  const miniBadge = document.getElementById('dtcAlertBadgeMini');
  const bannerCodes = document.getElementById('dtcBannerCodes');
  const dtcBanner = document.getElementById('dtcBanner');

  if (countBadge) countBadge.textContent = `${state.activeDTCs.length} Aktif`;
  if (bannerBadge) bannerBadge.textContent = `${state.activeDTCs.length} DTC`;
  if (miniBadge) {
    miniBadge.textContent = state.activeDTCs.length;
    miniBadge.style.display = state.activeDTCs.length > 0 ? 'inline-flex' : 'none';
  }

  if (state.activeDTCs.length === 0) {
    if (dtcBanner) dtcBanner.style.display = 'none';
    if (container) {
      container.innerHTML = `
        <div style="padding: 24px; text-align: center; color: var(--accent-green);">
          <h3>ECM Bersih (Tidak Ada DTC)</h3>
          <p style="font-size: 12px; color: var(--text-secondary); margin-top: 6px;">
            Seluruh sistem kontrol elektronik Honda PGM-FI berfungsi normal. Lampu MIL speedometer mati.
          </p>
        </div>
      `;
    }
    return;
  }

  if (dtcBanner) dtcBanner.style.display = 'flex';
  if (bannerCodes) {
    bannerCodes.innerHTML = state.activeDTCs.map((d) => `
      <span class="dtc-chip ${d.priority === 'high' || d.priority === 'critical' ? 'chip-critical' : 'chip-warning'}">
        ${d.code} (${d.name})
      </span>
    `).join('');
  }

  if (container) {
    container.innerHTML = state.activeDTCs.map((d, idx) => `
      <div class="dtc-item-card ${idx === 0 ? 'selected' : ''}" data-dtc="${d.code}" onclick="selectDtcDetail('${d.code}')">
        <div class="dtc-item-header">
          <span class="dtc-code-badge ${d.priority === 'high' ? 'badge-critical' : 'badge-warning'}">${d.code}</span>
          <span class="dtc-mil-status mil-active">MIL ON</span>
        </div>
        <div class="dtc-item-name">${d.name}</div>
        <div class="dtc-item-meta">
          <span>Sensor: <strong>${d.sensor}</strong></span>
          <span>Sirkuit: <strong>${d.circuit}</strong></span>
        </div>
      </div>
    `).join('');
  }
}

window.selectDtcDetail = async function (code) {
  document.querySelectorAll('.dtc-item-card').forEach((c) => {
    c.classList.toggle('selected', c.getAttribute('data-dtc') === code);
  });

  try {
    const res = await fetch(`${API_BASE}/dtc-db/${code}`);
    if (res.ok) {
      const data = await res.json();
      const dtc = data.data;

      document.getElementById('dtcDetailTitle').textContent = `${dtc.code} — ${dtc.name}`;
      document.getElementById('dtcDetailSubtitle').textContent = `Sistem: ${dtc.system_group} • Prioritas: ${dtc.priority.toUpperCase()}`;
      document.getElementById('dtcFaultCondition').textContent = dtc.fault_condition;
      document.getElementById('dtcNormalRange').textContent = dtc.normal_range;

      const causesList = document.getElementById('dtcCausesList');
      if (causesList && dtc.possible_causes) {
        causesList.innerHTML = dtc.possible_causes.map((c) => `<li>${c}</li>`).join('');
      }

      const stepsList = document.getElementById('dtcStepsList');
      if (stepsList && dtc.check_steps) {
        stepsList.innerHTML = dtc.check_steps.map((s) => `<li>${s}</li>`).join('');
      }
    }
  } catch (e) {
    console.warn('Failed to fetch DTC detail:', e);
  }
};

function clearDtcAction() {
  if (isEsp32Connected()) {
    showToast('Mengirim perintah Reset ECM / Clear DTC (0x74) ke ESP32...', 'info');
    sendToEsp32({ cmd: 'clear_dtc' });
    return;
  }
  showToast('❌ Gagal: ESP32 belum terhubung ke ECU motor!', 'danger');
}

// ============================================
// 7. 3-Layer AI Studio Controller
// ============================================
function initAiStudio() {
  const form = document.getElementById('aiDiagnosisForm');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await executeAiDiagnosis();
  });

  document.getElementById('btnTransferToPrinter')?.addEventListener('click', () => {
    switchView('view-printer');
  });

  // Star Rating Click Handlers
  const starBtns = document.querySelectorAll('.star-btn');
  starBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const star = parseInt(btn.getAttribute('data-star'), 10);
      starBtns.forEach((b, idx) => {
        b.classList.toggle('active', idx < star);
      });
    });
  });

  document.getElementById('btnSubmitFeedback')?.addEventListener('click', () => {
    showToast('⭐ Terima kasih! Feedback rating Anda telah dicatat ke database WRT.', 'success');
  });
}

async function executeAiDiagnosis() {
  const tClientStart = performance.now();
  console.group('%c[3-Layer AI Diagnosis Studio] Memulai Proses Diagnosis', 'color: #00ffcc; font-weight: bold; font-size: 13px;');
  console.log(`⏰ Waktu Mulai: ${new Date().toLocaleTimeString('id-ID')}`);

  const btn = document.getElementById('btnRunAiDiagnosis');
  const spinner = document.getElementById('aiSpinner');
  const btnText = document.getElementById('btnRunAiText');

  const complaintText = document.getElementById('aiComplaint')?.value?.trim() || '';
  if (!btLinkState.hasReceivedData && state.activeDTCs.length === 0 && !complaintText) {
    showToast('⚠️ Belum ada data motor. Silakan hubungkan ESP32 K-Line atau ketik keluhan motor pelanggan.', 'warning');
    btn.disabled = false;
    spinner.classList.add('hidden');
    btnText.textContent = 'Jalankan 3-Layer AI Diagnosis';
    console.groupEnd();
    return;
  }

  btn.disabled = true;
  spinner.classList.remove('hidden');
  btnText.textContent = 'Memproses 3-Layer AI Diagnosis...';

  const tPackStart = performance.now();
  const payload = {
    motor: {
      model: state.currentVehicle.name,
      part_number: state.currentVehicle.partNumber,
      model_code: state.currentVehicle.modelCode,
    },
    technician: document.getElementById('aiTechnician')?.value || 'Mekanik WRT',
    mileage: parseInt(document.getElementById('aiMileage')?.value || 0, 10),
    complaint: complaintText,
    dtc: {
      active: state.activeDTCs.map((d) => d.code),
      pending: [],
    },
    live_data: document.getElementById('aiIncludeLive')?.checked ? state.sensors : null,
    freeze_frame: document.getElementById('aiIncludeFreeze')?.checked && state.activeDTCs.length > 0 ? {
      dtc_trigger: state.activeDTCs[0].code,
      rpm_at_trigger: state.sensors.rpm,
      ect_at_trigger: state.sensors.ect_celsius,
      iat_at_trigger: state.sensors.iat_celsius,
      load_at_trigger: Math.round(state.sensors.tps_pct),
    } : null,
    include_receipt: document.getElementById('aiIncludeReceipt')?.checked || true,
  };
  const tPackDuration = performance.now() - tPackStart;
  console.log(`📦 [Client:Packaging] Payload disiapkan dalam ${tPackDuration.toFixed(2)}ms`);

  try {
    console.log(`🌐 [Client:Network] Mengirim request ke Backend API (${API_BASE}/ai/diagnose)...`);
    const tFetchStart = performance.now();

    const res = await fetch(`${API_BASE}/ai/diagnose`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY,
      },
      body: JSON.stringify(payload),
    });

    const tFetchDuration = performance.now() - tFetchStart;
    console.log(`📡 [Client:Network] Response HTTP ${res.status} diterima dalam ${tFetchDuration.toFixed(2)}ms`);

    if (!res.ok) {
      throw new Error(`HTTP Error ${res.status}`);
    }

    const tJsonStart = performance.now();
    const result = await res.json();
    console.log(`🧩 [Client:JSON] Deserialisasi JSON response dalam ${(performance.now() - tJsonStart).toFixed(2)}ms`);

    // Log Server 3-Layer Breakdown Table to Console
    if (result.metadata?.timings) {
      const tm = result.metadata.timings;
      console.log('%c⏱️ Rekap Waktu Pemrosesan Server per Fungsi:', 'color: #f59e0b; font-weight: bold;');
      console.table({
        'Layer 1 (DTC Lookup)': { 'Waktu (ms)': tm.layer1_dtc_ms },
        'Layer 2 (Sensor Validation)': { 'Waktu (ms)': tm.layer2_sensors_ms },
        'Context Builder': { 'Waktu (ms)': tm.context_build_ms },
        'Layer 3 (AI Model Inference)': { 'Waktu (ms)': tm.layer3_ai_ms },
        'Total Server Execution': { 'Waktu (ms)': tm.total_ms },
        'Total Roundtrip (Network+Server)': { 'Waktu (ms)': Number(tFetchDuration.toFixed(2)) },
      });
    }

    const tRenderStart = performance.now();
    renderAiResult(result);
    const tRenderDuration = performance.now() - tRenderStart;
    console.log(`🎨 [Client:Render] UI 3-Layer selesai dirender dalam ${tRenderDuration.toFixed(2)}ms`);

    const tClientTotal = performance.now() - tClientStart;
    console.log(`%c🏁 [Client:Total] Siklus Diagnosis Lengkap Selesai dalam ${tClientTotal.toFixed(2)}ms`, 'color: #10b981; font-weight: bold;');
    console.groupEnd();

    showToast(`Analisis 3-Layer Selesai (${Math.round(tClientTotal)}ms)`, 'success');
  } catch (err) {
    console.error('Diagnosis Error:', err);
    console.groupEnd();
    showToast(`Gagal memproses diagnosis: ${err.message}`, 'danger');
  } finally {
    btn.disabled = false;
    spinner.classList.add('hidden');
    btnText.textContent = 'Jalankan 3-Layer AI Diagnosis';
  }
}

function renderAiResult(result) {
  // Hide empty state and show diagnosis result card
  const emptyState = document.getElementById('aiEmptyState');
  const resultCard = document.getElementById('aiResultCard');
  if (emptyState) emptyState.classList.add('hidden');
  if (resultCard) resultCard.classList.remove('hidden');

  const ai = result.layers?.layer3_ai || {};
  const meta = result.metadata || {};
  const tm = meta.timings;

  // Update Meta & Risk Badge with Timing Breakdown
  let latencyDisplay = `Latency: ${meta.total_latency_ms || 0}ms`;
  if (tm) {
    latencyDisplay = `Total: ${meta.total_latency_ms}ms (L1: ${tm.layer1_dtc_ms}ms • L2: ${tm.layer2_sensors_ms}ms • L3: ${tm.layer3_ai_ms}ms)`;
  }
  latencyDisplay += ` • Engine: ${meta.ai_model || 'WRT Engine'}`;
  document.getElementById('aiResultMeta').textContent = latencyDisplay;

  const riskBadge = document.getElementById('aiRiskBadge');

  if (!result.success || ai.error) {
    if (riskBadge) {
      riskBadge.className = 'risk-badge risk-high';
      riskBadge.textContent = 'AI FAILED';
    }
    document.getElementById('aiSummaryText').textContent = ai.error || result.error || 'Layanan AI Cloud tidak dapat dihubungi. Silakan periksa koneksi internet atau API key.';
    document.getElementById('aiPrimaryCauseDesc').textContent = 'Gagal memproses reasoning AI dari cloud provider.';
    document.getElementById('aiConfidencePill').textContent = 'Keyakinan: 0%';
    const evContainer = document.getElementById('aiEvidenceList');
    if (evContainer) evContainer.innerHTML = '';
    const altContainer = document.getElementById('aiAltCausesGrid');
    if (altContainer) altContainer.innerHTML = '';
    const stepsContainer = document.getElementById('aiCheckStepsList');
    if (stepsContainer) stepsContainer.innerHTML = '<li>Periksa kuota dan validitas API Key Google AI Studio</li><li>Pastikan model yang ditentukan di .env aktif</li>';
    return;
  }

  if (riskBadge) {
    const risk = (ai.risk_level || 'medium').toLowerCase();
    riskBadge.className = `risk-badge risk-${risk}`;
    riskBadge.textContent = `${risk.toUpperCase()} RISK`;
  }

  // Summary
  document.getElementById('aiSummaryText').textContent = ai.summary || 'Diagnosis selesai.';

  // Primary Cause
  if (ai.primary_cause) {
    document.getElementById('aiPrimaryCauseDesc').textContent = ai.primary_cause.description;
    document.getElementById('aiConfidencePill').textContent = `Keyakinan: ${ai.primary_cause.confidence || '90%'}`;

    const evContainer = document.getElementById('aiEvidenceList');
    if (evContainer && ai.primary_cause.evidence) {
      evContainer.innerHTML = ai.primary_cause.evidence.map((ev) => `
        <span class="evidence-tag">${ev}</span>
      `).join('');
    }
  }

  // Alternative Causes
  const altContainer = document.getElementById('aiAltCausesGrid');
  if (altContainer && ai.alternative_causes) {
    altContainer.innerHTML = ai.alternative_causes.map((c) => `
      <div class="alt-cause-chip">
        <span>${c.description}</span>
        <strong>(${c.confidence})</strong>
      </div>
    `).join('');
  }

  // Check Steps
  const stepsContainer = document.getElementById('aiCheckStepsList');
  if (stepsContainer && ai.check_steps) {
    stepsContainer.innerHTML = ai.check_steps.map((step) => `
      <li>${step}</li>
    `).join('');
  }

  // Safety Warning
  const safetyCallout = document.getElementById('aiSafetyCallout');
  const safetyText = document.getElementById('aiSafetyText');
  if (ai.safety_warning) {
    safetyCallout.style.display = 'flex';
    safetyText.innerHTML = `<strong>Peringatan Keselamatan:</strong> ${ai.safety_warning}`;
  } else {
    safetyCallout.style.display = 'none';
  }

  // Store in global state for 3-layer printing
  state.lastAiDiagnosisResult = result;

  // Synchronize with 3-Layer Printer Preview
  const risk = (ai.risk_level || 'medium').toUpperCase();
  const summary = ai.summary || 'Analisis sistem Honda PGM-FI selesai.';

  if (document.getElementById('rtAiRisk')) {
    document.getElementById('rtAiRisk').textContent = `RISIKO: [ ${risk} RISK ]`;
  }
  if (document.getElementById('rtAiSummaryText')) {
    document.getElementById('rtAiSummaryText').textContent = summary;
  }
  if (document.getElementById('rtAiSteps') && ai.check_steps) {
    document.getElementById('rtAiSteps').innerHTML = `
      <strong>Langkah Tindakan:</strong><br>
      ${ai.check_steps.slice(0, 3).map((s, i) => `${i + 1}. ${s}`).join('<br>')}
    `;
  }
  updateReceiptPreview();
}

// ============================================
// 8. AI Chat Assistant Controller
// ============================================
function initAiChat() {
  const form = document.getElementById('chatForm');
  const input = document.getElementById('chatInputText');
  const clearBtn = document.getElementById('btnClearChatBtn');

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    await sendChatMessage(text);
  });

  // Prompt chips
  document.querySelectorAll('.chip-btn').forEach((chip) => {
    chip.addEventListener('click', async () => {
      const prompt = chip.getAttribute('data-prompt');
      if (prompt) {
        await sendChatMessage(prompt);
      }
    });
  });

  clearBtn?.addEventListener('click', () => {
    state.chatHistory = [];
    const container = document.getElementById('chatMessagesContainer');
    if (container) {
      container.innerHTML = `
        <div class="chat-msg msg-assistant">
          <div class="msg-avatar">TECH</div>
          <div class="msg-bubble">
            <div class="msg-author">WRT AI Master Technician</div>
            <div class="msg-content">
              Percakapan telah dibersihkan. Silakan tanyakan hal teknis seputar Honda PGM-FI!
            </div>
            <div class="msg-time">Sekarang</div>
          </div>
        </div>
      `;
    }
  });
}

async function sendChatMessage(text) {
  const container = document.getElementById('chatMessagesContainer');
  if (!container) return;

  // Append user message
  const userTime = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  container.insertAdjacentHTML('beforeend', `
    <div class="chat-msg msg-user">
      <div class="msg-avatar">TECH</div>
      <div class="msg-bubble">
        <div class="msg-content">${escapeHtml(text)}</div>
        <div class="msg-time">${userTime}</div>
      </div>
    </div>
  `);

  container.scrollTop = container.scrollHeight;

  // Append typing indicator
  const typingId = 'typing_' + Date.now();
  container.insertAdjacentHTML('beforeend', `
    <div class="chat-msg msg-assistant" id="${typingId}">
      <div class="msg-avatar">TECH</div>
      <div class="msg-bubble">
        <div class="msg-content" style="color: var(--text-muted);">
          <em>Sedang menganalisis basis data Honda PGM-FI...</em>
        </div>
      </div>
    </div>
  `);
  container.scrollTop = container.scrollHeight;

  state.chatHistory.push({ role: 'user', content: text });

  try {
    const res = await fetch(`${API_BASE}/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY,
      },
      body: JSON.stringify({
        message: text,
        history: state.chatHistory.slice(-6),
      }),
    });

    const json = await res.json();
    const botReply = json.message || 'Mohon maaf, tidak dapat memproses jawaban saat ini.';
    state.chatHistory.push({ role: 'assistant', content: botReply });

    const typingElem = document.getElementById(typingId);
    if (typingElem) typingElem.remove();

    const botTime = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    container.insertAdjacentHTML('beforeend', `
      <div class="chat-msg msg-assistant">
        <div class="msg-avatar">TECH</div>
        <div class="msg-bubble">
          <div class="msg-author">WRT AI Master Technician</div>
          <div class="msg-content">${formatMarkdown(botReply)}</div>
          <div class="msg-time">${botTime}</div>
        </div>
      </div>
    `);

    container.scrollTop = container.scrollHeight;
  } catch (err) {
    const typingElem = document.getElementById(typingId);
    if (typingElem) typingElem.remove();
    showToast('Gagal menghubungi AI Assistant', 'danger');
  }
}

// ============================================
// 9. Thermal Receipt & Zebra ZPL Printer Controller
// ============================================
function initPrinterView() {
  const btnPrint = document.getElementById('btnPrintReceiptNow');
  const btnUpdate = document.getElementById('btnUpdateReceiptPreview');
  const btnSendZplNet = document.getElementById('btnSendZplNetwork');
  const btnSendZplBt = document.getElementById('btnSendZplBluetooth');
  const btnSendZplUsb = document.getElementById('btnSendZplUsb');
  const btnDownloadZpl = document.getElementById('btnDownloadZpl');
  const btnCopyZpl = document.getElementById('btnCopyZpl');
  const btnCopyZplInner = document.getElementById('btnCopyZplInner');
  const formatSelect = document.getElementById('receiptPaperWidth');

  const tabVisual = document.getElementById('tabVisualReceipt');
  const tabRawZpl = document.getElementById('tabRawZpl');
  const visualContainer = document.getElementById('visualReceiptContainer');
  const rawZplContainer = document.getElementById('rawZplContainer');

  // Preview Mode Tabs
  tabVisual?.addEventListener('click', () => {
    tabVisual.classList.add('active');
    tabRawZpl.classList.remove('active');
    visualContainer?.classList.remove('hidden');
    rawZplContainer?.classList.add('hidden');
  });

  tabRawZpl?.addEventListener('click', () => {
    tabRawZpl.classList.add('active');
    tabVisual.classList.remove('active');
    rawZplContainer?.classList.remove('hidden');
    visualContainer?.classList.add('hidden');
    updateZplCodeArea();
  });

  formatSelect?.addEventListener('change', () => {
    updateReceiptPreview();
  });

  btnUpdate?.addEventListener('click', () => {
    updateReceiptPreview();
    showToast('Preview struk & kode ZPL diperbarui!', 'info');
  });

  btnPrint?.addEventListener('click', () => {
    updateReceiptPreview();
    window.print();
  });

  const zebraIpInput = document.getElementById('zebraPrinterIp');
  if (zebraIpInput && !zebraIpInput.value && envConfig.DEFAULT_PRINTER_IP) {
    zebraIpInput.value = envConfig.DEFAULT_PRINTER_IP;
  }
  const zebraPortInput = document.getElementById('zebraPrinterPort');
  if (zebraPortInput && !zebraPortInput.value && envConfig.DEFAULT_PRINTER_PORT) {
    zebraPortInput.value = envConfig.DEFAULT_PRINTER_PORT;
  }

  // Direct IP Network Print
  btnSendZplNet?.addEventListener('click', async () => {
    const ip = (document.getElementById('zebraPrinterIp')?.value || envConfig.DEFAULT_PRINTER_IP || '').trim();
    const port = parseInt(document.getElementById('zebraPrinterPort')?.value || envConfig.DEFAULT_PRINTER_PORT || '9100', 10);

    if (!ip) {
      showToast('Masukkan IP address printer Zebra!', 'danger');
      return;
    }

    const zpl = generateCurrentZPL();
    btnSendZplNet.disabled = true;
    btnSendZplNet.innerHTML = '<span>⏳</span> Mengirim ke Zebra...';

    try {
      const res = await fetch(`${API_BASE}/printer/zpl/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': API_KEY,
        },
        body: JSON.stringify({ ip, port, zpl }),
      });

      const json = await res.json();
      if (res.ok && json.success) {
        showToast(`${json.message || 'ZPL berhasil dikirim ke printer!'}`, 'success');
      } else {
        throw new Error(json.message || `Gagal mengirim ke ${ip}:${port}`);
      }
    } catch (err) {
      showToast(`Error: ${err.message}`, 'danger');
    } finally {
      btnSendZplNet.disabled = false;
      btnSendZplNet.innerHTML = 'Kirim ZPL ke IP Printer';
    }
  });

  // Web Bluetooth Direct Print
  btnSendZplBt?.addEventListener('click', async () => {
    if (!navigator.bluetooth) {
      showToast('Web Bluetooth tidak didukung browser ini. Gunakan Google Chrome.', 'danger');
      return;
    }

    const ALL_BLE_SERVICES = [
      '000018f0-0000-1000-8000-00805f9b34fb', // Standard Mobile POS
      'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Zebra BLE Service
      '38eb4a80-c570-11e3-9507-0002a5d5c51b', // Zebra ZPL/CPCL Service
      '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC Microchip Transparent UART
      '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART Service (NUS)
      '0000ff00-0000-1000-8000-00805f9b34fb', // Xprinter / POS-58
      '0000fee7-0000-1000-8000-00805f9b34fb', // WeChat POS
      '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / CC2540 Serial
      '0000fff0-0000-1000-8000-00805f9b34fb', // POS-58/POS-80
      '0000ae30-0000-1000-8000-00805f9b34fb', // Zjiang
      '0000af30-0000-1000-8000-00805f9b34fb',
      '0000fe00-0000-1000-8000-00805f9b34fb',
      '0000fe11-0000-1000-8000-00805f9b34fb',
      '00001800-0000-1000-8000-00805f9b34fb', // Generic Access
      '0000180a-0000-1000-8000-00805f9b34fb', // Device Info
      '00001801-0000-1000-8000-00805f9b34fb', // Generic Attribute
      '0000ffe1-0000-1000-8000-00805f9b34fb',
      '0000fff1-0000-1000-8000-00805f9b34fb',
    ];

    const format = document.getElementById('receiptPaperWidth')?.value || 'zpl-58';
    const isEscPos = format === '58mm' || format === '80mm' || format === 'raw';
    const printPayload = isEscPos ? generateCurrentESCPOS(format) : generateCurrentZPL();

    try {
      showToast(`Mencari printer Bluetooth (${isEscPos ? 'ESC/POS' : 'Zebra ZPL'})...`, 'info');
      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: ALL_BLE_SERVICES,
      });

      if (!device.gatt) {
        throw new Error('GATT Server tidak tersedia pada printer ini.');
      }

      showToast(`Menghubungkan ke ${device.name || 'Printer Bluetooth'}...`, 'info');
      const server = await device.gatt.connect();
      const encoder = new TextEncoder();
      const data = encoder.encode(printPayload);

      // Try discovering services
      let services = [];
      try {
        services = await server.getPrimaryServices();
      } catch (e) {
        console.warn('getPrimaryServices error:', e);
      }

      // Fallback: search known UUIDs one by one
      if (services.length === 0) {
        for (const uuid of ALL_BLE_SERVICES) {
          try {
            const s = await server.getPrimaryService(uuid);
            if (s) services.push(s);
          } catch (ignore) { }
        }
      }

      if (services.length === 0) {
        const useRawBt = confirm(
          `Printer "${device.name || 'Bluetooth'}" menggunakan protokol Classic Bluetooth SPP (bukan BLE GATT).\n\nIngin mencetak langsung via Android RawBT / Bluetooth POS Spooler sekarang?`
        );
        if (useRawBt) {
          const base64Data = btoa(unescape(encodeURIComponent(printPayload)));
          window.location.href = `rawbt:data:text/plain;base64,${base64Data}`;
          return;
        } else {
          throw new Error('Perangkat adalah Bluetooth Classic SPP. Silakan gunakan tombol "Cetak via RawBT" atau buka di Zebra Print Station.');
        }
      }

      // Find writable characteristic
      let targetChar = null;
      for (const service of services) {
        try {
          const characteristics = await service.getCharacteristics();
          for (const char of characteristics) {
            if (char.properties.write || char.properties.writeWithoutResponse) {
              targetChar = char;
              break;
            }
          }
          if (targetChar) break;
        } catch (e) {
          console.warn('Error reading chars:', e);
        }
      }

      if (!targetChar) {
        throw new Error('Tidak ditemukan karakteristik penulisan data (writable) pada printer Bluetooth ini.');
      }

      showToast('Mengirim stream ZPL ke printer...', 'info');
      const chunkSize = 64;
      for (let i = 0; i < data.length; i += chunkSize) {
        const chunk = data.slice(i, i + chunkSize);
        if (targetChar.properties.writeWithoutResponse) {
          await targetChar.writeValueWithoutResponse(chunk);
        } else {
          await targetChar.writeValue(chunk);
        }
        await new Promise((r) => setTimeout(r, 35));
      }

      // Allow printer buffer to complete physical printing before finishing
      await new Promise((r) => setTimeout(r, 800));

      showToast(`Berhasil mencetak ke printer Bluetooth ${device.name}`, 'success');
    } catch (err) {
      console.warn('Bluetooth print error:', err);
      showToast(`Bluetooth Print: ${err.message}`, 'danger');
    }
  });

  // Universal Android RawBT Direct Print
  const btnSendRawBT = document.getElementById('btnSendRawBT');
  btnSendRawBT?.addEventListener('click', () => {
    const format = document.getElementById('receiptPaperWidth')?.value || '58mm';
    const isEscPos = format === '58mm' || format === '80mm' || format === 'raw';
    const printPayload = isEscPos ? generateCurrentESCPOS(format) : generateCurrentZPL();
    const base64Data = btoa(unescape(encodeURIComponent(printPayload)));
    const rawbtUrl = `rawbt:data:text/plain;base64,${base64Data}`;
    showToast(`Membuka RawBT (${isEscPos ? 'Thermal ESC/POS' : 'Zebra ZPL'})...`, 'info');

    // Trigger intent via anchor click to bypass popup blockers
    const link = document.createElement('a');
    link.href = rawbtUrl;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      if (document.body.contains(link)) document.body.removeChild(link);
    }, 500);
  });

  // Share to Zebra Print Station / Print App
  const btnShareZpl = document.getElementById('btnShareZpl');
  btnShareZpl?.addEventListener('click', async () => {
    const zpl = generateCurrentZPL();
    const plate = document.getElementById('receiptPlate')?.value || 'B4521WRT';
    const filename = `WRT_Diagnosis_${plate.replace(/\s+/g, '_')}.zpl`;

    const blob = new Blob([zpl], { type: 'text/plain;charset=utf-8' });
    const file = new File([blob], filename, { type: 'text/plain' });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          title: 'WRT DIAGNOSIS Agent AI ZPL Print',
          text: 'Cetak Laporan Diagnosis ke Zebra Printer',
          files: [file],
        });
        showToast('Membuka di aplikasi printer Zebra!', 'success');
      } catch (e) {
        console.warn('Share error:', e);
      }
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      showToast('File .ZPL diunduh! Silakan buka di Zebra Print Station / PrintHand.', 'info');
    }
  });

  // Web Serial USB Print
  btnSendZplUsb?.addEventListener('click', async () => {
    if (!navigator.serial) {
      showToast('Web Serial tidak didukung pada browser ini. Gunakan Chrome Desktop.', 'danger');
      return;
    }

    const zpl = generateCurrentZPL();
    try {
      showToast('Pilih port USB Printer Zebra...', 'info');
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 9600 });

      const textEncoder = new TextEncoderStream();
      const writableStreamClosed = textEncoder.readable.pipeTo(port.writable);
      const writer = textEncoder.writable.getWriter();
      await writer.write(zpl);
      writer.releaseLock();
      await writableStreamClosed;
      await port.close();

      showToast('Berhasil mengirim stream ZPL via USB Serial', 'success');
    } catch (err) {
      console.warn('Serial print error:', err);
      showToast(`USB Print: ${err.message}`, 'danger');
    }
  });

  // Download .ZPL File
  btnDownloadZpl?.addEventListener('click', () => {
    const zpl = generateCurrentZPL();
    const plate = document.getElementById('receiptPlate')?.value || 'B4521WRT';
    const filename = `WRT_Diagnosis_${plate.replace(/\s+/g, '_')}_${Date.now()}.zpl`;

    const blob = new Blob([zpl], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`File ${filename} berhasil diunduh`, 'success');
  });

  // Copy ZPL Code
  const handleCopyZpl = () => {
    const zpl = generateCurrentZPL();
    navigator.clipboard.writeText(zpl).then(() => {
      showToast('Kode ZPL II berhasil disalin ke clipboard', 'success');
    }).catch(() => {
      showToast('Gagal menyalin kode ZPL', 'danger');
    });
  };

  btnCopyZpl?.addEventListener('click', handleCopyZpl);
  btnCopyZplInner?.addEventListener('click', handleCopyZpl);

  // Initial preview
  updateReceiptPreview();
}

function formatTwoCols(left, right, width = 32) {
  const half = Math.floor(width / 2);
  const l = left.padEnd(half, ' ').substring(0, half);
  const r = right.padStart(width - half, ' ').substring(0, width - half);
  return l + r;
}

function formatRow(left, right, width = 32) {
  const spaceCount = Math.max(1, width - left.length - right.length);
  return left + ' '.repeat(spaceCount) + right;
}

function wrapText(str, width = 32) {
  const words = str.split(' ');
  const lines = [];
  let currentLine = '';
  for (const word of words) {
    if ((currentLine + ' ' + word).trim().length <= width) {
      currentLine += (currentLine ? ' ' : '') + word;
    } else {
      if (currentLine) lines.push(currentLine);
      currentLine = word;
    }
  }
  if (currentLine) lines.push(currentLine);
  return lines.join('\n');
}

/**
 * Generate Raw ESC/POS Binary Text matching physical preview 100%
 */
function generateCurrentESCPOS(paperWidth = '58mm') {
  const is80 = paperWidth === '80mm';
  const width = is80 ? 42 : 32;
  const sep = '='.repeat(width);
  const dash = '-'.repeat(width);

  const ESC = '\x1B';
  const GS = '\x1D';

  let bin = '';
  bin += ESC + '@'; // Initialize printer

  // Header (Centered, Bold)
  bin += ESC + 'a' + '\x01'; // Center align
  bin += ESC + 'E' + '\x01'; // Bold ON
  bin += (document.getElementById('rtShopName')?.textContent || 'WRT DIAGNOSIS Agent AI') + '\n';
  bin += ESC + 'E' + '\x00'; // Bold OFF
  bin += (document.getElementById('rtShopAddr')?.textContent || 'Jl. Otista Raya No. 88 | WA: 0812-3456-7890') + '\n';
  bin += sep + '\n';
  bin += ESC + 'E' + '\x01';
  bin += 'HONDA PGM-FI AI DIAGNOSTIC REPORT\n';
  bin += ESC + 'E' + '\x00';
  bin += dash + '\n';

  // Metadata (Left Align)
  bin += ESC + 'a' + '\x00'; // Left align
  bin += formatRow('TANGGAL :', document.getElementById('rtDate')?.textContent || new Date().toLocaleString('id-ID'), width) + '\n';
  bin += formatRow('NO. POL :', document.getElementById('rtPlate')?.textContent || 'B 4521 WRT', width) + '\n';
  bin += formatRow('MOTOR   :', document.getElementById('rtMotor')?.textContent || 'Honda PCX 160 eSP+', width) + '\n';
  bin += formatRow('ODOMETER:', document.getElementById('rtOdo')?.textContent || '14,250 KM', width) + '\n';
  bin += formatRow('MEKANIK :', document.getElementById('rtTech')?.textContent || 'Mekanik WRT', width) + '\n';
  bin += sep + '\n';

  // [ LAYER 1: DTC RULE ENGINE ]
  bin += ESC + 'E' + '\x01';
  bin += '[1] LAYER 1: DTC RULE ENGINE\r\n';
  bin += ESC + 'E' + '\x00';
  if (state.activeDTCs.length > 0) {
    state.activeDTCs.forEach((d) => {
      bin += `* [${d.code}] ${d.name}\r\n`;
      bin += `  Status: AKTIF ${d.code === 'P0113' ? '(9 KEDIPAN MIL)' : ''}\r\n`;
    });
  } else {
    bin += '  * ECM STATUS: NORMAL (TIDAK ADA DTC)\r\n';
  }
  bin += dash + '\r\n';

  // [ LAYER 2: SENSOR KNOWLEDGE BASE ]
  bin += ESC + 'E' + '\x01';
  bin += '[2] LAYER 2: SENSOR KNOWLEDGE BASE\r\n';
  bin += ESC + 'E' + '\x00';
  bin += formatTwoCols(`RPM : ${state.sensors.rpm} rpm`, `ECT : ${state.sensors.ect_celsius} C`, width) + '\r\n';
  bin += formatTwoCols(`IAT : ${state.sensors.iat_celsius} C ${state.sensors.iat_celsius <= -30 ? '(!)' : ''}`, `TPS : ${state.sensors.tps_volt} V`, width) + '\r\n';
  bin += formatTwoCols(`VBAT: ${state.sensors.battery_volt} V`, `MAP : ${state.sensors.map_kpa} kPa`, width) + '\r\n';
  bin += dash + '\r\n';

  // [ LAYER 3: GOOGLE GEMINI AI REASONING ]
  bin += ESC + 'E' + '\x01';
  bin += '[3] LAYER 3: AI REASONING (GEMINI)\r\n';
  bin += ESC + 'E' + '\x00';

  const aiDiag = state.lastAiDiagnosisResult?.layers?.layer3_ai || {};
  const risk = (aiDiag.risk_level || 'MEDIUM').toUpperCase();
  bin += `RISIKO: [ ${risk} RISK ]\r\n\r\n`;

  const summary = aiDiag.summary || document.getElementById('rtAiSummaryText')?.textContent || 'Analisis sistem Honda PGM-FI selesai.';
  bin += wrapText(summary.trim(), width) + '\r\n\r\n';

  if (aiDiag.primary_cause?.description) {
    bin += `Penyebab (${aiDiag.primary_cause.confidence || '90%'}):\r\n`;
    bin += wrapText(aiDiag.primary_cause.description, width) + '\r\n\r\n';
  }

  if (aiDiag.check_steps && aiDiag.check_steps.length > 0) {
    bin += 'Langkah Tindakan:\r\n';
    aiDiag.check_steps.slice(0, 4).forEach((s, i) => {
      bin += wrapText(`${i + 1}. ${s}`, width) + '\r\n';
    });
    bin += '\r\n';
  }

  if (aiDiag.safety_warning) {
    bin += `Perhatian: [!] ${aiDiag.safety_warning}\r\n\r\n`;
  }

  bin += sep + '\r\n';

  // Footer (Centered)
  bin += ESC + 'a' + '\x01';
  bin += 'Scan QR Riwayat Servis Digital\r\n';
  bin += (document.getElementById('receiptNotes')?.value || 'Garansi servis sensor 14 hari kerja.') + '\r\n';
  bin += 'Terima kasih atas kunjungan Anda!\r\n';
  bin += '\r\n\r\n\r\n\r\n';
  bin += GS + 'V' + '\x41' + '\x03'; // Partial Cut

  return bin;
}

/**
 * Generate Zero-Collision Zebra ZPL Code matching physical preview layout exactly
 */
function generateCurrentZPL() {
  const shopName = (document.getElementById('rtShopName')?.textContent || 'WRT DIAGNOSIS Agent AI').toUpperCase();
  const shopAddr = document.getElementById('rtShopAddr')?.textContent || 'Jl. Otista Raya No. 88 | WA: 0812-3456-7890';
  const plate = document.getElementById('rtPlate')?.textContent || 'B 4521 WRT';
  const motor = document.getElementById('rtMotor')?.textContent || 'Honda PCX 160 eSP+';
  const odo = document.getElementById('rtOdo')?.textContent || '14,250 KM';
  const tech = document.getElementById('rtTech')?.textContent || 'Mekanik WRT';
  const dateStr = document.getElementById('rtDate')?.textContent || new Date().toLocaleString('id-ID');
  const aiDiag = state.lastAiDiagnosisResult?.layers?.layer3_ai || {};
  const aiSummary = (aiDiag.summary || document.getElementById('rtAiSummaryText')?.textContent || 'Analisis sistem selesai.').trim();
  const primaryCause = (aiDiag.primary_cause?.description || '').trim();
  const risk = (aiDiag.risk_level || 'MEDIUM').toUpperCase();
  const notes = (document.getElementById('receiptNotes')?.value || 'Garansi servis sensor 14 hari kerja.').trim();
  const format = document.getElementById('receiptPaperWidth')?.value || 'zpl-58';

  const width = format === 'zpl-100' ? 800 : format === 'zpl-80' ? 600 : 440;
  const margin = 16;
  const contentWidth = width - (margin * 2);
  const maxCharsLine = Math.floor(contentWidth / 14);

  let y = 12;
  let bodyZpl = '';

  function escapeZpl(str) {
    if (!str) return '';
    return str.replace(/[\^~]/g, '');
  }

  function addTextLine(text, fontSize = 20) {
    if (!text) return;
    bodyZpl += `^FO${margin},${y}^A0N,${fontSize},${fontSize}^FD${escapeZpl(text)}^FS\n`;
    y += Math.round(fontSize * 1.25);
  }

  function addCenterText(text, fontSize = 22) {
    if (!text) return;
    bodyZpl += `^FO${margin},${y}^A0N,${fontSize},${fontSize}^FB${contentWidth},1,0,C,0^FD${escapeZpl(text)}^FS\n`;
    y += Math.round(fontSize * 1.3);
  }

  function addWrappedParagraph(text, fontSize = 18, indent = '') {
    if (!text) return;
    const words = text.split(/\s+/);
    let cur = '';
    for (const w of words) {
      if ((cur + ' ' + w).trim().length <= maxCharsLine) {
        cur = (cur ? cur + ' ' : '') + w;
      } else {
        if (cur) {
          bodyZpl += `^FO${margin},${y}^A0N,${fontSize},${fontSize}^FD${escapeZpl(indent + cur)}^FS\n`;
          y += Math.round(fontSize * 1.25);
        }
        cur = w;
      }
    }
    if (cur) {
      bodyZpl += `^FO${margin},${y}^A0N,${fontSize},${fontSize}^FD${escapeZpl(indent + cur)}^FS\n`;
      y += Math.round(fontSize * 1.25);
    }
  }

  function addDivider(thickness = 2) {
    y += 4;
    bodyZpl += `^FO${margin},${y}^GB${contentWidth},${thickness},${thickness}^FS\n`;
    y += thickness + 8;
  }

  // 1. Header (Starts at top without giant margin)
  addCenterText(shopName, 26);
  addCenterText(shopAddr, 18);
  addDivider(3);
  addCenterText('3-LAYER AI DIAGNOSTIC REPORT', 20);
  addDivider(1);

  // 2. Metadata Grid
  addTextLine(`TANGGAL : ${dateStr}`, 18);
  addTextLine(`NO. POL : ${plate}`, 20);
  addTextLine(`MOTOR   : ${motor}`, 18);
  addTextLine(`ODOMETER: ${odo}`, 18);
  addTextLine(`MEKANIK : ${tech}`, 18);
  addDivider(3);

  // [ LAYER 1: DTC RULE ENGINE ]
  addTextLine('[1] LAYER 1: DTC RULE ENGINE', 22);
  y += 4;

  if (state.activeDTCs.length > 0) {
    state.activeDTCs.forEach((d) => {
      const code = d.code;
      const name = (d.name || '').substring(0, 24).toUpperCase();
      const blinkInfo = code === 'P0113' ? ' (9K)' : '';
      addTextLine(`* [${code}] ${name}${blinkInfo}`, 18);
      addTextLine(`  Status: AKTIF (Prioritas: ${(d.priority || 'medium').toUpperCase()})`, 16);
    });
  } else {
    addTextLine('* ECM STATUS: NORMAL (TIDAK ADA DTC)', 18);
  }
  addDivider(1);

  // [ LAYER 2: SENSOR KNOWLEDGE BASE ]
  addTextLine('[2] LAYER 2: SENSOR KNOWLEDGE BASE', 22);
  y += 4;
  const col2X = margin + Math.round(contentWidth / 2);
  bodyZpl += `^FO${margin},${y}^A0N,18,18^FDRPM : ${state.sensors.rpm} rpm^FS^FO${col2X},${y}^A0N,18,18^FDECT : ${state.sensors.ect_celsius} C^FS\n`;
  y += 22;
  const iatWarn = state.sensors.iat_celsius <= -30 ? ' (!)' : '';
  bodyZpl += `^FO${margin},${y}^A0N,18,18^FDIAT : ${state.sensors.iat_celsius} C${iatWarn}^FS^FO${col2X},${y}^A0N,18,18^FDTPS : ${state.sensors.tps_volt} V^FS\n`;
  y += 22;
  bodyZpl += `^FO${margin},${y}^A0N,18,18^FDVBAT: ${state.sensors.battery_volt} V^FS^FO${col2X},${y}^A0N,18,18^FDMAP : ${state.sensors.map_kpa} kPa^FS\n`;
  y += 28;
  addDivider(1);

  // [ LAYER 3: AI REASONING (GOOGLE GEMINI) ]
  addTextLine(`[3] LAYER 3: AI REASONING [${risk}]`, 22);
  y += 4;

  if (aiSummary) {
    addTextLine('Ringkasan Kondisi:', 18);
    addWrappedParagraph(aiSummary, 17);
    y += 4;
  }

  if (primaryCause) {
    const conf = aiDiag.primary_cause?.confidence || '90%';
    addTextLine(`Penyebab Utama (Keyakinan: ${conf}):`, 18);
    addWrappedParagraph(`- ${primaryCause}`, 17);
    y += 4;
  }

  if (aiDiag.check_steps && aiDiag.check_steps.length > 0) {
    addTextLine('SOP Langkah Tindakan Mekanik:', 18);
    aiDiag.check_steps.slice(0, 4).forEach((s, idx) => {
      addWrappedParagraph(`${idx + 1}. ${s}`, 16);
    });
    y += 4;
  }

  if (aiDiag.safety_warning) {
    addTextLine('Peringatan Keselamatan:', 18);
    addWrappedParagraph(`[!] ${aiDiag.safety_warning}`, 16);
    y += 4;
  }

  addDivider(3);

  // 6. QR Code & Footer
  const qrX = Math.round((width - 120) / 2);
  const cleanPlate = plate.replace(/[^A-Za-z0-9]/g, '');
  const qrUrl = `https://wrt.garage/r/${cleanPlate}`;
  bodyZpl += `^FO${qrX},${y}^BQN,2,4^FDMM,AAC-${qrUrl}^FS\n`;
  y += 135;

  addCenterText('Scan QR Riwayat Servis Digital', 16);
  addCenterText(notes || 'Garansi servis sensor 14 hari kerja.', 16);
  addCenterText('Presisi • Cepat • Terpercaya', 14);
  y += 30;

  const totalLength = y + 100;

  let zpl = '^XA\n';
  zpl += `^PW${width}\n`;
  zpl += `^LL${totalLength}\n`;
  zpl += '^LT0\n';      // Zero Top Offset
  zpl += '^LH0,0\n';    // Zero Label Home
  zpl += '^MNN\n';      // Continuous Media Tracking
  zpl += '^MD15\n';     // High Darkness
  zpl += '^PON\n';
  zpl += '^CI28\n';
  zpl += bodyZpl;
  zpl += `^FO0,${totalLength - 10}^FD ^FS\n`;
  zpl += '^XZ\n';

  return zpl;
}

function updateZplCodeArea() {
  const codeArea = document.getElementById('rawZplCodeArea');
  if (codeArea) {
    codeArea.value = generateCurrentZPL();
  }
}

function updateReceiptPreview() {
  const isLive = btLinkState.hasReceivedData;
  const shopName = document.getElementById('receiptShopName')?.value || 'WRT DIAGNOSIS Agent AI';
  const shopAddr = document.getElementById('receiptShopAddress')?.value || 'Jl. Otista Raya No. 88 | WA: 0812-3456-7890';
  const plate = document.getElementById('receiptPlate')?.value || '--';
  const motor = document.getElementById('receiptMotor')?.value || (isLive ? state.currentVehicle.name : '--');
  const tech = document.getElementById('receiptTech')?.value || 'Mekanik WRT';
  const notes = document.getElementById('receiptNotes')?.value || 'Garansi servis sensor 14 hari kerja.';
  const odoVal = document.getElementById('aiMileage')?.value || state.currentVehicle.mileage;
  const odo = odoVal ? `${Number(odoVal).toLocaleString('id-ID')} KM` : '-- KM';

  document.getElementById('rtShopName').textContent = shopName;
  document.getElementById('rtShopAddr').textContent = shopAddr;
  document.getElementById('rtPlate').textContent = plate;
  document.getElementById('rtMotor').textContent = motor;
  document.getElementById('rtTech').textContent = tech;
  document.getElementById('rtOdo').textContent = odo;
  document.getElementById('rtNotes').innerHTML = `${escapeHtml(notes)}<br>Terima kasih atas kunjungan Anda!`;
  document.getElementById('rtDate').textContent = new Date().toLocaleString('id-ID');

  // Dynamically update DTC list in preview
  const dtcContainer = document.getElementById('rtDtcList');
  if (dtcContainer) {
    if (state.activeDTCs.length > 0) {
      dtcContainer.innerHTML = state.activeDTCs.map((d) => `
        <div class="r-dtc-item">
          <div><strong>[${d.code}] ${d.name.toUpperCase()}</strong></div>
          <div>Status: AKTIF ${d.code === 'P0113' ? '(9 KEDIPAN MIL)' : ''}</div>
        </div>
      `).join('');
    } else if (isLive) {
      dtcContainer.innerHTML = '<div class="r-dtc-item"><div><strong>[ECM NORMAL]</strong></div><div>Status: TIDAK ADA KODE ERROR</div></div>';
    } else {
      dtcContainer.innerHTML = '<div class="r-dtc-item"><div><strong>[MENUNGGU SCAN ECU]</strong></div><div>Status: --</div></div>';
    }
  }

  // Dynamically update Telemetry in preview
  const telemContainer = document.getElementById('rtTelemetryGrid');
  if (telemContainer) {
    if (isLive) {
      telemContainer.innerHTML = `
        <div>RPM : ${state.sensors.rpm.toLocaleString('id-ID')} rpm</div>
        <div>ECT : ${state.sensors.ect_celsius} °C</div>
        <div>IAT : ${state.sensors.iat_celsius} °C ${state.sensors.iat_celsius <= -30 ? '(ANOMALI)' : ''}</div>
        <div>TPS : ${state.sensors.tps_volt} V</div>
        <div>VBAT: ${state.sensors.battery_volt} V</div>
        <div>MAP : ${state.sensors.map_kpa} kPa</div>
      `;
    } else {
      telemContainer.innerHTML = `
        <div>RPM : -- rpm</div>
        <div>ECT : -- °C</div>
        <div>IAT : -- °C</div>
        <div>TPS : -- V</div>
        <div>VBAT: -- V</div>
        <div>MAP : -- kPa</div>
      `;
    }
  }

  updateZplCodeArea();
}

// ============================================
// 10. Honda ECU Database Explorer
// ============================================
async function initEcuDatabase() {
  const searchInput = document.getElementById('ecuSearchInput');
  searchInput?.addEventListener('input', (e) => {
    filterEcuTable(e.target.value);
  });

  try {
    const res = await fetch(`${API_BASE}/motors`);
    if (res.ok) {
      const json = await res.json();
      state.motorsDatabase = json.data || [];
      renderEcuTable(state.motorsDatabase);
    }
  } catch (err) {
    console.warn('Failed to load ECU database:', err);
  }
}

function renderEcuTable(data) {
  const tbody = document.getElementById('ecuTableBody');
  if (!tbody) return;

  const rows = [];
  data.forEach((group) => {
    group.variants.forEach((v) => {
      rows.push(`
        <tr>
          <td><strong>${group.model}</strong></td>
          <td><span class="meta-tag tag-mono">${v.model_code}</span></td>
          <td>${v.year_start}–${v.year_end || 'Sekarang'}</td>
          <td><strong style="color: var(--accent-cyan); font-family: var(--font-mono);">${v.part_number}</strong></td>
          <td>${v.manufacturer}</td>
          <td><span class="badge-status status-good">${v.protocol}</span></td>
          <td>
            <button class="btn btn-sm btn-outline" onclick="selectMotorPreset('${group.model}', '${v.model_code}', '${v.part_number}', '${v.manufacturer}')">
              Pilih Motor
            </button>
          </td>
        </tr>
      `);
    });
  });

  tbody.innerHTML = rows.join('');
}

function filterEcuTable(query) {
  const q = query.toLowerCase();
  const filtered = state.motorsDatabase.map((g) => ({
    model: g.model,
    variants: g.variants.filter((v) =>
      g.model.toLowerCase().includes(q) ||
      v.model_code.toLowerCase().includes(q) ||
      v.part_number.toLowerCase().includes(q) ||
      v.manufacturer.toLowerCase().includes(q)
    ),
  })).filter((g) => g.variants.length > 0);

  renderEcuTable(filtered);
}

window.selectMotorPreset = function (model, code, part, mfg) {
  state.currentVehicle.name = `${model} (${code})`;
  state.currentVehicle.modelCode = code;
  state.currentVehicle.partNumber = part;
  state.currentVehicle.manufacturer = mfg;

  document.getElementById('heroBikeName').textContent = `Honda ${model} (${code})`;
  document.getElementById('heroEcuPart').textContent = `Part: ${part}`;
  document.getElementById('heroEcuMfg').textContent = mfg;
  document.getElementById('aiMotorModel').value = `Honda ${model} (${part})`;
  document.getElementById('receiptMotor').value = `Honda ${model}`;

  switchView('view-dashboard');
  showToast(`Kendaraan aktif diset ke: Honda ${model} [${part}]`, 'success');
};

// ============================================
// 11. K-Line HEX Terminal Controller
// ============================================
function initTerminal() {
  const form = document.getElementById('terminalForm');
  const input = document.getElementById('terminalInputHex');
  const screen = document.getElementById('terminalScreen');
  const clearBtn = document.getElementById('btnClearTerminal');

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const hex = input.value.trim();
    if (!hex) return;
    sendTerminalHex(hex);
  });

  clearBtn?.addEventListener('click', () => {
    if (screen) screen.innerHTML = '';
  });

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hex = btn.getAttribute('data-hex');
      if (hex) {
        input.value = hex;
        sendTerminalHex(hex);
      }
    });
  });
}

function sendTerminalHex(hex) {
  const screen = document.getElementById('terminalScreen');
  if (!screen) return;

  const time = new Date().toLocaleTimeString('id-ID');
  screen.insertAdjacentHTML('beforeend', `
    <div class="term-line term-tx"><span class="term-time">${time}</span> TX -&gt; ${hex}</div>
  `);

  // If connected to ESP32 (via Android Bluetooth or Laptop Web Serial), send raw frame to hardware
  if (isEsp32Connected()) {
    sendToEsp32({ cmd: 'raw', hex: hex });
    screen.scrollTop = screen.scrollHeight;
    return;
  }

  // Real Hardware Mode & Offline: Report error honestly!
  screen.insertAdjacentHTML('beforeend', `
    <div class="term-line term-error" style="color: #ef4444;"><span class="term-time">${time}</span> [ERROR] Gagal kirim: ESP32 belum terhubung ke ECU motor!</div>
  `);
  screen.scrollTop = screen.scrollHeight;
  showToast('❌ ESP32 Offline: Klik "ESP32: Hubungkan" terlebih dahulu!', 'danger');
}

// ============================================
// 12. Service Sessions History Controller
// ============================================
async function initSessions() {
  const btnNew = document.getElementById('btnNewSession');
  btnNew?.addEventListener('click', async () => {
    await createNewSessionPrompt();
  });

  try {
    const res = await fetch(`${API_BASE}/sessions`, {
      headers: { 'X-API-Key': API_KEY },
    });
    if (res.ok) {
      const json = await res.json();
      state.sessionsList = json.data || [];
      renderSessionsTable(state.sessionsList);
    }
  } catch (e) {
    console.warn('Sessions load error:', e);
  }
}

function renderSessionsTable(sessions) {
  const tbody = document.getElementById('sessionsTableBody');
  if (!tbody) return;

  if (sessions.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: var(--text-muted);">Belum ada sesi servis yang dicatat.</td></tr>';
    return;
  }

  tbody.innerHTML = sessions.map((s) => `
    <tr>
      <td>${new Date(s.started_at || Date.now()).toLocaleDateString('id-ID')}</td>
      <td><strong>${s.vehicle_model || 'PCX 160 eSP+'}</strong></td>
      <td><span class="meta-tag tag-mono">${s.plate_number || 'B 4521 WRT'}</span></td>
      <td>${s.technician_name || 'Mekanik WRT'}</td>
      <td>${s.complaint || 'Pemeriksaan rutin PGM-FI'}</td>
      <td><span class="badge-status ${s.status === 'completed' ? 'status-good' : 'status-warn'}">${s.status || 'open'}</span></td>
      <td style="font-family: var(--font-mono);">Rp ${(s.total_cost_idr || 75000).toLocaleString('id-ID')}</td>
      <td>
        <button class="btn btn-sm btn-outline" onclick="viewSessionDetail('${s.id}')">Lihat</button>
      </td>
    </tr>
  `).join('');
}

async function createNewSessionPrompt() {
  const complaint = prompt('Masukkan keluhan motor:', 'Tarikan gas brebet saat akselerasi');
  if (!complaint) return;

  try {
    const res = await fetch(`${API_BASE}/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY,
      },
      body: JSON.stringify({
        mileage_at_svc: 14250,
        complaint,
      }),
    });

    if (res.ok) {
      showToast('Sesi servis baru berhasil dibuat!', 'success');
      initSessions();
    }
  } catch (err) {
    showToast('Gagal membuat sesi servis baru', 'danger');
  }
}

window.viewSessionDetail = function (id) {
  showToast(`Membuka sesi servis ID: ${id.substring(0, 8)}...`, 'info');
  switchView('view-ai');
};

// ============================================
// 13. API Health Checker
// ============================================
async function checkApiHealth() {
  const pill = document.getElementById('apiStatusPill');
  const text = document.getElementById('apiStatusText');

  try {
    const res = await fetch(`${API_BASE}/health`);
    if (res.ok) {
      if (text) text.textContent = 'API: Online';
      if (pill) pill.className = 'status-pill status-connected';
    } else {
      throw new Error();
    }
  } catch (e) {
    if (text) text.textContent = 'API: Offline';
    if (pill) pill.className = 'status-pill status-warn';
  }
}

// ============================================
// Utility Helpers
// ============================================
function showToast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = msg;

  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4000);
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[m]));
}

function formatMarkdown(text) {
  return text
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n\n/g, '<br><br>')
    .replace(/\n/g, '<br>');
}

// Register PWA Service Worker for Android Installation
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => console.log('[PWA] ServiceWorker registered with scope:', reg.scope))
      .catch((err) => console.warn('[PWA] ServiceWorker registration failed:', err));
  });
}

