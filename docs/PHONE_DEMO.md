# Phone demo (no deployment)

The laptop runs everything. The phone opens the Angular dev server, and that server forwards
`/api` and `/media` to Django (`frontend/proxy.conf.json`). The phone never talks to Django directly,
so only one address is needed, and image URLs are relative (`/media/...`), so they load on the phone too.

```
phone ──https──> ng serve :4200 ──proxy /api, /media──> Django 127.0.0.1:8000
```

**Why HTTPS matters:** browsers only allow the live camera (`getUserMedia`) on `https://` or
`http://localhost`. On a phone, `http://192.168.x.x:4200` loads the site, but the **Camera** and
**Barcode** live views will say the camera is not supported. Plan A and B both give HTTPS.

## Before you start (both plans)

```bash
# terminal 1, from backend/
.venv\Scripts\activate
python manage.py runserver          # 127.0.0.1:8000, keep it as is
```

Check on the laptop first: http://localhost:4200 → log in as `demo / demo12345` → dashboard has pictures.

---

## Plan A: Cloudflare tunnel (works over any internet, e.g. phone on mobile data)

One-time install of `cloudflared` (no account needed for quick tunnels):

```bash
winget install --id Cloudflare.cloudflared     # Windows; macOS: brew install cloudflared
cloudflared --version                          # restart the terminal if not found
```

On demo day:

```bash
# terminal 2, from frontend/
npm run start                       # ng serve on :4200 (proxy is already configured)

# terminal 3, from frontend/
npm run tunnel                      # cloudflared tunnel --url http://localhost:4200
```

1. Terminal 3 prints a line like `https://random-words-here.trycloudflare.com`. Wait until it also
   says the connection is registered (5 to 15 seconds).
2. Open that address on the phone (type it, or make a QR code from it on the laptop).
3. Log in as `demo / demo12345` → Add meal → Camera: allow the camera; the **back** camera opens.
4. The address changes every time `cloudflared` starts. Start it ~10 minutes before the defense and
   do not close terminal 3.

If the page says "Blocked request. This host is not allowed": `angular.json` → `serve.options.allowedHosts`
must contain `".trycloudflare.com"` and `ng serve` must be restarted after changing it.

Needs internet on the laptop. The first page load through the tunnel is slow (dev build, many files);
open it once before the demo so the phone has it cached.

---

## Plan B: phone hotspot + `--ssl` (no internet needed for the app itself)

1. Turn on the hotspot on the phone, connect the **laptop** to it. (University Wi-Fi often blocks
   devices from seeing each other; a hotspot doesn't.)
2. Find the laptop's IP on that network:
   ```bash
   ipconfig          # Windows: "Wireless LAN adapter Wi-Fi" → IPv4 Address, e.g. 172.20.10.3
   ```
3. Start the dev server for the network with a self-signed certificate:
   ```bash
   # from frontend/ (stop `npm run start` first: both use port 4200)
   npm run start:phone               # ng serve --host 0.0.0.0 --ssl
   ```
4. On the phone open `https://<laptop IP>:4200` (with **https**).
5. The browser warns about the certificate (it is self-signed):
   - Chrome (Android): **Advanced** → **Proceed to … (unsafe)**.
   - Safari (iPhone): **Show Details** → **visit this website** → **Visit Website**.
6. Log in → Add meal → Camera / Barcode work as on the laptop.

If the phone can't open the page at all: Windows Firewall may block Node. Allow "Node.js" on
**private** networks when Windows asks, or mark the hotspot network as Private.
The laptop no longer uses `http://localhost:4200` in this mode; use `https://localhost:4200` there.

---

## Plan C: no HTTPS at all → native camera

If neither A nor B works, start `npx ng serve --host 0.0.0.0` (no `--ssl`) and open
`http://<laptop IP>:4200`. The live **Camera** view won't start, but:

- **Photo** mode → **Phone camera** (the button "take a photo" with the phone) opens the phone's own camera app
  (`<input capture="environment">`). This is a normal file upload, so it works on `http` too.
- Take the picture → **Recognize dish** → confirm → **Save**: the same flow as the demo.
- For a barcode: **Upload a photo of the barcode** in Barcode mode, or type the digits.

---

## Quick checklist

| Check | Expected |
|---|---|
| `http://localhost:4200/api/dishes/` on the laptop | `401` JSON (proxy reaches Django) |
| Dashboard on the phone | dish photos visible |
| Add meal → Camera | back camera, fits the screen |
| Upload photo → Recognize → Save | meal appears on the dashboard |

Desktop development is unchanged: `npx ng serve` and http://localhost:4200, as before.
