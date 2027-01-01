# MP-ADR-018 Amendment 3: web access without installing Tailscale

**Status: DRAFT. Owner decisions taken on 2027-01-01; NOT ADOPTED.** Written by the WP39 implementor (Claude
Sonnet 5.6). Under the planner-class rule in `AGENTS.md` it stays a draft until a planner-class model adopts it,
and it needs independent review (lock `remote-gateway`). It changes no code. Work package: `MP-WP39`; build:
`MP-WP40`.

## Problem

MP-ADR-018 D1 allows only the installed Tailscale app. That needs an install, an account and three admin-console
settings, and it fails while Cloudflare WARP is connected. Facts and measurements:
[MP-WP39-probe.md](../qualification/MP-WP39-probe.md).

## Owner decisions (2027-01-01)

### A1. Tunnel: `tsnet` inside Abadika (amends D1)

- Rule 1 stays: TLS ends on the owner's computer and no outside party holds the key for the public address.
  ngrok, Cloudflare tunnels and Portal are rejected.
- Abadika offers Funnel through a helper built on `tsnet`. The existing path through the installed Tailscale app
  stays for people who use it. The two paths are two Tailscale machines with **different addresses**, so switching
  path means setting up each web app again; Abadika says so before the switch.
- Local connections (`127.0.0.1:43731`) are not affected by anything here.

### A2. WARP: warn, do not work around

The owner accepts that the user turns WARP off. Required in the app:

- Detect WARP without a shell and without administrator rights.
- Probe result: WARP in DNS-only mode did not break `tsnet` Funnel. **Proposed for the planner:** warn only when
  the mode carries traffic, and offer DNS-only as a way out beside turning WARP off.
- While Web access is on and WARP is connected: one Windows notification when that state begins, also when the
  window is in the tray, not repeated while it lasts.
- A warning banner that the user cannot close. It goes only when WARP is off **and** the public address passes a
  self-test.
- No button that changes WARP. Excluding addresses did not work (probe, real Funnel test).

A passing `tailscale status` did not mean Funnel worked. The self-test therefore goes through the public entrance:
resolve the name with a public resolver (the computer's own resolver answers with the private address), connect
to that entrance and fetch the metadata. This tells that resolver the host name.

### A3. Setup guided and checked step by step

WARP check, then Tailscale sign-in through the browser link, then HTTPS and Funnel through direct links, then the
self-test, then "first request from Claude or Gemini seen". Each step is verified before the next. The sign-in link
is a credential: never logged, never stored (T15). The new screens follow the UI gap protocol.

### A4. Sign-in survives Lock (amends T11, T8)

Lock still closes the public endpoint at once, serves nothing, and drops access tokens and pending codes. **Refresh
tokens survive.** After unlock and the session consent, web and phone apps renew without a new sign-in.

- Only hashes are stored, with client, class, resource, token family, used flag and expiry, so reuse detection and
  family revocation keep working across a lock.
- Stored as rows of the existing `settings` table of the encrypted state, as the private list does, so the
  `state-core` schema version does not change. If the state is not encrypted, nothing is persisted.
- Expiry, **proposed numbers for the planner**: 7 days without use, and 30 days after the owner approved the
  sign-in, whichever comes first. Today the life is 24 hours in memory.
- Revoking the client, "sign out all", a password change and a restore from backup delete the rows. A backup must
  not bring a sign-in back.
- Accepted risk: a refresh token stolen before a lock works again after the next unlock, until it expires or the
  owner revokes the client.

### A5. The helper is downloaded once, on first use (amends T14)

T14 says "no automatic download". This amendment allows exactly one, and only for this helper, started by the user
turning Web access on with a plain statement of the size and source. It is not in the installer.

- HTTPS from a release of `abadikaapp/abadika` whose version and **SHA-256 are compiled into the app**. Redirects
  stay on HTTPS; the hash is the authority.
- Download to a temporary file in an Abadika-controlled folder, verify, then move into place. Any failure deletes
  the file and leaves Web access off. Verify the hash again before each start.
- No `PATH` search, no shell. The rest of T14 applies: kill-on-close Job Object without breakaway, parent
  heartbeat, orphan sweep of Abadika's own processes only.
- Nothing secret on the command line or in the environment (T15).
- The helper is built in CI from pinned Go modules and passes the licence and supply-chain checks.

## Unchanged

Off by default, consent per session, local sign-in approval, closed registration, the private list, read-only cloud
tier, the D3 redirect list, short access tokens.

## For the planner to settle before WP40

1. **Node key.** `tsnet` keeps its state in a folder by default, which would leave the node key unprotected on
   disk. Proposed: a state store that hands the bytes to Abadika over the parent pipe, kept in encrypted state.
2. Where TLS terminates between helper and gateway: the helper must pass traffic only to the loopback gateway
   listener, with a per-start secret so that other local programs cannot pose as the helper.
3. The numbers in A4.
4. **Conditions that could reopen A1**, all unmeasured: `tsnet` may fail with WARP exactly as the app does; it may
   not offer a one-click Funnel approval; its size and memory are unknown.

## Considered and rejected

| Option | Why |
| --- | --- |
| ngrok, Cloudflare quick or named tunnel | TLS ends at the provider (Rule 1) |
| Portal | a dishonest relay can serve the address itself (Rule 1) |
| Own relay | server cost and abuse handling; MAIN-PLAN decision 7 |
| One-click WARP exclusion | real Funnel test failed with WARP on; relay addresses change |
