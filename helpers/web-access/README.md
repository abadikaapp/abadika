# Web access helper

Puts Abadika's loopback cloud gateway behind Tailscale Funnel with `tsnet`
(MP-ADR-018 Amendment 3). The desktop app downloads it on demand and runs it
only when its SHA-256 equals the one in `src-tauri/src/web_access.rs`.

Build (Go 1.27.5, any host):

    GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -buildvcs=false \
      -tags ts_omit_logtail -ldflags="-s -w -buildid=" -o abadika-web-access.exe .

After any change: put the new hash and size in `web_access.rs`, raise the
`web-access-vN` tag in `HELPER_PATH`, and run `python3 scripts/web-access-notices.py`.

Publishing (owner): create the release `web-access-vN` with
`abadika-web-access.exe` and `THIRD-PARTY-NOTICES.txt`. Until it exists, the
built-in connection fails with "could not download".

Before publishing, check the certificate storage once against real Funnel:
copy the built file to
`<app data>/web-access/<first 16 characters of the hash>/abadika-web-access.exe`,
start **Built in**, finish the setup, and confirm that no `.key`, `.pem` or
`tailscaled.state` file appears under `web-access/node`. Do not publish the
release until this has passed (MP-ADR-018 Amendment 3).
