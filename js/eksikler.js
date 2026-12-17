// ============================================================================
// EKSİK ÜRÜN TAKİBİ
// ----------------------------------------------------------------------------
// Kontrolden geçmiş (kontrol_ediliyor / tamamlandi) siparişlerdeki "eksik"
// işaretli ürünleri toplar, ürün koduna göre gruplar ve canlı Mikro stok
// verisiyle karşılaştırır. Stok gelmiş ürünler üstte ve yeşil rozetle çıkar.
// ============================================================================
import { auth, signOut, sayfaKorumasi } from "./firebase.js";
import { tumSiparisleriGetir, urunleriniGetir, urunGuncelle, urunEkle, urunSil, rafKalemHaritasiGetir, katalogDinle, stokDusur, urunToplamaGuncelle } from "./veri.js?v=20261217b";
import { stoklariDinle, stokBildirimGoruldu } from "./stok.js";
import { arayuzHazirla, toast, onayIste, girdiIste, kacisEt, sayiBicimle, ondalikOku, yukleniyorGoster, yukleniyorKapat } from "./utils.js";

arayuzHazirla();

let mevcutKullanici = null;
let katalogCache = [];
let stokMap = new Map();
let gruplar = []; // son yüklenen eksik ürün grupları
let mevcutSiparisler = []; // "ürün ekle" açılır listesi için
let rafHaritasi = null;     // stok kodu/ad -> raflardaki kalemler (sayfa yüklenirken bir kez okunur)

sayfaKorumasi(["toplayici", "kontrolor"], (kullanici) => {
  katalogDinle((liste) => { katalogCache = liste.filter(u => u.aktif !== false); });
  mevcutKullanici = kullanici;
  document.getElementById("kullaniciAdi").textContent = kullanici.ad || kullanici.uid;
  document.getElementById("rolEtiketi").textContent = kullanici.rol;
  const nav = document.getElementById("topNav");
  if (kullanici.rol === "admin") {
    nav.insertAdjacentHTML("afterbegin",
      `<a class="topbar__link" href="toplama.html">📦 Toplama</a><a class="topbar__link" href="kontrol.html">✅ Kontrol</a><a class="topbar__link" href="admin.html">👥 Yönetim</a><a class="topbar__link" href="performans.html">📊 Performans</a>`);
  } else if (kullanici.rol === "toplayici") {
    nav.insertAdjacentHTML("afterbegin", `<a class="topbar__link" href="toplama.html">📦 Toplama</a>`);
  } else if (kullanici.rol === "kontrolor") {
    nav.insertAdjacentHTML("afterbegin", `<a class="topbar__link" href="kontrol.html">✅ Kontrol</a>`);
  }
  yukle();
});

document.getElementById("cikisBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "index.html";
});

stoklariDinle((map) => {
  stokMap = map;
  render(); // stok değiştiğinde aynı listeyi yeni stok bilgisiyle yeniden çiz
  yeniStoklariGoster();
});

document.getElementById("yenileBtn").addEventListener("click", yukle);
document.getElementById("eksikAraInput")?.addEventListener("input", render);
document.getElementById("eksikDurumFiltre")?.addEventListener("change", render);

document.getElementById("urunEkleBtn").addEventListener("click", () => eksikUrunEkleModalAc());

function yeniStoklariGoster() {
  const bolum = document.getElementById("yeniStokBolumu");
  const liste = document.getElementById("yeniStokListesi");
  const kayitlar = Array.from(stokMap.values()).filter((s) => s.durumDegisimi);

  if (kayitlar.length === 0) {
    bolum.classList.add("u-hidden");
    liste.innerHTML = "";
    return;
  }
  bolum.classList.remove("u-hidden");

  liste.innerHTML = kayitlar.map((s) => {
    const etiket = s.durumDegisimi === "yeni" ? '<span class="badge badge-blue">🆕 Yeni Ürün</span>' : '<span class="badge badge-green">📦 Stoğa Geldi</span>';
    return `
      <div class="card order-card" data-kod="${kacisEt(s.kod)}">
        <div class="order-card__main">
          <div class="order-card__name">${kacisEt(s.ad || s.kod)} <span class="cell-code">(${kacisEt(s.kod)})</span></div>
          <div class="order-card__meta">
            ${etiket}
            <span>${sayiBicimle(s.miktar || 0)} ${kacisEt(s.birim || "")}</span>
          </div>
        </div>
        <div class="order-card__actions">
          <button class="btn btn-ghost btn-sm" data-gordum="${kacisEt(s.kod)}">Gördüm</button>
          <button class="btn btn-primary btn-sm" data-ekle="${kacisEt(s.kod)}">+ Ekle</button>
        </div>
      </div>`;
  }).join("");

  liste.querySelectorAll("[data-gordum]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await stokBildirimGoruldu(btn.dataset.gordum);
      } catch (err) {
        console.error(err);
        toast("İşaretlenirken hata oluştu.", "error");
      }
    });
  });

  liste.querySelectorAll("[data-ekle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const s = stokMap.get(btn.dataset.ekle);
      if (!s) return;
      eksikUrunEkleModalAc(
        { kod: s.kod, ad: s.ad, birim: s.birim, miktar: s.miktar },
        () => stokBildirimGoruldu(s.kod)
      );
    });
  });
}

function eksikUrunEkleModalAc(onDoldur, basariCallback) {
  if (mevcutSiparisler.length === 0) {
    toast("Önce listeyi yükleyin / uygun sipariş bulunamadı.", "error");
    return;
  }
  const on = onDoldur || {};
  const root = document.getElementById("modalRoot");
  const siparisOptions = mevcutSiparisler.map((s) => `<option value="${s.id}">${kacisEt(s.ad)}</option>`).join("");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>Eksik Ürün Ekle</h3>
        <p>Toplama/kontrolde hiç listeye girmemiş bir ürünü, hangi siparişe ait olduğunu seçip eksik olarak ekleyin.</p>
        <div class="field">
          <label>Sipariş</label>
          <select class="select" id="eeSiparis">${siparisOptions}</select>
        </div>
        <div class="input-row">
          <datalist id="eeKodList">${katalogCache.map(u => `<option value="${kacisEt(u.stokKodu || "")}">`).join("")}</datalist>
          <datalist id="eeAdList">${katalogCache.map(u => `<option value="${kacisEt(u.ad)}">`).join("")}</datalist>
          <div class="field"><label>Ürün Kodu</label><input class="input" id="eeKod" value="${kacisEt(on.kod || "")}" list="eeKodList" autocomplete="off" /></div>
          <div class="field"><label>Ürün Adı</label><input class="input" id="eeAd" value="${kacisEt(on.ad || "")}" list="eeAdList" autocomplete="off" /></div>
          <div class="field"><label>Miktar</label><input class="input" type="text" inputmode="decimal" id="eeMiktar" value="${on.miktar || ""}" /></div>
          <div class="field"><label>Birim</label><input class="input" id="eeBirim" placeholder="KG, Adet…" value="${kacisEt(on.birim || "")}" /></div>
          <div class="field"><label>Reyon</label><input class="input" id="eeReyon" /></div>
          <div class="field"><label>Barkod</label><input class="input" id="eeBarkod" /></div>
          <div class="field"><label>Açıklama</label><input class="input" id="eeAciklama" /></div>
        </div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="onay">Eksik Olarak Ekle</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;

  // Katalog autocomplete
  const eeKodEl = root.querySelector("#eeKod");
  const eeAdEl = root.querySelector("#eeAd");
  const eeBirimEl = root.querySelector("#eeBirim");
  const eeReyonEl = root.querySelector("#eeReyon");
  const eeBarkodEl = root.querySelector("#eeBarkod");
  function katalogDoldur(u) {
    if (!u) return;
    if (eeKodEl && !eeKodEl.value) eeKodEl.value = u.stokKodu || "";
    if (eeAdEl && !eeAdEl.value) eeAdEl.value = u.ad || "";
    if (eeBirimEl && u.birim) eeBirimEl.value = u.birim;
    if (eeReyonEl && u.reyon) eeReyonEl.value = u.reyon;
    if (eeBarkodEl && u.barkod) eeBarkodEl.value = u.barkod;
  }
  eeAdEl?.addEventListener("change", () => {
    const u = katalogCache.find(u => u.ad === eeAdEl.value);
    if (u) {
      if (!eeKodEl.value) eeKodEl.value = u.stokKodu || "";
      if (eeBirimEl && u.birim) eeBirimEl.value = u.birim;
      if (eeReyonEl && u.reyon) eeReyonEl.value = u.reyon;
      if (eeBarkodEl && u.barkod) eeBarkodEl.value = u.barkod;
    }
  });
  eeKodEl?.addEventListener("change", () => {
    const u = katalogCache.find(u => u.stokKodu === eeKodEl.value);
    if (u && eeAdEl) eeAdEl.value = u.ad || "";
    katalogDoldur(u);
  });
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="onay"]').onclick = async () => {
    const siparisId = document.getElementById("eeSiparis").value;
    const kod = document.getElementById("eeKod").value.trim();
    const ad = document.getElementById("eeAd").value.trim();
    if (!kod && !ad) { toast("Ürün kodu veya adı girin.", "error"); return; }
    try {
      await urunEkle(siparisId, {
        kod, ad,
        miktar: ondalikOku(document.getElementById("eeMiktar").value),
        birim: document.getElementById("eeBirim").value.trim(),
        reyon: document.getElementById("eeReyon").value.trim(),
        barkod: root.querySelector("#eeBarkod")?.value.trim() || "",
        aciklama: document.getElementById("eeAciklama").value.trim(),
        eksik: true,
        toplayanKullanici: mevcutKullanici.ad || mevcutKullanici.uid
      });
      kapat();
      toast("Ürün eksik olarak eklendi.", "success");
      if (basariCallback) await basariCallback();
      yukle();
    } catch (err) {
      console.error(err);
      toast("Eklenirken hata oluştu.", "error");
    }
  };
}

async function yukle() {
  document.getElementById("eksikListesi").innerHTML = "";
  document.getElementById("bosDurum").classList.add("u-hidden");
  document.getElementById("yukleniyorDurum").classList.remove("u-hidden");
  document.getElementById("ozetAlani").textContent = "";

  try {
    const tumSiparisler = await tumSiparisleriGetir();
    const sinirTarihi = Date.now() - 60 * 24 * 60 * 60 * 1000; // son 60 gün (kota tasarrufu)
    const ilgiliSiparisler = tumSiparisler.filter((s) =>
      // Teslim sonrası "tekrar kontrol" için şubeye gönderilenler eksiklere düşmez (şube yeniden sayıyor)
      (s.durum === "kontrol_ediliyor" || s.durum === "tamamlandi") &&
      (!s.olusturulmaTarihi || s.olusturulmaTarihi.toMillis() >= sinirTarihi)
    );
    mevcutSiparisler = ilgiliSiparisler;

    const eksikKayitlari = [];
    const urunListeleri = await Promise.all(ilgiliSiparisler.map((s) => urunleriniGetir(s.id)));
    urunListeleri.forEach((urunler, i) => {
      const s = ilgiliSiparisler[i];
      const tekrarKontrol = s.merkezdegerlendirmesi === "tekrar_kontrol";
      urunler.filter((u) => u.eksik).forEach((u) => {
        eksikKayitlari.push({
          siparisId: s.id, siparisAdi: s.ad,
          urunId: u.id, kod: u.kod, ad: u.ad, birim: u.birim, miktar: u.miktar,
          reyon: u.reyon || "", ozelReyon: u.ozelReyon || "", ada: adaMi(u),
          tekrarKontrol
        });
      });
    });

    gruplar = grupla(eksikKayitlari);
    try { rafHaritasi = await rafKalemHaritasiGetir(); }
    catch (e) { console.warn("Raf bilgisi okunamadı:", e); rafHaritasi = new Map(); }
    document.getElementById("yukleniyorDurum").classList.add("u-hidden");
    render();
  } catch (err) {
    document.getElementById("yukleniyorDurum").classList.add("u-hidden");
    console.error(err);
    toast("Eksik ürünler yüklenirken hata oluştu.", "error");
  }
}

function grupla(eksikKayitlari) {
  const map = new Map();
  eksikKayitlari.forEach((e) => {
    // ADA reyonu eksikleri ayrı grup: ADA'nın kendi gözünden toplanır
    const anahtar = (e.kod || e.ad) + (e.ada ? "@" + e.ada : "");
    if (!map.has(anahtar)) map.set(anahtar, { kod: e.kod, ad: e.ad, birim: e.birim, ada: e.ada, toplamMiktar: 0, kayitlar: [] });
    const grup = map.get(anahtar);
    grup.toplamMiktar += Number(e.miktar) || 0;
    grup.kayitlar.push(e);
  });
  return Array.from(map.values());
}

function stokDurumu(grup) {
  const stok = grup.kod ? stokMap.get(grup.kod) : null;
  const mevcut = stok ? Number(stok.miktar) || 0 : null;
  if (mevcut === null) return { etiket: "Stok verisi yok", sinif: "badge-gray", mevcut: null };
  if (mevcut <= 0) return { etiket: "⏳ Stok Yok", sinif: "badge-gray", mevcut };
  if (mevcut >= grup.toplamMiktar) return { etiket: "✅ Stok Geldi (Tam)", sinif: "badge-green", mevcut };
  return { etiket: "🟡 Kısmi Stok", sinif: "badge-amber", mevcut };
}

function render() {
  const kapsayici = document.getElementById("eksikListesi");
  const bos = document.getElementById("bosDurum");
  const ara = (document.getElementById("eksikAraInput")?.value || "").toLowerCase().trim();
  const durumFiltre = document.getElementById("eksikDurumFiltre")?.value || "";

  if (gruplar.length === 0) {
    kapsayici.innerHTML = "";
    bos.classList.remove("u-hidden");
    document.getElementById("ozetAlani").textContent = "";
    return;
  }
  bos.classList.add("u-hidden");

  // Stok gelenler üstte
  const siraliGruplar = [...gruplar].sort((a, b) => {
    const da = stokDurumu(a), db = stokDurumu(b);
    const oncelik = (d) => (d.sinif === "badge-green" ? 0 : d.sinif === "badge-amber" ? 1 : 2);
    return oncelik(da) - oncelik(db);
  }).filter(g => {
    if (ara && !(g.ad || "").toLowerCase().includes(ara) && !(g.kod || "").toLowerCase().includes(ara)) return false;
    if (durumFiltre === "stokta" && stokDurumu(g).sinif !== "badge-green") return false;
    if (durumFiltre === "yok" && stokDurumu(g).sinif === "badge-green") return false;
    return true;
  });

  const stokGelenSayisi = siraliGruplar.filter((g) => stokDurumu(g).sinif === "badge-green").length;
  document.getElementById("ozetAlani").textContent =
    `${gruplar.length} farklı üründe eksik var. ${stokGelenSayisi} üründe stok geldi.`;

  kapsayici.innerHTML = siraliGruplar.map((grup, idx) => {
    const durum = stokDurumu(grup);
    return `
      <div class="card order-card" data-idx="${idx}">
        <div class="order-card__main">
          <div class="order-card__name">${kacisEt(grup.ad)}${adaRozeti(grup.ada)} <span class="cell-code">(${kacisEt(grup.kod)})</span></div>
          <div class="order-card__meta">
            <span class="badge ${durum.sinif}">${durum.etiket}</span>
            <span>Eksik: ${sayiBicimle(grup.toplamMiktar)} ${kacisEt(grup.birim || "")}</span>
            ${durum.mevcut !== null ? `<span>Depo Stok: ${sayiBicimle(durum.mevcut)} ${kacisEt(grup.birim || "")}</span>` : ""}
            <span>${grup.kayitlar.length} siparişte</span>
          </div>
          <div id="raf-bilgi-${idx}" style="margin-top:5px;font-size:12px;color:var(--color-ink-soft);">
            <span style="opacity:.5;">🔍 Raf kontrol ediliyor…</span>
          </div>
        </div>
        <div class="order-card__actions">
          <button class="btn btn-ghost btn-sm" data-detay="${idx}">Siparişleri Gör</button>
        </div>
      </div>`;
  }).join("");

  kapsayici.querySelectorAll("[data-detay]").forEach((btn) => {
    btn.addEventListener("click", () => detayModalAc(siraliGruplar[Number(btn.dataset.detay)]));
  });

  // Raf bilgileri: sayfa yüklenirken bir kez okunan haritadan (ek okuma yok)
  siraliGruplar.forEach((grup, idx) => {
    const rafSonuclari = rafHaritasi
      ? (rafHaritasi.get("kod:" + String(grup.kod || "").trim()) || rafHaritasi.get("ad:" + String(grup.ad || "").trim().toLocaleLowerCase("tr")) || [])
      : null;
    {
      const div = document.getElementById(`raf-bilgi-${idx}`);
      if (!div || rafSonuclari === null) return;
      if (!rafSonuclari.length) {
        div.innerHTML = '<span style="opacity:.4;">Rafta kayıt yok</span>';
        return;
      }
      const ilk = rafSonuclari[0];
      const sktUyari = ilk.skt ? ` · SKT: <strong>${ilk.skt}</strong>` : "";
      const girisUyari = ilk.girisTarihi ? ` · Giriş: ${ilk.girisTarihi}` : "";
      const ekRaf = rafSonuclari.length > 1 ? ` <span style="opacity:.6;">(+${rafSonuclari.length - 1} daha)</span>` : "";
      div.innerHTML = `🗄 <strong style="color:#10B981;">${kacisEt(ilk.rafAdi)}</strong>` +
        (ilk.kat ? ` Kat ${ilk.kat}/Böl.${ilk.bolme}` : "") +
        ` · ${sayiBicimle(ilk.miktar)} ${kacisEt(ilk.birim || "")}` +
        sktUyari + girisUyari + ekRaf;
    }
  });
}

function detayModalAc(grup) {
  const root = document.getElementById("modalRoot");
  const satirHtml = (k) => `
    <div class="row-card" style="margin-bottom:8px;">
      <div class="row-card__top">
        <div>
          <div class="row-card__name">${kacisEt(k.siparisAdi)}</div>
          <div class="row-card__code">Eksik: ${sayiBicimle(k.miktar)} ${kacisEt(k.birim || "")}${k.tekrarKontrol ? ' &nbsp; <span class="badge badge-red">🔄 Teslim Uyuşmazlığı</span>' : ""}</div>
        </div>
        <div class="u-flex">
          <button class="btn btn-green btn-sm" data-topla="${k.siparisId}|${k.urunId}">✓ Toplandı Yap</button>
          <button class="btn btn-danger btn-sm" data-sil="${k.siparisId}|${k.urunId}">Sil</button>
        </div>
      </div>
    </div>`;

  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal" style="max-width:480px;">
        <h3>${kacisEt(grup.ad)}${adaRozeti(grup.ada)}</h3>
        <p>Bu ürünün eksik kaldığı siparişler:${grup.ada ? ` <b>${kacisEt(grup.ada)} reyonundan toplanır; "Toplandı" deyince ${kacisEt(grup.ada)} gözünden düşer.</b>` : ""}</p>
        <div>${grup.kayitlar.map(satirHtml).join("")}</div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="kapat">Kapat</button>
        </div>
      </div>
    </div>`;

  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="kapat"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };

  root.querySelectorAll("[data-topla]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const [siparisId, urunId] = btn.dataset.topla.split("|");
      const kayit = grup.kayitlar.find(k => k.siparisId === siparisId && k.urunId === urunId);
      const orijinalMiktar = kayit?.miktar || 0;

      const miktarRoot = document.getElementById("modalRoot");
      miktarRoot.innerHTML = `
        <div class="modal-backdrop" data-role="backdrop2">
          <div class="modal" style="max-width:360px;">
            <h3>✅ Toplandı İşaretle</h3>
            <p style="font-size:13px;">Siparişte istenen: <strong>${sayiBicimle(orijinalMiktar)} ${kacisEt(kayit?.birim || "")}</strong></p>
            <div class="field">
              <label>Toplanan Miktar</label>
              <input class="input" type="text" inputmode="decimal" id="toplamaMiktarInput" value="${orijinalMiktar}" style="font-size:16px;" />
            </div>
            <div class="modal__actions">
              <button class="btn btn-ghost" id="toplamIptal">Vazgeç</button>
              <button class="btn btn-green" id="toplamOnayla">✅ Toplandı</button>
            </div>
          </div>
        </div>`;
      document.getElementById("toplamIptal").onclick = () => { miktarRoot.innerHTML = ""; };
      document.getElementById("toplamOnayla").onclick = async () => {
        const yeniMiktar = ondalikOku(document.getElementById("toplamaMiktarInput").value);
        yukleniyorGoster("İşaretleniyor…");
        try {
          // Gözaltı ve toplama gözü toplanan miktar kadar düşer; ürün bu arada başka ekrandan
          // toplanmış işaretlendiyse sadece fark uygulanır (iki kez düşmez)
          await urunToplamaGuncelle(siparisId, urunId, {
            toplandi: true, eksik: false,
            ...(yeniMiktar !== orijinalMiktar ? { gercekMiktar: yeniMiktar } : {}),
            toplayanKullanici: mevcutKullanici.ad || mevcutKullanici.uid
          });
          yukleniyorKapat();
          toast("Ürün toplandı olarak işaretlendi.", "success");
          miktarRoot.innerHTML = "";
          kapat();
          yukle();
        } catch (err) {
          yukleniyorKapat();
          console.error(err);
          toast("İşaretlenirken hata oluştu.", "error");
        }
      };
    });
  });

  root.querySelectorAll("[data-sil]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const [siparisId, urunId] = btn.dataset.sil.split("|");
      const onay = await onayIste({
        baslik: "Kaydı Sil",
        metin: "Bu ürün, bu siparişten tamamen silinecek. Bu işlem geri alınamaz.",
        onayMetni: "Sil",
        tehlikeli: true
      });
      if (!onay) return;
      yukleniyorGoster("Siliniyor…");
      try {
        await urunSil(siparisId, urunId);
        yukleniyorKapat();
        toast("Kayıt silindi.", "success");
        kapat();
        yukle();
      } catch (err) {
        yukleniyorKapat();
        console.error(err);
        toast("Silinirken hata oluştu.", "error");
      }
    });
  });
}


/* ADA (kısıtlı reyon) ürünü mü? Toplama ekranıyla aynı kural. */
function adaMi(u) {
  if (u.ozelReyon) return u.ozelReyon;
  const r = String(u.reyon || "").trim().toLocaleUpperCase("tr");
  return (r === "ADA" || r.startsWith("ADA-") || r.startsWith("ADA ")) ? "ADA" : "";
}
function adaRozeti(ada) {
  return ada ? ` <span class="badge" style="background:#F59E0B;color:#fff;font-weight:700;font-size:11px;vertical-align:middle;">🏝 ${kacisEt(ada)}</span>` : "";
}
