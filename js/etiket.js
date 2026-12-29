// ============================================================================
// ETİKET — palet etiketi çizimi (canvas), barkod (Code128 / EAN-13),
// bu cihazdan yazdırma ve Argox'a (sunucu üzerinden) gönderme.
// Çözünürlük 8 nokta/mm (203 dpi Argox).
// ============================================================================
const C128 = ["212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212","112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131","311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321","112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121","313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111","314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114","122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212","124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113","114311","411113","411311","113141","114131","311141","411131","211412","211214","211232","2331112"];

/** Code128 modülleri: "1" siyah, "0" beyaz. Sadece rakamsa ve çift uzunluktaysa C kümesi (daha kısa), değilse B. */
export function code128(metin) {
  const s = String(metin);
  let kodlar;
  if (/^\d+$/.test(s) && s.length % 2 === 0 && s.length >= 4) {
    kodlar = [105]; for (let i = 0; i < s.length; i += 2) kodlar.push(Number(s.slice(i, i + 2)));
  } else {
    kodlar = [104]; for (const ch of s) { const c = ch.charCodeAt(0); kodlar.push(c >= 32 && c <= 127 ? c - 32 : 31); }
  }
  let t = kodlar[0]; for (let i = 1; i < kodlar.length; i++) t += kodlar[i] * i;
  kodlar.push(t % 103, 106);
  let m = "";
  for (const k of kodlar) { const p = C128[k]; for (let i = 0; i < p.length; i++) m += (i % 2 ? "0" : "1").repeat(Number(p[i])); }
  return m;
}

const EAN_L = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"];
const EAN_G = ["0100111","0110011","0011011","0100001","0011101","0111001","0000101","0010001","0001001","0010111"];
const EAN_R = ["1110010","1100110","1101100","1000010","1011100","1001110","1010000","1000100","1001000","1110100"];
const EAN_P = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"];
export function eanKontrol(d12) { let t = 0; for (let i = 0; i < 12; i++) t += Number(d12[i]) * (i % 2 ? 3 : 1); return String((10 - t % 10) % 10); }
export const ean13Gecerli = (s) => /^\d{13}$/.test(String(s)) && eanKontrol(String(s).slice(0, 12)) === String(s)[12];
export function ean13(s) {
  const d = String(s), p = EAN_P[Number(d[0])];
  let m = "101";
  for (let i = 1; i <= 6; i++) m += (p[i - 1] === "L" ? EAN_L : EAN_G)[Number(d[i])];
  m += "01010";
  for (let i = 7; i <= 12; i++) m += EAN_R[Number(d[i])];
  return m + "101";
}
/** İç barkod: 20 + 10 haneli sıra + kontrol hanesi (market tartılı ürün aralığı, dış barkodlarla çakışmaz). */
export function icBarkod(sira) { const d = "20" + String(sira).padStart(10, "0"); return d + eanKontrol(d); }

function barkodCiz(ctx, veri, x, y, gen, yuk, yaziGoster = true) {
  const m = ean13Gecerli(veri) ? ean13(veri) : code128(veri);
  const sessiz = ean13Gecerli(veri) ? 9 : 10;
  const modul = Math.max(1, Math.floor(gen / (m.length + sessiz * 2)));
  const gercek = modul * m.length, x0 = Math.round(x + (gen - gercek) / 2);
  const yaziY = yaziGoster ? Math.round(yuk * 0.2) : 0;
  ctx.fillStyle = "#000";
  for (let i = 0; i < m.length; i++) if (m[i] === "1") ctx.fillRect(x0 + i * modul, y, modul, yuk - yaziY);
  if (yaziGoster) { ctx.font = `600 ${Math.round(yaziY * 0.9)}px monospace`; ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.fillText(veri, x + gen / 2, y + yuk - yaziY + 2); }
}

function satirKir(ctx, metin, gen, enFazla) {
  const kelimeler = String(metin || "").split(/\s+/), satirlar = [];
  let s = "";
  for (const k of kelimeler) {
    const d = s ? s + " " + k : k;
    if (ctx.measureText(d).width <= gen || !s) s = d; else { satirlar.push(s); s = k; }
  }
  if (s) satirlar.push(s);
  if (satirlar.length > enFazla) { satirlar.length = enFazla; satirlar[enFazla - 1] = satirlar[enFazla - 1].replace(/.{0,2}$/, "…"); }
  return satirlar;
}
function sigdir(ctx, metin, gen, boyut, kalin = "700") {
  let b = boyut;
  do { ctx.font = `${kalin} ${b}px sans-serif`; if (ctx.measureText(metin).width <= gen) break; b -= 2; } while (b > 10);
  return b;
}

export const BOYUTLAR = { "100x100": [100, 100, "10 × 10 cm"], "60x80": [60, 80, "6 × 8 cm (dikey)"], "80x60": [80, 60, "8 × 6 cm (yatay)"] };

/**
 * e: { ad, kod, miktar, birim, firma, tarih, skt, parti, irsaliye, barkod, paletKodu, depo, raf, not }
 * Dönüş: canvas (siyah-beyaz)
 */
export function etiketCiz(e, boyut = "100x100", dpm = 8) {   // dpm: nokta/mm (203 dpi = 8, 300 dpi = 12)
  const [wmm, hmm] = BOYUTLAR[boyut] || BOYUTLAR["100x100"];
  const W = Math.round(wmm * dpm / 8) * 8, H = Math.round(hmm * dpm);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H); x.fillStyle = "#000";
  const k = W / 800;                    // ölçek (10 cm = 1)
  const pad = Math.round(22 * k), ic = W - pad * 2;
  const yatay = W > H;
  x.lineWidth = Math.max(3, Math.round(4 * k)); x.strokeRect(pad / 2, pad / 2, W - pad, H - pad);
  let y = pad + Math.round(6 * k);
  x.textBaseline = "top"; x.textAlign = "left";

  // Üst şerit: depo + tarih
  x.font = `700 ${Math.round(26 * k)}px sans-serif`;
  x.fillText((e.depo || "DEPOMAX").toUpperCase(), pad + 6, y);
  x.textAlign = "right"; x.fillText(e.tarih || "", W - pad - 6, y); x.textAlign = "left";
  y += Math.round(36 * k);
  x.fillRect(pad, y, ic, Math.max(2, Math.round(3 * k))); y += Math.round(12 * k);

  // Ürün adı (2 satır) + kod
  const adBoy = Math.round((yatay ? 44 : 50) * k);
  x.font = `800 ${adBoy}px sans-serif`;
  for (const s of satirKir(x, e.ad, ic - 12, 2)) { x.fillText(s, pad + 6, y); y += Math.round(adBoy * 1.08); }
  x.font = `600 ${Math.round(28 * k)}px monospace`; x.fillText(e.kod || "", pad + 6, y); y += Math.round(38 * k);

  // Miktar (büyük) — sağda kutu
  const mikMetin = `${e.miktar ?? ""} ${e.birim || ""}`.trim();
  const mb = sigdir(x, mikMetin, ic - 12, Math.round((yatay ? 64 : 78) * k), "800");
  x.font = `800 ${mb}px sans-serif`; x.fillText(mikMetin, pad + 6, y); y += Math.round(mb * 1.1);

  // Bilgi satırları
  const bilgi = [["Firma", e.firma], ["SKT", e.skt], ["Parti", e.parti], ["İrsaliye", e.irsaliye], ["Raf", e.raf]].filter((r) => r[1]);
  const bb = Math.round(25 * k);
  x.font = `500 ${bb}px sans-serif`;
  const kalanYuk = H - pad - y - Math.round(250 * k);
  const satirSay = Math.max(1, Math.min(bilgi.length, Math.floor(kalanYuk / (bb * 1.3))));
  for (const [b, v] of bilgi.slice(0, satirSay)) {
    x.font = `700 ${bb}px sans-serif`; x.fillText(b + ":", pad + 6, y);
    const bw = x.measureText(b + ": ").width;
    x.font = `500 ${bb}px sans-serif`;
    x.fillText(satirKir(x, v, ic - 12 - bw, 1)[0] || "", pad + 6 + bw, y);
    y += Math.round(bb * 1.3);
  }

  // Alt: ürün barkodu + palet barkodu
  const altY = H - pad - Math.round(232 * k);
  if (e.barkod) barkodCiz(x, e.barkod, pad, altY, ic, Math.round(130 * k));
  if (e.paletKodu) {
    const py = H - pad - Math.round(92 * k);
    x.font = `700 ${Math.round(22 * k)}px sans-serif`; x.textAlign = "left"; x.textBaseline = "top";
    x.fillText("PALET", pad + 6, py + Math.round(4 * k));
    barkodCiz(x, e.paletKodu, pad + Math.round(90 * k), py, ic - Math.round(90 * k), Math.round(84 * k));
  }
  return c;
}

/** Bu cihazdan yazdır: tarayıcının yazdırma penceresi, sayfa boyutu = etiket boyutu. */
export function cihazdanYazdir(canvaslar, boyut = "100x100") {
  const [wmm, hmm] = BOYUTLAR[boyut] || BOYUTLAR["100x100"];
  const w = window.open("", "_blank");
  if (!w) throw new Error("Açılır pencere engellendi. Tarayıcıda bu siteye izin verin.");
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Etiket</title><style>
    @page { size: ${wmm}mm ${hmm}mm; margin: 0; } html, body { margin: 0; padding: 0; }
    img { display: block; width: ${wmm}mm; height: ${hmm}mm; page-break-after: always; break-after: page; }
    img:last-child { page-break-after: auto; break-after: auto; }</style></head><body>
    ${canvaslar.map((c) => `<img src="${c.toDataURL("image/png")}">`).join("")}
    <script>window.onload = () => { setTimeout(() => { window.print(); }, 300); };<\/script></body></html>`);
  w.document.close();
}

/** Argox'a gönder: sunucudaki mikro_etiket.py basar. Dönüş: yazıcı adı. */
export function argoxaGonder({ db, collection, addDoc, onSnapshot, serverTimestamp }, canvaslar, boyut, isteyen) {
  const [wmm, hmm] = BOYUTLAR[boyut] || BOYUTLAR["100x100"];
  const gruplar = [];
  for (let i = 0; i < canvaslar.length; i += 8) gruplar.push(canvaslar.slice(i, i + 8));
  return gruplar.reduce((zincir, grup) => zincir.then(() => new Promise(async (coz, red) => {
    let dur = null;
    const z = setTimeout(() => { if (dur) dur(); red(new Error("Etiket sunucusu cevap vermedi. Merkezdeki bilgisayar açık mı?")); }, 40000);
    try {
      const ref = await addDoc(collection(db, "etiketIsleri"), {
        genislikMm: wmm, yukseklikMm: hmm, etiketler: grup.map((c) => ({ png: c.toDataURL("image/png"), adet: 1 })),
        isteyen, tarih: serverTimestamp(), baski: { durum: "bekliyor" }
      });
      dur = onSnapshot(ref, (s) => {
        const b = s.data()?.baski || {};
        if (b.durum === "tamam") { clearTimeout(z); dur(); coz(b.yazici); }
        else if (b.durum === "hata") { clearTimeout(z); dur(); red(new Error(b.mesaj || "Basılamadı.")); }
      });
    } catch (e) { clearTimeout(z); red(e); }
  })), Promise.resolve());
}
