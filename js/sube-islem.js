// ============================================================================
// ŞUBE: Transfer gönder / Merkeze iade / Gelen transferi teslim al / Firmadan mal geldi
// ============================================================================
import { auth, signOut, sayfaKorumasi, db } from "./firebase.js";
import {
  katalogDinle, transferOlustur, transferleriDinle, transferIptal, transferTeslimAl,
  direktFirmalariDinle, firmaTeslimiOlustur, firmaTeslimleriDinle, firmaTeslimiSil
} from "./veri.js?v=20261212";
import { arayuzHazirla, toast, onayIste, kacisEt, sayiBicimle, ondalikOku } from "./utils.js";
import { collection, getDocs, query, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

arayuzHazirla();
const $ = (id) => document.getElementById(id);
let ben = null, katalog = [], firmalar = [], transferler = [], firmaTeslimleri = [], subeler = [];
let fotoVeri = "";

const tarihYaz = (v) => { const d = v?.toDate ? v.toDate() : v ? new Date(v) : null; return d && !isNaN(d) ? d.toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""; };
const DURUM = {
  onay_bekliyor: ["⏳ Merkez onayı bekliyor", "badge-amber"], yolda: ["🚚 Yolda", "badge-blue"],
  teslim_alindi: ["✅ Teslim alındı", "badge-green"], reddedildi: ["✕ Reddedildi", "badge-red"],
  iptal: ["İptal", "badge-gray"], onaylandi: ["✅ Onaylandı", "badge-green"]
};
const durumRozet = (d) => { const x = DURUM[d] || [d, "badge-gray"]; return `<span class="badge ${x[1]}">${x[0]}</span>`; };
function mikroYazi(x, alan) {
  const m = x[alan];
  if (!m) return "";
  if (m.durum === "tamam") return ` <span class="badge badge-gray">Mikro ${kacisEt(m.evrak || "")}</span>`;
  if (m.durum === "hata") return ` <span class="badge badge-red" title="${kacisEt(m.mesaj || "")}">Mikro hata</span>`;
  return ' <span class="badge badge-gray">Mikro\'ya yazılıyor…</span>';
}

/* ---------------- Başlat ---------------- */
let basladi = false;
sayfaKorumasi(["sube"], async (k) => {
  if (basladi) return; basladi = true;
  ben = { uid: auth.currentUser?.uid || k.uid, ad: k.subeAdi || k.ad || "", kullaniciAd: k.ad || "" };
  $("kullaniciAdi").textContent = k.ad || ""; $("rolEtiketi").textContent = k.rol;
  if (k.franchisee) { $("franchiseUyari").classList.remove("u-hidden"); $("icerik").classList.add("u-hidden"); return; }
  $("irsTarih").value = new Date().toISOString().slice(0, 10);
  katalogDinle((l) => {
    katalog = (l || []).filter((u) => u.aktif !== false);
    $("katKodList").innerHTML = katalog.map((u) => `<option value="${kacisEt(u.stokKodu || "")}">${kacisEt(u.ad || "")}</option>`).join("");
    $("katAdList").innerHTML = katalog.map((u) => `<option value="${kacisEt(u.ad || "")}">`).join("");
  });
  direktFirmalariDinle((l) => {
    firmalar = l;
    $("firmaSec").innerHTML = '<option value="">— Firma seçin —</option>' + l.map((f) => `<option value="${kacisEt(f.kod)}">${kacisEt(f.ad)}</option>`).join("");
    if (!l.length) $("firmaSec").innerHTML = '<option value="">Merkez henüz firma tanımlamadı</option>';
  });
  try {
    const snap = await getDocs(query(collection(db, "kullanicilar"), where("rol", "==", "sube")));
    subeler = snap.docs.map((d) => ({ uid: d.id, ...d.data() }))
      .filter((s) => s.uid !== ben.uid && !s.franchisee && s.aktif !== false)
      .sort((a, b) => (a.subeAdi || a.ad || "").localeCompare(b.subeAdi || b.ad || "", "tr"));
    $("aliciSec").innerHTML = '<option value="">— Şube seçin —</option>' + subeler.map((s) => `<option value="${s.uid}">${kacisEt(s.subeAdi || s.ad)}</option>`).join("");
  } catch (e) { toast("Şube listesi okunamadı: " + (e.code || e.message), "error"); }
  transferleriDinle(ben.uid, (l) => { transferler = l; ciz(); });
  firmaTeslimleriDinle(ben.uid, (l) => { firmaTeslimleri = l; ciz(); });
  kalemSatiriEkle("gonderKalemler"); kalemSatiriEkle("firmaKalemler");
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };

/* ---------------- Sekmeler ---------------- */
document.querySelectorAll("[data-sekme]").forEach((b) => b.onclick = () => {
  document.querySelectorAll("[data-sekme]").forEach((x) => x.classList.toggle("is-active", x === b));
  ["gonder", "gelen", "firma", "gecmis"].forEach((s) => $("blok-" + s).classList.toggle("u-hidden", s !== b.dataset.sekme));
});
document.querySelectorAll('input[name="tur"]').forEach((r) => r.onchange = () => {
  const iade = document.querySelector('input[name="tur"]:checked').value === "iade";
  $("aliciAlan").classList.toggle("u-hidden", iade);
  $("notEtiket").textContent = iade ? "İade nedeni" : "Not";
  $("gonderNot").placeholder = iade ? "Örn. bozuk ambalaj, SKT yakın, fazla geldi…" : "İsteğe bağlı";
});

/* ---------------- Ürün satırları ---------------- */
function kalemSatiriEkle(kutuId) {
  const div = document.createElement("div");
  div.className = "kalem-satiri";
  div.innerHTML = `
    <div class="field" style="margin:0"><label>Stok kodu</label><input class="input" data-f="kod" list="katKodList" autocomplete="off" /></div>
    <div class="field genis" style="margin:0"><label>Ürün</label><input class="input" data-f="ad" list="katAdList" autocomplete="off" /></div>
    <div class="field" style="margin:0"><label>Miktar</label><input class="input" data-f="miktar" inputmode="decimal" /></div>
    <div class="field" style="margin:0"><label>Birim</label><input class="input" data-f="birim" value="KG" /></div>
    <button class="btn btn-danger btn-sm" type="button" title="Sil">✕</button>`;
  const kod = div.querySelector('[data-f="kod"]'), ad = div.querySelector('[data-f="ad"]'), birim = div.querySelector('[data-f="birim"]');
  kod.addEventListener("change", () => { const u = katalog.find((x) => x.stokKodu === kod.value.trim()); if (u) { ad.value = u.ad || ""; if (u.birim) birim.value = u.birim; } });
  ad.addEventListener("change", () => { const u = katalog.find((x) => x.ad === ad.value.trim()); if (u) { kod.value = u.stokKodu || ""; if (u.birim) birim.value = u.birim; } });
  div.querySelector("button").onclick = () => div.remove();
  $(kutuId).appendChild(div);
}
document.querySelectorAll("[data-kalem-ekle]").forEach((b) => b.onclick = () => kalemSatiriEkle(b.dataset.kalemEkle));
const kalemleriOku = (kutuId) => [...$(kutuId).querySelectorAll(".kalem-satiri")].map((d) => ({
  kod: d.querySelector('[data-f="kod"]').value.trim(), ad: d.querySelector('[data-f="ad"]').value.trim(),
  miktar: ondalikOku(d.querySelector('[data-f="miktar"]').value) || 0, birim: d.querySelector('[data-f="birim"]').value.trim() || "KG"
})).filter((k) => k.kod || k.ad);
const kalemleriTemizle = (kutuId) => { $(kutuId).innerHTML = ""; kalemSatiriEkle(kutuId); };

/* ---------------- Transfer / iade gönder ---------------- */
$("gonderBtn").onclick = async () => {
  const tip = document.querySelector('input[name="tur"]:checked').value;
  const alici = subeler.find((s) => s.uid === $("aliciSec").value);
  if (tip === "sube" && !alici) { toast("Alıcı şubeyi seçin.", "error"); return; }
  const kalemler = kalemleriOku("gonderKalemler");
  if (kalemler.some((k) => !k.kod)) { toast("Her ürünün stok kodu olmalı. Listeden seçin.", "error"); return; }
  if (kalemler.some((k) => !(k.miktar > 0))) { toast("Miktarları girin.", "error"); return; }
  if (tip === "iade" && !$("gonderNot").value.trim()) { toast("İade nedenini yazın.", "error"); return; }
  const hedef = tip === "iade" ? "MERKEZE İADE" : (alici.subeAdi || alici.ad);
  if (!(await onayIste({ baslik: tip === "iade" ? "Merkeze iade" : "Şube transferi", metin: `${kalemler.length} ürün → ${hedef}. Merkez onayına gönderilsin mi?`, onayMetni: "Gönder" }))) return;
  $("gonderBtn").disabled = true;
  try {
    await transferOlustur({ tip, gonderen: ben, alici: alici ? { uid: alici.uid, ad: alici.subeAdi || alici.ad } : null, kalemler, not: $("gonderNot").value.trim() });
    toast("✅ Merkez onayına gönderildi.", "success");
    kalemleriTemizle("gonderKalemler"); $("gonderNot").value = "";
  } catch (e) { toast(e.message || String(e), "error"); }
  finally { $("gonderBtn").disabled = false; }
};

/* ---------------- Firmadan mal geldi ---------------- */
$("irsFoto").onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) { fotoVeri = ""; $("fotoOnizleme").classList.add("u-hidden"); return; }
  try {
    fotoVeri = await fotoKucult(f, 1280, 0.6);
    $("fotoOnizleme").src = fotoVeri; $("fotoOnizleme").classList.remove("u-hidden");
  } catch { toast("Fotoğraf okunamadı.", "error"); }
};
function fotoKucult(dosya, enBuyuk, kalite) {
  return new Promise((coz, red) => {
    const img = new Image(), url = URL.createObjectURL(dosya);
    img.onload = () => {
      const o = Math.min(1, enBuyuk / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * o); c.height = Math.round(img.height * o);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let v = c.toDataURL("image/jpeg", kalite);
      if (v.length > 700000) v = c.toDataURL("image/jpeg", 0.4);   // Firestore belge sınırı için
      coz(v);
    };
    img.onerror = red; img.src = url;
  });
}
$("firmaKaydetBtn").onclick = async () => {
  const firma = firmalar.find((f) => f.kod === $("firmaSec").value);
  if (!firma) { toast("Firmayı seçin.", "error"); return; }
  if (!$("irsNo").value.trim()) { toast("İrsaliye numarasını girin.", "error"); return; }
  const kalemler = kalemleriOku("firmaKalemler");
  if (!kalemler.length || kalemler.some((k) => !(k.miktar > 0))) { toast("Ürünleri ve miktarları girin.", "error"); return; }
  if (!fotoVeri && !(await onayIste({ baslik: "Fotoğraf yok", metin: "İrsaliye fotoğrafı eklemediniz. Yine de gönderilsin mi?", onayMetni: "Gönder" }))) return;
  $("firmaKaydetBtn").disabled = true;
  try {
    await firmaTeslimiOlustur({
      subeUid: ben.uid, subeAdi: ben.ad, olusturan: ben.kullaniciAd,
      firmaKod: firma.kod, firmaAd: firma.ad, irsaliyeNo: $("irsNo").value.trim(), irsaliyeTarihi: $("irsTarih").value,
      kalemler, not: $("firmaNot").value.trim(), ...(fotoVeri ? { foto: fotoVeri } : {})
    });
    toast("✅ Merkez onayına gönderildi.", "success");
    kalemleriTemizle("firmaKalemler"); $("irsNo").value = ""; $("firmaNot").value = ""; $("irsFoto").value = "";
    fotoVeri = ""; $("fotoOnizleme").classList.add("u-hidden");
  } catch (e) { toast(e.message || String(e), "error"); }
  finally { $("firmaKaydetBtn").disabled = false; }
};

/* ---------------- Listeler ---------------- */
function ciz() {
  const gelen = transferler.filter((t) => t.aliciUid === ben.uid && t.durum === "yolda");
  $("gelenRozet").textContent = gelen.length;
  $("gelenRozet").classList.toggle("u-hidden", !gelen.length);
  $("gelenListe").innerHTML = gelen.map((t) => `
    <div class="liste-satir">
      <div><div class="baslik">${kacisEt(t.gonderenAd)} → size</div>
        <div class="alt">${(t.kalemler || []).length} ürün · ${tarihYaz(t.onayTarihi || t.olusturmaTarihi)}${t.not ? " · " + kacisEt(t.not) : ""}</div></div>
      <button class="btn btn-green" data-teslim="${t.id}">✅ Teslim Aldım</button>
    </div>`).join("") || '<div class="u-text-soft">Yolda size gelen transfer yok.</div>';

  $("gecmisTransfer").innerHTML = transferler.map((t) => {
    const giden = t.gonderenUid === ben.uid;
    const yon = t.tip === "iade" ? "↩️ Merkeze iade" : giden ? `🔁 → ${kacisEt(t.aliciAd)}` : `🔁 ${kacisEt(t.gonderenAd)} → size`;
    return `<div class="liste-satir">
      <div><div class="baslik">${yon} ${durumRozet(t.durum)}${mikroYazi(t, "mikroAktarim")}</div>
        <div class="alt">${(t.kalemler || []).map((k) => `${kacisEt(k.ad || k.kod)} ${sayiBicimle(k.miktar)}${k.gelen != null && k.gelen !== k.miktar ? ` (gelen ${sayiBicimle(k.gelen)})` : ""} ${kacisEt(k.birim || "")}`).join(" · ")}</div>
        <div class="alt">${tarihYaz(t.olusturmaTarihi)}${t.not ? " · " + kacisEt(t.not) : ""}${t.redNotu ? ` · <b>Red: ${kacisEt(t.redNotu)}</b>` : ""}</div></div>
      ${giden && t.durum === "onay_bekliyor" ? `<button class="btn btn-ghost btn-sm" data-iptal="${t.id}">İptal et</button>` : ""}
    </div>`;
  }).join("") || '<div class="u-text-soft">Kayıt yok.</div>';

  $("gecmisFirma").innerHTML = firmaTeslimleri.map((f) => `
    <div class="liste-satir">
      <div><div class="baslik">📦 ${kacisEt(f.firmaAd)} · irsaliye ${kacisEt(f.irsaliyeNo)} ${durumRozet(f.durum)}${mikroYazi(f, "mikroIrsaliye")}</div>
        <div class="alt">${(f.kalemler || []).map((k) => `${kacisEt(k.ad || k.kod)} ${sayiBicimle(k.miktar)} ${kacisEt(k.birim || "")}`).join(" · ")}</div>
        <div class="alt">${tarihYaz(f.olusturmaTarihi)}${f.redNotu ? ` · <b>Red: ${kacisEt(f.redNotu)}</b>` : ""}</div></div>
      ${f.durum === "onay_bekliyor" ? `<button class="btn btn-ghost btn-sm" data-fsil="${f.id}">Sil</button>` : ""}
    </div>`).join("") || '<div class="u-text-soft">Kayıt yok.</div>';
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.iptal) {
      if (await onayIste({ baslik: "Transferi iptal et", metin: "Bu transfer iptal edilsin mi?", onayMetni: "İptal et" })) { await transferIptal(b.dataset.iptal); toast("İptal edildi.", "info"); }
    } else if (b.dataset.fsil) {
      if (await onayIste({ baslik: "Kaydı sil", metin: "Onay bekleyen bu firma teslimi silinsin mi?", onayMetni: "Sil" })) { await firmaTeslimiSil(b.dataset.fsil); toast("Silindi.", "info"); }
    } else if (b.dataset.teslim) teslimModal(transferler.find((t) => t.id === b.dataset.teslim));
  } catch (err) { toast(err.message || String(err), "error"); }
});

function teslimModal(t) {
  if (!t) return;
  const root = $("modalRoot");
  root.innerHTML = `<div class="modal-backdrop" data-role="backdrop"><div class="modal" style="max-width:560px;">
    <h3>✅ Teslim al — ${kacisEt(t.gonderenAd)}</h3>
    <p style="font-size:13px;margin:0 0 8px;">Gelen miktarı yazın. Boş bırakılan satır gönderildiği kadar gelmiş sayılır; hiç gelmediyse 0 yazın.</p>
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
    try {
      const r = await transferTeslimAl(t.id, gelenler, ben.kullaniciAd || ben.ad);
      kapat();
      toast(r.eksik ? `✅ Teslim alındı. ${r.eksik} ürün eksik geldi; merkez görecek.` : "✅ Teslim alındı.", "success", 5000);
    } catch (err) { ev.target.disabled = false; toast(err.message || String(err), "error"); }
  };
}
