"""Internal WSGI transport for the same Whisper worker used by the desktop API."""
import json
import os
import tempfile
from urllib.parse import parse_qs

from worker import handle_request


def app(environ, start_response):
    def reply(status, result):
        start_response(status, [("Content-Type", "application/json"), ("Cache-Control", "no-store")])
        return [json.dumps(result).encode()]

    action = environ["PATH_INFO"].lstrip("/")
    if action not in {"ping", "probe", "transcribe"}:
        return reply("404 Not Found", {"error": "Unknown worker operation"})
    if environ["REQUEST_METHOD"] != "POST":
        return reply("405 Method Not Allowed", {"error": "Use POST"})
    if action != "transcribe":
        return reply("200 OK", handle_request({"type": action}))

    query = parse_qs(environ.get("QUERY_STRING", ""))
    model = query.get("model_name", ["small"])[0]
    if model not in {"small", "base"}:
        return reply("400 Bad Request", {"error": "Unknown speech model"})
    try:
        length = int(environ.get("CONTENT_LENGTH") or 0)
    except ValueError:
        length = 0
    if length > 4 * 1024 * 1024:
        return reply("413 Payload Too Large", {"error": "WAV input exceeds 4 MiB"})
    if length <= 0 or environ.get("CONTENT_TYPE") != "audio/wav":
        return reply("400 Bad Request", {"error": "A WAV recording is required"})
    with tempfile.TemporaryDirectory() as tmp:
        audio = os.path.join(tmp, "input.wav")
        data = environ["wsgi.input"].read(length)
        if len(data) != length or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            return reply("400 Bad Request", {"error": "Invalid WAV recording"})
        with open(audio, "wb") as output:
            output.write(data)
        result = handle_request({
            "type": action, "audio_path": audio, "model_name": model,
            "language": query.get("language", [None])[0],
            "device": query.get("device", ["cpu"])[0],
            "compute_type": query.get("compute_type", ["auto"])[0],
            "word_timestamps": query.get("word_timestamps", ["true"])[0] == "true",
            "download_root": os.environ.get("WHISPER_MODELS_DIR") or os.path.join(tempfile.gettempdir(), "agentcut-whisper"),
        })
        return reply("200 OK", result)
