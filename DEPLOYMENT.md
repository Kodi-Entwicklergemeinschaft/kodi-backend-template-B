# Deployment Guide

This document covers everything needed to deploy the KODI Template B backend from scratch and to apply updates to a running server.

---

## Table of Contents

1. [Overview](#overview)
2. [Prerequisites](#prerequisites)
3. [Environment Variables](#environment-variables)
4. [Initial Deployment](#initial-deployment)
5. [Nginx Configuration](#nginx-configuration)
6. [Deploying Updates](#deploying-updates)
7. [Common Operations](#common-operations)
8. [Troubleshooting](#troubleshooting)

---

## Overview

| Item | Value |
|------|-------|
| **Public base URL** | `https://<your-domain>/api/` |
| **Backend port** | `8002` |
| **Process manager** | PM2 (process name: `API`) |
| **Web server** | nginx (reverse proxy + SSL termination) |
| **SSL** | Let's Encrypt via Certbot |

**Architecture:**
nginx receives all HTTPS traffic and terminates SSL. Requests to `/api/` are proxied to `http://localhost:8002/` — the `/api/` prefix is stripped before reaching the Node.js app. The Node.js app itself only knows about paths like `/v1/users`, never `/api/v1/users`.

> Replace `<your-domain>` throughout this document with the actual deployment domain.

---

## Prerequisites

The following must be installed on the server before deploying.

### Node.js (v22)

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # should print v22.x.x
```

### PM2

```bash
sudo npm install -g pm2
pm2 -v    # should print 5.x.x
```

### nginx

```bash
sudo apt-get install -y nginx
sudo systemctl enable nginx
```

### Certbot (Let's Encrypt)

```bash
sudo apt-get install -y certbot python3-certbot-nginx
```

---

## Environment Variables

Copy `.env.example` to `.env` and fill in every value before starting the app.

```bash
cp .env.example .env
nano .env
```

### Variable Reference

#### Application

| Variable | Description | Example |
|----------|-------------|---------|
| `ENVIRONMENT` | Runtime environment | `production` |
| `PORT` | Port the Node.js app listens on | `8002` |
| `API_VERSION` | API version prefix | `v1` |
| `WEBSITE_DOMAIN` | Frontend origin (used for CORS/emails) | `https://<your-domain>` |
| `BRIDGE_ENABLED` | Enable city bridge feature | `true` |
| `WASTE_CALENDER_ENABLED` | Enable waste calendar routes | `true` |

#### Database (MySQL)

| Variable | Description | Example |
|----------|-------------|---------|
| `DATABASE_HOST` | MySQL host | `localhost` |
| `DATABASE_USER` | MySQL user | `heidi_user` |
| `DATABASE_PASSWORD` | MySQL password | `strongpassword` |
| `DATABASE_NAME` | MySQL database name | `heidi_core` |

#### Authentication (JWT — RSA 2048-bit key pairs)

Generate a key pair with:
```bash
openssl genrsa -out access_private.pem 2048
openssl rsa -in access_private.pem -pubout -out access_public.pem
```
Repeat for the refresh key pair. Paste the full PEM content (including `-----BEGIN...-----` headers) as a single-line string with `\n` for newlines, or use multi-line strings.

| Variable | Description |
|----------|-------------|
| `ACCESS_PRIVATE` | RSA private key for access tokens |
| `ACCESS_PUBLIC` | RSA public key for access tokens |
| `REFRESH_PRIVATE` | RSA private key for refresh tokens |
| `REFRESH_PUBLIC` | RSA public key for refresh tokens |
| `AUTH_EXPIRATION` | Access token lifetime in seconds (e.g. `600` = 10 min) |
| `REFRESH_EXPIRATION` | Refresh token lifetime in seconds (e.g. `432000` = 5 days) |
| `SALT` | bcrypt salt rounds (e.g. `10`) |

#### Object Storage (Open Telekom Cloud OBS)

| Variable | Description | Example |
|----------|-------------|---------|
| `BUCKET_HOST` | OBS server endpoint | `<obs-endpoint>` |
| `BUCKET_NAME` | OBS bucket name | `<bucket-name>` |
| `BUCKET_ACCESS_KEY` | OBS access key ID | `<access-key>` |
| `BUCKET_SECRET_KEY` | OBS secret access key | `<secret-key>` |

#### Email (Nodemailer)

| Variable | Description | Example |
|----------|-------------|---------|
| `EMAIL_ID` | Sender email address | `noreply@example.com` |
| `EMAIL_PASSWORD` | Sender email password | `emailpassword` |
| `EMAIL_HOST` | SMTP host | `smtp.example.com` |
| `EMAIL_PATH` | SMTP path/port | `587` |

#### External Services

| Variable | Description | Example |
|----------|-------------|---------|
| `DEEPL_AUTH_KEY` | DeepL API key for translations | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx` |
| `SENTRY_DSN` | Sentry DSN for error tracking | `https://xxx@sentry.io/xxx` |
| `SENTRY_ENV` | Sentry environment label | `production` |

---

## Initial Deployment

Follow these steps in order on a fresh server.

### 1. Clone the repository

```bash
cd /var/www
sudo git clone https://github.com/Kodi-Entwicklergemeinschaft/kodi-backend-template-B.git template-b-backend
sudo chown -R $USER:$USER /var/www/template-b-backend
cd /var/www/template-b-backend
```

### 2. Configure environment variables

```bash
cp .env.example .env
nano .env   # fill in all values — see Environment Variables section above
```

### 3. Install dependencies

```bash
npm install --omit=dev
```

### 4. Start the application with PM2

```bash
npm run deploy        # runs: pm2 start index.js --name "API"
pm2 status            # verify the process is online
```

### 5. Persist PM2 across server reboots

```bash
pm2 save              # save current process list
pm2 startup           # prints a command — run the printed command as sudo
# e.g.: sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u ubuntu --hp /home/ubuntu
```

### 6. Configure nginx

Create the nginx site config (see [Nginx Configuration](#nginx-configuration) section for the full block):

```bash
sudo nano /etc/nginx/sites-available/template-b
```

Paste the configuration, then enable it:

```bash
sudo ln -s /etc/nginx/sites-available/template-b /etc/nginx/sites-enabled/
sudo nginx -t                        # test config syntax
sudo systemctl reload nginx          # apply config
```

### 7. Obtain SSL certificate

```bash
sudo certbot --nginx -d <your-domain>
```

Certbot will automatically update the nginx config and set up auto-renewal.

### 8. Verify

```bash
curl https://<your-domain>/api/
# Should return the KODI welcome response
```

---

## Nginx Configuration

**Config file location:** `/etc/nginx/sites-available/template-b`

The relevant `location` block for the API:

```nginx
client_max_body_size 26m;

location /api/ {
    proxy_pass http://localhost:8002/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection 'upgrade';
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_cache_bypass $http_upgrade;
    add_header Access-Control-Allow-Origin https://<your-domain> always;
    add_header Access-Control-Allow-Methods "GET, POST, PUT, DELETE, OPTIONS" always;
    add_header Access-Control-Allow-Headers "Origin, X-Requested-With, Content-Type, Accept, Authorization" always;
    add_header Access-Control-Allow-Credentials true always;
}
```

**Key points:**
- `proxy_pass http://localhost:8002/;` — the trailing slash strips `/api/` from the path before forwarding
- `client_max_body_size 26m` — must be ≥ the 25 MB file upload limit in the app
- CORS is handled at the nginx level for this location
- SSL is managed by Certbot and added automatically to the server block

After any change to the nginx config:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

---

## Deploying Updates

Run these steps each time new code is merged and needs to be deployed.

```bash
cd /var/www/template-b-backend

# 1. Pull latest code
git pull origin main

# 2. Install new dependencies (only needed if package.json changed)
npm install --omit=dev

# 3. Restart the application
pm2 restart API

# 4. Verify the process is running
pm2 status
```

To confirm the new code is live:

```bash
curl https://<your-domain>/api/
pm2 logs API --lines 20
```

---

## Common Operations

### PM2 process management

| Task | Command |
|------|---------|
| Check process status | `pm2 status` |
| View live logs | `pm2 logs API` |
| View last N log lines | `pm2 logs API --lines 50` |
| Restart the app | `pm2 restart API` |
| Stop the app | `pm2 stop API` |
| Start the app | `pm2 start API` |
| Reload without downtime | `pm2 reload API` |
| Clear logs | `pm2 flush API` |

### nginx

| Task | Command |
|------|---------|
| Test nginx config | `sudo nginx -t` |
| Reload nginx (no downtime) | `sudo systemctl reload nginx` |
| Restart nginx | `sudo systemctl restart nginx` |
| View nginx error log | `sudo tail -f /var/log/nginx/error.log` |
| View nginx access log | `sudo tail -f /var/log/nginx/access.log` |

### SSL certificate

| Task | Command |
|------|---------|
| Check certificate expiry | `sudo certbot certificates` |
| Manual renewal | `sudo certbot renew` |
| Test auto-renewal | `sudo certbot renew --dry-run` |

---

## Troubleshooting

### 502 Bad Gateway

nginx is running but the Node app is not.

```bash
pm2 status          # check if "API" process is online
pm2 logs API        # check for startup errors
pm2 restart API     # restart the process
```

### App crashes on startup

Usually a missing or misconfigured `.env` value.

```bash
pm2 logs API --lines 50   # look for the error message
nano .env                  # verify all required variables are set
pm2 restart API
```

### Port already in use

Another process is occupying port 8002.

```bash
sudo lsof -i :8002          # identify what is using the port
pm2 list                    # check if a stale PM2 process exists
pm2 delete API              # remove stale process if needed
npm run deploy              # start fresh
```

### nginx config error after edit

```bash
sudo nginx -t               # shows the syntax error and line number
# fix the error in /etc/nginx/sites-available/template-b
sudo nginx -t && sudo systemctl reload nginx
```

### SSL certificate expired

Certbot auto-renewal runs via a systemd timer. If it fails:

```bash
sudo certbot renew          # force manual renewal
sudo systemctl reload nginx # reload nginx to pick up new cert
```

### App running but returning unexpected errors

```bash
pm2 logs API --lines 100    # check application logs
# For production errors, check the Sentry dashboard (SENTRY_DSN in .env)
```
