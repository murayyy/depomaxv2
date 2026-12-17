// ============================================================================
// BEKLEYEN ÜRÜNLER: toplanmayı bekleyen siparişlerde ürün ürün kalan miktar
//   - "toplaniyor" durumundaki siparişler canlı dinlenir
//   - ürün henüz "toplandı" ya da "eksik" işaretlenmediyse bekleyen sayılır
//   - eksikler sayfasında miktar düzeltildiyse (gercekMiktar) o miktar esas alınır
//   - toplama gözü tanımlıysa gözdeki miktarla karşılaştırılır (ADA gözü ayrı)
// ============================================================================
import { auth, signOut, sayfaKorumasi } from "./firebase.js";
import { siparisleriDinle, urunleriDinle, tumGozleriDinle, gozId } from "./veri.js?v=20261217b";
import { arayuzHazirla, toast, kacisEt, sayiBicimle, reyonKarsilastir, excelOlarakIndir, debounce } from "./utils.js";

arayuzHazirla();
const $ = (id) => document.getElementById(id);
const siparisler = new Map();      // id -> sipariş
const urunler = new Map();         // siparişId -> ürün listesi
const abonelikler = new Map();     // siparişId -> unsubscribe
let gozler = new Map();            // göz id -> göz
let satirlar = [];
const acik = new Set();

let basladi = false;
sayfaKorumasi(["toplayici", "kontrolor", "depocu"], (k) => {
  if (basladi) return; basladi = true;
  $("kullaniciAdi").textContent = k.ad || ""; $("rolEtiketi").textContent = k.rol;
  tumGozleriDinle((liste) => { gozler = new Map(liste.map((g) => [g.id, g])); hesaplaCiz(); });
  siparisleriDinle(["toplaniyor"], (liste) => {
    const yeni = new Set(liste.map((s) => s.id));
    for (const [id, iptal] of abonelikler) {      // listeden çıkan siparişin dinlemesi kapanır
      if (!yeni.has(id)) { iptal(); abonelikler.delete(id); urunler.delete(id); siparisler.delete(id); }
    }
    liste.forEach((s) => {
      siparisler.set(s.id, s);
      if (!abonelikler.has(s.id)) {
        abonelikler.set(s.id, urunleriDinle(s.id, (u) => { urunler.set(s.id, u); planla(); }));
      }
    });
    planla();
  });
});
$("cikisBtn").onclick = async () => { await signOut(auth); location.href = "index.html"; };

let zaman = null;
const planla = () => { clearTimeout(zaman); zaman = setTimeout(hesaplaCiz, 250); };

const etkin = (u) => (u.gercekMiktar !== undefined && u.gercekMiktar !== null ? Number(u.gercekMiktar) || 0 : Number(u.miktar) || 0);
const subeAdi = (s) => String(s.subeAdi || s.ad || "").split(/\s*(?:—|–|--)\s*/)[0];
const kgMi = (b) => String(b || "").trim().toLowerCase() === "kg";

function hesaplaCiz() {
  const harita = new Map();
  for (const [sid, liste] of urunler) {
    const s = siparisler.get(sid);
    if (!s) continue;
    for (const u of liste) {
      if (u.toplandi || u.eksik) continue;
      const m = etkin(u);
      if (!(m > 0)) continue;
      const kod = String(u.kod || "").trim();
      const birim = String(u.birim || "").trim();
      const anahtar = (kod ? gozId(kod, u) : "ad:" + String(u.ad || "").trim().toLocaleUpperCase("tr")) + "|" + birim.toLocaleUpperCase("tr");
      let r = harita.get(anahtar);
      if (!r) {
        r = { anahtar, kod, ad: u.ad || "", birim, reyon: u.reyon || "", ada: anahtar.includes("@"), gozAnahtar: kod ? gozId(kod, u) : "", miktar: 0, siparisler: [] };
        harita.set(anahtar, r);
      }
      r.miktar += m;
      r.siparisler.push({ ad: subeAdi(s), miktar: m, acil: s.aciliyet });
    }
  }
  satirlar = [...harita.values()].map((r) => {
    const g = r.gozAnahtar ? gozler.get(r.gozAnahtar) : null;
    const gozM = g ? Number(g.miktar) || 0 : null;
    return { ...r, miktar: Math.round(r.miktar * 1000) / 1000, goz: gozM, fark: gozM === null ? null : Math.round((gozM - r.miktar) * 1000) / 1000 };
  });
  reyonlariDoldur();
  ciz();
}

function reyonlariDoldur() {
  const sec = $("reyonFiltre").value;
  const harfler = [...new Set(satirlar.map((r) => (String(r.reyon).match(/^[A-Za-zÇĞİÖŞÜçğıöşü]+/) || [""])[0].toLocaleUpperCase("tr")).filter(Boolean))].sort((a, b) => a.localeCompare(b, "tr"));
  $("reyonFiltre").innerHTML = '<option value="">Tüm reyonlar</option>' + harfler.map((h) => `<option ${h === sec ? "selected" : ""}>${kacisEt(h)}</option>`).join("");
}

function suzulmus() {
  const ara = $("ara").value.trim().toLocaleLowerCase("tr"), reyon = $("reyonFiltre").value, yetmez = $("sadeceYetmez").checked;
  let l = satirlar.filter((r) =>
    (!ara || [r.ad, r.kod, r.reyon].some((x) => String(x || "").toLocaleLowerCase("tr").includes(ara))) &&
    (!reyon || String(r.reyon).toLocaleUpperCase("tr").startsWith(reyon)) &&
    (!yetmez || (r.fark !== null && r.fark < 0)));
  const sira = $("sirala").value;
  if (sira === "miktar") l.sort((a, b) => b.miktar - a.miktar);
  else if (sira === "siparis") l.sort((a, b) => b.siparisler.length - a.siparisler.length || b.miktar - a.miktar);
  else l.sort((a, b) => reyonKarsilastir(a.reyon, b.reyon) || String(a.ad).localeCompare(String(b.ad), "tr"));
  return l;
}

function ciz() {
  const l = suzulmus();
  const kg = satirlar.filter((r) => kgMi(r.birim)).reduce((t, r) => t + r.miktar, 0);
  const yetmeyen = satirlar.filter((r) => r.fark !== null && r.fark < 0).length;
  $("ozet").innerHTML = `
    <div class="kutu"><div class="sayi">${siparisler.size}</div><div class="etiket">Toplanmayı bekleyen sipariş</div></div>
    <div class="kutu"><div class="sayi">${satirlar.length}</div><div class="etiket">Ürün çeşidi</div></div>
    <div class="kutu"><div class="sayi">${sayiBicimle(kg)} KG</div><div class="etiket">Bekleyen (KG birimli)</div></div>
    <div class="kutu"><div class="sayi" style="color:${yetmeyen ? "var(--color-red-dark)" : "inherit"}">${yetmeyen}</div><div class="etiket">Gözü yetmeyen ürün</div></div>`;
  if (!l.length) {
    $("govde").innerHTML = `<tr><td colspan="7" class="u-text-soft" style="padding:20px;">${satirlar.length ? "Filtreye uyan ürün yok." : "Bekleyen ürün yok."}</td></tr>`;
    return;
  }
  $("govde").innerHTML = l.map((r) => {
    const yetmez = r.fark !== null && r.fark < 0;
    const ana = `<tr class="ac-kapa ${yetmez ? "yetmez" : ""}" data-ac="${kacisEt(r.anahtar)}">
      <td><b>${kacisEt(r.ad)}</b>${r.ada ? ' <span class="badge badge-amber" style="font-size:10.5px;">ADA</span>' : ""}<div class="cell-code">${kacisEt(r.kod || "kodsuz")}</div></td>
      <td><span class="reyon-tag">${kacisEt(r.reyon || "—")}</span></td>
      <td class="sayi-h"><b>${sayiBicimle(r.miktar)}</b></td>
      <td>${kacisEt(r.birim || "—")}</td>
      <td class="sayi-h">${r.siparisler.length} ${acik.has(r.anahtar) ? "▴" : "▾"}</td>
      <td class="sayi-h">${r.goz === null ? '<span class="u-text-soft">tanımsız</span>' : sayiBicimle(r.goz)}</td>
      <td class="sayi-h">${r.fark === null ? "" : yetmez ? `<span class="badge badge-red">${sayiBicimle(r.fark)}</span>` : `<span class="badge badge-green">+${sayiBicimle(r.fark)}</span>`}</td>
    </tr>`;
    const detay = acik.has(r.anahtar) ? `<tr class="detay-satir"><td colspan="7">${r.siparisler
      .sort((a, b) => b.miktar - a.miktar)
      .map((x) => `<span class="sube">${x.acil === "cok_acil" || x.acil === "acil" ? "🔴 " : ""}${kacisEt(x.ad)}: <b>${sayiBicimle(x.miktar)}</b></span>`).join("")}</td></tr>` : "";
    return ana + detay;
  }).join("");
}

$("govde").addEventListener("click", (e) => {
  const tr = e.target.closest("[data-ac]"); if (!tr) return;
  const k = tr.dataset.ac;
  acik.has(k) ? acik.delete(k) : acik.add(k);
  ciz();
});
$("ara").addEventListener("input", debounce(ciz, 200));
["reyonFiltre", "sirala", "sadeceYetmez"].forEach((id) => $(id).addEventListener("change", ciz));

$("excelBtn").onclick = () => {
  if (!window.XLSX) { toast("Excel kütüphanesi yüklenemedi.", "error"); return; }
  const l = suzulmus();
  excelOlarakIndir(["Stok Kodu", "Ürün", "Reyon", "Bekleyen", "Birim", "Sipariş sayısı", "Toplama gözü", "Göz farkı", "Şubeler"],
    l.map((r) => [r.kod, r.ad, r.reyon, r.miktar, r.birim, r.siparisler.length, r.goz ?? "", r.fark ?? "",
      r.siparisler.map((x) => `${x.ad} ${x.miktar}`).join(", ")]),
    `bekleyen_urunler_${new Date().toLocaleDateString("sv-SE")}.xlsx`);
};
