# MP-ADR-018 Amendment 3: web access without installing Tailscale

**Status: DRAFT, NOT ACCEPTED, NOT ADOPTED.** Written 2027-01-01 by the WP39 implementor (Claude Sonnet
5.6). Under the planner-class rule in `AGENTS.md` it stays a draft until a planner-class model adopts it,
and it decides nothing until the owner chooses. Work package: `MP-WP39`. Lock: `remote-gateway`. It changes
no code. Independent review is required.

## Problem

MP-ADR-018 D1 allows only the installed Tailscale app, and "tunnel providers other than Tailscale Funnel"
are a non-goal. That needs an install, an account and three admin-console settings, and on the owner's
computer it could not reach Tailscale while Cloudflare WARP was connected.

Facts and test plan: [MP-WP39-probe.md](../qualification/MP-WP39-probe.md).

## Decision 1: which option (open until the probe has run)

Rules proposed for any option, so the probe is judged the same way:

1. TLS ends on the owner's computer, and no outside party holds the key for the public address. An option
   that fails this is acceptable only if the owner accepts, in plain words, that the operator of that
   service can read or fake what Claude and Gemini exchange with Abadika.
2. The address stays the same after a restart, otherwise every web app must be set up again each time.
3. It works with WARP on, or Abadika says so before setup.

From documentation alone: the quick tunnel fails rules 1 and 2 (TLS ends at Cloudflare). ngrok fails rule 1
in its default setup (TLS ends at ngrok). Portal fails rule 1 against a dishonest relay. Option A meets 1 and
2, and rule 3 is in doubt. No recommendation yet.

Whatever is chosen, these parts of MP-ADR-018 stay: off by default, consent, local sign-in approval, closed
registration, the private list, read-only cloud tier, closed on lock, and the D3 redirect list. A bundled
helper needs a pinned hash and the packaging and licence checks. Option D also amends MAIN-PLAN decision 7
(zero-cost remote path).

## Decision 2: do web apps stay signed in after a lock?

Today (T11) every lock revokes all gateway tokens, so each app signs in again, which works against use
from a phone.

| Choice | Effect |
| --- | --- |
| Keep T11 | Nothing valid exists after a lock. The user signs in again every time. |
| Keep the sign-in, serve nothing while locked | The public endpoint still closes on lock. The refresh token (hashed, in the encrypted state) survives, so the app resumes after the next unlock and consent. A token stolen earlier works again after unlock, until the owner revokes the client. |

Proposed: the second, with a fixed maximum age and the existing revoke. It is a change to T11 and needs the
owner's explicit yes. It is independent of Decision 1, except that it is pointless with an address that
changes.

## Owner request (2027-01-01): keep Tailscale and exclude it from WARP with one button

If excluding Tailscale from WARP works, Abadika offers a button that does it for a WARP user in one click.
For WP40; no product code here. Proposed shape, to be settled by the planner:

- Abadika detects WARP itself (`warp-cli status`) instead of asking the user which VPN they use.
- The button says in plain words that Tailscale traffic will leave outside WARP, runs only after that
  click, and has an undo that removes only the entries Abadika added.
- A fixed, validated `warp-cli` path and fixed arguments, as for the Tailscale CLI (T14). No shell.
- `warp-cli` marks split-tunnel commands "Consumer only". A WARP managed by an organisation is shown as
  not changeable.
- **Fixed relay addresses are brittle.** The probe excluded four Singapore relay nodes by IP. Tailscale says
  relays are added and changed often, names them `derpN-all.tailscale.com`, and recommends domain rules over
  IP addresses. A button must not ship a hard-coded address list, and other regions need the same exclusion.
- `warp-cli tunnel host add` exists ("Consumer only", read from `warp-cli --help` on the owner's computer).
  Host entries for the control and relay names are the next thing to test. Cloudflare documents domain
  exclusions for its Zero Trust client and recommends IP addresses where possible.
- Not yet known: whether host entries are enough, whether administrator rights are needed (no page read says),
  and whether a real Funnel connection works with them.
