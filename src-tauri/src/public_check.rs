//! MP-ADR-018 Amendment 3 (MP-WP40): is the public address really reachable?
//!
//! The local resolver can answer a `*.ts.net` name with the private Tailscale
//! address, so the name is resolved through a public resolver and the request
//! is sent to the public front door it names. Only OAuth metadata, which is
//! public, is fetched.
use crate::https;
use std::net::{IpAddr, Ipv4Addr};
use std::time::{Duration, Instant};

const RESOLVER: &str = "dns.google";
const METADATA_PATH: &str = "/.well-known/oauth-protected-resource/mcp";
const MAX_BODY: usize = 64 * 1024;
const TIMEOUT_MS: i32 = 10_000;
/// A new Funnel name can stay silent for the first minutes.
const PREPARING_FOR: Duration = Duration::from_secs(180);

fn fetch(host: &str, path: &str, connect_to: Option<IpAddr>) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    let status = https::get(
        &https::Request {
            host,
            path,
            connect_to,
            timeout_ms: TIMEOUT_MS,
        },
        &mut |part| {
            body.extend_from_slice(part);
            body.len() <= MAX_BODY
        },
    )?;
    (status == 200).then_some(body)
}

fn public(address: Ipv4Addr) -> bool {
    let [first, second, ..] = address.octets();
    !(address.is_private()
        || address.is_loopback()
        || address.is_link_local()
        || address.is_unspecified()
        || address.is_broadcast()
        // 100.64.0.0/10: carrier-grade NAT, which Tailscale uses.
        || (first == 100 && (64..128).contains(&second)))
}

fn public_addresses(answer: &[u8]) -> Vec<IpAddr> {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(answer) else {
        return Vec::new();
    };
    value["Answer"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|record| record["type"] == 1)
        .filter_map(|record| record["data"].as_str()?.parse::<Ipv4Addr>().ok())
        .filter(|address| public(*address))
        .take(4)
        .map(IpAddr::V4)
        .collect()
}

fn names_this_resource(body: &[u8], host: &str) -> bool {
    serde_json::from_slice::<serde_json::Value>(body)
        .is_ok_and(|value| value["resource"] == format!("https://{host}/mcp").as_str())
}

/// `host` is a validated `*.ts.net` name. Blocking.
pub(crate) fn probe(host: &str) -> bool {
    let Some(answer) = fetch(RESOLVER, &format!("/resolve?name={host}&type=A"), None) else {
        return false;
    };
    public_addresses(&answer).into_iter().any(|address| {
        fetch(host, METADATA_PATH, Some(address))
            .is_some_and(|body| names_this_resource(&body, host))
    })
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Reach {
    #[default]
    Preparing,
    Passed,
    /// Still not answering after the preparing window; checks go on.
    Unreachable,
}

/// Turns single attempts into what the owner is told.
#[derive(Default)]
pub(crate) struct Attempts {
    since: Option<Instant>,
}

impl Attempts {
    pub(crate) fn record(&mut self, passed: bool, now: Instant) -> Reach {
        if passed {
            self.since = None;
            return Reach::Passed;
        }
        let since = *self.since.get_or_insert(now);
        if now.duration_since(since) < PREPARING_FOR {
            Reach::Preparing
        } else {
            Reach::Unreachable
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_front_doors_are_tried() {
        let answer = br#"{"Status":0,"Answer":[
            {"type":5,"data":"name.example."},
            {"type":1,"data":"100.101.102.103"},
            {"type":1,"data":"192.168.1.5"},
            {"type":1,"data":"127.0.0.1"},
            {"type":1,"data":"203.0.113.7"}]}"#;
        assert_eq!(
            public_addresses(answer),
            ["203.0.113.7".parse::<IpAddr>().unwrap()]
        );
        assert!(public_addresses(b"<html>").is_empty());
    }

    #[test]
    fn another_servers_answer_does_not_count() {
        let host = "abadika.tail0000.ts.net";
        assert!(names_this_resource(
            br#"{"resource":"https://abadika.tail0000.ts.net/mcp"}"#,
            host
        ));
        assert!(!names_this_resource(
            br#"{"resource":"https://other.tail0000.ts.net/mcp"}"#,
            host
        ));
        assert!(!names_this_resource(b"ok", host));
    }

    #[test]
    fn preparing_for_three_minutes_then_unreachable() {
        let start = Instant::now();
        let mut attempts = Attempts::default();
        assert_eq!(attempts.record(false, start), Reach::Preparing);
        let later = start + Duration::from_secs(179);
        assert_eq!(attempts.record(false, later), Reach::Preparing);
        let later = start + Duration::from_secs(180);
        assert_eq!(attempts.record(false, later), Reach::Unreachable);
        assert_eq!(attempts.record(true, later), Reach::Passed);
        assert_eq!(attempts.record(false, later), Reach::Preparing);
    }
}
