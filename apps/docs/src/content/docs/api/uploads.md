---

title: Large files and resumable uploads
description: Send multi-GB recordings and videos in pieces, resume after a dropped connection, then transcribe them.
---

A single multipart request is limited to `SWAR_MAX_UPLOAD_MB` (500 MB by default) and has to start over if the connection drops. For long recordings, lectures and videos, upload the file with the [tus](https://tus.io) resumable upload protocol first, then transcribe it by id.

The Speech to Text page does this for you for files over 25 MB, and resumes an interrupted upload of the same file, even after a reload.

## 1. Upload

`/v1/uploads` speaks tus 1.0 (core, `creation`, `termination` and `expiration`), so any tus client works: [tus-js-client](https://github.com/tus/tus-js-client), [Uppy](https://uppy.io), [tus-py-client](https://github.com/tus/tus-py-client), or plain HTTP:

```bash
size=$(stat -f%z lecture.mp4 2>/dev/null || stat -c%s lecture.mp4)
# Create the upload: its URL comes back in Location.
curl -si -X POST http://localhost:8080/v1/uploads -H "Authorization: Bearer $SWAR_API_KEY" \
  -H "Tus-Resumable: 1.0.0" -H "Upload-Length: $size" \
  -H "Upload-Metadata: filename $(printf lecture.mp4 | base64)"
# Location: /v1/uploads/up_3f…

# Send the bytes (all at once here; clients send pieces and resume with HEAD).
curl -s -X PATCH http://localhost:8080/v1/uploads/up_3f… -H "Authorization: Bearer $SWAR_API_KEY" \
  -H "Tus-Resumable: 1.0.0" -H "Upload-Offset: 0" \
  -H "Content-Type: application/offset+octet-stream" --data-binary @lecture.mp4
```

If a connection drops, `HEAD /v1/uploads/{id}` returns `Upload-Offset`, the bytes the server has; continue with a `PATCH` from there. `GET /v1/uploads/{id}` returns the same as JSON, and `DELETE` removes the upload.

An upload belongs to the user or API key that created it (it needs the `audio` scope). It is deleted `SWAR_UPLOAD_TTL_HOURS` (24 by default) after its last activity, finished or not, so a failed transcription can be retried without uploading again.

## 2. Transcribe

Send `upload_id` instead of `file` to `/v1/audio/transcriptions` or `/v1/audio/translations`, with any of the usual fields:

```bash
curl -s http://localhost:8080/v1/audio/transcriptions -H "Authorization: Bearer $SWAR_API_KEY" \
  -F upload_id=up_3f… -F response_format=srt -F diarize=true
```

Uploads up to 25 MB are sent to the worker as they are. Larger ones are streamed to the worker, which takes the first audio track (of a video too) and re-encodes it as 16 kHz mono Opus at 32 kb/s: what recognition engines use, at about 14 MB an hour. The request is then allowed twice the recording's length to finish, with at least five minutes. Long recordings on a CPU take a while, so for anything long, run it in the background instead.

## 3. Or transcribe in the background

Add `async=true` (with `upload_id`, or with an ordinary `file`) and the request returns `202 Accepted` at once with a job, and its URL in `Location`:

```bash
curl -s http://localhost:8080/v1/audio/transcriptions -H "Authorization: Bearer $SWAR_API_KEY" \
  -F async=true -F upload_id=up_3f… -F response_format=srt -F diarize=true
# {"id":"tj_9c…","object":"transcription.job","status":"queued",…}

curl -s http://localhost:8080/v1/audio/transcriptions/jobs/tj_9c… -H "Authorization: Bearer $SWAR_API_KEY"
# {"id":"tj_9c…","status":"completed","result":"1\n00:00:00,000 --> …",…}
```

| Route                                           |                                                                                                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/audio/transcriptions/jobs/{id}`        | `status` (`queued`, `running`, `completed`, `failed`, `canceled`), `error`, `history_item_id`, and once completed `result`: the transcript in the job's `response_format`           |
| `GET /v1/audio/transcriptions/jobs/{id}/result` | The transcript exactly as the synchronous request returns it, with its content type. `?response_format=` picks another format: jobs always record word timings. 409 until completed |
| `GET /v1/audio/transcriptions/jobs`             | Your jobs, newest first (`limit`, `status`)                                                                                                                                         |
| `DELETE /v1/audio/transcriptions/jobs/{id}`     | Cancels a queued or running job, or deletes a finished one and its result                                                                                                           |

Instead of polling, subscribe a [webhook](/api/webhooks/) to `transcription.job.completed` and `transcription.job.failed`.

Like uploads, a job belongs to the user or API key that created it. Everything is checked before the job is queued (fields, engine policy, quota), and usage is counted when it finishes. The media is copied aside (a hard link where possible, so the upload stays usable) and deleted once the job ends; the result is kept for `SWAR_TRANSCRIPTION_JOB_TTL_HOURS`, and the transcript is also saved to history unless `store=false` or `redact=true`.

Jobs are queued in Postgres and taken by any API replica, `SWAR_TRANSCRIPTION_JOB_CONCURRENCY` at a time each. A replica that stops mid-job hands it on: another one takes it once its lease runs out (two minutes), and a job interrupted or hit by a worker outage three times fails. Without a database (local mode) jobs are kept in memory and lost on restart.

The Speech to Text page transcribes files over 25 MB this way. If you reload or come back to the page while a job is running, it carries on waiting and opens the transcript when it is ready.

## Bleeping a large file

`/v1/audio/redact` also takes `upload_id`. Files over 25 MB are bleeped in their compact form, so the result is 16 kHz mono (enough for speech, not for music).

## Settings

| Variable                             | Default                  |                                                                                                                   |
| ------------------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `SWAR_RESUMABLE_MAX_MB`              | `10240`                  | Largest upload                                                                                                    |
| `SWAR_UPLOAD_TTL_HOURS`              | `24`                     | Hours of inactivity before an upload is deleted                                                                   |
| `SWAR_UPLOAD_DIR`                    | `$SWAR_DATA_DIR/uploads` | Where uploads (and media of queued jobs, in `jobs/`) are kept. With several API replicas, a volume they all share |
| `SWAR_TRANSCRIPTION_JOB_CONCURRENCY` | `1`                      | Background jobs each API replica runs at once (`0`: none)                                                         |
| `SWAR_TRANSCRIPTION_JOB_TTL_HOURS`   | `168`                    | Hours a job and its result are kept                                                                               |

The worker needs free temporary disk space of about the size of the file while it re-encodes it.
