// ============================================================
// Foto Packing — logika aplikasi (DIPAKAI BERSAMA oleh dua pintu)
// Pintu karyawan (index.html)  = khusus foto packing di HP.
// Pintu admin (admin.html)     = cari, kalender, hitungan, lihat/unduh foto.
// Keduanya tersambung ke backend yang sama (Supabase + Telegram) lewat internet:
// foto yang diunggah karyawan langsung muncul di pintu admin.
// Foto fisik tersimpan di Telegram (via Edge Function), indeks di Supabase.
// ============================================================

const sb = window.supabase.createClient(window.KONFIG.SUPABASE_URL, window.KONFIG.SUPABASE_ANON_KEY);
const FN = window.KONFIG.SUPABASE_URL + "/functions/v1";
const $ = (id) => document.getElementById(id);
const on = (id, ev, fn) => { const e = $(id); if (e) e.addEventListener(ev, fn); };
const PINTU = document.body.dataset.pintu || "packing"; // "packing" | "admin"

// ---------- state ----------
let sesi = null;                 // sesi login Supabase
let apakahAdmin = false;         // admin = boleh buka Cari & Kalender
const fotoList = [];             // [{blob, url}] — urutan: 0=label, 1=barang, 2+=tambahan
let bulanLihat = new Date(); bulanLihat.setDate(1);
let tglTerpilih = null;          // tanggal kalender yang lagi dipilih (biru)
const cacheFoto = new Map();     // file_id -> objectURL

// ---------- util ----------
function el(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; }
function fmtTgl(d) { return new Date(d).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }); }
function fmtJam(d) { return new Date(d).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }); }
function awalHari(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function jenisKe(i) { return i === 0 ? "label" : i === 1 ? "barang" : "tambahan"; }
function namaJenis(i) { return i === 0 ? "🏷️ Label" : i === 1 ? "📦 Barang" : "➕ Foto Tambahan"; }

// Kompres foto sebelum unggah: label maks 1700px q0.85 (tetap terbaca OCR,
// berkasnya jauh lebih ringan buat dikirim), lainnya 1400px q0.78.
async function perkecil(file, jenis) {
  const maks = jenis === "label" ? 1700 : 1400;
  const kualitas = jenis === "label" ? 0.85 : 0.78;
  const bmp = await createImageBitmap(file);
  const skala = Math.min(1, maks / Math.max(bmp.width, bmp.height));
  if (skala >= 1 && file.type === "image/jpeg") return file;
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * skala); c.height = Math.round(bmp.height * skala);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, "image/jpeg", kualitas));
}

// ---------- pintu masuk ----------
// Pintu packing: semua akun yang login bisa foto (karyawan / admin sama saja).
// Pintu admin: WAJIB akun admin (tabel admin_emails); bukan admin -> ditolak.
function terapkanPintu() {
  if (PINTU !== "admin") return;
  if (apakahAdmin) {
    $("bukanAdmin").classList.add("hidden");
    $("cariView").classList.remove("hidden");
    gambarKalender(); muatRekap();
  } else {
    $("cariView").classList.add("hidden");
    $("bukanAdmin").classList.remove("hidden");
  }
}
async function cekAdmin() {
  apakahAdmin = false;
  if (!sesi) return;
  try {
    const { data } = await sb.from("admin_emails").select("email").eq("email", sesi.user.email).single();
    apakahAdmin = !!data;
  } catch (e) { apakahAdmin = false; }
}

// ---------- foto orderan SAYA hari ini (di mode packing) ----------
// Judul kartu = jumlah pesanan + jumlah foto saya hari ini,
// jadi total pesanan sendiri langsung kelihatan.
async function muatOrderSaya() {
  if (!sesi || !$("orderSayaList")) return;
  const dari = awalHari(new Date());
  const sampai = new Date(dari); sampai.setDate(sampai.getDate() + 1);
  const { data } = await sb.from("orders").select("*")
    .eq("karyawan_email", sesi.user.email)
    .gte("created_at", dari.toISOString()).lt("created_at", sampai.toISOString())
    .order("created_at", { ascending: false });
  const list = $("orderSayaList");
  $("sayaOrder").textContent = data ? data.length : 0;
  $("sayaFoto").textContent = (data || []).reduce((n, o) => n + (o.jumlah_foto || 0), 0);
  list.innerHTML = data && data.length ? "" : `<p class="hint">Belum ada order yang kamu packing hari ini.</p>`;
  for (const o of data || []) list.appendChild(await kartuOrderLengkap(o));
}

// ---------- auth ----------
async function muatSesi() {
  const { data } = await sb.auth.getSession();
  sesi = data.session;
  if (sesi) {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("userEmail").textContent = sesi.user.email;
    if (PINTU === "admin") await cekAdmin();
    terapkanPintu();
    segarkanStatistik();
    muatOrderSaya();
  } else {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
  }
}
$("btnLogin").addEventListener("click", async () => {
  $("loginError").textContent = "";
  const { error } = await sb.auth.signInWithPassword({
    email: $("loginEmail").value.trim(),
    password: $("loginPassword").value,
  });
  if (error) { $("loginError").textContent = "Gagal masuk: " + error.message; return; }
  muatSesi();
});
$("btnLogout").addEventListener("click", async () => { await sb.auth.signOut(); muatSesi(); });
sb.auth.onAuthStateChange(() => muatSesi());

// ---------- ambil foto (satu strip, 3 kotak + tombol +) ----------
function gambarStrip() {
  const strip = $("slotStrip");
  strip.innerHTML = "";
  fotoList.forEach((item, i) => {
    const d = el(`<div class="tile"><img alt="foto"><span class="cap"></span><span class="ganti">↻ ganti</span><button class="del" title="hapus">✕</button></div>`);
    d.querySelector("img").src = item.url;
    d.querySelector(".cap").textContent = (i + 1) + " · " + namaJenis(i);
    d.addEventListener("click", () => bukaChooser({ tipe: "gantiStrip", idx: i }));
    d.querySelector(".del").addEventListener("click", (e) => { e.stopPropagation(); fotoList.splice(i, 1); gambarStrip(); });
    strip.appendChild(d);
  });
  if (fotoList.length < 1) strip.appendChild(kotakHantu("1 · 🏷️ Label<br>(foto pertama)"));
  if (fotoList.length < 2) strip.appendChild(kotakHantu("2 · 📦 Barang"));
  const tambah = el(`<div class="tile add"><span class="plus">+</span>Foto</div>`);
  tambah.addEventListener("click", () => bukaChooser({ tipe: "tambah" }));
  strip.appendChild(tambah);
}
function kotakHantu(teks) {
  const d = el(`<div class="tile ghost">${teks}</div>`);
  d.addEventListener("click", () => bukaChooser({ tipe: "tambah" }));
  return d;
}
let modeChooser = { tipe: "tambah" };
function bukaChooser(mode) { modeChooser = mode || { tipe: "tambah" }; $("chooser").classList.remove("hidden"); }
function tutupChooser() { $("chooser").classList.add("hidden"); }
$("pilihBatal").addEventListener("click", tutupChooser);
$("chooser").addEventListener("click", (e) => { if (e.target === $("chooser")) tutupChooser(); });
$("pilihKamera").addEventListener("click", () => { tutupChooser(); ambilDari(true); });
$("pilihGaleri").addEventListener("click", () => { tutupChooser(); ambilDari(false); });
function ambilDari(kamera) {
  const picker = $("filePicker");
  picker.value = "";
  if (kamera) picker.setAttribute("capture", "environment");
  else picker.removeAttribute("capture");
  picker.click();
}
$("filePicker").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const mode = modeChooser; modeChooser = { tipe: "tambah" };
  if (mode.tipe === "gantiStrip") {
    const idx = mode.idx;
    const blob = await perkecil(file, jenisKe(idx));
    URL.revokeObjectURL(fotoList[idx].url);
    fotoList[idx] = { blob, url: URL.createObjectURL(blob) };
    gambarStrip();
    if (idx === 0) bacaLabel(blob);
    return;
  }
  if (mode.tipe === "gantiFoto") { await gantiFotoProses(mode.foto, mode.fig, file); return; }
  const jenis = jenisKe(fotoList.length);
  const blob = await perkecil(file, jenis);
  fotoList.push({ blob, url: URL.createObjectURL(blob) });
  gambarStrip();
  if (fotoList.length === 1) bacaLabel(blob);
});

// ---------- ganti foto yang SUDAH tersimpan (orderan saya) ----------
async function gantiFotoProses(foto, fig, file) {
  const blob = await perkecil(file, foto.jenis);
  const fd = new FormData();
  fd.append("photo_id", foto.id);
  fd.append("foto", blob, "ganti.jpg");
  const { error } = await sb.functions.invoke("ganti-foto", { body: fd });
  if (error) { alert("Gagal mengganti foto — coba lagi ya."); return; }
  fotoCache.delete(foto.telegram_file_id);
  const { data: baru } = await sb.from("photos").select("*").eq("id", foto.id).single();
  if (baru) {
    foto.telegram_file_id = baru.telegram_file_id;
    try { fig.querySelector("img").src = await blobFoto(baru.telegram_file_id); } catch (e) {}
  }
  alert("✅ Foto berhasil diganti.");
}

// ---------- OCR label ----------
async function bacaLabel(blob) {
  $("simpanStatus").textContent = "⏳ Membaca label…";
  try {
    const { data } = await Tesseract.recognize(blob, "eng");
    const teks = (data.text || "").trim();
    $("ocrText").textContent = teks;
    $("ocrBox").classList.toggle("hidden", !teks);
    const temu = tebakIsiLabel(teks);
    if (temu.nomor && !$("fNomor").value) $("fNomor").value = temu.nomor;
    $("simpanStatus").textContent = "✅ Label terbaca — periksa isian, betulkan kalau ada yang salah.";
  } catch (err) {
    $("simpanStatus").textContent = "⚠️ Label tidak terbaca otomatis — isi nomor pesanan manual ya.";
  }
}
function tebakIsiLabel(teks) {
  const baris = teks.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const gabung = baris.join(" ");
  // rapatkan grup angka yang kepisah spasi ("5874 5710 6363" -> "587457106363")
  const rapat = (s) => { let p; do { p = s; s = s.replace(/(\d)\s+(\d)/g, "$1$2"); } while (s !== p); return s; };
  const ambilDari = (s) => {
    const m = rapat(s).match(/\d{12,20}|[A-Za-z0-9][A-Za-z0-9-]{7,}/);
    if (!m) return null;
    const v = m[0].replace(/[^A-Za-z0-9]/g, "");
    return v.length >= 8 ? v : null;
  };
  let nomor = null;
  // 1) jangkar kata kunci label: "No. Pesanan ...", "No. Order ...", "Order ID ..."
  for (const sumber of [...baris, gabung]) {
    const idx = sumber.search(/no\.?\s*(pesanan|order)|order\s*id|id\s*pesanan/i);
    if (idx >= 0) {
      nomor = ambilDari(sumber.slice(idx).replace(/^(no\.?\s*(pesanan|order)|order\s*id|id\s*pesanan)\s*[:#]?/i, ""));
      if (nomor) break;
    }
  }
  // 2) deret angka murni terpanjang (nomor marketplace: TikTok 18 digit, dll.)
  if (!nomor) {
    let terbaik = "";
    for (const run of (rapat(gabung).match(/\d{12,20}/g) || [])) if (run.length > terbaik.length) terbaik = run;
    if (terbaik) nomor = terbaik;
  }
  // 3) kode alfanumerik ala kurir (huruf+angka, mis. JNE 261128G611COVG)
  if (!nomor) {
    const token = gabung.split(/[^A-Za-z0-9-]+/).filter((t) => t.length >= 8 && /[A-Za-z]/.test(t) && /\d/.test(t));
    token.sort((a, b) => b.length - a.length);
    nomor = token[0] || null;
  }
  let pembeli = null;
  for (let i = 0; i < baris.length; i++) {
    if (/penerima|kepada|nama/i.test(baris[i])) {
      const sisa = baris[i].replace(/.*?(penerima|kepada|nama)\s*:?/i, "").trim();
      pembeli = sisa.length >= 3 ? sisa : (baris[i + 1] || null);
      if (pembeli) break;
    }
  }
  if (!pembeli) {
    pembeli = baris.find((b) => /^[A-Za-z][A-Za-z .']{4,40}$/.test(b) && !/indonesia|jakarta|kec\.|kel\.|jl\.|jalan/i.test(b)) || null;
  }
  return { nomor, pembeli };
}

// ---------- simpan ----------
on("btnSimpan", "click", async () => {
  const nomor = $("fNomor").value.trim();
  if (fotoList.length < 1) return alert("Foto label (foto pertama) dulu ya.");
  if (fotoList.length < 2) return alert("Foto barang (foto kedua) dulu ya.");
  if (!nomor) return alert("Nomor pesanan masih kosong — foto label yang jelas atau ketik manual.");
  // cek nomor kembar — peringatan dulu, karyawan yang mutusin (pilihan B, 29 Nov 2026)
  // peringatan nampilin SEMUA yang pernah foto nomor ini (email siapa pun)
  const { data: kembar } = await sb.from("orders")
    .select("karyawan_email, created_at")
    .eq("nomor_pesanan", nomor)
    .order("created_at", { ascending: true })
    .limit(10);
  if (kembar && kembar.length) {
    const daftar = kembar.map((k) => "• " + k.karyawan_email + " (" +
      new Date(k.created_at).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + ")").join("\n");
    if (!confirm("⚠️ Nomor pesanan ini SUDAH pernah disimpan oleh:\n" + daftar + "\n\nTetap simpan lagi?")) return;
  }
  const btn = $("btnSimpan");
  btn.disabled = true;
  $("simpanStatus").textContent = "⏳ Mengirim ke cloud…";
  try {
    const { data } = await sb.auth.getSession();
    const jwt = data.session.access_token;
    const kirim = async (jenis, blob, orderId) => {
      const fd = new FormData();
      fd.append("jenis", jenis);
      fd.append("foto", blob, jenis + ".jpg");
      fd.append("nomor_pesanan", nomor);
      if (orderId) fd.append("order_id", orderId);
      const r = await fetch(FN + "/upload-foto", {
        method: "POST",
        headers: { Authorization: "Bearer " + jwt, apikey: window.KONFIG.SUPABASE_ANON_KEY },
        body: fd,
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "unggah gagal");
      return j;
    };
    // foto pertama dulu (bikin order), sisanya dikirim BERSAMAAN biar cepat
    let terkirim = 0;
    const totalFoto = fotoList.length;
    const catat = () => { terkirim++; $("simpanStatus").textContent = "⏳ Mengirim ke cloud… " + terkirim + "/" + totalFoto + " foto terkirim"; };
    $("simpanStatus").textContent = "⏳ Mengirim ke cloud… 0/" + totalFoto + " foto terkirim";
    const pertama = await kirim(jenisKe(0), fotoList[0].blob, null);
    catat();
    if (fotoList.length > 1) {
      await Promise.all(fotoList.slice(1).map(async (f, i) => { await kirim(jenisKe(i + 1), f.blob, pertama.order_id); catat(); }));
    }
    $("simpanStatus").textContent = "✅ Tersimpan online! Order " + nomor + " — foto tidak masuk galeri HP.";
    fotoList.length = 0;
    $("fNomor").value = "";
    $("ocrBox").classList.add("hidden");
    gambarStrip(); segarkanStatistik(); muatOrderSaya();
  } catch (err) {
    $("simpanStatus").textContent = "❌ Gagal simpan: " + err.message + " — cek sinyal, coba lagi.";
  } finally {
    btn.disabled = false;
  }
});

// ---------- statistik ----------
async function hitung(filter) {
  let q = sb.from("orders").select("id", { count: "exact", head: true });
  if (filter) q = filter(q);
  const { count } = await q;
  return count || 0;
}
async function segarkanStatistik() {
  if (!sesi) return;
  const set = (id, v) => { const e = $(id); if (e) e.textContent = v; };
  const hIni = awalHari(new Date()).toISOString();
  const bIni = new Date(); bIni.setDate(1); bIni.setHours(0, 0, 0, 0);
  set("statHariIni", await hitung((q) => q.eq("karyawan_email", sesi.user.email).gte("created_at", hIni)));
  const semuaHariIni = await hitung((q) => q.gte("created_at", hIni));
  set("statSemuaHariIni", semuaHariIni);
  set("stHariIni", semuaHariIni);
  set("statBulan", await hitung((q) => q.gte("created_at", bIni.toISOString())));
  const { count } = await sb.from("photos").select("id", { count: "exact", head: true });
  set("statFoto", count || 0);
}

// Klik kartu statistik admin -> daftar ordernya tampil di bawah menu Cari.
async function daftarRentang(judul, dari, sampai) {
  let q = sb.from("orders").select("*").order("created_at", { ascending: false }).limit(200);
  if (dari) q = q.gte("created_at", dari.toISOString());
  if (sampai) q = q.lt("created_at", sampai.toISOString());
  const { data } = await q;
  $("hasilCari").innerHTML = "";
  const box = $("hariList");
  box.innerHTML = `<p class="hint"><b>${judul}</b> — ${data ? data.length : 0} order (klik judul order untuk melihat fotonya)</p>`;
  for (const o of data || []) box.appendChild(await kartuOrderLengkap(o));
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}
on("statBtnHari", "click", () => {
  const dari = awalHari(new Date()); const sampai = new Date(dari); sampai.setDate(sampai.getDate() + 1);
  daftarRentang("Order hari ini (" + fmtTgl(dari) + ")", dari, sampai);
});
on("statBtnBulan", "click", () => {
  const dari = new Date(); dari.setDate(1); dari.setHours(0, 0, 0, 0);
  const sampai = new Date(dari); sampai.setMonth(sampai.getMonth() + 1);
  daftarRentang("Order bulan " + dari.toLocaleDateString("id-ID", { month: "long", year: "numeric" }), dari, sampai);
});
on("statBtnFoto", "click", () => daftarRentang("Semua order tersimpan", null, null));

// ---------- ambil binary foto (dari Telegram via fungsi) ----------
async function blobFoto(fileId) {
  if (cacheFoto.has(fileId)) return cacheFoto.get(fileId);
  const { data } = await sb.auth.getSession();
  const r = await fetch(FN + "/ambil-foto?file_id=" + encodeURIComponent(fileId), {
    headers: { Authorization: "Bearer " + data.session.access_token, apikey: window.KONFIG.SUPABASE_ANON_KEY },
  });
  if (!r.ok) throw new Error("foto gagal dimuat");
  const url = URL.createObjectURL(await r.blob());
  cacheFoto.set(fileId, url);
  return url;
}

// ---------- cari ----------
on("btnCari", "click", cari);
on("qCari", "keydown", (e) => { if (e.key === "Enter") cari(); });
// Cari langsung sambil mengetik (potongan nomor pun bisa — mis. 4 kode terakhir)
let jedaKetik = null;
on("qCari", "input", () => {
  clearTimeout(jedaKetik);
  jedaKetik = setTimeout(() => { if ($("qCari").value.trim().length >= 2) cari(); }, 300);
});
async function cari() {
  const kata = $("qCari").value.trim();
  const box = $("hasilCari"); box.innerHTML = "";
  $("hariList").innerHTML = "";
  if (!kata) return;
  const pola = "%" + kata + "%";
  const { data, error } = await sb.from("orders")
    .select("*")
    .or(`nomor_pesanan.ilike.${pola}`)
    .order("created_at", { ascending: false }).limit(50);
  if (error) { box.textContent = "Gagal mencari: " + error.message; return; }
  data.sort((a, b) => (b.nomor_pesanan.toLowerCase() === kata.toLowerCase()) - (a.nomor_pesanan.toLowerCase() === kata.toLowerCase()));
  if (!data.length) { box.textContent = "Tidak ketemu. Coba kata lain."; return; }
  data.forEach((o) => box.appendChild(barisOrder(o)));
}

function barisOrder(o) {
  const b = el(`<button class="order">
      <img class="cover" alt="">
      <span class="meta"><b></b> <span class="badge"></span>
      <small class="l1"></small><small class="l2"></small></span>
    </button>`);
  b.querySelector("b").textContent = o.nomor_pesanan;
  b.querySelector(".badge").textContent = o.jumlah_foto + " foto";
  b.querySelector(".l1").textContent = fmtTgl(o.created_at) + " " + fmtJam(o.created_at);
  b.querySelector(".l2").textContent = "oleh " + o.karyawan_email;
  sb.from("photos").select("telegram_file_id").eq("order_id", o.id).eq("jenis", "label").single()
    .then(async ({ data }) => { if (data) b.querySelector("img.cover").src = await blobFoto(data.telegram_file_id); })
    .catch(() => {});
  b.addEventListener("click", () => detailOrder(o, b));
  return b;
}

async function detailOrder(o, anchor) {
  document.querySelectorAll(".order-detail").forEach((d) => d.remove());
  const d = el(`<div class="order-detail"><b></b><div class="photos"></div>
    <p class="hint">Ketuk foto untuk memperbesar — di dalam tampilan besar ada tombol Unduh.</p></div>`);
  d.querySelector("b").textContent = o.nomor_pesanan;
  anchor.after(d);
  const { data: fotos } = await sb.from("photos").select("*").eq("order_id", o.id).order("created_at");
  const wadah = d.querySelector(".photos");
  (fotos || []).forEach((f, i) => {
    const fig = el(`<figure><img alt=""><figcaption></figcaption></figure>`);
    fig.querySelector("figcaption").textContent = namaJenis(i);
    blobFoto(f.telegram_file_id).then((u) => { fig.querySelector("img").src = u; }).catch(() => {});
    fig.querySelector("img").addEventListener("click", () => bukaGaleri(fotos, i, o));
    wadah.appendChild(fig);
  });
}

// ---------- lightbox: lihat besar + zoom + unduh ----------
let lbFile = null, lbZoomIdx = 0;
const LB_KALI = [1, 1.5, 2, 3, 4];   // zoom dihitung dari ukuran PAS (seluruh foto terlihat di tengah)
function terapkanZoom() {
  const img = $("lbImg");
  if (lbZoomIdx === 0) { img.style.width = ""; img.style.maxWidth = ""; img.style.maxHeight = ""; return; }
  const dasar = img.dataset.fitW ? parseFloat(img.dataset.fitW) : img.clientWidth;
  img.style.maxWidth = "none"; img.style.maxHeight = "none";
  img.style.width = Math.round(dasar * LB_KALI[lbZoomIdx]) + "px";
}
$("lbImg").addEventListener("load", () => { if (lbZoomIdx === 0) $("lbImg").dataset.fitW = $("lbImg").clientWidth; });
let lbList = [], lbIdx = 0, lbOrder = null;
async function bukaGaleri(fotos, idx, o) {
  lbList = fotos || []; lbIdx = idx || 0; lbOrder = o;
  $("lightbox").classList.remove("hidden");
  await tampilLb();
}
async function tampilLb() {
  const f = lbList[lbIdx];
  if (!f || !lbOrder) return;
  lbFile = { f, o: lbOrder }; lbZoomIdx = 0;
  const img = $("lbImg");
  delete img.dataset.fitW;
  img.style.width = ""; img.style.maxWidth = ""; img.style.maxHeight = "";
  $("lbTitle").textContent = lbOrder.nomor_pesanan + " — " + f.jenis + " (" + (lbIdx + 1) + "/" + lbList.length + ")";
  img.src = await blobFoto(f.telegram_file_id);
}
function lbGeser(arah) {
  if (lbList.length < 2) return;
  lbIdx = (lbIdx + arah + lbList.length) % lbList.length;
  tampilLb();
}
$("lbPrev").addEventListener("click", () => lbGeser(-1));
$("lbNext").addEventListener("click", () => lbGeser(1));
document.addEventListener("keydown", (e) => {
  if ($("lightbox").classList.contains("hidden")) return;
  if (e.key === "ArrowLeft") lbGeser(-1);
  if (e.key === "ArrowRight") lbGeser(1);
  if (e.key === "Escape") $("lightbox").classList.add("hidden");
});
let lbSentuhX = null;
$("lightbox").addEventListener("touchstart", (e) => { lbSentuhX = e.changedTouches[0].clientX; }, { passive: true });
$("lightbox").addEventListener("touchend", (e) => {
  if (lbSentuhX === null) return;
  const dx = e.changedTouches[0].clientX - lbSentuhX;
  if (lbZoomIdx === 0 && Math.abs(dx) > 48) lbGeser(dx < 0 ? 1 : -1);
  lbSentuhX = null;
}, { passive: true });
$("lbTutup").addEventListener("click", () => $("lightbox").classList.add("hidden"));
$("lbZoomIn").addEventListener("click", () => { lbZoomIdx = Math.min(LB_KALI.length - 1, lbZoomIdx + 1); terapkanZoom(); });
$("lbZoomOut").addEventListener("click", () => { lbZoomIdx = Math.max(0, lbZoomIdx - 1); terapkanZoom(); });
$("lbUnduh").addEventListener("click", async () => {
  if (!lbFile) return;
  const { data } = await sb.auth.getSession();
  const r = await fetch(FN + "/ambil-foto?file_id=" + encodeURIComponent(lbFile.f.telegram_file_id) + "&unduh=1", {
    headers: { Authorization: "Bearer " + data.session.access_token, apikey: window.KONFIG.SUPABASE_ANON_KEY },
  });
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = lbFile.o.nomor_pesanan + "-" + lbFile.f.jenis + ".jpg";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

// ---------- kalender ----------
// Bagian kalender tampil sebagai ikon saja; tanggal muncul setelah diklik.
on("calToggle", "click", () => {
  const buka = $("calBody").classList.toggle("hidden") === false;
  $("calChevron").textContent = buka ? "▴ tutup" : "▾ buka";
  if (buka) gambarKalender();
});
function kosongkanHari() { $("hariList").innerHTML = ""; }
on("calPrev", "click", () => { bulanLihat.setMonth(bulanLihat.getMonth() - 1); gambarKalender(); kosongkanHari(); });
on("calNext", "click", () => { bulanLihat.setMonth(bulanLihat.getMonth() + 1); gambarKalender(); kosongkanHari(); });
on("calToday", "click", () => { bulanLihat = new Date(); bulanLihat.setDate(1); gambarKalender(); kosongkanHari(); });
async function gambarKalender() {
  const y = bulanLihat.getFullYear(), m = bulanLihat.getMonth();
  $("calTitle").textContent = bulanLihat.toLocaleDateString("id-ID", { month: "long", year: "numeric" });
  const dari = new Date(y, m, 1), sampai = new Date(y, m + 1, 1);
  const { data } = await sb.from("orders").select("created_at")
    .gte("created_at", dari.toISOString()).lt("created_at", sampai.toISOString());
  const perHari = {};
  (data || []).forEach((o) => { const t = new Date(o.created_at).getDate(); perHari[t] = (perHari[t] || 0) + 1; });
  const kal = $("kalender"); kal.innerHTML = "";
  ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"].forEach((h) => kal.appendChild(el(`<div class="dow">${h}</div>`)));
  const geser = (new Date(y, m, 1).getDay() + 6) % 7;
  for (let i = 0; i < geser; i++) kal.appendChild(el(`<div class="day dim"></div>`));
  const jumlahHari = new Date(y, m + 1, 0).getDate();
  const hariIni = new Date();
  for (let t = 1; t <= jumlahHari; t++) {
    const d = el(`<button class="day">${t}${perHari[t] ? `<span class="cnt">${perHari[t]}</span>` : ""}</button>`);
    if (perHari[t]) d.classList.add("has");
    const iniHariIni = t === hariIni.getDate() && m === hariIni.getMonth() && y === hariIni.getFullYear();
    const iniDipilih = tglTerpilih && tglTerpilih.getDate() === t && tglTerpilih.getMonth() === m && tglTerpilih.getFullYear() === y;
    if (iniDipilih) d.classList.add("sel");
    else if (iniHariIni && !tglTerpilih) d.classList.add("today");
    d.addEventListener("click", () => {
      const tgl = new Date(y, m, t);
      if (tglTerpilih && tglTerpilih.getTime() === tgl.getTime()) {
        // klik tanggal yang sama sekali lagi -> birunya ilang, daftar bersih
        tglTerpilih = null;
        kal.querySelectorAll(".day.sel").forEach((x) => x.classList.remove("sel"));
        $("hariList").innerHTML = "";
        return;
      }
      tglTerpilih = tgl;
      kal.querySelectorAll(".day.sel").forEach((x) => x.classList.remove("sel"));
      d.classList.add("sel");
      muatHari(tgl);
    });
    kal.appendChild(d);
  }
}
async function muatHari(tgl) {
  const dari = awalHari(tgl), sampai = new Date(dari); sampai.setDate(sampai.getDate() + 1);
  const { data } = await sb.from("orders").select("*")
    .gte("created_at", dari.toISOString()).lt("created_at", sampai.toISOString())
    .order("created_at", { ascending: false });
  $("hasilCari").innerHTML = "";
  const box = $("hariList");
  box.innerHTML = `<p class="hint"><b>${fmtTgl(tgl)}</b> — ${data ? data.length : 0} order (klik judul order untuk melihat fotonya)</p>`;
  if (!data || !data.length) box.innerHTML += `<p class="hint">Belum ada order di tanggal ini.</p>`;
  for (const o of data || []) box.appendChild(await kartuOrderLengkap(o));
}

// Kartu order untuk daftar per tanggal: foto SEMBUNYI dulu —
// klik judul ordernya, foto order itu saja yang muncul ke bawah.
async function kartuOrderLengkap(o) {
  const d = el(`<div class="order-detail">
    <button class="order-head"><b></b><span class="chev">▾ lihat foto</span></button>
    <small class="l2"></small>
    <div class="photos hidden"></div></div>`);
  d.querySelector("b").textContent = o.nomor_pesanan;
  d.querySelector(".l2").textContent = "🕐 Jam foto " + fmtJam(o.created_at) + " • oleh " + o.karyawan_email + " • " + o.jumlah_foto + " foto";
  let termuat = false;
  d.querySelector(".order-head").addEventListener("click", async () => {
    const wadah = d.querySelector(".photos");
    const buka = wadah.classList.toggle("hidden") === false;
    d.querySelector(".chev").textContent = buka ? "▴ tutup" : "▾ lihat foto";
    if (!buka || termuat) return;
    termuat = true;
    const { data: fotos } = await sb.from("photos").select("*").eq("order_id", o.id).order("created_at");
    (fotos || []).forEach((f, i) => {
      const fig = el(`<figure><img alt=""><figcaption></figcaption></figure>`);
      fig.querySelector("figcaption").textContent = namaJenis(i);
      blobFoto(f.telegram_file_id).then((u) => { fig.querySelector("img").src = u; }).catch(() => {});
      fig.querySelector("img").addEventListener("click", () => bukaGaleri(fotos, i, o));
      if (sesi && o.karyawan_email === sesi.user.email) {
        const bg = el(`<button class="ganti-btn">↻ Ganti Foto</button>`);
        bg.addEventListener("click", () => bukaChooser({ tipe: "gantiFoto", foto: f, fig }));
        fig.appendChild(bg);
      }
      wadah.appendChild(fig);
    });
  });
  return d;
}

// ---------- rekap per karyawan (rentang tanggal bebas) ----------
// Contoh pakai: periode gajian 26 Nov s/d 25 Des — tinggal pilih tanggalnya.
function tglInput(d) {
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}
function siapRentang() {
  if (!$("rkDari").value) { const b = new Date(); b.setDate(1); $("rkDari").value = tglInput(b); }
  if (!$("rkSampai").value) $("rkSampai").value = tglInput(new Date());
}
async function muatRekap() {
  siapRentang();
  const dari = new Date($("rkDari").value + "T00:00:00");
  const sampai = new Date($("rkSampai").value + "T00:00:00"); sampai.setDate(sampai.getDate() + 1);
  if (isNaN(dari) || isNaN(sampai) || sampai <= dari) {
    $("rekapKaryawan").innerHTML = `<p class="hint">Rentang tanggalnya tidak pas — periksa lagi ya.</p>`;
    return;
  }
  $("rekapJudul").textContent = "📊 Hitungan Packing per Karyawan (" + fmtTgl(dari) + " – " + fmtTgl(new Date(sampai.getTime() - 86400000)) + ")";
  const { data } = await sb.from("orders").select("karyawan_email")
    .gte("created_at", dari.toISOString()).lt("created_at", sampai.toISOString());
  const hit = {};
  (data || []).forEach((o) => { hit[o.karyawan_email] = (hit[o.karyawan_email] || 0) + 1; });
  const entri = Object.entries(hit).sort((a, b) => b[1] - a[1]);
  const total = entri.reduce((n, [, v]) => n + v, 0);
  const baris = entri.map(([email, n]) => `<tr><td>${email}</td><td><b>${n}</b> order</td></tr>`).join("");
  $("rekapKaryawan").innerHTML = baris
    ? `<table class="rekap"><tr><th>Karyawan</th><th>Packing</th></tr>${baris}<tr class="total"><td><b>TOTAL</b></td><td><b>${total}</b> order</td></tr></table>`
    : `<p class="hint">Belum ada order di rentang tanggal ini.</p>`;
}
on("btnRentang", "click", muatRekap);

// ---------- mulai ----------
if ($("slotStrip")) gambarStrip();
muatSesi();
