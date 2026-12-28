//! Why a request failed: the words the interface shows, and beside them what a log line may say.
//!
//! The words quote the service's answer, the body that made no sense, the address the user typed
//! or the name a certificate is for, so they never go into a log line. What goes there is the
//! cause in the client's own words, the service's short error code and the HTTP status.
//! The recognition and AI polish clients keep one in every error.

use std::borrow::Cow;
use std::error::Error;
use std::fmt;
use std::ops::Deref;

use rustls::CertificateError;

/// The longest error code of a service that a log line repeats; a longer one is a sentence.
const MAX_CODE_CHARS: usize = 64;

/// The words of a failed request, and what a log may say about it. Reads as the words
/// ([`Deref`] to `str`, `Display`) and equals another with the same words.
#[derive(Clone, Default)]
pub struct Reason {
    text: String,
    cause: Option<Cow<'static, str>>,
    code: Option<String>,
    status: Option<u16>,
}

impl Reason {
    /// `text` for the interface and `cause` for a log line.
    pub fn new(text: impl Into<String>, cause: impl Into<Cow<'static, str>>) -> Self {
        Self { text: text.into(), cause: Some(cause.into()), ..Self::default() }
    }

    /// Words of the client's own that quote nobody: a log line may repeat them.
    pub fn own(text: String) -> Self {
        Self { cause: Some(text.clone().into()), text, ..Self::default() }
    }

    /// What the service said under its error `code` (empty when it sent none).
    pub fn said(text: String, code: &str) -> Self {
        Self { text, code: short_code(code).map(str::to_owned), ..Self::default() }
    }

    /// The same reason with other words.
    pub fn reworded(self, text: String) -> Self {
        Self { text, ..self }
    }

    /// The HTTP status it came with.
    pub fn set_status(&mut self, status: u16) {
        self.status = Some(status);
    }

    /// The cause in the client's own words, when it knows one.
    pub fn cause(&self) -> Option<&str> {
        self.cause.as_deref()
    }

    /// The service's error code, when it sent a short one.
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }

    /// The HTTP status of the answer, when there was one.
    pub fn status(&self) -> Option<u16> {
        self.status
    }
}

impl Deref for Reason {
    type Target = str;

    fn deref(&self) -> &str {
        &self.text
    }
}

impl fmt::Display for Reason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}

impl fmt::Debug for Reason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.text, f)
    }
}

impl PartialEq for Reason {
    fn eq(&self, other: &Self) -> bool {
        self.text == other.text
    }
}

impl Eq for Reason {}

/// A sentence of the source code: it quotes nobody.
impl From<&'static str> for Reason {
    fn from(text: &'static str) -> Self {
        Self::new(text, text)
    }
}

/// Words put together at run time: a log line says nothing of them.
impl From<String> for Reason {
    fn from(text: String) -> Self {
        Self { text, ..Self::default() }
    }
}

/// `code` when it is a short machine-readable code (`InvalidParameter`, `45000001`,
/// `AllocationQuota.FreeTierOnly`): letters, digits, dots, dashes and underscores.
pub fn short_code(code: &str) -> Option<&str> {
    let short = !code.is_empty() && code.len() <= MAX_CODE_CHARS && code.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    short.then_some(code)
}

/// A connection's failure for a log line: what each layer said, or what is wrong with the server's
/// certificate. A certificate error quotes the host's name and the names the certificate is for,
/// so it gets words of its own.
pub fn connection_cause(error: &(dyn Error + 'static)) -> String {
    let mut said: Vec<String> = Vec::new();
    let mut layer = Some(error);
    while let Some(error) = layer {
        if let Some(refused) = certificate_error(error) {
            return format!("the server's certificate {}", certificate_fault(refused));
        }
        let text = error.to_string();
        if !said.iter().any(|earlier| earlier.contains(&text)) {
            said.push(text);
        }
        layer = error.source();
    }
    said.join(": ")
}

/// The certificate error `error` is, or carries as an I/O error (how a TLS stream reports it).
fn certificate_error<'a>(error: &'a (dyn Error + 'static)) -> Option<&'a CertificateError> {
    if let Some(rustls::Error::InvalidCertificate(refused)) = error.downcast_ref::<rustls::Error>() {
        return Some(refused);
    }
    certificate_error(error.downcast_ref::<std::io::Error>()?.get_ref()?)
}

/// What is wrong with a certificate, without the names in it.
fn certificate_fault(error: &CertificateError) -> &'static str {
    match error {
        CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => "is not valid for the host name",
        CertificateError::Expired | CertificateError::ExpiredContext { .. } => "has expired",
        CertificateError::NotValidYet | CertificateError::NotValidYetContext { .. } => "is not valid yet",
        CertificateError::UnknownIssuer => "has an unknown issuer",
        CertificateError::Revoked => "is revoked",
        _ => "is not accepted",
    }
}

/// Where an answer stopped being the JSON it should be, without what stood there.
pub fn json_cause(error: &serde_json::Error) -> String {
    use serde_json::error::Category;
    let kind = match error.classify() {
        Category::Io => "read error",
        Category::Syntax => "not JSON",
        Category::Data => "unexpected JSON",
        Category::Eof => "JSON cut short",
    };
    format!("{kind} at line {} column {}", error.line(), error.column())
}

#[cfg(test)]
mod tests {
    use std::io;

    use rustls::pki_types::ServerName;

    use super::*;

    #[test]
    fn a_reason_reads_and_compares_as_its_words() {
        let reason = Reason::said("the audio is too long (InvalidParameter)".into(), "InvalidParameter");
        assert_eq!(reason.to_string(), "the audio is too long (InvalidParameter)");
        assert_eq!(format!("{reason:?}"), "\"the audio is too long (InvalidParameter)\"");
        assert!(reason.contains("too long"), "it is a str");
        assert_eq!(reason, Reason::from("the audio is too long (InvalidParameter)"));
        assert_ne!(reason, Reason::default());
        assert_eq!(reason.clone().reworded("again".into()).code(), Some("InvalidParameter"), "other words, the same facts");
    }

    #[test]
    fn a_log_hears_only_of_what_the_client_says_itself() {
        assert_eq!(Reason::from("model is empty").cause(), Some("model is empty"));
        assert_eq!(Reason::own(format!("{} Hz audio", 8000)).cause(), Some("8000 Hz audio"));
        assert_eq!(Reason::from(format!("heard {}", "you")).cause(), None);
        assert_eq!(Reason::said("heard you".into(), "7").cause(), None);
        assert_eq!(Reason::new("base_url \"x\": no host", "base_url: no host").cause(), Some("base_url: no host"));
    }

    #[test]
    fn only_a_short_code_is_repeated() {
        for code in ["InvalidParameter", "45000001", "AllocationQuota.FreeTierOnly", "invalid_api_key", "rate-limit"] {
            assert_eq!(Reason::said(String::new(), code).code(), Some(code));
        }
        for sentence in ["", "the audio is bad", "错误", "a/b", "sk:abc", &"x".repeat(65)] {
            assert_eq!(Reason::said(String::new(), sentence).code(), None, "{sentence:?}");
        }
    }

    /// A name such as `asr-box` has no ending a log's scrubber could know it by.
    #[test]
    fn a_certificate_for_another_name_is_told_without_the_names() {
        let context =
            CertificateError::NotValidForNameContext { expected: ServerName::try_from("asr-box").unwrap(), presented: vec!["DnsName(\"nas-box\")".to_owned()] };
        let tls = rustls::Error::InvalidCertificate(context);
        assert!(tls.to_string().contains("asr-box"), "the error itself names the host: {tls}");
        let stream = io::Error::new(io::ErrorKind::InvalidData, tls.clone());
        let nested = io::Error::other(io::Error::new(io::ErrorKind::InvalidData, tls.clone()));
        for error in [&tls as &(dyn Error + 'static), &stream, &nested] {
            assert_eq!(connection_cause(error), "the server's certificate is not valid for the host name");
        }
        for (error, cause) in [
            (CertificateError::UnknownIssuer, "the server's certificate has an unknown issuer"),
            (CertificateError::Expired, "the server's certificate has expired"),
            (CertificateError::NotValidYet, "the server's certificate is not valid yet"),
            (CertificateError::Revoked, "the server's certificate is revoked"),
            (CertificateError::BadSignature, "the server's certificate is not accepted"),
        ] {
            assert_eq!(connection_cause(&rustls::Error::InvalidCertificate(error)), cause);
        }
    }

    #[test]
    fn other_failures_say_what_each_layer_said() {
        #[derive(Debug, thiserror::Error)]
        #[error("could not connect")]
        struct Outer(#[source] io::Error);
        let error = Outer(io::Error::new(io::ErrorKind::ConnectionRefused, "connection refused"));
        assert_eq!(connection_cause(&error), "could not connect: connection refused");
        assert_eq!(connection_cause(&io::Error::new(io::ErrorKind::UnexpectedEof, "tls handshake eof")), "tls handshake eof");
        assert_eq!(connection_cause(&rustls::Error::HandshakeNotComplete), "handshake not complete");
    }

    #[test]
    fn a_body_that_is_not_the_answer_is_told_by_its_place() {
        #[derive(Debug, serde::Deserialize)]
        struct Answer {
            #[allow(dead_code)]
            text: String,
        }
        let cause = |body: &str| json_cause(&serde_json::from_str::<Answer>(body).unwrap_err());
        assert_eq!(cause("heard you"), "not JSON at line 1 column 1");
        assert_eq!(cause(r#"{"text":"#), "JSON cut short at line 1 column 8");
        assert_eq!(cause(r#"{"text":7}"#), "unexpected JSON at line 1 column 9");
    }
}
