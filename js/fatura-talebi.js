// ============================================================================
// ŞUBE: Müşteri fatura talebi (fişle yapılan satışa fatura)
// ============================================================================
import { auth, signOut, sayfaKorumasi, db } from "./firebase.js";
import {
  collection, addDoc, doc, deleteDoc, onSnapshot, query, where, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { arayuzHazirla, toast, onayIste, kacisEt } from "./utils.js";
import {
  rakam, kimlikTipi, vknGecerli, tcknGecerli, epostaGecerli, durumRozet, musteriAdi, paraYaz, paraOku, gunYaz, tarihYaz, fotoKucult
} from "./fatura-ortak.js?v=20261213";

arayuzHazirla();
const $ = (id) => document.getElementById(id);
let ben = null, talepler = [], fotoVeri = "", kayitli = null, sorguIptal = null;

/* ---------------- Başlat ---------------- */
let basladi = false;
sayfaKorumasi(["sube"], (k) => {
  if (basladi) return; basladi = true;
  ben = { uid: auth.currentUser?.uid || k.uid, ad: k.subeAdi || k.ad || "", kullaniciAd: k.ad || "" };
  $("kullaniciAdi").textContent = k.ad || ""; $("rolEtiketi").textContent = k.rol;
  if (k.franchisee) { $("franchiseUyari").classList.remove("u-hidden"); $("icerik").classList.add("u-hidden"); return; }
  $("satisTarihi").value = new Date().toLocaleDateString("sv-SE");
  onSnapshot(query(collection(db, "faturaTalepleri"), where("subeUid", "==", ben.uid)), (snap) => {
    talepler = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.olusturmaTarihi?.toMillis?.() || 0) - (a.olusturmaTarihi?.toMillis?.() || 0));
    listeCiz();
  }, (e) => { $("liste").innerHTML = `<div class="u-text-soft">Liste okunamadı: ${kacisEt(e.code || e.message)}</div>`; });
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };

/* ---------------- Müşteri: kimlik no -> kurumsal / bireysel ---------------- */
function tipGoster() {
  const v = rakam($("vkn").value);
  const tip = v.length === 11 ? "bireysel" : "kurumsal";
  document.querySelectorAll(".kurumsal").forEach((x) => x.classList.toggle("u-hidden", tip !== "kurumsal"));
  document.querySelectorAll(".bireysel").forEach((x) => x.classList.toggle("u-hidden", tip !== "bireysel"));
  const ip = $("vknIpucu");
  let uyari = "";
  if (v.length === 10 && !vknGecerli(v)) uyari = "Kontrol basamağı tutmuyor; numarayı bir daha kontrol edin. Doğruysa devam edebilirsiniz.";
  if (v.length === 11 && !tcknGecerli(v)) uyari = "Bu TC kimlik numarası geçersiz, kontrol edin.";
  ip.textContent = uyari || (v.length === 11 ? "Şahıs (TC kimlik no) — e-Arşiv fatura kesilir." : "Numarayı yazıp Sorgula'ya basın; müşteri merkezde kayıtlıysa bilgileri kendiliğinden gelir.");
  ip.style.color = uyari ? "var(--color-red-dark)" : "";
}
$("vkn").addEventListener("input", () => {
  $("vkn").value = rakam($("vkn").value).slice(0, 11);
  if (kayitli) { kayitli = null; sonucYaz(""); }
  tipGoster();
});
$("vkn").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sorgula(); } });

function sonucYaz(sinif, html = "") {
  const el = $("sorguSonuc");
  el.className = "sorgu-sonuc" + (sinif ? " goster " + sinif : "");
  el.innerHTML = html;
}

/* Merkezdeki Mikro'da sorgu: cariSorgulari'na yazar, sunucudaki işçi cevaplar */
$("sorgulaBtn").onclick = () => sorgula();
async function sorgula() {
  const v = rakam($("vkn").value);
  if (!kimlikTipi(v)) { toast("Vergi no 10 hane, TC kimlik no 11 hane olmalı (TC kimlik no geçerli olmalı).", "error"); return; }
  if (sorguIptal) sorguIptal();
  $("sorgulaBtn").disabled = true;
  sonucYaz("yok", '<span class="spinner spinner-dark" style="width:14px;height:14px;vertical-align:-2px;"></span> Merkezde aranıyor…');
  let bitti = false;
  const bitir = () => { bitti = true; $("sorgulaBtn").disabled = false; if (sorguIptal) { sorguIptal(); sorguIptal = null; } };
  try {
    const ref = await addDoc(collection(db, "cariSorgulari"), {
      vkn: v, isteyenUid: ben.uid, subeAdi: ben.ad, tarih: serverTimestamp(), sorgu: { durum: "bekliyor" }
    });
    const zaman = setTimeout(() => {
      if (bitti) return; bitir();
      sonucYaz("yok", "Merkez sistemi şu an cevap vermedi. Bilgileri elle girip gönderebilirsiniz; merkez kontrol eder.");
    }, 15000);
    sorguIptal = onSnapshot(ref, (s) => {
      const q = s.data()?.sorgu || {};
      if (q.durum === "tamam") {
        clearTimeout(zaman); bitir();
        const r = q.sonuc || {};
        if (r.bulundu) {
          kayitli = { cariKod: r.cariKod, unvan: r.unvan };
          doldur(r);
          sonucYaz("bulundu", `✓ Kayıtlı müşteri: <b>${kacisEt(r.unvan)}</b> <span class="u-mono">(${kacisEt(r.cariKod)})</span>. Bilgiler dolduruldu; değişiklik varsa düzeltin.`);
        } else {
          kayitli = null;
          sonucYaz("yok", "Bu numarayla kayıtlı müşteri yok. Yeni müşteri: aşağıdaki bilgileri eksiksiz girin, merkez kartını açar.");
          (rakam($("vkn").value).length === 11 ? $("ad") : $("unvan")).focus();
        }
      } else if (q.durum === "hata") {
        clearTimeout(zaman); bitir();
        sonucYaz("hata", "Sorgu yapılamadı: " + kacisEt(q.mesaj || "") + ". Bilgileri elle girebilirsiniz.");
      }
    });
  } catch (e) {
    bitir();
    sonucYaz("hata", "Sorgu gönderilemedi: " + kacisEt(e.code || e.message) + ". Bilgileri elle girebilirsiniz.");
  }
}

function doldur(r) {
  const set = (id, v) => { if (v) $(id).value = v; };
  if (rakam($("vkn").value).length === 11) {
    const p = String(r.unvan || "").trim().split(/\s+/);
    if (p.length > 1) { set("soyad", p.pop()); set("ad", p.join(" ")); } else set("ad", p[0]);
  } else set("unvan", r.unvan);
  set("vergiDairesi", r.vergiDairesi); set("adres", r.adres); set("il", r.il); set("ilce", r.ilce);
  set("eposta", r.eposta); set("telefon", r.telefon);
  if (r.efatura === true) $("efatura").value = "evet";
}

/* ---------------- Fiş fotoğrafı ---------------- */
$("fisFoto").onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) { fotoVeri = ""; $("fotoOnizleme").classList.add("u-hidden"); return; }
  try { fotoVeri = await fotoKucult(f); $("fotoOnizleme").src = fotoVeri; $("fotoOnizleme").classList.remove("u-hidden"); }
  catch { toast("Fotoğraf okunamadı.", "error"); }
};

/* ---------------- Gönder ---------------- */
function formuOku() {
  const v = rakam($("vkn").value), tip = kimlikTipi(v);
  const deger = (id) => $(id).value.trim();
  const m = {
    tip, vkn: v,
    unvan: tip === "kurumsal" ? deger("unvan") : "",
    ad: tip === "bireysel" ? deger("ad") : "", soyad: tip === "bireysel" ? deger("soyad") : "",
    vergiDairesi: tip === "kurumsal" ? deger("vergiDairesi") : "",
    efatura: tip === "kurumsal" ? ({ evet: true, hayir: false }[$("efatura").value] ?? null) : false,
    adres: deger("adres"), il: deger("il"), ilce: deger("ilce"), eposta: deger("eposta"), telefon: deger("telefon")
  };
  const hatalar = [];
  if (!tip) hatalar.push("Vergi no 10 / TC kimlik no 11 hane");
  if (!kayitli) {   // kayıtlı müşteride merkezde bilgi zaten var; yeni müşteride hepsi gerekli
    if (tip === "kurumsal" && !m.unvan) hatalar.push("Unvan");
    if (tip === "kurumsal" && !m.vergiDairesi) hatalar.push("Vergi dairesi");
    if (tip === "bireysel" && (!m.ad || !m.soyad)) hatalar.push("Ad soyad");
    if (!m.adres) hatalar.push("Adres");
    if (!m.il || !m.ilce) hatalar.push("İl / ilçe");
  }
  if (!epostaGecerli(m.eposta)) hatalar.push("E-posta adresi hatalı");
  const tutar = paraOku($("tutar").value);
  if (!$("satisTarihi").value) hatalar.push("Satış tarihi");
  if (!deger("fisNo")) hatalar.push("Fiş no");
  if (!(tutar > 0)) hatalar.push("Tutar");
  return { m, tutar, hatalar };
}

$("gonderBtn").onclick = async () => {
  const { m, tutar, hatalar } = formuOku();
  if (hatalar.length) { toast("Eksik / hatalı: " + hatalar.join(", "), "error", 5000); return; }
  const ayni = talepler.find((t) => t.durum !== "reddedildi" && t.fisNo === $("fisNo").value.trim() && t.satisTarihi === $("satisTarihi").value);
  if (ayni && !(await onayIste({ baslik: "Aynı fiş", metin: `Bu fiş için zaten talep var (${kacisEt(musteriAdi(ayni.musteri))}). Yine de gönderilsin mi?`, onayMetni: "Gönder" }))) return;
  if (!fotoVeri && !(await onayIste({ baslik: "Fiş fotoğrafı yok", metin: "Fotoğraf merkezin satışı bulmasını hızlandırır. Fotoğrafsız gönderilsin mi?", onayMetni: "Gönder" }))) return;
  $("gonderBtn").disabled = true;
  try {
    await addDoc(collection(db, "faturaTalepleri"), {
      subeUid: ben.uid, subeAdi: ben.ad, olusturan: ben.kullaniciAd,
      satisTarihi: $("satisTarihi").value, fisNo: $("fisNo").value.trim(), tutar,
      odeme: document.querySelector('input[name="odeme"]:checked').value, not: $("not").value.trim(),
      musteri: m, kayitliCari: kayitli, ...(fotoVeri ? { foto: fotoVeri } : {}),
      durum: "bekliyor", mikroCari: { durum: "bekliyor" },
      olusturmaTarihi: serverTimestamp(), guncellemeTarihi: serverTimestamp()
    });
    toast("✅ Talep merkeze gönderildi.", "success");
    formuTemizle();
  } catch (e) { toast("Gönderilemedi: " + (e.code || e.message), "error"); }
  finally { $("gonderBtn").disabled = false; }
};

function formuTemizle() {
  ["vkn", "unvan", "vergiDairesi", "ad", "soyad", "adres", "il", "ilce", "eposta", "telefon", "fisNo", "tutar", "not", "fisFoto"].forEach((id) => { $(id).value = ""; });
  $("efatura").value = ""; kayitli = null; fotoVeri = "";
  $("fotoOnizleme").classList.add("u-hidden"); sonucYaz(""); tipGoster();
}

/* ---------------- Liste ---------------- */
function listeCiz() {
  $("liste").innerHTML = talepler.map((t) => `
    <div class="talep">
      <div>
        <div class="baslik">${kacisEt(musteriAdi(t.musteri))} ${durumRozet(t.durum)}</div>
        <div class="alt">${gunYaz(t.satisTarihi)} · fiş ${kacisEt(t.fisNo)} · <b>${paraYaz(t.tutar)}</b> · <span class="u-mono">${kacisEt(t.musteri?.vkn || "")}</span></div>
        ${t.durum === "faturalandi" ? `<div class="alt">Fatura no <b class="u-mono">${kacisEt(t.faturaNo || "")}</b>${t.faturaTipi ? " · " + kacisEt(t.faturaTipi) : ""}${t.musteri?.eposta ? " · e-posta: " + kacisEt(t.musteri.eposta) : ""}</div>` : ""}
        ${t.durum === "reddedildi" ? `<div class="alt" style="color:var(--color-red-dark)"><b>Merkez notu:</b> ${kacisEt(t.redNotu || "")}</div>` : ""}
        <div class="alt">${tarihYaz(t.olusturmaTarihi)} · ${kacisEt(t.olusturan || "")}</div>
      </div>
      ${t.durum === "bekliyor" && !t.mikroCariAc ? `<button class="btn btn-ghost btn-sm" data-sil="${t.id}">Geri çek</button>` : ""}
    </div>`).join("") || '<div class="u-text-soft">Henüz talep yok.</div>';
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-sil]"); if (!b) return;
  if (!(await onayIste({ baslik: "Talebi geri çek", metin: "Bu fatura talebi silinsin mi?", onayMetni: "Sil", tehlikeli: true }))) return;
  try { await deleteDoc(doc(db, "faturaTalepleri", b.dataset.sil)); toast("Talep silindi.", "info"); }
  catch (err) { toast(err.code || err.message, "error"); }
});

tipGoster();
