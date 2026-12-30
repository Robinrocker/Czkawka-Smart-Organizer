"""One UTF-8 request on stdin, one JSON object per stdout line.

With --server, stdin carries one request per line, each with a requestId (string or integer).
Requests run one at a time in this process. Every event echoes the requestId and each request
ends with exactly one "done" or "error" event. "error" replaces the one-shot "done" of a run
that would have exited with status 1, and has the same fields. Cancellation still uses
cancelPath. {"cmd":"shutdown"} or EOF ends the process with status 0.
"""
import base64
import contextlib
import csv
import ctypes
from datetime import datetime
import gc
import hashlib
import inspect
import io
import importlib.machinery
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import threading
from urllib.parse import quote, quote_plus
import uuid

HOST = "20261220_Czkawka整理助手_v1.pyw"
BUNDLED = Path(__file__).resolve().parent / "engine"
SHIM = "host_shim.py"
ENGINE_ENV = "CZKAWKA_ENGINE_DIR"
ENGINE_MODULES = ("media_tag_engine", "face_engine", "smart_intake_engine")
AVSCAN_MAX_BYTES = 8 * 1024 * 1024
# Keep direct bridge requests consistent with db::media_kind.
VIDEO_EXTENSIONS = frozenset(
    ".mp4 .mov .mkv .avi .webm .m4v .mts .m2ts .wmv .flv .ts .3gp .f4v "
    ".rmvb .rm .mpg .mpeg .vob .asf .divx .ogv .iso".split())


class ServerRequest:
    """One --server request. Compared by identity, because clients may repeat a requestId."""
    def __init__(self):
        self.id = None
        self.ended = False


_server_out = None  # --server owns a private copy of stdout.
_request = None  # The ServerRequest being served, None between requests.
_emit_lock = threading.Lock()


def send(request, event):
    """Write one event of request. In --server mode nothing may follow its terminal event."""
    if _server_out is None:
        print(json.dumps(event, ensure_ascii=False), file=sys.__stdout__, flush=True)
        return
    with _emit_lock:
        if request is None or request is not _request or request.ended:
            return
        line = json.dumps({**event, "requestId": request.id}, ensure_ascii=False) + "\n"
        request.ended = event["type"] in ("done", "error")
        _server_out.write(line)
        _server_out.flush()


def emit(**event):
    send(_request, event)


def progress_sender():
    """Progress of the current request. Late calls from its engine threads never reach a later one."""
    request = _request
    return lambda message: send(request, dict(type="progress", message=str(message)))


def code_dir(data):
    """Where engine code comes from. data (the request's engineDir) always holds the records.

    The historical v1 directory is a data directory only. Set CZKAWKA_ENGINE_DIR to run its code.
    """
    override = os.environ.get(ENGINE_ENV)
    if override:
        return Path(override).resolve(strict=True)
    bundled = all((BUNDLED / name).is_file() for name in (SHIM, *(m + ".py" for m in ENGINE_MODULES)))
    custom = data.name != Path(HOST).stem and any(
        (data / name).is_file() for name in (HOST, *(m + ".py" for m in ENGINE_MODULES)))
    return BUNDLED if bundled and not custom else data


_loaded = None  # (code directory, sys.path before it was added)


def use_engine(data):
    """Make `import media_tag_engine` etc. resolve to this request's engine, reusing loaded modules."""
    global _loaded
    code = code_dir(data)
    if _loaded is None or _loaded[0] != code:
        if _loaded is not None:
            sys.path[:] = _loaded[1]
            for name in ("organizer_host", *ENGINE_MODULES):
                sys.modules.pop(name, None)
        _loaded = code, list(sys.path)
        sys.path.insert(0, str(code))
    return code


def load_host(directory):
    code = use_engine(directory)
    host = sys.modules.get("organizer_host")
    if host is None:
        path = next((p for p in (code / HOST, code / SHIM) if p.is_file()), BUNDLED / SHIM)
        if not path.is_file():
            path = code / HOST
        loader = importlib.machinery.SourceFileLoader("organizer_host", str(path))
        spec = importlib.util.spec_from_loader(loader.name, loader)
        host = importlib.util.module_from_spec(spec)
        sys.modules[loader.name] = host
        try:
            loader.exec_module(host)
        except BaseException:
            sys.modules.pop(loader.name, None)
            raise
    return bind_host(host, directory)


def bind_host(host, data):
    # Records, disk priority and self-protection follow the data directory, not the code.
    host.BASE = data
    host.PRIORITY_FILE = data / "磁盘优先级.txt"
    return host


def load_engine(directory):
    host = load_host(directory)
    import media_tag_engine
    return host, media_tag_engine


def strings(task, key):
    values = task.get(key)
    if values is None:
        return []
    if not isinstance(values, list) or any(not isinstance(p, str) or not p.strip() for p in values):
        raise ValueError(f"{key} 必须是有效路径列表")
    return values


def search_keys(engine):
    path = engine / "整理记录" / "搜索API配置.json"
    if not path.is_file():
        return {}
    try:
        # Reuse the engine's storage format when available (including protected keys).
        if (use_engine(engine) / "smart_intake_engine.py").is_file():
            import smart_intake_engine
            loader = getattr(smart_intake_engine, "load_search_api_keys", None)
        else:
            loader = None
        data = loader(path) if loader else json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        # Malformed/unreadable credentials must never break local enrichment.
        return {}
    if not isinstance(data, dict):
        return {}
    return {source: data[source].strip() for source in ("serper", "tavily")
            if isinstance(data.get(source), str) and data[source].strip()}


def similarity(task, key, default):
    value = task.get(key)
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not -1 <= value <= 1:
        raise ValueError(f"{key} 超出范围")
    return float(value)


def flag(task, key, default=False):
    value = task.get(key)
    if value is None:
        return default
    if not isinstance(value, bool):
        raise ValueError(f"{key} 必须是布尔值")
    return value


def call_compatible(fn, *args, **kwargs):
    # Do not retry a mutating task on TypeError from inside the engine.
    params = inspect.signature(fn).parameters
    if not any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
        missing = [label for name, label in (("female_only", "仅女性"), ("auto_name", "自动命名"),
                                             ("unnamed_only", "仅扫无名"))
                   if kwargs.get(name) and name not in params]
        if missing:
            kwargs["report"]("旧版引擎暂不支持" + "、".join(missing) + "，将按旧版规则扫描")
        kwargs = {k: v for k, v in kwargs.items() if k in params}
    return fn(*args, **kwargs)


@contextlib.contextmanager
def cancellation(cancel_path):
    cancel = threading.Event()
    if cancel_path:
        marker = Path(cancel_path)

        def watch():
            while not cancel.wait(0.1):
                if marker.is_file():
                    cancel.set()

        if marker.is_file():
            cancel.set()
        else:
            threading.Thread(target=watch, daemon=True).start()
    try:
        yield cancel
    finally:
        cancel.set()


def search_redactor(keys, session_keys=None):
    """Match the engine's per-source key resolution without changing which sources are enabled."""
    resolve = getattr(sys.modules.get("smart_intake_engine"), "_resolve_api_keys", None)
    raw = set()
    for source in ("serper", "tavily"):
        if callable(resolve):
            raw.update(resolve(source, keys))
        # A provider error may echo a fallback credential even if the configured
        # pool currently takes precedence. Mask both without enabling either.
        for pool in (keys.get(source, ""), os.environ.get(source.upper() + "_API_KEY", "")):
            raw.update(key.strip() for key in re.split(r"[\r\n,;]+", pool) if key.strip())
    secrets = sorted({s for key in raw for s in (key, quote(key, safe=""), quote_plus(key))},
                     key=len, reverse=True)

    def redact(value):
        if isinstance(value, (list, tuple)):
            return [redact(item) for item in value]
        if isinstance(value, dict):
            return {redact(k): redact(v) for k, v in value.items()}
        if isinstance(value, str):
            for key in secrets:
                value = value.replace(key, "[redacted]")
            for key in session_keys or ():
                value = value.replace(key, "[redacted]")
        return value

    return redact


def lazy_chat_factory(engine, cancel, session_keys, host=None):
    # The engine decides whether Chat4B is needed and owns the batch ExitStack.
    failed = False

    @contextlib.contextmanager
    def session():
        nonlocal failed
        if cancel.is_set():
            raise InterruptedError("已取消")
        if failed:
            raise RuntimeError("本次任务已停用 Chat4B")
        with contextlib.ExitStack() as stack:
            try:
                provider = host if host is not None else load_host(engine)
                live = stack.enter_context(provider.local_ai_session(cancel_event=cancel))
                if isinstance(live, (tuple, list)) and len(live) == 2 and isinstance(live[1], str) and live[1]:
                    session_keys.update((live[1], quote(live[1], safe=""), quote_plus(live[1])))
            except Exception:
                # The engine keeps its rule verdict on errors. Avoid retrying a failed
                # startup for every pair or leaking host exception details in progress.
                failed = True
                if cancel.is_set():
                    raise InterruptedError("已取消") from None
                raise RuntimeError("本地 Chat4B 启动失败，保留规则判断结果") from None
            yield live

    return session


def release_year_task(host, tags, engine, db, paths, task, report, cancel_path):
    backfill = getattr(tags, "backfill_release_years", None)
    if not callable(backfill):
        raise RuntimeError("当前引擎版本不支持批量补全发行年份，请升级引擎")
    web = flag(task, "allowWeb")
    with cancellation(cancel_path) as cancel:
        if cancel.is_set():
            return dict(cancelled=True, total=len(paths))
        keys = search_keys(engine) if web else {}
        if web and not keys:
            report("未配置搜索 API Key，仅使用本地 NFO 和缓存补全发行年份")
        redact = search_redactor(keys)

        def progress(done, total, message):
            report(redact(f"{done}/{total} {message}"))

        options = {"web_api_keys": keys} if web else {}
        try:
            stats = backfill(host, db, paths, allow_web=bool(keys), progress_cb=progress,
                             cancel_event=cancel, **options)
        except Exception as exc:
            if not cancel.is_set():
                raise RuntimeError(redact(str(exc) or type(exc).__name__)) from None
            stats = {}
        if cancel.is_set():
            stats["cancelled"] = True
        stats.setdefault("total", len(paths))
        return redact(camel_result(stats))


def release_year_payload(stats):
    return {k: stats.get(k, 0) for k in
            ("total", "updated", "nfoFilled", "cacheFilled", "webFilled", "skipped", "failed")}


def video_attributes_task(host, tags, db, paths, task, report, cancel_path):
    scan = getattr(tags, "scan_video_attributes", None)
    if not callable(scan):
        raise RuntimeError("当前引擎版本不支持字幕与有码/无码状态扫描，请升级引擎")

    def progress(done, total, message):
        report(f"{done}/{total} {message}")

    with cancellation(cancel_path) as cancel:
        if cancel.is_set():
            return dict(cancelled=True, total=len(paths))
        try:
            stats = scan(host, db, paths, check_embedded=flag(task, "checkEmbedded", True),
                         check_hardsub=flag(task, "checkHardsub"), overwrite=flag(task, "overwrite"),
                         progress_cb=progress, cancel_event=cancel)
        except Exception:
            if not cancel.is_set():
                raise
            stats = {}
        if cancel.is_set():
            stats["cancelled"] = True
        stats.setdefault("total", len(paths))
        return camel_result(stats)


def video_attributes_payload(stats):
    return {k: stats.get(k, 0) for k in
            ("total", "updated", "hasSubtitle", "noSubtitle", "censored", "uncensored",
             "unknownMosaic", "skipped", "failed")}


def subtitle_task(host, tags, engine, db, paths, task, report, cancel_path):
    web = flag(task, "allowWeb", True)
    whisper = flag(task, "localWhisper", True)
    translate = flag(task, "translateZh", True)
    overwrite = flag(task, "overwrite")
    if not web and not whisper:
        raise ValueError("请至少启用联网搜索或本地 Whisper 生成字幕")
    generate = getattr(tags, "generate_subtitles", None)
    if not callable(generate):
        raise RuntimeError("当前引擎版本不支持字幕搜索与生成，请升级引擎")
    params = inspect.signature(generate).parameters
    options = dict(allow_web=web, local_whisper=whisper, translate_zh=translate, overwrite=overwrite)
    if not any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
        # An older engine must not silently re-enable a disabled source or translation.
        defaults = dict(allow_web=True, local_whisper=True, translate_zh=True, overwrite=False)
        if any(k not in params and v != defaults[k] for k, v in options.items()):
            raise RuntimeError("当前引擎不支持指定的字幕选项，请升级引擎")
    with cancellation(cancel_path) as cancel:
        if cancel.is_set():
            return dict(cancelled=True, total=len(paths))
        keys = search_keys(engine) if web else {}
        if web:
            options["web_api_keys"] = keys
        session_keys = set()
        redact = search_redactor(keys, session_keys)

        def progress(*parts):
            report(redact(" ".join(map(str, parts))))

        options["report" if "report" in params and "progress_cb" not in params else "progress_cb"] = progress
        if translate:
            factory = lazy_chat_factory(engine, cancel, session_keys, host)
            session = None
            attempted = False

            def chat_session():
                nonlocal attempted, session
                if cancel.is_set():
                    raise InterruptedError("已取消")
                if not attempted:
                    attempted = True
                    try:
                        session = stack.enter_context(factory())
                    except InterruptedError:
                        raise
                    except RuntimeError:
                        progress("本地 Chat4B 启动失败，保留原语言字幕")
                return contextlib.nullcontext(session)

            options["chat_session_factory" if "chat_session_factory" in params else "chat_session"] = chat_session
        try:
            with contextlib.ExitStack() as stack:
                stats = call_compatible(generate, host, db, paths, cancel_event=cancel, **options)
        except Exception as exc:
            if not cancel.is_set():
                raise RuntimeError(redact(str(exc) or type(exc).__name__)) from None
            stats = {}
        if cancel.is_set():
            stats["cancelled"] = True
        stats = camel_result(stats)
        stats.setdefault("total", len(paths))
        stats["subtitlePaths"] = [str(p) for p in (stats.get("subtitlePaths") or [])[:50]]
        return redact(stats)


def subtitle_payload(stats):
    counts = {k: stats.get(k, 0) for k in ("total", "webFound", "generated", "skipped", "failed")}
    return dict(counts, subtitlePaths=stats.get("subtitlePaths", []))


def identity_task(fn, engine, task, report, cancel_path, *args, **kwargs):
    if not callable(fn):
        raise RuntimeError("当前引擎不支持此任务，请先升级本地媒体和人脸引擎")
    kind = task["kind"]
    fetch = kind in ("face_fetch_avatars", "face_fetch_profiles")
    allow_web = fetch or kind == "lookup_unnamed_person" or flag(task, "allowWeb")
    if fetch:
        params = inspect.signature(fn).parameters
        if not any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
            # Never silently widen a targeted refresh to all named people.
            if any(key not in params and value for key, value in kwargs.items()):
                raise RuntimeError("当前引擎不支持指定人物或覆盖已有资料，请先升级人脸引擎")
    else:
        kwargs["allow_web"] = allow_web
    if kind == "media_identify":
        use_avscan = flag(task, "useAvscan", True)
        if "use_avscan" in inspect.signature(fn).parameters:
            # Offline always wins, even for an engine that only checks use_avscan.
            kwargs["use_avscan"] = allow_web and use_avscan
    keys = search_keys(engine) if allow_web else {}
    session_keys = set()
    redact = search_redactor(keys, session_keys)
    with cancellation(cancel_path) as cancel:
        if cancel.is_set():
            return {"cancelled": True}
        if allow_web and kind in ("face_find_duplicates", "face_fetch_profiles"):
            params = inspect.signature(fn).parameters
            session_arg = "chat_session_factory" if "chat_session_factory" in params else "chat_session"
            kwargs[session_arg] = lazy_chat_factory(engine, cancel, session_keys)
        try:
            stats = call_compatible(fn, *args, **kwargs, web_api_keys=keys,
                                    report=lambda message: report(redact(str(message))), cancel_event=cancel)
        except Exception as exc:
            raise RuntimeError(redact(str(exc) or type(exc).__name__)) from None
        if isinstance(stats, list) and task["kind"] == "media_identify":
            stats = {"items": stats}
        if cancel.is_set():
            stats["cancelled"] = True
        return redact(stats)


def camel_result(value):
    if isinstance(value, list):
        return [camel_result(item) for item in value]
    if isinstance(value, dict):
        return {re.sub(r"_([a-z])", lambda m: m[1].upper(), key): camel_result(item)
                for key, item in value.items()}
    return value


MANUAL_FACE_TASKS = ("extract_face_candidates", "commit_manual_faces")
AVATAR_TASKS = {"search_person_avatars": "search_person_avatar_candidates",
                "apply_person_avatar": "apply_person_avatar_candidate"}


def person_avatar_task(face_engine, engine, db, task, report, cancel_path):
    kind, person_id = task["kind"], task.get("personId")
    fn = getattr(face_engine, AVATAR_TASKS[kind], None)
    if not callable(fn):
        raise ValueError("当前人脸引擎不支持选择联网头像，请升级 face_engine.py")
    if type(person_id) is not int or person_id <= 0:
        raise ValueError("人物 ID 必须为正整数")
    searching = kind == "search_person_avatars"
    with cancellation(cancel_path) as cancel:
        if cancel.is_set():
            return {"cancelled": True}
        if searching:
            limit, extra = task.get("limit"), task.get("queryExtra")
            if limit is not None and (type(limit) is not int or limit <= 0):
                raise ValueError("limit 必须为正整数")
            if extra is not None and not isinstance(extra, str):
                raise ValueError("补充关键词必须为字符串")
            keys = search_keys(engine)
            options = dict(web_api_keys=keys, limit=8 if limit is None else limit, query_extra=extra or "")
        else:
            data, vector, quality = task.get("dataUrl"), task.get("vecB64"), task.get("quality")
            if not all(isinstance(value, str) and value.strip() for value in (data, vector)):
                raise ValueError("请选择有效的备选头像")
            if quality is not None and (type(quality) not in (int, float) or not math.isfinite(quality)):
                raise ValueError("头像质量分无效")
            keys = {}
            options = dict(data_url=data, vec_b64=vector, quality=0.9 if quality is None else quality)
        redact = search_redactor(keys)
        if cancel.is_set() or (cancel_path and Path(cancel_path).is_file()):
            return {"cancelled": True}
        try:
            result = call_compatible(fn, db, person_id, **options, cancel_event=cancel,
                                     report=lambda message: report(redact(str(message))))
        except Exception as exc:
            raise RuntimeError(redact(str(exc) or type(exc).__name__)) from None
        # A late cancellation cannot undo a committed cover update.
        if searching and (cancel.is_set() or (cancel_path and Path(cancel_path).is_file())):
            return {"cancelled": True}
        return camel_result(redact(result))


def manual_face_task(face_engine, engine, db, task, report, cancel_path):
    kind = task["kind"]
    fn = getattr(face_engine, kind, None)
    if not callable(fn):
        raise ValueError("当前人脸引擎不支持手动提取人脸，请升级 face_engine.py")
    path = task.get("path")
    if not isinstance(path, str) or not path.strip():
        raise ValueError("请选择媒体文件")
    with cancellation(cancel_path) as cancel:
        if cancel.is_set():
            return {"cancelled": True}
        if kind == "extract_face_candidates":
            frames = task.get("maxFrames")
            timestamps = task.get("timestamps")
            if frames is not None and (type(frames) is not int or frames <= 0):
                raise ValueError("maxFrames 必须为正整数")
            if timestamps is not None and (not isinstance(timestamps, list) or any(
                    type(t) not in (float, int) or not math.isfinite(t) or t < 0 for t in timestamps)):
                raise ValueError("timestamps 必须是非负秒数列表")
            args = (path,)
            # Without an index path, a missing model drive must fall back to the data directory
            # and not to the read-only bundled engine.
            options = dict(max_frames=12 if frames is None else frames, timestamps=timestamps,
                           model_base=engine)
            if task.get("autoExpand") is not None:
                options["auto_expand"] = flag(task, "autoExpand")
            radius = task.get("burstRadius")
            if radius is not None:
                if type(radius) not in (int, float) or not math.isfinite(radius) or radius < 0:
                    raise ValueError("burstRadius 必须是非负秒数")
                options["burst_radius"] = float(radius)
        else:
            person_id = task.get("personId")
            if type(person_id) is not int or person_id <= 0:
                raise ValueError("人物 ID 必须为正整数")
            selected = task.get("candidates")
            if not isinstance(selected, list) or not selected:
                raise ValueError("请先选择人脸")
            candidates = [dict(id=c["id"], frame_sec=c["frameSec"], bbox=c["bbox"],
                               det_score=c["detScore"], quality=c["quality"], gender=c.get("gender"),
                               data_url=c["dataUrl"], vec_b64=c["vecB64"]) for c in selected]
            args = (db, person_id, path, candidates)
            options = dict(set_cover=flag(task, "setCover"))
        host = load_host(engine)
        if cancel.is_set() or (cancel_path and Path(cancel_path).is_file()):
            return {"cancelled": True}
        result = call_compatible(fn, host, *args, **options, report=report, cancel_event=cancel)
        # A completed write must not look like a cancelled request that is safe to retry.
        if cancel.is_set() and kind == "extract_face_candidates":
            return {"cancelled": True}
        return camel_result(result)


def face_payload(task, stats):
    if task.get("kind") in AVATAR_TASKS or task.get("kind") == "lookup_unnamed_person":
        person_id = task.get("personId")
        person_id = person_id if type(person_id) is int else 0
        if task["kind"] == "lookup_unnamed_person":
            return dict(personId=person_id, candidates=stats.get("candidates") or [],
                        codesChecked=stats.get("codesChecked") or 0)
        if task["kind"] == "search_person_avatars":
            return dict(personId=person_id, name=stats.get("name") or "", candidates=stats.get("candidates") or [])
        return dict(personId=person_id, coverFaceId=stats.get("coverFaceId"))
    if task.get("kind") == "extract_face_candidates":
        return dict(path=stats.get("path", task.get("path", "")), duration=stats.get("duration", 0),
                    candidates=stats.get("candidates", []),
                    **{k: stats[k] for k in ("roundsUsed", "framesChecked") if k in stats})
    if task.get("kind") == "commit_manual_faces":
        return dict(added=stats.get("added", 0), personId=stats.get("personId", task.get("personId", 0)),
                    coverFaceId=stats.get("coverFaceId"), faceIds=stats.get("faceIds", []))
    return {}


def face_task(engine, db, task, paths, roots, report, cancel_path):
    kind = task["kind"]
    if not (use_engine(engine) / "face_engine.py").is_file():
        raise FileNotFoundError("引擎目录中未找到 face_engine.py")
    import face_engine
    if kind in AVATAR_TASKS:
        return person_avatar_task(face_engine, engine, db, task, report, cancel_path)
    if kind in MANUAL_FACE_TASKS:
        return manual_face_task(face_engine, engine, db, task, report, cancel_path)
    if kind == "face_find_duplicates":
        if task.get("scope") not in (None, "roots"):
            raise ValueError("查同人只支持全库")
        return identity_task(getattr(face_engine, "find_duplicate_persons", None), engine, task,
                             report, cancel_path, db, min_sim=similarity(task, "minSim", 0.38))
    if kind == "lookup_unnamed_person":
        person_id = task.get("personId")
        if type(person_id) is not int or person_id <= 0:
            raise ValueError("人物 ID 必须为正整数")
        fn = getattr(face_engine, "lookup_unnamed_person_name", None)
        params = inspect.signature(fn).parameters if callable(fn) else {}
        keyword_only = "person_id" in params and params["person_id"].kind == inspect.Parameter.KEYWORD_ONLY
        args = (db,) if keyword_only else (db, person_id)
        options = {"person_id": person_id} if keyword_only else {}
        result = identity_task(fn, engine, task, report, cancel_path, *args, **options)
        return camel_result(result)
    if kind in ("face_fetch_avatars", "face_fetch_profiles"):
        if task.get("scope") not in (None, "roots"):
            raise ValueError("获取资料只支持按人物指定范围")
        ids = task.get("personIds")
        if ids is not None and (not isinstance(ids, list) or any(type(i) is not int or i <= 0 for i in ids)):
            raise ValueError("personIds 必须是正整数列表")
        api = "fetch_person_profiles" if kind == "face_fetch_profiles" else "fetch_person_avatars"
        return identity_task(getattr(face_engine, api, None), engine, task,
                             report, cancel_path, db, person_ids=ids or None, overwrite=flag(task, "overwrite"))
    if kind == "face_auto_name":
        if task.get("scope") not in (None, "roots"):
            raise ValueError("自动命名只支持全库")
        return identity_task(getattr(face_engine, "auto_name_persons", None), engine, task,
                             report, cancel_path, db, host=load_host(engine))
    if kind == "face_search":
        image = Path(task.get("imagePath") or "")
        if not image.is_file() or image.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp", ".bmp"):
            raise ValueError("请选择有效的参考照片")
        limit = task.get("limit")
        if limit is None:
            limit = 200
        if type(limit) is not int or limit < 0:
            raise ValueError("limit 必须是非负整数")
        minimum = similarity(task, "minSim", 0.42)
        report("正在提取参考人脸并匹配索引")
        result = face_engine.search_by_face_image(db, image, roots=roots or None,
                                                min_sim=minimum, limit=limit)
        hits = []
        if result.get("ok", True) and not result.get("error"):
            for row in result.get("matches", []):
                score = float(row["similarity"])
                frame = float(row.get("frame_sec") or 0)
                if math.isfinite(score) and math.isfinite(frame) and score >= minimum:
                    hits.append(dict(contentKey=row["content_key"], similarity=score,
                                     frameSec=frame, thumbPath=str(row.get("thumb_path") or "")))
        hits = hits[:limit]
        return dict(ok=result.get("ok", True), error=result.get("error"),
                    matches=hits, summary=f"匹配到 {len(hits)} 个文件")

    threshold = similarity(task, "clusterThreshold", 0.48)
    if kind == "face_recluster" and task.get("scope") not in (None, "roots"):
        raise ValueError("重新聚类只支持全库")

    with cancellation(cancel_path) as cancel:
        if cancel.is_set():
            return {"cancelled": True}
        if kind == "face_refresh_covers":
            if task.get("scope") not in (None, "roots"):
                raise ValueError("重评本地封面只支持全库")
            refresh = getattr(face_engine, "refresh_local_covers", None)
            if not callable(refresh):
                raise ValueError("当前人脸引擎不支持重评本地封面，请升级 face_engine.py")
            report("正在重评未锁定的本地封面")
            stats = call_compatible(refresh, db, report=report, cancel_event=cancel)
        elif kind == "face_enroll":
            if task.get("scope") not in (None, "roots"):
                raise ValueError("建档不支持选中或筛选范围")
            enroll = getattr(face_engine, "enroll_known_actors", None)
            if not callable(enroll):
                raise ValueError("当前人脸引擎不支持演员建档，请升级 face_engine.py")
            root = (task.get("actorRoot") or "").strip()
            samples = task.get("samplesPerActor")
            if samples is None:
                samples = 3
            if type(samples) is not int or samples < 1:
                raise ValueError("每位演员至少需要一个样本")
            report("正在建立已知演员人脸库")
            stats = call_compatible(
                enroll, load_host(engine), db, actor_root=Path(root) if root else None,
                samples_per_actor=samples, female_only=flag(task, "femaleOnly", True),
                report=report, cancel_event=cancel)
        elif kind == "face_recluster":
            report("正在重新聚类，保留已命名人物")
            stats = face_engine.cluster_faces(db, threshold=threshold, preserve_named=True,
                                              report=report, cancel_event=cancel)
        else:
            stats = call_compatible(
                face_engine.scan_faces, load_host(engine), db, file_paths=paths or None,
                roots=roots or None, thumb_dir=db.parent / "人脸头像",
                cluster_threshold=threshold, report=report, cancel_event=cancel,
                unnamed_only=flag(task, "unnamedOnly", True),
                female_only=flag(task, "femaleOnly", True), auto_name=flag(task, "autoName", True))
        if cancel.is_set():
            stats["cancelled"] = True
        return stats


DEDUP_TASKS = {"dedup_scan", "dedup_ai_analyze", "dedup_compare", "dedup_execute", "dedup_restore"}
JOURNALS = ("整理流水.csv", "执行流水.csv", "语义隔离流水.csv")
SNAPSHOT = "查重快照.json"


def dedup_groups(host, groups):
    buses = {}
    result = []
    for i, g in enumerate(groups, 1):
        host.group_buses(g, buses)
        items = []
        for (p, stamp), (rank, depth) in zip(g["files"].items(), g["scores"], strict=True):
            drive = p.drive.upper()
            items.append(dict(path=str(p), name=p.name, drive=drive, bus=buses[drive],
                              folderClass=("临时/下载", "普通", "具体分类")[rank],
                              depth=depth, mtime=stamp[3] / 1e9, size=stamp[2], isKeep=p == g["keep"]))
        result.append(dict(id=g.get("id", i), size=items[0]["size"], crossDrive=host.cross_drive(g),
                           nearProgram=g["portable"], aiStatus=g.get("ai_status") or "规则",
                           aiCategory=g.get("ai_category", ""), aiReason=g.get("ai_reason", ""),
                           selected=g["selected"], keepIndex=list(g["files"]).index(g["keep"]), files=items))
    return result


def records_dir(host, create=False):
    records = host.BASE / "整理记录"
    if create:
        records.mkdir(exist_ok=True)
    host.clean(records)
    if records.resolve(strict=True) != records:
        raise ValueError("整理记录目录异常")
    return records


def batch_dir(host, raw):
    records = records_dir(host)
    out = Path(raw)
    if out.parent != records or not out.is_dir():
        raise ValueError("批次目录越界")
    host.clean(out)
    if out.resolve(strict=True) != out:
        raise ValueError("批次目录异常")
    return out


def regular(host, path):
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_file_attributes & host.UNSAFE:
        raise ValueError(f"拒绝异常文件或链接：{path}")
    return st


def dedup_scan(host, task, report):
    mode = task.get("fileType") or "全部文件"
    if mode not in host.FILE_TYPE_MODES:
        raise ValueError("不支持的查重文件类型")
    roots = list(map(Path, strings(task, "roots")))
    if not roots:
        raise ValueError("请先选择扫描目录")
    out = records_dir(host, True) / datetime.now().strftime("查重_%Y%m%d_%H%M%S_%f")
    out.mkdir()
    with host.pinned_directory(out):
        groups = host.scan(roots, out, report, host.load_priority(), file_type=mode)
        report("4/4  保存查重结果", f"共 {len(groups)} 组")
        host.export(groups, out, "预览.csv")
        payload = dedup_groups(host, groups)
        # JS timestamps cannot preserve nanoseconds or file IDs. Keep the exact v1 stamps locally.
        snapshot = [dict(files={str(p): stamp for p, stamp in g["files"].items()},
                         portable=g["portable"], hash=g["hash"],
                         buses={f["drive"]: f["bus"] for f in item["files"]})
                    for g, item in zip(groups, payload, strict=True)]
        with (out / SNAPSHOT).open("x", encoding="utf-8") as f:
            json.dump(dict(roots=[str(r.resolve(strict=True)) for r in roots], groups=snapshot),
                      f, ensure_ascii=False)
    return dict(outDir=str(out), groups=payload,
                summary=f"扫描完成，共 {len(groups)} 组重复文件，排除 {groups.protected_count} 个受保护目录")


def group_from_request(host, item, priority, snapshot=None, roots=None):
    files = {}
    risk = {}
    index = item["keepIndex"]
    if type(index) is not int or not 0 <= index < len(item["files"]) or len(item["files"]) < 2:
        raise ValueError("保留项序号无效")
    for member in item["files"]:
        p = Path(member["path"])
        if (not p.is_absolute() or p.drive.startswith("\\") or ".." in p.parts or
                host.internal_path(p) or (roots and not any(p.is_relative_to(r) for r in roots))):
            raise ValueError("文件超出扫描范围")
        stamp = host.check(p)
        if p in files or p.resolve(strict=True) != p or host.protected(p.parent, risk):
            raise ValueError("重复路径、受保护目录或路径异常")
        if (stamp[2] != member["size"] or abs(stamp[3] / 1e9 - member["mtime"]) > 1e-6 or
                (snapshot and list(stamp) != snapshot["files"].get(str(p)))):
            raise ValueError("扫描后文件已变化，请重新扫描")
        files[p] = stamp
    rule, scores = host.rank(files, priority)
    keep = list(files)[index]
    return dict(id=item["id"], files=files, keep=keep, rule_keep=rule, scores=scores,
                portable=snapshot["portable"] if snapshot else any(host.portable_context(p, risk) for p in files),
                hash=snapshot["hash"] if snapshot else "", selected=item["selected"] is True,
                ai_status=item["aiStatus"], ai_category=item["aiCategory"], ai_reason=item["aiReason"],
                manual=item["aiStatus"] == "人工")


def dedup_compare(host, task):
    paths = [Path(task[key]) for key in ("pathA", "pathB")]
    for p in paths:
        if not p.is_absolute() or p.drive.startswith("\\") or ".." in p.parts:
            raise ValueError("请选择本地图片")
        host.clean(p)
        regular(host, p)
        if p.suffix.lower() not in host.SEM_IMG_EXTS | host.SEM_RAW_EXTS:
            raise ValueError("图片类型不支持")
    cache = {}
    diff = host.compare_image_pair_fine(*paths, mem_cache=cache)
    if diff["verdict"] == "unknown":
        raise ValueError(diff["detail"])

    def preview(p):
        # Render exactly the EXIF-oriented frame measured by v1, including embedded RAW previews.
        cached = cache.get(str(p).casefold())
        if cached:
            im = host.PILImage.fromarray(cached[0])
        else:
            with host.PILImage.open(p) as src:
                im = host.PILImageOps.exif_transpose(src).convert("RGB")
        im.thumbnail((768, 768))
        buffer = io.BytesIO()
        im.save(buffer, "JPEG", quality=88)
        return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")

    x, y, right, bottom = [max(0., min(1., float(v))) for v in diff["box"]]
    box = dict(x=x, y=y, w=right-x, h=bottom-y) if diff["G"] or diff["L"] or diff["E"] else None
    return dict(verdict=diff["verdict"], reason=diff["detail"], globalDiff=diff["G"],
                maxBlockDiff=diff["L"], edgeDiff=diff["E"], box=box,
                previewA=preview(paths[0]), previewB=preview(paths[1]))


def find_snapshot(host, task, selected):
    roots = list(map(Path, strings(task, "roots")))
    if not roots:
        raise ValueError("缺少原扫描目录")
    for r in roots:
        if not r.is_absolute() or r.drive.startswith("\\") or ".." in r.parts:
            raise ValueError("扫描范围无效")
        host.clean(r)
    roots = {r.resolve(strict=True) for r in roots}
    dirs = ([batch_dir(host, task["outDir"])] if task.get("outDir") else
            sorted(records_dir(host).glob("查重_*"), reverse=True))
    for out in dirs:
        if not out.is_dir() or out.lstat().st_file_attributes & host.UNSAFE or not (out / SNAPSHOT).is_file():
            continue
        batch_dir(host, out)
        regular(host, out / SNAPSHOT)
        saved = json.loads((out / SNAPSHOT).read_text(encoding="utf-8"))
        if roots != set(map(Path, saved["roots"])):
            continue
        groups = saved["groups"]
        if all(type(g["id"]) is int and 1 <= g["id"] <= len(groups) and
               len(g["files"]) == len(groups[g["id"]-1]["files"]) and
               set(groups[g["id"]-1]["files"]) == {f["path"] for f in g["files"]} for g in selected):
            return out, groups, roots
    raise ValueError("未找到匹配的查重快照，请重新扫描")


def read_rows(host, path):
    regular(host, path)
    with path.open(encoding="utf-8-sig", newline="") as f:
        yield from csv.DictReader(f, strict=True)


def _path_key(path):
    return os.path.normpath(str(path)).casefold()


def _columns(conn, table):
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def _refresh_paths(conn, keys, tables):
    """Refresh the path tokens once per affected key, preserving all non-path FTS fields."""
    if not keys or not tables.intersection(("media_fts", "media_search_fts")):
        return
    conn.execute("CREATE TEMP TABLE touched(key TEXT PRIMARY KEY)")
    conn.executemany("INSERT INTO touched VALUES(?)", ((k,) for k in keys))
    paths = {key: {} for key in keys}
    meta = _columns(conn, "media_meta")
    for table, field in (("media_meta", "full_path"), ("content_files", "path"),
                         ("media_files", "path"), ("files", "path")):
        cols = _columns(conn, table)
        if field not in cols:
            field = "full_path" if "full_path" in cols else "file_path"
        if not {"content_key", field} <= cols:
            continue
        for key, path in conn.execute(f"SELECT content_key,{field} FROM {table} "
                                      "WHERE content_key IN (SELECT key FROM touched)"):
            if path:
                paths[key].setdefault(_path_key(path), path)
    for table in ("media_fts", "media_search_fts"):
        cols = _columns(conn, table)
        if not {"content_key", "full_path"} <= cols:
            continue
        rows = list(conn.execute(f"SELECT rowid,content_key FROM {table} "
                                 "WHERE content_key IN (SELECT key FROM touched)"))
        conn.executemany(f"UPDATE {table} SET full_path=? WHERE rowid=?",
                         (("\n".join(paths[k].values()), rid) for rid, k in rows))
        if "content_key" not in meta:
            continue
        # Previously unindexed metadata uses the same stable rowid as media_tag_engine.
        fields = [c for c in ("code", "actor", "title", "caption", "plot_summary") if c in cols & meta]
        names = ["rowid", "content_key", "full_path", *fields]
        values = ["?", "content_key", "?", *fields]
        if "tags_text" in cols and {"tag", "content_key"} <= _columns(conn, "media_tags"):
            names.append("tags_text")
            values.append("(SELECT group_concat(tag,' ') FROM (SELECT DISTINCT tag FROM media_tags "
                          "WHERE content_key=media_meta.content_key))")
        for key in keys.difference(k for _, k in rows):
            rid = int.from_bytes(hashlib.sha256(key.encode("utf-8", "surrogatepass")).digest()[:8], "big") >> 1
            conn.execute(f"INSERT INTO {table}({','.join(names)}) SELECT {','.join(values)} "
                         "FROM media_meta WHERE content_key=?", (rid, "\n".join(paths[key].values()), key))


def _path_values(cols, field, path):
    values = {field: str(path)}
    if "path_key" in cols:
        values["path_key"] = _path_key(path)
    if "name" in cols:
        values["name"] = path.name
    if "rel_path" in cols:
        values["rel_path"] = path.name
    if cols.intersection(("size", "mtime_ns", "mtime")):
        st = path.stat()
        for name in ("size", "mtime_ns", "mtime"):
            if name in cols:
                values[name] = getattr(st, "st_" + name)
    return values


def _restored_key(host, original):
    # Old batches may predate indexing, or both paths may have disappeared from
    # content_files. Use the host's fingerprint format without creating an index.
    st = original.stat()
    quick = host.content_fingerprint(original, st)
    ext = original.suffix.lower()
    family = "image" if ext in host.SEM_IMG_EXTS else "video" if ext in host.SEM_VID_EXTS else ext
    key = f"v2:{family}:{quick}"
    if quick.startswith("s:"):
        identity = (st.st_dev, st.st_ino, st.st_mtime_ns, str(original).casefold())
        key += "|" + hashlib.sha256(repr(identity).encode("utf-8", "surrogatepass")).hexdigest()
    return key


def _sync_table(conn, table, changes, restore, touched, saved, host):
    cols = _columns(conn, table)
    field = next((f for f in ("full_path", "path", "file_path") if f in cols), None)
    if not field:
        return
    metadata = table in ("media_meta", "media_faces", "face_embeddings")
    if restore and metadata:
        return
    meta_key = restore and table == "content_files" and {"full_path", "content_key"} <= _columns(conn, "media_meta")
    key_col = "content_key" if "content_key" in cols else "NULL"
    lookup = "path_key" if "path_key" in cols else f"path_norm({field})"
    rows = {}
    for rid, path, key in conn.execute(f"SELECT rowid,{field},{key_col} FROM {table} "
                                       f"WHERE {lookup} IN (SELECT path FROM wanted)"):
        rows.setdefault(_path_key(path), []).append((rid, key))

    for original, keep, box in changes:
        src, dst = _path_key(original), _path_key(keep)
        if src == dst:
            continue
        old, retained = rows.get(src, []), rows.get(dst, [])
        if restore:
            if old:
                continue
            # A large duplicate may have had its own sampled content key. Prefer it
            # over the retained file's key, even if the retained file has since moved.
            key = saved.get((_path_key(box), src)) if table == "content_files" else None
            if not key and retained:
                key = retained[0][1]
            if not key and meta_key:
                match = conn.execute("SELECT content_key FROM media_meta WHERE full_path=? COLLATE NOCASE LIMIT 1",
                                     (str(keep),)).fetchone()
                key = match[0] if match else None
            if not key and table == "content_files" and "content_key" in cols and host:
                key = _restored_key(host, original)
            if not key and not retained:
                continue
            values = _path_values(cols, field, original)
            if "content_key" in cols:
                values["content_key"] = key
            if "updated_at" in cols:
                values["updated_at"] = datetime.now().isoformat(timespec="seconds")
            if retained:
                # Copy auxiliary columns (e.g. legacy embedding vectors) in SQLite.
                extra = [c for c in ("model", "kind", "dim", "vec") if c in cols]
                suffix = "".join("," + c for c in extra)
                conn.execute(f"INSERT INTO {table}({','.join(values)}{suffix}) "
                             f"SELECT {','.join('?' for _ in values)}{suffix} FROM {table} WHERE rowid=?",
                             (*values.values(), retained[0][0]))
            else:
                conn.execute(f"INSERT INTO {table}({','.join(values)}) VALUES({','.join('?' for _ in values)})",
                             tuple(values.values()))
            if key:
                touched.add(key)
            continue

        for rid, key in old:
            if key:
                touched.add(key)
                if box and table == "content_files":
                    conn.execute("CREATE TABLE IF NOT EXISTS organizer_quarantine_keys("
                                 "box TEXT PRIMARY KEY, original TEXT NOT NULL, content_key TEXT NOT NULL)")
                    conn.execute("INSERT OR IGNORE INTO organizer_quarantine_keys VALUES(?,?,?)",
                                 (_path_key(box), src, key))
            if not metadata and retained:
                if not box and key and key != retained[0][1]:
                    raise ValueError("目标路径已有不同的索引记录")
                conn.execute(f"DELETE FROM {table} WHERE rowid=?", (rid,))
            else:
                values = _path_values(cols, field, keep)
                assignments = ",".join(name + "=?" for name in values)
                conn.execute(f"UPDATE {table} SET {assignments} WHERE rowid=?", (*values.values(), rid))
                rows.setdefault(dst, []).append((rid, key))


def sync_index_paths(db_path, changes, *, restore=False, host=None):
    """Apply committed (original, destination/keep, optional quarantine path) triples only."""
    if not db_path or not changes:
        return ""
    try:
        db = Path(db_path)
        if not db.is_file():
            return " 警告：未找到主索引，已跳过路径同步。"
        with contextlib.closing(sqlite3.connect(db.resolve().as_uri() + "?mode=rw", uri=True)) as conn, conn:
            conn.create_function("path_norm", 1, lambda p: _path_key(p) if p else None, deterministic=True)
            conn.execute("BEGIN IMMEDIATE")
            tables = {t for t, in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not tables.intersection(("content_files", "media_meta", "media_files", "embeddings",
                                        "media_faces", "face_embeddings")) and not (
                    "files" in tables and "content_key" in _columns(conn, "files")):
                return " 警告：无法识别主索引，已跳过路径同步。"
            conn.execute("CREATE TEMP TABLE wanted(path TEXT PRIMARY KEY)")
            conn.executemany("INSERT OR IGNORE INTO wanted VALUES(?)",
                             ((_path_key(p),) for old, new, _ in changes for p in (old, new)))
            saved, touched = {}, set()
            if restore and "organizer_quarantine_keys" in tables:
                saved = {(b, p): k for b, p, k in conn.execute(
                    "SELECT box,original,content_key FROM organizer_quarantine_keys "
                    "WHERE original IN (SELECT path FROM wanted)")}
            for table in ("content_files", "embeddings", "files", "media_files", "media_meta",
                          "media_faces", "face_embeddings"):
                if table in tables:
                    _sync_table(conn, table, changes, restore, touched, saved, host)
            _refresh_paths(conn, touched, tables)
            if saved:
                conn.executemany("DELETE FROM organizer_quarantine_keys WHERE box=? AND original=?",
                                 ((_path_key(box), _path_key(src)) for src, _, box in changes))
    except Exception as exc:
        return f" 警告：文件操作已完成，主索引路径同步失败，请按流水核对并重建索引（{exc}）。"
    return ""


def dedup_execute(host, task, report, db_path=None):
    selected = [g for g in task["groups"] if g.get("selected") is True]
    if not selected:
        return dict(outDir=task.get("outDir") or "", moved=0, skipped=0, failed=0, summary="未勾选任何组")
    if len({g["id"] for g in selected}) != len(selected):
        raise ValueError("重复的分组编号")
    if any(type(g["keepIndex"]) is not int or not 0 <= g["keepIndex"] < len(g["files"])
           for g in selected):
        raise ValueError("保留项序号无效")
    out, snapshots, roots = find_snapshot(host, task, selected)
    priority = host.load_priority()
    approved, rejected, sizes = [], [], {}
    for item in selected:
        snap = snapshots[item["id"]-1]
        try:
            group = group_from_request(host, item, priority, snap, roots)
            buses = host.group_buses(group, {})
            if buses != snap["buses"]:
                raise ValueError("扫描后磁盘类型发生变化")
            if task.get("allowUsb") is not True and not set(buses.values()) <= {"NVMe", "SATA"}:
                raise ValueError("外接或未知磁盘未获确认")
            if host.cross_drive(group) and buses[group["keep"].drive.upper()] in ("USB", "可移动或未知"):
                raise ValueError("跨盘不可指向外接盘")
            # The UI confirms same-extension copies only. Leave all other members untouched.
            keep = group["keep"]
            group["files"] = {p: s for p, s in group["files"].items() if p.suffix.lower() == keep.suffix.lower()}
            if len(group["files"]) == 1:
                raise ValueError("没有同扩展名副本")
            group["scores"] = [host.score(p) for p in group["files"]]
            group["bulk_buses"] = {p.drive.upper(): buses[p.drive.upper()] for p in group["files"]}
            approved.append(group)
            sizes.update({str(p): st[2] for p, st in group["files"].items()})
        except (ValueError, OSError) as exc:
            paths = list(snap["files"])
            keep = item["files"][item["keepIndex"]]["path"]
            rejected.extend((p, keep, str(exc)) for p in paths if p != keep)

    # Further selections from one scan must never append to a batch that can already be restored.
    if any(os.path.lexists(out / name) for name in (*JOURNALS, "执行计划.csv", "恢复流水.csv")):
        out = records_dir(host) / datetime.now().strftime("隔离_%Y%m%d_%H%M%S_%f")
        out.mkdir()
    with host.pinned_directory(out):
        host.clean(out)
        report("安全隔离", f"正在锁定并复核 {len(approved)} 组的 SHA-256")
        for p, keep, reason in rejected:
            host.journal(out, "跳过未处理项", p, keep, "", "", reason)
        # v1 owns its durable, fsynced write-ahead journal. Preserve it even if the export fails.
        aborted = None
        try:
            host.apply(approved, out)
        except Exception as exc:
            if not (out / "执行流水.csv").is_file():
                raise
            aborted = exc
        rows = list(read_rows(host, out / "执行流水.csv"))
        changes = [(Path(r["原路径"]), Path(r["保留路径"]), Path(r["隔离路径"]))
                   for r in rows if r["状态"] == "已隔离"]
        warning = sync_index_paths(db_path, changes)
        if aborted:
            raise RuntimeError(f"{aborted}{warning}") from aborted
        with (out / "整理流水.csv").open("x", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=[*rows[0], "字节"])
            writer.writeheader()
            for row in rows:
                writer.writerow(dict(row, 字节=sizes.get(row["原路径"], 0)))
            f.flush()
            os.fsync(f.fileno())
    moved = sum(row["状态"] == "已隔离" for row in rows)
    skipped = sum(row["状态"] == "跳过未处理项" for row in rows)
    failed = sum(len(g["files"])-1 for g in approved) + len(rejected) - moved - skipped
    summary = f"已隔离 {moved} 份，跳过 {skipped} 份，失败 {failed} 份。"
    if rejected:
        summary += rejected[0][2]
    summary += warning
    return dict(ok=not failed, moved=moved, skipped=skipped, failed=failed,
                outDir=str(out), summary=summary, error=summary if failed else "")


@contextlib.contextmanager
def exclusive_file(host, p):
    # Pin the exact file we verify. Open the reparse point itself and never replace a destination.
    before = regular(host, p)
    handle = host.win32file.CreateFile(str(p), 0x80010000, 0, None, 3, 0x00200000, None)
    fd = host.msvcrt.open_osfhandle(handle.Detach(), os.O_RDONLY | os.O_BINARY)
    with os.fdopen(fd, "rb") as f:
        actual = os.fstat(fd)
        if not before.st_ino or not os.path.samestat(before, actual) or actual.st_nlink != 1:
            raise ValueError("句柄身份变化")
        yield f


def remove_verified_link(host, f):
    # FileDispositionInfo on the same handle as verify_payload, never unlink by name.
    handle = host.msvcrt.get_osfhandle(f.fileno())
    flag = ctypes.c_ubyte(1)
    fn = ctypes.WinDLL("kernel32", use_last_error=True).SetFileInformationByHandle
    if not fn(ctypes.c_void_p(handle), 4, ctypes.byref(flag), ctypes.sizeof(flag)):
        raise ctypes.WinError(ctypes.get_last_error())


def restore_one(host, out, row, log):
    src, keep = Path(row["原路径"]), Path(row["保留路径"])
    box = Path(row["隔离路径"])
    for p in (src, keep, box):
        if (not p.is_absolute() or p.drive.startswith("\\") or ".." in p.parts or
                any(":" in part or part.endswith((" ", ".")) for part in p.parts[1:])):
            raise ValueError("流水路径无效")
    root = host._TEST_ROOT or Path(src.anchor)
    if (box.parent != root / host.BOX / out.name or not src.is_relative_to(root) or
            src == keep or host.internal_path(src) or src.suffix.lower()[1:] not in host.SAFE or
            box.suffix.lower() != src.suffix.lower() or not re.fullmatch("[0-9a-f]{32}", box.stem)):
        raise ValueError("流水与隔离批次不匹配")
    if not os.path.lexists(box) or os.path.lexists(src):
        raise ValueError("副本不存在或原位已有文件")
    link = Path(str(src) + ".lnk")
    if row.get("快捷方式") and Path(row["快捷方式"]) != link:
        raise ValueError("快捷方式路径异常")
    tmp = src.with_name("~" + uuid.uuid4().hex + ".restore.lnk")
    host.clean(src.parent)
    with contextlib.ExitStack() as stack:
        for folder in (box.parent.parent, box.parent, src.parent):
            stack.enter_context(host.pinned_directory(folder))
            if folder.resolve(strict=True) != folder:
                raise ValueError("目录解析异常")
        if host.protected(src.parent, {}):
            raise ValueError("原目录受保护")
        host.private_batch(box.parent)  # Already pinned and present. Revalidate v1's private ACL.
        f = stack.enter_context(exclusive_file(host, box))
        row["字节"] = os.fstat(f.fileno()).st_size
        digest = row.get("SHA256") or ""
        if not digest:
            proof = re.search(r"副本 SHA256=([0-9a-fA-F]{64})", row.get("说明") or "")
            digest = proof[1] if proof else ""
        if digest and hashlib.file_digest(f, "sha256").hexdigest() != digest.lower():
            raise ValueError("隔离副本哈希不符")
        shortcut = None
        if os.path.lexists(link):
            shortcut = stack.enter_context(exclusive_file(host, link))
            if os.fstat(shortcut.fileno()).st_size > 1024 * 1024:
                raise ValueError("快捷方式大小异常")
            try:
                host.verify_payload(shortcut.read(), keep)
            except Exception as exc:
                raise ValueError("快捷方式已更换或损坏") from exc
        log("准备恢复", row, str(tmp) if shortcut else "")
        if shortcut:
            host.rename_locked(shortcut, tmp)
        try:
            host.rename_locked(f, src)
        except Exception as exc:
            if shortcut:
                try:
                    host.rename_locked(shortcut, link)
                except Exception as rollback:
                    raise host.BatchFailure(f"快捷方式回滚失败，请核对 {tmp}：{rollback}") from exc
            raise
        if shortcut:
            try:
                remove_verified_link(host, shortcut)
            except Exception as exc:
                log("已恢复", row, f"临时链接清理失败，请核对 {tmp}：{exc}")
                raise host.BatchFailure(f"副本已恢复，临时链接清理失败：{tmp}") from exc
        log("已恢复", row)


def dedup_restore(host, task, db_path=None):
    out = batch_dir(host, task["dirPath"])
    entries = {}
    restored = skipped = failed = 0
    changes = []
    history = out / "恢复流水.csv"
    with host.pinned_directory(out), contextlib.ExitStack() as stack:
        for name in JOURNALS:
            if not os.path.lexists(out / name):
                continue
            for row in read_rows(host, out / name):
                if row.get("状态") not in ("已隔离", "已隔离并建链接"):
                    continue
                box = row.get("隔离路径") or row.get("隔离位置")
                if not box or not row.get("原路径") or not row.get("保留路径"):
                    raise ValueError("成功流水缺少必要路径")
                row["隔离路径"] = box
                entries.setdefault((row["原路径"], box), row)
        if not entries:
            return dict(restored=0, skipped=0, failed=0, summary="没有可恢复的隔离记录")
        done = set()
        if os.path.lexists(history):
            done = {(row["原路径"], row["隔离路径"]) for row in read_rows(host, history)
                    if row.get("状态") == "已恢复"}
        stream = stack.enter_context(history.open("a" if history.exists() else "x",
                                                  encoding="utf-8-sig", newline=""))
        writer = csv.writer(stream)
        if not stream.tell():
            writer.writerow(["时间", "状态", "原路径", "隔离路径", "说明", "字节"])

        def log(status, row, detail=""):
            if status == "已恢复":
                changes.append((Path(row["原路径"]), Path(row["保留路径"]), Path(row["隔离路径"])))
            try:
                writer.writerow([datetime.now().isoformat(), status, host.cell(row["原路径"]),
                                 host.cell(row["隔离路径"]), host.cell(detail), row.get("字节", "")])
                stream.flush()
                os.fsync(stream.fileno())
            except Exception as exc:
                raise host.LogFailure("恢复流水写入失败，请核对原位与隔离区") from exc

        for key, row in entries.items():
            if key in done:
                skipped += 1
                continue
            try:
                restore_one(host, out, row, log)
                restored += 1
            except host.BatchFailure as exc:
                warning = sync_index_paths(db_path, changes, restore=True, host=host)
                raise RuntimeError(f"{exc}{warning}") from exc
            except (ValueError, FileNotFoundError, FileExistsError) as exc:
                log("跳过", row, str(exc))
                skipped += 1
            except Exception as exc:
                log("失败", row, str(exc))
                failed += 1
    summary = f"已恢复 {restored} 份，跳过 {skipped} 份，失败 {failed} 份。"
    summary += sync_index_paths(db_path, changes, restore=True, host=host)
    return dict(ok=not failed, restored=restored, skipped=skipped, failed=failed,
                summary=summary, error=summary if failed else "")


def dedup_task(request, task):
    progress = progress_sender()

    def report(stage, detail="", *_):
        progress(f"{stage} {detail}".strip())

    report("正在加载安全查重引擎")
    host = load_host(Path(request["engineDir"]).resolve(strict=True))
    kind = task["kind"]
    if kind == "dedup_scan":
        return dedup_scan(host, task, report)
    if kind == "dedup_compare":
        return dedup_compare(host, task)
    if kind == "dedup_execute":
        return dedup_execute(host, task, report, request.get("dbPath"))
    if kind == "dedup_restore":
        return dedup_restore(host, task, request.get("dbPath"))
    mode = task.get("mode") or "智能混合（推荐）"
    visual = task.get("includeVisual")
    if mode not in host.AI_MODES or (visual is not None and type(visual) is not bool):
        raise ValueError("AI 分析参数无效")
    priority = host.load_priority()
    groups = [group_from_request(host, g, priority) for g in task["groups"]]
    summary = host.analyze_groups_with_ai(groups, mode, report=report, priority=priority,
                                          visual_profile=visual is not False,
                                          db_path=Path(request["dbPath"]) if request.get("dbPath") else None)
    return dict(groups=dedup_groups(host, groups), summary=summary)


INTAKE_TASKS = {"intake_state", "intake_plan", "intake_chat", "intake_apply",
                "intake_update", "intake_exec", "intake_reset"}


LIVE_FACE_LIMIT = 40


def live_face_matches(db, host, candidates, report, cancel):
    """Try one local analyzer per plan. Missing optional models must not trigger a download."""
    if not candidates or cancel.is_set():
        return
    try:
        import face_engine
        identify = getattr(face_engine, "identify_file_actors", None)
        load = getattr(face_engine, "load_face_analyzer", None)
        if not callable(identify) or not callable(load):
            return
        root = getattr(face_engine, "_model_root", None)
        model = getattr(face_engine, "_MODEL", None)
        if callable(root) and model and not (Path(root(db)) / "models" / model).is_dir():
            return
        params = inspect.signature(identify).parameters
        path_arg = next((k for k in ("file_path", "path", "video_path") if k in params), "file_path")
        report(f"正在加载人脸模型，现场识别 {len(candidates)} 个无番号视频")
        analyzer = call_compatible(load, db_path=db)
        if analyzer is None:
            return
    except Exception:
        return
    for i, plan in enumerate(candidates, 1):
        if cancel.is_set():
            break
        report(f"人脸现场识别 {i}/{len(candidates)}")
        try:
            args = dict(host=host, analyzer=analyzer, cancel_event=cancel)
            args["db" if "db" in params else "db_path"] = db
            args[path_arg] = plan["item_path"]
            result = call_compatible(identify, **args)
            if isinstance(result, dict):
                result = result.get("actors") or result.get("detected_actors") or result.get("names")
            if isinstance(result, str):
                result = [result]
            actors = set()
            for item in result or ():
                name = (item.get("name") or item.get("actor")) if isinstance(item, dict) else item
                if isinstance(name, str) and name.strip():
                    actors.add(name.strip())
        except Exception:
            # A corrupt or unreadable video shouldn't discard the rest of the plan.
            continue
        if not cancel.is_set() and len(actors) == 1:
            yield plan, actors.pop()


def intake_faces(db, cache, plans, categories, sie, cancel, host, report):
    """Read only named faces. Keep ambiguity for review, never guess between two people."""
    if not db.is_file():
        return
    paths, keys = {}, {}

    def path_key(path):
        return os.path.normpath(str(path)).casefold()

    def eligible(p):
        return sie._origin(p) != "manual" and not (p.get("target_path") and p.get("confidence") in ("高", "high"))

    for p in plans:
        if not eligible(p):
            continue
        paths[path_key(p["item_path"])] = (p, p["stamp"])
        for rel, (is_dir, stamp) in (p.get("manifest") or {}).items():
            if not is_dir:
                paths[path_key(p["item_path"] / rel)] = (p, stamp)
        if p.get("content_key"):
            keys.setdefault(p["content_key"], set()).add(p["id"])
    if not paths:
        return

    def columns(conn, table):
        return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}

    def connect(path):
        return contextlib.closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True))

    def index_paths(conn, table="content_files"):
        cols = columns(conn, table)
        field = "full_path" if table == "media_meta" else "path"
        if not {field, "content_key"} <= cols:
            return
        stamped = {"size", "mtime_ns"} <= cols
        projection = f"{field},content_key" + (",size,mtime_ns" if stamped else "")
        # v1 uses the case-folded absolute path as the primary key.
        sql = f"SELECT {projection} FROM {table}"
        indexed = "path_key" if "path_key" in cols else "full_path COLLATE NOCASE" if table == "media_meta" else None
        wanted = list(paths) if indexed else [None]
        for i in range(0, len(wanted), 500):
            batch = wanted[i:i+500]
            where = f" WHERE {indexed} IN (" + ",".join("?" for _ in batch) + ")" if indexed else ""
            for path, key, *stamp in conn.execute(sql + where, batch if indexed else ()):
                if cancel.is_set():
                    return
                hit = paths.get(path_key(path))
                if hit and key and (not stamped or all(a is None or a == b for a, b in zip(stamp, hit[1][2:]))):
                    keys.setdefault(key, set()).add(hit[0]["id"])

    names = {}
    with connect(db) as conn:
        persons = columns(conn, "face_persons")
        identity = "person_id" if "person_id" in persons else "id"
        if not {"name", identity} <= persons:
            return
        sources = []
        for table in ("media_faces", "face_embeddings"):
            cols = columns(conn, table)
            if "person_id" in cols and cols & {"path", "file_path", "full_path", "content_key"}:
                sources.append((table, cols))
        active = " AND merged_into IS NULL" if "merged_into" in persons else ""
        if not conn.execute("SELECT 1 FROM face_persons WHERE trim(name)<>''" + active + " LIMIT 1").fetchone():
            return
        if any("content_key" in cols for _, cols in sources):
            index_paths(conn)
            index_paths(conn, "media_meta")
            if cache.is_file():
                with connect(cache) as other:
                    index_paths(other)
        for table, cols in sources:
            path = next(("f." + c for c in ("path", "file_path", "full_path") if c in cols), "NULL")
            key = "f.content_key" if "content_key" in cols else "NULL"
            sql = (f"SELECT {path}, {key}, trim(p.name) FROM {table} f "
                   f"JOIN face_persons p ON p.{identity}=f.person_id WHERE trim(p.name)<>''")
            if "merged_into" in persons:
                sql += " AND p.merged_into IS NULL"
            if "content_key" in cols:
                sql += " AND (f.content_key IS NULL OR f.content_key NOT GLOB 'web_avatar:*')"
            # The real face_embeddings table can contain millions of frame vectors.
            # Restrict its indexed lookup to content keys in this plan.
            wanted = list(keys) if path == "NULL" else [None]
            for i in range(0, len(wanted), 500):
                if cancel.is_set():
                    return
                batch = wanted[i:i+500]
                where = " AND f.content_key IN (" + ",".join("?" for _ in batch) + ")" if path == "NULL" else ""
                for file_path, content_key, name in conn.execute(sql + where, batch if where else ()):
                    if cancel.is_set():
                        return
                    if file_path and (hit := paths.get(path_key(file_path))):
                        names.setdefault(hit[0]["id"], set()).add(name)
                    for pid in keys.get(content_key, ()):
                        names.setdefault(pid, set()).add(name)

    targets = {}
    for cat in categories:
        targets.setdefault(sie._zh_fold(cat["path"].name), []).append(cat["path"])

    def assign(p, actor, source):
        p["face_actor"] = actor
        matches = targets.get(sie._zh_fold(actor), ())
        if len(matches) == 1:
            p.update(target_path=matches[0], confidence="高", status=sie.STATUS_AI, origin="ai",
                     source=source, reason=f"{source}识别命中：{actor}", selected=False,
                     create_dir=False, new_rel=None)

    candidates = []
    for p in plans:
        if not eligible(p):
            continue
        people = names.get(p["id"], ())
        if len(people) == 1:
            assign(p, next(iter(people)), "人脸库")
        elif (not people and len(candidates) < LIVE_FACE_LIMIT and not p.get("is_dir")
                and p["item_path"].suffix.casefold() in sie._VIDEO_EXTS
                and not sie._extract_video_code(p["item_path"].stem)):
            candidates.append(p)
    for p, actor in live_face_matches(db, host, candidates, report, cancel):
        assign(p, actor, "人脸现场")


def intake_item(sie, p, root):
    path, target = p["item_path"], p.get("target_path")
    manual = sie._origin(p) == "manual"
    confidence = {"高": "high", "中": "medium", "低": "low"}.get(p["confidence"], "review")
    count = (sum(not d for d, _ in p["manifest"].values()) if p["is_dir"]
             else 1 + len(p.get("companions") or []))
    return dict(id=p["id"], sourcePath=str(path), relPath=p["rel_path"], name=path.name,
                isDir=p["is_dir"], size=p["size"], fileCount=count, targetDir=str(target or ""),
                targetRel=target.relative_to(root).as_posix() if target else "",
                createDir=bool(p.get("create_dir")), confidence="manual" if manual else
                confidence if target else "review", reason=p["reason"], selected=p["selected"],
                manual=manual, code=p.get("code"), faceActor=p.get("face_actor"),
                subtitleStatus=p.get("subtitle_status"))


class Intake:
    def __init__(self, request, task, cancel):
        self.engine = Path(request["engineDir"]).resolve(strict=True)
        use_engine(self.engine)
        import smart_intake_engine
        self.sie = smart_intake_engine
        self.records = self.engine / "整理记录"
        if self.records.resolve() != self.records:
            raise ValueError("整理记录不能指向其他目录")
        self.session = self.records / "v2_intake_session.json"
        self.rule_file = self.records / "智能入库规则.json"
        self.db = Path(request["dbPath"]) if request.get("dbPath") else None
        self.task, self.cancel = task, cancel
        self.progress = progress_sender()
        self.rules = self.load_rules()
        self.state = None if task["kind"] == "intake_reset" else self.sie.load_intake_session(self.session)
        self.keys = {}
        self.redact = search_redactor(self.keys)

    def load_rules(self):
        legacy = self.records / "入库规则.json"
        if self.rule_file.exists() or not legacy.is_file():
            return self.sie.load_intake_rules(self.rule_file)
        # Inherit the v1 rules. The first change saves them to rule_file, the v1 file is never written.
        try:
            return self.sie.load_intake_rules(legacy)
        except (OSError, ValueError):
            self.progress("旧版入库规则.json 无法读取，本次未继承其中的规则")
            return []

    def report(self, message):
        self.progress(self.redact(str(message)))

    def pending(self):
        s = self.state or {}
        return "；".join(self.sie._pending_text(s.get("pending_rules"), s.get("pending_strategy"),
                                              s.get("pending_strategy_plans")))

    def view(self):
        s = self.state or {}
        plans = [intake_item(self.sie, p, s["target_root"]) for p in s.get("plans", [])]
        linked = sum(p.get("source") in ("人脸库", "人脸现场") for p in s.get("plans", []))
        pending = self.pending()
        summary = (f"共 {len(plans)} 项，已勾选 {sum(p['selected'] for p in plans)} 项，"
                   f"待复核 {sum(not p['targetDir'] for p in plans)} 项，人脸联动 {linked} 项"
                   f"；扫描跳过 {s.get('skipped', 0)} 项") if s else ""
        return dict(hasSession=bool(s), sourceRoot=str(s.get("source_root", "")),
                    targetRoot=str(s.get("target_root", "")), mode=s.get("mode", "files"),
                    useFaceLink=s.get("use_face_link", True), plans=plans, faceLinkedCount=linked,
                    categories=[dict(path=str(c["path"]), relPath=c["rel_path"], name=c["path"].name,
                                     count=c["file_count"]) for c in s.get("categories", [])],
                    chatHistory=s.get("history", []), hasPending=bool(pending), pendingSummary=pending,
                    rules=[dict(id=r["id"], description=r["reason"] or
                                f"{self.sie._RULE_TYPES[r['match_type']]} {r['value']}",
                                targetRel=r.get("target_rel") or r["target_query"], ruleType=r["match_type"])
                           for r in self.rules], summary=summary)

    def plan(self, host, code_map):
        t, sie = self.task, self.sie
        source, target = Path(t["sourceRoot"]), Path(t["targetRoot"])
        mode = t.get("mode") or "files"
        previous = self.state or {}
        same = (source, target, mode) == tuple(previous.get(k) for k in ("source_root", "target_root", "mode"))
        # v1 SemanticCache always opens its database for writing. Keep it separate from the face index.
        cache = self.records / "v2_intake_cache.sqlite"
        if os.path.lexists(cache):
            regular(host, cache)
        if self.db and self.db.resolve() == cache.resolve():
            raise ValueError("入库缓存不能与人脸索引使用同一路径")
        result = sie.plan_smart_intake(host, source, target, mode=mode, rules=self.rules,
                                       previous_plans=previous.get("plans") if same else None,
                                       db_path=cache, allow_web=t.get("allowWeb") is True,
                                       report=self.report, cancel_event=self.cancel)
        if result["cancelled"] or self.cancel.is_set():
            return False
        plans = result["plans"]
        for i, p in enumerate(plans, 1):
            code = sie._plan_code(p)
            p.update(id=i, code=code)
            if code and code in code_map and not p.get("target_path"):
                actor = code_map[code].get("actor")
                if actor:
                    p["reason"] = f"番号映射：{actor}；{p['reason']}"
        link = t.get("useFaceLink") is not False
        if link and self.db:
            self.report("正在匹配已命名人脸")
            intake_faces(self.db, cache, plans, result["categories"], sie, self.cancel, host, self.report)
        if self.cancel.is_set():
            return False
        self.state = dict(source_root=source, target_root=target, mode=mode, use_face_link=link,
                          plans=plans, categories=result["categories"], history=[], web_cache={}, glossary="",
                          skipped=sum(n for k, n in result["skipped"].items() if k != sie.SKIP_JUNK))
        return True

    def reassign(self, host, by_id, edit):
        root = self.state["target_root"]
        raw = re.sub(r"^\[新建\]\s*", "", edit["targetDir"].strip())
        path = Path(raw)
        if not raw or ".." in path.parts or (path.anchor and not path.is_absolute()):
            raise ValueError("目标目录路径无效")
        path = root / path
        if path == root or not path.is_relative_to(root):
            raise ValueError("目标目录必须严格位于分类库内")
        rel = path.relative_to(root)
        create = edit.get("createDir") is True
        if create:
            self.sie._new_dir_rel(rel.as_posix(), root)
        parent = root
        for part in rel.parts:
            self.sie._check_part(part, host)
            parent /= part
            if os.path.lexists(parent):
                host.clean(parent)
                if not parent.is_dir():
                    raise ValueError("目标路径包含非目录对象")
        resolved = path.resolve()
        if resolved == root.resolve() or not resolved.is_relative_to(root.resolve()):
            raise ValueError("目标目录越界")
        if not create and path not in {c["path"] for c in self.state["categories"]}:
            raise ValueError("请选择分类库中的已有目录")
        if not create and not path.is_dir():
            raise ValueError("目标目录已不存在")
        for pid in edit["ids"]:
            p = by_id[pid]
            self.sie.reassign_target(p, path if not create else str(path), self.state["categories"],
                                     create_dir=create, target_root=root, reason=edit.get("reason") or "人工指定目标目录")
            if p["target_path"] != path:
                raise ValueError("目标目录不明确，请指定完整路径")

    def update(self):
        t = self.task
        by_id = {p["id"]: p for p in (self.state or {}).get("plans", [])}
        for item in t.get("toggleIds") or []:
            p = by_id[item["id"]]
            if item["selected"] and (not p.get("target_path") or p["status"] not in self.sie.SELECTABLE_STATUSES):
                raise ValueError("请先为待复核项指定目标目录")
            p["selected"] = item["selected"]
        if t.get("reassign"):
            self.reassign(load_host(self.engine), by_id, t["reassign"])
        if t.get("removeRuleId"):
            self.rules = [r for r in self.rules if r["id"] != t["removeRuleId"]]
            self.sie.save_intake_rules(self.rule_file, self.rules)

    def chat(self, host, code_map):
        t, s, sie = self.task, self.state, self.sie
        apply_pending = t["kind"] == "intake_apply"
        if apply_pending and not self.pending():
            return {}
        message = "应用" if apply_pending else t["message"].strip()
        if not message:
            raise ValueError("请输入分拣指令")
        immediate = t.get("applyImmediately") is True
        # Only augment the in-memory map. Never promote a face guess into a permanent actor mapping.
        hints, actors = [], {}
        for p in s["plans"]:
            if actor := p.get("face_actor"):
                hints.append(f"{p['rel_path']} 人脸识别：{actor}")
                if p.get("code"):
                    actors.setdefault(p["code"], set()).add(actor)
        for code, names in actors.items():
            if len(names) == 1 and not code_map.get(code, {}).get("actor"):
                code_map.setdefault(code, {})["actor"] = next(iter(names))
        sub_file = self.records / "字幕检测缓存.json"
        subtitles = sie.load_subtitle_cache(sub_file)
        qwen = host.ManagedQwen4Session()
        advisor = alias = None
        self.report("正在应用待确认方案" if apply_pending else "正在分析分拣指令")
        try:
            if t.get("advisorModel") == "qwen4" and not (self.pending() and sie._is_confirm(message)):
                url, key, alias = qwen.ensure_started(cancel_event=self.cancel, report=self.report)
                advisor = (url, key)
            else:
                qwen.stop()
            # v1's managed confirmation applies strategy snapshots first, then rules,
            # including matched-only selection and manual protection, without an LLM call.
            result = sie.refine_intake_with_chat(
                host, s["plans"], s["categories"], message, s["history"],
                glossary_text="\n".join([s["glossary"], *hints]), target_root=s["target_root"],
                pending_rules=s.get("pending_rules", []), pending_strategy=s.get("pending_strategy"),
                pending_strategy_plans=s.get("pending_strategy_plans", []),
                pending_select=s.get("pending_select", False), rules=self.rules, code_map=code_map,
                subtitle_cache=subtitles, check_hardsub=t.get("checkHardsub") is True,
                allow_web=t.get("allowWeb") is True, web_cache=s["web_cache"],
                web_api_keys=self.keys, web_sources=tuple(self.keys) or sie.DEFAULT_WEB_SOURCES,
                advisor_session=advisor, advisor_model=alias, on_before_batch_exec=qwen.stop,
                apply_rules=immediate, apply_strategy=immediate, overwrite_manual=t.get("overwriteManual") is True,
                report=self.report, cancel_event=self.cancel)
            if result.get("subtitle_cache_dirty"):
                sie.save_subtitle_cache(sub_file, subtitles)
        finally:
            qwen.stop()

        reply = self.redact(result["reply"])
        blocked = [dict(source=row["source"], reason=self.redact(row["reason"]))
                   for row in result.get("web_blocked", [])]
        if result.get("error") or result.get("cancelled"):
            # Discard partial in-memory edits so the response matches the durable session.
            self.state = sie.load_intake_session(self.session)
            return dict(ok=False, reply=reply, error=reply, cancelled=bool(result.get("cancelled")),
                        pendingSummary=self.pending(), webBlocked=blocked,
                        appliedRulesCount=0)
        applied = list(result.get("applied_rules") or [])
        if immediate:
            applied.extend(result.get("rules") or [])
        if result.get("confirm_pending") or (immediate and result.get("applied")):
            s.update(pending_rules=[], pending_strategy=None, pending_strategy_plans=[], pending_select=False)
        if not immediate and (result.get("rules") or result.get("pending_strategy_plans")):
            s.update(pending_rules=result["rules"], pending_strategy=result["strategy"],
                     pending_strategy_plans=result["pending_strategy_plans"], pending_select=result["pending_select"])
        if applied:
            self.rules = sie.merge_intake_rules(self.rules, applied)
            sie.save_intake_rules(self.rule_file, self.rules)
        if result.get("glossary_add"):
            s["glossary"] = (s["glossary"] + "\n" + result["glossary_add"]).strip()
        now = datetime.now().isoformat(timespec="seconds")
        if apply_pending:
            s["history"].append(dict(role="system", content=reply, timestamp=now))
        else:
            s["history"].extend([dict(role="user", content=message, timestamp=now),
                                 dict(role="assistant", content=reply, timestamp=now)])
        return dict(reply=reply, pendingSummary=self.pending(), webBlocked=blocked,
                    appliedRulesCount=len(applied))

    def execute(self, host):
        s = self.state
        chosen = [p for p in s["plans"] if p["selected"]]
        if not chosen:
            raise ValueError("请先勾选要移入的项目")
        out = self.records / ("入库分拣_" + datetime.now().strftime("%Y%m%d_%H%M%S_%f"))
        result = self.sie.execute_smart_intake(
            host, chosen, out, source_root=s["source_root"], target_root=s["target_root"],
            leave_lnk=self.task.get("leaveLnk") is True, cancel_event=self.cancel, report=self.report,
            progress=lambda label, done, total: self.report(f"{label} {done}/{total} 字节"))
        before = len(s["plans"])
        s["plans"] = [p for p in s["plans"] if not p.get("done")]
        categories = {c["path"]: c for c in s["categories"]}
        for rel in result.created_dirs:
            path = s["target_root"] / rel
            categories.setdefault(path, dict(path=path, rel_path=rel, file_count=0))
        s["categories"] = list(categories.values())
        for p in s["plans"]:
            if p.get("create_dir") and p.get("target_path") in categories:
                p.update(create_dir=False, new_rel=None)
        if len(s["plans"]) != before:
            # Row-number rules must never silently shift onto another file after moves.
            if self.pending():
                s.update(pending_rules=[], pending_strategy=None, pending_strategy_plans=[], pending_select=False)
                s["history"].append(dict(role="system", content="移入后计划行号已变化，已清除未应用的预览。"))
            for p in chosen:
                dst = p.get("actual_path")
                if not dst or not dst.is_relative_to(s["target_root"]):
                    continue
                count = (sum(not d and rel.suffix.lower() in self.sie.INTAKE_MEDIA_EXTS
                             for rel, (d, _) in p["manifest"].items()) if p["is_dir"] else 1)
                for folder in dst.parents:
                    if folder in categories:
                        categories[folder]["file_count"] += count
        self.sie.save_intake_session(self.session, s)
        errors, changes, residual = [], [], set()
        with result.journal.open(encoding="utf-8-sig", newline="") as journal:
            for row in csv.DictReader(journal):
                if row["操作"] == "来源残留":
                    residual.add(Path(row["来源"]))
                if row["操作"] in ("移入（附属文件）", "同名改名移入（附属文件）"):
                    changes.append((Path(row["来源"]), Path(row["目标"]), None))
                if row["操作"] in ("异常", "附属文件异常", "快捷方式失败", "来源残留", "来源目录残留"):
                    errors.append(dict(source=row["来源"], error=row["说明"]))
        for plan in chosen:
            dst = plan.get("actual_path")
            if not plan.get("done") or not dst:
                continue
            src = plan["item_path"]
            if plan["is_dir"]:
                # The engine verified this exact manifest before committing the directory.
                changes.extend((src / rel, dst / rel, None) for rel, (folder, _) in plan["manifest"].items()
                               if not folder and src / rel not in residual)
            elif dst.is_relative_to(s["target_root"]):
                changes.append((src, dst, None))
            else:
                # A same-name identical copy went into the private box, never expose it as media.
                changes.append((src, plan["target_path"] / src.name, dst))
        warning = sync_index_paths(self.db, changes)
        return dict(ok=not result.cancelled and not errors, moved=result.moved, failed=result.failed,
                    skipped=len(chosen)-result.moved-result.failed, createdDirs=result.created_dirs,
                    summary=str(result) + warning, logPath=str(result.journal), errors=errors, cancelled=result.cancelled)

    def run(self):
        kind = self.task["kind"]
        if kind == "intake_reset":
            self.session.unlink(missing_ok=True)
        if kind in ("intake_reset", "intake_state"):
            return dict(state=self.view())
        if not self.state and kind != "intake_plan" and not (
                kind == "intake_update" and self.task.get("removeRuleId")
                and not self.task.get("toggleIds") and not self.task.get("reassign")):
            raise ValueError("请先生成入库计划")
        payload = {}
        if kind == "intake_update":
            self.update()
        elif kind == "intake_exec":
            payload = self.execute(load_host(self.engine))
            return dict(state=self.view(), **payload)
        else:
            host = load_host(self.engine)
            code_map = self.sie.load_code_actor_map(self.records / "番号演员映射.json")
            self.keys = search_keys(self.engine)
            self.redact = search_redactor(self.keys)
            if kind == "intake_plan":
                self.report("正在生成入库计划")
                if not self.plan(host, code_map):
                    return dict(ok=False, cancelled=True, error="已取消，原入库会话保留")
            else:
                payload = self.chat(host, code_map)
                if payload.get("error"):
                    if kind == "intake_apply":
                        raise ValueError(payload["error"])
                    return dict(state=self.view(), **payload)
        if self.state:
            # Rules have their own authoritative file and may change between requests.
            self.state.pop("rules", None)
            self.sie.save_intake_session(self.session, self.state)
        return dict(state=self.view(), **payload)


def intake_task(request, task):
    cancel = threading.Event()
    marker = request.get("cancelPath")
    if marker:
        def watch():
            while not cancel.wait(0.1):
                if Path(marker).is_file():
                    cancel.set()
        if Path(marker).is_file():
            cancel.set()
        else:
            threading.Thread(target=watch, daemon=True).start()
    try:
        intake = Intake(request, task, cancel)
        try:
            return intake.run()
        except Exception as exc:
            raise RuntimeError(intake.redact(str(exc) or type(exc).__name__)) from None
    finally:
        cancel.set()



def avscan_search_frame(engine, task):
    limit = task.get("limit", 8)
    if type(limit) is not int or not 1 <= limit <= 20:
        raise ValueError("AVScan 返回数量须在 1 到 20 之间")
    url = task.get("dataUrl")
    if not isinstance(url, str):
        raise ValueError("缺少图片数据")
    header, _, encoded = url.partition(",")
    if not re.fullmatch(r"data:image/[a-zA-Z0-9.+-]+;base64", header) or not encoded:
        raise ValueError("请提供有效的 Base64 图片")
    if len(encoded) > (AVSCAN_MAX_BYTES + 2) // 3 * 4:
        raise ValueError("图片不能超过 8 MiB")
    try:
        image = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise ValueError("请提供有效的 Base64 图片") from None
    if len(image) > AVSCAN_MAX_BYTES:
        raise ValueError("图片不能超过 8 MiB")

    # This read-only worker needs neither the desktop host nor a library index.
    use_engine(engine)
    import media_tag_engine
    search = getattr(media_tag_engine, "avscan_search_image", None)
    if not callable(search):
        raise RuntimeError("当前引擎版本不支持 AVScan 帧搜番，请升级引擎")
    matches = search(image, limit=limit, fetch_thumbs=True)
    if isinstance(matches, dict):
        if matches.get("error") or not matches.get("ok", True):
            raise RuntimeError(matches.get("error") or "AVScan 搜索失败")
        matches = matches.get("results")
    if not isinstance(matches, list):
        raise ValueError("AVScan 返回结果无效")
    results = []
    for row in matches[:limit]:
        item = camel_result(row)
        score = float(item.get("similarity", item.get("bestSimilarity")))
        if not math.isfinite(score) or not item.get("videoCode"):
            raise ValueError("AVScan 匹配结果无效")
        results.append(dict(videoCode=str(item["videoCode"]), similarity=score,
                            timestamp=str(item.get("timestamp") or ""),
                            thumbUrl=str(item.get("thumbUrl") or ""),
                            thumbDataUrl=str(item.get("thumbDataUrl") or "")))
    return {"results": results}


def run(request):
    task = request.get("task", request)
    kind = task.get("kind")
    if kind == "avscan_search_frame":
        return avscan_search_frame(Path(request["engineDir"]).resolve(strict=True), task)
    if kind == "identify_media":
        kind = task["kind"] = "media_identify"
    if kind in INTAKE_TASKS:
        return intake_task(request, task)
    if kind in DEDUP_TASKS:
        return dedup_task(request, task)
    if kind == "extract_face_candidates":
        # Previewing a file must not require, create or open an index.
        return face_task(Path(request["engineDir"]).resolve(strict=True), None, task, [], [],
                         progress_sender(), request.get("cancelPath"))
    if kind not in AVATAR_TASKS and kind not in ("auto_tag", "vlm_tag", "normalize_tags", "enrich_plot",
                    "backfill_release_years", "media_identify", "subtitle_generate", "scan_video_attributes",
                    "commit_manual_faces",
                    "face_scan", "face_enroll", "face_recluster", "face_search", "face_auto_name",
                    "face_fetch_avatars", "face_find_duplicates", "face_refresh_covers",
                    "face_fetch_profiles", "lookup_unnamed_person"):
        raise ValueError("未知 AI 任务")
    paths, roots = strings(task, "paths"), strings(task, "roots")
    scope = task.get("scope")
    if scope not in (None, "selected", "matched", "roots"):
        raise ValueError("AI 任务范围无效")
    if kind == "normalize_tags" and (scope in ("selected", "matched") or (scope is None and paths)):
        raise ValueError("标签清洗仅支持目录范围或全库")
    if scope == "roots" and kind in ("auto_tag", "face_scan"):
        paths = []
    if kind in ("subtitle_generate", "backfill_release_years", "scan_video_attributes"):
        # Rust resolves roots and matched filters to the exact indexed paths before dispatch.
        paths = [p for p in paths if Path(p).suffix.casefold() in VIDEO_EXTENSIONS]
        if not paths:
            raise ValueError("任务范围内没有视频文件")
    if kind == "media_identify" and len(paths) > 30:
        raise ValueError("智能反查单次最多 30 个视频，请缩小范围或分批反查")
    if (kind in ("vlm_tag", "enrich_plot", "media_identify") or scope in ("selected", "matched")) and not paths:
        raise ValueError("请先选择媒体文件")
    db = Path(request["dbPath"])
    is_face_task = kind.startswith("face_") or kind in ("commit_manual_faces", "lookup_unnamed_person") or kind in AVATAR_TASKS
    if not db.is_file():
        if kind == "face_search":
            return {"matches": []}
        raise FileNotFoundError("找不到语义索引，请先配置已有数据库")
    with contextlib.closing(sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if kind == "face_search" and ("face_embeddings" not in tables or
                                      not conn.execute("SELECT 1 FROM face_embeddings LIMIT 1").fetchone()):
            return {"matches": []}
        recognized = {"content_files", "content_features", "media_meta", "embeddings"}
        if is_face_task:
            recognized.add("face_embeddings")
        if kind in AVATAR_TASKS or kind in ("face_fetch_profiles", "lookup_unnamed_person"):
            recognized.add("face_persons")
        if tables and not tables.intersection(recognized):
            raise ValueError("所选文件不是可识别的语义索引")
    engine = Path(request["engineDir"]).resolve(strict=True)
    report = progress_sender()
    report("正在加载本地媒体引擎")
    if is_face_task:
        return face_task(engine, db, task, paths, roots, report, request.get("cancelPath"))
    host, tags = load_engine(engine)
    if kind == "scan_video_attributes":
        return video_attributes_task(host, tags, db, paths, task, report, request.get("cancelPath"))
    if kind == "backfill_release_years":
        return release_year_task(host, tags, engine, db, paths, task, report, request.get("cancelPath"))
    if kind == "subtitle_generate":
        return subtitle_task(host, tags, engine, db, paths, task, report, request.get("cancelPath"))
    if kind == "normalize_tags":
        normalize = getattr(tags, "normalize_existing_tags", None)
        if not callable(normalize):
            raise ValueError("当前媒体引擎不支持标签清洗，请升级 media_tag_engine.py")
        with cancellation(request.get("cancelPath")) as cancel:
            if cancel.is_set():
                return {"cancelled": True}
            stats = normalize(db, roots=roots or None, report=report, cancel_event=cancel)
            if cancel.is_set() and not stats.get("cancelled"):
                stats.update(cancelled=True, summary="标签清洗已取消")
            return stats
    if kind == "auto_tag":
        score = task.get("minScore")
        score = 0.22 if score is None else float(score)
        if not math.isfinite(score) or not -1 <= score <= 1:
            raise ValueError("minScore 超出范围")
        vocab_path = engine / "整理记录" / "自定义标签词库.json"
        options = {}
        if vocab_path.exists():
            # Fail closed on a broken custom file instead of applying defaults.
            if not vocab_path.is_file():
                raise ValueError("标签词库路径不是文件")
            loader = getattr(tags, "load_tag_vocab", None)
            if loader:
                vocab = loader(vocab_path)
            else:
                data = json.loads(vocab_path.read_text(encoding="utf-8-sig"))
                vocab = data.get("tags", data) if isinstance(data, dict) else data
            if not isinstance(vocab, (list, dict)):
                raise ValueError("标签词库文件格式不正确")
            options["vocab"] = vocab
        return tags.auto_tag_from_embeddings(host, db, roots=paths or roots,
                                             min_score=score, report=report, **options)
    if kind == "media_identify":
        return identity_task(getattr(tags, "identify_unknown_media", None), engine, task,
                             report, request.get("cancelPath"), host, db, paths)
    if kind == "vlm_tag":
        return tags.vlm_tag_files(host, db, paths, report=report)
    # Older requests omit allowWeb and use the configured sources by default.
    min_plot_chars = int(task.get("minPlotChars") or 0)
    allow_web = task.get("allowWeb")
    if allow_web is not None and not isinstance(allow_web, bool):
        raise ValueError("allowWeb 必须是布尔值")
    local_fallback = bool(task.get("localFallback", False))
    keys = search_keys(engine) if allow_web is not False else {}
    redact = search_redactor(keys)
    enrich = getattr(tags, "enrich_plot_metadata", None)
    if not callable(enrich):
        raise ValueError("当前媒体引擎不支持剧情补全，请升级 media_tag_engine.py")
    params = inspect.signature(enrich).parameters
    accepts_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    force = flag(task, "force")
    kwargs = {
        "allow_web": bool(keys),
        "min_plot_chars": min_plot_chars,
        "report": lambda message: report(redact(str(message))),
    }
    if "force" in params or accepts_kwargs:
        kwargs["force"] = force
    elif force:
        report("旧版引擎不支持强制重生成，将按常规规则补全剧情")
    if keys:
        kwargs.update(web_api_keys=keys, web_sources=tuple(keys))
        if "skip_not_found" in params:
            kwargs["skip_not_found"] = min_plot_chars == 0
    if "local_fallback" in params or accepts_kwargs:
        kwargs["local_fallback"] = local_fallback
    with cancellation(request.get("cancelPath")) as cancel:
        if cancel.is_set():
            return {"cancelled": True}
        if "cancel_event" in params or accepts_kwargs:
            kwargs["cancel_event"] = cancel
        try:
            stats = enrich(host, db, paths, **kwargs)
        except Exception as exc:
            raise RuntimeError(redact(str(exc) or type(exc).__name__)) from None
        if cancel.is_set():
            stats["cancelled"] = True
        return redact(stats)


def process(read, failed="done", caught=Exception):
    """Run one request and emit its terminal event. Returns the one-shot exit status."""
    task = {}
    try:
        with contextlib.redirect_stdout(sys.stderr):
            request = read()
            if not isinstance(request, dict):
                raise ValueError("请求必须是 JSON 对象")
            body = request.get("task", request)
            if not isinstance(body, dict):
                raise ValueError("task 必须是 JSON 对象")
            if not isinstance(body.get("kind"), str):
                raise ValueError("kind 必须是字符串")
            task = body
            if task.get("kind") in ("face_fetch_profiles", "lookup_unnamed_person", "subtitle_generate",
                                    "backfill_release_years"):
                # Only the sanitized event stream may leave the worker, even on engine diagnostics.
                with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                    stats = run(request)
            else:
                stats = run(request)
        if task.get("kind") in INTAKE_TASKS:
            stats.setdefault("ok", True)
            emit(type="done", **stats)
            return 0
        error = stats.get("error")
        cancelled = bool(stats.get("cancelled"))
        if not stats.get("ok", True) and not error and not cancelled:
            error = stats.get("summary") or "AI 任务失败"
        kind = task.get("kind")
        payload = {}
        if kind in MANUAL_FACE_TASKS or kind in AVATAR_TASKS or kind == "lookup_unnamed_person":
            payload = face_payload(task, stats)
            if cancelled and not error:
                error = "已取消"
        elif kind == "face_search":
            payload = {"matches": stats["matches"]}
        elif kind == "subtitle_generate":
            payload = subtitle_payload(stats)
        elif kind == "scan_video_attributes":
            payload = video_attributes_payload(stats)
        elif kind == "backfill_release_years":
            payload = release_year_payload(stats)
        elif kind == "normalize_tags":
            payload = dict(scanned=stats.get("scanned", 0), renamed=stats.get("renamed", 0),
                           removed=stats.get("removed", 0),
                           filesUpdated=stats.get("filesUpdated", stats.get("files_updated", 0)))
        elif kind == "face_find_duplicates":
            payload = {"duplicatePairs": camel_result(stats.get("candidates") or [])}
        elif kind in ("face_enroll", "face_fetch_avatars", "face_fetch_profiles", "face_refresh_covers"):
            payload = camel_result({k: v for k, v in stats.items()
                                    if k not in ("type", "ok", "error", "cancelled", "summary")})
        elif kind == "face_auto_name":
            payload = dict(named=stats.get("named", 0), skipped=stats.get("skipped", 0),
                           totalUnnamed=stats.get("totalUnnamed", stats.get("total_unnamed", 0)),
                           details=camel_result(stats.get("details") or []))
        elif kind == "avscan_search_frame":
            emit(type="done", ok=True, results=stats["results"], error=None)
            return 0
        elif kind == "media_identify":
            items = stats.get("identifyItems", stats.get("identify_items", stats.get("items")))
            payload = {"identifyItems": camel_result(items or [])}
        elif kind in DEDUP_TASKS:
            payload = {k: v for k, v in stats.items() if k not in ("ok", "error", "cancelled", "summary")}
        emit(type="done", ok=not (error or cancelled), cancelled=cancelled, error=error or "",
             summary=error or stats.get("summary") or ("已取消" if cancelled else "已完成"), **payload)
    except caught as exc:
        message = str(exc) or type(exc).__name__
        payload = face_payload(task, {}) if isinstance(task, dict) else {}
        if isinstance(task, dict) and task.get("kind") == "avscan_search_frame":
            payload = {"results": []}
        if isinstance(task, dict) and task.get("kind") == "subtitle_generate":
            payload = subtitle_payload({})
        if isinstance(task, dict) and task.get("kind") == "scan_video_attributes":
            payload = video_attributes_payload({})
        if isinstance(task, dict) and task.get("kind") == "backfill_release_years":
            payload = release_year_payload({})
        emit(type=failed, ok=False, summary=message, error=message, **payload)
        return 1
    return 0


def serve():
    global _server_out, _request
    # Child processes inherit fds 0 and 1. Keep the protocol on private copies so that neither
    # ffmpeg nor czkawka_cli can swallow queued requests or write into the event stream.
    source = os.fdopen(os.dup(0), "rb")
    _server_out = os.fdopen(os.dup(1), "w", encoding="utf-8", errors="replace", newline="\n")
    null = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1):
        os.dup2(null, fd)
    os.close(null)
    for line in iter(source.readline, b""):
        if not line.strip():
            continue
        _request = ServerRequest()
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("请求必须是 JSON 对象")
            command, rid = request.get("cmd"), request.get("requestId")
            if command == "shutdown":
                break
            if type(rid) not in (str, int):
                raise ValueError("requestId 必须是字符串或整数")
            _request.id = rid
            if command is not None:
                raise ValueError(f"未知命令：{command}")
            process(lambda: request, "error", (Exception, SystemExit))
        except Exception as exc:
            # Also the last resort for process() itself: no request may end this process.
            # emit drops this event if the request already got its terminal one.
            message = str(exc) or type(exc).__name__
            emit(type="error", ok=False, summary=message, error=message)
        _request = None
        # One-shot workers freed models by exiting. Do not hold GPU sessions in reference cycles.
        gc.collect()
    return 0


def main():
    sys.dont_write_bytecode = True
    if sys.argv[1:] == ["--server"]:
        return serve()
    sys.__stdout__.reconfigure(encoding="utf-8", errors="replace")
    return process(lambda: json.loads(sys.stdin.buffer.read()))


if __name__ == "__main__":
    raise SystemExit(main())
