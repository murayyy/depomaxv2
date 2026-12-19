// ============================================================================
// FABRİKA GÜNLÜK ÜRETİM (Drive'daki "Günlük Üretim Föyü"nün yerine)
//
// Mantık: stok tablosu elle doldurulmaz; OLAY girilir, stok hesaplanır.
//   giris      : dışarıdan gelen (çiğ, dökme, ambalaj, tuz…)          +
//   uretim     : çiğ (+ tuz) -> mamul (kavurma). Fire = girdi - çıktı.  çiğ/tuz/koli -, mamul +
//   paketleme  : dökme/mamul (kg) -> paket (adet)                       kaynak -, paket +
//   sevk       : merkeze / şubeye giden                                 -
//   duzeltme   : sayım farkı                                            +/-
//   acilis     : Depomax'ın ilk stoğu (eski föyün son günü)            +
// Gün başı = önceki günlerin toplamı, gün sonu = gün başı + günün olayları.
// Kapatılan gün kilitlenir (sadece admin yeniden açar).
//
// Firestore: fabrikaUrunleri, fabrikaHareketleri, fabrikaGunleri, fabrikaGecmis (eski föy)
// ============================================================================
import { auth, signOut, sayfaKorumasi, db } from "./firebase.js";
import {
  collection, doc, addDoc, setDoc, updateDoc, deleteDoc, onSnapshot, getDocs, query, where,
  serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { arayuzHazirla, toast, onayIste, kacisEt, sayiBicimle } from "./utils.js";

arayuzHazirla();
const $ = (id) => document.getElementById(id);
const K_URUN = "fabrikaUrunleri", K_HAREKET = "fabrikaHareketleri", K_GUN = "fabrikaGunleri", K_GECMIS = "fabrikaGecmis";

const TURLER = {
  cig: { ad: "Çiğ", birim: "kg" },
  mamul: { ad: "Mamul", birim: "kg" },
  dokme: { ad: "Dökme", birim: "kg" },
  paket: { ad: "Paketli ürün", birim: "kg" },
  ambalaj: { ad: "Ambalaj", birim: "adet" },
  yardimci: { ad: "Yardımcı", birim: "kg" }
};
const TIP_AD = { giris: "Giriş", uretim: "Üretim", paketleme: "Paketleme", sevk: "Sevk", duzeltme: "Sayım düzeltme", acilis: "Açılış stoğu" };
const TIP_ROZET = { giris: "badge-gray", uretim: "badge-amber", paketleme: "badge-blue", sevk: "badge-green", duzeltme: "badge-red", acilis: "badge-gray" };

let ben = null, admin = false;
let urunler = new Map(), hareketler = [], gunler = new Map(), gecmis = null;
let hazir = { u: false, h: false, g: false };

const bugun = () => new Date().toLocaleDateString("sv-SE");
const gunEkle = (g, n) => { const d = new Date(g + "T12:00:00"); d.setDate(d.getDate() + n); return d.toLocaleDateString("sv-SE"); };
const gunYaz = (g) => { if (!g) return ""; const [y, a, d] = g.split("-"); return `${d}.${a}.${y}`; };
const yuv = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const sayi = (v) => {
  if (typeof v === "number") return v;
  let s = String(v ?? "").trim().replace(/\s/g, "");
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");      // 1.250,5
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");                     // 1.250 / 12.500
  else s = s.replace(",", ".");
  const n = parseFloat(s); return isNaN(n) ? 0 : n;
};
const norm = (s) => String(s || "").replace(/^[→\->\s]+/, "").replace(/\s+/g, " ").trim().toLocaleLowerCase("tr");
const slug = (s) => norm(s).replace(/ç/g, "c").replace(/ğ/g, "g").replace(/ı/g, "i").replace(/ö/g, "o").replace(/ş/g, "s").replace(/ü/g, "u").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const birimOf = (u) => (u ? u.birim || TURLER[u.tur]?.birim || "kg" : "");
const kgKarsiligi = (u, m) => (birimOf(u) === "kg" ? m : u?.tur === "paket" ? m * (Number(u.gramaj) || 0) : 0);
const gs = (v) => (Math.abs(v) < 0.0005 ? '<span class="sifir">–</span>' : `<span class="${v < 0 ? "eksi" : ""}">${sayiBicimle(v)}</span>`);

/* ---------------- Başlat ---------------- */
let basladi = false;
sayfaKorumasi(["fabrika"], (k) => {
  if (basladi) return; basladi = true;
  ben = k; admin = k.rol === "admin";
  $("kullaniciAdi").textContent = k.ad || ""; $("rolEtiketi").textContent = k.rol;
  $("gun").value = bugun();
  const r = (ad) => (e) => { console.error(ad, e); toast(`${ad} okunamadı: ${e.code || e.message}`, "error", 8000); };
  onSnapshot(collection(db, K_URUN), (s) => { urunler = new Map(s.docs.map((d) => [d.id, { id: d.id, ...d.data() }])); hazir.u = true; ciz(); }, r("Ürünler"));
  onSnapshot(collection(db, K_HAREKET), (s) => { hareketler = s.docs.map((d) => ({ id: d.id, ...d.data() })); hazir.h = true; ciz(); }, r("İşlemler"));
  onSnapshot(collection(db, K_GUN), (s) => { gunler = new Map(s.docs.map((d) => [d.id, d.data()])); hazir.g = true; ciz(); }, r("Günler"));
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };

let sekme = "gun";
document.querySelectorAll("[data-sekme]").forEach((b) => b.onclick = () => {
  sekme = b.dataset.sekme;
  document.querySelectorAll("[data-sekme]").forEach((x) => x.classList.toggle("is-active", x === b));
  ["gun", "rapor", "urunler", "aktar"].forEach((s) => $("s_" + s).classList.toggle("u-hidden", s !== sekme));
  if ((sekme === "rapor" || sekme === "aktar") && !gecmis) gecmisYukle();
  ciz();
});
function ciz() {
  if (!(hazir.u && hazir.h && hazir.g)) return;
  if (sekme === "gun") gunCiz();
  else if (sekme === "rapor") raporCiz();
  else if (sekme === "urunler") urunleriCiz();
  else aktarCiz();
}
async function gecmisYukle() {
  try {
    const s = await getDocs(collection(db, K_GECMIS));
    gecmis = new Map(s.docs.map((d) => [d.id, d.data()]));
  } catch (e) { gecmis = new Map(); toast("Eski föy kayıtları okunamadı: " + (e.code || e.message), "error"); }
  ciz();
}

/* ---------------- Stok hesapları ---------------- */
function stokOnce(gun) {          // gün başı: gun'den ÖNCEKİ tüm olaylar
  const m = new Map();
  for (const h of hareketler) if (h.gun < gun) for (const s of h.satirlar || []) m.set(s.urunId, (m.get(s.urunId) || 0) + Number(s.miktar || 0));
  return m;
}
function stokSonu(gun, ek = []) {   // gün sonu (+ kaydedilmemiş ek satırlar)
  const m = new Map();
  for (const h of hareketler) if (h.gun <= gun) for (const s of h.satirlar || []) m.set(s.urunId, (m.get(s.urunId) || 0) + Number(s.miktar || 0));
  for (const s of ek) m.set(s.urunId, (m.get(s.urunId) || 0) + Number(s.miktar || 0));
  return m;
}
const gunKapali = (g) => !!gunler.get(g)?.kapali;
/* Üst kodu "aynı koddan" olan çeşit (ör. Güllü Lokum, stok 0069'da): ayrı stok tutmaz */
const stoksuzCesit = () => false;   // (eski deneme; kullanılmıyor)
/* Mamulün ambalaj malzemeleri: [{id, kg}] — "kg" = 1 adet kaç kg ürün için (koli 10 kg -> 10).
   Eski kartlarda tek koli alanı (koliId/koliKg) varsa o kullanılır. Kavrulunca hemen kolilenen
   ürünlerde (fıstık, kaju) hepsi üretimde kendiliğinden düşer. */
const ambalajlariOf = (m) => {
  const l = Array.isArray(m?.ambalajlar) && m.ambalajlar.length ? m.ambalajlar : (m?.koliId ? [{ id: m.koliId, kg: Number(m.koliKg) || 0 }] : []);
  return l.filter((a) => a.id && urunler.get(a.id));
};
const aktifUrunler = (turlar, cesitDahil = false) => [...urunler.values()].filter((u) => u.aktif !== false && (!turlar || turlar.includes(u.tur)) && (cesitDahil || !stoksuzCesit(u)))
  .sort((a, b) => (a.sira ?? 999) - (b.sira ?? 999) || a.ad.localeCompare(b.ad, "tr"));

/* Tablo sırası: her çiğ, altında mamulleri ve onların paketleri; sonra dökmeler + paketleri; tuz; ambalaj */
function siraliUrunler(cesitDahil = false) {
  const t = [...urunler.values()].sort((a, b) => (a.sira ?? 999) - (b.sira ?? 999) || a.ad.localeCompare(b.ad, "tr"));
  const paketleri = (id) => t.filter((p) => p.tur === "paket" && p.kaynakId === id && (cesitDahil || !stoksuzCesit(p)));
  const out = [], eklendi = new Set();
  const ekle = (u, seviye, grup) => { if (!u || eklendi.has(u.id)) return; eklendi.add(u.id); out.push({ u, seviye, grup }); };
  for (const c of t.filter((u) => u.tur === "cig")) {
    out.push({ baslik: c.ad.replace(/^Çiğ\s+/i, "") });
    ekle(c, 0);
    for (const m of t.filter((u) => u.tur === "mamul" && u.cigId === c.id)) { ekle(m, 1); paketleri(m.id).forEach((p) => ekle(p, 2)); }
  }
  const kalanMamul = t.filter((u) => u.tur === "mamul" && !eklendi.has(u.id));
  const dokmeler = t.filter((u) => u.tur === "dokme");
  if (kalanMamul.length || dokmeler.length) out.push({ baslik: "Dökme / paketleme" });
  for (const d of [...kalanMamul, ...dokmeler]) { ekle(d, 0); paketleri(d.id).forEach((p) => ekle(p, 1)); }
  // birden çok dökmeden paketlenen ürünler (ör. 0069 Lokum çeşitleri)
  t.filter((u) => u.tur === "paket" && !eklendi.has(u.id)).forEach((p) => ekle(p, 0));
  const kalan = t.filter((u) => !eklendi.has(u.id) && (cesitDahil || !stoksuzCesit(u)));
  if (kalan.length) out.push({ baslik: "Yardımcı ve ambalaj" });
  kalan.forEach((u) => ekle(u, 0));
  return out;
}

/* ---------------- GÜNLÜK ---------------- */
$("oncekiGun").onclick = () => { $("gun").value = gunEkle($("gun").value || bugun(), -1); ciz(); };
$("sonrakiGun").onclick = () => { $("gun").value = gunEkle($("gun").value || bugun(), 1); ciz(); };
$("bugunBtn").onclick = () => { $("gun").value = bugun(); ciz(); };
$("gun").onchange = ciz;

function gunCiz() {
  const gun = $("gun").value || bugun();
  const kapali = gunKapali(gun), g = gunler.get(gun);
  const acilis = hareketler.find((h) => h.tip === "acilis");
  $("gunDurum").innerHTML = kapali
    ? `<span class="kilit">🔒 Gün kapalı · ${kacisEt(g.kapatan || "")}</span>${admin ? ' <button class="btn btn-ghost btn-sm" id="gunAcBtn">Yeniden aç</button>' : ""}`
    : (acilis && gun < acilis.gun ? '<span class="badge badge-gray">Açılıştan önceki gün</span>' : '<span class="badge badge-amber">Açık</span>');
  $("gunKapatBtn").classList.toggle("u-hidden", kapali);
  document.querySelectorAll("[data-islem]").forEach((b) => { b.disabled = kapali || !urunler.size; });
  if ($("gunAcBtn")) $("gunAcBtn").onclick = gunuAc;

  if (!urunler.size) {
    $("stokGovde").innerHTML = `<tr><td colspan="9" style="padding:18px;">Ürün listesi boş. "Ürünler" sekmesinden varsayılan listeyi yükleyin.</td></tr>`;
    $("gunHareketleri").innerHTML = ""; $("gunOzet").innerHTML = ""; return;
  }

  const bas = stokOnce(gun);
  const gunH = hareketler.filter((h) => h.gun === gun).sort((a, b) => (a.olusturma?.toMillis?.() || 0) - (b.olusturma?.toMillis?.() || 0));
  const kol = new Map();   // urunId -> {giris, uretilen, kullanilan, sevk, duzeltme}
  const k = (id) => { if (!kol.has(id)) kol.set(id, { giris: 0, uretilen: 0, kullanilan: 0, sevk: 0, duzeltme: 0 }); return kol.get(id); };
  for (const h of gunH) for (const s of h.satirlar || []) {
    const m = Number(s.miktar) || 0, x = k(s.urunId);
    if (h.tip === "giris" || h.tip === "acilis") x.giris += m;
    else if (h.tip === "sevk") x.sevk -= m;
    else if (h.tip === "duzeltme") x.duzeltme += m;
    else if (m > 0) x.uretilen += m; else x.kullanilan -= m;
  }
  $("stokGovde").innerHTML = siraliUrunler().map((r) => {
    if (r.baslik) return `<tr class="grup-satir"><td colspan="9">${kacisEt(r.baslik)}</td></tr>`;
    const u = r.u, x = kol.get(u.id) || { giris: 0, uretilen: 0, kullanilan: 0, sevk: 0, duzeltme: 0 };
    const b = bas.get(u.id) || 0, son = yuv(b + x.giris + x.uretilen - x.kullanilan - x.sevk + x.duzeltme);
    if (u.aktif === false && !b && !son && !kol.has(u.id)) return "";
    return `<tr class="${r.seviye ? "alt-urun" : ""}"><td style="${r.seviye === 2 ? "padding-left:44px" : ""}">${r.seviye ? "→ " : ""}${u.tur === "cig" ? "<b>" + kacisEt(u.ad) + "</b>" : kacisEt(u.ad)}${u.aktif === false ? ' <span class="badge badge-gray" style="font-size:10px">pasif</span>' : ""}</td>
      <td class="sayi-h">${gs(b)}</td><td class="sayi-h">${gs(x.giris)}</td><td class="sayi-h">${gs(x.uretilen)}</td><td class="sayi-h">${gs(x.kullanilan)}</td>
      <td class="sayi-h">${gs(x.sevk)}</td><td class="sayi-h">${gs(x.duzeltme)}</td><td class="sayi-h"><b>${gs(son)}</b></td><td>${birimOf(u)}</td></tr>`;
  }).join("");

  // özet: günün kavurma ve firesi
  const ur = gunH.filter((h) => h.tip === "uretim");
  const girdi = ur.reduce((t, h) => t + (h.ozet?.kullanilan || 0) + (h.ozet?.tuz || 0), 0), cikan = ur.reduce((t, h) => t + (h.ozet?.cikan || 0), 0);
  const pk = gunH.filter((h) => h.tip === "paketleme").reduce((t, h) => t + (h.ozet?.paketKg || 0), 0);
  const pkAdet = gunH.filter((h) => h.tip === "paketleme").reduce((t, h) => t + (h.ozet?.adet || 0), 0);
  const sv = gunH.filter((h) => h.tip === "sevk").reduce((t, h) => t + (h.satirlar || []).reduce((a, s) => a - kgKarsiligi(urunler.get(s.urunId), Number(s.miktar) || 0), 0), 0);
  const fire = yuv(girdi - cikan);
  const eksiler = siraliUrunler().filter((r) => r.u && (stokSonu(gun).get(r.u.id) || 0) < -0.0005).length;
  $("gunOzet").innerHTML = `
    <div class="kutu"><div class="sayi">${sayiBicimle(cikan)} kg</div><div class="etiket">Kavrulan (çıkan mamul)</div></div>
    <div class="kutu"><div class="sayi">${sayiBicimle(fire)} kg</div><div class="etiket">Fire ${girdi ? "· %" + sayiBicimle(fire / girdi * 100) : ""}</div></div>
    <div class="kutu"><div class="sayi">${sayiBicimle(pk)} kg</div><div class="etiket">Paketlenen${pkAdet ? " · " + sayiBicimle(pkAdet) + " paket" : ""}</div></div>
    <div class="kutu"><div class="sayi">${sayiBicimle(sv)} kg</div><div class="etiket">Sevk edilen</div></div>
    ${eksiler ? `<div class="kutu" style="border-color:var(--color-red)"><div class="sayi eksi">${eksiler}</div><div class="etiket">Eksi stoklu ürün</div></div>` : ""}`;

  $("gunHareketleri").innerHTML = gunH.map((h) => hareketHtml(h, kapali)).join("") || '<div class="u-text-soft" style="font-size:13px;">Bu gün için işlem yok.</div>';
}

function hareketHtml(h, kapali) {
  const ad = (id) => kacisEt(urunler.get(id)?.ad || "(silinmiş ürün)");
  const b = (id) => birimOf(urunler.get(id));
  const satirlar = (h.satirlar || []);
  let detay = "";
  if (h.tip === "uretim") {
    const o = h.ozet || {};
    const ciktilar = satirlar.filter((s) => s.rol === "cikti").map((s) => `${ad(s.urunId)} <b>${sayiBicimle(s.miktar)}</b> kg`).join(", ");
    const koli = satirlar.filter((s) => s.rol === "ambalaj").map((s) => `${ad(s.urunId)} ${sayiBicimle(-s.miktar)} ad.`).join(", ");
    detay = `${ad(o.cigId)} <b>${sayiBicimle(o.kullanilan)}</b> kg${o.tuz ? ` + tuz ${sayiBicimle(o.tuz)} kg` : ""} → ${ciktilar}${koli ? ` · ${koli}` : ""}
      · <b>fire ${sayiBicimle(o.fire)} kg (%${sayiBicimle(o.firePct)})</b>`;
  } else if (h.tip === "paketleme") {
    const o = h.ozet || {};
    detay = o.toplu
      ? `<b>${ad(o.hedefId)}</b> ← ${(o.kaynaklar || []).map((x) => `${ad(x.urunId)} ${sayiBicimle(x.kg)} kg`).join(", ")} · giriş <b>${sayiBicimle(o.paketKg)}</b> kg${o.fark ? ` · fark ${sayiBicimle(o.fark)} kg` : ""}`
      : o.ayniKod
      ? `${ad(o.kaynakId)} <b>${sayiBicimle(o.paketKg)}</b> kg paketlendi${o.adet ? ` (${sayiBicimle(o.adet)} paket)` : ""}${o.cesitler?.length ? ": " + o.cesitler.map((c) => `${ad(c.urunId)} ${sayiBicimle(c.kg)} kg`).join(", ") : ""} · aynı kod`
      : `${ad(o.kaynakId)} <b>${sayiBicimle(o.kullanilan)}</b> kg → ` + satirlar.filter((s) => s.rol === "cikti").map((s) => `${ad(s.urunId)} <b>${sayiBicimle(s.miktar)} ${birimOf(urunler.get(s.urunId))}</b>${s.adet ? ` (${sayiBicimle(s.adet)} paket)` : ""}`).join(", ")
        + (o.fark ? ` · fark ${sayiBicimle(o.fark)} kg` : "");
    detay += satirlar.filter((s) => s.rol === "ambalaj").map((s) => ` · ${ad(s.urunId)} ${sayiBicimle(-s.miktar)} ad.`).join("");
  } else {
    detay = satirlar.map((s) => `${ad(s.urunId)} <b>${sayiBicimle(Math.abs(s.miktar))}</b> ${b(s.urunId)}${h.tip === "duzeltme" ? (s.miktar > 0 ? " fazla" : " eksik") : ""}`).join(", ");
  }
  const ek = [h.hedef ? "→ " + kacisEt(h.hedef) : "", h.tedarikci ? "Tedarikçi: " + kacisEt(h.tedarikci) : "", h.aciklama ? kacisEt(h.aciklama) : ""].filter(Boolean).join(" · ");
  const sil = !kapali && (h.tip !== "acilis" || admin) ? `<button class="btn btn-ghost btn-sm" data-sil-h="${h.id}">Sil</button>` : "";
  return `<div class="hareket"><div><div class="ust"><span class="badge ${TIP_ROZET[h.tip]}">${TIP_AD[h.tip]}</span> ${detay}</div>
    <div class="alt">${ek ? ek + " · " : ""}${kacisEt(h.olusturan || "")}</div></div>${sil}</div>`;
}

document.addEventListener("click", async (e) => {
  const s = e.target.closest("[data-sil-h]");
  if (s) {
    const h = hareketler.find((x) => x.id === s.dataset.silH);
    if (!h || gunKapali(h.gun)) return;
    if (!(await onayIste({ baslik: "İşlemi sil", metin: `${TIP_AD[h.tip]} kaydı silinsin mi? Stoklar buna göre geri döner.`, onayMetni: "Sil", tehlikeli: true }))) return;
    try { await deleteDoc(doc(db, K_HAREKET, h.id)); toast("Silindi.", "info"); } catch (err) { toast(err.code || err.message, "error"); }
    return;
  }
  const b = e.target.closest("[data-islem]");
  if (b && !b.disabled) islemAc(b.dataset.islem);
});

$("gunKapatBtn").onclick = async () => {
  const gun = $("gun").value || bugun();
  if (gun > bugun()) { toast("İleri tarihli gün kapatılamaz.", "error"); return; }
  const son = stokSonu(gun);
  const eksi = [...son].filter(([, v]) => v < -0.0005).map(([id, v]) => `${urunler.get(id)?.ad || id}: ${sayiBicimle(v)}`);
  const acikOnceki = [...new Set(hareketler.filter((h) => h.gun < gun && !gunKapali(h.gun) && h.tip !== "acilis").map((h) => h.gun))].sort();
  const metin = `${gunYaz(gun)} kapatılınca bu güne işlem eklenemez, silinemez.` +
    (eksi.length ? `<br><br><b style="color:var(--color-red-dark)">Eksi stok var:</b> ${kacisEt(eksi.join(", "))}<br>Önce sayım düzeltmesi yapmanız önerilir.` : "") +
    (acikOnceki.length ? `<br><br>Kapatılmamış önceki gün(ler): ${acikOnceki.map(gunYaz).join(", ")}` : "");
  if (!(await onayIste({ baslik: "Günü kapat", metin, onayMetni: "Günü kapat" }))) return;
  try {
    await setDoc(doc(db, K_GUN, gun), {
      kapali: true, kapatan: ben.ad || ben.uid, kapanis: serverTimestamp(),
      stoklar: Object.fromEntries([...son].map(([id, v]) => [id, yuv(v)]))
    });
    toast("🔒 Gün kapatıldı.", "success");
  } catch (err) { toast(err.code || err.message, "error"); }
};
async function gunuAc() {
  const gun = $("gun").value;
  if (!(await onayIste({ baslik: "Günü yeniden aç", metin: `${gunYaz(gun)} yeniden açılsın mı? Değişiklik yapılabilir hale gelir.`, onayMetni: "Aç" }))) return;
  try { await updateDoc(doc(db, K_GUN, gun), { kapali: false, acan: ben.ad || ben.uid, acilma: serverTimestamp() }); } catch (err) { toast(err.code || err.message, "error"); }
}

/* ---------------- İşlem formları ---------------- */
/* Formlar ayrı katmanda açılır: onay pencereleri (onayIste, #modalRoot) formun ÜSTÜNE gelir,
   form silinmez; "Vazgeç" denirse form yerinde kalır. */
function modal(html, genis = true) {
  let root = document.getElementById("formRoot");
  if (!root) { root = document.createElement("div"); root.id = "formRoot"; document.body.appendChild(root); }
  root.innerHTML = `<div class="modal-backdrop" data-role="fbackdrop" style="z-index:90"><div class="modal ${genis ? "genis" : ""}">${html}</div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]')?.addEventListener("click", kapat);
  root.querySelector('[data-role="fbackdrop"]').addEventListener("click", (e) => { if (e.target.dataset.role === "fbackdrop") kapat(); });
  return { root, kapat };
}
const secenek = (liste, sec) => liste.map((u) => `<option value="${u.id}" ${u.id === sec ? "selected" : ""}>${kacisEt(u.ad)} (${birimOf(u)})</option>`).join("");

async function kaydet(h, kapat) {
  const gun = $("gun").value || bugun();
  if (gunKapali(gun)) { toast("Gün kapalı.", "error"); return false; }
  h.satirlar = (h.satirlar || []).filter((s) => s.urunId && Math.abs(Number(s.miktar) || 0) > 0.0005).map((s) => ({ ...s, miktar: yuv(s.miktar) }));
  if (!h.satirlar.length && !h.ozet?.ayniKod) { toast("Miktar girin.", "error"); return false; }
  // eksiye düşüyor mu? (o günün sonu ve bugünkü son durum)
  const ek = h.satirlar;
  const gunSon = stokSonu(gun, ek), simdi = stokSonu("9999-12-31", ek);
  const eksi = [...new Set(ek.map((s) => s.urunId))].filter((id) => (gunSon.get(id) || 0) < -0.0005 || (simdi.get(id) || 0) < -0.0005)
    .map((id) => `${urunler.get(id)?.ad}: ${sayiBicimle(Math.min(gunSon.get(id) || 0, simdi.get(id) || 0))} ${birimOf(urunler.get(id))}`);
  if (eksi.length && !(await onayIste({ baslik: "Stok eksiye düşüyor", metin: `${kacisEt(eksi.join(", "))}<br><br>Giriş yazılmamış olabilir. Yine de kaydedilsin mi?`, onayMetni: "Yine de kaydet", tehlikeli: true }))) return false;
  try {
    await addDoc(collection(db, K_HAREKET), { ...h, gun, olusturan: ben.ad || ben.uid, olusturma: serverTimestamp() });
    kapat(); toast(`✅ ${TIP_AD[h.tip]} kaydedildi.`, "success");
    return true;
  } catch (err) { toast("Kaydedilemedi: " + (err.code || err.message), "error"); return false; }
}

function islemAc(tip) {
  ({ giris: girisFormu, uretim: uretimFormu, paketleme: paketlemeFormu, sevk: sevkFormu, duzeltme: duzeltmeFormu })[tip]();
}

/* Çok satırlı ürün + miktar listesi (giriş, sevk) */
function satirListesi(root, liste) {
  const kutu = root.querySelector("#satirlar");
  const ekle = () => {
    const d = document.createElement("div");
    d.className = "form-satir";
    d.innerHTML = `<select class="select" data-u><option value="">Ürün seçin…</option>${secenek(liste)}</select>
      <input class="input" data-m inputmode="decimal" placeholder="Miktar" /><button class="btn btn-ghost btn-sm" type="button" title="Satırı sil">✕</button>`;
    d.querySelector("button").onclick = () => { d.remove(); if (!kutu.children.length) ekle(); };
    kutu.appendChild(d);
  };
  root.querySelector("#satirEkle").onclick = ekle;
  ekle();
  return () => [...kutu.children].map((d) => ({ urunId: d.querySelector("[data-u]").value, miktar: sayi(d.querySelector("[data-m]").value) }));
}

function girisFormu() {
  const liste = aktifUrunler(["cig", "dokme", "mamul", "ambalaj", "yardimci", "paket"]);
  const { root, kapat } = modal(`<h3>Giriş — dışarıdan gelen</h3>
    <div class="field"><label>Tedarikçi / nereden</label><input class="input" id="fTed" placeholder="İsteğe bağlı" /></div>
    <div id="satirlar"></div><button class="btn btn-ghost btn-sm" id="satirEkle" type="button">+ Satır</button>
    <div class="field" style="margin-top:10px;"><label>Not</label><input class="input" id="fNot" /></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" id="fKaydet">Kaydet</button></div>`);
  const oku = satirListesi(root, liste);
  root.querySelector("#fKaydet").onclick = () => kaydet({
    tip: "giris", tedarikci: root.querySelector("#fTed").value.trim(), aciklama: root.querySelector("#fNot").value.trim(),
    satirlar: oku().filter((s) => s.miktar > 0).map((s) => ({ ...s, rol: "giris" }))
  }, kapat);
}

function uretimFormu() {
  const ciglar = aktifUrunler(["cig"]);
  const tuz = aktifUrunler(["yardimci"]).find((u) => /tuz/i.test(u.ad));
  const { root, kapat } = modal(`<h3>Üretim — kavurma</h3>
    <div class="input-row">
      <div class="field"><label>Çiğ ürün</label><select class="select" id="fCig">${secenek(ciglar)}</select></div>
      <div class="field"><label>Kullanılan çiğ (kg)</label><input class="input" id="fKul" inputmode="decimal" /></div>
      ${tuz ? `<div class="field"><label>Tuz (kg)</label><input class="input" id="fTuz" inputmode="decimal" placeholder="0" /></div>` : ""}
    </div>
    <div style="font-size:12.5px;font-weight:600;color:var(--color-ink-soft);margin-bottom:6px;">Çıkan mamul (kg)</div>
    <div id="ciktilar"></div>
    <div class="fire-kutu" id="fFire">—</div>
    <div class="field" style="margin-top:10px;"><label>Not</label><input class="input" id="fNot" placeholder="Örn. yeniden kavruldu" /></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" id="fKaydet">Kaydet</button></div>`);
  const ciz = () => {
    const cigId = root.querySelector("#fCig").value;
    const mamuller = aktifUrunler(["mamul"]).filter((m) => m.cigId === cigId);
    const ambalajlar = aktifUrunler(["ambalaj"]);
    // Her mamulün altında ambalaj malzemeleri (ürün kartındaki liste) otomatik hesaplanır; adet elle düzeltilebilir.
    // Kartta tanımlı olmayan bir ambalaj kullanıldıysa "+ diğer" satırından seçilir.
    const amb = (m, a, i) => `<div class="cikti-satir" style="grid-template-columns:1fr 150px;font-size:12.5px;color:var(--color-ink-soft);margin-top:-4px;">
        <span>↳ ${kacisEt(urunler.get(a.id).ad)} <span style="font-size:11px">(${a.kg ? sayiBicimle(a.kg) + " kg başına 1" : "adet elle"})</span></span>
        <input class="input" data-amb="${m.id}" data-amb-id="${a.id}" data-amb-kg="${a.kg || 0}" inputmode="numeric" placeholder="adet" /></div>`;
    root.querySelector("#ciktilar").innerHTML = mamuller.map((m) => `
      <div class="cikti-satir"><span>${kacisEt(m.ad)}</span><input class="input" data-mamul="${m.id}" inputmode="decimal" placeholder="0" /></div>
      ${ambalajlariOf(m).map((a, i) => amb(m, a, i)).join("")}
      <div class="cikti-satir" style="grid-template-columns:1fr 150px;font-size:12px;margin-top:-4px;">
        <select class="select" data-diger-sec="${m.id}" style="font-size:12px;padding:5px 8px;"><option value="">↳ + diğer ambalaj (isteğe bağlı)</option>${ambalajlar.filter((a) => !ambalajlariOf(m).some((x) => x.id === a.id)).map((a) => `<option value="${a.id}">↳ ${kacisEt(a.ad)}</option>`).join("")}</select>
        <input class="input" data-diger="${m.id}" inputmode="numeric" placeholder="adet" /></div>`).join("")
      || '<div class="u-text-soft" style="font-size:13px;">Bu çiğe bağlı mamul yok. "Ürünler" sekmesinden tanımlayın.</div>';
    const ambHesapla = (mid) => {
      const kg = sayi(root.querySelector(`[data-mamul="${mid}"]`).value);
      root.querySelectorAll(`[data-amb="${mid}"]`).forEach((k) => {
        if (k.dataset.elle) return;
        const per = Number(k.dataset.ambKg) || 0;
        k.value = per && kg > 0 ? Math.ceil(yuv(kg / per)) : "";
      });
    };
    root.querySelectorAll("[data-mamul]").forEach((i) => i.addEventListener("input", () => { ambHesapla(i.dataset.mamul); fireYaz(); }));
    root.querySelectorAll("[data-amb]").forEach((k) => k.addEventListener("input", () => { k.dataset.elle = k.value ? "1" : ""; }));
    fireYaz();
  };
  const hesap = () => {
    const kul = sayi(root.querySelector("#fKul").value), tz = tuz ? sayi(root.querySelector("#fTuz").value) : 0;
    const cikan = [...root.querySelectorAll("[data-mamul]")].reduce((t, i) => t + sayi(i.value), 0);
    const fire = yuv(kul + tz - cikan);
    return { kul, tz, cikan, fire, pct: kul + tz ? yuv(fire / (kul + tz) * 100) : 0 };
  };
  const fireYaz = () => {
    const h = hesap();
    root.querySelector("#fFire").innerHTML = h.kul ? `Girdi ${sayiBicimle(h.kul + h.tz)} kg · çıkan ${sayiBicimle(h.cikan)} kg · <b>fire ${sayiBicimle(h.fire)} kg (%${sayiBicimle(h.pct)})</b>`
      + (h.fire < 0 ? ' <span class="badge badge-red">çıkan girdiden fazla — kontrol edin</span>' : "") : "Kullanılan çiğ miktarını girin.";
  };
  root.querySelector("#fCig").onchange = ciz;
  root.querySelector("#fKul").oninput = fireYaz;
  if (tuz) root.querySelector("#fTuz").oninput = fireYaz;
  ciz();
  root.querySelector("#fKaydet").onclick = async () => {
    const h = hesap(), cigId = root.querySelector("#fCig").value;
    if (!(h.kul > 0)) { toast("Kullanılan çiğ miktarını girin.", "error"); return; }
    if (!(h.cikan > 0)) { toast("Çıkan mamul miktarını girin.", "error"); return; }
    if (h.fire < 0 && !(await onayIste({ baslik: "Çıkan girdiden fazla", metin: "Çıkan mamul, çiğ + tuzdan fazla görünüyor. Yine de kaydedilsin mi?", onayMetni: "Kaydet" }))) return;
    const satirlar = [{ urunId: cigId, miktar: -h.kul, rol: "girdi" }];
    if (tuz && h.tz > 0) satirlar.push({ urunId: tuz.id, miktar: -h.tz, rol: "tuz" });
    root.querySelectorAll("[data-mamul]").forEach((i) => {
      const m = sayi(i.value); if (m > 0) satirlar.push({ urunId: i.dataset.mamul, miktar: m, rol: "cikti" });
      root.querySelectorAll(`[data-amb="${i.dataset.mamul}"]`).forEach((k) => {
        if (sayi(k.value) > 0) satirlar.push({ urunId: k.dataset.ambId, miktar: -Math.round(sayi(k.value)), rol: "ambalaj" });
      });
      const dsec = root.querySelector(`[data-diger-sec="${i.dataset.mamul}"]`)?.value, dad = Math.round(sayi(root.querySelector(`[data-diger="${i.dataset.mamul}"]`)?.value));
      if (dsec && dad > 0) satirlar.push({ urunId: dsec, miktar: -dad, rol: "ambalaj" });
    });
    kaydet({ tip: "uretim", aciklama: root.querySelector("#fNot").value.trim(), satirlar,
      ozet: { cigId, kullanilan: h.kul, tuz: h.tz, cikan: yuv(h.cikan), fire: h.fire, firePct: h.pct } }, kapat);
  };
}

/* Paketleme iki türlü:
   - ALT KODLU: üst koddan (ör. 0069 dökme) alt koda (paketli ürün) geçer. Alt kod kg ya da adet tutulabilir.
   - AYNI KOD: alt kodu yok; paketlenir ama stok aynı kodda kalır (sadece kayıt + ambalaj düşer). */
function paketlemeFormu() {
  const paketler = aktifUrunler(["paket"], true);
  const kaynaklar = [...new Set([...paketler.map((p) => p.kaynakId), ...aktifUrunler(["dokme", "mamul"]).filter((u) => u.ayniKodPaket || u.paketHedefId).map((u) => u.id)])]
    .map((id) => urunler.get(id)).filter(Boolean).sort((a, b) => a.ad.localeCompare(b.ad, "tr"));
  // Birden çok üründen tek koda paketlenen hedefler (ör. 10 lokum çeşidi -> 0069)
  const kaynaklariOf = (hid) => aktifUrunler(["dokme", "mamul"]).filter((u) => u.paketHedefId === hid).sort((a, b) => a.ad.localeCompare(b.ad, "tr"));
  const topluHedefler = [...new Set(aktifUrunler(["dokme", "mamul"]).map((u) => u.paketHedefId).filter(Boolean))].map((id) => urunler.get(id)).filter(Boolean)
    .sort((a, b) => a.ad.localeCompare(b.ad, "tr"));
  if (!kaynaklar.length) { toast("Paketleme tanımı yok. \"Ürünler\" sekmesinde ürünün \"Paketlenince\" ayarını yapın.", "error", 7000); return; }
  const ambalajlar = aktifUrunler(["ambalaj"]);
  const { root, kapat } = modal(`<h3>Paketleme</h3>
    <div class="input-row">
      <div class="field"><label>Neyi paketlediniz</label><select class="select" id="fKay">
        ${topluHedefler.length ? `<optgroup label="Birden çok üründen tek koda">${topluHedefler.map((h) => `<option value="T:${h.id}">${kacisEt(h.ad)}${h.stokKodu ? " (" + kacisEt(h.stokKodu) + ")" : ""} ← ${kaynaklariOf(h.id).length} ürün</option>`).join("")}</optgroup>` : ""}
        <optgroup label="Tek ürün">${secenek(kaynaklar)}</optgroup></select></div>
      <div class="field" id="kulAlan"><label>Kullanılan dökme (kg)</label><input class="input" id="fKul" inputmode="decimal" placeholder="Paketlerden hesaplanır" /></div>
    </div>
    <div id="paketler"></div>
    ${ambalajlar.length ? `<div class="cikti-satir" style="margin-top:6px;"><select class="select" id="fAmb"><option value="">Ambalaj kullanılmadı</option>${secenek(ambalajlar)}</select>
      <input class="input" id="fAmbAdet" inputmode="numeric" placeholder="Adet" /></div>` : ""}
    <div class="fire-kutu" id="fFark">—</div>
    <div class="field" style="margin-top:10px;"><label>Not</label><input class="input" id="fNot" /></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" id="fKaydet">Kaydet</button></div>`);
  const kul = root.querySelector("#fKul");
  const altlar = (id) => paketler.filter((p) => p.kaynakId === id);
  // Aynı kod: alt kodu yok YA DA alt kodları (çeşitleri) olsa da stok/çıkış üst koddan (ör. tüm lokumlar 0069)
  const topluId = () => { const v = root.querySelector("#fKay").value; return v.startsWith("T:") ? v.slice(2) : ""; };
  const hedefMi = () => { if (topluId()) return false; const k = urunler.get(root.querySelector("#fKay").value); return !!(k?.paketHedefId && urunler.get(k.paketHedefId)); };
  const ayniKodMu = () => { if (topluId()) return false; const id = root.querySelector("#fKay").value; return !hedefMi() && (!!urunler.get(id)?.ayniKodPaket || !altlar(id).length); };
  const hesap = () => {
    if (topluId()) {   // tek ekranda: her kaynaktan kaç kg -> tek kod
      const hd = urunler.get(topluId());
      const kaynaklar_ = [];
      root.querySelectorAll("[data-tkay]").forEach((i) => { const m = yuv(sayi(i.value)); if (m > 0) kaynaklar_.push({ urunId: i.dataset.tkay, kg: m }); });
      const kg = yuv(kaynaklar_.reduce((t, x) => t + x.kg, 0));
      const cik = root.querySelector("#tCik");
      if (cik && !cik.dataset.elle) cik.value = kg ? sayiBicimle(kg) : "";
      const cikKg = sayi(cik?.value);
      const gr = Number(hd.gramaj) || 0, adet = cikKg > 0 && gr ? Math.round(cikKg / gr) : 0;
      root.querySelector("#fFark").innerHTML = kg > 0 ? `${kaynaklar_.length} üründen toplam ${sayiBicimle(kg)} kg → <b>${kacisEt(hd.ad)}${hd.stokKodu ? " (" + kacisEt(hd.stokKodu) + ")" : ""}</b> ${sayiBicimle(cikKg)} kg${adet ? ` · ${sayiBicimle(adet)} paket` : ""}`
        + (Math.abs(kg - cikKg) > 0.0005 ? ` · <b>fark ${sayiBicimle(yuv(kg - cikKg))} kg</b>` : "") : "Paketlenen ürünlerin kg'ını girin.";
      return { paketKg: yuv(cikKg), k: kg, adet, hedefId: hd.id, kaynaklar_ };
    }
    if (hedefMi()) {   // ör. Safran Antepli (dökme) paketlenince -> 0069 Lokum çeşitleri
      const kay = urunler.get(root.querySelector("#fKay").value), hd = urunler.get(kay.paketHedefId);
      const kg = sayi(root.querySelector("#hKg")?.value);
      const cik = root.querySelector("#hCik");
      if (cik && !cik.dataset.elle) cik.value = kg ? sayiBicimle(kg) : "";
      const cikKg = sayi(cik?.value);
      const gr = Number(kay.gramaj) || Number(hd.gramaj) || 0;
      const adet = cikKg > 0 && gr ? Math.round(cikKg / gr) : 0;
      root.querySelector("#fFark").innerHTML = kg > 0 ? `${kacisEt(kay.ad)} ${sayiBicimle(kg)} kg → <b>${kacisEt(hd.ad)}${hd.stokKodu ? " (" + kacisEt(hd.stokKodu) + ")" : ""}</b> ${sayiBicimle(cikKg)} kg${adet ? ` · ${sayiBicimle(adet)} paket` : ""}`
        + (Math.abs(kg - cikKg) > 0.0005 ? ` · <b>fark ${sayiBicimle(yuv(kg - cikKg))} kg</b>` : "") : "Paketlenen kg'ı girin.";
      return { paketKg: yuv(cikKg), k: yuv(kg), adet, hedefId: hd.id };
    }
    if (ayniKodMu()) {
      const genelKg = sayi(root.querySelector("#aKg")?.value), gr = sayi(root.querySelector("#aGr")?.value);
      let kg = genelKg, adet = genelKg > 0 && gr > 0 ? Math.round(genelKg * 1000 / gr) : Math.round(sayi(root.querySelector("#aAdet")?.value));
      const cesitler = [];
      root.querySelectorAll("[data-cesit]").forEach((i) => {
        const p = urunler.get(i.dataset.cesit), m = yuv(sayi(i.value)), g = Number(p.gramaj) || 0, a = m > 0 && g ? Math.round(m / g) : 0;
        const b = root.querySelector(`[data-adet-bilgi="${p.id}"]`); if (b) b.textContent = a ? `≈ ${sayiBicimle(a)} paket` : "";
        if (m > 0) { kg += m; adet += a; cesitler.push({ urunId: p.id, kg: m, ...(a ? { adet: a } : {}) }); }
      });
      const kay = urunler.get(root.querySelector("#fKay").value);
      root.querySelector("#fFark").innerHTML = kg > 0 ? `${sayiBicimle(yuv(kg))} kg paketlendi${adet ? ` · ${sayiBicimle(adet)} paket` : ""} · <b>stok ${kacisEt(kay?.stokKodu || kay?.ad || "")} kodunda kalır</b>` : "Paketlenen kg'ı girin.";
      return { paketKg: yuv(kg), k: yuv(kg), adet, cesitler };
    }
    let paketKg = 0, adet = 0;
    root.querySelectorAll("[data-paket]").forEach((i) => {
      const p = urunler.get(i.dataset.paket), m = sayi(i.value), gr = Number(p.gramaj) || 0;
      if (birimOf(p) === "kg") { paketKg += m; if (gr) adet += Math.round(m / gr); const b = root.querySelector(`[data-adet-bilgi="${p.id}"]`); if (b) b.textContent = m > 0 && gr ? `≈ ${sayiBicimle(Math.round(m / gr))} paket` : ""; }
      else { paketKg += m * gr; adet += Math.round(m); }
    });
    if (!kul.dataset.elle) kul.value = paketKg ? sayiBicimle(yuv(paketKg)) : "";
    const k = sayi(kul.value);
    root.querySelector("#fFark").innerHTML = paketKg ? `Paketlenen ${sayiBicimle(yuv(paketKg))} kg${adet ? ` (${sayiBicimle(adet)} paket)` : ""} · kullanılan dökme ${sayiBicimle(k)} kg` +
      (Math.abs(k - paketKg) > 0.0005 ? ` · <b>fark ${sayiBicimle(yuv(k - paketKg))} kg</b>` : "") : "Paketlenen miktarı girin.";
    return { paketKg: yuv(paketKg), k, adet };
  };
  const ciz = () => {
    const id = root.querySelector("#fKay").value, kay = urunler.get(id);
    kul.dataset.elle = ""; kul.value = "";
    if (topluId()) {
      const hd = urunler.get(topluId());
      root.querySelector("#kulAlan").classList.add("u-hidden");
      root.querySelector("#paketler").innerHTML = `<div class="u-text-soft" style="font-size:12.5px;margin-bottom:8px;">Paketlenen her ürünün kg'ını yazın; hepsi <b>${kacisEt(hd.ad)}${hd.stokKodu ? " (" + kacisEt(hd.stokKodu) + ")" : ""}</b> stoğuna girer. Boş bırakılan düşmez.</div>` +
        kaynaklariOf(hd.id).map((u) => `<div class="cikti-satir"><span>${kacisEt(u.ad)} <span class="u-text-soft" style="font-size:12px">${u.stokKodu ? kacisEt(u.stokKodu) + " · " : ""}stok ${sayiBicimle(stokSonu($("gun").value || bugun()).get(u.id) || 0)} kg</span></span>
          <input class="input" data-tkay="${u.id}" inputmode="decimal" placeholder="kg" /></div>`).join("") +
        `<div class="cikti-satir" style="margin-top:8px;border-top:1px solid var(--color-border);padding-top:8px;"><b>${kacisEt(hd.ad)} girişi (kg)</b><input class="input" id="tCik" inputmode="decimal" placeholder="Toplam" /></div>`;
      root.querySelectorAll("[data-tkay]").forEach((i) => i.addEventListener("input", hesap));
      root.querySelector("#tCik").addEventListener("input", (e) => { e.target.dataset.elle = e.target.value ? "1" : ""; hesap(); });
      hesap();
      return;
    }
    if (hedefMi()) {
      const hd = urunler.get(kay.paketHedefId);
      root.querySelector("#kulAlan").classList.add("u-hidden");
      root.querySelector("#paketler").innerHTML = `<div class="u-text-soft" style="font-size:12.5px;margin-bottom:8px;">Paketlenince <b>${kacisEt(hd.ad)}${hd.stokKodu ? " (" + kacisEt(hd.stokKodu) + ")" : ""}</b> olur: ${kacisEt(kay.ad)} stoğundan düşer, ${kacisEt(hd.ad)} stoğuna girer.</div>
        <div class="input-row">
          <div class="field"><label>Paketlenen ${kacisEt(kay.ad)} (kg)</label><input class="input" id="hKg" inputmode="decimal" /></div>
          <div class="field"><label>${kacisEt(hd.ad)} girişi (kg)</label><input class="input" id="hCik" inputmode="decimal" placeholder="Aynı miktar" /></div>
        </div>`;
      root.querySelector("#hKg").addEventListener("input", hesap);
      root.querySelector("#hCik").addEventListener("input", (e) => { e.target.dataset.elle = e.target.value ? "1" : ""; hesap(); });
      hesap();
      return;
    }
    if (ayniKodMu()) {
      root.querySelector("#kulAlan").classList.add("u-hidden");
      const cesitler = altlar(id);
      root.querySelector("#paketler").innerHTML = (cesitler.length
        ? `<div class="u-text-soft" style="font-size:12.5px;margin-bottom:8px;">Çeşitler kayıt için; stok ve çıkış <b>${kacisEt(kay.ad)}${kay.stokKodu ? " (" + kacisEt(kay.stokKodu) + ")" : ""}</b> kodundan.</div>` +
          cesitler.map((p) => `<div class="cikti-satir"><span>${kacisEt(p.ad)} <span class="u-text-soft" style="font-size:12px">${p.stokKodu ? kacisEt(p.stokKodu) + " · " : ""}${p.gramaj ? sayiBicimle(p.gramaj * 1000) + " g" : ""}</span>
            <span class="u-text-soft" style="font-size:11.5px;display:block" data-adet-bilgi="${p.id}"></span></span>
            <input class="input" data-cesit="${p.id}" inputmode="decimal" placeholder="kg" /></div>`).join("") +
          `<div style="font-size:12.5px;font-weight:600;color:var(--color-ink-soft);margin:10px 0 6px;">Çeşit belirtmeden (isteğe bağlı)</div>`
        : `<div class="u-text-soft" style="font-size:12.5px;margin-bottom:8px;">Alt kodu yok: paketlenir ama stok <b>${kacisEt(kay.ad)}</b> kodunda kalır.</div>`) + `
        <div class="input-row">
          <div class="field"><label>Paketlenen (kg)</label><input class="input" id="aKg" inputmode="decimal" /></div>
          <div class="field"><label>Paket gramajı (g)</label><input class="input" id="aGr" inputmode="decimal" value="${kay.gramaj ? yuv(kay.gramaj * 1000) : ""}" placeholder="İsteğe bağlı" /></div>
          <div class="field"><label>Paket adedi</label><input class="input" id="aAdet" inputmode="numeric" placeholder="Gramajdan hesaplanır" /></div>
        </div>`;
      root.querySelectorAll("[data-cesit]").forEach((i) => i.addEventListener("input", hesap));
      root.querySelectorAll("#aKg,#aGr,#aAdet").forEach((i) => i.addEventListener("input", () => {
        const kg = sayi(root.querySelector("#aKg").value), gr = sayi(root.querySelector("#aGr").value);
        if (i.id !== "aAdet" && kg > 0 && gr > 0) root.querySelector("#aAdet").value = Math.round(kg * 1000 / gr);
        hesap();
      }));
    } else {
      root.querySelector("#kulAlan").classList.remove("u-hidden");
      root.querySelector("#paketler").innerHTML = `<div style="font-size:12.5px;font-weight:600;color:var(--color-ink-soft);margin-bottom:6px;">Çıkan paketli ürün (alt kod)</div>` +
        altlar(id).map((p) => `<div class="cikti-satir"><span>${kacisEt(p.ad)} <span class="u-text-soft" style="font-size:12px">${p.stokKodu ? kacisEt(p.stokKodu) + " · " : ""}${birimOf(p)}${p.gramaj ? " · " + sayiBicimle(p.gramaj * 1000) + " g" : ""}</span>
          <span class="u-text-soft" style="font-size:11.5px;display:block" data-adet-bilgi="${p.id}"></span></span>
          <input class="input" data-paket="${p.id}" inputmode="decimal" placeholder="${birimOf(p) === "kg" ? "kg" : "adet"}" /></div>`).join("");
      root.querySelectorAll("[data-paket]").forEach((i) => i.addEventListener("input", hesap));
    }
    hesap();
  };
  kul.addEventListener("input", () => { kul.dataset.elle = kul.value ? "1" : ""; hesap(); });
  root.querySelector("#fKay").onchange = ciz;
  ciz();
  root.querySelector("#fKaydet").onclick = () => {
    const { paketKg, k, adet, cesitler, hedefId, kaynaklar_ } = hesap(), kaynakId = root.querySelector("#fKay").value;
    const satirlar = [];
    const amb = root.querySelector("#fAmb")?.value, ambA = Math.round(sayi(root.querySelector("#fAmbAdet")?.value));
    const ambSatir = amb && ambA > 0 ? [{ urunId: amb, miktar: -ambA, rol: "ambalaj" }] : [];
    const not = root.querySelector("#fNot").value.trim();
    if (topluId()) {
      if (!kaynaklar_.length || !(paketKg > 0)) { toast("Paketlenen ürünlerin kg'ını girin.", "error"); return; }
      const hd = urunler.get(hedefId);
      const cikMiktar = birimOf(hd) === "adet" ? Math.round(paketKg / (Number(hd.gramaj) || 1)) : paketKg;
      kaydet({ tip: "paketleme", aciklama: not,
        satirlar: [...kaynaklar_.map((x) => ({ urunId: x.urunId, miktar: -x.kg, rol: "girdi" })), { urunId: hedefId, miktar: cikMiktar, rol: "cikti", ...(adet ? { adet } : {}) }, ...ambSatir],
        ozet: { toplu: true, kaynakId: hedefId, hedefId, kaynaklar: kaynaklar_, kullanilan: k, paketKg, fark: yuv(k - paketKg), adet } }, kapat);
      return;
    }
    if (hedefMi()) {
      if (!(k > 0) || !(paketKg > 0)) { toast("Paketlenen kg'ı girin.", "error"); return; }
      const hd = urunler.get(hedefId);
      const cikMiktar = birimOf(hd) === "adet" ? Math.round(paketKg / (Number(hd.gramaj) || 1)) : paketKg;
      kaydet({ tip: "paketleme", aciklama: not,
        satirlar: [{ urunId: kaynakId, miktar: -k, rol: "girdi" }, { urunId: hedefId, miktar: cikMiktar, rol: "cikti", ...(adet ? { adet } : {}) }, ...ambSatir],
        ozet: { kaynakId, hedefId, kullanilan: k, paketKg, fark: yuv(k - paketKg), adet } }, kapat);
      return;
    }
    if (ayniKodMu()) {
      if (!(paketKg > 0)) { toast("Paketlenen kg'ı girin.", "error"); return; }
      kaydet({ tip: "paketleme", aciklama: not, satirlar: ambSatir,
        ozet: { kaynakId, ayniKod: true, kullanilan: paketKg, paketKg, fark: 0, adet, ...(cesitler?.length ? { cesitler } : {}) } }, kapat);
      return;
    }
    root.querySelectorAll("[data-paket]").forEach((i) => {
      const p = urunler.get(i.dataset.paket), m = birimOf(p) === "kg" ? yuv(sayi(i.value)) : Math.round(sayi(i.value));
      if (m > 0) satirlar.push({ urunId: p.id, miktar: m, rol: "cikti", ...(birimOf(p) === "kg" && p.gramaj ? { adet: Math.round(m / p.gramaj) } : {}) });
    });
    if (!satirlar.length) { toast("Paketlenen miktarı girin.", "error"); return; }
    if (!(k > 0)) { toast("Kullanılan dökme miktarını girin.", "error"); return; }
    satirlar.unshift({ urunId: kaynakId, miktar: -k, rol: "girdi" });
    kaydet({ tip: "paketleme", aciklama: not, satirlar: [...satirlar, ...ambSatir],
      ozet: { kaynakId, kullanilan: k, paketKg, fark: yuv(k - paketKg), adet } }, kapat);
  };
}

let hedefler = null;
async function hedefleriGetir() {
  if (hedefler) return hedefler;
  hedefler = ["Merkez Depo"];
  try {
    const s = await getDocs(query(collection(db, "kullanicilar"), where("rol", "==", "sube")));
    s.docs.map((d) => d.data()).filter((k) => !k.franchisee).map((k) => k.subeAdi || k.ad).filter(Boolean)
      .sort((a, b) => a.localeCompare(b, "tr")).forEach((a) => { if (!hedefler.includes(a)) hedefler.push(a); });
  } catch { /* şube listesi okunamazsa elle yazılır */ }
  return hedefler;
}
async function sevkFormu() {
  const liste = aktifUrunler(["mamul", "paket", "dokme", "cig"]);
  const h = await hedefleriGetir();
  const { root, kapat } = modal(`<h3>Sevk — fabrikadan çıkan</h3>
    <div class="field"><label>Nereye</label><input class="input" id="fHedef" list="hedefListe" placeholder="Merkez Depo / şube adı" value="Merkez Depo" />
      <datalist id="hedefListe">${h.map((x) => `<option value="${kacisEt(x)}">`).join("")}</datalist></div>
    <div id="satirlar"></div><button class="btn btn-ghost btn-sm" id="satirEkle" type="button">+ Satır</button>
    <div class="field" style="margin-top:10px;"><label>Not (araç, palet…)</label><input class="input" id="fNot" /></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" id="fKaydet">Kaydet</button></div>`);
  const oku = satirListesi(root, liste);
  root.querySelector("#fKaydet").onclick = () => {
    const hedef = root.querySelector("#fHedef").value.trim();
    if (!hedef) { toast("Nereye gittiğini yazın.", "error"); return; }
    kaydet({ tip: "sevk", hedef, aciklama: root.querySelector("#fNot").value.trim(),
      satirlar: oku().filter((s) => s.miktar > 0).map((s) => ({ ...s, miktar: -s.miktar, rol: "sevk" })) }, kapat);
  };
}

function duzeltmeFormu() {
  const liste = aktifUrunler();
  const gun = $("gun").value || bugun();
  const { root, kapat } = modal(`<h3>Sayım düzeltme</h3>
    <p>Sayılan miktarı girin; sistemdeki gün sonu stoğuyla farkı kaydedilir.</p>
    <div class="field"><label>Ürün</label><select class="select" id="fU">${secenek(liste)}</select></div>
    <div class="input-row">
      <div class="field"><label>Sistemde (gün sonu)</label><input class="input" id="fSis" disabled /></div>
      <div class="field"><label>Sayılan</label><input class="input" id="fSay" inputmode="decimal" /></div>
    </div>
    <div class="fire-kutu" id="fFark">—</div>
    <div class="field" style="margin-top:10px;"><label>Neden (zorunlu)</label><input class="input" id="fNot" placeholder="Örn. sayım, giriş yazılmamış" /></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" id="fKaydet">Kaydet</button></div>`);
  const hesap = () => {
    const id = root.querySelector("#fU").value, sis = yuv(stokSonu(gun).get(id) || 0), say = root.querySelector("#fSay").value;
    root.querySelector("#fSis").value = sayiBicimle(sis) + " " + birimOf(urunler.get(id));
    const fark = say === "" ? null : yuv(sayi(say) - sis);
    root.querySelector("#fFark").innerHTML = fark === null ? "Sayılan miktarı girin." : `Fark: <b>${fark > 0 ? "+" : ""}${sayiBicimle(fark)}</b> ${birimOf(urunler.get(id))}`;
    return { id, fark };
  };
  root.querySelector("#fU").onchange = hesap; root.querySelector("#fSay").oninput = hesap; hesap();
  root.querySelector("#fKaydet").onclick = () => {
    const { id, fark } = hesap(), not = root.querySelector("#fNot").value.trim();
    if (fark === null) { toast("Sayılan miktarı girin.", "error"); return; }
    if (!fark) { toast("Fark yok; kayıt gerekmez.", "info"); return; }
    if (!not) { toast("Nedenini yazın.", "error"); return; }
    kaydet({ tip: "duzeltme", aciklama: not, satirlar: [{ urunId: id, miktar: fark, rol: "duzeltme" }] }, kapat);
  };
}

/* ---------------- RAPOR ---------------- */
const aralik = (t) => {
  const d = new Date();
  if (t === "hafta") { const g = (d.getDay() + 6) % 7; d.setDate(d.getDate() - g); return [d.toLocaleDateString("sv-SE"), bugun()]; }
  if (t === "ay") return [bugun().slice(0, 8) + "01", bugun()];
  const once = new Date(d.getFullYear(), d.getMonth() - 1, 1), son = new Date(d.getFullYear(), d.getMonth(), 0);
  return [once.toLocaleDateString("sv-SE"), son.toLocaleDateString("sv-SE")];
};
document.querySelectorAll("[data-aralik]").forEach((b) => b.onclick = () => { [$("rBas").value, $("rBit").value] = aralik(b.dataset.aralik); raporCiz(); });
$("rBas").onchange = raporCiz; $("rBit").onchange = raporCiz;
[$("rBas").value, $("rBit").value] = aralik("ay");

/* eski föy satırını bugünkü ürüne eşle (ad ile) */
const adHaritasi = () => new Map([...urunler.values()].map((u) => [norm(u.ad), u]));

function raporVerisi() {
  const bas = $("rBas").value, bit = $("rBit").value;
  const uretim = new Map(), paket = new Map(), sevk = new Map(), giris = new Map();
  const g = (m, k, d) => { if (!m.has(k)) m.set(k, d()); return m.get(k); };
  const acilis = hareketler.find((h) => h.tip === "acilis");
  for (const h of hareketler) {
    if (h.gun < bas || h.gun > bit) continue;
    if (h.tip === "uretim") {
      const o = h.ozet || {}, x = g(uretim, o.cigId, () => ({ kul: 0, tuz: 0, cikan: 0, gunler: new Set(), eski: 0 }));
      x.kul += o.kullanilan || 0; x.tuz += o.tuz || 0; x.cikan += o.cikan || 0; x.gunler.add(h.gun);
    } else if (h.tip === "paketleme") {
      const o = h.ozet || {}, x = g(paket, o.kaynakId, () => ({ kul: 0, paketKg: 0, paketler: new Map() }));
      x.kul += o.kullanilan || 0; x.paketKg += o.paketKg || 0;
      if (o.toplu) (o.kaynaklar || []).forEach((k) => x.paketler.set("src:" + k.urunId, (x.paketler.get("src:" + k.urunId) || 0) + k.kg));
      else if (o.ayniKod) {
        const cs = o.cesitler || [], cesitsiz = (o.paketKg || 0) - cs.reduce((t, c) => t + (c.kg || 0), 0);
        cs.forEach((c) => x.paketler.set("ayni:" + c.urunId, (x.paketler.get("ayni:" + c.urunId) || 0) + c.kg));
        if (cesitsiz > 0.0005) x.paketler.set("__ayni", (x.paketler.get("__ayni") || 0) + cesitsiz);
      }
      else (h.satirlar || []).filter((s) => s.rol === "cikti").forEach((s) => x.paketler.set(s.urunId, (x.paketler.get(s.urunId) || 0) + Number(s.miktar)));
      x.adet = (x.adet || 0) + (o.adet || 0);
    } else if (h.tip === "sevk") {
      for (const s of h.satirlar || []) { const k = (h.hedef || "—") + "|" + s.urunId; g(sevk, k, () => ({ hedef: h.hedef || "—", urunId: s.urunId, m: 0 })).m -= Number(s.miktar); }
    } else if (h.tip === "giris") {
      for (const s of h.satirlar || []) { const x = g(giris, s.urunId, () => ({ m: 0, ted: new Set() })); x.m += Number(s.miktar); if (h.tedarikci) x.ted.add(h.tedarikci); }
    }
  }
  // Açılıştan önceki günler: eski föy (tuz ayrı tutulmamış; paket adetleri kg'a katılmaz)
  let eskiGun = 0;
  if (gecmis) {
    const ah = adHaritasi();
    for (const [gun, d] of gecmis) {
      if (gun < bas || gun > bit || (acilis && gun >= acilis.gun)) continue;
      let say = false;
      for (const s of d.satirlar || []) {
        const u = ah.get(norm(s.ad)); if (!u) continue;
        if (u.tur === "cig" && s.kullanilan) { const x = g(uretim, u.id, () => ({ kul: 0, tuz: 0, cikan: 0, gunler: new Set(), eski: 0 })); x.kul += s.kullanilan; x.gunler.add(gun); x.eski++; say = true; }
        if (u.tur === "mamul" && u.cigId && s.cikan) { const x = g(uretim, u.cigId, () => ({ kul: 0, tuz: 0, cikan: 0, gunler: new Set(), eski: 0 })); x.cikan += s.cikan; x.gunler.add(gun); say = true; }
        // eski föyde 500 g paketler bazen doğrudan çiğden kavrulup adet yazılmış: kg karşılığı gruba katılır,
        // paketlemede kullanılan mamul (ör. Tuzlu Jumbo "kullanılan") ise çıkandan düşülür (çift sayılmasın)
        if (u.tur === "paket" && s.cikan) {
          const kay = urunler.get(u.kaynakId), cig = kay?.tur === "mamul" ? kay.cigId : "";
          if (cig) { const x = g(uretim, cig, () => ({ kul: 0, tuz: 0, cikan: 0, gunler: new Set(), eski: 0 })); x.cikan += s.cikan * (Number(u.gramaj) || 0); x.gunler.add(gun); say = true; }
        }
        if (u.tur === "mamul" && u.cigId && s.kullanilan) { const x = g(uretim, u.cigId, () => ({ kul: 0, tuz: 0, cikan: 0, gunler: new Set(), eski: 0 })); x.cikan -= s.kullanilan; }
        if (s.cikis) { const k = "Eski föy (hedef yazılmamış)|" + u.id; g(sevk, k, () => ({ hedef: "Eski föy (hedef yazılmamış)", urunId: u.id, m: 0 })).m += s.cikis; }
        if (s.giris) g(giris, u.id, () => ({ m: 0, ted: new Set() })).m += s.giris;
      }
      if (say) eskiGun++;
    }
  }
  return { bas, bit, uretim, paket, sevk, giris, eskiGun };
}

function raporCiz() {
  const r = raporVerisi();
  const ad = (id) => kacisEt(urunler.get(id)?.ad || "(silinmiş)");
  let tk = 0, tt = 0, tc = 0;
  $("rUretim").innerHTML = [...r.uretim].sort((a, b) => b[1].kul - a[1].kul).map(([id, x]) => {
    tk += x.kul; tt += x.tuz; tc += x.cikan;
    const fire = yuv(x.kul + x.tuz - x.cikan), pct = x.kul + x.tuz ? fire / (x.kul + x.tuz) * 100 : 0;
    return `<tr><td><b>${ad(id).replace(/^Çiğ\s+/i, "")}</b>${x.eski ? ' <span class="badge badge-gray" style="font-size:10px">eski föy</span>' : ""}</td>
      <td class="sayi-h">${sayiBicimle(x.kul)}</td><td class="sayi-h">${x.tuz ? sayiBicimle(x.tuz) : "–"}</td><td class="sayi-h">${sayiBicimle(x.cikan)}</td>
      <td class="sayi-h ${fire < 0 ? "eksi" : ""}">${sayiBicimle(fire)}</td><td class="sayi-h">%${sayiBicimle(pct)}</td><td class="sayi-h">${x.gunler.size}</td></tr>`;
  }).join("") || '<tr><td colspan="7" class="u-text-soft">Bu aralıkta üretim yok.</td></tr>';
  $("rUretimNot").textContent = r.eskiGun ? `${r.eskiGun} gün eski föyden alındı; o günlerde tuz ayrı yazılmadığı için tuzlu ürünlerde fire düşük ya da eksi görünebilir.` : "";
  let pKg = 0, pAdet = 0;
  const pAd = (pid) => (pid === "__ayni" ? "aynı koddan paketlendi" : pid.startsWith("ayni:") ? ad(pid.slice(5)) + " <small>(çeşit)</small>" : pid.startsWith("src:") ? ad(pid.slice(4)) + " <small>(paketlenen)</small>" : ad(pid));
  const pBirim = (pid) => (pid === "__ayni" || pid.startsWith("ayni:") || pid.startsWith("src:") ? "kg" : birimOf(urunler.get(pid)));
  for (const x of r.paket.values()) { pKg += x.paketKg; pAdet += x.adet || 0; }
  $("rPaket").innerHTML = [...r.paket].map(([id, x]) => `<tr><td><b>${ad(id)}</b></td><td></td><td class="sayi-h">${sayiBicimle(x.kul)}</td><td class="sayi-h">${sayiBicimle(x.paketKg)}</td><td class="sayi-h">${sayiBicimle(yuv(x.kul - x.paketKg))}</td></tr>` +
    [...x.paketler].map(([pid, a]) => `<tr class="alt-urun"><td>→ ${pAd(pid)}</td><td class="sayi-h">${sayiBicimle(a)} ${pBirim(pid)}</td><td></td><td></td><td></td></tr>`).join("")).join("")
    || '<tr><td colspan="5" class="u-text-soft">Bu aralıkta paketleme yok.</td></tr>';
  let sKg = 0;
  $("rSevk").innerHTML = [...r.sevk.values()].sort((a, b) => a.hedef.localeCompare(b.hedef, "tr") || b.m - a.m).map((x) => {
    sKg += kgKarsiligi(urunler.get(x.urunId), x.m);
    return `<tr><td>${kacisEt(x.hedef)}</td><td>${ad(x.urunId)}</td><td class="sayi-h">${sayiBicimle(x.m)}</td><td>${birimOf(urunler.get(x.urunId))}</td></tr>`;
  }).join("") || '<tr><td colspan="4" class="u-text-soft">Bu aralıkta sevk yok.</td></tr>';
  $("rGiris").innerHTML = [...r.giris].map(([id, x]) => `<tr><td>${ad(id)}</td><td class="sayi-h">${sayiBicimle(x.m)}</td><td>${birimOf(urunler.get(id))}</td><td>${kacisEt([...x.ted].join(", "))}</td></tr>`).join("")
    || '<tr><td colspan="4" class="u-text-soft">Bu aralıkta giriş yok.</td></tr>';
  const fire = yuv(tk + tt - tc);
  $("raporOzet").innerHTML = `
    <div class="kutu"><div class="sayi">${sayiBicimle(tc)} kg</div><div class="etiket">Çıkan mamul</div></div>
    <div class="kutu"><div class="sayi">${sayiBicimle(fire)} kg</div><div class="etiket">Fire ${tk + tt ? "· %" + sayiBicimle(fire / (tk + tt) * 100) : ""}</div></div>
    <div class="kutu"><div class="sayi">${sayiBicimle(pKg)} kg</div><div class="etiket">Paketlenen${pAdet ? " · " + sayiBicimle(pAdet) + " paket" : ""}</div></div>
    <div class="kutu"><div class="sayi">${sayiBicimle(sKg)} kg</div><div class="etiket">Sevk (kg karşılığı)</div></div>`;
}

$("raporExcel").onclick = () => {
  if (!window.XLSX) { toast("Excel kütüphanesi yüklenemedi.", "error"); return; }
  const r = raporVerisi(), ad = (id) => urunler.get(id)?.ad || "";
  const wb = XLSX.utils.book_new();
  const sayfa = (adi, bas, satir) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([bas, ...satir]), adi);
  sayfa("Üretim", ["Grup", "Kullanılan çiğ (kg)", "Tuz (kg)", "Çıkan mamul (kg)", "Fire (kg)", "Fire %", "Gün"],
    [...r.uretim].map(([id, x]) => { const f = yuv(x.kul + x.tuz - x.cikan); return [ad(id), yuv(x.kul), yuv(x.tuz), yuv(x.cikan), f, x.kul + x.tuz ? yuv(f / (x.kul + x.tuz) * 100) : 0, x.gunler.size]; }));
  sayfa("Paketleme", ["Kaynak", "Paket", "Miktar", "Birim", "Kullanılan (kg)", "Paketlenen (kg)", "Paket adedi"],
    [...r.paket].flatMap(([id, x]) => [[ad(id), "", "", "", yuv(x.kul), yuv(x.paketKg), x.adet || ""],
      ...[...x.paketler].map(([p, a]) => ["", p === "__ayni" ? "aynı koddan paketlendi" : p.startsWith("ayni:") ? ad(p.slice(5)) + " (çeşit)" : p.startsWith("src:") ? "← " + ad(p.slice(4)) : ad(p), yuv(a),
        p === "__ayni" || p.startsWith("ayni:") || p.startsWith("src:") ? "kg" : birimOf(urunler.get(p)), "", "", ""])]));
  sayfa("Sevk", ["Hedef", "Ürün", "Miktar", "Birim"], [...r.sevk.values()].map((x) => [x.hedef, ad(x.urunId), yuv(x.m), birimOf(urunler.get(x.urunId))]));
  sayfa("Giriş", ["Ürün", "Miktar", "Birim", "Tedarikçi"], [...r.giris].map(([id, x]) => [ad(id), yuv(x.m), birimOf(urunler.get(id)), [...x.ted].join(", ")]));
  XLSX.writeFile(wb, `fabrika_rapor_${r.bas}_${r.bit}.xlsx`);
};

/* ---------------- ÜRÜNLER ---------------- */
function urunleriCiz() {
  $("varsayilanBtn").classList.toggle("u-hidden", urunler.size > 0);
  const ad = (id) => kacisEt(urunler.get(id)?.ad || "");
  $("urunGovde").innerHTML = siraliUrunler(true).map((r) => {
    if (r.baslik) return `<tr class="grup-satir"><td colspan="7">${kacisEt(r.baslik)}</td></tr>`;
    const u = r.u;
    const bag = (u.tur === "mamul" ? (u.cigId ? "← " + ad(u.cigId) : "") : u.tur === "paket" ? `${u.kaynakId ? "← " + ad(u.kaynakId) : "← " + [...urunler.values()].filter((x) => x.paketHedefId === u.id).map((x) => kacisEt(x.ad)).join(", ")}${u.gramaj ? " · " + sayiBicimle(u.gramaj * 1000) + " g" : ""}` : "")
      + (u.paketHedefId ? ` <span class="badge badge-amber" style="font-size:10.5px">paketlenince → ${ad(u.paketHedefId)}</span>` : "")
      + (u.ayniKodPaket ? ` <span class="badge badge-blue" style="font-size:10.5px">aynı koddan paketlenir${u.gramaj ? " · " + sayiBicimle(u.gramaj * 1000) + " g" : ""}</span>` : "");
    const koli = ambalajlariOf(u).map((a) => `${ad(a.id)} / ${sayiBicimle(a.kg)} kg`).join("<br>");
    const paketEkle = ["dokme", "mamul"].includes(u.tur) ? `<button class="btn btn-ghost btn-sm" data-paket-ekle="${u.id}">+ Paket</button>` : "";
    return `<tr style="${u.aktif === false ? "opacity:.5" : ""}"><td style="${r.seviye ? "padding-left:" + (12 + r.seviye * 16) + "px" : ""}">${kacisEt(u.ad)}</td>
      <td>${TURLER[u.tur]?.ad || u.tur}</td><td>${birimOf(u)}</td><td>${bag}</td><td style="font-size:12.5px">${koli}</td><td class="cell-code">${kacisEt(u.stokKodu || "")}</td>
      <td style="white-space:nowrap">${paketEkle} <button class="btn btn-ghost btn-sm" data-duzenle="${u.id}">Düzenle</button></td></tr>`;
  }).join("") || '<tr><td colspan="7" style="padding:18px;">Ürün yok.</td></tr>';
}
$("urunEkleBtn").onclick = () => urunFormu({});
document.addEventListener("click", (e) => {
  const d = e.target.closest("[data-duzenle]"); if (d) { urunFormu(urunler.get(d.dataset.duzenle)); return; }
  const p = e.target.closest("[data-paket-ekle]"); if (p) urunFormu({ tur: "paket", kaynakId: p.dataset.paketEkle, ad: urunler.get(p.dataset.paketEkle).ad + " " });
});

function urunFormu(u) {
  const yeni = !u.id;
  const ciglar = aktifUrunler(["cig"]), kaynak = [...urunler.values()].filter((x) => ["dokme", "mamul"].includes(x.tur)).sort((a, b) => a.ad.localeCompare(b.ad, "tr"));
  const ambalaj = aktifUrunler(["ambalaj"]);
  const kullanildi = !yeni && hareketler.some((h) => (h.satirlar || []).some((s) => s.urunId === u.id));
  const { root, kapat } = modal(`<h3>${yeni ? "Yeni ürün" : "Ürünü düzenle"}</h3>
    <div class="field"><label>Ad</label><input class="input" id="uAd" value="${kacisEt(u.ad || "")}" /></div>
    <div class="input-row">
      <div class="field"><label>Tür</label><select class="select" id="uTur" ${kullanildi ? "disabled" : ""}>${Object.entries(TURLER).map(([k, t]) => `<option value="${k}" ${k === (u.tur || "dokme") ? "selected" : ""}>${t.ad} (${t.birim})</option>`).join("")}</select></div>
      <div class="field"><label>Mikro stok kodu</label><input class="input u-mono" id="uKod" value="${kacisEt(u.stokKodu || "")}" placeholder="İsteğe bağlı" /></div>
    </div>
    <div class="field t-mamul"><label>Hangi çiğden kavrulur</label><select class="select" id="uCig"><option value="">—</option>${secenek(ciglar, u.cigId)}</select></div>
    <div class="field t-mamul">
      <label>Ambalaj malzemeleri <span class="u-text-soft">(kavrulunca hemen kullanılanlar; üretimde kendiliğinden düşer)</span></label>
      <div id="uAmbListe"></div>
      <button class="btn btn-ghost btn-sm" type="button" id="uAmbEkle">+ Ambalaj ekle</button>
    </div>
    <div class="input-row t-paket">
      <div class="field"><label>Tek bir üründen paketleniyorsa</label><select class="select" id="uKaynak"><option value="">Birden çok dökmeden / boş</option>${secenek(kaynak, u.kaynakId)}</select></div>
      <div class="field"><label>Stok birimi</label><select class="select" id="uBirim" ${kullanildi ? "disabled" : ""}>
        <option value="kg" ${(u.birim || "kg") === "kg" ? "selected" : ""}>kg (Mikro'da kg tutuluyor)</option><option value="adet" ${u.birim === "adet" ? "selected" : ""}>adet</option></select></div>
      <div class="field"><label>1 paket kaç gram</label><input class="input" id="uGram" inputmode="decimal" value="${u.gramaj ? yuv(u.gramaj * 1000) : ""}" placeholder="Örn. 250" /></div>
    </div>
    <div class="field t-paket">
      <label>Hangi ürünler paketlenince bu koda girer <span class="u-text-soft">(ör. tüm lokum çeşitleri → 0069)</span></label>
      <input class="input" id="uKayAra" placeholder="Ara…" style="margin-bottom:6px;" />
      <div id="uKayListe" style="max-height:200px;overflow:auto;border:1px solid var(--color-border);border-radius:8px;padding:6px 10px;">
        ${[...urunler.values()].filter((x) => ["dokme", "mamul"].includes(x.tur)).sort((a, b) => a.ad.localeCompare(b.ad, "tr")).map((x) =>
          `<label data-ara="${kacisEt(norm(x.ad + " " + (x.stokKodu || "")))}" style="display:flex;gap:8px;align-items:center;font-size:13.5px;padding:3px 0;">
            <input type="checkbox" data-kay-sec="${x.id}" ${u.id && x.paketHedefId === u.id ? "checked" : ""} /> ${kacisEt(x.ad)}
            <span class="u-text-soft" style="font-size:11.5px">${kacisEt(x.stokKodu || "")}${x.paketHedefId && x.paketHedefId !== u.id ? " · şu an → " + kacisEt(urunler.get(x.paketHedefId)?.ad || "") : ""}</span></label>`).join("")}
      </div>
    </div>
    <div class="input-row t-ayni">
      <div class="field"><label>Paketlenince</label><select class="select" id="uPk">
        <option value="">Paketlenmez / tanımsız</option>
        <option value="ayni" ${u.ayniKodPaket ? "selected" : ""}>Aynı isim ve kodda kalır</option>
        <option value="hedef" ${u.paketHedefId ? "selected" : ""}>Başka ürüne dönüşür (ör. 0069 Lokum çeşitleri)</option></select></div>
      <div class="field t-hedef"><label>Dönüştüğü ürün</label><select class="select" id="uHedef"><option value="">Seçin…</option>${secenek([...urunler.values()].filter((x) => ["paket", "dokme", "mamul"].includes(x.tur) && x.id !== u.id).sort((a, b) => a.ad.localeCompare(b.ad, "tr")), u.paketHedefId)}</select></div>
      <div class="field"><label>Paket gramajı (g, isteğe bağlı)</label><input class="input" id="uAyniGram" inputmode="decimal" value="${(u.ayniKodPaket || u.paketHedefId) && u.gramaj ? yuv(u.gramaj * 1000) : ""}" /></div>
    </div>
    <div class="input-row">
      <div class="field"><label>Sıra</label><input class="input" id="uSira" inputmode="numeric" value="${u.sira ?? ""}" /></div>
      <div class="field"><label>Durum</label><select class="select" id="uAktif"><option value="1">Aktif</option><option value="" ${u.aktif === false ? "selected" : ""}>Pasif (listelerde çıkmaz)</option></select></div>
    </div>
    <div class="modal__actions">${!yeni && !kullanildi ? '<button class="btn btn-danger" id="uSil">Sil</button><span style="flex:1"></span>' : ""}
      <button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" id="uKaydet">Kaydet</button></div>`);
  const turGoster = () => {
    const t = root.querySelector("#uTur").value;
    root.querySelectorAll(".t-mamul").forEach((x) => x.classList.toggle("u-hidden", t !== "mamul"));
    root.querySelectorAll(".t-paket").forEach((x) => x.classList.toggle("u-hidden", t !== "paket"));
    root.querySelectorAll(".t-ayni").forEach((x) => x.classList.toggle("u-hidden", !["dokme", "mamul"].includes(t)));
    root.querySelector(".t-hedef").classList.toggle("u-hidden", root.querySelector("#uPk").value !== "hedef");
  };
  root.querySelector("#uTur").onchange = turGoster;
  root.querySelector("#uPk").onchange = turGoster;
  const ambSatirEkle = (a = {}) => {
    const d = document.createElement("div");
    d.className = "form-satir";
    d.style.gridTemplateColumns = "1fr 150px 36px";
    d.innerHTML = `<select class="select" data-ua-id><option value="">Ambalaj seçin…</option>${secenek(ambalaj, a.id)}</select>
      <input class="input" data-ua-kg inputmode="decimal" placeholder="kaç kg'a 1 adet" value="${a.kg || ""}" /><button class="btn btn-ghost btn-sm" type="button">✕</button>`;
    d.querySelector("button").onclick = () => d.remove();
    d.querySelector("[data-ua-id]").onchange = (e) => {   // "Tuzlu Fıstık Kolisi 10 kg" -> 10
      const kgI = d.querySelector("[data-ua-kg]"), x = String(urunler.get(e.target.value)?.ad || "").match(/(\d+(?:[.,]\d+)?)\s*kg/i);
      if (x && !kgI.value) kgI.value = x[1];
    };
    root.querySelector("#uAmbListe").appendChild(d);
  };
  ambalajlariOf(u).forEach(ambSatirEkle);
  root.querySelector("#uAmbEkle").onclick = () => ambSatirEkle();
  root.querySelector("#uKayAra").oninput = (e) => { const q = norm(e.target.value); root.querySelectorAll("#uKayListe [data-ara]").forEach((l) => { l.style.display = !q || l.dataset.ara.includes(q) ? "" : "none"; }); };
  turGoster();
  root.querySelector("#uSil")?.addEventListener("click", async () => {
    if (!(await onayIste({ baslik: "Ürünü sil", metin: `${kacisEt(u.ad)} silinsin mi?`, onayMetni: "Sil", tehlikeli: true }))) return;
    try { await deleteDoc(doc(db, K_URUN, u.id)); kapat(); } catch (e) { toast(e.code || e.message, "error"); }
  });
  root.querySelector("#uKaydet").onclick = async () => {
    const v = (id) => root.querySelector(id).value.trim();
    const tur = root.querySelector("#uTur").value, adi = v("#uAd").replace(/\s+/g, " ");
    if (!adi) { toast("Ad girin.", "error"); return; }
    if ([...urunler.values()].some((x) => x.id !== u.id && norm(x.ad) === norm(adi))) { toast("Bu adda ürün zaten var.", "error"); return; }
    const veri = { ad: adi, tur, birim: TURLER[tur].birim, stokKodu: v("#uKod"), sira: v("#uSira") === "" ? 999 : Number(v("#uSira")), aktif: !!v("#uAktif"),
      cigId: "", koliId: "", koliKg: 0, koliOtomatik: false, kaynakId: "", gramaj: 0, ayniKodPaket: false, paketHedefId: "" };
    if (["dokme", "mamul"].includes(tur)) {
      const pk = v("#uPk");
      if (pk === "ayni") Object.assign(veri, { ayniKodPaket: true, gramaj: yuv(sayi(v("#uAyniGram")) / 1000) });
      if (pk === "hedef") {
        if (!v("#uHedef")) { toast("Paketlenince dönüştüğü ürünü seçin.", "error"); return; }
        Object.assign(veri, { paketHedefId: v("#uHedef"), gramaj: yuv(sayi(v("#uAyniGram")) / 1000) });
      }
    }
    if (tur === "mamul") {
      const ambs = [...root.querySelectorAll("#uAmbListe .form-satir")].map((d) => ({ id: d.querySelector("[data-ua-id]").value, kg: sayi(d.querySelector("[data-ua-kg]").value) })).filter((a) => a.id);
      if (ambs.some((a) => !(a.kg > 0))) { toast("Her ambalaj için kaç kg ürüne 1 adet kullanıldığını girin.", "error"); return; }
      Object.assign(veri, { cigId: v("#uCig"), ambalajlar: ambs, koliId: ambs[0]?.id || "", koliKg: ambs[0]?.kg || 0, koliOtomatik: ambs.length > 0 });
    }
    if (tur === "paket") {
      Object.assign(veri, { kaynakId: v("#uKaynak"), gramaj: yuv(sayi(v("#uGram")) / 1000), birim: kullanildi ? birimOf(u) : root.querySelector("#uBirim").value });
      if (veri.birim === "adet" && !(veri.gramaj > 0)) { toast("Adet tutulan pakette gramaj gerekli.", "error"); return; }
    }
    try {
      const id = yeni ? (slug(adi) || ("u-" + Date.now())) : u.id;
      const b = writeBatch(db);
      if (yeni) b.set(doc(db, K_URUN, id), { ...veri, olusturma: serverTimestamp() });
      else b.update(doc(db, K_URUN, id), veri);
      if (tur === "paket") {   // bu koda paketlenen ürünler
        root.querySelectorAll("[data-kay-sec]").forEach((c) => {
          const x = urunler.get(c.dataset.kaySec);
          if (c.checked && x.paketHedefId !== id) b.update(doc(db, K_URUN, x.id), { paketHedefId: id, ayniKodPaket: false });
          if (!c.checked && x.paketHedefId === id) b.update(doc(db, K_URUN, x.id), { paketHedefId: "" });
        });
      }
      await b.commit();
      kapat(); toast("Kaydedildi.", "success");
    } catch (e) { toast(e.code || e.message, "error"); }
  };
}

/* Varsayılan liste (eski föy + paketlenen ürünler) */
$("varsayilanBtn").onclick = async () => {
  if (urunler.size) return;
  if (!(await onayIste({ baslik: "Varsayılan ürün listesi", metin: "Eski föydeki ürünler, koliler, tuz ve paketlenen ürünler (lokum, cezerye…) oluşturulsun mu? Sonra düzenleyebilirsiniz.", onayMetni: "Oluştur" }))) return;
  const L = [];
  let sira = 0;
  const ek = (ad, tur, ekler = {}) => { const id = slug(ad); L.push([id, { ad, tur, birim: TURLER[tur].birim, aktif: true, sira: (sira += 10), stokKodu: "", cigId: "", koliId: "", koliKg: 0, koliOtomatik: false, kaynakId: "", gramaj: 0, ...ekler }]); return id; };
  const k10 = ek("Tuzlu Fıstık Kolisi 10 kg", "ambalaj"), k5 = ek("Tuzsuz Fıstık Kolisi 5 kg", "ambalaj"), kk = ek("Kaju Kolisi 5 kg", "ambalaj");
  ek("Tuz", "yardimci");
  const c = (ad, mamuller, aktif = true) => { const id = ek(ad, "cig", { aktif }); mamuller.forEach(([m, e = {}]) => ek(m, "mamul", { cigId: id, ...e })); return id; };
  c("Çiğ Extra", [["Tuzlu Extra"], ["Tuzsuz Extra"]]);
  c("Çiğ Jumbo Çekirdek", [["Tuzlu Jumbo Çekirdek"], ["Tuzsuz Jumbo Çekirdek"]]);
  c("Çiğ Badem", [["Badem İçi"]]);
  c("Çiğ Kaju", [["Kaju Özel", { koliId: kk, koliKg: 5, koliOtomatik: true, ambalajlar: [{ id: kk, kg: 5 }] }]]);
  c("Çiğ İç Fıstık", [["Tuzlu Fıstık", { koliId: k10, koliKg: 10, koliOtomatik: true, ambalajlar: [{ id: k10, kg: 10 }] }],
    ["Tuzsuz Fıstık", { koliId: k5, koliKg: 5, koliOtomatik: true, ambalajlar: [{ id: k5, kg: 5 }] }]]);
  c("Çiğ Siyah Çekirdek Eko", [["Siyah Çekirdek Eko"]]);
  c("Çiğ Yer Fıstığı", [["Yer Fıstığı"]], false);
  ek("Tuzlu Jumbo Çekirdek 500 g", "paket", { kaynakId: slug("Tuzlu Jumbo Çekirdek"), birim: "adet", gramaj: 0.5 });
  ek("Tuzsuz Jumbo Çekirdek 500 g", "paket", { kaynakId: slug("Tuzsuz Jumbo Çekirdek"), birim: "adet", gramaj: 0.5 });
  const gof = ek("Rulo Gofret", "dokme");
  ek("Tuğlubey Rulo Gofret 270 g", "paket", { kaynakId: gof, birim: "adet", gramaj: 0.27 });
  ["Lokum", "Badem Kraker", "Cezerye", "Bol Cevizli Sucuk", "Gümüşhane Tatlısı", "Kaymaklı Leblebi", "Yöresel Badem Şekeri",
    "Kudüs Hurma", "Cin Mısır", "Jöle Dilim", "Jöle Lokum", "Şehzade Yer Fıstıklı", "Şehzade Kadayıflı"]
    .forEach((a) => ek(a, "dokme"));
  try {
    const b = writeBatch(db);
    L.forEach(([id, v]) => b.set(doc(db, K_URUN, id), { ...v, olusturma: serverTimestamp() }));
    await b.commit();
    toast(`✅ ${L.length} ürün oluşturuldu. Lokum, cezerye gibi ürünlerin paketlerini "+ Paket" ile ekleyin.`, "success", 8000);
  } catch (e) { toast(e.code || e.message, "error"); }
};

/* ---------------- GEÇMİŞ / AÇILIŞ ---------------- */
let onizleme = null;
$("gecmisDosya").onchange = async (e) => {
  const f = e.target.files?.[0]; if (!f) return;
  if (!window.XLSX) { toast("Excel kütüphanesi yüklenemedi.", "error"); return; }
  try {
    const wb = XLSX.read(await f.arrayBuffer(), { type: "array", cellDates: true });
    const ws = wb.Sheets["Üretim_Kayıt"] || wb.Sheets[wb.SheetNames.find((n) => /kay/i.test(n))];
    if (!ws) throw new Error("\"Üretim_Kayıt\" sayfası bulunamadı.");
    const satir = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null }).slice(1).filter((r) => r && r[2] && r[1]);
    const ah = adHaritasi(), son = new Map(), eslesmeyen = new Set();
    let tekrar = 0;
    const tarih = (v) => (v instanceof Date ? v : new Date(v));
    satir.sort((a, b) => tarih(a[0] || a[1]) - tarih(b[0] || b[1]));
    for (const r of satir) {
      const d = tarih(r[1]); if (isNaN(d)) continue;
      const gun = d.toLocaleDateString("sv-SE"), key = norm(r[2]);
      const u = ah.get(key); if (!u) eslesmeyen.add(String(r[2]).trim());
      const anahtar = gun + "|" + key;
      if (son.has(anahtar)) tekrar++;
      son.set(anahtar, { gun, ad: u ? u.ad : String(r[2]).replace(/^[→\s]+/, "").trim(),
        gunBasi: sayi(r[3]), giris: sayi(r[4]), cikis: sayi(r[5]), kullanilan: sayi(r[6]), cikan: sayi(r[7]), gunSonu: sayi(r[8]), not: r[9] ? String(r[9]) : "" });
    }
    const gunMap = new Map();
    for (const s of son.values()) { if (!gunMap.has(s.gun)) gunMap.set(s.gun, []); const { gun, ...x } = s; gunMap.get(s.gun).push(x); }
    const g = [...gunMap.keys()].sort();
    onizleme = gunMap;
    $("gecmisOnizleme").innerHTML = `<div class="fire-kutu">${satir.length} satır okundu · <b>${g.length} gün</b> (${gunYaz(g[0])} – ${gunYaz(g.at(-1))}) ·
      aynı gün tekrar kaydedilmiş <b>${tekrar}</b> satır ayıklandı${eslesmeyen.size ? ` · <span style="color:var(--color-red-dark)">ürün listesinde olmayan: ${kacisEt([...eslesmeyen].join(", "))}</span>` : ""}</div>
      <button class="btn btn-primary" id="gecmisYaz" style="margin-top:10px;" ${admin ? "" : "disabled title=\"Sadece admin\""}>Depomax'a aktar</button>`;
    $("gecmisYaz").onclick = gecmisiYaz;
  } catch (err) { $("gecmisOnizleme").innerHTML = `<div class="fire-kutu" style="color:var(--color-red-dark)">${kacisEt(err.message || err)}</div>`; }
};
async function gecmisiYaz() {
  if (!onizleme) return;
  $("gecmisYaz").disabled = true;
  try {
    const gunler_ = [...onizleme.keys()];
    for (let i = 0; i < gunler_.length; i += 400) {
      const b = writeBatch(db);
      gunler_.slice(i, i + 400).forEach((g) => b.set(doc(db, K_GECMIS, g), { gun: g, satirlar: onizleme.get(g), aktaran: ben.ad || ben.uid, aktarma: serverTimestamp() }));
      await b.commit();
    }
    toast(`✅ ${gunler_.length} gün aktarıldı.`, "success");
    gecmis = null; await gecmisYukle();
  } catch (e) { toast(e.code || e.message, "error"); $("gecmisYaz").disabled = false; }
}

function aktarCiz() {
  if ($("acilisAlan").contains(document.activeElement)) return;   // yazarken tablo yeniden çizilmesin
  const acilis = hareketler.find((h) => h.tip === "acilis");
  if (acilis) {
    $("acilisAlan").innerHTML = `<div class="kilit">✔ Açılış stoğu ${gunYaz(acilis.gun)} gün sonu olarak kaydedildi (${(acilis.satirlar || []).length} ürün). Değiştirmek için o günün "Günlük" ekranından silip yeniden girin.</div>`;
    return;
  }
  if (!urunler.size) { $("acilisAlan").innerHTML = '<div class="u-text-soft">Önce "Ürünler" sekmesinden ürün listesini oluşturun.</div>'; return; }
  const ah = adHaritasi();
  const sonGun = gecmis && gecmis.size ? [...gecmis.keys()].sort().at(-1) : "";
  const onceki = new Map();
  // her ürünün eski föydeki EN SON kaydının gün sonu (son gün kaydedilmeyen ürünler de gelsin)
  if (sonGun) for (const g of [...gecmis.keys()].sort()) for (const s of gecmis.get(g).satirlar || []) { const u = ah.get(norm(s.ad)); if (u) onceki.set(u.id, s.gunSonu); }
  const liste = siraliUrunler().filter((r) => r.u && (r.u.aktif !== false || onceki.get(r.u.id)));
  $("acilisAlan").innerHTML = `
    <div class="input-row" style="max-width:420px;"><div class="field"><label>Açılış günü (bu günün gün sonu)</label><input class="input" type="date" id="aGun" value="${sonGun || gunEkle(bugun(), -1)}" /></div></div>
    ${sonGun ? `<div class="u-text-soft" style="font-size:12.5px;margin-bottom:8px;">Eski föyün son günü ${gunYaz(sonGun)}; değerler oradan dolduruldu.</div>` : ""}
    <div class="table-wrap hep"><table class="data-table"><thead><tr><th>Ürün</th><th class="sayi-h">Açılış</th><th>Birim</th></tr></thead><tbody>
    ${liste.map((r) => { const v = onceki.get(r.u.id) || 0; return `<tr><td>${r.seviye ? "→ " : ""}${kacisEt(r.u.ad)}</td>
      <td class="sayi-h"><input class="input" data-acilis="${r.u.id}" inputmode="decimal" value="${v ? yuv(v) : ""}" style="max-width:130px;text-align:right;${v < 0 ? "border-color:var(--color-red)" : ""}" /></td><td>${birimOf(r.u)}</td></tr>`; }).join("")}
    </tbody></table></div>
    <button class="btn btn-primary" id="acilisKaydet" style="margin-top:12px;">Açılış stoğunu kaydet</button>`;
  $("acilisKaydet").onclick = async () => {
    const gun = $("aGun").value;
    if (!gun) { toast("Açılış günü seçin.", "error"); return; }
    if (hareketler.some((h) => h.gun <= gun)) { toast("Bu tarihte ya da öncesinde işlem var; açılış en eski gün olmalı.", "error"); return; }
    const satirlar = [...document.querySelectorAll("[data-acilis]")].map((i) => ({ urunId: i.dataset.acilis, miktar: yuv(sayi(i.value)), rol: "acilis" })).filter((s) => s.miktar);
    const eksi = satirlar.filter((s) => s.miktar < 0).map((s) => urunler.get(s.urunId)?.ad);
    if (eksi.length && !(await onayIste({ baslik: "Eksi açılış", metin: `Eksi değer var: ${kacisEt(eksi.join(", "))}. Önce sayıp düzeltmeniz önerilir. Yine de kaydedilsin mi?`, onayMetni: "Kaydet", tehlikeli: true }))) return;
    if (!(await onayIste({ baslik: "Açılış stoğu", metin: `${gunYaz(gun)} gün sonu stoğu olarak ${satirlar.length} ürün kaydedilecek. Sonraki günler bunun üzerine hesaplanır.`, onayMetni: "Kaydet" }))) return;
    try {
      await addDoc(collection(db, K_HAREKET), { tip: "acilis", gun, satirlar, aciklama: sonGun ? "Eski föyden" : "", olusturan: ben.ad || ben.uid, olusturma: serverTimestamp() });
      toast("✅ Açılış kaydedildi.", "success");
    } catch (e) { toast(e.code || e.message, "error"); }
  };
}

/* ---------------- TOPLU ÜRÜN EKLEME ---------------- */
$("topluEkleBtn").onclick = () => {
  const ciglar = aktifUrunler(["cig"]);
  const kaynak = [...urunler.values()].filter((x) => ["dokme", "mamul"].includes(x.tur)).sort((a, b) => a.ad.localeCompare(b.ad, "tr"));
  const { root, kapat } = modal(`<h3>Toplu ürün ekle</h3>
    <div class="input-row">
      <div class="field"><label>Tür</label><select class="select" id="tTur">${Object.entries(TURLER).map(([k, t]) => `<option value="${k}" ${k === "paket" ? "selected" : ""}>${t.ad} (${t.birim})</option>`).join("")}</select></div>
      <div class="field t-paket"><label>Tek üründen paketleniyorsa</label><select class="select" id="tKaynak"><option value="">Birden çok dökmeden / boş</option>${secenek(kaynak)}</select></div>
      <div class="field t-mamul"><label>Hangi çiğden</label><select class="select" id="tCig"><option value="">—</option>${secenek(ciglar)}</select></div>
      <div class="field t-paket"><label>Stok birimi</label><select class="select" id="tBirim"><option value="kg">kg</option><option value="adet">adet</option></select></div>
    </div>
    <div class="input-row t-ayni">
      <div class="field"><label>Paketlenince</label><select class="select" id="tPk"><option value="">Paketlenmez / tanımsız</option><option value="ayni">Aynı isim ve kodda kalır</option><option value="hedef">Başka ürüne dönüşür</option></select></div>
      <div class="field t-thedef u-hidden"><label>Dönüştüğü ürün</label><select class="select" id="tHedef"><option value="">Seçin…</option>${secenek([...urunler.values()].filter((x) => ["paket", "dokme", "mamul"].includes(x.tur)).sort((a, b) => a.ad.localeCompare(b.ad, "tr")))}</select></div>
    </div>
    <div class="field"><label>Her satıra bir ürün <span class="u-text-soft" id="tIpucu"></span></label>
      <textarea class="input" id="tMetin" rows="8" style="font-family:var(--font-mono);font-size:13px;"></textarea></div>
    <div id="tOnizleme"></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
      <button class="btn btn-ghost" id="tKontrol">Önizle</button><button class="btn btn-primary" id="tKaydet" disabled>Ekle</button></div>`);
  const turGoster = () => {
    const t = root.querySelector("#tTur").value;
    root.querySelectorAll(".t-paket").forEach((x) => x.classList.toggle("u-hidden", t !== "paket"));
    root.querySelectorAll(".t-mamul").forEach((x) => x.classList.toggle("u-hidden", t !== "mamul"));
    root.querySelectorAll(".t-ayni").forEach((x) => x.classList.toggle("u-hidden", !["dokme", "mamul"].includes(t)));
    root.querySelector(".t-thedef").classList.toggle("u-hidden", root.querySelector("#tPk").value !== "hedef");
    root.querySelector("#tIpucu").textContent = t === "paket"
      ? "— sadece gramaj (250) ya da Ad ; gramaj ; Mikro kodu"
      : "— Ad ; Mikro kodu (Excel'den iki sütun yapıştırabilirsiniz)";
    root.querySelector("#tMetin").placeholder = t === "paket"
      ? "250\n500\nÇifte Kavrulmuş Lokum 1 kg ; 1000\nGüllü Lokum 250 g ; 250 ; 153.01.0042"
      : "Fındıklı Lokum\nGüllü Lokum ; 153.01.0040";
    root.querySelector("#tKaydet").disabled = true;
  };
  root.querySelector("#tTur").onchange = turGoster; root.querySelector("#tPk").onchange = turGoster; turGoster();
  root.querySelector("#tMetin").oninput = () => { root.querySelector("#tKaydet").disabled = true; };
  root.querySelector("#tKaynak").onchange = () => { root.querySelector("#tKaydet").disabled = true; };
  let hazirlar = [];
  const coz = () => {
    const tur = root.querySelector("#tTur").value, kaynakId = root.querySelector("#tKaynak").value, cigId = root.querySelector("#tCig").value;
    const kay = urunler.get(kaynakId);
    const gorulen = new Set();
    return root.querySelector("#tMetin").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((satir) => {
      const p = satir.split(/\s*[;\t|]\s*/).map((x) => x.trim());
      let ad = p[0], gram = 0, kod = "", sadeGramMi = false;
      if (tur === "paket") {
        const sadeGram = ad.match(/^(\d+(?:[.,]\d+)?)\s*(g|gr|gram)?$/i);
        if (sadeGram) { sadeGramMi = true; gram = sayi(sadeGram[1]); ad = kay ? `${kay.ad} ${sayiBicimle(gram)} g` : ""; kod = p[1] || ""; }
        else { gram = sayi(p[1]); kod = p[2] || ""; if (!gram) { const m = ad.match(/(\d+(?:[.,]\d+)?)\s*(kg|g|gr)\b/i); if (m) gram = sayi(m[1]) * (/kg/i.test(m[2]) ? 1000 : 1); } }
      } else kod = p[1] || "";
      ad = ad.replace(/\s+/g, " ");
      let hata = "";
      if (sadeGramMi && !kay) hata = "kaynak seçin";
      else if (!ad) hata = "ad boş";
      else if ([...urunler.values()].some((x) => norm(x.ad) === norm(ad))) hata = "zaten var";
      else if (gorulen.has(norm(ad))) hata = "listede iki kez";
      else if (["dokme", "mamul"].includes(tur) && root.querySelector("#tPk").value === "hedef" && !root.querySelector("#tHedef").value) hata = "dönüştüğü ürünü seçin";
      else if (tur === "paket" && root.querySelector("#tBirim").value === "adet" && !(gram > 0)) hata = "gramaj yok";
      gorulen.add(norm(ad));
      return { ad, tur, kod, gram, kaynakId: tur === "paket" ? kaynakId : "", cigId: tur === "mamul" ? cigId : "", hata };
    });
  };
  root.querySelector("#tKontrol").onclick = () => {
    hazirlar = coz();
    const iyi = hazirlar.filter((x) => !x.hata).length;
    root.querySelector("#tOnizleme").innerHTML = hazirlar.length ? `<div class="table-wrap hep" style="max-height:260px;overflow:auto;"><table class="data-table"><thead><tr><th>Ad</th><th>${hazirlar[0].tur === "paket" ? "Gramaj" : ""}</th><th>Mikro kodu</th><th></th></tr></thead><tbody>
      ${hazirlar.map((x) => `<tr><td>${kacisEt(x.ad)}</td><td>${x.tur === "paket" ? sayiBicimle(x.gram) + " g" : ""}</td><td class="cell-code">${kacisEt(x.kod)}</td>
        <td>${x.hata ? `<span class="badge badge-red">${x.hata}</span>` : '<span class="badge badge-green">eklenecek</span>'}</td></tr>`).join("")}</tbody></table></div>
      <div class="u-text-soft" style="font-size:12.5px;margin-top:6px;">${iyi} ürün eklenecek${hazirlar.length - iyi ? `, ${hazirlar.length - iyi} satır atlanacak` : ""}.</div>` : '<div class="u-text-soft">Satır yok.</div>';
    root.querySelector("#tKaydet").disabled = !iyi;
  };
  root.querySelector("#tKaydet").onclick = async (ev) => {
    const ekle = hazirlar.filter((x) => !x.hata);
    if (!ekle.length) return;
    ev.target.disabled = true;
    try {
      const kardes = [...urunler.values()].filter((x) => x.tur === ekle[0].tur && (ekle[0].kaynakId ? x.kaynakId === ekle[0].kaynakId : true));
      let sira = Math.max(0, ...kardes.map((x) => Number(x.sira) || 0).filter((n) => n < 900));
      const b = writeBatch(db);
      ekle.forEach((x) => {
        b.set(doc(db, K_URUN, slug(x.ad) || ("u-" + Date.now() + Math.random())), {
          ad: x.ad, tur: x.tur, birim: x.tur === "paket" ? root.querySelector("#tBirim").value : TURLER[x.tur].birim, stokKodu: x.kod, sira: (sira += 1), aktif: true,
          cigId: x.cigId, koliId: "", koliKg: 0, koliOtomatik: false, kaynakId: x.kaynakId, gramaj: x.tur === "paket" ? yuv(x.gram / 1000) : 0,
          ayniKodPaket: ["dokme", "mamul"].includes(x.tur) && root.querySelector("#tPk").value === "ayni",
          paketHedefId: ["dokme", "mamul"].includes(x.tur) && root.querySelector("#tPk").value === "hedef" ? root.querySelector("#tHedef").value : "",
          olusturma: serverTimestamp()
        });
      });
      await b.commit();
      kapat(); toast(`✅ ${ekle.length} ürün eklendi.`, "success");
    } catch (e) { ev.target.disabled = false; toast(e.code || e.message, "error"); }
  };
};

/* ---------------- GÜNLÜK FÖY ÇIKTISI (yazdır / resim) ---------------- */
function gunHesap(gun) {
  const bas = stokOnce(gun);
  const gunH = hareketler.filter((h) => h.gun === gun).sort((a, b) => (a.olusturma?.toMillis?.() || 0) - (b.olusturma?.toMillis?.() || 0));
  const kol = new Map();
  const k = (id) => { if (!kol.has(id)) kol.set(id, { giris: 0, uretilen: 0, kullanilan: 0, sevk: 0, duzeltme: 0 }); return kol.get(id); };
  for (const h of gunH) for (const s of h.satirlar || []) {
    const m = Number(s.miktar) || 0, x = k(s.urunId);
    if (h.tip === "giris" || h.tip === "acilis") x.giris += m;
    else if (h.tip === "sevk") x.sevk -= m;
    else if (h.tip === "duzeltme") x.duzeltme += m;
    else if (m > 0) x.uretilen += m; else x.kullanilan -= m;
  }
  const ur = gunH.filter((h) => h.tip === "uretim");
  const girdi = ur.reduce((t, h) => t + (h.ozet?.kullanilan || 0) + (h.ozet?.tuz || 0), 0), cikan = ur.reduce((t, h) => t + (h.ozet?.cikan || 0), 0);
  const pk = gunH.filter((h) => h.tip === "paketleme").reduce((t, h) => t + (h.ozet?.paketKg || 0), 0);
  const pkAdet = gunH.filter((h) => h.tip === "paketleme").reduce((t, h) => t + (h.ozet?.adet || 0), 0);
  const sv = gunH.filter((h) => h.tip === "sevk").reduce((t, h) => t + (h.satirlar || []).reduce((a, s) => a - kgKarsiligi(urunler.get(s.urunId), Number(s.miktar) || 0), 0), 0);
  return { bas, gunH, kol, girdi, cikan, fire: yuv(girdi - cikan), pk, pkAdet, sv };
}

function ciktiCiz() {
  const gun = $("gun").value || bugun(), d = gunHesap(gun), g = gunler.get(gun);
  const ad = (id) => kacisEt(urunler.get(id)?.ad || "(silinmiş)");
  const saat = (h) => { const t = h.olusturma?.toDate?.(); return t ? t.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }) : ""; };
  const n = (v) => (Math.abs(v) < 0.0005 ? "" : `<span class="${v < 0 ? "eksi" : ""}">${sayiBicimle(v)}</span>`);
  const sorumlu = [...new Set(d.gunH.map((h) => h.olusturan).filter(Boolean))].join(", ") || (ben.ad || "");

  const islemSatir = (h) => {
    const sat = h.satirlar || [];
    let detay = "", miktar = "", fire = "";
    if (h.tip === "uretim") {
      const o = h.ozet || {};
      detay = `${ad(o.cigId)} → ${sat.filter((s) => s.rol === "cikti").map((s) => `${ad(s.urunId)} <b>${sayiBicimle(s.miktar)} kg</b>`).join(", ")}`
        + (o.tuz ? `<br><small>Tuz ${sayiBicimle(o.tuz)} kg</small>` : "")
        + sat.filter((s) => s.rol === "ambalaj").map((s) => `<br><small>${ad(s.urunId)}: ${sayiBicimle(-s.miktar)} adet</small>`).join("");
      miktar = `${sayiBicimle(o.kullanilan)} kg`;
      fire = `${sayiBicimle(o.fire)} kg<br><small>%${sayiBicimle(o.firePct)}</small>`;
    } else if (h.tip === "paketleme") {
      const o = h.ozet || {};
      detay = o.toplu
        ? `<b>${ad(o.hedefId)} ${sayiBicimle(o.paketKg)} kg</b><br><small>${(o.kaynakId && o.kaynaklar || []).map((x) => `${ad(x.urunId)} ${sayiBicimle(x.kg)} kg`).join(" · ")}</small>`
        : o.ayniKod
        ? `${ad(o.kaynakId)} <b>${sayiBicimle(o.paketKg)} kg</b> paketlendi${o.adet ? ` (${sayiBicimle(o.adet)} paket)` : ""}${o.cesitler?.length ? "<br><small>" + o.cesitler.map((c) => `${ad(c.urunId)} ${sayiBicimle(c.kg)} kg${c.adet ? " (" + sayiBicimle(c.adet) + " pk)" : ""}`).join(" · ") + "</small>" : ""} <small>· stok üst kodda kalır</small>`
        : `${ad(o.kaynakId)} → ${sat.filter((s) => s.rol === "cikti").map((s) => `${ad(s.urunId)} <b>${sayiBicimle(s.miktar)} ${birimOf(urunler.get(s.urunId))}</b>${s.adet ? ` (${sayiBicimle(s.adet)} paket)` : ""}`).join(", ")}`
        + sat.filter((s) => s.rol === "ambalaj").map((s) => `<br><small>${ad(s.urunId)}: ${sayiBicimle(-s.miktar)} adet</small>`).join("");
      miktar = `${sayiBicimle(o.kullanilan)} kg`;
      fire = o.fark ? `${sayiBicimle(o.fark)} kg` : "";
    } else {
      detay = sat.map((s) => `${ad(s.urunId)} <b>${sayiBicimle(Math.abs(s.miktar))} ${birimOf(urunler.get(s.urunId))}</b>${h.tip === "duzeltme" ? (s.miktar > 0 ? " (fazla)" : " (eksik)") : ""}`).join("<br>");
    }
    const ek = [h.hedef ? "→ " + kacisEt(h.hedef) : "", h.tedarikci ? kacisEt(h.tedarikci) : "", h.aciklama ? kacisEt(h.aciklama) : ""].filter(Boolean).join(" · ");
    return `<tr><td>${saat(h)}</td><td><span class="cf-rozet ${h.tip}">${TIP_AD[h.tip]}</span></td><td>${detay}${ek ? `<br><small style="color:#666">${ek}</small>` : ""}</td>
      <td class="s">${miktar}</td><td class="s">${fire}</td></tr>`;
  };

  let stokHtml = "";
  if ($("ciktiStok").checked) {
    const hepsi = $("ciktiSifir").checked;
    let bekleyenBaslik = "";
    const satirlar = siraliUrunler().map((r) => {
      if (r.baslik) { bekleyenBaslik = `<tr class="grp"><td colspan="8">${kacisEt(r.baslik)}</td></tr>`; return ""; }
      const u = r.u, x = d.kol.get(u.id) || { giris: 0, uretilen: 0, kullanilan: 0, sevk: 0, duzeltme: 0 };
      const b = d.bas.get(u.id) || 0, son = yuv(b + x.giris + x.uretilen - x.kullanilan - x.sevk + x.duzeltme);
      const hareketli = d.kol.has(u.id);
      if (!hepsi && !hareketli && !b && !son) return "";
      if (!hepsi && !hareketli && u.aktif === false) return "";
      const bb = bekleyenBaslik; bekleyenBaslik = "";
      return bb + `<tr><td>${r.seviye ? "→ " : ""}${u.tur === "cig" ? "<b>" + kacisEt(u.ad) + "</b>" : kacisEt(u.ad)}</td><td class="s">${n(b)}</td><td class="s">${n(x.giris)}</td>
        <td class="s">${n(x.uretilen)}</td><td class="s">${n(x.kullanilan)}</td><td class="s">${n(x.sevk)}</td><td class="s">${n(x.duzeltme)}</td>
        <td class="s"><b>${n(son) || "0"}</b> <small>${birimOf(u)}</small></td></tr>`;
    }).join("");
    stokHtml = `<div class="cf-h2">Stok durumu</div>
      <table class="cf-tablo"><thead><tr><th>Ürün</th><th class="s">Gün başı</th><th class="s">Giriş</th><th class="s">Üretilen</th><th class="s">Kullanılan</th><th class="s">Sevk</th><th class="s">Düzeltme</th><th class="s">Gün sonu</th></tr></thead>
      <tbody>${satirlar}</tbody></table>`;
  }

  $("ciktiSayfa").innerHTML = `
    <div class="cf-ust">
      <div class="cf-logo"></div>
      <div class="cf-baslik"><h1>FABRİKA GÜNLÜK ÜRETİM FÖYÜ</h1><div>Sorumlu: ${kacisEt(sorumlu)}</div></div>
      <div class="cf-tarih"><b>${gunYaz(gun)}</b>${g?.kapali ? `Gün kapatıldı · ${kacisEt(g.kapatan || "")}` : "Gün açık"}</div>
    </div>
    <div class="cf-ozet">
      <div><b>${sayiBicimle(d.cikan)} kg</b><span>Kavrulan mamul</span></div>
      <div><b>${sayiBicimle(d.fire)} kg</b><span>Fire${d.girdi ? " · %" + sayiBicimle(d.fire / d.girdi * 100) : ""}</span></div>
      <div><b>${sayiBicimle(d.pk)} kg</b><span>Paketlenen${d.pkAdet ? " · " + sayiBicimle(d.pkAdet) + " paket" : ""}</span></div>
      <div><b>${sayiBicimle(d.sv)} kg</b><span>Sevk edilen</span></div>
    </div>
    <div class="cf-h2">Yapılan işlemler</div>
    ${d.gunH.length ? `<table class="cf-tablo"><thead><tr><th style="width:46px">Saat</th><th style="width:92px">İşlem</th><th>Ayrıntı</th><th class="s" style="width:80px">Kullanılan</th><th class="s" style="width:70px">Fire</th></tr></thead>
      <tbody>${d.gunH.map(islemSatir).join("")}</tbody></table>` : '<div style="font-size:12.5px;color:#666">Bu gün için işlem yok.</div>'}
    ${stokHtml}
    <div class="cf-imza"><div>Hazırlayan</div><div>Kontrol eden</div></div>
    <div class="cf-alt"><span>Tuğlubey · Depomax</span><span>Çıktı: ${new Date().toLocaleString("tr-TR")}</span></div>`;
}

$("ciktiBtn").onclick = () => { ciktiCiz(); $("cikti").classList.remove("u-hidden"); document.body.style.overflow = "hidden"; };
$("ciktiKapat").onclick = () => { $("cikti").classList.add("u-hidden"); document.body.style.overflow = ""; };
$("ciktiStok").onchange = ciktiCiz; $("ciktiSifir").onchange = ciktiCiz;
$("ciktiYazdir").onclick = () => window.print();
$("ciktiPng").onclick = async (ev) => {
  ev.target.disabled = true;
  try {
    if (!window.html2canvas) {
      await new Promise((ok, red) => { const s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"; s.onload = ok; s.onerror = red; document.head.appendChild(s); });
    }
    const el = $("ciktiSayfa");
    const eski = el.style.cssText;
    el.style.width = "794px"; el.style.maxWidth = "none"; el.style.boxShadow = "none";
    const canvas = await window.html2canvas(el, { scale: 2, backgroundColor: "#ffffff", useCORS: true });
    el.style.cssText = eski;
    const a = document.createElement("a");
    a.download = `fabrika-foy-${$("gun").value || bugun()}.png`;
    a.href = canvas.toDataURL("image/png");
    a.click();
  } catch (e) { toast("Resim oluşturulamadı: " + (e?.message || e), "error"); }
  finally { ev.target.disabled = false; }
};
