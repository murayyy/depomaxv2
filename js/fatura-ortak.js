// Fatura talepleri: ortak doğrulama ve durum yazıları (şube + merkez sayfaları)
export const rakam = (v) => String(v || "").replace(/\D/g, "");

export function vknGecerli(v) {
  v = rakam(v);
  if (v.length !== 10) return false;
  const d = [...v].map(Number);
  let t = 0;
  for (let i = 0; i < 9; i++) {
    const x = (d[i] + 9 - i) % 10;
    t += x === 9 ? 9 : (x * 2 ** (9 - i)) % 9;
  }
  return (10 - (t % 10)) % 10 === d[9];
}

export function tcknGecerli(v) {
  v = rakam(v);
  if (v.length !== 11 || v[0] === "0") return false;
  const d = [...v].map(Number);
  const tek = d[0] + d[2] + d[4] + d[6] + d[8], cift = d[1] + d[3] + d[5] + d[7];
  if ((((tek * 7 - cift) % 10) + 10) % 10 !== d[9]) return false;
  return d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10];
}

// 10 hane her zaman vergi no kabul edilir (kontrol basamağı tutmazsa sadece uyarı verilir);
// 11 hane TC kimlik no algoritmasından geçmeli.
export const kimlikTipi = (v) => { v = rakam(v); return v.length === 10 ? "kurumsal" : tcknGecerli(v) ? "bireysel" : null; };
export const epostaGecerli = (v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v).trim());

export const DURUM = {
  bekliyor: ["Merkezde bekliyor", "badge-amber"],
  faturalandi: ["Faturalandı", "badge-green"],
  reddedildi: ["Reddedildi", "badge-red"]
};
export const durumRozet = (d) => { const x = DURUM[d] || [d, "badge-gray"]; return `<span class="badge ${x[1]}">${x[0]}</span>`; };

export const musteriAdi = (m = {}) => m.unvan || [m.ad, m.soyad].filter(Boolean).join(" ") || "—";
export const paraYaz = (n) => Number(n || 0).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₺";
export const gunYaz = (s) => { if (!s) return ""; const [y, a, g] = String(s).slice(0, 10).split("-"); return `${g}.${a}.${y}`; };
export const tarihYaz = (v) => { const d = v?.toDate ? v.toDate() : v ? new Date(v) : null; return d && !isNaN(d) ? d.toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""; };

// Fotoğrafı Firestore belgesine sığacak kadar küçült
export function fotoKucult(dosya, enBuyuk = 1280, kalite = 0.6) {
  return new Promise((coz, red) => {
    const img = new Image(), url = URL.createObjectURL(dosya);
    img.onload = () => {
      const o = Math.min(1, enBuyuk / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * o); c.height = Math.round(img.height * o);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let v = c.toDataURL("image/jpeg", kalite);
      if (v.length > 700000) v = c.toDataURL("image/jpeg", 0.4);
      coz(v);
    };
    img.onerror = red; img.src = url;
  });
}

// "1.250,50" / "1250,5" / "1250.50" -> 1250.5
export function paraOku(v) {
  let s = String(v ?? "").replace(/[^\d.,-]/g, "");
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else if (s.includes(",")) s = s.replace(",", ".");
  else if ((s.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(s)) s = s.replace(/\./g, "");
  const n = parseFloat(s);
  return isNaN(n) ? 0 : Math.round(n * 100) / 100;
}
