// ============================================================================
// KAMERA İLE BARKOD OKUMA — Mal kabul ve Genel sayım
//   Kütüphane yüklenmediyse yedek adresten yükler, arka kamerayı bulur,
//   olmazsa herhangi bir kamerayla dener; hatayı anlaşılır Türkçe söyler.
// ============================================================================
const KAYNAKLAR = [
  "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js",
  "https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/html5-qrcode/2.3.8/html5-qrcode.min.js",
];
function betikYukle(src) {
  return new Promise((coz, red) => {
    const s = document.createElement("script");
    s.src = src; s.async = true; s.onload = coz; s.onerror = () => red(new Error("yüklenemedi"));
    document.head.appendChild(s);
  });
}
async function kutuphane() {
  if (window.Html5Qrcode) return window.Html5Qrcode;
  for (const k of KAYNAKLAR) {
    try { await betikYukle(k); if (window.Html5Qrcode) return window.Html5Qrcode; } catch (e) { /* sıradaki */ }
  }
  throw new Error("Barkod okuyucu yüklenemedi (internet bağlantısını kontrol edin).");
}

export function kameraHataMetni(e) {
  const ad = e?.name || "", m = String(e?.message || e || "");
  if (!window.isSecureContext) return "Kamera sadece https adresinde çalışır.";
  if (/NotAllowed|Permission|izin/i.test(ad + m)) return "Kamera izni verilmedi. Tarayıcıda adres çubuğundaki kilit / ayarlar simgesinden bu siteye kamera izni verin, sonra sayfayı yenileyin.";
  if (/NotFound|DevicesNotFound|no camera/i.test(ad + m)) return "Bu cihazda kamera bulunamadı.";
  if (/NotReadable|TrackStart|Could not start|in use/i.test(ad + m)) return "Kamera başka bir uygulamada ya da sekmede açık. Onu kapatıp tekrar deneyin.";
  if (/Overconstrained/i.test(ad + m)) return "Arka kamera açılamadı.";
  if (/yüklenemedi/.test(m)) return m;
  return "Kamera açılamadı: " + (m || ad || "bilinmeyen hata");
}

export class Kamera {
  constructor(elementId) { this.elementId = elementId; this.ins = null; this.acik = false; }
  async baslat(onOkundu) {
    if (this.acik) return;
    const H = await kutuphane();
    const el = document.getElementById(this.elementId);
    if (el) { el.classList.remove("u-hidden"); if (!el.style.minHeight) el.style.minHeight = "200px"; }
    const ayar = { fps: 12, qrbox: (w, h) => ({ width: Math.min(300, Math.floor(w * 0.9)), height: Math.min(170, Math.floor(h * 0.6)) }),
      experimentalFeatures: { useBarCodeDetectorIfSupported: true } };
    const okundu = (t) => onOkundu(String(t || "").trim());
    const dene = async (kamera) => {
      this.ins = new H(this.elementId, { verbose: false });
      await this.ins.start(kamera, ayar, okundu, () => {});
      this.acik = true;
    };
    try {
      await dene({ facingMode: "environment" });
    } catch (e1) {
      try { if (this.ins) await this.ins.clear(); } catch (e) { /* yok */ }
      if (/NotAllowed|Permission/i.test((e1?.name || "") + (e1?.message || e1))) throw e1;
      // arka kamera kısıtı tutmadıysa kamera listesinden seç
      const liste = await H.getCameras().catch(() => []);
      if (!liste.length) throw e1;
      const arka = liste.find((c) => /back|rear|arka|environment|0, facing back/i.test(c.label)) || liste[liste.length - 1];
      await dene(arka.id);
    }
  }
  async durdur() {
    if (this.ins) { try { if (this.acik) await this.ins.stop(); await this.ins.clear(); } catch (e) { /* yok */ } }
    this.acik = false; this.ins = null;
    const el = document.getElementById(this.elementId);
    if (el) el.classList.add("u-hidden");
  }
}
