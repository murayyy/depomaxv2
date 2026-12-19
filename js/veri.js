// ============================================================================
// VERİ KATMANI (Firestore)
// Veri modeli:
//   siparisler/{siparisId}            -> { ad, subeAdi, subeId, durum, olusturulmaTarihi, ... }
//   siparisler/{siparisId}/urunler/{urunId} -> { kod, ad, miktar, birim, reyon, barkod, ... }
//   katalog/{urunKodu}               -> { kod, ad, birim, minMiktar, reyon, aciklama, sira, aktif }
//   kullanicilar/{uid}               -> { ad, eposta, rol, subeAdi?, subeId? }
//   stoklar/{urunKodu}               -> { miktar, birim, durum, ... } (köprü script yazar)
//   durum: "toplaniyor" -> "toplandi" -> "kontrol_ediliyor" -> "tamamlandi" -> "sevk_edildi"
// ============================================================================
import { db } from "./firebase.js";
import { ondalikOku, toast } from "./utils.js";
import {
  collection, doc, addDoc, updateDoc, deleteDoc, onSnapshot,
  query, where, orderBy, serverTimestamp, writeBatch, getDocs,
  setDoc, getDoc, increment, collectionGroup, runTransaction, limit as fsLimit
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const SIPARISLER = "siparisler";

/* ---------------- Sipariş listesi ---------------- */
export function siparisleriDinle(durumFiltre, callback) {
  const sinir = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000); // 60 gün
  const q = query(
    collection(db, SIPARISLER),
    where("durum", "in", durumFiltre),
    where("olusturulmaTarihi", ">=", sinir),
    orderBy("olusturulmaTarihi", "desc")
  );
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("siparisleriDinle:", err));
}

// Sekme/filtre seçiminden bağımsız, sürekli açık kalan bildirim amaçlı dinleyici.
// Bildirimler için sadece SON GÜNLERİN siparişlerini dinler — tüm geçmişi
// her sayfa açılışında okumak (eski sürüm) gereksiz yere kota tüketiyordu.
export function tumSiparisleriCanliDinle(callback, gunSayisi = 3) {
  const sinirTarihi = new Date(Date.now() - gunSayisi * 24 * 60 * 60 * 1000);
  const q = query(
    collection(db, SIPARISLER),
    where("olusturulmaTarihi", ">=", sinirTarihi),
    orderBy("olusturulmaTarihi", "desc")
  );
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("tumSiparisleriCanliDinle:", err));
}

export async function siparisOlustur({ ad, olusturan, aciliyet = "normal" }) {
  const ref = await addDoc(collection(db, SIPARISLER), {
    ad,
    durum: "toplaniyor",
    aciliyet,
    olusturulmaTarihi: serverTimestamp(),
    guncellemeTarihi: serverTimestamp(),
    olusturan,
    toplamUrun: 0,
    toplananUrun: 0,
    eksikUrun: 0,
    kontrolEdilenUrun: 0
  });
  return ref.id;
}

export function siparisGuncelle(siparisId, patch) {
  return updateDoc(doc(db, SIPARISLER, siparisId), { ...patch, guncellemeTarihi: serverTimestamp() });
}

/* ---------------- Ürünler (alt koleksiyon) ---------------- */
export function urunleriDinle(siparisId, callback) {
  const q = collection(db, SIPARISLER, siparisId, "urunler");
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("urunleriDinle:", err));
}

// Excel'den okunan satırları toplu olarak alt koleksiyona yazar (500'lük gruplar halinde).
export async function urunleriTopluEkle(siparisId, satirlar) {
  const KOLON_ESLESTIRME = {
    kod: ["ürün kodu", "kod", "sipariş kodu", "stok kodu"],
    ad: ["ürün adı", "ad", "isim", "stok adı"],
    miktar: ["miktar", "sipariş miktarı"],
    birim: ["birim"],
    aciklama: ["açıklama"],
    reyon: ["reyon", "reyon kodu"],
    barkod: ["barkod"]
  };
  const deger = (satir, alanlar) => {
    for (const anahtar of Object.keys(satir)) {
      const normalAnahtar = anahtar.trim().toLowerCase();
      if (alanlar.includes(normalAnahtar) && satir[anahtar] !== "") return satir[anahtar];
    }
    return "";
  };

  let toplam = 0;
  for (let i = 0; i < satirlar.length; i += 450) {
    const grup = satirlar.slice(i, i + 450);
    const batch = writeBatch(db);
    grup.forEach((satir) => {
      const kod = deger(satir, KOLON_ESLESTIRME.kod);
      const ad = deger(satir, KOLON_ESLESTIRME.ad);
      if (!kod && !ad) return; // boş satırı atla
      const ref = doc(collection(db, SIPARISLER, siparisId, "urunler"));
      batch.set(ref, {
        kod: String(kod || ""),
        ad: String(ad || ""),
        miktar: ondalikOku(deger(satir, KOLON_ESLESTIRME.miktar)),
        birim: String(deger(satir, KOLON_ESLESTIRME.birim) || ""),
        aciklama: String(deger(satir, KOLON_ESLESTIRME.aciklama) || ""),
        reyon: String(deger(satir, KOLON_ESLESTIRME.reyon) || ""),
        barkod: String(deger(satir, KOLON_ESLESTIRME.barkod) || ""),
        toplandi: false,
        eksik: false,
        kontrol: false,
        kontrolNotu: "",
        guncellemeTarihi: serverTimestamp()
      });
      toplam++;
    });
    await batch.commit();
  }
  await siparisGuncelle(siparisId, { toplamUrun: toplam });
  return toplam;
}

export function urunEkle(siparisId, urun) {
  return addDoc(collection(db, SIPARISLER, siparisId, "urunler"), {
    toplandi: false,
    eksik: false,
    kontrol: false,
    kontrolNotu: "",
    ...urun,
    guncellemeTarihi: serverTimestamp()
  });
}

export function urunGuncelle(siparisId, urunId, patch) {
  return updateDoc(doc(db, SIPARISLER, siparisId, "urunler", urunId), {
    ...patch,
    guncellemeTarihi: serverTimestamp()
  });
}

export function urunSil(siparisId, urunId) {
  return deleteDoc(doc(db, SIPARISLER, siparisId, "urunler", urunId));
}

export async function tumSiparisleriGetir(gunSayisi = 60) {
  const sinir = new Date(Date.now() - gunSayisi * 24 * 60 * 60 * 1000);
  const snap = await getDocs(query(
    collection(db, SIPARISLER),
    where("olusturulmaTarihi", ">=", sinir),
    orderBy("olusturulmaTarihi", "desc")
  ));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function urunleriniGetir(siparisId) {
  const snap = await getDocs(collection(db, SIPARISLER, siparisId, "urunler"));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/* ============================================================================
   KATALOG (sabit ürün listesi + minimum miktarlar)
   katalog/{urunKodu} -> { kod, ad, birim, minMiktar, reyon, aciklama, sira, aktif }
   ============================================================================ */
const KATALOG = "katalog";

let _katalogCache = null;
let _katalogSonYukleme = 0;
const KATALOG_CACHE_SURE = 5 * 60 * 1000; // 5 dakika

export function katalogDinle(callback) {
  // Katalog nadiren değişir — 5 dakika cache, sonra yeniden çek
  async function yukle() {
    const simdi = Date.now();
    if (_katalogCache && simdi - _katalogSonYukleme < KATALOG_CACHE_SURE) {
      callback(_katalogCache); return;
    }
    try {
      const snap = await getDocs(query(collection(db, KATALOG), orderBy("sira", "asc")));
      _katalogCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      _katalogSonYukleme = Date.now();
      callback(_katalogCache);
    } catch (err) { console.error("katalogDinle:", err); }
  }
  yukle();
  // unsubscribe fonksiyonu (uyumluluk için)
  return () => {};
}

export async function katalogUrunEkle(urun) {
  return addDoc(collection(db, KATALOG), { ...urun, guncellemeTarihi: serverTimestamp() });
}

export function katalogUrunGuncelle(id, patch) {
  return updateDoc(doc(db, KATALOG, id), { ...patch, guncellemeTarihi: serverTimestamp() });
}

export function katalogUrunSil(id) {
  return deleteDoc(doc(db, KATALOG, id));
}

/* ============================================================================
   ŞUBE SİPARİŞİ OLUŞTURMA
   Katalogdaki aktif ürünleri, şubenin girdiği miktarlarla birleştirip
   "siparisler" koleksiyonuna yazar (miktar > 0 olan ürünler dahil edilir).
   ============================================================================ */
export async function subeSimarisiOlustur({ subeAdi, subeId, olusturan, satirlar, ekAlanlar = {} }) {
  // satirlar: [{ katalogId, kod, ad, birim, reyon, aciklama, miktar }, ...]
  const gecerli = satirlar.filter((s) => (ondalikOku(s.miktar) || 0) > 0);
  if (gecerli.length === 0) throw new Error("Hiç ürün seçilmedi.");

  const siparisAd = `${subeAdi} — ${new Date().toLocaleDateString("tr-TR")}`;
  const ref = await addDoc(collection(db, SIPARISLER), {
    ad: siparisAd,
    subeAdi,
    subeId,
    durum: "toplaniyor",
    olusturulmaTarihi: serverTimestamp(),
    guncellemeTarihi: serverTimestamp(),
    olusturan,
    toplamUrun: gecerli.length,
    toplananUrun: 0,
    eksikUrun: 0,
    kontrolEdilenUrun: 0,
    ...ekAlanlar   // örn. { kaynak: "fabrika" } — toplama/kontrolde FABRİKA etiketi
  });

  const batch = writeBatch(db);
  gecerli.forEach((s) => {
    const urunRef = doc(collection(db, SIPARISLER, ref.id, "urunler"));
    batch.set(urunRef, {
      kod: s.stokKodu || s.kod || "",
      ad: s.ad || "",
      miktar: ondalikOku(s.miktar),
      birim: s.birim || "",
      reyon: s.reyon || "",
      ...(s.ozelReyon ? { ozelReyon: s.ozelReyon } : {}),
      aciklama: s.subeNotu || s.aciklama || "",
      barkod: s.barkod || "",
      toplandi: false, eksik: false, kontrol: false, kontrolNotu: "",
      guncellemeTarihi: serverTimestamp()
    });
  });
  await batch.commit();
  return ref.id;
}

export function subeSiparisleriDinle(subeId, callback) {
  const q = query(
    collection(db, SIPARISLER),
    where("subeId", "==", subeId),
    orderBy("olusturulmaTarihi", "desc")
  );
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("subeSiparisleriDinle:", err));
}

export function teslimiOnayla(siparisId, onaylayanKullanici) {
  return updateDoc(doc(db, SIPARISLER, siparisId), {
    durum: "teslim_edildi",
    teslimatTarihi: serverTimestamp(),
    teslimiOnaylayan: onaylayanKullanici,
    guncellemeTarihi: serverTimestamp()
  });
}

/* ============================================================================
   TESLİM KONTROL KAYDI
   Sipariş belgesine teslim detaylarını yazar.
   teslimatKalemleri: [{ urunId, ad, kod, birim, siparisMiktari, gelenMiktar, durum, not }]
   durum: "tamam" | "eksik" | "fazla"
   ============================================================================ */
export async function teslimatKaydet(siparisId, { teslimatKalemleri, onaylayanKullanici, subeAdi }) {
  const ozet = {
    tamam: 0, eksik: 0, fazla: 0,
    eksikMiktar: 0, fazlaMiktar: 0
  };
  teslimatKalemleri.forEach((k) => {
    if (k.durum === "tamam") ozet.tamam++;
    else if (k.durum === "eksik") { ozet.eksik++; ozet.eksikMiktar += Number(k.siparisMiktari - k.gelenMiktar) || 0; }
    else if (k.durum === "fazla") { ozet.fazla++; ozet.fazlaMiktar += Number(k.gelenMiktar - k.siparisMiktari) || 0; }
  });

  await updateDoc(doc(db, SIPARISLER, siparisId), {
    durum: "teslim_edildi",
    teslimatTarihi: serverTimestamp(),
    teslimiOnaylayan: onaylayanKullanici,
    subeAdi,
    teslimatKalemleri,
    teslimatOzeti: ozet,
    guncellemeTarihi: serverTimestamp()
  });
  return ozet;
}

/* ============================================================================
   MERKEZİN TESLİMAT DEĞERLENDİRMESİ
   ============================================================================ */
export async function teslimatYenidenOnayla(siparisId, { teslimatKalemleri, onaylayanKullanici, subeAdi }) {
  // Şube tekrar sayım sonrası teslim detaylarını günceller — durum tekrar teslim_edildi kalır
  // ama merkezdegerlendirmesi sıfırlanır (admin tekrar bakacak)
  const ozet = { tamam: 0, eksik: 0, fazla: 0, eksikMiktar: 0, fazlaMiktar: 0 };
  teslimatKalemleri.forEach((k) => {
    if (k.durum === "tamam") ozet.tamam++;
    else if (k.durum === "eksik") { ozet.eksik++; ozet.eksikMiktar += Number(k.siparisMiktari - k.gelenMiktar) || 0; }
    else if (k.durum === "fazla") { ozet.fazla++; ozet.fazlaMiktar += Number(k.gelenMiktar - k.siparisMiktari) || 0; }
  });
  await updateDoc(doc(db, SIPARISLER, siparisId), {
    durum: "teslim_edildi",
    teslimatKalemleri,
    teslimatOzeti: ozet,
    teslimiOnaylayan: onaylayanKullanici,
    subeAdi,
    merkezdegerlendirmesi: null,        // Admin tekrar bakacak
    merkezdegerlendirmeTarihi: null,
    teslimatGuncellenmeTarihi: serverTimestamp(),
    guncellemeTarihi: serverTimestamp()
  });
  return ozet;
}

export async function teslimatDegerlendir(siparisId, { degerlendirme, degerlendiren, not }) {
  // degerlendirme: "onaylandi" | "tekrar_kontrol"
  await updateDoc(doc(db, SIPARISLER, siparisId), {
    merkezdegerlendirmesi: degerlendirme,
    merkezdegerlendirmeNotu: not || "",
    merkezdegerlendirenKisi: degerlendiren,
    merkezdegerlendirmeTarihi: serverTimestamp(),
    guncellemeTarihi: serverTimestamp()
  });
}


export function siparisArsivle(siparisId) {
  return updateDoc(doc(db, SIPARISLER, siparisId), {
    durum: "arsivlendi",
    arsivTarihi: serverTimestamp(),
    guncellemeTarihi: serverTimestamp()
  });
}

/* ============================================================================
   SÜRÜCÜ
   ============================================================================ */
export function suruculeriGetir() {
  return getDocs(query(collection(db, "kullanicilar"), where("rol", "==", "surucu")))
    .then((snap) => snap.docs.map((d) => ({ uid: d.id, ...d.data() })));
}

export function surucuSiparisleriDinle(surucuUid, callback) {
  const q = query(
    collection(db, SIPARISLER),
    where("surucuUid", "==", surucuUid),
    where("durum", "in", ["sevk_edildi", "teslim_edildi"]),
    orderBy("sevkTarihi", "desc")
  );
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("surucuSiparisleriDinle:", err));
}

/* ============================================================================
   RAF SİSTEMİ
   ============================================================================ */
const RAFLAR = "raflar";
const RAF_HAREKETLERI = "rafHareketleri";

export function raflariDinle(callback) {
  const q = query(collection(db, RAFLAR), orderBy("ad"));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("raflariDinle:", err));
}

export async function rafOlustur({ ad, kat, bolme, kapasite, aciklama }) {
  return addDoc(collection(db, RAFLAR), {
    ad, kat: Number(kat), bolme: Number(bolme),
    kapasite: Number(kapasite) || 0,
    aciklama: aciklama || "",
    olusturulmaTarihi: serverTimestamp()
  });
}

export async function rafGuncelle(rafId, patch) {
  return updateDoc(doc(db, RAFLAR, rafId), { ...patch, guncellemeTarihi: serverTimestamp() });
}

export async function rafSil(rafId) {
  return deleteDoc(doc(db, RAFLAR, rafId));
}

export function rafKalemleriDinle(rafId, callback) {
  return onSnapshot(
    collection(db, RAFLAR, rafId, "kalemler"),
    (snap) => callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => console.error("rafKalemleriDinle:", err)
  );
}

export async function rafKalemiEkle(rafId, { stokKodu, ad, miktar, palet, birim, not, kat, bolme, girisTarihi, skt, cari }) {
  return addDoc(collection(db, RAFLAR, rafId, "kalemler"), {
    stokKodu: stokKodu || "", ad, miktar: Number(miktar) || 0,
    palet: Number(palet) || 0, birim: birim || "KG", not: not || "",
    kat: Number(kat) || 1, bolme: Number(bolme) || 1,
    girisTarihi: girisTarihi || "", skt: skt || "", cari: cari || "",
    eklenmeTarihi: serverTimestamp()
  });
}

export async function rafKalemiGuncelle(rafId, kalemId, patch) {
  return updateDoc(doc(db, RAFLAR, rafId, "kalemler", kalemId), patch);
}

export async function rafKalemiSil(rafId, kalemId) {
  return deleteDoc(doc(db, RAFLAR, rafId, "kalemler", kalemId));
}

export async function rafHareketiKaydet({ rafId, rafAd, tip, stokKodu, ad, miktar, palet, birim, yapan, not }) {
  // tip: "giris" | "cikis" | "tasima"
  return addDoc(collection(db, RAF_HAREKETLERI), {
    rafId, rafAd, tip, stokKodu: stokKodu || "", ad,
    miktar: Number(miktar) || 0, palet: Number(palet) || 0,
    birim: birim || "KG", yapan, not: not || "",
    tarih: serverTimestamp()
  });
}

export async function rafHareketleriniGetir(limit = 100) {
  const snap = await getDocs(query(
    collection(db, RAF_HAREKETLERI),
    orderBy("tarih", "desc")
  ));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function tumRaflariGetir() {
  const snap = await getDocs(query(collection(db, RAFLAR), orderBy("ad")));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/* ============================================================================
   ÜRETİM MODÜLܺ — Reçeteler, Kokteyl Üretimi, Paketleme
   ============================================================================ */
const RECETELER = "receteler";
const URETIM = "uretimKayitlari";
const PAKETLEME = "paketlemeKayitlari";

export function receteleriDinle(callback) {
  return onSnapshot(query(collection(db, RECETELER), orderBy("ad")), (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error(err));
}

export function receteOlustur(veri) {
  return addDoc(collection(db, RECETELER), { ...veri, olusturulmaTarihi: serverTimestamp() });
}

export function receteGuncelle(id, veri) {
  return updateDoc(doc(db, RECETELER, id), { ...veri, guncellemeTarihi: serverTimestamp() });
}

export function recedeSil(id) {
  return deleteDoc(doc(db, RECETELER, id));
}

export function uretimKaydet(veri) {
  return addDoc(collection(db, URETIM), { ...veri, tarih: serverTimestamp() });
}

/* ---- ÜRETİM RAFI ----
   Karışım yapılacak çuvallar depodan "ÜRETİM" rafına taşınır. Üretim kaydedilince malzemeler bu raftan
   (en eski giren önce) düşülür, çıkan karışım aynı rafa eklenir. Raf yoksa kendiliğinden açılır. */
export const URETIM_RAFI_ADI = "ÜRETİM";

async function uretimRafiniBul() {
  const snap = await getDocs(collection(db, RAFLAR));
  const norm = (v) => String(v || "").trim().toLocaleUpperCase("tr").replace("Ü", "U");
  const raf = snap.docs.find((d) => norm(d.data().ad) === norm(URETIM_RAFI_ADI));
  if (raf) return { id: raf.id, ad: raf.data().ad };
  const ref = await addDoc(collection(db, RAFLAR), {
    ad: URETIM_RAFI_ADI, kat: 1, bolme: 1, kapasite: 0,
    aciklama: "Karışım için ayrılan çuvallar. Üretim kaydedilince malzemeler buradan düşer, karışım buraya girer.",
    olusturulmaTarihi: serverTimestamp()
  });
  return { id: ref.id, ad: URETIM_RAFI_ADI };
}

/**
 * Üretimi ÜRETİM rafına işler.
 *  cikanlar: [{kod, ad, miktar, birim}]  -> raftan düşülür
 *  giren:    {kod, ad, miktar, birim}    -> rafa eklenir (aynı koddan kalem varsa üstüne)
 * Dönüş: { rafAd, yetmeyen: [{kod, ad, eksik}] }
 */
/** ÜRETİM rafında her kodun miktarı: Map(kod -> miktar). Raf yoksa boş. */
export async function uretimRafiStoklari() {
  const snap = await getDocs(collection(db, RAFLAR));
  const norm = (v) => String(v || "").trim().toLocaleUpperCase("tr").replace("Ü", "U");
  const raf = snap.docs.find((d) => norm(d.data().ad) === norm(URETIM_RAFI_ADI));
  const stok = new Map();
  if (!raf) return { rafId: null, stok };
  const ks = await getDocs(collection(db, RAFLAR, raf.id, "kalemler"));
  ks.docs.forEach((d) => {
    const k = d.data(); if (k.iade) return; const kod = String(k.stokKodu || "").trim();
    if (kod) stok.set(kod, (stok.get(kod) || 0) + (Number(k.miktar) || 0));
  });
  return { rafId: raf.id, stok };
}

/** Bir malzemenin ÜRETİM dışında nerede olduğu: toplama gözü miktarı ve diğer raflar. */
export async function malzemeKaynaklari(kodlar, uretimRafId) {
  const goz = new Map();
  await Promise.all(kodlar.map(async (kod) => {
    const g = await getDoc(doc(db, TOPLAMA_GOZLERI, gozId(kod, null)));
    if (g.exists()) goz.set(kod, Number(g.data().miktar) || 0);
  }));
  const harita = await rafKalemHaritasiGetir();
  const raflar = new Map();
  kodlar.forEach((kod) => {
    const l = (harita.get("kod:" + kod) || []).filter((k) => k.rafId !== uretimRafId);
    const r = new Map();
    l.forEach((k) => { const x = r.get(k.rafId) || { rafId: k.rafId, rafAd: k.rafAdi, miktar: 0 }; x.miktar += Number(k.miktar) || 0; r.set(k.rafId, x); });
    raflar.set(kod, [...r.values()].sort((a, b) => b.miktar - a.miktar));
  });
  return { goz, raflar };
}

/**
 * kaynaklar: { kod: { tip: "goz" | "raf" | "kayitsiz", rafId? } } — ÜRETİM rafında yetmeyen kısım nereden düşülecek.
 */
export async function uretimRafinaIsle({ cikanlar, giren, yapan, not, kaynaklar = {} }) {
  const raf = await uretimRafiniBul();
  const kalemSnap = await getDocs(collection(db, RAFLAR, raf.id, "kalemler"));
  const kalemler = kalemSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const batch = writeBatch(db);
  const yetmeyen = [];
  const gozDus = [];
  const hareket = (tip, k, miktar) => batch.set(doc(collection(db, RAF_HAREKETLERI)), {
    rafId: raf.id, rafAd: raf.ad, tip, stokKodu: k.kod || "", ad: k.ad || "",
    miktar: Number(miktar) || 0, palet: 0, birim: k.birim || "KG", yapan: yapan || "", not: not || "Üretim",
    tarih: serverTimestamp()
  });
  for (const c of cikanlar || []) {
    let kalan = Number(c.miktar) || 0;
    if (!c.kod || kalan <= 0) continue;
    const ayni = kalemler.filter((k) => !k.iade && String(k.stokKodu || "").trim() === c.kod)
      .sort((a, b) => (a.eklenmeTarihi?.toMillis?.() || 0) - (b.eklenmeTarihi?.toMillis?.() || 0));
    for (const k of ayni) {
      if (kalan <= 0) break;
      const var_ = Number(k.miktar) || 0;
      const dus = Math.min(var_, kalan);
      kalan = Math.round((kalan - dus) * 1000) / 1000;
      const yeni = Math.round((var_ - dus) * 1000) / 1000;
      if (yeni <= 0) batch.delete(doc(db, RAFLAR, raf.id, "kalemler", k.id));
      else batch.update(doc(db, RAFLAR, raf.id, "kalemler", k.id), { miktar: yeni });
    }
    if ((Number(c.miktar) || 0) - kalan > 0) hareket("cikis", c, (Number(c.miktar) || 0) - kalan);
    if (kalan > 0) {
      const kay = kaynaklar[c.kod] || {};
      if (kay.tip === "goz") {
        gozDus.push({ kod: c.kod, miktar: kalan });
      } else if (kay.tip === "raf" && kay.rafId) {
        const ks = await getDocs(collection(db, RAFLAR, kay.rafId, "kalemler"));
        const rafAdi = kay.rafAd || kay.rafId;
        let k2 = kalan;
        const ayni2 = ks.docs.map((d) => ({ id: d.id, ...d.data() })).filter((k) => !k.iade && String(k.stokKodu || "").trim() === c.kod)
          .sort((a, b) => (a.skt || "9999").localeCompare(b.skt || "9999") || (a.girisTarihi || "").localeCompare(b.girisTarihi || ""));
        for (const k of ayni2) {
          if (k2 <= 0) break;
          const var_ = Number(k.miktar) || 0, dus = Math.min(var_, k2);
          k2 = Math.round((k2 - dus) * 1000) / 1000;
          const yeni = Math.round((var_ - dus) * 1000) / 1000;
          if (yeni <= 0) batch.delete(doc(db, RAFLAR, kay.rafId, "kalemler", k.id));
          else batch.update(doc(db, RAFLAR, kay.rafId, "kalemler", k.id), { miktar: yeni });
        }
        batch.set(doc(collection(db, RAF_HAREKETLERI)), {
          rafId: kay.rafId, rafAd: rafAdi, tip: "cikis", stokKodu: c.kod, ad: c.ad || "",
          miktar: kalan - k2, palet: 0, birim: c.birim || "KG", yapan: yapan || "", not: (not || "Üretim") + " (doğrudan raftan)",
          tarih: serverTimestamp()
        });
        if (k2 > 0) yetmeyen.push({ kod: c.kod, ad: c.ad || "", eksik: k2, kaynak: rafAdi });
      } else {
        yetmeyen.push({ kod: c.kod, ad: c.ad || "", eksik: kalan, kaynak: "kayıtsız" });
      }
    }
  }
  if (giren && giren.kod && Number(giren.miktar) > 0) {
    const mevcut = kalemler.find((k) => String(k.stokKodu || "").trim() === giren.kod);
    if (mevcut) batch.update(doc(db, RAFLAR, raf.id, "kalemler", mevcut.id), { miktar: increment(Number(giren.miktar)) });
    else batch.set(doc(collection(db, RAFLAR, raf.id, "kalemler")), {
      stokKodu: giren.kod, ad: giren.ad || "", miktar: Number(giren.miktar), palet: 0, birim: giren.birim || "KG",
      not: "Üretimden", kat: 1, bolme: 1, girisTarihi: new Date().toISOString().slice(0, 10), skt: "", cari: "",
      eklenmeTarihi: serverTimestamp()
    });
    hareket("giris", giren, giren.miktar);
  }
  await batch.commit();
  // Toplama gözünden alınanlar
  await Promise.all(gozDus.map((g) => gozMiktarDegistir(g.kod, -g.miktar, null)));
  return { rafAd: raf.ad, yetmeyen, gozdenDusulen: gozDus };
}

/* ---- KAĞIT TOPLAMA ----
   Sistemin dışında kağıtla toplanan ürünler sonradan girilir: toplama gözünden düşer,
   Mikro'ya aktarılmaz (Mikro'da elle kesiliyor). İptal edilirse göze geri eklenir. */
const KAGIT = "kagitToplamalar";

export async function kagitToplamaKaydet({ aciklama, tarihStr, kalemler, yapan }) {
  const temiz = (kalemler || []).filter((k) => k.kod && Number(k.miktar) > 0)
    .map((k) => ({ kod: String(k.kod).trim(), ad: k.ad || "", miktar: Number(k.miktar), birim: k.birim || "", ozelReyon: k.ozelReyon || "" }));
  if (!temiz.length) throw new Error("Ürün yok.");
  const ref = await addDoc(collection(db, KAGIT), {
    aciklama: aciklama || "", tarihStr: tarihStr || "", kalemler: temiz, yapan: yapan || "",
    durum: "aktif", olusturmaTarihi: serverTimestamp()
  });
  await Promise.all(temiz.map((k) => gozMiktarDegistir(k.kod, -k.miktar, k.ozelReyon ? { ozelReyon: k.ozelReyon } : null)));
  return ref.id;
}

export async function kagitToplamaIptal(id, kayit, yapan) {
  await updateDoc(doc(db, KAGIT, id), { durum: "iptal", iptalEden: yapan || "", iptalTarihi: serverTimestamp() });
  await Promise.all((kayit.kalemler || []).map((k) =>
    gozMiktarDegistir(k.kod, Number(k.miktar), k.ozelReyon ? { ozelReyon: k.ozelReyon } : null)));
}

export async function kagitToplamalariGetir(adet = 50) {
  const snap = await getDocs(query(collection(db, KAGIT), orderBy("olusturmaTarihi", "desc"), fsLimit(adet)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export function paketlemeKaydet(veri) {
  return addDoc(collection(db, PAKETLEME), { ...veri, tarih: serverTimestamp() });
}

export async function uretimGecmisGetir() {
  const [ur, pk] = await Promise.all([
    getDocs(query(collection(db, URETIM), orderBy("tarih", "desc"))),
    getDocs(query(collection(db, PAKETLEME), orderBy("tarih", "desc")))
  ]);
  const uretimler = ur.docs.map(d => ({ id: d.id, tip: "uretim", ...d.data() }));
  const paketlemeler = pk.docs.map(d => ({ id: d.id, tip: "paketleme", ...d.data() }));
  return [...uretimler, ...paketlemeler]
    .sort((a, b) => (b.tarih?.toMillis?.() || 0) - (a.tarih?.toMillis?.() || 0));
}

/* ============================================================================
   PALETLEMEر
   ============================================================================ */
const PALETLEMELER = "paletlemeler";

export function paletlemeyiDinle(siparisId, callback) {
  return onSnapshot(doc(db, PALETLEMELER, siparisId), (snap) => {
    callback(snap.exists() ? { id: snap.id, ...snap.data() } : null);
  }, (err) => console.error(err));
}

export function paletlemeKaydet2(siparisId, veri) {
  return updateDoc(doc(db, PALETLEMELER, siparisId), { ...veri, guncellemeTarihi: serverTimestamp() })
    .catch(() => setDoc(doc(db, PALETLEMELER, siparisId), { ...veri, olusturulmaTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp() }));
}

export async function paletlemeYardimciEkle(siparisId, yardimci) {
  const snap = await getDoc(doc(db, PALETLEMELER, siparisId));
  const mevcutYardimcilar = snap.exists() ? (snap.data().yardimcilar || []) : [];
  if (!mevcutYardimcilar.includes(yardimci)) {
    mevcutYardimcilar.push(yardimci);
  }
  return paletlemeKaydet2(siparisId, { yardimcilar: mevcutYardimcilar });
}

/* ============================================================================
   STOK DÜŞME / GERİ EKLEME
   Toplayıcı "toplandı" işaretlediğinde stoktan düşer.
   İşareti kaldırırsa geri eklenir.
   ============================================================================ */
// ============================================================================
// STOK GÖZETLEME (gözaltı/rezerv sistemi)
// Köprü script miktar alanını her 600s'de Mikro'dan üzerine yazar.
// Bu yüzden miktar alanına dokunmuyoruz — ayrı "gozaltiMiktar" alanı kullanıyoruz.
// Köprü bu alanı yazmadığı için kalıcı kalır.
// Ekranda gösterilen: miktar - gozaltiMiktar
// ============================================================================
export async function stokDusur(stokKodu, miktar, satir = null) {
  if (!stokKodu || !miktar) return;
  gozMiktarDegistir(stokKodu, -Number(miktar), satir); // toplama gözünden düş (takip ediliyorsa; ADA ayrı göz)
  try {
    const ref = doc(db, "stoklar", stokKodu);
    await updateDoc(ref, { gozaltiMiktar: increment(Number(miktar)) });
  } catch (e) {
    // Belge yoksa oluştur
    try {
      await setDoc(doc(db, "stoklar", stokKodu), { gozaltiMiktar: Number(miktar) }, { merge: true });
    } catch (e2) { console.warn("Stok gözaltı başarısız:", stokKodu, e2.message); }
  }
}

export async function stokGeriEkle(stokKodu, miktar, satir = null) {
  if (!stokKodu || !miktar) return;
  gozMiktarDegistir(stokKodu, Number(miktar), satir); // toplama gözüne geri koy (takip ediliyorsa; ADA ayrı göz)
  try {
    await updateDoc(doc(db, "stoklar", stokKodu), {
      gozaltiMiktar: increment(-Number(miktar))
    });
  } catch (e) {
    console.warn("Stok gözaltı geri alma başarısız:", stokKodu, e.message);
  }
}

/* Ürün satırını (toplandı / eksik / miktar) günceller ve toplama gözü + gözaltı farkını
   SUNUCUDAKİ önceki duruma göre BİR KEZ uygular. Böylece:
   - aynı ürünü iki cihaz (iki toplayıcı, toplayıcı + kontrolcü, eksikler sayfası) işaretlese de göz iki kez düşmez,
   - ekranın eski önbelleği yüzünden yanlış miktar düşülmez,
   - eksikler sayfasında değişen "gerçek miktar" (gercekMiktar) her yerde aynı hesaplanır. */
const _etkinMiktar = (u) => (u && u.gercekMiktar !== undefined && u.gercekMiktar !== null ? Number(u.gercekMiktar) || 0 : Number(u?.miktar) || 0);
export const KONTROL_KILIDI = "Bu ürün kontrol edildi; değiştirmek için kontrolcüye bildirin.";
export async function urunToplamaGuncelle(siparisId, urunId, patch, { kontrolKilidi = false } = {}) {
  const ref = doc(db, SIPARISLER, siparisId, "urunler", urunId);
  const sonuc = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Ürün bulunamadı (silinmiş olabilir).");
    const once = snap.data();
    // Paralel kontrol: kontrol edilmiş ürünün toplama bilgisi (toplandı / eksik / miktar) toplayıcıdan değişmez
    const degisti = (k) => k in patch && (k === "toplandi" || k === "eksik"
      ? !!patch[k] !== !!once[k]
      : Number(patch[k]) !== Number(once[k]));
    if (kontrolKilidi && once.kontrol && ["toplandi", "eksik", "miktar", "gercekMiktar"].some(degisti)) {
      throw new Error(KONTROL_KILIDI);
    }
    const sonra = { ...once, ...patch };
    tx.update(ref, { ...patch, guncellemeTarihi: serverTimestamp() });
    const dusulen = (u) => (u.toplandi ? _etkinMiktar(u) : 0);
    return { kod: String(sonra.kod || once.kod || "").trim(), fark: _yuvarla(dusulen(sonra) - dusulen(once)), satir: sonra };
  });
  if (sonuc.kod && sonuc.fark > 0) await stokDusur(sonuc.kod, sonuc.fark, sonuc.satir);
  else if (sonuc.kod && sonuc.fark < 0) await stokGeriEkle(sonuc.kod, -sonuc.fark, sonuc.satir);
  return sonuc;
}

/* Kontrol işareti. toplanmisOlmali (paralel kontrol, toplama sürerken): ürün SUNUCUDA toplandı
   değilse işaretlenmez — ekran eski olsa bile toplanmamış ürün kontrol edilmiş sayılmaz. */
export async function urunKontrolIsaretle(siparisId, urunId, patch, { toplanmisOlmali = false } = {}) {
  const ref = doc(db, SIPARISLER, siparisId, "urunler", urunId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Ürün bulunamadı (silinmiş olabilir).");
    const u = snap.data();
    if (patch.kontrol === true && toplanmisOlmali && !(u.toplandi && !u.eksik)) {
      throw new Error("Bu ürün henüz toplanmadı; toplayıcı toplayınca kontrol edebilirsiniz.");
    }
    tx.update(ref, { ...patch, guncellemeTarihi: serverTimestamp() });
    return u;
  });
}

/* Admin: siparişte paralel kontrolü aç / kapat (toplama sürerken kontrol başlayabilsin). */
export function paralelKontrolAyarla(siparisId, acik, kim) {
  return updateDoc(doc(db, SIPARISLER, siparisId), {
    paralelKontrol: !!acik,
    paralelKontrolDegistiren: kim || "",
    paralelKontrolTarihi: serverTimestamp()
  });
}

/* Ürünü siparişten siler; toplanmışsa gözden düşülen miktar geri eklenir. */
export async function urunSilGozDuzelt(siparisId, urunId) {
  const ref = doc(db, SIPARISLER, siparisId, "urunler", urunId);
  const once = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return null;
    const veri = snap.data();
    tx.delete(ref);
    return veri;
  });
  if (once && once.toplandi && once.kod) await stokGeriEkle(String(once.kod).trim(), _etkinMiktar(once), once);
  return once;
}

// Sisteme aktarıldıktan sonra gözaltıyı sıfırla
export async function stokGozaltiSifirla(stokKodlari) {
  if (!stokKodlari?.length) return;
  const batch = writeBatch(db);
  stokKodlari.forEach((kod) => {
    if (kod) batch.update(doc(db, "stoklar", kod), { gozaltiMiktar: 0 });
  });
  await batch.commit();
}

/* ============================================================================
   FABRİKA — Stok Girişleri
   ============================================================================ */
const STOK_GIRISLER = "stokGirisleri";

export function stokGirisiKaydet(veri) {
  return addDoc(collection(db, STOK_GIRISLER), { ...veri, tarih: serverTimestamp() });
}

export async function stokGirisleriGetir(limit = 100) {
  const snap = await getDocs(query(collection(db, STOK_GIRISLER), orderBy("tarih", "desc")));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/* ============================================================================
   RAF - ÜRÜN ARAMA (eksikler için)
   ============================================================================ */
export async function raflaraGoreUrunBul(stokKodu, ad) {
  // collectionGroup ile tek sorguda tüm kalemler — N+1 yerine 1 okuma
  const kalemSnap = await getDocs(collectionGroup(db, "kalemler"));
  const sonuclar = [];
  for (const kalemDoc of kalemSnap.docs) {
    const k = kalemDoc.data();
    const eslesme = (stokKodu && k.stokKodu && k.stokKodu === stokKodu) ||
                    (ad && k.ad && k.ad.toLowerCase() === (ad || "").toLowerCase());
    if (eslesme && (k.miktar > 0 || k.palet > 0)) {
      // Raf adını parent path'ten çıkar: raflar/{rafId}/kalemler/{kalemId}
      const rafId = kalemDoc.ref.parent.parent?.id || "";
      // Raf adını önbellekten al (fazladan sorgu yapmamak için)
      sonuclar.push({
        rafId, rafAdi: k._rafAdi || rafId,
        kat: k.kat, bolme: k.bolme, miktar: k.miktar,
        palet: k.palet, birim: k.birim, skt: k.skt,
        girisTarihi: k.girisTarihi, cari: k.cari
      });
    }
  }
  // Raf adlarını tek seferde çek (sadece bulunan raflar için)
  const rafIdler = [...new Set(sonuclar.map(s => s.rafId).filter(Boolean))];
  if (rafIdler.length) {
    const raflar = await Promise.all(rafIdler.map(id => getDoc(doc(db, "raflar", id))));
    const rafMap = new Map(raflar.filter(d => d.exists()).map(d => [d.id, d.data().ad]));
    sonuclar.forEach(s => { if (s.rafId) s.rafAdi = rafMap.get(s.rafId) || s.rafId; });
  }
  // FEFO sırala
  sonuclar.sort((a, b) => {
    const sktA = a.skt || "9999";
    const sktB = b.skt || "9999";
    if (sktA !== sktB) return sktA.localeCompare(sktB);
    return (a.girisTarihi || "").localeCompare(b.girisTarihi || "");
  });
  return sonuclar;
}

/* ============================================================================
   TOPLAMA ALANLARI
   ============================================================================ */
const ALANLAR = "alanlar";

export function alanlariDinle(callback) {
  return onSnapshot(query(collection(db, ALANLAR), orderBy("ad")), (snap) => {
    callback(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, err => console.error(err));
}

export function alanOlustur(veri) {
  return addDoc(collection(db, ALANLAR), { ...veri, olusturulmaTarihi: serverTimestamp() });
}

export function alanSil(id) {
  return deleteDoc(doc(db, ALANLAR, id));
}

export function siparisAlanAta(siparisId, alanId, alanAdi) {
  return updateDoc(doc(db, SIPARISLER, siparisId), { alanId, alanAdi });
}

/* ============================================================================
   AKTİF KULLANICI TAKİBİ
   ============================================================================ */
export function kullaniciAktifGuncelle(uid, ekBilgi = {}) {
  return updateDoc(doc(db, "kullanicilar", uid), {
    sonAktif: serverTimestamp(),
    ...ekBilgi
  }).catch(() => {});
}

export async function aktifKullanicilariGetir() {
  const sinir = new Date(Date.now() - 10 * 60 * 1000); // 10 dk
  const snap = await getDocs(collection(db, "kullanicilar"));
  return snap.docs.map(d => ({ uid: d.id, ...d.data() }))
    .filter(u => u.sonAktif?.toDate?.() > sinir || u.sonAktif > sinir.toISOString());
}

/* ============================================================================
   GÜNLÜK ÖZET
   ============================================================================ */
export async function gunlukOzetGetir() {
  const bugunBaslangic = new Date();
  bugunBaslangic.setHours(0, 0, 0, 0);

  const snap = await getDocs(query(
    collection(db, SIPARISLER),
    where("olusturulmaTarihi", ">=", bugunBaslangic)
  ));

  const siparisler = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  const tamamlanan = siparisler.filter(s => ["tamamlandi", "sevk_edildi", "teslim_edildi"].includes(s.durum));
  const bekleyen = siparisler.filter(s => ["toplaniyor", "toplandi", "kontrol_ediliyor"].includes(s.durum));

  const toplamKg = tamamlanan.reduce((t, s) => t + (Number(s.toplamKg) || 0), 0);
  const toplamEksik = siparisler.reduce((t, s) => t + (Number(s.eksikUrun) || 0), 0);

  return {
    toplamSiparis: siparisler.length,
    tamamlanan: tamamlanan.length,
    bekleyen: bekleyen.length,
    toplamKg,
    toplamEksik,
    tarih: bugunBaslangic.toLocaleDateString("tr-TR")
  };
}

export async function siparisiSil(siparisId) {
  // Önce alt koleksiyon ürünlerini sil
  const urunSnap = await getDocs(collection(db, SIPARISLER, siparisId, "urunler"));
  const batch = writeBatch(db);
  urunSnap.docs.forEach(d => batch.delete(d.ref));
  batch.delete(doc(db, SIPARISLER, siparisId));
  return batch.commit();
}

export function siparisiGeriGonder(siparisId) {
  return updateDoc(doc(db, SIPARISLER, siparisId), {
    durum: "beklemede",
    geriGonderildi: true,
    geriGondermeTarihi: serverTimestamp()
  });
}

/* Belirli stok kodlarının bilgisini çek — tüm stok yerine */
export async function stokKodlariGetir(kodlar) {
  if (!kodlar || !kodlar.length) return new Map();
  const map = new Map();
  // Firestore'da `in` operatörü max 30 eleman — parçalara böl
  const parcalar = [];
  for (let i = 0; i < kodlar.length; i += 30) parcalar.push(kodlar.slice(i, i + 30));
  for (const parca of parcalar) {
    const snap = await getDocs(query(collection(db, "stoklar"), where("__name__", "in", parca.map(k => k))));
    snap.docs.forEach(d => map.set(d.id, { kod: d.id, ...d.data() }));
  }
  return map;
}

/* ============================================================================
   TOPLAMA GÖZLERİ (ikmal takibi)
   toplamaGozleri/{stokKodu} -> {
     kod, ad, reyon, birim,
     miktar,            // gözde şu an duran miktar
     uyariSeviyesi,     // bu miktara veya altına inince depocuya uyarı
     ikmalGerekli,      // miktar <= uyariSeviyesi ise true (depocu ekranı bunu dinler)
     ikmalBaslangic,    // uyarının başladığı an
     sonIkmal: { miktar, yapan, tarih }
   }
   gozHareketleri/{otoId} -> { kod, ad, tip: "ikmal"|"sayim"|"tanim"|"silindi", miktar, onceki, sonra, yapan, not, tarih }

   - Toplayıcı "toplandı" deyince gözden düşer, işareti kaldırırsa geri eklenir
     (stokDusur / stokGeriEkle içinden çağrılır).
   - Sadece depocunun tanımladığı ürünler takip edilir; tanımsız ürün için hiçbir şey yapılmaz.
   ============================================================================ */
const TOPLAMA_GOZLERI = "toplamaGozleri";
const GOZ_HAREKETLERI = "gozHareketleri";

/* Kısıtlı reyonların (ADA) gözü ayrıdır: aynı stok kodu normal reyonda da olsa
   ADA'daki göz "KOD@ADA" kimliğiyle ayrı tutulur, toplanınca sadece o göz düşer.
   Normal reyon gözleri eskisi gibi stok koduyla tutulur. */
export const KISITLI_GOZ_REYONLARI = ["ADA"];
function _kisitliReyon(reyon) {
  const n = String(reyon || "").trim().toLocaleUpperCase("tr");
  return KISITLI_GOZ_REYONLARI.find((r) => n === r || n.startsWith(r + "-") || n.startsWith(r + " ")) || "";
}
/** Göz belgesinin kimliği. reyonVeyaSatir: reyon metni ya da sipariş satırı ({ozelReyon, reyon}). */
export function gozId(stokKodu, reyonVeyaSatir) {
  const kod = String(stokKodu || "").trim();
  const r = typeof reyonVeyaSatir === "object" && reyonVeyaSatir
    ? (reyonVeyaSatir.ozelReyon || _kisitliReyon(reyonVeyaSatir.reyon))
    : _kisitliReyon(reyonVeyaSatir);
  return r ? `${kod}@${r}` : kod;
}

const _yuvarla = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const _gozIkmalGerekli = (miktar, seviye) => (Number(seviye) || 0) > 0 && _yuvarla(miktar) <= Number(seviye);

/** Gözdeki miktarı fark kadar değiştirir. Takip edilmeyen ürün için null döner. */
export async function gozMiktarDegistir(stokKodu, fark, satir = null) {
  if (!stokKodu || !Number(fark)) return null;
  const ref = doc(db, TOPLAMA_GOZLERI, gozId(stokKodu, satir));
  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return null;
      const g = snap.data();
      const onceki = _yuvarla(g.miktar);
      const yeni = _yuvarla(onceki + Number(fark));
      const ikmalGerekli = _gozIkmalGerekli(yeni, g.uyariSeviyesi);
      const patch = { miktar: yeni, ikmalGerekli, guncellemeTarihi: serverTimestamp() };
      if (ikmalGerekli && !g.ikmalGerekli) patch.ikmalBaslangic = serverTimestamp();
      tx.update(ref, patch);
      return { onceki, yeni, ikmalGerekli };
    });
  } catch (e) {
    console.warn("Toplama gözü güncellenemedi:", stokKodu, e.code, e.message);
    try { toast(`Toplama gözü güncellenemedi (${stokKodu}): ${e.code || e.message}`, "error", 8000); } catch (_) {}
    return null;
  }
}

/** Depocu gözü doldurdu: koyduğu miktar eklenir, kimin koyduğu kaydedilir. */
export async function gozIkmalYap(stokKodu, eklenen, yapan, not = "", kaynak = { tip: "direkt" }) {
  const miktar = _yuvarla(eklenen);
  if (!stokKodu || miktar <= 0) throw new Error("Koyulan miktar 0'dan büyük olmalı.");
  const ref = doc(db, TOPLAMA_GOZLERI, String(stokKodu));
  const sonuc = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Bu ürün için toplama gözü tanımlı değil.");
    const g = snap.data();
    const onceki = _yuvarla(g.miktar);
    const yeni = _yuvarla(onceki + miktar);
    const ikmalGerekli = _gozIkmalGerekli(yeni, g.uyariSeviyesi);
    tx.update(ref, {
      miktar: yeni,
      ikmalGerekli,
      ...(ikmalGerekli ? {} : { ikmalBaslangic: null }),
      sonIkmal: { miktar, yapan, tarih: serverTimestamp(), kaynak: kaynak.tip, rafAd: kaynak.rafAd || "" },
      guncellemeTarihi: serverTimestamp()
    });
    return { onceki, yeni, ikmalGerekli, ad: g.ad || "" };
  });
  await addDoc(collection(db, GOZ_HAREKETLERI), {
    kod: String(stokKodu), ad: sonuc.ad, tip: "ikmal",
    miktar, onceki: sonuc.onceki, sonra: sonuc.yeni, yapan, not,
    kaynak: kaynak.tip, rafAd: kaynak.rafAd || "", tarih: serverTimestamp()
  });
  return sonuc;
}

/** Göz tanımla / düzenle. veri: { ad, reyon, birim, miktar, uyariSeviyesi } */
export async function gozKaydet(stokKodu, veri, yapan, tip = "tanim", mevcutId = null) {
  const kod = String(stokKodu || "").trim();
  if (!kod) throw new Error("Stok kodu zorunlu.");
  if (kod.includes("/")) throw new Error("Stok kodunda '/' olamaz.");
  const ref = doc(db, TOPLAMA_GOZLERI, mevcutId || gozId(kod, veri.reyon));
  const eski = await getDoc(ref);
  const onceki = eski.exists() ? _yuvarla(eski.data().miktar) : 0;
  const miktar = _yuvarla(veri.miktar);
  const uyariSeviyesi = _yuvarla(veri.uyariSeviyesi);
  const ikmalGerekli = _gozIkmalGerekli(miktar, uyariSeviyesi);
  await setDoc(ref, {
    kod, ad: veri.ad || "", reyon: veri.reyon || "", birim: veri.birim || "",
    miktar, uyariSeviyesi, ikmalGerekli,
    ...(ikmalGerekli && !(eski.exists() && eski.data().ikmalGerekli) ? { ikmalBaslangic: serverTimestamp() } : {}),
    ...(ikmalGerekli ? {} : { ikmalBaslangic: null }),
    guncellemeTarihi: serverTimestamp()
  }, { merge: true });
  if (!eski.exists() || onceki !== miktar) {
    await addDoc(collection(db, GOZ_HAREKETLERI), {
      kod, ad: veri.ad || "", tip: eski.exists() ? tip : "tanim",
      miktar: _yuvarla(miktar - onceki), onceki, sonra: miktar, yapan, not: veri.not || "", tarih: serverTimestamp()
    });
  }
  return { ikmalGerekli };
}

/** Excel'den toplu göz tanımı. satirlar: [{ kod, ad, reyon, birim, miktar, uyariSeviyesi }] */
export async function gozleriTopluKaydet(satirlar, yapan) {
  let yazilan = 0;
  for (let i = 0; i < satirlar.length; i += 400) {
    const batch = writeBatch(db);
    satirlar.slice(i, i + 400).forEach((s) => {
      const kod = String(s.kod || "").trim();
      if (!kod || kod.includes("/")) return;
      const miktar = _yuvarla(s.miktar);
      const uyariSeviyesi = _yuvarla(s.uyariSeviyesi);
      const ikmalGerekli = _gozIkmalGerekli(miktar, uyariSeviyesi);
      batch.set(doc(db, TOPLAMA_GOZLERI, gozId(kod, s.reyon)), {
        kod, ad: s.ad || "", reyon: s.reyon || "", birim: s.birim || "",
        miktar, uyariSeviyesi, ikmalGerekli,
        ikmalBaslangic: ikmalGerekli ? serverTimestamp() : null,
        guncellemeTarihi: serverTimestamp()
      }, { merge: true });
      yazilan++;
    });
    await batch.commit();
  }
  await addDoc(collection(db, GOZ_HAREKETLERI), {
    kod: "", ad: `${yazilan} göz Excel'den yüklendi`, tip: "tanim",
    miktar: 0, onceki: 0, sonra: 0, yapan, not: "Toplu yükleme", tarih: serverTimestamp()
  });
  return yazilan;
}

export async function gozSil(stokKodu, yapan) {
  const ref = doc(db, TOPLAMA_GOZLERI, String(stokKodu));
  const snap = await getDoc(ref);
  await deleteDoc(ref);
  if (snap.exists()) {
    const g = snap.data();
    await addDoc(collection(db, GOZ_HAREKETLERI), {
      kod: String(stokKodu), ad: g.ad || "", tip: "silindi",
      miktar: 0, onceki: _yuvarla(g.miktar), sonra: 0, yapan, not: "", tarih: serverTimestamp()
    });
  }
}

/** Sadece doldurulması gereken gözleri canlı dinler (kota dostu: az belge). */
export function ikmalBekleyenleriDinle(callback) {
  const q = query(collection(db, TOPLAMA_GOZLERI), where("ikmalGerekli", "==", true));
  return onSnapshot(q, (snap) => {
    const liste = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const yeniGelenler = snap.docChanges()
      .filter((c) => c.type === "added" && !c.doc.metadata.hasPendingWrites)
      .map((c) => ({ id: c.doc.id, ...c.doc.data() }));
    callback(liste, yeniGelenler);
  }, (err) => console.error("ikmalBekleyenleriDinle:", err));
}

/** Tüm tanımlı gözleri canlı dinler (sadece "Tüm Gözler" sekmesi açıkken kullanılır). */
export function tumGozleriDinle(callback) {
  return onSnapshot(collection(db, TOPLAMA_GOZLERI), (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("tumGozleriDinle:", err));
}

/** Tüm tanımlı gözler — tek seferlik okuma (sürekli dinlemez). */
export async function tumGozleriGetir() {
  const snap = await getDocs(collection(db, TOPLAMA_GOZLERI));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function gozHareketleriniGetir(adet = 50) {
  const snap = await getDocs(query(collection(db, GOZ_HAREKETLERI), orderBy("tarih", "desc"), fsLimit(adet)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** Bir ürünün raflardaki kalemleri (SKT'si yakın olan önce).
 *  Her rafın kalemlerine ayrı ayrı bakar: mevcut kurallarla çalışır, ek indeks istemez.
 *  Okuma: raf sayısı kadar + bulunan kalemler (raf başına en az 1). */
export async function rafKalemleriniBul(stokKodu) {
  if (!stokKodu) return [];
  const kod = String(stokKodu);
  const raflarSnap = await getDocs(collection(db, RAFLAR));
  const sonuclar = await Promise.all(raflarSnap.docs.map(async (raf) => {
    const snap = await getDocs(query(collection(db, RAFLAR, raf.id, "kalemler"), where("stokKodu", "==", kod)));
    return snap.docs.map((d) => ({ id: d.id, rafId: raf.id, rafAd: raf.data().ad || raf.id, ...d.data() }));
  }));
  const kalemler = sonuclar.flat()
    .filter((k) => (Number(k.miktar) || 0) > 0 || (Number(k.palet) || 0) > 0);
  kalemler.sort((a, b) => (a.skt || "9999").localeCompare(b.skt || "9999") || (a.girisTarihi || "").localeCompare(b.girisTarihi || ""));
  return kalemler;
}


/* ============================================================================
   MERKEZ → FABRİKA SİPARİŞLERİ
   fabrikaSiparisleri/{id} -> {
     no, durum: "bekliyor" | "hazirlaniyor" | "gonderildi" | "teslim_alindi" | "iptal",
     olusturanAd, olusturmaTarihi, termin ("YYYY-AA-GG"), not,
     kalemler: [{ katalogId, kod, ad, birim, miktar, gonderilen, gelen }],
     gonderenAd, gonderimTarihi, gonderimNotu,
     teslimAlanAd, teslimTarihi, teslimNotu,
     ozet: { tamam, eksik, fazla }
   }
   Kalemler tek belgede durur: bir siparişi açmak = 1 okuma.
   ============================================================================ */
const FABRIKA_SIPARISLERI = "fabrikaSiparisleri";

export async function fabrikaSiparisiOlustur({ kalemler, termin, not, olusturanAd }) {
  const gecerli = (kalemler || []).filter((k) => (Number(k.miktar) || 0) > 0);
  if (!gecerli.length) throw new Error("En az bir ürün ekleyin.");
  const no = "FS-" + new Date().toISOString().slice(2, 10).replace(/-/g, "") + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
  const ref = await addDoc(collection(db, FABRIKA_SIPARISLERI), {
    no, durum: "bekliyor",
    olusturanAd: olusturanAd || "", olusturmaTarihi: serverTimestamp(),
    termin: termin || "", not: not || "",
    kalemler: gecerli.map((k) => ({
      katalogId: k.katalogId || "", kod: k.kod || "", ad: k.ad || "", birim: k.birim || "",
      miktar: Number(k.miktar) || 0, gonderilen: null, gelen: null
    })),
    guncellemeTarihi: serverTimestamp()
  });
  return { id: ref.id, no };
}

/** Son 90 günün fabrika siparişlerini canlı dinler (admin ve fabrika ekranı). */
export function fabrikaSiparisleriniDinle(callback) {
  const sinir = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const q = query(collection(db, FABRIKA_SIPARISLERI), where("olusturmaTarihi", ">=", sinir), orderBy("olusturmaTarihi", "desc"));
  return onSnapshot(q, (snap) => {
    callback(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }, (err) => console.error("fabrikaSiparisleriniDinle:", err));
}

/** Fabrika: hazırlanan/gönderilen miktarları kaydeder. gonder=true ise "gonderildi" olur. */
export async function fabrikaSiparisiHazirla(id, { gonderilenler, gonderenAd, not, gonder, ekKalemler = [], silinecekler = [] }) {
  const ref = doc(db, FABRIKA_SIPARISLERI, id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Sipariş bulunamadı.");
    const s = snap.data();
    if (["teslim_alindi", "iptal"].includes(s.durum)) throw new Error("Bu sipariş kapanmış, değiştirilemez.");
    if (s.durum === "gonderildi" && !gonder) throw new Error("Sipariş zaten gönderildi.");
    const md = s.mikroAktarim && s.mikroAktarim.durum;
    if (["tamam", "isleniyor"].includes(md)) throw new Error(`Bu sevk Mikro'ya nakliye olarak yazıldı (${s.mikroAktarim.evrak || ""}); değiştirilemez. Merkeze bildirin.`);
    const sil = new Set(silinecekler);
    const kalemler = s.kalemler.map((k, i) => ({
      ...k, gonderilen: gonderilenler[i] === undefined || gonderilenler[i] === null ? k.gonderilen : Number(gonderilenler[i]) || 0
    }))
      // Sadece fabrikanın sonradan eklediği kalemler silinebilir; merkezin istedikleri kalır.
      .filter((k, i) => !(sil.has(i) && k.fabrikaEkledi))
      .concat((ekKalemler || []).filter((k) => k && k.ad).map((k) => ({
        kod: k.kod || "", ad: k.ad, birim: k.birim || "", miktar: 0,
        gonderilen: Number(k.gonderilen) || 0, fabrikaEkledi: true
      })));
    tx.update(ref, {
      kalemler,
      durum: gonder ? "gonderildi" : "hazirlaniyor",
      gonderenAd: gonderenAd || "",
      gonderimNotu: not || "",
      ...(gonder ? { gonderimTarihi: serverTimestamp() } : {}),
      // Gönderilince Mikro'ya fabrika(102) -> yolda(100) -> merkez(99) nakliye fişi yazılır (sunucu işçisi)
      ...(gonder ? { mikroAktarim: { durum: "bekliyor", istekTarihi: serverTimestamp(), isteyen: gonderenAd || "" } } : {}),
      guncellemeTarihi: serverTimestamp()
    });
    return { durum: gonder ? "gonderildi" : "hazirlaniyor" };
  });
}

/** Merkez (admin): gelen miktarları girer, sipariş kapanır. Fark özeti hesaplanır. */
export async function fabrikaSiparisiTeslimAl(id, { gelenler, teslimAlanAd, not }) {
  const ref = doc(db, FABRIKA_SIPARISLERI, id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Sipariş bulunamadı.");
    const s = snap.data();
    if (s.durum === "teslim_alindi") throw new Error("Bu sipariş zaten teslim alınmış.");
    if (s.durum === "iptal") throw new Error("İptal edilmiş sipariş teslim alınamaz.");
    const ozet = { tamam: 0, eksik: 0, fazla: 0 };
    const kalemler = s.kalemler.map((k, i) => {
      const gelen = Number(gelenler[i]) || 0;
      if (gelen === Number(k.miktar)) ozet.tamam++;
      else if (gelen < Number(k.miktar)) ozet.eksik++;
      else ozet.fazla++;
      return { ...k, gelen };
    });
    // Nakliye fişi yazıldıysa Mikro'da teslim alındı yapılsın (yazılmadıysa sunucu yazınca kendisi onaylar)
    const mikroOnay = s.mikroAktarim && s.mikroAktarim.durum === "tamam"
      ? { mikroOnay: { durum: "bekliyor", istekTarihi: serverTimestamp(), isteyen: teslimAlanAd || "" } } : {};
    tx.update(ref, {
      ...mikroOnay,
      kalemler, ozet, durum: "teslim_alindi",
      teslimAlanAd: teslimAlanAd || "", teslimNotu: not || "",
      teslimTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp()
    });
    return ozet;
  });
}

export function fabrikaSiparisiIptal(id, iptalEdenAd) {
  return updateDoc(doc(db, FABRIKA_SIPARISLERI, id), {
    durum: "iptal", iptalEdenAd: iptalEdenAd || "", iptalTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp()
  });
}


/** Tüm raf kalemlerini bir kez okuyup ürün koduna (ve adına) göre harita döner.
 *  Eksikler sayfası her ürün için ayrı ayrı okumak yerine bunu bir kez çağırır.
 *  Okuma: raf sayısı + toplam kalem sayısı. */
export async function rafKalemHaritasiGetir() {
  const raflarSnap = await getDocs(collection(db, RAFLAR));
  const listeler = await Promise.all(raflarSnap.docs.map(async (raf) => {
    const snap = await getDocs(collection(db, RAFLAR, raf.id, "kalemler"));
    return snap.docs.map((d) => ({ id: d.id, rafId: raf.id, rafAdi: raf.data().ad || raf.id, ...d.data() }));
  }));
  const harita = new Map();
  const ekle = (anahtar, k) => { if (!anahtar) return; if (!harita.has(anahtar)) harita.set(anahtar, []); harita.get(anahtar).push(k); };
  listeler.flat()
    .filter((k) => !k.iade)   // iadeye ayrılmış ürün toplama/eksik için önerilmez
    .filter((k) => (Number(k.miktar) || 0) > 0 || (Number(k.palet) || 0) > 0)
    .forEach((k) => {
      ekle(k.stokKodu ? "kod:" + String(k.stokKodu).trim() : "", k);
      ekle(k.ad ? "ad:" + String(k.ad).trim().toLocaleLowerCase("tr") : "", k);
    });
  harita.forEach((liste) => liste.sort((a, b) =>
    (a.skt || "9999").localeCompare(b.skt || "9999") || (a.girisTarihi || "").localeCompare(b.girisTarihi || "")));
  return harita;
}

/* ============================================================================
   ŞUBE TRANSFERLERİ ve MERKEZE İADE  (transferler)
   tip: "sube" (şube -> şube) | "iade" (şube -> MERKEZ)
   durum: onay_bekliyor -> (admin) yolda | reddedildi -> (alıcı) teslim_alindi ; gönderen onaydan önce iptal edebilir
   Mikro: admin onaylayınca nakliye fişi (mikroAktarim), teslimde onay (mikroOnay) — sunucu: mikro_transfer.py
   ============================================================================ */
const TRANSFERLER = "transferler";
export const MERKEZ_UID = "MERKEZ";

export function transferOlustur({ tip, gonderen, alici, kalemler, not }) {
  const temiz = (kalemler || []).map((k) => ({
    kod: String(k.kod || "").trim(), ad: String(k.ad || "").trim(), birim: k.birim || "KG",
    miktar: Number(k.miktar) || 0
  })).filter((k) => k.miktar > 0 && (k.kod || k.ad));
  if (!temiz.length) throw new Error("En az bir ürün ve miktar girin.");
  if (temiz.some((k) => !k.kod)) throw new Error("Her ürünün stok kodu olmalı (Mikro'ya yazılabilmesi için).");
  return addDoc(collection(db, TRANSFERLER), {
    tip, durum: "onay_bekliyor",
    gonderenUid: gonderen.uid, gonderenAd: gonderen.ad,
    aliciUid: tip === "iade" ? MERKEZ_UID : alici.uid, aliciAd: tip === "iade" ? "MERKEZ" : alici.ad,
    kalemler: temiz, not: not || "", olusturan: gonderen.kullaniciAd || gonderen.ad,
    olusturmaTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp()
  });
}

/** Şube: gönderdiği + kendisine gelen transferler. uid=null ise (admin) son 60 gün hepsi. */
export function transferleriDinle(uid, callback) {
  const kol = collection(db, TRANSFERLER);
  const hata = (e) => console.error("transferler:", e);
  if (!uid) {
    const sinir = new Date(Date.now() - 60 * 864e5);
    return onSnapshot(query(kol, where("olusturmaTarihi", ">=", sinir)), (s) =>
      callback(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort(_yeniOnce)), hata);
  }
  let a = [], b = [];
  const ver = () => { const m = new Map(); [...a, ...b].forEach((x) => m.set(x.id, x)); callback([...m.values()].sort(_yeniOnce)); };
  const u1 = onSnapshot(query(kol, where("gonderenUid", "==", uid)), (s) => { a = s.docs.map((d) => ({ id: d.id, ...d.data() })); ver(); }, hata);
  const u2 = onSnapshot(query(kol, where("aliciUid", "==", uid)), (s) => { b = s.docs.map((d) => ({ id: d.id, ...d.data() })); ver(); }, hata);
  return () => { u1(); u2(); };
}
const _ms = (v) => v?.toMillis ? v.toMillis() : v ? new Date(v).getTime() : 0;
const _yeniOnce = (x, y) => _ms(y.olusturmaTarihi) - _ms(x.olusturmaTarihi);

export function transferOnayla(id, onaylayan) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, TRANSFERLER, id);
    const s = (await tx.get(ref)).data();
    if (!s || s.durum !== "onay_bekliyor") throw new Error("Bu transfer onay beklemiyor.");
    tx.update(ref, {
      durum: "yolda", onaylayan, onayTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp(),
      mikroAktarim: { durum: "bekliyor", istekTarihi: serverTimestamp(), isteyen: onaylayan }
    });
  });
}
export function transferReddet(id, redNotu, reddeden) {
  return updateDoc(doc(db, TRANSFERLER, id), { durum: "reddedildi", redNotu: redNotu || "", reddeden, guncellemeTarihi: serverTimestamp() });
}
export function transferIptal(id) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, TRANSFERLER, id);
    const s = (await tx.get(ref)).data();
    if (!s || s.durum !== "onay_bekliyor") throw new Error("Onaylanmış transfer iptal edilemez; merkeze bildirin.");
    tx.update(ref, { durum: "iptal", guncellemeTarihi: serverTimestamp() });
  });
}
/** gelenler: { index: gelenMiktar } */
export function transferTeslimAl(id, gelenler, teslimAlan) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, TRANSFERLER, id);
    const s = (await tx.get(ref)).data();
    if (!s || s.durum !== "yolda") throw new Error("Bu transfer teslim alınamaz (yolda değil).");
    const kalemler = (s.kalemler || []).map((k, i) => ({ ...k, gelen: gelenler[i] != null ? Number(gelenler[i]) || 0 : Number(k.miktar) || 0 }));
    const eksik = kalemler.filter((k) => k.gelen + 0.0005 < k.miktar).length;
    tx.update(ref, {
      kalemler, durum: "teslim_alindi", teslimAlan, teslimTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp(),
      teslimOzet: { eksik, tamam: kalemler.length - eksik },
      ...(s.mikroAktarim && s.mikroAktarim.durum === "tamam" ? { mikroOnay: { durum: "bekliyor", istekTarihi: serverTimestamp(), isteyen: teslimAlan } } : {})
    });
    return { eksik };
  });
}

/* ============================================================================
   ŞUBEYE FİRMADAN DİREKT GELEN MAL  (firmaTeslimleri)
   durum: onay_bekliyor -> (admin) onaylandi | reddedildi
   Admin onaylayınca Mikro'ya ALIŞ İRSALİYESİ (cari = firma, depo = şube) yazılır — sunucu: mikro_firma.py
   ============================================================================ */
const FIRMA_TESLIMLERI = "firmaTeslimleri";
const AYARLAR = "depomaxAyarlar";

export function direktFirmalariDinle(callback) {
  return onSnapshot(doc(db, AYARLAR, "direktFirmalar"), (s) => callback((s.exists() && s.data().liste) || []),
    (e) => { console.error("direktFirmalar:", e); callback([]); });
}
export function direktFirmalariKaydet(liste) {
  return setDoc(doc(db, AYARLAR, "direktFirmalar"), { liste, guncellemeTarihi: serverTimestamp() });
}

export function firmaTeslimiOlustur(veri) {
  const kalemler = (veri.kalemler || []).map((k) => ({
    kod: String(k.kod || "").trim(), ad: String(k.ad || "").trim(), birim: k.birim || "KG", miktar: Number(k.miktar) || 0
  })).filter((k) => k.miktar > 0 && (k.kod || k.ad));
  if (!kalemler.length) throw new Error("En az bir ürün ve miktar girin.");
  if (!veri.firmaKod) throw new Error("Firmayı seçin.");
  return addDoc(collection(db, FIRMA_TESLIMLERI), {
    ...veri, kalemler, durum: "onay_bekliyor",
    olusturmaTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp()
  });
}
export function firmaTeslimleriDinle(subeUid, callback) {
  const kol = collection(db, FIRMA_TESLIMLERI);
  const q = subeUid ? query(kol, where("subeUid", "==", subeUid))
    : query(kol, where("olusturmaTarihi", ">=", new Date(Date.now() - 60 * 864e5)));
  return onSnapshot(q, (s) => callback(s.docs.map((d) => ({ id: d.id, ...d.data() })).sort(_yeniOnce)),
    (e) => console.error("firmaTeslimleri:", e));
}
/** Admin: (düzeltilmiş) kalemlerle onaylar -> Mikro'ya alış irsaliyesi yazılır */
export function firmaTeslimiOnayla(id, kalemler, onaylayan) {
  return runTransaction(db, async (tx) => {
    const ref = doc(db, FIRMA_TESLIMLERI, id);
    const s = (await tx.get(ref)).data();
    if (!s || s.durum !== "onay_bekliyor") throw new Error("Bu teslim onay beklemiyor.");
    if ((kalemler || []).some((k) => !String(k.kod || "").trim())) throw new Error("Stok kodu olmayan satır var; kodunu girin ya da satırı silin.");
    tx.update(ref, {
      kalemler, durum: "onaylandi", onaylayan, onayTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp(),
      mikroIrsaliye: { durum: "bekliyor", istekTarihi: serverTimestamp(), isteyen: onaylayan }
    });
  });
}
export function firmaTeslimiReddet(id, redNotu, reddeden) {
  return updateDoc(doc(db, FIRMA_TESLIMLERI, id), { durum: "reddedildi", redNotu: redNotu || "", reddeden, guncellemeTarihi: serverTimestamp() });
}
export function firmaTeslimiSil(id) {
  return deleteDoc(doc(db, FIRMA_TESLIMLERI, id));
}
