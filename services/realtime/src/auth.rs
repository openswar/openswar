// SPDX-License-Identifier: AGPL-3.0-or-later
//! Authenticates WebSocket upgrades by asking the API who the credential belongs to
//! (`GET /v1/realtime/authorize`), so keys, sessions, scopes, rate limits and quotas have
//! one implementation.

use axum::http::{HeaderMap, StatusCode};
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct Principal {
    pub kind: String,
    pub workspace_id: Option<String>,
    pub scopes: Vec<String>,
    #[serde(default)]
    pub api_key_id: Option<String>,
    #[serde(default)]
    pub user_id: Option<String>,
    /// Renewable credential for re-checking an open session (see `ApiAuth::recheck`).
    #[serde(default)]
    pub lease: Option<String>,
}

impl Principal {
    pub fn has_scope(&self, scope: &str) -> bool {
        self.scopes.iter().any(|s| s == "*" || s == scope)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("sign in, or send an API key")]
    Unauthorized,
    #[error("this credential lacks the 'audio' scope")]
    Forbidden,
    /// Rate limit or quota reached; carries the API's explanation.
    #[error("{0}")]
    Limited(String),
    #[error("could not verify credentials: {0}")]
    Unavailable(String),
}

impl AuthError {
    pub fn status(&self) -> StatusCode {
        match self {
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::Forbidden => StatusCode::FORBIDDEN,
            Self::Limited(_) => StatusCode::TOO_MANY_REQUESTS,
            Self::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
        }
    }
}

pub struct ApiAuth {
    client: reqwest::Client,
    whoami: String,
    renew: String,
}

/// Request headers that carry credentials; nothing else is forwarded to the API.
const FORWARDED: [&str; 3] = ["authorization", "x-api-key", "cookie"];

impl ApiAuth {
    pub fn new(api_url: &str) -> Self {
        Self {
            client: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(5))
                .build()
                .expect("HTTP client"),
            whoami: format!("{}/v1/realtime/authorize", api_url.trim_end_matches('/')),
            renew: format!("{}/v1/realtime/renew", api_url.trim_end_matches('/')),
        }
    }

    /// `query_key` is the `api_key` or single-use `token` query parameter (browsers cannot
    /// set WebSocket headers); the API tells the two apart by prefix.
    pub async fn authenticate(
        &self,
        headers: &HeaderMap,
        query_key: Option<&str>,
    ) -> Result<Principal, AuthError> {
        let mut req = self.client.get(&self.whoami);
        for name in FORWARDED {
            for value in headers.get_all(name) {
                req = req.header(name, value);
            }
        }
        if let Some(key) = query_key.filter(|_| !headers.contains_key("x-api-key")) {
            req = req.header("x-api-key", key);
        }
        let res = req
            .send()
            .await
            .map_err(|e| AuthError::Unavailable(e.to_string()))?;
        Self::principal(res).await
    }

    /// Asks the API whether an open session's caller still has access, renewing its lease.
    /// Err(Unauthorized | Forbidden) means access ended (member removed, key revoked).
    pub async fn recheck(&self, lease: &str) -> Result<(), AuthError> {
        let res = self
            .client
            .get(&self.renew)
            .header("x-api-key", lease)
            .send()
            .await
            .map_err(|e| AuthError::Unavailable(e.to_string()))?;
        match res.status() {
            StatusCode::NO_CONTENT | StatusCode::OK => Ok(()),
            StatusCode::UNAUTHORIZED => Err(AuthError::Unauthorized),
            StatusCode::FORBIDDEN => Err(AuthError::Forbidden),
            other => Err(AuthError::Unavailable(format!("API answered {other}"))),
        }
    }

    async fn principal(res: reqwest::Response) -> Result<Principal, AuthError> {
        match res.status() {
            StatusCode::OK => {
                let principal: Principal = res
                    .json()
                    .await
                    .map_err(|e| AuthError::Unavailable(e.to_string()))?;
                if principal.has_scope("audio") {
                    Ok(principal)
                } else {
                    Err(AuthError::Forbidden)
                }
            }
            StatusCode::UNAUTHORIZED => Err(AuthError::Unauthorized),
            StatusCode::FORBIDDEN => Err(AuthError::Forbidden),
            StatusCode::TOO_MANY_REQUESTS => {
                let detail = res
                    .json::<serde_json::Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("detail")?.as_str().map(str::to_owned))
                    .unwrap_or_else(|| "rate limit or quota reached".to_owned());
                Err(AuthError::Limited(detail))
            }
            other => Err(AuthError::Unavailable(format!("API answered {other}"))),
        }
    }
}
