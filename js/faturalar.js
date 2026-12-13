// ============================================================================
// MERKEZ: Şube müşteri fatura talepleri
//   - müşteri kayıtlı mı (Mikro'da otomatik sorgu), yeni müşteriye tek tuşla cari kartı
//   - satışı Mikro'da bul (o gün / o şube / tutar / fiş no)
//   - Mikro/Uyum'dan kesilen faturanın numarasını işaretle, şube görsün
// ============================================================================
import { auth, signOut, sayfaKorumasi, db } from "./firebase.js";
import {
  collection, doc, updateDoc, onSnapshot, query, where, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { arayuzHazirla, toast, onayIste, girdiIste, kacisEt } from "./utils.js";
import {
  rakam, kimlikTipi, vknGecerli, epostaGecerli, durumRozet, musteriAdi, paraYaz, gunYaz, tarihYaz
} from "./fatura-ortak.js?v=20261213";

arayuzHazirla();
const $ = (id) => document.getElementById(id);
const bugun = () => new Date().toLocaleDateString("sv-SE");
let ben = "", sekme = "bekliyor", talepler = [], dinleyici = null;

sayfaKorumasi(["admin"], (k) => {
  if (ben) return;
  ben = k.ad || auth.currentUser?.uid || "admin";
  $("kullaniciAdi").textContent = k.ad || ""; $("rolEtiketi").textContent = k.rol;
  $("gunFiltre").value = bugun();
  dinle();
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };

/* ---------------- Dinleme ---------------- */
function dinle() {
  if (dinleyici) dinleyici();
  $("gunFiltre").classList.toggle("u-hidden", sekme === "bekliyor");
  const kosullar = [where("durum", "==", sekme)];
  if (sekme !== "bekliyor") kosullar.push(where("sonucGunu", "==", $("gunFiltre").value || bugun()));
  dinleyici = onSnapshot(query(collection(db, "faturaTalepleri"), ...kosullar), (snap) => {
    talepler = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    subeleriDoldur(); ciz();
  }, (e) => { $("liste").innerHTML = `<div class="u-text-soft">Okunamadı: ${kacisEt(e.code || e.message)}</div>`; });
}
document.querySelectorAll("[data-sekme]").forEach((b) => b.onclick = () => {
  sekme = b.dataset.sekme;
  document.querySelectorAll("[data-sekme]").forEach((x) => x.classList.toggle("is-active", x === b));
  dinle();
});
$("gunFiltre").onchange = dinle;
$("subeFiltre").onchange = ciz;
$("ara").oninput = ciz;

function subeleriDoldur() {
  const sec = $("subeFiltre").value;
  const adlar = [...new Set(talepler.map((t) => t.subeAdi).filter(Boolean))].sort((a, b) => a.localeCompare(b, "tr"));
  $("subeFiltre").innerHTML = '<option value="">Tüm şubeler</option>' + adlar.map((a) => `<option ${a === sec ? "selected" : ""}>${kacisEt(a)}</option>`).join("");
}

/* ---------------- Yardımcılar ---------------- */
const cariDurum = (t) => {
  const c = t.mikroCari || {}, a = t.mikroCariAc || {};
  if (a.durum === "bekliyor" || a.durum === "isleniyor") return { tip: "aciliyor" };
  if (a.durum === "hata") return { tip: "acmaHata", mesaj: a.mesaj };
  if (c.durum === "tamam" && c.kayitli) return { tip: "kayitli", kod: c.cariKod, unvan: c.unvan, yeni: c.yeniAcildi, efatura: c.efatura };
  if (c.durum === "tamam" && c.kayitli === false) return { tip: "yeni" };
  if (c.durum === "hata") return { tip: "sorguHata", mesaj: c.mesaj };
  return { tip: "sorgulaniyor" };
};
const efaturaMi = (t) => { const c = t.mikroCari || {}; return c.efatura === true || t.musteri?.efatura === true; };
const belgeTipi = (t) => {
  if (t.musteri?.tip === "bireysel") return "e-Arşiv";
  if (efaturaMi(t)) return "e-Fatura";
  if (t.mikroCari?.efatura === false || t.musteri?.efatura === false) return "e-Arşiv";
  return "e-Arşiv?";   // mükellefiyet bilinmiyor: Uyum'dan kontrol edilmeli
};
const kopya = (v) => v ? `<span class="kopya" data-kopya="${kacisEt(v)}" title="Kopyalamak için tıklayın">${kacisEt(v)}</span>` : '<span class="u-text-soft">—</span>';

/* ---------------- Çizim ---------------- */
function ciz() {
  const sube = $("subeFiltre").value, ara = $("ara").value.trim().toLocaleLowerCase("tr");
  const liste = talepler.filter((t) => (!sube || t.subeAdi === sube) && (!ara || [musteriAdi(t.musteri), t.musteri?.vkn, t.fisNo, t.subeAdi, t.faturaNo]
    .some((x) => String(x || "").toLocaleLowerCase("tr").includes(ara))))
    .sort((a, b) => String(b.satisTarihi).localeCompare(String(a.satisTarihi)) || String(a.subeAdi).localeCompare(String(b.subeAdi), "tr"));

  const yeni = liste.filter((t) => cariDurum(t).tip === "yeni").length;
  const toplam = liste.reduce((s, t) => s + (Number(t.tutar) || 0), 0);
  $("ozet").innerHTML = `
    <div class="kutu"><div class="sayi">${liste.length}</div><div class="etiket">${sekme === "bekliyor" ? "Bekleyen talep" : sekme === "faturalandi" ? "Faturalanan" : "Reddedilen"}</div></div>
    ${sekme === "bekliyor" ? `<div class="kutu"><div class="sayi">${yeni}</div><div class="etiket">Cari açılacak</div></div>
    <div class="kutu"><div class="sayi">${liste.filter(efaturaMi).length}</div><div class="etiket">e-Fatura</div></div>` : ""}
    <div class="kutu"><div class="sayi">${paraYaz(toplam)}</div><div class="etiket">Toplam tutar</div></div>`;

  if (!liste.length) {
    $("liste").innerHTML = `<div class="empty-state"><div class="empty-state__title">${sekme === "bekliyor" ? "Bekleyen fatura talebi yok" : "Bu günde kayıt yok"}</div></div>`;
    return;
  }
  let sonGun = "";
  $("liste").innerHTML = liste.map((t) => {
    const baslik = t.satisTarihi !== sonGun ? `<div class="gun-baslik">Satış ${gunYaz(t.satisTarihi)}</div>` : "";
    sonGun = t.satisTarihi;
    return baslik + kart(t);
  }).join("");
}

function kart(t) {
  const m = t.musteri || {}, c = cariDurum(t), s = t.mikroSatis || {};
  const bekliyor = t.durum === "bekliyor";
  const cariYazi = {
    kayitli: `<span class="badge badge-green">${c.yeni ? "Cari açıldı" : "Kayıtlı"} · <span class="u-mono">${kacisEt(c.kod || "")}</span></span>`,
    yeni: '<span class="badge badge-amber">Yeni müşteri — cari yok</span>',
    aciliyor: '<span class="badge badge-gray">Mikro\'da cari açılıyor…</span>',
    acmaHata: `<span class="badge badge-red" title="${kacisEt(c.mesaj || "")}">Cari açılamadı</span>`,
    sorguHata: `<span class="badge badge-red" title="${kacisEt(c.mesaj || "")}">Mikro sorgusu hata</span>`,
    sorgulaniyor: '<span class="badge badge-gray">Mikro\'da aranıyor…</span>'
  }[c.tip];
  const adres = [m.adres, m.ilce, m.il].filter(Boolean).join(", ");
  const sinif = c.tip === "kayitli" ? "kayitli" : c.tip === "yeni" ? "yeni" : "";
  return `
  <div class="fk ${sinif}" data-id="${t.id}">
    <div class="fk-ust">
      <div style="flex:1;min-width:240px;">
        <div class="fk-ad">${kopya(musteriAdi(m))} ${cariYazi} <span class="badge badge-blue">${belgeTipi(t)}</span> ${sekme !== "bekliyor" ? durumRozet(t.durum) : ""}</div>
        <div class="fk-alt"><b>${kacisEt(t.subeAdi || "")}</b> · fiş <b class="u-mono">${kopya(t.fisNo)}</b> · <b>${paraYaz(t.tutar)}</b> · ${t.odeme === "kart" ? "Kart" : "Nakit"} · ${tarihYaz(t.olusturmaTarihi)} ${kacisEt(t.olusturan || "")}</div>
        ${t.not ? `<div class="fk-alt">Not: ${kacisEt(t.not)}</div>` : ""}
        ${c.tip === "acmaHata" || c.tip === "sorguHata" ? `<div class="fk-alt" style="color:var(--color-red-dark)">${kacisEt(c.mesaj || "")}</div>` : ""}
      </div>
      ${t.foto ? `<img class="fk-foto" src="${t.foto}" data-foto="${t.id}" alt="Fiş" />` : ""}
    </div>
    <div class="fk-izgara">
      <div><div class="e">${m.tip === "bireysel" ? "TC kimlik no" : "Vergi no"}</div><span class="u-mono">${kopya(m.vkn)}</span>${m.tip !== "bireysel" && m.vkn && !vknGecerli(m.vkn) ? ' <span class="badge badge-amber" title="Vergi no kontrol basamağı tutmuyor; GİB\'den doğrulayın">kontrol edin</span>' : ""}</div>
      ${m.tip !== "bireysel" ? `<div><div class="e">Vergi dairesi</div>${kopya(m.vergiDairesi)}</div>` : ""}
      <div style="grid-column:span 2"><div class="e">Adres</div>${kopya(adres)}</div>
      <div><div class="e">E-posta</div>${kopya(m.eposta)}</div>
      <div><div class="e">Telefon</div>${kopya(m.telefon)}</div>
    </div>
    ${t.durum === "faturalandi" ? `<div class="fk-alt" style="margin-top:8px;">Fatura <b class="u-mono">${kacisEt(t.faturaNo || "")}</b> · ${kacisEt(t.faturaTipi || "")} · ${kacisEt(t.faturalayan || "")} ${tarihYaz(t.sonucTarihi)}</div>` : ""}
    ${t.durum === "reddedildi" ? `<div class="fk-alt" style="margin-top:8px;color:var(--color-red-dark)">Red: ${kacisEt(t.redNotu || "")}</div>` : ""}
    ${satisBlok(t, s)}
    ${bekliyor ? `<div class="fk-btn">
      ${c.tip === "yeni" || c.tip === "acmaHata" ? `<button class="btn btn-gold btn-sm" data-cari-ac="${t.id}">Mikro'da cari aç</button>` : ""}
      ${c.tip === "sorguHata" ? `<button class="btn btn-ghost btn-sm" data-yeniden="${t.id}">Yeniden sorgula</button>` : ""}
      <button class="btn btn-ghost btn-sm" data-satis="${t.id}">${s.durum === "tamam" ? "Satışı yeniden ara" : "Satışı Mikro'da bul"}</button>
      <button class="btn btn-ghost btn-sm" data-duzenle="${t.id}">Bilgileri düzelt</button>
      <span style="flex:1"></span>
      <button class="btn btn-danger btn-sm" data-reddet="${t.id}">Reddet</button>
      <button class="btn btn-green btn-sm" data-fatura="${t.id}" ${c.tip !== "kayitli" ? 'title="Önce cari kartı açılmalı"' : ""}>Faturalandı</button>
    </div>` : ""}
  </div>`;
}

function satisBlok(t, s) {
  if (!s.durum) return "";
  if (s.durum === "bekliyor" || s.durum === "isleniyor") return '<div class="fk-alt" style="margin-top:8px;">Mikro\'da satış aranıyor…</div>';
  if (s.durum === "hata") return `<div class="fk-alt" style="margin-top:8px;color:var(--color-red-dark)">Satış aranamadı: ${kacisEt(s.mesaj || "")}</div>`;
  const a = s.adaylar || [];
  if (!a.length) return `<div class="fk-alt" style="margin-top:8px;">Mikro'da ${gunYaz(t.satisTarihi)} tarihli satış bulunamadı (dosya henüz aktarılmamış olabilir).</div>`;
  return `<div class="table-wrap aday-tablo"><table class="data-table">
    <thead><tr><th>Evrak</th><th>Cari</th><th>Belge no</th><th class="sayi-h">Tutar</th><th class="sayi-h">Fark</th><th></th></tr></thead>
    <tbody>${a.map((x) => {
      const iyi = x.fisTutuyor || (x.fark != null && x.fark < 0.05);
      return `<tr class="${iyi ? "iyi" : ""}"><td class="u-mono">${kopya(x.evrak)}</td><td>${kacisEt(x.cariUnvan || x.cari || "")}</td>
        <td class="u-mono">${kacisEt(x.belgeNo || "")}</td><td class="sayi-h">${paraYaz(x.tutar)}</td>
        <td class="sayi-h">${x.fark == null ? "" : x.fark < 0.05 ? "✓" : paraYaz(x.fark)}</td><td>${x.fisTutuyor ? '<span class="badge badge-green">fiş no tutuyor</span>' : ""}</td></tr>`;
    }).join("")}</tbody></table></div>
    <div class="fk-alt">${s.toplamAday > a.length ? `${s.toplamAday} evraktan en yakın ${a.length} tanesi. ` : ""}${s.depo != null ? `Depo ${s.depo}.` : "Tüm depolarda arandı."} Yeşil satır: tutar veya fiş no tutuyor.</div>`;
}

/* ---------------- Tıklamalar ---------------- */
const bul = (id) => talepler.find((t) => t.id === id);
const guncelle = (id, veri) => updateDoc(doc(db, "faturaTalepleri", id), { ...veri, guncellemeTarihi: serverTimestamp() });

document.addEventListener("click", async (e) => {
  const k = e.target.closest("[data-kopya]");
  if (k) {
    try { await navigator.clipboard.writeText(k.dataset.kopya); toast("Kopyalandı: " + k.dataset.kopya, "info", 1500); } catch { /* yoksay */ }
    return;
  }
  const f = e.target.closest("[data-foto]");
  if (f) { fotoGoster(bul(f.dataset.foto)); return; }
  const b = e.target.closest("button"); if (!b) return;
  const t = bul(b.dataset.cariAc || b.dataset.yeniden || b.dataset.satis || b.dataset.duzenle || b.dataset.reddet || b.dataset.fatura);
  if (!t) return;
  try {
    if (b.dataset.cariAc) {
      const m = t.musteri || {};
      if (!(await onayIste({ baslik: "Mikro'da cari kartı aç",
        metin: `<b>${kacisEt(musteriAdi(m))}</b><br>${m.tip === "bireysel" ? "TCKN" : "VKN"} ${kacisEt(m.vkn)}${m.vergiDairesi ? " · " + kacisEt(m.vergiDairesi) + " VD" : ""}<br>${kacisEt([m.adres, m.ilce, m.il].filter(Boolean).join(", "))}<br><br>Bilgiler doğruysa kart açılsın mı?`,
        onayMetni: "Cariyi aç" }))) return;
      await guncelle(t.id, { mikroCariAc: { durum: "bekliyor", isteyen: ben, istekTarihi: serverTimestamp() } });
      toast("Mikro'ya gönderildi; birkaç saniye içinde cari kodu gelir.", "info");
    } else if (b.dataset.yeniden) {
      await guncelle(t.id, { mikroCari: { durum: "bekliyor" } });
    } else if (b.dataset.satis) {
      await guncelle(t.id, { mikroSatis: { durum: "bekliyor", istekTarihi: serverTimestamp() } });
    } else if (b.dataset.duzenle) {
      duzenleModal(t);
    } else if (b.dataset.reddet) {
      const neden = await girdiIste({ baslik: "Talebi reddet", metin: "Şube bu notu görecek.", etiket: "Neden", placeholder: "Örn. fiş bulunamadı, vergi no hatalı…", onayMetni: "Reddet" });
      if (!neden) return;
      await guncelle(t.id, { durum: "reddedildi", redNotu: neden, faturalayan: ben, sonucTarihi: serverTimestamp(), sonucGunu: bugun() });
      toast("Reddedildi.", "info");
    } else if (b.dataset.fatura) {
      faturaModal(t);
    }
  } catch (err) { toast(err.code || err.message || String(err), "error"); }
});

function fotoGoster(t) {
  if (!t?.foto) return;
  $("modalRoot").innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:720px;text-align:center;">
    <img src="${t.foto}" style="max-width:100%;max-height:75vh;border-radius:8px;" alt="Fiş" />
    <div class="modal__actions"><button class="btn btn-ghost" data-role="kapat">Kapat</button></div></div></div>`;
  const kapat = () => { $("modalRoot").innerHTML = ""; };
  $("modalRoot").querySelector('[data-role="kapat"]').onclick = kapat;
  $("modalRoot").querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
}

function faturaModal(t) {
  const c = cariDurum(t);
  const tip = belgeTipi(t).replace("?", "");
  $("modalRoot").innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:440px;">
    <h3>Faturalandı olarak işaretle</h3>
    <p>${kacisEt(musteriAdi(t.musteri))} · ${paraYaz(t.tutar)}${c.tip !== "kayitli" ? '<br><b style="color:var(--color-red-dark)">Dikkat: bu müşterinin Mikro cari kartı görünmüyor.</b>' : ""}</p>
    <div class="field"><label>Fatura no</label><input class="input u-mono" id="fNo" placeholder="Örn. GIB2026000001234" /></div>
    <div class="field"><label>Belge tipi</label><select class="select" id="fTip">
      <option ${tip === "e-Arşiv" ? "selected" : ""}>e-Arşiv</option><option ${tip === "e-Fatura" ? "selected" : ""}>e-Fatura</option><option>Kâğıt fatura</option></select></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-green" data-role="onay">Kaydet</button></div>
  </div></div>`;
  const root = $("modalRoot"), kapat = () => { root.innerHTML = ""; };
  root.querySelector("#fNo").focus();
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="onay"]').onclick = async (ev) => {
    const no = root.querySelector("#fNo").value.trim();
    if (!no) { toast("Fatura numarasını girin.", "error"); return; }
    ev.target.disabled = true;
    try {
      await guncelle(t.id, { durum: "faturalandi", faturaNo: no, faturaTipi: root.querySelector("#fTip").value, faturalayan: ben, sonucTarihi: serverTimestamp(), sonucGunu: bugun() });
      kapat(); toast("✅ Faturalandı; şube görecek.", "success");
    } catch (err) { ev.target.disabled = false; toast(err.code || err.message, "error"); }
  };
}

function duzenleModal(t) {
  const m = t.musteri || {};
  const alan = (id, etiket, deger, ek = "") => `<div class="field"><label>${etiket}</label><input class="input" id="d_${id}" value="${kacisEt(deger || "")}" ${ek} /></div>`;
  $("modalRoot").innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:560px;">
    <h3>Müşteri bilgilerini düzelt</h3>
    <p>Cari kartı açılmadan önce yazım hatalarını burada düzeltin.</p>
    ${alan("vkn", "Vergi no / TC kimlik no", m.vkn, 'inputmode="numeric" maxlength="11"')}
    ${m.tip === "bireysel" ? alan("ad", "Ad", m.ad) + alan("soyad", "Soyad", m.soyad) : alan("unvan", "Unvan", m.unvan) + alan("vergiDairesi", "Vergi dairesi", m.vergiDairesi)}
    ${alan("adres", "Adres", m.adres)}
    <div class="input-row">${alan("il", "İl", m.il)}${alan("ilce", "İlçe", m.ilce)}</div>
    <div class="input-row">${alan("eposta", "E-posta", m.eposta)}${alan("telefon", "Telefon", m.telefon)}</div>
    ${m.tip !== "bireysel" ? `<div class="field"><label>e-Fatura mükellefi</label><select class="select" id="d_efatura">
      <option value="" ${m.efatura == null ? "selected" : ""}>Bilinmiyor</option><option value="evet" ${m.efatura === true ? "selected" : ""}>Evet</option><option value="hayir" ${m.efatura === false ? "selected" : ""}>Hayır</option></select></div>` : ""}
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" data-role="onay">Kaydet</button></div>
  </div></div>`;
  const root = $("modalRoot"), kapat = () => { root.innerHTML = ""; };
  const v = (id) => root.querySelector("#d_" + id)?.value.trim() ?? "";
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="onay"]').onclick = async (ev) => {
    const vkn = rakam(v("vkn")), tip = kimlikTipi(vkn);
    if (!tip) { toast("Vergi no 10 hane, TC kimlik no 11 hane (geçerli) olmalı.", "error"); return; }
    if (!epostaGecerli(v("eposta"))) { toast("E-posta hatalı.", "error"); return; }
    const yeni = {
      ...m, tip, vkn, adres: v("adres"), il: v("il"), ilce: v("ilce"), eposta: v("eposta"), telefon: v("telefon"),
      ...(tip === "bireysel" ? { ad: v("ad") || m.ad || "", soyad: v("soyad") || m.soyad || "", unvan: "", vergiDairesi: "", efatura: false }
        : { unvan: v("unvan") || m.unvan || "", vergiDairesi: v("vergiDairesi") || m.vergiDairesi || "", efatura: ({ evet: true, hayir: false }[v("efatura")] ?? null) })
    };
    const veri = { musteri: yeni };
    if (vkn !== m.vkn) { veri.mikroCari = { durum: "bekliyor" }; veri.mikroCariAc = null; }   // numara değişti: yeniden sorgula
    ev.target.disabled = true;
    try { await guncelle(t.id, veri); kapat(); toast("Kaydedildi.", "success"); }
    catch (err) { ev.target.disabled = false; toast(err.code || err.message, "error"); }
  };
}
