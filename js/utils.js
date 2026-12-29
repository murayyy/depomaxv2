// ============================================================================
// ORTAK YARDIMCI FONKSİYONLAR
// Toast bildirimleri, özel modal/onay pencereleri, Excel okuma/yazma,
// barkod tarayıcı sarmalayıcısı ve reyon sıralama mantığı.
// (Eski sürümlerdeki window.alert / window.confirm / window.prompt kullanımı
//  kaldırıldı — bunlar mobil tarayıcılarda tutarsız görünüyordu.)
// ============================================================================

/* ---------------- Arayüz iskeletini hazırla ---------------- */
export function arayuzHazirla() {
  if (!document.getElementById("toastStack")) {
    const stack = document.createElement("div");
    stack.className = "toast-stack";
    stack.id = "toastStack";
    document.body.appendChild(stack);
  }
  if (!document.getElementById("modalRoot")) {
    const root = document.createElement("div");
    root.id = "modalRoot";
    document.body.appendChild(root);
  }
  try { ustBarHazirla(); } catch (e) { console.warn("Üst bar düzenlenemedi:", e); }
  // Telefon tarayıcı çubuğu rengi: Tuğlubey siyahı (sayfalardaki eski mavi yerine)
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", "#121212"));
}

/* ---------------- Üst bar: logo, gruplu menü, telefon menüsü ----------------
   Sayfaların HTML'ine dokunmadan çalışır:
   - Menüdeki bağlantıların başındaki emojiler kaldırılır (sade, kurumsal görünüm)
   - 7'den fazla bağlantı varsa Operasyon / Depo / Üretim / Yönetim gruplarına toplanır
     (sonradan eklenen bağlantılar da otomatik gruplanır)
   - Telefonda menü "☰" düğmesinin arkasına girer, Çıkış her zaman görünür */
const MENU_GRUPLARI = [
  ["Operasyon", ["toplama", "kontrol", "eksikler", "canli", "paletci", "transferler", "kagit", "monitor", "fatura-talebi", "bekleyen"]],
  ["Depo", ["mal-kabul", "genel-sayim", "raf", "ikmal", "sayim", "stok-karsilastir", "isi", "ikiz"]],
  ["Üretim", ["uretim", "fabrika", "fabrika-uretim"]],
  ["Yönetim", ["admin", "performans", "subeler", "faturalar"]]
];
const sayfaAdi = (href) => String(href || "").split("/").pop().split(/[?#]/)[0].replace(/\.html$/, "");
const mevcutSayfa = () => sayfaAdi(location.pathname) || "index";

function emojiTemizle(a) {
  if (a.dataset.temiz) return;
  a.dataset.temiz = "1";
  const n = [...a.childNodes].find((x) => x.nodeType === 3 && x.textContent.trim());
  if (n) n.textContent = n.textContent.replace(/^[\s\p{Extended_Pictographic}←-⯿️‍]+/u, "");
  if (sayfaAdi(a.getAttribute("href")) === mevcutSayfa()) a.classList.add("is-active");
}

function ustBarHazirla() {
  const bar = document.querySelector(".topbar");
  const nav = bar && bar.querySelector(".topbar__nav");
  if (!bar || !nav || bar.dataset.hazir) return;
  bar.dataset.hazir = "1";

  // Telefon menü düğmesi
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "topbar__menu-btn";
  btn.setAttribute("aria-label", "Menü");
  btn.setAttribute("aria-expanded", "false");
  btn.textContent = "☰";
  btn.onclick = () => {
    const acik = bar.classList.toggle("menu-acik");
    btn.setAttribute("aria-expanded", String(acik));
    btn.textContent = acik ? "✕" : "☰";
  };
  bar.insertBefore(btn, nav);

  let calisiyor = false;
  const duzenle = () => {
    if (calisiyor) return;
    calisiyor = true;
    try {
      nav.querySelectorAll("a.topbar__link").forEach(emojiTemizle);
      const tumu = [...nav.querySelectorAll("a.topbar__link")];
      if (tumu.length > 7) grupla(nav, tumu);
    } finally { calisiyor = false; }
  };
  duzenle();
  // Sayfa betikleri sonradan bağlantı ekliyor (Isı Haritası, 3D, Transfer, Sayım…): onları da düzenle
  new MutationObserver(() => duzenle()).observe(nav, { childList: true, subtree: true });

  // Açık grup menüsünü dışarı tıklayınca / Esc ile kapat
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".nav-grup")) nav.querySelectorAll(".nav-grup.acik").forEach((g) => g.classList.remove("acik"));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") nav.querySelectorAll(".nav-grup.acik").forEach((g) => g.classList.remove("acik"));
  });
  addEventListener("resize", () => nav.querySelectorAll(".nav-grup.acik").forEach((g) => g.classList.remove("acik")));
}

function grupla(nav, baglantilar) {
  const grupBul = (a) => {
    const s = sayfaAdi(a.getAttribute("href"));
    return (MENU_GRUPLARI.find(([, l]) => l.includes(s)) || ["Diğer"])[0];
  };
  const sira = [...MENU_GRUPLARI.map((g) => g[0]), "Diğer"];
  sira.forEach((ad) => {
    const uyeler = baglantilar.filter((a) => grupBul(a) === ad);
    if (!uyeler.length) return;
    let g = nav.querySelector(`.nav-grup[data-grup="${ad}"]`);
    if (!g) {
      g = document.createElement("div");
      g.className = "nav-grup";
      g.dataset.grup = ad;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "topbar__link";
      b.textContent = ad;
      b.onclick = (e) => {
        e.stopPropagation();
        const acik = !g.classList.contains("acik");
        nav.querySelectorAll(".nav-grup.acik").forEach((x) => x.classList.remove("acik"));
        if (acik) {
          g.classList.add("acik");
          const r = b.getBoundingClientRect(), m = g.querySelector(".nav-menu");
          m.style.top = `${r.bottom + 6}px`;
          m.style.left = `${Math.min(r.left, innerWidth - 240)}px`;
        }
      };
      const m = document.createElement("div");
      m.className = "nav-menu";
      g.append(b, m);
      // grupları sırayla diz
      const sonraki = [...nav.querySelectorAll(".nav-grup")].find((x) => sira.indexOf(x.dataset.grup) > sira.indexOf(ad));
      nav.insertBefore(g, sonraki || null);
    }
    const menu = g.querySelector(".nav-menu");
    uyeler.forEach((a) => { if (a.parentElement !== menu) menu.appendChild(a); });
    g.querySelector(":scope > .topbar__link").classList.toggle("is-active", uyeler.some((a) => a.classList.contains("is-active")));
  });
}

/* ---------------- Toast bildirimleri ---------------- */
export function toast(mesaj, tip = "info", sureMs = 3200) {
  const stack = document.getElementById("toastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast toast-${tip}`;
  const ikon = { success: "✓", error: "✕", info: "ℹ" }[tip] || "ℹ";
  el.innerHTML = `<span>${ikon}</span><span>${mesaj}</span>`;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity 0.2s ease";
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 200);
  }, sureMs);
}

/* ---------------- Onay modalı (window.confirm yerine) ---------------- */
export function onayIste({ baslik, metin, onayMetni = "Onayla", iptalMetni = "Vazgeç", tehlikeli = false }) {
  return new Promise((resolve) => {
    const root = document.getElementById("modalRoot");
    root.innerHTML = `
      <div class="modal-backdrop" data-role="backdrop">
        <div class="modal">
          <h3>${baslik}</h3>
          <p>${metin}</p>
          <div class="modal__actions">
            <button class="btn btn-ghost" data-role="iptal">${iptalMetni}</button>
            <button class="btn ${tehlikeli ? "btn-danger" : "btn-primary"}" data-role="onay">${onayMetni}</button>
          </div>
        </div>
      </div>`;
    const kapat = (sonuc) => { root.innerHTML = ""; resolve(sonuc); };
    root.querySelector('[data-role="onay"]').onclick = () => kapat(true);
    root.querySelector('[data-role="iptal"]').onclick = () => kapat(false);
    root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(false); };
  });
}

/* ---------------- Girdi modalı (window.prompt yerine) ---------------- */
export function girdiIste({ baslik, metin = "", etiket, varsayilan = "", placeholder = "", onayMetni = "Devam Et", tip = "text" }) {
  return new Promise((resolve) => {
    const root = document.getElementById("modalRoot");
    root.innerHTML = `
      <div class="modal-backdrop" data-role="backdrop">
        <div class="modal">
          <h3>${baslik}</h3>
          ${metin ? `<p>${metin}</p>` : ""}
          <div class="field">
            ${etiket ? `<label>${etiket}</label>` : ""}
            <input class="input" data-role="girdi" type="${tip}" value="${varsayilan}" placeholder="${placeholder}" />
          </div>
          <div class="modal__actions">
            <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
            <button class="btn btn-primary" data-role="onay">${onayMetni}</button>
          </div>
        </div>
      </div>`;
    const input = root.querySelector('[data-role="girdi"]');
    input.focus();
    const kapat = (sonuc) => { root.innerHTML = ""; resolve(sonuc); };
    root.querySelector('[data-role="onay"]').onclick = () => kapat(input.value.trim() || null);
    root.querySelector('[data-role="iptal"]').onclick = () => kapat(null);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") kapat(input.value.trim() || null); });
    root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(null); };
  });
}

export function yukleniyorGoster(mesaj = "Yükleniyor…") {
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal u-flex" style="justify-content:center;">
        <span class="spinner spinner-dark"></span>
        <span>${mesaj}</span>
      </div>
    </div>`;
}
export function yukleniyorKapat() {
  const root = document.getElementById("modalRoot");
  if (root) root.innerHTML = "";
}

/* ---------------- Reyon ayrıştırma & sıralama ---------------- */
// "A12.3" gibi reyon kodlarını [harf, koridor no, raf no] olarak ayırır
// ve listeleri buna göre sıralar (örn. A1.1, A1.2, A2.1, B1.1 ...).
export function reyonAyristir(reyonStr) {
  const s = String(reyonStr || "");
  const eslesme = s.match(/([A-Za-zÇĞİÖŞÜçğıöşü]+)\s*(\d+)(?:[.\-](\d+))?/);
  if (eslesme) {
    return [eslesme[1].toUpperCase(), parseInt(eslesme[2], 10) || 0, parseInt(eslesme[3], 10) || 0];
  }
  return [s.toUpperCase(), 0, 0];
}
export function reyonKarsilastir(a, b) {
  const [p1, n1, m1] = reyonAyristir(a);
  const [p2, n2, m2] = reyonAyristir(b);
  if (p1 !== p2) return p1.localeCompare(p2);
  if (n1 !== n2) return n1 - n2;
  return m1 - m2;
}

/* ---------------- Excel okuma / yazma (SheetJS) ---------------- */
// XLSX global'i sayfaya <script> ile cdnjs üzerinden yükleniyor.
//
// Gerçek depo dosyalarında genelde başlık satırından önce tarih/başlık
// satırları bulunuyor (örn. "TARİH VE SAAT: ..."). Bu yüzden başlık satırını
// her zaman 1. satır kabul etmiyoruz; ilk 20 satırı tarayıp bilinen sütun
// adlarını (Sipariş Kodu, Stok Adı, Reyon Kodu, vb.) en çok içeren satırı
// gerçek başlık satırı olarak seçiyoruz.
const BASLIK_ADAYLARI = [
  "ürün kodu", "kod", "sipariş kodu", "stok kodu",
  "ürün adı", "ad", "isim", "stok adı",
  "miktar", "sipariş miktarı", "birim",
  "reyon", "reyon kodu", "açıklama", "barkod"
];

export function excelDosyasiniOku(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const wb = window.XLSX.read(data, { type: "array" });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const hamSatirlar = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });

        let basliksatiri = 0;
        let enIyiEslesme = -1;
        for (let i = 0; i < Math.min(hamSatirlar.length, 20); i++) {
          const satir = (hamSatirlar[i] || []).map((h) => String(h ?? "").trim().toLowerCase());
          const eslesenSayisi = satir.filter((h) => BASLIK_ADAYLARI.includes(h)).length;
          if (eslesenSayisi > enIyiEslesme) { enIyiEslesme = eslesenSayisi; basliksatiri = i; }
        }

        const basliklar = (hamSatirlar[basliksatiri] || []).map((h) => String(h ?? "").trim());
        const satirlar = [];
        for (let i = basliksatiri + 1; i < hamSatirlar.length; i++) {
          const satir = hamSatirlar[i] || [];
          if (satir.every((d) => d === "" || d === undefined || d === null)) continue; // boş satırı atla
          const obj = {};
          basliklar.forEach((b, idx) => { if (b) obj[b] = satir[idx] !== undefined ? satir[idx] : ""; });
          satirlar.push(obj);
        }
        resolve(satirlar);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

export function excelOlarakIndir(basliklar, satirlar2D, dosyaAdi) {
  const ws = window.XLSX.utils.aoa_to_sheet([basliklar, ...satirlar2D]);
  // Ürün kodu sütununu metin olarak işaretle (önde sıfır vb. kaybolmasın)
  const range = window.XLSX.utils.decode_range(ws["!ref"]);
  for (let r = 1; r <= range.e.r; r++) {
    const ref = window.XLSX.utils.encode_cell({ c: 0, r });
    if (ws[ref]) { ws[ref].t = "s"; ws[ref].z = "@"; }
  }
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, "Ürünler");
  window.XLSX.writeFile(wb, dosyaAdi);
}

/* ---------------- Yeniden cizim sirasinda duzenleme odagini koruma ---------------- */
// Firestore'dan gelen anlik guncellemeler tabloyu yeniden ciziyor; kullanici
// o sirada bir kutuya yaziyorsa (mesela miktar), bu yeniden cizim henuz
// kaydedilmemis karakteri ve imlec konumunu silebiliyordu. Bu iki fonksiyon,
// yeniden çizimden önce hangi kutunun odakta olduğunu kaydedip, çizimden
// sonra aynı değer ve imleç konumuyla geri yüklüyor.
export function odakDurumunuKaydet(kapsayiciId) {
  const aktif = document.activeElement;
  if (!aktif || !aktif.dataset || !aktif.dataset.rol) return null;
  const kapsayici = document.getElementById(kapsayiciId);
  if (!kapsayici || !kapsayici.contains(aktif)) return null;
  const satir = aktif.closest("[data-uid]");
  if (!satir) return null;
  return {
    uid: satir.dataset.uid,
    rol: aktif.dataset.rol,
    deger: aktif.value,
    secimBaslangic: aktif.selectionStart,
    secimBitis: aktif.selectionEnd
  };
}

export function odakDurumunuGeriYukle(kapsayiciId, durum) {
  if (!durum) return;
  const kapsayici = document.getElementById(kapsayiciId);
  const satir = kapsayici && kapsayici.querySelector(`[data-uid="${durum.uid}"]`);
  const eleman = satir && satir.querySelector(`[data-rol="${durum.rol}"]`);
  if (!eleman) return;
  eleman.value = durum.deger;
  eleman.focus();
  if (typeof durum.secimBaslangic === "number" && eleman.setSelectionRange) {
    try { eleman.setSelectionRange(durum.secimBaslangic, durum.secimBitis); } catch (e) { /* yoksay */ }
  }
}

/* ---------------- Ondalıklı sayı okuma (virgül veya nokta kabul eder) ---------------- */
export function ondalikOku(deger) {
  if (deger === null || deger === undefined || deger === "") return 0;
  const metin = String(deger).trim().replace(",", ".");
  const sayi = parseFloat(metin);
  return isNaN(sayi) ? 0 : sayi;
}

/* ---------------- KG toplamı hesaplama ---------------- */
// Birimi "KG" olan ürünlerin miktarlarını toplar (büyük/küçük harf, boşluk farkına bakmaz).
export function kgToplami(urunler) {
  return urunler
    .filter((u) => String(u.birim || "").trim().toLowerCase() === "kg")
    .reduce((toplam, u) => toplam + (Number(u.miktar) || 0), 0);
}

export function sayiBicimle(sayi) {
  return Number(sayi || 0).toLocaleString("tr-TR", { maximumFractionDigits: 2 });
}

/* ---------------- Tarih biçimleme ---------------- */
export function tarihBicimle(timestamp) {
  if (!timestamp) return "—";
  const d = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  return d.toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/* ---------------- Barkod tarama sesli onay (Web Audio API, dosya gerekmez) ---------------- */
let _sesBaglami = null;
function _sesBaglamiGetir() {
  if (!_sesBaglami) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    _sesBaglami = new AC();
  }
  return _sesBaglami;
}

function _ton(frekans, baslangic, sure, ses = 0.18) {
  const ctx = _sesBaglamiGetir();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const kazanc = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = frekans;
  kazanc.gain.value = ses;
  osc.connect(kazanc);
  kazanc.connect(ctx.destination);
  osc.start(ctx.currentTime + baslangic);
  kazanc.gain.setValueAtTime(ses, ctx.currentTime + baslangic + sure - 0.03);
  kazanc.gain.linearRampToValueAtTime(0, ctx.currentTime + baslangic + sure);
  osc.stop(ctx.currentTime + baslangic + sure);
}

export function sesCal(tip) {
  try {
    if (tip === "basari") {
      _ton(1300, 0, 0.09);
    } else if (tip === "hata") {
      _ton(280, 0, 0.12);
      _ton(220, 0.13, 0.16);
    }
  } catch (e) { /* sesli geri bildirim olmazsa sessizce devam et */ }
}

/* ---------------- Sipariş durum geçişlerini tespit etme (bildirimler için) ---------------- */
// oncekiDurumlar: id -> durum eşlemesi olan bir Map (çağıran taraf saklar, bu fonksiyon günceller).
// İlk çağrıda (ilkYukleme=true) sadece haritayı doldurur, hiç geçiş döndürmez —
// aksi halde sayfa her açıldığında mevcut tüm siparişler için bildirim "patlardı".
export function siparisGecisleriniTespitEt(oncekiDurumlar, yeniListe, ilkYukleme) {
  const gecisler = [];
  yeniListe.forEach((s) => {
    const eski = oncekiDurumlar.get(s.id);
    if (!ilkYukleme && eski !== s.durum) {
      gecisler.push({ id: s.id, ad: s.ad, eskiDurum: eski, yeniDurum: s.durum });
    }
    oncekiDurumlar.set(s.id, s.durum);
  });
  return gecisler;
}

/* ---------------- HTML kaçışı (basit XSS koruması) ---------------- */
export function kacisEt(deger) {
  const d = document.createElement("div");
  d.textContent = deger == null ? "" : String(deger);
  return d.innerHTML;
}

/* ---------------- Basit debounce ---------------- */
export function debounce(fn, ms = 300) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

/* ---------------- Barkod tarayıcı sarmalayıcısı (Html5Qrcode) ---------------- */
// Kullanım: const tarayici = new BarkodTarayici("scannerView");
//           await tarayici.baslat(barkod => { ... });
//           tarayici.durdur();
export class BarkodTarayici {
  constructor(elementId) {
    this.elementId = elementId;
    this.instance = null;
    this.calisiyor = false;
  }
  async baslat(onOkundu) {
    if (this.calisiyor) return;
    this.instance = new window.Html5Qrcode(this.elementId);
    this.calisiyor = true;
    try {
      await this.instance.start(
        { facingMode: "environment" },
        { fps: 12, qrbox: { width: 240, height: 160 } },
        (decodedText) => onOkundu(decodedText),
        () => {} // taramada her karede oluşan "bulunamadı" hatalarını yut
      );
    } catch (err) {
      this.calisiyor = false;
      throw err;
    }
  }
  async durdur() {
    if (this.instance && this.calisiyor) {
      try { await this.instance.stop(); this.instance.clear(); } catch (e) { /* yoksay */ }
    }
    this.calisiyor = false;
    this.instance = null;
  }
}
