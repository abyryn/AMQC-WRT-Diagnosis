// ============================================
// WRT Garage — Static Environment Fallback Config
// Used when frontend is served statically or without Node.js backend
// ============================================
window.__ENV__ = Object.freeze({
  API_BASE_URL: 'http://222.167.203.187:9898/api',
  API_KEY: 'key_3Ik4lijkTePBQhZbpJkDSZfwLzrbgDSQ',
  DEFAULT_PRINTER_IP: '192.168.1.100',
  DEFAULT_PRINTER_PORT: 9100,
});

