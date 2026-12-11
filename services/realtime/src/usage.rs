// SPDX-License-Identifier: AGPL-3.0-or-later
//! Usage metering: one event per transcription session, written to the same ClickHouse
//! table as the API's request events (`usage_events`, created by the API).

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// One metered session, in the `usage_events` row shape.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UsageEvent {
    pub id: String,
    /// Unix seconds with milliseconds, as text (ClickHouse `best_effort` parsing).
    pub ts: String,
    pub workspace_id: String,
    pub api_key_id: Option<String>,
    pub user_id: Option<String>,
    pub kind: &'static str,
    pub model: String,
    pub engine_id: Option<String>,
    pub characters: u32,
    pub audio_seconds: f64,
    pub status: u16,
    pub latency_ms: u64,
}

pub fn unix_ts(at: SystemTime) -> String {
    let d = at.duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO);
    format!("{}.{:03}", d.as_secs(), d.subsec_millis())
}

pub trait UsageSink: Send + Sync {
    /// Records an event; must not block or fail the session.
    fn record(&self, event: UsageEvent);
}

pub struct ClickHouseUsage {
    client: reqwest::Client,
    url: String,
    user: String,
    password: String,
}

impl ClickHouseUsage {
    pub fn new(url: &str, user: &str, password: &str, database: &str) -> anyhow::Result<Self> {
        let valid = database.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && database
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_');
        anyhow::ensure!(valid, "invalid ClickHouse database name '{database}'");
        // Async inserts let ClickHouse batch the small per-session writes server-side.
        let url = format!(
            "{}/?database={database}&date_time_input_format=best_effort&async_insert=1&wait_for_async_insert=0&query=INSERT%20INTO%20usage_events%20FORMAT%20JSONEachRow",
            url.trim_end_matches('/'),
        );
        Ok(Self {
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()?,
            url,
            user: user.into(),
            password: password.into(),
        })
    }
}

impl UsageSink for ClickHouseUsage {
    fn record(&self, event: UsageEvent) {
        let Ok(body) = serde_json::to_string(&event) else {
            return;
        };
        let request = self
            .client
            .post(&self.url)
            .header("X-ClickHouse-User", &self.user)
            .header("X-ClickHouse-Key", &self.password)
            .body(body);
        tokio::spawn(async move {
            match request.send().await {
                Ok(res) if res.status().is_success() => {}
                Ok(res) => {
                    let status = res.status();
                    let text = res.text().await.unwrap_or_default();
                    tracing::warn!(%status, body = %text.chars().take(300).collect::<String>(), "usage insert rejected");
                }
                Err(e) => tracing::warn!(error = %e, "usage insert failed"),
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_unix_milliseconds() {
        let at = UNIX_EPOCH + Duration::from_millis(1_796_356_194_210);
        assert_eq!(unix_ts(at), "1796356194.210");
        assert_eq!(unix_ts(UNIX_EPOCH + Duration::from_millis(5)), "0.005");
    }

    #[test]
    fn rejects_unsafe_database_names() {
        assert!(ClickHouseUsage::new("http://ch:8123", "u", "p", "swar").is_ok());
        assert!(ClickHouseUsage::new("http://ch:8123", "u", "p", "swar&x=1").is_err());
        assert!(ClickHouseUsage::new("http://ch:8123", "u", "p", "1abc").is_err());
    }
}
