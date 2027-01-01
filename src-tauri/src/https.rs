//! The one outbound HTTPS client of the desktop app (MP-ADR-018 Amendment 3):
//! a `GET` through Windows' own WinHTTP, so certificate checks and proxy
//! settings are the system's. It sends no cookie, no credential and no body.
//! WinHTTP refuses a redirect from HTTPS to HTTP by default.
//!
//! Used only for the pinned helper download and the public self-test.
use std::net::IpAddr;

pub(crate) struct Request<'a> {
    pub host: &'a str,
    /// Path with query, starting with `/`.
    pub path: &'a str,
    /// Connect to this address instead of resolving `host`. The certificate
    /// and SNI still belong to `host`.
    pub connect_to: Option<IpAddr>,
    pub timeout_ms: i32,
}

/// Calls `sink` with each part of a `200` response body; `sink` returning
/// `false` stops the transfer (too large, cancelled). Returns the status.
#[cfg(windows)]
pub(crate) fn get(request: &Request<'_>, sink: &mut dyn FnMut(&[u8]) -> bool) -> Option<u32> {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Networking::WinHttp::*;

    struct Handle(*mut c_void);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                WinHttpCloseHandle(self.0);
            }
        }
    }
    fn open(raw: *mut c_void) -> Option<Handle> {
        (!raw.is_null()).then_some(Handle(raw))
    }
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(Some(0)).collect()
    }

    let access = if request.connect_to.is_some() {
        // A proxy would resolve the name itself and ignore the address.
        WINHTTP_ACCESS_TYPE_NO_PROXY
    } else {
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY
    };
    let agent = wide("Abadika");
    let host = wide(request.host);
    let path = wide(request.path);
    let verb = wide("GET");
    unsafe {
        let session = open(WinHttpOpen(agent.as_ptr(), access, null(), null(), 0))?;
        let t = request.timeout_ms;
        if WinHttpSetTimeouts(session.0, t, t, t, t) == 0 {
            return None;
        }
        let connection = open(WinHttpConnect(session.0, host.as_ptr(), 443, 0))?;
        let call = open(WinHttpOpenRequest(
            connection.0,
            verb.as_ptr(),
            path.as_ptr(),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        let mut disable: u32 = WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
        // A pinned address is only worth something if no redirect leaves it.
        if request.connect_to.is_some() {
            disable |= WINHTTP_DISABLE_REDIRECTS;
        }
        if WinHttpSetOption(
            call.0,
            WINHTTP_OPTION_DISABLE_FEATURE,
            std::ptr::from_ref(&disable).cast(),
            4,
        ) == 0
        {
            return None;
        }
        if let Some(address) = request.connect_to {
            let address = wide(&address.to_string());
            // Length in characters, without the terminator.
            if WinHttpSetOption(
                call.0,
                WINHTTP_OPTION_RESOLUTION_HOSTNAME,
                address.as_ptr().cast(),
                u32::try_from(address.len() - 1).ok()?,
            ) == 0
            {
                return None;
            }
        }
        if WinHttpSendRequest(call.0, null(), 0, null(), 0, 0, 0) == 0
            || WinHttpReceiveResponse(call.0, null_mut()) == 0
        {
            return None;
        }
        let mut status: u32 = 0;
        let mut size: u32 = 4;
        if WinHttpQueryHeaders(
            call.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            null(),
            std::ptr::from_mut(&mut status).cast(),
            &raw mut size,
            null_mut(),
        ) == 0
        {
            return None;
        }
        if status != 200 {
            return Some(status);
        }
        let mut buffer = vec![0u8; 64 * 1024];
        loop {
            let mut read: u32 = 0;
            if WinHttpReadData(
                call.0,
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                &raw mut read,
            ) == 0
            {
                return None;
            }
            if read == 0 {
                return Some(status);
            }
            if !sink(&buffer[..read as usize]) {
                return None;
            }
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn get(request: &Request<'_>, sink: &mut dyn FnMut(&[u8]) -> bool) -> Option<u32> {
    let _ = (
        request.host,
        request.path,
        request.connect_to,
        request.timeout_ms,
        sink,
    );
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Live check of the address override, run by hand: the certificate of
    /// `github.com` must not be accepted from another site's address.
    #[test]
    #[ignore = "needs the internet"]
    fn live_get_and_address_override() {
        let mut body = Vec::new();
        let mut request = Request {
            host: "github.com",
            path: "/robots.txt",
            connect_to: None,
            timeout_ms: 15_000,
        };
        assert_eq!(
            get(&request, &mut |part| {
                body.extend_from_slice(part);
                body.len() < 1 << 20
            }),
            Some(200)
        );
        assert!(!body.is_empty());
        // 1.1.1.1 does not hold a github.com certificate.
        request.connect_to = Some(IpAddr::from([1, 1, 1, 1]));
        assert_eq!(get(&request, &mut |_| true), None);
    }
}
