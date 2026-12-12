// ============================================================================
// MERKEZ: transfer / iade onayı, merkeze gelen iadeyi teslim alma,
//         şube firma teslimlerini kontrol + onay (Mikro alış irsaliyesi), firma listesi
// ============================================================================
import { auth, signOut, sayfaKorumasi } from "./firebase.js";
import {
  transferleriDinle, transferOnayla, transferReddet, transferTeslimAl, MERKEZ_UID,
  firmaTeslimleriDinle, firmaTeslimiOnayla, firmaTeslimiReddet,
  direktFirmalariDinle, direktFirmalariKaydet, katalogDinle
} from "./veri.js?v=20261212";
import { arayuzHazirla, toast, onayIste, kacisEt, sayiBicimle, ondalikOku } from "./utils.js";

arayuzHazirla();
const $ = (id) => document.getElementById(id);
let ben = null, admin = false, transferler = [], firmaTeslimleri = [], firmalar = [], katalog = [];

const tarihYaz = (v) => { const d = v?.toDate ? v.toDate() : v ? new Date(v) : null; return d && !isNaN(d) ? d.toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""; };
const DURUM = {
  onay_bekliyor: ["⏳ Onay bekliyor", "badge-amber"], yolda: ["🚚 Yolda", "badge-blue"], teslim_alindi: ["✅ Teslim alındı", "badge-green"],
  reddedildi: ["✕ Reddedildi", "badge-red"], iptal: ["İptal", "badge-gray"], onaylandi: ["✅ Onaylandı", "badge-green"]
};
const rozet = (d) => { const x = DURUM[d] || [d, "badge-gray"]; return `<span class="badge ${x[1]}">${x[0]}</span>`; };
function mikro(x, alan) {
  const m = x[alan];
  if (!m) return "";
  if (m.durum === "tamam") return ` <span class="badge badge-gray">Mikro ${kacisEt(m.evrak || "")}${m.toplamTutar ? " · " + sayiBicimle(m.toplamTutar) + " ₺" : ""}</span>`;
  if (m.durum === "kismi") return ` <span class="badge badge-amber">Mikro kısmi: ${(m.bekleyen || []).length} satır yolda</span>`;
  if (m.durum === "hata") return ` <span class="badge badge-red">⚠ Mikro: ${kacisEt(m.mesaj || "")}</span>`;
  return ' <span class="badge badge-gray">Mikro\'ya yazılıyor…</span>';
}
const yonYazi = (t) => t.tip === "iade" ? `↩️ ${kacisEt(t.gonderenAd)} → MERKEZ (iade)` : `🔁 ${kacisEt(t.gonderenAd)} → ${kacisEt(t.aliciAd)}`;
const kalemYazi = (l) => (l || []).map((k) => `${kacisEt(k.kod || "")} ${kacisEt(k.ad || "")} <b>${sayiBicimle(k.miktar)}</b>${k.gelen != null && Math.abs(k.gelen - k.miktar) > 0.0005 ? ` <span style="color:#DC2626">(gelen ${sayiBicimle(k.gelen)})</span>` : ""} ${kacisEt(k.birim || "")}`).join("<br>");

/* ---------------- Başlat ---------------- */
let basladi = false;
sayfaKorumasi(["admin", "depocu"], (k) => {
  if (basladi) return; basladi = true;
  ben = k.ad || auth.currentUser?.uid || "";
  admin = k.rol === "admin";
  $("kullaniciAdi").textContent = k.ad || ""; $("rolEtiketi").textContent = k.rol;
  if (!admin) { $("geriLink").href = "ikmal.html"; $("firmalarSekme").classList.add("u-hidden"); }
  transferleriDinle(null, (l) => { transferler = l; ciz(); });
  firmaTeslimleriDinle(null, (l) => { firmaTeslimleri = l; ciz(); });
  direktFirmalariDinle((l) => { firmalar = l; firmaTaslak = l.map((f) => ({ ...f })); firmaListeCiz(); });
  katalogDinle((l) => { katalog = l || []; });
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };
document.querySelectorAll("[data-sekme]").forEach((b) => b.onclick = () => {
  document.querySelectorAll("[data-sekme]").forEach((x) => x.classList.toggle("is-active", x === b));
  ["onay", "iade", "gecmis", "firmalar"].forEach((s) => $("blok-" + s).classList.toggle("u-hidden", s !== b.dataset.sekme));
});

/* ---------------- Çizim ---------------- */
function ciz() {
  const onayT = transferler.filter((t) => t.durum === "onay_bekliyor");
  const onayF = firmaTeslimleri.filter((f) => f.durum === "onay_bekliyor");
  const iadeler = transferler.filter((t) => t.aliciUid === MERKEZ_UID && t.durum === "yolda");
  $("onayRozet").textContent = onayT.length + onayF.length; $("onayRozet").classList.toggle("u-hidden", !(onayT.length + onayF.length));
  $("iadeRozet").textContent = iadeler.length; $("iadeRozet").classList.toggle("u-hidden", !iadeler.length);

  $("blok-onay").innerHTML =
    onayT.map((t) => `<div class="tr-kart bekliyor"><div class="tr-ust">
      <div><div class="tr-baslik">${yonYazi(t)}</div>
        <div class="tr-alt">${tarihYaz(t.olusturmaTarihi)} · ${kacisEt(t.olusturan || "")}${t.not ? ` · <b>${t.tip === "iade" ? "İade nedeni" : "Not"}:</b> ${kacisEt(t.not)}` : ""}</div>
        <div style="margin-top:6px;font-size:13.5px;">${kalemYazi(t.kalemler)}</div></div>
      ${admin ? `<div class="tr-btn"><button class="btn btn-danger btn-sm" data-treddet="${t.id}">Reddet</button><button class="btn btn-primary" data-tonay="${t.id}">✅ Onayla → Mikro</button></div>` : '<span class="tr-alt">Onayı admin verir.</span>'}
    </div></div>`).join("") +
    onayF.map((f) => `<div class="tr-kart bekliyor"><div class="tr-ust">
      <div><div class="tr-baslik">📦 ${kacisEt(f.subeAdi)} ← ${kacisEt(f.firmaAd)} <span class="tr-alt">(${kacisEt(f.firmaKod)})</span></div>
        <div class="tr-alt">İrsaliye ${kacisEt(f.irsaliyeNo)} · ${kacisEt(f.irsaliyeTarihi || "")} · girildi ${tarihYaz(f.olusturmaTarihi)} · ${kacisEt(f.olusturan || "")}${f.not ? " · " + kacisEt(f.not) : ""}</div>
        <div style="margin-top:6px;font-size:13.5px;">${kalemYazi(f.kalemler)}</div></div>
      <div style="display:flex;flex-direction:column;gap:8px;align-items:flex-end;">
        ${f.foto ? `<img class="foto" src="${f.foto}" data-foto="${f.id}" alt="İrsaliye" />` : '<span class="badge badge-amber">Fotoğraf yok</span>'}
        ${admin ? `<div class="tr-btn"><button class="btn btn-danger btn-sm" data-freddet="${f.id}">Reddet</button><button class="btn btn-primary" data-fkontrol="${f.id}">🔍 Kontrol et ve onayla</button></div>` : ""}
      </div></div></div>`).join("") ||
    '<div class="tr-kart tr-alt">Onay bekleyen kayıt yok.</div>';

  $("blok-iade").innerHTML = iadeler.map((t) => `<div class="tr-kart"><div class="tr-ust">
      <div><div class="tr-baslik">${yonYazi(t)}${mikro(t, "mikroAktarim")}</div>
        <div class="tr-alt">${tarihYaz(t.onayTarihi)}${t.not ? ` · <b>İade nedeni:</b> ${kacisEt(t.not)}` : ""}</div>
        <div style="margin-top:6px;font-size:13.5px;">${kalemYazi(t.kalemler)}</div></div>
      <button class="btn btn-green" data-iteslim="${t.id}">✅ Teslim Aldım</button>
    </div></div>`).join("") || '<div class="tr-kart tr-alt">Yolda merkeze gelen iade yok.</div>';

  const gecmis = [
    ...transferler.filter((t) => t.durum !== "onay_bekliyor").map((t) => ({ t: t.olusturmaTarihi, h: `<div class="tr-kart"><div class="tr-baslik" style="font-size:14.5px;">${yonYazi(t)} ${rozet(t.durum)}${mikro(t, "mikroAktarim")}${mikro(t, "mikroOnay")}</div>
        <div class="tr-alt">${tarihYaz(t.olusturmaTarihi)}${t.onaylayan ? " · onay " + kacisEt(t.onaylayan) : ""}${t.teslimAlan ? " · teslim " + kacisEt(t.teslimAlan) : ""}${t.redNotu ? " · red: " + kacisEt(t.redNotu) : ""}${t.not ? " · " + kacisEt(t.not) : ""}</div>
        <div style="margin-top:4px;font-size:13px;">${kalemYazi(t.kalemler)}</div></div>` })),
    ...firmaTeslimleri.filter((f) => f.durum !== "onay_bekliyor").map((f) => ({ t: f.olusturmaTarihi, h: `<div class="tr-kart"><div class="tr-baslik" style="font-size:14.5px;">📦 ${kacisEt(f.subeAdi)} ← ${kacisEt(f.firmaAd)} · irs. ${kacisEt(f.irsaliyeNo)} ${rozet(f.durum)}${mikro(f, "mikroIrsaliye")}</div>
        <div class="tr-alt">${tarihYaz(f.olusturmaTarihi)}${f.onaylayan ? " · onay " + kacisEt(f.onaylayan) : ""}${f.redNotu ? " · red: " + kacisEt(f.redNotu) : ""}${(f.mikroIrsaliye?.uyarilar || []).length ? " · ⚠ " + kacisEt(f.mikroIrsaliye.uyarilar.join(" · ")) : ""}</div>
        <div style="margin-top:4px;font-size:13px;">${kalemYazi(f.kalemler)}</div></div>` }))
  ].sort((a, b) => (b.t?.toMillis?.() || 0) - (a.t?.toMillis?.() || 0));
  $("blok-gecmis").innerHTML = gecmis.map((x) => x.h).join("") || '<div class="tr-kart tr-alt">Kayıt yok.</div>';
}

/* ---------------- Olaylar ---------------- */
document.addEventListener("click", async (e) => {
  const img = e.target.closest("img[data-foto]");
  if (img) { const w = window.open(); if (w) w.document.write(`<img src="${img.src}" style="max-width:100%">`); return; }
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.tonay) {
      const t = transferler.find((x) => x.id === b.dataset.tonay);
      if (!(await onayIste({ baslik: "Transferi onayla", metin: `${t.tip === "iade" ? "İade" : "Transfer"} onaylanınca Mikro'ya nakliye fişi yazılır, mal yolda görünür. Onaylansın mı?`, onayMetni: "Onayla" }))) return;
      await transferOnayla(t.id, ben); toast("✅ Onaylandı, Mikro'ya yazılıyor.", "success");
    } else if (b.dataset.treddet) {
      const not = await notSor("Transferi reddet", "Şubeye görünecek red nedeni:");
      if (not != null) { await transferReddet(b.dataset.treddet, not, ben); toast("Reddedildi.", "info"); }
    } else if (b.dataset.freddet) {
      const not = await notSor("Firma teslimini reddet", "Şubeye görünecek red nedeni:");
      if (not != null) { await firmaTeslimiReddet(b.dataset.freddet, not, ben); toast("Reddedildi.", "info"); }
    } else if (b.dataset.fkontrol) firmaKontrolModal(firmaTeslimleri.find((x) => x.id === b.dataset.fkontrol));
    else if (b.dataset.iteslim) iadeTeslimModal(transferler.find((x) => x.id === b.dataset.iteslim));
  } catch (err) { toast(err.message || String(err), "error"); }
});

function notSor(baslik, etiket) {
  return new Promise((coz) => {
    const root = $("modalRoot");
    root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:420px;"><h3>${kacisEt(baslik)}</h3>
      <div class="field"><label>${kacisEt(etiket)}</label><input class="input" id="notGir" /></div>
      <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-danger" data-role="tamam">Reddet</button></div></div></div>`;
    const kapat = (v) => { root.innerHTML = ""; coz(v); };
    root.querySelector('[data-role="iptal"]').onclick = () => kapat(null);
    root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(null); };
    root.querySelector('[data-role="tamam"]').onclick = () => kapat($("notGir").value.trim());
    $("notGir").focus();
  });
}

function firmaKontrolModal(f) {
  if (!f) return;
  const root = $("modalRoot");
  const satirlar = (f.kalemler || []).map((k) => ({ ...k }));
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:720px;">
    <h3>🔍 ${kacisEt(f.subeAdi)} ← ${kacisEt(f.firmaAd)} · irsaliye ${kacisEt(f.irsaliyeNo)}</h3>
    <div style="display:flex;gap:12px;flex-wrap:wrap;">
      ${f.foto ? `<img class="foto" src="${f.foto}" data-foto="${f.id}" alt="İrsaliye" style="max-width:280px;" />` : '<span class="badge badge-amber">Fotoğraf yok</span>'}
      <div style="flex:1;min-width:300px;"><div class="table-wrap"><table class="data-table">
        <thead><tr><th>Stok kodu</th><th>Ürün</th><th class="sayi">Miktar</th><th></th></tr></thead>
        <tbody id="fkSatir"></tbody></table></div>
        <p class="tr-alt">İrsaliyeyle karşılaştırın; miktarı ya da kodu düzeltebilir, satırı silebilirsiniz.</p></div>
    </div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-primary" data-role="onay">✅ Onayla → Mikro alış irsaliyesi</button></div>
  </div></div>`;
  const ciz2 = () => {
    $("fkSatir").innerHTML = satirlar.map((k, i) => `<tr>
      <td><input class="input" data-i="${i}" data-f="kod" value="${kacisEt(k.kod)}" style="width:110px;" /></td>
      <td>${kacisEt(k.ad)}</td>
      <td class="sayi"><input class="input" data-i="${i}" data-f="miktar" value="${k.miktar}" inputmode="decimal" style="width:90px;text-align:right;" /> ${kacisEt(k.birim || "")}</td>
      <td><button class="btn btn-danger btn-sm" data-sil="${i}">✕</button></td></tr>`).join("");
    $("fkSatir").querySelectorAll("input").forEach((inp) => inp.oninput = () => {
      const k = satirlar[Number(inp.dataset.i)];
      if (inp.dataset.f === "miktar") k.miktar = ondalikOku(inp.value) || 0;
      else { k.kod = inp.value.trim(); const u = katalog.find((x) => x.stokKodu === k.kod); if (u) k.ad = u.ad || k.ad; }
    });
    $("fkSatir").querySelectorAll("[data-sil]").forEach((b) => b.onclick = () => { satirlar.splice(Number(b.dataset.sil), 1); ciz2(); });
  };
  ciz2();
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="onay"]').onclick = async (ev) => {
    const temiz = satirlar.filter((k) => k.miktar > 0);
    if (!temiz.length) { toast("Satır kalmadı; reddetmeyi kullanın.", "error"); return; }
    ev.target.disabled = true;
    try { await firmaTeslimiOnayla(f.id, temiz, ben); kapat(); toast("✅ Onaylandı, Mikro'ya alış irsaliyesi yazılıyor.", "success"); }
    catch (err) { ev.target.disabled = false; toast(err.message || String(err), "error"); }
  };
}

function iadeTeslimModal(t) {
  if (!t) return;
  const root = $("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:560px;">
    <h3>↩️ İade teslim al — ${kacisEt(t.gonderenAd)}</h3>
    <p style="font-size:13px;margin:0 0 8px;">Gelen miktarı yazın; boş bırakılan satır gönderildiği kadar gelmiş sayılır.</p>
    <div class="table-wrap" style="max-height:55vh;overflow:auto;"><table class="data-table">
      <thead><tr><th>Ürün</th><th class="sayi">Gönderilen</th><th class="sayi">Gelen</th></tr></thead>
      <tbody>${(t.kalemler || []).map((k, i) => `<tr><td><b>${kacisEt(k.ad)}</b><div class="cell-code">${kacisEt(k.kod)}</div></td>
        <td class="sayi">${sayiBicimle(k.miktar)} ${kacisEt(k.birim || "")}</td>
        <td class="sayi"><input class="input" data-gelen="${i}" inputmode="decimal" placeholder="${sayiBicimle(k.miktar)}" style="width:90px;text-align:right;" /></td></tr>`).join("")}</tbody>
    </table></div>
    <div class="modal__actions"><button class="btn btn-ghost" data-role="iptal">Vazgeç</button><button class="btn btn-green" data-role="onay">Teslim Aldım</button></div>
  </div></div>`;
  const kapat = () => { root.innerHTML = ""; };
  root.querySelector('[data-role="iptal"]').onclick = kapat;
  root.querySelector('[data-role="backdrop"]').onclick = (e) => { if (e.target.dataset.role === "backdrop") kapat(); };
  root.querySelector('[data-role="onay"]').onclick = async (ev) => {
    const gelenler = {};
    root.querySelectorAll("[data-gelen]").forEach((inp) => { const v = inp.value.trim(); if (v !== "") gelenler[inp.dataset.gelen] = ondalikOku(v) || 0; });
    ev.target.disabled = true;
    try { const r = await transferTeslimAl(t.id, gelenler, ben); kapat(); toast(r.eksik ? `✅ Teslim alındı, ${r.eksik} ürün eksik.` : "✅ İade teslim alındı (Mikro'da 99'a girer).", "success", 5000); }
    catch (err) { ev.target.disabled = false; toast(err.message || String(err), "error"); }
  };
}

/* ---------------- Firma listesi ---------------- */
let firmaTaslak = null;
function firmaListeCiz() {
  if (!firmaTaslak) firmaTaslak = firmalar.map((f) => ({ ...f }));
  $("firmaListe").innerHTML = firmaTaslak.map((f, i) => `<div class="firma-satir">
    <input class="input" data-fi="${i}" data-f="kod" placeholder="Cari kodu" value="${kacisEt(f.kod || "")}" />
    <input class="input" data-fi="${i}" data-f="ad" placeholder="Firma adı" value="${kacisEt(f.ad || "")}" />
    <button class="btn btn-danger btn-sm" data-fsil="${i}">✕</button></div>`).join("") || '<div class="tr-alt">Henüz firma yok.</div>';
  $("firmaListe").querySelectorAll("input").forEach((inp) => inp.oninput = () => { firmaTaslak[Number(inp.dataset.fi)][inp.dataset.f] = inp.value; });
  $("firmaListe").querySelectorAll("[data-fsil]").forEach((b) => b.onclick = () => { firmaTaslak.splice(Number(b.dataset.fsil), 1); firmaListeCiz(); });
}
$("firmaEkleBtn").onclick = () => { firmaTaslak = firmaTaslak || []; firmaTaslak.push({ kod: "", ad: "" }); firmaListeCiz(); };
$("firmaKaydetBtn").onclick = async () => {
  const liste = (firmaTaslak || []).map((f) => ({ kod: String(f.kod || "").trim(), ad: String(f.ad || "").trim() })).filter((f) => f.kod && f.ad);
  try { await direktFirmalariKaydet(liste); firmaTaslak = null; toast(`✅ ${liste.length} firma kaydedildi.`, "success"); }
  catch (err) { toast("Kaydedilemedi: " + (err.code || err.message), "error"); }
};
