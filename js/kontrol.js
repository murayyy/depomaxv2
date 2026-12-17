// ============================================================================
// KONTROL EKRANI MANTIĞI
// ============================================================================
import { auth, signOut, sayfaKorumasi, db as _db, doc as _doc, getDoc as _getDoc } from "./firebase.js";
import { siparisleriDinle, siparisGuncelle, urunleriDinle, urunGuncelle, urunEkle, tumSiparisleriCanliDinle, siparisArsivle, suruculeriGetir, stokDusur, stokGeriEkle, stokGozaltiSifirla, katalogDinle, siparisAlanAta, alanlariDinle, siparisiSil, siparisiGeriGonder, stokKodlariGetir, urunToplamaGuncelle, urunKontrolIsaretle } from "./veri.js?v=20261217b";
import { stoklariDinle, stokRozetiHtml } from "./stok.js?v=20261030c";
import { serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  arayuzHazirla, toast, onayIste, girdiIste,
  reyonKarsilastir, excelOlarakIndir, tarihBicimle,
  debounce, BarkodTarayici, kacisEt, kgToplami, sayiBicimle, ondalikOku,
  odakDurumunuKaydet, odakDurumunuGeriYukle, sesCal, siparisGecisleriniTespitEt
} from "./utils.js";

arayuzHazirla();

let mevcutKullanici = null;
let katalogCache = [];
let siparisAbonelikIptal = null;
let urunAbonelikIptal = null;
let sayacYazimZamanlayici = null;
let aktifSiparis = null;
let urunlerCache = [];
let aramaMetni = "";
let tarayici = null;
let sonBulunamadiBarkod = null;
let stokMap = new Map(); // Sipariş açılınca ilgili ürünler için doldurulur

/* ---------------- Bildirimler: sekme/durum geçişlerini canlı izle ---------------- */
// Mikro'ya otomatik aktarım AÇ/KAPA. false: "Sisteme Aktar" eskisi gibi CSV indirir.
// Tekrar açmak için true yapın (sunucuda mikro_aktar.py da çalışıyor olmalı).
const MIKRO_OTOMATIK_AKTARIM = true;
// Otomatik aktarım Mikro'ya DEPOLAR ARASI NAKLİYE fişi yazar (yolda); şube "Teslim Aldım"
// deyince sunucu nakliyeyi Mikro'da onaylar. Franchise şubeler ve fabrika siparişleri
// otomatik aktarılmaz: onlarda "Sisteme Aktar" eskisi gibi CSV indirir.
const bekleyenMikroAktarimlari = new Map(); // siparisId -> { ad, kodlar, zamanAsimi }
let bilinenSiparisDurumlari = new Map();
let bildirimIlkYukleme = true;
tumSiparisleriCanliDinle((tumListe) => {
  const gecisler = siparisGecisleriniTespitEt(bilinenSiparisDurumlari, tumListe, bildirimIlkYukleme);
  bildirimIlkYukleme = false;
  gecisler.forEach((g) => {
    if (g.yeniDurum === "toplandi" && g.eskiDurum && g.eskiDurum !== "toplandi") {
      sesCal("basari");
      toast(`📦 Sipariş kontrole düştü: ${g.ad}`, "info", 5000);
    } else if (g.yeniDurum === "sevk_edildi" && g.eskiDurum && g.eskiDurum !== "sevk_edildi") {
      sesCal("basari");
      toast(`🚚 Sipariş sevke çevrildi: ${g.ad}`, "success", 5000);
    }
  });
  mikroAktarimSonuclariniIsle(tumListe);
});

/* ---------------- Mikro aktarım sonuçları ----------------
   "Sisteme Aktar" denen siparişler sunucuda (mikro_aktar.py) Mikro'ya yazılır.
   Sonuç siparişin mikroAktarim alanına düşer; bu ekrandan istenmiş olanlar için
   bildirim gösterilir ve gözaltı miktarları sıfırlanır. */

function mikroAktarimSonuclariniIsle(tumListe) {
  if (!bekleyenMikroAktarimlari.size) return;
  bekleyenMikroAktarimlari.forEach((bekleyen, id) => {
    const s = tumListe.find((x) => x.id === id);
    const durum = s && s.mikroAktarim && s.mikroAktarim.durum;
    if (durum === "tamam") {
      clearTimeout(bekleyen.zamanAsimi);
      bekleyenMikroAktarimlari.delete(id);
      if (bekleyen.kodlar.length) {
        stokGozaltiSifirla(bekleyen.kodlar).catch((e) => console.error("Gözaltı sıfırlanamadı", e));
      }
      const uyari = (s.mikroAktarim.uyarilar || []).length;
      sesCal("basari");
      toast(
        `✅ ${bekleyen.ad}: Mikro'da nakliye fişi ${s.mikroAktarim.evrak} oluştu (${s.mikroAktarim.satir} satır, yolda).` +
          (uyari ? ` ${uyari} ürün fiyatsız yazıldı, Mikro'da kontrol edin.` : ""),
        "success",
        8000
      );
    } else if (durum === "hata") {
      clearTimeout(bekleyen.zamanAsimi);
      bekleyenMikroAktarimlari.delete(id);
      sesCal("hata");
      toast(
        `❌ ${bekleyen.ad} Mikro'ya aktarılamadı: ${s.mikroAktarim.mesaj || "bilinmeyen hata"}. ` +
          "Düzeltip tekrar deneyin ya da butona Shift ile basıp CSV indirin.",
        "error",
        12000
      );
    }
  });
}

/* ---------------- Başlangıç / yetki kontrolü ---------------- */
sayfaKorumasi(["kontrolor"], (kullanici) => {
  mevcutKullanici = kullanici;
  document.getElementById("kullaniciAdi").textContent = kullanici.ad || kullanici.uid;
  document.getElementById("rolEtiketi").textContent = kullanici.rol;
  katalogDinle((liste) => { katalogCache = liste.filter(u => u.aktif !== false); });
  if (kullanici.rol === "admin") {
    document.getElementById("topNav").insertAdjacentHTML("beforeend",
      `<a class="topbar__link" href="toplama.html">📦 Toplama</a><a class="topbar__link" href="admin.html">👥 Yönetim</a><a class="topbar__link" href="performans.html">📊 Performans</a>`);
  }
  // Siparişlerde ürün ürün bekleyen miktar
  if (!document.querySelector('#topNav a[href="bekleyen.html"]')) {
    document.getElementById("topNav").insertAdjacentHTML("beforeend", `<a class="topbar__link" href="bekleyen.html">📋 Bekleyen Ürünler</a>`);
  }
  sekmeYukle("aktif");
});

document.getElementById("cikisBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "index.html";
});

/* ---------------- Sekmeler ---------------- */
document.querySelectorAll("[data-sekme]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-sekme]").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    sekmeYukle(btn.dataset.sekme);
  });
});

let sonSiparisListesi = [];

function sekmeYukle(sekme) {
  if (siparisAbonelikIptal) siparisAbonelikIptal();
  // "aktif": paralel kontrol açılmış ve toplaması süren siparişler de gelir (aşağıda süzülür)
  const durumlar = sekme === "aktif" ? ["toplandi", "kontrol_ediliyor", "toplaniyor"]
    : sekme === "sevkbekleyen" ? ["tamamlandi"]
    : sekme === "arsiv" ? ["arsivlendi"]
    : ["sevk_edildi", "teslim_edildi"];  // şube teslim alınca da listede kalsın
  siparisAbonelikIptal = siparisleriDinle(durumlar, (liste) => {
    sonSiparisListesi = liste.filter((s) => s.durum !== "toplaniyor" || s.paralelKontrol);
    aktifSiparisiTazele(liste, sekme);
    filtreliSiparisleriGoster();
  });
}

/* Açık olan siparişin durumu başka ekrandan değişirse (toplama bitti, paralel kontrol kapandı)
   detay ekranı kendini günceller: butonlar ve kilitler doğru kalır. */
function aktifSiparisiTazele(liste, sekme) {
  if (!aktifSiparis) return;
  const yeni = liste.find((s) => s.id === aktifSiparis.id);
  const once = { durum: aktifSiparis.durum, paralel: !!aktifSiparis.paralelKontrol };
  if (yeni) {
    ["durum", "paralelKontrol", "toplananUrun", "eksikUrun", "toplamUrun", "toplamaBitis", "kontrolBaslangic", "kontrolBaşlayan"]
      .forEach((k) => { if (k in yeni) aktifSiparis[k] = yeni[k]; });
  } else if (sekme === "aktif" && aktifSiparis.durum === "toplaniyor") {
    aktifSiparis.paralelKontrol = false;   // paralel kontrol kapatıldı: liste dışında kaldı
  } else return;
  if (once.durum !== aktifSiparis.durum || once.paralel !== !!aktifSiparis.paralelKontrol) {
    detayButonlariniGuncelle(aktifSiparis);
    renderUrunler(saltOkunurMu(aktifSiparis));
    if (once.durum === "toplaniyor" && aktifSiparis.durum === "toplandi") toast("✅ Toplama tamamlandı; kontrolü bitirebilirsiniz.", "success", 6000);
  }
}

function filtreliSiparisleriGoster() {
  let liste = sonSiparisListesi;
  const aramaMetni = document.getElementById("siparisAramaKutusu").value.trim().toLowerCase();
  if (aramaMetni) liste = liste.filter((s) => (s.ad || "").toLowerCase().includes(aramaMetni));

  const baslangic = document.getElementById("tarihBaslangic").value;
  const bitis = document.getElementById("tarihBitis").value;
  if (baslangic) {
    const sinir = new Date(baslangic + "T00:00:00").getTime();
    liste = liste.filter((s) => !s.olusturulmaTarihi || s.olusturulmaTarihi.toMillis() >= sinir);
  }
  if (bitis) {
    const sinir = new Date(bitis + "T23:59:59").getTime();
    liste = liste.filter((s) => !s.olusturulmaTarihi || s.olusturulmaTarihi.toMillis() <= sinir);
  }
  renderSiparisListesi(liste);
}

document.getElementById("siparisAramaKutusu").addEventListener("input", debounce(filtreliSiparisleriGoster, 200));
document.getElementById("tarihBaslangic").addEventListener("change", filtreliSiparisleriGoster);
document.getElementById("tarihBitis").addEventListener("change", filtreliSiparisleriGoster);

function renderSiparisListesi(liste) {
  const kapsayici = document.getElementById("siparisListesi");
  const bos = document.getElementById("bosDurum");
  if (liste.length === 0) {
    kapsayici.innerHTML = "";
    bos.classList.remove("u-hidden");
    return;
  }
  bos.classList.add("u-hidden");
  kapsayici.innerHTML = liste.map((s) => {
    const toplam = s.toplamUrun || 0;
    const kontrolEdilen = s.kontrolEdilenUrun || 0;
    const yuzde = toplam ? Math.round((kontrolEdilen / toplam) * 100) : 0;
    const mikroDurum = MIKRO_OTOMATIK_AKTARIM ? (s.mikroAktarim && s.mikroAktarim.durum) : "";
    const durumRozeti = s.sistemeAktarildi
      ? `<span class="badge badge-red">Sisteme Aktarıldı${s.mikroAktarim && s.mikroAktarim.evrak ? " · " + kacisEt(s.mikroAktarim.evrak) : ""}</span>`
      : mikroDurum === "bekliyor" || mikroDurum === "isleniyor"
      ? '<span class="badge badge-amber">⏳ Mikro\'ya yazılıyor</span>'
      : mikroDurum === "hata"
      ? `<span class="badge badge-red" title="${kacisEt(s.mikroAktarim.mesaj || "")}">⚠ Mikro aktarım hatası</span>`
      : ({
          tamamlandi: '<span class="badge badge-amber">Sevk Bekliyor</span>',
          sevk_edildi: '<span class="badge badge-green">Sevk Edildi</span>',
          teslim_edildi: '<span class="badge badge-green">🎉 Teslim Edildi</span>',
          arsivlendi: '<span class="badge badge-gray">🗂 Arşiv</span>'
        }[s.durum] || (paralelSuruyor(s)
          ? `<span class="badge badge-amber">⚡ Paralel · toplama sürüyor (${(s.toplananUrun || 0) + (s.eksikUrun || 0)}/${s.toplamUrun || 0})</span>`
          : '<span class="badge badge-blue">Kontrol Bekliyor</span>'));
    const mo = s.mikroOnay && s.mikroOnay.durum;
    const onayRozeti = !MIKRO_OTOMATIK_AKTARIM || !mo ? ""
      : mo === "tamam" ? ' <span class="badge badge-green">✅ Mikro: şube teslim aldı</span>'
      : mo === "kismi" ? ` <span class="badge badge-amber" title="Mikro'dan kontrol edin">⚠ Mikro: ${(s.mikroOnay.bekleyen || []).length} satır yolda</span>`
      : mo === "hata" ? ` <span class="badge badge-red" title="${kacisEt(s.mikroOnay.mesaj || "")}">⚠ Mikro onay hatası</span>`
      : ' <span class="badge badge-gray">⏳ Mikro onayı bekleniyor</span>';
    const butonMetni = (s.durum === "sevk_edildi" || s.durum === "teslim_edildi") ? "Görüntüle →" : s.durum === "tamamlandi" ? "Sevke Hazırla →" : "Kontrol Et →";
    return `
      <div class="card order-card${s.sistemeAktarildi ? " is-aktarildi" : ""}" data-id="${s.id}">
        <div class="order-card__main">
          <div class="order-card__name">${kacisEt(s.ad)}</div>
          <div class="order-card__meta">
            ${durumRozeti}${onayRozeti}
            ${s.kaynak === "fabrika" ? '<span class="badge badge-blue">🏭 FABRİKA</span>' : ""}
            <span>${toplam} ürün</span>
            ${s.toplamKg ? `<span>${sayiBicimle(s.toplamKg)} KG</span>` : ""}
            <span>${s.eksikUrun || 0} eksik bildirildi</span>
            ${s.paletSayisi ? `<span>${s.paletSayisi} palet</span>` : ""}
            <span>${tarihBicimle(s.olusturulmaTarihi)}</span>
          </div>
        </div>
        <div class="order-card__progress">
          <div class="progress-bar"><div class="progress-bar__fill" style="width:${yuzde}%"></div></div>
          <div class="progress-label">${kontrolEdilen}/${toplam} kontrol edildi</div>
        </div>
        <div class="order-card__actions">
          ${s.alanAdi ? `<span style="padding:3px 8px;border-radius:99px;font-size:11px;font-weight:700;background:#DBEAFE;color:#1E40AF;">📍 ${kacisEt(s.alanAdi)}</span>` : `<button class="btn btn-ghost btn-sm" data-alan-ata="${s.id}">📍 Alan Ata</button>`}
          <button class="btn btn-primary btn-sm" data-ac="${s.id}">${butonMetni}</button>
          ${s.durum === "sevk_edildi" && s.sistemeAktarildi ? `<button class="btn btn-ghost btn-sm" data-arsivle="${s.id}">🗂 Arşivle</button>` : ""}
        </div>
      </div>`;
  }).join("");

  kapsayici.querySelectorAll("[data-alan-ata]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      let alanlar = [];
      alanlariDinle((liste) => { alanlar = liste; })();
      // Kısa bekleme — alanlar yüklensin
      await new Promise(r => setTimeout(r, 500));
      if (!alanlar.length) { toast("Önce admin panelinde alan tanımlayın.", "error"); return; }
      const root = document.getElementById("modalRoot");
      root.innerHTML = `
        <div class="modal-backdrop" data-role="backdrop">
          <div class="modal" style="max-width:360px;">
            <h3>📍 Alan Ata</h3>
            <div class="field">
              <label>Alan Seç</label>
              <select class="select" id="alanSecici">
                ${alanlar.map(a => `<option value="${a.id}" data-ad="${kacisEt(a.ad)}">${kacisEt(a.ad)}</option>`).join("")}
              </select>
            </div>
            <div class="modal__actions">
              <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
              <button class="btn btn-primary" data-role="ata">Ata</button>
            </div>
          </div>
        </div>`;
      const kapat = () => { root.innerHTML = ""; };
      root.querySelector('[data-role="iptal"]').onclick = kapat;
      root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
      root.querySelector('[data-role="ata"]').onclick = async () => {
        const sel = document.getElementById("alanSecici");
        const alanId = sel.value;
        const alanAdi = sel.options[sel.selectedIndex]?.dataset.ad || "";
        await siparisAlanAta(btn.dataset.alanAta, alanId, alanAdi);
        kapat();
        toast(`Alan atandı: ${alanAdi}`, "success");
      };
    });
  });

  kapsayici.querySelectorAll("[data-ac]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const siparis = liste.find((s) => s.id === btn.dataset.ac);
      siparisAc(siparis);
    });
  });

  kapsayici.querySelectorAll("[data-arsivle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const onay = await onayIste({
        baslik: "Arşivle",
        metin: "Bu sipariş arşive taşınacak ve listeden kalkacak. İstediğinizde arşivden tekrar görüntüleyebilirsiniz.",
        onayMetni: "Arşivle"
      });
      if (!onay) return;
      await siparisArsivle(btn.dataset.arsivle);
      toast("Sipariş arşive taşındı.", "success");
    });
  });
}

/* ---------------- Sipariş detayı ---------------- */
function siparisAc(siparis) {
  aktifSiparis = siparis;
  document.getElementById("listeGorunumu").classList.add("u-hidden");
  document.getElementById("detayGorunumu").classList.remove("u-hidden");
  document.getElementById("detaySiparisAdi").textContent = siparis.ad;
  document.getElementById("detaySiparisAdi").insertAdjacentHTML("beforeend",
    `${siparis.paletSayisi ? ` <span class="badge badge-blue">${siparis.paletSayisi} Palet</span>` : ""}` +
    `${siparis.sistemeAktarildi ? ` <span class="badge badge-red">Sisteme Aktarıldı${siparis.mikroAktarim && siparis.mikroAktarim.evrak ? " · " + kacisEt(siparis.mikroAktarim.evrak) : ""}</span>` : ""}` +
    `${MIKRO_OTOMATIK_AKTARIM && !siparis.sistemeAktarildi && siparis.mikroAktarim && siparis.mikroAktarim.durum === "hata" ? ` <span class="badge badge-red">⚠ ${kacisEt(siparis.mikroAktarim.mesaj || "Mikro aktarım hatası")}</span>` : ""}`);

  const saltOkunur = saltOkunurMu(siparis);
  const sevkDuzen = adminSevkDuzenler(siparis);
  let notEl = document.getElementById("sevkDuzenNotu");
  if (!notEl) {
    notEl = document.createElement("div");
    notEl.id = "sevkDuzenNotu";
    notEl.style.cssText = "margin:8px 0;padding:8px 12px;border-radius:8px;font-size:13px;";
    const detay = document.getElementById("detayGorunumu");
    if (detay) detay.insertBefore(notEl, detay.children[1] || null);
  }
  if (sevkDuzen) {
    notEl.style.background = "#FEF3C7"; notEl.style.color = "#92400E";
    const ek = siparis.mikroEk || {};
    const ekDurum = ek.durum === "bekliyor" || ek.durum === "isleniyor" ? " ⏳ Mikro fişi güncelleniyor…"
      : ek.durum === "hata" ? ` ⚠ Mikro fişi güncellenemedi: ${kacisEt(ek.mesaj || "")}`
      : ek.durum === "tamam" ? ` ✓ Mikro fişi güncel${(ek.uyarilar || []).length ? " (" + kacisEt(ek.uyarilar.join(" · ")) + ")" : ""}.` : "";
    notEl.innerHTML = "✏ <b>Sevk sonrası düzenleme (admin):</b> Ürün ekleyebilir, miktar değiştirebilirsiniz. " +
      (mikroNakliyeli(siparis)
        ? "Mikro'daki nakliye fişi de otomatik güncellenir (yoldaki satırlar)." + ekDurum
        : siparis.sistemeAktarildi ? "Sipariş Mikro'ya CSV ile aktarıldı: değişikliği Mikro'da elle de yapın."
        : "Değişiklikler Mikro'ya aktarımla gider.") + " Şube teslim alınca liste kilitlenir.";
    notEl.classList.remove("u-hidden");
  } else if (mevcutKullanici?.rol === "admin" && siparis.durum === "sevk_edildi") {
    notEl.style.background = "#F3F4F6"; notEl.style.color = "#374151";
    notEl.innerHTML = "🔒 Mikro aktarımı şu an sürüyor; bitince düzenleyebilirsiniz.";
    notEl.classList.remove("u-hidden");
  } else notEl.classList.add("u-hidden");
  detayButonlariniGuncelle(siparis);

  if (urunAbonelikIptal) urunAbonelikIptal();
  stokMap.clear();
  urunAbonelikIptal = urunleriDinle(siparis.id, (liste) => {
    urunlerCache = liste;
    // İlk yüklemede ürün kodlarına göre stok çek
    if (stokMap.size === 0 && liste.length) {
      const kodlar = [...new Set(liste.map(u => u.kod).filter(Boolean))];
      stokKodlariGetir(kodlar).then(map => { stokMap = map; renderUrunler(saltOkunurMu(aktifSiparis || siparis)); }).catch(() => {});
    }
    const kontrolEdilen = liste.filter((u) => u.kontrol || u.eksik).length;
    const toplamKg = kgToplami(liste);
    if ((!["tamamlandi", "sevk_edildi", "teslim_edildi"].includes(siparis.durum) || adminSevkDuzenler(siparis)) && (kontrolEdilen !== siparis.kontrolEdilenUrun || toplamKg !== siparis.toplamKg)) {
      siparis.kontrolEdilenUrun = kontrolEdilen;
      siparis.toplamKg = toplamKg;
      clearTimeout(sayacYazimZamanlayici);
      sayacYazimZamanlayici = setTimeout(() => {
        siparisGuncelle(siparis.id, { kontrolEdilenUrun: kontrolEdilen, toplamKg });
      }, 2500);
    }
    renderUrunler(saltOkunurMu(aktifSiparis || siparis));
  });
}

/* İlk kontrol işaretinde: toplanmış siparişte durum "kontrol ediliyor" olur.
   Paralel kontrolde (toplama sürerken) durum değişmez, sadece kontrol başlangıcı bir kez yazılır. */
function kontrolBasladiYaz() {
  const s = aktifSiparis;
  if (!s) return;
  const kim = mevcutKullanici.ad || mevcutKullanici.uid;
  const baslangic = s.kontrolBaslangic || new Date().toISOString();
  if (s.durum === "toplandi") {
    s.durum = "kontrol_ediliyor";
    const ilk = !s.kontrolBaslangic;
    s.kontrolBaslangic = baslangic;
    siparisGuncelle(s.id, { durum: "kontrol_ediliyor", kontrolBaslangic: baslangic, ...(ilk ? { kontrolBaşlayan: kim } : {}) });
  } else if (paralelSuruyor(s) && !s.kontrolBaslangic) {
    s.kontrolBaslangic = baslangic;
    siparisGuncelle(s.id, { kontrolBaslangic: baslangic, kontrolBaşlayan: kim });
  }
}

function detayButonlariniGuncelle(siparis) {
  const saltOkunur = saltOkunurMu(siparis);
  const paralel = paralelSuruyor(siparis);
  document.getElementById("tamamlaBtn").classList.toggle("u-hidden", siparis.durum !== "toplandi" && siparis.durum !== "kontrol_ediliyor");
  document.getElementById("sevkeCevirBtn").classList.toggle("u-hidden", siparis.durum !== "tamamlandi");
  document.getElementById("sistemeAktarBtn").classList.toggle("u-hidden", siparis.durum !== "sevk_edildi" && siparis.durum !== "teslim_edildi");
  document.getElementById("barkodTaraBtn").classList.toggle("u-hidden", saltOkunur);
  document.getElementById("urunEkleBtn").classList.toggle("u-hidden", saltOkunur || paralel);
  let el = document.getElementById("paralelNotu");
  if (!el) {
    el = document.createElement("div");
    el.id = "paralelNotu";
    el.style.cssText = "margin:8px 0;padding:10px 12px;border-radius:8px;font-size:13px;background:#E5EEF2;color:#2C5269;";
    const detay = document.getElementById("detayGorunumu");
    if (detay) detay.insertBefore(el, detay.children[1] || null);
  }
  if (paralel) {
    el.innerHTML = "⚡ <b>Paralel kontrol — toplama sürüyor.</b> Sadece <b>toplanmış</b> ürünleri kontrol edebilirsiniz (soluk satırlar henüz toplanmadı). " +
      "Toplandı / eksik / miktar toplayıcıdadır. Toplayıcı \"Toplamayı Tamamla\" deyince kontrolü bitirebilirsiniz.";
    el.classList.remove("u-hidden");
  } else if (siparis.durum === "toplaniyor") {
    el.innerHTML = "🔒 Bu siparişte paralel kontrol kapatıldı; toplama bitince kontrol edilebilir.";
    el.classList.remove("u-hidden");
  } else el.classList.add("u-hidden");
}

document.getElementById("geriBtn").addEventListener("click", geriDon);
function geriDon() {
  if (urunAbonelikIptal) { urunAbonelikIptal(); urunAbonelikIptal = null; }
  clearTimeout(sayacYazimZamanlayici);
  if (tarayici) tarayici.durdur();
  aktifSiparis = null;
  urunlerCache = [];
  document.getElementById("detayGorunumu").classList.add("u-hidden");
  document.getElementById("listeGorunumu").classList.remove("u-hidden");
}

/* Sevke çevrilmiş ama Mikro'ya henüz aktarılmamış siparişte ADMİN ürün ekleyip miktar değiştirebilir.
   Mikro'ya aktarıldıktan sonra (ya da aktarım sıradayken) kilitli kalır: fiş ile liste ayrışmasın. */
/* Admin, sevk edilmiş ama henüz TESLİM ALINMAMIŞ siparişe ürün ekleyip miktar değiştirebilir.
   Mikro'ya nakliye olarak aktarıldıysa değişiklik fişe de işlenir (sunucu: mikroEk). */
function adminSevkDuzenler(s) {
  if (!s || mevcutKullanici?.rol !== "admin" || s.durum !== "sevk_edildi") return false;
  const d = s.mikroAktarim && s.mikroAktarim.durum;
  return d !== "bekliyor" && d !== "isleniyor";
}
const mikroNakliyeli = (s) => !!s && s.mikroAktarim && s.mikroAktarim.durum === "tamam" && s.mikroAktarim.tip === "nakliye";
function saltOkunurMu(s) {
  if (s && s.durum === "toplaniyor" && !s.paralelKontrol) return true;   // paralel kapandıysa sadece bakılır
  return !!s && ["tamamlandi", "sevk_edildi", "teslim_edildi"].includes(s.durum) && !adminSevkDuzenler(s);
}
/* Paralel kontrol: toplama sürerken kontrol. Sadece toplanmış ürün kontrol edilir; toplama bilgisi kilitli. */
const paralelSuruyor = (s) => !!s && s.durum === "toplaniyor" && !!s.paralelKontrol;
let csvUyarildi = false;
function sevkSonrasiIzYaz() {
  if (!aktifSiparis) return;
  const patch = { sevkSonrasiDuzenleme: { kim: mevcutKullanici.ad || mevcutKullanici.uid, zaman: new Date() } };
  // Mikro'da nakliye fişi varsa: sunucu fişi Depomax'taki son listeye göre günceller (yoldaki satırlar)
  if (mikroNakliyeli(aktifSiparis)) patch.mikroEk = { durum: "bekliyor", istekTarihi: new Date(), isteyen: mevcutKullanici.ad || mevcutKullanici.uid };
  else if (aktifSiparis.sistemeAktarildi && !csvUyarildi) {
    csvUyarildi = true;
    toast("Bu sipariş Mikro'ya CSV ile aktarılmıştı: değişikliği Mikro'da da elle yapın.", "info", 7000);
  }
  siparisGuncelle(aktifSiparis.id, patch).catch(() => {});
}

/* ---------------- Ürün listesi render ---------------- */
document.getElementById("aramaKutusu").addEventListener("input", debounce((e) => {
  aramaMetni = e.target.value.trim().toLowerCase();
  renderUrunler(saltOkunurMu(aktifSiparis));
}, 200));

function siraliListe() {
  // Toplanan ürünler önce (reyon sırasıyla), eksik bildirilenler en altta —
  // kontrol ekibi önce elindeki ürünleri saysın, eksikleri ayrıca değerlendirsin.
  const toplananlar = urunlerCache.filter((u) => !u.eksik).sort((a, b) => reyonKarsilastir(a.reyon, b.reyon));
  const eksikler = urunlerCache.filter((u) => u.eksik).sort((a, b) => reyonKarsilastir(a.reyon, b.reyon));
  return [...toplananlar, ...eksikler];
}

function renderUrunler(saltOkunur) {
  let liste = siraliListe();
  if (aramaMetni) {
    liste = liste.filter((u) =>
      (u.ad || "").toLowerCase().includes(aramaMetni) ||
      (u.kod || "").toLowerCase().includes(aramaMetni) ||
      (u.reyon || "").toLowerCase().includes(aramaMetni) ||
      (u.barkod || "").toLowerCase().includes(aramaMetni)
    );
  }

  const toplam = urunlerCache.length;
  const kontrolEdilen = urunlerCache.filter((u) => u.kontrol || u.eksik).length;
  const yuzde = toplam ? Math.round((kontrolEdilen / toplam) * 100) : 0;
  document.getElementById("detayIlerlemeYazi").textContent = `${kontrolEdilen}/${toplam} ürün kontrol edildi`;
  document.getElementById("detayIlerlemeBar").style.width = yuzde + "%";
  const toplamKg = kgToplami(urunlerCache);
  document.getElementById("detayAgirlikYazi").textContent = toplamKg ? `Toplam: ${sayiBicimle(toplamKg)} KG` : "";
  document.getElementById("detayBosDurum").classList.toggle("u-hidden", urunlerCache.length !== 0);

  const tbody = document.getElementById("urunTabloGovde");
  const kartGovde = document.getElementById("urunKartGovde");
  if (liste.length === 0) { tbody.innerHTML = ""; kartGovde.innerHTML = ""; return; }

  const kaydirma = kaydirmaKaydet(["urunTabloGovde", "urunKartGovde"]);
  const tbodyOdak = odakDurumunuKaydet("urunTabloGovde");
  const kartOdak = odakDurumunuKaydet("urunKartGovde");

  tbody.innerHTML = liste.map((u) => satirHtml(u, saltOkunur)).join("");
  kartGovde.innerHTML = liste.map((u) => kartHtml(u, saltOkunur)).join("");
  baglaSatirOlaylari(tbody, saltOkunur);
  baglaSatirOlaylari(kartGovde, saltOkunur);

  odakDurumunuGeriYukle("urunTabloGovde", tbodyOdak);
  odakDurumunuGeriYukle("urunKartGovde", kartOdak);
  kaydirmaGeriYukle(kaydirma);
}

/* ---- Liste yenilenirken kaydırma yerinde kalsın ----
   Liste her değişiklikte baştan çizildiği için sayfa yukarı kayabiliyordu.
   Ekranda görünen (ya da tıklanan) satırın yeri hatırlanır, çizimden sonra aynı yere getirilir. */
function gorunenKapsayici(ids) {
  return ids.map((id) => document.getElementById(id)).find((el) => el && el.offsetParent !== null) || null;
}
function kaydirmaKaydet(ids) {
  const kap = gorunenKapsayici(ids);
  if (!kap) return null;
  const odak = document.activeElement && document.activeElement.closest ? document.activeElement.closest("[data-uid]") : null;
  let capa = odak && kap.contains(odak) ? odak : null;
  if (!capa) capa = [...kap.querySelectorAll("[data-uid]")].find((el) => el.getBoundingClientRect().bottom > 0) || null;
  const sarmal = kap.closest(".table-wrap");
  return {
    kapId: kap.id, uid: capa ? capa.dataset.uid : null, ust: capa ? capa.getBoundingClientRect().top : 0,
    y: window.scrollY, sarmalUst: sarmal ? sarmal.scrollTop : 0, sarmalSol: sarmal ? sarmal.scrollLeft : 0
  };
}
function kaydirmaGeriYukle(d) {
  if (!d) return;
  const kap = document.getElementById(d.kapId);
  if (!kap) return;
  const sarmal = kap.closest(".table-wrap");
  if (sarmal) { sarmal.scrollTop = d.sarmalUst; sarmal.scrollLeft = d.sarmalSol; }
  window.scrollTo(0, d.y);
  const capa = d.uid ? kap.querySelector(`[data-uid="${CSS.escape(d.uid)}"]`) : null;
  if (capa) {
    const fark = capa.getBoundingClientRect().top - d.ust;
    if (Math.abs(fark) > 1) window.scrollBy(0, fark);
  }
}

/* İşaretli bir kutu kaldırılacaksa sor; vazgeçilirse kutu eski haline döner. */
async function kaldirmaOnayi(kutu, metin) {
  const onay = await onayIste({ baslik: "Emin misiniz?", metin, onayMetni: "Evet, kaldır", tehlikeli: true });
  if (!onay) kutu.checked = !kutu.checked;
  return onay;
}


function toplamaDurumRozeti(u) {
  if (u.eksik) return '<span class="badge badge-red">Eksik</span>';
  if (u.toplandi) return '<span class="badge badge-green">Toplandı</span>';
  return '<span class="badge badge-gray">İşaretsiz</span>';
}

function durumSinifi(u) {
  if (u.kontrol) return "row-checked";
  if (u.eksik) return "row-missing";
  if (u.toplandi) return "row-done";
  return "";
}

function depoStokHucresi(kod) {
  const kayit = stokMap.get(kod);
  if (!kayit) return '<span class="u-text-soft" style="font-size:11.5px;">—</span>';
  return `<div style="display:flex; flex-direction:column; gap:2px; align-items:flex-start;">
      <span style="font-size:12.5px; font-weight:600;">${sayiBicimle(kayit.miktar)} ${kacisEt(kayit.birim || "")}</span>
      ${stokRozetiHtml(kayit)}
    </div>`;
}

/* Kısıtlı reyon (ADA) ürünü: aynı ürün normal reyonda da olabildiği için belirgin işaretlenir */
function adaMi(u) {
  if (u.ozelReyon) return u.ozelReyon;
  const r = String(u.reyon || "").trim().toLocaleUpperCase("tr");
  return (r === "ADA" || r.startsWith("ADA-") || r.startsWith("ADA ")) ? "ADA" : "";
}
function adaRozeti(u) {
  const r = adaMi(u);
  return r ? ` <span class="badge" style="background:#F59E0B;color:#fff;font-weight:700;font-size:11px;vertical-align:middle;">🏝 ${kacisEt(r)}</span>` : "";
}

function satirHtml(u, saltOkunur) {
  const paralel = paralelSuruyor(aktifSiparis);
  const kilitTopla = saltOkunur || paralel;                                   // toplama bilgisi toplayıcıda
  const kilitKontrol = saltOkunur || (paralel && !(u.toplandi && !u.eksik));  // henüz toplanmamış: kontrol edilemez
  const soluk = paralel && !u.toplandi && !u.eksik ? ' style="opacity:.5" title="Henüz toplanmadı"' : "";
  return `
    <tr class="${durumSinifi(u)}" data-uid="${u.id}"${soluk}>
      <td class="cell-code">${kacisEt(u.kod)}</td>
      <td>${kacisEt(u.ad)}${adaRozeti(u)}${u.katalogDisi ? ' <span class="badge badge-amber" style="font-size:10px;">Özel Talep</span>' : ""}</td>
      <td><input type="text" inputmode="decimal" class="cell-qty-input" data-rol="miktar" value="${etkinMiktar(u)}" ${kilitTopla ? "disabled" : ""} />${istenenRozeti(u)}</td>
      <td>${kacisEt(u.birim || "—")}</td>
      <td>${depoStokHucresi(u.kod)}</td>
      <td><span class="reyon-tag">${kacisEt(u.reyon || "—")}</span></td>
      <td>${kacisEt(u.aciklama || "—")}</td>
      <td class="cell-code">${kacisEt(u.barkod)}</td>
      <td><input type="checkbox" class="checkbox-lg" data-rol="toplandi" ${u.toplandi ? "checked" : ""} ${kilitTopla ? "disabled" : ""} /></td>
      <td><input type="checkbox" class="checkbox-lg" data-rol="eksik" ${u.eksik ? "checked" : ""} ${kilitTopla ? "disabled" : ""} /></td>
      <td class="u-text-soft" style="font-size:12px;">${kacisEt(u.toplayanKullanici || "—")}</td>
      <td><input class="input" data-rol="not" value="${kacisEt(u.kontrolNotu || "")}" placeholder="—" ${saltOkunur ? "disabled" : ""} style="min-width:120px;" /></td>
      <td><input type="checkbox" class="checkbox-lg cb-blue" data-rol="kontrol" ${u.kontrol ? "checked" : ""} ${kilitKontrol ? "disabled" : ""} /></td>
      <td class="u-text-soft" style="font-size:12px;">${kacisEt(u.kontrolEdenKullanici || "—")}</td>
    </tr>`;
}

function kartHtml(u, saltOkunur) {
  const paralel = paralelSuruyor(aktifSiparis);
  const kilitTopla = saltOkunur || paralel;                                   // toplama bilgisi toplayıcıda
  const kilitKontrol = saltOkunur || (paralel && !(u.toplandi && !u.eksik));  // henüz toplanmamış: kontrol edilemez
  const soluk = paralel && !u.toplandi && !u.eksik ? ' style="opacity:.5" title="Henüz toplanmadı"' : "";
  return `
    <div class="row-card ${durumSinifi(u)}" data-uid="${u.id}"${soluk}>
      <div class="row-card__top">
        <div>
          <div class="row-card__name">${kacisEt(u.ad)}${adaRozeti(u)}</div>
          <div class="row-card__code">${kacisEt(u.kod)} · ${kacisEt(u.barkod || "barkod yok")}</div>
        </div>
        <span class="reyon-tag">${kacisEt(u.reyon || "—")}</span>
      </div>
      <div class="row-card__grid">
        <div><div class="row-card__label">Miktar</div><input type="text" inputmode="decimal" class="cell-qty-input" data-rol="miktar" value="${etkinMiktar(u)}" ${kilitTopla ? "disabled" : ""} />${istenenRozeti(u)}</div>
        <div><div class="row-card__label">Birim</div>${kacisEt(u.birim || "—")}</div>
        <div><div class="row-card__label">Depo Stok</div>${depoStokHucresi(u.kod)}</div>
        <div><div class="row-card__label">Açıklama</div>${kacisEt(u.aciklama || "—")}</div>
      </div>
      <div class="field" style="margin-top:8px;">
        <label class="row-card__label">Not</label>
        <input class="input" data-rol="not" value="${kacisEt(u.kontrolNotu || "")}" placeholder="Varsa not ekleyin" ${saltOkunur ? "disabled" : ""} />
      </div>
      <div class="row-card__actions">
        <label class="row-card__action"><input type="checkbox" class="checkbox-lg" data-rol="toplandi" ${u.toplandi ? "checked" : ""} ${kilitTopla ? "disabled" : ""} /> Toplandı</label>
        <label class="row-card__action"><input type="checkbox" class="checkbox-lg" data-rol="eksik" ${u.eksik ? "checked" : ""} ${kilitTopla ? "disabled" : ""} /> Eksik</label>
        <label class="row-card__action"><input type="checkbox" class="checkbox-lg cb-blue" data-rol="kontrol" ${u.kontrol ? "checked" : ""} ${kilitKontrol ? "disabled" : ""} /> Kontrol Edildi</label>
      </div>
      <div class="u-text-soft" style="font-size:11.5px; margin-top:6px; display:flex; gap:12px; flex-wrap:wrap;">
        ${u.toplayanKullanici ? `<span>Toplayan: ${kacisEt(u.toplayanKullanici)}</span>` : ""}
        ${u.kontrolEdenKullanici ? `<span>Kontrol: ${kacisEt(u.kontrolEdenKullanici)}</span>` : ""}
      </div>
    </div>`;
}

function baglaSatirOlaylari(kapsayici, saltOkunur) {
  if (saltOkunur) return;
  kapsayici.querySelectorAll("[data-uid]").forEach((satir) => {
    const uid = satir.dataset.uid;

    const miktarInput = satir.querySelector('[data-rol="miktar"]');
    if (miktarInput) {
      miktarInput.addEventListener("input", debounce(() => {
        if (paralelSuruyor(aktifSiparis)) return;   // toplama sürerken miktar toplayıcıda
        const urun = urunlerCache.find((u) => u.id === uid);
        const yeniMiktar = ondalikOku(miktarInput.value);
        const gercekVar = urun && urun.gercekMiktar !== undefined && urun.gercekMiktar !== null;
        const patch = gercekVar ? { gercekMiktar: yeniMiktar } : { miktar: yeniMiktar };
        if (urun && !gercekVar && urun.miktar !== yeniMiktar && urun.toplayanKullanici) {
          patch.orijinalMiktar = urun.orijinalMiktar ?? urun.miktar;
          patch.miktarDuzeltildi = true;
          patch.miktarDuzeltenKullanici = mevcutKullanici.ad || mevcutKullanici.uid;
        }
        if (urun) { if (gercekVar) urun.gercekMiktar = yeniMiktar; else urun.miktar = yeniMiktar; }
        const sevkSonrasi = adminSevkDuzenler(aktifSiparis);
        if (sevkSonrasi) {
          patch.sevkSonrasiDegisti = true;
          patch.sevkSonrasiDegistiren = mevcutKullanici.ad || mevcutKullanici.uid;
        }
        // Önce ürün yazılsın (göz farkı sunucudaki önceki miktara göre bir kez), sonra Mikro fişi güncelleme isteği gitsin
        urunToplamaGuncelle(aktifSiparis.id, uid, patch)
          .then(() => { if (sevkSonrasi) sevkSonrasiIzYaz(); })
          .catch((e) => toast("Miktar kaydedilemedi: " + (e.message || e), "error"));
      }, 400));
    }
    const toplandiCb = satir.querySelector('[data-rol="toplandi"]');
    if (toplandiCb) {
      toplandiCb.addEventListener("change", async () => {
        if (paralelSuruyor(aktifSiparis)) { toplandiCb.checked = !toplandiCb.checked; return; }
        if (!toplandiCb.checked && !(await kaldirmaOnayi(toplandiCb, "Bu ürünün \"Toplandı\" işareti kaldırılacak."))) return;
        const urun = urunlerCache.find((u) => u.id === uid);
        const eskiEksikti = urun && urun.eksik;
        const patch = toplandiCb.checked ? { toplandi: true, eksik: false } : { toplandi: false };
        if (toplandiCb.checked) {
          patch.toplayanKullanici = mevcutKullanici.ad || mevcutKullanici.uid;
          if (eskiEksikti) {
            patch.duzeltildi = true;
            patch.duzeltenkKullanici = mevcutKullanici.ad || mevcutKullanici.uid;
          }
          // Göz düşümü urunToplamaGuncelle içinde: sunucuda toplanmamışsa düşer (iki kez düşmez)
          if (urun) { urun.toplandi = true; urun.eksik = false; }
        } else {
          patch.duzeltildi = false;
          if (urun) urun.toplandi = false;
        }
        urunToplamaGuncelle(aktifSiparis.id, uid, patch).catch((e) => toast("Kaydedilemedi: " + (e.message || e), "error"));
      });
    }
    const eksikCb = satir.querySelector('[data-rol="eksik"]');
    if (eksikCb) {
      eksikCb.addEventListener("change", async () => {
        if (paralelSuruyor(aktifSiparis)) { eksikCb.checked = !eksikCb.checked; return; }
        const once = urunlerCache.find((u) => u.id === uid);
        if (!eksikCb.checked && !(await kaldirmaOnayi(eksikCb, "Bu ürünün \"Eksik\" işareti kaldırılacak."))) return;
        if (eksikCb.checked && once?.toplandi && !(await kaldirmaOnayi(eksikCb, "Bu ürün \"Toplandı\" işaretli; eksiğe çevrilirse toplandı işareti kalkacak."))) return;
        const urun = urunlerCache.find((u) => u.id === uid);
        const eskiToplandiydi = urun && urun.toplandi;
        const patch = eksikCb.checked ? { eksik: true, toplandi: false } : { eksik: false };
        if (eksikCb.checked) {
          patch.toplayanKullanici = mevcutKullanici.ad || mevcutKullanici.uid;
          if (eskiToplandiydi) {
            // Toplayıcı "toplandı" demişti ama kontrolör "eksik" buldu — kontrolör tespiti
            patch.kontrolorEksikTespiti = true;
            patch.kontrolorEksikTespitiKullanici = mevcutKullanici.ad || mevcutKullanici.uid;
            // Ürün alınmamış: düşülen stok/göz geri eklenir (urunToplamaGuncelle)
          }
          if (urun) { urun.toplandi = false; urun.eksik = true; }
        } else {
          patch.kontrolorEksikTespiti = false;
        }
        urunToplamaGuncelle(aktifSiparis.id, uid, patch).catch((e) => toast("Kaydedilemedi: " + (e.message || e), "error"));
      });
    }
    const kontrolCb = satir.querySelector('[data-rol="kontrol"]');
    if (kontrolCb) {
      kontrolCb.addEventListener("change", async () => {
        if (!kontrolCb.checked && !(await kaldirmaOnayi(kontrolCb, "Bu ürünün \"Kontrol Edildi\" işareti kaldırılacak."))) return;
        const patch = { kontrol: kontrolCb.checked };
        if (kontrolCb.checked) patch.kontrolEdenKullanici = mevcutKullanici.ad || mevcutKullanici.uid;
        try {
          // Paralel kontrolde ürün sunucuda toplanmış değilse işaretlenmez
          await urunKontrolIsaretle(aktifSiparis.id, uid, patch, { toplanmisOlmali: paralelSuruyor(aktifSiparis) });
        } catch (e) {
          kontrolCb.checked = !kontrolCb.checked;
          toast(e.message || String(e), "error", 6000);
          return;
        }
        kontrolBasladiYaz();
      });
    }
    const notInput = satir.querySelector('[data-rol="not"]');
    if (notInput) {
      notInput.addEventListener("input", debounce(() => {
        urunGuncelle(aktifSiparis.id, uid, { kontrolNotu: notInput.value });
      }, 500));
    }
  });
}

/* Toplanmış ürünün miktarı değişince stok/göz farkını uygula.
   Önbellekteki ürünü hemen günceller ki art arda değişikliklerde fark iki kez sayılmasın. */
/* Eksikler sayfasında "Toplandı" denirken miktar değiştirilirse yeni miktar
   gercekMiktar alanına yazılır, miktar (istenen) olduğu gibi kalır.
   Ekranda, CSV'de ve Excel'de geçerli olan miktar budur. */
function etkinMiktar(u) {
  return u && u.gercekMiktar !== undefined && u.gercekMiktar !== null ? Number(u.gercekMiktar) || 0 : Number(u?.miktar) || 0;
}
function istenenRozeti(u) {
  if (!u || u.gercekMiktar === undefined || u.gercekMiktar === null || Number(u.gercekMiktar) === Number(u.miktar)) return "";
  return `<div class="u-text-soft" style="font-size:11px;margin-top:2px;" title="Eksikler sayfasında değiştirildi">istenen ${sayiBicimle(u.miktar)}</div>`;
}


/* ---------------- Barkod tarama ---------------- */
document.getElementById("barkodTaraBtn").addEventListener("click", barkodModalAc);
document.getElementById("tarayiciKapatBtn").addEventListener("click", barkodModalKapat);

async function barkodModalAc() {
  document.getElementById("tarayiciModal").classList.remove("u-hidden");
  tarayici = new BarkodTarayici("scannerView");
  try {
    await tarayici.baslat(barkodOkundu);
  } catch (err) {
    toast("Kamera başlatılamadı. Tarayıcı izinlerini kontrol edin.", "error");
    barkodModalKapat();
  }
}

function barkodModalKapat() {
  if (tarayici) tarayici.durdur();
  document.getElementById("tarayiciModal").classList.add("u-hidden");
}

function barkodOkundu(kod) {
  const urun = urunlerCache.find((u) => u.barkod && u.barkod === kod);
  if (!urun) {
    if (sonBulunamadiBarkod !== kod) {
      sonBulunamadiBarkod = kod;
      sesCal("hata");
      toast(`Barkod bulunamadı: ${kod}`, "error");
      setTimeout(() => { if (sonBulunamadiBarkod === kod) sonBulunamadiBarkod = null; }, 2500);
    }
    return;
  }
  sonBulunamadiBarkod = null;
  if (paralelSuruyor(aktifSiparis) && !(urun.toplandi && !urun.eksik)) {
    sesCal("hata");
    toast(`${urun.ad}: henüz toplanmadı, toplanınca kontrol edebilirsiniz.`, "info", 4000);
    return;
  }
  sesCal("basari");
  if (tarayici) tarayici.durdur();
  document.getElementById("tarayiciModal").classList.add("u-hidden");
  taramaSonucModalAc(urun);
}

function taramaSonucModalAc(urun) {
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>${kacisEt(urun.ad)}</h3>
        <p><span class="reyon-tag">${kacisEt(urun.reyon || "—")}</span> &nbsp; ${toplamaDurumRozeti(urun)}</p>
        <p class="u-text-soft" style="font-size:13px;">Depo Stok: ${depoStokHucresi(urun.kod)}</p>
        <div class="field">
          <label>Not (opsiyonel)</label>
          <input class="input" id="tsNot" value="${kacisEt(urun.kontrolNotu || "")}" placeholder="Uyuşmazlık varsa not girin" />
        </div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="kapat">Kapat</button>
          <button class="btn btn-blue" data-role="onayla">✓ Kontrol Edildi İşaretle</button>
        </div>
      </div>
    </div>`;
  const devamEt = () => { root.innerHTML = ""; barkodModalAcYenidenBaslat(); };
  root.querySelector('[data-role="kapat"]').onclick = devamEt;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") devamEt(); };
  root.querySelector('[data-role="onayla"]').onclick = async () => {
    const not = document.getElementById("tsNot").value.trim();
    try {
      await urunKontrolIsaretle(aktifSiparis.id, urun.id, { kontrol: true, kontrolNotu: not, kontrolEdenKullanici: mevcutKullanici.ad || mevcutKullanici.uid },
        { toplanmisOlmali: paralelSuruyor(aktifSiparis) });
    } catch (e) { toast(e.message || String(e), "error", 6000); devamEt(); return; }
    kontrolBasladiYaz();
    toast(`${urun.ad} kontrol edildi.`, "success");
    devamEt();
  };
}

async function barkodModalAcYenidenBaslat() {
  document.getElementById("tarayiciModal").classList.remove("u-hidden");
  tarayici = new BarkodTarayici("scannerView");
  try { await tarayici.baslat(barkodOkundu); } catch (e) { barkodModalKapat(); }
}

/* ---------------- Excel'e aktar ---------------- */
document.getElementById("excelIndirBtn").addEventListener("click", () => {
  const liste = siraliListe();
  const basliklar = ["Ürün Kodu", "Ürün Adı", "Miktar", "Birim", "Reyon", "Barkod", "Toplandı", "Eksik", "Kontrol", "Not"];
  const satirlar = liste.map((u) => [
    u.kod, u.ad, etkinMiktar(u), u.birim, u.reyon, u.barkod,
    u.toplandi ? "Evet" : "", u.eksik ? "Evet" : "", u.kontrol ? "Evet" : "", u.kontrolNotu || ""
  ]);
  const dosyaAdi = `${(aktifSiparis.ad || "siparis").replace(/[^\wçğıöşüÇĞİÖŞÜ\- ]/g, "_")}_kontrol_tamam.xlsx`;
  excelOlarakIndir(basliklar, satirlar, dosyaAdi);
});

/* ---------------- Kontrolü tamamla ---------------- */
document.getElementById("tamamlaBtn").addEventListener("click", async () => {
  const kontrolEdilmemis = urunlerCache.filter((u) => !u.kontrol && !u.eksik);
  if (kontrolEdilmemis.length > 0) {
    toast(`${kontrolEdilmemis.length} ürün henüz kontrol edilmedi.`, "error");
    return;
  }
  if (urunlerCache.length === 0) {
    toast("Bu siparişte hiç ürün yok.", "error");
    return;
  }
  const onay = await onayIste({
    baslik: "Kontrol Tamamlansın mı?",
    metin: "Sipariş 'Sevk Bekleyen' kısmına taşınacak. Orada sevke çevirene kadar eksik ürünler için işlem yapabilirsiniz.",
    onayMetni: "Tamamla"
  });
  if (!onay) return;
  await siparisGuncelle(aktifSiparis.id, {
    durum: "tamamlandi",
    kontrolBitis: new Date().toISOString(),
    kontrolTamamlayan: mevcutKullanici.ad || mevcutKullanici.uid
  });
  toast("Kontrol tamamlandı. Sipariş sevk bekleyene taşındı.", "success");
  geriDon();
});

/* ---------------- Kontrol ekranında manuel ürün ekleme ---------------- */
document.getElementById("urunEkleBtn").addEventListener("click", () => {
  const root = document.getElementById("modalRoot");
  const adOptions = katalogCache.map(u => `<option value="${kacisEt(u.ad)}">`).join("");
  const kodOptions = katalogCache.map(u => `<option value="${kacisEt(u.stokKodu || "")}">`).join("");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>Ürün Ekle</h3>
        <p>Toplama sırasında atlanmış bir ürünü buradan ekleyebilirsiniz.</p>
        <datalist id="keAdList">${adOptions}</datalist>
        <datalist id="keKodList">${kodOptions}</datalist>
        <div class="input-row">
          <div class="field"><label>Ürün Kodu</label><input class="input" id="keKod" list="keKodList" autocomplete="off" /></div>
          <div class="field"><label>Ürün Adı</label><input class="input" id="keAd" list="keAdList" autocomplete="off" /></div>
          <div class="field"><label>Miktar</label><input class="input" type="text" inputmode="decimal" id="keMiktar" /></div>
          <div class="field"><label>Birim</label><input class="input" id="keBirim" placeholder="KG, Adet…" /></div>
          <div class="field"><label>Reyon</label><input class="input" id="keReyon" /></div>
          <div class="field"><label>Barkod</label><input class="input" id="keBarkod" /></div>
          <div class="field"><label>Açıklama</label><input class="input" id="keAciklama" /></div>
        </div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="onay">Ekle</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };

  // Autocomplete: ad → kod, kod → ad
  const keAd = root.querySelector("#keAd");
  const keKod = root.querySelector("#keKod");
  const keBirim = root.querySelector("#keBirim");
  const keReyon = root.querySelector("#keReyon");
  const keBarkod = root.querySelector("#keBarkod");
  function katalogDoldur(u) {
    if (!u) return;
    if (!keKod.value) keKod.value = u.stokKodu || "";
    if (!keAd.value) keAd.value = u.ad || "";
    if (!keBirim.value) keBirim.value = u.birim || "";
    if (!keReyon.value) keReyon.value = u.reyon || "";
    if (!keBarkod.value) keBarkod.value = u.barkod || "";
  }
  keAd.addEventListener("change", () => katalogDoldur(katalogCache.find(u => u.ad === keAd.value)));
  keKod.addEventListener("change", () => katalogDoldur(katalogCache.find(u => u.stokKodu === keKod.value)));

  root.querySelector('[data-role="onay"]').onclick = async () => {
    const kod = keKod.value.trim();
    const ad = keAd.value.trim();
    if (!kod && !ad) { toast("Ürün kodu veya adı girin.", "error"); return; }
    try {
      const miktar = ondalikOku(document.getElementById("keMiktar").value);
      const sevkSonrasi = adminSevkDuzenler(aktifSiparis);
      if (sevkSonrasi && !(miktar > 0)) { toast("Miktar girin.", "error"); return; }
      const yeni = {
        kod, ad, miktar,
        birim: keBirim.value.trim(),
        reyon: keReyon.value.trim(),
        barkod: keBarkod.value.trim(),
        aciklama: document.getElementById("keAciklama").value.trim()
      };
      if (sevkSonrasi) {
        // Sevkiyata eklenen ürün: araçta gidiyor sayılır (toplandı + kontrol edildi), gözden düşer
        Object.assign(yeni, {
          toplandi: true, kontrol: true, sevkSonrasiEklendi: true,
          toplayanKullanici: mevcutKullanici.ad || mevcutKullanici.uid,
          sevkSonrasiDegistiren: mevcutKullanici.ad || mevcutKullanici.uid
        });
      }
      await urunEkle(aktifSiparis.id, yeni);
      if (sevkSonrasi) {
        if (kod) stokDusur(kod, miktar, yeni);
        sevkSonrasiIzYaz();
      }
      kapat();
      toast("Ürün eklendi.", "success");
    } catch (err) {
      console.error(err);
      toast("Ürün eklenirken hata oluştu: " + (err.message || err), "error");
    }
  };
});

/* ---------------- Sevke çevir (palet sayısı sorar) ---------------- */
document.getElementById("sevkeCevirBtn").addEventListener("click", async () => {
  // Sürücüleri yükle
  let surucular = [];
  try { surucular = await suruculeriGetir(); } catch (e) { console.error(e); }

  const surucuOptions = surucular.length
    ? surucular.map((s) => `<option value="${s.uid}" data-plaka="${kacisEt(s.plaka || "")}" data-ad="${kacisEt(s.ad || "")}">${kacisEt(s.ad)}${s.plaka ? " — " + s.plaka : ""}</option>`).join("")
    : `<option value="">— Sürücü yok, önce admin'den ekleyin —</option>`;

  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>🚚 Sevke Çevir</h3>
        <p>Sipariş sevk edildi olarak işaretlenecek ve artık düzenlenemeyecek.</p>
        <div class="field">
          <label>Palet Sayısı</label>
          <input class="input" type="number" id="scPalet" placeholder="Örn. 4" min="0" />
        </div>
        <div class="field">
          <label>Teslimat Sırası</label>
          <input class="input" type="number" id="scSira" placeholder="1, 2, 3… (bu araçtaki kaçıncı durak)" min="1" />
        </div>
        <div class="field">
          <label>Sürücü</label>
          <select class="select" id="scSurucu">
            <option value="">— Sürücü seç (isteğe bağlı) —</option>
            ${surucuOptions}
          </select>
        </div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="onayla">Sevke Çevir</button>
        </div>
      </div>
    </div>`;

  // Paletçi paletlemeyi bitirdiyse palet sayısı oradan gelir (değiştirilebilir)
  let paletleme = null;
  try {
    const ps = await _getDoc(_doc(_db, "paletlemeler", aktifSiparis.id));
    if (ps.exists() && (ps.data().durum === "bitti" || ps.data().tamamlandi)) paletleme = ps.data();
  } catch (e) { console.warn("paletleme okunamadı", e.message); }
  if (paletleme) {
    const inp = document.getElementById("scPalet");
    if (inp && !inp.value) inp.value = Number(paletleme.toplamPalet) || "";
    inp?.insertAdjacentHTML("afterend", `<div class="u-text-soft" style="font-size:12px;margin-top:4px;">Paletçi: ${Number(paletleme.toplamPalet) || 0} palet` +
      (paletleme.darPalet != null ? ` (${paletleme.darPalet} dar, ${paletleme.genisPalet || 0} geniş)` : "") + `${paletleme.paletci ? " · " + kacisEt(paletleme.paletci) : ""}</div>`);
  } else {
    document.getElementById("scPalet")?.insertAdjacentHTML("afterend", '<div class="u-text-soft" style="font-size:12px;margin-top:4px;color:#d97706;">⚠ Paletçi bu siparişin paletlemesini henüz bitirmedi.</div>');
  }

  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => {
    if (e.target.dataset.role === "backdrop") kapat();
  };
  root.querySelector('[data-role="onayla"]').onclick = async () => {
    const palet = ondalikOku(document.getElementById("scPalet").value) || 0;
    const teslimatSirasi = parseInt(document.getElementById("scSira").value) || 0;
    const surucuSec = document.getElementById("scSurucu");
    const surucuUid = surucuSec.value;
    const surucuOpt = surucuSec.options[surucuSec.selectedIndex];
    const surucuAd = surucuOpt?.dataset?.ad || "";
    const plaka = surucuOpt?.dataset?.plaka || "";

    // Şubenin adres/koordinatlarını kullanıcı verisinden al
    let adres = "", telefon = "", lat = null, lng = null;
    if (aktifSiparis.subeId) {
      try {
        const { db } = await import("./firebase.js");
        const { getDoc, doc: fsDoc } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
        const snap = await getDoc(fsDoc(db, "kullanicilar", aktifSiparis.subeId));
        if (snap.exists()) {
          const d = snap.data();
          adres = d.adres || ""; telefon = d.telefon || "";
          lat = d.lat || null; lng = d.lng || null;
        }
      } catch (e) { console.warn("Şube verisi alınamadı:", e); }
    }

    await siparisGuncelle(aktifSiparis.id, {
      durum: "sevk_edildi",
      paletSayisi: palet,
      ...(paletleme && paletleme.darPalet != null ? { darPalet: Number(paletleme.darPalet) || 0, genisPalet: Number(paletleme.genisPalet) || 0 } : {}),
      teslimatSirasi: teslimatSirasi || 0,
      sevkTarihi: serverTimestamp(),
      sevkEden: mevcutKullanici ? (mevcutKullanici.ad || mevcutKullanici.uid) : "",
      ...(surucuUid ? { surucuUid, surucuAd, plaka } : {}),
      ...(adres ? { adres } : {}),
      ...(telefon ? { telefon } : {}),
      ...(lat ? { lat, lng } : {})
    });
    kapat();
    toast("Sipariş sevk edildi olarak işaretlendi.", "success");
    geriDon();
  };
});

/* ---------------- Sisteme aktar: Mikro'ya otomatik ----------------
   Normal tık : sipariş Mikro'ya Depolar Arası Satış Fişi olarak yazılır (sunucu yapar).
   Shift + tık: eski yöntem, CSV iner ve sipariş "aktarıldı" işaretlenir. */
function aktarilacakUrunler() {
  return urunlerCache
    .filter((u) => u.toplandi && !u.eksik && u.kod)
    .slice()
    .sort((a, b) => String(a.kod).localeCompare(String(b.kod)));
}

function sistemeAktarCsvIndir(toplananlar) {
  // Türkçe Excel: ; ayraç, virgüllü ondalık, ="0001" ile baştaki sıfırlar korunur.
  const satirlar = toplananlar.map((u) => `="${u.kod}";${String(etkinMiktar(u)).replace(".", ",")}`);
  const blob = new Blob(["\uFEFF" + satirlar.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const paletEki = aktifSiparis.paletSayisi ? `_${aktifSiparis.paletSayisi}Palet` : "";
  a.download = `${(aktifSiparis.ad || "siparis").replace(/[^\wçğıöşüÇĞİÖŞÜ\- ]/g, "_")}${paletEki}_sisteme_aktar.csv`;
  a.click();
}

function sevkEdildiListesineDon() {
  document.querySelectorAll("[data-sekme]").forEach((b) => b.classList.remove("is-active"));
  document.querySelector('[data-sekme="sevkedildi"]').classList.add("is-active");
  sekmeYukle("sevkedildi");
  geriDon();
}

document.getElementById("sistemeAktarBtn").addEventListener("click", async (e) => {
  if (!aktifSiparis) return;
  const siparis = aktifSiparis;
  const mikroDurum = MIKRO_OTOMATIK_AKTARIM ? (siparis.mikroAktarim && siparis.mikroAktarim.durum) : "";

  if (siparis.sistemeAktarildi) {
    const evrak = siparis.mikroAktarim && siparis.mikroAktarim.evrak;
    toast(`Bu sipariş zaten aktarılmış${evrak ? " (Mikro evrak " + evrak + ")" : ""}.`, "error");
    return;
  }
  if (mikroDurum === "bekliyor" || mikroDurum === "isleniyor" || bekleyenMikroAktarimlari.has(siparis.id)) {
    toast("Bu sipariş şu an Mikro'ya yazılıyor, bekleyin.", "error");
    return;
  }

  const toplananlar = aktarilacakUrunler();
  if (toplananlar.length === 0) {
    toast("Aktarılacak toplanmış ürün bulunamadı.", "error");
    return;
  }
  const kodlar = toplananlar.map((u) => u.kod);

  /* --- Otomatik aktarılabilir mi? Franchise şube: hayır (CSV, satış faturası).
         Fabrika siparişi: evet — depolar arası nakliye 99 -> 100 -> fabrika deposu (102). --- */
  let csvSebebi = "";
  if (MIKRO_OTOMATIK_AKTARIM && !e.shiftKey) {
    if (siparis.kaynak === "fabrika") { /* otomatik */ }
    else if (siparis.subeId) {
      try {
        const { db } = await import("./firebase.js");
        const { getDoc, doc: fsDoc } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
        const k = await getDoc(fsDoc(db, "kullanicilar", siparis.subeId));
        if (k.exists() && k.data().franchisee) csvSebebi = "Franchise şube";
      } catch (err) { console.warn("Şube bilgisi okunamadı:", err); }
    }
  }

  /* --- CSV yöntemi: otomatik kapalıyken, Shift + tıkta, franchise ve fabrikada --- */
  if (!MIKRO_OTOMATIK_AKTARIM || e.shiftKey || csvSebebi) {
    sistemeAktarCsvIndir(toplananlar);
    await siparisGuncelle(siparis.id, {
      sistemeAktarildi: true,
      sistemeAktarTarihi: serverTimestamp(),
      mikroAktarim: { durum: "csv", istekTarihi: serverTimestamp() }
    });
    await stokGozaltiSifirla(kodlar);
    toast(csvSebebi
      ? `${csvSebebi}: CSV indirildi, Mikro'ya elle aktarın (satış faturası). Sipariş 'Sisteme Aktarıldı' işaretlendi.`
      : "CSV dosyası indirildi ve sipariş 'Sisteme Aktarıldı' işaretlendi.", "success", csvSebebi ? 7000 : 4000);
    sevkEdildiListesineDon();
    return;
  }

  /* --- Normal: Mikro'ya otomatik --- */
  const onay = await onayIste({
    baslik: "Mikro'ya Aktar",
    metin: `${toplananlar.length} ürün Mikro'ya depolar arası NAKLİYE fişi olarak yazılacak (eksikler hariç). Mal yolda görünür, ${siparis.kaynak === "fabrika" ? "fabrika (depo 102)" : "şube"} "Teslim Aldım" deyince Mikro'da onaylanır. Devam edilsin mi?`,
    onayMetni: "Mikro'ya Aktar"
  });
  if (!onay) return;

  try {
    await siparisGuncelle(siparis.id, {
      mikroAktarim: {
        durum: "bekliyor",
        istekTarihi: serverTimestamp(),
        isteyen: mevcutKullanici ? (mevcutKullanici.ad || mevcutKullanici.uid) : "",
        satirSayisi: toplananlar.length
      }
    });
  } catch (err) {
    toast("Aktarım isteği kaydedilemedi: " + (err.message || err), "error");
    return;
  }

  const ad = siparis.ad || "Sipariş";
  bekleyenMikroAktarimlari.set(siparis.id, {
    ad,
    kodlar,
    zamanAsimi: setTimeout(() => {
      if (!bekleyenMikroAktarimlari.has(siparis.id)) return;
      bekleyenMikroAktarimlari.delete(siparis.id);
      toast(
        `${ad}: sunucudan 2 dakikadır yanıt yok, API kapalı olabilir. İstek sırada; API açılınca aktarılır.`,
        "error",
        12000
      );
    }, 120000)
  });

  toast(`⏳ ${ad} Mikro'ya gönderildi. Sonuç birkaç saniye içinde burada görünecek.`, "info", 5000);
  sevkEdildiListesineDon();
});

/* ---------------- Barkod tabancası ---------------- */
document.getElementById("barkodTabancaInput").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const kod = e.target.value.trim();
  e.target.value = "";
  if (!kod || !aktifSiparis) return;
  barkodOkundu(kod);
});