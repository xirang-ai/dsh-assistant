#!/usr/bin/env python3
"""阿里云音色管理 / 试听桥：stdin 一行 JSON，stdout 一行 JSON。

与 `cosyvoice_probe.py` 的分工：那个脚本只做只读探测（列模型、列音色），
这个脚本承担会产生远端变更或费用的动作——复刻、删除、合成。两者都遵守
同一条约定：Key 只从 stdin 进来，异常文本先抹掉 Key，再写回 stdout。

动作：
- `list`：列出云端已有音色（含目标模型、创建时间等字段）；
- `create`：用本地音频的 Data URI（或公网 URL）发起复刻；
- `delete`：删除云端音色；
- `synthesize`：用指定模型 + 音色合成一段 WAV。

SDK 没有改名 / 重新部署接口，所以这里不提供对应动作——宿主会直接拒绝，
而不是在本地伪造成功。
"""

from __future__ import annotations

import base64
import json
import sys
from typing import Any, Dict, List, Optional


def emit(payload: Dict[str, Any]) -> None:
    """写一行 JSON 到 stdout 并立即 flush。"""
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def scrub(text: Any, api_key: str) -> str:
    """抹掉可能回显的 API Key，并截断过长文本。"""
    value = str(text)
    if api_key:
        value = value.replace(api_key, "***")
    return value[:800]


def failure(stage: str, code: str, message: Any, status_code: Optional[int] = None) -> Dict[str, Any]:
    """构造一条失败结果。"""
    return {
        "ok": False,
        "stage": stage,
        "code": code,
        "statusCode": status_code,
        "message": str(message),
    }


def response_items(response: Any) -> Optional[List[Any]]:
    """从 SDK 响应里取出条目数组；认不出形状时返回 None。"""
    if isinstance(response, (list, tuple)):
        return list(response)
    output = getattr(response, "output", None)
    if output is None and isinstance(response, dict):
        output = response.get("output")
    if isinstance(output, (list, tuple)):
        return list(output)
    if output is not None:
        for attr in ("voices", "items", "data", "list"):
            value = getattr(output, attr, None)
            if value is None and isinstance(output, dict):
                value = output.get(attr)
            if isinstance(value, (list, tuple)):
                return list(value)
    for attr in ("voices", "items", "data"):
        value = getattr(response, attr, None)
        if isinstance(value, (list, tuple)):
            return list(value)
    return None


def field(item: Any, *names: str) -> Any:
    """同时支持对象与字典、snake_case 与 camelCase。"""
    for name in names:
        value = getattr(item, name, None)
        if value is None and isinstance(item, dict):
            value = item.get(name)
        if value is not None:
            return value
    return None


def read_voices(response: Any) -> Optional[List[Dict[str, Any]]]:
    """把 `voices.list` 的原始条目收成统一形状。"""
    items = response_items(response)
    if items is None:
        return None
    voices: List[Dict[str, Any]] = []
    for item in items:
        voice_id = field(item, "voice_id", "voiceId", "name")
        if not voice_id:
            continue
        status = field(item, "status")
        voices.append(
            {
                "voiceId": str(voice_id),
                "status": str(status) if status is not None else None,
                "targetModel": field(item, "target_model", "targetModel", "model"),
                "prefix": field(item, "prefix", "voice_prefix", "voicePrefix"),
                "createdAt": field(item, "gmt_create", "gmtCreate", "created_at", "createdAt"),
                "updatedAt": field(item, "gmt_modified", "gmtModified", "updated_at", "updatedAt"),
            }
        )
    return voices


def status_code_of(exc: Exception) -> Optional[int]:
    """尽量从 SDK 异常里取出 HTTP 状态码。"""
    status = getattr(exc, "status_code", None)
    if status is None:
        status = getattr(exc, "status", None)
    try:
        return int(status) if status is not None else None
    except (TypeError, ValueError):
        return None



ALLOWED_AUDIO_MIME = {"audio/wav", "audio/mpeg", "audio/mp4"}


def audio_mime_type(declared: str, audio_base64: str) -> str:
    """复刻音频的 MIME：优先用宿主声明的，缺失或非法时按文件头嗅探。"""
    mime = declared.strip().lower()
    if mime in ALLOWED_AUDIO_MIME:
        return mime
    try:
        padding = "=" * (-len(audio_base64) % 4)
        head = base64.b64decode(audio_base64[:64] + padding)
    except Exception:
        return "audio/wav"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "audio/wav"
    if head[:3] == b"ID3" or (len(head) > 1 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0):
        return "audio/mpeg"
    if len(head) >= 12 and head[4:8] == b"ftyp":
        return "audio/mp4"
    return "audio/wav"


def scrub_error(exc: Exception, api_key: str) -> Dict[str, Any]:
    """异常 → 宿主可分类的形状。"""
    return {
        "ok": False,
        "stage": "voices",
        "code": type(exc).__name__,
        "statusCode": status_code_of(exc),
        "message": scrub(exc, api_key),
    }


def websocket_url(base_url: str) -> str:
    """把 HTTP 网关折成 TTS 的 WebSocket 网关。"""
    if not base_url:
        return ""
    value = base_url.rstrip("/")
    if value.endswith("/api/v1"):
        value = value[: -len("/api/v1")] + "/api-ws/v1/inference"
    if value.startswith("https://"):
        value = "wss://" + value[len("https://") :]
    elif value.startswith("http://"):
        value = "ws://" + value[len("http://") :]
    return value


def main() -> int:
    """读一行请求，执行一个动作，回一行结果。"""
    raw = sys.stdin.readline()
    api_key = ""
    try:
        request = json.loads(raw) if raw.strip() else {}
    except ValueError as exc:
        emit(failure("input", "BadRequest", "无法解析 stdin 的 JSON：%s" % exc))
        return 0
    if not isinstance(request, dict):
        emit(failure("input", "BadRequest", "请求必须是 JSON 对象。"))
        return 0

    api_key = str(request.get("apiKey") or "")
    base_url = str(request.get("baseUrl") or "")
    workspace = str(request.get("workspaceId") or "")
    action = str(request.get("action") or "")
    payload = request.get("payload") or {}
    if not isinstance(payload, dict):
        emit(failure("input", "BadRequest", "payload 必须是 JSON 对象。"))
        return 0
    if not api_key:
        emit(failure("input", "MissingCredential", "没有可用的 API Key。"))
        return 0
    try:
        timeout_ms = int(request.get("timeoutMs") or 30000)
    except (TypeError, ValueError):
        timeout_ms = 30000
    seconds = max(1.0, timeout_ms / 1000.0)

    try:
        import dashscope  # noqa: PLC0415 - 缺依赖必须在这里被发现
        from dashscope import Client  # noqa: PLC0415
    except Exception as exc:  # pragma: no cover - 取决于本机环境
        emit(failure("import", "MissingDependency", "%s: %s" % (type(exc).__name__, scrub(exc, api_key))))
        return 0

    dashscope.api_key = api_key
    if base_url:
        dashscope.base_http_api_url = base_url
    ws_url = websocket_url(base_url)
    if ws_url:
        dashscope.base_websocket_api_url = ws_url

    client_kwargs: Dict[str, Any] = {"api_key": api_key}
    if base_url:
        client_kwargs["base_url"] = base_url
    if workspace:
        client_kwargs["workspace"] = workspace

    try:
        if action == "synthesize":
            model = str(payload.get("model") or "")
            voice = str(payload.get("voiceId") or "")
            text = str(payload.get("text") or "")
            if not model or not voice or not text:
                emit(failure("input", "BadRequest", "合成需要 model、voiceId 与 text。"))
                return 0

            # 千问3-TTS 走 HTTP 接口；它的 WebSocket SDK（tts_v2）只认 CosyVoice，
            # 直接把 qwen 模型塞进去会报 ModelNotFound。
            if model.startswith("qwen"):
                if "realtime" in model:
                    emit(
                        failure(
                            "synthesize",
                            "UnsupportedModel",
                            "实时版千问 TTS 只支持 WebSocket，请改用 qwen3-tts-flash 或 CosyVoice。",
                        )
                    )
                    return 0
                from dashscope.audio.qwen_tts import SpeechSynthesizer as QwenTts  # noqa: PLC0415
                import urllib.request  # noqa: PLC0415

                response = QwenTts.call(model=model, text=text, voice=voice, api_key=api_key)
                if getattr(response, "status_code", 0) != 200:
                    message = scrub(getattr(response, "message", ""), api_key) or "千问 TTS 合成失败。"
                    emit(failure("synthesize", str(getattr(response, "code", "TtsError")), message))
                    return 0
                output = getattr(response, "output", None)
                audio_info = output.get("audio") if isinstance(output, dict) else getattr(output, "audio", None)
                audio_url = (
                    audio_info.get("url")
                    if isinstance(audio_info, dict)
                    else getattr(audio_info, "url", None)
                )
                if not audio_url:
                    emit(failure("synthesize", "EmptyAudio", "千问 TTS 没有返回音频地址。"))
                    return 0
                with urllib.request.urlopen(str(audio_url), timeout=seconds) as download:
                    audio = download.read()
                    content_type = download.headers.get("Content-Type", "")
                if not audio:
                    emit(failure("synthesize", "EmptyAudio", "TTS 返回了空音频。"))
                    return 0
                is_mp3 = "mpeg" in content_type or str(audio_url).lower().endswith(".mp3")
                emit(
                    {
                        "ok": True,
                        "action": "synthesize",
                        "audioBase64": base64.b64encode(audio).decode("ascii"),
                        "mimeType": "audio/mpeg" if is_mp3 else "audio/wav",
                        "format": "mp3" if is_mp3 else "wav",
                    }
                )
                return 0

            # CosyVoice 走 WebSocket TTS。
            from dashscope.audio.tts_v2 import AudioFormat, SpeechSynthesizer  # noqa: PLC0415

            options: Dict[str, Any] = {"model": model, "voice": voice}
            wav_format = getattr(AudioFormat, "WAV_22050HZ_MONO_16BIT", None)
            if wav_format is not None:
                options["format"] = wav_format
            synthesizer = SpeechSynthesizer(**options)
            audio = synthesizer.call(text)
            if not audio:
                emit(failure("synthesize", "EmptyAudio", "TTS 返回了空音频。"))
                return 0
            emit(
                {
                    "ok": True,
                    "action": "synthesize",
                    "audioBase64": base64.b64encode(audio).decode("ascii"),
                    "mimeType": "audio/mpeg" if wav_format is None else "audio/wav",
                    "format": "mp3" if wav_format is None else "wav",
                }
            )
            return 0

        client = Client(**client_kwargs)

        if action == "list":
            response = client.audio.voices.list(page_index=0, page_size=100, timeout=seconds)
            voices = read_voices(response)
            if voices is None:
                emit(failure("voices", "ShapeMismatch", "voices.list 的返回体里没有音色数组。"))
                return 0
            emit({"ok": True, "action": "list", "voices": voices})
            return 0

        if action == "create":
            prefix = str(payload.get("prefix") or "")
            target_model = str(payload.get("targetModel") or "")
            url = str(payload.get("url") or "")
            audio_base64 = str(payload.get("audioBase64") or "")
            if not prefix or not target_model:
                emit(failure("input", "BadRequest", "复刻需要 prefix 与 targetModel。"))
                return 0
            kwargs: Dict[str, Any] = {"target_model": target_model, "prefix": prefix}
            if url:
                kwargs["url"] = url
            elif audio_base64:
                # 新版 SDK 支持 Data URI，本地音频不必先上传到公网。
                mime = audio_mime_type(str(payload.get("audioMimeType") or ""), audio_base64)
                kwargs["audio"] = "data:%s;base64,%s" % (mime, audio_base64)
            else:
                emit(failure("input", "BadRequest", "复刻需要本地音频或公网 URL。"))
                return 0
            try:
                voice = client.audio.voices.create(**kwargs)
            except TypeError as exc:
                # 旧版 SDK 只认 url；没有公网地址就如实失败，不做本地假成功。
                if "audio" in str(exc) and url:
                    voice = client.audio.voices.create(
                        target_model=target_model, prefix=prefix, url=url
                    )
                else:
                    raise
            voice_id = field(voice, "voice_id", "voiceId", "id")
            if not voice_id:
                emit(failure("voices", "ShapeMismatch", "复刻成功但返回体里没有 voice_id。"))
                return 0
            emit(
                {
                    "ok": True,
                    "action": "create",
                    "voiceId": str(voice_id),
                    "status": field(voice, "status"),
                }
            )
            return 0

        if action == "delete":
            voice_id = str(payload.get("voiceId") or "")
            if not voice_id:
                emit(failure("input", "BadRequest", "删除需要 voiceId。"))
                return 0
            client.audio.voices.delete(voice_id)
            emit({"ok": True, "action": "delete", "voiceId": voice_id})
            return 0

        emit(failure("input", "UnsupportedAction", "未知动作：%s" % action))
        return 0
    except Exception as exc:  # noqa: BLE001 - 所有失败都要变成一行 JSON
        emit(scrub_error(exc, api_key))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
