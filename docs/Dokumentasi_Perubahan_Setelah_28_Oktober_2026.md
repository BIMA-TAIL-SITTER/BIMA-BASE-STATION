# Dokumentasi Perubahan BIMA Base Station

## Tujuan dan cakupan

Dokumen ini merangkum perubahan yang terlihat setelah 28 Oktober 2026 berdasarkan kondisi repository saat ditinjau. Ringkasan mencakup perubahan tracked pada working tree, nama berkas baru yang belum tracked, dan riwayat commit yang tersedia.

Dokumen pendamping berisi daftar 19 kegiatan: [Logbook BIMA — 19 Hari](../Logbook_BIMA_19_Hari.xlsx).

## Ringkasan pemeriksaan Git

- Ditemukan 15 commit setelah 28 Oktober 2026. Commit yang terlihat bertanggal 24, 25, dan 30 November, dan sebagian besar memakai pesan checkpoint/turn sesi, bukan uraian pekerjaan harian.
- `git diff --stat` melaporkan 42 berkas tracked berubah, dengan 10.344 penambahan dan 650 penghapusan.
- Statistik tersebut mencakup data/log yang diubah, termasuk `logs/ground_station.log`; angka penambahan bukan seluruhnya perubahan kode.
- Ada berkas baru berstatus untracked, termasuk modul fixed-wing/swarm, komponen frontend, tes, dokumentasi, dan gambar. Konten berkas untracked tidak termasuk dalam keluaran `git diff` standar.

## Kelompok perubahan

### Backend dan konfigurasi runtime

Perubahan pada konfigurasi aplikasi, startup, Docker, serta pendaftaran router mendukung integrasi layanan dan endpoint yang diperbarui.

### Kendali UAV dan telemetry

Endpoint kendali, skema waypoint dispatch, jembatan perintah MAVLink, message router, serta penerimaan telemetry/UDP diperbarui. Perubahan ini menghubungkan alur kendali dan status UAV dengan layanan backend.

### Misi dan perencanaan rute

Scheduler misi dan dispatch waypoint diperbarui. Generator survei membentuk pola lintasan dari area poligon, termasuk jarak sapuan dan margin. Modul perencanaan fixed-wing menyiapkan grid dan item misi, dengan perhitungan belokan Dubins.

### Fixed-wing, trigger, dan relay ke copter

Modul baru menangani listener JSON per slot, validasi dan penyimpanan waypoint trigger, serta relay target fixed-wing ke scheduler copter. Status pipeline merangkum keadaan koneksi, trigger, relay, dan misi swarm.

### Logging dan video

Layanan pencatatan data/sesi, endpoint logging, dan pengelolaan video mengalami perubahan. Berkas sesi dan log runtime juga berubah, sehingga perlu dibedakan dari perubahan kode saat membaca statistik diff.

### Frontend GCS

Perubahan UI meliputi halaman utama dan gaya global, pengaturan koneksi, tampilan telemetry, peta waypoint, konfigurasi swarm, layer fixed-wing, serta kontrol replay.

### Pengujian dan dokumentasi

Perubahan tracked dan berkas baru mencakup tes untuk kontrol MAVLink, dispatch, konfigurasi misi, fixed-wing, trigger, pipeline, dan relink swarm. Ada juga brief companion fixed-wing.

## Daftar 19 kegiatan

Kegiatan di bawah adalah pengelompokan tematik dari perubahan, bukan transkrip aktivitas per tanggal.

1. Meninjau struktur backend dan konfigurasi aplikasi.
2. Memperbarui konfigurasi container dan lingkungan.
3. Menyempurnakan endpoint kendali UAV.
4. Memperbarui alur penerimaan telemetry.
5. Merapikan routing pesan dan perintah MAVLink.
6. Memperbarui skema waypoint dispatch.
7. Menyempurnakan penjadwalan misi swarm.
8. Mengembangkan generator rute survei fixed-wing.
9. Menambahkan API perencanaan fixed-wing swarm.
10. Mengelola koneksi JSON companion fixed-wing.
11. Memvalidasi dan menyimpan waypoint trigger.
12. Menghubungkan target fixed-wing ke misi copter.
13. Membangun pemantauan pipeline swarm.
14. Meningkatkan pencatatan sesi dan data penerbangan.
15. Menyempurnakan pengelolaan layanan video.
16. Memperbarui tampilan utama Ground Control Station.
17. Meningkatkan pengaturan koneksi UAV.
18. Menambahkan antarmuka konfigurasi dan peta swarm.
19. Menguji integrasi fitur dan memperbarui dokumentasi.

## Batasan interpretasi

Git mencatat perubahan berkas dan commit, tetapi tidak membuktikan pekerjaan apa yang dilakukan pada setiap hari. Karena itu, logbook menggunakan nomor hari dan nama kegiatan tanpa tanggal harian. Jika tanggal sebenarnya diperlukan, lengkapi berdasarkan catatan kerja, screenshot bertanggal, atau sumber lain yang dapat diverifikasi.

Status berkas juga penting: perubahan tracked dapat dilihat dengan `git diff`, sedangkan berkas untracked perlu ditinjau tersendiri. Ringkasan ini tidak menyatakan seluruh tes telah dijalankan atau lulus.

## Versi gambar

- [Ringkasan perubahan](./dokumentasi_foto/Dokumentasi_BIMA_01_Ringkasan.png)
- [Kegiatan hari 01-10](./dokumentasi_foto/Dokumentasi_BIMA_02_Kegiatan_01-10.png)
- [Kegiatan hari 11-19 dan catatan](./dokumentasi_foto/Dokumentasi_BIMA_03_Kegiatan_11-19.png)
- [Cuplikan CodeSnap: algoritma rute fixed-wing](./dokumentasi_foto/CodeSnap_BIMA_RuteFixedWing.png)
- [CodeSnap: pengelolaan layanan video (kegiatan 15)](./dokumentasi_foto/CodeSnap_BIMA_15_PengelolaanVideo.png)

## Perintah untuk meninjau ulang

Jalankan perintah berikut dari root repository:

```powershell
git status --short
git log --all --since="2026-10-28 00:00" --date=short --pretty=format:"%ad | %h | %s"
git diff --stat
git diff --name-only
```
