import express from "express";
import cors from "cors";
import morgan from "morgan";
import fetch from "node-fetch";
import dotenv from "dotenv";
import { pool, testConnection } from "./db.js";

dotenv.config();                                                                // Memuat variabel lingkungan dari file .env

const app = express();
const PORT = process.env.PORT || 4000;                                          // Menentukan port server (default: 4000)
const MEALDB_BASE = "https://www.themealdb.com/api/json/v1/1";                  // URL dasar untuk API TheMealDB

app.use(cors());                                                                // Mengizinkan permintaan silang asal (CORS)
app.use(express.json());                                                        // Mengonversi body permintaan beraliran JSON
app.use(morgan("dev"));                                                         // Mencatat log setiap request masuk ke konsol

// Fungsi pembuat harga dummy berbasis ID makanan agar nilainya konsisten
function priceFromId(id) {
  const n = parseInt(String(id).slice(-3), 10) || 1;                            // Mengambil 3 digit terakhir dari ID
  return 15000 + (n % 20) * 1000;                                               // Kalkulasi harga kisaran Rp 15.000 - Rp 34.000
}

/* ------------------------------------------------------------------ */
/* Health check                                                       */
/* ------------------------------------------------------------------ */
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", service: "carimakan-backend", time: new Date().toISOString() });
});

/* ------------------------------------------------------------------ */
/* Meals - proxy ke TheMealDB + tambahan harga dummy                  */
/* ------------------------------------------------------------------ */

// Endpoint: Pencarian menu makanan berdasarkan nama/kata kunci
app.get("/api/meals/search", async (req, res) => {
  try {
    const q = req.query.q || "";                                                // Mengambil parameter query pencarian 'q'
    const r = await fetch(`${MEALDB_BASE}/search.php?s=${encodeURIComponent(q)}`); // Request ke API TheMealDB
    const data = await r.json();                                                // Mengubah hasil respon menjadi JSON
    const meals = (data.meals || []).map((m) => ({                              // Memetakan struktur data yang dibutuhkan frontend
      id: m.idMeal,
      name: m.strMeal,
      category: m.strCategory,
      area: m.strArea,
      thumb: m.strMealThumb,
      price: priceFromId(m.idMeal),                                             // Menyisipkan harga dummy hasil kalkulasi
    }));
    res.json({ meals });                                                        // Mengirimkan array objek makanan ke frontend
  } catch (err) {
    res.status(500).json({ error: "Gagal mengambil data dari TheMealDB", detail: err.message });
  }
});

// Endpoint: Mengambil menu makanan acak dalam jumlah tertentu
app.get("/api/meals/random", async (req, res) => {
  try {
    const count = Math.min(parseInt(req.query.count) || 12, 20);                // Batasi jumlah request, default 12, maksimal 20
    const requests = Array.from({ length: count }, () => fetch(`${MEALDB_BASE}/random.php`).then((r) => r.json()));
    const results = await Promise.all(requests);                                // Menjalankan semua request fetch secara paralel
    const seen = new Set();                                                     // Set untuk mencegah duplikasi menu makanan
    const meals = [];
    for (const data of results) {
      const m = data.meals?.[0];
      if (m && !seen.has(m.idMeal)) {                                           // Validasi jika menu ada dan belum pernah dimasukkan
        seen.add(m.idMeal);                                                     // Catat ID menu ke dalam Set
        meals.push({                                                            // Masukkan data menu ke array hasil akhir
          id: m.idMeal,
          name: m.strMeal,
          category: m.strCategory,
          area: m.strArea,
          thumb: m.strMealThumb,
          price: priceFromId(m.idMeal),
        });
      }
    }
    res.json({ meals });
  } catch (err) {
    res.status(500).json({ error: "Gagal mengambil data acak", detail: err.message });
  }
});

// Endpoint: Mendapatkan daftar semua kategori makanan yang tersedia
app.get("/api/meals/categories", async (req, res) => {
  try {
    const r = await fetch(`${MEALDB_BASE}/list.php?c=list`);                    // Request daftar kategori ke TheMealDB
    const data = await r.json();
    res.json({ categories: (data.meals || []).map((c) => c.strCategory) });     // Mengembalikan array string nama kategori saja
  } catch (err) {
    res.status(500).json({ error: "Gagal mengambil kategori", detail: err.message });
  }
});

// Endpoint: Mendapatkan detail lengkap sebuah menu berdasarkan ID
app.get("/api/meals/:id", async (req, res) => {
  try {
    const r = await fetch(`${MEALDB_BASE}/lookup.php?i=${req.params.id}`);      // Mencari data menu spesifik via ID
    const data = await r.json();
    const m = data.meals?.[0];
    if (!m) return res.status(404).json({ error: "Menu tidak ditemukan" });    // Proteksi jika data kosong / tidak valid

    const ingredients = [];
    for (let i = 1; i <= 20; i++) {                                             // Iterasi maksimal 20 bahan dari struktur API
      const ing = m[`strIngredient${i}`];
      const measure = m[`strMeasure${i}`];
      if (ing && ing.trim()) ingredients.push({ ingredient: ing, measure: measure?.trim() || "" });
    }

    res.json({                                                                  // Mengirimkan objek detail menu yang rapi
      id: m.idMeal,
      name: m.strMeal,
      category: m.strCategory,
      area: m.strArea,
      thumb: m.strMealThumb,
      instructions: m.strInstructions,
      youtube: m.strYoutube,
      tags: m.strTags ? m.strTags.split(",") : [],                              // Memecah string tag menjadi sebuah array
      ingredients,                                                              // Array bahan-bahan yang sudah di-bundle bersih
      price: priceFromId(m.idMeal),
    });
  } catch (err) {
    res.status(500).json({ error: "Gagal mengambil detail menu", detail: err.message });
  }
});

/* ------------------------------------------------------------------ */
/* Cart - disimpan permanen di MySQL (tabel cart_items), per sessionId */
/* ------------------------------------------------------------------ */

// Fungsi pembantu untuk mengambil data keranjang belanja milik user tertentu
async function fetchCartRows(sessionId) {
  const [rows] = await pool.query(
    "SELECT meal_id AS id, meal_name AS name, meal_thumb AS thumb, price, qty FROM cart_items WHERE session_id = ? ORDER BY created_at ASC",
    [sessionId]
  );
  return rows;                                                                  // Mengembalikan data baris item keranjang
}

// Endpoint: Mendapatkan isi keranjang berdasarkan ID Sesi user
app.get("/api/cart/:sessionId", async (req, res) => {
  try {
    const items = await fetchCartRows(req.params.sessionId);                    // Mengambil data item lewat fungsi pembantu
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: "Gagal mengambil keranjang dari database", detail: err.message });
  }
});

// Endpoint: Menambahkan item baru atau menambah jumlah (qty) item di keranjang
app.post("/api/cart/:sessionId/add", async (req, res) => {
  const { id, name, thumb, price } = req.body;                                 // Destrukturisasi data item dari bodi request
  if (!id || !name) return res.status(400).json({ error: "id dan name wajib diisi" });
  const finalPrice = price ?? priceFromId(id);                                  // Gunakan harga yang dikirim atau buat dummy jika kosong

  try {
    await pool.query(                                                           // Menyisipkan item baru. Jika kunci unik bentrok,
      `INSERT INTO cart_items (session_id, meal_id, meal_name, meal_thumb, price, qty)
       VALUES (?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE qty = qty + 1`,                                  // otomatis memicu pembaruan menaikkan kuantitas (+1)
      [req.params.sessionId, id, name, thumb, finalPrice]
    );
    const items = await fetchCartRows(req.params.sessionId);                    // Ambil kondisi data terbaru setelah perubahan
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: "Gagal menambah item ke database", detail: err.message });
  }
});

// Endpoint: Mengurangi kuantitas item dalam keranjang secara bertahap
app.post("/api/cart/:sessionId/decrease", async (req, res) => {
  const { id } = req.body;
  try {
    await pool.query(                                                           // Kurangi kuantitas item target sebanyak 1 angka
      "UPDATE cart_items SET qty = qty - 1 WHERE session_id = ? AND meal_id = ?",
      [req.params.sessionId, id]
    );
    await pool.query(                                                           // Bersihkan/hapus item jika kuantitasnya 0 atau minus
      "DELETE FROM cart_items WHERE session_id = ? AND meal_id = ? AND qty <= 0",
      [req.params.sessionId, id]
    );
    const items = await fetchCartRows(req.params.sessionId);                    // Dapatkan status keranjang belanja terbaru
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: "Gagal mengurangi item", detail: err.message });
  }
});

// Endpoint: Menghapus item tertentu dari keranjang tanpa melihat kuantitas
app.delete("/api/cart/:sessionId/item/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM cart_items WHERE session_id = ? AND meal_id = ?", [
      req.params.sessionId,
      req.params.id,
    ]);
    const items = await fetchCartRows(req.params.sessionId);                    // Dapatkan status keranjang pasca penghapusan item
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: "Gagal menghapus item", detail: err.message });
  }
});

// Endpoint: Mengosongkan seluruh isi keranjang user
app.delete("/api/cart/:sessionId", async (req, res) => {
  try {
    await pool.query("DELETE FROM cart_items WHERE session_id = ?", [req.params.sessionId]);
    res.json({ items: [] });                                                    // Langsung mengembalikan status array kosong []
  } catch (err) {
    res.status(500).json({ error: "Gagal mengosongkan keranjang", detail: err.message });
  }
});

/* ------------------------------------------------------------------ */
/* Orders - checkout memindahkan cart_items -> orders + order_items    */
/* ------------------------------------------------------------------ */

// Endpoint: Melakukan checkout (proses transaksi pembungkusan order)
app.post("/api/orders/:sessionId/checkout", async (req, res) => {
  const { sessionId } = req.params;
  const conn = await pool.getConnection();                                      // Mengambil satu koneksi khusus dari pool database
  try {
    await conn.beginTransaction();                                              // Memulai sistem transaksi SQL (ACID)

    const [items] = await conn.query(                                           // Tarik seluruh item dalam keranjang user saat ini
      "SELECT meal_id, meal_name, meal_thumb, price, qty FROM cart_items WHERE session_id = ?",
      [sessionId]
    );
    if (items.length === 0) {                                                   // Validasi keranjang belanja tidak boleh kosong
      await conn.rollback();                                                    // Batalkan transaksi
      conn.release();                                                           // Kembalikan koneksi ke pool
      return res.status(400).json({ error: "Keranjang kosong, tidak ada yang bisa di-checkout" });
    }

    const totalPrice = items.reduce((sum, it) => sum + it.price * it.qty, 0);   // Kalkulasi grand total biaya belanjaan

    const [orderResult] = await conn.query(                                     // Buat invoice pesanan utama di tabel orders
      "INSERT INTO orders (session_id, total_price, status) VALUES (?, ?, 'completed')",
      [sessionId, totalPrice]
    );
    const orderId = orderResult.insertId;                                       // Mendapatkan ID pesanan baru yang baru saja masuk

    const values = items.map((it) => [orderId, it.meal_id, it.meal_name, it.meal_thumb, it.price, it.qty]);
    await conn.query(                                                           // Masukkan item detil belanja secara massal (Bulk Insert)
      "INSERT INTO order_items (order_id, meal_id, meal_name, meal_thumb, price, qty) VALUES ?",
      [values]
    );

    await conn.query("DELETE FROM cart_items WHERE session_id = ?", [sessionId]); // Hapus/kosongkan isi keranjang milik user

    await conn.commit();                                                        // Terapkan semua perubahan permanen ke database
    conn.release();                                                             // Lepas koneksi kembali ke pool
    res.json({ orderId, totalPrice, items });                                   // Berikan respons sukses checkout ke frontend
  } catch (err) {
    await conn.rollback();                                                      // Batalkan semua query jika di tengah jalan ada eror
    conn.release();                                                             // Selalu pastikan koneksi dikembalikan ke pool
    res.status(500).json({ error: "Checkout gagal", detail: err.message });
  }
});

// Endpoint: Mendapatkan seluruh riwayat pesanan (Orders) milik user beserta itemnya
app.get("/api/orders/:sessionId", async (req, res) => {
  try {
    const [orders] = await pool.query(                                          // Ambil daftar transaksi order milik user terkait
      "SELECT id, total_price, status, created_at FROM orders WHERE session_id = ? ORDER BY created_at DESC",
      [req.params.sessionId]
    );
    for (const order of orders) {                                               // Lakukan iterasi untuk melampirkan item detail per order
      const [items] = await pool.query(
        "SELECT meal_id AS id, meal_name AS name, meal_thumb AS thumb, price, qty FROM order_items WHERE order_id = ?",
        [order.id]
      );
      order.items = items;                                                      // Menyisipkan array item ke dalam objek order terkait
    }
    res.json({ orders });
  } catch (err) {
    res.status(500).json({ error: "Gagal mengambil riwayat pesanan", detail: err.message });
  }
});

/* ------------------------------------------------------------------ */

app.use((req, res) => res.status(404).json({ error: "Endpoint tidak ditemukan" })); // Middleware penangkap rute URL salah (404)

app.listen(PORT, async () => {
  console.log(`🍜 CariMakan backend berjalan di http://localhost:${PORT}`);
  await testConnection();                                                       // Melakukan uji coba konektivitas database MySQL
});
module.exports = app;