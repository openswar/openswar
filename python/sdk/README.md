# swar-sdk

Python client for the [OpenSwar](https://github.com/openswar/openswar) API (Apache-2.0).

```python
from swar import OpenSwar

swar = OpenSwar()  # reads SWAR_API_KEY and SWAR_BASE_URL
speech = swar.speech.create(model="tts-1", voice="af_heart", input="Namaste!")
speech.write_to("namaste.mp3")

with open("namaste.mp3", "rb") as f:
    print(swar.transcriptions.create(file=f)["text"])
```

`AsyncSwar` has the same methods as coroutines. Realtime sessions use WebSockets:

```python
with swar.speech.stream(voice="af_heart") as session:
    session.append("Hello! This plays while the rest is still arriving. ")
    session.close()
    audio = b"".join(session.audio())  # 24 kHz mono PCM
```
