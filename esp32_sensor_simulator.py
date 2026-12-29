"""
WRT-Garage ESP32 Live Telemetry Simulator
=========================================
Simulator ESP32 Virtual untuk testing aplikasi Web / Mobile WRT Diagnosis.
Bekerja via Port COM (Serial) atau Virtual Serial (com0com / USB-to-TTL loopback).

Fitur:
- Mensimulasikan respon handshake {"type":"connect_result","success":true,"part_number":"38770-K1Z-N21"}
- Mensimulasikan respon DTC (DTC Aktif / DTC Bersih)
- Mensimulasikan streaming 5Hz live telemetry (RPM, TPS, ECT, IAT, MAP, O2, VBAT, IACV, Fuel Trim, Speed)
- Parameter sensor berubah dinamis menyerupai motor hidup (gas ditarik berkala, suhu naik stabil)
- Terdapat opsi Mode Standalone (Console / Print Test) dan Mode Serial Port
"""

import json
import math
import random
import sys
import time

try:
    import serial
    import serial.tools.list_ports
    HAS_PYSERIAL = True
except ImportError:
    HAS_PYSERIAL = False


class ESP32Simulator:
    def __init__(self, port_name=None, baudrate=115200):
        self.port_name = port_name
        self.baudrate = baudrate
        self.ser = None
        self.is_connected_ecu = False
        self.sim_tick = 0
        self.throttle_phase = 0.0

        # Sensor base states
        self.base_rpm = 1600.0
        self.base_ect = 75.0
        self.base_iat = 32.5
        self.base_map = 34.0
        self.base_vbat = 14.1

    def open_port(self):
        if not HAS_PYSERIAL:
            print("[!] Library 'pyserial' belum terinstall.")
            print("    Silakan install dengan: pip install pyserial")
            return False

        if not self.port_name:
            ports = list(serial.tools.list_ports.comports())
            if not ports:
                print("[!] Tidak ada port COM terdeteksi di Windows.")
                return False
            print("\nDaftar Port COM yang tersedia:")
            for idx, p in enumerate(ports):
                print(f"  [{idx + 1}] {p.device} - {p.description}")
            choice = input(f"Pilih nomor port [1-{len(ports)}] atau ketik nama port (cth COM4): ").strip()
            if choice.isdigit() and 1 <= int(choice) <= len(ports):
                self.port_name = ports[int(choice) - 1].device
            else:
                self.port_name = choice

        try:
            self.ser = serial.Serial(self.port_name, self.baudrate, timeout=0.1)
            print(f"[+] Berhasil membuka {self.port_name} pada {self.baudrate} bps.")
            return True
        except Exception as e:
            print(f"[-] Gagal membuka port {self.port_name}: {e}")
            return False

    def generate_telemetry(self):
        self.sim_tick += 1
        self.throttle_phase += 0.08

        # Simulasi gas ditarik setiap beberapa detik
        # Pola throttle naik-turun halus menggunakan fungsi gelombang sinus
        wave = math.sin(self.throttle_phase)
        is_revving = wave > 0.4

        if is_revving:
            rev_factor = (wave - 0.4) / 0.6
            rpm = self.base_rpm + (rev_factor * 5200) + random.uniform(-50, 50)
            tps_volt = 0.48 + (rev_factor * 3.2)
            map_kpa = self.base_map + (rev_factor * 45) + random.uniform(-1, 1)
            speed = int(rev_factor * 85)
        else:
            rpm = self.base_rpm + random.uniform(-35, 35)
            tps_volt = 0.48 + random.uniform(-0.01, 0.01)
            map_kpa = self.base_map + random.uniform(-0.5, 0.5)
            speed = 0

        # Suhu mesin meningkat perlahan hingga stabil di 88-92 C
        if self.base_ect < 89.0:
            self.base_ect += 0.02
        ect = self.base_ect + random.uniform(-0.2, 0.2)

        # O2 sensor switching (0.1V - 0.9V) khas narrow-band closed loop
        o2_volt = 0.5 + 0.38 * math.sin(self.sim_tick * 0.4) + random.uniform(-0.04, 0.04)

        # Tegangan Aki saat kiprok aktif
        vbat = self.base_vbat + (0.3 if rpm > 2500 else 0.0) + random.uniform(-0.05, 0.05)

        data = {
            "type": "live_data",
            "ts": int(time.time() * 1000),
            "data": {
                "rpm": int(rpm),
                "tps": round(tps_volt, 2),
                "ect": round(ect, 1),
                "iat": round(self.base_iat + random.uniform(-0.2, 0.2), 1),
                "map": round(map_kpa, 1),
                "o2": round(o2_volt, 2),
                "battery": round(vbat, 1),
                "iacv": 28 if rpm < 2000 else 15,
                "fuel_trim": round(math.sin(self.sim_tick * 0.2) * 2.5, 1),
                "speed": speed
            }
        }
        return data

    def send_json(self, payload):
        line = json.dumps(payload) + "\n"
        if self.ser and self.ser.is_open:
            self.ser.write(line.encode("utf-8"))
        print(f">> [TX]: {line.strip()}")

    def handle_command(self, cmd_str):
        cmd_str = cmd_str.strip()
        if not cmd_str:
            return

        print(f"<< [RX Command]: {cmd_str}")
        try:
            req = json.loads(cmd_str)
            cmd = req.get("cmd")
        except json.JSONDecodeError:
            print("   [!] Format bukan JSON")
            return

        if cmd == "connect":
            self.is_connected_ecu = True
            resp = {
                "type": "connect_result",
                "ts": int(time.time() * 1000),
                "success": True,
                "part_number": "38770-K1Z-N21",
                "firmware": "PGM-FI v2.1"
            }
            self.send_json(resp)

        elif cmd == "disconnect":
            self.is_connected_ecu = False
            resp = {
                "type": "disconnect_result",
                "ts": int(time.time() * 1000),
                "success": True
            }
            self.send_json(resp)

        elif cmd == "read_dtc":
            # Simulasi DTC bersih atau 1 kode sejarah
            resp = {
                "type": "dtc_result",
                "ts": int(time.time() * 1000),
                "success": True,
                "count": 0,
                "dtc": []
            }
            self.send_json(resp)

        elif cmd == "clear_dtc":
            resp = {
                "type": "clear_dtc_result",
                "ts": int(time.time() * 1000),
                "success": True
            }
            self.send_json(resp)

        elif cmd == "read_live":
            self.send_json(self.generate_telemetry())

    def run(self):
        print("=" * 60)
        print("   WRT GARAGE - ESP32 VIRTUAL SENSOR SIMULATOR")
        print("=" * 60)

        use_serial = False
        if HAS_PYSERIAL:
            mode = input("Jalankan via Port Serial (COM) atau Console Demo? [s/c] (default: s): ").strip().lower()
            if mode != "c":
                use_serial = self.open_port()

        if not use_serial:
            print("\n[i] Berjalan dalam Console Demo Mode.")
            print("    Mengalirkan data JSON telemetri 5 Hz langsung ke layar.")
            print("    Tekan Ctrl + C untuk berhenti.\n")
            self.is_connected_ecu = True
            try:
                while True:
                    telemetry = self.generate_telemetry()
                    print(f"[LIVE STREAM 5Hz] => {json.dumps(telemetry)}")
                    time.sleep(0.2)
            except KeyboardInterrupt:
                print("\nSimulator dihentikan.")
                return

        print("\n[+] Simulator ESP32 Aktif. Menunggu perintah dari Web/Mobile WRT...")
        print("    (Buka Browser Chrome -> Klik tombol 'ESP32: Hubungkan' -> Pilih Port COM)\n")

        rx_buffer = ""
        last_stream_time = time.time()

        try:
            while True:
                # 1. Baca perintah incoming dari Web Serial / Bluetooth
                if self.ser.in_waiting > 0:
                    raw = self.ser.read(self.ser.in_waiting).decode("utf-8", errors="ignore")
                    rx_buffer += raw
                    while "\n" in rx_buffer:
                        line, rx_buffer = rx_buffer.split("\n", 1)
                        self.handle_command(line)

                # 2. Jika ECU status sudah connected, otomatis stream 5Hz (setiap 200ms)
                now = time.time()
                if self.is_connected_ecu and (now - last_stream_time) >= 0.2:
                    last_stream_time = now
                    telemetry = self.generate_telemetry()
                    self.send_json(telemetry)

                time.sleep(0.01)

        except KeyboardInterrupt:
            print("\n[!] Simulator dihentikan oleh pengguna.")
        finally:
            if self.ser and self.ser.is_open:
                self.ser.close()
                print("[*] Port Serial ditutup.")


if __name__ == "__main__":
    port_arg = sys.argv[1] if len(sys.argv) > 1 else None
    sim = ESP32Simulator(port_name=port_arg)
    sim.run()
