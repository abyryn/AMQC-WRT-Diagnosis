package com.wrtmobile;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;

/**
 * WRT Garage — Android Native Classic Bluetooth SPP Bridge
 * Bridges ESP32 BluetoothSerial (K-Line Honda PGM-FI) with WebView JavaScript
 */
public class AndroidBluetoothBridge {
    private static final String TAG = "WRT_BT_Bridge";
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    private final Activity activity;
    private final WebView webView;
    private final Handler mainHandler;

    private BluetoothAdapter bluetoothAdapter;
    private BluetoothSocket bluetoothSocket;
    private OutputStream outputStream;
    private BufferedReader bufferedReader;
    private Thread workerThread;
    private volatile boolean isConnected = false;

    public AndroidBluetoothBridge(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        this.mainHandler = new Handler(Looper.getMainLooper());
        this.bluetoothAdapter = BluetoothAdapter.getDefaultAdapter();
    }

    private boolean checkPermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            boolean connectGranted = ContextCompat.checkSelfPermission(activity, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
            boolean scanGranted = ContextCompat.checkSelfPermission(activity, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED;
            if (!connectGranted || !scanGranted) {
                ActivityCompat.requestPermissions(activity, new String[]{
                        Manifest.permission.BLUETOOTH_CONNECT,
                        Manifest.permission.BLUETOOTH_SCAN
                }, 101);
                return false;
            }
        }
        return true;
    }

    @JavascriptInterface
    public boolean isSupported() {
        return bluetoothAdapter != null;
    }

    @JavascriptInterface
    public boolean isConnected() {
        return isConnected && bluetoothSocket != null && bluetoothSocket.isConnected();
    }

    @JavascriptInterface
    public String getPairedDevices() {
        if (!checkPermissions() || bluetoothAdapter == null) {
            return "[]";
        }

        JSONArray array = new JSONArray();
        try {
            Set<BluetoothDevice> pairedDevices = bluetoothAdapter.getBondedDevices();
            if (pairedDevices != null) {
                for (BluetoothDevice device : pairedDevices) {
                    JSONObject obj = new JSONObject();
                    obj.put("name", device.getName() != null ? device.getName() : "Unknown");
                    obj.put("address", device.getAddress());
                    array.put(obj);
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "Error fetching paired devices", e);
        }
        return array.toString();
    }

    @JavascriptInterface
    public void openBluetoothSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
            activity.startActivity(intent);
        } catch (Exception e) {
            Log.e(TAG, "Failed to open Bluetooth settings", e);
        }
    }

    @JavascriptInterface
    public void connect(final String target) {
        if (!checkPermissions()) {
            notifyStatus("error", "Izin Bluetooth belum diberikan");
            return;
        }

        if (bluetoothAdapter == null || !bluetoothAdapter.isEnabled()) {
            notifyStatus("error", "Bluetooth Android tidak aktif");
            return;
        }

        notifyStatus("connecting", "Menghubungkan ke " + target + "...");

        new Thread(() -> {
            try {
                BluetoothDevice targetDevice = null;
                Set<BluetoothDevice> bonded = bluetoothAdapter.getBondedDevices();
                if (bonded != null) {
                    for (BluetoothDevice dev : bonded) {
                        if (dev.getAddress().equalsIgnoreCase(target) ||
                            (dev.getName() != null && dev.getName().equalsIgnoreCase(target)) ||
                            (dev.getName() != null && dev.getName().contains("WRT-Garage"))) {
                            targetDevice = dev;
                            break;
                        }
                    }
                }

                if (targetDevice == null) {
                    // Try by direct MAC if formatted as MAC
                    if (target.contains(":")) {
                        targetDevice = bluetoothAdapter.getRemoteDevice(target);
                    }
                }

                if (targetDevice == null) {
                    notifyStatus("error", "Perangkat \"" + target + "\" belum di-pair di Android");
                    return;
                }

                disconnectInternal();

                Log.d(TAG, "Creating RFCOMM socket to " + targetDevice.getName() + " (" + targetDevice.getAddress() + ")");
                bluetoothSocket = targetDevice.createRfcommSocketToServiceRecord(SPP_UUID);
                bluetoothAdapter.cancelDiscovery();
                bluetoothSocket.connect();

                outputStream = bluetoothSocket.getOutputStream();
                bufferedReader = new BufferedReader(new InputStreamReader(bluetoothSocket.getInputStream(), StandardCharsets.UTF_8));
                isConnected = true;

                final String devName = targetDevice.getName();
                notifyStatus("connected", devName != null ? devName : targetDevice.getAddress());

                // Start listening thread
                workerThread = new Thread(this::listenForData);
                workerThread.start();

            } catch (Exception e) {
                Log.e(TAG, "Connection failed", e);
                disconnectInternal();
                notifyStatus("error", "Gagal terhubung: " + e.getMessage());
            }
        }).start();
    }

    private void listenForData() {
        Log.d(TAG, "Started Bluetooth listener thread");
        while (isConnected && bufferedReader != null) {
            try {
                String line = bufferedReader.readLine();
                if (line == null) break; // Stream closed
                line = line.trim();
                if (!line.isEmpty()) {
                    final String safeData = line;
                    mainHandler.post(() -> {
                        String js = "if (window.onBluetoothData) { window.onBluetoothData(" + JSONObject.quote(safeData) + "); }";
                        webView.evaluateJavascript(js, null);
                    });
                }
            } catch (Exception e) {
                Log.w(TAG, "Read error / disconnected: " + e.getMessage());
                break;
            }
        }
        disconnectInternal();
        notifyStatus("disconnected", "Koneksi Bluetooth terputus");
    }

    @JavascriptInterface
    public boolean send(String message) {
        if (!isConnected || outputStream == null) {
            Log.w(TAG, "Cannot send: not connected");
            return false;
        }
        try {
            String toSend = message.endsWith("\n") ? message : message + "\n";
            outputStream.write(toSend.getBytes(StandardCharsets.UTF_8));
            outputStream.flush();
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Send failed", e);
            disconnectInternal();
            notifyStatus("error", "Gagal kirim data: " + e.getMessage());
            return false;
        }
    }

    @JavascriptInterface
    public void disconnect() {
        disconnectInternal();
        notifyStatus("disconnected", "Diputuskan oleh pengguna");
    }

    private synchronized void disconnectInternal() {
        isConnected = false;
        try {
            if (bufferedReader != null) { bufferedReader.close(); bufferedReader = null; }
            if (outputStream != null) { outputStream.close(); outputStream = null; }
            if (bluetoothSocket != null) { bluetoothSocket.close(); bluetoothSocket = null; }
        } catch (Exception ignored) {}
    }

    private void notifyStatus(final String status, final String message) {
        mainHandler.post(() -> {
            String js = "if (window.onBluetoothStatus) { window.onBluetoothStatus(" +
                    JSONObject.quote(status) + ", " + JSONObject.quote(message) + "); }";
            webView.evaluateJavascript(js, null);
        });
    }
}

