// ============================================================================
// YÖNETİM PANELİ MANTIĞI
// ============================================================================
import { auth, signOut, sayfaKorumasi } from "./firebase.js";
import { kullanicilariDinle, kullaniciOlustur, kullaniciRolGuncelle, kullaniciSil } from "./kullanici-yonetimi.js";
import { katalogDinle, katalogUrunEkle, katalogUrunGuncelle, katalogUrunSil, tumSiparisleriGetir, teslimatDegerlendir, gunlukOzetGetir, alanlariDinle, alanOlustur, alanSil, siparisAlanAta,
  fabrikaSiparisiOlustur, fabrikaSiparisleriniDinle, fabrikaSiparisiTeslimAl, fabrikaSiparisiIptal } from "./veri.js?v=20261210";
import { arayuzHazirla, toast, onayIste, kacisEt, tarihBicimle, ondalikOku, sayiBicimle } from "./utils.js";

arayuzHazirla();

// Mikro ↔ depo stok karşılaştırma sayfasına bağlantı
(() => {
  const nav = document.getElementById("topNav") || document.querySelector(".topbar__nav");
  if (nav && !nav.querySelector('a[href="stok-karsilastir.html"]')) {
    const a = document.createElement("a");
    a.className = "topbar__link"; a.href = "stok-karsilastir.html"; a.textContent = "⚖ Karşılaştır";
    nav.appendChild(a);
  }
  if (nav && !nav.querySelector('a[href="isi.html"]')) {
    const b = document.createElement("a");
    b.className = "topbar__link"; b.href = "isi.html"; b.textContent = "🔥 Isı Haritası";
    nav.appendChild(b);
  }
  if (nav && !nav.querySelector('a[href="ikiz.html"]')) {
    const c = document.createElement("a");
    c.className = "topbar__link"; c.href = "ikiz.html"; c.textContent = "🧊 Depo 3D";
    nav.appendChild(c);
  }
  if (nav && !nav.querySelector('a[href="transferler.html"]')) {
    const t = document.createElement("a");
    t.className = "topbar__link"; t.href = "transferler.html"; t.textContent = "🔁 Transfer · İade · Firma";
    nav.appendChild(t);
  }
  if (nav && !nav.querySelector('a[href="fabrika-uretim.html"]')) {
    const u = document.createElement("a");
    u.className = "topbar__link"; u.href = "fabrika-uretim.html"; u.textContent = "🏭 Fabrika Üretim";
    nav.appendChild(u);
  }
  if (nav && !nav.querySelector('a[href="mal-kabul.html"]')) {
    const m = document.createElement("a");
    m.className = "topbar__link"; m.href = "mal-kabul.html"; m.textContent = "📥 Mal Kabul";
    nav.appendChild(m);
  }
  if (nav && !nav.querySelector('a[href="genel-sayim.html"]')) {
    const g = document.createElement("a");
    g.className = "topbar__link"; g.href = "genel-sayim.html"; g.textContent = "📋 Genel Sayım";
    nav.appendChild(g);
  }
  if (nav && !nav.querySelector('a[href="faturalar.html"]')) {
    const f = document.createElement("a");
    f.className = "topbar__link"; f.href = "faturalar.html"; f.textContent = "🧾 Fatura Talepleri";
    nav.appendChild(f);
  }
})();

// Günlük sayım sayfasına bağlantı
(() => {
  const nav = document.getElementById("topNav");
  if (nav && !nav.querySelector('a[href="sayim.html"]')) {
    const yonetim = nav.querySelector('a[href="admin.html"]');
    const a = document.createElement("a");
    a.className = "topbar__link"; a.href = "sayim.html"; a.textContent = "Sayım";
    nav.insertBefore(a, yonetim || null);
  }
})();

// Sadece izin verilen şubelerin göreceği reyonlar (sube-combined.js ile aynı liste)
const KISITLI_REYONLAR = ["ADA"];
function reyonIzinKutulari(k) {
  return KISITLI_REYONLAR.map((r) => `
    <label style="display:flex;align-items:center;gap:6px;margin-top:6px;cursor:pointer;font-size:12.5px;">
      <input type="checkbox" data-reyon-izin="${r}" ${(k.reyonIzinleri || []).includes(r) ? "checked" : ""} style="width:14px;height:14px;" />
      ${r} reyonunu görsün
    </label>`).join("");
}

const ROL_ETIKETI = { toplayici: "Toplayıcı", kontrolor: "Kontrolör", admin: "Admin", sube: "Şube", surucu: "Sürücü", depocu: "Depocu", paletci: "Paletçi", uretici: "Üretici", fabrika: "Fabrika" };
const HATA_MESAJLARI = {
  "auth/email-already-in-use": "Bu e-posta adresiyle zaten bir hesap var.",
  "auth/invalid-email": "E-posta adresi geçerli değil.",
  "auth/weak-password": "Şifre en az 6 karakter olmalı."
};

let mevcutKullanici = null;
let kullaniciListesi = [];
let katalogListesi = [];

sayfaKorumasi(["admin"], (kullanici) => {
  mevcutKullanici = kullanici;
  document.getElementById("kullaniciAdi").textContent = kullanici.ad || kullanici.uid;
  document.getElementById("rolEtiketi").textContent = kullanici.rol;
  // Günlük özet hemen yükle
  gunlukOzetGetir().then((ozet) => {
    document.getElementById("ozSiparis").textContent = ozet.toplamSiparis;
    document.getElementById("ozTamamlanan").textContent = ozet.tamamlanan;
    document.getElementById("ozBekleyen").textContent = ozet.bekleyen;
    document.getElementById("ozKg").textContent = ozet.toplamKg ? Math.round(ozet.toplamKg).toLocaleString("tr-TR") : "0";
    document.getElementById("ozEksik").textContent = ozet.toplamEksik;
  }).catch(console.error);
  kullanicilariDinle((liste) => {
    kullaniciListesi = liste.sort((a, b) => (a.ad || "").localeCompare(b.ad || ""));
    renderKullanicilar();
    gunlukOzetGoster(liste);
  });
  katalogDinle((liste) => {
    katalogListesi = liste;
    renderKatalog();
  });
  fabrikaSiparisleriniDinle((liste) => { fabrikaSiparisleri = liste; renderFabrikaSiparisleri(); });
});

/* ---------------- Sekme geçişi ---------------- */
document.querySelectorAll("[data-sekme]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-sekme]").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    const aktif = btn.dataset.sekme;
    document.getElementById("kullaniciBloku").classList.toggle("u-hidden", aktif !== "kullanici");
    document.getElementById("katalogBloku").classList.toggle("u-hidden", aktif !== "katalog");
    document.getElementById("teslimatBloku").classList.toggle("u-hidden", aktif !== "teslimat");
    document.getElementById("aracBloku").classList.toggle("u-hidden", aktif !== "arac");
    document.getElementById("alanlarBloku").classList.toggle("u-hidden", aktif !== "alanlar");
    document.getElementById("fabrikaBloku").classList.toggle("u-hidden", aktif !== "fabrika");
    if (aktif === "alanlar") renderAlanlar();
  });
});

document.getElementById("cikisBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "index.html";
});

function renderKullanicilar() {
  const tbody = document.getElementById("kullaniciTabloGovde");
  const kartGovde = document.getElementById("kullaniciKartGovde");
  const bos = document.getElementById("bosDurum");

  if (kullaniciListesi.length === 0) {
    tbody.innerHTML = "";
    kartGovde.innerHTML = "";
    bos.classList.remove("u-hidden");
    return;
  }
  bos.classList.add("u-hidden");

  tbody.innerHTML = kullaniciListesi.map(satirHtml).join("");
  kartGovde.innerHTML = kullaniciListesi.map(kartHtml).join("");
  baglaOlaylar(tbody);
  baglaOlaylar(kartGovde);
}

function rolSelectHtml(k) {
  const kendisi = k.uid === mevcutKullanici.uid;
  return `
    <select class="select" data-rol="rolSec" style="min-width:120px;" ${kendisi ? "disabled title=\"Kendi rolünüzü buradan değiştiremezsiniz\"" : ""}>
      ${Object.entries(ROL_ETIKETI).map(([deger, etiket]) =>
        `<option value="${deger}" ${k.rol === deger ? "selected" : ""}>${etiket}</option>`).join("")}
    </select>`;
}

function satirHtml(k) {
  const subeAdiGoster = k.rol === "sube";
  return `
    <tr data-uid="${k.uid}">
      <td>${kacisEt(k.ad)}</td>
      <td class="cell-code">${kacisEt(k.eposta)}</td>
      <td>
        ${rolSelectHtml(k)}
        ${subeAdiGoster ? `
          <input class="input" data-rol="subeAdi" value="${kacisEt(k.subeAdi || "")}" placeholder="Şube adı…" style="margin-top:4px;font-size:12.5px;" />
          <input class="input" data-rol="adres" value="${kacisEt(k.adres || "")}" placeholder="Adres…" style="margin-top:4px;font-size:12.5px;" />
          <input class="input" data-rol="telefon" value="${kacisEt(k.telefon || "")}" placeholder="Telefon…" style="margin-top:4px;font-size:12.5px;" />
          <div style="display:flex;gap:4px;margin-top:4px;">
            <input class="input" data-rol="lat" value="${k.lat || ""}" placeholder="Enlem (örn. 39.9)" style="font-size:12.5px;" />
            <input class="input" data-rol="lng" value="${k.lng || ""}" placeholder="Boylam (örn. 32.8)" style="font-size:12.5px;" />
          </div>
          <label style="display:flex;align-items:center;gap:6px;margin-top:6px;cursor:pointer;font-size:12.5px;">
            <input type="checkbox" data-rol="franchisee" ${k.franchisee ? "checked" : ""} style="width:14px;height:14px;" />
            Franchise kullanıcısı
          </label>
          ${reyonIzinKutulari(k)}` : ""}
      </td>
      <td>${tarihBicimle(k.olusturulmaTarihi)}</td>
      <td>${k.uid === mevcutKullanici.uid ? "" : `<button class="btn btn-danger btn-sm" data-rol="sil">Sil</button>`}</td>
    </tr>`;
}

function kartHtml(k) {
  return `
    <div class="row-card" data-uid="${k.uid}">
      <div class="row-card__top">
        <div>
          <div class="row-card__name">${kacisEt(k.ad)}</div>
          <div class="row-card__code">${kacisEt(k.eposta)}</div>
        </div>
        <span class="badge badge-gray">${ROL_ETIKETI[k.rol] || k.rol}</span>
        ${k.franchisee ? '<span class="badge badge-blue" style="font-size:10px;">Franchise</span>' : ""}
      </div>
      <div class="field" style="margin-top:10px;">
        <label class="row-card__label">Rol</label>
        ${rolSelectHtml(k)}
      </div>
      ${k.rol === "sube" ? `
      <div class="field">
        <label class="row-card__label">Şube Adı</label>
        <input class="input" data-rol="subeAdi" value="${kacisEt(k.subeAdi || "")}" placeholder="Şube adı…" style="font-size:12.5px;" />
        ${reyonIzinKutulari(k)}
      </div>` : ""}
      <div class="row-card__actions">
        ${k.uid === mevcutKullanici.uid ? "" : `<button class="btn btn-danger btn-sm" data-rol="sil">Sil</button>`}
      </div>
    </div>`;
}

function baglaOlaylar(kapsayici) {
  kapsayici.querySelectorAll("[data-uid]").forEach((satir) => {
    const uid = satir.dataset.uid;
    const rolSec = satir.querySelector('[data-rol="rolSec"]');
    if (rolSec) {
      rolSec.addEventListener("change", async () => {
        const subeAdi = satir.querySelector('[data-rol="subeAdi"]')?.value?.trim() || "";
        await kullaniciRolGuncelle(uid, rolSec.value, rolSec.value === "sube" && subeAdi ? { subeAdi } : {});
        toast("Rol güncellendi.", "success");
      });
    }
    const subeAdiInput = satir.querySelector('[data-rol="subeAdi"]');
    if (subeAdiInput) {
      const saveSubeFields = async () => {
        const patch = {
          subeAdi: satir.querySelector('[data-rol="subeAdi"]')?.value?.trim() || "",
          adres: satir.querySelector('[data-rol="adres"]')?.value?.trim() || "",
          telefon: satir.querySelector('[data-rol="telefon"]')?.value?.trim() || "",
          lat: parseFloat(satir.querySelector('[data-rol="lat"]')?.value) || null,
          lng: parseFloat(satir.querySelector('[data-rol="lng"]')?.value) || null,
        };
        await kullaniciRolGuncelle(uid, "sube", patch);
        toast("Şube bilgileri güncellendi.", "success");
      };
      satir.querySelectorAll('[data-rol="subeAdi"],[data-rol="adres"],[data-rol="telefon"],[data-rol="lat"],[data-rol="lng"]')
        .forEach((inp) => inp.addEventListener("change", saveSubeFields));

      // Franchise toggle
      const franchiseeChk = satir.querySelector('[data-rol="franchisee"]');
      if (franchiseeChk) {
        franchiseeChk.addEventListener("change", async () => {
          await kullaniciRolGuncelle(uid, "sube", { franchisee: franchiseeChk.checked });
          toast(franchiseeChk.checked ? "Franchise olarak işaretlendi." : "Franchise kaldırıldı.", "success");
        });
      }
    }
    // Kısıtlı reyon izinleri (ADA vb.)
    satir.querySelectorAll("[data-reyon-izin]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        const k = kullaniciListesi.find((x) => x.uid === uid) || {};
        const set = new Set(k.reyonIzinleri || []);
        cb.checked ? set.add(cb.dataset.reyonIzin) : set.delete(cb.dataset.reyonIzin);
        k.reyonIzinleri = [...set];
        try {
          await kullaniciRolGuncelle(uid, "sube", { reyonIzinleri: k.reyonIzinleri });
          toast(`${cb.dataset.reyonIzin} reyonu ${cb.checked ? "açıldı" : "kapatıldı"}.`, "success");
        } catch (err) { cb.checked = !cb.checked; toast("Kaydedilemedi: " + (err.code || err.message), "error"); }
      });
    });
    const silBtn = satir.querySelector('[data-rol="sil"]');
    if (silBtn) {
      silBtn.addEventListener("click", async () => {
        const k = kullaniciListesi.find((x) => x.uid === uid);
        const onay = await onayIste({
          baslik: "Kullanıcı Erişimi Kaldırılsın mı?",
          metin: `${k ? k.ad : "Bu kullanıcının"} uygulamaya giriş yetkisi kaldırılacak. (Not: Authentication hesabı silinmez, sadece rol kaldırılır — tamamen silmek için Firebase konsolu gerekir.)`,
          onayMetni: "Erişimi Kaldır",
          tehlikeli: true
        });
        if (!onay) return;
        await kullaniciSil(uid);
        toast("Kullanıcının erişimi kaldırıldı.", "success");
      });
    }
  });
}

/* ---------------- Yeni kullanıcı oluşturma ---------------- */
function yeniKullaniciModalAc() {
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>Yeni Kullanıcı Ekle</h3>
        <div class="field"><label>Ad Soyad</label><input class="input" id="ykAd" /></div>
        <div class="field"><label>E-posta</label><input class="input" type="email" id="ykEposta" /></div>
        <div class="field"><label>Geçici Şifre (en az 6 karakter)</label><input class="input" type="text" id="ykSifre" /></div>
        <div class="field">
          <label>Rol</label>
          <select class="select" id="ykRol">
            <option value="toplayici">Toplayıcı</option>
            <option value="kontrolor">Kontrolör</option>
            <option value="sube">Şube</option>
            <option value="surucu">Sürücü</option>
            <option value="depocu">Depocu</option>
            <option value="paletci">Paletçi</option>
            <option value="uretici">Üretici</option>
            <option value="fabrika">Fabrika</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div class="field" id="ykSubeAdiAlani">
          <label>Şube Adı</label>
          <input class="input" id="ykSubeAdi" placeholder="Örn. Bozüyük Şubesi" />
        </div>
        <div class="field u-hidden" id="ykFranchiseAlani">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:500;">
            <input type="checkbox" id="ykFranchise" style="width:16px;height:16px;" />
            Franchise kullanıcısı
          </label>
          <p style="font-size:12px;color:var(--color-ink-soft);margin:4px 0 0 24px;">
            Franchise kullanıcılar sipariş verebilir ancak toplanıyor/kontrol gibi iç durumları görmez.
          </p>
        </div>
        <div class="field u-hidden" id="ykPlakaAlani">
          <label>Araç Plakası</label>
          <input class="input" id="ykPlaka" placeholder="Örn. 34 ABC 123" />
        </div>
        <p style="font-size:12px;">Bu e-posta ve şifreyi ilgili kişiye siz iletmeniz gerekiyor.</p>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="onay">Oluştur</button>
        </div>
      </div>
    </div>`;
  const rolSec = root.querySelector("#ykRol");
  const subeAdiAlani = root.querySelector("#ykSubeAdiAlani");
  const guncelle = () => {
    const subeMi = rolSec.value === "sube";
    subeAdiAlani.classList.toggle("u-hidden", !subeMi);
    root.querySelector("#ykFranchiseAlani").classList.toggle("u-hidden", !subeMi);
    root.querySelector("#ykPlakaAlani").classList.toggle("u-hidden", rolSec.value !== "surucu");
  };
  rolSec.addEventListener("change", guncelle);
  guncelle();
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="onay"]').onclick = async () => {
    const ad = document.getElementById("ykAd").value.trim();
    const eposta = document.getElementById("ykEposta").value.trim();
    const sifre = document.getElementById("ykSifre").value;
    const rol = document.getElementById("ykRol").value;
    const subeAdi = document.getElementById("ykSubeAdi").value.trim();
    const franchisee = document.getElementById("ykFranchise")?.checked || false;
    if (!ad || !eposta || sifre.length < 6) {
      toast("Lütfen ad, e-posta girin ve en az 6 karakterli bir şifre belirleyin.", "error");
      return;
    }
    const plaka = document.getElementById("ykPlaka")?.value?.trim() || "";
    if (rol === "sube" && !subeAdi) { toast("Şube rolü için şube adı girilmeli.", "error"); return; }
    if (rol === "surucu" && !plaka) { toast("Sürücü rolü için plaka girilmeli.", "error"); return; }
    try {
      const ekstraAlanlar = rol === "sube" ? { subeAdi, franchisee } : rol === "surucu" ? { plaka } : {};
      await kullaniciOlustur({ ad, eposta, sifre, rol, ...ekstraAlanlar });
      kapat();
      toast(`${ad} eklendi.`, "success");
    } catch (err) {
      console.error(err);
      toast(HATA_MESAJLARI[err.code] || "Kullanıcı oluşturulurken hata oluştu.", "error");
    }
  };
}

document.getElementById("yeniKullaniciBtn2").addEventListener("click", yeniKullaniciModalAc);

/* ============================================================================
   KATALOG YÖNETİMİ
   ============================================================================ */
// Ürün bazında mağaza görünürlüğü: katalog.gorenSubeler = [şube uid, ...]  (boş = tüm mağazalar)
const katalogSecili = new Set();
// Görünürlük listesinde şubeler + fabrika (fabrika en üstte)
function subeKullanicilari() {
  return kullaniciListesi.filter((k) => k.rol === "sube" || k.rol === "fabrika")
    .sort((a, b) => (a.rol === "fabrika" ? 0 : 1) - (b.rol === "fabrika" ? 0 : 1) ||
      (a.subeAdi || a.ad || "").localeCompare(b.subeAdi || b.ad || "", "tr"));
}
function gorunurlukRozeti(u) {
  const l = Array.isArray(u.gorenSubeler) ? u.gorenSubeler : [];
  if (!l.length) return "";
  const adlar = l.map((uid) => { const k = kullaniciListesi.find((x) => x.uid === uid); return k ? (k.subeAdi || k.ad) : "?"; });
  return ` <span class="badge badge-amber" title="${kacisEt(adlar.join(", "))}">🔒 ${l.length} mağaza</span>`;
}
function gorunurlukSecimHtml(secili) {
  const sec = new Set(secili || []);
  const subeler = subeKullanicilari();
  return `
    <div class="field">
      <label>Hangi mağazalar görsün?</label>
      <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:13px;margin-bottom:6px;">
        <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="gorunurluk" value="hepsi" ${sec.size ? "" : "checked"} /> Tüm mağazalar</label>
        <label style="display:flex;gap:6px;align-items:center;"><input type="radio" name="gorunurluk" value="secili" ${sec.size ? "checked" : ""} /> Sadece seçtiğim mağazalar</label>
      </div>
      <div id="gorunurlukListe" class="${sec.size ? "" : "u-hidden"}" style="max-height:200px;overflow:auto;border:1px solid var(--color-border);border-radius:8px;padding:6px 10px;">
        ${subeler.map((k) => `<label style="display:flex;gap:8px;align-items:center;padding:4px 0;font-size:13px;">
          <input type="checkbox" data-gorur="${k.uid}" ${sec.has(k.uid) ? "checked" : ""} /> ${k.rol === "fabrika" ? "🏭 " : ""}${kacisEt(k.subeAdi || k.ad || k.uid)}
          ${k.franchisee ? '<span class="badge badge-gray" style="font-size:10px;">Franchise</span>' : ""}</label>`).join("") || "<div class='u-text-soft'>Şube kullanıcısı yok.</div>"}
      </div>
    </div>`;
}
function gorunurlukBagla(root) {
  root.querySelectorAll('input[name="gorunurluk"]').forEach((r) => r.addEventListener("change", () => {
    root.querySelector("#gorunurlukListe").classList.toggle("u-hidden", r.value !== "secili" || !r.checked);
  }));
}
function gorunurlukOku(root) {
  const mod = root.querySelector('input[name="gorunurluk"]:checked')?.value || "hepsi";
  if (mod === "hepsi") return [];
  return [...root.querySelectorAll("[data-gorur]:checked")].map((c) => c.dataset.gorur);
}

function renderKatalog() {
  const tbody = document.getElementById("katalogTabloGovde");
  const kartGovde = document.getElementById("katalogKartGovde");
  const bos = document.getElementById("katalogBosDurum");
  if (!tbody) return;

  // Kategori dropdown'ı güncelle
  const katSel = document.getElementById("katalogKategoriFiltre");
  if (katSel) {
    const kategoriler = [...new Set(katalogListesi.map((u) => (u.kategori || "").trim()).filter(Boolean))].sort();
    const mevcut = katSel.value;
    katSel.innerHTML = '<option value="">Tüm Kategoriler</option>' +
      kategoriler.map((k) => `<option value="${kacisEt(k)}">${kacisEt(k)}</option>`).join("");
    if (mevcut) katSel.value = mevcut;
  }

  // Filtrele
  const ara = (document.getElementById("katalogAraInput")?.value || "").toLowerCase().trim();
  const seciliKat = (document.getElementById("katalogKategoriFiltre")?.value || "").trim();
  const liste = katalogListesi.filter((u) => {
    const katEsles = !seciliKat || (u.kategori || "").trim() === seciliKat;
    const araEsles = !ara ||
      (u.ad || "").toLowerCase().includes(ara) ||
      (u.stokKodu || "").toLowerCase().includes(ara) ||
      (u.barkod || "").toLowerCase().includes(ara);
    return katEsles && araEsles;
  });

  if (liste.length === 0) {
    tbody.innerHTML = "";
    kartGovde.innerHTML = "";
    bos.classList.remove("u-hidden");
    return;
  }
  bos.classList.add("u-hidden");

  const thead = tbody.closest("table")?.querySelector("thead tr");
  if (thead && !thead.querySelector("#katalogHepsiSec")) {
    thead.insertAdjacentHTML("afterbegin", '<th style="width:28px;"><input type="checkbox" id="katalogHepsiSec" title="Listedekilerin hepsini seç" /></th>');
  }
  gorunurlukAracCubugu();
  tbody.innerHTML = liste.map((u) => `
    <tr data-uid="${u.id}">
      <td><input type="checkbox" data-ksec="${u.id}" ${katalogSecili.has(u.id) ? "checked" : ""} /></td>
      <td class="cell-code">${u.sira || "—"}</td>
      <td class="cell-code">${kacisEt(u.stokKodu || "—")}</td>
      <td class="cell-code">${kacisEt(u.barkod || "—")}</td>
      <td>${kacisEt(u.kategori || "—")}</td>
      <td>${kacisEt(u.ad)}</td>
      <td>${kacisEt(u.birim || "")}</td>
      <td>${u.minMiktar ? sayiBicimle(u.minMiktar) : "—"}</td>
      <td>${u.birimAgirlik ? sayiBicimle(u.birimAgirlik) + " KG" : "—"}</td>
      <td>${kacisEt(u.reyon || "")}</td>
      <td><span class="badge ${u.aktif === false ? "badge-gray" : "badge-green"}">${u.aktif === false ? "Pasif" : "Aktif"}</span>${gorunurlukRozeti(u)}</td>
      <td style="display:flex;gap:6px;">
        <button class="btn btn-ghost btn-sm" data-duzenle="${u.id}">Düzenle</button>
        <button class="btn btn-danger btn-sm" data-sil="${u.id}">Sil</button>
      </td>
    </tr>`).join("");

  kartGovde.innerHTML = liste.map((u) => `
    <div class="row-card" data-uid="${u.id}">
      <div class="row-card__top">
        <div>
          <div class="row-card__name">${kacisEt(u.ad)}</div>
          <div class="row-card__code">${kacisEt(u.birim || "")} · Min: ${u.minMiktar ? sayiBicimle(u.minMiktar) : "—"}</div>
        </div>
        <span class="badge ${u.aktif === false ? "badge-gray" : "badge-green"}">${u.aktif === false ? "Pasif" : "Aktif"}</span>${gorunurlukRozeti(u)}
      </div>
      <div class="row-card__actions">
        <label style="display:flex;gap:6px;align-items:center;font-size:12.5px;margin-right:auto;"><input type="checkbox" data-ksec="${u.id}" ${katalogSecili.has(u.id) ? "checked" : ""} /> Seç</label>
        <button class="btn btn-ghost btn-sm" data-duzenle="${u.id}">Düzenle</button>
        <button class="btn btn-danger btn-sm" data-sil="${u.id}">Sil</button>
      </div>
    </div>`).join("");

  document.querySelectorAll("[data-ksec]").forEach((cb) => cb.addEventListener("change", () => {
    cb.checked ? katalogSecili.add(cb.dataset.ksec) : katalogSecili.delete(cb.dataset.ksec);
    document.querySelectorAll(`[data-ksec="${cb.dataset.ksec}"]`).forEach((x) => { x.checked = cb.checked; });
    gorunurlukAracCubugu();
  }));
  const hepsi = document.getElementById("katalogHepsiSec");
  if (hepsi) {
    hepsi.checked = liste.length > 0 && liste.every((u) => katalogSecili.has(u.id));
    hepsi.onchange = () => {
      liste.forEach((u) => hepsi.checked ? katalogSecili.add(u.id) : katalogSecili.delete(u.id));
      renderKatalog();
    };
  }
  document.querySelectorAll("[data-duzenle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const u = katalogListesi.find((x) => x.id === btn.dataset.duzenle);
      katalogModalAc(u);
    });
  });
  document.querySelectorAll("[data-sil]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const u = katalogListesi.find((x) => x.id === btn.dataset.sil);
      const onay = await onayIste({ baslik: "Ürünü Sil", metin: `"${u ? u.ad : ""}" kataloğdan silinecek.`, tehlikeli: true, onayMetni: "Sil" });
      if (!onay) return;
      await katalogUrunSil(btn.dataset.sil);
      toast("Ürün silindi.", "success");
    });
  });
}

function gorunurlukAracCubugu() {
  const yer = document.getElementById("katalogExcelIndir");
  if (!yer) return;
  let btn = document.getElementById("gorunurlukTopluBtn");
  if (!btn) {
    btn = document.createElement("button");
    btn.id = "gorunurlukTopluBtn";
    btn.className = "btn btn-ghost";
    btn.addEventListener("click", gorunurlukTopluModal);
    yer.insertAdjacentElement("afterend", btn);
  }
  btn.textContent = katalogSecili.size ? `🔒 Mağaza Görünürlüğü (${katalogSecili.size} ürün)` : "🔒 Mağaza Görünürlüğü";
}

function gorunurlukTopluModal() {
  if (!katalogSecili.size) { toast("Önce listeden ürünleri seçin (başlıktaki kutu listedekilerin hepsini seçer).", "info"); return; }
  const urunler = katalogListesi.filter((u) => katalogSecili.has(u.id));
  // Hepsinde aynı seçim varsa onu göster
  const ilk = JSON.stringify([...(urunler[0]?.gorenSubeler || [])].sort());
  const ortak = urunler.every((u) => JSON.stringify([...(u.gorenSubeler || [])].sort()) === ilk) ? (urunler[0]?.gorenSubeler || []) : [];
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:520px;">
      <h3>🔒 Mağaza Görünürlüğü</h3>
      <p style="font-size:13px;">${urunler.length} ürün seçili: <span class="u-text-soft">${kacisEt(urunler.slice(0, 6).map((u) => u.ad).join(", "))}${urunler.length > 6 ? "…" : ""}</span></p>
      ${gorunurlukSecimHtml(ortak)}
      <p class="u-text-soft" style="font-size:12px;">Seçilmeyen mağazalar (fabrika dahil) bu ürünleri sipariş ekranında görmez. "Tüm mağazalar" kısıtlamayı kaldırır.</p>
      <div class="modal__actions">
        <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
        <button class="btn btn-primary" data-role="onay">Kaydet</button>
      </div>
    </div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  gorunurlukBagla(root);
  root.querySelector('[data-role="onay"]').onclick = async () => {
    const liste = gorunurlukOku(root);
    if (root.querySelector('input[name="gorunurluk"]:checked')?.value === "secili" && !liste.length) { toast("En az bir mağaza seçin.", "error"); return; }
    try {
      await Promise.all(urunler.map((u) => katalogUrunGuncelle(u.id, { gorenSubeler: liste })));
      urunler.forEach((u) => { u.gorenSubeler = liste; });
      toast(liste.length ? `${urunler.length} ürün artık sadece ${liste.length} mağazada görünür.` : `${urunler.length} ürün tüm mağazalarda görünür.`, "success");
      katalogSecili.clear();
      kapat();
      renderKatalog();
    } catch (err) { toast("Kaydedilemedi: " + (err.message || err), "error"); }
  };
}

function katalogModalAc(mevcut) {
  const root = document.getElementById("modalRoot");
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal">
        <h3>${mevcut ? "Ürünü Düzenle" : "Kataloga Ürün Ekle"}</h3>
        <div class="input-row">
          <div class="field"><label>Stok Kodu</label><input class="input" id="kuStokKodu" placeholder="Mikro stok kodu" value="${kacisEt(mevcut?.stokKodu || "")}" /></div>
          <div class="field"><label>Barkod</label><input class="input" id="kuBarkod" placeholder="Ürün barkodu" value="${kacisEt(mevcut?.barkod || "")}" /></div>
          <div class="field"><label>Ürün Adı</label><input class="input" id="kuAd" value="${kacisEt(mevcut?.ad || "")}" /></div>
          <div class="field"><label>Birim</label><input class="input" id="kuBirim" placeholder="KG, Adet…" value="${kacisEt(mevcut?.birim || "")}" /></div>
          <div class="field"><label>Min. Miktar</label><input class="input" type="text" inputmode="decimal" id="kuMin" value="${mevcut?.minMiktar || ""}" /></div>
          <div class="field"><label>Birim Ağırlık (1 barkod = kaç KG)</label><input class="input" type="text" inputmode="decimal" id="kuBirimAgirlik" placeholder="Örn. 5" value="${mevcut?.birimAgirlik || ""}" /></div>
          <div class="field"><label>Reyon</label><input class="input" id="kuReyon" value="${kacisEt(mevcut?.reyon || "")}" /></div>
          <div class="field"><label>Sıra No</label><input class="input" type="number" id="kuSira" value="${mevcut?.sira || ""}" placeholder="1, 2, 3…" /></div>
          <div class="field"><label>Kategori</label><input class="input" id="kuKategori" placeholder="Kuruyemiş, Baharat…" value="${kacisEt(mevcut?.kategori || "")}" /></div>
          <div class="field"><label>Açıklama</label><input class="input" id="kuAciklama" value="${kacisEt(mevcut?.aciklama || "")}" /></div>
        </div>
        <div class="field">
          <label>Durum</label>
          <select class="select" id="kuAktif">
            <option value="true" ${mevcut?.aktif !== false ? "selected" : ""}>Aktif (şubelerde görünür)</option>
            <option value="false" ${mevcut?.aktif === false ? "selected" : ""}>Pasif (şubelerde gizli)</option>
          </select>
        </div>
        ${gorunurlukSecimHtml(mevcut?.gorenSubeler)}
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="onay">${mevcut ? "Kaydet" : "Ekle"}</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  gorunurlukBagla(root);
  root.querySelector('[data-role="onay"]').onclick = async () => {
    const ad = document.getElementById("kuAd").value.trim();
    if (!ad) { toast("Ürün adı zorunlu.", "error"); return; }
    const veri = {
      ad,
      stokKodu: document.getElementById("kuStokKodu").value.trim(),
      barkod: document.getElementById("kuBarkod").value.trim(),
      kategori: document.getElementById("kuKategori").value.trim(),
      birim: document.getElementById("kuBirim").value.trim(),
      minMiktar: parseFloat(document.getElementById("kuMin").value.replace(",", ".")) || 0,
      birimAgirlik: parseFloat(document.getElementById("kuBirimAgirlik").value.replace(",", ".")) || 0,
      reyon: document.getElementById("kuReyon").value.trim(),
      sira: parseInt(document.getElementById("kuSira").value, 10) || 0,
      aciklama: document.getElementById("kuAciklama").value.trim(),
      aktif: document.getElementById("kuAktif").value === "true",
      gorenSubeler: gorunurlukOku(root)
    };
    if (root.querySelector('input[name="gorunurluk"]:checked')?.value === "secili" && !veri.gorenSubeler.length) {
      toast("En az bir mağaza seçin ya da \"Tüm mağazalar\" deyin.", "error"); return;
    }
    try {
      if (mevcut) {
        await katalogUrunGuncelle(mevcut.id, veri);
        Object.assign(mevcut, veri);
        renderKatalog();
        toast("Güncellendi.", "success");
      } else {
        await katalogUrunEkle(veri);
        toast("Ürün kataloğa eklendi.", "success");
      }
      kapat();
    } catch (err) {
      console.error(err);
      toast("Kaydedilemedi: " + (err.message || err), "error");
    }
  };
}

document.getElementById("yeniKatalogBtn2").addEventListener("click", () => katalogModalAc(null));

// Arama + kategori filtresi
document.getElementById("katalogAraInput")?.addEventListener("input", () => renderKatalog());
document.getElementById("katalogKategoriFiltre")?.addEventListener("change", () => renderKatalog());

// Excel'e al — filtrelenmiş listeyi indir
document.getElementById("katalogExcelIndir")?.addEventListener("click", async () => {
  const { excelOlarakIndir } = await import("./utils.js");
  const ara = (document.getElementById("katalogAraInput")?.value || "").toLowerCase().trim();
  const seciliKat = (document.getElementById("katalogKategoriFiltre")?.value || "").trim();
  const liste = katalogListesi.filter((u) => {
    const katEsles = !seciliKat || (u.kategori || "").trim() === seciliKat;
    const araEsles = !ara ||
      (u.ad || "").toLowerCase().includes(ara) ||
      (u.stokKodu || "").toLowerCase().includes(ara) ||
      (u.barkod || "").toLowerCase().includes(ara);
    return katEsles && araEsles;
  });
  if (!liste.length) { toast("İndirilecek ürün yok.", "error"); return; }
  const basliklar = ["Sıra", "Stok Kodu", "Barkod", "Kategori", "Ürün Adı", "Birim", "Min. Miktar", "Birim Ağırlık", "Reyon", "Durum"];
  const satirlar = liste.map((u) => [
    u.sira || "", u.stokKodu || "", u.barkod || "", u.kategori || "",
    u.ad || "", u.birim || "", u.minMiktar || "", u.birimAgirlik || "",
    u.reyon || "", u.aktif === false ? "Pasif" : "Aktif"
  ]);
  const tarih = new Date().toLocaleDateString("tr-TR").replace(/\./g, "-");
  const etiket = seciliKat ? `_${seciliKat.replace(/\s/g, "_")}` : "";
  excelOlarakIndir(basliklar, satirlar, `katalog${etiket}_${tarih}.xlsx`);
  toast(`${liste.length} ürün indirildi.`, "success");
});

/* ============================================================================
   EXCEL'DEN TOPLU KATALOG EKLEMESİ
   Beklenen sütunlar (büyük/küçük harf fark etmez):
     Stok Kodu | Ürün Adı | Birim | Min. Miktar | Kategori | Reyon | Açıklama | Sıra
   Sadece "Ürün Adı" zorunlu, geri kalanlar isteğe bağlı.
   ============================================================================ */
document.getElementById("katalogExcelInput").addEventListener("change", async (e) => {
  const dosya = e.target.files[0];
  e.target.value = "";
  if (!dosya) return;

  const root = document.getElementById("modalRoot");
  root.innerHTML = `<div class="modal-backdrop"><div class="modal u-flex" style="justify-content:center;"><span class="spinner spinner-dark"></span><span>&nbsp;Excel okunuyor…</span></div></div>`;

  try {
    const { excelDosyasiniOku } = await import("./utils.js");
    const satirlar = await excelDosyasiniOku(dosya);
    root.innerHTML = "";

    if (satirlar.length === 0) { toast("Excel'de ürün bulunamadı.", "error"); return; }

    const norm = (s) => String(s || "").trim().toLowerCase();
    const bul = (satir, adaylar) => {
      for (const anahtar of Object.keys(satir)) {
        if (adaylar.includes(norm(anahtar))) return satir[anahtar];
      }
      return "";
    };

    const urunler = satirlar.map((satir, i) => ({
      stokKodu: String(bul(satir, ["stok kodu", "kod"]) || "").trim(),
      barkod: String(bul(satir, ["barkod", "barkod no", "ean"]) || "").trim(),
      ad: String(bul(satir, ["ürün adı", "urun adi", "ad", "isim", "stok adı"]) || "").trim(),
      birim: String(bul(satir, ["birim"]) || "").trim(),
      minMiktar: parseFloat(String(bul(satir, ["min. miktar", "min miktar", "minimum miktar", "minimum"]) || "0").replace(",", ".")) || 0,
      kategori: String(bul(satir, ["kategori"]) || "").trim(),
      reyon: String(bul(satir, ["reyon"]) || "").trim(),
      aciklama: String(bul(satir, ["açıklama", "aciklama"]) || "").trim(),
      sira: parseInt(bul(satir, ["sıra", "sira", "sıra no", "sira no"]) || String(i + 1), 10) || (i + 1),
      aktif: true
    })).filter((u) => u.ad);

    if (urunler.length === 0) { toast("Ürün Adı sütunu bulunamadı veya tüm satırlar boş.", "error"); return; }

    // Önizleme modalı
    root.innerHTML = `
      <div class="modal-backdrop" data-role="backdrop">
        <div class="modal" style="max-width:560px;">
          <h3>Toplu Katalog Ekleme Önizlemesi</h3>
          <p>${urunler.length} ürün eklenecek. Mevcut katalog ürünleri <strong>silinmez</strong>, bunlar eklenir.</p>
          <div style="max-height:260px;overflow-y:auto;border:1px solid var(--color-border);border-radius:var(--radius-sm);margin-bottom:12px;">
            <table class="data-table">
              <thead><tr><th>Stok Kodu</th><th>Ürün Adı</th><th>Birim</th><th>Min.</th><th>Kategori</th></tr></thead>
              <tbody>
                ${urunler.map((u) => `<tr>
                  <td class="cell-code">${kacisEt(u.stokKodu || "—")}</td>
                  <td>${kacisEt(u.ad)}</td>
                  <td>${kacisEt(u.birim || "—")}</td>
                  <td>${u.minMiktar || "—"}</td>
                  <td>${kacisEt(u.kategori || "—")}</td>
                </tr>`).join("")}
              </tbody>
            </table>
          </div>
          <div class="modal__actions">
            <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
            <button class="btn btn-primary" data-role="onay">✅ ${urunler.length} Ürünü Ekle</button>
          </div>
        </div>
      </div>`;

    const kapat = () => { root.innerHTML = ""; };
    root.querySelector('[data-role="iptal"]').onclick = kapat;
    root.querySelector('[data-role="backdrop"]').onclick = (ev) => { if (ev.target.dataset.role === "backdrop") kapat(); };
    root.querySelector('[data-role="onay"]').onclick = async () => {
      root.innerHTML = `<div class="modal-backdrop"><div class="modal u-flex" style="justify-content:center;"><span class="spinner spinner-dark"></span><span>&nbsp;Ekleniyor…</span></div></div>`;
      try {
        // 450'lik batch'ler halinde ekle
        const { db } = await import("./firebase.js");
        const { writeBatch, collection, doc, serverTimestamp } = await import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js");
        for (let i = 0; i < urunler.length; i += 450) {
          const grup = urunler.slice(i, i + 450);
          const batch = writeBatch(db);
          grup.forEach((u) => {
            const ref = doc(collection(db, "katalog"));
            batch.set(ref, { ...u, guncellemeTarihi: serverTimestamp() });
          });
          await batch.commit();
        }
        root.innerHTML = "";
        toast(`✅ ${urunler.length} ürün kataloğa eklendi.`, "success");
      } catch (err) {
        root.innerHTML = "";
        console.error(err);
        toast("Eklenirken hata: " + (err.message || err), "error");
      }
    };
  } catch (err) {
    root.innerHTML = "";
    console.error(err);
    toast("Excel okunurken hata oluştu.", "error");
  }
});

/* ============================================================================
   TESLİMAT UYUŞMAZLIK RAPORU
   ============================================================================ */

document.getElementById("teslimatHesaplaBtn").addEventListener("click", async () => {
  const liste = document.getElementById("teslimatRaporListesi");
  const bos = document.getElementById("teslimatBosDurum");
  liste.innerHTML = '<div class="empty-state"><div class="empty-state__icon">⏳</div></div>';
  bos.classList.add("u-hidden");

  try {
    let siparisler = await tumSiparisleriGetir();
    siparisler = siparisler.filter((s) => s.durum === "teslim_edildi" && s.teslimatKalemleri);

    const baslangic = document.getElementById("teslimatBaslangic").value;
    const bitis = document.getElementById("teslimatBitis").value;
    if (baslangic) {
      const s = new Date(baslangic + "T00:00:00").getTime();
      siparisler = siparisler.filter((x) => !x.teslimatTarihi || x.teslimatTarihi.toMillis() >= s);
    }
    if (bitis) {
      const s = new Date(bitis + "T23:59:59").getTime();
      siparisler = siparisler.filter((x) => !x.teslimatTarihi || x.teslimatTarihi.toMillis() <= s);
    }

    if (siparisler.length === 0) {
      liste.innerHTML = "";
      bos.classList.remove("u-hidden");
      return;
    }

    const sadeceFarklilar = document.getElementById("sadeceFarklilar")?.checked;
    const gosterilecekler = sadeceFarklilar
      ? siparisler.filter((s) => (s.teslimatOzeti?.eksik || 0) + (s.teslimatOzeti?.fazla || 0) > 0)
      : siparisler;

    if (gosterilecekler.length === 0) {
      liste.innerHTML = `<div class="empty-state__text" style="padding:20px;">Seçili tarih aralığında uyuşmazlık bulunamadı. <a href="#" id="tumunuGoster" style="color:var(--color-blue);">Tümünü göster</a></div>`;
      document.getElementById("tumunuGoster")?.addEventListener("click", (e) => {
        e.preventDefault();
        document.getElementById("sadeceFarklilar").checked = false;
        document.getElementById("teslimatHesaplaBtn").click();
      });
      return;
    }

    liste.innerHTML = gosterilecekler.map((s) => {
      const oz = s.teslimatOzeti || {};
      const uyusmazlik = (oz.eksik || 0) + (oz.fazla || 0);
      const rozet = uyusmazlik > 0
        ? `<span class="badge badge-red">⚠ ${uyusmazlik} uyuşmazlık</span>`
        : `<span class="badge badge-green">✅ Sorunsuz</span>`;
      const tarih = s.teslimatTarihi?.toDate ? s.teslimatTarihi.toDate().toLocaleString("tr-TR") : "—";
      return `
        <div class="card order-card" data-sid="${s.id}">
          <div class="order-card__main">
            <div class="order-card__name">${kacisEt(s.ad)}</div>
            <div class="order-card__meta">
              ${rozet}
              <span>${kacisEt(s.teslimiOnaylayan || s.subeAdi || "—")}</span>
              ${oz.eksik ? `<span class="u-text-soft">Eksik: ${oz.eksik} kalem (${sayiBicimle(oz.eksikMiktar || 0)})</span>` : ""}
              ${oz.fazla ? `<span class="u-text-soft">Fazla: ${oz.fazla} kalem (${sayiBicimle(oz.fazlaMiktar || 0)})</span>` : ""}
              <span>${tarih}</span>
            </div>
          </div>
          <div class="order-card__actions">
            ${(oz.eksik || oz.fazla) && s.merkezdegerlendirmesi !== "onaylandi" ? `<button class="btn btn-primary btn-sm" data-degerlendir="${s.id}">Değerlendir</button>` : ""}
            ${s.merkezdegerlendirmesi === "onaylandi" ? `<span class="badge badge-green">✅ Onaylandı</span>` : ""}
            ${s.merkezdegerlendirmesi === "tekrar_kontrol" ? `<span class="badge badge-red">🔄 Tekrar Gönderildi</span>` : ""}
            <button class="btn btn-ghost btn-sm" data-detay="${s.id}">Detay →</button>
          </div>
        </div>`;
    }).join("");

    // Detay modali
    // Değerlendirme butonu
    liste.querySelectorAll("[data-degerlendir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = gosterilecekler.find((x) => x.id === btn.dataset.degerlendir);
        if (!s) return;
        const eksikKalemler = (s.teslimatKalemleri || []).filter((k) => k.durum === "eksik");
        const fazlaKalemler = (s.teslimatKalemleri || []).filter((k) => k.durum === "fazla");
        const root = document.getElementById("modalRoot");
        root.innerHTML = `
          <div class="modal-backdrop" data-role="backdrop">
            <div class="modal" style="max-width:500px;">
              <h3>📋 Teslimat Değerlendirmesi</h3>
              <p><b>${kacisEt(s.ad)}</b></p>
              ${eksikKalemler.length ? `
                <div style="margin-bottom:10px;">
                  <div class="row-card__label" style="margin-bottom:4px;">Eksik Gelen (${eksikKalemler.length} kalem)</div>
                  ${eksikKalemler.map((k) => `<div class="row-card" style="margin-bottom:6px;">
                    <span class="badge badge-red">⚠ Eksik</span>
                    <b>${kacisEt(k.ad)}</b> —
                    Sipariş: ${sayiBicimle(k.siparisMiktari)} · Gelen: ${sayiBicimle(k.gelenMiktar || 0)} ${kacisEt(k.birim)}
                    ${k.not ? `<div class="u-text-soft" style="font-size:12px;">${kacisEt(k.not)}</div>` : ""}
                  </div>`).join("")}
                </div>` : ""}
              ${fazlaKalemler.length ? `
                <div style="margin-bottom:10px;">
                  <div class="row-card__label" style="margin-bottom:4px;">Fazla Gelen (${fazlaKalemler.length} kalem)</div>
                  ${fazlaKalemler.map((k) => `<div class="row-card" style="margin-bottom:6px;">
                    <span class="badge badge-blue">➕ Fazla</span>
                    <b>${kacisEt(k.ad)}</b> —
                    Sipariş: ${sayiBicimle(k.siparisMiktari)} · Gelen: ${sayiBicimle(k.gelenMiktar || 0)} ${kacisEt(k.birim)}
                  </div>`).join("")}
                </div>` : ""}
              <div class="field">
                <label>Not (isteğe bağlı)</label>
                <input class="input" id="degerlendirmeNot" placeholder="Neden tekrar gönderiliyor, ne yapılmalı…" />
              </div>
              <div class="modal__actions" style="flex-wrap:wrap;gap:8px;">
                <button class="btn btn-ghost" data-role="kapat">Kapat</button>
                <button class="btn btn-green" data-role="onayla">✅ Onayla (Kabul Et)</button>
                ${eksikKalemler.length ? `<button class="btn btn-primary" data-role="tekrar">🔄 Tekrar Kontrol İşaretle</button>` : ""}
              </div>
            </div>
          </div>`;
        const kapat = () => { root.innerHTML = ""; };
        root.querySelector('[data-role="kapat"]').onclick = kapat;
        root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
        root.querySelector('[data-role="onayla"]').onclick = async () => {
          const not = document.getElementById("degerlendirmeNot").value.trim();
          await teslimatDegerlendir(s.id, { degerlendirme: "onaylandi", degerlendiren: mevcutKullanici.uid, not });
          toast("Teslimat onaylandı.", "success");
          kapat();
          document.getElementById("teslimatHesaplaBtn").click();
        };
        const tekrarBtn = root.querySelector('[data-role="tekrar"]');
        if (tekrarBtn) {
          tekrarBtn.onclick = async () => {
            const not = document.getElementById("degerlendirmeNot").value.trim();
            tekrarBtn.disabled = true; tekrarBtn.innerHTML = "⏳ Kaydediliyor…";
            try {
              await teslimatDegerlendir(s.id, { degerlendirme: "tekrar_kontrol", degerlendiren: mevcutKullanici.uid, not });
              toast(`✅ Kaydedildi. Eksik ${eksikKalemler.length} ürün "📋 Eksikler" sayfasında görünecek.`, "success", 6000);
              kapat();
              document.getElementById("teslimatHesaplaBtn").click();
            } catch (err) {
              console.error(err);
              toast("Hata oluştu: " + (err.message || err), "error");
              tekrarBtn.disabled = false; tekrarBtn.innerHTML = "🔄 Tekrar Kontrol İşaretle";
            }
          };
        }
      });
    });

    liste.querySelectorAll("[data-detay]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = gosterilecekler.find((x) => x.id === btn.dataset.detay);
        if (!s) return;
        const root = document.getElementById("modalRoot");
        const kalemler = s.teslimatKalemleri || [];
        root.innerHTML = `
          <div class="modal-backdrop" data-role="backdrop">
            <div class="modal" style="max-width:700px;">
              <h3>🚚 Teslim Detayı — ${kacisEt(s.ad)}</h3>
              <p>Teslim alan: <b>${kacisEt(s.teslimiOnaylayan || s.subeAdi || "—")}</b></p>
              <div class="table-wrap" style="max-height:400px;overflow-y:auto;">
                <table class="data-table">
                  <thead><tr><th>Kod</th><th>Ürün</th><th>Sipariş</th><th>Gelen</th><th>Fark</th><th>Durum</th><th>Not</th></tr></thead>
                  <tbody>
                    ${kalemler.map((k) => {
                      const fark = (Number(k.gelenMiktar) || 0) - (Number(k.siparisMiktari) || 0);
                      const farkHtml = fark === 0 ? "—" : fark > 0
                        ? `<span class="badge badge-blue">+${sayiBicimle(fark)}</span>`
                        : `<span class="badge badge-red">${sayiBicimle(fark)}</span>`;
                      const durumHtml = k.durum === "tamam"
                        ? '<span class="badge badge-green">✅ Tamam</span>'
                        : k.durum === "eksik"
                        ? '<span class="badge badge-red">⚠ Eksik</span>'
                        : '<span class="badge badge-blue">➕ Fazla</span>';
                      return `<tr>
                        <td class="cell-code">${kacisEt(k.kod || "—")}</td>
                        <td>${kacisEt(k.ad)}</td>
                        <td>${sayiBicimle(k.siparisMiktari)} ${kacisEt(k.birim)}</td>
                        <td>${sayiBicimle(k.gelenMiktar)} ${kacisEt(k.birim)}</td>
                        <td>${farkHtml}</td>
                        <td>${durumHtml}</td>
                        <td class="u-text-soft" style="font-size:12px;">${kacisEt(k.not || "—")}</td>
                      </tr>`;
                    }).join("")}
                  </tbody>
                </table>
              </div>
              <div class="modal__actions">
                <button class="btn btn-primary" data-role="kapat">Kapat</button>
              </div>
            </div>
          </div>`;
        root.querySelector('[data-role="kapat"]').onclick = () => { root.innerHTML = ""; };
        root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") root.innerHTML = ""; };
      });
    });
  } catch (err) {
    console.error(err);
    toast("Teslim raporu yüklenemedi.", "error");
    liste.innerHTML = "";
  }
});

/* ============================================================================
   ARAÇ BAZLI RAPOR
   ============================================================================ */
document.getElementById("aracHesaplaBtn").addEventListener("click", async () => {
  const tbody = document.getElementById("aracRaporTablosu");
  const bos = document.getElementById("aracBosDurum");
  tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;">⏳ Yükleniyor…</td></tr>';
  bos.classList.add("u-hidden");

  try {
    let siparisler = await tumSiparisleriGetir();
    siparisler = siparisler.filter((s) => s.surucuUid); // sadece sürücü atanmış olanlar

    const baslangic = document.getElementById("aracBaslangic").value;
    const bitis = document.getElementById("aracBitis").value;
    if (baslangic) {
      const s = new Date(baslangic + "T00:00:00").getTime();
      siparisler = siparisler.filter((x) => !x.sevkTarihi || x.sevkTarihi.toMillis() >= s);
    }
    if (bitis) {
      const s = new Date(bitis + "T23:59:59").getTime();
      siparisler = siparisler.filter((x) => !x.sevkTarihi || x.sevkTarihi.toMillis() <= s);
    }

    if (siparisler.length === 0) {
      tbody.innerHTML = "";
      bos.classList.remove("u-hidden");
      return;
    }

    // Sürücü bazında grupla
    const map = new Map();
    siparisler.forEach((s) => {
      const uid = s.surucuUid;
      if (!map.has(uid)) map.set(uid, { ad: s.surucuAd || uid, plaka: s.plaka || "—", siparis: 0, palet: 0, kg: 0, teslim: 0 });
      const k = map.get(uid);
      k.siparis++;
      k.palet += Number(s.paletSayisi) || 0;
      k.kg += Number(s.toplamKg) || 0;
      if (s.durum === "teslim_edildi") k.teslim++;
    });

    tbody.innerHTML = Array.from(map.values())
      .sort((a, b) => b.siparis - a.siparis)
      .map((k) => `<tr>
        <td>${kacisEt(k.ad)}</td>
        <td class="cell-code">${kacisEt(k.plaka)}</td>
        <td>${k.siparis}</td>
        <td>${k.palet}</td>
        <td>${k.kg ? sayiBicimle(k.kg) + " KG" : "—"}</td>
        <td>${k.teslim > 0 ? `<span class="badge badge-green">${k.teslim}</span>` : "—"}</td>
      </tr>`).join("");
  } catch (err) {
    console.error(err);
    toast("Araç raporu yüklenemedi.", "error");
    tbody.innerHTML = "";
  }
});

/* ============================================================================
   GÜNLÜK ÖZET BANNER
   ============================================================================ */
async function gunlukOzetGoster(kullanicilar) {
  try {
    const siparisler = await tumSiparisleriGetir();
    const bekleyen = siparisler.filter((s) => s.durum === "toplaniyor").length;
    const kontrolde = siparisler.filter((s) => ["toplandi","kontrol_ediliyor"].includes(s.durum)).length;
    const sevkte = siparisler.filter((s) => s.durum === "sevk_edildi").length;
    const surucular = kullanicilar.filter((k) => k.rol === "surucu");
    const aktifSurucular = surucular.filter((k) =>
      siparisler.some((s) => s.surucuUid === k.uid && s.durum === "sevk_edildi")
    );

    const bugun = new Date().toLocaleDateString("tr-TR", { weekday: "long", day: "numeric", month: "long" });
    const banner = document.getElementById("gunlukOzetBanner");
    if (!banner) return;
    banner.classList.remove("u-hidden");
    banner.innerHTML = `
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;">📋 Günlük Özet — ${bugun}</div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:13px;">
        <span>⏳ Bekleyen: <b>${bekleyen}</b></span>
        <span>🔍 Kontrolde: <b>${kontrolde}</b></span>
        <span>🚚 Sevkte: <b>${sevkte}</b></span>
        <span>🚛 Aktif sürücü: <b>${aktifSurucular.length}/${surucular.length}</b>${aktifSurucular.length ? " (" + aktifSurucular.map(s => kacisEt(s.ad || s.plaka)).join(", ") + ")" : ""}</span>
      </div>`;
  } catch (err) { console.error("Günlük özet:", err); }
}

/* ============================================================================
   ROTA OPTİMİZASYONU (surucu.js'de kullanılır — burada yardımcı fonksiyonlar)
   ============================================================================ */

/* ---- TOPLAMA ALANLARI ---- */
let alanListesi = [];

function renderAlanlar() {
  alanlariDinle((liste) => {
    alanListesi = liste;
    const div = document.getElementById("alanlarListe");
    const bos = document.getElementById("alanlarBos");
    if (!liste.length) { div.innerHTML = ""; bos.classList.remove("u-hidden"); return; }
    bos.classList.add("u-hidden");
    div.innerHTML = liste.map(a => `
      <div class="card order-card" style="margin-bottom:8px;">
        <div class="order-card__main">
          <div class="order-card__name">
            <span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:${kacisEt(a.renk || "#3B82F6")};margin-right:8px;vertical-align:middle;"></span>
            ${kacisEt(a.ad)}
          </div>
          ${a.aciklama ? `<div class="u-text-soft" style="font-size:12px;">${kacisEt(a.aciklama)}</div>` : ""}
        </div>
        <div class="order-card__actions">
          <button class="btn btn-danger btn-sm" data-alan-sil="${a.id}">Sil</button>
        </div>
      </div>`).join("");
    div.querySelectorAll("[data-alan-sil]").forEach(btn => {
      btn.addEventListener("click", async () => {
        await alanSil(btn.dataset.alanSil);
        toast("Alan silindi.", "success");
      });
    });
  });
}

document.getElementById("yeniAlanBtn")?.addEventListener("click", () => {
  const root = document.getElementById("modalRoot");
  const renkler = ["#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#EC4899", "#06B6D4", "#84CC16"];
  root.innerHTML = `
    <div class="modal-backdrop" data-role="backdrop">
      <div class="modal" style="max-width:400px;">
        <h3>📍 Yeni Toplama Alanı</h3>
        <div class="field"><label>Alan Adı</label><input class="input" id="alanAd" placeholder="Örn. A Alanı, Sol Koridor…" /></div>
        <div class="field">
          <label>Renk</label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;" id="renkSecici">
            ${renkler.map(r => `<div data-renk="${r}" style="width:28px;height:28px;border-radius:50%;background:${r};cursor:pointer;border:2px solid transparent;" onclick="this.parentElement.querySelectorAll('[data-renk]').forEach(x=>x.style.borderColor='transparent');this.style.borderColor='#000';document.getElementById('seciliRenk').value='${r}'"></div>`).join("")}
          </div>
          <input type="hidden" id="seciliRenk" value="#3B82F6" />
        </div>
        <div class="field"><label>Açıklama (isteğe bağlı)</label><input class="input" id="alanAciklama" placeholder="Hangi ürünler, hangi bölge…" /></div>
        <div class="modal__actions">
          <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
          <button class="btn btn-primary" data-role="kaydet">Oluştur</button>
        </div>
      </div>
    </div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="kaydet"]').onclick = async () => {
    const ad = document.getElementById("alanAd").value.trim();
    if (!ad) { toast("Alan adı zorunlu.", "error"); return; }
    await alanOlustur({
      ad,
      renk: document.getElementById("seciliRenk").value,
      aciklama: document.getElementById("alanAciklama").value.trim()
    });
    kapat();
    toast("Alan oluşturuldu.", "success");
    renderAlanlar();
  };
});


/* ============================================================================
   MERKEZ → FABRİKA SİPARİŞLERİ
   Admin fabrikaya sipariş verir; fabrika hazırlayıp gönderilen miktarı girer;
   admin teslim alırken gelen miktarı kontrol eder, fark kaydedilir.
   ============================================================================ */
let fabrikaSiparisleri = [];
const FS_DURUM = {
  bekliyor: ["🆕 Fabrikada bekliyor", "badge-amber"],
  hazirlaniyor: ["⏳ Hazırlanıyor", "badge-amber"],
  gonderildi: ["🚚 Gönderildi — teslim al", "badge-blue"],
  teslim_alindi: ["✅ Teslim alındı", "badge-green"],
  iptal: ["✕ İptal", "badge-gray"]
};
const terminYazi = (t) => t ? new Date(t + "T00:00").toLocaleDateString("tr-TR") : "";

document.getElementById("fabrikaDurumFiltre")?.addEventListener("change", () => renderFabrikaSiparisleri());

function renderFabrikaSiparisleri() {
  const kap = document.getElementById("fabrikaListe");
  if (!kap) return;
  const gonderilen = fabrikaSiparisleri.filter((s) => s.durum === "gonderildi").length;
  const sayac = document.getElementById("fabrikaSayac");
  if (sayac) { sayac.textContent = gonderilen; sayac.classList.toggle("u-hidden", gonderilen === 0); }

  const filtre = document.getElementById("fabrikaDurumFiltre")?.value || "acik";
  const liste = fabrikaSiparisleri.filter((s) =>
    filtre === "hepsi" ? true :
    filtre === "gonderildi" ? s.durum === "gonderildi" :
    ["bekliyor", "hazirlaniyor", "gonderildi"].includes(s.durum));
  document.getElementById("fabrikaBos").classList.toggle("u-hidden", liste.length !== 0);

  kap.innerHTML = liste.map((s) => {
    const [etiket, sinif] = FS_DURUM[s.durum] || [s.durum, "badge-gray"];
    const oz = s.ozet || {};
    const fark = (oz.eksik || 0) + (oz.fazla || 0);
    const gecikti = s.termin && ["bekliyor", "hazirlaniyor"].includes(s.durum) && s.termin < new Date().toISOString().slice(0, 10);
    return `<div class="card order-card">
      <div class="order-card__main">
        <div class="order-card__name">${kacisEt(s.no)}</div>
        <div class="order-card__meta">
          <span class="badge ${sinif}">${etiket}</span>
          <span>${(s.kalemler || []).length} ürün</span>
          ${s.termin ? `<span${gecikti ? ' style="color:#EF4444;font-weight:600;"' : ""}>📅 ${terminYazi(s.termin)}${gecikti ? " (gecikti)" : ""}</span>` : ""}
          ${s.durum === "teslim_alindi" ? (fark ? `<span class="badge badge-red">⚠ ${fark} kalemde fark</span>` : '<span class="badge badge-green">Eksiksiz</span>') : ""}
          <span>${tarihBicimle(s.olusturmaTarihi)} · ${kacisEt(s.olusturanAd || "")}</span>
        </div>
        ${s.gonderimNotu ? `<div class="u-text-soft" style="font-size:12.5px;margin-top:4px;">🏭 Fabrika notu: ${kacisEt(s.gonderimNotu)}</div>` : ""}
        ${fsMikroRozeti(s)}
      </div>
      <div class="order-card__actions">
        ${s.durum === "gonderildi" ? `<button class="btn btn-green btn-sm" data-fs-teslim="${s.id}">✅ Teslim Al</button>` : ""}
        ${["bekliyor", "hazirlaniyor"].includes(s.durum) ? `<button class="btn btn-ghost btn-sm" data-fs-iptal="${s.id}">İptal</button>` : ""}
        <button class="btn btn-ghost btn-sm" data-fs-detay="${s.id}">Detay</button>
      </div>
    </div>`;
  }).join("");

  const bul = (id) => fabrikaSiparisleri.find((x) => x.id === id);
  kap.querySelectorAll("[data-fs-teslim]").forEach((b) => b.onclick = () => fabrikaTeslimModalAc(bul(b.dataset.fsTeslim)));
  kap.querySelectorAll("[data-fs-detay]").forEach((b) => b.onclick = () => fabrikaDetayModalAc(bul(b.dataset.fsDetay)));
  kap.querySelectorAll("[data-fs-iptal]").forEach((b) => b.onclick = async () => {
    const s = bul(b.dataset.fsIptal);
    if (!s) return;
    const ok = await onayIste({ baslik: "Siparişi iptal et", metin: `${s.no} iptal edilecek, fabrika ekranında "İptal" görünecek.`, onayMetni: "İptal Et", tehlikeli: true });
    if (!ok) return;
    try { await fabrikaSiparisiIptal(s.id, mevcutKullanici.ad || mevcutKullanici.uid); toast("Sipariş iptal edildi.", "success"); }
    catch (err) { toast("İptal edilemedi: " + (err.message || err), "error"); }
  });
}

/* ---- Yeni fabrika siparişi ---- */
document.getElementById("fabrikaSiparisBtn")?.addEventListener("click", () => {
  const sepet = []; // { katalogId, kod, ad, birim, miktar }
  const root = document.getElementById("modalRoot");
  const yarin = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:640px;">
    <h3>🏭 Fabrikaya Sipariş Ver</h3>
    <div class="field" style="position:relative;">
      <label>Ürün ara (ad, stok kodu, barkod)</label>
      <input class="input" id="fsAra" placeholder="Yazmaya başlayın…" autocomplete="off" />
      <div id="fsSonuclar" style="max-height:200px;overflow-y:auto;border:1px solid var(--color-border);border-radius:var(--radius-sm);margin-top:4px;display:none;"></div>
    </div>
    <button class="btn btn-ghost btn-sm" id="fsKatalogDisi" style="margin-bottom:10px;">+ Katalogda olmayan ürün</button>
    <div class="table-wrap" style="max-height:34vh;overflow-y:auto;"><table class="data-table fs-tablo">
      <thead><tr><th>Ürün</th><th class="sayi">Miktar</th><th>Birim</th><th></th></tr></thead>
      <tbody id="fsSepet"><tr><td colspan="4" class="u-text-soft" style="padding:14px;">Henüz ürün eklenmedi. Yukarıdan arayıp tıklayın.</td></tr></tbody>
    </table></div>
    <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:10px;">
      <div class="field"><label>Termin (isteğe bağlı)</label><input class="input" type="date" id="fsTermin" min="${new Date().toISOString().slice(0, 10)}" value="${yarin}" /></div>
      <div class="field"><label>Not (isteğe bağlı)</label><input class="input" id="fsNot" placeholder="Örn. Cuma sevkiyatına yetişsin" /></div>
    </div>
    <div class="modal__actions">
      <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
      <button class="btn btn-primary" data-role="gonder" disabled>Siparişi Gönder</button>
    </div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };

  const ara = root.querySelector("#fsAra");
  const sonuclar = root.querySelector("#fsSonuclar");
  const gonderBtn = root.querySelector('[data-role="gonder"]');

  function renderSepet() {
    const tbody = root.querySelector("#fsSepet");
    gonderBtn.disabled = !sepet.some((k) => k.miktar > 0);
    gonderBtn.textContent = sepet.length ? `Siparişi Gönder (${sepet.length} ürün)` : "Siparişi Gönder";
    if (!sepet.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="u-text-soft" style="padding:14px;">Henüz ürün eklenmedi. Yukarıdan arayıp tıklayın.</td></tr>';
      return;
    }
    tbody.innerHTML = sepet.map((k, i) => `<tr>
      <td>${kacisEt(k.ad)}<div class="cell-code" style="font-size:11px;">${kacisEt(k.kod || (k.katalogId ? "" : "katalog dışı"))}</div></td>
      <td class="sayi"><input class="input fs-miktar" data-i="${i}" type="text" inputmode="decimal" value="${k.miktar || ""}" placeholder="0" style="width:90px;text-align:right;" /></td>
      <td>${kacisEt(k.birim || "")}</td>
      <td><button class="btn btn-danger btn-sm" data-sil="${i}" aria-label="${kacisEt(k.ad)} satırını sil">✕</button></td>
    </tr>`).join("");
    tbody.querySelectorAll(".fs-miktar").forEach((inp) => inp.addEventListener("input", () => {
      sepet[Number(inp.dataset.i)].miktar = ondalikOku(inp.value) || 0;
      gonderBtn.disabled = !sepet.some((k) => k.miktar > 0);
    }));
    tbody.querySelectorAll("[data-sil]").forEach((b) => b.onclick = () => { sepet.splice(Number(b.dataset.sil), 1); renderSepet(); });
  }

  function ekle(k) {
    const var_ = sepet.findIndex((x) => (k.katalogId && x.katalogId === k.katalogId));
    if (var_ >= 0) { toast("Bu ürün zaten listede, miktarını değiştirin.", "info", 2500); }
    else sepet.push(k);
    renderSepet();
    const i = var_ >= 0 ? var_ : sepet.length - 1;
    setTimeout(() => root.querySelector(`.fs-miktar[data-i="${i}"]`)?.focus(), 0);
    ara.value = ""; sonuclar.style.display = "none";
  }

  ara.addEventListener("input", () => {
    const q = ara.value.trim().toLocaleLowerCase("tr");
    if (q.length < 2) { sonuclar.style.display = "none"; return; }
    const bulunan = katalogListesi.filter((u) => u.aktif !== false && (
      (u.ad || "").toLocaleLowerCase("tr").includes(q) ||
      (u.stokKodu || "").toLocaleLowerCase("tr").includes(q) ||
      (u.barkod || "").includes(q))).slice(0, 30);
    sonuclar.style.display = "block";
    sonuclar.innerHTML = bulunan.length
      ? bulunan.map((u) => `<div class="fs-sonuc" tabindex="0" data-kid="${u.id}"><span>${kacisEt(u.ad)}</span><span class="cell-code">${kacisEt(u.stokKodu || "")} · ${kacisEt(u.birim || "")}</span></div>`).join("")
      : '<div class="u-text-soft" style="padding:8px 10px;font-size:13px;">Katalogda bulunamadı. "Katalogda olmayan ürün" ile ekleyebilirsiniz.</div>';
    sonuclar.querySelectorAll("[data-kid]").forEach((el) => {
      const sec = () => {
        const u = katalogListesi.find((x) => x.id === el.dataset.kid);
        if (u) ekle({ katalogId: u.id, kod: u.stokKodu || "", ad: u.ad, birim: u.birim || "", miktar: 0 });
      };
      el.onclick = sec;
      el.onkeydown = (e) => { if (e.key === "Enter") sec(); };
    });
  });

  root.querySelector("#fsKatalogDisi").onclick = () => {
    const ad = ara.value.trim();
    sepet.push({ katalogId: "", kod: "", ad: ad || "Yeni ürün", birim: "KG", miktar: 0 });
    renderSepet();
    // Ad ve birimi satırda düzenleyebilsin diye küçük bir düzenleme alanı
    const i = sepet.length - 1;
    const tr = root.querySelector(`.fs-miktar[data-i="${i}"]`).closest("tr");
    tr.children[0].innerHTML = `<input class="input" value="${kacisEt(sepet[i].ad)}" style="min-width:160px;" aria-label="Ürün adı" />`;
    tr.children[2].innerHTML = `<input class="input" value="KG" style="width:70px;" aria-label="Birim" />`;
    const [adInp] = tr.children[0].querySelectorAll("input");
    const [birimInp] = tr.children[2].querySelectorAll("input");
    adInp.addEventListener("input", () => { sepet[i].ad = adInp.value.trim(); });
    birimInp.addEventListener("input", () => { sepet[i].birim = birimInp.value.trim(); });
    adInp.focus(); adInp.select();
    ara.value = ""; sonuclar.style.display = "none";
  };

  gonderBtn.onclick = async () => {
    const kalemler = sepet.filter((k) => k.miktar > 0 && k.ad);
    if (!kalemler.length) { toast("En az bir üründe miktar girin.", "error"); return; }
    gonderBtn.disabled = true;
    try {
      const { no } = await fabrikaSiparisiOlustur({
        kalemler,
        termin: root.querySelector("#fsTermin").value,
        not: root.querySelector("#fsNot").value.trim(),
        olusturanAd: mevcutKullanici.ad || mevcutKullanici.uid
      });
      kapat();
      toast(`✅ ${no} fabrikaya gönderildi.`, "success");
    } catch (err) {
      gonderBtn.disabled = false;
      toast("Gönderilemedi: " + (err.code === "permission-denied" ? "izin yok (Firestore kuralları güncellenmeli)" : (err.message || err)), "error", 8000);
    }
  };
  ara.focus();
});

/* ---- Teslim al ---- */
function fabrikaTeslimModalAc(s) {
  if (!s) return;
  const root = document.getElementById("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:680px;">
    <h3>✅ Teslim Al — ${kacisEt(s.no)}</h3>
    <p style="font-size:13px;">Gelen miktarlar fabrikanın gönderdiği miktarla dolu gelir. Saydığınız miktar farklıysa düzeltin.</p>
    ${s.gonderimNotu ? `<p style="font-size:13px;">🏭 Fabrika notu: ${kacisEt(s.gonderimNotu)}</p>` : ""}
    <div class="table-wrap" style="max-height:50vh;overflow-y:auto;"><table class="data-table fs-tablo">
      <thead><tr><th>Ürün</th><th class="sayi">İstenen</th><th class="sayi">Gönderilen</th><th class="sayi">Gelen</th><th>Durum</th></tr></thead>
      <tbody>${(s.kalemler || []).map((k, i) => `<tr>
        <td>${kacisEt(k.ad)}${k.fabrikaEkledi ? ' <span class="badge badge-amber" style="font-size:10px;">Fabrika ekledi</span>' : ""}<div class="cell-code" style="font-size:11px;">${kacisEt(k.kod || "")}</div></td>
        <td class="sayi">${k.fabrikaEkledi ? "—" : `${sayiBicimle(k.miktar)} ${kacisEt(k.birim || "")}`}</td>
        <td class="sayi">${k.gonderilen === null || k.gonderilen === undefined ? "—" : sayiBicimle(k.gonderilen)}</td>
        <td class="sayi"><input class="input fs-gelen" data-i="${i}" type="text" inputmode="decimal" value="${k.gonderilen ?? k.miktar}" style="width:90px;text-align:right;" /></td>
        <td data-durum="${i}"></td>
      </tr>`).join("")}</tbody></table></div>
    <div id="fsTeslimOzet" style="margin-top:8px;font-size:13px;font-weight:600;"></div>
    <div class="field" style="margin-top:8px;"><label>Not (isteğe bağlı)</label><input class="input" id="fsTeslimNot" placeholder="Örn. 2 koli hasarlı geldi" /></div>
    <div class="modal__actions">
      <button class="btn btn-ghost" data-role="iptal">Vazgeç</button>
      <button class="btn btn-green" data-role="onayla">Teslim Alındı</button>
    </div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };

  const durumYaz = () => {
    const oz = { tamam: 0, eksik: 0, fazla: 0 };
    root.querySelectorAll(".fs-gelen").forEach((inp) => {
      const i = Number(inp.dataset.i);
      const gelen = ondalikOku(inp.value) || 0;
      const istenen = Number(s.kalemler[i].miktar) || 0;
      const hucre = root.querySelector(`[data-durum="${i}"]`);
      if (gelen === istenen) { oz.tamam++; hucre.innerHTML = '<span class="badge badge-green">Tamam</span>'; }
      else if (gelen < istenen) { oz.eksik++; hucre.innerHTML = `<span class="badge badge-red">${sayiBicimle(gelen - istenen)} eksik</span>`; }
      else { oz.fazla++; hucre.innerHTML = `<span class="badge badge-blue">+${sayiBicimle(gelen - istenen)} fazla</span>`; }
    });
    root.querySelector("#fsTeslimOzet").textContent = `${oz.tamam} tamam · ${oz.eksik} eksik · ${oz.fazla} fazla`;
  };
  root.querySelectorAll(".fs-gelen").forEach((inp) => inp.addEventListener("input", durumYaz));
  durumYaz();

  root.querySelector('[data-role="onayla"]').onclick = async () => {
    const gelenler = [...root.querySelectorAll(".fs-gelen")].map((inp) => ondalikOku(inp.value) || 0);
    try {
      const oz = await fabrikaSiparisiTeslimAl(s.id, {
        gelenler, not: root.querySelector("#fsTeslimNot").value.trim(),
        teslimAlanAd: mevcutKullanici.ad || mevcutKullanici.uid
      });
      kapat();
      toast(oz.eksik || oz.fazla
        ? `Teslim alındı. ${oz.eksik} eksik, ${oz.fazla} fazla kalem kaydedildi.`
        : "✅ Teslim alındı, eksiksiz.", oz.eksik || oz.fazla ? "info" : "success", 6000);
    } catch (err) {
      toast("Kaydedilemedi: " + (err.message || err), "error");
    }
  };
}

/* ---- Detay ---- */
function fabrikaDetayModalAc(s) {
  if (!s) return;
  const root = document.getElementById("modalRoot");
  const teslim = s.durum === "teslim_alindi";
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:680px;">
    <h3>🏭 ${kacisEt(s.no)}</h3>
    <p style="font-size:13px;">${kacisEt((FS_DURUM[s.durum] || [s.durum])[0])}${s.termin ? " · Termin " + terminYazi(s.termin) : ""}${s.not ? " · 📝 " + kacisEt(s.not) : ""}</p>
    <div class="table-wrap" style="max-height:55vh;overflow-y:auto;"><table class="data-table fs-tablo">
      <thead><tr><th>Ürün</th><th class="sayi">İstenen</th><th class="sayi">Gönderilen</th>${teslim ? '<th class="sayi">Gelen</th><th class="sayi">Fark</th>' : ""}</tr></thead>
      <tbody>${(s.kalemler || []).map((k) => {
        const fark = teslim ? (Number(k.gelen) || 0) - (Number(k.miktar) || 0) : 0;
        return `<tr><td>${kacisEt(k.ad)}${k.fabrikaEkledi ? ' <span class="badge badge-amber" style="font-size:10px;">Fabrika ekledi</span>' : ""}<div class="cell-code" style="font-size:11px;">${kacisEt(k.kod || "")}</div></td>
          <td class="sayi">${k.fabrikaEkledi ? "—" : `${sayiBicimle(k.miktar)} ${kacisEt(k.birim || "")}`}</td>
          <td class="sayi">${k.gonderilen === null || k.gonderilen === undefined ? "—" : sayiBicimle(k.gonderilen)}</td>
          ${teslim ? `<td class="sayi">${sayiBicimle(k.gelen)}</td><td class="sayi">${fark ? `<span class="badge ${fark < 0 ? "badge-red" : "badge-blue"}">${fark > 0 ? "+" : ""}${sayiBicimle(fark)}</span>` : "—"}</td>` : ""}
        </tr>`;
      }).join("")}</tbody></table></div>
    <div style="font-size:12px;color:var(--color-ink-soft);margin-top:8px;">
      Veren: ${kacisEt(s.olusturanAd || "—")}${s.gonderenAd ? " · Gönderen: " + kacisEt(s.gonderenAd) : ""}${s.teslimAlanAd ? " · Teslim alan: " + kacisEt(s.teslimAlanAd) : ""}${s.teslimNotu ? " · Not: " + kacisEt(s.teslimNotu) : ""}
    </div>
    <div class="modal__actions"><button class="btn btn-primary" data-role="kapat">Kapat</button></div></div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="kapat"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
}


/* Fabrika sevkinin Mikro nakliye durumu (102 -> yolda 100 -> 99) */
function fsMikroRozeti(s) {
  const a = s.mikroAktarim, o = s.mikroOnay;
  if (!a) return "";
  let metin, renk;
  if (o && o.durum === "tamam") { metin = `Mikro: ${a.evrak || ""} teslim alındı (99)`; renk = "badge-green"; }
  else if (o && o.durum === "kismi") { metin = `Mikro: ${a.evrak || ""} kısmen; ${(o.bekleyen || []).length} satır yolda (Mikro'dan bakın)`; renk = "badge-amber"; }
  else if (o && o.durum === "hata") { metin = `⚠ Mikro teslim onayı: ${o.mesaj || ""}`; renk = "badge-red"; }
  else if (a.durum === "tamam") { metin = `Mikro: nakliye ${a.evrak || ""} yolda`; renk = "badge-blue"; }
  else if (a.durum === "hata") { metin = `⚠ Mikro'ya yazılamadı: ${a.mesaj || ""}`; renk = "badge-red"; }
  else { metin = "Mikro'ya yazılıyor…"; renk = "badge-gray"; }
  return `<div style="margin-top:4px;"><span class="badge ${renk}">${kacisEt(metin)}</span></div>`;
}
