//! MP-ADR-018 Amendment 3: on an encrypted profile a web sign-in survives Lock,
//! for 7 days unused and 30 days from approval. Synthetic clients, a manual
//! clock, no sockets.
#![cfg(feature = "vault-mcp")]
use abadika_integration::oauth::{
    pkce_s256, AuthorizeRequest, ClientClass, ClientMode, ConsentOutcome, GatewayHost, Limits,
    ManualClock, OAuthCore, RegisteredClient, TokenError, TokenRequest, TokenResponse,
    SIGN_IN_IDLE_MS, SIGN_IN_MAX_MS,
};
use abadika_security::SecurityGate;
use abadika_state::StateStore;
use std::sync::Arc;
use zeroize::Zeroizing;

const HOST: &str = "machine.example-tailnet.ts.net";
const CLAUDE_CB: &str = "https://claude.ai/api/mcp/auth_callback";
const GEMINI_CB: &str =
    "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-example1";
const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const PIN: &[u8] = b"synthetic-wp40-sign-in";
const KEY: [u8; 32] = [0x45; 32];
const DAY: u64 = 24 * 3_600_000;

struct Harness {
    dir: tempfile::TempDir,
    security: SecurityGate,
    clock: Arc<ManualClock>,
    core: OAuthCore,
}

impl Harness {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let security = SecurityGate::open(dir.path().join("security.json")).unwrap();
        security.initialize(PIN).unwrap();
        let clock = Arc::new(ManualClock::default());
        clock.advance(DAY);
        let core = OAuthCore::new(
            GatewayHost::parse(HOST).unwrap(),
            clock.clone(),
            Limits::default(),
        );
        Self {
            dir,
            security,
            clock,
            core,
        }
    }

    /// The owner authority of the current unlock, as the app opens it.
    fn state(&self) -> StateStore {
        StateStore::open_encrypted(
            self.dir.path().join("state.sqlite3"),
            KEY,
            &self.security,
            self.security.require_unlocked().unwrap(),
        )
        .unwrap()
    }

    fn lock_and_unlock(&self) {
        self.security.lock();
        self.core.revoke_all();
        self.security.unlock(PIN).unwrap();
    }

    fn register(&self, class: ClientClass) -> RegisteredClient {
        self.core
            .register_client(
                &self.state(),
                &self.security,
                "Synthetic client",
                class,
                ClientMode::Confidential,
            )
            .unwrap()
    }

    fn connect(&self, client: &RegisteredClient, redirect: &str) -> TokenResponse {
        let state = self.state();
        let request = AuthorizeRequest {
            response_type: Some("code".into()),
            client_id: Some(client.client_id().into()),
            redirect_uri: Some(redirect.into()),
            code_challenge: pkce_s256(VERIFIER),
            code_challenge_method: Some("S256".into()),
            state: None,
            scope: None,
            resource: None,
        };
        let handle = self
            .core
            .authorize(&state, &self.security, &request)
            .unwrap();
        self.core
            .approve(&state, &self.security, &handle.id)
            .unwrap();
        let ConsentOutcome::Redirect(url) = handle.outcome.borrow().clone() else {
            panic!("approval must redirect");
        };
        let code = url
            .split("code=")
            .nth(1)
            .unwrap()
            .split('&')
            .next()
            .unwrap();
        let mut token = auth_for(client);
        token.grant_type = Some("authorization_code".into());
        token.code = Some(Zeroizing::new(code.into()));
        token.code_verifier = Some(Zeroizing::new(VERIFIER.into()));
        token.redirect_uri = Some(redirect.into());
        self.core.token(&state, &self.security, &token).unwrap()
    }

    fn refresh(&self, client: &RegisteredClient, token: &str) -> Result<TokenResponse, TokenError> {
        let mut request = auth_for(client);
        request.grant_type = Some("refresh_token".into());
        request.refresh_token = Some(Zeroizing::new(token.into()));
        self.core.token(&self.state(), &self.security, &request)
    }

    fn valid(&self, access: &str) -> bool {
        self.core
            .validate_access_token(&self.security, access)
            .is_some()
    }

    fn kept_rows(&self) -> usize {
        self.state().forget_remote_sign_ins().unwrap()
    }
}

fn auth_for(client: &RegisteredClient) -> TokenRequest {
    TokenRequest {
        grant_type: None,
        code: None,
        redirect_uri: None,
        code_verifier: None,
        refresh_token: None,
        resource: None,
        client_id: Some(client.client_id().into()),
        client_secret: client.client_secret().map(|s| Zeroizing::new(s.into())),
        basic: None,
    }
}

#[test]
fn a_sign_in_survives_lock_and_access_tokens_do_not() {
    let h = Harness::new();
    let claude = h.register(ClientClass::Claude);
    let first = h.connect(&claude, CLAUDE_CB);
    assert!(h.valid(first.access_token()));

    h.security.lock();
    h.core.revoke_all();
    h.security.unlock(PIN).unwrap();
    assert!(!h.valid(first.access_token()));

    let second = h.refresh(&claude, first.refresh_token()).unwrap();
    assert!(h.valid(second.access_token()));
    assert_ne!(second.refresh_token(), first.refresh_token());
}

#[test]
fn a_refresh_while_locked_is_refused() {
    let h = Harness::new();
    let claude = h.register(ClientClass::Claude);
    let first = h.connect(&claude, CLAUDE_CB);
    let state = h.state();
    h.security.lock();
    let mut request = auth_for(&claude);
    request.grant_type = Some("refresh_token".into());
    request.refresh_token = Some(Zeroizing::new(first.refresh_token().into()));
    assert!(matches!(
        h.core.token(&state, &h.security, &request),
        Err(TokenError::Locked)
    ));
}

#[test]
fn reusing_a_rotated_token_after_a_lock_ends_the_family() {
    let h = Harness::new();
    let claude = h.register(ClientClass::Claude);
    let other = h.register(ClientClass::Claude);
    let first = h.connect(&claude, CLAUDE_CB);
    let bystander = h.connect(&other, CLAUDE_CB);
    let second = h.refresh(&claude, first.refresh_token()).unwrap();
    h.lock_and_unlock();
    assert!(matches!(
        h.refresh(&claude, first.refresh_token()),
        Err(TokenError::InvalidGrant)
    ));
    assert!(matches!(
        h.refresh(&claude, second.refresh_token()),
        Err(TokenError::InvalidGrant)
    ));
    h.refresh(&other, bystander.refresh_token()).unwrap();
}

#[test]
fn seven_unused_days_end_a_sign_in() {
    let h = Harness::new();
    let gemini = h.register(ClientClass::GeminiApp);
    let first = h.connect(&gemini, GEMINI_CB);
    h.clock.advance(SIGN_IN_IDLE_MS - 1);
    // A confidential Gemini client keeps its token; use extends it.
    let kept = h.refresh(&gemini, first.refresh_token()).unwrap();
    assert_eq!(kept.refresh_token(), first.refresh_token());
    h.clock.advance(SIGN_IN_IDLE_MS);
    assert!(matches!(
        h.refresh(&gemini, first.refresh_token()),
        Err(TokenError::InvalidGrant)
    ));
}

#[test]
fn thirty_days_after_approval_end_a_sign_in_however_often_it_is_used() {
    let h = Harness::new();
    let claude = h.register(ClientClass::Claude);
    let mut token = h.connect(&claude, CLAUDE_CB).refresh_token().to_owned();
    let mut passed = 0;
    while passed + 6 * DAY < SIGN_IN_MAX_MS {
        h.clock.advance(6 * DAY);
        passed += 6 * DAY;
        token = h
            .refresh(&claude, &token)
            .unwrap()
            .refresh_token()
            .to_owned();
    }
    h.clock.advance(SIGN_IN_MAX_MS - passed);
    assert!(matches!(
        h.refresh(&claude, &token),
        Err(TokenError::InvalidGrant)
    ));
}

#[test]
fn revoking_an_app_and_signing_out_all_delete_the_kept_rows() {
    let h = Harness::new();
    let claude = h.register(ClientClass::Claude);
    let other = h.register(ClientClass::Claude);
    h.connect(&claude, CLAUDE_CB);
    let stays = h.connect(&other, CLAUDE_CB);
    h.core
        .revoke_client(&h.state(), &h.security, &claude.record.id)
        .unwrap();
    h.refresh(&other, stays.refresh_token()).unwrap();
    // The other app's live token and its spent one; nothing of the revoked app.
    assert_eq!(h.kept_rows(), 2);
    assert!(matches!(
        h.refresh(&other, stays.refresh_token()),
        Err(TokenError::InvalidGrant)
    ));
}

#[test]
fn only_hashes_of_tokens_are_written() {
    let h = Harness::new();
    let claude = h.register(ClientClass::Claude);
    let first = h.connect(&claude, CLAUDE_CB);
    let hash = {
        use sha2::{Digest, Sha256};
        Sha256::digest(first.refresh_token().as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    let row = h
        .state()
        .remote_refresh(&hash)
        .unwrap()
        .expect("the row is keyed by the token's SHA-256");
    let written = format!("{row:?}");
    assert!(!written.contains(first.refresh_token()));
    assert!(!written.contains(claude.client_secret().unwrap()));
}
