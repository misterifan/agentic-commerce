# agentic-commerce

AI sales agent di WhatsApp dengan Claude. POC untuk talk "Membedah Agentic Commerce".

Satu service TypeScript: webhook WhatsApp dibalas 200 seketika, pesan diproses di background lewat tool loop Claude, dan semua harga, stok, serta total hanya berasal dari hasil tool.

## Menjalankan

```bash
npm install
cp .env.example .env   # isi ANTHROPIC_API_KEY
npm run dev
```

Buka http://localhost:3000 untuk web chat. Web chat adalah kanal utama demo saat ini. Agent loop, tools, dan alur checkout-nya sama persis dengan WhatsApp, hanya kanalnya yang berbeda. Biarkan semua `WA_*` di `.env` kosong untuk mode ini.

Skrip demo singkat:

1. `ada sepatu lari di bawah 500rb?`
2. `yang hitam ukuran 42 ada?` lalu `masukin 1 ke keranjang`
3. `checkout`, isi nama, kota, alamat, lalu tekan **Konfirmasi**
4. Buka link bayar, tekan **Bayar sekarang**, dan notifikasi lunas masuk ke chat
5. `mau ngobrol sama admin` (bot berhenti membalas), lalu `reset`

## Menyambungkan WhatsApp Cloud API (fase berikutnya)

Kode kanal WhatsApp sudah ada, tapi belum dites ke nomor sungguhan. Langkahnya:

1. developers.facebook.com: buat app dengan use case WhatsApp dan hubungkan ke business portfolio.
2. WhatsApp > API Setup: catat **Phone number ID**, lalu tambahkan nomor HP demo ke daftar penerima (recipient list).
3. App settings > Basic: catat **App secret**.
4. Business Settings > System users: buat system user (admin), assign app dan WhatsApp account, lalu generate token dengan izin `whatsapp_business_messaging` dan `whatsapp_business_management`. Jangan pakai token sementara dari dashboard, karena cepat kedaluwarsa.
5. Isi `WA_*` di `.env`. `WA_VERIFY_TOKEN` bebas, asal sama dengan yang diisi di Meta.
6. Jalankan tunnel, mis. `cloudflared tunnel --url http://localhost:3000`, lalu isi `PUBLIC_BASE_URL` dengan URL tunnel.
7. WhatsApp > Configuration: callback URL `https://<tunnel>/webhook`, verify token sesuai `.env`, lalu subscribe field `messages`.
8. Kirim pesan dari HP demo ke nomor test.

## Struktur

| Path | Isi |
| --- | --- |
| `src/channels/whatsapp.ts` | Verifikasi webhook, signature, dedupe, ack 200, kirim teks/tombol |
| `src/channels/webchat.ts` | Kanal web chat lokal |
| `src/core/handle.ts` | Urutan gate: reset, tombol, handover, slot capture, lalu Claude |
| `src/agent/loop.ts` | Tool loop Claude (maks. 5 putaran, log per tool call) |
| `src/agent/tools.ts` | 9 tool dengan skema Zod; identitas pelanggan disuntik server |
| `src/agent/prompt.ts` | System prompt statis (di-cache) + state sesi dinamis |
| `src/catalog/` | `CatalogProvider` + katalog mock (IDR) di `data/products.json` |
| `src/orders.ts` | Keranjang, draft, konfirmasi idempoten, status pesanan |
| `src/pay.ts` | Halaman bayar simulasi |

Desain lengkap ada di dokumen POC.
