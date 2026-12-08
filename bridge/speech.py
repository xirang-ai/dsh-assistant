#!/usr/bin/env python3
"""阿里云百炼的离线语音识别桥。

协议与 ``cosyvoice_probe.py`` / ``voices.py`` 一致：stdin 一行 JSON，stdout
一行 JSON。浏览器不会拿到 API Key，Key 只从宿主经 stdin 进来。

输入::

    {"action": "recognize", "apiKey": "...", "baseUrl": "", "workspaceId": "",
     "model": "paraformer-realtime-v2", "format": "wav", "sampleRate": 16000,
     "audioBase64": "..."}

输出（成功）::

    {"ok": true, "text": "识别出的文字"}

输出（失败）::

    {"ok": false, "stage": "import|client|request", "code": "...",
     "statusCode": 400, "message": "..."}
"""

from __future__ import annotations

import base64
import json
import os
import sys
import tempfile
import traceback
from typing import Any

MAX_MESSAGE = 800


def emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def scrub(text: str, secret: str) -> str:
    value = text or ""
    if secret:
        value = value.replace(secret, "***")
    return value.strip()[:MAX_MESSAGE]


def fail(stage: str, code: str, message: str, secret: str, status_code: int | None = None) -> None:
    payload: dict[str, Any] = {
        "ok": False,
        "stage": stage,
        "code": code,
        "message": scrub(message, secret),
    }
    if status_code is not None:
        payload["statusCode"] = status_code
    emit(payload)


def normalize_base(base: str) -> str:
    value = (base or "").strip().rstrip("/")
    if not value:
        return ""
    if value.startswith("http://") or value.startswith("https://"):
        return value
    return f"https://{value}"


def sentence_text(item: Any) -> str:
    if isinstance(item, dict):
        for key in ("text", "Text"):
            value = item.get(key)
            if isinstance(value, str):
                return value
        return ""
    value = getattr(item, "text", None)
    return value if isinstance(value, str) else ""


def recognize(request: dict[str, Any]) -> None:
    secret = str(request.get("apiKey") or "")
    model = str(request.get("model") or "").strip()
    if not secret:
        fail("client", "missing-credential", "缺少 API Key。", secret)
        return
    if not model:
        fail("client", "missing-model", "缺少识别模型。", secret)
        return

    try:
        import dashscope
        from dashscope.audio.asr import Recognition, RecognitionCallback
    except Exception as error:  # noqa: BLE001 - 依赖缺失要如实回报
        fail("import", "missing-runtime", f"无法导入 dashscope：{error}", secret)
        return

    try:
        class _Callback(RecognitionCallback):
            def on_open(self) -> None:  # noqa: D401
                pass

            def on_close(self) -> None:  # noqa: D401
                pass

            def on_event(self, result: Any) -> None:  # noqa: D401
                pass

            def on_error(self, result: Any) -> None:  # noqa: D401
                pass

        dashscope.api_key = secret
        base = normalize_base(str(request.get("baseUrl") or ""))
        if base:
            dashscope.base_http_api_url = base

        raw = str(request.get("audioBase64") or "")
        if not raw:
            fail("client", "missing-audio", "没有收到音频。", secret)
            return
        data = base64.b64decode(raw)
        if not data:
            fail("client", "missing-audio", "音频解码为空。", secret)
            return

        sample_rate = int(request.get("sampleRate") or 16000)
        audio_format = str(request.get("format") or "wav")
        workspace = str(request.get("workspaceId") or "").strip()

        handle, path = tempfile.mkstemp(suffix=f".{audio_format}", prefix="assistant-asr-")
        os.close(handle)
        try:
            with open(path, "wb") as file:
                file.write(data)
            kwargs: dict[str, Any] = {
                "model": model,
                "callback": _Callback(),
                "format": audio_format,
                "sample_rate": sample_rate,
            }
            if workspace:
                kwargs["workspace"] = workspace
            recognition = Recognition(**kwargs)
            result = recognition.call(file=path)
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass

        status = getattr(result, "status_code", 200)
        if status != 200:
            fail(
                "request",
                str(getattr(result, "code", "") or "recognition-failed"),
                str(getattr(result, "message", "") or "识别失败。"),
                secret,
                int(status) if isinstance(status, int) else None,
            )
            return

        sentences = result.get_sentence() or []
        if isinstance(sentences, dict):
            sentences = [sentences]
        text = " ".join(filter(None, (sentence_text(item).strip() for item in sentences)))
        emit({"ok": True, "text": text.strip()})
    except Exception as error:  # noqa: BLE001 - 把平台异常原样带回
        fail("request", "recognition-failed", f"{error}\n{traceback.format_exc(limit=1)}", secret)


def main() -> None:
    line = sys.stdin.readline()
    if not line:
        fail("input", "missing-input", "没有收到请求。", "")
        return
    try:
        request = json.loads(line)
    except json.JSONDecodeError as error:
        fail("input", "invalid-input", f"请求不是 JSON：{error}", "")
        return
    if not isinstance(request, dict):
        fail("input", "invalid-input", "请求必须是对象。", "")
        return
    action = str(request.get("action") or "")
    if action != "recognize":
        fail("input", "unsupported-action", f"不支持的动作：{action}", "")
        return
    recognize(request)


if __name__ == "__main__":
    main()
