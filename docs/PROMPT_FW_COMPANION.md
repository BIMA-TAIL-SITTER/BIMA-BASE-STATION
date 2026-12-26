# Prompt: Companion Fixed-Wing — Pengirim Waypoint Trigger ke Base Station

> Salin seluruh isi file ini sebagai prompt ke Claude di workspace **VISION-LIVESTITCH** (branch `Program-Nova`).

---

## Peran dan tujuan

Kamu bekerja di repo companion fixed-wing (Raspberry Pi onboard). Tugasmu membuat **companion code produksi** yang:

1. membaca posisi fixed-wing dari flight controller (MAVLink),
2. mendeteksi saat pesawat lewat dalam radius tertentu dari daftar waypoint target yang dimasukkan operator,
3. mengirim event `waypoint_trigger` lewat UDP ke **JSON PORT** base station, lalu menunggu ACK.

Base station (repo terpisah, `BIMA-BASE-STATION`) **sudah selesai** menerima paket ini. Kontraknya di bawah bersifat mengikat: paket yang menyimpang tidak di-ACK, dan companion akan retry tanpa henti.

Companion **tidak boleh** memberi perintah apa pun ke autopilot (mission, mode, arming, navigasi). Ia hanya membaca telemetri.

## Titik awal: kode yang sudah ada

Baca dulu folder `SENDER2/`, terutama:

- `SENDER2/WAYPOINTS.md`: desain dan aturan trigger saat ini.
- `SENDER2/waypoints.py`: `Mission`, `WaypointMonitor` (SQLite, `observe`, `dispatch_once`, `_udp_send`), `run_live`, CLI `configure`/`run`.
- `SENDER2/telemetry.py`: `MAVLinkReader`, `TelemetryBuffer`.
- `SENDER2/tools/waypoint_receiver.py`, `SENDER2/tools/simulate_waypoints.py`, `SENDER2/tests/test_waypoints.py`.

Inti desainnya sudah benar dan **harus dipertahankan**:
- event disimpan di SQLite sebelum dikirim,
- satu event logis per WP per misi,
- `event_id` stabil,
- retry dengan payload identik dan backoff,
- status `waiting` / `pending` / `delivered`.

Kembangkan modul ini, jangan menulis ulang dari nol. Pekerjaan stitching/pengirim gambar (`sender.py`, `runtime.py`, dll.) di luar cakupan dan tidak boleh rusak.

## Perubahan yang dibutuhkan

### 1. `uav_id` harus bisa dikonfigurasi (wajib)

Sekarang `Mission.uav_id` di-hardcode `Literal["UAV1"]`. Padahal `event_id = uuid5(NAMESPACE_URL, f"sender2:{mission_id}:{uav_id}:{waypoint_id}")`, jadi dua pesawat dengan `mission_id` yang sama menghasilkan `event_id` yang bentrok.

- Izinkan `UAV1` dan `UAV2` (pola yang diterima base station: `^UAV[0-9]{1,2}$`).
- Tambahkan `--uav` pada `configure`.
- Fingerprint misi sudah mencakup `uav_id`, jadi pastikan perubahan `uav_id` dengan `mission_id` lama tetap ditolak.

### 2. Port tujuan = JSON PORT base station (wajib)

Base station tidak lagi memakai port 5700. Event dikirim ke **JSON PORT** milik UAV tersebut, yaitu port yang sama yang diatur operator di dialog *Connection Setup* GCS:

| UAV | JSON PORT default |
|---|---|
| UAV1 (fixed-wing) | 5001 |
| UAV2 (fixed-wing) | 5002 |

- Ubah default `--ground-port` agar mengikuti `--uav` (UAV1 → 5001, UAV2 → 5002), tetap bisa di-override.
- Perbarui dokumentasi dan contoh.
- Base station mengenali slot pengirim dari **port yang menerima**, bukan dari `uav_id`. Port yang salah berarti event tercatat untuk pesawat yang salah. Validasi saat startup: beri peringatan bila `uav_id` dan port default tidak cocok.

### 3. Laju telemetri posisi (wajib)

Tidak ada interpolasi antar sampel, jadi trigger bisa terlewat. Contoh: lintasan yang lewat 19 m dari titik hanya memberi potongan sepanjang ±12,5 m di dalam lingkaran 20 m, atau ±0,6 detik pada 20 m/s.

- Minta `GLOBAL_POSITION_INT` ≥ 10 Hz dengan `MAV_CMD_SET_MESSAGE_INTERVAL`. Fallback ke `request_data_stream_send` bila FC menolak.
- Ukur laju yang benar-benar diterima, lalu tulis ke `status.json`.
- Log peringatan bila laju < 5 Hz.
- Jangan membuat posisi sintetis atau interpolasi yang kemudian dilaporkan sebagai fix GPS.

### 4. Sumber MAVLink bersama (wajib)

Jangan membuka port serial FC yang sama dari dua proses. Default yang direkomendasikan: endpoint mavlink-router, misalnya `udpin:127.0.0.1:14551`. Dokumentasikan contoh konfigurasi `mavlink-router` untuk Pi: serial FC → endpoint telemetri ke GCS + endpoint lokal untuk companion.

### 5. Kesehatan jam Pi (sebaiknya)

`triggered_at_unix_s` dan `position_timestamp_unix_s` memakai jam Pi, dan Pi tanpa RTC/NTP bisa sangat meleset.

- Baca `SYSTEM_TIME.time_unix_usec` dari FC (berbasis GPS) dan bandingkan dengan `time.time()`.
- Bila selisih > 2 detik, log peringatan dan tampilkan di `status.json`.
- Jangan mengubah jam sistem.

### 6. Dijalankan sebagai service (wajib)

- Sediakan unit `systemd` (`Restart=always`, user non-root, working directory = folder induk `SENDER2`) beserta langkah instalasinya.
- Restart tidak boleh kehilangan event: event `pending` di SQLite dilanjutkan.
- Shutdown dengan SIGTERM harus bersih, sama seperti Ctrl+C.

### 7. Tetap 5 waypoint

Pertahankan tepat 5 WP (`WP1`–`WP5`) dan radius default 20 m kecuali pengguna meminta lain. Base station menerima `WP1`–`WP999` dan `radius_m` hingga 1000, jadi perluasan nanti tidak perlu mengubah base station.

## Kontrak UDP dengan base station (mengikat)

### Paket dari companion

- Satu datagram = satu JSON UTF-8, **maksimum 1200 byte**.
- Tidak boleh ada NaN/Infinity.
- **Tidak boleh ada field tambahan** (base station memakai `extra="forbid"`).

```json
{
  "schema_version": 1,
  "type": "waypoint_trigger",
  "event_id": "<UUID>",
  "mission_id": "<^[A-Za-z0-9_-]{1,32}$>",
  "uav_id": "<^UAV[0-9]{1,2}$>",
  "waypoint": {
    "waypoint_id": "<^WP[0-9]{1,3}$>",
    "latitude_deg": -90..90,
    "longitude_deg": -180..180
  },
  "distance_m": ">= 0 dan <= radius_m",
  "radius_m": "> 0 dan <= 1000",
  "triggered_at_unix_s": "> 0",
  "position": {
    "latitude_deg": -90..90,
    "longitude_deg": -180..180,
    "position_timestamp_unix_s": "> 0",
    "fix_type": "3..8",
    "simulation": false
  },
  "simulation": false
}
```

- `waypoint` = koordinat target (dipakai base station untuk copter).
- `position` = posisi fixed-wing saat trigger.
- `simulation` di root harus sama dengan `position.simulation`.
- Base station **menolak paket simulasi** kecuali `WAYPOINT_TRIGGER_ALLOW_SIMULATION=true` diaktifkan di sisi base station.

### ACK dari base station

```json
{"type": "waypoint_ack", "event_id": "<UUID yang sama>", "accepted": true}
```

- ACK dikirim **dari socket JSON PORT yang sama** ke alamat sumber paket. Socket companion yang di-`connect()` ke `ground_host:json_port` akan menerimanya. Pertahankan pola ini: satu socket per percobaan, `connect()`, timeout ACK 1 detik.
- Event dianggap `delivered` hanya bila `type`, `event_id`, dan `accepted: true` cocok.
- **Penolakan tidak dibalas sama sekali.** Ini mencakup validasi gagal, paket simulasi, ukuran berlebih, atau JSON PORT belum didaftarkan di GCS. Companion harus tetap retry (backoff sampai 30 detik) dan mencatat `last_error`. Jangan menyerah dan jangan menandai `delivered`.
- **Payload kiriman ulang harus identik byte-per-field.** Base station menyimpan event per `(slot, event_id)`. Bila `event_id` yang sama datang dengan isi berbeda (misalnya `triggered_at_unix_s` dihitung ulang), paket itu ditolak permanen. Kirim ulang payload yang tersimpan di SQLite, jangan membangunnya ulang.
- Kiriman ulang yang identik selalu mendapat ACK yang sama (idempoten).

### Berbagi port dengan telemetri lain

JSON PORT yang sama juga menerima JSON telemetri per-frame (paket tanpa `"type": "waypoint_trigger"`). Bila companion juga mengirim telemetri ke port ini, jangan pernah memakai `type: "waypoint_trigger"` untuk paket lain.

### Prasyarat di base station saat uji

Base station hanya membuka dan meng-ACK JSON PORT setelah operator menyimpan pengaturan koneksi di GCS (*Connection Setup* / *Edit Connection*) dengan JSON PORT terisi. Event yang diterima bisa dicek di `GET http://<base>:8000/api/telemetry/waypoint-triggers?slot=1`.

## Pengujian yang harus ada

1. **Tes unit lama tetap lulus.** Jalankan seluruh suite `SENDER2/tests`. Sesuaikan tes yang bergantung pada `UAV1` hardcode atau port 5700 tanpa melemahkan maksudnya.
2. **Tes kontrak.** Salin skema Pydantic di atas (`extra="forbid"`, `allow_inf_nan=False`, validasi `distance_m <= radius_m` dan konsistensi `simulation`) ke `SENDER2/tests/`, lalu validasi setiap payload yang dihasilkan `WaypointMonitor` terhadapnya, untuk UAV1 dan UAV2.
3. **Receiver palsu yang meniru base station.** Perbarui `tools/waypoint_receiver.py` (atau buat fake di tes) supaya perilakunya sama dengan base station:
   - ACK dari socket yang sama,
   - tanpa ACK saat menolak,
   - dedup per `(port, event_id)`,
   - konflik payload ditolak.

   Uji di localhost:
   - lima WP terkirim,
   - satu ACK sengaja hilang → retry → tetap lima event unik,
   - UAV1 dan UAV2 dengan `mission_id` sama ke port berbeda → `event_id` berbeda dan tidak saling bentrok,
   - restart proses dengan event `pending` → terkirim setelah restart.
4. **Laju telemetri.** Tes untuk perhitungan laju dan peringatan < 5 Hz memakai sampel buatan.
5. Uji live dengan FC/Raspberry Pi asli belum bisa dilakukan dari sini. Tulis checklist uji lapangan di dokumentasi; jangan mengklaim sudah tervalidasi.

## Deliverable

- Kode yang diperbarui di `SENDER2/` sesuai poin 1–7.
- `SENDER2/WAYPOINTS.md` diperbarui: port JSON, `--uav`, mavlink-router, systemd, kontrak ACK dengan base station, checklist uji lapangan.
- Unit systemd + contoh konfigurasi mavlink-router.
- Ringkasan akhir: apa yang berubah, hasil tes (jumlah lulus/gagal, apa adanya), dan apa yang belum diuji di perangkat asli.

## Batasan

- Jangan mengubah mission, mode, arming, atau parameter FC.
  - Pengecualian satu-satunya: `SET_MESSAGE_INTERVAL` untuk laju stream.
- Jangan menambah autentikasi/enkripsi yang mengubah format paket. Base station belum mendukungnya; kalau dirasa perlu, tulis sebagai rekomendasi saja.
- Jangan commit atau push kecuali diminta.
