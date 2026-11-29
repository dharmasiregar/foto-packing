// Service worker Foto Packing — SENGAJA lewatan jaringan saja (network-only):
// syarat biar web bisa dipasang jadi aplikasi (PWA/TWA), tanpa menyimpan cache
// supaya aplikasi selalu memuat kode & data terbaru dari server.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
self.addEventListener("fetch", (e) => {
  e.respondWith(fetch(e.request));
});
