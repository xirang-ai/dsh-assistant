#!/usr/bin/env python3
"""Cosy Voice 探测桥：stdin 一行 JSON，stdout 一行 JSON。

为什么要有这个文件：阿里云百炼目前只有 Python SDK 把「业务空间 + 网关 +
鉴权」三件事一起处理干净；宿主是 Node，所以由宿主 spawn 解释器，再用
stdin/stdout 传一行 JSON（详设 §1）。

约定：
- 成功与失败都写 stdout，退出码只表示「进程有没有正常结束」；
- 缺依赖也走 stdout（`stage: "import"`），因为宿主需要区分
  「没有解释器」「没有 dashscope」「鉴权失败」三种红灯；
- 只读：不合成、不识别、不建音色——探测不该产生费用；
- 不打印 API Key：任何异常文本都先做一次粗略替换。
"""

from __future__ import annotations

import json
import sys
from typing import Any, Dict, List, Optional

# 百炼 models.list 的 page_size 上限是 200（500 会报 code=10110400）；
# 当前账号 381 个模型，两页就能取完。上限只用来防止服务端返回异常时死循环。
MODEL_PAGE_SIZE = 200
MAX_PAGES = 10


def emit(payload: Dict[str, Any]) -> None:
    """写一行 JSON 到 stdout 并立即 flush。"""
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def scrub(text: Any, api_key: str) -> str:
    """把可能回显的 API Key 抹掉，并截断过长文本。"""
    value = str(text)
    if api_key:
        value = value.replace(api_key, "***")
    return value[:800]


def failure(stage: str, code: str, message: Any, python: str = "") -> Dict[str, Any]:
    """构造一条失败结果。"""
    return {
        "ok": False,
        "stage": stage,
        "code": code,
        "message": str(message),
        "python": python,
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
        for attr in ("models", "voices", "items", "data", "list"):
            value = getattr(output, attr, None)
            if value is None and isinstance(output, dict):
                value = output.get(attr)
            if isinstance(value, (list, tuple)):
                return list(value)
    for attr in ("models", "voices", "items", "data"):
        value = getattr(response, attr, None)
        if isinstance(value, (list, tuple)):
            return list(value)
    return None


def field(item: Any, name: str) -> Any:
    """同时支持对象与字典两种返回形态。"""
    value = getattr(item, name, None)
    if value is None and isinstance(item, dict):
        value = item.get(name)
    return value


def read_capabilities(item: Any) -> List[str]:
    """模型能力标签；老返回体没有该字段时给空数组。"""
    value = field(item, "capabilities")
    if isinstance(value, (list, tuple)):
        return [str(entry) for entry in value if entry is not None]
    return []


def read_models(response: Any) -> Optional[List[Dict[str, Any]]]:
    """`models.list` → `[{model, provider, capabilities}]`。"""
    items = response_items(response)
    if items is None:
        return None
    models: List[Dict[str, Any]] = []
    for item in items:
        model = field(item, "model") or field(item, "name") or field(item, "modelName")
        if not model:
            continue
        models.append(
            {
                "model": str(model),
                "provider": str(field(item, "provider") or ""),
                "capabilities": read_capabilities(item),
            }
        )
    return models


def read_voices(response: Any) -> Optional[List[Dict[str, Any]]]:
    """`audio.voices.list` → `[{voiceId, status}]`。"""
    items = response_items(response)
    if items is None:
        return None
    voices: List[Dict[str, Any]] = []
    for item in items:
        voice_id = field(item, "voice_id") or field(item, "voiceId") or field(item, "name")
        if not voice_id:
            continue
        status = field(item, "status")
        voices.append(
            {
                "voiceId": str(voice_id),
                "status": str(status) if status is not None else None,
            }
        )
    return voices


def group_error(exc: Exception, api_key: str) -> Dict[str, Any]:
    """把一组请求的异常折成宿主能分类的形状。"""
    status = getattr(exc, "status_code", None)
    if status is None:
        status = getattr(exc, "status", None)
    try:
        status_code: Optional[int] = int(status) if status is not None else None
    except (TypeError, ValueError):
        status_code = None
    return {
        "code": type(exc).__name__,
        "statusCode": status_code,
        "message": scrub(exc, api_key),
    }


def main() -> int:
    """读一行请求，回一行结果。"""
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
    try:
        timeout_ms = int(request.get("timeoutMs") or 8000)
    except (TypeError, ValueError):
        timeout_ms = 8000
    want = request.get("want") or ["models", "voices"]

    try:
        import dashscope  # noqa: PLC0415 - 缺依赖必须在这里被发现
        from dashscope import Client  # noqa: PLC0415
    except Exception as exc:  # pragma: no cover - 取决于本机环境
        emit(
            failure(
                "import",
                "MissingDependency",
                "%s: %s" % (type(exc).__name__, scrub(exc, api_key)),
            )
        )
        return 0

    version = str(getattr(dashscope, "__version__", "unknown"))
    python_version = "%d.%d.%d" % sys.version_info[:3]

    client_kwargs: Dict[str, Any] = {"api_key": api_key}
    if base_url:
        client_kwargs["base_url"] = base_url
    if workspace:
        client_kwargs["workspace"] = workspace
    try:
        client = Client(**client_kwargs)
    except Exception as exc:
        emit(failure("client", type(exc).__name__, scrub(exc, api_key), python_version))
        return 0

    result: Dict[str, Any] = {
        "ok": True,
        "python": python_version,
        "dashscope": version,
        "baseUrl": base_url,
        "workspace": workspace or None,
        "models": None,
        "modelsError": None,
        "voices": None,
        "voicesError": None,
    }
    seconds = timeout_ms / 1000.0

    if "models" in want:
        collected: List[Dict[str, Any]] = []
        try:
            page_no = 1
            while page_no <= MAX_PAGES:
                response = client.models.list(
                    page_no=page_no,
                    page_size=MODEL_PAGE_SIZE,
                    timeout=seconds,
                )
                batch = read_models(response)
                if batch is None:
                    if page_no == 1:
                        result["modelsError"] = {
                            "code": "ShapeMismatch",
                            "statusCode": None,
                            "message": "models.list 的返回体里没有模型数组。",
                        }
                    break
                collected.extend(batch)
                total = getattr(response, "total_count", None)
                if not isinstance(total, int):
                    total = None
                if not batch or len(batch) < MODEL_PAGE_SIZE:
                    break
                if total is not None and len(collected) >= total:
                    break
                page_no += 1
            result["models"] = collected
        except Exception as exc:
            result["modelsError"] = group_error(exc, api_key)

    if "voices" in want:
        collected_voices: List[Dict[str, Any]] = []
        try:
            page_index = 0
            while page_index < MAX_PAGES:
                response = client.audio.voices.list(
                    page_index=page_index,
                    page_size=100,
                    timeout=seconds,
                )
                headers = getattr(response, "headers", None)
                if isinstance(headers, dict):
                    detected = headers.get("x-dashscope-workspace") or headers.get(
                        "X-DashScope-Workspace"
                    )
                    if detected:
                        result["workspace"] = str(detected)
                batch = read_voices(response)
                if batch is None:
                    if page_index == 0:
                        result["voicesError"] = {
                            "code": "ShapeMismatch",
                            "statusCode": None,
                            "message": "voices.list 的返回体里没有音色数组。",
                        }
                    break
                collected_voices.extend(batch)
                total = getattr(response, "total_count", None)
                if not isinstance(total, int):
                    total = None
                if not batch or len(batch) < 100:
                    break
                if total is not None and len(collected_voices) >= total:
                    break
                page_index += 1
            result["voices"] = collected_voices
        except Exception as exc:
            result["voicesError"] = group_error(exc, api_key)

    emit(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
