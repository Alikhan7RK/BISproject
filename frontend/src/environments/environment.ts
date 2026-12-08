export const environment = {
  // Relative on purpose: `ng serve` proxies /api and /media to Django (proxy.conf.json), so the same
  // build works on the laptop (localhost:4200), over LAN and through a Cloudflare tunnel on a phone.
  apiUrl: '/api',
};
