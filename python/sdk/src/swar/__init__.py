# SPDX-License-Identifier: Apache-2.0
"""Python SDK for the OpenSwar API."""

from ._async import AsyncSwar
from ._client import Swar
from ._errors import SwarError
from ._realtime import SpeechStream, TranscriptionStream
from ._shared import SpeechResponse
from .webhooks import WebhookVerificationError, verify_webhook

__all__ = [
    "AsyncSwar",
    "SpeechResponse",
    "SpeechStream",
    "Swar",
    "SwarError",
    "TranscriptionStream",
    "WebhookVerificationError",
    "verify_webhook",
]
__version__ = "0.1.0-rc.1"
