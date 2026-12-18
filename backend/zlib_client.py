# -*- coding: utf-8 -*-
"""Z-Library 客户端：zlib.ch 入口跳转、DoH、挑战、EAPI/HTML 搜索、下载。

本文件是唯一接触第三方站点协议的地方；站点改版时优先改这里。协议依据是对
zlib.ch / z101.by 的实测，以及社区 EAPI 文档（heartleo/zlib）的可观察行为，
未复制其代码。

入口约定
--------
- 工具只配置入口 ``entry_url``（默认 https://zlib.ch/），不写死最终域；
- DoorwaySession 手动跟随 3xx，逐跳处理 JS 挑战，最终 origin 缓存 10 分钟；
- EAPI 请求不需要过挑战；HTML 的 /dl/ 路由需要挑战 cookie。

DNS
---
zlib.ch 在部分网络会被系统 DNS 解析成 0.0.0.0。DnsResolver 在系统 DNS 失败或
返回私网/未指定地址时走 DoH；DohHttpAdapter 连接 DoH 返回的 IP，但 SNI/Host
仍是原域名，TLS 证书按原域名校验。
"""
import hashlib
import ipaddress
import json
import logging
import os
import queue
import re
import socket
import threading
import time
from urllib.parse import quote, urlencode, urljoin, urlsplit

import requests
from bs4 import BeautifulSoup
from requests.adapters import HTTPAdapter
from urllib3.connection import HTTPSConnection
from urllib3.connectionpool import HTTPSConnectionPool
from urllib3.poolmanager import PoolManager
from urllib3.util.connection import create_connection

DEFAULT_ENTRY = "https://zlib.ch/"
BROWSER_HEADERS = {
    "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                   "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
    "Accept": ("text/html,application/xhtml+xml,application/xml;q=0.9,"
               "image/avif,image/webp,*/*;q=0.8"),
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
    "Upgrade-Insecure-Requests": "1",
}
CHALLENGE_MARKERS = ("checking your browser", "a0_0x2a54", "c_token=",
                     "cookies are required to access this content")
CHALLENGE_MAX_ITERATIONS = 2_000_000
FINAL_ORIGIN_TTL = 10 * 60
_MAX_HOPS = 10
_ENTRY_TIMEOUT_MAX = 15.0
_ENTRY_RETRY_ATTEMPTS = 2
_ENTRY_RETRY_DELAY = 0.4
# 入口链上的 5xx（尤其是 504）多为上游网关的瞬时超时：非挑战页时换连接重试，
# 不把一次 504 直接当最终结果。挑战页（503 + 标记）仍交给 _resolve 解挑战。
_ENTRY_HTTP_RETRY_STATUS = (502, 503, 504)
_ENTRY_HTTP_RETRY_ATTEMPTS = 2
_ENTRY_HTTP_RETRY_DELAY = 0.6
# 入口主页 5xx 时 EAPI 往往仍然可用：用“只跟随跳转”的目标域做 EAPI 探测兜底。
_EAPI_PROBE_TIMEOUT_MAX = 12.0
_CHUNK_SIZE = 64 * 1024
_DOWNLOAD_EXTENSIONS = {"epub", "pdf", "mobi", "azw3", "fb2", "djvu", "cbz", "cbr", "txt"}
# 网页 /book-add 的 Dropzone 允许格式（与站点前端 allowedMimes 一致）。
UPLOAD_EXTENSIONS = ("pdf", "fb2", "epub", "lit", "mobi", "djvu", "djv",
                     "txt", "rtf", "azw", "azw3", "cbz")
_UPLOAD_MIME = {
    "epub": "application/epub+zip",
    "pdf": "application/pdf",
    "mobi": "application/x-mobipocket-ebook",
    "azw": "application/vnd.amazon.ebook",
    "azw3": "application/vnd.amazon.ebook",
    "fb2": "application/x-fictionbook+xml",
    "djvu": "image/vnd.djvu",
    "djv": "image/vnd.djvu",
    "txt": "text/plain",
    "rtf": "application/rtf",
    "cbz": "application/x-cbz",
    "lit": "application/x-ms-reader",
}
_EBOOK_TYPES = ("application/epub+zip", "application/pdf", "application/x-mobipocket-ebook",
                "application/vnd.amazon.ebook", "application/zip",
                "application/octet-stream", "application/x-rar-compressed")
_INVALID_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f\ud800-\udfff]')


class ZlibError(Exception):
    """带错误码的客户端异常；code 会原样回给前端查文案。"""

    def __init__(self, code, message="", detail=""):
        super().__init__(message or code)
        self.code = code
        self.message = message or code
        self.detail = detail or ""


def _json_payload(response):
    try:
        data = response.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _text(value):
    if value is None:
        return ""
    return str(value)


def _int_or_none(value):
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _is_ip(value):
    try:
        ipaddress.ip_address(value)
        return True
    except ValueError:
        return False


def _ip_is_public(value):
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return False
    if ip.version == 6 and getattr(ip, "ipv4_mapped", None):
        ip = ip.ipv4_mapped
    return bool(ip.is_global and not ip.is_multicast)


def _ip_is_unspecified(value):
    try:
        return ipaddress.ip_address(value).is_unspecified
    except ValueError:
        return False


def _parse_doh_answers(payload):
    """从 AliDNS/Cloudflare/DNSPod 的 JSON DNS 响应里取公网 A 记录。"""
    ips = []
    answers = payload.get("Answer") if isinstance(payload, dict) else None
    if not isinstance(answers, list):
        return ips
    for answer in answers:
        if not isinstance(answer, dict) or answer.get("type") not in (1, None):
            continue
        value = _text(answer.get("data")).strip()
        if value and value not in ips and _is_ip(value) and _ip_is_public(value):
            ips.append(value)
    return ips


def _find_zlib_error(exc):
    seen = set()
    while exc is not None and id(exc) not in seen:
        if isinstance(exc, ZlibError):
            return exc
        seen.add(id(exc))
        exc = getattr(exc, "__cause__", None) or getattr(exc, "__context__", None)
    return None


def _is_entry_retryable(err):
    """入口读超时/连接断开可换新连接重试；证书校验失败不重试。"""
    if isinstance(err, requests.exceptions.SSLError):
        return "certificate verify failed" not in str(err).lower()
    return isinstance(err, (requests.Timeout, requests.ConnectionError,
                            requests.exceptions.ChunkedEncodingError))


def _safe_url(url):
    try:
        parts = urlsplit(url)
        path = parts.path or "/"
        return "%s://%s%s" % (parts.scheme, parts.netloc, path)
    except ValueError:
        return "<invalid url>"


def _safe_error_text(value, limit=300):
    """错误文本可能带完整 URL/query；输出日志和前端前剥掉 query。"""
    text = str(value or "")
    text = re.sub(r"https?://[^\s'\"]+",
                  lambda match: _safe_url(match.group(0)), text)
    text = re.sub(r"(/[^\s'\"]*)\?[^\s'\"]*", r"\1", text)
    return text[:limit]


def _origin(url):
    parts = urlsplit(url)
    if not parts.scheme or not parts.netloc:
        raise ZlibError("entry.unreachable", "bad url: %s" % _safe_url(url))
    return "%s://%s" % (parts.scheme, parts.netloc)


def _validate_url(url):
    parts = urlsplit(url)
    if parts.scheme != "https":
        raise ZlibError("entry.unreachable", "HTTPS required")
    if parts.username or parts.password:
        raise ZlibError("entry.unreachable", "credentials in url")
    host = parts.hostname
    if not host:
        raise ZlibError("entry.unreachable", "missing host")
    if _is_ip(host) and not _ip_is_public(host):
        raise ZlibError("dns.private", host)


def _is_challenge(response):
    text = (response.text or "")[:60000].lower()
    return any(marker in text for marker in CHALLENGE_MARKERS)


def _solve_challenge(session, response, max_iterations=CHALLENGE_MAX_ITERATIONS):
    """通过 zlib.ch 跳转链上的 SHA1 工作量证明，返回解出的 i。"""
    text = response.text or ""
    match = re.search(r"a0_0x2a54\s*=\s*\['([0-9A-Fa-f]{40})'", text)
    if not match:
        match = re.search(r"'([0-9A-Fa-f]{40})'", text)
    if not match:
        raise ZlibError("challenge.unsupported", "token not found")
    token = match.group(1)
    try:
        index = int(token[0], 16)
    except ValueError:
        raise ZlibError("challenge.unsupported", "bad token index")
    for i in range(max_iterations):
        digest = hashlib.sha1((token + str(i)).encode("ascii")).digest()
        if digest[index] == 0xB0 and digest[index + 1] == 0x0B:
            host = urlsplit(response.url).hostname or ""
            session.cookies.set("c_token", token + str(i), domain=host, path="/")
            session.cookies.set("c_time", "0.1", domain=host, path="/")
            return i
    raise ZlibError("challenge.unsupported", "too many iterations")


class DnsResolver(object):
    """系统 DNS 优先；被污染/不可用时走 DoH。返回值 None 表示交给默认解析。"""

    # 国内网络实测：AliDNS IP 直连和 DNSPod 最快，AliDNS 域名次之；
    # Cloudflare 在当前网络会 reset，只作为最后兜底。
    DOH_PROVIDERS = (
        ("alidns-ip", "https://223.5.5.5/resolve", 4.0),
        ("dnspod", "https://doh.pub/dns-query", 4.0),
        ("alidns", "https://dns.alidns.com/resolve", 5.0),
    )
    DOH_OPTIONAL_PROVIDERS = (
        ("cloudflare", "https://cloudflare-dns.com/dns-query", 3.0),
    )

    def __init__(self, mode="auto", timeout=25, cache_ttl=300):
        self.mode = mode if mode in ("auto", "system", "doh") else "auto"
        self.timeout = timeout
        self.cache_ttl = cache_ttl
        self._cache = {}
        self._lock = threading.Lock()
        self._host_locks = {}
        self._host_locks_guard = threading.Lock()
        self._report = []
        self._report_lock = threading.Lock()

    def resolve(self, host):
        host = (host or "").strip().rstrip(".")
        if not host:
            raise ZlibError("dns.unreachable", "empty host")
        if _is_ip(host):
            if not _ip_is_public(host):
                raise ZlibError("dns.private", host)
            return host
        cached = self._cache_get(host)
        if cached is not None:
            return cached or None
        if self.mode == "doh":
            return self._resolve_doh(host)
        system_ips = self._system_ips(host)
        public = [ip for ip in system_ips if _ip_is_public(ip)]
        if public:
            self._cache_set(host, "")
            return None
        # 0.0.0.0 / :: 是 DNS 屏蔽的常见回显，不是私网目标：继续走 DoH。
        if system_ips and not all(_ip_is_unspecified(ip) for ip in system_ips):
            raise ZlibError("dns.private", host)
        if self.mode == "system":
            raise ZlibError("dns.unreachable", host)
        return self._resolve_doh(host)

    def _system_ips(self, host):
        try:
            infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        except OSError:
            return []
        result = []
        for info in infos:
            try:
                ip = info[4][0]
            except (IndexError, TypeError):
                continue
            if ip and ip not in result:
                result.append(ip)
        return result

    def _resolve_doh(self, host):
        with self._host_lock(host):
            cached = self._cache_get(host)
            if cached is not None:
                return cached or None
            ips, errors = self._race_doh(host, self.DOH_PROVIDERS)
            if not ips and self.DOH_OPTIONAL_PROVIDERS:
                ips, extra = self._race_doh(host, self.DOH_OPTIONAL_PROVIDERS)
                errors.extend(extra)
            if ips:
                self._cache_set(host, ips[0])
                return ips[0]
        if not errors:
            errors.append("all DoH providers timed out")
        raise ZlibError("dns.unreachable",
                        "%s: %s" % (host, "; ".join(errors)))

    def _host_lock(self, host):
        with self._host_locks_guard:
            lock = self._host_locks.get(host)
            if lock is None:
                lock = threading.Lock()
                self._host_locks[host] = lock
            return lock

    def report(self):
        with self._report_lock:
            latest = {}
            for item in self._report:
                latest[item["provider"]] = dict(item)
            return list(latest.values())

    def _record_report(self, name, ok, latency, error=""):
        with self._report_lock:
            self._report.append({
                "provider": name, "ok": bool(ok),
                "latency": round(latency, 2), "error": (error or "")[:200],
            })
            if len(self._report) > 30:
                self._report = self._report[-30:]

    def _race_doh(self, host, providers):
        """并发查所有 DoH 服务，第一个合法 A 记录胜出；总时长受最慢端点约束。"""
        results = queue.Queue()
        deadline = time.time() + max((item[2] for item in providers),
                                     default=4.0) + 1.0
        pending = len(providers)
        errors = []
        for provider in providers:
            thread = threading.Thread(
                target=self._doh_worker, args=(provider, host, results),
                daemon=True, name="zlibrary-doh-%s" % provider[0])
            try:
                thread.start()
            except Exception as err:
                pending -= 1
                message = "start failed: %s" % err
                self._record_report(provider[0], False, 0.0, message)
                errors.append("%s: %s" % (provider[0], message))
        ips = []
        while pending > 0:
            remaining = deadline - time.time()
            if remaining <= 0:
                break
            try:
                name, found, error, latency = results.get(timeout=remaining)
            except queue.Empty:
                break
            pending -= 1
            if found:
                ips = found
                break
            if error:
                errors.append("%s: %s" % (name, error))
        return ips, errors

    def _doh_worker(self, provider, host, results):
        name, url, timeout = provider
        started = time.time()
        session = requests.Session()
        session.trust_env = False
        session.headers.update({"User-Agent": BROWSER_HEADERS["User-Agent"],
                                "Accept": "application/dns-json"})
        try:
            response = session.get(
                url, params={"name": host, "type": "A"},
                headers={"Accept": "application/dns-json"},
                timeout=(min(3.0, timeout), timeout))
            if response.status_code != 200:
                error = "HTTP %d" % response.status_code
                self._record_report(name, False, time.time() - started, error)
                results.put((name, [], error, time.time() - started))
                return
            ips = _parse_doh_answers(_json_payload(response))
            latency = time.time() - started
            self._record_report(name, bool(ips), latency,
                                "" if ips else "no public A record")
            if ips:
                results.put((name, ips, "", latency))
            else:
                results.put((name, [], "no public A record", latency))
        except Exception as err:
            error = str(err)[:160]
            latency = time.time() - started
            self._record_report(name, False, latency, error)
            results.put((name, [], error, latency))
        finally:
            session.close()

    def _cache_get(self, host):
        with self._lock:
            item = self._cache.get(host)
            if not item:
                return None
            value, expires = item
            if time.time() >= expires:
                self._cache.pop(host, None)
                return None
            return value

    def _cache_set(self, host, value):
        with self._lock:
            self._cache[host] = (value, time.time() + self.cache_ttl)


class _DohHTTPSConnection(HTTPSConnection):
    doh_resolver = None

    def _new_conn(self):
        resolver = getattr(type(self), "doh_resolver", None)
        if resolver is not None:
            ip = resolver.resolve(self.host)
            if ip:
                return create_connection(
                    (ip, self.port), self.timeout,
                    source_address=self.source_address,
                    socket_options=self.socket_options)
        return super(_DohHTTPSConnection, self)._new_conn()


class _DohPoolManager(PoolManager):
    def __init__(self, resolver, **kwargs):
        self._doh_resolver = resolver
        super(_DohPoolManager, self).__init__(**kwargs)
        self.pool_classes_by_scheme = dict(self.pool_classes_by_scheme)
        conn_cls = type("_DohHTTPSConnection", (_DohHTTPSConnection,),
                        {"doh_resolver": resolver})
        pool_cls = type("_DohHTTPSConnectionPool", (HTTPSConnectionPool,),
                        {"ConnectionCls": conn_cls})
        self.pool_classes_by_scheme["https"] = pool_cls


class DohHttpAdapter(HTTPAdapter):
    """让 requests 在系统 DNS 不可用时连接 DoH 解析出的 IP，同时保留 SNI。"""

    def __init__(self, resolver, **kwargs):
        self.doh_resolver = resolver
        super(DohHttpAdapter, self).__init__(**kwargs)

    def init_poolmanager(self, connections, maxsize, block=False, **pool_kwargs):
        self._pool_connections = connections
        self._pool_maxsize = maxsize
        self._pool_block = block
        self.poolmanager = _DohPoolManager(
            self.doh_resolver, num_pools=connections, maxsize=maxsize,
            block=block, **pool_kwargs)


class DoorwaySession(object):
    """从 zlib.ch 跟随跳转，处理挑战，产出最终 origin。"""

    def __init__(self, entry_url=DEFAULT_ENTRY, timeout=30, dns_mode="auto"):
        self.entry_url = _normalize_entry(entry_url)
        self.timeout = timeout
        self.resolver = DnsResolver(mode=dns_mode, timeout=timeout)
        self.session = self._new_session()
        self.final_origin = ""
        self.final_at = 0.0
        self.hops = []
        self.tolerant_final = ""
        self.tolerant_at = 0.0
        self.tolerant_hops = []
        self._lock = threading.Lock()
        self.session_lock = threading.RLock()

    def _new_session(self):
        session = requests.Session()
        session.trust_env = False
        session.headers.update(BROWSER_HEADERS)
        session.mount("https://", DohHttpAdapter(self.resolver))
        return session

    def _reset_session(self):
        """入口超时后换一条全新连接，保留已解出的挑战 cookie。"""
        old = self.session
        cookies = old.cookies
        try:
            old.close()
        except Exception:
            pass
        session = self._new_session()
        try:
            session.cookies.update(cookies)
        except Exception:
            pass
        self.session = session

    def final(self, force=False):
        with self._lock:
            if (not force and self.final_origin
                    and time.time() - self.final_at < FINAL_ORIGIN_TTL):
                return self.final_origin
            return self._resolve()

    def invalidate(self, expected_origin=None):
        """最终域读超时/半失效时丢掉缓存；expected_origin 用于避免误清并发任务刚换好的域。"""
        with self._lock:
            if (expected_origin and self.final_origin
                    and self.final_origin != expected_origin):
                return False
            self.final_origin = ""
            self.final_at = 0.0
            self.hops = []
            self.tolerant_final = ""
            self.tolerant_at = 0.0
            self.tolerant_hops = []
            return True

    def _request(self, url, retry_http=True):
        with self.session_lock:
            timeout = min(self.timeout, _ENTRY_TIMEOUT_MAX)
            attempt = 0
            http_attempt = 0
            while True:
                try:
                    response = self.session.get(
                        url, allow_redirects=False, timeout=timeout)
                except ZlibError:
                    raise
                except requests.RequestException as err:
                    zerr = _find_zlib_error(err)
                    if zerr is not None:
                        raise zerr
                    if (attempt + 1 < _ENTRY_RETRY_ATTEMPTS
                            and _is_entry_retryable(err)):
                        logging.warning(
                            "[zlib_client] entry request retry %d/%d: %s: %s",
                            attempt + 1, _ENTRY_RETRY_ATTEMPTS,
                            _safe_url(url), _safe_error_text(err, 160))
                        attempt += 1
                        self._reset_session()
                        time.sleep(_ENTRY_RETRY_DELAY)
                        continue
                    raise ZlibError(
                        "entry.unreachable",
                        "%s: %s" % (_safe_url(url), _safe_error_text(err)))
                if (retry_http
                        and response.status_code in _ENTRY_HTTP_RETRY_STATUS
                        and http_attempt < _ENTRY_HTTP_RETRY_ATTEMPTS
                        and not _is_challenge(response)):
                    http_attempt += 1
                    logging.warning(
                        "[zlib_client] entry request got HTTP %d, retry %d/%d: %s",
                        response.status_code, http_attempt,
                        _ENTRY_HTTP_RETRY_ATTEMPTS, _safe_url(url))
                    response.close()
                    self._reset_session()
                    time.sleep(_ENTRY_HTTP_RETRY_DELAY * http_attempt)
                    continue
                if attempt or http_attempt:
                    logging.info(
                        "[zlib_client] entry request recovered after retry: %s",
                        _safe_url(url))
                return response

    def _resolve(self):
        url = self.entry_url
        hops = []
        challenge_attempts = 0
        # 重新解析失败时不能留着上一次的最终域/跳转链，否则健康检查会误报。
        self.final_origin = ""
        self.final_at = 0.0
        self.hops = []
        with self.session_lock:
            for _ in range(_MAX_HOPS):
                resp = self._request(url)
                hops.append({"url": _safe_url(resp.url), "status": resp.status_code})
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("Location")
                    if not location:
                        raise ZlibError("entry.http", "redirect without Location")
                    target = urljoin(resp.url, location)
                    _validate_url(target)
                    url = target
                    continue
                if resp.status_code in (403, 503) and _is_challenge(resp):
                    challenge_attempts += 1
                    if challenge_attempts > 5:
                        raise ZlibError("challenge.unsupported", "too many attempts")
                    solved = _solve_challenge(self.session, resp)
                    hops[-1]["challenge"] = solved
                    continue
                if resp.status_code == 200 and _is_challenge(resp):
                    challenge_attempts += 1
                    if challenge_attempts > 5:
                        raise ZlibError("challenge.unsupported", "too many attempts")
                    solved = _solve_challenge(self.session, resp)
                    hops[-1]["challenge"] = solved
                    continue
                if resp.status_code >= 400:
                    raise ZlibError("entry.http", "HTTP %d at %s" % (
                        resp.status_code, _safe_url(resp.url)))
                origin = _origin(resp.url)
                _validate_url(origin + "/")
                self.final_origin = origin
                self.final_at = time.time()
                self.hops = hops
                return origin
        raise ZlibError("entry.too_many_redirects", "> %d" % _MAX_HOPS)

    def tolerant_origin(self, force=False):
        """只跟随跳转取最终域，不要求落地页 2xx，也不解挑战。

        入口主页 5xx 时 EAPI 往往仍可用；这个域只用于 EAPI 兜底，不能当作
        HTML/挑战可用的最终域。结果与 final_origin 分开缓存。
        """
        with self._lock:
            if (not force and self.tolerant_final
                    and time.time() - self.tolerant_at < FINAL_ORIGIN_TTL):
                return self.tolerant_final
            self.tolerant_final = ""
            self.tolerant_at = 0.0
            self.tolerant_hops = []
            url = self.entry_url
            hops = []
            with self.session_lock:
                for _ in range(_MAX_HOPS):
                    resp = self._request(url, retry_http=False)
                    hops.append({"url": _safe_url(resp.url),
                                 "status": resp.status_code})
                    if resp.status_code in (301, 302, 303, 307, 308):
                        location = resp.headers.get("Location")
                        if not location:
                            raise ZlibError(
                                "entry.http", "redirect without Location")
                        target = urljoin(resp.url, location)
                        _validate_url(target)
                        url = target
                        continue
                    origin = _origin(resp.url)
                    _validate_url(origin + "/")
                    self.tolerant_final = origin
                    self.tolerant_at = time.time()
                    self.tolerant_hops = hops
                    return origin
            raise ZlibError("entry.too_many_redirects", "> %d" % _MAX_HOPS)

    def drop_tolerant(self, expected_origin=None):
        """EAPI 探测失败时丢弃只跟随跳转的缓存，避免把坏目标复用 10 分钟。"""
        with self._lock:
            if (expected_origin and self.tolerant_final
                    and self.tolerant_final != expected_origin):
                return False
            self.tolerant_final = ""
            self.tolerant_at = 0.0
            self.tolerant_hops = []
            return True


def _normalize_entry(value):
    value = (value or DEFAULT_ENTRY).strip()
    if not value:
        value = DEFAULT_ENTRY
    if value.startswith("http://"):
        value = "https://" + value[7:]
    elif not value.startswith("https://"):
        value = "https://" + value
    parts = urlsplit(value)
    if not parts.netloc:
        raise ZlibError("params.invalid", "bad entry_url")
    _validate_url(value)
    return value if value.endswith("/") else value + "/"


class ZlibClient(object):
    """一个工具实例共享的 Z-Library 客户端。"""

    def __init__(self, entry_url=DEFAULT_ENTRY, dns_mode="auto", timeout=30):
        self.timeout = timeout
        self.doorway = DoorwaySession(entry_url, timeout, dns_mode)
        self._eapi = None
        self._eapi_origin = ""
        self._lock = threading.Lock()
        self._request_lock = self.doorway.session_lock
        # 入口主页不可用时，origin() 会退回 EAPI 仍可用的重定向目标；同 TTL 缓存。
        self._api_origin = ""
        self._api_origin_at = 0.0
        self._api_is_fallback = False
        self._api_lock = threading.RLock()

    def _new_download_session(self):
        """每个下载任务独立 Session，共享 Session 在并发 get 时并不线程安全。"""
        session = requests.Session()
        session.trust_env = False
        session.headers.update({
            "User-Agent": BROWSER_HEADERS["User-Agent"],
            "Accept": "*/*",
        })
        session.mount("https://", DohHttpAdapter(self.doorway.resolver))
        return session

    def origin(self, force=False):
        with self._api_lock:
            if (not force and self._api_origin
                    and time.time() - self._api_origin_at < FINAL_ORIGIN_TTL):
                return self._api_origin
            return self._resolve_origin(force)

    def _resolve_origin(self, force):
        """入口优先；入口主页失败时退回“重定向目标 + EAPI 探测”的兜底域。"""
        entry_error = None
        try:
            strict = self.doorway.final(force=force)
        except ZlibError as err:
            strict = ""
            entry_error = err
            logging.warning(
                "[zlib_client] doorway unavailable (%s), trying EAPI fallback",
                _safe_error_text(err.message, 160))
        if strict:
            self._set_api_origin(strict)
            return strict
        fallback = self._fallback_api_origin(force)
        if fallback:
            self._set_api_origin(fallback, fallback=True)
            with self._lock:
                # 刚用 /eapi/info/domains 探测过，直接标记 EAPI 可用。
                self._eapi = True
                self._eapi_origin = fallback
            return fallback
        raise entry_error or ZlibError(
            "entry.unreachable", "no usable Z-Library origin")

    def _set_api_origin(self, origin, fallback=False):
        """记录当前 API 域；调用方必须持有 _api_lock。"""
        if origin != self._api_origin:
            with self._lock:
                self._eapi = None
                self._eapi_origin = ""
        self._api_origin = origin
        self._api_origin_at = time.time()
        self._api_is_fallback = bool(fallback)

    def invalidate_origin(self, expected_origin=None):
        """入口/兜底域失效时清缓存；expected 防止误清并发任务刚换好的域。"""
        with self._api_lock:
            if (expected_origin and self._api_origin
                    and self._api_origin != expected_origin):
                return False
            self._api_origin = ""
            self._api_origin_at = 0.0
            self._api_is_fallback = False
        with self._lock:
            self._eapi = None
            self._eapi_origin = ""
        return self.doorway.invalidate(expected_origin)

    def _fallback_api_origin(self, force=False):
        try:
            tolerant = self.doorway.tolerant_origin(force=force)
        except ZlibError as err:
            logging.warning(
                "[zlib_client] tolerant origin failed: %s",
                _safe_error_text(err.message, 160))
            return ""
        if not tolerant:
            return ""
        if not self._probe_origin(tolerant):
            self.doorway.drop_tolerant(tolerant)
            return ""
        logging.warning(
            "[zlib_client] using fallback EAPI origin %s", _safe_url(tolerant))
        return tolerant

    def _probe_origin(self, origin):
        """不走 _eapi_json 的重试/换域，避免在 origin() 解析过程中递归。"""
        try:
            response = self._request(
                "GET", origin + "/eapi/info/domains",
                headers={"Accept": "application/json", "source": "android"},
                allow_redirects=False,
                timeout=min(self.timeout, _EAPI_PROBE_TIMEOUT_MAX))
            payload = _json_payload(response)
            if response.status_code != 200:
                raise ZlibError(
                    "eapi.http", "HTTP %d" % response.status_code)
            if not payload or payload.get("success") != 1:
                raise ZlibError("eapi.http", "invalid JSON payload")
        except ZlibError as err:
            logging.info(
                "[zlib_client] EAPI probe failed for %s: %s: %s",
                _safe_url(origin), err.code, _safe_error_text(err.message, 120))
            return False
        return True

    # ---------------------------------------------------------------- 请求

    def _request(self, method, url, *, data=None, headers=None, cookies=None,
                 timeout=None, allow_redirects=True, files=None):
        merged = {"Accept": "application/json, text/plain, */*"}
        if headers:
            merged.update(headers)
        try:
            with self._request_lock:
                return self.doorway.session.request(
                    method, url, data=data, files=files, headers=merged,
                    cookies=cookies, timeout=timeout or self.timeout,
                    allow_redirects=allow_redirects)
        except ZlibError:
            raise
        except requests.RequestException as err:
            zerr = _find_zlib_error(err)
            if zerr is not None:
                raise zerr
            raise ZlibError("entry.unreachable", _safe_error_text(err))

    def _request_challenge_aware(self, method, url, *, data=None, headers=None,
                                 cookies=None, timeout=None, max_attempts=4):
        with self._request_lock:
            response = self._request(method, url, data=data, headers=headers,
                                     cookies=cookies, timeout=timeout)
            attempts = 0
            while _is_challenge(response) and attempts < max_attempts:
                _solve_challenge(self.doorway.session, response)
                response = self._request(method, url, data=data, headers=headers,
                                         cookies=cookies, timeout=timeout)
                attempts += 1
            if _is_challenge(response):
                raise ZlibError("challenge.unsupported", "challenge did not pass")
            return response

    # ---------------------------------------------------------------- EAPI

    def _eapi_headers(self, account=None, post=False):
        # 官方域和国内入口都按移动端校验：缺 source 头时 /eapi/book/search
        # 返回 400 Access denied，其余 EAPI 端点不受影响。
        headers = {"Accept": "application/json", "source": "android"}
        if post:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        if account:
            user_id = _text(account.get("remix_userid"))
            user_key = _text(account.get("remix_userkey"))
            if user_id:
                headers["remix-userid"] = user_id
            if user_key:
                headers["remix-userkey"] = user_key
        return headers

    def _account_cookies(self, account):
        cookies = dict((account or {}).get("cookies") or {})
        if account:
            if account.get("remix_userid"):
                cookies["remix_userid"] = _text(account["remix_userid"])
            if account.get("remix_userkey"):
                cookies["remix_userkey"] = _text(account["remix_userkey"])
            if account.get("bsrv"):
                cookies["bsrv"] = _text(account["bsrv"])
        cookies.pop("c_token", None)
        cookies.pop("c_time", None)
        return cookies

    def _eapi_json(self, method, origin, path, *, data=None, account=None,
                   timeout=None):
        current_origin = origin
        for attempt in range(2):
            try:
                response = self._request(
                    method, current_origin + path, data=data,
                    headers=self._eapi_headers(account, post=(method == "POST")),
                    cookies=self._account_cookies(account) if account else None,
                    timeout=timeout)
                payload = _json_payload(response)
                if not payload:
                    if response.status_code in (403, 503):
                        raise ZlibError("eapi.http",
                                        "HTTP %d" % response.status_code)
                    raise ZlibError(
                        "eapi.http",
                        "invalid JSON (HTTP %d)" % response.status_code)
                if payload.get("success") != 1:
                    raise _eapi_error(payload.get("error") or "EAPI rejected")
                return payload
            except ZlibError as err:
                # 最终域可能半失效：读超时/连接异常/挑战页时换一个域再试一次。
                retryable = err.code == "entry.unreachable" or (
                    err.code == "eapi.http" and "HTTP 404" not in err.message)
                if attempt == 0 and retryable:
                    logging.warning(
                        "[zlib_client] EAPI retry after %s: %s",
                        err.code, _safe_error_text(err.message, 200))
                    self.invalidate_origin(current_origin)
                    current_origin = self.origin()
                    continue
                raise

    def probe_eapi(self, origin, force=False):
        with self._lock:
            if (not force and self._eapi is not None
                    and self._eapi_origin == origin):
                return self._eapi
        # 不要在持有探测锁时跑网络/重试，否则一个慢最终域会阻塞其它搜索任务。
        try:
            self._eapi_json("GET", origin, "/eapi/info/domains",
                            timeout=min(self.timeout, 20))
            result = True
        except ZlibError:
            result = False
        with self._lock:
            current = self._api_origin or self.doorway.final_origin
            # 只有本次探测的域仍是当前域时才缓存失败；成功则总是缓存。
            if result or (current and current == origin):
                self._eapi = result
                self._eapi_origin = origin
        return result

    def eapi_login(self, origin, email, password, timeout=None):
        payload = self._eapi_json(
            "POST", origin, "/eapi/user/login",
            data={"email": email, "password": password}, timeout=timeout)
        user = payload.get("user") or {}
        user_id = _text(user.get("id"))
        key = _text(user.get("remix_userkey") or user.get("remix_user_key"))
        if not user_id or not key:
            raise ZlibError("accounts.login_failed", "EAPI login returned no credentials")
        return {
            "remix_userid": user_id,
            "remix_userkey": key,
            "cookies": {"remix_userid": user_id, "remix_userkey": key},
        }

    def eapi_profile(self, origin, account, timeout=None):
        payload = self._eapi_json("GET", origin, "/eapi/user/profile",
                                  account=account, timeout=timeout)
        user = payload.get("user") or {}
        today = user.get("downloads_today")
        if today is None:
            today = user.get("dailyDownloadsCount")
        limit = user.get("downloads_limit")
        if limit is None:
            limit = user.get("dailyDownloadLimit")
        today_value = _int_or_none(today)
        limit_value = _int_or_none(limit)
        remaining = None
        if today_value is not None and limit_value is not None:
            remaining = max(0, limit_value - today_value)
        return {
            "quota_today": today_value,
            "quota_limit": limit_value,
            "remaining": remaining,
            "email": _text(user.get("email")),
            "premium": bool(user.get("isPremium")),
            "user_id": _text(user.get("id")),
            "has_quota": limit_value is not None,
        }

    def eapi_search(self, origin, query, page, limit, filters=None, timeout=None,
                    account=None):
        filters = filters or {}
        data = {
            "message": query,
            "page": str(max(1, int(page or 1))),
            "limit": str(max(1, min(int(limit or 20), 50))),
        }
        if filters.get("exact"):
            data["e"] = "1"
        if filters.get("year_from"):
            data["yearFrom"] = str(filters["year_from"])
        if filters.get("year_to"):
            data["yearTo"] = str(filters["year_to"])
        if filters.get("order"):
            data["order"] = str(filters["order"])
        for language in filters.get("languages") or []:
            if language:
                data.setdefault("languages[]", []).append(str(language).lower())
        for extension in filters.get("extensions") or []:
            if extension:
                data.setdefault("extensions[]", []).append(str(extension).lower())
        payload = self._eapi_json("POST", origin, "/eapi/book/search",
                                  data=data, account=account, timeout=timeout)
        books = []
        for raw in payload.get("books") or []:
            if not isinstance(raw, dict):
                continue
            books.append(_normalize_eapi_book(raw, origin))
        pagination = payload.get("pagination") or {}
        return {
            "books": books,
            "page": _int_or_none(pagination.get("current")) or int(page or 1),
            "total_pages": _int_or_none(pagination.get("total_pages")) or 0,
            "total_items": _int_or_none(pagination.get("total_items")) or 0,
            "source": "eapi",
            "origin": origin,
        }

    # ---------------------------------------------------------------- HTML

    def html_search(self, origin, query, page, filters=None, timeout=None):
        filters = filters or {}
        params = [("page", str(max(1, int(page or 1))))]
        for language in filters.get("languages") or []:
            if language:
                params.append(("languages[]", str(language).lower()))
        for extension in filters.get("extensions") or []:
            if extension:
                params.append(("extensions[]", str(extension).lower()))
        if filters.get("year_from"):
            params.append(("yearFrom", str(filters["year_from"])))
        if filters.get("year_to"):
            params.append(("yearTo", str(filters["year_to"])))
        if filters.get("order"):
            params.append(("order", str(filters["order"])))
        if filters.get("exact"):
            params.append(("e", "1"))
        url = origin + "/s/" + quote(query)
        if params:
            url += "?" + urlencode(params)
        response = self._request_challenge_aware("GET", url, timeout=timeout)
        if response.status_code >= 400:
            raise ZlibError("search.http", "HTTP %d" % response.status_code)
        books = _parse_bookcards(response.text, origin)
        if not books:
            raise ZlibError("search.parse", "no z-bookcard found")
        return {
            "books": books,
            "page": int(page or 1),
            "total_pages": _html_total_pages(response.text, page),
            "total_items": 0,
            "source": "html",
            "origin": origin,
        }

    def html_login(self, origin, email, password, timeout=None):
        data = {
            "email": email,
            "password": password,
            "site_mode": "books",
            "action": "login",
            "redirectUrl": "/",
        }
        response = self._request_challenge_aware(
            "POST", origin + "/login", data=data, timeout=timeout)
        text = (response.text or "").lower()
        if "incorrect email or password" in text or "validation-error" in text:
            raise ZlibError("accounts.login_failed", "Incorrect email or password")
        cookies = {}
        host = urlsplit(origin).hostname or ""
        for cookie in self.doorway.session.cookies:
            if cookie.name in ("c_token", "c_time"):
                continue
            domain = (cookie.domain or "").lstrip(".").lower()
            if domain and host != domain and not host.endswith("." + domain):
                continue
            if cookie.value:
                cookies[cookie.name] = cookie.value
        if not cookies:
            raise ZlibError("accounts.login_failed", "no session cookie after HTML login")
        return {"cookies": cookies, "remix_userid": cookies.get("remix_userid", ""),
                "remix_userkey": cookies.get("remix_userkey", ""),
                "bsrv": cookies.get("bsrv", "")}

    def _html_download_path(self, origin, book, timeout=None):
        path = _text(book.get("download"))
        if path:
            return path
        href = _text(book.get("href"))
        if not href:
            raise ZlibError("download.no_link", "book has no href")
        response = self._request_challenge_aware(
            "GET", urljoin(origin + "/", href.lstrip("/")), timeout=timeout)
        if response.status_code >= 400:
            raise ZlibError("download.http", "HTTP %d" % response.status_code)
        soup = BeautifulSoup(response.text, "html.parser")
        for selector in ("a.addDownloadedBook", "a.dlButton"):
            link = soup.select_one(selector)
            if link is not None and link.get("href"):
                return link.get("href")
        match = re.search(r'href=["\'](/dl/[^"\']+)["\']', response.text)
        if match:
            return match.group(1)
        raise ZlibError("download.no_link", "no /dl/ link on book page")

    # ---------------------------------------------------------------- 下载

    def prepare_download(self, origin, book, account=None, timeout=None):
        """返回 {"url": ..., "response": optional_response}；URL 只在服务端。"""
        try:
            return self._prepare_download_once(origin, book, account, timeout)
        except ZlibError as err:
            retryable = err.code == "entry.unreachable" or (
                err.code == "download.http" and "HTTP 404" not in err.message)
            if retryable:
                logging.warning(
                    "[zlib_client] download prepare retry after %s: %s",
                    err.code, _safe_error_text(err.message, 160))
                # _prepare_download_once 内部的 EAPI 重试可能已经换过域；
                # 按当前缓存域失效，再强制重新走入口，避免第二次仍打旧/坏域。
                current = self._api_origin or self.doorway.final_origin
                if current:
                    self.invalidate_origin(current)
                else:
                    self.invalidate_origin()
                return self._prepare_download_once(
                    self.origin(force=True), book, account, timeout)
            raise

    def _prepare_download_once(self, origin, book, account=None, timeout=None):
        if account and book.get("id") and book.get("hash"):
            try:
                payload = self._eapi_json(
                    "GET", origin, "/eapi/book/%s/%s/file" % (book["id"], book["hash"]),
                    account=account, timeout=timeout)
                file_info = payload.get("file") or {}
                link = (file_info.get("downloadLink") or payload.get("downloadLink")
                        or payload.get("url") or payload.get("link"))
                if link:
                    # _eapi_json 可能已经因读超时切换过最终域，按当前缓存域拼相对链接。
                    target = _absolutize(self.origin(), _text(link))
                    _validate_url(target)
                    return {"url": target}
            except ZlibError as err:
                if err.code in ("accounts.session_expired", "download.limit"):
                    raise
                # EAPI 文件端点不可用：继续走 HTML /dl/ 兜底
                logging.info("[zlib_client] EAPI file unavailable: %s", err.code)
        path = self._html_download_path(self.origin(), book, timeout=timeout)
        return self._prepare_html_download(
            self.origin(), path, account=account, timeout=timeout)

    def _prepare_html_download(self, origin, path, account=None, timeout=None):
        url = urljoin(origin + "/", path.lstrip("/"))
        _validate_url(url)
        if urlsplit(url).netloc.lower() != urlsplit(origin).netloc.lower():
            raise ZlibError("download.no_link", "download path escaped origin")
        cookies = self._account_cookies(account) if account else None
        self._request_lock.acquire()
        try:
            return self._prepare_html_download_locked(
                url, cookies, timeout, guest=(account is None))
        finally:
            self._request_lock.release()

    def _prepare_html_download_locked(self, url, cookies, timeout, guest=False):
        for _attempt in range(4):
            try:
                response = self.doorway.session.get(
                    url, allow_redirects=False, stream=True,
                    cookies=cookies, timeout=timeout or self.timeout)
            except ZlibError:
                raise
            except requests.RequestException as err:
                zerr = _find_zlib_error(err)
                if zerr is not None:
                    raise zerr
                raise ZlibError("download.http", _safe_error_text(err))
            if response.status_code in (403, 503) and _is_challenge(response):
                _solve_challenge(self.doorway.session, response)
                response.close()
                continue
            if response.status_code in (301, 302, 303, 307, 308):
                location = response.headers.get("Location")
                response.close()
                if not location:
                    raise ZlibError("download.http", "redirect without Location")
                target = urljoin(url, location)
                _validate_url(target)
                return {"url": target}
            if response.status_code >= 400:
                error = _download_http_error(response, guest=guest)
                response.close()
                raise error
            content_type = (response.headers.get("Content-Type") or "").lower()
            if "text/html" in content_type:
                if _is_challenge(response):
                    _solve_challenge(self.doorway.session, response)
                    response.close()
                    continue
                error = _download_http_error(
                    response, default_code="download.no_link", guest=guest)
                response.close()
                raise error
            return {"url": response.url, "response": response}
        raise ZlibError("challenge.unsupported", "challenge did not pass")

    def stream_download(self, target, dest_path, *, max_bytes,
                        cancel_event=None, progress_cb=None, timeout=None):
        response = target.get("response") if isinstance(target, dict) else None
        url = target.get("url") if isinstance(target, dict) else target
        session = None
        if response is None:
            _validate_url(url)
            session = self._new_download_session()
            try:
                response = session.get(
                    url, stream=True, timeout=timeout or self.timeout)
            except requests.RequestException as err:
                session.close()
                zerr = _find_zlib_error(err)
                if zerr is not None:
                    raise zerr
                raise ZlibError("download.http", _safe_error_text(err))
            except Exception:
                session.close()
                raise
        try:
            if response.status_code >= 400:
                raise ZlibError("download.http", "HTTP %d" % response.status_code)
            content_type = (response.headers.get("Content-Type") or "").lower()
            if "text/html" in content_type:
                raise ZlibError("download.html", "server returned HTML")
            length = response.headers.get("Content-Length") or ""
            total = int(length) if length.isdigit() else None
            if total is not None and total > max_bytes:
                raise ZlibError("download.too_large", "%d > %d" % (total, max_bytes))
            written = 0
            with open(dest_path, "wb") as handle:
                for chunk in response.iter_content(_CHUNK_SIZE):
                    if cancel_event is not None and cancel_event.is_set():
                        raise ZlibError("cancelled", "已取消")
                    if not chunk:
                        continue
                    written += len(chunk)
                    if written > max_bytes:
                        raise ZlibError("download.too_large", "> %d" % max_bytes)
                    handle.write(chunk)
                    if progress_cb is not None:
                        progress_cb(written, total)
            return written
        finally:
            response.close()
            if session is not None:
                session.close()

    # ---------------------------------------------------------------- 上传

    def _papi_headers(self, origin):
        return {
            "Accept": "application/json, text/html, */*",
            "Referer": origin + "/book-add",
            "X-Requested-With": "XMLHttpRequest",
        }

    def _papi_json(self, method, origin, path, *, account, data=None,
                   files=None, timeout=None):
        """网页登录态接口（/papi/）：以账号会话 cookie 访问，只返回 JSON。

        未登录/会话过期时站点常返回 404 {"error":"Requested page not found"}
        或 302 到 /login，统一映射为 upload.auth，由调用方决定续期或换号。
        """
        if not path.startswith("/papi/"):
            raise ZlibError("upload.invalid", "bad upload path")
        response = self._request(
            method, origin + path, data=data, files=files,
            headers=self._papi_headers(origin),
            cookies=self._account_cookies(account), timeout=timeout,
            allow_redirects=False)
        status = response.status_code
        if status in (301, 302, 303, 307, 308):
            raise ZlibError("upload.auth", "redirected (login required)")
        payload = _json_payload(response)
        if status in (401, 403):
            raise ZlibError("upload.auth", "HTTP %d" % status)
        if status == 204 and not payload:
            return {"success": 1}
        if not payload:
            raise ZlibError("upload.http", "invalid JSON (HTTP %d)" % status)
        if payload.get("success") != 1:
            error = _text(payload.get("error") or payload.get("message")
                          or "upload rejected")
            low = error.lower()
            if ("login" in low or "authoriz" in low or "session" in low
                    or (status == 404 and "not found" in low)):
                raise ZlibError("upload.auth", error)
            raise ZlibError("upload.rejected", error)
        return payload

    def upload_create(self, origin, filename, data, account, timeout=None):
        """把本地文件上传为“临时书目”（草稿，尚未发布）。"""
        mime, ext = _upload_mime(filename)
        if not ext or ext not in UPLOAD_EXTENSIONS:
            raise ZlibError("upload.invalid", "unsupported upload extension")
        payload = self._papi_json(
            "POST", origin, "/papi/book-temporary/upload", account=account,
            files={"file": (filename, data, mime)}, timeout=timeout)
        book = payload.get("book") or {}
        if not isinstance(book, dict) or not book.get("id"):
            raise ZlibError("upload.rejected", "upload returned no book")
        return _normalize_temporary_book(book)

    def upload_save(self, origin, temp_id, metadata, account, timeout=None):
        """保存临时书目的元数据（不含发布）。"""
        temp_id = _temp_id(temp_id)
        return self._papi_json(
            "POST", origin, "/papi/book-temporary/%s" % temp_id,
            account=account, data=_upload_form(metadata), timeout=timeout)

    def upload_confirm(self, origin, temp_id, content_type, account,
                       timeout=None):
        """确认提交发布；站点异步审核/发布，confirm 成功仅表示受理。"""
        temp_id = _temp_id(temp_id)
        content_type = _text(content_type).strip() or "book"
        return self._papi_json(
            "POST", origin, "/papi/book-temporary/%s/confirm" % temp_id,
            account=account, data={"content_type": content_type},
            timeout=timeout)

    def upload_delete(self, origin, temp_id, account, timeout=None):
        """放弃临时书目（删除草稿，不发布）。"""
        temp_id = _temp_id(temp_id)
        return self._papi_json(
            "DELETE", origin, "/papi/book-temporary/%s" % temp_id,
            account=account, timeout=timeout)

    def upload_page(self, origin, path, account, timeout=None):
        """用账号网页登录态抓取上传相关 HTML 页面（/book-add、/users/uploads）。"""
        if not path.startswith("/"):
            raise ZlibError("upload.invalid", "bad page path")
        headers = {
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": origin + "/book-add",
        }
        response = self._request(
            "GET", origin + path, headers=headers,
            cookies=self._account_cookies(account), timeout=timeout,
            allow_redirects=False)
        if _is_challenge(response):
            _solve_challenge(self.doorway.session, response)
            response = self._request(
                "GET", origin + path, headers=headers,
                cookies=self._account_cookies(account), timeout=timeout,
                allow_redirects=False)
        status = response.status_code
        if status in (301, 302, 303, 307, 308):
            raise ZlibError("upload.auth", "redirected (login required)")
        if status in (401, 403):
            raise ZlibError("upload.auth", "HTTP %d" % status)
        if status >= 400:
            raise ZlibError("upload.http", "HTTP %d" % status)
        return response.text or ""

    def upload_box(self, origin, account, timeout=None):
        """读取当前账号的草稿箱（/book-add）与已上传记录（/users/uploads）。"""
        drafts_html = self.upload_page(origin, "/book-add", account, timeout)
        uploads_html = self.upload_page(origin, "/users/uploads", account, timeout)
        return {
            "drafts": _parse_book_list(drafts_html),
            "uploaded": _parse_uploaded_page(uploads_html, origin),
        }

    def health(self):
        started = time.time()
        origin = self.origin(force=True)
        with self._api_lock:
            fallback = bool(self._api_is_fallback
                            and self._api_origin == origin)
            hops = list(self.doorway.hops)
            fallback_hops = list(self.doorway.tolerant_hops)
        with self._lock:
            cached = self._eapi if self._eapi_origin == origin else None
        # 只有兜底路径刚探测过才复用；strict 的手动健康检查每次都真探测。
        if fallback and cached is True:
            eapi = True
        else:
            eapi = self._probe_origin(origin)
            if eapi:
                with self._lock:
                    self._eapi = True
                    self._eapi_origin = origin
        return {
            "entry": self.doorway.entry_url,
            "final_origin": origin,
            "fallback": fallback,
            "eapi": bool(eapi),
            "dns_mode": self.doorway.resolver.mode,
            "doh_providers": self.doorway.resolver.report(),
            "hops": hops,
            "fallback_hops": fallback_hops,
            "latency": round(time.time() - started, 2),
        }


def _upload_mime(filename):
    """返回 (mime, 小写扩展名)；未知扩展名返回 application/octet-stream。"""
    name = _text(filename).replace("\\", "/").rsplit("/", 1)[-1]
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    return _UPLOAD_MIME.get(ext, "application/octet-stream"), ext


def _temp_id(value):
    text = _text(value).strip()
    if not re.fullmatch(r"[0-9]{1,20}", text):
        raise ZlibError("upload.invalid", "bad temporary book id")
    return text


def _split_values(value):
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        items = list(value)
    else:
        text = _text(value)
        items = re.split(r"[,，;；\n]+", text)
    result = []
    for item in items:
        text = _text(item).strip()
        if text and text not in result:
            result.append(text)
    return result


def _upload_form(metadata):
    """把元数据映射为网页编辑表单的 POST 字段（含 categories[]/isbn[]）。"""
    metadata = metadata if isinstance(metadata, dict) else {}
    form = {}
    for key in ("title", "author", "publisher", "series", "volume", "edition",
                "year", "pages", "language", "description"):
        form[key] = _text(metadata.get(key))
    form["adult"] = "1" if metadata.get("adult") else "0"
    categories = _split_values(metadata.get("categories"))
    if categories:
        form["categories[]"] = categories
    isbn = _split_values(metadata.get("isbn"))
    if isbn:
        form["isbn[]"] = isbn
    return form


def _normalize_temporary_book(raw):
    raw = raw if isinstance(raw, dict) else {}
    return {
        "id": _text(raw.get("id")),
        "content_type": _text(raw.get("content_type") or "book"),
        "title": _text(raw.get("title")),
        "author": _text(raw.get("author")),
        "volume": _text(raw.get("volume")),
        "year": _text(raw.get("year")),
        "edition": _text(raw.get("edition")),
        "publisher": _text(raw.get("publisher")),
        "identifier": _text(raw.get("identifier")),
        "language": _text(raw.get("language")),
        "extension": _text(raw.get("extension")).lower(),
        "pages": _text(raw.get("pages")),
        "filesize": raw.get("filesize") if raw.get("filesize") is not None else 0,
        "filesize_string": _text(raw.get("filesizeString")),
        "filename_orig": _text(raw.get("filename_orig")),
        "series": _text(raw.get("series")),
        "adult": bool(raw.get("adult")),
        "description": _text(raw.get("description")),
        "cover": _text(raw.get("cover")),
        "status": _text(raw.get("status")),
        "href": _text(raw.get("href")),
        "hash": _text(raw.get("hash")),
    }


def _extract_balanced(text, start):
    depth = 0
    in_string = None
    escaped = False
    for index in range(start, len(text)):
        ch = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_string:
                in_string = None
            continue
        if ch in "\"'":
            in_string = ch
        elif ch in "{[":
            depth += 1
        elif ch in "}]":
            depth -= 1
            if depth <= 0:
                return text[start:index + 1]
    return ""


def _parse_book_list(html):
    """解析 /book-add 页面内联的 window.bookList（服务器草稿箱数据）。"""
    match = re.search(r"window\.bookList\s*=\s*", html or "")
    if not match:
        return []
    start = match.end()
    while start < len(html) and html[start].isspace():
        start += 1
    if start >= len(html) or html[start] not in "{[":
        return []
    raw = _extract_balanced(html, start)
    if not raw:
        return []
    try:
        data = json.loads(raw)
    except ValueError:
        logging.warning("[zlib_client] bookList JSON parse failed")
        return []
    items = []
    if isinstance(data, dict):
        for key, value in data.items():
            if isinstance(value, dict):
                item = value.get("data") if isinstance(value.get("data"), dict) else value
                if not item.get("id"):
                    item = dict(item, id=key)
                items.append(item)
    elif isinstance(data, list):
        for value in data:
            if isinstance(value, dict):
                item = value.get("data") if isinstance(value.get("data"), dict) else value
                items.append(item)
    result = []
    seen = set()
    for item in items:
        book_id = _text(item.get("id")).strip()
        if not book_id or book_id in seen:
            continue
        seen.add(book_id)
        result.append({
            "id": book_id,
            "title": _text(item.get("title")),
            "author": _text(item.get("author")),
            "extension": _text(item.get("extension")).lower(),
            "filesize": _text(item.get("filesizeString")
                              or item.get("filesize") or ""),
            "status": _text(item.get("status") or "draft"),
            "content_type": _text(item.get("content_type") or "book"),
            "cover": _text(item.get("cover")),
            "href": _text(item.get("href")),
        })
    return result


def _parse_uploaded_page(html, origin):
    """解析 /users/uploads 页面里的 .book-item.resItemBoxBooks 列表。"""
    soup = BeautifulSoup(html or "", "html.parser")
    result = []
    seen = set()
    for block in soup.find_all("div", class_="resItemBoxBooks"):
        classes = block.get("class") or []
        moderation = ""
        for cls in classes:
            if cls.startswith("moderated_"):
                moderation = cls[len("moderated_"):]
                break
        if moderation.startswith("not_moderated"):
            status = "pending"
        elif moderation.startswith("accepted"):
            status = "accepted"
        elif moderation.startswith("declined"):
            status = "declined"
        else:
            status = moderation or "unknown"
        card = block.find("z-bookcard")
        if card is None:
            continue
        if _text(card.get("deleted")).strip() == "1":
            continue
        book_id = _text(card.get("id")).strip()
        if not book_id or book_id in seen:
            continue
        seen.add(book_id)
        title_node = card.find(attrs={"slot": "title"})
        author_node = card.find(attrs={"slot": "author"})
        status_node = block.find(class_=re.compile(r"z-book-moderation-status"))
        cover_node = block.find("img")
        cover = ""
        if cover_node is not None:
            cover = _text(cover_node.get("data-src") or cover_node.get("src") or "")
        href = _text(card.get("href")).strip()
        url = _absolutize(origin, href) if href else ""
        if url and not url.startswith(("http://", "https://")):
            url = ""
        result.append({
            "id": book_id,
            "title": title_node.get_text(" ", strip=True) if title_node else "",
            "author": author_node.get_text(" ", strip=True) if author_node else "",
            "extension": _text(card.get("extension")).lower(),
            "filesize": _text(card.get("filesize")),
            "status": status,
            "status_label": (status_node.get_text(" ", strip=True)
                             if status_node else ""),
            "cover": cover,
            "href": href,
            "url": url,
        })
    return result


def _eapi_error(message):
    text = _text(message)
    low = text.lower()
    if "daily limit" in low or "download limit" in low or "limit reached" in low:
        return ZlibError("download.limit", text)
    if "please login" in low or "not authorized" in low or "invalid credentials" in low:
        return ZlibError("accounts.session_expired", text)
    if "authorization failed" in low:
        return ZlibError("accounts.login_failed", text)
    if "incorrect email or password" in low:
        return ZlibError("accounts.login_failed", text)
    return ZlibError("eapi.rejected", text)


def _download_http_error(response, default_code="download.http", guest=False):
    text = (response.text or "")[:20000].lower()
    if "ip address has already reached the download limit" in text:
        return ZlibError("download.limit", "guest IP limit reached")
    if "daily limit" in text or "download limit" in text or "download-limits-error" in text:
        return ZlibError("download.limit", "download limit reached")
    if "please login" in text or "log in" in text:
        # 游客被要求登录通常是 IP 限额的另一种页面；账号模式才是会话失效。
        if guest:
            return ZlibError("download.limit", "guest login required (IP limit)")
        return ZlibError("accounts.session_expired", "login required")
    return ZlibError(default_code, "HTTP %d" % response.status_code)


def _absolutize(origin, value):
    value = _text(value)
    if not value:
        return ""
    return urljoin(origin + "/", value.lstrip("/"))


def _normalize_eapi_book(raw, origin):
    cover = _text(raw.get("cover"))
    href = _text(raw.get("href"))
    download = _text(raw.get("dl") or raw.get("download"))
    return {
        "id": _text(raw.get("id")),
        "hash": _text(raw.get("hash")),
        "md5": _text(raw.get("md5")),
        "sha256": _text(raw.get("sha256")),
        "title": _text(raw.get("title")),
        "author": _text(raw.get("author")),
        "year": _text(raw.get("year")),
        "publisher": _text(raw.get("publisher")),
        "language": _text(raw.get("language")),
        "extension": _text(raw.get("extension")).lower(),
        "filesize": _text(raw.get("filesize")),
        "size": _text(raw.get("filesizeString")),
        "cover": cover,
        "href": href,
        "download": download,
        "origin": origin,
    }


def _parse_bookcards(html, origin):
    soup = BeautifulSoup(html, "html.parser")
    cards = soup.find_all("z-bookcard")
    books = []
    for card in cards:
        def attr(name):
            value = card.get(name)
            return _text(value).strip()

        title_node = card.find(attrs={"slot": "title"})
        author_node = card.find(attrs={"slot": "author"})
        title = title_node.get_text(" ", strip=True) if title_node else ""
        author = author_node.get_text(" ", strip=True) if author_node else ""
        href = attr("href")
        if not href:
            continue
        books.append({
            "id": attr("id"),
            "hash": "",
            "md5": "",
            "sha256": "",
            "title": title,
            "author": author,
            "year": attr("year"),
            "publisher": attr("publisher"),
            "language": attr("language"),
            "extension": attr("extension").lower(),
            "filesize": "",
            "size": attr("filesize"),
            "cover": "",
            "href": href,
            "download": attr("download"),
            "origin": origin,
        })
    return books


def _html_total_pages(html, page):
    pages = [int(value) for value in re.findall(r"[?&]page=(\d+)", html or "")]
    if not pages:
        return int(page or 1)
    return max(max(pages), int(page or 1))


def _clip_utf8(text, max_bytes):
    out = []
    used = 0
    for char in text:
        try:
            size = len(char.encode("utf-8"))
        except UnicodeEncodeError:
            continue
        if used + size > max_bytes:
            break
        out.append(char)
        used += size
    return "".join(out)


def sanitize_filename(name, fallback, max_bytes=200):
    """清理文件名并按 UTF-8 字节截断（Linux NAME_MAX 通常为 255 字节）。"""
    cleaned = _INVALID_FILENAME_RE.sub(" ", name or "").strip()
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    cleaned = _clip_utf8(cleaned, max_bytes).strip(" .")
    if not cleaned:
        fallback = _INVALID_FILENAME_RE.sub(" ", str(fallback or "")).strip()
        fallback = re.sub(r"\s+", " ", fallback).strip(" .")
        cleaned = _clip_utf8(fallback, max_bytes).strip(" .") or "book"
    return cleaned
