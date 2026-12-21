# Tindak lanjut autentikasi backend dan deployment publik

Catatan untuk tindak lanjut spesifikasi [#1](https://github.com/ifanferdi/video-transcoding/issues/1) dan frontend [#3](https://github.com/ifanferdi/video-transcoding/issues/3). Status implementasi dan konfigurasi backend harus diperiksa kembali sebelum rilis; catatan ini bukan bukti bahwa endpoint sudah terlindungi.

## Autentikasi dan otorisasi backend

- Pastikan setiap endpoint yang mengubah data memverifikasi kredensial layanan di backend, termasuk presign, penyelesaian upload, penghapusan, dan seluruh jalur multipart yang tersedia. Periksa juga endpoint operasional dan dashboard antrean; batasi aksesnya sesuai kebutuhan.
- Tolak kredensial yang tidak ada, salah, atau tidak lagi berlaku sebelum membuat atau mengubah video, job, maupun objek storage. Pengunjung anonim tetap dapat membaca dan memutar video yang dipublikasikan.
- Pastikan kredensial layanan disimpan hanya di server, dikirim melalui HTTPS, tidak masuk ke kode atau request browser, URL bertanda tangan, storage PUT, log, atau artefak pengujian. Siapkan konfigurasi dan rotasi kredensial untuk setiap lingkungan.
- Uji langsung endpoint backend melalui HTTP dengan kredensial valid, tanpa kredensial, dan kredensial salah. Pastikan operasi yang ditolak tidak menimbulkan efek samping; uji pula bahwa akses operator melalui frontend tetap berhasil. Gunakan database, antrean, dan storage fixture terisolasi.
- Verifikasi kontrak upload completion, termasuk perilaku retry setelah respons hilang, serta penanganan objek sementara bila sesi berakhir di tengah upload. Catat hasil dan batasan backend dalam tiket implementasinya.

## Verifikasi deployment publik

- Setelah origin HTTPS dan fixture terisolasi tersedia, uji sebagai pengunjung anonim dari browser: daftar dan pencarian, thumbnail, master dan variant playlist, segmen, serta video yang benar-benar berjalan tanpa media error atau mixed content. Catat origin, status request, dan hasil; redaksi query bertanda tangan dan rahasia pada bukti.
- Pastikan URL yang digunakan browser menunjuk ke origin publik yang dapat dijangkau, bukan `localhost` atau alamat loopback. Periksa HTTPS, CORS aplikasi dan storage, serta header yang dibutuhkan oleh alur upload; jangan mengubah query URL bertanda tangan.
- Uji operator dengan sesi valid, salah, terkunci, dan kedaluwarsa pada fixture: upload dan hapus melalui frontend, status finishing 100% belum siap, perubahan ke ready setelah tersimpan, failed, reconnect, dan dua job. Verifikasi juga request browser dan PUT storage tidak membawa kredensial layanan.
- Pastikan seluruh instance frontend menggunakan `UPLOAD_SECRET` yang sama. Uji validasi cookie lintas instance dan rotasi secret; lock hanya menghapus cookie browser saat ini dan salinan cookie tetap berlaku sampai kedaluwarsa atau secret dirotasi.
- Jangan anggap pengujian lokal sebagai bukti deployment publik. Pada pemeriksaan sebelumnya, `http://localhost:3001` berhasil memutar video; thumbnail, playlist dan segmen teramati termuat. Pengujian tersebut menggunakan HTTP dan media loopback, sehingga tidak membuktikan HTTPS publik atau ketiadaan mixed content.
