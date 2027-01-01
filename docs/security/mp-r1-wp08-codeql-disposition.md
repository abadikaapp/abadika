# MP-R1-WP08: CodeQL `rust/weak-sensitive-data-hashing` disposition record

Stack: `MP-R1-WP08` step 2 (PRs #246 to #250 and the review-fix PR stacked on #250). Lock: `remote-gateway`.
Independent review: [#246 comment 7432933704](https://github.com/KaisAbiyyi/mind-place/pull/246#issuecomment-7432933704) (head `58524ad5b6c2a5580e73fed97137363081c16cbc`) and the stack summary [#250 comment 7432934282](https://github.com/KaisAbiyyi/mind-place/pull/250#issuecomment-7432934282).

This file records the reviewer's recommendation, the implementer's triage and the owner's decision (see Status). It changes no CI policy: `scripts/supply-chain/sarif.mjs` keeps "all security-extended findings block; no automatic suppression". No query was suppressed, no path excluded and no variable renamed to hide a result.
## Findings

| Location | What is hashed | Source of the value |
| --- | --- | --- |
| `crates/integration-core/src/oauth/mod.rs` (`sha256_hex`) | Authorization codes, access tokens and refresh tokens, used as in-memory map keys for the current unlock epoch. | Prefix + 32 bytes from `getrandom` (256 bits). |
| `crates/integration-core/src/clients.rs` (`credential_hash`) | Local `mpc_v1_` credentials. The line is unchanged from the base; CodeQL now reaches it through a new data flow. | Prefix + 256 random bits. |

No human-chosen password, PIN or passphrase is hashed with plain SHA-256 anywhere in this stack. Cloud client secrets (`mpg_cs_v1_` + 256 random bits) use domain-separated SHA-256 in `oauth/registry.rs` under the same reasoning (not flagged).

## Reviewer recommendation

**ACCEPT as a false positive** for "password needs a slow KDF". The values are uniformly random 256-bit tokens, not low-entropy passwords. Guessing one from its SHA-256 costs about 2^256 work. A password KDF (Argon2, bcrypt) on the `/mcp` bearer path would add a CPU cost per request (a denial-of-service lever) and put the T6 deadline at risk. If more defence in depth is wanted for the in-memory map keys, the reviewer suggests keyed HMAC-SHA-256 with a random per-session key.

## Implementer position

Agrees with the recommendation. The HMAC alternative is not implemented; the owner did not request it.

## Status

| Item | Status |
| --- | --- |
| Independent reviewer recommendation | Recorded (ACCEPT as false positive) |
| Owner decision | **ACCEPTED as a false positive** (owner, in the agent session, 2026-12-05). The HMAC alternative is not requested. |
| CI policy change | None |
| `CodeQL rust` check | Still red: `sarif.mjs` blocks every security-extended result, and this record does not suppress anything. Whether to dismiss the two alerts in GitHub code scanning, or to adjust the policy, is a separate owner action that the agent does not take. |

## Re-triage, 2027-01-01 (`dev` at `e7a66002`)

The same rule still fails `CodeQL rust` on PRs 333, 334 and 335, including PR 335, which changes one document. SARIF
classification: `UNCHANGED_SOURCE_REQUIRES_TRIAGE` for both.

| Finding now | Input that reaches the hash | Verdict |
| --- | --- | --- |
| `crates/integration-core/src/clients.rs:164` (`credential_hash`) | `mpc_v1_` + 64 hex digits. Any other shape is refused before hashing. Callers: issue of a client credential, authorization of a presented one, and `curation_write.rs` | False positive |
| `crates/integration-core/src/oauth/mod.rs:185` (`random_token_hash`, which replaced `sha256_hex` above) | Issued prefix + 64 hex digits: authorization codes, consent tickets, access and refresh tokens. Any other shape returns `None` before hashing | False positive |

- Since the decision above, `dcb8850a` (WP09.8) added the shape check and two tests that prove the hashed values are
  exactly the random generator's output. Both tests pass on 2027-01-01
  (`cargo test -p abadika-integration --lib hashed_`).
- A value the owner chose cannot reach either hash, so a slow password hash would add cost and no protection. No code
  change is proposed.
- This is implementor triage. It needs an independent read-only review (`remote-gateway`), and it does not extend the
  owner's decision of 2026-12-05 by itself.
- The check **stays red**. The workflow keeps SARIF as artifacts and does not upload alerts, so there is no alert to
  dismiss in GitHub, and `scripts/supply-chain/sarif.mjs` blocks every result. Turning it green needs an owner decision
  on the policy, for example letting it accept findings recorded here, matched by rule, file and file hash. That change
  is not made here.
