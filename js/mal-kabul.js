// ============================================================================
// MAL KABUL — merkez depo (99) ve fabrika (102)
//   1) Firma + irsaliye (fotoğraf), Mikro'daki bekleyen alış siparişini seç
//   2) Gelen ürünleri say: sipariş / irsaliye / sayılan karşılaştırması, hasarlı-eksik-fazla
//   3) Palet etiketi (Argox 10x10 / 6x8), barkod öğrenme, barkodsuz ürüne iç barkod (20...)
//   4) Merkezde depocu "Rafa yerleştir"den paleti rafa koyar; fabrikada üretim föyüne giriş yazılır
//   5) Admin farklara karar verip onaylar -> sunucu (mikro_malkabul.py) giriş irsaliyesini Mikro'ya yazar
//      (e-irsaliye no -> seri ABC26 sıra 123; kâğıt -> DP / FBR). Fora'dan girilmişse yazmaz, karşılaştırır.
// Veri: malKabulleri/{id}, malKabulSorgulari/{id} (Mikro'ya soru-cevap)
// ============================================================================
import { auth, signOut, sayfaKorumasi, db } from "./firebase.js";
import {
  collection, doc, addDoc, updateDoc, deleteDoc, getDoc, getDocs, setDoc, onSnapshot, query, where, serverTimestamp, runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { etiketCiz, cihazdanYazdir, argoxaGonder, icBarkod, BOYUTLAR } from "./etiket.js?v=20261227";
import { raflariDinle, rafKalemiEkle, rafKalemiGuncelle, rafHareketiKaydet, katalogDinle } from "./veri.js?v=20261219";
import { arayuzHazirla, toast, onayIste, girdiIste, kacisEt, sayiBicimle, BarkodTarayici } from "./utils.js";

/* Türkçe sayı: "1.250,5" -> 1250.5 · "12,5" -> 12.5 · "12.5" -> 12.5 · "1.250" -> 1250 (nokta + tam 3 hane = binlik) */
function ondalikOku(v) {
  let t = String(v ?? "").trim().replace(/\s/g, "");
  if (!t) return 0;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
  const x = parseFloat(t);
  return isNaN(x) ? 0 : x;
}

arayuzHazirla();
const $ = (id) => document.getElementById(id);
const K = "malKabulleri", K_SORGU = "malKabulSorgulari";
const DEPO_AD = { 99: "Merkez depo", 102: "Fabrika" };
const DURUM = {
  taslak: ["Taslak", "badge-gray"], duzeltme: ["Düzeltme istendi", "badge-red"],
  onay_bekliyor: ["Onay bekliyor", "badge-amber"], onaylandi: ["Onaylandı", "badge-green"]
};
const RED_NEDEN = ["Hasarlı / kırık", "Bozuk / küflü", "SKT yakın / geçmiş", "Yanlış ürün", "Ambalaj sorunu", "Diğer"];

const bugun = () => new Date().toLocaleDateString("sv-SE");
const gunYaz = (g) => { if (!g) return ""; const [y, a, d] = String(g).slice(0, 10).split("-"); return `${d}.${a}.${y}`; };
const tarihYaz = (v) => { const d = v?.toDate ? v.toDate() : v ? new Date(v) : null; return d && !isNaN(d) ? d.toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""; };
const yuv = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const sayiMi = (v) => v !== null && v !== undefined && v !== "" && !isNaN(Number(v));
const yeniId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const trBuyuk = (s) => String(s || "").replace(/i/g, "İ").replace(/ı/g, "I").toUpperCase();
// Arama için harf katlama: i/ı/İ/I, ş/s, ğ/g, ü/u, ö/o, ç/c aynı sayılır (ekranda yazıldığı gibi görünür)
const norm = (s) => String(s || "").toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/ş/g, "s").replace(/ğ/g, "g")
  .replace(/ü/g, "u").replace(/ö/g, "o").replace(/ç/g, "c").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const n = (v) => sayiBicimle(yuv(v));
const rozet = (d) => { const x = DURUM[d] || [d, "badge-gray"]; return `<span class="badge ${x[1]}">${x[0]}</span>`; };
const zeminMi = (raf) => /ORTA/.test(trBuyuk(raf?.ad));
const TOLERANS = 0.03;      // %3'e kadar fark "küçük" (sarı), üstü "büyük" (kırmızı, admin karar verir)
const E_BELGE = /^([A-Z0-9]{3})(20\d{2})(\d{9})$/;
const belgeTemiz = (v) => String(v || "").replace(/\s+/g, "").toUpperCase();
function evrakNoCoz(no) { const m = belgeTemiz(no).match(E_BELGE); return m && Number(m[3]) ? { seri: m[1] + m[2].slice(2), sira: Number(m[3]) } : null; }
function seviye(ref, say) {
  const f = Math.abs(say - ref);
  if (f < 0.0005) return "yok";
  return ref > 0 && f / ref <= TOLERANS ? "kucuk" : "buyuk";
}
const netMiktar = (k) => yuv((Number(k.sayilan) || 0) - (k.redTip === "geri" ? Number(k.red) || 0 : 0));

let ben = null, admin = false, depo = 99, sekme = "acik";
let kabuller = [], kabulDinle = null, katalog = [], raflar = [], fabUrunler = [], fabDinle = null;
let form = null;            // düzenlenen kabul
let mikroYaz = false;       // sunucu ayarı: true = onaydan sonra Mikro'ya yazar, false = Fora'yla karşılaştırır
let barkodMap = new Map();  // barkod -> {kod, ad, birim}  (öğrenilen + iç barkodlar, sadece Depomax'ta)
let sipCache = {};          // depo|tum -> {t, liste}

/* ---------------- Başlat ---------------- */
let basladi = false;
sayfaKorumasi(["depocu", "fabrika", "admin"], (k) => {
  if (basladi) return; basladi = true;
  ben = k; admin = k.rol === "admin";
  $("kullaniciAdi").textContent = k.ad || ""; $("rolEtiketi").textContent = k.rol;
  depo = k.rol === "fabrika" ? 102 : 99;
  if (admin) {
    $("depoSec").classList.remove("u-hidden");
    try { depo = Number(localStorage.getItem("malKabulDepo")) || 99; } catch (e) { /* yok */ }
    $("depoSec").value = String(depo);
    $("depoSec").onchange = () => { depo = Number($("depoSec").value); try { localStorage.setItem("malKabulDepo", depo); } catch (e) { /* yok */ } depoDegisti(); };
  }
  if (k.rol === "fabrika") {
    $("rafLink").href = "fabrika-uretim.html"; $("rafLink").textContent = "Üretim Föyü";
  }
  katalogDinle((l) => { katalog = l.filter((u) => u.aktif !== false); });
  onSnapshot(doc(db, K_SORGU, "_ayar"), (sn) => { mikroYaz = !!sn.data()?.yaz; if (form) belgeIpucu(); }, () => {});
  onSnapshot(collection(db, "barkodlar"), (sn) => {
    barkodMap = new Map(sn.docs.filter((d) => d.id !== "_sayac").map((d) => [d.id, d.data()]));
  }, () => {});
  raflariDinle((l) => { raflar = l.sort((a, b) => String(a.ad).localeCompare(String(b.ad), "tr", { numeric: true })); if (form) kalemleriCiz(); });
  depoDegisti();
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };

function depoDegisti() {
  $("altBaslik").textContent = `${DEPO_AD[depo]} (${depo}) · Firmadan gelen malı siparişle ve irsaliyeyle karşılaştırarak sayın` + (depo === 99 ? ", rafa yerleştirin." : ", föye giriş olarak işlensin.");
  if (kabulDinle) kabulDinle();
  kabulDinle = onSnapshot(query(collection(db, K), where("depo", "==", depo)), (s) => {
    kabuller = s.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.olusturmaTarihi?.seconds || 9e12) - (a.olusturmaTarihi?.seconds || 9e12));
    ciz();
  }, (e) => { $("listeBlok").innerHTML = `<div class="u-text-soft">Okunamadı: ${kacisEt(e.code || e.message)}. Firestore kurallarına malKabulleri eklendi mi?</div>`; });
  if (fabDinle) { fabDinle(); fabDinle = null; fabUrunler = []; }
  if (depo === 102) {
    fabDinle = onSnapshot(collection(db, "fabrikaUrunleri"), (s) => {
      fabUrunler = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((u) => u.aktif !== false)
        .sort((a, b) => String(a.ad).localeCompare(String(b.ad), "tr"));
      if (form) kalemleriCiz();
    }, () => { fabUrunler = []; });
  }
  if (form && form.depo !== depo) formKapat(true);
  if (sekme === "siparis") siparisSekmesi();
}

document.querySelectorAll("[data-sekme]").forEach((b) => b.onclick = async () => {
  if (form && !(await formKapat())) return;
  sekme = b.dataset.sekme;
  document.querySelectorAll("[data-sekme]").forEach((x) => x.classList.toggle("is-active", x === b));
  ciz();
});
$("ara").oninput = () => ciz();

function ciz() {
  ozetCiz();
  const goster = (id) => ["listeBlok", "siparisBlok", "raporBlok", "formBlok"].forEach((b) => $(b).classList.toggle("u-hidden", b !== id));
  if (form) { goster("formBlok"); return; }
  if (sekme === "siparis") { goster("siparisBlok"); siparisSekmesi(); return; }
  if (sekme === "rapor") { goster("raporBlok"); raporCiz(); return; }
  if (sekme === "yerlestir") { goster("listeBlok"); yerlestirCiz(); return; }
  goster("listeBlok"); listeCiz();
}

/* ---------------- Mikro'ya soru (sunucudaki işçi cevaplar) ---------------- */
function mikroSor(tip, veri = {}, sure = 25000) {
  return new Promise(async (coz, red) => {
    let ref, dur = null, bitti = false;
    const bitir = (f, v, sil) => { if (bitti) return; bitti = true; clearTimeout(z); if (dur) dur(); f(v); if (sil) deleteDoc(ref).catch(() => {}); };
    const z = setTimeout(() => bitir(red, new Error("Mikro sunucusu cevap vermedi. Merkezdeki bilgisayar ve Mikro köprüsü açık mı?")), sure);
    try {
      ref = await addDoc(collection(db, K_SORGU), { tip, ...veri, depoNo: depo, isteyen: ben.ad || ben.uid, tarih: serverTimestamp(), sorgu: { durum: "bekliyor" } });
    } catch (e) { bitti = true; clearTimeout(z); red(e); return; }
    dur = onSnapshot(ref, (s) => {
      const q = s.data()?.sorgu || {};
      if (q.durum === "tamam") bitir(coz, q.sonuc || {}, true);
      else if (q.durum === "hata") bitir(red, new Error(q.mesaj || "Mikro sorgusu yapılamadı."), true);
    });
  });
}
async function siparisleriGetir(tum = false, zorla = false) {
  const a = tum ? "tum" : String(depo);
  const c = sipCache[a];
  if (!zorla && c && Date.now() - c.t < 5 * 60 * 1000) return c.liste;
  const s = await mikroSor("siparisler", tum ? {} : { depo });
  sipCache[a] = { t: Date.now(), liste: s.siparisler || [] };
  return sipCache[a].liste;
}

/* ---------------- Özet ---------------- */
function ozetCiz() {
  const acik = kabuller.filter((x) => x.durum === "taslak" || x.durum === "duzeltme");
  const onay = kabuller.filter((x) => x.durum === "onay_bekliyor");
  const bugunku = kabuller.filter((x) => x.kabulGunu === bugun() && x.durum !== "taslak");
  const fark = kabuller.filter((x) => x.mikroIrsaliye?.farkVar && x.mikroIrsaliye?.durum === "mikroda_var");
  const yok = kabuller.filter((x) => x.mikroIrsaliye?.durum === "mikroda_yok");
  $("sayAcik").textContent = acik.length; $("sayOnay").textContent = onay.length;
  const rb = depo === 99 ? rafBekleyenler().length : 0;
  $("sayYerlestir").textContent = rb; $("yerlestirSekme").classList.toggle("u-hidden", depo !== 99);
  $("ozet").innerHTML = [["Bugün kabul", bugunku.length], ["Onay bekleyen", onay.length], ...(depo === 99 ? [["Rafa yerleşmedi", rb]] : []), ["Mikro'da fark", fark.length], ["Mikro'ya girilmemiş", yok.length]]
    .map(([e, s]) => `<div class="kutu"><div class="sayi">${s}</div><div class="etiket">${e}</div></div>`).join("");
}

/* ---------------- Liste ---------------- */
const aramaUyar = (x, a) => !a || norm([x.firmaAd, x.firmaKod, x.irsaliyeNo, ...(x.kalemler || []).map((k) => k.ad + " " + k.kod)].join(" ")).includes(a);
function kodOzet(x) {     // stok koduna göre: sipariş / irsaliye / sayılan / red / mikro
  const m = new Map();
  for (const k of x.kalemler || []) {
    const a = k.kod || "ad:" + k.ad;
    if (!m.has(a)) m.set(a, { kod: k.kod, ad: k.ad, birim: k.birim, sip: 0, sipVar: false, irs: 0, irsVar: false, say: 0, sayVar: false, red: 0, geri: 0, raf: [] });
    const o = m.get(a);
    if (k.siparis?.length || sayiMi(k.siparisKalan)) { o.sip += Number(k.siparisKalan) || 0; o.sipVar = o.sipVar || !!k.siparis?.length; }
    if (sayiMi(k.irsaliye)) { o.irs += Number(k.irsaliye); o.irsVar = true; }
    if (sayiMi(k.sayilan)) { o.say += Number(k.sayilan); o.sayVar = true; }
    o.red += Number(k.red) || 0;
    if (k.redTip === "geri") o.geri += Number(k.red) || 0;
    const rk = (x.rafKayitlari || []).find((r) => r.kid === k.kid);
    const rid = rk?.rafId || k.rafId;
    if (rid) o.raf.push(raflar.find((r) => r.id === rid)?.ad || rk?.rafAd || k.rafAd || "");
  }
  for (const o of m.values()) o.mikro = yuv(o.say - o.geri);
  return [...m.values()];
}
function farkSayisi(x) {
  let eksik = 0, fazla = 0, red = 0;
  for (const o of kodOzet(x)) {
    const ref = o.irsVar ? o.irs : o.sipVar ? o.sip : null;
    if (ref !== null && o.sayVar) { if (o.say < ref - 0.0005) eksik++; else if (o.say > ref + 0.0005) fazla++; }
    if (o.red > 0) red++;
  }
  return { eksik, fazla, red };
}
function mikroYazi(x) {
  const m = x.mikroIrsaliye;
  if (!m) return "";
  if (m.durum === "bekliyor" || m.durum === "isleniyor") return `<span class="badge badge-blue">Mikro'da aranıyor…</span>`;
  if (m.durum === "mikroda_var") return `<span class="badge ${m.farkVar ? "badge-red" : "badge-green"}">Mikro: ${kacisEt(m.evrak)}${m.farkVar ? " · FARK VAR" : " · aynı"}</span>`;
  if (m.durum === "mikroda_yok") return `<span class="badge badge-amber">Mikro'ya henüz girilmedi</span>`;
  if (m.durum === "tamam") return `<span class="badge badge-green">Mikro'ya yazıldı: ${kacisEt(m.evrak)}</span>`;
  if (m.durum === "hata") return `<span class="badge badge-red" title="${kacisEt(m.mesaj || "")}">Mikro hatası</span>`;
  return "";
}
function listeCiz() {
  const a = norm($("ara").value);
  const durumlar = { acik: ["taslak", "duzeltme"], onay: ["onay_bekliyor"], gecmis: ["onaylandi"] }[sekme] || [];
  let l = kabuller.filter((x) => durumlar.includes(x.durum) && aramaUyar(x, a));
  if (sekme === "gecmis") l = l.slice(0, 150);
  if (!l.length) {
    $("listeBlok").innerHTML = `<div class="empty-state"><div class="empty-state__title">${{ acik: "Açık mal kabul yok", onay: "Onay bekleyen yok", gecmis: "Onaylanan kabul yok" }[sekme]}</div>
      <div class="empty-state__text">${sekme === "acik" ? "Gelen mal için \"+ Yeni mal kabul\"e ya da Bekleyen siparişler sekmesinden siparişe basın." : ""}</div></div>`;
    return;
  }
  $("listeBlok").innerHTML = l.map((x) => {
    const f = farkSayisi(x);
    const fark = [f.eksik ? `<span class="badge badge-red">${f.eksik} eksik</span>` : "", f.fazla ? `<span class="badge badge-blue">${f.fazla} fazla</span>` : "",
      f.red ? `<span class="badge badge-red">${f.red} hasarlı/red</span>` : ""].join(" ");
    const duzenle = (x.durum === "taslak" || x.durum === "duzeltme" || (admin && x.durum === "onay_bekliyor"));
    return `<div class="mk ${x.durum}">
      <div class="mk-ust">
        <div style="flex:1;min-width:240px;">
          <div class="mk-ad">${kacisEt(x.firmaAd || "Firma seçilmedi")} ${rozet(x.durum)} ${mikroYazi(x)}</div>
          <div class="mk-alt">İrsaliye <b class="u-mono">${kacisEt(x.irsaliyeNo || "—")}</b> · ${gunYaz(x.irsaliyeTarihi)} · kabul ${gunYaz(x.kabulGunu)} · ${(x.kalemler || []).length} kalem
            ${x.siparisler?.length ? " · sipariş " + kacisEt(x.siparisler.join(", ")) : ""} · ${kacisEt(x.tamamlayan || x.olusturan || "")}</div>
          <div class="mk-alt" style="margin-top:5px;">${fark || '<span class="badge badge-green">Fark yok</span>'}
            ${depo === 99 && x.durum !== "taslak" ? ((n2) => n2 ? ` <span class="badge badge-red">${n2} palet rafa yerleşmedi</span>` : ' <span class="badge badge-gray">Rafa yerleşti</span>')(rafBekleyenler([x]).length) : ""}
            ${depo === 102 && x.foyHareketId ? ' <span class="badge badge-gray">Föye işlendi</span>' : ""}</div>
          ${x.durum === "duzeltme" && x.redNotu ? `<div class="mk-alt" style="color:var(--color-red);margin-top:4px;">Admin notu: ${kacisEt(x.redNotu)}</div>` : ""}
          ${x.mikroIrsaliye?.durum === "hata" ? `<div class="mk-alt" style="color:var(--color-red);margin-top:4px;">Mikro: ${kacisEt(x.mikroIrsaliye.mesaj || "")}</div>` : ""}
        </div>
        ${x.foto ? `<img class="foto-k" src="${x.foto}" data-foto="${x.id}" alt="İrsaliye" />` : ""}
      </div>
      <div class="mk-btn" style="margin-top:10px;">
        <button class="btn btn-ghost btn-sm" data-detay="${x.id}">Detay</button>
        ${duzenle ? `<button class="btn btn-ghost btn-sm" data-duzenle="${x.id}">${x.durum === "onay_bekliyor" ? "Düzenle" : "Devam et"}</button>` : ""}
        ${x.durum !== "taslak" ? `<button class="btn btn-ghost btn-sm" data-etiket="${x.id}">🏷 Etiket</button>` : ""}
        ${admin && x.durum === "onay_bekliyor" ? `<button class="btn btn-primary btn-sm" data-onay="${x.id}">Kontrol et / onayla</button>` : ""}
        ${admin && x.durum === "onaylandi" && ["mikroda_yok", "mikroda_var", "hata"].includes(x.mikroIrsaliye?.durum) ? `<button class="btn btn-ghost btn-sm" data-tekrar="${x.id}">${x.mikroIrsaliye?.durum === "hata" ? "↻ Mikro'ya tekrar gönder" : "↻ Mikro'da tekrar ara"}</button>` : ""}
      </div></div>`;
  }).join("");
  const bul = (id) => kabuller.find((x) => x.id === id);
  $("listeBlok").querySelectorAll("[data-detay]").forEach((b) => b.onclick = () => detayModal(bul(b.dataset.detay)));
  $("listeBlok").querySelectorAll("[data-duzenle]").forEach((b) => b.onclick = () => formAc(bul(b.dataset.duzenle)));
  $("listeBlok").querySelectorAll("[data-onay]").forEach((b) => b.onclick = () => onayModal(bul(b.dataset.onay)));
  $("listeBlok").querySelectorAll("[data-foto]").forEach((b) => b.onclick = () => fotoGoster(bul(b.dataset.foto)?.foto));
  $("listeBlok").querySelectorAll("[data-etiket]").forEach((b) => b.onclick = () => etiketModal(bul(b.dataset.etiket)));
  $("listeBlok").querySelectorAll("[data-tekrar]").forEach((b) => b.onclick = async () => {
    await updateDoc(doc(db, K, b.dataset.tekrar), { "mikroIrsaliye.durum": "bekliyor", "mikroIrsaliye.mesaj": "" });
    toast("Mikro'ya tekrar gönderildi…", "info");
  });
}

function fotoGoster(src) {
  if (!src) return;
  const root = $("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:900px;text-align:center;">
    <img src="${src}" style="max-width:100%;max-height:78vh;border-radius:8px;" alt="İrsaliye" />
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Kapat</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
}

/* ---------------- Karşılaştırma tablosu (detay + onay) ---------------- */
function karsilastirmaTablo(x) {
  const ozet = kodOzet(x);
  const hucre = (a, b) => { if (!(a.v && b.v)) return ""; const f = yuv(a.n - b.n); return Math.abs(f) < 0.0005 ? "" : `<span class="${f < 0 ? "eksi" : "arti"}"> (${f > 0 ? "+" : ""}${n(f)})</span>`; };
  return `<div class="table-wrap"><table class="data-table kucuk-tablo">
    <thead><tr><th>Kod</th><th>Ürün</th><th class="sayi-h">Sipariş kalan</th><th class="sayi-h">İrsaliye</th><th class="sayi-h">Sayılan</th><th class="sayi-h">Hasarlı / red</th><th class="sayi-h">Mikro'ya</th>${x.depo === 99 ? "<th>Raf</th>" : ""}</tr></thead>
    <tbody>${ozet.map((o) => {
      const ref = o.irsVar ? o.irs : o.sipVar ? o.sip : null;
      const sv = ref !== null && o.sayVar ? seviye(ref, o.say) : "yok";
      const cls = !o.sayVar ? "" : o.red > 0 || sv === "buyuk" ? "row-missing" : sv === "kucuk" ? "row-checked" : "row-done";
      return `<tr class="${cls}"><td class="u-mono">${kacisEt(o.kod || "—")}</td><td>${kacisEt(o.ad)} <span class="u-text-soft">${kacisEt(o.birim || "")}</span></td>
        <td class="sayi-h">${o.sipVar ? n(o.sip) : "—"}</td>
        <td class="sayi-h">${o.irsVar ? n(o.irs) + hucre({ v: o.irsVar, n: o.irs }, { v: o.sipVar, n: o.sip }) : "—"}</td>
        <td class="sayi-h"><b>${o.sayVar ? n(o.say) : "—"}</b>${hucre({ v: o.sayVar, n: o.say }, o.irsVar ? { v: true, n: o.irs } : { v: o.sipVar, n: o.sip })}</td>
        <td class="sayi-h">${o.red ? n(o.red) + (o.geri ? ` <span class="u-text-soft">(${n(o.geri)} geri)</span>` : "") : ""}</td>
        <td class="sayi-h">${n(o.mikro)}</td>${x.depo === 99 ? `<td>${kacisEt(o.raf.filter(Boolean).join(", "))}</td>` : ""}</tr>`;
    }).join("")}</tbody></table></div>`;
}
function mikroKarsiTablo(m) {
  if (!m?.karsilastirma?.length) return "";
  return `<div style="margin-top:12px;"><b>Mikro'daki evrak ${kacisEt(m.evrak)}</b> <span class="u-text-soft">(${gunYaz(m.mikroTarih)}${m.mikroBelgeNo ? ", belge " + kacisEt(m.mikroBelgeNo) : ""}, ${m.eslesme === "belge" ? "belge no ile" : "tarih ve ürünlerle"} eşleşti)</span>
    <div class="table-wrap" style="margin-top:6px;"><table class="data-table kucuk-tablo"><thead><tr><th>Kod</th><th>Ürün</th><th class="sayi-h">Kabul (sayılan)</th><th class="sayi-h">Mikro'da girilen</th><th class="sayi-h">Fark</th></tr></thead>
    <tbody>${m.karsilastirma.map((r) => `<tr class="${Math.abs(r.fark) > 0.0005 ? "row-missing" : ""}"><td class="u-mono">${kacisEt(r.kod)}</td><td>${kacisEt(r.ad || "")}</td>
      <td class="sayi-h">${n(r.kabul)}</td><td class="sayi-h">${n(r.mikro)}</td><td class="sayi-h">${Math.abs(r.fark) > 0.0005 ? `<b class="${r.fark < 0 ? "eksi" : "arti"}">${r.fark > 0 ? "+" : ""}${n(r.fark)}</b>` : "✓"}</td></tr>`).join("")}</tbody></table></div>
    ${m.farkVar ? '<div class="u-text-soft" style="font-size:12.5px;margin-top:4px;">Fark: Mikro\'ya Fora\'dan girilen miktar sayılandan farklı. Mikro\'daki evrakı düzeltin; 3 gün boyunca 15 dakikada bir tekrar karşılaştırılır.</div>' : ""}</div>`;
}

function detayModal(x) {
  if (!x) return;
  const root = $("modalRoot");
  const m = x.mikroIrsaliye;
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:960px;">
    <h3>${kacisEt(x.firmaAd || "")} <span class="u-text-soft u-mono" style="font-size:13px;">${kacisEt(x.firmaKod || "")}</span> ${rozet(x.durum)} ${mikroYazi(x)}</h3>
    <div class="mk-alt">İrsaliye <b class="u-mono">${kacisEt(x.irsaliyeNo || "—")}</b> · ${gunYaz(x.irsaliyeTarihi)} · kabul ${gunYaz(x.kabulGunu)} · ${DEPO_AD[x.depo]}
      ${x.arac ? " · araç " + kacisEt(x.arac) : ""}${x.not ? " · " + kacisEt(x.not) : ""}</div>
    <div class="mk-alt">Sayan: ${kacisEt(x.tamamlayan || x.olusturan || "")} ${tarihYaz(x.tamamlamaTarihi)}${x.onaylayan ? " · onaylayan " + kacisEt(x.onaylayan) + " " + tarihYaz(x.onayTarihi) : ""}</div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;">
      ${x.foto ? `<img src="${x.foto}" style="max-width:240px;border-radius:8px;cursor:zoom-in;" id="dFoto" alt="İrsaliye" />` : ""}
      <div style="flex:1;min-width:320px;">${karsilastirmaTablo(x)}${hasarListesi(x)}${kararListesi(x)}${mikroKarsiTablo(m)}
        ${m?.durum === "tamam" ? `<div style="margin-top:8px;font-size:12.5px;">Mikro'ya giriş irsaliyesi: <b class="u-mono">${kacisEt(m.evrak)}</b>${m.toplamTutar ? ` · ${sayiBicimle(m.toplamTutar)} ₺` : ""}${m.kapatilanSiparis?.length ? ` · ${m.kapatilanSiparis.length} sipariş satırı kapatıldı` : ""}</div>` : ""}
        ${m?.durum === "hata" ? `<div style="color:var(--color-red);margin-top:8px;">Mikro hatası: ${kacisEt(m.mesaj || "")}</div>` : ""}
        ${m?.durum === "tamam" && m.uyarilar?.length ? `<div class="u-text-soft" style="margin-top:8px;font-size:12.5px;">${m.uyarilar.map(kacisEt).join("<br>")}</div>` : ""}</div>
    </div>
    <div class="modal__actions">
      ${admin && (x.durum === "taslak" || x.durum === "duzeltme") ? '<button class="btn btn-danger" data-role="sil">Sil</button>' : ""}
      ${x.durum !== "taslak" ? '<button class="btn btn-ghost" data-role="etiket">🏷 Etiket</button>' : ""}
      <button class="btn btn-ghost" data-role="excel">⬇ Excel</button><button class="btn btn-ghost" data-role="iptal">Kapat</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  if (root.querySelector('[data-role="etiket"]')) root.querySelector('[data-role="etiket"]').onclick = () => etiketModal(x);
  root.querySelector('[data-role="excel"]').onclick = () => excelIndir([x], `mal_kabul_${(x.firmaAd || "").slice(0, 20)}_${x.irsaliyeNo || x.id}`);
  if ($("dFoto")) $("dFoto").onclick = () => window.open(x.foto, "_blank");
  const sil = root.querySelector('[data-role="sil"]');
  if (sil) sil.onclick = async () => {
    if (x.rafIslendi || x.rafKayitlari?.length) { toast("Rafa işlenmiş kabul silinemez.", "error"); return; }
    if (!(await onayIste({ baslik: "Sil", metin: "Bu mal kabul kaydı silinsin mi?", onayMetni: "Sil", tehlikeli: true }))) return;
    await deleteDoc(doc(db, K, x.id)); kapat(); toast("Silindi.", "info");
  };
}
const KARAR_AD = { kabul: "Fazla kabul edildi (siparişsiz satır)", iade: "Fazla iade edilecek (Mikro'ya girmedi)", acik: "Sipariş açık kaldı (gerisi gelecek)", kapat: "Sipariş kapatıldı (gerisi gelmeyecek)", tamam: "Fark onaylandı" };
function kararListesi(x) {
  const l = Object.entries(x.kararlar || {});
  if (!l.length) return "";
  const ad = new Map((x.kalemler || []).map((k) => [k.kod, k.ad]));
  return `<div style="margin-top:8px;font-size:12.5px;"><b>Admin kararları:</b> ${l.map(([kod, kr]) => `${kacisEt(ad.get(kod) || kod)}: ${KARAR_AD[kr.tip] || kr.tip}${kr.tip === "iade" ? ` (${n(kr.iade)})` : ""}`).join("; ")}</div>`;
}
function hasarListesi(x) {
  const l = (x.kalemler || []).filter((k) => Number(k.red) > 0);
  if (!l.length) return "";
  return `<div style="margin-top:10px;font-size:12.5px;"><b>Hasarlı / red:</b> ${l.map((k) => `${kacisEt(k.ad)} ${n(k.red)} ${kacisEt(k.birim || "")} — ${kacisEt(k.redNeden || "")} (${k.redTip === "geri" ? "araçla geri gönderildi, Mikro'ya girmez" : "rafta iade bekliyor"})`).join("; ")}</div>`;
}

/* ---------------- Admin onay ---------------- */
function onayModal(x) {
  if (!x) return;
  const root = $("modalRoot");
  const f = farkSayisi(x);
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:960px;">
    <h3>Kontrol: ${kacisEt(x.firmaAd)} · irsaliye ${kacisEt(x.irsaliyeNo || "—")}</h3>
    <div class="mk-alt">${gunYaz(x.irsaliyeTarihi)} · ${DEPO_AD[x.depo]} · sayan ${kacisEt(x.tamamlayan || "")}${x.not ? " · " + kacisEt(x.not) : ""}</div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;">
      ${x.foto ? `<img src="${x.foto}" style="max-width:260px;border-radius:8px;cursor:zoom-in;" id="oFoto" alt="İrsaliye" />` : '<span class="badge badge-amber">Fotoğraf yok</span>'}
      <div style="flex:1;min-width:320px;">${karsilastirmaTablo(x)}${hasarListesi(x)}${kararFormu(x)}
        <p class="u-text-soft" style="font-size:12.5px;margin-top:8px;">${f.eksik || f.fazla ? `<b>${f.eksik} eksik, ${f.fazla} fazla kalem var.</b> ` : ""}${mikroYaz ? `Onaylayınca giriş irsaliyesi Mikro'ya yazılır: ${(() => { const e = evrakNoCoz(x.irsaliyeNo); return e ? `<b class="u-mono">${e.seri}-${e.sira}</b> (e-belge)` : `<b>${x.depo === 102 ? "FBR" : "DP"}</b> serisi (kâğıt irsaliye)`; })()}, belge no ${kacisEt(x.irsaliyeNo || "")}. Fiyat siparişten gelir.` : "Onaylayınca Fora'dan girilen irsaliye Mikro'da aranır ve sayılanla karşılaştırılır (sistem Mikro'ya yazmaz)."}</p></div>
    </div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
      <button class="btn btn-danger" data-role="duzelt">Düzeltmeye gönder</button>
      <button class="btn btn-primary" data-role="onay">✅ Onayla</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  if ($("oFoto")) $("oFoto").onclick = () => window.open(x.foto, "_blank");
  root.querySelector('[data-role="duzelt"]').onclick = async () => {
    kapat();
    const not = await girdiIste({ baslik: "Düzeltmeye gönder", etiket: "Depoya görünecek not", placeholder: "Ne düzeltilmeli?", onayMetni: "Gönder" });
    if (not == null) return;
    await updateDoc(doc(db, K, x.id), { durum: "duzeltme", redNotu: not, guncellemeTarihi: serverTimestamp() });
    toast("Düzeltmeye gönderildi.", "info");
  };
  root.querySelector('[data-role="onay"]').onclick = async (ev) => {
    if (!x.firmaKod) { toast("Firma kodu yok.", "error"); return; }
    const kararlar = {}, eksikKarar = [];
    root.querySelectorAll("[data-karar]").forEach((sel) => {
      const kod = sel.dataset.karar, o = JSON.parse(sel.dataset.bilgi);
      if (!sel.value) { if (o.zorunlu) eksikKarar.push(o.ad); return; }
      kararlar[kod] = { tip: sel.value, fark: o.fark, seviye: o.seviye, ...(sel.value === "iade" ? { iade: o.fazla } : {}) };
    });
    if (eksikKarar.length) { toast("Büyük farklar için karar verin: " + eksikKarar.join(", "), "error", 6000); return; }
    ev.target.disabled = true;
    try {
      await updateDoc(doc(db, K, x.id), {
        durum: "onaylandi", onaylayan: ben.ad || ben.uid, onayTarihi: serverTimestamp(), redNotu: "", kararlar,
        mikroIrsaliye: { durum: "bekliyor", istekTarihi: serverTimestamp() }
      });
      kapat(); toast(mikroYaz ? "✅ Onaylandı. Giriş irsaliyesi Mikro'ya yazılıyor." : "✅ Onaylandı. Mikro'daki (Fora) irsaliyeyle karşılaştırılıyor.", "success");
    } catch (e) { ev.target.disabled = false; toast(e.message || String(e), "error"); }
  };
}

/* Admin kararı: sipariş / irsaliye farkı olan her ürün için. Büyük farkta zorunlu. */
function kararFormu(x) {
  const satir = [];
  for (const o of kodOzet(x)) {
    if (!o.sayVar || !o.kod) continue;
    let secenek = null, ref = null, ne = "";
    if (o.sipVar) {
      ref = o.sip;
      const net = o.mikro;
      if (net > o.sip + 0.0005) { secenek = [["kabul", "Fazlayı kabul et (siparişsiz satır)"], ["iade", "Fazlayı iade et (Mikro'ya girmez)"]]; ne = `Siparişten ${n(net - o.sip)} ${o.birim || ""} fazla`; }
      else if (net < o.sip - 0.0005) { secenek = [["acik", "Sipariş açık kalsın (gerisi gelecek)"], ["kapat", "Siparişi kapat (gerisi gelmeyecek)"]]; ne = `Siparişten ${n(o.sip - net)} ${o.birim || ""} eksik`; }
    } else if (o.irsVar && Math.abs(o.say - o.irs) > 0.0005) {
      ref = o.irs; secenek = [["tamam", "Farkı onaylıyorum (firmaya bildirilecek)"]];
      ne = `İrsaliyeden ${n(Math.abs(o.say - o.irs))} ${o.birim || ""} ${o.say < o.irs ? "eksik" : "fazla"}`;
    }
    if (!secenek) continue;
    const sv = seviye(ref, o.sipVar ? o.mikro : o.say);
    const zorunlu = sv === "buyuk";
    const bilgi = { ad: o.ad, fark: yuv((o.sipVar ? o.mikro : o.say) - ref), seviye: sv, fazla: yuv(Math.max(0, o.mikro - (o.sip || 0))), zorunlu };
    const mevcut = x.kararlar?.[o.kod]?.tip || (zorunlu ? "" : secenek[0][0]);
    satir.push(`<tr class="${zorunlu ? "row-missing" : "row-checked"}"><td>${kacisEt(o.ad)}</td><td>${ne}${zorunlu ? " <b>(büyük fark)</b>" : ""}</td>
      <td><select class="select" style="min-width:230px;padding:5px 8px;" data-karar="${kacisEt(o.kod)}" data-bilgi='${kacisEt(JSON.stringify(bilgi))}'>
        ${zorunlu ? '<option value="">— karar verin —</option>' : ""}${secenek.map(([v, t]) => `<option value="${v}" ${v === mevcut ? "selected" : ""}>${t}</option>`).join("")}</select></td></tr>`);
  }
  if (!satir.length) return "";
  return `<div style="margin-top:10px;"><b>Farklar için karar</b> <span class="u-text-soft" style="font-size:12px;">(%${TOLERANS * 100}'e kadar sarı, üstü kırmızı ve zorunlu)</span>
    <div class="table-wrap" style="margin-top:6px;"><table class="data-table kucuk-tablo"><tbody>${satir.join("")}</tbody></table></div></div>`;
}

/* ---------------- Bekleyen siparişler sekmesi ---------------- */
async function siparisSekmesi(zorla = false) {
  const el = $("siparisListe");
  el.innerHTML = '<div class="u-text-soft"><span class="spinner spinner-dark" style="width:14px;height:14px;vertical-align:-2px;"></span> Mikro\'dan okunuyor…</div>';
  try {
    const l = await siparisleriGetir($("sipTumDepo").checked, zorla);
    if (sekme !== "siparis" || form) return;
    const a = norm($("ara").value);
    const f = l.filter((s) => !a || norm([s.unvan, s.cari, s.evrak, ...s.satirlar.map((x) => x.ad + " " + x.kod)].join(" ")).includes(a));
    if (!f.length) { el.innerHTML = '<div class="empty-state"><div class="empty-state__title">Açık alış siparişi yok</div><div class="empty-state__text">Mikro\'da bu depo için kalan miktarı olan alış siparişi bulunamadı. "Tüm depolar"ı işaretleyip tekrar bakabilirsiniz.</div></div>'; return; }
    const firmalar = new Map();
    f.forEach((s) => { if (!firmalar.has(s.cari)) firmalar.set(s.cari, []); firmalar.get(s.cari).push(s); });
    el.innerHTML = [...firmalar].map(([cari, ss]) => `<div class="mk"><div class="mk-ad">${kacisEt(ss[0].unvan || cari)} <span class="u-text-soft u-mono" style="font-size:12px;">${kacisEt(cari)}</span></div>
      ${ss.map((s) => `<div style="margin-top:8px;border-top:1px solid var(--color-border);padding-top:8px;">
        <div class="u-flex" style="justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center;">
          <div class="mk-alt">Sipariş <b class="u-mono">${kacisEt(s.evrak)}</b> · ${gunYaz(s.tarih)}${s.teslimTarihi ? " · teslim " + gunYaz(s.teslimTarihi) : ""}${s.depo ? " · depo " + s.depo : ""} · ${s.satirlar.length} kalem</div>
          <button class="btn btn-primary btn-sm" data-baslat="${kacisEt(cari)}|${kacisEt(s.evrak)}">Mal kabul başlat</button></div>
        <div class="mk-alt" style="margin-top:4px;">${s.satirlar.map((x) => `${kacisEt(x.ad || x.kod)} <b>${n(x.kalan)}</b> ${kacisEt(x.birim)}`).join(" · ")}</div></div>`).join("")}</div>`).join("");
    el.querySelectorAll("[data-baslat]").forEach((b) => b.onclick = () => {
      const [cari, evrak] = b.dataset.baslat.split("|");
      const s = l.find((x) => x.cari === cari && x.evrak === evrak);
      formAc(null, { firmaKod: cari, firmaAd: s?.unvan || cari, siparis: s });
    });
  } catch (e) { el.innerHTML = `<div class="u-text-soft">${kacisEt(e.message || String(e))}</div>`; }
}
$("sipYenile").onclick = () => siparisSekmesi(true);
$("sipTumDepo").onchange = () => siparisSekmesi();

/* ============================================================================
   FORM
   ============================================================================ */
$("yeniBtn").onclick = () => formAc(null);

function bosForm() {
  return { depo, firmaKod: "", firmaAd: "", irsaliyeNo: "", irsaliyeTarihi: bugun(), kabulGunu: bugun(), arac: "", not: "",
    foto: "", siparisler: [], kalemler: [], durum: "taslak" };
}
async function formAc(x, on = null) {
  if (form && !(await formKapat())) return;
  form = x ? JSON.parse(JSON.stringify({ ...x, olusturmaTarihi: null, tamamlamaTarihi: null, onayTarihi: null, guncellemeTarihi: null })) : bosForm();
  form._kayitli = !!x;
  form._degisti = false;
  form.kalemler = (form.kalemler || []).map((k) => ({ kid: k.kid || yeniId(), ...k }));
  if (on) { form.firmaKod = on.firmaKod; form.firmaAd = on.firmaAd; if (on.siparis) siparisEkle(on.siparis, false); }
  $("fIrsNo").value = form.irsaliyeNo || ""; $("fIrsTarih").value = form.irsaliyeTarihi || bugun(); $("fKabulGun").value = form.kabulGunu || bugun();
  $("fArac").value = form.arac || ""; $("fNot").value = form.not || ""; $("fFoto").value = "";
  $("fSil").classList.toggle("u-hidden", !(form._kayitli && form.durum === "taslak" && !form.rafKayitlari?.length));
  $("fTamamla").textContent = form.durum === "onay_bekliyor" ? "💾 Değişiklikleri kaydet" : form.durum === "duzeltme" ? "✅ Düzeltip tekrar gönder" : "✅ Kabulü tamamla";
  $("rafBaslik").textContent = depo === 99 ? ", rafa yerleştir" : ", föye işle";
  fotoCiz(); firmaCiz(); formSiparisleriCiz(); kalemleriCiz(); belgeIpucu();
  ciz();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
async function formKapat(zorla = false) {
  if (!form) return true;
  if (!zorla && form._degisti && !(await onayIste({ baslik: "Kaydedilmedi", metin: "Yaptığınız değişiklikler kaydedilmedi. Kaydetmeden kapatılsın mı?<br>(Kaydetmek için Vazgeç deyip 💾 Taslak kaydet'e basın.)", onayMetni: "Kaydetmeden kapat", tehlikeli: true }))) return false;
  tarayiciKapat();
  form = null; ciz();
  return true;
}
$("fVazgec").onclick = () => formKapat();
function belgeIpucu() {
  const no = $("fIrsNo").value.trim(), e = evrakNoCoz(no);
  $("irsIpucu").innerHTML = !no ? "e-irsaliye / e-fatura numarasını tam yazın (örn. ABC2026000000123)." :
    !mikroYaz ? "Fora'da bu numarayı <b>belge no</b> alanına aynen yazın; sistem Mikro'daki irsaliyeyi bu numarayla bulup karşılaştırır." :
    e ? `e-belge: Mikro'ya <b class="u-mono">${e.seri}-${e.sira}</b> olarak girer.` : `Kâğıt irsaliye: Mikro'ya <b>${depo === 102 ? "FBR" : "DP"}</b> serisiyle girer, bu numara belge no'ya yazılır.`;
}
$("fIrsNo").addEventListener("input", belgeIpucu);
["fIrsNo", "fIrsTarih", "fKabulGun", "fArac", "fNot"].forEach((id) => $(id).addEventListener("input", () => {
  if (!form) return;
  form.irsaliyeNo = $("fIrsNo").value.trim(); form.irsaliyeTarihi = $("fIrsTarih").value; form.kabulGunu = $("fKabulGun").value;
  form.arac = $("fArac").value.trim(); form.not = $("fNot").value.trim(); form._degisti = true;
}));

/* ---- Fotoğraf ---- */
function fotoKucult(dosya, enBuyuk = 1400, kalite = 0.6) {
  return new Promise((coz, red) => {
    const img = new Image(), url = URL.createObjectURL(dosya);
    img.onload = () => {
      const o = Math.min(1, enBuyuk / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * o); c.height = Math.round(img.height * o);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let v = c.toDataURL("image/jpeg", kalite);
      if (v.length > 650000) v = c.toDataURL("image/jpeg", 0.4);
      coz(v);
    };
    img.onerror = red; img.src = url;
  });
}
$("fFoto").onchange = async () => {
  const d = $("fFoto").files[0]; if (!d || !form) return;
  try { form.foto = await fotoKucult(d); form._degisti = true; fotoCiz(); } catch (e) { toast("Fotoğraf okunamadı.", "error"); }
};
function fotoCiz() {
  $("fotoOnizle").innerHTML = form?.foto ? `<div class="u-flex" style="gap:8px;align-items:center;"><img class="foto-k" src="${form.foto}" id="fFotoK" alt="İrsaliye" /><button class="btn btn-ghost btn-sm" id="fFotoSil" type="button">Fotoğrafı kaldır</button></div>` : "";
  if ($("fFotoK")) $("fFotoK").onclick = () => fotoGoster(form.foto);
  if ($("fFotoSil")) $("fFotoSil").onclick = () => { form.foto = ""; form._degisti = true; fotoCiz(); };
}

/* ---- Firma ---- */
function firmaCiz() {
  const el = $("firmaSecim");
  if (form.firmaKod) {
    el.innerHTML = `<div class="u-flex" style="gap:10px;align-items:center;flex-wrap:wrap;"><div><div style="font-weight:700;font-size:15px;">${kacisEt(form.firmaAd)}</div>
      <div class="u-text-soft u-mono" style="font-size:12px;">${kacisEt(form.firmaKod)}</div></div>
      ${form.durum === "onay_bekliyor" ? "" : '<button class="btn btn-ghost btn-sm" id="firmaDegis" type="button">Değiştir</button>'}</div>`;
    if ($("firmaDegis")) $("firmaDegis").onclick = async () => {
      if (form.kalemler.some((k) => k.siparis?.length) && !(await onayIste({ baslik: "Firmayı değiştir", metin: "Seçilen siparişlerin satırları çıkarılacak. Devam edilsin mi?", onayMetni: "Değiştir" }))) return;
      form.kalemler = form.kalemler.filter((k) => !k.siparis?.length || sayiMi(k.sayilan)).map((k) => ({ ...k, siparis: [], siparisKalan: null }));
      form.siparisler = []; form.firmaKod = ""; form.firmaAd = ""; form._degisti = true;
      firmaCiz(); formSiparisleriCiz(); kalemleriCiz();
    };
    return;
  }
  el.innerHTML = `<div class="field" style="margin-bottom:8px;"><label>Firma (Mikro carisi)</label>
      <div style="position:relative;"><input class="input" id="firmaAra" placeholder="Firma adı ya da cari kodu yazın…" autocomplete="off" />
      <div class="ara-sonuc u-hidden" id="firmaSonuc"></div></div></div>
    <div class="u-text-soft" style="font-size:12px;margin-bottom:6px;">Siparişi bekleyen firmalar:</div>
    <div class="firma-sec" id="firmaBekleyen"><span class="u-text-soft" style="font-size:12.5px;">Mikro'dan okunuyor…</span></div>`;
  let zaman = null;
  $("firmaAra").oninput = () => {
    clearTimeout(zaman);
    const q = $("firmaAra").value.trim();
    if (q.length < 2) { $("firmaSonuc").classList.add("u-hidden"); return; }
    zaman = setTimeout(async () => {
      $("firmaSonuc").classList.remove("u-hidden"); $("firmaSonuc").innerHTML = "<div>Mikro'da aranıyor…</div>";
      try {
        const s = await mikroSor("cari", { ara: q });
        if ($("firmaAra")?.value.trim() !== q) return;
        $("firmaSonuc").innerHTML = (s.cariler || []).map((c) => `<div data-kod="${kacisEt(c.kod)}" data-ad="${kacisEt(c.ad)}"><b>${kacisEt(c.ad)}</b> <span class="u-mono u-text-soft">${kacisEt(c.kod)}</span></div>`).join("") || "<div>Bulunamadı.</div>";
        $("firmaSonuc").querySelectorAll("[data-kod]").forEach((d) => d.onclick = () => firmaSec(d.dataset.kod, d.dataset.ad));
      } catch (e) {
        $("firmaSonuc").innerHTML = `<div style="cursor:default;">${kacisEt(e.message)}</div><div data-elle="1">"<b class="u-mono">${kacisEt(q)}</b>" cari kodu olarak kullan</div>`;
        $("firmaSonuc").querySelector("[data-elle]").onclick = () => firmaSec(q.toUpperCase(), q.toUpperCase());
      }
    }, 500);
  };
  siparisleriGetir(false).then((l) => {
    if (!form || form.firmaKod || !$("firmaBekleyen")) return;
    const m = new Map();
    l.forEach((s) => { const x = m.get(s.cari) || { ad: s.unvan || s.cari, adet: 0, kalem: 0 }; x.adet++; x.kalem += s.satirlar.length; m.set(s.cari, x); });
    $("firmaBekleyen").innerHTML = [...m].map(([kod, x]) => `<button class="firma-btn" type="button" data-kod="${kacisEt(kod)}" data-ad="${kacisEt(x.ad)}"><b>${kacisEt(x.ad)}</b><small>${x.adet} sipariş · ${x.kalem} kalem</small></button>`).join("")
      || '<span class="u-text-soft" style="font-size:12.5px;">Bu depo için açık alış siparişi yok. Firmayı yukarıdan arayın.</span>';
    $("firmaBekleyen").querySelectorAll("[data-kod]").forEach((b) => b.onclick = () => firmaSec(b.dataset.kod, b.dataset.ad));
  }).catch((e) => { if ($("firmaBekleyen")) $("firmaBekleyen").innerHTML = `<span class="u-text-soft" style="font-size:12.5px;">${kacisEt(e.message)} Firmayı yukarıdan arayın ya da kodunu biliyorsanız yazın.</span>`; });
}
function firmaSec(kod, ad) {
  form.firmaKod = kod; form.firmaAd = ad; form._degisti = true;
  firmaCiz(); formSiparisleriCiz();
}

/* ---- Firmanın siparişleri ---- */
async function formSiparisleriCiz() {
  const el = $("formSiparisler");
  if (!form.firmaKod) { el.innerHTML = "Önce firmayı seçin."; return; }
  el.innerHTML = '<span class="spinner spinner-dark" style="width:14px;height:14px;vertical-align:-2px;"></span> Bekleyen siparişler okunuyor…';
  const kod = form.firmaKod;
  try {
    let l = (await siparisleriGetir(false)).filter((s) => s.cari === kod);
    if (!l.length) l = (await siparisleriGetir(true)).filter((s) => s.cari === kod);
    if (!form || form.firmaKod !== kod) return;
    form._sipListe = l;
    if (!l.length) { el.innerHTML = "Bu firmanın Mikro'da açık alış siparişi yok. Ürünleri aşağıdan ekleyin."; return; }
    el.innerHTML = `<div style="margin-bottom:6px;">Gelen mal hangi siparişe ait? İşaretleyin, kalan miktarlar aşağıya gelir.</div>` + l.map((s) => {
      const secili = (form.siparisler || []).includes(s.evrak);
      return `<label class="sip-kart ${secili ? "secili" : ""}"><input type="checkbox" data-evrak="${kacisEt(s.evrak)}" ${secili ? "checked" : ""} ${form.durum === "onay_bekliyor" ? "disabled" : ""} />
        <div><b class="u-mono">${kacisEt(s.evrak)}</b> <small>· ${gunYaz(s.tarih)}${s.teslimTarihi ? " · teslim " + gunYaz(s.teslimTarihi) : ""}${s.depo && s.depo !== depo ? ` · <span style="color:var(--color-red)">depo ${s.depo}</span>` : ""}</small>
        <div><small>${s.satirlar.map((x) => `${kacisEt(x.ad || x.kod)} <b>${n(x.kalan)}</b> ${kacisEt(x.birim)}`).join(" · ")}</small></div></div></label>`;
    }).join("") + `<div style="margin-top:6px;"><button class="btn btn-ghost btn-sm" id="irsSip" type="button">İrsaliye miktarlarını siparişten doldur</button></div>`;
    el.querySelectorAll("[data-evrak]").forEach((c) => c.onchange = () => {
      const s = l.find((x) => x.evrak === c.dataset.evrak);
      if (c.checked) siparisEkle(s); else siparisCikar(s);
      c.closest(".sip-kart").classList.toggle("secili", c.checked);
    });
    $("irsSip").onclick = () => {
      form.kalemler.forEach((k) => { if (k.siparis?.length && !sayiMi(k.irsaliye)) k.irsaliye = yuv(k.siparisKalan); });
      form._degisti = true; kalemleriCiz();
    };
  } catch (e) { if (form?.firmaKod === kod) el.innerHTML = kacisEt(e.message) + " Ürünleri aşağıdan elle ekleyebilirsiniz."; }
}
function siparisEkle(s, ciz2 = true) {
  if (!s) return;
  if (!form.siparisler.includes(s.evrak)) form.siparisler.push(s.evrak);
  for (const x of s.satirlar) {
    if (x.kalan <= 0) continue;
    let k = form.kalemler.find((y) => y.kod === x.kod);
    if (!k) { k = { kid: yeniId(), kod: x.kod, ad: x.ad, birim: x.birim, siparis: [], siparisKalan: 0, irsaliye: null, sayilan: null, red: null, redTip: "raf", redNeden: "" }; form.kalemler.push(k); }
    k.siparis = k.siparis || [];
    if (!k.siparis.some((z) => z.guid === x.guid)) { k.siparis.push({ guid: x.guid, evrak: s.evrak, kalan: x.kalan, fiyat: x.fiyat }); k.siparisKalan = yuv((Number(k.siparisKalan) || 0) + x.kalan); }
  }
  form._degisti = true;
  if (ciz2) kalemleriCiz();
}
function siparisCikar(s) {
  form.siparisler = form.siparisler.filter((e) => e !== s.evrak);
  const guidler = new Set(s.satirlar.map((x) => x.guid));
  form.kalemler.forEach((k) => {
    if (!k.siparis?.length) return;
    const kalan = k.siparis.filter((z) => !guidler.has(z.guid));
    if (kalan.length !== k.siparis.length) { k.siparis = kalan; k.siparisKalan = yuv(kalan.reduce((t, z) => t + (Number(z.kalan) || 0), 0)); }
  });
  form.kalemler = form.kalemler.filter((k) => k.siparis?.length || sayiMi(k.sayilan) || sayiMi(k.irsaliye) || k._elle);
  form._degisti = true; kalemleriCiz();
}

/* ---- Ürün ekleme: katalog + Mikro stok arama + barkod ---- */
let urunZaman = null;
$("urunAra").oninput = () => {
  clearTimeout(urunZaman);
  const q = $("urunAra").value.trim(), el = $("urunSonuc");
  if (q.length < 2) { el.classList.add("u-hidden"); return; }
  const nq = norm(q);
  const yerel = katalog.filter((u) => norm(`${u.ad} ${u.stokKodu || u.kod || ""} ${u.barkod || ""}`).includes(nq)).slice(0, 12)
    .map((u) => ({ kod: u.stokKodu || u.kod || "", ad: u.ad, birim: u.birim || "" }));
  const yaz = (liste, mikroDurum) => {
    el.classList.remove("u-hidden");
    el.innerHTML = liste.map((u, i) => `<div data-i="${i}"><b>${kacisEt(u.ad)}</b> <span class="u-mono u-text-soft">${kacisEt(u.kod || "kodsuz")}</span> <span class="u-text-soft">${kacisEt(u.birim || "")}</span></div>`).join("")
      + `<div class="u-text-soft" style="cursor:default;">${mikroDurum}</div>`;
    el.querySelectorAll("[data-i]").forEach((d) => d.onclick = () => { urunEkle(liste[Number(d.dataset.i)]); $("urunAra").value = ""; el.classList.add("u-hidden"); });
  };
  yaz(yerel, "Mikro'da aranıyor…");
  urunZaman = setTimeout(async () => {
    try {
      const s = await mikroSor("stok", { ara: q });
      if ($("urunAra").value.trim() !== q) return;
      const kodlar = new Set(yerel.map((u) => u.kod));
      yaz([...yerel, ...(s.stoklar || []).filter((u) => !kodlar.has(u.kod))], (s.stoklar || []).length ? "" : "Mikro'da başka sonuç yok.");
    } catch (e) { if ($("urunAra").value.trim() === q) yaz(yerel, kacisEt(e.message)); }
  }, 600);
};
$("urunAra").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const q = $("urunAra").value.trim();
  if (/^\d{6,}$/.test(q) || barkodMap.has(q)) { e.preventDefault(); $("urunAra").value = ""; $("urunSonuc").classList.add("u-hidden"); barkodIsle(q); }
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#urunSonuc") && e.target.id !== "urunAra") $("urunSonuc").classList.add("u-hidden");
  if ($("firmaSonuc") && !e.target.closest("#firmaSonuc") && e.target.id !== "firmaAra") $("firmaSonuc").classList.add("u-hidden");
});
function urunEkle(u, odak = true, barkod = "") {
  if (!u.kod) { toast("Bu ürünün Mikro stok kodu yok; Mikro'dan arayıp kodlu olanı seçin.", "error", 5000); return; }
  let k = form.kalemler.find((y) => y.kod === u.kod);
  if (!k) { k = { kid: yeniId(), kod: u.kod, ad: u.ad, birim: u.birim || "", siparis: [], siparisKalan: null, irsaliye: null, sayilan: null, red: null, redTip: "raf", redNeden: "", _elle: true }; form.kalemler.push(k); }
  if (barkod && !k.barkod) k.barkod = barkod;
  form._degisti = true; kalemleriCiz();
  if (odak) setTimeout(() => { const i = document.querySelector(`[data-k="${k.kid}"][data-f="sayilan"]`); if (i) { i.focus(); i.scrollIntoView({ block: "center", behavior: "smooth" }); } }, 50);
}
let tarayici = null;
$("barkodBtn").onclick = async () => {
  if (tarayici) { tarayiciKapat(); return; }
  if (!window.Html5Qrcode) { toast("Barkod okuyucu yüklenemedi.", "error"); return; }
  $("tarayici").classList.remove("u-hidden");
  tarayici = new BarkodTarayici("tarayici");
  let son = "", sonT = 0;
  try {
    await tarayici.baslat((kod) => {
      if (kod === son && Date.now() - sonT < 2500) return; son = kod; sonT = Date.now();
      barkodIsle(kod);
    });
    $("barkodBtn").textContent = "✕ Kamerayı kapat";
  } catch (e) { tarayiciKapat(); toast("Kamera açılamadı: " + (e.message || e), "error"); }
};
/* Barkod: katalog -> öğrenilen/iç barkodlar -> bilinmiyorsa "bu hangi ürün?" (bir kez sorar, öğrenir) */
function barkodBul(kod) {
  const u = katalog.find((x) => String(x.barkod || "") === kod);
  if (u) return { kod: u.stokKodu || u.kod || "", ad: u.ad, birim: u.birim || "" };
  const b = barkodMap.get(kod);
  if (b) return { kod: b.kod, ad: b.ad, birim: b.birim || "" };
  const k = katalog.find((x) => (x.stokKodu || x.kod) === kod);
  if (k) return { kod: k.stokKodu || k.kod, ad: k.ad, birim: k.birim || "" };
  return null;
}
function barkodIsle(kod) {
  kod = String(kod || "").trim();
  if (!kod || !form) return;
  const u = barkodBul(kod);
  if (u && u.kod) { urunEkle(u, true, kod); toast(u.ad, "success", 1200); return; }
  barkodOgren(kod);
}
function barkodOgren(barkod) {
  const root = $("modalRoot");
  const formdakiler = [...new Map(form.kalemler.filter((k) => k.kod).map((k) => [k.kod, { kod: k.kod, ad: k.ad, birim: k.birim }])).values()];
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:560px;">
    <h3>Bu barkod hangi ürün?</h3>
    <div class="u-mono" style="font-size:18px;margin-bottom:8px;">${kacisEt(barkod)}</div>
    <p class="u-text-soft" style="font-size:12.5px;margin:0 0 8px;">Bir kez seçin, sistem öğrenir; bir dahaki okutmada direkt tanır.</p>
    ${formdakiler.length ? `<div class="firma-sec" id="bgListe">${formdakiler.map((u, i) => `<button class="firma-btn" type="button" data-i="${i}"><b>${kacisEt(u.ad)}</b><small class="u-mono">${kacisEt(u.kod)}</small></button>`).join("")}</div>
      <div class="u-text-soft" style="font-size:12px;margin:10px 0 4px;">Listede yoksa arayın:</div>` : ""}
    <input class="input" id="bgAra" placeholder="Ürün adı ya da stok kodu…" autocomplete="off" />
    <div class="ara-sonuc u-hidden" id="bgSonuc"></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  const sec = async (u) => {
    kapat();
    try {
      await setDoc(doc(db, "barkodlar", barkod), { kod: u.kod, ad: u.ad, birim: u.birim || "", kaynak: "ogrenilen", ekleyen: ben.ad || ben.uid, tarih: serverTimestamp() });
      barkodMap.set(barkod, { kod: u.kod, ad: u.ad, birim: u.birim || "" });
      katalogBarkodYaz(u.kod, barkod);
      toast(`Öğrenildi: ${barkod} → ${u.ad}`, "success");
    } catch (e) { toast("Barkod kaydedilemedi: " + (e.code || e.message), "error"); }
    urunEkle(u, true, barkod);
  };
  root.querySelectorAll("#bgListe [data-i]").forEach((b) => b.onclick = () => sec(formdakiler[Number(b.dataset.i)]));
  let z = null;
  $("bgAra").oninput = () => {
    clearTimeout(z);
    const q = $("bgAra").value.trim(), el = $("bgSonuc");
    if (q.length < 2) { el.classList.add("u-hidden"); return; }
    const nq = norm(q);
    const yerel = katalog.filter((u) => norm(`${u.ad} ${u.stokKodu || u.kod || ""}`).includes(nq)).slice(0, 10).map((u) => ({ kod: u.stokKodu || u.kod || "", ad: u.ad, birim: u.birim || "" })).filter((u) => u.kod);
    const yaz = (l, alt) => {
      el.classList.remove("u-hidden");
      el.innerHTML = l.map((u, i) => `<div data-i="${i}"><b>${kacisEt(u.ad)}</b> <span class="u-mono u-text-soft">${kacisEt(u.kod)}</span></div>`).join("") + (alt ? `<div class="u-text-soft" style="cursor:default;">${alt}</div>` : "");
      el.querySelectorAll("[data-i]").forEach((d) => d.onclick = () => sec(l[Number(d.dataset.i)]));
    };
    yaz(yerel, "Mikro'da aranıyor…");
    z = setTimeout(async () => {
      try {
        const r = await mikroSor("stok", { ara: q });
        if (!$("bgAra") || $("bgAra").value.trim() !== q) return;
        const kodlar = new Set(yerel.map((u) => u.kod));
        yaz([...yerel, ...(r.stoklar || []).filter((u) => !kodlar.has(u.kod))], "");
      } catch (e) { if ($("bgAra")?.value.trim() === q) yaz(yerel, kacisEt(e.message)); }
    }, 600);
  };
  setTimeout(() => $("bgAra")?.focus(), 50);
}
/* Katalogda barkodu boş olan ürüne barkodu yaz: toplama / kontrol / sayım ekranları da tanısın */
async function katalogBarkodYaz(kod, barkod) {
  const u = katalog.find((x) => (x.stokKodu || x.kod) === kod);
  if (!u || u.barkod) return;
  try { await updateDoc(doc(db, "katalog", u.id), { barkod }); u.barkod = barkod; } catch (e) { /* yetki yoksa sadece Depomax barkod listesinde kalır */ }
}
function tarayiciKapat() {
  if (tarayici) { tarayici.durdur(); tarayici = null; }
  $("tarayici").classList.add("u-hidden"); $("barkodBtn").textContent = "📷 Barkod";
}

/* ---- Kalem kartları ---- */
const rafSecenek = (sec) => '<option value="">— Depocu yerleştirecek —</option>' + raflar.map((r) => `<option value="${r.id}" ${r.id === sec ? "selected" : ""}>${kacisEt(r.ad)}</option>`).join("");
const fabSecenek = (sec) => '<option value="">— Föyde karşılığı yok —</option>' + fabUrunler.map((u) => `<option value="${u.id}" ${u.id === sec ? "selected" : ""}>${kacisEt(u.ad)}${u.stokKodu ? " (" + kacisEt(u.stokKodu) + ")" : ""}</option>`).join("");
function fabEsle(k) {
  if (k.fabrikaUrunId && fabUrunler.some((u) => u.id === k.fabrikaUrunId)) return k.fabrikaUrunId;
  const u = fabUrunler.find((x) => x.stokKodu && String(x.stokKodu).trim() === k.kod) || fabUrunler.find((x) => norm(x.ad) === norm(k.ad));
  return u ? u.id : "";
}
const rafdaMi = (k) => (form.rafKayitlari || []).some((r) => r.kid === k.kid);

function kalemleriCiz() {
  if (!form) return;
  const el = $("kalemler");
  if (depo === 102) form.kalemler.forEach((k) => { if (!k.fabrikaUrunId) k.fabrikaUrunId = fabEsle(k); });
  if (!form.kalemler.length) { el.innerHTML = '<div class="u-text-soft" style="font-size:13px;">Henüz ürün yok. Sipariş seçin ya da ürün arayın.</div>'; kalemOzetCiz(); return; }
  const ilk = new Set();
  el.innerHTML = form.kalemler.map((k) => {
    const birinci = !ilk.has(k.kod); ilk.add(k.kod);
    const raf = raflar.find((r) => r.id === k.rafId), yerlesti = rafdaMi(k);
    return `<div class="kalem" data-kart="${k.kid}">
      <div class="kalem-ust"><div><div class="kalem-ad">${kacisEt(k.ad)} <span class="u-text-soft" style="font-weight:500;font-size:12px;">${kacisEt(k.birim || "")}</span></div>
        <div class="kalem-alt u-mono">${kacisEt(k.kod)}${k.siparis?.length && birinci ? ` · sipariş kalan <b>${n(k.siparisKalan)}</b>` : ""}${!birinci ? " · aynı ürünün ikinci satırı (başka raf/palet)" : ""}</div></div>
        <div class="u-flex" style="gap:4px;">
          <button class="btn btn-ghost btn-sm" type="button" data-bol="${k.kid}" title="Başka rafa / palete bölmek için satır ekle">⎘ Böl</button>
          ${yerlesti ? "" : `<button class="btn btn-ghost btn-sm" type="button" data-sil="${k.kid}" title="Satırı kaldır">✕</button>`}</div></div>
      <div class="kalem-izgara">
        <div><label>İrsaliyede yazan</label><input class="input" inputmode="decimal" data-k="${k.kid}" data-f="irsaliye" value="${sayiMi(k.irsaliye) ? k.irsaliye : ""}" placeholder="${birinci && k.siparis?.length ? n(k.siparisKalan) : ""}" /></div>
        <div><label>Sayılan (gelen)</label><input class="input" inputmode="decimal" data-k="${k.kid}" data-f="sayilan" value="${sayiMi(k.sayilan) ? k.sayilan : ""}" style="font-weight:700;" /></div>
        <div><label>Hasarlı / red</label><input class="input" inputmode="decimal" data-k="${k.kid}" data-f="red" value="${sayiMi(k.red) && Number(k.red) ? k.red : ""}" placeholder="0" /></div>
        <div class="${Number(k.red) > 0 ? "" : "u-hidden"}" data-redalan="${k.kid}"><label>Red nedeni</label><select class="select" data-k="${k.kid}" data-f="redNeden">${RED_NEDEN.map((x) => `<option ${x === k.redNeden ? "selected" : ""}>${x}</option>`).join("")}</select></div>
        <div class="${Number(k.red) > 0 ? "" : "u-hidden"}" data-redalan="${k.kid}"><label>Hasarlı ürün</label><select class="select" data-k="${k.kid}" data-f="redTip">
          <option value="raf" ${k.redTip !== "geri" ? "selected" : ""}>${depo === 99 ? "Rafta iade bekliyor" : "Depoda iade bekliyor"}</option><option value="geri" ${k.redTip === "geri" ? "selected" : ""}>Araçla geri gönderildi</option></select></div>
        <div><label>SKT</label><input class="input" type="date" data-k="${k.kid}" data-f="skt" value="${kacisEt(k.skt || "")}" /></div>
        <div><label>Parti / lot</label><input class="input" data-k="${k.kid}" data-f="parti" value="${kacisEt(k.parti || "")}" /></div>
        ${depo === 99 ? (yerlesti ? `<div class="genis"><label>Raf</label><div style="padding:7px 0;font-size:13px;">✓ Rafa yerleşti: <b>${kacisEt(raf?.ad || k.rafAd || "")}</b>${k.kat ? ` · kat ${k.kat}` : ""}${k.bolme ? ` · bölme ${k.bolme}` : ""}</div></div>` : `
        <div class="genis"><label>Raf <span style="font-weight:400;">(boş bırakılırsa depocu yerleştirir)</span></label><select class="select" data-k="${k.kid}" data-f="rafId">${rafSecenek(k.rafId)}</select></div>
        <div class="${raf && !zeminMi(raf) ? "" : "u-hidden"}" data-katalan="${k.kid}"><label>Kat</label><input class="input" inputmode="numeric" data-k="${k.kid}" data-f="kat" value="${k.kat || ""}" placeholder="1${raf?.kat ? "-" + raf.kat : ""}" /></div>
        <div class="${raf && !zeminMi(raf) ? "" : "u-hidden"}" data-katalan="${k.kid}"><label>Bölme</label><input class="input" inputmode="numeric" data-k="${k.kid}" data-f="bolme" value="${k.bolme || ""}" placeholder="1${raf?.bolme ? "-" + raf.bolme : ""}" /></div>
        <div><label>Palet</label><input class="input" inputmode="numeric" data-k="${k.kid}" data-f="palet" value="${k.palet || ""}" placeholder="0" /></div>`)
        : `<div class="genis"><label>Föydeki ürün</label><select class="select" data-k="${k.kid}" data-f="fabrikaUrunId">${fabSecenek(k.fabrikaUrunId)}</select></div>`}
      </div>
      <div class="fark-yazi" data-fark="${k.kid}"></div></div>`;
  }).join("");
  el.querySelectorAll("[data-k]").forEach((inp) => {
    const ev = inp.tagName === "SELECT" ? "change" : "input";
    inp.addEventListener(ev, () => {
      const k = form.kalemler.find((x) => x.kid === inp.dataset.k); if (!k) return;
      const f = inp.dataset.f;
      if (["irsaliye", "sayilan", "red"].includes(f)) k[f] = inp.value.trim() === "" ? null : ondalikOku(inp.value);
      else if (["kat", "bolme", "palet"].includes(f)) k[f] = parseInt(inp.value) || 0;
      else k[f] = inp.value;
      if (f === "red") document.querySelectorAll(`[data-redalan="${k.kid}"]`).forEach((d) => d.classList.toggle("u-hidden", !(Number(k.red) > 0)));
      if (f === "red" && Number(k.red) > 0 && !k.redNeden) k.redNeden = RED_NEDEN[0];
      if (f === "rafId") {
        const r = raflar.find((x) => x.id === k.rafId); k.rafAd = r?.ad || "";
        document.querySelectorAll(`[data-katalan="${k.kid}"]`).forEach((d) => d.classList.toggle("u-hidden", !(r && !zeminMi(r))));
        if (r && zeminMi(r)) { k.kat = 0; k.bolme = 0; }
      }
      form._degisti = true;
      farklariGuncelle();
    });
  });
  el.querySelectorAll("[data-sil]").forEach((b) => b.onclick = () => { form.kalemler = form.kalemler.filter((k) => k.kid !== b.dataset.sil); form._degisti = true; kalemleriCiz(); });
  el.querySelectorAll("[data-bol]").forEach((b) => b.onclick = () => {
    const i = form.kalemler.findIndex((k) => k.kid === b.dataset.bol), k = form.kalemler[i];
    form.kalemler.splice(i + 1, 0, { kid: yeniId(), kod: k.kod, ad: k.ad, birim: k.birim, siparis: [], siparisKalan: null, irsaliye: null, sayilan: null, red: null, redTip: "raf", redNeden: "", skt: k.skt || "", parti: k.parti || "", _elle: true, fabrikaUrunId: k.fabrikaUrunId || "" });
    form._degisti = true; kalemleriCiz();
  });
  farklariGuncelle();
}
function farklariGuncelle() {
  const ozet = new Map(kodOzet(form).map((o) => [o.kod, o]));
  const ilk = new Set();
  for (const k of form.kalemler) {
    const kart = document.querySelector(`[data-kart="${k.kid}"]`), yazi = document.querySelector(`[data-fark="${k.kid}"]`);
    if (!kart || !yazi) continue;
    const o = ozet.get(k.kod), birinci = !ilk.has(k.kod); ilk.add(k.kod);
    const parca = [];
    let cls = "";
    if (o && birinci) {
      const coklu = form.kalemler.filter((x) => x.kod === k.kod).length > 1 ? " (satırların toplamı)" : "";
      if (!o.sayVar) parca.push('<span class="badge badge-gray">Sayılmadı</span>');
      else {
        const renk = (sv) => (sv === "buyuk" ? "badge-red" : "badge-amber");
        let enKotu = "yok";
        if (o.irsVar) {
          const f = yuv(o.say - o.irs), sv = seviye(o.irs, o.say);
          parca.push(sv === "yok" ? '<span class="badge badge-green">İrsaliyeyle aynı</span>' : `<span class="badge ${renk(sv)}">İrsaliyeden ${n(Math.abs(f))} ${kacisEt(o.birim || "")} ${f < 0 ? "EKSİK" : "FAZLA"}${coklu}</span>`);
          if (sv === "buyuk" || enKotu === "yok") enKotu = sv;
        }
        if (o.sipVar) {
          const f = yuv(o.say - o.sip), sv = seviye(o.sip, o.say);
          parca.push(sv === "yok" ? '<span class="badge badge-green">Siparişle aynı</span>' : `<span class="badge ${renk(sv)}">Siparişten ${n(Math.abs(f))} ${f < 0 ? "az" : "fazla"}</span>`);
          if (sv === "buyuk" || enKotu === "yok") enKotu = sv;
        }
        cls = enKotu === "yok" ? "tam" : enKotu === "buyuk" ? "red" : "fark";
        if (!o.irsVar && !o.sipVar) cls = "tam";
      }
    }
    if (Number(k.red) > 0) { cls = "red"; parca.push(`<span class="badge badge-red">${n(k.red)} hasarlı · ${k.redTip === "geri" ? "Mikro'ya girmez" : "iade bekleyecek"}</span>`); }
    if (sayiMi(k.sayilan) && Number(k.red) > Number(k.sayilan) + 0.0005) parca.push('<span class="badge badge-red">Hasarlı, sayılandan fazla olamaz</span>');
    kart.className = "kalem " + cls;
    yazi.innerHTML = parca.join(" ");
  }
  kalemOzetCiz();
}
function kalemOzetCiz() {
  const f = form ? farkSayisi(form) : { eksik: 0, fazla: 0, red: 0 };
  const sayilmadi = form ? form.kalemler.filter((k) => !sayiMi(k.sayilan)).length : 0;
  $("kalemOzet").innerHTML = form?.kalemler.length ? `${form.kalemler.length} satır · ${sayilmadi ? `<b>${sayilmadi} sayılmadı</b> · ` : ""}${f.eksik} eksik · ${f.fazla} fazla · ${f.red} hasarlı` : "";
}

/* ---- Kaydet / tamamla ---- */
function kayitVerisi(durum) {
  const temiz = form.kalemler.map(({ _elle, ...k }) => ({
    ...k, irsaliye: sayiMi(k.irsaliye) ? yuv(k.irsaliye) : null, sayilan: sayiMi(k.sayilan) ? yuv(k.sayilan) : null,
    red: Number(k.red) > 0 ? yuv(k.red) : 0, siparisKalan: sayiMi(k.siparisKalan) ? yuv(k.siparisKalan) : null,
    rafAd: k.rafId ? (raflar.find((r) => r.id === k.rafId)?.ad || k.rafAd || "") : ""
  }));
  return {
    depo, firmaKod: form.firmaKod, firmaAd: form.firmaAd, irsaliyeNo: form.irsaliyeNo, irsaliyeTarihi: form.irsaliyeTarihi,
    kabulGunu: form.kabulGunu || bugun(), arac: form.arac || "", not: form.not || "", foto: form.foto || "",
    siparisler: form.siparisler || [], kalemler: temiz, durum, guncellemeTarihi: serverTimestamp()
  };
}
async function kaydet(durum, ek = {}) {
  const veri = { ...kayitVerisi(durum), ...ek };
  if (form.id) { await updateDoc(doc(db, K, form.id), veri); }
  else {
    const r = await addDoc(collection(db, K), { ...veri, olusturanUid: ben.uid || auth.currentUser?.uid || "", olusturan: ben.ad || "", olusturmaTarihi: serverTimestamp(), rafKayitlari: [], rafIslendi: false });
    form.id = r.id; form._kayitli = true;
  }
  form._degisti = false;
  return { id: form.id, ...veri, rafKayitlari: form.rafKayitlari || [], foyHareketId: form.foyHareketId || "" };
}
$("fTaslak").onclick = async (ev) => {
  if (!form) return;
  if (!form.firmaKod && !form.kalemler.length) { toast("Kaydedecek bir şey yok.", "error"); return; }
  ev.target.disabled = true;
  try { await kaydet(form.durum === "onay_bekliyor" ? "onay_bekliyor" : form.durum === "duzeltme" ? "duzeltme" : "taslak"); toast("💾 Kaydedildi. Açık sekmesinden devam edebilirsiniz.", "success"); $("fSil").classList.toggle("u-hidden", form.durum !== "taslak"); }
  catch (e) { toast("Kaydedilemedi: " + (e.code || e.message), "error"); }
  finally { ev.target.disabled = false; }
};
$("fSil").onclick = async () => {
  if (!form?.id) { formKapat(true); return; }
  if (!(await onayIste({ baslik: "Taslağı sil", metin: "Bu taslak silinsin mi?", onayMetni: "Sil", tehlikeli: true }))) return;
  try { await deleteDoc(doc(db, K, form.id)); toast("Silindi.", "info"); formKapat(true); } catch (e) { toast(e.code || e.message, "error"); }
};

$("fTamamla").onclick = async (ev) => {
  if (!form) return;
  form.irsaliyeNo = $("fIrsNo").value.trim(); form.irsaliyeTarihi = $("fIrsTarih").value; form.kabulGunu = $("fKabulGun").value || bugun();
  const hata = [];
  if (!form.firmaKod) hata.push("Firmayı seçin.");
  if (!form.irsaliyeNo) hata.push("İrsaliye no yazın.");
  if (!form.irsaliyeTarihi) hata.push("İrsaliye tarihini girin.");
  if (!form.kalemler.length) hata.push("Ürün yok.");
  const sayilmadi = form.kalemler.filter((k) => !sayiMi(k.sayilan));
  if (sayilmadi.length) hata.push(`Sayılmayan ürün var: ${sayilmadi.slice(0, 4).map((k) => k.ad).join(", ")}${sayilmadi.length > 4 ? "…" : ""}. Gelmediyse 0 yazın.`);
  const kodsuz = form.kalemler.filter((k) => !k.kod);
  if (kodsuz.length) hata.push("Stok kodu olmayan ürün var: " + kodsuz.map((k) => k.ad).join(", "));
  const fazlaRed = form.kalemler.filter((k) => Number(k.red) > (Number(k.sayilan) || 0) + 0.0005);
  if (fazlaRed.length) hata.push("Hasarlı miktar sayılandan fazla: " + fazlaRed.map((k) => k.ad).join(", "));
  if (hata.length) { toast(hata.join(" "), "error", 7000); return; }
  try {   // aynı firmadan aynı belge no ikinci kez kabul edilmez
    const ayni = (await getDocs(query(collection(db, K), where("firmaKod", "==", form.firmaKod)))).docs
      .filter((d) => d.id !== form.id && d.data().durum !== "taslak" && belgeTemiz(d.data().irsaliyeNo) === belgeTemiz(form.irsaliyeNo));
    if (ayni.length) { const d = ayni[0].data(); toast(`Bu irsaliye daha önce kabul edilmiş (${gunYaz(d.kabulGunu)}, ${d.tamamlayan || ""}). İkinci kez girilemez.`, "error", 8000); return; }
  } catch (e) { toast("Çift kayıt kontrolü yapılamadı: " + (e.code || e.message), "error"); return; }

  // Uyarılar
  const uyari = [];
  const f = farkSayisi(form);
  if (f.eksik || f.fazla) uyari.push(`${f.eksik} kalem eksik, ${f.fazla} kalem fazla geldi.`);
  if (f.red) uyari.push(`${f.red} kalemde hasarlı/red var.`);
  if (depo === 99) {
    const rafsiz = form.kalemler.filter((k) => !rafdaMi(k) && !k.rafId && netMiktar(k) > 0);
    if (rafsiz.length) uyari.push(`${rafsiz.length} palet "Rafa yerleştir" listesine düşecek, depocu yerleştirecek.`);
    const degisen = form.kalemler.filter((k) => rafdaMi(k));
    if (degisen.length && form.durum !== "taslak") uyari.push("Rafa yerleşmiş satırlarda miktar değiştiyse raftaki miktarı Raf sayfasından düzeltin.");
  } else {
    const esiz = form.kalemler.filter((k) => !k.fabrikaUrunId && Number(k.sayilan) > 0);
    if (esiz.length) uyari.push(`<b>${esiz.length} ürünün föyde karşılığı yok</b> (${kacisEt(esiz.slice(0, 3).map((k) => k.ad).join(", "))}); föye girişi yazılmayacak.`);
  }
  const metin = (uyari.length ? uyari.map((x) => "• " + x).join("<br>") + "<br><br>" : "") +
    (form.durum === "onay_bekliyor" ? "Değişiklikler kaydedilsin mi?" : depo === 99 ? "Kabul tamamlanıp rafa işlensin ve admin onayına gönderilsin mi?" : "Kabul tamamlanıp föye giriş olarak işlensin ve admin onayına gönderilsin mi?");
  if (!(await onayIste({ baslik: "Kabulü tamamla", metin, onayMetni: "Tamamla" }))) return;

  ev.target.disabled = true;
  try {
    if (depo === 102) {   // föy günü kapalı mı
      const g = await getDoc(doc(db, "fabrikaGunleri", form.kabulGunu)).catch(() => null);
      if (g?.exists() && g.data().kapali) throw new Error(`Föyde ${gunYaz(form.kabulGunu)} günü kapalı. Kabul gününü değiştirin ya da admin günü açsın.`);
    }
    const yeni = form.durum !== "onay_bekliyor";
    let kayit = await kaydet("onay_bekliyor", yeni ? { tamamlayan: ben.ad || ben.uid, tamamlamaTarihi: serverTimestamp(), redNotu: "" } : {});
    kayit = await etiketBilgisiHazirla(kayit);
    let mesaj = "✅ Kabul tamamlandı, admin onayına gönderildi.";
    if (depo === 99) { const s = await rafaIsle(kayit); if (s) mesaj += ` ${s} palet rafa yerleşti.`; }
    else { const s = await foyeIsle(kayit); if (s) mesaj += ` Föye ${s} satır giriş yazıldı.`; }
    toast(mesaj, "success", 5000);
    await formKapat(true);
    etiketModal({ ...kayit, rafKayitlari: kayit.rafKayitlari });
  } catch (e) { toast("İşlem yarım kaldı: " + (e.code || e.message) + " Tekrar deneyin; yapılanlar tekrar yapılmaz.", "error", 9000); }
  finally { ev.target.disabled = false; }
};

/* Rafa yerleştir: her satır bir kez (rafKayitlari'nda kid ile işaretli) */
async function rafaIsle(x, secim = null) {
  if (!x) return 0;
  const yapilan = [...(x.rafKayitlari || [])];
  const yapan = ben.ad || ben.uid;
  let sayac = 0;
  const kaydetKayit = () => updateDoc(doc(db, K, x.id), { rafKayitlari: yapilan });
  for (const k0 of x.kalemler || []) {
    const k = secim ? (secim[k0.kid] ? { ...k0, ...secim[k0.kid] } : null) : k0;
    if (!k || !k.rafId || yapilan.some((r) => r.kid === k.kid)) continue;
    const raf = raflar.find((r) => r.id === k.rafId);
    if (!raf) continue;
    const say = Number(k.sayilan) || 0, red = Number(k.red) || 0;
    const normal = yuv(say - red), iadeli = k.redTip === "geri" ? 0 : yuv(red);
    const zemin = zeminMi(raf);
    const ortak = { stokKodu: k.kod, ad: k.ad, birim: k.birim || "KG", kat: zemin ? 0 : (k.kat || 1), bolme: zemin ? 0 : (k.bolme || 1),
      girisTarihi: x.kabulGunu || bugun(), skt: k.skt || "", cari: x.firmaAd || "" };
    const not = `Mal kabul · ${x.firmaAd || ""} · irs. ${x.irsaliyeNo || ""}${k.parti ? " · parti " + k.parti : ""}${k.paletKodu ? " · palet " + k.paletKodu : ""}`;
    const kayit = { kid: k.kid, rafId: raf.id, rafAd: raf.ad, kat: ortak.kat, bolme: ortak.bolme, yapan, tarih: new Date().toISOString(), kalemler: [] };
    if (normal > 0.0005) {
      const r = await rafKalemiEkle(raf.id, { ...ortak, miktar: normal, palet: k.palet || 0, not });
      if (zemin) await rafKalemiGuncelle(raf.id, r.id, { kat: 0, bolme: 0 });
      await rafKalemiGuncelle(raf.id, r.id, { malKabulId: x.id, paletKodu: k.paletKodu || "" });
      await rafHareketiKaydet({ rafId: raf.id, rafAd: raf.ad, tip: "giris", ...ortak, miktar: normal, palet: k.palet || 0, yapan, not });
      kayit.kalemler.push(r.id);
    }
    if (iadeli > 0.0005) {
      const iade = { neden: k.redNeden || "Hasarlı / kırık", firma: x.firmaAd || "", not: `Mal kabulde ayrıldı · irs. ${x.irsaliyeNo || ""}`, isaretleyen: yapan, tarih: new Date().toISOString() };
      const r = await rafKalemiEkle(raf.id, { ...ortak, miktar: iadeli, palet: normal > 0.0005 ? 0 : (k.palet || 0), not });
      await rafKalemiGuncelle(raf.id, r.id, { iade, malKabulId: x.id, paletKodu: k.paletKodu || "", ...(zemin ? { kat: 0, bolme: 0 } : {}) });
      await rafHareketiKaydet({ rafId: raf.id, rafAd: raf.ad, tip: "iade_ayrildi", ...ortak, miktar: iadeli, palet: 0, yapan, not: [iade.neden, iade.firma, iade.not].join(" · ") });
      kayit.kalemler.push(r.id);
    }
    yapilan.push(kayit);
    await kaydetKayit();
    sayac++;
  }
  const bekleyen = (x.kalemler || []).filter((k) => netMiktar(k) > 0.0005 && !yapilan.some((r) => r.kid === k.kid));
  await updateDoc(doc(db, K, x.id), { rafIslendi: bekleyen.length === 0, rafKayitlari: yapilan });
  x.rafKayitlari = yapilan;
  if (form && form.id === x.id) form.rafKayitlari = yapilan;
  return sayac;
}

/* ---------------- Palet kodu + etiket barkodu (iç barkod üretimi) ---------------- */
async function icBarkodUret(k) {
  const ref = doc(db, "barkodlar", "_sayac");
  const kod = await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    const son = (s.exists() ? Number(s.data().son) || 0 : 0) + 1;
    const b = icBarkod(son);
    tx.set(ref, { son });
    tx.set(doc(db, "barkodlar", b), { kod: k.kod, ad: k.ad, birim: k.birim || "", kaynak: "ic", ekleyen: ben.ad || ben.uid, tarih: serverTimestamp() });
    return b;
  });
  barkodMap.set(kod, { kod: k.kod, ad: k.ad, birim: k.birim || "", kaynak: "ic" });
  katalogBarkodYaz(k.kod, kod);
  return kod;
}
function urunBarkodu(kod) {
  const u = katalog.find((x) => (x.stokKodu || x.kod) === kod && x.barkod);
  if (u) return String(u.barkod);
  let ic = "";
  for (const [b, v] of barkodMap) if (v.kod === kod) { if (v.kaynak !== "ic") return b; ic = ic || b; }
  return ic;
}
async function etiketBilgisiHazirla(x) {
  let degisti = false;
  const kalemler = (x.kalemler || []).map((k) => ({ ...k }));
  for (let i = 0; i < kalemler.length; i++) {
    const k = kalemler[i];
    if (!k.paletKodu) { k.paletKodu = `P${x.id.slice(0, 8)}-${i + 1}`; degisti = true; }
    if (!k.etiketBarkod && netMiktar(k) > 0 && k.kod) {
      try {
        k.etiketBarkod = k.barkod || urunBarkodu(k.kod) || kalemler.slice(0, i).find((y) => y.kod === k.kod && y.etiketBarkod)?.etiketBarkod || await icBarkodUret(k);
        degisti = true;
      } catch (e) { console.warn("iç barkod üretilemedi", e); }
    }
  }
  if (degisti) await updateDoc(doc(db, K, x.id), { kalemler });
  if (form && form.id === x.id) form.kalemler = kalemler.map((k) => ({ ...k }));
  return { ...x, kalemler };
}

/* ---------------- Etiket ---------------- */
let etiketBoyut = (() => { try { return localStorage.getItem("etiketBoyut") || "100x100"; } catch (e) { return "100x100"; } })();
let etiketDpm = (() => { try { return Number(localStorage.getItem("etiketDpm")) || 8; } catch (e) { return 8; } })();
function etiketVerisi(x, k) {
  const rk = (x.rafKayitlari || []).find((r) => r.kid === k.kid);
  const rafAd = rk ? `${rk.rafAd || ""}${rk.kat ? " · K" + rk.kat : ""}${rk.bolme ? " · B" + rk.bolme : ""}` : "";
  return { ad: k.ad, kod: k.kod, miktar: n(netMiktar(k) - (k.redTip !== "geri" ? Number(k.red) || 0 : 0)), birim: k.birim || "", firma: x.firmaAd || "",
    tarih: gunYaz(x.kabulGunu), skt: gunYaz(k.skt), parti: k.parti || "", irsaliye: x.irsaliyeNo || "", barkod: k.etiketBarkod || k.barkod || urunBarkodu(k.kod) || "",
    paletKodu: k.paletKodu || "", depo: `${DEPO_AD[x.depo] || ""} · Mal kabul`, raf: rafAd };
}
async function etiketModal(x) {
  if (!x) return;
  if ((x.kalemler || []).some((k) => !k.paletKodu || (!k.etiketBarkod && netMiktar(k) > 0))) {
    try { x = await etiketBilgisiHazirla(x); } catch (e) { /* yetki yoksa mevcut bilgiyle */ }
  }
  const satirlar = (x.kalemler || []).filter((k) => netMiktar(k) > 0.0005);
  if (!satirlar.length) { toast("Etiketlenecek ürün yok.", "info"); return; }
  const root = $("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:820px;">
    <h3>🏷 Palet etiketleri — ${kacisEt(x.firmaAd || "")}</h3>
    <div class="u-flex" style="gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
      <select class="select" id="etBoyut" style="max-width:200px;">${Object.entries(BOYUTLAR).map(([k, v]) => `<option value="${k}" ${k === etiketBoyut ? "selected" : ""}>${v[2]}</option>`).join("")}</select>
      <select class="select" id="etDpm" style="max-width:150px;" title="Yazıcı çözünürlüğü"><option value="8" ${etiketDpm === 8 ? "selected" : ""}>203 dpi</option><option value="12" ${etiketDpm === 12 ? "selected" : ""}>300 dpi</option></select>
      <label style="font-size:12.5px;"><input type="checkbox" id="etHepsi" checked /> Hepsini seç</label>
    </div>
    <div style="display:flex;gap:14px;flex-wrap:wrap;">
      <div style="flex:1;min-width:260px;max-height:52vh;overflow:auto;">${satirlar.map((k, i) => `<label class="sip-kart" style="align-items:center;">
        <input type="checkbox" data-et="${i}" checked /> <div style="flex:1;"><b>${kacisEt(k.ad)}</b> <small>${n(netMiktar(k))} ${kacisEt(k.birim || "")}</small>
        <div><small class="u-mono">${kacisEt(k.paletKodu || "")} · ${kacisEt(k.etiketBarkod || "barkod yok")}</small></div></div>
        <input class="input" type="number" min="1" max="50" value="1" data-adet="${i}" style="width:62px;padding:5px;" title="Adet" /></label>`).join("")}</div>
      <div style="width:290px;text-align:center;"><img id="etOnizle" style="width:100%;border:1px solid var(--color-border);border-radius:6px;background:#fff;" alt="Önizleme" />
        <div class="u-text-soft" style="font-size:12px;">Önizleme (seçili ilk etiket)</div></div>
    </div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Kapat</button>
      <button class="btn btn-ghost" data-role="cihaz">🖨 Bu cihazdan yazdır</button>
      <button class="btn btn-primary" data-role="argox">Argox'a gönder</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  const secili = () => satirlar.flatMap((k, i) => root.querySelector(`[data-et="${i}"]`).checked ? Array(Math.max(1, Math.min(50, parseInt(root.querySelector(`[data-adet="${i}"]`).value) || 1))).fill(k) : []);
  const onizle = () => { const l = secili(); $("etOnizle").src = l.length ? etiketCiz(etiketVerisi(x, l[0]), etiketBoyut, etiketDpm).toDataURL() : ""; };
  $("etDpm").onchange = () => { etiketDpm = Number($("etDpm").value) || 8; try { localStorage.setItem("etiketDpm", etiketDpm); } catch (e) { /* yok */ } onizle(); };
  $("etBoyut").onchange = () => { etiketBoyut = $("etBoyut").value; try { localStorage.setItem("etiketBoyut", etiketBoyut); } catch (e) { /* yok */ } onizle(); };
  $("etHepsi").onchange = () => { root.querySelectorAll("[data-et]").forEach((c) => { c.checked = $("etHepsi").checked; }); onizle(); };
  root.querySelectorAll("[data-et],[data-adet]").forEach((c) => c.onchange = onizle);
  onizle();
  const canvaslar = () => secili().map((k) => etiketCiz(etiketVerisi(x, k), etiketBoyut, etiketDpm));
  root.querySelector('[data-role="cihaz"]').onclick = () => {
    const l = canvaslar(); if (!l.length) { toast("Etiket seçin.", "error"); return; }
    try { cihazdanYazdir(l, etiketBoyut); } catch (e) { toast(e.message, "error"); }
  };
  root.querySelector('[data-role="argox"]').onclick = async (ev) => {
    const l = canvaslar(); if (!l.length) { toast("Etiket seçin.", "error"); return; }
    ev.target.disabled = true; ev.target.textContent = "Gönderiliyor…";
    try {
      const y = await argoxaGonder({ db, collection, addDoc, onSnapshot, serverTimestamp }, l, etiketBoyut, ben.ad || ben.uid);
      toast(`🏷 ${l.length} etiket yazıcıya gönderildi (${y || "Argox"}).`, "success"); kapat();
    } catch (e) { toast(e.message + " — \"Bu cihazdan yazdır\" ile basabilirsiniz.", "error", 8000); ev.target.disabled = false; ev.target.textContent = "Argox'a gönder"; }
  };
}

/* ---------------- Rafa yerleştir (depocu) ---------------- */
function rafBekleyenler(liste = kabuller) {
  const l = [];
  for (const x of liste) {
    if (x.depo !== 99 || !["onay_bekliyor", "onaylandi"].includes(x.durum)) continue;
    for (const k of x.kalemler || []) {
      if (netMiktar(k) > 0.0005 && !(x.rafKayitlari || []).some((r) => r.kid === k.kid)) l.push({ x, k });
    }
  }
  return l;
}
let yerlestirTarayici = null;
function yerlestirCiz(vurgu = "") {
  const a = norm($("ara").value);
  const l = rafBekleyenler().filter(({ x, k }) => !a || norm(`${x.firmaAd} ${x.irsaliyeNo} ${k.ad} ${k.kod} ${k.paletKodu || ""}`).includes(a));
  $("listeBlok").innerHTML = `<div class="blok"><div class="u-flex" style="gap:8px;flex-wrap:wrap;align-items:center;">
      <input class="input" id="paletOkut" placeholder="Palet etiketini okutun (ya da ürün barkodu)…" style="flex:1;min-width:220px;" autocomplete="off" />
      <button class="btn btn-ghost" id="paletKamera" type="button">📷 Okut</button></div>
      <div id="yerlestirTarayiciAlan" class="u-hidden" style="max-width:360px;margin-top:8px;"></div>
      <div class="u-text-soft" style="font-size:12.5px;margin-top:6px;">Kabul edilip rafa konmamış paletler. Etiketi okutun, rafı seçin, "Yerleştir"e basın.</div></div>` +
    (!l.length ? '<div class="empty-state"><div class="empty-state__title">Rafa yerleşmeyi bekleyen palet yok</div></div>' :
    l.map(({ x, k }) => {
      const id = `${x.id}|${k.kid}`;
      return `<div class="mk ${vurgu === id ? "onay_bekliyor" : ""}" data-yer="${kacisEt(id)}" ${vurgu === id ? 'style="box-shadow:0 0 0 3px var(--color-gold);"' : ""}>
        <div class="mk-ust"><div><div class="mk-ad">${kacisEt(k.ad)} <span class="badge badge-gray">${n(netMiktar(k))} ${kacisEt(k.birim || "")}</span>${Number(k.red) > 0 && k.redTip !== "geri" ? ` <span class="badge badge-red">${n(k.red)} iade bekleyecek</span>` : ""}</div>
        <div class="mk-alt">${kacisEt(x.firmaAd || "")} · irs. ${kacisEt(x.irsaliyeNo || "")} · ${gunYaz(x.kabulGunu)} · <span class="u-mono">${kacisEt(k.paletKodu || k.kod)}</span>${k.skt ? " · SKT " + gunYaz(k.skt) : ""}</div></div></div>
        <div class="kalem-izgara" style="margin-top:8px;">
          <div class="genis"><label>Raf</label><select class="select" data-yraf>${'<option value="">— Raf seçin —</option>' + raflar.map((r) => `<option value="${r.id}">${kacisEt(r.ad)}</option>`).join("")}</select></div>
          <div data-ykat class="u-hidden"><label>Kat</label><input class="input" inputmode="numeric" data-ykatv placeholder="1" /></div>
          <div data-ykat class="u-hidden"><label>Bölme</label><input class="input" inputmode="numeric" data-ybolv placeholder="1" /></div>
          <div><label>Palet</label><input class="input" inputmode="numeric" data-ypal value="${k.palet || 1}" /></div>
          <div style="display:flex;align-items:flex-end;"><button class="btn btn-primary" data-yerlestir style="width:100%;">Yerleştir</button></div>
        </div></div>`;
    }).join(""));
  $("listeBlok").querySelectorAll("[data-yer]").forEach((kart) => {
    const [xid, kid] = kart.dataset.yer.split("|");
    const sel = kart.querySelector("[data-yraf]");
    sel.onchange = () => { const r = raflar.find((y) => y.id === sel.value); kart.querySelectorAll("[data-ykat]").forEach((d) => d.classList.toggle("u-hidden", !(r && !zeminMi(r)))); };
    kart.querySelector("[data-yerlestir]").onclick = async (ev) => {
      const r = raflar.find((y) => y.id === sel.value);
      if (!r) { toast("Raf seçin.", "error"); return; }
      const x = kabuller.find((y) => y.id === xid); if (!x) return;
      ev.target.disabled = true;
      try {
        const z = zeminMi(r);
        await rafaIsle({ ...x }, { [kid]: { rafId: r.id, rafAd: r.ad, kat: z ? 0 : parseInt(kart.querySelector("[data-ykatv]").value) || 1, bolme: z ? 0 : parseInt(kart.querySelector("[data-ybolv]").value) || 1, palet: parseInt(kart.querySelector("[data-ypal]").value) || 0 } });
        toast(`✓ ${r.ad} rafına yerleşti.`, "success");
      } catch (e) { toast(e.code || e.message, "error", 7000); ev.target.disabled = false; }
    };
  });
  const bul = (kod) => {
    kod = String(kod || "").trim(); if (!kod) return;
    const hepsi = rafBekleyenler();
    let h = hepsi.find(({ k }) => k.paletKodu === kod);
    if (!h) { const u = barkodBul(kod); if (u) h = hepsi.find(({ k }) => k.kod === u.kod); }
    if (!h) { toast(`Bekleyen palet bulunamadı: ${kod}`, "error"); return; }
    $("ara").value = "";
    yerlestirCiz(`${h.x.id}|${h.k.kid}`);
    const kart = document.querySelector(`[data-yer="${CSS.escape(h.x.id + "|" + h.k.kid)}"]`);
    if (kart) { kart.scrollIntoView({ block: "center", behavior: "smooth" }); kart.querySelector("[data-yraf]").focus(); }
  };
  $("paletOkut").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); const v = $("paletOkut").value; $("paletOkut").value = ""; bul(v); } };
  $("paletKamera").onclick = async () => {
    if (yerlestirTarayici) { yerlestirTarayici.durdur(); yerlestirTarayici = null; $("yerlestirTarayiciAlan").classList.add("u-hidden"); return; }
    $("yerlestirTarayiciAlan").classList.remove("u-hidden");
    yerlestirTarayici = new BarkodTarayici("yerlestirTarayiciAlan");
    try { await yerlestirTarayici.baslat((kod) => { yerlestirTarayici.durdur(); yerlestirTarayici = null; bul(kod); }); }
    catch (e) { yerlestirTarayici = null; $("yerlestirTarayiciAlan").classList.add("u-hidden"); toast("Kamera açılamadı.", "error"); }
  };
}

/* Fabrika: üretim föyüne "giriş" hareketi (düzeltmede aynı hareket güncellenir) */
async function foyeIsle(x) {
  const satirMap = new Map();
  for (const k of x.kalemler || []) {
    if (!k.fabrikaUrunId) continue;
    const m = yuv((Number(k.sayilan) || 0) - (k.redTip === "geri" ? Number(k.red) || 0 : 0));
    if (m > 0.0005) satirMap.set(k.fabrikaUrunId, yuv((satirMap.get(k.fabrikaUrunId) || 0) + m));
  }
  const satirlar = [...satirMap].map(([urunId, miktar]) => ({ urunId, miktar, rol: "giris" }));
  const h = { tip: "giris", gun: x.kabulGunu || bugun(), tedarikci: x.firmaAd || "", aciklama: `Mal kabul · irs. ${x.irsaliyeNo || ""}`,
    satirlar, malKabulId: x.id, olusturan: ben.ad || ben.uid };
  if (x.foyHareketId) {
    await updateDoc(doc(db, "fabrikaHareketleri", x.foyHareketId), { ...h, guncelleme: serverTimestamp() });
  } else {
    if (!satirlar.length) return 0;
    const r = await addDoc(collection(db, "fabrikaHareketleri"), { ...h, olusturma: serverTimestamp() });
    await updateDoc(doc(db, K, x.id), { foyHareketId: r.id });
    if (form && form.id === x.id) form.foyHareketId = r.id;
  }
  return satirlar.length;
}

/* ---------------- Rapor ---------------- */
$("rBas").value = new Date(Date.now() - 30 * 864e5).toLocaleDateString("sv-SE");
$("rBit").value = bugun();
$("rBas").onchange = () => raporCiz(); $("rBit").onchange = () => raporCiz();
const raporListe = () => kabuller.filter((x) => x.durum !== "taslak" && x.kabulGunu >= $("rBas").value && x.kabulGunu <= $("rBit").value && aramaUyar(x, norm($("ara").value)));
function raporCiz() {
  const l = raporListe();
  const m = new Map();
  for (const x of l) {
    const a = x.firmaKod || x.firmaAd;
    if (!m.has(a)) m.set(a, { ad: x.firmaAd, kabul: 0, kalem: 0, eksik: 0, fazla: 0, red: 0, mikroFark: 0, mikroYok: 0, tam: 0 });
    const o = m.get(a), f = farkSayisi(x);
    o.kabul++; o.kalem += kodOzet(x).length; o.eksik += f.eksik; o.fazla += f.fazla; o.red += f.red;
    if (!f.eksik && !f.fazla && !f.red) o.tam++;
    if (x.mikroIrsaliye?.farkVar && x.mikroIrsaliye?.durum === "mikroda_var") o.mikroFark++;
    if (x.mikroIrsaliye?.durum === "mikroda_yok") o.mikroYok++;
  }
  const s = [...m.values()].sort((a, b) => b.kabul - a.kabul);
  $("raporIcerik").innerHTML = !s.length ? '<div class="empty-state"><div class="empty-state__title">Bu aralıkta kabul yok</div></div>' :
    `<div class="table-wrap"><table class="data-table"><thead><tr><th>Firma</th><th class="sayi-h">Kabul</th><th class="sayi-h">Sorunsuz</th><th class="sayi-h">Kalem</th>
      <th class="sayi-h">Eksik gelen</th><th class="sayi-h">Fazla gelen</th><th class="sayi-h">Hasarlı/red</th><th class="sayi-h">Mikro'da fark</th><th class="sayi-h">Mikro'ya girilmemiş</th></tr></thead>
      <tbody>${s.map((o) => `<tr><td>${kacisEt(o.ad)}</td><td class="sayi-h">${o.kabul}</td><td class="sayi-h">%${Math.round(o.tam / o.kabul * 100)}</td><td class="sayi-h">${o.kalem}</td>
        <td class="sayi-h ${o.eksik ? "eksi" : ""}">${o.eksik}</td><td class="sayi-h ${o.fazla ? "arti" : ""}">${o.fazla}</td><td class="sayi-h ${o.red ? "eksi" : ""}">${o.red}</td>
        <td class="sayi-h ${o.mikroFark ? "eksi" : ""}">${o.mikroFark}</td><td class="sayi-h">${o.mikroYok}</td></tr>`).join("")}</tbody></table></div>
      <p class="u-text-soft" style="font-size:12.5px;">Eksik/fazla: sayılan miktarın irsaliyeden (irsaliye girilmediyse siparişten) farklı olduğu kalem sayısı.</p>`;
}
$("rExcel").onclick = () => excelIndir(raporListe(), `mal_kabul_${$("rBas").value}_${$("rBit").value}`);

function excelIndir(liste, ad) {
  if (!window.XLSX) { toast("Excel kütüphanesi yüklenemedi.", "error"); return; }
  const satir = [["Kabul günü", "Depo", "Firma", "Cari kodu", "İrsaliye no", "İrsaliye tarihi", "Sipariş", "Stok kodu", "Ürün", "Birim",
    "Sipariş kalan", "İrsaliye", "Sayılan", "İrsaliye farkı", "Hasarlı/red", "Red nedeni", "Red durumu", "Mikro'ya", "SKT", "Parti", "Raf", "Durum", "Mikro durumu", "Mikro evrak", "Sayan", "Onaylayan"]];
  for (const x of liste) {
    const md = x.mikroIrsaliye || {};
    const mikroD = { mikroda_var: md.farkVar ? "Mikro'da var - FARK" : "Mikro'da var - aynı", mikroda_yok: "Mikro'ya girilmemiş", tamam: "Mikro'ya yazıldı", hata: "Hata: " + (md.mesaj || "") }[md.durum] || md.durum || "";
    for (const k of x.kalemler || []) {
      const say = sayiMi(k.sayilan) ? Number(k.sayilan) : null, irs = sayiMi(k.irsaliye) ? Number(k.irsaliye) : null;
      satir.push([x.kabulGunu || "", x.depo, x.firmaAd || "", x.firmaKod || "", x.irsaliyeNo || "", x.irsaliyeTarihi || "", (k.siparis || []).map((s) => s.evrak).join(", "),
        k.kod || "", k.ad || "", k.birim || "", sayiMi(k.siparisKalan) ? Number(k.siparisKalan) : "", irs ?? "", say ?? "", irs !== null && say !== null ? yuv(say - irs) : "",
        Number(k.red) || 0, Number(k.red) ? k.redNeden || "" : "", Number(k.red) ? (k.redTip === "geri" ? "Araçla geri" : "İade bekliyor") : "",
        say !== null ? yuv(say - (k.redTip === "geri" ? Number(k.red) || 0 : 0)) : "", k.skt || "", k.parti || "", k.rafAd || "",
        (DURUM[x.durum] || [x.durum])[0], mikroD, md.evrak || "", x.tamamlayan || x.olusturan || "", x.onaylayan || ""]);
    }
  }
  const ws = window.XLSX.utils.aoa_to_sheet(satir);
  ws["!cols"] = satir[0].map((b, i) => ({ wch: [11, 6, 28, 12, 18, 11, 14, 12, 30, 7][i] || 12 }));
  const wb = window.XLSX.utils.book_new(); window.XLSX.utils.book_append_sheet(wb, ws, "Mal kabul");
  window.XLSX.writeFile(wb, ad.replace(/[^\wğüşıöçĞÜŞİÖÇ.-]+/g, "_") + ".xlsx");
}
