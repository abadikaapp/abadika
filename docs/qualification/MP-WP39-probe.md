# MP-WP39: web access without installing Tailscale, probe

Invented data only. Status 2027-01-01: option C run with WARP on and off; a real Funnel run through the installed
Tailscale app **fails with WARP on**; the owner chose option A (`tsnet`), whose prototype is `NOT_RUN`. Lock:
`remote-gateway`.
The choice is written up in [amendment 3 (draft)](../security/mp-adr-018-amendment-3-web-access-options.md).

## 0. Owner decisions, 2027-01-01

- Rule 1 stays: TLS ends on the owner's computer. **ngrok (B), Cloudflare quick or named tunnel (C) and Portal are
  rejected** because a third party ends TLS or holds the key. No further runs for them.
- **Option A, `tsnet` inside Abadika**, is chosen. People who already use the Tailscale app keep that path.
- WARP is handled by telling the user to turn it off, with a detector and warnings (see the amendment). The
  one-click exclusion button is dropped.

## 1. Baseline seen on the owner's computer (2027-01-01, read-only commands)

`warp-cli status` said **Connected**. `tailscale status` said **logged out**, with this last error: the
connection to `controlplane.tailscale.com:443` over IPv6 failed with *"an attempt was made to access a
socket in a way forbidden by its access permissions"*.

- This fits the owner's report: the current remote access cannot start in this state.
- It does not prove WARP is the cause. The same command with WARP off is step 1 of the probe.
- Inference, not tested: that error usually means a local firewall rule blocks the socket. Tailscale built
  into Abadika would open ordinary sockets too, so option A may fail the same way.

## 2. What the documentation says (read 2027-01-01)

| | A. Tailscale built in (`tsnet`) | B. ngrok | C. Cloudflare quick tunnel | Portal 2.9.0 | D. Own relay |
| --- | --- | --- | --- | --- | --- |
| Account | Tailscale, with HTTPS and the `funnel` attribute | ngrok, paste a token | none | none (local key file) | none for the user |
| Address | stable `*.ts.net` | one assigned dev domain, stable | **new on every start** | stable only with `--name`, first come first served | ours |
| TLS ends | on this computer | at ngrok's cloud service | at Cloudflare's edge | on this computer | our design |
| Who could read or fake traffic | Funnel relays cannot decrypt | ngrok | Cloudflare | **the relay holds the certificate key and can impersonate the address** | us |
| Limits | bandwidth limit, no number given; Funnel is beta | 1 GB and 20,000 requests a month; warning page for browser visits | 200 requests at once, no SSE, no uptime promise, "testing and development" | no public figure for relays | server cost and abuse handling |
| Licence | BSD-3-Clause | proprietary service | `cloudflared` is Apache-2.0 | MIT | ours |
| Added download | Go helper, size not measured | agent, size not measured | `cloudflared` 55 MB installed here | `portal-windows-amd64.exe` 34 MB, with `checksums.txt` | none |

Sources: [Funnel](https://tailscale.com/kb/1223/funnel), [tsnet](https://pkg.go.dev/tailscale.com/tsnet),
[ngrok free limits](https://ngrok.com/docs/pricing-limits/free-plan-limits),
[quick tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/),
[Portal](https://github.com/gosuda/portal-tunnel),
[Portal security model](https://gosuda.github.io/portal-tunnel/security-model),
[ngrok TLS termination](https://ngrok.com/docs/universal-gateway/tls-termination/),
[Cloudflare edge certificates](https://developers.cloudflare.com/ssl/concepts/), the two licence files, and
[Tailscale firewall ports](https://tailscale.com/kb/1082/firewall-ports).

Cloudflare ends public TLS at its edge: its certificate page says the edge certificate is the one presented to
visitors, and the tunnel forwards plain HTTP to `127.0.0.1`. The quick tunnel page itself does not repeat this. ngrok can also be set up to end TLS on this computer;
that setup was not looked at.

**Option D, assumptions only, not priced:** one always-on server and a domain, paid by us; cost grows with
traffic and users; we would have to handle abuse (others relaying their own traffic), updates and outages. It
needs an owner decision because MAIN-PLAN decision 7 asks for a zero-cost remote path.

Two things that change the picture:

- **Portal.** A dishonest relay can serve the public address itself. It could then receive the tokens that
  Claude or Gemini send. And an address claimed with `--name` may be taken by someone else while this
  computer is off.
- **ngrok.** The sign-in page (`/authorize`) is a browser visit, so the user would see ngrok's warning page
  first.

## 3. The test server

`scripts/tunnel-probe/server.mjs` is a throwaway MCP server with one read tool and a sign-in that approves
itself, because the Gemini app needs a sign-in and the write probe has none. It accepts only the Claude and
Gemini redirect addresses of MP-ADR-018 D3, listens on `127.0.0.1`, stops after 2 hours, and logs method,
path, status and user agent. `test/tunnel-probe.test.mjs` covers the sign-in on the local port.

## 4. Steps

Each program run or download needs the owner's OK first. Nothing is installed as a service.

| # | Step | Needs |
| --- | --- | --- |
| 1 | `tailscale status` with WARP off, then on | owner toggles WARP |
| 2 | Cloudflare quick tunnel (already installed) | OK to run |
| 3 | Portal: download `portal-windows-amd64.exe`, check its SHA-256 | OK to download and run |
| 4 | ngrok | OK to download; owner makes the account |
| 5 | `tsnet` helper | OK to download Go; owner signs in |
| 6 | D | no run: cost estimate only |

For each of steps 2 to 5, WARP off and on: connect from Claude web and the Gemini app, call the tool, stop
and start the tunnel and server (same client secret), call again.

## 5. Results

`PASS`, `FAIL`, `PROVIDER_BLOCKED` or `NOT_RUN`.

| Check | A | B | C | Portal | D (no run) |
| --- | --- | --- | --- | --- | --- |
| Setup steps and accounts | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Starts with WARP off / on | NOT_RUN | NOT_RUN | PASS / PASS | NOT_RUN | NOT_RUN |
| Claude connects, WARP off / on | NOT_RUN | NOT_RUN | PASS / PASS | NOT_RUN | NOT_RUN |
| Gemini connects, WARP off / on | NOT_RUN | NOT_RUN | PASS / PASS | NOT_RUN | NOT_RUN |
| Same address after restart; app reconnects | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Download size, memory while running | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |
| Owner verdict (2027-01-01) | chosen | rejected, Rule 1 | rejected, Rule 1 | rejected, Rule 1 | not pursued |

B and Portal were not run and will not be: **rejected by the owner (Rule 1)**. C passed its run and is rejected for
the same reason.

### WARP detection on Windows (option A guard)

Measured on the owner's computer with WARP **disconnected**, single process, no administrator rights:

| Method | Result | Time |
| --- | --- | --- |
| List network interfaces (.NET, the same data as `GetAdaptersAddresses`) and look for `CloudflareWARP` | no such interface while disconnected | 15 to 26 ms |
| `warp-cli status` at its install path, no shell | says `Disconnected` | 27 ms |
| State of the `CloudflareWARP` service | `Running` while disconnected, so **useless** as a signal | |

The interface name and state while WARP is **connected**, its modes (DNS only, proxy), and organisation-managed
installs are `NOT_RUN`.

Run C, 2027-01-01, `cloudflared` 2026.10.0, `warp-cli` Connected: the server log shows `/authorize` 302,
`/token` 200 and `/mcp` 200 from both Claude and Gemini. Setup: no account and one command; the user types the
address, client ID and secret into each app. The test server stopped twice without a message while it ran in a
terminal tab (cause not found), which gave the apps a 502.

With WARP then switched off (owner), both apps answered again through the same address, and `tailscale status`
on this computer showed the tailnet again. So the Tailscale failure in section 1 goes away without WARP. WARP's
default exclude list already holds `100.64.0.0/10`; it does not hold Tailscale's control or relay servers.
Excluding those is **not yet tested**.

Later the same day, WARP on with `192.200.0.0/24` and `2606:b740:49::/48` excluded: `tailscale status` was
connected and the control server answered, but the Singapore relay (DERP) was blocked with the same socket
error. `tailscale debug derp-map` listed 27 regions and 93 relay nodes. **Tailscale Funnel with WARP is not
proven**; excluding relay addresses is the next test.

Then the four Singapore relay nodes (IPv4 and IPv6) were excluded too: with WARP on, `tailscale debug derp sin`
connected to all four, `netcheck` reported UDP and IPv4, and `tailscale status` had no health warning. A real
Funnel connection through Abadika with these exclusions is **NOT_RUN**. Other regions are not excluded.

### Real Funnel through Abadika 1.0.0, 2027-01-01: **FAIL with WARP on**

Test data folder; the same control and Singapore relay exclusions; `tailscale status` without a health warning.

- WARP on: the public address answered with 200 at about 17:33 on all ingress addresses. Claude web then could
  not add the connector ("No response from this URL"), and from 17:37 to 17:41 every request from this computer
  timed out. TCP to the Funnel ingress connected; the TLS hello got no answer; no ingress entry was seen in the
  Tailscale daemon log during one attempt.
- WARP off, same running app and Funnel: all four IPv4 ingress addresses answered 200, and the owner reports
  that it connects.
- So excluding control and relay addresses is **not enough**, and a passing `tailscale status` does not show
  that Funnel works. The cause inside WARP is not known. Host-name exclusions are `NOT_RUN`.
- The one-click exclusion button must not be built on this evidence.

WARP changes only this computer's outgoing path; Claude and Gemini reach the tunnel from their own servers.

## 6. `tsnet` prototype, 2027-01-01

Throwaway program in `scripts/tunnel-probe/tsnet/`: `tsnet` v1.106.8, Go 1.27.5 (zip from go.dev, SHA-256
checked), Funnel on 443 in front of the invented-data test server. Run on the owner's computer, which also has the
Tailscale app; it joined the same tailnet as a second device.

| Check | Result |
| --- | --- |
| Windows x64 size (`-trimpath -s -w`) | 23.0 MB; 8.9 MB gzip; 6.7 MB xz |
| Memory while serving a few requests | private 66 to 77 MB, working set 43 to 85 MB (`Get-Process`) |
| Licences, 36 modules built in | 19 BSD-3-Clause, 9 MIT, 4 Apache-2.0, 2 mixed (Apache/BSD/MIT), 1 BSD-2-Clause, 1 ISC; none copyleft, by reading licence files |
| Sign-in | one browser link; signed in 56 s after start, the time the owner took |
| Funnel approval link | **NOT_TESTED**: this tailnet already allows Funnel, so nothing was asked |
| Restart | same `*.ts.net` address, no new sign-in, up in 1.8 s |
| WARP disconnected | PASS: all four public entrances 200 (two were silent in the first minute) |
| WARP **DNS only** (`doh`) | PASS: 200 on all four entrances, four rounds over five minutes |
| WARP **Traffic and DNS** (`warp+doh`) | **NOT_RUN**, closed by the owner on 2027-01-01: WARP stayed at "Initializing tunnel interface" and did not connect. The design assumes it fails, as the Tailscale app does |
| Claude or Gemini through this address | NOT_RUN |

Also seen:

- Just after a start or restart some public entrances do not answer yet. A self-test must retry for a few minutes
  before it reports failure.
- Scanners from the internet hit the address within minutes (TLS handshake errors in the log).
- The node key sits in `tailscaled.state` in the state folder, as the amendment's open point 1 says.
- For the guard: `warp-cli status` says `Connected` in DNS-only mode too, and that mode did not break Funnel. The
  detector should read the mode, and warn only for modes that carry traffic.
