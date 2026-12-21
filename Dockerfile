# Only the app files go into the image (no .git, .env, compose or README served).
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html app.js app.css sw.js manifest.webmanifest icon.svg icon-192.png icon-512.png /usr/share/nginx/html/
COPY vendor /usr/share/nginx/html/vendor
