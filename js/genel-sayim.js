// ============================================================================
// GENEL SAYIM — merkez (99), fabrika (102) ve şubeler aynı gün, kör sayım
//   Admin: sayımı açar, yerleri seçer, canlı takip eder, farkları hesaplatır,
//          büyük farklarda ikinci sayım ister, onaylar -> Mikro'ya SAYIM SONUÇLARI fişi
//   Sayan (depocu / fabrika / şube): telefonla barkod okutur ya da ürün seçer, kg / adet yazar.
//          Mikro stoğunu görmez. Aynı ürün birkaç yerde / birkaç kişide sayılırsa toplanır.
// Veri: genelSayimlar, genelSayimYerleri, genelSayimSatirlari, genelSayimFarklari (sunucu yazar)
// ============================================================================
import { auth, signOut, sayfaKorumasi, db } from "./firebase.js";
import {
  collection, doc, addDoc, updateDoc, deleteDoc, getDoc, getDocs, setDoc, onSnapshot, query, where, serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { raflariDinle, katalogDinle, tumGozleriGetir, gozKaydet, gozSil, gozId as gozIdHesap, rafKalemiEkle, rafKalemiGuncelle, rafKalemiSil, rafHareketiKaydet } from "./veri.js?v=20261219";
import { arayuzHazirla, toast, onayIste, girdiIste, kacisEt, sayiBicimle } from "./utils.js";
import { Kamera, kameraHataMetni } from "./kamera.js?v=20261230";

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
/* Ürün / miktar paneli ekranın altında sabit: sayfa (html) eski kalsa bile kendisi kurulur */
(function panelKur() {
  if (!document.getElementById("gsPanelStil")) {
    const st = document.createElement("style"); st.id = "gsPanelStil";
    st.textContent = `#urunKutu.urun-panel{position:fixed!important;left:0;right:0;bottom:0;z-index:60;max-width:760px;margin:0 auto;padding:0 6px}
      #urunKutu.urun-panel .urun-kutu{margin:0;background:var(--color-surface,#fff);border:2px solid var(--color-gold,#c49a2c);border-radius:14px 14px 0 0;box-shadow:0 -8px 28px rgba(0,0,0,.28);max-height:78vh;overflow:auto;padding:12px 12px calc(12px + env(safe-area-inset-bottom))}
      body.panel-acik .page{padding-bottom:320px}`;
    document.head.appendChild(st);
  }
  let el = document.getElementById("urunKutu");
  if (el && el.parentElement !== document.body) el.remove(), el = null;   // eski sürümde sayfanın içindeydi
  if (!el) { el = document.createElement("div"); el.id = "urunKutu"; document.body.appendChild(el); }
  el.className = "urun-panel";
})();
const DURUM = { sayimda: ["Sayılıyor", "badge-amber"], bitti: ["Sayım bitti", "badge-blue"], onaylandi: ["Onaylandı", "badge-green"] };
const bugun = () => new Date().toLocaleDateString("sv-SE");
const gunYaz = (g) => { if (!g) return ""; const [y, a, d] = String(g).slice(0, 10).split("-"); return `${d}.${a}.${y}`; };
const saatYaz = (v) => { const d = v?.toDate ? v.toDate() : null; return d ? d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }) : ""; };
const yuv = (x) => Math.round((Number(x) || 0) * 1000) / 1000;
const n = (x) => sayiBicimle(yuv(x));
const tl = (x) => sayiBicimle(Math.round((Number(x) || 0) * 100) / 100);
// Arama için harf katlama: i/ı/İ/I, ş/s, ğ/g, ü/u, ö/o, ç/c aynı sayılır (ekranda yazıldığı gibi görünür)
const norm = (s) => String(s || "").toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/ş/g, "s").replace(/ğ/g, "g")
  .replace(/ü/g, "u").replace(/ö/g, "o").replace(/ç/g, "c").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const rozet = (d) => { const x = DURUM[d] || [d, "badge-gray"]; return `<span class="badge ${x[1]}">${x[0]}</span>`; };

let ben = null, rol = "", uid = "", admin = false;
let katalog = [], raflar = [], barkodMap = new Map(), gozler = [];
const GOZ_ON = "GÖZ: ";
const gozReyon = (g) => String(g.reyon || "").trim() || "Reyonsuz";
const zeminMi = (raf) => /ORTA/.test(String(raf?.ad || "").replace(/i/g, "İ").toUpperCase());
let katV = "", bolmeV = "";
let degisenGoz = null;   // "bu gözde başka ürün var" denen göz: sıradaki okutulan ürün onun yerine sayılır
const secRaf = () => raflar.find((r) => r.ad === bolge) || null;   // seçili bölge bir rafsa
let dinleyiciler = [];
const temizle = () => {
  dinleyiciler.forEach((f) => { try { f(); } catch (e) { /* yok */ } }); dinleyiciler = [];
  secUrun = null; degisenGoz = null; if ($("urunKutu")) $("urunKutu").innerHTML = ""; document.body.classList.remove("panel-acik");
};

let basladi = false;
sayfaKorumasi(["admin", "depocu", "fabrika", "sube"], (k) => {
  if (basladi) return; basladi = true;
  ben = k; rol = k.rol; admin = rol === "admin"; uid = auth.currentUser?.uid || k.uid || "";
  $("kullaniciAdi").textContent = k.subeAdi || k.ad || ""; $("rolEtiketi").textContent = rol;
  katalogDinle((l) => { katalog = l.filter((u) => u.aktif !== false); });
  if (rol === "admin" || rol === "depocu") {
    raflariDinle((l) => { raflar = l.sort((a, b) => String(a.ad).localeCompare(String(b.ad), "tr", { numeric: true })); });
    tumGozleriGetir().then((l) => { gozler = l.sort((a, b) => gozReyon(a).localeCompare(gozReyon(b), "tr", { numeric: true }) || String(a.ad).localeCompare(String(b.ad), "tr")); }).catch(() => {});
  }
  onSnapshot(collection(db, "barkodlar"), (s) => { barkodMap = new Map(s.docs.filter((d) => d.id !== "_sayac").map((d) => [d.id, d.data()])); }, () => {});
  if (admin) yonetimListesi(); else sayanGiris();
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };

/* ============================================================================
   ADMIN
   ============================================================================ */
function yonetimListesi() {
  temizle(); tarayiciKapat();
  $("baslik").textContent = "Genel Sayım"; $("altBaslik").textContent = "Merkez, fabrika ve şubelerin genel sayımı. Sayanlar Mikro stoğunu görmez.";
  $("yeniBtn").classList.remove("u-hidden"); $("geriBtn").classList.add("u-hidden");
  $("yeniBtn").onclick = yeniSayimModal;
  dinleyiciler.push(onSnapshot(collection(db, "genelSayimlar"), (s) => {
    const l = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.tarih).localeCompare(String(a.tarih)));
    $("icerik").innerHTML = !l.length ? '<div class="empty-state"><div class="empty-state__title">Henüz genel sayım yok</div><div class="empty-state__text">"+ Yeni genel sayım" ile başlayın.</div></div>'
      : l.map((g) => `<div class="gs ${g.durum === "kapandi" ? "onaylandi" : "sayimda"}"><div class="gs-ust"><div>
          <div class="gs-ad">${kacisEt(g.ad)} ${g.durum === "kapandi" ? '<span class="badge badge-green">Kapandı</span>' : '<span class="badge badge-amber">Açık</span>'}</div>
          <div class="gs-alt">Sayım günü ${gunYaz(g.tarih)} · ${(g.yerler || []).length} yer · açan ${kacisEt(g.olusturan || "")}</div></div>
          <button class="btn btn-primary btn-sm" data-ac="${g.id}">Aç</button></div></div>`).join("");
    $("icerik").querySelectorAll("[data-ac]").forEach((b) => b.onclick = () => sayimDetay(b.dataset.ac));
  }, (e) => { $("icerik").innerHTML = `<div class="u-text-soft">Okunamadı: ${kacisEt(e.code || e.message)} — Firestore kuralları eklendi mi?</div>`; }));
}

async function yeniSayimModal() {
  const root = $("modalRoot");
  let subeler = [];
  try {
    const s = await getDocs(query(collection(db, "kullanicilar"), where("rol", "==", "sube")));
    subeler = s.docs.map((d) => ({ uid: d.id, ...d.data() })).sort((a, b) => (a.subeAdi || a.ad || "").localeCompare(b.subeAdi || b.ad || "", "tr"));
  } catch (e) { toast("Şube listesi okunamadı: " + (e.code || e.message), "error"); }
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:640px;">
    <h3>Yeni genel sayım</h3>
    <div class="input-row"><div class="field"><label>Adı</label><input class="input" id="gsAd" value="${new Date().getFullYear()} yıl sonu sayımı" /></div>
      <div class="field"><label>Sayım günü</label><input class="input" type="date" id="gsTarih" value="${bugun()}" /></div></div>
    <p class="u-text-soft" style="font-size:12.5px;margin:0 0 8px;">Mikro stoğu bu günün <b>sonu</b> itibarıyla alınır. Merkez ve fabrikada işlem durmuş olmalı; şubeler kapanıştan sonra sayar.</p>
    <div style="max-height:45vh;overflow:auto;border:1px solid var(--color-border);border-radius:8px;padding:8px 10px;">
      <label style="display:block;padding:4px 0;"><input type="checkbox" data-yer="merkez" checked /> <b>Merkez depo (99)</b></label>
      <label style="display:block;padding:4px 0;"><input type="checkbox" data-yer="fabrika" checked /> <b>Fabrika (102)</b></label>
      <div style="margin:6px 0 2px;font-size:12px;color:var(--color-ink-soft);">Şubeler <a href="#" id="gsHepsi" style="margin-left:6px;">hepsini seç</a></div>
      ${subeler.map((s) => `<label style="display:block;padding:3px 0;"><input type="checkbox" data-yer="${s.uid}" ${s.franchisee ? "" : "checked"} /> ${kacisEt(s.subeAdi || s.ad || s.uid)} ${s.franchisee ? '<span class="badge badge-gray">Franchise</span>' : ""}</label>`).join("")}
    </div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" data-role="ok">Sayımı başlat</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  $("gsHepsi").onclick = (e) => { e.preventDefault(); root.querySelectorAll("[data-yer]").forEach((c) => { c.checked = true; }); };
  root.querySelector('[data-role="ok"]').onclick = async (ev) => {
    const ad = $("gsAd").value.trim(), tarih = $("gsTarih").value;
    const secili = [...root.querySelectorAll("[data-yer]:checked")].map((c) => c.dataset.yer);
    if (!ad || !tarih || !secili.length) { toast("Ad, gün ve en az bir yer seçin.", "error"); return; }
    ev.target.disabled = true;
    try {
      const g = await addDoc(collection(db, "genelSayimlar"), { ad, tarih, durum: "acik", olusturan: ben.ad || "", olusturma: serverTimestamp(), yerler: secili });
      const b = writeBatch(db);
      for (const y of secili) {
        const s = subeler.find((x) => x.uid === y);
        const tip = y === "merkez" ? "merkez" : y === "fabrika" ? "fabrika" : "sube";
        b.set(doc(db, "genelSayimYerleri", `${g.id}_${y}`), {
          gid: g.id, sayimAd: ad, tarih, tip, subeId: tip === "sube" ? y : "", subeAdi: s ? (s.subeAdi || s.ad || "") : "",
          ad: tip === "merkez" ? "Merkez depo" : tip === "fabrika" ? "Fabrika" : (s?.subeAdi || s?.ad || y), durum: "sayimda", bitenBolgeler: [], tekrar: [], olusturma: serverTimestamp()
        });
      }
      await b.commit();
      kapat(); toast("Genel sayım başladı. Sayanlar telefonda Genel Sayım sayfasını açsın.", "success", 5000);
      sayimDetay(g.id);
    } catch (e) { ev.target.disabled = false; toast(e.code || e.message, "error"); }
  };
}

let detayGid = null;
function sayimDetay(gid) {
  temizle(); tarayiciKapat(); detayGid = gid;
  $("yeniBtn").classList.add("u-hidden"); $("geriBtn").classList.remove("u-hidden"); $("geriBtn").onclick = yonetimListesi;
  let g = null, yerler = [], satirlar = [];
  const ciz = () => {
    if (!g) return;
    $("baslik").textContent = g.ad; $("altBaslik").textContent = `Sayım günü ${gunYaz(g.tarih)} · Mikro stoğu bu günün sonuna göre karşılaştırılır.`;
    const ist = new Map();
    for (const s of satirlar) {
      const x = ist.get(s.yerKey) || { kayit: 0, urun: new Set(), sayan: new Set(), son: 0 };
      x.kayit++; x.urun.add(s.kod); x.sayan.add(s.sayan || ""); x.son = Math.max(x.son, s.tarih?.seconds || 0);
      ist.set(s.yerKey, x);
    }
    const top = { kayit: satirlar.length, bitti: yerler.filter((y) => y.durum !== "sayimda").length, onay: yerler.filter((y) => y.durum === "onaylandi").length };
    $("icerik").innerHTML = `<div class="ozet">${[["Yer", yerler.length], ["Sayımı biten", top.bitti], ["Onaylanan", top.onay], ["Toplam kayıt", top.kayit]]
      .map(([e, v]) => `<div class="kutu"><div class="sayi">${v}</div><div class="etiket">${e}</div></div>`).join("")}</div>
      <div class="u-flex" style="gap:8px;margin-bottom:10px;flex-wrap:wrap;">
        <button class="btn btn-ghost btn-sm" id="gsExcel">⬇ Excel (tüm yerler, farklar)</button>
        ${g.durum !== "kapandi" ? '<button class="btn btn-ghost btn-sm" id="gsKapat">Sayımı kapat</button>' : ""}
        ${!satirlar.length ? '<button class="btn btn-danger btn-sm" id="gsSil">Sil</button>' : ""}</div>
      <div class="yer-izgara">${yerler.map((y) => {
        const x = ist.get(y.id) || { kayit: 0, urun: new Set(), sayan: new Set(), son: 0 };
        const f = y.fark || {}, m = y.mikroSayim || {};
        const eski = f.durum === "tamam" && x.son && f.bitis?.seconds && x.son > f.bitis.seconds;   // farktan sonra yeni kayıt girilmiş
        const fy = f.durum === "tamam" ? `<span class="badge ${Math.abs(f.toplamFark || 0) > 0.005 ? "badge-red" : "badge-green"}">Fark ${tl(f.toplamFark)} ₺ · ${f.farkliKalem} ürün</span>${f.sayilmayan ? ` <span class="badge badge-amber">${f.sayilmayan} sayılmayan stoklu</span>` : ""}`
          : f.durum === "bekliyor" || f.durum === "isleniyor" ? '<span class="badge badge-blue">Fark hesaplanıyor…</span>' : f.durum === "hata" ? `<span class="badge badge-red" title="${kacisEt(f.mesaj || "")}">Fark hatası</span>` : "";
        const my = m.durum === "tamam" ? `<span class="badge badge-green">Mikro fişi: ${kacisEt(m.evrak)}</span>` : m.durum === "bekliyor" || m.durum === "isleniyor" ? '<span class="badge badge-blue">Mikro\'ya yazılıyor…</span>'
          : m.durum === "hata" ? '<span class="badge badge-red">Mikro hatası</span>' : "";
        return `<div class="gs ${y.durum}"><div class="gs-ad">${kacisEt(y.ad)} ${rozet(y.durum)}</div>
          <div class="gs-alt">${x.kayit} kayıt · ${x.urun.size} ürün · ${x.sayan.size} kişi${x.son ? " · son " + saatYaz({ toDate: () => new Date(x.son * 1000) }) : ""}${y.tekrar?.length ? ` · <b>${y.tekrar.length} ürün 2. sayımda</b>` : ""}</div>
          <div class="gs-alt" style="margin-top:5px;">${fy} ${my}</div>
          ${eski ? '<div class="gs-alt" style="color:var(--color-red);">Farklar hesaplandıktan sonra yeni kayıt girildi; onaydan önce yeniden hesaplayın.</div>' : ""}
          ${f.durum === "hata" ? `<div class="gs-alt" style="color:var(--color-red);">${kacisEt(f.mesaj || "")}</div>` : ""}${m.durum === "hata" ? `<div class="gs-alt" style="color:var(--color-red);">${kacisEt(m.mesaj || "")}</div>` : ""}
          <div class="gs-btn">
            ${y.durum !== "onaylandi" ? `<button class="btn btn-ghost btn-sm" data-say="${y.id}">Say</button><button class="btn btn-ghost btn-sm" data-excel="${y.id}">⬆ Excel'den yükle</button>` : ""}
            ${satirlar.some((s) => s.yerKey === y.id && s.yuklemeId) ? `<button class="btn btn-ghost btn-sm" data-yuklemeler="${y.id}">Excel yüklemeleri</button>` : ""}
            <button class="btn btn-ghost btn-sm" data-hesap="${y.id}">${f.durum === "tamam" ? "↻ Farkı yeniden hesapla" : "Farkları hesapla"}</button>
            ${f.durum === "tamam" ? `<button class="btn btn-ghost btn-sm" data-farklar="${y.id}">Farklar</button>` : ""}
            ${y.durum === "sayimda" ? `<button class="btn btn-ghost btn-sm" data-bitir="${y.id}">Sayımı bitir</button>` : ""}
            ${y.durum === "bitti" ? `<button class="btn btn-ghost btn-sm" data-yenidenac="${y.id}">Yeniden aç</button>` : ""}
            ${y.durum !== "onaylandi" && f.durum === "tamam" && !eski ? `<button class="btn btn-primary btn-sm" data-onay="${y.id}">Onayla → Mikro</button>` : ""}
            ${m.durum === "hata" ? `<button class="btn btn-ghost btn-sm" data-mikrotekrar="${y.id}">↻ Mikro'ya tekrar</button>` : ""}
          </div></div>`;
      }).join("")}</div>`;
    const yer = (id) => yerler.find((y) => y.id === id);
    $("icerik").querySelectorAll("[data-say]").forEach((b) => b.onclick = () => sayimEkrani(yer(b.dataset.say)));
    $("icerik").querySelectorAll("[data-excel]").forEach((b) => b.onclick = () => excelYukle(yer(b.dataset.excel)));
    $("icerik").querySelectorAll("[data-yuklemeler]").forEach((b) => b.onclick = () => yuklemelerModal(yer(b.dataset.yuklemeler), satirlar.filter((s) => s.yerKey === b.dataset.yuklemeler && s.yuklemeId)));
    $("icerik").querySelectorAll("[data-hesap]").forEach((b) => b.onclick = async () => { await updateDoc(doc(db, "genelSayimYerleri", b.dataset.hesap), { fark: { durum: "bekliyor", istek: serverTimestamp() } }); toast("Mikro'dan okunuyor…", "info"); });
    $("icerik").querySelectorAll("[data-farklar]").forEach((b) => b.onclick = () => farklarModal(yer(b.dataset.farklar)));
    $("icerik").querySelectorAll("[data-bitir]").forEach((b) => b.onclick = async () => {
      if (!(await onayIste({ baslik: "Sayımı bitir", metin: `${yer(b.dataset.bitir).ad} sayımı bitirilsin mi? Sayanlar artık kayıt ekleyemez. Farklar hesaplanacak.`, onayMetni: "Bitir" }))) return;
      await updateDoc(doc(db, "genelSayimYerleri", b.dataset.bitir), { durum: "bitti", bitiren: ben.ad || "", bitisTarihi: serverTimestamp(), fark: { durum: "bekliyor", istek: serverTimestamp() } });
    });
    $("icerik").querySelectorAll("[data-yenidenac]").forEach((b) => b.onclick = async () => { await updateDoc(doc(db, "genelSayimYerleri", b.dataset.yenidenac), { durum: "sayimda" }); toast("Yeniden sayıma açıldı.", "info"); });
    $("icerik").querySelectorAll("[data-onay]").forEach((b) => b.onclick = () => onayModal(yer(b.dataset.onay), satirlar.filter((s) => s.yerKey === b.dataset.onay)));
    $("icerik").querySelectorAll("[data-mikrotekrar]").forEach((b) => b.onclick = async () => { await updateDoc(doc(db, "genelSayimYerleri", b.dataset.mikrotekrar), { "mikroSayim.durum": "bekliyor", "mikroSayim.mesaj": "" }); });
    if ($("gsKapat")) $("gsKapat").onclick = async () => {
      const acik = yerler.filter((y) => y.durum !== "onaylandi");
      if (!(await onayIste({ baslik: "Sayımı kapat", metin: acik.length ? `${acik.length} yer henüz onaylanmadı. Yine de kapatılsın mı? (Kayıtlar silinmez.)` : "Genel sayım kapatılsın mı?", onayMetni: "Kapat" }))) return;
      await updateDoc(doc(db, "genelSayimlar", gid), { durum: "kapandi" });
    };
    if ($("gsSil")) $("gsSil").onclick = async () => {
      if (!(await onayIste({ baslik: "Sil", metin: "Hiç kayıt yok. Genel sayım silinsin mi?", onayMetni: "Sil", tehlikeli: true }))) return;
      const b = writeBatch(db); yerler.forEach((y) => b.delete(doc(db, "genelSayimYerleri", y.id))); b.delete(doc(db, "genelSayimlar", gid)); await b.commit();
      yonetimListesi();
    };
    $("gsExcel").onclick = () => excelTum(g, yerler, satirlar);
  };
  dinleyiciler.push(onSnapshot(doc(db, "genelSayimlar", gid), (s) => { g = s.exists() ? { id: s.id, ...s.data() } : null; ciz(); }));
  dinleyiciler.push(onSnapshot(query(collection(db, "genelSayimYerleri"), where("gid", "==", gid)), (s) => {
    const sira = { merkez: 0, fabrika: 1, sube: 2 };
    yerler = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (sira[a.tip] - sira[b.tip]) || String(a.ad).localeCompare(String(b.ad), "tr"));
    ciz();
  }));
  dinleyiciler.push(onSnapshot(query(collection(db, "genelSayimSatirlari"), where("gid", "==", gid)), (s) => { satirlar = s.docs.map((d) => ({ id: d.id, ...d.data() })); ciz(); }));
}

async function farkVerisi(yerId) {
  const s = await getDoc(doc(db, "genelSayimFarklari", yerId));
  if (!s.exists()) throw new Error("Farklar henüz hesaplanmadı.");
  return s.data();
}
async function farklarModal(y) {
  let f;
  try { f = await farkVerisi(y.id); } catch (e) { toast(e.message, "error"); return; }
  const root = $("modalRoot");
  let filtre = "fark", ara = "";
  const satirHtml = () => {
    const a = norm(ara);
    let l = f.kalemler.filter((k) => !a || norm(k.ad + " " + k.kod).includes(a));
    if (filtre === "fark") l = l.filter((k) => Math.abs(k.fark) > 0.0005);
    if (filtre === "buyuk") l = l.filter((k) => Math.abs(k.tutar) >= 500 || (k.mikro ? Math.abs(k.fark / k.mikro) > 0.1 : Math.abs(k.fark) > 0.0005));
    l = [...l].sort((p, q) => Math.abs(q.tutar) - Math.abs(p.tutar));
    const sayilmayan = filtre === "sayilmayan";
    if (sayilmayan) {
      const s = f.sayilmayan.filter((k) => !a || norm(k.ad + " " + k.kod).includes(a));
      return `<table class="data-table kucuk-tablo"><thead><tr><th>Kod</th><th>Ürün</th><th class="sayi-h">Mikro stoğu</th><th class="sayi-h">Tutar</th><th>2. sayım</th></tr></thead><tbody>
        ${s.map((k) => `<tr><td class="u-mono">${kacisEt(k.kod)}</td><td>${kacisEt(k.ad)}</td><td class="sayi-h">${n(k.mikro)} ${kacisEt(k.birim)}</td><td class="sayi-h eksi">${tl(k.tutar)}</td>
          <td><input type="checkbox" data-tk="${kacisEt(k.kod)}" ${y.tekrar?.includes(k.kod) ? "checked" : ""} /></td></tr>`).join("") || '<tr><td colspan="5" class="u-text-soft">Yok.</td></tr>'}</tbody></table>`;
    }
    return `<table class="data-table kucuk-tablo"><thead><tr><th>Kod</th><th>Ürün</th><th class="sayi-h">Sayılan</th><th class="sayi-h">Mikro</th><th class="sayi-h">Fark</th><th class="sayi-h">Tutar</th><th>2. sayım</th></tr></thead><tbody>
      ${l.map((k) => `<tr class="${Math.abs(k.fark) > 0.0005 ? (k.tutar < 0 ? "row-missing" : "row-checked") : ""}"><td class="u-mono">${kacisEt(k.kod)}</td><td>${kacisEt(k.ad)}${k.tur2 ? ' <span class="badge badge-blue">2. sayım</span>' : ""}<br><small class="u-text-soft">${k.kayit} kayıt${k.ikinci !== null && k.ikinci !== undefined ? ` · 1.: ${n(k.ilk)} · 2.: ${n(k.ikinci)}` : ""}</small></td>
        <td class="sayi-h"><b>${n(k.sayilan)}</b> ${kacisEt(k.birim)}</td><td class="sayi-h">${n(k.mikro)}</td>
        <td class="sayi-h ${k.fark < -0.0005 ? "eksi" : k.fark > 0.0005 ? "arti" : ""}">${Math.abs(k.fark) > 0.0005 ? (k.fark > 0 ? "+" : "") + n(k.fark) : "✓"}</td>
        <td class="sayi-h ${k.tutar < 0 ? "eksi" : k.tutar > 0 ? "arti" : ""}">${tl(k.tutar)}</td>
        <td><input type="checkbox" data-tk="${kacisEt(k.kod)}" ${y.tekrar?.includes(k.kod) ? "checked" : ""} /></td></tr>`).join("") || '<tr><td colspan="7" class="u-text-soft">Yok.</td></tr>'}</tbody></table>`;
  };
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:1000px;">
    <h3>${kacisEt(y.ad)} — farklar <span class="u-text-soft" style="font-size:12.5px;">(depo ${f.depo}, ${gunYaz(f.tarih)} gün sonu)</span></h3>
    <div class="ozet">${[["Sayılan ürün", f.kalemler.length], ["Farklı", f.farkliKalem], ["Eksik tutar", tl(f.toplamEksi) + " ₺"], ["Fazla tutar", tl(f.toplamArti) + " ₺"], ["Net fark", tl(f.toplamFark) + " ₺"], ["Sayılmayan stoklu", f.sayilmayan.length]]
      .map(([e, v]) => `<div class="kutu"><div class="sayi" style="font-size:16px;">${v}</div><div class="etiket">${e}</div></div>`).join("")}</div>
    <div class="u-flex" style="gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px;">
      <select class="select" id="fFiltre" style="max-width:240px;"><option value="fark">Sadece farklı olanlar</option><option value="buyuk">Büyük farklar (≥500 ₺ ya da %10)</option><option value="hepsi">Hepsi</option><option value="sayilmayan">Sayılmayan ama Mikro'da stoğu olan</option></select>
      <input class="input" id="fAra" placeholder="Ürün ara…" style="max-width:220px;" />
    </div>
    <div class="table-wrap" style="max-height:52vh;overflow:auto;" id="fTablo">${satirHtml()}</div>
    <p class="u-text-soft" style="font-size:12px;">"2. sayım" işaretlenen ürünler sayanların ekranında kırmızı listede çıkar; ikinci sayım yapılırsa o geçerli olur. Hesap: ${f.hesapZamani?.toDate ? f.hesapZamani.toDate().toLocaleString("tr-TR") : ""}</p>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="excel">⬇ Excel</button><button class="btn btn-ghost" data-role="iptal">Kapat</button>
      ${y.durum !== "onaylandi" ? '<button class="btn btn-primary" data-role="tekrar">İşaretlileri 2. sayıma gönder</button>' : ""}</div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  const secim = new Set(y.tekrar || []);
  const bagla = () => root.querySelectorAll("[data-tk]").forEach((c) => c.onchange = () => { c.checked ? secim.add(c.dataset.tk) : secim.delete(c.dataset.tk); });
  bagla();
  $("fFiltre").onchange = () => { filtre = $("fFiltre").value; $("fTablo").innerHTML = satirHtml(); bagla(); };
  $("fAra").oninput = () => { ara = $("fAra").value; $("fTablo").innerHTML = satirHtml(); bagla(); };
  root.querySelector('[data-role="excel"]').onclick = () => excelFark(y, f);
  const tb = root.querySelector('[data-role="tekrar"]');
  if (tb) tb.onclick = async () => {
    await updateDoc(doc(db, "genelSayimYerleri", y.id), { tekrar: [...secim], durum: secim.size ? "sayimda" : y.durum });
    kapat(); toast(secim.size ? `${secim.size} ürün ikinci sayıma gönderildi, sayım yeniden açıldı.` : "İkinci sayım listesi temizlendi.", "success");
  };
}

/* Toplama gözlerinde sayılan miktarlar (2. sayım istenen üründe 2. sayım geçerli) -> {gozId: miktar} */
function gozSayimlari(y, satirlar) {
  const t1 = new Map(), t2 = new Map(), tekrar = new Set(y.tekrar || []);
  for (const s of satirlar) {
    if (!s.gozId) continue;
    const m = Number(s.tur) === 2 ? t2 : t1;
    m.set(s.gozId, (m.get(s.gozId) || 0) + (Number(s.miktar) || 0));
  }
  const kodu = new Map(satirlar.filter((s) => s.gozId).map((s) => [s.gozId, s.kod]));
  const sonuc = new Map();
  for (const id of new Set([...t1.keys(), ...t2.keys()])) {
    const ikinci = t2.has(id) && (tekrar.has(kodu.get(id)) || !t1.has(id));
    sonuc.set(id, yuv(ikinci ? t2.get(id) : t1.get(id)));
  }
  return sonuc;
}
/* Gözü tanımlı olmadan toplama alanında sayılanlar -> [{kod, ad, birim, reyon, miktar}] */
function tanimsizGozler(y, satirlar) {
  const t1 = new Map(), t2 = new Map(), bilgi = new Map(), tekrar = new Set(y.tekrar || []);
  for (const s of satirlar) {
    if (s.gozId || s.yerine || !(s.bolge || "").startsWith(GOZ_ON)) continue;
    const reyon = s.gozReyon || s.bolge.slice(GOZ_ON.length), a = `${s.kod}|${reyon}`;
    if (gozler.some((g) => (g.kod === s.kod && gozReyon(g) === reyon) || g.id === gozIdHesap(s.kod, reyon))) continue;   // gözü var (sonradan tanımlanmış)
    (Number(s.tur) === 2 ? t2 : t1).set(a, ((Number(s.tur) === 2 ? t2 : t1).get(a) || 0) + (Number(s.miktar) || 0));
    bilgi.set(a, { kod: s.kod, ad: s.ad, birim: s.birim || "", reyon });
  }
  return [...bilgi].map(([a, b]) => ({ ...b, miktar: yuv(t2.has(a) && (tekrar.has(b.kod) || !t1.has(a)) ? t2.get(a) : t1.get(a)) }));
}
/* Raf sayımları: {rafId: Map("kod|kat|bolme" -> {kod, ad, birim, kat, bolme, miktar})} (2. sayım kuralı ürün bazında) */
function rafSayimlari(y, satirlar) {
  const tekrar = new Set(y.tekrar || []);
  const ikinciVar = new Set(satirlar.filter((s) => s.rafId && Number(s.tur) === 2).map((s) => s.rafId + "|" + s.kod));
  const birinciVar = new Set(satirlar.filter((s) => s.rafId && Number(s.tur || 1) === 1).map((s) => s.rafId + "|" + s.kod));
  const sonuc = new Map();
  for (const s of satirlar) {
    if (!s.rafId) continue;
    const a = s.rafId + "|" + s.kod;
    const ikinciGecerli = ikinciVar.has(a) && (tekrar.has(s.kod) || !birinciVar.has(a));
    if ((Number(s.tur) === 2) !== ikinciGecerli) continue;
    if (!sonuc.has(s.rafId)) sonuc.set(s.rafId, new Map());
    const m = sonuc.get(s.rafId), k = `${s.kod}|${s.kat || 0}|${s.bolme || 0}`;
    const x = m.get(k) || { kod: s.kod, ad: s.ad, birim: s.birim || "", kat: Number(s.kat) || 0, bolme: Number(s.bolme) || 0, miktar: 0 };
    x.miktar = yuv(x.miktar + (Number(s.miktar) || 0)); m.set(k, x);
  }
  return sonuc;
}
/* Raf kayıtlarını sayıma göre düzelt. Bitti işaretli raflarda sayılmayan ürün kayıttan çıkar. İade bekleyenlere dokunulmaz. */
async function raflariGuncelle(y, satirlar) {
  const sayim = rafSayimlari(y, satirlar), biten = new Set(y.bitenBolgeler || []);
  const yapan = ben.ad || "admin";
  let guncel = 0, yeni = 0, silinen = 0;
  for (const [rafId, gruplar] of sayim) {
    const raf = raflar.find((r) => r.id === rafId); if (!raf) continue;
    const mevcut = (await getDocs(collection(db, "raflar", rafId, "kalemler"))).docs.map((d) => ({ id: d.id, ...d.data() })).filter((k) => !k.iade);
    const kullanilan = new Set();
    const hareket = (tip, k, miktar, not) => rafHareketiKaydet({ rafId, rafAd: raf.ad, tip, stokKodu: k.kod || k.stokKodu, ad: k.ad, miktar, palet: 0, birim: k.birim || "KG", yapan, not: "Genel sayım" + (not ? " · " + not : "") });
    const gl = [...gruplar.values()];
    // 1) aynı ürün, aynı kat/bölme
    for (const g of gl) {
      const k = mevcut.find((x) => !kullanilan.has(x.id) && x.stokKodu === g.kod && Number(x.kat || 0) === g.kat && Number(x.bolme || 0) === g.bolme);
      if (k) { g.kalem = k; kullanilan.add(k.id); }
    }
    // 2) aynı ürün başka gözde kayıtlıysa oraya taşı (giriş tarihi, SKT korunur)
    for (const g of gl.filter((x) => !x.kalem)) {
      const k = mevcut.find((x) => !kullanilan.has(x.id) && x.stokKodu === g.kod);
      if (k) { g.kalem = k; g.tasindi = true; kullanilan.add(k.id); }
    }
    for (const g of gl) {
      if (g.kalem) {
        const k = g.kalem;
        if (yuv(k.miktar) !== g.miktar || g.tasindi) {
          await rafKalemiGuncelle(rafId, k.id, { miktar: g.miktar, kat: g.kat, bolme: g.bolme, sayimTarihi: y.tarih });
          await hareket("sayim", g, yuv(g.miktar - (Number(k.miktar) || 0)), `${n(k.miktar)} → ${n(g.miktar)}${g.tasindi ? ` (K${k.kat} B${k.bolme} → K${g.kat} B${g.bolme})` : ""}`);
          guncel++;
        }
      } else if (g.miktar > 0) {
        const r = await rafKalemiEkle(rafId, { stokKodu: g.kod, ad: g.ad, miktar: g.miktar, palet: 0, birim: g.birim || "KG", kat: g.kat || 1, bolme: g.bolme || 1, girisTarihi: y.tarih, not: "Genel sayımda bulundu" });
        if (!g.kat || !g.bolme) await rafKalemiGuncelle(rafId, r.id, { kat: g.kat, bolme: g.bolme });
        await hareket("sayim", g, g.miktar, "rafta kayıtlı değildi, eklendi");
        yeni++;
      }
    }
    // 3) bitti işaretli rafta sayılmayan (ya da 0 sayılan) kayıtlar
    if (biten.has(raf.ad)) {
      for (const k of mevcut.filter((x) => !kullanilan.has(x.id))) {
        await rafKalemiSil(rafId, k.id);
        await hareket("sayim", { kod: k.stokKodu, ad: k.ad, birim: k.birim }, -(Number(k.miktar) || 0), "sayımda bulunmadı, raftan çıkarıldı");
        silinen++;
      }
    }
    for (const g of gl.filter((x) => x.kalem && x.miktar <= 0)) {   // 0 sayılan
      await rafKalemiSil(rafId, g.kalem.id); silinen++;
    }
  }
  return { guncel, yeni, silinen };
}
/* "Gözde başka ürün var" kayıtları: [{eskiId, eskiAd, kod, ad, birim, reyon, miktar}] */
function gozDevirleri(y, satirlar) {
  const m = new Map();
  for (const s of satirlar) {
    if (!s.yerine) continue;
    const a = s.yerine + "|" + s.kod;
    const x = m.get(a) || { eskiId: s.yerine, kod: s.kod, ad: s.ad, birim: s.birim || "", reyon: s.gozReyon || "", miktar: 0, t2: 0, t2var: false };
    if (Number(s.tur) === 2) { x.t2 += Number(s.miktar) || 0; x.t2var = true; } else x.miktar += Number(s.miktar) || 0;
    m.set(a, x);
  }
  const tekrar = new Set(y.tekrar || []);
  return [...m.values()].map((x) => ({ ...x, miktar: yuv(x.t2var && (tekrar.has(x.kod) || !x.miktar) ? x.t2 : x.miktar), eskiAd: gozler.find((g) => g.id === x.eskiId)?.ad || x.eskiId }));
}
async function onayModal(y, satirlar = []) {
  let f;
  try { f = await farkVerisi(y.id); } catch (e) { toast(e.message, "error"); return; }
  const root = $("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:560px;">
    <h3>Onayla — ${kacisEt(y.ad)}</h3>
    <p style="font-size:13.5px;">${f.kalemler.length} ürünün sayılan miktarı Mikro'ya <b>sayım sonuçları fişi</b> olarak yazılacak (depo ${f.depo}, ${gunYaz(f.tarih)}).
      Net fark: <b class="${f.toplamFark < 0 ? "eksi" : "arti"}">${tl(f.toplamFark)} ₺</b>.</p>
    ${f.sayilmayan.length ? `<label style="display:block;font-size:13.5px;background:var(--color-amber-bg);padding:10px;border-radius:8px;"><input type="checkbox" id="oSifir" />
      Sayılmayan ama Mikro'da stoğu olan <b>${f.sayilmayan.length} ürünü</b> 0 olarak yaz (${tl(f.sayilmayanTutar)} ₺). İşaretlemezseniz onların stoğu Mikro'da olduğu gibi kalır.</label>` : ""}
    ${y.tip === "merkez" && gozSayimlari(y, satirlar).size ? `<label style="display:block;font-size:13.5px;margin-top:8px;"><input type="checkbox" id="oGoz" checked />
      Toplama gözlerindeki miktarları sayılana göre güncelle (${gozSayimlari(y, satirlar).size} göz). Sayılmayan gözler olduğu gibi kalır.</label>` : ""}
    ${y.tip === "merkez" && rafSayimlari(y, satirlar).size ? `<label style="display:block;font-size:13.5px;margin-top:8px;"><input type="checkbox" id="oRaf" checked />
      Raf kayıtlarını sayıma göre güncelle (${rafSayimlari(y, satirlar).size} raf): miktarlar düzelir, rafta kayıtlı olmayan ürün sayıldığı kat / bölmeye eklenir,
      başka gözde kayıtlıysa oraya taşınır. <b>"Bitti" işaretli raflarda</b> sayılmayan ürünler raf kaydından çıkarılır. İade bekleyenlere dokunulmaz.</label>` : ""}
    ${y.tip === "merkez" && gozDevirleri(y, satirlar).length ? `<label style="display:block;font-size:13.5px;margin-top:8px;"><input type="checkbox" id="oDevir" checked />
      Gözünde başka ürün bulunan <b>${gozDevirleri(y, satirlar).length} gözü</b> bulunan ürüne devret (aynı reyon, aynı uyarı seviyesi; eski ürün başka gözde sayılmadıysa göz tanımı kaldırılır):
      <span class="u-text-soft">${gozDevirleri(y, satirlar).slice(0, 5).map((d) => kacisEt(`${d.eskiAd} → ${d.ad}`)).join(", ")}${gozDevirleri(y, satirlar).length > 5 ? "…" : ""}</span></label>` : ""}
    ${y.tip === "merkez" && tanimsizGozler(y, satirlar).length ? `<label style="display:block;font-size:13.5px;margin-top:8px;"><input type="checkbox" id="oYeniGoz" checked />
      Gözü tanımlı olmadan toplama alanında sayılan <b>${tanimsizGozler(y, satirlar).length} ürünü</b> göz olarak tanımla (sayılan miktarla, uyarı seviyesi sonra ikmal ekranından girilir):
      <span class="u-text-soft">${tanimsizGozler(y, satirlar).slice(0, 6).map((g) => kacisEt(`${g.ad} (${g.reyon})`)).join(", ")}${tanimsizGozler(y, satirlar).length > 6 ? "…" : ""}</span></label>` : ""}
    ${y.durum === "sayimda" ? '<p style="color:var(--color-red);font-size:13px;">Bu yerde sayım hâlâ açık. Onaylayınca kapanır.</p>' : ""}
    <p class="u-text-soft" style="font-size:12.5px;">Fiş yazıldıktan sonra Mikro'da "sayım sonuçlarını stoklara aktar" her zamanki gibi yapılır.</p>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" data-role="ok">Onayla ve Mikro'ya yaz</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="ok"]').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      await updateDoc(doc(db, "genelSayimYerleri", y.id), { durum: "onaylandi", sifirla: !!$("oSifir")?.checked, onaylayan: ben.ad || "", onayTarihi: serverTimestamp(),
        mikroSayim: { durum: "bekliyor", istek: serverTimestamp() } });
      let gozMesaj = "";
      if ($("oGoz")?.checked) {
        const gs = gozSayimlari(y, satirlar);
        let tamam = 0;
        const hepsi = await tumGozleriGetir().catch(() => gozler);
        for (const [id, miktar] of gs) {
          const g = hepsi.find((x) => x.id === id);
          if (!g) continue;
          try { await gozKaydet(g.kod, { ad: g.ad, reyon: g.reyon, birim: g.birim, miktar, uyariSeviyesi: g.uyariSeviyesi, not: "Genel sayım" }, ben.ad || "admin", "sayim", id); tamam++; }
          catch (e) { console.warn("göz güncellenemedi", id, e); }
        }
        gozMesaj = ` ${tamam} toplama gözü güncellendi.`;
      }
      if ($("oRaf")?.checked) {
        try { const r = await raflariGuncelle(y, satirlar); gozMesaj += ` Raflar: ${r.guncel} düzeltildi, ${r.yeni} eklendi, ${r.silinen} çıkarıldı.`; }
        catch (e) { gozMesaj += ` Raflar güncellenemedi: ${e.code || e.message}`; }
      }
      if ($("oDevir")?.checked) {
        let dv = 0;
        const hepsi = await tumGozleriGetir().catch(() => gozler);
        const sayilan = gozSayimlari(y, satirlar);
        for (const d of gozDevirleri(y, satirlar)) {
          const eski = hepsi.find((g) => g.id === d.eskiId);
          try {
            await gozKaydet(d.kod, { ad: d.ad, reyon: eski?.reyon || d.reyon, birim: d.birim, miktar: d.miktar, uyariSeviyesi: eski?.uyariSeviyesi || 0, not: `Genel sayım: ${eski?.ad || ""} gözüne geçti` }, ben.ad || "admin", "tanim");
            if (eski && eski.kod !== d.kod && !(sayilan.get(eski.id) > 0)) await gozSil(eski.id, ben.ad || "admin");
            dv++;
          } catch (e) { console.warn("göz devredilemedi", d, e); }
        }
        gozMesaj += ` ${dv} göz devredildi.`;
      }
      if ($("oYeniGoz")?.checked) {
        let yeni = 0;
        for (const g of tanimsizGozler(y, satirlar)) {
          try { await gozKaydet(g.kod, { ad: g.ad, reyon: g.reyon, birim: g.birim, miktar: g.miktar, uyariSeviyesi: 0, not: "Genel sayımda tanımlandı" }, ben.ad || "admin", "tanim"); yeni++; }
          catch (e) { console.warn("göz tanımlanamadı", g, e); }
        }
        gozMesaj += ` ${yeni} yeni göz tanımlandı.`;
      }
      kapat(); toast("Onaylandı, Mikro'ya sayım fişi yazılıyor." + gozMesaj, "success", 5000);
    } catch (e) { ev.target.disabled = false; toast(e.code || e.message, "error"); }
  };
}

function excelFark(y, f) {
  if (!window.XLSX) return;
  const s1 = [["Kod", "Ürün", "Birim", "Sayılan", "1. sayım", "2. sayım", "Mikro (gün sonu)", "Fark", "Birim fiyat", "Fark tutarı", "Kayıt"]]
    .concat(f.kalemler.map((k) => [k.kod, k.ad, k.birim, k.sayilan, k.ilk, k.ikinci ?? "", k.mikro, k.fark, k.birimFiyat, k.tutar, k.kayit]));
  const s2 = [["Kod", "Ürün", "Birim", "Mikro stoğu", "Birim fiyat", "Tutar"]].concat(f.sayilmayan.map((k) => [k.kod, k.ad, k.birim, k.mikro, k.birimFiyat, k.tutar]));
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(s1), "Sayılanlar");
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(s2), "Sayılmayan stoklu");
  window.XLSX.writeFile(wb, `genel_sayim_${y.ad}_${f.tarih}.xlsx`.replace(/[^\wğüşıöçĞÜŞİÖÇ.-]+/g, "_"));
}
async function excelTum(g, yerler, satirlar) {
  if (!window.XLSX) return;
  const wb = window.XLSX.utils.book_new();
  const ozet = [["Yer", "Durum", "Kayıt", "Sayılan ürün", "Farklı ürün", "Eksik tutar", "Fazla tutar", "Net fark", "Sayılmayan stoklu", "Mikro fişi"]];
  const tum = [["Yer", "Kod", "Ürün", "Birim", "Sayılan", "Mikro", "Fark", "Tutar"]];
  for (const y of yerler) {
    let f = null;
    try { f = await farkVerisi(y.id); } catch (e) { /* hesaplanmamış */ }
    ozet.push([y.ad, (DURUM[y.durum] || [y.durum])[0], satirlar.filter((s) => s.yerKey === y.id).length, f?.kalemler.length ?? "", f?.farkliKalem ?? "", f?.toplamEksi ?? "", f?.toplamArti ?? "", f?.toplamFark ?? "", f?.sayilmayan.length ?? "", y.mikroSayim?.evrak || ""]);
    if (f) f.kalemler.forEach((k) => tum.push([y.ad, k.kod, k.ad, k.birim, k.sayilan, k.mikro, k.fark, k.tutar]));
  }
  const ham = [["Yer", "Bölge", "Kod", "Ürün", "Birim", "Miktar", "Tur", "Sayan", "Saat"]]
    .concat(satirlar.map((s) => [yerler.find((y) => y.id === s.yerKey)?.ad || s.yerKey, s.bolge || "", s.kod, s.ad, s.birim, s.miktar, s.tur || 1, s.sayan || "", s.tarih?.toDate ? s.tarih.toDate().toLocaleString("tr-TR") : ""]));
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ozet), "Özet");
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(tum), "Farklar");
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ham), "Tüm kayıtlar");
  window.XLSX.writeFile(wb, `genel_sayim_${g.tarih}.xlsx`);
}

/* ============================================================================
   SAYAN (depocu / fabrika / şube; admin "Say" ile)
   ============================================================================ */
function sayanGiris() {
  temizle();
  $("yeniBtn").classList.add("u-hidden"); $("geriBtn").classList.add("u-hidden");
  const k = rol === "depocu" ? [where("tip", "==", "merkez")] : rol === "fabrika" ? [where("tip", "==", "fabrika")] : [where("subeId", "==", uid)];
  dinleyiciler.push(onSnapshot(query(collection(db, "genelSayimYerleri"), ...k, where("durum", "==", "sayimda")), (s) => {
    const l = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.tarih).localeCompare(String(a.tarih)));
    if (aktifYer && l.some((y) => y.id === aktifYer.id)) return;   // ekran açık, dokunma
    if (!l.length) {
      aktifYer = null; tarayiciKapat();
      $("baslik").textContent = "Genel Sayım"; $("altBaslik").textContent = "";
      $("icerik").innerHTML = '<div class="empty-state"><div class="empty-state__title">Şu an açık genel sayım yok</div><div class="empty-state__text">Merkez sayımı başlatınca burada görünür.</div></div>';
      return;
    }
    sayimEkrani(l[0], true);
  }, (e) => { $("icerik").innerHTML = `<div class="u-text-soft">Okunamadı: ${kacisEt(e.code || e.message)}</div>`; }));
}

let aktifYer = null, secUrun = null, tumSatirlar = [], bolge = "";
function sayimEkrani(y, sayanModu = false) {
  if (!y) return;
  if (!sayanModu) { temizle(); $("geriBtn").classList.remove("u-hidden"); $("geriBtn").onclick = () => { aktifYer = null; tarayiciKapat(); sayimDetay(detayGid); }; $("yeniBtn").classList.add("u-hidden"); }
  aktifYer = y; secUrun = null; tumSatirlar = [];
  try { bolge = localStorage.getItem("gsBolge_" + y.id) || ""; } catch (e) { bolge = ""; }
  $("baslik").textContent = `${y.ad} — sayım`; $("altBaslik").textContent = `${y.sayimAd || ""} · ${gunYaz(y.tarih)} · Mikro stoğu gösterilmez, gördüğünüzü sayın.`;
  const merkez = y.tip === "merkez";
  $("icerik").innerHTML = `
    <div id="tekrarBant"></div>
    <div class="blok">
      <h4>Bölge</h4>
      ${merkez ? `<div class="u-flex" style="gap:6px;margin-bottom:8px;"><button class="btn btn-ghost btn-sm" id="bsRaf" type="button">Raflar</button><button class="btn btn-ghost btn-sm" id="bsGoz" type="button">Toplama alanı (gözler)</button></div>
        <div class="raf-izgara" id="rafIzgara"></div>
        <div id="katBolme" class="u-hidden u-flex" style="gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap;">
          <b id="kbRaf"></b> Kat <input class="input" id="katGir" inputmode="numeric" style="width:70px;" /> Bölme <input class="input" id="bolmeGir" inputmode="numeric" style="width:70px;" />
          <span class="u-text-soft" style="font-size:12px;" id="kbIpucu"></span></div>
        <div id="gozAlan" class="u-hidden"></div><div class="u-flex" style="gap:8px;margin-top:8px;flex-wrap:wrap;"><input class="input" id="bolgeGir" placeholder="Raf dışı alan (örn. Soğuk oda, Rampa)…" style="max-width:280px;" /><button class="btn btn-ghost btn-sm" id="bolgeBitti">✓ Bu bölge bitti</button></div>`
        : `<div class="u-flex" style="gap:8px;flex-wrap:wrap;"><input class="input" id="bolgeGir" list="bolgeListe" placeholder="Bölge (örn. Ön raf, Depo, Soğuk oda)…" style="max-width:300px;" /><datalist id="bolgeListe"></datalist><button class="btn btn-ghost btn-sm" id="bolgeBitti">✓ Bu bölge bitti</button></div>`}
      <div class="u-text-soft" style="font-size:12.5px;margin-top:6px;" id="bolgeBilgi"></div>
    </div>
    <div class="blok">
      <h4>Ürün</h4>
      <div class="say-ust"><div style="flex:1;min-width:220px;position:relative;"><input class="input" id="urunAra" placeholder="Barkod okutun ya da ürün adı / kodu yazın…" autocomplete="off" />
        <div class="ara-sonuc u-hidden" id="urunSonuc"></div></div><button class="btn btn-ghost" id="kameraBtn" type="button">📷 Okut</button></div>
      <div id="tarayici" class="u-hidden"></div>
    </div>
    <div class="blok"><h4>Kayıtlar</h4>
      <div class="u-flex" style="gap:6px;flex-wrap:wrap;margin-bottom:8px;">
        <button class="btn btn-ghost btn-sm" data-kf="bolge">Bu bölge</button><button class="btn btn-ghost btn-sm" data-kf="benim">Benim</button><button class="btn btn-ghost btn-sm" data-kf="hepsi">Hepsi</button>
        <input class="input" id="kayitAra" placeholder="Ürün / bölge ara…" style="flex:1;min-width:140px;padding:6px 10px;" /></div>
      <div id="kayitlarim" class="u-text-soft" style="font-size:13px;">Henüz kayıt yok.</div>
      <div class="u-flex" style="gap:6px;margin-top:10px;flex-wrap:wrap;"><button class="btn btn-ghost btn-sm" id="excelYukleBtn" type="button">⬆ Excel'den yükle</button>
      <button class="btn btn-ghost btn-sm" id="excelSablonBtn" type="button">⬇ Boş Excel şablonu</button></div></div>
    ${sayanModu ? '<div style="text-align:right;"><button class="btn btn-ghost" id="hepsiBitti">Sayımımız bitti, merkeze bildir</button></div>' : ""}`;

  // Bölge
  const bolgeCiz = () => {
    const benimBolge = new Map();
    tumSatirlar.forEach((s) => benimBolge.set(s.bolge || "", (benimBolge.get(s.bolge || "") || 0) + 1));
    const biten = new Set(aktifYer.bitenBolgeler || []);
    if (merkez && $("rafIzgara")) {
      const gozModu = bolge.startsWith(GOZ_ON) || bolgeSekme === "goz";
      $("bsRaf").classList.toggle("is-active", !gozModu); $("bsGoz").classList.toggle("is-active", gozModu);
      $("rafIzgara").classList.toggle("u-hidden", gozModu); $("gozAlan").classList.toggle("u-hidden", !gozModu);
      const r0 = secRaf();
      $("katBolme").classList.toggle("u-hidden", gozModu || !r0 || zeminMi(r0));
      if (r0 && !zeminMi(r0)) { $("kbRaf").textContent = r0.ad; $("kbIpucu").textContent = `(1-${r0.kat || "?"} kat, 1-${r0.bolme || "?"} bölme)`; }
      if (gozModu) { gozAlanCiz(biten); return; }
      $("rafIzgara").innerHTML = raflar.map((r) => `<div class="raf-k ${biten.has(r.ad) ? "bitti" : benimBolge.get(r.ad) ? "var" : ""} ${bolge === r.ad ? "secili" : ""}" data-raf="${kacisEt(r.ad)}"><b>${kacisEt(r.ad)}</b>${benimBolge.get(r.ad) || 0}</div>`).join("") || '<span class="u-text-soft">Raf tanımı yok.</span>';
      $("rafIzgara").querySelectorAll("[data-raf]").forEach((d) => d.onclick = () => { bolgeSec(d.dataset.raf); });
      const sayilan = raflar.filter((r) => benimBolge.get(r.ad)).length;
      $("bolgeBilgi").innerHTML = `Seçili: <b>${kacisEt(bolge || "—")}</b> · ${sayilan}/${raflar.length} rafta kayıt var · ${biten.size} bölge bitti`;
    } else {
      if ($("bolgeListe")) $("bolgeListe").innerHTML = [...benimBolge.keys()].filter(Boolean).map((b) => `<option value="${kacisEt(b)}">`).join("");
      $("bolgeBilgi").innerHTML = `Seçili: <b>${kacisEt(bolge || "—")}</b>${biten.size ? ` · bitenler: ${kacisEt([...biten].join(", "))}` : ""}`;
    }
  };
  let bolgeSekme = bolge.startsWith(GOZ_ON) ? "goz" : "raf";
  let gozGrup = "", gozAra = "";
  const grupOf = (r) => String(r).split(".")[0];
  const dogal = (a, b) => String(a).localeCompare(String(b), "tr", { numeric: true });
  const gozAlanCiz = (biten) => {
    const reyonlar = [...new Set([...gozler.map(gozReyon), ...tumSatirlar.filter((s) => (s.bolge || "").startsWith(GOZ_ON)).map((s) => s.bolge.slice(GOZ_ON.length)),
      ...(bolge.startsWith(GOZ_ON) ? [bolge.slice(GOZ_ON.length)] : [])])].sort(dogal);
    const sayilanGoz = (g) => tumSatirlar.some((s) => (s.gozId ? s.gozId === g.id : s.kod === g.kod && s.bolge === GOZ_ON + gozReyon(g)));
    const secReyon = bolge.startsWith(GOZ_ON) ? bolge.slice(GOZ_ON.length) : "";
    if (secReyon && !gozGrup && !gozAra) gozGrup = grupOf(secReyon);
    const tanimsiz = (r) => { const m = new Map(); tumSatirlar.filter((s) => s.bolge === GOZ_ON + r && !s.gozId).forEach((s) => m.set(s.kod, s.ad)); return [...m]; };
    const reyonBilgi = (r) => { const l = gozler.filter((g) => gozReyon(g) === r); return { l, say: l.filter(sayilanGoz).length, ek: tanimsiz(r).length }; };
    const gruplar = [...new Set(reyonlar.map(grupOf))].sort(dogal);
    const grupSay = (gr) => { let t = 0, sy = 0; reyonlar.filter((r) => grupOf(r) === gr).forEach((r) => { const b = reyonBilgi(r); t += b.l.length || 1; sy += b.l.length ? b.say : (b.ek ? 1 : 0); }); return { t, sy }; };
    const tileHtml = (r) => {
      const b = reyonBilgi(r), ad = b.l.length === 1 ? (b.l[0].ad || b.l[0].kod) : b.l.length ? `${b.l.length} ürün` : "tanımsız";
      const tam = b.l.length && b.say === b.l.length;
      return `<div class="raf-k ${tam || biten.has(GOZ_ON + r) ? "bitti" : b.say || b.ek ? "var" : ""} ${secReyon === r ? "secili" : ""}" data-reyon="${kacisEt(r)}" style="min-height:58px;">
        <b>${tam ? "✓ " : ""}${kacisEt(r)}</b><span style="display:block;font-size:10.5px;line-height:1.2;max-height:2.4em;overflow:hidden;">${kacisEt(ad)}</span>${b.l.length > 1 ? `${b.say}/${b.l.length}` : ""}${b.ek ? ` +${b.ek}` : ""}</div>`;
    };
    const aranan = norm(gozAra);
    const gosterilen = aranan ? reyonlar.filter((r) => norm(r).includes(aranan) || gozler.some((g) => gozReyon(g) === r && norm(`${g.ad} ${g.kod}`).includes(aranan))).slice(0, 80)
      : gozGrup ? reyonlar.filter((r) => grupOf(r) === gozGrup) : [];
    if (!$("gozAraGir")) {
      $("gozAlan").innerHTML = `<input class="input" id="gozAraGir" placeholder="Göz ya da ürün ara (örn. A1.5, leblebi)…" autocomplete="off" style="margin-bottom:8px;" />
        <div id="gozGruplar" class="u-flex" style="gap:6px;flex-wrap:wrap;"></div><div id="gozKutular" style="margin-top:8px;"></div>`;
      $("gozAraGir").oninput = () => { gozAra = $("gozAraGir").value.trim(); bolgeCiz(); };
    }
    $("gozGruplar").innerHTML = gruplar.map((gr) => { const c = grupSay(gr); return `<button class="btn btn-ghost btn-sm ${gozGrup === gr && !aranan ? "is-active" : ""}" data-grup="${kacisEt(gr)}" style="${c.sy && c.sy >= c.t ? "background:var(--color-green-bg);border-color:var(--color-green);" : ""}">${kacisEt(gr)} <small>${c.sy}/${c.t}</small></button>`; }).join("")
      + '<button class="btn btn-ghost btn-sm" id="yeniReyon" type="button">+ Başka göz</button>';
    $("gozKutular").innerHTML = (gosterilen.length ? `<div class="raf-izgara">${gosterilen.map(tileHtml).join("")}</div>` :
      `<div class="u-text-soft" style="font-size:12.5px;">${aranan ? "Bulunamadı." : "Yukarıdan bir grup seçin ya da göz / ürün arayın. Göze dokununca ürünü açılır."}</div>`) +
      (secReyon && tanimsiz(secReyon).length ? `<div style="margin-top:6px;">${tanimsiz(secReyon).map(([kod, ad]) => `<span class="badge badge-amber" style="margin:2px;">✓ ${kacisEt(ad || kod)} (tanımsız göz, ${kacisEt(secReyon)})</span>`).join("")}</div>` : "");
    $("gozGruplar").querySelectorAll("[data-grup]").forEach((d) => d.onclick = () => { gozGrup = d.dataset.grup; gozAra = ""; $("gozAraGir").value = ""; bolgeCiz(); });
    $("yeniReyon").onclick = async () => {
      const r = await girdiIste({ baslik: "Başka göz", etiket: "Göz / reyon adı", placeholder: "örn. A1.50, Kasa önü", onayMetni: "Seç" });
      if (r && r.trim()) { bolgeSec(GOZ_ON + r.trim().toLocaleUpperCase("tr"), false); toast("Gözdeki ürünü barkodla okutun ya da yukarıdan arayın.", "info", 4000); }
    };
    $("gozKutular").querySelectorAll("[data-reyon]").forEach((d) => d.onclick = () => {
      const r = d.dataset.reyon;
      bolgeSec(GOZ_ON + r, false);
      const l = gozler.filter((g) => gozReyon(g) === r);
      if (l.length === 1) urunSec({ kod: l[0].kod, ad: l[0].ad || l[0].kod, birim: l[0].birim || "", gozId: l[0].id });
      else if (l.length > 1) gozSecimPaneli(r, l, sayilanGoz);
      else toast(`${r}: gözdeki ürünü barkodla okutun ya da yukarıdan arayın.`, "info", 4000);
    });
    const toplamSay = gozler.filter(sayilanGoz).length;
    $("bolgeBilgi").innerHTML = `Seçili: <b>${kacisEt(bolge || "—")}</b> · ${toplamSay}/${gozler.length} göz sayıldı`;
  };
  /* Aynı gözde birden çok ürün: alttaki panelde seçtir */
  const gozSecimPaneli = (r, l, sayilanGoz) => {
    const el = $("urunKutu"); if (!el) return;
    secUrun = null; document.body.classList.add("panel-acik");
    el.innerHTML = `<div class="urun-kutu"><button class="btn btn-ghost btn-sm" id="secKapat" style="float:right;">✕</button>
      <div class="ad">${kacisEt(r)}</div><div class="u-text-soft" style="font-size:12.5px;margin-bottom:8px;">Bu gözde ${l.length} ürün var, sayacağınızı seçin.</div>
      ${l.map((g) => `<button class="btn btn-ghost" style="display:block;width:100%;text-align:left;margin-bottom:6px;${sayilanGoz(g) ? "background:var(--color-green-bg);border-color:var(--color-green);" : ""}" data-gsec="${kacisEt(g.id)}">${sayilanGoz(g) ? "✓ " : ""}${kacisEt(g.ad || g.kod)} <small class="u-mono u-text-soft">${kacisEt(g.kod)}</small></button>`).join("")}</div>`;
    $("secKapat").onclick = () => { el.innerHTML = ""; document.body.classList.remove("panel-acik"); };
    el.querySelectorAll("[data-gsec]").forEach((b) => b.onclick = () => { const g = l.find((x) => x.id === b.dataset.gsec); urunSec({ kod: g.kod, ad: g.ad || g.kod, birim: g.birim || "", gozId: g.id }); });
  };
  if ($("katGir")) {
    try { katV = localStorage.getItem("gsKat_" + y.id) || ""; bolmeV = localStorage.getItem("gsBolme_" + y.id) || ""; } catch (e) { /* yok */ }
    $("katGir").value = katV; $("bolmeGir").value = bolmeV;
    $("katGir").oninput = () => { katV = $("katGir").value.trim(); try { localStorage.setItem("gsKat_" + y.id, katV); } catch (e) { /* yok */ } if (secUrun) urunKutuCiz(); };
    $("bolmeGir").oninput = () => { bolmeV = $("bolmeGir").value.trim(); try { localStorage.setItem("gsBolme_" + y.id, bolmeV); } catch (e) { /* yok */ } if (secUrun) urunKutuCiz(); };
  }
  if ($("bsRaf")) { $("bsRaf").onclick = () => { bolgeSekme = "raf"; if (bolge.startsWith(GOZ_ON)) bolgeSec(""); else bolgeCiz(); }; $("bsGoz").onclick = () => { bolgeSekme = "goz"; bolgeCiz(); }; }
  const bolgeSec = (b, odak = true) => { bolge = b; setTimeout(kayitlarimCiz, 0); try { localStorage.setItem("gsBolge_" + y.id, b); } catch (e) { /* yok */ } if ($("bolgeGir")) $("bolgeGir").value = !raflar.some((r) => r.ad === b) && !b.startsWith(GOZ_ON) ? b : ""; bolgeCiz(); if (odak && !b.startsWith(GOZ_ON)) $("urunAra").focus(); };
  $("bolgeGir").value = merkez && (raflar.some((r) => r.ad === bolge) || bolge.startsWith(GOZ_ON)) ? "" : bolge;
  $("bolgeGir").onchange = () => bolgeSec($("bolgeGir").value.trim());
  $("bolgeBitti").onclick = async () => {
    if (!bolge) { toast("Önce bölge seçin.", "error"); return; }
    try { await updateDoc(doc(db, "genelSayimYerleri", y.id), { bitenBolgeler: [...new Set([...(aktifYer.bitenBolgeler || []), bolge])] }); toast(`✓ ${bolge} bitti.`, "success"); }
    catch (e) { toast(e.code || e.message, "error"); }
  };
  if ($("hepsiBitti")) $("hepsiBitti").onclick = async () => {
    if (!(await onayIste({ baslik: "Sayım bitti mi?", metin: "Bütün bölgeler sayıldıysa merkeze bildirin. Bundan sonra kayıt eklenemez (merkez yeniden açabilir).", onayMetni: "Bitti, bildir" }))) return;
    try { await updateDoc(doc(db, "genelSayimYerleri", y.id), { durum: "bitti", bitiren: ben.subeAdi || ben.ad || "", bitisTarihi: serverTimestamp() }); toast("Merkeze bildirildi. Teşekkürler!", "success"); }
    catch (e) { toast(e.code || e.message, "error"); }
  };

  document.querySelectorAll("[data-kf]").forEach((b) => b.onclick = () => { kayitFiltre = b.dataset.kf; kayitlarimCiz(); });
  $("kayitAra").oninput = () => kayitlarimCiz();
  $("excelYukleBtn").onclick = () => excelYukle(aktifYer);
  $("excelSablonBtn").onclick = () => excelSablon(aktifYer);
  // Yer belgesi canlı (ikinci sayım listesi, biten bölgeler, durum)
  dinleyiciler.push(onSnapshot(doc(db, "genelSayimYerleri", y.id), (s) => {
    if (!s.exists() || !$("tekrarBant") || aktifYer?.id !== s.id) return;
    aktifYer = { id: s.id, ...s.data() };
    if (aktifYer.durum !== "sayimda") {
      $("tekrarBant").innerHTML = `<div class="tekrar-bant">Bu yerin sayımı ${aktifYer.durum === "onaylandi" ? "onaylandı" : "bitti"}. Kayıt eklenemez.</div>`;
      $("urunAra").disabled = true; $("kameraBtn").disabled = true;
    } else { $("urunAra").disabled = false; $("kameraBtn").disabled = false; tekrarCiz(); }
    bolgeCiz();
  }));
  // Bu yerin bütün kayıtları (kör: sadece sayılanlar)
  const kos = admin ? [] : rol === "sube" ? [where("subeId", "==", uid)] : [where("yerTip", "==", y.tip)];
  dinleyiciler.push(onSnapshot(query(collection(db, "genelSayimSatirlari"), where("yerKey", "==", y.id), ...kos), (s) => {
    if (!$("kayitlarim") || aktifYer?.id !== y.id) return;
    tumSatirlar = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    kayitlarimCiz(); bolgeCiz(); tekrarCiz();
    if (secUrun) urunKutuCiz();
  }, (e) => toast("Kayıtlar okunamadı: " + (e.code || e.message), "error")));

  // Ürün arama / barkod
  let z = null;
  $("urunAra").oninput = () => {
    clearTimeout(z);
    const q = $("urunAra").value.trim(), el = $("urunSonuc");
    if (q.length < 2 || /^\d{8,}$/.test(q)) { el.classList.add("u-hidden"); return; }
    const nq = norm(q);
    const yerel = katalog.filter((u) => norm(`${u.ad} ${u.stokKodu || u.kod || ""}`).includes(nq)).slice(0, 15).map((u) => ({ kod: u.stokKodu || u.kod || "", ad: u.ad, birim: u.birim || "" })).filter((u) => u.kod);
    const yaz = (l, alt) => {
      el.classList.remove("u-hidden");
      el.innerHTML = l.map((u, i) => `<div data-i="${i}"><b>${kacisEt(u.ad)}</b> <span class="u-mono u-text-soft">${kacisEt(u.kod)}</span> <span class="u-text-soft">${kacisEt(u.birim)}</span></div>`).join("") + (alt ? `<div class="u-text-soft" style="cursor:default;">${alt}</div>` : "");
      el.querySelectorAll("[data-i]").forEach((d) => d.onclick = () => { urunSec(l[Number(d.dataset.i)]); $("urunAra").value = ""; el.classList.add("u-hidden"); });
    };
    yaz(yerel, "Mikro'da aranıyor…");
    z = setTimeout(async () => {
      try {
        const r = await mikroSor("stok", { ara: q });
        if ($("urunAra").value.trim() !== q) return;
        const kodlar = new Set(yerel.map((u) => u.kod));
        yaz([...yerel, ...(r.stoklar || []).filter((u) => !kodlar.has(u.kod))], (r.stoklar || []).length ? "" : "Başka sonuç yok.");
      } catch (e) { if ($("urunAra").value.trim() === q) yaz(yerel, yerel.length ? "" : "Bulunamadı."); }
    }, 600);
  };
  $("urunAra").onkeydown = (e) => {
    if (e.key !== "Enter") return;
    const q = $("urunAra").value.trim();
    if (!q) return;
    e.preventDefault();
    const u = barkodBul(q);
    if (u) { $("urunAra").value = ""; $("urunSonuc").classList.add("u-hidden"); urunSec(u, q); }
    else if (/^\d{6,}$/.test(q)) { $("urunAra").value = ""; $("urunSonuc").classList.add("u-hidden"); barkodOgren(q); }
  };
  $("kameraBtn").onclick = async () => {
    if (tarayici) { tarayiciKapat(); return; }
    $("tarayici").classList.remove("u-hidden");
    tarayici = new Kamera("tarayici");
    let son = "", sonT = 0;
    try {
      await tarayici.baslat((kod) => {
        if (secUrun || $("modalRoot")?.innerHTML) return;   // miktar yazılırken / soru açıkken okutma bekler
        if (kod === son && Date.now() - sonT < 2500) return; son = kod; sonT = Date.now();
        const u = barkodBul(kod);
        if (u) urunSec(u, kod); else barkodOgren(kod);
      });
      $("kameraBtn").textContent = "✕ Kamerayı kapat";
    } catch (e) { tarayiciKapat(); toast(kameraHataMetni(e), "error", 9000); }
  };
  bolgeCiz();
}
let tarayici = null;
function tarayiciKapat() {
  if (tarayici) { tarayici.durdur(); tarayici = null; }
  if ($("tarayici")) $("tarayici").classList.add("u-hidden");
  if ($("kameraBtn")) $("kameraBtn").textContent = "📷 Okut";
}

function barkodBul(kod) {
  kod = String(kod || "").trim();
  const u = katalog.find((x) => String(x.barkod || "") === kod);
  if (u) return { kod: u.stokKodu || u.kod || "", ad: u.ad, birim: u.birim || "" };
  const b = barkodMap.get(kod);
  if (b) return { kod: b.kod, ad: b.ad, birim: b.birim || "" };
  const k = katalog.find((x) => (x.stokKodu || x.kod) === kod);
  if (k) return { kod: k.stokKodu || k.kod, ad: k.ad, birim: k.birim || "" };
  return null;
}
function barkodOgren(barkod) {
  const root = $("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:520px;">
    <h3>Bu barkod hangi ürün?</h3><div class="u-mono" style="font-size:18px;margin-bottom:6px;">${kacisEt(barkod)}</div>
    <p class="u-text-soft" style="font-size:12.5px;margin:0 0 8px;">Bir kez seçin, sistem öğrenir.</p>
    <input class="input" id="boAra" placeholder="Ürün adı ya da kodu…" autocomplete="off" /><div class="ara-sonuc u-hidden" id="boSonuc"></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  const sec = async (u) => {
    kapat();
    try { await setDoc(doc(db, "barkodlar", barkod), { kod: u.kod, ad: u.ad, birim: u.birim || "", kaynak: "ogrenilen", ekleyen: ben.ad || ben.subeAdi || uid, tarih: serverTimestamp() }); barkodMap.set(barkod, u); }
    catch (e) { /* yetki yoksa öğrenmeden devam */ }
    urunSec(u, barkod);
  };
  let z = null;
  $("boAra").oninput = () => {
    clearTimeout(z);
    const q = $("boAra").value.trim(), el = $("boSonuc");
    if (q.length < 2) { el.classList.add("u-hidden"); return; }
    const yerel = katalog.filter((u) => norm(`${u.ad} ${u.stokKodu || u.kod || ""}`).includes(norm(q))).slice(0, 12).map((u) => ({ kod: u.stokKodu || u.kod || "", ad: u.ad, birim: u.birim || "" })).filter((u) => u.kod);
    const yaz = (l) => { el.classList.remove("u-hidden"); el.innerHTML = l.map((u, i) => `<div data-i="${i}"><b>${kacisEt(u.ad)}</b> <span class="u-mono u-text-soft">${kacisEt(u.kod)}</span></div>`).join("") || "<div>Bulunamadı.</div>"; el.querySelectorAll("[data-i]").forEach((d) => d.onclick = () => sec(l[Number(d.dataset.i)])); };
    yaz(yerel);
    z = setTimeout(async () => { try { const r = await mikroSor("stok", { ara: q }); if ($("boAra")?.value.trim() !== q) return; const k = new Set(yerel.map((u) => u.kod)); yaz([...yerel, ...(r.stoklar || []).filter((u) => !k.has(u.kod))]); } catch (e) { /* yerel kalsın */ } }, 600);
  };
  setTimeout(() => $("boAra")?.focus(), 50);
}

function mikroSor(tip, veri = {}, sure = 20000) {
  return new Promise(async (coz, red) => {
    let ref, dur = null, bitti = false;
    const bitir = (f, v, sil) => { if (bitti) return; bitti = true; clearTimeout(zz); if (dur) dur(); f(v); if (sil) deleteDoc(ref).catch(() => {}); };
    const zz = setTimeout(() => bitir(red, new Error("Mikro cevap vermedi.")), sure);
    try { ref = await addDoc(collection(db, "malKabulSorgulari"), { tip, ...veri, isteyen: ben.ad || ben.subeAdi || uid, tarih: serverTimestamp(), sorgu: { durum: "bekliyor" } }); }
    catch (e) { bitti = true; clearTimeout(zz); red(e); return; }
    dur = onSnapshot(ref, (s) => { const q = s.data()?.sorgu || {}; if (q.durum === "tamam") bitir(coz, q.sonuc || {}, true); else if (q.durum === "hata") bitir(red, new Error(q.mesaj || "Hata"), true); });
  });
}

function tekrarCiz() {
  const el = $("tekrarBant");
  if (!el || !aktifYer || aktifYer.durum !== "sayimda") return;
  const t = aktifYer.tekrar || [];
  if (!t.length) { el.innerHTML = ""; return; }
  const ad = (kod) => tumSatirlar.find((s) => s.kod === kod)?.ad || katalog.find((u) => (u.stokKodu || u.kod) === kod)?.ad || kod;
  const yapildi = (kod) => tumSatirlar.some((s) => s.kod === kod && Number(s.tur) === 2);
  el.innerHTML = `<div class="tekrar-bant"><b>İkinci sayım istenen ürünler (${t.filter(yapildi).length}/${t.length}):</b> Bu ürünleri baştan, bütün bölgelerde yeniden sayın.
    <div style="margin-top:6px;">${t.map((kod) => `<span class="badge ${yapildi(kod) ? "badge-green" : "badge-red"}" style="margin:2px;cursor:pointer;" data-tk="${kacisEt(kod)}">${yapildi(kod) ? "✓ " : ""}${kacisEt(ad(kod))}</span>`).join("")}</div></div>`;
  el.querySelectorAll("[data-tk]").forEach((b) => b.onclick = () => { const kod = b.dataset.tk; urunSec({ kod, ad: ad(kod), birim: tumSatirlar.find((s) => s.kod === kod)?.birim || "" }); });
}

function urunSec(u, barkod = "") {
  if (!u?.kod) { toast("Bu ürünün stok kodu yok.", "error"); return; }
  if (!aktifYer || aktifYer.durum !== "sayimda") { toast("Sayım açık değil.", "error"); return; }
  let gid2 = u.gozId || "";
  if (!gid2 && bolge.startsWith(GOZ_ON)) {
    // aynı reyonda tanımlı göz; yoksa bu ürünün sistemdeki gözü (bir ürünün tek normal gözü, ADA ayrı olabilir)
    const reyon = bolge.slice(GOZ_ON.length);
    gid2 = gozler.find((g) => g.kod === u.kod && gozReyon(g) === reyon)?.id || (gozler.some((g) => g.id === gozIdHesap(u.kod, reyon)) ? gozIdHesap(u.kod, reyon) : "");
  }
  if (degisenGoz && !u.gozId) {
    if (u.kod === degisenGoz.kod) { toast("Bu, gözün kendi ürünü. Başka ürünü okutun ya da Vazgeç'e basın.", "error"); return; }
    gid2 = gozler.some((g) => g.id === gozIdHesap(u.kod, degisenGoz.reyon)) ? gozIdHesap(u.kod, degisenGoz.reyon) : "";
    secUrun = { ...u, barkod, gozId: gid2, yerine: degisenGoz.id, yerineAd: degisenGoz.ad, gozReyon: degisenGoz.reyon };
  } else secUrun = { ...u, barkod, gozId: gid2 };
  urunKutuCiz();
  setTimeout(() => { const i = $("miktarGir"); if (i) { i.focus(); i.select(); } }, 30);
}
function urunKutuCiz() {
  const el = $("urunKutu");
  if (!el) return;
  if (!secUrun && degisenGoz) {
    document.body.classList.add("panel-acik");
    el.innerHTML = `<div class="urun-kutu"><div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
      <div><b>${kacisEt(degisenGoz.ad)}</b> gözünde başka ürün var.<div class="u-text-soft" style="font-size:12.5px;margin-top:4px;">Gözde duran ürünü barkodla okutun ya da yukarıdan arayın. ${kacisEt(degisenGoz.ad)} için 0 yazıldı.</div></div>
      <button class="btn btn-ghost btn-sm" id="degisenVazgec">Vazgeç</button></div></div>`;
    $("degisenVazgec").onclick = () => { degisenGoz = null; urunKutuCiz(); };
    return;
  }
  if (!secUrun) { el.innerHTML = ""; document.body.classList.remove("panel-acik"); return; }
  document.body.classList.add("panel-acik");
  const u = secUrun, tur2 = (aktifYer.tekrar || []).includes(u.kod);
  const ilgili = tumSatirlar.filter((s) => s.kod === u.kod && (tur2 ? Number(s.tur) === 2 : Number(s.tur || 1) === 1));
  const toplam = yuv(ilgili.reduce((t, s) => t + (Number(s.miktar) || 0), 0));
  const gozModu = bolge.startsWith(GOZ_ON) && u.gozId && !u.yerine;
  el.innerHTML = `<div class="urun-kutu">
    <button class="btn btn-ghost btn-sm" id="kutuKapat" style="float:right;" title="Kapat">✕</button>
    ${u.yerine ? `<div class="badge badge-amber" style="margin-bottom:6px;">${kacisEt(u.yerineAd)} gözünde duruyor</div>` : ""}
    <div class="ad">${kacisEt(u.ad)}</div><div class="u-mono u-text-soft" style="font-size:12px;">${kacisEt(u.kod)} · ${kacisEt(u.birim || "")}${u.gozId ? " · toplama gözü" + ((g) => g && bolge.startsWith(GOZ_ON) && gozReyon(g) !== bolge.slice(GOZ_ON.length) ? ` (kayıtlı reyonu: ${kacisEt(gozReyon(g))})` : "")(gozler.find((g) => g.id === u.gozId)) : u.yerine ? "" : bolge.startsWith(GOZ_ON) ? " · <b>tanımsız göz</b> (" + kacisEt(bolge.slice(GOZ_ON.length)) + ")" : ""}${tur2 ? ' · <b style="color:var(--color-red)">2. SAYIM</b>' : ""}</div>
    <div class="u-flex" style="gap:8px;margin-top:10px;align-items:center;flex-wrap:wrap;">
      <input class="input miktar-giris" id="miktarGir" inputmode="decimal" placeholder="0" style="flex:1;min-width:140px;" />
      <span style="font-weight:700;">${kacisEt(u.birim || "")}</span>
      <button class="btn btn-primary" id="kaydetBtn" style="padding:12px 18px;">Kaydet</button>
    </div>
    ${gozModu ? `<div class="u-flex" style="gap:6px;margin-top:8px;flex-wrap:wrap;">
      <button class="btn btn-ghost btn-sm" id="gozBos" type="button">Gözde yok (0)</button>
      <button class="btn btn-ghost btn-sm" id="gozBaska" type="button">Gözde başka ürün var</button></div>` : ""}
    <details style="margin-top:8px;"><summary style="cursor:pointer;font-size:12.5px;color:var(--color-ink-soft);">Koli / paket hesabı (adet × birim)</summary>
      <div class="u-flex" style="gap:6px;margin-top:6px;align-items:center;flex-wrap:wrap;">
        <input class="input" id="hAdet" inputmode="decimal" placeholder="Koli adedi" style="width:110px;" /> ×
        <input class="input" id="hBirim" inputmode="decimal" placeholder="Koli başı (kg/adet)" style="width:150px;" />
        <span id="hSonuc" class="u-text-soft"></span></div></details>
    <div style="font-size:12.5px;margin-top:8px;" class="u-text-soft">${bolge ? `Bölge: <b>${kacisEt(bolge)}</b>${secRaf() && !zeminMi(secRaf()) ? (katV && bolmeV ? ` · Kat <b>${kacisEt(katV)}</b> · Bölme <b>${kacisEt(bolmeV)}</b>` : ' · <b style="color:var(--color-red)">kat / bölme girin</b>') : ""} · ` : '<b style="color:var(--color-red)">Bölge seçilmedi</b> · '}Bu üründe şimdiye kadar: <b>${n(toplam)} ${kacisEt(u.birim || "")}</b> (${ilgili.length} kayıt)</div>
  </div>`;
  const hesap = () => { const a = ondalikOku($("hAdet").value), b = ondalikOku($("hBirim").value); if (a && b) { $("miktarGir").value = String(yuv(a * b)).replace(".", ","); $("hSonuc").textContent = `= ${n(a * b)}`; } };
  $("hAdet").oninput = hesap; $("hBirim").oninput = hesap;
  $("kutuKapat").onclick = () => { secUrun = null; urunKutuCiz(); };
  const kaydet = async (zorla = null) => {
    if (zorla !== null) $("miktarGir").value = String(zorla);
    const m = ondalikOku($("miktarGir").value);
    if (!(m >= 0) || $("miktarGir").value.trim() === "") { toast("Miktarı yazın (yoksa 0).", "error"); return false; }
    const raf = aktifYer.tip === "merkez" ? secRaf() : null, zemin = raf && zeminMi(raf);
    const kat = raf ? (zemin ? 0 : parseInt(katV) || 0) : 0, bol = raf ? (zemin ? 0 : parseInt(bolmeV) || 0) : 0;
    if (raf && !zemin && (!kat || !bol)) { toast("Rafın kat ve bölmesini girin (bölge kutusunun altında).", "error", 5000); $("katGir")?.focus(); return false; }
    // Aynı yerde (aynı raf kat/bölme ya da aynı göz) aynı ürünü başka biri de saydıysa sor: iki kişi aynı malı sayıp ikiye katlamasın
    const ayni = tumSatirlar.find((s) => s.kod === u.kod && s.sayanUid !== uid && Number(s.tur || 1) === (tur2 ? 2 : 1) &&
      ((raf && s.rafId === raf.id && Number(s.kat || 0) === kat && Number(s.bolme || 0) === bol) || (u.gozId && s.gozId === u.gozId)));
    if (ayni && !(await onayIste({ baslik: "Bu yer başka biri tarafından sayılmış", metin: `<b>${kacisEt(ayni.sayan || "Başka biri")}</b> bu ürünü aynı yerde zaten saymış. Sizin saydığınız <b>ek</b> mal mı? (Evet derseniz ikisi toplanır.) Aynı malı tekrar saydıysanız Vazgeç deyin.`, onayMetni: "Evet, ek mal" }))) return false;
    if (m > 100000 && !(await onayIste({ baslik: "Çok büyük miktar", metin: `${n(m)} ${u.birim || ""} doğru mu?`, onayMetni: "Doğru" }))) return false;
    $("kaydetBtn").disabled = true;
    try {
      await addDoc(collection(db, "genelSayimSatirlari"), {
        gid: aktifYer.gid, yerKey: aktifYer.id, yerTip: aktifYer.tip, subeId: aktifYer.subeId || "",
        kod: u.kod, ad: u.ad, birim: u.birim || "", miktar: yuv(m), tur: tur2 ? 2 : 1, bolge: bolge || "", barkod: u.barkod || "", rafId: raf ? raf.id : "", kat, bolme: bol, gozId: u.gozId || "", gozReyon: u.gozReyon || (bolge.startsWith(GOZ_ON) ? bolge.slice(GOZ_ON.length) : ""), yerine: u.yerine || "",
        sayan: ben.ad || ben.subeAdi || "", sayanUid: uid, tarih: serverTimestamp()
      });
      toast(`✓ ${u.ad}: ${n(m)} ${u.birim || ""}`, "success", 1500);
      if (u.yerine) degisenGoz = null;
      secUrun = null; urunKutuCiz(); if (!degisenGoz) $("urunAra").blur();
      return true;
    } catch (e) { toast("Kaydedilemedi: " + (e.code || e.message), "error"); $("kaydetBtn").disabled = false; return false; }
  };
  $("kaydetBtn").onclick = () => kaydet();
  if ($("gozBos")) $("gozBos").onclick = () => kaydet(0);
  if ($("gozBaska")) $("gozBaska").onclick = async () => {
    const g = gozler.find((x) => x.id === u.gozId);
    if (!(await kaydet(0))) return;
    degisenGoz = { id: u.gozId, kod: u.kod, ad: u.ad, reyon: g ? gozReyon(g) : bolge.slice(GOZ_ON.length), uyariSeviyesi: g?.uyariSeviyesi || 0 };
    urunKutuCiz();
    setTimeout(() => $("urunAra")?.focus(), 50);
  };
  $("miktarGir").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); kaydet(); } };
}

let kayitFiltre = "bolge";
function kayitlarimCiz() {
  const el = $("kayitlarim");
  if (!el) return;
  document.querySelectorAll("[data-kf]").forEach((b) => b.classList.toggle("is-active", b.dataset.kf === kayitFiltre));
  const a = norm($("kayitAra")?.value || "");
  let l = tumSatirlar;
  if (kayitFiltre === "bolge") l = l.filter((s) => (s.bolge || "") === (bolge || ""));
  if (kayitFiltre === "benim") l = l.filter((s) => s.sayanUid === uid);
  if (a) l = l.filter((s) => norm(`${s.ad} ${s.kod} ${s.bolge || ""} ${s.sayan || ""}`).includes(a));
  // rafta kat/bölmeye göre, diğerlerinde son kayıt üstte
  l = [...l].sort((p, q) => kayitFiltre === "bolge" && (p.kat || q.kat) ? (p.kat - q.kat) || (p.bolme - q.bolme) || String(p.ad).localeCompare(String(q.ad), "tr")
    : (q.tarih?.seconds || 9e12) - (p.tarih?.seconds || 9e12));
  const urunSay = new Set(tumSatirlar.map((s) => s.kod)).size;
  const toplam = new Map(); l.forEach((s) => toplam.set(s.kod, (toplam.get(s.kod) || 0) + (Number(s.miktar) || 0)));
  const baslik = kayitFiltre === "bolge" ? `<b>${kacisEt(bolge || "Bölgesiz")}</b>: ${l.length} kayıt, ${toplam.size} ürün` : kayitFiltre === "benim" ? `Sizin ${l.length} kaydınız` : `${l.length} kayıt`;
  if (!l.length) { el.innerHTML = `${baslik}. <span class="u-text-soft">Bu yerde toplam ${tumSatirlar.length} kayıt, ${urunSay} ürün.</span>`; return; }
  const acik = aktifYer?.durum === "sayimda";
  const yetki = (s) => acik && (admin || s.sayanUid === uid);
  let sonGrup = null;
  el.innerHTML = `<div class="u-text-soft" style="font-size:12px;margin-bottom:4px;">${baslik} · bu yerde toplam ${tumSatirlar.length} kayıt, ${urunSay} ürün</div>` +
    l.slice(0, 200).map((s) => {
      let grup = "";
      if (kayitFiltre === "bolge" && s.kat) { const g = `Kat ${s.kat} · Bölme ${s.bolme}`; if (g !== sonGrup) { grup = `<div style="font-weight:700;font-size:12px;margin-top:8px;color:var(--color-amber-dark);">${g}</div>`; sonGrup = g; } }
      return grup + `<div class="kayit"><div><b>${kacisEt(s.ad)}</b> ${Number(s.tur) === 2 ? '<span class="badge badge-blue">2.</span>' : ""}${s.kaynak === "excel" ? '<span class="badge badge-gray">Excel</span>' : ""}${s.yerine ? '<span class="badge badge-amber">başka gözde</span>' : ""}
        <br><small>${kayitFiltre !== "bolge" ? kacisEt(s.bolge || "bölgesiz") + (s.kat ? ` · K${s.kat} B${s.bolme}` : "") + " · " : ""}${kacisEt(s.sayan || "")} · ${saatYaz(s.tarih)}${s.duzelten ? " · düzeltildi" : ""}</small></div>
        <div class="u-flex" style="gap:6px;align-items:center;"><b>${n(s.miktar)} ${kacisEt(s.birim || "")}</b>
        ${yetki(s) ? `<button class="btn btn-ghost btn-sm" data-duz="${s.id}">✎</button><button class="btn btn-ghost btn-sm" data-sil="${s.id}">✕</button>` : ""}</div></div>`;
    }).join("") + (l.length > 200 ? `<div class="u-text-soft" style="font-size:12px;">İlk 200 kayıt; aramayla daraltın.</div>` : "");
  const bul = (id) => tumSatirlar.find((x) => x.id === id);
  el.querySelectorAll("[data-sil]").forEach((b) => b.onclick = async () => {
    const s = bul(b.dataset.sil);
    if (!(await onayIste({ baslik: "Kaydı sil", metin: `${kacisEt(s.ad)} — ${n(s.miktar)} ${kacisEt(s.birim || "")} (${kacisEt(s.bolge || "")}) silinsin mi?`, onayMetni: "Sil", tehlikeli: true }))) return;
    try { await deleteDoc(doc(db, "genelSayimSatirlari", s.id)); toast("Silindi.", "info"); } catch (e) { toast(e.code || e.message, "error"); }
  });
  el.querySelectorAll("[data-duz]").forEach((b) => b.onclick = () => kayitDuzenle(bul(b.dataset.duz)));
}
/* Kayıt düzelt: miktar; rafta kat / bölme; bölgesini değiştirme (başka rafa taşıma) */
function kayitDuzenle(s) {
  if (!s) return;
  const root = $("modalRoot");
  const raf = raflar.find((r) => r.id === s.rafId), rafli = aktifYer?.tip === "merkez" && !s.gozId && !(s.bolge || "").startsWith(GOZ_ON);
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:440px;">
    <h3>${kacisEt(s.ad)}</h3><div class="u-text-soft u-mono" style="font-size:12px;margin-bottom:10px;">${kacisEt(s.kod)} · ${kacisEt(s.sayan || "")}</div>
    <div class="field"><label>Miktar (${kacisEt(s.birim || "")})</label><input class="input miktar-giris" id="kdMiktar" inputmode="decimal" value="${String(s.miktar).replace(".", ",")}" /></div>
    ${rafli ? `<div class="field"><label>Raf</label><select class="select" id="kdRaf"><option value="">— Raf dışı / bölgesiz —</option>${raflar.map((r) => `<option value="${r.id}" ${r.id === s.rafId ? "selected" : ""}>${kacisEt(r.ad)}</option>`).join("")}</select></div>
      <div class="input-row" id="kdKB"><div class="field"><label>Kat</label><input class="input" id="kdKat" inputmode="numeric" value="${s.kat || ""}" /></div>
      <div class="field"><label>Bölme</label><input class="input" id="kdBolme" inputmode="numeric" value="${s.bolme || ""}" /></div></div>` : ""}
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" data-role="ok">Kaydet</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  const kbGoster = () => { if (!$("kdRaf")) return; const r = raflar.find((x) => x.id === $("kdRaf").value); $("kdKB").classList.toggle("u-hidden", !r || zeminMi(r)); };
  if ($("kdRaf")) { $("kdRaf").onchange = kbGoster; kbGoster(); }
  setTimeout(() => { $("kdMiktar").focus(); $("kdMiktar").select(); }, 30);
  root.querySelector('[data-role="ok"]').onclick = async (ev) => {
    const m = ondalikOku($("kdMiktar").value);
    if (!(m >= 0) || $("kdMiktar").value.trim() === "") { toast("Geçersiz miktar.", "error"); return; }
    const veri = { miktar: yuv(m), duzelten: ben.ad || ben.subeAdi || "", duzeltme: serverTimestamp() };
    if ($("kdRaf")) {
      const r = raflar.find((x) => x.id === $("kdRaf").value);
      if (r) {
        const z = zeminMi(r), kat = z ? 0 : parseInt($("kdKat").value) || 0, bol = z ? 0 : parseInt($("kdBolme").value) || 0;
        if (!z && (!kat || !bol)) { toast("Kat ve bölme girin.", "error"); return; }
        Object.assign(veri, { rafId: r.id, bolge: r.ad, kat, bolme: bol });
      } else if (s.rafId) Object.assign(veri, { rafId: "", kat: 0, bolme: 0 });
    }
    ev.target.disabled = true;
    try { await updateDoc(doc(db, "genelSayimSatirlari", s.id), veri); kapat(); toast("Düzeltildi.", "success"); }
    catch (e) { ev.target.disabled = false; toast(e.code || e.message, "error"); }
  };
}

/* ============================================================================
   EXCEL'DEN YÜKLEME — kâğıda / Excel'e sayılanları toplu aktarma
   Sütunlar (başlık adları esnek): Kod (stok kodu ya da barkod) · Ürün · Miktar · Birim · Bölge · Kat · Bölme
   ============================================================================ */
function excelSablon(y) {
  if (!window.XLSX) { toast("Excel kütüphanesi yüklenemedi.", "error"); return; }
  const merkez = y?.tip === "merkez";
  const satir = [["Kod", "Ürün", "Miktar", "Birim", "Bölge", ...(merkez ? ["Kat", "Bölme"] : [])],
    ["0069", "Lokum Çeşitleri (örnek satır, silin)", 12.5, "KG", merkez ? "A1" : "Ön raf", ...(merkez ? [2, 3] : [])]];
  const ws = window.XLSX.utils.aoa_to_sheet(satir);
  ws["!cols"] = [{ wch: 16 }, { wch: 36 }, { wch: 10 }, { wch: 8 }, { wch: 16 }, { wch: 6 }, { wch: 6 }];
  const wb = window.XLSX.utils.book_new(); window.XLSX.utils.book_append_sheet(wb, ws, "Sayım");
  window.XLSX.writeFile(wb, `sayim_sablonu_${(y?.ad || "").replace(/[^\wğüşıöçĞÜŞİÖÇ]+/g, "_")}.xlsx`);
}
function excelYukle(y) {
  if (!y) return;
  if (y.durum !== "sayimda") { toast("Bu yerin sayımı açık değil (önce yeniden açın).", "error"); return; }
  if (!window.XLSX) { toast("Excel kütüphanesi yüklenemedi.", "error"); return; }
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".xlsx,.xls,.csv";
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const wb = window.XLSX.read(await f.arrayBuffer(), { type: "array" });
      const ham = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: true });
      excelOnizle(y, f.name, excelCoz(y, ham));
    } catch (e) { toast("Excel okunamadı: " + (e.message || e), "error", 7000); }
  };
  inp.click();
}
function excelCoz(y, ham) {
  const bul = (satir, adlar) => satir.findIndex((h) => adlar.includes(norm(h)));
  let bas = -1, k = {};
  for (let i = 0; i < Math.min(ham.length, 15); i++) {
    const r = ham[i].map((x) => String(x));
    const kod = bul(r, ["kod", "stok kodu", "stok kod", "urun kodu", "stokkodu", "barkod", "kodu"]);
    const mik = bul(r, ["miktar", "sayilan", "sayilan miktar", "sayim", "adet", "kg", "miktari"]);
    if (kod >= 0 && mik >= 0) {
      bas = i;
      k = { kod, mik, ad: bul(r, ["urun", "urun adi", "ad", "adi", "stok adi", "stok ismi", "isim", "aciklama"]), birim: bul(r, ["birim"]),
        bolge: bul(r, ["bolge", "raf", "yer", "goz", "reyon"]), kat: bul(r, ["kat"]), bolme: bul(r, ["bolme"]) };
      break;
    }
  }
  if (bas < 0) throw new Error('Başlık satırı bulunamadı: "Kod" ve "Miktar" sütunları olmalı. Boş şablonu indirip kullanabilirsiniz.');
  const satirlar = [], hatalar = [];
  for (let i = bas + 1; i < ham.length; i++) {
    const r = ham[i], ham_kod = String(r[k.kod] ?? "").trim(), mRaw = r[k.mik];
    if (!ham_kod && (mRaw === "" || mRaw == null)) continue;
    const no = i + 1;
    if (!ham_kod) { hatalar.push(`${no}. satır: kod yok`); continue; }
    if (mRaw === "" || mRaw == null) { hatalar.push(`${no}. satır (${ham_kod}): miktar yok`); continue; }
    const m = typeof mRaw === "number" ? mRaw : ondalikOku(mRaw);
    if (!(m >= 0)) { hatalar.push(`${no}. satır (${ham_kod}): miktar okunamadı`); continue; }
    const u = barkodBul(ham_kod);
    const kod = u?.kod || ham_kod, ad = u?.ad || (k.ad >= 0 ? String(r[k.ad] || "").trim() : "") || kod;
    const birim = u?.birim || (k.birim >= 0 ? String(r[k.birim] || "").trim() : "");
    let bolgeAd = k.bolge >= 0 ? String(r[k.bolge] || "").trim() : "";
    const ek = { rafId: "", kat: 0, bolme: 0, gozId: "", gozReyon: "" };
    if (y.tip === "merkez" && bolgeAd) {
      const raf = raflar.find((x) => norm(x.ad) === norm(bolgeAd));
      const goz = gozler.find((g) => norm(gozReyon(g)) === norm(bolgeAd.replace(/^göz:\s*/i, "")) && g.kod === kod);
      if (raf) {
        bolgeAd = raf.ad; ek.rafId = raf.id;
        if (!zeminMi(raf)) { ek.kat = parseInt(r[k.kat]) || 0; ek.bolme = parseInt(r[k.bolme]) || 0; }
      } else if (goz) { bolgeAd = GOZ_ON + gozReyon(goz); ek.gozId = goz.id; ek.gozReyon = gozReyon(goz); }
    }
    satirlar.push({ no, kod, ad, birim, miktar: yuv(m), bolge: bolgeAd, ...ek, tanimli: !!u, barkod: u && ham_kod !== kod ? ham_kod : "" });
  }
  return { satirlar, hatalar };
}
function excelOnizle(y, dosya, { satirlar, hatalar }) {
  const root = $("modalRoot");
  const tanimsiz = satirlar.filter((x) => !x.tanimli);
  const katsiz = satirlar.filter((x) => x.rafId && !x.kat && !zeminMi(raflar.find((r) => r.id === x.rafId)));
  const tur2 = new Set(y.tekrar || []);
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:820px;">
    <h3>Excel'den yükle — ${kacisEt(y.ad)}</h3>
    <div class="gs-alt" style="margin-bottom:8px;">${kacisEt(dosya)} · <b>${satirlar.length}</b> satır okunacak${hatalar.length ? ` · <span style="color:var(--color-red)">${hatalar.length} satır atlandı</span>` : ""}</div>
    ${hatalar.length ? `<details style="margin-bottom:8px;"><summary style="cursor:pointer;color:var(--color-red);font-size:13px;">Atlanan satırlar</summary><div style="font-size:12.5px;">${hatalar.slice(0, 50).map(kacisEt).join("<br>")}</div></details>` : ""}
    ${tanimsiz.length ? `<p style="font-size:12.5px;background:var(--color-amber-bg);padding:8px;border-radius:8px;">${tanimsiz.length} kod ürün listesinde bulunamadı; dosyadaki kod aynen Mikro stok kodu olarak alınacak (${kacisEt(tanimsiz.slice(0, 5).map((x) => x.kod).join(", "))}${tanimsiz.length > 5 ? "…" : ""}). Farklar hesaplanınca Mikro'daki karşılığı görünür.</p>` : ""}
    ${katsiz.length ? `<p style="font-size:12.5px;color:var(--color-red);">${katsiz.length} raf satırında kat / bölme yok; raf kaydı güncellenirken o raftaki mevcut yerine yazılır, yoksa 1. kat 1. bölmeye eklenir.</p>` : ""}
    <div class="table-wrap" style="max-height:45vh;overflow:auto;"><table class="data-table kucuk-tablo"><thead><tr><th>#</th><th>Kod</th><th>Ürün</th><th class="sayi-h">Miktar</th><th>Bölge</th></tr></thead><tbody>
      ${satirlar.slice(0, 300).map((x) => `<tr class="${x.tanimli ? "" : "row-checked"}"><td>${x.no}</td><td class="u-mono">${kacisEt(x.kod)}</td><td>${kacisEt(x.ad)}${tur2.has(x.kod) ? ' <span class="badge badge-blue">2. sayım</span>' : ""}</td>
        <td class="sayi-h">${n(x.miktar)} ${kacisEt(x.birim)}</td><td>${kacisEt(x.bolge)}${x.kat ? ` K${x.kat} B${x.bolme}` : ""}</td></tr>`).join("")}</tbody></table></div>
    ${satirlar.length > 300 ? `<div class="u-text-soft" style="font-size:12px;">İlk 300 satır gösteriliyor.</div>` : ""}
    <p class="u-text-soft" style="font-size:12.5px;">Satırlar sayıma <b>eklenir</b>: aynı ürün telefonla da sayıldıysa toplanır. Yanlış yüklerseniz admin "Excel yüklemeleri"nden tamamen geri alabilir.</p>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" data-role="ok" ${satirlar.length ? "" : "disabled"}>${satirlar.length} satırı yükle</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="ok"]').onclick = async (ev) => {
    ev.target.disabled = true; ev.target.textContent = "Yükleniyor…";
    const yuklemeId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    try {
      const veri = (x) => ({
            gid: y.gid, yerKey: y.id, yerTip: y.tip, subeId: y.subeId || "", kod: x.kod, ad: x.ad, birim: x.birim, miktar: x.miktar,
            tur: tur2.has(x.kod) ? 2 : 1, bolge: x.bolge, rafId: x.rafId, kat: x.kat, bolme: x.bolme, gozId: x.gozId, gozReyon: x.gozReyon, yerine: "",
            barkod: x.barkod, kaynak: "excel", yuklemeId, dosya: dosya.slice(0, 80), satirNo: x.no,
            sayan: (ben.ad || ben.subeAdi || "") + " (Excel)", sayanUid: uid, tarih: serverTimestamp()
      });
      for (let i = 0; i < satirlar.length; i += 400) {
        const parca = satirlar.slice(i, i + 400);
        try {
          const b = writeBatch(db);
          parca.forEach((x) => b.set(doc(collection(db, "genelSayimSatirlari")), veri(x)));
          await b.commit();
        } catch (e) {   // toplu yazma kurala takılırsa tek tek yaz
          for (let j = 0; j < parca.length; j += 20) await Promise.all(parca.slice(j, j + 20).map((x) => addDoc(collection(db, "genelSayimSatirlari"), veri(x))));
        }
        ev.target.textContent = `Yükleniyor… ${Math.min(i + 400, satirlar.length)}/${satirlar.length}`;
      }
      kapat(); toast(`✓ ${satirlar.length} satır sayıma eklendi.`, "success", 5000);
    } catch (e) { ev.target.disabled = false; ev.target.textContent = "Tekrar dene"; toast("Yüklenemedi: " + (e.code || e.message) + " (yarısı yüklendiyse admin Excel yüklemelerinden silebilir)", "error", 9000); }
  };
}
function yuklemelerModal(y, satirlar) {
  const g = new Map();
  for (const s of satirlar) { const x = g.get(s.yuklemeId) || { id: s.yuklemeId, dosya: s.dosya, sayan: s.sayan, adet: 0, t: s.tarih?.seconds || 0, ids: [] }; x.adet++; x.ids.push(s.id); g.set(s.yuklemeId, x); }
  const root = $("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:600px;">
    <h3>Excel yüklemeleri — ${kacisEt(y.ad)}</h3>
    ${[...g.values()].sort((a, b) => b.t - a.t).map((x) => `<div class="kayit"><div><b>${kacisEt(x.dosya || "Excel")}</b><br><small>${x.adet} satır · ${kacisEt(x.sayan || "")} · ${x.t ? new Date(x.t * 1000).toLocaleString("tr-TR") : ""}</small></div>
      ${y.durum !== "onaylandi" ? `<button class="btn btn-danger btn-sm" data-ysil="${kacisEt(x.id)}">Geri al</button>` : ""}</div>`).join("")}
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Kapat</button></div></div></div>`;
  root.querySelector('[data-role="iptal"]').onclick = () => { root.innerHTML = ""; };
  root.querySelectorAll("[data-ysil]").forEach((b) => b.onclick = async () => {
    const x = g.get(b.dataset.ysil);
    if (!(await onayIste({ baslik: "Yüklemeyi geri al", metin: `${x.dosya} dosyasından gelen ${x.adet} satır silinsin mi?`, onayMetni: "Sil", tehlikeli: true }))) return;
    try {
      for (let i = 0; i < x.ids.length; i += 400) { const bt = writeBatch(db); x.ids.slice(i, i + 400).forEach((id) => bt.delete(doc(db, "genelSayimSatirlari", id))); await bt.commit(); }
      root.innerHTML = ""; toast(`${x.adet} satır silindi.`, "success");
    } catch (e) { toast(e.code || e.message, "error"); }
  });
}
