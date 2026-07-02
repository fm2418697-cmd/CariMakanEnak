import mysql from "mysql2/promise"; // Mengimpor library mysql2 dengan dukungan Promise (async/await).
import dotenv from "dotenv";         // Mengimpor library dotenv untuk membaca file .env.

dotenv.config(); // Memuat seluruh variabel pada file .env ke dalam process.env.

export const pool = mysql.createPool({ // Membuat Connection Pool untuk mengelola koneksi ke database MySQL.
  host: process.env.DB_HOST || "localhost",          // Alamat server database. Default: localhost.
  port: process.env.DB_PORT || 3306,                 // Port MySQL. Default: 3306.
  user: process.env.DB_USER || "root",               // Username untuk mengakses database.
  password: process.env.DB_PASSWORD || "",           // Password database. Pada XAMPP biasanya dikosongkan.
  database: process.env.DB_NAME || "carimakan_db",   // Nama database yang digunakan aplikasi.
  waitForConnections: true,                          // Menunggu jika seluruh koneksi sedang digunakan.
  connectionLimit: 10,                               // Maksimal 10 koneksi aktif secara bersamaan.
  queueLimit: 0,                                     // Tidak membatasi jumlah request yang menunggu koneksi.
});

// Fungsi untuk menguji koneksi database saat server dijalankan.
export async function testConnection() {
  try {
    const conn = await pool.getConnection(); // Mengambil satu koneksi dari Connection Pool.
    await conn.query("SELECT 1"); // Menjalankan query sederhana untuk memastikan database dapat diakses.
    conn.release(); // Mengembalikan koneksi ke Pool agar dapat digunakan kembali.
    console.log("✅ Koneksi MySQL berhasil (phpMyAdmin database: carimakan_db)"); // Menampilkan pesan jika koneksi berhasil.
  } catch (err) {
    console.error("❌ Gagal konek ke MySQL:", err.message); // Menampilkan pesan kesalahan jika koneksi gagal.
    console.error("   Pastikan XAMPP/Laragon aktif dan database 'carimakan_db' sudah dibuat via phpMyAdmin."); // Memberikan petunjuk penyebab error.
  }
}