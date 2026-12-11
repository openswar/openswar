// SPDX-License-Identifier: AGPL-3.0-or-later
//! Events of the `transcriptionStream` channel (packages/api-schema/asyncapi.yaml).

use serde::{Deserialize, Serialize};

pub const SAMPLE_RATES: [u32; 4] = [8_000, 16_000, 24_000, 48_000];
/// 16-bit little-endian PCM, or 8-bit G.711 (μ-law as sent by Twilio, A-law).
pub const ENCODINGS: [&str; 3] = ["pcm_s16le", "pcm_mulaw", "pcm_alaw"];

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VadConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_silence_ms")]
    pub silence_ms: u32,
}

impl Default for VadConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            silence_ms: default_silence_ms(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionUpdate {
    pub model: Option<String>,
    pub language: Option<String>,
    #[serde(default = "default_encoding")]
    pub encoding: String,
    #[serde(default = "default_rate")]
    pub sample_rate: u32,
    #[serde(default)]
    pub keyterms: Vec<String>,
    #[serde(default = "default_true")]
    pub partials: bool,
    #[serde(default)]
    pub word_timestamps: bool,
    #[serde(default)]
    pub vad: VadConfig,
}

impl SessionUpdate {
    /// Checks the constraints the schema states beyond types.
    pub fn validate(&self) -> Result<(), String> {
        if !ENCODINGS.contains(&self.encoding.as_str()) {
            return Err(format!("encoding must be one of {ENCODINGS:?}"));
        }
        if !SAMPLE_RATES.contains(&self.sample_rate) {
            return Err(format!("sample_rate must be one of {SAMPLE_RATES:?}"));
        }
        if self.keyterms.len() > 100 || self.keyterms.iter().any(|k| k.chars().count() > 100) {
            return Err("keyterms: at most 100 terms of up to 100 characters".into());
        }
        if !(100..=5_000).contains(&self.vad.silence_ms) {
            return Err("vad.silence_ms must be between 100 and 5000".into());
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum ClientEvent {
    #[serde(rename = "session.update")]
    SessionUpdate(SessionUpdate),
    #[serde(rename = "audio.append")]
    AudioAppend { audio: String },
    #[serde(rename = "audio.commit")]
    AudioCommit,
    #[serde(rename = "session.close")]
    SessionClose,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Word {
    pub word: String,
    pub start: f64,
    pub end: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f64>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidEvent,
    InvalidSettings,
    UnknownModel,
    EngineUnavailable,
    Internal,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type")]
pub enum ServerEvent {
    #[serde(rename = "session.created")]
    SessionCreated {
        session_id: String,
        model: String,
        sample_rate: u32,
    },
    #[serde(rename = "vad.speech_started")]
    SpeechStarted { utterance_id: String, at_s: f64 },
    #[serde(rename = "vad.speech_stopped")]
    SpeechStopped { utterance_id: String, at_s: f64 },
    #[serde(rename = "transcript.partial")]
    TranscriptPartial { utterance_id: String, text: String },
    #[serde(rename = "transcript.final")]
    TranscriptFinal {
        utterance_id: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        language: Option<String>,
        start: f64,
        end: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        words: Option<Vec<Word>>,
    },
    #[serde(rename = "session.closed")]
    SessionClosed { usage: Usage },
    #[serde(rename = "error")]
    Error {
        code: ErrorCode,
        message: String,
        fatal: bool,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Usage {
    pub audio_seconds: f64,
}

fn default_true() -> bool {
    true
}
fn default_silence_ms() -> u32 {
    600
}
fn default_encoding() -> String {
    "pcm_s16le".into()
}
fn default_rate() -> u32 {
    16_000
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_session_update_with_defaults() {
        let e: ClientEvent = serde_json::from_str(r#"{"type":"session.update"}"#).unwrap();
        let ClientEvent::SessionUpdate(u) = e else {
            panic!()
        };
        assert_eq!(u.sample_rate, 16_000);
        assert!(u.partials && u.vad.enabled);
        assert_eq!(u.vad.silence_ms, 600);
        assert!(u.validate().is_ok());
    }

    #[test]
    fn rejects_unknown_fields_and_bad_values() {
        assert!(serde_json::from_str::<ClientEvent>(r#"{"type":"session.update","x":1}"#).is_err());
        assert!(serde_json::from_str::<ClientEvent>(r#"{"type":"nope"}"#).is_err());
        let e: ClientEvent =
            serde_json::from_str(r#"{"type":"session.update","sample_rate":44100}"#).unwrap();
        let ClientEvent::SessionUpdate(u) = e else {
            panic!()
        };
        assert!(u.validate().is_err());
    }

    #[test]
    fn serializes_server_events_with_type_tags() {
        let json = serde_json::to_value(ServerEvent::Error {
            code: ErrorCode::InvalidEvent,
            message: "m".into(),
            fatal: false,
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type":"error","code":"invalid_event","message":"m","fatal":false})
        );
        let json = serde_json::to_value(ServerEvent::TranscriptFinal {
            utterance_id: "u".into(),
            text: "hi".into(),
            language: None,
            start: 0.0,
            end: 1.0,
            words: None,
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type":"transcript.final","utterance_id":"u","text":"hi","start":0.0,"end":1.0})
        );
    }
}
