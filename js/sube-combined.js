// ============================================================================
// ŞUBE — BİRLEŞİK SAYFA (Sipariş Ver + Siparişlerim)
// ============================================================================
import { auth, signOut, sayfaKorumasi } from "./firebase.js";
import {
  katalogDinle, subeSimarisiOlustur,
  subeSiparisleriDinle, urunleriniGetir, urunEkle, urunSil,
  teslimatKaydet, teslimatYenidenOnayla, siparisGuncelle
} from "./veri.js?v=20261127";
import {
  arayuzHazirla, toast, onayIste, ondalikOku,
  sayiBicimle, kacisEt, excelDosyasiniOku, tarihBicimle
} from "./utils.js";

arayuzHazirla();

/* Günlük sayım bağlantısı (sayim.html) — bekleyen sayım varsa sayıyla gösterilir */
async function sayimBaglantisiKur(uid) {
  const nav = document.querySelector(".topbar__nav");
  if (!nav || document.getElementById("sayimLink")) return;
  nav.insertAdjacentHTML("beforeend", '<a class="topbar__link" id="sayimLink" href="sayim.html">📋 Sayım <span id="sayimSayac" class="badge badge-red u-hidden" style="font-size:11px;"></span></a>');
  try {
    const { db } = await import("./firebase.js");
    const { collection, query, where, onSnapshot } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
    onSnapshot(query(collection(db, "sayimlar"), where("subeId", "==", uid), where("acik", "==", true)), (snap) => {
      const el = document.getElementById("sayimSayac");
      if (!el) return;
      el.textContent = snap.size;
      el.classList.toggle("u-hidden", snap.size === 0);
    }, () => {});
  } catch (e) { console.error("Sayım sayacı:", e); }
}

/* Genel sayım: şubenin açık genel sayımı varsa menüde kırmızı bağlantı */
async function genelSayimBaglantisiKur(kullanici) {
  try {
    const { db, auth } = await import("./firebase.js");
    const { collection, query, where, onSnapshot } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
    const uid = auth.currentUser?.uid || kullanici.uid;
    onSnapshot(query(collection(db, "genelSayimYerleri"), where("subeId", "==", uid), where("durum", "==", "sayimda")), (snap) => {
      const nav = document.querySelector(".topbar__nav");
      let a = document.getElementById("genelSayimLink");
      if (!snap.size) { if (a) a.remove(); return; }
      if (!a && nav) {
        nav.insertAdjacentHTML("afterbegin", '<a class="topbar__link" id="genelSayimLink" href="genel-sayim.html" style="color:var(--color-red);font-weight:700;">📋 GENEL SAYIM</a>');
      }
    }, () => {});
  } catch (e) { console.error("Genel sayım bağlantısı:", e); }
}

/* Transfer / iade / firmadan mal bağlantısı (sube-islem.html) — yolda gelen transfer varsa sayıyla */
async function transferBaglantisiKur(kullanici) {
  const nav = document.querySelector(".topbar__nav");
  if (!nav || document.getElementById("transferLink") || kullanici?.rol !== "sube" || kullanici?.franchisee) return;
  nav.insertAdjacentHTML("beforeend", '<a class="topbar__link" id="transferLink" href="sube-islem.html">🔁 Transfer · İade · Firma <span id="transferSayac" class="badge badge-red u-hidden" style="font-size:11px;"></span></a>');
  nav.insertAdjacentHTML("beforeend", '<a class="topbar__link" id="faturaTalebiLink" href="fatura-talebi.html">🧾 Fatura Talebi</a>');
  try {
    const { db, auth } = await import("./firebase.js");
    const { collection, query, where, onSnapshot } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
    const uid = auth.currentUser?.uid || kullanici.uid;
    onSnapshot(query(collection(db, "transferler"), where("aliciUid", "==", uid), where("durum", "==", "yolda")), (snap) => {
      const el = document.getElementById("transferSayac");
      if (!el) return;
      el.textContent = snap.size;
      el.classList.toggle("u-hidden", snap.size === 0);
    }, () => {});
  } catch (e) { console.error("Transfer sayacı:", e); }
}

/* ============================================================
   ORTAK DURUM
   ============================================================ */
let mevcutKullanici = null;
let franchiseeKullanici = false;
let katalogCache = [];

/* Kısıtlı reyonlar: bu reyonların ürünlerini sadece yönetimde izin verilen şubeler görür.
   (Yönetim > Kullanıcılar > şube satırında "ADA reyonunu görsün" kutusu.)
   Ürünün reyonu ya da kategorisi "ADA" ise (veya "ADA-..", "ADA ..." ile başlıyorsa) kısıtlıdır. */
const KISITLI_REYONLAR = ["ADA"];
function reyonNormal(v) { return String(v || "").trim().toLocaleUpperCase("tr"); }
function kisitliReyonu(u) {
  for (const r of KISITLI_REYONLAR) {
    for (const v of [u.reyon, u.kategori]) {
      const n = reyonNormal(v);
      if (n === r || n.startsWith(r + "-") || n.startsWith(r + " ")) return r;
    }
  }
  return null;
}
// Katalogdaki grup adı: kısıtlı reyon ürünleri (ADA) kendi grubunda, diğerleri kategorisinde
function katAdi(u) {
  const r = kisitliReyonu(u);
  return r ? `🏝 ${r} REYONU` : ((u.kategori || "").trim() || "Diğer");
}
function reyonRozeti(u) {
  const r = kisitliReyonu(u);
  return r ? ` <span class="badge badge-amber" style="font-size:10.5px;vertical-align:middle;">🏝 ${r}</span>` : "";
}

function urunGorunurMu(u, kullanici) {
  const rol = kullanici?.rol;
  if (rol !== "sube" && rol !== "fabrika") return true;  // admin vb. hepsini görür
  // Ürüne özel mağaza listesi (Yönetim > Katalog > 🔒 Mağaza Görünürlüğü) varsa o geçerli — fabrika dahil
  if (Array.isArray(u.gorenSubeler) && u.gorenSubeler.length) return u.gorenSubeler.includes(kullanici.uid);
  if (rol === "fabrika") return true;           // reyon (ADA) kısıtı fabrikaya uygulanmaz
  const r = kisitliReyonu(u);
  if (!r) return true;
  if (kullanici?.rol !== "sube") return true;  // admin, fabrika vb. hepsini görür
  return (kullanici?.reyonIzinleri || []).map(reyonNormal).includes(r);
}
let ozelKalemler = [];
const miktarSakla = new Map();
const notSakla = new Map();

/* ============================================================
   SEKME YÖNETİMİ
   ============================================================ */
let aktifSekme = "siparis";

function sekmeGoster(sekme) {
  aktifSekme = sekme;
  document.querySelectorAll("[data-sekme]").forEach(b =>
    b.classList.toggle("is-active", b.dataset.sekme === sekme)
  );
  document.getElementById("siparisBloku").classList.toggle("u-hidden", sekme !== "siparis");
  document.getElementById("gecmisBloku").classList.toggle("u-hidden", sekme !== "gecmis");
}

document.querySelectorAll("[data-sekme]").forEach(btn =>
  btn.addEventListener("click", () => sekmeGoster(btn.dataset.sekme))
);

/* ---- TASLAK ----
   Taslak hem bu cihazda (localStorage) hem buluta (taslaklar/{uid}) kaydedilir;
   başka cihazdan / ertesi gün girildiğinde de gelir. 7 gün saklanır.
   Reddedilen siparişi düzenlerken taslak kaydedilmez (o sipariş ayrı). */
const TASLAK_OMUR = 7 * 24 * 60 * 60 * 1000;
const FS_URL = "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
const taslakKey = () => "sube_taslak_" + (mevcutKullanici?.uid || "");
let taslakZamanlayici = null, taslakIlkYukleme = false;

function taslakVerisi() {
  return {
    miktarlar: Object.fromEntries(miktarSakla),
    notlar: Object.fromEntries(notSakla),
    ozel: ozelKalemler.map((k) => ({ ...k })),
    tarih: Date.now()
  };
}
const taslakBos = () => miktarSakla.size === 0 && notSakla.size === 0 && ozelKalemler.length === 0;

async function taslakBulut(islem, veri) {
  const { db } = await import("./firebase.js");
  const { doc, setDoc, getDoc, deleteDoc } = await import(FS_URL);
  const ref = doc(db, "taslaklar", mevcutKullanici.uid);
  if (islem === "oku") { const d = await getDoc(ref); return d.exists() ? d.data() : null; }
  if (islem === "sil") return deleteDoc(ref);
  return setDoc(ref, veri);
}

/** hemen=true: buluta hemen yaz (düğmeyle); değilse 4 sn bekleyip yaz (yazarken). */
async function taslakKaydet(hemen = false) {
  if (duzenlemeSiparisId || !mevcutKullanici) return false;
  if (taslakBos()) { taslakSil(); return false; }
  const veri = taslakVerisi();
  try { localStorage.setItem(taslakKey(), JSON.stringify(veri)); } catch (e) {}
  clearTimeout(taslakZamanlayici);
  const yaz = async () => {
    try { await taslakBulut("yaz", veri); taslakEtiketi(veri.tarih); return true; }
    catch (e) { console.warn("Taslak buluta yazılamadı:", e.code || e.message); taslakEtiketi(veri.tarih, true); return false; }
  };
  if (hemen) return yaz();
  taslakZamanlayici = setTimeout(yaz, 4000);
  return true;
}

function taslakEtiketi(tarih, sadeceCihaz = false) {
  const b = document.getElementById("taslakKaydetBtn");
  if (!b) return;
  b.textContent = tarih
    ? `💾 Taslak Kaydet · ${new Date(tarih).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" })}${sadeceCihaz ? " (bu cihazda)" : ""}`
    : "💾 Taslak Kaydet";
}

function taslakSil() {
  clearTimeout(taslakZamanlayici);
  try { localStorage.removeItem(taslakKey()); localStorage.removeItem("sube_taslak"); } catch (e) {}
  if (mevcutKullanici) taslakBulut("sil").catch(() => {});
  taslakEtiketi(null);
}

/** Sayfa açılışında bir kez: buluttaki ve cihazdaki taslaktan yeni olanı yükler. */
async function taslakYukle() {
  let yerel = null, bulut = null;
  try { yerel = JSON.parse(localStorage.getItem(taslakKey()) || localStorage.getItem("sube_taslak") || "null"); } catch (e) {}
  try { bulut = await taslakBulut("oku"); } catch (e) { console.warn("Taslak buluttan okunamadı:", e.code || e.message); }
  const veri = [yerel, bulut].filter((v) => v && v.tarih && Date.now() - v.tarih < TASLAK_OMUR).sort((a, b) => b.tarih - a.tarih)[0];
  if (!veri) return false;
  const ciftler = (x) => Array.isArray(x) ? x : Object.entries(x || {});   // eski biçim: [[id, değer]]
  const katalogIdleri = new Set(katalogCache.map((u) => u.id));
  ciftler(veri.miktarlar).forEach(([k, v]) => { if (katalogIdleri.has(k) && !miktarSakla.has(k)) miktarSakla.set(k, v); });
  ciftler(veri.notlar).forEach(([k, v]) => { if (katalogIdleri.has(k) && !notSakla.has(k)) notSakla.set(k, v); });
  if (!ozelKalemler.length) (veri.ozel || []).forEach((o) => ozelKalemler.push(o));
  taslakEtiketi(veri.tarih);
  return miktarSakla.size > 0 || ozelKalemler.length > 0;
}

sayfaKorumasi(["sube", "fabrika"], (kullanici) => {
  mevcutKullanici = kullanici;
  franchiseeKullanici = !!kullanici.franchisee;
  document.getElementById("kullaniciAdi").textContent = kullanici.ad || kullanici.uid;
  if (kullanici.rol === "sube") { sayimBaglantisiKur(kullanici.uid); transferBaglantisiKur(kullanici); genelSayimBaglantisiKur(kullanici); }
  document.getElementById("rolEtiketi").textContent = kullanici.rol;

  if (franchiseeKullanici) {
    document.getElementById("katalogDisiEkleBtn")?.classList.add("u-hidden");
    document.querySelector(".excel-yukle-alani")?.classList.add("u-hidden");
  }

  katalogDinle((liste) => {
    const eskiBoyut = katalogCache.length;
    katalogCache = liste.filter(u => u.aktif !== false && urunGorunurMu(u, mevcutKullanici));
    // Eğer kullanıcı miktar girdiyse ve katalog zaten yüklüyse yeniden render etme
    if (eskiBoyut > 0 && miktarSakla.size > 0) {
      katalogFiltrele(); // Sadece filtrele, DOM'u yıkma
    } else {
      katalogGuncellendi();
    }
    // Taslak sadece ilk katalog yüklemesinde okunur (katalog her değiştiğinde tekrar eklenmesin)
    if (!taslakIlkYukleme && katalogCache.length) {
      taslakIlkYukleme = true;
      taslakYukle().then((vardi) => {
        if (!vardi) return;
        renderKatalog();
        renderOzelKalemler();
        butonGuncelle();
        toast("📝 Kaydedilmiş taslak yüklendi.", "info", 4000);
      });
    }
  });

  siparisleriBaslat();
});

document.getElementById("cikisBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "index.html";
});

/* ============================================================
   SİPARİŞ VER — katalog
   ============================================================ */
function katalogGuncellendi() {
  document.getElementById("yukleniyorAlani").classList.add("u-hidden");
  if (!katalogCache.length) {
    document.getElementById("bosKatalog").classList.remove("u-hidden");
    document.getElementById("katalogAlani").classList.add("u-hidden");
    return;
  }
  document.getElementById("bosKatalog").classList.add("u-hidden");
  document.getElementById("katalogAlani").classList.remove("u-hidden");

  const kategoriler = [...new Set(katalogCache.map(u => katAdi(u)).filter(k => k && k !== "Diğer"))]
    .sort((a, b) => (b.startsWith("🏝") - a.startsWith("🏝")) || a.localeCompare(b, "tr"));
  const sel = document.getElementById("kategoriFiltre");
  const mevcut = sel.value;
  sel.innerHTML = '<option value="">Tüm Kategoriler</option>' +
    kategoriler.map(k => `<option value="${kacisEt(k)}">${kacisEt(k)}</option>`).join("");
  if (mevcut) sel.value = mevcut;

  renderKatalog();
}

document.addEventListener("input", (e) => {
  if (e.target.classList.contains("miktar-input")) {
    const id = e.target.dataset.id;
    const val = ondalikOku(e.target.value);
    if (id) { if (val > 0) miktarSakla.set(id, e.target.value); else miktarSakla.delete(id); }
    butonGuncelle();
    taslakKaydet();
  }
  if (e.target.classList.contains("aciklama-input")) {
    const id = e.target.dataset.id;
    if (id) { if (e.target.value.trim()) notSakla.set(id, e.target.value); else notSakla.delete(id); }
    taslakKaydet();
  }
  if (e.target.id === "urunAraInput") katalogFiltrele();
});

document.getElementById("kategoriFiltre")?.addEventListener("change", () => katalogFiltrele());
document.getElementById("siralamaFiltre")?.addEventListener("change", () => renderKatalog()); // Sıralama değişince yeniden sırala

function butonGuncelle() {
  const herhangi = miktarSakla.size > 0 || ozelKalemler.length > 0;
  document.getElementById("siparisGonderBtn").disabled = !herhangi;

  // Toplam KG hesapla
  let toplamKg = 0;
  miktarSakla.forEach((val, id) => {
    const urun = katalogCache.find(u => u.id === id);
    if (urun && String(urun.birim || "").trim().toLowerCase() === "kg") {
      toplamKg += ondalikOku(val) || 0;
    }
  });
  const tonajEl = document.getElementById("siparisToplamKg");
  if (tonajEl) {
    if (toplamKg > 0) {
      tonajEl.textContent = `Toplam: ${sayiBicimle(toplamKg)} KG`;
      tonajEl.style.display = "";
    } else {
      tonajEl.style.display = "none";
    }
  }
}

// Katalog ilk kez veya sıralama/katalog değişince tam render
function renderKatalog() {
  const tbody = document.getElementById("katalogGovde");
  const kartlar = document.getElementById("katalogKartlar");
  const siralama = document.getElementById("siralamaFiltre")?.value || "sira";

  const sirali = [...katalogCache].sort((a, b) => {
    if (siralama === "kod") return (a.stokKodu || "").localeCompare(b.stokKodu || "", "tr");
    if (siralama === "ad") return (a.ad || "").localeCompare(b.ad || "", "tr");
    return (Number(a.sira) || 999) - (Number(b.sira) || 999);
  });

  const gruplama = siralama === "sira";
  const gruplar = new Map();
  sirali.forEach(u => {
    const k = gruplama ? katAdi(u) : "Tüm Ürünler";
    if (!gruplar.has(k)) gruplar.set(k, []);
    gruplar.get(k).push(u);
  });

  let tabloHtml = "", kartHtml = "";
  // Kısıtlı reyon grupları (🏝 ADA REYONU) en üstte
  const grupSirasi = [...gruplar.keys()].sort((a, b) => b.startsWith("🏝") - a.startsWith("🏝"));
  grupSirasi.map(k => [k, gruplar.get(k)]).forEach(([kategori, urunler]) => {
    tabloHtml += `<tr class="kat-baslik" data-kategori="${kacisEt(kategori)}"><td colspan="6" style="background:var(--color-surface-2);font-weight:700;font-size:12.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--color-ink-soft);padding:8px 12px;">${kacisEt(kategori)}</td></tr>`;
    kartHtml += `<div class="kat-baslik-kart" data-kategori="${kacisEt(kategori)}" style="background:var(--color-surface-2);font-weight:700;font-size:12px;text-transform:uppercase;color:var(--color-ink-soft);padding:8px 12px;border-radius:var(--radius-sm);margin:14px 0 6px;">${kacisEt(kategori)}</div>`;
    urunler.forEach(u => {
      const araAnahtar = [(u.ad || ""), (u.stokKodu || ""), (u.barkod || ""), (u.kategori || ""), (kisitliReyonu(u) || "")].join(" ").toLocaleLowerCase("tr");
      tabloHtml += `<tr data-uid="${u.id}" data-ara="${araAnahtar}" data-kat="${kacisEt(katAdi(u))}">
        <td class="cell-code" style="font-size:12px;">${kacisEt(u.stokKodu || "—")}</td>
        <td><div style="font-weight:600;">${kacisEt(u.ad)}${reyonRozeti(u)}</div></td>
        <td>${kacisEt(u.birim || "")}</td>
        <td>${u.minMiktar ? sayiBicimle(u.minMiktar) : "—"}</td>
        <td><input type="text" inputmode="decimal" class="cell-qty-input miktar-input" data-id="${u.id}" placeholder="0" style="width:80px;" /></td>
        <td><input type="text" class="input aciklama-input" data-id="${u.id}" placeholder="Not…" style="min-width:120px;font-size:12.5px;" /></td>
      </tr>`;
      kartHtml += `<div class="row-card" data-uid="${u.id}" data-ara="${araAnahtar}" data-kat="${kacisEt(katAdi(u))}">
        <div class="row-card__top">
          <div>
            <div class="row-card__name">${kacisEt(u.ad)}${reyonRozeti(u)}</div>
            <div class="row-card__code">${kacisEt(u.stokKodu || "")} · ${kacisEt(u.birim || "")}</div>
          </div>
        </div>
        <input type="text" inputmode="decimal" class="cell-qty-input miktar-input" data-id="${u.id}" placeholder="Miktar…" style="margin-top:8px;" />
        <input type="text" class="input aciklama-input" data-id="${u.id}" placeholder="Not…" style="margin-top:6px;font-size:12.5px;" />
      </div>`;
    });
  });

  tbody.innerHTML = tabloHtml;
  kartlar.innerHTML = kartHtml;

  // Arama haritasını doldur
  katalogCache.forEach(u => {
    urunAraHaritasi.set(u.id, {
      ara: [(u.ad || ""), (u.stokKodu || ""), (u.barkod || ""), (u.kategori || ""), (kisitliReyonu(u) || "")].join(" ").toLocaleLowerCase("tr"),
      kat: katAdi(u)
    });
  });

  // Mevcut miktarları geri yükle
  miktarSakla.forEach((val, id) => {
    const inp = document.querySelector(`.miktar-input[data-id="${id}"]`);
    if (inp) inp.value = val;
  });
  notSakla.forEach((val, id) => {
    const inp = document.querySelector(`.aciklama-input[data-id="${id}"]`);
    if (inp) inp.value = val;
  });

  katalogFiltrele(); // Mevcut filtre/aramayı uygula
  butonGuncelle();
}

// Arama/kategori filtresi — DOM yeniden oluşturmaz, sadece göster/gizle
// uid → {ara, kat} haritası — HTML attribute yerine bellek kullan
const urunAraHaritasi = new Map();

function katalogFiltrele() {
  const ara = (document.getElementById("urunAraInput")?.value || "").toLowerCase().trim();
  const seciliKat = (document.getElementById("kategoriFiltre")?.value || "").trim();

  document.querySelectorAll("#katalogGovde tr[data-uid]").forEach(tr => {
    const bilgi = urunAraHaritasi.get(tr.dataset.uid) || {};
    const araOk = !ara || (bilgi.ara || "").includes(ara);
    const katOk = !seciliKat || bilgi.kat === seciliKat;
    tr.style.display = (araOk && katOk) ? "" : "none";
  });

  document.querySelectorAll("#katalogGovde tr.kat-baslik").forEach(tr => {
    tr.style.display = (!seciliKat || tr.dataset.kategori === seciliKat) ? "" : "none";
  });

  document.querySelectorAll("#katalogKartlar .row-card[data-uid]").forEach(kart => {
    const bilgi = urunAraHaritasi.get(kart.dataset.uid) || {};
    const araOk = !ara || (bilgi.ara || "").includes(ara);
    const katOk = !seciliKat || bilgi.kat === seciliKat;
    kart.style.display = (araOk && katOk) ? "" : "none";
  });

  document.querySelectorAll("#katalogKartlar .kat-baslik-kart").forEach(el => {
    el.style.display = (!seciliKat || el.dataset.kategori === seciliKat) ? "" : "none";
  });

  butonGuncelle();
}

// Katalog dışı
document.getElementById("katalogDisiEkleBtn")?.addEventListener("click", () => {
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal" style="max-width:400px;">
        <h3>🟠 Katalog Dışı Talep</h3>
        <div class="field"><label>Ürün / Malzeme Adı</label><input class="input" id="odAd" placeholder="Ürün adını yazın" /></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="field"><label>Miktar</label><input class="input" type="text" inputmode="decimal" id="odMiktar" placeholder="0" /></div>
          <div class="field"><label>Birim</label><input class="input" id="odBirim" value="KG" /></div>
        </div>
        <div class="field"><label>Not</label><input class="input" id="odNot" placeholder="Açıklama…" /></div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="ekle">Ekle</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="ekle"]').onclick = () => {
    const ad = document.getElementById("odAd").value.trim();
    if (!ad) { toast("Ürün adı zorunlu.", "error"); return; }
    ozelKalemler.push({ ad, miktar: ondalikOku(document.getElementById("odMiktar").value) || 1, birim: document.getElementById("odBirim").value.trim() || "KG", not: document.getElementById("odNot").value.trim(), katalogDisi: true });
    renderOzelKalemler();
    butonGuncelle();
    kapat();
  };
  document.getElementById("odAd").focus();
});

function renderOzelKalemler() {
  const alan = document.getElementById("ozelKalemlerAlani");
  const liste = document.getElementById("ozelKalemlerListe");
  if (!alan) return;
  if (!ozelKalemler.length) { alan.classList.add("u-hidden"); return; }
  alan.classList.remove("u-hidden");
  liste.innerHTML = ozelKalemler.map((k, i) => `
    <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--color-border);">
      <span class="badge badge-amber">Özel</span>
      <div style="flex:1;"><div style="font-weight:600;font-size:13px;">${kacisEt(k.ad)}</div>
        ${k.not ? `<div style="font-size:11.5px;color:var(--color-ink-soft);">${kacisEt(k.not)}</div>` : ""}
      </div>
      <div style="font-weight:600;">${sayiBicimle(k.miktar)} ${kacisEt(k.birim)}</div>
      <button class="btn btn-danger btn-sm" data-ozel-sil="${i}">✕</button>
    </div>`).join("");
  liste.querySelectorAll("[data-ozel-sil]").forEach(btn =>
    btn.addEventListener("click", () => { ozelKalemler.splice(Number(btn.dataset.ozelSil), 1); renderOzelKalemler(); butonGuncelle(); })
  );
}

// Sipariş gönder
document.getElementById("siparisGonderBtn")?.addEventListener("click", async () => {
  if (miktarSakla.size === 0 && ozelKalemler.length === 0) { toast("En az bir üründe miktar girin.", "error"); return; }
  const onay = await onayIste({ baslik: "Siparişi Gönder", metin: `${miktarSakla.size + ozelKalemler.length} çeşit ürün için sipariş gönderilecek.`, onayMetni: "Gönder" });
  if (!onay) return;
  const btn = document.getElementById("siparisGonderBtn");
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
  try {
    const satirlar = katalogCache.filter(u => miktarSakla.has(u.id)).map(u => ({
      ...u, miktar: ondalikOku(miktarSakla.get(u.id)), subeNotu: notSakla.get(u.id) || "",
      ozelReyon: kisitliReyonu(u) || ""   // toplama/kontrolde "🏝 ADA" olarak ayrı görünsün
    }));
    const tumSatirlar = [...satirlar, ...ozelKalemler.map(k => ({
      id: `ozel_${Date.now()}_${Math.random().toString(36).slice(2,7)}`,
      ad: k.ad, stokKodu: "", barkod: "", birim: k.birim,
      miktar: k.miktar, kategori: "Özel Talep", katalogDisi: true, subeNotu: k.not || ""
    }))];
    if (duzenlemeSiparisId) {
      await siparisiYenidenGonder(duzenlemeSiparisId, tumSatirlar.filter((x) => x.katalogDisi));
      duzenlemeSiparisId = null;
      const sendBtn = document.getElementById("siparisGonderBtn");
      sendBtn.textContent = "Siparişi Gönder";
      sendBtn.style.background = "";
    } else {
      await subeSimarisiOlustur({ subeAdi: mevcutKullanici.subeAdi || mevcutKullanici.ad, subeId: mevcutKullanici.uid, olusturan: mevcutKullanici.uid, satirlar: tumSatirlar });
    }
    const duzenlemeydi = !!btn.dataset.duzenleme;
    delete btn.dataset.duzenleme;
    miktarSakla.clear(); notSakla.clear(); ozelKalemler.length = 0;
    if (duzenlemeydi) await taslakGeriYukle(); else taslakSil();
    document.querySelectorAll(".miktar-input, .aciklama-input").forEach(i => { i.value = ""; });
    renderKatalog();
    renderOzelKalemler(); butonGuncelle();
    toast("✅ Sipariş gönderildi!", "success", 5000);
    sekmeGoster("gecmis");
  } catch (err) {
    console.error(err); toast("Sipariş gönderilemedi: " + (err.message || err), "error");
  } finally {
    btn.innerHTML = "Siparişi Gönder";
  }
});

// Excel yükle
document.getElementById("excelYukleInput")?.addEventListener("change", async (e) => {
  const dosya = e.target.files[0]; if (!dosya) return;
  try {
    const { excelDosyasiniOku } = await import("./utils.js");
    const satirlar = await excelDosyasiniOku(dosya);
    let eslesen = 0;
    satirlar.forEach(satir => {
      const kod = String(satir["Stok Kodu"] || satir["stok kodu"] || satir["Kod"] || satir["kod"] || "").trim();
      const ad = String(satir["Ürün Adı"] || satir["urun adi"] || satir["Ad"] || satir["ad"] || "").trim();
      const miktar = ondalikOku(String(satir["Miktar"] || satir["miktar"] || "0"));
      if (!miktar) return;
      const reyonX = reyonNormal(satir["Reyon"] || satir["reyon"] || "");
      const adaylar = katalogCache.filter(u => (kod && (u.stokKodu === kod)) || (ad && u.ad === ad));
      const urun = adaylar.find(u => (kisitliReyonu(u) || "") === (KISITLI_REYONLAR.includes(reyonX) ? reyonX : "")) || adaylar[0];
      if (urun) { miktarSakla.set(urun.id, String(miktar)); eslesen++; }
    });
    e.target.value = "";
    renderKatalog();
    toast(eslesen > 0 ? `✅ ${eslesen} ürün yüklendi.` : "Eşleşen ürün bulunamadı.", eslesen > 0 ? "success" : "error");
  } catch (err) { toast("Excel okunamadı: " + err.message, "error"); }
});

/* ============================================================
   SİPARİŞLERİM — geçmiş
   ============================================================ */
const FRANCHISE_DURUM_BİLGİ = {
  beklemede:        { etiket: "📋 Alındı", sinif: "badge-gray" },
  toplaniyor:       { etiket: "📋 Alındı", sinif: "badge-gray" },
  toplandi:         { etiket: "📋 Alındı", sinif: "badge-gray" },
  kontrol_ediliyor: { etiket: "📋 Alındı", sinif: "badge-gray" },
  tamamlandi:       { etiket: "📦 Hazırlandı", sinif: "badge-green" },
  sevk_edildi:      { etiket: "🚚 Yolda", sinif: "badge-blue" },
  teslim_edildi:    { etiket: "🎉 Teslim Edildi", sinif: "badge-green" },
  arsivlendi:       { etiket: "🗂 Arşiv", sinif: "badge-gray" }
};

const DURUM_BİLGİ = {
  toplaniyor: { etiket: "⏳ Hazırlanıyor", sinif: "badge-amber" },
  beklemede: { etiket: "↩ Düzenleme Bekliyor", sinif: "badge-red" },
  toplandi: { etiket: "✅ Toplandı", sinif: "badge-green" },
  kontrol_ediliyor: { etiket: "🔍 Kontrol", sinif: "badge-blue" },
  tamamlandi: { etiket: "📦 Hazır", sinif: "badge-green" },
  sevk_edildi: { etiket: "🚚 Yolda", sinif: "badge-blue" },
  teslim_edildi: { etiket: "🎉 Teslim Edildi", sinif: "badge-green" },
  arsivlendi: { etiket: "🗂 Arşiv", sinif: "badge-gray" }
};

const DUZENLENEBILIR = ["toplaniyor", "toplandi", "kontrol_ediliyor", "tamamlandi"];
let siparislerCache = [];

function siparisleriBaslat() {
  subeSiparisleriDinle(mevcutKullanici.uid, renderSiparisler);
}

function durumEtiketiGetir(s) {
  if (franchiseeKullanici) {
    return FRANCHISE_DURUM_BİLGİ[s.durum] || { etiket: "📋 İşlemde", sinif: "badge-gray" };
  }
  if (s.durum === "sevk_edildi") {
    if (!s.sistemeAktarildi) return { etiket: "🚚 Yolda (Aktarım bekleniyor)", sinif: "badge-amber" };
    return { etiket: "🚚 Yolda", sinif: "badge-blue" };
  }
  return DURUM_BİLGİ[s.durum] || { etiket: s.durum, sinif: "badge-gray" };
}

// Merkez değerlendirmede "tekrar kontrol" dedi: şube teslimatı yeniden sayar
const tekrarKontrolMu = (s) => s.durum === "teslim_edildi" && s.merkezdegerlendirmesi === "tekrar_kontrol";
let tekrarUyarildi = false;

// Franchise şubelere satış faturası kesilir; nakliye teslim onayı (Teslim Aldım) yoktur
const teslimAlinabilir = s => !franchiseeKullanici && s.durum === "sevk_edildi";

function renderSiparisler(liste) {
  siparislerCache = liste;
  const kapsayici = document.getElementById("gecmisListesi");
  const sayacEl = document.getElementById("gecmisSayac");
  if (!kapsayici) return; // DOM henüz hazır değil
  if (sayacEl) sayacEl.textContent = `${liste.length} sipariş`;

  if (!liste.length) {
    kapsayici.innerHTML = `<div class="empty-state"><div class="empty-state__icon">📋</div><div class="empty-state__title">Henüz sipariş yok</div></div>`;
    return;
  }

  // Merkezin "tekrar kontrol et" dediği teslimler en üstte
  const tekrarlar = liste.filter(tekrarKontrolMu);
  liste = [...tekrarlar, ...liste.filter((s) => !tekrarKontrolMu(s))];
  if (tekrarlar.length && !tekrarUyarildi) {
    tekrarUyarildi = true;
    toast(`🔄 Merkez ${tekrarlar.length} teslimatı tekrar kontrol etmenizi istiyor. "Siparişlerim"de en üstte.`, "info", 8000);
  }
  kapsayici.innerHTML = liste.map(s => {
    const d = durumEtiketiGetir(s);
    return `<div class="card order-card" data-id="${s.id}">
      <div class="order-card__main">
        <div class="order-card__name">${kacisEt(s.ad || s.subeAdi || "—")}</div>
        <div class="order-card__meta">
          <span class="badge ${d.sinif}">${d.etiket}</span>
          <span>${s.toplamUrun || 0} ürün</span>
          ${s.toplamKg ? `<span>${sayiBicimle(s.toplamKg)} KG</span>` : ""}
          <span>${tarihBicimle(s.olusturulmaTarihi)}</span>
        </div>
        ${tekrarKontrolMu(s) ? `<div style="margin-top:6px;padding:6px 10px;border-radius:6px;background:#FEE2E2;color:#991B1B;font-size:12.5px;">
          🔄 <b>Merkez bu teslimatı tekrar kontrol etmenizi istiyor.</b>${s.merkezdegerlendirmeNotu ? ` Not: ${kacisEt(s.merkezdegerlendirmeNotu)}` : ""}</div>` : ""}
      </div>
      <div class="order-card__actions">
        ${tekrarKontrolMu(s) ? `<button class="btn btn-danger btn-sm" data-tekrar="${s.id}">🔄 Tekrar Say</button>` : ""}
        ${s.durum === "beklemede" ? `<button class="btn btn-primary btn-sm" data-duzenle="${s.id}">✏️ Düzenle ve Tekrar Gönder</button>` : ""}
        ${!franchiseeKullanici && DUZENLENEBILIR.includes(s.durum) ? `<button class="btn btn-ghost btn-sm" data-urun-ekle="${s.id}">+ Ürün Ekle</button>` : ""}
        ${teslimAlinabilir(s) ? `<button class="btn btn-green btn-sm" data-teslim="${s.id}">✅ Teslim Aldım</button>` : s.durum === "sevk_edildi" && !franchiseeKullanici ? `<span class="u-text-soft" style="font-size:12px;">Aktarım bekleniyor…</span>` : ""}
        <button class="btn btn-ghost btn-sm" data-detay="${s.id}">Detay</button>
      </div>
    </div>`;
  }).join("");

  kapsayici.querySelectorAll("[data-duzenle]").forEach(btn =>
    btn.addEventListener("click", () => siparisiDuzenle(btn.dataset.duzenle))
  );

  kapsayici.querySelectorAll("[data-detay]").forEach(btn =>
    btn.addEventListener("click", () => detayModalAc(siparislerCache.find(s => s.id === btn.dataset.detay)))
  );
  kapsayici.querySelectorAll("[data-teslim]").forEach(btn =>
    btn.addEventListener("click", () => teslimAlModalAc(btn.dataset.teslim))
  );
  kapsayici.querySelectorAll("[data-tekrar]").forEach(btn =>
    btn.addEventListener("click", () => teslimAlModalAc(btn.dataset.tekrar, true))
  );
  kapsayici.querySelectorAll("[data-urun-ekle]").forEach(btn =>
    btn.addEventListener("click", () => urunEkleModalAc(btn.dataset.urunEkle))
  );
}

async function detayModalAc(siparis) {
  if (!siparis) return;
  const root = document.getElementById("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:600px;"><h3>${kacisEt(siparis.ad || "Sipariş")}</h3><div id="detayIcerik">⏳ Yükleniyor…</div><div class="modal__actions"><button class="btn btn-ghost" data-role="kapat">Kapat</button></div></div></div>`;
  root.querySelector('[data-role="kapat"]').onclick = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") root.innerHTML = ""; };
  try {
    const urunler = await urunleriniGetir(siparis.id);
    const d = durumEtiketiGetir(siparis);
    document.getElementById("detayIcerik").innerHTML = `
      <div style="margin-bottom:12px;"><span class="badge ${d.sinif}">${d.etiket}</span> · ${urunler.length} ürün${siparis.toplamKg ? " · " + sayiBicimle(siparis.toplamKg) + " KG" : ""}</div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Kod</th><th>Ürün</th><th>İstenen</th>${!franchiseeKullanici ? "<th>Durum</th>" : ""}</tr></thead>
        <tbody>${urunler.map(u => {
          const durum = u.eksik ? `<span class="badge badge-red">Eksik</span>` : u.toplandi ? `<span class="badge badge-green">✓</span>` : "—";
          const fark = u.gercekMiktar !== undefined && u.gercekMiktar !== u.miktar
            ? `<span class="badge badge-amber">→ ${sayiBicimle(u.gercekMiktar)}</span>` : "";
          return `<tr><td class="cell-code">${kacisEt(u.kod || "")}</td><td>${kacisEt(u.ad)}${u.katalogDisi ? ' <span class="badge badge-amber" style="font-size:10px;">Özel</span>' : ""}</td><td>${sayiBicimle(u.miktar)} ${kacisEt(u.birim || "")} ${fark}</td>${!franchiseeKullanici ? `<td>${durum}</td>` : ""}</tr>`;
        }).join("")}</tbody>
      </table></div>`;
  } catch (err) { document.getElementById("detayIcerik").textContent = "Yüklenemedi."; }
}

async function teslimAlModalAc(siparisId, yeniden = false) {
  const root = document.getElementById("modalRoot");
  const sipBilgi = siparislerCache.find((x) => x.id === siparisId) || {};
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal" style="max-width:580px;">
        <h3>${yeniden ? "🔄 Teslimatı Tekrar Kontrol" : "✅ Teslimat Onayı"}</h3>
        ${yeniden ? `<div style="padding:8px 10px;border-radius:6px;background:#FEE2E2;color:#991B1B;font-size:12.5px;margin-bottom:8px;">
          Merkez bu teslimatı tekrar saymanızı istedi.${sipBilgi.merkezdegerlendirmeNotu ? ` <b>Not:</b> ${kacisEt(sipBilgi.merkezdegerlendirmeNotu)}` : ""}<br>
          Önceki saydığınız miktarlar yazılı; yeniden sayıp düzeltin.</div>` : ""}
        <p style="font-size:13px;color:var(--color-ink-soft);">Gelen ürünleri işaretleyin.</p>
        <div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
          <button class="btn btn-ghost btn-sm" id="tumunuSec">Tümünü İşaretle</button>
          <button class="btn btn-ghost btn-sm" id="temizle">Temizle</button>
          <button class="btn btn-ghost btn-sm" id="ekstraEkleBtn">+ Listede Olmayan Ürün</button>
        </div>
        <div id="teslimUrunler" style="max-height:380px;overflow-y:auto;">⏳</div>
        <div id="ekstraForm" class="u-hidden" style="margin-top:10px;padding:10px;border:1px solid var(--color-border);border-radius:8px;background:var(--color-surface-2);">
          <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">📦 Listede olmayan ürün</div>
          <datalist id="exKodList">${katalogCache.map(u => `<option value="${kacisEt(u.stokKodu || "")}">${kacisEt(u.ad || "")}</option>`).join("")}</datalist>
          <datalist id="exAdList">${katalogCache.map(u => `<option value="${kacisEt(u.ad || "")}">`).join("")}</datalist>
          <div style="display:grid;grid-template-columns:110px 1fr;gap:6px;">
            <input class="input" id="exKod" list="exKodList" placeholder="Stok kodu" autocomplete="off" />
            <input class="input" id="exAd" list="exAdList" placeholder="Ürün adı" autocomplete="off" />
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr auto auto;gap:6px;margin-top:6px;">
            <input class="input" id="exMiktar" type="text" inputmode="decimal" placeholder="Miktar" />
            <input class="input" id="exBirim" placeholder="Birim" value="KG" />
            <button class="btn btn-ghost btn-sm" id="exVazgec">Vazgeç</button>
            <button class="btn btn-primary btn-sm" id="exEkle">Ekle</button>
          </div>
        </div>
        <div id="ekstraUrunler"></div>
        <div id="teslimOzet" style="margin-top:10px;font-size:13px;font-weight:600;"></div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-green" data-role="onayla">Onayla ✅</button>
        </div>
      </div>
    </div>`;

  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };

  const urunler = await urunleriniGetir(siparisId);
  // Sadece gönderilen ürünler — eksik olanları çıkar
  const gonderilen = urunler
    .filter(u => !u.eksik && u.miktar > 0)
    .sort((a, b) => (a.kod || "zzz").localeCompare(b.kod || "zzz", "tr"));

  let ekstraUrunler = []; // Listede olmayan ürünler
  // Tekrar kontrol: önceki teslim sayımını getir
  const onceki = new Map();
  if (yeniden) {
    (sipBilgi.teslimatKalemleri || []).forEach((k) => {
      if (k.urunId) onceki.set(k.urunId, Number(k.gelenMiktar) || 0);
      else if (k.durum === "fazla") ekstraUrunler.push({ kod: k.kod || "", ad: k.ad, miktar: Number(k.gelenMiktar) || 0, birim: k.birim || "KG" });
    });
  }

  function ozetiGuncelle() {
    const toplam = gonderilen.length + ekstraUrunler.length;
    const secili = root.querySelectorAll('input[data-tip="geldi"]:checked').length + ekstraUrunler.length;
    document.getElementById("teslimOzet").textContent =
      `✅ ${secili} / ${toplam} ürün işaretlendi`;
  }

  function renderListe() {
    document.getElementById("teslimUrunler").innerHTML = gonderilen.map((u) => {
      const gonderilenMiktar = u.gercekMiktar ?? u.miktar;
      const oncekiVar = yeniden && onceki.has(u.id);
      const miktar = oncekiVar ? onceki.get(u.id) : gonderilenMiktar;
      const fark = oncekiVar && Math.abs(onceki.get(u.id) - Number(gonderilenMiktar)) > 0.0005;
      return `<div style="display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--color-border);${fark ? "background:#FEF3C7;" : ""}">
        <input type="checkbox" data-uid="${u.id}" data-tip="geldi" ${oncekiVar && miktar > 0 ? "checked" : ""} style="width:18px;height:18px;flex-shrink:0;cursor:pointer;" />
        <div style="flex:1;">
          <div style="font-weight:600;font-size:13px;">${kacisEt(u.ad)}${u.katalogDisi ? ' <span class="badge badge-amber" style="font-size:10px;">Özel</span>' : ""}</div>
          <div style="font-size:11.5px;color:var(--color-ink-soft);">${kacisEt(u.kod || "—")}${fark ? ` · gönderilen ${sayiBicimle(gonderilenMiktar)}, önceki sayım ${sayiBicimle(onceki.get(u.id))}` : ""}</div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          <input type="text" inputmode="decimal" class="input teslim-miktar" data-uid="${u.id}"
            value="${miktar}" style="width:70px;font-size:13px;text-align:right;" />
          <span style="font-size:12px;color:var(--color-ink-soft);">${kacisEt(u.birim || "")}</span>
        </div>
      </div>`;
    }).join("");

    root.querySelectorAll('input[data-tip="geldi"]').forEach(cb => {
      cb.addEventListener("change", ozetiGuncelle);
    });
    root.querySelectorAll(".teslim-miktar").forEach(inp => {
      inp.addEventListener("input", () => {
        const cb = root.querySelector(`input[data-uid="${inp.dataset.uid}"][data-tip="geldi"]`);
        const v = inp.value.trim();
        if (cb && v !== "") { cb.checked = (ondalikOku(v) || 0) > 0; ozetiGuncelle(); }
      });
    });

    renderEkstra();
    ozetiGuncelle();
  }

  // Listede olmayan gelenler ayrı çizilir: ana listedeki işaretler ve miktarlar silinmesin
  function renderEkstra() {
    const kutu = document.getElementById("ekstraUrunler");
    kutu.innerHTML = ekstraUrunler.length
      ? `<div style="margin-top:10px;font-weight:700;font-size:12px;color:var(--color-ink-soft);margin-bottom:6px;">📦 LİSTEDE OLMAYAN GELENLER</div>` +
        ekstraUrunler.map((e, i) => `
          <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--color-border);">
            <div style="flex:1;">
              <div style="font-weight:600;font-size:13px;">${kacisEt(e.ad)}</div>
              <div style="font-size:11.5px;color:var(--color-ink-soft);">${kacisEt(e.kod || "kodsuz")} · ${sayiBicimle(e.miktar)} ${kacisEt(e.birim)}</div>
            </div>
            <button class="btn btn-danger btn-sm" data-ekstra-sil="${i}">✕</button>
          </div>`).join("")
      : "";
    kutu.querySelectorAll("[data-ekstra-sil]").forEach((b) => {
      b.onclick = () => { ekstraUrunler.splice(Number(b.dataset.ekstraSil), 1); renderEkstra(); ozetiGuncelle(); };
    });
  }

  renderListe();

  document.getElementById("tumunuSec").onclick = () => {
    root.querySelectorAll('input[data-tip="geldi"]').forEach(cb => { cb.checked = true; });
    ozetiGuncelle();
  };
  document.getElementById("temizle").onclick = () => {
    root.querySelectorAll('input[data-tip="geldi"]').forEach(cb => { cb.checked = false; });
    ozetiGuncelle();
  };

  // Listede olmayan ürün ekle (katalogdan kod/ad seçilebilir)
  const exForm = document.getElementById("ekstraForm");
  const exKod = document.getElementById("exKod"), exAd = document.getElementById("exAd");
  const exMiktar = document.getElementById("exMiktar"), exBirim = document.getElementById("exBirim");
  const exTemizle = () => { exKod.value = ""; exAd.value = ""; exMiktar.value = ""; exBirim.value = "KG"; };
  exKod.addEventListener("change", () => {
    const u = katalogCache.find((x) => x.stokKodu === exKod.value.trim());
    if (u) { exAd.value = u.ad || ""; if (u.birim) exBirim.value = u.birim; }
  });
  exAd.addEventListener("change", () => {
    const u = katalogCache.find((x) => x.ad === exAd.value.trim());
    if (u) { exKod.value = u.stokKodu || ""; if (u.birim) exBirim.value = u.birim; }
  });
  document.getElementById("ekstraEkleBtn").onclick = () => {
    exForm.classList.remove("u-hidden");
    exKod.focus();
  };
  document.getElementById("exVazgec").onclick = () => { exTemizle(); exForm.classList.add("u-hidden"); };
  document.getElementById("exEkle").onclick = () => {
    const ad = exAd.value.trim();
    const miktar = ondalikOku(exMiktar.value);
    if (!ad) { toast("Ürün adını girin.", "error"); return; }
    if (!miktar || miktar <= 0) { toast("Gelen miktarı girin.", "error"); return; }
    ekstraUrunler.push({ kod: exKod.value.trim(), ad, miktar, birim: exBirim.value.trim() || "KG" });
    exTemizle();
    exForm.classList.add("u-hidden");
    renderEkstra();
    ozetiGuncelle();
  };

  root.querySelector('[data-role="onayla"]').onclick = async () => {
    // Gelen miktar: kutu işaretliyse yazılan miktar (0 yazıldıysa 0!), boş bırakıldıysa gönderilen miktar.
    const gelenOku = (u) => {
      if (!root.querySelector(`input[data-uid="${u.id}"][data-tip="geldi"]`)?.checked) return 0;
      const v = (root.querySelector(`.teslim-miktar[data-uid="${u.id}"]`)?.value || "").trim();
      return v === "" ? Number(u.gercekMiktar ?? u.miktar) : (ondalikOku(v) || 0);
    };
    const teslimatKalemleri = [
      ...gonderilen.map(u => {
        const siparisMiktari = Number(u.gercekMiktar ?? u.miktar) || 0;
        const gelenMiktar = gelenOku(u);
        return {
          urunId: u.id, ad: u.ad, kod: u.kod || "",
          birim: u.birim || "",
          siparisMiktari, gelenMiktar,
          durum: gelenMiktar + 0.0005 < siparisMiktari ? "eksik" : "tamam"   // az ya da 0 geldiyse eksik
        };
      }),
      ...ekstraUrunler.map(e => ({
        urunId: "", ad: e.ad, kod: e.kod || "", birim: e.birim,
        siparisMiktari: 0, gelenMiktar: e.miktar, durum: "fazla"
      }))
    ];
    const teslimVeri = {
      teslimatKalemleri,
      onaylayanKullanici: mevcutKullanici.ad || mevcutKullanici.uid,
      subeAdi: mevcutKullanici.subeAdi || mevcutKullanici.ad
    };
    // Tekrar kontrolde: teslim güncellenir, merkez değerlendirmesi sıfırlanır (admin yeniden bakar)
    if (yeniden) await teslimatYenidenOnayla(siparisId, teslimVeri);
    else await teslimatKaydet(siparisId, teslimVeri);
    // Mikro'ya nakliye fişi yazılmışsa: sunucu, tam gelen satırları Mikro'da "teslim alındı" yapar.
    // (Fiş henüz yazılmadıysa sunucu yazdığı anda teslimi görüp onayı kendisi yapar.)
    const sip = siparislerCache.find((x) => x.id === siparisId);
    if (sip && sip.mikroAktarim && sip.mikroAktarim.durum === "tamam" && sip.mikroAktarim.tip === "nakliye") {
      try {
        await siparisGuncelle(siparisId, { mikroOnay: { durum: "bekliyor", istekTarihi: new Date() } });
      } catch (err) {
        console.error("Mikro onay isteği gönderilemedi:", err);
      }
    }
    kapat();
    toast(yeniden ? "🔄 Tekrar sayım merkeze gönderildi." : "✅ Teslimat onaylandı!", "success");
  };
}

function urunEkleModalAc(siparisId) {
  const siparis = siparislerCache.find(s => s.id === siparisId);
  const kontrolSonrasi = siparis && ["tamamlandi", "sevk_edildi"].includes(siparis.durum);
  const root = document.getElementById("modalRoot");
  const adOptions = katalogCache.map(u => `<option value="${kacisEt(u.ad)}">`).join("");
  const kodOptions = katalogCache.map(u => `<option value="${kacisEt(u.stokKodu || "")}">`).join("");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal" style="max-width:440px;">
        <h3>Ürün Ekle${kontrolSonrasi ? " — Eksik Olarak" : ""}</h3>
        ${kontrolSonrasi ? "<p style='font-size:13px;color:#F59E0B;'>⚠ Kontrol sonrası ekleme — eksikler listesine düşecek.</p>" : ""}
        <datalist id="ueAdList">${adOptions}</datalist>
        <datalist id="ueKodList">${kodOptions}</datalist>
        <div class="field"><label>Stok Kodu</label><input class="input" id="ueKod" list="ueKodList" autocomplete="off" /></div>
        <div class="field"><label>Ürün Adı</label><input class="input" id="ueAd" list="ueAdList" autocomplete="off" /></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="field"><label>Miktar</label><input class="input" type="text" inputmode="decimal" id="ueMiktar" /></div>
          <div class="field"><label>Birim</label><input class="input" id="ueBirim" value="KG" /></div>
        </div>
        <div class="field"><label>Not</label><input class="input" id="ueNot" placeholder="İsteğe bağlı" /></div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="ekle">Ekle</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  const ueKod = root.querySelector("#ueKod"), ueAd = root.querySelector("#ueAd");
  const ueBirim = root.querySelector("#ueBirim");
  let _secilenUrun = null;
  function doldur(u) {
    if (!u) return;
    _secilenUrun = u;
    if (!ueKod.value) ueKod.value = u.stokKodu || "";
    if (!ueAd.value) ueAd.value = u.ad || "";
    if (!ueBirim.value) ueBirim.value = u.birim || "";
  }
  ueAd.addEventListener("change", () => doldur(katalogCache.find(u => u.ad === ueAd.value)));
  ueKod.addEventListener("change", () => doldur(katalogCache.find(u => u.stokKodu === ueKod.value)));
  root.querySelector('[data-role="ekle"]').onclick = async () => {
    const ad = ueAd.value.trim();
    if (!ad) { toast("Ürün adı zorunlu.", "error"); return; }
    await urunEkle(siparisId, {
      kod: ueKod.value.trim(), ad,
      miktar: ondalikOku(document.getElementById("ueMiktar").value),
      birim: ueBirim.value.trim(),
      reyon: _secilenUrun?.reyon || "",
      barkod: _secilenUrun?.barkod || "",
      kategori: _secilenUrun?.kategori || "",
      eksik: kontrolSonrasi ? true : false,
      subeEkledi: true,
      subeNotu: document.getElementById("ueNot").value.trim()
    });
    kapat();
    toast(kontrolSonrasi ? "Eksikler listesine eklendi." : "Ürün eklendi.", "success");
  };
}

// Taslak kaydet butonu
document.getElementById("taslakKaydetBtn")?.addEventListener("click", async () => {
  if (duzenlemeSiparisId) { toast("Geri gönderilen siparişi düzenliyorsunuz; taslak yerine \"Güncelle ve Gönder\" kullanın.", "info", 5000); return; }
  if (taslakBos()) { toast("Taslağa kaydedilecek ürün yok. Önce miktar girin.", "error"); return; }
  const bulut = await taslakKaydet(true);
  toast(bulut ? "💾 Taslak kaydedildi. Başka cihazdan ya da sonra girdiğinizde de yüklenir." : "💾 Taslak bu cihaza kaydedildi (internet/izin sorunu, buluta yazılamadı).", bulut ? "success" : "info", 5000);
});

/* ============================================================
   SİPARİŞ DÜZENLEME — beklemede siparişi yeniden gönder
   ============================================================ */
let duzenlemeSiparisId = null; // Hangi siparişi düzenliyoruz

async function siparisiDuzenle(siparisId) {
  toast("⏳ Sipariş yükleniyor…", "info", 2000);
  try {
    const urunler = await urunleriniGetir(siparisId);
    // Yarım kalan yeni sipariş taslağı varsa önce sakla (düzenleme bitince geri gelir)
    await taslakKaydet(true);
    // Mevcut miktarları miktarSakla'ya yükle
    miktarSakla.clear(); notSakla.clear(); ozelKalemler.length = 0; renderOzelKalemler();
    urunler.forEach(u => {
      const katalogUrun = katalogCache.find(k => k.stokKodu === u.kod || k.ad === u.ad);
      if (katalogUrun && u.miktar > 0) {
        miktarSakla.set(katalogUrun.id, String(u.miktar));
        if (u.subeNotu) notSakla.set(katalogUrun.id, u.subeNotu);
      }
    });
    duzenlemeSiparisId = siparisId;
    document.getElementById("siparisGonderBtn").dataset.duzenleme = "1";
    renderKatalog();
    butonGuncelle();
    // Gönder butonunu "Güncelle" olarak değiştir
    const btn = document.getElementById("siparisGonderBtn");
    btn.textContent = "✅ Güncelle ve Gönder";
    btn.style.background = "#F59E0B";
    // Sipariş Ver sekmesine geç
    sekmeGoster("siparis");
    toast("✏️ Miktarları düzenleyin ve tekrar gönderin.", "info", 5000);
  } catch (err) {
    console.error(err);
    toast("Sipariş yüklenemedi.", "error");
  }
}


/* Düzenleme bitince, yeni sipariş için kaydedilmiş taslağı geri getir */
async function taslakGeriYukle() {
  taslakIlkYukleme = true;
  const vardi = await taslakYukle();
  if (vardi) toast("📝 Yarım kalan taslağınız geri yüklendi.", "info", 4000);
}

/* Geri gönderilen (beklemede) siparişi şubenin düzenlediği haliyle yeniden gönderir:
   - miktarı değişen satır silinip yeni miktarla eklenir (toplama/kontrol işaretleri sıfırlanır)
   - listeden çıkarılan satır silinir, yeni eklenen ürün eklenir
   - değişmeyen satır olduğu gibi kalır
   - sayaçlar yeniden hesaplanır, tekrarGonderimTarihi yazılır (eski paletleme kaydı geçersiz sayılır) */
async function siparisiYenidenGonder(siparisId, ozelSatirlar) {
  const mevcut = await urunleriniGetir(siparisId);
  const islemler = [];
  const eslesen = new Set();
  const dokunulmayan = [];
  const satirYap = (u, miktar, not) => ({
    kod: u.stokKodu || u.kod || "", ad: u.ad || "", miktar,
    birim: u.birim || "", reyon: u.reyon || "",
    ...(kisitliReyonu(u) ? { ozelReyon: kisitliReyonu(u) } : {}),
    aciklama: not || "", barkod: u.barkod || ""
  });
  for (const u of mevcut) {
    const k = katalogCache.find((x) => (u.kod && x.stokKodu === u.kod && (kisitliReyonu(x) || "") === (u.ozelReyon || "")) ) ||
              katalogCache.find((x) => (u.kod && x.stokKodu === u.kod) || x.ad === u.ad);
    if (!k) continue;                                  // katalog dışı / özel satır: dokunma
    if (u.toplandi || u.eksik) {                       // depo bu satırı işlemiş: stok düştüğü için değiştirilmez
      eslesen.add(k.id);
      const yeni = miktarSakla.has(k.id) ? ondalikOku(miktarSakla.get(k.id)) : 0;
      if (yeni !== Number(u.miktar)) dokunulmayan.push(u.ad);
      continue;
    }
    if (!miktarSakla.has(k.id)) { islemler.push(urunSil(siparisId, u.id)); continue; }   // çıkarıldı
    eslesen.add(k.id);
    const yeni = ondalikOku(miktarSakla.get(k.id));
    const not = notSakla.get(k.id) || "";
    if (yeni === Number(u.miktar) && not === (u.aciklama || u.subeNotu || "")) continue;   // değişmedi
    islemler.push(urunSil(siparisId, u.id).then(() => urunEkle(siparisId, satirYap(k, yeni, not))));
  }
  miktarSakla.forEach((v, id) => {
    if (eslesen.has(id)) return;
    const k = katalogCache.find((x) => x.id === id);
    const m = ondalikOku(v);
    if (k && m > 0) islemler.push(urunEkle(siparisId, satirYap(k, m, notSakla.get(id) || "")));
  });
  (ozelSatirlar || []).forEach((o) => islemler.push(urunEkle(siparisId, {
    kod: "", ad: o.ad, miktar: ondalikOku(o.miktar), birim: o.birim || "", reyon: "", aciklama: o.subeNotu || "", barkod: "", katalogDisi: true
  })));
  await Promise.all(islemler);

  const son = await urunleriniGetir(siparisId);
  const say = (f) => son.filter(f).length;
  const toplanan = say((u) => u.toplandi), eksik = say((u) => u.eksik);
  await siparisGuncelle(siparisId, {
    durum: "toplaniyor", geriGonderildi: false,
    tekrarGonderimTarihi: new Date(),
    toplamUrun: son.length, toplananUrun: toplanan, eksikUrun: eksik, kontrolEdilenUrun: say((u) => u.kontrol),
    ...(toplanan + eksik === 0 ? { toplamaBaslangic: null } : {})
  });
  if (dokunulmayan.length) {
    toast(`⚠ Depo şu ürünleri zaten topladığı için değiştirilemedi: ${dokunulmayan.join(", ")}. Merkeze bildirin.`, "info", 9000);
  }
}
