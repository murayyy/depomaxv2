// ============================================================================
// RAF YÖNETİMİ
// ============================================================================
import { auth, signOut, sayfaKorumasi } from "./firebase.js";
import {
  raflariDinle, rafOlustur, rafGuncelle, rafSil,
  rafKalemleriDinle, rafKalemiEkle, rafKalemiGuncelle, rafKalemiSil,
  rafHareketiKaydet, rafHareketleriniGetir, tumRaflariGetir,
  katalogDinle
} from "./veri.js?v=20261210";
import { arayuzHazirla, toast, onayIste, kacisEt, sayiBicimle, ondalikOku } from "./utils.js";

arayuzHazirla();

let mevcutKullanici = null;
let rafListesi = [];
let rafKalemleriMap = new Map(); // rafId → kalemler[]
let katalogCache = []; // Katalog ürünleri — autocomplete için
let kalemleriDinleMap = new Map(); // rafId → unsubscribe fn
let aktifSekme = "raflar";

sayfaKorumasi(["depocu", "admin"], (kullanici) => {
  mevcutKullanici = kullanici;
  document.getElementById("kullaniciAdi").textContent = kullanici.ad || kullanici.uid;
  document.getElementById("rolEtiketi").textContent = kullanici.rol;
  raflariDinle((liste) => {
    rafListesi = liste;
    dinlemeGuncelle(liste);
    render();
  });
  katalogDinle((liste) => { katalogCache = liste.filter((u) => u.aktif !== false); });
});

document.getElementById("cikisBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "index.html";
});

// Sekme
document.querySelectorAll("[data-sekme]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-sekme]").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    aktifSekme = btn.dataset.sekme;
    document.getElementById("raflarBloku").classList.toggle("u-hidden", aktifSekme !== "raflar");
    document.getElementById("ozetBloku").classList.toggle("u-hidden", aktifSekme !== "ozet");
    document.getElementById("envanterBloku").classList.toggle("u-hidden", aktifSekme !== "envanter");
    document.getElementById("iadeBloku").classList.toggle("u-hidden", aktifSekme !== "iade");
    if (aktifSekme === "ozet") renderOzet();
    if (aktifSekme === "envanter") renderEnvanter();
    if (aktifSekme === "iade") renderIade();
  });
});

// Kalem dinleyicilerini güncelle
function dinlemeGuncelle(liste) {
  const yeniIdler = new Set(liste.map((r) => r.id));
  // Silinenleri durdur
  kalemleriDinleMap.forEach((unsub, id) => {
    if (!yeniIdler.has(id)) { unsub(); kalemleriDinleMap.delete(id); rafKalemleriMap.delete(id); }
  });
  // Yenileri başlat
  liste.forEach((raf) => {
    if (!kalemleriDinleMap.has(raf.id)) {
      const unsub = rafKalemleriDinle(raf.id, (kalemler) => {
        rafKalemleriMap.set(raf.id, kalemler);
        render();
      });
      kalemleriDinleMap.set(raf.id, unsub);
    }
  });
}

/* ---- Doluluk hesapla ---- */
function dolulukHesapla(raf) {
  const kalemler = rafKalemleriMap.get(raf.id) || [];
  const kullanilanPalet = kalemler.reduce((t, k) => t + (Number(k.palet) || 0), 0);
  const kapasite = Number(raf.kapasite) || 0;
  const oran = kapasite > 0 ? kullanilanPalet / kapasite : 0;
  return { kullanilanPalet, kapasite, oran, bosKalan: Math.max(0, kapasite - kullanilanPalet) };
}

/* ---- Karışık palet (aynı palette birden fazla ürün) ----
   Kalemler aynı paletGrup değerini taşır. Palet sayısı gruptaki TEK kalemde durur (diğerleri 0),
   böylece doluluk doğru hesaplanır. Taşıma / kat değişimi bütün palete uygulanır. */
function kalemGruplari(kalemler) {
  const gruplar = [], gMap = new Map();
  kalemler.forEach((k) => {
    if (k.paletGrup) {
      let g = gMap.get(k.paletGrup);
      if (!g) { g = { karisik: true, kalemler: [], palet: 0 }; gMap.set(k.paletGrup, g); gruplar.push(g); }
      g.kalemler.push(k); g.palet += Number(k.palet) || 0;
    } else gruplar.push({ karisik: false, kalemler: [k], palet: Number(k.palet) || 0 });
  });
  // Tek kalemi kalmış grup artık karışık değil
  gruplar.forEach((g) => { if (g.karisik && g.kalemler.length < 2) g.karisik = false; });
  return gruplar;
}
const grupUyeleri = (rafId, kalem) => kalem?.paletGrup
  ? (rafKalemleriMap.get(rafId) || []).filter((k) => k.paletGrup === kalem.paletGrup) : [kalem];

/* Orta alan: B2–C1 arasında koridor zemini; raf/kat/bölme yok */
const zeminMi = (raf) => /ORTA/i.test(String(raf?.ad || "").toLocaleUpperCase("tr"));

function kalemSatiri(k, raf, grupta) {
  return `
              <div class="kalem-satir" data-kalem="${k.id}" data-raf="${raf.id}">
                <div class="kalem-satir__ad">
                  <div style="font-weight:600;">${kacisEt(k.ad)}</div>
                  <div style="font-size:11px;color:var(--color-ink-soft);">
                    ${k.stokKodu ? `<span class="cell-code">${kacisEt(k.stokKodu)}</span> · ` : ""}
                    ${grupta ? "" : zeminMi(raf) ? "Zemin" : (k.kat ? `Kat ${k.kat} / Böl.${k.bolme}` : '<span style="color:#F59E0B;">⚠ Kat/bölme belirsiz</span>')}
                    ${k.cari ? ` · ${kacisEt(k.cari)}` : ""}
                    ${k.skt ? ` · SKT: ${k.skt}` : ""}
                  </div>
                  ${k.iade ? `<div style="margin-top:3px;"><span class="badge badge-red" style="font-size:11px;">↩ İADE EDİLECEK · ${kacisEt(k.iade.neden || "")}${k.iade.firma ? " · " + kacisEt(k.iade.firma) : ""}</span></div>` : ""}
                </div>
                <div class="kalem-satir__miktar">${sayiBicimle(k.miktar)} ${kacisEt(k.birim)}</div>
                ${grupta ? "" : `<div style="font-size:11px;color:var(--color-ink-soft);">${k.palet || 0} plt</div>`}
                <button class="btn btn-ghost btn-sm" data-kalemduzenle="${k.id}" data-kalemraf="${raf.id}" title="Düzenle">✏</button>
                <button class="btn btn-ghost btn-sm" data-kalemsil="${k.id}" data-kalemraf="${raf.id}" title="Çıkış / Taşı">↗</button>
                <button class="btn ${k.iade ? "btn-danger" : "btn-ghost"} btn-sm" data-kalemiade="${k.id}" data-kalemraf="${raf.id}" title="${k.iade ? "İade bilgisi" : "İadeye ayır"}">↩</button>
                <button class="btn btn-danger btn-sm" data-kalemkaldir="${k.id}" data-kalemraf="${raf.id}" title="Sil">🗑</button>
              </div>`;
}

/** Palet sayısını tutan kalem raftan kalkıyorsa paleti gruptaki başka bir kaleme devreder. */
async function paletiDevret(rafId, kalem, kalanPalet) {
  if (!kalem.paletGrup || !(kalanPalet > 0)) return;
  const diger = grupUyeleri(rafId, kalem).find((k) => k.id !== kalem.id);
  if (diger) await rafKalemiGuncelle(rafId, diger.id, { palet: (Number(diger.palet) || 0) + kalanPalet });
}

function dolulukSinif(oran) {
  if (oran < 0.25) return "doluluk-bos";
  if (oran < 0.5) return "doluluk-az";
  if (oran < 0.8) return "doluluk-orta";
  return "doluluk-dolu";
}

/* ---- Ana render ---- */
function render() {
  iadeSayacGuncelle();
  if (aktifSekme === "iade") renderIade();
  if (aktifSekme === "envanter") renderEnvanter();
  const grid = document.getElementById("rafGrid");
  const bos = document.getElementById("bosDurum");

  if (rafListesi.length === 0) {
    grid.innerHTML = "";
    bos.classList.remove("u-hidden");
    document.getElementById("ozetYazi").textContent = "Hiç raf yok.";
    return;
  }
  bos.classList.add("u-hidden");

  const toplamPalet = rafListesi.reduce((t, r) => t + (dolulukHesapla(r).kullanilanPalet || 0), 0);
  const toplamKap = rafListesi.reduce((t, r) => t + (Number(r.kapasite) || 0), 0);
  const toplamBos = toplamKap - toplamPalet;
  document.getElementById("ozetYazi").textContent =
    `${rafListesi.length} raf · ${toplamPalet}/${toplamKap} palet dolu · ${toplamBos} palet boş`;

  grid.innerHTML = rafListesi.map((raf) => {
    const { kullanilanPalet, kapasite, oran, bosKalan } = dolulukHesapla(raf);
    const kalemler = rafKalemleriMap.get(raf.id) || [];
    const yuzdePct = Math.round(oran * 100);
    const sinif = dolulukSinif(oran);

    return `
      <div class="raf-card" data-rafid="${raf.id}">
        <!-- Tıklanabilir başlık -->
        <div class="raf-card__header" data-toggle="${raf.id}">
          <div style="flex:1;">
            <div class="raf-card__isim">🗄 ${kacisEt(raf.ad)}</div>
            <div class="raf-card__meta">
              ${raf.kat} kat · ${raf.bolme} bölme · ${kapasite} palet kap. ·
              <span style="font-weight:600;color:${bosKalan === 0 ? "#EF4444" : "#10B981"};">${bosKalan} boş</span>
              · ${kalemler.length} ürün çeşidi
            </div>
            <!-- Mini doluluk bar başlıkta -->
            <div class="kapasite-bar" style="margin-top:6px;height:5px;">
              <div class="kapasite-bar__ic ${sinif}" style="width:${yuzdePct}%;"></div>
            </div>
          </div>
          <div class="u-flex" style="gap:6px;align-items:center;">
            <button class="btn btn-ghost btn-sm" data-duzenle="${raf.id}" onclick="event.stopPropagation()">✏</button>
            <button class="btn btn-danger btn-sm" data-sil="${raf.id}" onclick="event.stopPropagation()">✕</button>
            <span class="raf-card__chevron">▶</span>
          </div>
        </div>

        <!-- Açılır içerik -->
        <div class="raf-card__body">

        <div style="margin-bottom:10px;">
          <button class="btn btn-primary btn-sm" data-urunekle="${raf.id}">+ Ürün Ekle</button>
        </div>

        <!-- Ürün listesi -->
        ${kalemler.length > 0 ? `
          <div class="kalem-liste">
            ${kalemGruplari(kalemler).map((g) => g.karisik ? `
              <div class="karisik-palet">
                <div class="karisik-palet__baslik"><span>🔀 Karışık palet · ${g.kalemler.length} ürün</span>
                  <span>${g.palet} plt · ${g.kalemler[0].kat ? `Kat ${g.kalemler[0].kat} / Böl.${g.kalemler[0].bolme}` : "kat/bölme belirsiz"}</span></div>
                ${g.kalemler.map((k) => kalemSatiri(k, raf, true)).join("")}
              </div>` : kalemSatiri(g.kalemler[0], raf, false)).join("")}
          </div>` : `<div style="font-size:12px;color:var(--color-ink-soft);margin-top:8px;">Rafta ürün yok</div>`}

        ${raf.aciklama ? `<div style="font-size:11.5px;color:var(--color-ink-soft);margin-top:10px;">📝 ${kacisEt(raf.aciklama)}</div>` : ""}
        </div><!-- /raf-card__body -->
      </div>`;
  }).join("");

  // Event listener'lar
  // Accordion toggle
  grid.querySelectorAll("[data-toggle]").forEach((header) => {
    header.addEventListener("click", () => {
      const kart = header.closest(".raf-card");
      kart.classList.toggle("acik");
    });
  });

  grid.querySelectorAll("[data-urunekle]").forEach((btn) => {
    btn.addEventListener("click", () => urunEkleModalAc(btn.dataset.urunekle));
  });
  grid.querySelectorAll("[data-duzenle]").forEach((btn) => {
    btn.addEventListener("click", () => rafDuzenleModalAc(btn.dataset.duzenle));
  });
  grid.querySelectorAll("[data-sil]").forEach((btn) => {
    btn.addEventListener("click", () => rafSilOnay(btn.dataset.sil));
  });
  grid.querySelectorAll("[data-kalemduzenle]").forEach((btn) => {
    btn.addEventListener("click", () => kalemDuzenleModalAc(btn.dataset.kalemraf, btn.dataset.kalemduzenle));
  });
  grid.querySelectorAll("[data-kalemiade]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = (rafKalemleriMap.get(btn.dataset.kalemraf) || []).find((x) => x.id === btn.dataset.kalemiade);
      if (k?.iade) iadeSonucModalAc(btn.dataset.kalemraf, k.id); else iadeAyirModalAc(btn.dataset.kalemraf, btn.dataset.kalemiade);
    });
  });
  grid.querySelectorAll("[data-kalemsil]").forEach((btn) => {
    btn.addEventListener("click", () => kalemCikisModalAc(btn.dataset.kalemraf, btn.dataset.kalemsil));
  });
  grid.querySelectorAll("[data-kalemkaldir]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const raf = rafListesi.find((r) => r.id === btn.dataset.kalemraf);
      const kalem = (rafKalemleriMap.get(btn.dataset.kalemraf) || []).find((k) => k.id === btn.dataset.kalemkaldir);
      if (!kalem) return;
      const onay = await onayIste({
        baslik: "Ürünü Sil",
        metin: `"${kalem.ad}" raftan silinecek. Bu işlem geri alınamaz.`,
        onayMetni: "Sil"
      });
      if (!onay) return;
      await rafHareketiKaydet({
        rafId: btn.dataset.kalemraf, rafAd: raf?.ad, tip: "silindi",
        stokKodu: kalem.stokKodu, ad: kalem.ad,
        miktar: kalem.miktar, palet: kalem.palet, birim: kalem.birim,
        yapan: mevcutKullanici.ad || mevcutKullanici.uid, not: "Manuel silme"
      });
      await paletiDevret(btn.dataset.kalemraf, kalem, Number(kalem.palet) || 0);
      await rafKalemiSil(btn.dataset.kalemraf, btn.dataset.kalemkaldir);
      toast(`${kalem.ad} raftan silindi.`, "success");
    });
  });

  if (aktifSekme === "ozet") renderOzet();
}

/* ---- Doluluk özet görünümü ---- */
function renderOzet() {
  const grid = document.getElementById("ozetGrid");
  grid.innerHTML = rafListesi.map((raf) => {
    const { kullanilanPalet, kapasite, oran, bosKalan } = dolulukHesapla(raf);
    const sinif = dolulukSinif(oran);
    const renk = sinif === "doluluk-bos" ? "#10B981" : sinif === "doluluk-az" ? "#3B82F6" : sinif === "doluluk-orta" ? "#F59E0B" : "#EF4444";
    return `
      <div style="display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--color-border);">
        <div style="width:48px;height:48px;border-radius:8px;background:${renk}22;border:2px solid ${renk};
             display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;color:${renk};">
          ${Math.round(oran * 100)}%
        </div>
        <div style="flex:1;">
          <div style="font-weight:700;">${kacisEt(raf.ad)}</div>
          <div style="font-size:12px;color:var(--color-ink-soft);">${kullanilanPalet}/${kapasite} palet</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:14px;font-weight:700;color:${bosKalan === 0 ? "#EF4444" : "#10B981"};">${bosKalan}</div>
          <div style="font-size:11px;color:var(--color-ink-soft);">boş palet</div>
        </div>
      </div>`;
  }).join("");
}

/* ---- Yeni Raf modal ---- */
document.getElementById("yeniRafBtn").addEventListener("click", () => rafDuzenleModalAc(null));

function rafDuzenleModalAc(rafId) {
  const mevcut = rafId ? rafListesi.find((r) => r.id === rafId) : null;
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>${mevcut ? "Raf Düzenle" : "Yeni Raf"}</h3>
        <div class="field"><label>Raf Adı</label><input class="input" id="rfAd" value="${kacisEt(mevcut?.ad || "")}" placeholder="Örn. A Rafı" /></div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
          <div class="field"><label>Kat Sayısı</label><input class="input" type="number" id="rfKat" value="${mevcut?.kat || 3}" min="1" /></div>
          <div class="field"><label>Bölme Sayısı</label><input class="input" type="number" id="rfBolme" value="${mevcut?.bolme || 10}" min="1" /></div>
          <div class="field"><label>Kapasite (palet)</label><input class="input" type="number" id="rfKapasite" value="${mevcut?.kapasite || 30}" min="1" /></div>
        </div>
        <div class="field"><label>Not (isteğe bağlı)</label><input class="input" id="rfAciklama" value="${kacisEt(mevcut?.aciklama || "")}" placeholder="Raf hakkında not…" /></div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="kaydet">${mevcut ? "Güncelle" : "Oluştur"}</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="kaydet"]').onclick = async () => {
    const ad = document.getElementById("rfAd").value.trim();
    if (!ad) { toast("Raf adı zorunlu.", "error"); return; }
    const veri = {
      ad,
      kat: parseInt(document.getElementById("rfKat").value) || 3,
      bolme: parseInt(document.getElementById("rfBolme").value) || 10,
      kapasite: parseInt(document.getElementById("rfKapasite").value) || 30,
      aciklama: document.getElementById("rfAciklama").value.trim()
    };
    if (mevcut) { await rafGuncelle(rafId, veri); toast("Raf güncellendi.", "success"); }
    else { await rafOlustur(veri); toast("Raf oluşturuldu.", "success"); }
    kapat();
  };
}

async function rafSilOnay(rafId) {
  const raf = rafListesi.find((r) => r.id === rafId);
  const onay = await onayIste({ baslik: "Rafı Sil", metin: `"${raf?.ad}" rafı silinecek. Üreteki ürünler de silinecek!`, onayMetni: "Sil" });
  if (!onay) return;
  await rafSil(rafId);
  toast("Raf silindi.", "success");
}

/* ---- Ürün Ekle modal ---- */
function urunEkleModalAc(rafId) {
  const raf = rafListesi.find((r) => r.id === rafId);
  const root = document.getElementById("modalRoot");
  const bugun = new Date().toISOString().slice(0,10);
  // Katalog ürünleri datalist için
  const katalogOptions = katalogCache
    .map((u) => `<option data-kod="${kacisEt(u.stokKodu || "")}" data-ad="${kacisEt(u.ad)}" value="${kacisEt(u.ad)}">Kod: ${kacisEt(u.stokKodu || "—")}</option>`)
    .join("");
  const kodOptions = katalogCache
    .map((u) => `<option data-ad="${kacisEt(u.ad)}" value="${kacisEt(u.stokKodu || "")}">İsim: ${kacisEt(u.ad)}</option>`)
    .join("");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>📦 Ürün Ekle — ${kacisEt(raf?.ad)}</h3>
        <div class="field">
          <label>Ürün Adı</label>
          <input class="input" id="ueAd" placeholder="Ürün adı" list="katAdList" autocomplete="off" />
          <datalist id="katAdList">${katalogOptions}</datalist>
        </div>
        <div class="field">
          <label>Stok Kodu</label>
          <input class="input" id="ueKod" placeholder="Mikro stok kodu" list="katKodList" autocomplete="off" />
          <datalist id="katKodList">${kodOptions}</datalist>
        </div>
        <div class="field"><label>Cari Adı (Tedarikçi)</label><input class="input" id="ueCari" placeholder="Tedarikçi / cari adı" /></div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
          <div class="field"><label>Miktar</label><input class="input" type="text" inputmode="decimal" id="ueMiktar" placeholder="0" /></div>
          <div class="field"><label>Birim</label><input class="input" id="ueBirim" value="KG" placeholder="KG, Adet…" /></div>
          <div class="field"><label>Palet Sayısı</label><input class="input" type="number" id="uePalet" placeholder="0" min="0" /></div>
        </div>
        <div style="display:${zeminMi(rafListesi.find((r) => r.id === rafId)) ? "none" : "grid"};grid-template-columns:1fr 1fr;gap:8px;">
          <div class="field"><label>Kat</label><input class="input" type="number" id="ueKat" placeholder="1" min="1" /></div>
          <div class="field"><label>Bölme</label><input class="input" type="number" id="ueBolme" placeholder="1" min="1" /></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="field"><label>Giriş Tarihi</label><input class="input" type="date" id="ueGirisTarihi" value="${bugun}" /></div>
          <div class="field"><label>SKT (Son Kullanma Tarihi)</label><input class="input" type="date" id="ueSkt" /></div>
        </div>
        <div class="field"><label>Not</label><input class="input" id="ueNot" placeholder="İsteğe bağlı…" /></div>
        <div style="background:rgba(168,85,247,.06);border:1px dashed #A855F7;border-radius:8px;padding:8px 10px;margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span style="font-size:12.5px;font-weight:600;color:#7E22CE;">🔀 Bu palette başka ürün de var mı?</span>
            <button class="btn btn-ghost btn-sm" type="button" id="ekUrunBtn">+ Aynı palete ürün ekle</button>
          </div>
          <div id="ekUrunler" style="margin-top:6px;"></div>
          <div id="ekUrunNot" class="u-hidden" style="font-size:11.5px;color:var(--color-ink-soft);">Hepsi aynı kat/bölmeye, tek palet olarak kaydedilir. Palet sayısı yukarıdaki değerdir.</div>
        </div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="ekle">Ekle</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };

  const ueAdEl = root.querySelector("#ueAd");
  const ueKodEl = root.querySelector("#ueKod");
  const ueBirimEl = root.querySelector("#ueBirim");

  function katalogDoldur(u) {
    if (!u) return;
    if (!ueKodEl.value) ueKodEl.value = u.stokKodu || "";
    if (!ueAdEl.value) ueAdEl.value = u.ad || "";
    if (u.birim) ueBirimEl.value = u.birim;
  }

  ueAdEl?.addEventListener("change", () => {
    const s = katalogCache.find((u) => u.ad === ueAdEl.value);
    katalogDoldur(s);
  });
  ueKodEl?.addEventListener("change", () => {
    const s = katalogCache.find((u) => u.stokKodu === ueKodEl.value);
    if (s) { ueAdEl.value = s.ad || ""; katalogDoldur(s); }
  });

  // Aynı palete ek ürün satırları
  let ekSayac = 0;
  document.getElementById("ekUrunBtn").onclick = () => {
    const i = ekSayac++;
    const div = document.createElement("div");
    div.className = "ek-urun-satir"; div.dataset.ek = i;
    div.innerHTML = `
      <div class="field" style="margin:0"><label>Ürün</label><input class="input" data-f="ad" list="katAdList" autocomplete="off" /></div>
      <div class="field" style="margin:0"><label>Stok kodu</label><input class="input" data-f="kod" list="katKodList" autocomplete="off" /></div>
      <div class="field" style="margin:0"><label>Miktar</label><input class="input" data-f="miktar" inputmode="decimal" /></div>
      <div class="field" style="margin:0"><label>Birim</label><input class="input" data-f="birim" value="KG" /></div>
      <button class="btn btn-danger btn-sm" type="button" title="Çıkar">✕</button>
      <div class="field" style="margin:0;grid-column:1/-1"><label>SKT (farklıysa)</label><input class="input" type="date" data-f="skt" /></div>`;
    const ad = div.querySelector('[data-f="ad"]'), kod = div.querySelector('[data-f="kod"]'), birim = div.querySelector('[data-f="birim"]');
    ad.addEventListener("change", () => { const u = katalogCache.find((x) => x.ad === ad.value); if (u) { if (!kod.value) kod.value = u.stokKodu || ""; if (u.birim) birim.value = u.birim; } });
    kod.addEventListener("change", () => { const u = katalogCache.find((x) => x.stokKodu === kod.value); if (u) { ad.value = u.ad || ""; if (u.birim) birim.value = u.birim; } });
    div.querySelector("button").onclick = () => { div.remove(); document.getElementById("ekUrunNot").classList.toggle("u-hidden", !document.querySelector("[data-ek]")); };
    document.getElementById("ekUrunler").appendChild(div);
    document.getElementById("ekUrunNot").classList.remove("u-hidden");
    ad.focus();
  };

  root.querySelector('[data-role="ekle"]').onclick = async () => {
    const ad = document.getElementById("ueAd").value.trim();
    if (!ad) { toast("Ürün adı zorunlu.", "error"); return; }
    const ekler = [...document.querySelectorAll("#ekUrunler [data-ek]")].map((d) => ({
      ad: d.querySelector('[data-f="ad"]').value.trim(), stokKodu: d.querySelector('[data-f="kod"]').value.trim(),
      miktar: ondalikOku(d.querySelector('[data-f="miktar"]').value), birim: d.querySelector('[data-f="birim"]').value.trim() || "KG",
      skt: d.querySelector('[data-f="skt"]').value || ""
    })).filter((e) => e.ad);
    const veri = {
      ad, stokKodu: document.getElementById("ueKod").value.trim(),
      cari: document.getElementById("ueCari").value.trim(),
      miktar: ondalikOku(document.getElementById("ueMiktar").value),
      birim: document.getElementById("ueBirim").value.trim() || "KG",
      palet: parseInt(document.getElementById("uePalet").value) || 0,
      kat: parseInt(document.getElementById("ueKat").value) || 1,
      bolme: parseInt(document.getElementById("ueBolme").value) || 1,
      girisTarihi: document.getElementById("ueGirisTarihi").value || new Date().toISOString().slice(0,10),
      skt: document.getElementById("ueSkt").value || "",
      not: document.getElementById("ueNot").value.trim()
    };
    if (ekler.length && !(veri.palet > 0)) veri.palet = 1;   // karışık palet en az 1 palettir
    const paletGrup = ekler.length ? "PG" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : "";
    const ref = await rafKalemiEkle(rafId, veri);
    if (paletGrup) await rafKalemiGuncelle(rafId, ref.id, { paletGrup });
    await rafHareketiKaydet({ rafId, rafAd: raf?.ad, tip: "giris", ...veri, yapan: mevcutKullanici.ad || mevcutKullanici.uid,
      ...(paletGrup ? { not: [veri.not, "karışık palet"].filter(Boolean).join(" · ") } : {}) });
    for (const e of ekler) {
      const ek = { ...veri, ...e, skt: e.skt || veri.skt, palet: 0, not: "Karışık palet: " + veri.ad };
      const r2 = await rafKalemiEkle(rafId, ek);
      await rafKalemiGuncelle(rafId, r2.id, { paletGrup });
      await rafHareketiKaydet({ rafId, rafAd: raf?.ad, tip: "giris", ...ek, yapan: mevcutKullanici.ad || mevcutKullanici.uid });
    }
    kapat();
    toast(ekler.length ? `🔀 Karışık palet rafa eklendi: ${[veri.ad, ...ekler.map((e) => e.ad)].join(" + ")}` : `${veri.ad} rafa eklendi.`, "success", ekler.length ? 5000 : 3000);
  };
}

/* ---- Kalem Düzenle ---- */
function kalemDuzenleModalAc(rafId, kalemId) {
  const raf = rafListesi.find((r) => r.id === rafId);
  const kalem = (rafKalemleriMap.get(rafId) || []).find((k) => k.id === kalemId);
  if (!kalem) return;
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>✏ Düzenle — ${kacisEt(kalem.ad)}</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
          <div class="field"><label>Miktar</label><input class="input" type="text" inputmode="decimal" id="kdMiktar" value="${kalem.miktar}" /></div>
          <div class="field"><label>Birim</label><input class="input" id="kdBirim" value="${kacisEt(kalem.birim || "KG")}" /></div>
          <div class="field"><label>Palet</label><input class="input" type="number" id="kdPalet" value="${kalem.palet || 0}" /></div>
        </div>
        <div class="field"><label>Not</label><input class="input" id="kdNot" value="${kacisEt(kalem.not || "")}" /></div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="kaydet">Güncelle</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="kaydet"]').onclick = async () => {
    await rafKalemiGuncelle(rafId, kalemId, {
      miktar: ondalikOku(document.getElementById("kdMiktar").value),
      birim: document.getElementById("kdBirim").value.trim(),
      palet: parseInt(document.getElementById("kdPalet").value) || 0,
      not: document.getElementById("kdNot").value.trim()
    });
    kapat();
    toast("Güncellendi.", "success");
  };
}

/* ---- Kalem Çıkış/Taşı ---- */
function kalemCikisModalAc(rafId, kalemId) {
  const raf = rafListesi.find((r) => r.id === rafId);
  const kalem = (rafKalemleriMap.get(rafId) || []).find((k) => k.id === kalemId);
  if (!kalem) return;
  const grup = grupUyeleri(rafId, kalem);
  const root = document.getElementById("modalRoot");
  const hedefRafOptions = rafListesi.filter(r => r.id !== rafId)
    .map(r => `<option value="${r.id}">${kacisEt(r.ad)}</option>`).join("");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>↗ Çıkış / Taşı — ${kacisEt(kalem.ad)}</h3>
        ${grup.length > 1 ? `<div style="background:rgba(168,85,247,.08);border:1px dashed #A855F7;border-radius:8px;padding:8px 10px;margin-bottom:8px;font-size:12.5px;">
          🔀 <b>Karışık palet:</b> ${grup.map((g) => kacisEt(g.ad)).join(" + ")}
          <label style="display:flex;gap:6px;align-items:center;margin-top:6px;font-weight:600;"><input type="checkbox" id="butunPalet" checked /> Taşırken paleti bütün olarak taşı (hepsi birlikte)</label>
          <div style="color:var(--color-ink-soft);margin-top:2px;">Kat değişimi her zaman bütün palete uygulanır. Sadece bu ürünü çıkarıyorsanız (toplamaya, fire) işaret önemli değil.</div>
        </div>` : ""}
        <p style="font-size:13px;">
          Mevcut: <b>${sayiBicimle(kalem.miktar)} ${kacisEt(kalem.birim)}, ${kalem.palet || 0} palet</b>
          ${kalem.kat ? ` · Kat ${kalem.kat} Böl.${kalem.bolme}` : ""}
        </p>
        <div class="field">
          <label>İşlem Tipi</label>
          <select class="select" id="cikTip">
            <option value="cikis">Raftan çıktı (toplama alanına)</option>
            <option value="kat_tasima">Aynı rafta farklı kat/bölmeye taşı</option>
            <option value="tasima">Başka rafa taşındı</option>
            <option value="fire">Fire / Kullanıldı</option>
          </select>
        </div>
        <!-- Taşıma hedefi — sadece "tasima" seçilince göster -->
        <div id="tasımaHedef" style="display:none;background:var(--color-surface-2);padding:10px;border-radius:8px;margin-bottom:8px;">
          <div class="field"><label>Hedef Raf</label>
            <select class="select" id="hedefRaf">${hedefRafOptions || '<option value="">Başka raf yok</option>'}</select>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="field"><label>Hedef Kat</label><input class="input" type="number" id="hedefKat" placeholder="1" min="1" /></div>
            <div class="field"><label>Hedef Bölme</label><input class="input" type="number" id="hedefBolme" placeholder="1" min="1" /></div>
          </div>
        </div>
        <!-- Aynı rafta kat/bölme değişimi -->
        <div id="katTasimaHedef" style="display:none;background:var(--color-surface-2);padding:10px;border-radius:8px;margin-bottom:8px;">
          <div style="font-size:12.5px;color:var(--color-ink-soft);margin-bottom:8px;">Mevcut: Kat ${kalem.kat || "?"} / Bölme ${kalem.bolme || "?"}</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="field"><label>Yeni Kat</label><input class="input" type="number" id="yeniKat" placeholder="${kalem.kat || 1}" min="1" value="${kalem.kat || ""}" /></div>
            <div class="field"><label>Yeni Bölme</label><input class="input" type="number" id="yeniBolme" placeholder="${kalem.bolme || 1}" min="1" value="${kalem.bolme || ""}" /></div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div class="field"><label>Çıkan / Taşınan Miktar</label><input class="input" type="text" inputmode="decimal" id="cikMiktar" value="${kalem.miktar}" /></div>
          <div class="field"><label>Palet</label><input class="input" type="number" id="cikPalet" value="${grup.length > 1 ? 0 : (kalem.palet || 0)}" /></div>
        </div>
        <div class="field"><label>Not</label><input class="input" id="cikNot" placeholder="Açıklama…" /></div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-danger" data-role="tamam">↗ Kaydet</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };

  // Tip değişince taşıma hedefini göster/gizle
  document.getElementById("cikTip").addEventListener("change", (e) => {
    document.getElementById("tasımaHedef").style.display = e.target.value === "tasima" ? "" : "none";
    document.getElementById("katTasimaHedef").style.display = e.target.value === "kat_tasima" ? "" : "none";
  });

  root.querySelector('[data-role="tamam"]').onclick = async () => {
    const tip = document.getElementById("cikTip").value;
    const not = document.getElementById("cikNot").value.trim();
    const cikanMiktar = ondalikOku(document.getElementById("cikMiktar").value);
    const cikanPalet = parseInt(document.getElementById("cikPalet").value) || 0;

    // Aynı rafta kat/bölme değişimi
    if (tip === "kat_tasima") {
      const yeniKat = parseInt(document.getElementById("yeniKat").value) || kalem.kat || 1;
      const yeniBolme = parseInt(document.getElementById("yeniBolme").value) || kalem.bolme || 1;
      // Karışık palet fiziksel olarak tek palet: hepsi birlikte yer değiştirir
      for (const g of grup) if (g.id !== kalemId) await rafKalemiGuncelle(rafId, g.id, { kat: yeniKat, bolme: yeniBolme });
      await rafKalemiGuncelle(rafId, kalemId, { kat: yeniKat, bolme: yeniBolme });
      await rafHareketiKaydet({
        rafId, rafAd: raf?.ad, tip: "kat_degisimi",
        stokKodu: kalem.stokKodu, ad: kalem.ad,
        miktar: kalem.miktar, palet: kalem.palet, birim: kalem.birim,
        yapan: mevcutKullanici.ad || mevcutKullanici.uid,
        not: `Kat ${kalem.kat}/${kalem.bolme} → Kat ${yeniKat}/${yeniBolme}`
      });
      toast(`Taşındı: Kat ${yeniKat} / Bölme ${yeniBolme}`, "success");
      kapat();
      return;
    }

    // Karışık paleti bütün olarak başka rafa taşı
    if (tip === "tasima" && grup.length > 1 && document.getElementById("butunPalet")?.checked) {
      const hedefRafId = document.getElementById("hedefRaf")?.value;
      const hedefRaf = rafListesi.find(r => r.id === hedefRafId);
      if (!hedefRaf) { toast("Hedef raf seçin.", "error"); return; }
      const hKat = parseInt(document.getElementById("hedefKat").value) || 1;
      const hBolme = parseInt(document.getElementById("hedefBolme").value) || 1;
      const yeniGrup = "PG" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      for (const g of grup) {
        const r2 = await rafKalemiEkle(hedefRafId, {
          ad: g.ad, stokKodu: g.stokKodu || "", cari: g.cari || "", miktar: g.miktar, birim: g.birim,
          palet: g.palet || 0, kat: hKat, bolme: hBolme, girisTarihi: g.girisTarihi || new Date().toISOString().slice(0, 10),
          skt: g.skt || "", not: g.not || ""
        });
        await rafKalemiGuncelle(hedefRafId, r2.id, { paletGrup: yeniGrup });
        await rafKalemiSil(rafId, g.id);
        const h = { stokKodu: g.stokKodu, ad: g.ad, miktar: g.miktar, palet: g.palet || 0, birim: g.birim, yapan: mevcutKullanici.ad || mevcutKullanici.uid };
        await rafHareketiKaydet({ rafId, rafAd: raf?.ad, tip: "tasima", ...h, not: `Karışık palet → ${hedefRaf.ad}. ${not}` });
        await rafHareketiKaydet({ rafId: hedefRafId, rafAd: hedefRaf.ad, tip: "giris", ...h, not: `${raf?.ad || ""}dan karışık palet taşındı. ${not}` });
      }
      toast(`✅ Karışık palet (${grup.length} ürün) ${hedefRaf.ad} rafına taşındı.`, "success");
      kapat();
      return;
    }

    await rafHareketiKaydet({
      rafId, rafAd: raf?.ad, tip,
      stokKodu: kalem.stokKodu, ad: kalem.ad,
      miktar: cikanMiktar, palet: cikanPalet, birim: kalem.birim,
      yapan: mevcutKullanici.ad || mevcutKullanici.uid, not
    });

    // Kaynaktan düş
    const kalanMiktar = (kalem.miktar || 0) - cikanMiktar;
    const kalanPalet = (kalem.palet || 0) - cikanPalet;
    if (kalanMiktar <= 0 && grup.length > 1) {
      // Karışık paletten bu ürün bitti: palet rafta kalır, palet sayısı diğer ürüne geçer
      await paletiDevret(rafId, kalem, Math.max(0, kalanPalet));
      await rafKalemiSil(rafId, kalemId);
    } else if (kalanMiktar <= 0 && kalanPalet <= 0) {
      await rafKalemiSil(rafId, kalemId);
    } else {
      await rafKalemiGuncelle(rafId, kalemId, { miktar: Math.max(0, kalanMiktar), palet: Math.max(0, kalanPalet) });
    }

    // Taşıma ise hedef rafa ekle
    if (tip === "tasima") {
      const hedefRafId = document.getElementById("hedefRaf")?.value;
      const hedefRaf = rafListesi.find(r => r.id === hedefRafId);
      if (hedefRafId && hedefRaf) {
        await rafKalemiEkle(hedefRafId, {
          ad: kalem.ad, stokKodu: kalem.stokKodu || "",
          cari: kalem.cari || "",
          miktar: cikanMiktar, birim: kalem.birim, palet: cikanPalet,
          kat: parseInt(document.getElementById("hedefKat").value) || 1,
          bolme: parseInt(document.getElementById("hedefBolme").value) || 1,
          girisTarihi: new Date().toISOString().slice(0,10),
          skt: kalem.skt || "", not
        });
        await rafHareketiKaydet({
          rafId: hedefRafId, rafAd: hedefRaf.ad, tip: "giris",
          stokKodu: kalem.stokKodu, ad: kalem.ad,
          miktar: cikanMiktar, palet: cikanPalet, birim: kalem.birim,
          yapan: mevcutKullanici.ad || mevcutKullanici.uid,
          not: `${raf?.ad || ""}dan taşındı. ${not}`
        });
        toast(`✅ ${kacisEt(hedefRaf.ad)} rafına taşındı.`, "success");
      }
    } else {
      toast(tip === "cikis" ? "Raftan çıkarıldı." : "Fire kaydedildi.", "success");
    }
    kapat();
  };
}

/* ---- Hareket Geçmişi ---- */
document.getElementById("hareketGecmisBtn").addEventListener("click", async () => {
  const root = document.getElementById("modalRoot");
  root.innerHTML = `<div class="modal-backdrop"><div class="modal"><div class="empty-state__icon">⏳</div><p>Yükleniyor…</p></div></div>`;
  try {
    const hareketler = await rafHareketleriniGetir(50);
    root.innerHTML = `
      <div class="modal-backdrop" data-role="backdrop">
        <div class="modal" style="max-width:600px;">
          <h3>📋 Son 50 Hareket</h3>
          <div style="max-height:60vh;overflow-y:auto;">
            ${hareketler.length === 0 ? "<p>Hareket yok.</p>" : hareketler.map((h) => {
              const tarih = h.tarih?.toDate?.()?.toLocaleString("tr-TR") || "—";
              const tipEtiketi = ({ giris: "✅ Giriş", cikis: "↗ Çıkış", tasima: "🔄 Taşıma", kat_degisimi: "↕ Kat değişimi", fire: "🔥 Fire",
                iade: "↩ İade edildi", iade_ayrildi: "↩ İadeye ayrıldı", iade_vazgecildi: "↩ İadeden vazgeçildi" })[h.tip] || h.tip;
              return `
                <div class="hareket-satir">
                  <div style="min-width:80px;">
                    <span class="hareket-tip ${h.tip}">${tipEtiketi}</span>
                  </div>
                  <div style="flex:1;">
                    <div style="font-weight:600;">${kacisEt(h.ad)}</div>
                    <div style="font-size:11px;color:var(--color-ink-soft);">
                      ${kacisEt(h.rafAd)} · ${sayiBicimle(h.miktar)} ${kacisEt(h.birim)} · ${h.palet || 0} palet
                      ${h.not ? " · " + kacisEt(h.not) : ""}
                    </div>
                  </div>
                  <div style="font-size:11px;color:var(--color-ink-soft);text-align:right;">
                    ${kacisEt(h.yapan)}<br>${tarih}
                  </div>
                </div>`;
            }).join("")}
          </div>
          <div class="modal__actions">
            <button class="btn btn-primary" data-role="kapat">Kapat</button>
          </div>
        </div>
      </div>`;
    root.querySelector('[data-role="kapat"]').onclick = () => { root.innerHTML = ""; };
    root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") root.innerHTML = ""; };
  } catch (err) {
    console.error(err);
    toast("Hareketler yüklenemedi.", "error");
    root.innerHTML = "";
  }
});

/* ---- Excel Export ---- */
document.getElementById("excelBtn").addEventListener("click", async () => {
  try {
    const raflar = await tumRaflariGetir();
    const wb = window.XLSX.utils.book_new();

    // Raf özeti sayfası
    const ozetSatirlar = [["Raf Adı", "Kat", "Bölme", "Kapasite (palet)", "Dolu (palet)", "Boş (palet)", "Doluluk %"]];
    raflar.forEach((r) => {
      const { kullanilanPalet, kapasite, oran, bosKalan } = dolulukHesapla(r);
      ozetSatirlar.push([r.ad, r.kat, r.bolme, kapasite, kullanilanPalet, bosKalan, Math.round(oran * 100) + "%"]);
    });
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ozetSatirlar), "Raf Özeti");

    // Ürün envanteri sayfası
    const envSatirlar = [["Raf", "Kat", "Bölme", "Stok Kodu", "Ürün Adı", "Miktar", "Birim", "Palet", "Cari", "Giriş Tarihi", "SKT", "Not"]];
    raflar.forEach((r) => {
      const kalemler = rafKalemleriMap.get(r.id) || [];
      kalemler.forEach((k) => {
        envSatirlar.push([r.ad, k.kat || "—", k.bolme || "—", k.stokKodu || "—", k.ad, k.miktar, k.birim, k.palet || 0, k.cari || "—", k.girisTarihi || "—", k.skt || "—", k.not || ""]);
      });
    });
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(envSatirlar), "Ürün Envanteri");

    const tarih = new Date().toLocaleDateString("tr-TR").replace(/\./g, "-");
    window.XLSX.writeFile(wb, `raf_envanteri_${tarih}.xlsx`);
    toast("Excel indirildi.", "success");
  } catch (err) {
    console.error(err);
    toast("Excel oluşturulamadı.", "error");
  }
});


/* ============================================================================
   İADE EDİLECEK ÜRÜNLER
   Raftaki bir ürün (ya da bir kısmı) "iadeye ayrılır": rafta kalır ama işaretlidir;
   eksikler/toplama önermez. Firma alınca "İade edildi" -> raftan düşer, hareket kaydı tutulur.
   ============================================================================ */
const IADE_NEDEN = ["Hasarlı / ezik", "SKT geçti", "SKT yakın", "Yanlış ürün geldi", "Kalite sorunu", "Fazla geldi", "Diğer"];
const tumIadeler = () => {
  const l = [];
  rafListesi.forEach((r) => (rafKalemleriMap.get(r.id) || []).forEach((k) => { if (k.iade) l.push({ raf: r, k }); }));
  return l.sort((a, b) => String(a.k.iade.firma || "").localeCompare(String(b.k.iade.firma || ""), "tr") || String(a.k.iade.tarih || "").localeCompare(String(b.k.iade.tarih || "")));
};
function iadeSayacGuncelle() {
  const el = document.getElementById("iadeSayac"); if (!el) return;
  const n = tumIadeler().length;
  el.textContent = n; el.classList.toggle("u-hidden", !n);
}

function iadeAyirModalAc(rafId, kalemId) {
  const raf = rafListesi.find((r) => r.id === rafId);
  const kalem = (rafKalemleriMap.get(rafId) || []).find((k) => k.id === kalemId);
  if (!kalem) return;
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop"><div class="modal">
      <h3>↩ İadeye ayır — ${kacisEt(kalem.ad)}</h3>
      <p style="font-size:13px;">${kacisEt(raf?.ad || "")}${kalem.kat ? ` · Kat ${kalem.kat} / Böl.${kalem.bolme}` : ""} · rafta <b>${sayiBicimle(kalem.miktar)} ${kacisEt(kalem.birim)}</b>${kalem.skt ? ` · SKT ${kacisEt(kalem.skt)}` : ""}</p>
      <div class="field"><label>Neden</label><select class="select" id="iNeden">${IADE_NEDEN.map((n) => `<option ${kalem.skt && n === "SKT geçti" && kalem.skt < new Date().toISOString().slice(0, 10) ? "selected" : ""}>${n}</option>`).join("")}</select></div>
      <div class="field"><label>İade edilecek firma</label><input class="input" id="iFirma" value="${kacisEt(kalem.cari || "")}" placeholder="Tedarikçi / cari adı" /></div>
      <div class="field"><label>İade miktarı (${kacisEt(kalem.birim)})</label><input class="input" id="iMiktar" inputmode="decimal" value="${kalem.miktar}" />
        <div class="u-text-soft" style="font-size:12px;margin-top:4px;">Bir kısmı iade ediliyorsa o miktarı yazın; kalan ürün rafta normal stok olarak kalır.</div></div>
      <div class="field"><label>Not</label><input class="input" id="iNot" placeholder="Örn. 3 koli ezik, fotoğraf çekildi" /></div>
      <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-danger" data-role="tamam">↩ İadeye ayır</button></div>
    </div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="tamam"]').onclick = async (ev) => {
    const miktar = ondalikOku(document.getElementById("iMiktar").value);
    if (!(miktar > 0)) { toast("İade miktarını girin.", "error"); return; }
    if (miktar > (Number(kalem.miktar) || 0) + 0.0001) { toast("Raftaki miktardan fazla olamaz.", "error"); return; }
    const iade = {
      neden: document.getElementById("iNeden").value, firma: document.getElementById("iFirma").value.trim(),
      not: document.getElementById("iNot").value.trim(), isaretleyen: mevcutKullanici.ad || mevcutKullanici.uid,
      tarih: new Date().toISOString()
    };
    ev.target.disabled = true;
    try {
      const tamami = miktar >= (Number(kalem.miktar) || 0) - 0.0001;
      if (tamami) {
        await rafKalemiGuncelle(rafId, kalemId, { iade });
      } else {
        // Bir kısmı: rafta ayrı satır olarak (aynı kat/bölme) işaretlenir, palet normal stokta kalır
        await rafKalemiGuncelle(rafId, kalemId, { miktar: Math.round(((Number(kalem.miktar) || 0) - miktar) * 1000) / 1000 });
        const yeni = await rafKalemiEkle(rafId, {
          ad: kalem.ad, stokKodu: kalem.stokKodu || "", cari: kalem.cari || "", miktar, birim: kalem.birim, palet: 0,
          kat: kalem.kat || "", bolme: kalem.bolme || "", girisTarihi: kalem.girisTarihi || "", skt: kalem.skt || "", not: kalem.not || ""
        });
        await rafKalemiGuncelle(rafId, yeni.id, { iade, kat: kalem.kat || 0, bolme: kalem.bolme || 0, ...(kalem.paletGrup ? { paletGrup: kalem.paletGrup } : {}) });
      }
      await rafHareketiKaydet({ rafId, rafAd: raf?.ad, tip: "iade_ayrildi", stokKodu: kalem.stokKodu, ad: kalem.ad, miktar, palet: 0, birim: kalem.birim,
        yapan: mevcutKullanici.ad || mevcutKullanici.uid, not: [iade.neden, iade.firma, iade.not].filter(Boolean).join(" · ") });
      toast("↩ İadeye ayrıldı.", "success");
      kapat();
    } catch (e) { ev.target.disabled = false; toast("Kaydedilemedi: " + (e.message || e), "error"); }
  };
}

function iadeSonucModalAc(rafId, kalemId) {
  const raf = rafListesi.find((r) => r.id === rafId);
  const kalem = (rafKalemleriMap.get(rafId) || []).find((k) => k.id === kalemId);
  if (!kalem?.iade) return;
  const i = kalem.iade;
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop"><div class="modal">
      <h3>↩ İade — ${kacisEt(kalem.ad)}</h3>
      <p style="font-size:13px;">${kacisEt(raf?.ad || "")}${kalem.kat ? ` · Kat ${kalem.kat} / Böl.${kalem.bolme}` : ""} · <b>${sayiBicimle(kalem.miktar)} ${kacisEt(kalem.birim)}</b><br>
        ${kacisEt(i.neden || "")}${i.firma ? " · " + kacisEt(i.firma) : ""}${i.not ? " · " + kacisEt(i.not) : ""}<br>
        <span class="u-text-soft">${kacisEt(i.isaretleyen || "")} · ${i.tarih ? new Date(i.tarih).toLocaleString("tr-TR") : ""}</span></p>
      <div class="field"><label>İade irsaliye / belge no</label><input class="input" id="iBelge" placeholder="İsteğe bağlı" /></div>
      <div class="field"><label>Teslim alan (firma / şoför)</label><input class="input" id="iAlan" placeholder="İsteğe bağlı" /></div>
      <div class="modal__actions" style="justify-content:space-between;">
        <button class="btn btn-ghost" data-role="geri">İadeden vazgeç</button>
        <span><button class="btn btn-ghost" data-role="iptal">Kapat</button> <button class="btn btn-danger" data-role="tamam">✓ İade edildi (raftan düş)</button></span>
      </div>
    </div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="geri"]').onclick = async () => {
    try {
      await rafKalemiGuncelle(rafId, kalemId, { iade: null });
      await rafHareketiKaydet({ rafId, rafAd: raf?.ad, tip: "iade_vazgecildi", stokKodu: kalem.stokKodu, ad: kalem.ad, miktar: kalem.miktar, palet: 0, birim: kalem.birim,
        yapan: mevcutKullanici.ad || mevcutKullanici.uid, not: "İadeden vazgeçildi; normal stoğa döndü" });
      toast("Normal stoğa döndü.", "info"); kapat();
    } catch (e) { toast(e.message || String(e), "error"); }
  };
  root.querySelector('[data-role="tamam"]').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      const belge = document.getElementById("iBelge").value.trim(), alan = document.getElementById("iAlan").value.trim();
      await rafHareketiKaydet({ rafId, rafAd: raf?.ad, tip: "iade", stokKodu: kalem.stokKodu, ad: kalem.ad, miktar: kalem.miktar, palet: Number(kalem.palet) || 0, birim: kalem.birim,
        yapan: mevcutKullanici.ad || mevcutKullanici.uid,
        not: [`İade edildi → ${i.firma || "firma"}`, i.neden, belge ? "Belge " + belge : "", alan ? "Teslim alan " + alan : ""].filter(Boolean).join(" · ") });
      // karışık paletteyse palet sayısı kalan ürüne geçer
      if (kalem.paletGrup && grupUyeleri(rafId, kalem).length > 1) await paletiDevret(rafId, kalem, Number(kalem.palet) || 0);
      await rafKalemiSil(rafId, kalemId);
      toast("✓ İade edildi, raftan düştü.", "success"); kapat();
    } catch (e) { ev.target.disabled = false; toast(e.message || String(e), "error"); }
  };
}

function renderIade() {
  const el = document.getElementById("iadeListe"); if (!el) return;
  const l = tumIadeler();
  if (!l.length) { el.innerHTML = '<div class="empty-state"><div class="empty-state__title">İade bekleyen ürün yok</div><div class="empty-state__text">Raflar sekmesinde ürünün yanındaki ↩ düğmesiyle iadeye ayırabilirsiniz.</div></div>'; return; }
  const gruplar = new Map();
  l.forEach((x) => { const f = x.k.iade.firma || "Firma yazılmamış"; if (!gruplar.has(f)) gruplar.set(f, []); gruplar.get(f).push(x); });
  el.innerHTML = [...gruplar].map(([firma, xs]) => `
    <div class="card card-pad" style="margin-bottom:12px;">
      <div style="font-weight:700;margin-bottom:8px;display:flex;gap:8px;align-items:center;">${kacisEt(firma)} <span class="badge badge-red">${xs.length} kalem</span></div>
      <div class="table-wrap" style="display:block"><table class="data-table"><thead><tr><th>Ürün</th><th>Raf / konum</th><th>Miktar</th><th>Neden</th><th>Ayıran</th><th></th></tr></thead><tbody>
      ${xs.map(({ raf, k }) => `<tr>
        <td><b>${kacisEt(k.ad)}</b><div class="cell-code">${kacisEt(k.stokKodu || "")}${k.skt ? " · SKT " + kacisEt(k.skt) : ""}</div></td>
        <td>${kacisEt(raf.ad)}${k.kat ? ` · K${k.kat}/B${k.bolme}` : ""}</td>
        <td>${sayiBicimle(k.miktar)} ${kacisEt(k.birim)}</td>
        <td>${kacisEt(k.iade.neden || "")}${k.iade.not ? `<div class="u-text-soft" style="font-size:11.5px">${kacisEt(k.iade.not)}</div>` : ""}</td>
        <td style="font-size:12px">${kacisEt(k.iade.isaretleyen || "")}<br>${k.iade.tarih ? new Date(k.iade.tarih).toLocaleDateString("tr-TR") : ""}</td>
        <td><button class="btn btn-danger btn-sm" data-iadesonuc="${k.id}" data-iaderaf="${raf.id}">İade edildi / vazgeç</button></td></tr>`).join("")}
      </tbody></table></div>
    </div>`).join("");
  el.querySelectorAll("[data-iadesonuc]").forEach((b) => b.addEventListener("click", () => iadeSonucModalAc(b.dataset.iaderaf, b.dataset.iadesonuc)));
}
document.getElementById("iadeExcelBtn")?.addEventListener("click", () => {
  if (!window.XLSX) { toast("Excel kütüphanesi yüklenemedi.", "error"); return; }
  const satir = [["Firma", "Stok Kodu", "Ürün", "Miktar", "Birim", "Raf", "Kat", "Bölme", "SKT", "Neden", "Not", "Ayıran", "Tarih"]];
  tumIadeler().forEach(({ raf, k }) => satir.push([k.iade.firma || "", k.stokKodu || "", k.ad, k.miktar, k.birim, raf.ad, k.kat || "", k.bolme || "", k.skt || "",
    k.iade.neden || "", k.iade.not || "", k.iade.isaretleyen || "", k.iade.tarih ? new Date(k.iade.tarih).toLocaleDateString("tr-TR") : ""]));
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(satir), "İade Bekleyenler");
  window.XLSX.writeFile(wb, `iade_bekleyenler_${new Date().toLocaleDateString("tr-TR").replace(/\./g, "-")}.xlsx`);
});

/* ---- Tüm ürünler (envanter) sekmesi ---- */
function renderEnvanter() {
  const govde = document.getElementById("envanterTablosu"); if (!govde) return;
  const ara = (document.getElementById("envanterAra")?.value || "").trim().toLocaleLowerCase("tr");
  const l = [];
  rafListesi.forEach((r) => (rafKalemleriMap.get(r.id) || []).forEach((k) => l.push({ r, k })));
  const f = l.filter(({ r, k }) => !ara || [k.ad, k.stokKodu, r.ad].some((x) => String(x || "").toLocaleLowerCase("tr").includes(ara)))
    .sort((a, b) => String(a.k.ad || "").localeCompare(String(b.k.ad || ""), "tr"));
  govde.innerHTML = f.map(({ r, k }) => `<tr${k.iade ? ' style="background:var(--color-red-bg)"' : ""}><td class="cell-code">${kacisEt(k.stokKodu || "—")}</td>
    <td>${kacisEt(k.ad)}${k.iade ? ' <span class="badge badge-red" style="font-size:10.5px">↩ iade</span>' : ""}</td><td>${kacisEt(r.ad)}</td>
    <td>${k.kat ? `K${k.kat}/B${k.bolme}` : "—"}</td><td>${sayiBicimle(k.miktar)}</td><td>${kacisEt(k.birim || "")}</td><td>${k.palet || 0}</td>
    <td>${kacisEt(k.skt || "—")}</td><td>${kacisEt(k.girisTarihi || "—")}</td></tr>`).join("") || '<tr><td colspan="9" class="u-text-soft">Kayıt yok.</td></tr>';
  const kartlar = document.getElementById("envanterKartlar");
  if (kartlar) kartlar.innerHTML = f.map(({ r, k }) => `<div class="row-card${k.iade ? " row-missing" : ""}"><div class="row-card__top"><div><div class="row-card__name">${kacisEt(k.ad)}${k.iade ? " ↩" : ""}</div>
    <div class="row-card__code">${kacisEt(k.stokKodu || "")}</div></div><div><b>${sayiBicimle(k.miktar)}</b> ${kacisEt(k.birim || "")}</div></div>
    <div class="row-card__grid"><div><div class="row-card__label">Raf</div>${kacisEt(r.ad)}</div><div><div class="row-card__label">Konum</div>${k.kat ? `K${k.kat}/B${k.bolme}` : "—"}</div>
    <div><div class="row-card__label">Palet</div>${k.palet || 0}</div><div><div class="row-card__label">SKT</div>${kacisEt(k.skt || "—")}</div></div></div>`).join("");
}
document.getElementById("envanterAra")?.addEventListener("input", () => renderEnvanter());
